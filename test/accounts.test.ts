// What Peaam keeps about a user, how long, and what a log or report leaves out, asked of the running service. Apple's storage is a store in memory. Run: bun test
import { dir, KEY } from "./data";
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { alert, hearAlerts, scrub } from "../src/alert";
import type { Fault } from "../src/addon";
import { BASE_URL, WEB_COOKIE } from "../src/config";
import { keepVersion } from "../src/core/versions";
import { sha256 } from "../src/crypto";
import { handleMcp } from "../src/mcp";
import { issueCode, oauthRoutes } from "../src/oauth";
import { accounts, db, grants, kept, noteIndex, oauth, signinFails, webSessions } from "../src/store";
import { webRoutes } from "../src/web/routes";

const DAY = 24 * 60 * 60 * 1000, root = join(import.meta.dir, "..");
const freePort = () => { const s = Bun.serve({ port: 0, fetch: () => new Response() }), { port } = s; s.stop(true); return port!; };
async function start(script: string, data: string, settings: Record<string, string> = { DATA_DIR: data, DATA_KEY: KEY }) {
  const port = freePort(), log = join(data, `server-${port}.log`), { FILES_URL: _, BASE_URL: __, DATA_KEY: ___, ...env } = process.env;
  const child = Bun.spawn(["bun", script], { cwd: root, env: { ...env, ...settings, PORT: String(port) }, stdout: Bun.file(log), stderr: Bun.file(log) }), url = `http://localhost:${port}`;
  process.on("exit", () => child.kill());
  while (!(await fetch(`${url}/healthz`).catch(() => null))?.ok) { if (child.exitCode !== null) throw new Error(`It did not start: ${readFileSync(log, "utf8")}`); await Bun.sleep(30); }
  return { url, child, log: () => readFileSync(log, "utf8"), stop: () => { child.kill(); return child.exited; } };
}
type Server = Awaited<ReturnType<typeof start>>;
/** The service with its hourly clean-up run every tenth of a second. */
const sweeping = () => {
  const script = join(dir, "sweeping.ts");
  writeFileSync(script, `const every = setInterval; globalThis.setInterval = ((f, ms) => every(f, Math.min(ms, 100))) as typeof setInterval; await import(${JSON.stringify(join(root, "src/server.ts"))});`);
  return start(script, dir);
};
const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(25); expect(done()).toBe(true); };

const APPLE = "https://accounts.test", real = globalThis.fetch;
type Stored = { recordName: string; recordType?: string; recordChangeTag: string; fields: Record<string, any> };
const clouds = new Map<string, (operation: string, body: any) => unknown>();
const signIn = (name: string, vault = "v") => accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault, state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/${name}`, trustToken: null, sessionToken: null } }).account.id;
const rpc = async (id: string, method: string, params: object) => ((await (await handleMcp(new Request(`${BASE_URL}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), id)).json()) as any).result;
const call = async (id: string, name: string, args: object) => { const res = await rpc(id, "tools/call", { name, arguments: args }); return { text: (res.content as { text?: string }[]).map((c) => c.text ?? "").join("\n"), error: !!res.isError }; };

/** An account with one shared folder, whose notes live in memory. */
function cloud(name: string, folder = "Trips") {
  const zone = new Map<string, Stored>();
  let seq = 0;
  const put = (recordName: string, recordType: string, fields: Record<string, any>) => zone.set(recordName, { recordName, recordType, fields, recordChangeTag: String(++seq) }).get(recordName)!;
  put(folder, "Folder", { TitleEncrypted: { value: Buffer.from(folder).toString("base64") } });
  clouds.set(name, (operation, body) => {
    if (operation === "records/lookup") return { records: body.records.flatMap((r: Stored) => zone.get(r.recordName) ?? []) };
    if (operation === "records/modify") return { records: body.operations.map(({ record }: { record: Stored }) => put(record.recordName, record.recordType ?? zone.get(record.recordName)!.recordType!, { ...zone.get(record.recordName)?.fields, ...record.fields })) };
    return { zones: [{ records: [...zone.values()].filter((r) => Number(r.recordChangeTag) > Number(body.zones[0].syncToken ?? 0)), syncToken: String(seq), moreComing: false }] };
  });
  const id = signIn(name);
  grants.replace(id, [{ folder_id: folder, include_children: true }]);
  const create = async (markdown: string) => { const made = await call(id, "create", { folder: `folder:${folder}`, markdown }); return { note: `note:${/note:([0-9A-Fa-f-]{36})/.exec(made.text)![1]}`, said: made.text }; };
  return { id, create, zone };
}

