// Peaam's own pages in a real browser, clicked as a user does. The real routes answer, and Apple's storage is a store in memory. Run: bun test
import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { join } from "node:path";
import { BASE_URL, MCP_URL, WEB_COOKIE } from "../src/config";
import { dropIndex } from "../src/core/index";
import { sha256 } from "../src/crypto";
import { handleMcp } from "../src/mcp";
import { bearerAccountId, oauthRoutes } from "../src/oauth";
import { accounts, db, grants, noteIndex, webSessions } from "../src/store";
import { zoneOf } from "../src/core/zone";
import { webRoutes } from "../src/web/routes";

// Safari's engine on the Mac, Chrome on GitHub.
const backend: Bun.WebView.Backend = process.platform === "darwin" ? "webkit" : { type: "chrome", url: false, argv: ["--no-sandbox"] };
const pages: Record<string, () => string> = {};

const CLOUD = "https://clicked.test", outside = globalThis.fetch;
type Stored = { recordName: string; recordType?: string; recordChangeTag: string; fields: Record<string, any> };
const clouds = new Map<string, (operation: string, body: any) => unknown>();

/** An account whose folders and notes live in memory. Work holds Plans and Bills, Home stands alone, each with one note. */
async function cloud(name: string) {
  const zone = new Map<string, Stored>(), folders: [string, string?][] = [["Work"], ["Plans", "Work"], ["Bills", "Work"], ["Home"]];
  let seq = 0;
  const put = (recordName: string, recordType: string, fields: Record<string, any>) => zone.set(recordName, { recordName, recordType, fields, recordChangeTag: String(++seq) }).get(recordName)!;
  for (const [folder, parent] of folders) put(folder, "Folder", { TitleEncrypted: { value: Buffer.from(folder).toString("base64") }, ...(parent && { ParentFolder: { value: { recordName: parent } } }) });
  clouds.set(name, (operation, body) => {
    if (operation === "records/lookup") return { records: body.records.flatMap((r: Stored) => zone.get(r.recordName) ?? []) };
    if (operation === "records/modify") return { records: body.operations.map(({ record }: { record: Stored }) => put(record.recordName, record.recordType ?? zone.get(record.recordName)!.recordType!, { ...zone.get(record.recordName)?.fields, ...record.fields })) };
    return { zones: [{ records: [...zone.values()].filter((r) => Number(r.recordChangeTag) > Number(body.zones[0].syncToken ?? 0)), syncToken: String(seq), moreComing: false }] };
  });
  const { id } = accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${CLOUD}/${name}`, trustToken: null, sessionToken: null } }).account;
  const call = async (tool: string, args: object) => {
    const res = ((await (await handleMcp(new Request(MCP_URL, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }) }), id)).json()) as any).result;
    return { text: (res.content as { text?: string }[]).map((c) => c.text ?? "").join("\n"), error: !!res.isError };
  };
  // Every folder is shared while its note is written, then the choice given stands.
  const share = (names: string[]) => grants.replace(id, names.map((folder_id) => ({ folder_id, include_children: false })));
  share(folders.map(([f]) => f));
  await webRoutes.request("/folders", { headers: { Cookie: `${WEB_COOKIE}=${webSessions.create(id)}` } });
  const notes: [string, string][] = [];
  for (const [folder] of folders) notes.push([folder, /note:([0-9A-Fa-f-]{36})/.exec((await call("create", { folder: `folder:${folder}`, markdown: `# Zed${folder}\nshared words` })).text)![1]!]);
  // The folders whose note an AI reads, checked against what its search shows.
  const sees = async () => {
    const found = (await call("search", { query: "shared words" })).text, open: string[] = [];
    for (const [folder, note] of notes) {
      const read = await call("read", { reference: `note:${note}` });
      expect([folder, found.includes(`Zed${folder}`)]).toEqual([folder, !read.error]);
      if (!read.error) open.push(folder);
    }
    return open.sort().join(" ");
  };
  return { id, zone, share, sees, cookie: webSessions.create(id) };
}

