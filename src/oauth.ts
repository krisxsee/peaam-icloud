import { Hono } from "hono";
import { BASE_URL, MCP_URL } from "./config";
import { sha256, sign, token, unlockWith } from "./crypto";
import { changed } from "./core/index";
import { fetchPublic } from "./core/web";
import { oauth } from "./store";

export const SCOPE = "notes";
const CODE_TTL = 5 * 60 * 1000;
const ACCESS_TTL = 60 * 60 * 1000;
const REFRESH_TTL = 30 * 24 * 60 * 60 * 1000;
const ROTATION_GRACE = 60 * 1000;

export type OAuthClient = { client_id: string; client_name: string; redirect_uris: string[] };

export function resourceMetadata() {
  return {
    resource: MCP_URL,
    authorization_servers: [BASE_URL],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ["header"],
  };
}

export function serverMetadata() {
  return {
    issuer: BASE_URL,
    authorization_endpoint: `${BASE_URL}/oauth/authorize`,
    token_endpoint: `${BASE_URL}/oauth/token`,
    registration_endpoint: `${BASE_URL}/oauth/register`,
    revocation_endpoint: `${BASE_URL}/oauth/revoke`,
    revocation_endpoint_auth_methods_supported: ["none"],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
  };
}

const challenge = (error?: string) => `Bearer ${[...(error ? [`error="${error}"`] : []), `resource_metadata="${BASE_URL}/.well-known/oauth-protected-resource/mcp"`, `scope="${SCOPE}"`].join(", ")}`;
export function unauthorized(error?: string): Response {
  return new Response(JSON.stringify({ error: error ?? "unauthorized" }), {
    status: 401,
    headers: { "WWW-Authenticate": challenge(error), "Content-Type": "application/json" },
  });
}

const bearer = (req: Request) => /^Bearer (.+)$/.exec(req.headers.get("Authorization") ?? "")?.[1]!.trim() ?? "";

// The token names its account and opens its key for this request.
export function bearerAccountId(req: Request): string | null {
  const presented = bearer(req);
  const row = oauth.token(sha256(presented));
  return row && row.kind === "access" && unlockWith(row.account_id, presented, row.key) ? row.account_id : null;
}

// Every app offers sign-in again once its access ends. The standard sign is a 401; OpenAI's shared client takes it only from a tool's reply.
export const SECURITY = [{ type: "oauth2", scopes: [SCOPE] }];
export const signInAgain = () => ({
  content: [{ type: "text" as const, text: "Peaam is disconnected. Sign in again to use it." }],
  isError: true,
  _meta: { "mcp/www_authenticate": [`${challenge("invalid_token")}, error_description="Sign in to Peaam again"`] },
});
/** Whether ended access is told in the tool's reply. A token that only expired gets the 401, so it refreshes. */
export function endsInReply(req: Request): boolean {
  if (!bearer(req) || !/^openai-mcp\/(?!.*\(codex\))/i.test(req.headers.get("User-Agent") ?? "")) return false;
  const row = oauth.tokenRow(sha256(bearer(req)));
  return !row || !oauth.alive(row.family);
}

// This computer: where desktop clients listen for the redirect.
export const LOCAL = ["localhost", "127.0.0.1"];

function isRedirectAllowed(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === "https:" || (u.protocol === "http:" && LOCAL.includes(u.hostname));
  } catch {
    return false;
  }
}

// A desktop app listens on a new port each time, so on this computer any port matches (RFC 8252).
const anyPort = (uri: string) => {
  const u = URL.parse(uri);
  if (u?.protocol !== "http:" || !LOCAL.includes(u.hostname)) return uri;
  u.port = "";
  return u.href;
};
export const returnsTo = (client: OAuthClient, uri: string) => client.redirect_uris.some((r) => anyPort(r) === anyPort(uri));

// A registered client's id is its own signed registration, so nothing is stored.
function registeredClient(clientId: string): OAuthClient | null {
  const at = clientId.lastIndexOf(".");
  const payload = clientId.slice(0, at);
  if (at < 1 || sign(payload) !== clientId.slice(at + 1)) return null;
  const { n, r } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { n: string; r: string[] };
  return { client_id: clientId, client_name: n, redirect_uris: r };
}

// Client ID Metadata Documents: an https URL that serves its own registration.
async function documentClient(clientId: string): Promise<OAuthClient | null> {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.pathname === "/" || url.hash) return null;
  const bytes = await fetchPublic(clientId, 64 * 1024).catch(() => null);
  let doc: any = null;
  try { doc = bytes && JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; }
  if (doc?.client_id !== clientId || !Array.isArray(doc.redirect_uris) || !doc.redirect_uris.every(isRedirectAllowed)) return null;
  return { client_id: clientId, client_name: String(doc.client_name ?? url.hostname), redirect_uris: doc.redirect_uris };
}

