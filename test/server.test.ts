// Starts the real server on data of its own, with made-up accounts and no Apple session: a call that needs Apple stops at "sign in again". Run: bun test
import { dir, KEY } from "./data";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as mupdf from "mupdf";
import sharp from "sharp";
import { lookupHash, sha256 } from "../src/crypto";
import { issueCode } from "../src/oauth";
import { accounts, db, grants, kept, noteIndex, oauth, signinFails, webSessions } from "../src/store";
import { packText } from "../src/core/text";

const root = join(import.meta.dir, "..");
const freePort = () => { const s = Bun.serve({ port: 0, fetch: () => new Response() }), { port } = s; s.stop(true); return port!; };
async function start(script: string, data: string, settings: Record<string, string> = { DATA_DIR: data, DATA_KEY: KEY }) {
  const port = freePort(), log = join(data, `server-${port}.log`), { FILES_URL: _, BASE_URL: __, DATA_KEY: ___, ...env } = process.env;
  const child = Bun.spawn(["bun", script], { cwd: root, env: { ...env, ...settings, PORT: String(port) }, stdout: Bun.file(log), stderr: Bun.file(log) }), url = `http://localhost:${port}`;
  process.on("exit", () => child.kill());
  while (!(await fetch(`${url}/healthz`).catch(() => null))?.ok) { if (child.exitCode !== null) throw new Error(`It did not start: ${readFileSync(log, "utf8")}`); await Bun.sleep(30); }
  return { url, child, log: () => readFileSync(log, "utf8"), stop: () => { child.kill(); return child.exited; } };
}
type Server = Awaited<ReturnType<typeof start>>;
const visit = (s: Server, path: string, cookie?: string, init: RequestInit = {}) => fetch(s.url + path, { redirect: "manual", ...init, headers: { ...(cookie && { Cookie: `web_session=${cookie}` }), ...init.headers } });
const post = (s: Server, path: string, form: Record<string, string>, cookie?: string, Origin = s.url) => visit(s, path, cookie, { method: "POST", body: new URLSearchParams(form), headers: { Origin } });
const rpc = async (s: Server, token: string, method: string, params = {}) => {
  const res = await fetch(`${s.url}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return { status: res.status, body: res.status === 200 ? await res.json() as any : null };
};
const callTool = async (s: Server, token: string, name: string, args = {}) => { const { status, body } = await rpc(s, token, "tools/call", { name, arguments: args }); return `${status} ${body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""}`; };
const account = (apple_id: string) => {
  const { id } = accounts.upsert({ apple_id, dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
  accounts.markReconnect(id);
  return id;
};

let server: Server;
beforeAll(async () => { server = await start("src/server.ts", dir); });
afterAll(() => server.stop());

/** Connects an AI app as it does itself: registers, trades the code of a consent for tokens. */
async function connect(id: string) {
  const uri = "https://claude.ai/api/mcp/auth_callback";
  const app = await (await visit(server, "/oauth/register", undefined, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [uri] }) })).json() as { client_id: string };
  const code = () => issueCode({ client_id: app.client_id, account_id: id, redirect_uri: uri, code_challenge: sha256("secret") });
  const trade = async (code: string, code_verifier = "secret") => { const res = await post(server, "/oauth/token", { grant_type: "authorization_code", client_id: app.client_id, code, redirect_uri: uri, code_verifier }); return { status: res.status, ...(await res.json() as { access_token: string; refresh_token: string }) }; };
  const refresh = async (refresh_token: string) => { const res = await post(server, "/oauth/token", { grant_type: "refresh_token", client_id: app.client_id, refresh_token }); return { status: res.status, ...(await res.json() as { access_token: string; refresh_token: string }) }; };
  return { client: app.client_id, code, trade, refresh };
}

describe("connecting and leaving", () => {
  test("an app connects with a one-time code, and refreshes (4.1)", async () => {
    const id = account("connect@example.test"), app = await connect(id), code = app.code();
    expect((await app.trade(app.code(), "wrong")).status).toBe(400);
    const tokens = await app.trade(code);
    expect(tokens.status).toBe(200);
    expect((await app.trade(code)).status).toBe(400);
    expect((await rpc(server, tokens.access_token, "tools/list")).status).toBe(200);
    const next = await app.refresh(tokens.refresh_token);
    expect((await rpc(server, next.access_token, "tools/list")).status).toBe(200);
    // Played again after its minute, a used token ends the whole chain.
    db.run("UPDATE oauth_tokens SET rotated_at = 0 WHERE token_hash = ?", [sha256(tokens.refresh_token)]);
    expect((await app.refresh(tokens.refresh_token)).status).toBe(400);
    expect((await rpc(server, next.access_token, "tools/list")).status).toBe(401);
  });
  test("a disconnected app loses access on its next call, the other stays (4.5, 56.1)", async () => {
    const id = account("apps@example.test"), cookie = webSessions.create(id), [one, two] = await Promise.all([connect(id), connect(id)]), first = await one.trade(one.code());
    // Apps that register alike share an id, so the second gets its own.
    oauth.saveToken({ token: "other", kind: "access", client_id: "other", account_id: id, scope: "notes", family: "other", ttlMs: 60_000 });
    expect(two.client).toBe(one.client);
    await post(server, "/disconnect", { client: one.client }, cookie);
    expect((await rpc(server, first.access_token, "tools/list")).status).toBe(401);
    expect((await one.refresh(first.refresh_token)).status).toBe(400);
    expect((await rpc(server, "other", "tools/list")).status).toBe(200);
  });
  test("a signed-out browser is out, and the app stays", async () => {
    const id = account("browsers@example.test"), [here, there] = [webSessions.create(id), webSessions.create(id)], app = await connect(id), { access_token } = await app.trade(app.code());
    await post(server, "/logout", { device: sha256(there) }, here);
    expect((await visit(server, "/settings", there)).headers.get("location")).toStartWith("/?next");
    expect((await visit(server, "/settings", here)).status).toBe(200);
    expect((await rpc(server, access_token, "tools/list")).status).toBe(200);
  });
  test("signing out all devices leaves nothing, and only that account goes (57.1)", async () => {
    const id = account("erase@example.test"), other = account("stays@example.test"), cookie = webSessions.create(id), kept2 = webSessions.create(other), app = await connect(id), { access_token } = await app.trade(app.code());
    grants.replace(id, [{ folder_id: "F", include_children: true }]);
    kept.put(id, "version:N:1", "text");
    noteIndex.upsertFolder(id, { id: "F", title: "F", parentId: null });
    await callTool(server, access_token, "search", { query: "x" });
    await post(server, "/erase", {}, cookie);
    expect((await rpc(server, access_token, "tools/list")).status).toBe(401);
    const tables = db.query<{ name: string }, []>("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'account_id'").all().map((t) => t.name);
    expect(tables.length).toBeGreaterThan(7);
    expect(tables.filter((t) => db.query(`SELECT 1 FROM ${t} WHERE account_id = ?`).get(id))).toEqual([]);
    expect(accounts.get(id)).toBeNull();
    expect((await visit(server, "/settings", kept2)).status).toBe(200);
  });
});

describe("two accounts", () => {
  test("one can't end, list or read what the other has (6.1, 6.2)", async () => {
    const [a, b] = [account("a@example.test"), account("b@example.test")], [ca, cb] = [webSessions.create(a), webSessions.create(b)];
    grants.replace(a, [{ folder_id: "A", include_children: true }]);
    grants.replace(b, [{ folder_id: "B", include_children: true }]);
    noteIndex.upsertFolder(a, { id: "A", title: "Zanzibar", parentId: null });
    noteIndex.upsertFolder(b, { id: "B", title: "Lisbon", parentId: null });
    for (const id of [a, b]) noteIndex.saveSyncToken(id, "s", true);
    oauth.saveToken({ token: "a", kind: "access", client_id: "app", account_id: a, scope: "notes", family: "a", ttlMs: 60_000 });
    oauth.saveToken({ token: "b", kind: "access", client_id: "app", account_id: b, scope: "notes", family: "b", ttlMs: 60_000 });
    await post(server, "/logout", { device: sha256(ca) }, cb);
    await post(server, "/disconnect", { client: "app" }, cb);
    expect((await visit(server, "/settings", ca)).status).toBe(200);
    expect((await rpc(server, "a", "tools/list")).status).toBe(200);
    expect((await rpc(server, "b", "tools/list")).status).toBe(401);
    const hello = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } }, text = JSON.stringify((await rpc(server, "a", "initialize", hello)).body);
    expect(text).toContain("Zanzibar");
    expect(text).not.toContain("Lisbon");
    expect(await (await visit(server, "/settings", cb)).text()).not.toContain("Zanzibar");
  });
  test("what they store and ask is unreadable on disk and absent from the log (57.4)", async () => {
    const id = account("private@example.test");
    grants.replace(id, [{ folder_id: "P", include_children: true }]);
    kept.put(id, "version:N:1", "marmalade");
    noteIndex.upsertFolder(id, { id: "P", title: "marmalade", parentId: null });
    noteIndex.upsertNote(id, { id: "N", title: "marmalade", snippet: "marmalade", ...packText("marmalade", []), folderId: "P", modified: 1, created: 1, tag: "1", textTag: "1" });
    oauth.saveToken({ token: "private-token", kind: "access", client_id: "app", account_id: id, scope: "notes", family: "p", ttlMs: 60_000 });
    for (const [name, args] of [["search", { query: "marmalade" }], ["read", { reference: "marmalade" }], ["edit", { reference: "marmalade", markdown: "marmalade" }], ["delete", { references: ["marmalade", "marmalade 2"] }], ["search", { query: ["marmalade"], nope: 1 }]] as const) await callTool(server, "private-token", name, args);
    expect(server.log()).toContain("[call]");
    const files = readdirSync(dir).filter((f) => /^app\.db|\.log$/.test(f)).map((f) => [f, readFileSync(join(dir, f))] as const);
    for (const word of ["marmalade", "private@example.test", "private-token"]) expect(files.filter(([, bytes]) => bytes.includes(word)).map(([f]) => f)).toEqual([]);
  });
});

test("forms from other sites are refused, and sign-in returns only here", async () => {
  const cookie = webSessions.create(account("forms@example.test"));
  for (const path of ["/erase", "/logout", "/disconnect", "/folders", "/oauth/authorize"]) expect((await post(server, path, {}, cookie, "https://evil.test")).status).toBe(403);
  expect((await visit(server, "/auth/start", undefined, { method: "POST", body: "{}", headers: { Origin: "https://evil.test" } })).status).toBe(403);
  expect((await visit(server, "/settings", cookie)).status).toBe(200);
  expect(await (await visit(server, "/?next=//evil.test")).text()).not.toContain("evil.test");
});

test("wrong passwords and too many starts pause only that Apple ID, never others on the same Wi-Fi (1.2, 67.2)", async () => {
  const start = async (accountName?: string) => { const res = await visit(server, "/auth/start", undefined, { method: "POST", body: JSON.stringify({ accountName }), headers: { Origin: server.url, "Content-Type": "application/json" } }); return { status: res.status, error: (await res.json() as { error: string }).error }; };
  signinFails.put(lookupHash("id:paused@example.test"), { count: 0, strikes: 1, until: Date.now() + 15 * 60_000, last: Date.now() });
  expect(await start("Paused@example.test")).toEqual({ status: 429, error: "Too many wrong attempts. Try again in 15 minutes." });
  // From the same address, others still start, however many tried before.
  for (let i = 0; i < 8; i++) expect((await start()).status).toBe(400);
});

describe("tools", () => {
  test("their names and inputs stay the same", async () => {
    oauth.saveToken({ token: "tools", kind: "access", client_id: "app", account_id: account("tools@example.test"), scope: "notes", family: "t", ttlMs: 60_000 });
    const { tools } = (await rpc(server, "tools", "tools/list")).body.result as { tools: { name: string; inputSchema: object }[] };
    // The wording may change, the shape may not. A change meant for users: bun test -u
    const shape = (v: unknown): unknown => (Array.isArray(v) ? v.map(shape) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === "description" && typeof x === "string")).map(([k, x]) => [k, shape(x)])) : v);
    expect(tools.map((t) => ({ name: t.name, input: shape(t.inputSchema) }))).toMatchSnapshot();
  });
  test("AI apps ask to allow only what changes notes: reading is marked safe, deleting and rewriting are marked (4.6)", async () => {
    oauth.saveToken({ token: "hints", kind: "access", client_id: "app", account_id: account("hints@example.test"), scope: "notes", family: "h", ttlMs: 60_000 });
    const { tools } = (await rpc(server, "hints", "tools/list")).body.result as { tools: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }[] };
    const hint = Object.fromEntries(tools.map((t) => [t.name, [t.annotations?.readOnlyHint, t.annotations?.destructiveHint]]));
    for (const name of ["search", "read"]) expect([name, hint[name]]).toEqual([name, [true, false]]);
    for (const name of ["edit", "delete"]) expect([name, hint[name]]).toEqual([name, [false, true]]);
    for (const name of ["create", "move"]) expect([name, hint[name]]).toEqual([name, [false, false]]);
  });
  test("a call without a session at Apple says where to sign in (69.1)", async () => {
    oauth.saveToken({ token: "ended", kind: "access", client_id: "app", account_id: account("ended@example.test"), scope: "notes", family: "e", ttlMs: 60_000 });
    expect(await callTool(server, "ended", "search", { query: "x" })).toContain(`${server.url}/settings`);
  });
});

test("only the real address of a known AI skips the warning (4.4)", async () => {
  const { consentPage } = await import("../src/web/pages");
  const page = (uri: string) => consentPage({ index: { folders: new Map(), notes: new Map(), ready: true, order: new Map() } as any, tree: [], grants: [], revoked: false, building: false, query: {}, client: { client_id: "x", client_name: "Claude", redirect_uris: [uri] }, redirect: new URL(uri) });
  for (const uri of ["https://claude.ai/api/mcp/auth_callback", "https://chatgpt.com/connector/oauth/abc-1", "http://localhost:51/cb"]) expect(page(uri)).toContain("Allow Claude?");
  for (const uri of ["https://claude.ai.evil.test/api/mcp/auth_callback", "https://claude.ai/other", "https://chatgpt.com/connector/oauth/a/b", "https://claude.ai/api/mcp/auth_callback?x=1"]) {
    expect(page(uri)).not.toContain("Allow Claude?");
    expect(page(uri)).toContain('class="trust"');
  }
});

test("many large accounts at once: no call gets stuck (51.3, 67.3)", async () => {
  const data = join(dir, "many"), ACCOUNTS = 10, NOTES = 500, SIZE = 30_000;
  mkdirSync(data);
  // Filled by a process of its own, since the store opens one database per process.
  const fill = Bun.spawnSync(["bun", "-e", `
    const { accounts, oauth, grants, noteIndex, db } = await import("./src/store"), { packText } = await import("./src/core/text");
    const words = "river lantern garden ticket market bridge вулиця храм квиток 温泉 神社 marché".split(" "), text = (n) => { let s = ""; while (s.length < n) s += words[Math.floor(Math.random() * words.length)] + Math.floor(Math.random() * 9999) + " "; return s; };
    const bodies = Array.from({ length: 20 }, () => packText(text(${SIZE}), []));
    for (let a = 0; a < ${ACCOUNTS}; a++) {
      const { id } = accounts.upsert({ apple_id: a + "@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
      accounts.markReconnect(id); grants.replace(id, [{ folder_id: "F", include_children: true }]);
      oauth.saveToken({ token: "t" + a, kind: "access", client_id: "c", account_id: id, scope: "notes", family: "f" + a, ttlMs: 3_600_000 });
      db.transaction(() => { noteIndex.upsertFolder(id, { id: "F", title: "F", parentId: null }); for (let i = 0; i < ${NOTES}; i++) noteIndex.upsertNote(id, { id: "N" + i, title: "t" + i, snippet: "s", ...bodies[i % 20], folderId: "F", modified: i, created: i, tag: "1", textTag: "1" }); noteIndex.saveSyncToken(id, "s", true); })();
    }`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY } });
  expect(fill.stderr.toString()).toBe("");
  const many = await start("src/server.ts", data);
  try {
    const answers = await Promise.all(Array.from({ length: ACCOUNTS * 4 }, (_, i) => callTool(many, `t${i % ACCOUNTS}`, "search", { query: `lantern ${i}` })));
    // Each got past the wait for room, to the step that needs Apple.
    expect(answers.filter((a) => !a.includes("/settings"))).toEqual([]);
    expect(many.child.exitCode).toBeNull();
  } finally { await many.stop(); }
}, 60_000);

// The file server runs as Fly runs it: in production, with none of the main server's settings.
test("damaged, locked and huge files get a clear answer, and the next file opens (58.3)", async () => {
  const files = join(dir, "files");
  mkdirSync(files);
  const pdf = (options: string, page = `BT /F 9 Tf 9 280 Td ${"(Garden ticket for the early market) Tj 0 -12 Td ".repeat(20)}ET`) => {
    const doc = new mupdf.PDFDocument();
    doc.insertPage(-1, doc.addPage([0, 0, 300, 300], 0, doc.addObject({ Font: { F: doc.addSimpleFont(new mupdf.Font("Helvetica")) } }), page));
    return doc.saveToBuffer(options).asUint8Array().slice();
  };
  const good = pdf("");
  // Both hold the same 100 words: a map among its slanting streets, a table in its straight cells.
  const places = Array.from({ length: 100 }, (_, i) => [(i % 10) * 29 + 5, Math.floor(i / 10) * 29 + 9] as const), words = places.map(([x, y], i) => `BT /F 5 Tf ${x} ${y} Td (Harbour${i}) Tj ET`).join(" ");
  writeFileSync(join(files, "map.pdf"), pdf("", places.flatMap(([x, y]) => [`${x} ${y} m ${x + 25} ${y + 12} l S`, `${x} ${y} m ${x + 9} ${y + 25} l S`]).join(" ") + words));
  writeFileSync(join(files, "table.pdf"), pdf("", places.flatMap(([x, y]) => [`${x} ${y} 27 27 re S`, `${x} ${y} m ${x + 27} ${y} l S`]).join(" ") + words));
  writeFileSync(join(files, "good.pdf"), good);
  writeFileSync(join(files, "cut.pdf"), good.slice(0, 60));
  writeFileSync(join(files, "locked.pdf"), pdf("encrypt=aes-256,user-password=secret,owner-password=secret"));
  writeFileSync(join(files, "noise.pdf"), crypto.getRandomValues(new Uint8Array(5000)));
  writeFileSync(join(files, "empty.pdf"), "");
  writeFileSync(join(files, "broken.png"), Buffer.from("89504e470d0a1a0a00000000", "hex"));
  await sharp({ create: { width: 16_000, height: 16_000, channels: 3, background: "#fff" } }).png().toFile(join(files, "huge.png"));
  const web = Bun.serve({ port: 0, fetch: (req) => new Response(Bun.file(join(files, new URL(req.url).pathname))) }), opener = await start("src/files.ts", dir, { NODE_ENV: "production" });
  const open = async (name: string) => {
    const res = await fetch(opener.url, { method: "POST", body: JSON.stringify({ url: `http://localhost:${web.port}/${name}`, id: "X", name, type: name.endsWith("pdf") ? "com.adobe.pdf" : "public.png", own: true, at: "File 1 of 1", room: 50_000, from: 1 }) });
    return (await res.json() as { type: string; text?: string }[]).map((b) => b.text ?? b.type).join(" ");
  };
  try {
    expect(await open("good.pdf")).toContain("Garden ticket");
    expect(await open("map.pdf")).toMatch(/Harbour42[^]*image$/);
    expect(await open("table.pdf")).toMatch(/Harbour42[^]*(?<!image)$/);
    expect(await open("locked.pdf")).toContain("locked with a password");
    for (const name of ["cut.pdf", "noise.pdf", "empty.pdf"]) expect(await open(name)).toContain("could not be opened");
    expect(await open("broken.png")).toContain("could not be decoded");
    expect(await open("huge.png")).toContain("image");
    expect(await open("good.pdf")).toContain("Garden ticket");
  } finally { web.stop(true); await opener.stop(); }
}, 30_000);

test("a database from an older release opens: sign-ins, apps and folder choices stay (74.1)", async () => {
  const data = join(dir, "older");
  mkdirSync(data);
  const fill = Bun.spawnSync(["bun", "-e", `
    const { accounts, oauth, grants, webSessions } = await import("./src/store");
    const { id } = accounts.upsert({ apple_id: "older@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
    accounts.markReconnect(id); grants.replace(id, [{ folder_id: "F", include_children: true }]);
    oauth.saveToken({ token: "older", kind: "access", client_id: "c", account_id: id, scope: "notes", family: "f", ttlMs: 3_600_000 });
    console.log(webSessions.create(id));`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY } }), cookie = fill.stdout.toString().trim();
  expect(fill.stderr.toString()).toBe("");
  // Back to the first release's tables: no reason on a call, no device on a sign-in, another layout of the notes.
  const old = new Database(join(data, "app.db"));
  old.exec("ALTER TABLE calls DROP COLUMN why; ALTER TABLE web_sessions DROP COLUMN device; DROP TABLE idx_notes; CREATE TABLE idx_notes (account_id TEXT, note_id TEXT, text BLOB); UPDATE meta SET value = '10' WHERE key = 'index_schema'");
  old.close();
  const now = await start("src/server.ts", data);
  try {
    expect((await visit(now, "/settings", cookie)).status).toBe(200);
    expect((await rpc(now, "older", "tools/list")).status).toBe(200);
    expect(await callTool(now, "older", "search", { query: "x" })).toContain("/settings");
    const after = new Database(join(data, "app.db"), { readonly: true });
    expect(after.query("SELECT folder_id, include_children FROM grants").all()).toEqual([{ folder_id: "F", include_children: 1 }]);
    after.close();
  } finally { await now.stop(); }
});