/** Connects an AI app as it does itself: registers, and trades the code of a consent for a token. */
async function connect(id: string) {
  const uri = "https://claude.ai/api/mcp/auth_callback";
  const app = await (await oauthRoutes.request("/register", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [uri] }) })).json() as { client_id: string };
  const code = issueCode({ client_id: app.client_id, account_id: id, redirect_uri: uri, code_challenge: sha256("secret") });
  return ((await (await oauthRoutes.request("/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: app.client_id, code, redirect_uri: uri, code_verifier: "secret" }) })).json()) as { access_token: string }).access_token;
}
const status = async (s: Server, token: string) => (await fetch(`${s.url}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status;
const settings = (s: Server, cookie: string) => fetch(`${s.url}/settings`, { redirect: "manual", headers: { Cookie: `${WEB_COOKIE}=${cookie}` } });
const holds = (id: string) => db.query<{ name: string }, []>("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'account_id'").all().map((t) => t.name).filter((t) => db.query(`SELECT 1 FROM ${t} WHERE account_id = ?`).get(id));

let server: Server;
beforeAll(async () => {
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    const at = String(url);
    if (!at.startsWith(APPLE)) return real(url, init);
    return Response.json(clouds.get(new URL(at).pathname.split("/")[1]!)!(/private\/([^?]+)/.exec(at)![1]!, JSON.parse(String(init!.body))));
  }, { preconnect: real.preconnect });
  server = await start("src/server.ts", dir);
});
afterAll(async () => { globalThis.fetch = real; await server.stop(); });

describe("time", () => {
  afterEach(() => { setSystemTime(); });
  const ago = (ms: number) => setSystemTime(new Date(Date.now() - ms));
  const back = (ms: number) => { setSystemTime(); ago(ms); };

  test("after 30 idle days nothing of an account is left and its browser and app are refused, and a visit starts the days over (57.2)", async () => {
    ago(31 * DAY);
    const [idle, used] = [signIn("idle"), signIn("used")];
    for (const id of [idle, used]) {
      accounts.markReconnect(id);
      oauth.saveToken({ token: `idle-${id}`, kind: "access", client_id: "app", account_id: id, scope: "notes", family: id, ttlMs: 60 * DAY });
      grants.replace(id, [{ folder_id: "F", include_children: true }]);
      noteIndex.upsertFolder(id, { id: "F", title: "F", parentId: null });
      kept.put(id, "tags", "all");
    }
    const cookie = webSessions.create(idle);
    back(29 * DAY);
    const usedCookie = webSessions.create(used);
    setSystemTime();
    expect((await settings(server, usedCookie)).status).toBe(200);
    const swept = await sweeping();
    try {
      await until(() => !accounts.get(idle));
      expect([await status(swept, `idle-${idle}`), (await settings(swept, cookie)).status, holds(idle)]).toEqual([401, 302, []]);
      expect([await status(swept, `idle-${used}`), (await settings(swept, usedCookie)).status]).toEqual([200, 200]);
    } finally { await swept.stop(); }
  }, 20_000);

  test("a browser stays signed in 30 days from its last visit, and after 31 signs in again (1.11)", async () => {
    const later = (ms: number) => setSystemTime(new Date(Date.now() + ms));
    const id = signIn("browser"), cookie = webSessions.create(id);
    accounts.markReconnect(id);
    const visit = () => webRoutes.request("/settings", { headers: { Cookie: `${WEB_COOKIE}=${cookie}` } });
    for (const days of [29, 29]) {
      later(days * DAY);
      const page = await visit();
      expect(page.headers.get("set-cookie")).toContain(`Max-Age=${30 * DAY / 1000}`);
      expect(await page.text()).toContain("browser@example.test");
    }
    later(31 * DAY);
    const out = await visit();
    expect([out.status, out.headers.get("location")]).toEqual([302, "/?next=%2Fsettings"]);
  });

  test("after 7 days an earlier version is said to be gone, and after 1 hour an app's token is refused (32.3)", async () => {
    const user = cloud("versions");
    const made = async (days: number, word: string) => {
      back(days * DAY);
      const { note } = await user.create(`# Jam ${days}\n${word}`);
      back(days * DAY - 60_000);
      const times = (await call(user.id, "edit", { reference: note, edits: [{ old: word, new: "plum" }] })).text.match(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g)!;
      setSystemTime();
      return { note, times };
    };
    const old = await made(8, "marmalade"), fresh = await made(6, "quince");
    const versions = async (v: typeof old) => Promise.all(v.times.map((history) => call(user.id, "read", { reference: v.note, history })));
    expect((await versions(fresh)).some((r) => r.text.includes("quince"))).toBe(true);
    for (const reply of await versions(old)) {
      expect(reply.text).not.toContain("marmalade");
      expect(reply.text).toMatch(/gone|no longer|older than|no (kept |earlier )?version/i);
    }
    ago(61 * 60_000);
    const ended = await connect(user.id);
    back(59 * 60_000);
    const alive = await connect(user.id);
    setSystemTime();
    expect([await status(server, ended), await status(server, alive)]).toEqual([401, 200]);
  });

  test("the call log and the count of requests to Apple stay 90 days, failed sign-in counts 1 day, and nothing of an erased account comes back (57.6)", async () => {
    const [old, recent, erased] = [cloud("old"), cloud("recent"), cloud("erased")];
    for (const [user, days] of [[old, 91], [recent, 89], [erased, 1]] as const) {
      back(days * DAY);
      await call(user.id, "search", {});
      setSystemTime();
      accounts.touch(user.id);
    }
    signinFails.put("swept", { count: 1, strikes: 0, until: 0, last: Date.now() - 2 * DAY });
    const rows = (id: string) => ["calls", "apple_requests"].map((t) => db.query<{ n: number }, [string]>(`SELECT count(*) n FROM ${t} WHERE account_id = ?`).get(id)!.n > 0);
    await until(() => [old, recent, erased].every((u) => rows(u.id).every(Boolean)));
    expect((await webRoutes.request("/erase", { method: "POST", headers: { Origin: BASE_URL, Cookie: `${WEB_COOKIE}=${webSessions.create(erased.id)}` } })).status).toBeLessThan(400);
    const swept = await sweeping();
    try {
      await until(() => !rows(old.id).some(Boolean));
      await Bun.sleep(300);
      expect([rows(recent.id), holds(erased.id), signinFails.get("swept")]).toEqual([[true, true], [], null]);
    } finally { await swept.stop(); }
  }, 20_000);
});