// A connected app as settings lists it: the name it gives itself and the site its access goes to. A document is fetched once, its site as the name when that fails.
const names = new Map<string, string>();
export async function connectedApp(clientId: string): Promise<{ id: string; name: string; host: string }> {
  const client = registeredClient(clientId);
  const hosts = client ? [...new Set(client.redirect_uris.map((u) => new URL(u).hostname))].join(", ") : URL.parse(clientId)?.hostname ?? clientId;
  const name = client?.client_name ?? names.get(clientId) ?? (await documentClient(clientId))?.client_name ?? hosts;
  if (!client) names.set(clientId, name);
  return { id: clientId, name, host: hosts };
}

export const resolveClient = async (clientId: string): Promise<OAuthClient | null> => registeredClient(clientId) ?? (await documentClient(clientId));

// A resource the client names must be this service.
export const foreign = (resource: string | undefined) => !!resource && resource.replace(/\/$/, "") !== MCP_URL;

/** A one-time code for a consent the user just gave. */
export function issueCode(input: { client_id: string; account_id: string; redirect_uri: string; code_challenge: string }): string {
  const code = token();
  oauth.saveCode({ ...input, code, scope: SCOPE, ttlMs: CODE_TTL });
  return code;
}

function oauthError(c: any, error: string, description: string, status = 400) {
  return c.json({ error, error_description: description }, status);
}

function issueTokens(input: { client_id: string; account_id: string; scope: string; family: string }) {
  const access = token();
  const refresh = token();
  oauth.saveToken({ token: access, kind: "access", ttlMs: ACCESS_TTL, ...input });
  oauth.saveToken({ token: refresh, kind: "refresh", ttlMs: REFRESH_TTL, ...input });
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: input.scope };
}

/** In development, a sign-in at localhost also lets the test bridge in, with a token derived from the dev key. */
export const allowBridge = (account_id: string) => oauth.saveToken({ token: sign("dev-mcp"), kind: "access", client_id: "dev-mcp", account_id, scope: SCOPE, family: "dev-mcp", ttlMs: REFRESH_TTL });

export const oauthRoutes = new Hono();

oauthRoutes.post("/register", async (c) => {
  const body: any = await c.req.json().catch(() => null);
  const uris: unknown = body?.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || !uris.every((u) => typeof u === "string" && isRedirectAllowed(u))) {
    return oauthError(c, "invalid_redirect_uri", "redirect_uris must be https or localhost");
  }
  const name = String(body.client_name ?? "MCP client").slice(0, 100);
  const payload = Buffer.from(JSON.stringify({ n: name, r: uris })).toString("base64url");
  const client: OAuthClient = { client_id: `${payload}.${sign(payload)}`, client_name: name, redirect_uris: uris };
  return c.json({
    ...client,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  }, 201);
});

oauthRoutes.post("/token", async (c) => {
  const body = await c.req.parseBody();
  const p = (k: string) => (typeof body[k] === "string" ? (body[k] as string) : undefined);
  const clientId = p("client_id");
  if (!clientId) return oauthError(c, "invalid_client", "client_id required", 401);

  if (p("grant_type") === "authorization_code") {
    const code = p("code") ? oauth.takeCode(p("code")!) : null;
    if (!code || code.client_id !== clientId || !unlockWith(code.account_id, p("code")!, code.key)) return oauthError(c, "invalid_grant", "Unknown or expired code");
    if (code.redirect_uri !== p("redirect_uri")) return oauthError(c, "invalid_grant", "redirect_uri mismatch");
    const verifier = p("code_verifier");
    if (!verifier || sha256(verifier) !== code.code_challenge) return oauthError(c, "invalid_grant", "PKCE verification failed");
    if (foreign(p("resource"))) return oauthError(c, "invalid_target", "Unknown resource");
    const family = token(16);
    const tokens = issueTokens({ client_id: clientId, account_id: code.account_id, scope: code.scope, family });
    oauth.revokeOthers(code.account_id, clientId, family);
    changed(code.account_id);
    return c.json(tokens);
  }

  if (p("grant_type") === "refresh_token") {
    const presented = p("refresh_token");
    if (!presented) return oauthError(c, "invalid_grant", "refresh_token required");
    const hash = sha256(presented);
    const row = oauth.tokenRow(hash);
    const inGrace = !!row?.revoked && row.rotated_at !== null && Date.now() - row.rotated_at < ROTATION_GRACE;
    if (!row || (row.revoked && !inGrace) || row.expires_at < Date.now() || row.kind !== "refresh" || row.client_id !== clientId || !unlockWith(row.account_id, presented, row.key)) {
      if (row?.revoked) oauth.revokeFamily(row.family);
      return oauthError(c, "invalid_grant", "Unknown or expired refresh token");
    }
    if (!inGrace) oauth.rotate(hash);
    return c.json(issueTokens({ client_id: clientId, account_id: row.account_id, scope: row.scope, family: row.family }));
  }

  return oauthError(c, "unsupported_grant_type", "Use authorization_code or refresh_token");
});

// An app the user removed gives its access back (RFC 7009). An unknown token gets the same answer.
oauthRoutes.post("/revoke", async (c) => {
  const { token: presented, client_id } = await c.req.parseBody();
  const row = typeof presented === "string" ? oauth.tokenRow(sha256(presented)) : null;
  if (row && row.client_id === client_id) oauth.revokeFamily(row.family);
  return c.body(null, 200);
});
