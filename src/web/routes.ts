import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { streamSSE } from "hono/streaming";
import { AppleClient, ReconnectError, reasonOf, type ReconnectReason } from "../apple/client";
import { allowedFromGrants, foldersIndex, forgetAccount, loadIndex, regrant, resumeIndex, watch } from "../core/index";
import { folderTree, grantsFromSelection, loadTree, treeMark, type FolderNode } from "../core/scope";
import { BASE_URL, WEB_COOKIE, WEB_COOKIE_OPTIONS } from "../config";
import { allowBridge, connectedApp, foreign, issueCode, resolveClient, returnsTo } from "../oauth";
import { addon, addonUser } from "../addon";
import { accounts, grants, kept, oauth, webSessions, type Account, type Grant } from "../store";
import { connectPage, consentPage, expiredPage, foldersPage, settingsPage, signInPage, termsPage, webAccessPage } from "./pages";

type Env = { Variables: { account: Account } };

export const webRoutes = new Hono<Env>();

// Pages always show the account as it is now, so Back asks again.
webRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

// Behind the tunnel the request URL is plain http, so the public origin is checked too.
export const sameOrigin = (c: { req: { header: (n: string) => string | undefined; url: string } }): boolean => {
  const origin = c.req.header("Origin");
  return !origin || origin === BASE_URL || origin === new URL(c.req.url).origin;
};

// A return path on this site only: one leading slash, with no backslash or control character a browser could read as another host.
const safeNext = (raw: string | undefined): string | null => (raw && /^\/(?![\/\\])[^\\\x00-\x1f]*$/.test(raw) ? raw : null);

// The folder ids a picker form ticked.
const tickedFolders = (form: Record<string, unknown>): Set<string> => {
  const v = form.folder;
  return new Set(Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : []);
};

webRoutes.get("/", async (c) => {
  const next = safeNext(c.req.query("next"));
  const account = webSessions.account(getCookie(c, WEB_COOKIE));
  if (account?.apple_status === "terms") return c.redirect(next ? `/settings?next=${encodeURIComponent(next)}` : "/settings");
  if (account && (!next || account.apple_status === "ok")) return c.redirect(next ?? "/settings");
  return c.html(signInPage(next ?? "/settings", account?.apple_id));
});

// The connector flow: checks the client and its redirect, then sign-in if needed, then consent with the folder picker.
webRoutes.get("/oauth/authorize", async (c) => {
  const q = c.req.query();
  const client = q.client_id ? await resolveClient(q.client_id) : null;
  if (!client || !q.redirect_uri || !returnsTo(client, q.redirect_uri)) return c.html(expiredPage(), 400);

  const redirect = new URL(q.redirect_uri);
  const fail = (error: string, description: string) => {
    redirect.searchParams.set("error", error);
    redirect.searchParams.set("error_description", description);
    if (q.state) redirect.searchParams.set("state", q.state);
    return c.redirect(redirect.toString());
  };
  if (q.response_type !== "code") return fail("unsupported_response_type", "Only code is supported");
  if (!q.code_challenge || q.code_challenge_method !== "S256") return fail("invalid_request", "PKCE S256 is required");
  if (foreign(q.resource)) return fail("invalid_target", "Unknown resource");

  const here = new URL(c.req.url).pathname + "?" + new URLSearchParams(q).toString();
  const account = webSessions.account(getCookie(c, WEB_COOKIE));
  if (account?.apple_status === "terms") return c.redirect(`/settings?next=${encodeURIComponent(here)}`);
  if (!account || account.apple_status !== "ok") return c.redirect(`/?next=${encodeURIComponent(here)}`);
  try {
    const { index, tree } = await loadTree(account.id);
    return c.html(consentPage({ index, client, redirect, query: q, tree, grants: grants.list(account.id), revoked: !!kept.get(account.id, "revoked"), building: !index.ready }));
  } catch (e) {
    if (e instanceof ReconnectError) return c.redirect(e.reason === "terms" || e.reason === "web" ? `/settings?next=${encodeURIComponent(here)}` : `/?next=${encodeURIComponent(here)}`);
    throw e;
  }
});