/** Registers an AI app as it does itself. */
const register = async (client_name: string, redirect: string) => ((await (await oauthRoutes.request("/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name, redirect_uris: [redirect] }) })).json()) as { client_id: string }).client_id;
const consent = (client_id: string, redirect_uri: string) => `/oauth/authorize?${new URLSearchParams({ client_id, redirect_uri, response_type: "code", state: "s1", code_challenge: sha256("secret"), code_challenge_method: "S256" })}`;
const trade = async (client_id: string, redirect_uri: string, code: string) => ((await (await oauthRoutes.request("/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id, code, redirect_uri, code_verifier: "secret" }) })).json()) as { access_token: string }).access_token;
const reaches = (token: string) => bearerAccountId(new Request(MCP_URL, { headers: { Authorization: `Bearer ${token}` } }));

let site: Bun.Server<undefined>, view: Bun.WebView, sent: { path: string; form: Record<string, string[]>; status: number; to: string | null } | null = null;
const wrong: string[] = [];
// The browser's sign-in, added here: the cookie the pages set is one a script can't swap.
let cookie = "";
beforeAll(async () => {
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    const at = String(url);
    if (!at.startsWith(CLOUD)) return outside(url, init);
    return Response.json(await clouds.get(new URL(at).pathname.split("/")[1]!)!(/private\/([^?]+)/.exec(at)![1]!, JSON.parse(String(init!.body))));
  }, { preconnect: outside.preconnect });
  site = Bun.serve({ port: 0, async fetch(req) {
    const { pathname, search } = new URL(req.url);
    if (pathname.startsWith("/static/")) return new Response(Bun.file(join(import.meta.dir, "../src/web", pathname)));
    if (pathname === "/events") return new Response(":\n\n", { headers: { "Content-Type": "text/event-stream" } });
    // The browser tells of no uncaught error by itself, so each page logs its own.
    if (pathname === "/broke.js") return new Response(`addEventListener("error", (e) => console.error(location.pathname + " " + e.message)); addEventListener("unhandledrejection", (e) => console.error(location.pathname + " " + e.reason));`, { headers: { "Content-Type": "text/javascript" } });
    const watched = (html: string) => new Response(html.replace("<head>", `<head><script src="/broke.js"></script>`), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    if (pages[pathname]) return watched(pages[pathname]());
    const headers = new Headers(req.headers), body = req.method === "POST" ? await req.text() : undefined;
    headers.set("Origin", BASE_URL);
    headers.set("Cookie", `${WEB_COOKIE}=${cookie}`);
    const res = await webRoutes.request(pathname + search, { method: req.method, headers, body });
    if (body === undefined) return res.headers.get("content-type")?.includes("text/html") ? new Response(watched(await res.text()).body, res) : res;
    // Where a form leads is noted, not followed: an app's address is outside this computer.
    const form = new URLSearchParams(body);
    sent = { path: pathname, form: Object.fromEntries([...new Set(form.keys())].map((k) => [k, form.getAll(k)])), status: res.status, to: res.headers.get("location") };
    return new Response("<title>Sent</title>", { headers: { "Content-Type": "text/html" } });
  } });
  view = new Bun.WebView({ backend, width: 390, height: 844, console: (type: string, ...said: unknown[]) => { if (type === "error") wrong.push(said.join(" ")); } });
  // The browser's first start can take longer than a test may.
  await view.navigate(`${site.url.origin}/static/`).catch(() => {});
}, 30_000);
afterAll(() => { view.close(); site.stop(true); globalThis.fetch = outside; });
beforeEach(() => { sent = null; });
// No page broke on the way.
afterEach(() => expect(wrong.splice(0)).toEqual([]));

const see = <T>(js: string) => view.evaluate<T>(js);
const until = async (js: string) => { for (let i = 0; i < 100; i++) { if (await see<boolean>(js).catch(() => false)) return; await Bun.sleep(20); } throw new Error(`It never came: ${js}`); };
/** Chrome may report the page gone while it changes to the next one. What follows proves the next one came. */
const leave = (step: Promise<unknown>) => step.catch((e) => { if (!/navigated or closed/.test(String(e))) throw e; });
// Waits for the new page itself: the navigation can end while the last page still shows.
const go = async (path: string) => { await leave(view.navigate(site.url.origin + path)); await until(`location.pathname + location.search === ${JSON.stringify(path)} && document.readyState === "complete"`); };
/** Opens a page as the signed-in user of this browser. */
const open = (path: string, session: string) => { cookie = session; return go(path); };
const box = (folder: string) => `label:has([value="${folder}"])`;
const ticked = () => see<string>(`[...document.querySelectorAll('[name="folder"]')].filter((b) => b.checked && !b.indeterminate).map((b) => b.value).sort().join(" ")`);
// Waits for the page after the form too: opening the next one while it loads cancels that.
const post = async () => { await until(`document.title === "Sent" && document.readyState === "complete"`); return sent!; };
/** A click that sends a form. */
const send = async (click: Promise<unknown>) => { await leave(click); return post(); };

test("ticking a folder ticks what is inside, any of it can be unticked, and after saving the AI reaches exactly the ticked folders (3.2, 3.5)", async () => {
  const user = await cloud("ticks");
  user.share(["Home"]);
  await open("/folders", user.cookie);
  await view.click(box("Work"));
  expect(await ticked()).toBe("Bills Home Plans Work");
  await view.click(box("Bills"));
  await send(view.click("#share"));
  expect(await user.sees()).toBe("Home Plans Work");
}, 15_000);
test("after saving with nothing ticked the app stays connected and sees nothing (3.1)", async () => {
  const user = await cloud("nothing"), uri = "http://localhost:9/cb", app = await register("Claude", uri);
  user.share(["Home"]);
  await open(consent(app, uri), user.cookie);
  const token = await trade(app, uri, new URL((await send(view.click("[value=allow]"))).to!).searchParams.get("code")!);
  await open("/folders", user.cookie);
  await view.click(box("Home"));
  await send(view.click("#share"));
  expect(reaches(token)).toBe(user.id);
  expect(await user.sees()).toBe("");
}, 15_000);
test("Allow gives a known app access and Deny gives none (4.3)", async () => {
  const user = await cloud("answers"), uri = "https://claude.ai/api/mcp/auth_callback", app = await register("Claude", uri);
  user.share(["Home"]);
  await open(consent(app, uri), user.cookie);
  expect(await see<string>("document.body.innerText")).toContain("claude.ai");
  const denied = new URL((await send(view.click("[value=deny]"))).to!);
  expect([denied.origin + denied.pathname, denied.searchParams.get("code"), denied.searchParams.has("error")]).toEqual([uri, null, true]);
  expect(db.query("SELECT 1 FROM oauth_tokens WHERE account_id = ?").all(user.id)).toEqual([]);
  await open(consent(app, uri), user.cookie);
  expect(reaches(await trade(app, uri, new URL((await send(view.click("[value=allow]"))).to!).searchParams.get("code")!))).toBe(user.id);
}, 15_000);
test("an unknown app's address is the title, and Allow does nothing before the tick (4.4)", async () => {
  const user = await cloud("unknown"), uri = "https://unknown.test/cb", app = await register("Claude", uri);
  user.share(["Home"]);
  await open(consent(app, uri), user.cookie);
  expect(await see<string>(`document.querySelector("h1").textContent`)).toContain("unknown.test");
  // Pressed by script: the browser's own "tick this box" bubble holds up a mouse press.
  await see(`document.querySelector("[value=allow]").click()`);
  await Bun.sleep(150);
  expect(sent).toBeNull();
  // A request sent without the tick, as no browser would, grants nothing.
  const forged = await webRoutes.request("/oauth/authorize", { method: "POST", headers: { Origin: BASE_URL, Cookie: `${WEB_COOKIE}=${user.cookie}` }, body: new URLSearchParams([...new URL(consent(app, uri), BASE_URL).searchParams, ["decision", "allow"], ["folder", "Work"]]) });
  expect([new URL(forged.headers.get("Location")!, BASE_URL).searchParams.get("code"), grants.list(user.id).map((g) => g.folder_id)]).toEqual([null, ["Home"]]);
  await view.click(".trust");
  expect(new URL((await send(view.click("[value=allow]"))).to!).searchParams.get("code")).toBeTruthy();
}, 15_000);
test("one click hands Grok Build, VS Code and LM Studio Peaam's address (61.2)", async () => {
  const user = await cloud("one-click");
  await open("/connect", user.cookie);
  // The link is read, not opened: opening it would start the app.
  await see(`document.addEventListener("click", (e) => { const a = e.target.closest("a"); if (a) { e.preventDefault(); window.handed = a.href; } }, true), 0`);
  await view.click("label:has([value=other])");
  for (const name of ["Grok Build", "VS Code", "LM Studio"]) {
    await see(`window.handed = null, [...document.querySelectorAll("a")].find((a) => a.textContent.trim() === ${JSON.stringify(name)}).scrollIntoView({ block: "center" }), 0`);
    await view.click(`a[href="${await see<string>(`[...document.querySelectorAll("a")].find((a) => a.textContent.trim() === ${JSON.stringify(name)}).getAttribute("href")`)}"]`);
    const href = await see<string>("window.handed"), config = /[?&]config=([^&]+)/.exec(href)?.[1];
    const carried = decodeURIComponent(href) + (config ? Buffer.from(decodeURIComponent(config), "base64").toString() : "");
    expect([name, carried.includes(MCP_URL)]).toEqual([name, true]);
  }
});
test("Settings disconnects one app or one device and the rest stay, and signing out all devices says what is deleted and that the notes stay, then erases (56.1, 57.1, 57.7)", async () => {
  const user = await cloud("leaving"), uris = ["https://claude.ai/api/mcp/auth_callback", "http://localhost:9/cb"];
  user.share(["Home"]);
  const apps = await Promise.all([register("Claude", uris[0]!), register("Other app", uris[1]!)]), tokens: string[] = [];
  for (const [i, app] of apps.entries()) {
    await open(consent(app, uris[i]!), user.cookie);
    tokens.push(await trade(app, uris[i]!, new URL((await send(view.click("[value=allow]"))).to!).searchParams.get("code")!));
  }
  const phone = webSessions.create(user.id), signedIn = async (cookie: string) => (await webRoutes.request("/settings", { headers: { Cookie: `${WEB_COOKIE}=${cookie}`, "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" } })).status === 200;
  expect(await signedIn(phone)).toBe(true);
  const press = async (value: string) => { await open("/settings", user.cookie); await send(see(`document.querySelector('[value="${value}"]').closest("form").querySelector("button").click(), 0`)); };
  await press(apps[0]!);
  expect(tokens.map(reaches)).toEqual([null, user.id]);
  expect(await signedIn(phone)).toBe(true);
  await press(sha256(phone));
  expect([await signedIn(phone), await signedIn(user.cookie), reaches(tokens[1]!)]).toEqual([false, true, user.id]);

  const notes = () => [...user.zone.values()].map((r) => `${r.recordName} ${r.recordChangeTag}`), before = notes();
  await open("/settings", user.cookie);
  // Sign out all devices sits in a folded group.
  await see(`document.querySelector('[data-show="erase"]').closest("details")?.setAttribute("open", ""), 0`);
  await view.click('[data-show="erase"]');
  await until(`!erase.hidden && settings.hidden`);
  const warning = await see<string>("erase.innerText");
  expect(warning).toMatch(/delet|eras|remov/i);
  expect(warning).toMatch(/notes/i);
  expect(warning).toMatch(/stay|remain|keep|untouched|not (be )?deleted/i);
  expect([reaches(tokens[1]!), accounts.get(user.id) !== null]).toEqual([user.id, true]);
  await view.click('#erase [data-show="settings"]');
  await until(`erase.hidden && !settings.hidden`);
  await view.click('[data-show="erase"]');
  await until(`!erase.hidden`);
  await send(view.click('#erase [type="submit"]'));
  expect([reaches(tokens[1]!), await signedIn(user.cookie), accounts.get(user.id), grants.list(user.id)]).toEqual([null, false, null, []]);
  expect(notes()).toEqual(before);
}, 30_000);
test("Settings lists each signed-in device by its kind and last visit (61.1)", async () => {
  const APPLE = "https://pages.test", real = globalThis.fetch, DAY = 86_400_000, now = Date.now();
  const { id } = accounts.upsert({ apple_id: "devices@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: APPLE, trustToken: null, sessionToken: null } }).account;
  grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
  noteIndex.upsertFolder(id, { id: "Ideas", title: "Ideas", parentId: null });
  noteIndex.saveSyncToken(id, "s", true);
  // Apple has nothing new.
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => (String(url).startsWith(APPLE) ? Response.json({ zones: [{ records: [], syncToken: "s", moreComing: false }] }) : real(url, init)), { preconnect: real.preconnect });
  // A browser opens Settings, then its page's script reports the touch points and listens.
  const visit = async (session: string, agent: string, touch: number, ago: number) => {
    setSystemTime(new Date(now - ago));
    const headers = { Cookie: `${WEB_COOKIE}=${session}`, "User-Agent": agent };
    const page = await (await webRoutes.request("/settings", { headers })).text();
    await (await webRoutes.request(`/events?touch=${touch}&zone=Europe%2FKyiv`, { headers })).body!.cancel();
    setSystemTime();
    return page;
  };
  try {
    const [phone, tablet, windows, mac] = [1, 2, 3, 4].map(() => webSessions.create(id)) as [string, string, string, string];
    const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
    await visit(windows, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36", 0, 10 * DAY);
    // The iPad, which calls itself a Mac, first came long before its last visit.
    await visit(tablet, MAC, 5, 12 * DAY);
    await visit(tablet, MAC, 5, 2 * 3_600_000);
    await visit(phone, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", 5, 3 * DAY);
    await visit(mac, MAC, 0, 0);
    const html = await visit(mac, MAC, 0, 0);
    // The same visit tells the time zone, so days are the user's own (8.3).
    expect(zoneOf(id)).toBe("Europe/Kyiv");
    pages["/devices"] = () => html;
    await go("/devices");
    await view.click("details.group summary");
    // The group unfolds before its rows read.
    await until(`document.querySelector('[name="device"]').closest(".row").innerText.trim() !== ""`);
    const rows = await see<string[]>(`[...document.querySelector("details.group").querySelectorAll(".row")].filter((r) => r.querySelector('[name="device"]')).map((r) => r.querySelector(".texts").innerText.replace(/\\s+/g, " "))`);
    expect(rows.length).toBe(4);
    const of = (kind: string) => rows.find((r) => r.startsWith(kind)) ?? `no ${kind} in ${rows.join(" | ")}`;
    // A last visit reads as how long ago or as its date.
    const when = (days: number) => new RegExp(`${days} ?d|${new Date(now - days * DAY).toLocaleDateString()}`);
    expect(of("iPad")).toMatch(/2 ?h/);
    expect(of("iPhone")).toMatch(when(3));
    expect(of("Windows")).toMatch(when(10));
    expect(of("Mac")).toMatch(/this device|just now/i);
  } finally { setSystemTime(); globalThis.fetch = real; }
});
test("with the Apple sign-in expired, Settings still lists the signed-in devices and disconnects one (61.1)", async () => {
  const user = await cloud("expired"), phone = webSessions.create(user.id);
  accounts.markReconnect(user.id);
  const headers = { Origin: BASE_URL, Cookie: `${WEB_COOKIE}=${user.cookie}` };
  const page = await (await webRoutes.request("/settings", { headers })).text();
  expect(page).toContain("Apple sign-in expired");
  expect(page).toContain(`value="${sha256(phone)}"`);
  await webRoutes.request("/logout", { method: "POST", headers, body: new URLSearchParams({ device: sha256(phone) }) });
  expect((await webRoutes.request("/settings", { headers: { Cookie: `${WEB_COOKIE}=${phone}` } })).status).toBe(302);
});
test("with the folder list not rebuilt yet, as after a rollback, and Apple silent, Settings shows the shared folders (61.3)", async () => {
  const user = await cloud("rolled-back");
  user.share(["Home", "Work"]);
  dropIndex(user.id);
  noteIndex.clear(user.id);
  const answer = clouds.get("rolled-back")!;
  clouds.set("rolled-back", () => new Promise(() => {}));
  try {
    const page = await (await webRoutes.request("/settings", { headers: { Cookie: `${WEB_COOKIE}=${user.cookie}` } })).text();
    expect(page).toContain("2 folders");
    expect(page).not.toContain("Nothing shared yet");
    expect(grants.list(user.id).length).toBe(2);
  } finally { clouds.set("rolled-back", answer); }
}, 15_000);
test("Add to Claude on the app's page opens Claude with Peaam's name and address filled in (4.12)", async () => {
  const user = await cloud("add-to-claude");
  await open("/connect", user.cookie);
  await view.click("label:has([value=claude])");
  const links = await see<string[]>(`[...document.querySelectorAll("a")].map((a) => a.href).filter((h) => new URL(h).hostname === "claude.ai")`);
  expect(links.length).toBeGreaterThan(0);
  for (const link of links) expect([...new URL(link).searchParams.values()]).toEqual(expect.arrayContaining(["Peaam", MCP_URL]));
});
test("only Notes is ticked at first, and a second app sees the same folders (3.4)", async () => {
  const APPLE = "https://first.test", real = globalThis.fetch;
  const { id } = accounts.upsert({ apple_id: "first@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: APPLE, trustToken: null, sessionToken: null } }).account;
  for (const [folder, title, parentId] of [["DefaultFolder-CloudKit", "Notes", null], ["Work", "Work", null], ["Plans", "Plans", "Work"], ["Home", "Home", null]] as const) noteIndex.upsertFolder(id, { id: folder, title, parentId });
  noteIndex.saveSyncToken(id, "s", true);
  // Apple has nothing new.
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => (String(url).startsWith(APPLE) ? Response.json({ zones: [{ records: [], syncToken: "s", moreComing: false }] }) : real(url, init)), { preconnect: real.preconnect });
  try {
    const session = webSessions.create(id), first = "https://claude.ai/api/mcp/auth_callback", second = "http://localhost:9/cb";
    await open(consent(await register("Claude", first), first), session);
    expect(await ticked()).toBe("DefaultFolder-CloudKit");
    await view.click(box("Work"));
    await send(view.click("[value=allow]"));
    await open(consent(await register("Other app", second), second), session);
    expect(await ticked()).toBe("DefaultFolder-CloudKit Plans Work");
  } finally { globalThis.fetch = real; }
}, 15_000);
test("every page, signed in and out, leaves only the sign-in cookie and asks nothing of another site (57.8)", async () => {
  const user = await cloud("visitor"), uri = "http://localhost:9/cb", app = await register("Claude", uri);
  user.share(["Home"]);
  const cookies = new Set<string>(), outsiders: string[] = [], shown: string[] = [];
  for (const [path, session] of [["/", ""], [consent(app, uri), ""], ["/settings", ""], ["/", user.cookie], ["/connect", user.cookie], ["/folders", user.cookie], ["/settings", user.cookie], [consent(app, uri), user.cookie]] as const) {
    const res = await webRoutes.request(path, { headers: { Cookie: `${WEB_COOKIE}=${session}` } });
    for (const set of res.headers.getSetCookie()) cookies.add(set.split("=")[0]!);
    if (res.status >= 300) continue;
    await open(path, session);
    await until(`document.readyState === "complete"`);
    await Bun.sleep(100);
    shown.push(path);
    for (const name of await see<string[]>(`document.cookie.split(";").map((c) => c.split("=")[0].trim()).filter(Boolean)`)) cookies.add(name);
    outsiders.push(...await see<string[]>(`[...performance.getEntriesByType("resource").map((e) => e.name), ...[...document.querySelectorAll("script[src], img[src], iframe[src], link[href]:not([rel=canonical])")].map((e) => e.src || e.href)].filter((u) => !u.startsWith(location.origin) && !u.startsWith("data:"))`));
  }
  expect(shown.length).toBeGreaterThanOrEqual(5);
  expect([...cookies].filter((name) => name !== WEB_COOKIE)).toEqual([]);
  expect(outsiders).toEqual([]);
}, 30_000);