describe("storage", () => {
  test("past 50 MB the oldest versions go first, the newest restores exactly, and settings stay", async () => {
    const user = cloud("full"), { note } = await user.create("# Log\nfirst words"), TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g;
    const edit = async (old: string, next: string) => (await call(user.id, "edit", { reference: note, edits: [{ old, new: next }] })).text.match(TIME)!;
    const read = async (history?: string) => (await call(user.id, "read", { reference: note, history })).text;
    const [first] = await edit("first words", "second words");
    expect(await read(true as any)).toContain(first!);
    const big = randomBytes(5 * 1024 * 1024).toString("base64");
    for (let i = 0; i < 11; i++) keepVersion(user.id, note.slice(5), `# Log\n${i} ${big}`, "edited here", { record: user.zone.get(note.slice(5)), related: new Map() } as any);
    const times = await edit("second words", "last words"), newest = (await Promise.all(times.map(async (t) => [t, await read(t)] as const))).find(([, text]) => text.includes("last words"))![0];
    await edit("last words", "other words");
    expect(await read(true as any)).not.toContain(first!);
    expect((await call(user.id, "edit", { reference: note, restore: newest })).error).toBe(false);
    const now = await read();
    expect([now.includes("last words"), now.includes("other words"), now.includes("second words")]).toEqual([true, false, false]);
    expect((await settings(server, webSessions.create(user.id))).status).toBe(200);
    expect((await call(user.id, "search", {})).text).toContain("Trips");
  }, 30_000);

  test("after Apple ends the sign-in and the user signs in again, the same app goes on (69.2)", async () => {
    const user = cloud("again"), token = await connect(user.id);
    accounts.markReconnect(user.id);
    expect((await call(user.id, "search", {})).text).toContain("/settings");
    signIn("again");
    const found = await call(user.id, "search", {});
    expect([await status(server, token), found.error, found.text.includes("Trips")]).toEqual([200, false, true]);
  });

  test("a new Apple password starts fresh: the browser and apps are refused, folder choices stay (57.3)", async () => {
    const user = cloud("password"), token = await connect(user.id), cookie = webSessions.create(user.id);
    expect([await status(server, token), (await settings(server, cookie)).status]).toEqual([200, 200]);
    signIn("password", "new");
    expect([await status(server, token), (await settings(server, cookie)).status]).toEqual([401, 302]);
    expect(await status(server, await connect(user.id))).toBe(200);
    expect((await call(user.id, "search", {})).text).toContain("Trips");
  });
});

