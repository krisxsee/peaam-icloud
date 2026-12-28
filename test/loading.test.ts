// The first chat, files, Apple being away and dates, on a store in memory that stands in for Apple's storage. Run: bun test
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import * as format from "../src/apple/codec/formatReconcile";
import { buildInitialNoteDocument, encodeNoteDocument } from "../src/apple/codec/noteDocument";
import { WEB_COOKIE } from "../src/config";
import { handleMcp } from "../src/mcp";
import { tellNext } from "../src/later";
import { accounts, grants, webSessions } from "../src/store";
import { webRoutes } from "../src/web/routes";

type Stored = { recordName: string; recordType: string; recordChangeTag: string; fields: Record<string, any> };
const real = globalThis.fetch, APPLE = "https://loading.test";
/** One account's records. Its change feed gives those up to `upTo`, and waits for `release` to go on. */
class Store {
  records = new Map<string, Stored>();
  last = 0;
  upTo = Infinity;
  delay = 0;
  private gate = Promise.withResolvers<void>();
  put(r: Omit<Stored, "recordChangeTag">) { const now = { ...r, recordChangeTag: String(++this.last) }; this.records.set(r.recordName, now); return now; }
  release(upTo = Infinity) { this.upTo = upTo; this.gate.resolve(); this.gate = Promise.withResolvers(); }
  folder(name: string, parent?: string, id = name) { this.put({ recordName: id, recordType: "Folder", fields: { TitleEncrypted: { value: Buffer.from(name).toString("base64") }, ...(parent && { ParentFolder: { value: { recordName: parent } } }) } }); }
  /** A note written on a phone. */
  note(folder: string, title: string, body: string, modified = Date.parse("2026-01-01T00:00:00Z")) {
    const id = crypto.randomUUID().toUpperCase(), text = (t: string) => ({ value: Buffer.from(t).toString("base64") }), ref = { recordName: folder };
    this.put({ recordName: id, recordType: "Note", fields: { TitleEncrypted: text(title), SnippetEncrypted: text(body), TextDataEncrypted: { value: gzipSync(encodeNoteDocument(buildInitialNoteDocument(`${title}\n${body}`, new Uint8Array(16).fill(4)))).toString("base64") }, Folder: { value: ref }, Folders: { value: [ref] }, CreationDate: { value: modified }, ModificationDate: { value: modified }, Deleted: { value: 0 } } });
    return id;
  }
  of(type: string) { return [...this.records.values()].filter((r) => r.recordType === type); }
  async answer(operation: string, body: any): Promise<unknown> {
    if (this.delay) await new Promise((done) => setTimeout(done, this.delay));
    if (operation === "records/lookup") return { records: body.records.map(({ recordName }: Stored) => this.records.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) };
    if (operation === "assets/upload") return { tokens: body.tokens.map((t: object) => ({ ...t, url: `${APPLE}/upload` })) };
    if (operation === "records/modify") return { records: body.operations.map(({ record }: { record: Stored }) => this.put(record)) };
    const since = Number(body.zones[0].syncToken ?? 0);
    while (since >= this.upTo) await this.gate.promise;
    const to = Math.min(this.upTo, this.last);
    return { zones: [{ records: [...this.records.values()].filter((r) => Number(r.recordChangeTag) > since && Number(r.recordChangeTag) <= to), syncToken: String(to), moreComing: to < this.last }] };
  }
}
const stores = new Map<string, Store>();
/** A signed-in account with its own records, the folders it shares, and the AI's tools on it. */
function account(name: string, shared: string[]) {
  const store = new Store();
  stores.set(name, store);
  for (const [folder, parent] of [["Projects"], ["Ideas"], ["Secret"]] as [string, string?][]) store.folder(folder, parent);
  const id = accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/${name}`, trustToken: null, sessionToken: null } }).account.id;
  grants.replace(id, shared.map((folder_id) => ({ folder_id, include_children: true })));
  const ask = async (method: string, params: object) => ((await (await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), id)).json()) as any).result;
  const call = async (tool: string, args: object) => JSON.stringify(await ask("tools/call", { name: tool, arguments: args }));
  return { id, store, ask, call };
}
const noteIn = (reply: string) => `note:${/note:([0-9A-F-]{36})/.exec(reply)![1]}`;

// A call's wait for a large account, in a tenth of its time.
const sleep = Bun.sleep, wait = spyOn(Bun, "sleep").mockImplementation((ms) => sleep(Number(ms) / 10));
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
beforeAll(() => {
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    if (String(url) === `${APPLE}/upload`) return Response.json({ singleFile: { receipt: "r", fileChecksum: "c", size: 1 } });
    if (!String(url).startsWith(APPLE)) return real(url, init);
    return Response.json(await stores.get(new URL(String(url)).pathname.split("/")[1]!)!.answer(/private\/([^?]+)/.exec(String(url))![1]!, JSON.parse(String(init!.body))));
  }, { preconnect: real.preconnect });
});
afterAll(() => { wait.mockRestore(); for (const s of stores.values()) s.release(); globalThis.fetch = real; });

test("while a large account loads, AI hears how far it is, saves notes, and makes no second copy of a folder (5.1, 5.2, 5.4)", async () => {
  const { store, ask, call } = account("large", ["Projects", "Ideas"]);
  for (let i = 0; i < 37; i++) store.note("Ideas", `Early ${i}`, "Soup");
  const first = store.last;
  for (let i = 0; i < 54; i++) store.note("Ideas", `Middle ${i}`, "Soup");
  const second = store.last;
  store.folder("Test", "Projects");
  for (let i = 0; i < 40; i++) store.note("Ideas", `Late ${i}`, "Soup");
  store.upTo = first;
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  const early = await call("search", {});
  for (const said of ["Early ", "Projects", "Ideas"]) expect(early).toContain(said);
  for (const said of ["Middle ", "Late ", "Secret"]) expect(early).not.toContain(said);
  expect(early).toMatch(/\b37\b/);
  // Test is in Projects, and hasn't come yet.
  const refused = () => call("create", { folder: "Projects/Test", markdown: "# Sweden\nPack" }), before = await refused();
  store.release(second);
  await pause(300);
  expect(await call("search", {})).toMatch(/\b91\b/);
  const made = await call("create", { folder: "Projects", markdown: "# Norway\nPack" });
  expect(made).not.toContain("isError");
  await pause(100);
  expect(store.records.has(noteIn(made).slice(5))).toBe(true);
  // The refusal says how far the loading is, so it moves on as more comes.
  const into = await refused();
  for (const said of ["isError", "Projects", "Ideas"]) expect(into).toContain(said);
  expect(into).not.toContain("Secret");
  expect(into).toMatch(/\d/);
  expect(into).not.toBe(before);
  expect(store.of("Folder").length).toBe(4);
  store.release();
  await pause(300);
  expect(await call("create", { folder: "Projects/Test", markdown: "# Sweden\nPack" })).not.toContain("isError");
  expect(store.of("Folder").length).toBe(4);
}, 30_000);

test("in an empty account the first note still lands (5.3)", async () => {
  const { store, call } = account("empty", []);
  store.records.clear();
  store.folder("Notes", undefined, "DefaultFolder-CloudKit");
  const { id } = accounts.upsert({ apple_id: "empty@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/empty`, trustToken: null, sessionToken: null } }).account;
  grants.replace(id, [{ folder_id: "DefaultFolder-CloudKit", include_children: true }]);
  const made = await call("create", { markdown: "# Norway\nPack the boots" });
  expect(made).not.toContain("isError");
  expect(await call("read", { reference: noteIn(made) })).toContain("Pack the boots");
  expect(await call("search", { query: "Norway" })).toContain("Pack the boots");
  expect(store.of("Note").length).toBe(1);
});