webRoutes.post("/oauth/authorize", async (c) => {
  if (!sameOrigin(c)) return c.text("Forbidden", 403);
  const form = await c.req.parseBody({ all: true });
  const q = Object.fromEntries(Object.entries(form).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  // The AI's request without the answer: opening it again signs in if needed and returns to the picker.
  const { decision: _, folder: __, ...asked } = q;
  const account = webSessions.account(getCookie(c, WEB_COOKIE));
  const client = q.client_id ? await resolveClient(q.client_id) : null;
  if (!account || !client || !q.redirect_uri || !returnsTo(client, q.redirect_uri) || !q.code_challenge) {
    return c.redirect(`/oauth/authorize?${new URLSearchParams(asked)}`);
  }
  const redirect = new URL(q.redirect_uri);
  if (q.state) redirect.searchParams.set("state", q.state);
  // Every check comes before any write: a refused request never changes what is shared.
  if (foreign(q.resource)) {
    redirect.searchParams.set("error", "invalid_target");
    return c.redirect(redirect.toString());
  }
  if (q.decision !== "allow") {
    redirect.searchParams.set("error", "access_denied");
    return c.redirect(redirect.toString());
  }
  if (account.apple_status !== "ok") return c.redirect("/settings");
  const ticked = tickedFolders(form);
  // Allow with nothing ticked would connect an AI that sees nothing: back to the picker instead.
  if (!ticked.size) return c.redirect(`/oauth/authorize?${new URLSearchParams(asked)}`);
  const { client: apple, tree } = await loadTree(account.id);
  grants.replace(account.id, grantsFromSelection(tree, ticked));
  kept.delete(account.id, "revoked");
  regrant(apple);
  redirect.searchParams.set("code", issueCode({ client_id: client.client_id, account_id: account.id, redirect_uri: q.redirect_uri, code_challenge: q.code_challenge }));
  return c.redirect(redirect.toString());
});

webRoutes.use("*", async (c, next) => {
  const sid = getCookie(c, WEB_COOKIE);
  // Every form post comes from this site's own pages, checked once here.
  if (c.req.method === "POST" && !sameOrigin(c)) return c.text("Forbidden", 403);
  const account = webSessions.account(sid);
  if (!account) {
    const url = new URL(c.req.url);
    return c.redirect(`/?next=${encodeURIComponent(url.pathname + url.search)}`);
  }
  // Each visit renews the 30-day sign-in from now.
  webSessions.renew(sid!);
  setCookie(c, WEB_COOKIE, sid!, WEB_COOKIE_OPTIONS);
  // The test bridge works only with the generated dev key, never on a server with its own DATA_KEY.
  if (!process.env.DATA_KEY) allowBridge(account.id);
  c.set("account", account);
  await next();
});

// Apple needs the user: the settings page shows which step, in place.
function reconnectHtml(c: any, e: unknown) {
  if (e instanceof ReconnectError) return c.redirect("/settings");
  throw e;
}

// Pushes the page's live state: the folder walk, the connected apps and the AI's first call.
webRoutes.get("/events", (c) => {
  const id = c.get("account").id;
  return streamSSE(c, async (stream) => {
    let needs: ReconnectReason | null = null;
    const client = await AppleClient.load(id).catch((e) => {
      if (!(e instanceof ReconnectError)) throw e;
      needs = e.reason;
      return null;
    });
    const send = () => {
      const index = client ? foldersIndex(client) : loadIndex(id);
      return stream.writeSSE({ data: JSON.stringify({ ready: index.ready, mark: treeMark(index), reconnect: needs ?? index.blocked, apps: oauth.clients(id).length, lastCall: kept.get<number>(id, "last_call") }) });
    };
    const stop = watch(id, () => void send());
    await send();
    await new Promise<void>((resolve) => stream.onAbort(() => { stop(); resolve(); }));
  });
});

webRoutes.get("/connect", (c) => c.html(connectPage(c.req.query("ai"), oauth.clients(c.get("account").id).length)));

webRoutes.get("/folders", async (c) => {
  const account = c.get("account");
  try {
    const { index, tree } = await loadTree(account.id);
    return c.html(foldersPage({ index, tree, grants: grants.list(account.id), revoked: !!kept.get(account.id, "revoked"), building: !index.ready }));
  } catch (e) {
    return reconnectHtml(c, e);
  }
});

webRoutes.post("/folders", async (c) => {
  const account = c.get("account");
  const form = await c.req.parseBody({ all: true });
  const ticked = tickedFolders(form);
  try {
    const { client, index, tree } = await loadTree(account.id);
    const next: Grant[] = grantsFromSelection(tree, ticked);
    // Only folders gone since the page opened: pick again. Nothing ticked revokes all access.
    if (ticked.size && !allowedFromGrants(next, index).size) return c.redirect("/folders");
    grants.replace(account.id, next);
    if (next.length) kept.delete(account.id, "revoked");
    else kept.put(account.id, "revoked", true);
    regrant(client);
    return c.redirect("/settings");
  } catch (e) {
    return reconnectHtml(c, e);
  }
});

webRoutes.get("/settings", async (c) => {
  const account = c.get("account");
  let nodes: FolderNode[] = [];
  let complete = false;
  let building = false;
  let needs: ReconnectReason | null = reasonOf(account.apple_status);
  if (!needs) {
    try {
      const t = await loadTree(account.id);
      nodes = t.tree;
      complete = t.index.ready;
      building = !complete;
      // The folder walk needs the user: show that step instead of "Connected".
      needs = t.index.blocked;
    } catch (e) {
      if (!(e instanceof ReconnectError)) throw e;
      needs = e.reason;
      if (e.reason === "signin") accounts.markReconnect(account.id);
    }
  }
  const next = safeNext(c.req.query("next"));
  if (needs === "terms") return c.html(termsPage(next));
  if (needs === "web") return c.html(webAccessPage(next));
  const index = loadIndex(account.id);
  // Apple answers nothing now, so the page shows the stored folders.
  if (needs) {
    nodes = folderTree(index);
    complete = index.ready;
  }
  const current = grants.list(account.id);
  const folderIds = new Set<string>();
  const walkIds = (ns: FolderNode[]) => ns.forEach((n) => { folderIds.add(n.id); walkIds(n.children); });
  walkIds(nodes);
  const live = current.filter((g) => folderIds.has(g.folder_id));
  // A grant whose folder is gone is dropped only once the walk is complete, since the folder may still arrive.
  if (live.length < current.length && complete) grants.replace(account.id, live);
  const revoked = !!kept.get(account.id, "revoked");
  if (!(complete ? live : current).length && !needs && !revoked) return c.redirect("/folders");
  return c.html(settingsPage({ account: accounts.get(account.id)!, grants: live, tree: nodes, lastCall: kept.get<number>(account.id, "last_call"), apps: await Promise.all(oauth.clients(account.id).map(connectedApp)), building, needs, revoked, next, mark: treeMark(index), access: addon?.access(addonUser(account)) ?? null }));
});

// Disconnect ends one app: its tokens stop on the next call, the others keep working.
webRoutes.post("/disconnect", async (c) => {
  const { client } = await c.req.parseBody();
  if (typeof client === "string") oauth.revokeClient(c.get("account").id, client);
  return c.redirect("/settings");
});

webRoutes.post("/terms/check", async (c) => {
  const account = c.get("account");
  const outcome = await AppleClient.retryTerms(account.id);
  if (outcome === "ok") resumeIndex(await AppleClient.load(account.id));
  return c.json({ outcome });
});

// Checks web access, then the full Advanced Data Protection handshake, device prompt included, up to 40 s. Then the folder walk restarts.
webRoutes.post("/pcs", async (c) => {
  const account = c.get("account");
  try {
    const client = await AppleClient.load(account.id);
    const outcome = await client.obtainPcs(true);
    if (outcome !== "ok") return c.json({ outcome: outcome === "web-access-off" ? "web" : outcome });
    resumeIndex(client);
    return c.json({ outcome: "ok" });
  } catch (e) {
    if (e instanceof ReconnectError) return c.json({ outcome: e.reason });
    throw e;
  }
});

// Sign out deletes the account and everything it owns: Apple session, keys, folder choices, index, tokens, kept values.
// On an account the host keeps, it ends only this browser's sign-in.
webRoutes.post("/logout", (c) => {
  const id = c.get("account").id;
  if (addon?.keeps(id)) webSessions.end(getCookie(c, WEB_COOKIE)!);
  else forgetAccount(id);
  deleteCookie(c, WEB_COOKIE, { path: "/" });
  return c.redirect("/");
});

webRoutes.all("*", (c) => (addon ? addon.handle(c.req.raw, addonUser(c.get("account"))) : c.notFound()));