test("no log line or sent report holds a title, text, name, path or email, and a fault leaves without quoted words and addresses (57.4, 65.2)", async () => {
  const said: string[] = [], spies = (["log", "info", "warn", "error"] as const).map((k) => spyOn(console, k).mockImplementation((...line) => void said.push(line.join(" "))));
  const user = cloud("leaky", "quokkafolder");
  try {
    const { note } = await user.create("# zanzibartitle\nmarmaladetext");
    for (const [name, args] of [["search", { query: "marmaladetext" }], ["read", { reference: "zanzibartitle" }], ["read", { reference: "quokkafolder/ocelotname" }], ["edit", { reference: note, edits: [{ old: "pelicantext", new: "walrustext" }] }], ["move", { references: note, folder: "walrusfolder/ocelotname" }], ["search", { query: ["marmaladetext"], nope: 1 }]] as const) await call(user.id, name, args);
  } finally { spies.forEach((s) => s.mockRestore()); }
  const addon = join(dir, "addon.js"), sent = join(dir, "report.json"), token = await connect(user.id);
  writeFileSync(addon, `export default () => ({ visit: async () => null, handle: async () => new Response(null, { status: 404 }), access: () => null, report: async (user, report) => { await Bun.write(${JSON.stringify(sent)}, JSON.stringify(report)); return "sent"; } });`);
  const host = await start("src/server.ts", dir);
  rmSync(addon);
  try {
    const ask = (name: string, args: object) => fetch(`${host.url}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    // A report lists the calls this run of the service has seen. These stop at "sign in again".
    accounts.markReconnect(user.id);
    await ask("search", { query: "marmaladetext" });
    await ask("edit", { reference: "zanzibartitle", edits: [{ old: "pelicantext", new: "walrustext" }] });
    await ask("report_problem", { kind: "bug", summary: "Search keeps failing" });
    const report = readFileSync(sent, "utf8"), log = said.join("\n") + host.log();
    expect(report).toContain("edit");
    expect(said.join("\n")).toContain("[call]");
    const words = /zanzibartitle|marmaladetext|pelicantext|walrus|quokkafolder|ocelotname|leaky@example\.test/gi;
    expect([report.match(words), log.match(words)]).toEqual([null, null]);
  } finally { await host.stop(); rmSync(sent, { force: true }); }
  // Right after a restart, as after a deploy, a report still carries the calls made before it.
  writeFileSync(addon, `export default () => ({ visit: async () => null, handle: async () => new Response(null, { status: 404 }), access: () => null, report: async (user, report) => { await Bun.write(${JSON.stringify(sent)}, JSON.stringify(report)); return "sent"; } });`);
  const restarted = await start("src/server.ts", dir);
  rmSync(addon);
  try {
    await fetch(`${restarted.url}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "report_problem", arguments: { kind: "bug", summary: "Still failing" } } }) });
    const { calls } = JSON.parse(readFileSync(sent, "utf8")) as { calls: string[] };
    expect([calls.some((c) => / edit \d+ms /.test(c)), calls.length <= 20]).toEqual([true, true]);
  } finally { await restarted.stop(); rmSync(sent, { force: true }); }
  const heard: Fault[] = [];
  hearAlerts((f) => heard.push(f));
  alert("read", new Error(`Note "zanzibar plan" of 'zanzibar' and “zanzibar” for zanzibar@example.test failed`));
  hearAlerts(undefined);
  expect(heard).toHaveLength(1);
  expect(JSON.stringify(heard)).not.toContain("zanzibar");
  expect(scrub("Apple answered 503")).toBe("Apple answered 503");
}, 20_000);

test("when Apple asks to accept new terms, the pages and the AI say where, and folder choices stay (1.6)", async () => {
  const user = cloud("terms"), cookie = webSessions.create(user.id);
  await user.create("# Ferry\nBoard at nine");
  const chosen = grants.list(user.id);
  // What Peaam holds once Apple has asked.
  accounts.markTerms(user.id);
  const page = await settings(server, cookie), said = await page.text();
  expect(page.status).toBe(200);
  expect(said).toMatch(/icloud\.com/i);
  expect(said).toMatch(/terms/i);
  const reply = await call(user.id, "search", {});
  expect([reply.error, reply.text.includes("/settings"), reply.text.includes("Board at nine")]).toEqual([true, true, false]);
  expect(grants.list(user.id)).toEqual(chosen);
  accounts.markConnected(user.id);
  expect((await call(user.id, "search", { query: "ferry" })).text).toContain("Board at nine");
});