test("an account that loads within a call's wait is answered whole", async () => {
  const { store, call } = account("small", ["Ideas"]);
  store.note("Ideas", "Norway early", "Soup");
  const first = store.last;
  store.note("Ideas", "Norway late", "Soup");
  store.upTo = first;
  setTimeout(() => store.release(), 300);
  const found = await call("search", { query: "Norway" });
  for (const said of ["Norway early", "Norway late"]) expect(found).toContain(said);
});

test("with nothing shared, AI stays connected and sees nothing, also while the account loads (3.1)", async () => {
  const { store, ask, call } = account("nothing-shared", []);
  const note = `note:${store.note("Ideas", "Norway", "Pack the boots")}`;
  store.upTo = 0;
  const records = () => JSON.stringify([...store.records.values()]), before = records();
  await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  expect((await ask("tools/list", {})).tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(["search", "read", "create", "edit", "move", "delete"]));
  const t0 = performance.now(), first = await call("search", { query: "Norway" });
  // Said with no wait for the account to load.
  expect(performance.now() - t0).toBeLessThan(900);
  // A link to where folders are picked.
  expect(first).toMatch(/https?:\/\//);
  expect(first).toMatch(/shared/i);
  for (const [tool, args] of [["search", {}], ["read", { reference: note }], ["read", { reference: "Norway" }], ["create", { folder: "Ideas", markdown: "# Sweden" }], ["edit", { reference: note, edits: [{ new: "Written" }] }], ["move", { reference: note, folder: "Projects" }], ["delete", { reference: note }]] as const) {
    const reply = await call(tool, args);
    expect([tool, reply.includes("Pack the boots")]).toEqual([tool, false]);
  }
  expect(records()).toBe(before);
}, 30_000);

test("a note asked for by its title comes without the text of other notes", async () => {
  const { call } = account("named", ["Ideas"]);
  const made = await call("create", { folder: "Ideas", notes: ["# Monday team meeting\nRoom 4 at ten", "# Lab results\nIn Monday team meeting add zebra"] });
  expect(made).not.toContain("isError");
  const found = await call("search", { query: "monday team meeting rules" });
  for (const said of ["Room 4 at ten", "Lab results"]) expect(found).toContain(said);
  expect(found).not.toContain("zebra");
  const read = await call("read", { reference: "Monday team meeting" });
  for (const said of ["Room 4 at ten", "Lab results"]) expect(read).toContain(said);
  expect(read).not.toContain("zebra");
  // Asked by topic, both come with their text.
  const topic = await call("search", { query: "monday" });
  for (const said of ["Room 4 at ten", "zebra"]) expect(topic).toContain(said);
});

test("a new address for a file that failed to download attaches it: in an edit, as a plain link and in a rewrite (35.1, 34.1)", async () => {
  const { store, call } = account("dead", ["Ideas"]), dead = (n: number) => `https://10.0.0.1/${n}.pdf`, good = (n: number) => `https://93.184.215.14/${n}.pdf`;
  // The working site, at a public address, answers inside the test.
  const pdf = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");
  const site = spyOn(https, "request").mockImplementation(((_url: URL, _options: unknown, answered: (res: Readable) => void) => ({ on() {}, end: () => answered(Object.assign(Readable.from([pdf]), { statusCode: 200, headers: { "content-type": "application/pdf" } })) })) as any);
  try {
    const note = async (n: number) => {
      const made = await call("create", { folder: "Ideas", markdown: `# Ferry ${n}\n![Tickets.pdf](${dead(n)})\n[Site](${dead(7)})` });
      expect(made).toContain(dead(n));
      const reference = noteIn(made);
      return { reference, read: async () => await call("read", { reference, attachments: false }) };
    };
    const [a, b, c] = [await note(1), await note(2), await note(3)];
    const attached = /!\[Tickets\.pdf\]\(attachment:[0-9A-F-]{36}/;
    await call("edit", { reference: a.reference, edits: [{ old: dead(1), new: good(1) }] });
    await call("edit", { reference: b.reference, edits: [{ old: `![Tickets.pdf](${dead(2)})`, new: `[Tickets.pdf](${good(2)})` }] });
    await call("edit", { reference: c.reference, markdown: `# Ferry 3\nBoard at nine\n[Tickets.pdf](${good(3)})\n[Site](${dead(7)})` });
    for (const [way, { read }] of [["edit", a], ["plain link", b], ["rewrite", c]] as const) expect([way, await read()]).toEqual([way, expect.stringMatching(attached)]);
    expect(store.of("Media").length).toBe(3);
    // A new address that fails too stays a link, and the reply names it.
    const d = await note(4), still = await call("edit", { reference: d.reference, edits: [{ old: dead(4), new: dead(5) }] });
    expect(still).toContain(dead(5));
    expect(await d.read()).toContain(dead(5));
    expect(await d.read()).not.toMatch(attached);
    // An ordinary link's new address stays a link.
    await call("edit", { reference: d.reference, edits: [{ old: dead(7), new: good(8) }] });
    expect(await d.read()).toContain(`[Site](${good(8)})`);
    expect(store.of("Media").length).toBe(3);
  } finally { site.mockRestore(); }
}, 30_000);

/** A loaded account with one note. */
async function ferry(name: string) {
  const it = account(name, ["Ideas"]);
  it.store.note("Ideas", "Ferry times", "Board at nine");
  expect(await it.call("search", { query: "ferry" })).toContain("Ferry times");
  await pause(1100);
  return it;
}

test("while Apple is down, AI says so, nothing is lost, and the user stays signed in (58.1)", async () => {
  const { store, call } = await ferry("outage"), online = globalThis.fetch;
  const boats = () => store.of("Note").length - 1;
  let found = "", made = "", next = "";
  // Every request out fails, as with no connection to Apple.
  globalThis.fetch = Object.assign(async () => { throw new TypeError("Unable to connect. Is the computer able to access the url?"); }, { preconnect: online.preconnect });
  try {
    found = await call("search", { query: "ferry" });
    made = await call("create", { folder: "Ideas", markdown: "# Boat trip\nEggs" });
    await pause(500);
    next = await call("search", { query: "boat trip" });
  } finally { globalThis.fetch = online; }
  expect(found).toContain("Ferry times");
  expect(found).toMatch(/Apple (?!Notes)/);
  const outcome = /on its way|saving/i.test(made) ? next : made;
  expect(outcome).toMatch(/not (done|saved|confirm)|nothing was (changed|saved)|did not|didn't|send the same call again/i);
  for (const reply of [found, made, next]) expect(reply).not.toContain("/settings");
  await pause(1100);
  const back = await call("search", { query: "ferry" });
  expect(back).toContain("Ferry times");
  expect(back).not.toContain("/settings");
  // There once at most, and not at all when the reply said nothing was changed.
  expect(boats()).toBeLessThanOrEqual(/nothing was (changed|saved)|not (done|saved)/i.test(outcome) ? 0 : 1);
}, 30_000);

test("while Apple is slow, search says so, and a new note lands once (58.1)", async () => {
  const { store, call } = await ferry("slow");
  store.delay = 1500;
  const found = await call("search", { query: "ferry" });
  expect(found).toContain("Ferry times");
  expect(found).toMatch(/Apple (?!Notes)/);
  const made = await call("create", { folder: "Ideas", markdown: "# Boat trip\nEggs" });
  expect(made).not.toContain("isError");
  store.delay = 0;
  await pause(3500);
  expect(await call("search", { query: "boat trip" })).toContain("Boat trip");
  expect(store.of("Note").length).toBe(2);
}, 30_000);

test("when Apple takes a save and never confirms it, AI hears Apple is busy and to send again, and sending again makes no second copy (58.6)", async () => {
  const { store, call } = await ferry("unconfirmed"), answer = store.answer.bind(store);
  const boat = { folder: "Ideas", markdown: "# Boat trip\nEggs" }, notes = () => store.of("Note").length;
  // Apple saves the note, then nothing comes back from it, to this request or any later one.
  let silent = false;
  store.answer = async (operation, body) => {
    if (!silent && operation !== "records/modify") return answer(operation, body);
    if (!silent) await answer(operation, body);
    silent = true;
    throw new TypeError("Unable to connect. Is the computer able to access the url?");
  };
  const spied = Bun.sleep, timer = globalThis.setTimeout, timeout = AbortSignal.timeout;
  // Peaam gives up after about 3 minutes of retries, so every long wait runs much faster.
  const fast = (ms: number) => (ms >= 500 ? ms / 100 : ms);
  globalThis.setTimeout = ((fn: () => void, ms = 0, ...args: []) => timer(fn, fast(ms), ...args)) as typeof setTimeout;
  Bun.sleep = ((ms: number) => spied(ms >= 500 ? ms / 10 : ms)) as typeof Bun.sleep;
  AbortSignal.timeout = (ms) => timeout.call(AbortSignal, fast(ms));
  const said: string[] = [], unsure = /busy and didn't answer\. Send the same call again/;
  try {
    said.push(await call("create", boat));
    // The retries give up after a few seconds here; the next call then hears how the save ended.
    for (let i = 0; i < 15 && !/didn't answer for|did not go through/.test(said.at(-1)!); i++) {
      await new Promise((done) => timer(done, 1500));
      said.push(await call("search", { query: "ferry" }));
    }
  } finally {
    Object.assign(globalThis, { setTimeout: timer });
    Bun.sleep = spied;
    AbortSignal.timeout = timeout;
  }
  expect(notes()).toBe(2);
  expect(said.at(-1)).toMatch(unsure);
  for (const reply of said) {
    expect(reply).not.toMatch(/nothing was (changed|saved)|not (done|saved)/i);
    expect(reply).not.toContain("/settings");
  }
  // Apple answers again, and the AI sends the same note once more.
  store.answer = answer;
  await pause(1100);
  await call("create", boat);
  await pause(1100);
  await call("search", { query: "boat trip" });
  expect(notes()).toBe(2);
}, 30_000);

test("\"yesterday\" is the user's own day when the AI passes their offset (8.3)", async () => {
  // Each zone's June 10, with a minute inside and a minute outside of both its midnights.
  for (const [offset, start] of [["+02:00", "2026-06-09T22:00:00Z"], ["-05:00", "2026-06-10T05:00:00Z"]] as const) {
    const { store, call } = account(`zone${offset}`, ["Ideas"]), from = Date.parse(start), day = 86_400_000;
    for (const [title, at] of [["Just before", from - 60_000], ["Just after midnight", from + 60_000], ["Just before midnight", from + day - 60_000], ["Just after", from + day + 60_000]] as const) store.note("Ideas", title, "Soup", at);
    const found = await call("search", { after: `2026-06-10${offset}`, before: `2026-06-11${offset}` });
    for (const title of ["Just after midnight", "Just before midnight"]) expect([offset, found]).toEqual([offset, expect.stringContaining(title)]);
    for (const title of ['Just before"', "Just before (", "Just after\"", "Just after ("]) expect(found).not.toContain(title);
    const wrong = await call("search", { after: `2026-06-10+2` });
    expect(wrong).toContain("isError");
    // The fix it names is how a day is written.
    expect(wrong).toMatch(/\d{4}-\d{2}-\d{2}/);
  }
});

test("on a huge note, read, search, edit, move and delete each take under 1 second (51.1)", async () => {
  const { call } = account("huge", ["Ideas", "Projects"]);
  const lines = Array.from({ length: 6000 }, (_, i) => `Line ${i} river lantern garden ticket market bridge`);
  const reference = noteIn(await call("create", { folder: "Ideas", markdown: `# Huge log\n${lines.join("\n")}` }));
  await pause(200);
  const timed = async (tool: string, args: object) => {
    const began = performance.now(), reply = await call(tool, args);
    expect([tool, reply.includes("isError"), performance.now() - began < 1000]).toEqual([tool, false, true]);
    return reply;
  };
  const holds = async (query: string, folder: string) => (await call("search", { query, folder })).includes(reference);
  expect(await timed("read", { reference })).toContain("Line 0 river");
  expect(await timed("search", { query: "lantern" })).toContain(reference);
  expect(await holds("canal", "Ideas")).toBe(false);
  await timed("edit", { reference, edits: [{ old: "Line 3000 river", new: "Line 3000 canal" }] });
  expect(await holds("canal", "Ideas")).toBe(true);
  await timed("move", { reference, folder: "Projects" });
  expect([await holds("canal", "Ideas"), await holds("canal", "Projects")]).toEqual([false, true]);
  await timed("delete", { reference });
  expect(await holds("canal", "Projects")).toBe(false);
}, 20_000);

test("one account's heavy drawing doesn't slow down another's read (51.4)", async () => {
  const heavy = account("heavy-drawing", ["Ideas"]), other = account("light-reader", ["Ideas"]);
  const reference = noteIn(await other.call("create", { folder: "Ideas", markdown: "# Shop\nMilk" }));
  await other.call("read", { reference });
  await heavy.call("search", {});
  const shapes = Array.from({ length: 700 }, (_, i) => `<rect x="${i % 700}" y="${(i * 7) % 1900}" width="60" height="60" fill="#c33"/>`).join("");
  let done = false;
  const drawing = heavy.call("create", { folder: "Ideas", markdown: `# Blocks\n<svg viewBox="0 0 768 2000">${shapes}</svg>` }).finally(() => { done = true; });
  let reads = 0, slowest = 0;
  while (!done) {
    const began = performance.now();
    expect(await other.call("read", { reference })).toContain("Milk");
    await pause(20);
    slowest = Math.max(slowest, performance.now() - began);
    reads++;
  }
  expect(await drawing).not.toContain("isError");
  // The others went on the whole time the drawing was made.
  expect([reads > 3, slowest < 500]).toEqual([true, true]);
}, 20_000);

test("when Apple takes long to save, the reply comes without waiting and says the change is on its way (51.6)", async () => {
  const { store, call } = await ferry("long-save"), saved = Promise.withResolvers<void>(), answer = store.answer.bind(store);
  store.answer = async (operation, body) => { if (operation === "records/modify") await saved.promise; return answer(operation, body); };
  const reply = await Promise.race([call("create", { folder: "Ideas", markdown: "# Boat trip\nEggs" }), pause(2000).then(() => "no reply while Apple saves")]);
  expect(reply).toMatch(/on its way|saving/i);
  expect(reply).not.toContain("isError");
  expect(store.of("Note").length).toBe(1);
  saved.resolve();
  await pause(100);
  expect(store.of("Note").length).toBe(2);
});

test("pages open at once from what Peaam knows while Apple is slow to answer (61.3)", async () => {
  const { id, store } = await ferry("slow-pages"), headers = { Cookie: `${WEB_COOKIE}=${webSessions.create(id)}` };
  store.delay = 3000;
  for (const [path, shown] of [["/settings", "1 folder, 1 note"], ["/folders", "Ideas"]] as const) {
    const began = performance.now(), res = await webRoutes.request(path, { headers }), page = await res.text();
    expect([path, res.status, page.includes(shown), performance.now() - began < 1000]).toEqual([path, 200, true, true]);
  }
  store.delay = 0;
});

test("a file address inside Peaam's own network is not fetched, and the reply says so (55.4)", async () => {
  const { store, call } = account("inward", ["Ideas"]);
  // Stands for whatever listens at an address: any request that goes out gets a file, and is noted.
  const asked: string[] = [];
  const listens = (url: URL, _options: unknown, answered: (res: Readable) => void) => ({ on() {}, end: () => {
    asked.push(url.hostname);
    const onward = url.pathname === "/g.pdf";
    answered(Object.assign(Readable.from(onward ? [] : [Buffer.from("%PDF-1.4 secret")]), { statusCode: onward ? 302 : 200, headers: onward ? { location: "http://127.0.0.1/inner.pdf" } : { "content-type": "application/pdf" } }));
  } });
  const sites = [spyOn(https, "request").mockImplementation(listens as any), spyOn(http, "request").mockImplementation(listens as any)];
  try {
    const at = ["http://127.0.0.1/a.pdf", "http://localhost/b.pdf", "http://[::1]/c.pdf", "http://169.254.169.254/d.pdf", "http://192.168.0.1/e.pdf", "https://10.0.0.1/f.pdf"];
    const made = await call("create", { folder: "Ideas", markdown: `# Inside\n${at.map((url, i) => `![f${i}.pdf](${url})`).join("\n")}` });
    for (const url of at) expect(made).toContain(url);
    expect(made).toMatch(/link|could ?n[o']t|not (fetched|attached|allowed|public)/i);
    expect(asked).toEqual([]);
    // A public address that sends Peaam on to one inside.
    expect(await call("create", { folder: "Ideas", markdown: "# Onward\n![g.pdf](https://93.184.215.14/g.pdf)" })).toContain("93.184.215.14/g.pdf");
    expect([asked, store.of("Media").length]).toEqual([["93.184.215.14"], 0]);
  } finally { for (const site of sites) site.mockRestore(); }
}, 20_000);

test("a change that would not read back as meant saves nothing, and the AI is told (58.5)", async () => {
  const { store, call } = account("unsound", ["Ideas"]);
  const reference = noteIn(await call("create", { folder: "Ideas", markdown: "# Ferry\nBoard at nine" }));
  await pause(100);
  const records = () => JSON.stringify([...store.records.values()]), before = records();
  const check = spyOn(format, "reconcileNoteFormat").mockImplementation(() => ({ ok: false, reason: "planted" }) as any);
  try {
    for (const [tool, args] of [["edit", { reference, edits: [{ old: "nine", new: "ten" }] }], ["create", { folder: "Ideas", markdown: "# Boat\nEggs" }]] as const) {
      const reply = await call(tool, args);
      expect([tool, reply.includes("isError"), /nothing|not (saved|changed|done)/i.test(reply)]).toEqual([tool, true, true]);
    }
  } finally { check.mockRestore(); }
  await pause(100);
  expect(records()).toBe(before);
  expect(await call("read", { reference })).toContain("Board at nine");
});

test("news of how one note's change went in reaches a call on that note, never another chat's call on other notes (58.3)", async () => {
  const { id, call } = account("news", ["Ideas"]);
  const trip = noteIn(await call("create", { folder: "Ideas", markdown: "# Trip\nHotel" })), other = noteIn(await call("create", { folder: "Ideas", markdown: "# Shop\nBread" }));
  await pause(100);
  tellNext(id, "An earlier change went in differently from its reply: Trip", [trip.slice(5)]);
  expect(await call("read", { reference: other })).not.toContain("went in differently");
  expect(await call("read", { reference: trip })).toContain("went in differently");
  expect(await call("read", { reference: trip })).not.toContain("went in differently");
});
