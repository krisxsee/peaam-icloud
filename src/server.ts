import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { compress } from "hono/compress";
import { etag } from "hono/etag";
import { authRoutes, clientIp } from "./apple/auth";
import { version } from "../package.json";
import { BASE_URL, COMMIT, PORT } from "./config";
import { handleMcp, take } from "./mcp";
import { bearerAccountId, endsInReply, oauthRoutes, resourceMetadata, serverMetadata, unauthorized } from "./oauth";
import { accounts, calls, kept, oauth, signinFails } from "./store";
import { sameOrigin, webRoutes } from "./web/routes";
import { refreshWebVersion } from "./apple/client";
import { forgetAccount, unloadIdle } from "./core/index";
import { drain } from "./later";
import { addon } from "./addon";
import { alert } from "./alert";

const app = new Hono();

app.use("*", async (c, next) => {
  await next();
  // Pages load and connect to this site only and can't be framed. A host's own pages may set another.
  if (!c.res.headers.has("Content-Security-Policy")) c.header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "same-origin"); // no-referrer would also blank Origin on form posts, which the same-origin guard needs
  if (BASE_URL.startsWith("https://")) c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
});

app.get("/healthz", (c) => c.text("ok"));

// A script's address changes with its content, so browsers cache it for good.
app.use("/static/*", serveStatic({ root: "src/web", onFound: (_, c) => c.header("Cache-Control", "public, max-age=31536000, immutable") }));

// The host's add-on sees every other request first. Its files travel compressed.
const FILES = "/:file{.*\\..+}";
app.use(FILES, compress(), etag());
app.use("*", async (c, next) => (await addon?.visit(c.req.raw)) ?? next());

app.on("GET", ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"], (c) => c.json(resourceMetadata()));
app.get("/.well-known/oauth-authorization-server", (c) => c.json(serverMetadata()));

// A missing file is a 404, never the sign-in page.
app.get(FILES, (c) => c.notFound());

app.route("/oauth", oauthRoutes);

// 30 connect pages a minute per IP, since an unknown client id makes the server fetch it. Token, register and /mcp come
// from AI clients' shared servers, so Fly's concurrency limit guards them instead.
const AUTHORIZE = 30;
const authorizes = new Map<string, { tokens: number; at: number }>();
app.use("/oauth/authorize", async (c, next) => {
  const ip = clientIp(c);
  const b = authorizes.get(ip) ?? authorizes.set(ip, { tokens: AUTHORIZE, at: Date.now() }).get(ip)!;
  if (authorizes.size > 10_000) authorizes.clear();
  const wait = take(b, 1, AUTHORIZE, AUTHORIZE / 60_000);
  return wait ? c.text(`Too many requests. Try again in ${Math.ceil(wait / 1000)} seconds.`, 429) : next();
});

app.all("/mcp", async (c) => {
  // Tokens go with their account, so a valid token always names a live one.
  const accountId = bearerAccountId(c.req.raw);
  if (!accountId && endsInReply(c.req.raw)) return handleMcp(c.req.raw, null);
  if (!accountId) return unauthorized(c.req.header("Authorization") ? "invalid_token" : undefined);
  // Every answer comes with its call, so there is no stream to open or session to end.
  if (c.req.method !== "POST") return c.text("Method Not Allowed", 405, { Allow: "POST" });
  return handleMcp(c.req.raw, accountId);
});

// Sign-in steps come from this site's own pages only.
app.use("/auth/*", async (c, next) => (sameOrigin(c) ? next() : c.text("Forbidden", 403)));
app.route("/auth", authRoutes);
app.route("/", webRoutes);

app.onError((e, c) => {
  console.error(`[http] ${c.req.method} ${c.req.path}:`, e instanceof Error ? e.message : e);
  alert(`http ${c.req.method} ${c.req.routePath}`, e);
  return c.text("Something went wrong.", 500);
});

// Hourly: deletes expired logins and kept values, calls past 90 days and accounts idle 30 days; unloads accounts idle an hour; renews iCloud's version numbers.
setInterval(() => { oauth.sweep(); kept.sweep(); signinFails.sweep(); calls.sweep(); for (const id of accounts.idle()) forgetAccount(id); unloadIdle(); void refreshWebVersion(); }, 60 * 60 * 1000).unref();
void refreshWebVersion();
// An error no request was waiting for reaches the host and stops nobody else's work.
for (const event of ["unhandledRejection", "uncaughtException"]) process.on(event, (e) => { console.error("[crash]", e); alert("crash", e); });

// Names the running code, so the lines below it tell which commit they come from.
console.info(`[start] v${version} ${COMMIT}`.trimEnd());

// Calls carry markdown, never file bytes: 4 MB holds the largest.
const server = Bun.serve({ port: PORT, fetch: app.fetch, idleTimeout: 255, maxRequestBodySize: 4 * 1024 * 1024 });
// Before it stops, open calls get their answers and changes on their way reach Apple.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, async () => {
  await Promise.race([server.stop(), Bun.sleep(5_000)]);
  await drain(15_000);
  process.exit(0);
});