test("after a restart for a deploy, the connected AI and the browser go on without signing in again (60.1)", async () => {
  const data = join(dir, "restart");
  mkdirSync(data);
  const fill = Bun.spawnSync(["bun", "-e", `
    const { accounts, oauth, grants, webSessions } = await import("./src/store");
    const { id } = accounts.upsert({ apple_id: "restart@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
    accounts.markReconnect(id); grants.replace(id, [{ folder_id: "F", include_children: true }]);
    oauth.saveToken({ token: "restart", kind: "access", client_id: "c", account_id: id, scope: "notes", family: "f", ttlMs: 3_600_000 });
    console.log(webSessions.create(id));`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY } }), cookie = fill.stdout.toString().trim();
  expect(fill.stderr.toString()).toBe("");
  const before = await start("src/server.ts", data);
  expect((await rpc(before, "restart", "tools/list")).status).toBe(200);
  await before.stop();
  const after = await start("src/server.ts", data);
  try {
    expect((await rpc(after, "restart", "tools/list")).status).toBe(200);
    expect((await visit(after, "/settings", cookie)).status).toBe(200);
  } finally { await after.stop(); }
});

test("a fresh install set up as the README says takes an AI app, with no plans (66.1)", async () => {
  const data = join(dir, "fresh"), BASE_URL = "https://notes.example.test", uri = "https://claude.ai/api/mcp/auth_callback";
  mkdirSync(data);
  const own = await start("src/server.ts", data, { NODE_ENV: "production", BASE_URL, DATA_KEY: KEY, DATA_DIR: data });
  try {
    expect(await (await visit(own, "/healthz")).text()).toBe("ok");
    const home = await visit(own, "/");
    expect(home.status).toBe(200);
    expect(await home.text()).not.toMatch(/pricing|per month|\/mo\b|subscri|upgrade|free trial/i);
    const refused = await visit(own, "/mcp", undefined, { method: "POST" });
    expect([refused.status, refused.headers.get("www-authenticate")]).toEqual([401, expect.stringContaining(BASE_URL)]);
    const app = await (await visit(own, "/oauth/register", undefined, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [uri] }) })).json() as { client_id: string };
    // The user's sign-in at Apple and Allow are stood in for, then the app trades its code.
    const fill = Bun.spawnSync(["bun", "-e", `
      const { accounts } = await import("./src/store"), { issueCode } = await import("./src/oauth"), { sha256 } = await import("./src/crypto");
      const { id } = accounts.upsert({ apple_id: "fresh@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
      accounts.markReconnect(id);
      console.log(issueCode({ client_id: "${app.client_id}", account_id: id, redirect_uri: "${uri}", code_challenge: sha256("secret") }));`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY } });
    expect(fill.stderr.toString()).toBe("");
    const traded = await visit(own, "/oauth/token", undefined, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: app.client_id, code: fill.stdout.toString().trim(), redirect_uri: uri, code_verifier: "secret" }) });
    expect(traded.status).toBe(200);
    const { access_token } = await traded.json() as { access_token: string }, listed = await rpc(own, access_token, "tools/list");
    expect((listed.body.result.tools as { name: string }[]).map((t) => t.name).sort()).toEqual(["create", "delete", "edit", "move", "read", "search"]);
  } finally { await own.stop(); }
});

test.todo("Sign in with an Apple ID. Account locked, or 3 devices signed in: the message names that reason (1.5)", () => {});
test.todo("Sign in with an Apple ID. Apple asks to accept new terms: says where to accept, folder choices stay (1.6)", () => {});
test.todo("Turn on iCloud web access. Access is off: A screen shows how to turn it on (2.1)", () => {});
test.todo("Connect an AI app. Signed in already: only Allow is asked (4.2)", () => {});
test.todo("\"Do it to all my notes\". The call limit is reached: says how long to wait, then goes on (47.3)", () => {});
test.todo("Always on. A scheduled task at night: done while devices sleep (48.1)", () => {});
test.todo("Many sign-ins on launch day ★. 50 people sign in within an hour: each gets in, or sees when to try again (?) (67.1)", () => {});
test.todo("A bad release or a lost disk. Restore yesterday's copy of the disk: browsers stay signed in, AI apps sign in again once, notes made since are found (74.2)", () => {});
