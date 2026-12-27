// The first chat while a large account still loads: Apple, a store in memory, holds back the rest of its change feed. Run: bun test
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { loadIndex } from "../src/core/index";
import { packText } from "../src/core/text";
import { handleMcp } from "../src/mcp";
import { accounts, grants, noteIndex } from "../src/store";

type Stored = { recordName: string; recordType: string; recordChangeTag: string; fields: Record<string, any> };
const zone = new Map<string, Stored>(), real = globalThis.fetch, APPLE = "https://loading.test", asked: string[] = [];
const put = (r: Pick<Stored, "recordName" | "recordType" | "fields">) => { const now = { ...r, recordChangeTag: String(zone.size + 1) }; zone.set(r.recordName, now); return now; };
const folder = (name: string, parent?: string) => put({ recordName: name, recordType: "Folder", fields: { TitleEncrypted: { value: Buffer.from(name).toString("base64") }, ...(parent && { ParentFolder: { value: { recordName: parent } } }) } });
// The feed's first page comes at once and empty, the last one when the test lets it.
let rest = Promise.withResolvers<void>();
// While true, Apple refuses every write, as when the user's iCloud storage is full.
let full = false;
async function apple(operation: string, body: any): Promise<unknown> {
  asked.push(operation);
  if (operation === "records/lookup") return { records: body.records.map(({ recordName }: Stored) => zone.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) };
  if (operation === "records/modify") return { records: body.operations.map(({ record }: { record: Stored }) => full ? { recordName: record.recordName, serverErrorCode: "QUOTA_EXCEEDED", reason: "quota exceeded" } : put(record)) };
  if (!body.zones[0].syncToken) return { zones: [{ records: [], syncToken: "1", moreComing: true }] };
  await rest.promise;
  return { zones: [{ records: body.zones[0].syncToken === "1" ? [...zone.values()] : [], syncToken: "2", moreComing: false }] };
}
const signedIn = (name: string) => accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: APPLE, trustToken: null, sessionToken: null } }).account.id;
const ask = async (id: string, method: string, params: object) => JSON.stringify(((await (await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), id)).json()) as any).result);
const call = (id: string, name: string, args: object) => ask(id, "tools/call", { name, arguments: args });
const hello = (id: string) => ask(id, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });

// A call's wait for a large account, in a tenth of its time.
const sleep = Bun.sleep, wait = spyOn(Bun, "sleep").mockImplementation((ms) => sleep(Number(ms) / 10));
beforeAll(() => {
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => (String(url).startsWith(APPLE) ? Response.json(await apple(/private\/([^?]+)/.exec(String(url))![1]!, JSON.parse(String(init!.body)))) : real(url, init)), { preconnect: real.preconnect });
  for (const [name, parent] of [["Projects"], ["Test", "Projects"], ["Ideas"], ["Secret"]] as [string, string?][]) folder(name, parent);
});
afterAll(() => { wait.mockRestore(); rest.resolve(); globalThis.fetch = real; });

test("while a large account loads, AI knows what is shared, writes there, and makes no second copy of a folder (5.1, 5.2, 5.4)", async () => {
  const id = signedIn("large");
  grants.replace(id, ["Projects", "Ideas"].map((folder_id) => ({ folder_id, include_children: true })));
  // Before the first call Peaam knows no folder's name, and says they are shared all the same.
  expect(await hello(id)).not.toContain("none are shared");
  const found = await call(id, "search", {});
  for (const name of ["Projects", "Ideas", "Still reading"]) expect(found).toContain(name);
  for (const wrong of ["not shared", "No folders shared", "Secret"]) expect(found).not.toContain(wrong);
  expect(await hello(id)).toContain("Projects");
  const made = await call(id, "create", { folder: "Projects", markdown: "# Norway\nPack" });
  expect(made).toContain("Norway");
  expect(made).not.toContain("isError");
  // The note just made opens with no wait for the rest.
  const t0 = performance.now();
  expect(await call(id, "read", { reference: `note:${/note:([0-9A-F-]{36})/.exec(made)![1]}` })).toContain("Pack");
  expect(performance.now() - t0).toBeLessThan(500);
  // Test is in Projects, and Apple hasn't sent it yet.
  const into = await call(id, "create", { folder: "Projects/Test", markdown: "# Norway\nPack" });
  for (const said of ["isError", "Still reading", "Projects", "Ideas"]) expect(into).toContain(said);
  expect([...zone.values()].filter((r) => r.recordType === "Folder").length).toBe(4);
  // Each folder's name is asked for once.
  expect(asked.filter((o) => o === "changes/zone").length).toBe(2);
});

test("an account that loads within a call's wait is answered whole (5.3)", async () => {
  rest.resolve();
  rest = Promise.withResolvers();
  const id = signedIn("small");
  grants.replace(id, [{ folder_id: "Projects", include_children: true }]);
  setTimeout(() => rest.resolve(), 300);
  const made = await call(id, "create", { folder: "Projects/Test", markdown: "# Norway\nPack" });
  expect(made).toContain("Norway");
  expect(made).not.toContain("isError");
  expect(loadIndex(id).ready).toBe(true);
  const found = await call(id, "search", { query: "Norway" });
  expect(found).toContain("Projects/Test");
  expect(found).not.toContain("Still reading");
});

test("with nothing shared, AI hears that at once, also while the account loads (3.1)", async () => {
  rest = Promise.withResolvers();
  const id = signedIn("empty"), t0 = performance.now();
  expect(await call(id, "search", { query: "Norway" })).toContain("No folders shared yet");
  expect(performance.now() - t0).toBeLessThan(500);
});

test("a note asked for by its title comes without the text of other notes", async () => {
  rest.resolve();
  const id = signedIn("named");
  grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
  const made = await call(id, "create", { folder: "Ideas", notes: ["# Monday team meeting\nRoom 4 at ten", "# Lab results\nIn Monday team meeting add zebra"] });
  expect(made).not.toContain("isError");
  const found = await call(id, "search", { query: "monday team meeting rules" });
  for (const said of ["Room 4 at ten", "Lab results"]) expect(found).toContain(said);
  expect(found).not.toContain("zebra");
  const read = await call(id, "read", { reference: "Monday team meeting" });
  for (const said of ["Room 4 at ten", "Lab results"]) expect(read).toContain(said);
  expect(read).not.toContain("zebra");
  // Asked by topic, both come with their text.
  const topic = await call(id, "search", { query: "monday" });
  for (const said of ["Room 4 at ten", "zebra"]) expect(topic).toContain(said);
});

test("a new address for a file that failed to download is fetched as the file, in an edit and in a rewrite", async () => {
  rest.resolve();
  const id = signedIn("dead"), dead = (n: number) => `https://10.0.0.1/${n}.pdf`;
  grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
  const made = await call(id, "create", { folder: "Ideas", markdown: `# Ferry\n![Tickets.pdf](${dead(1)})\n[Site](${dead(7)})` });
  const reference = `note:${/note:([0-9A-F-]{36})/.exec(made)![1]}`, tried = (n: number) => `not attached: ${dead(n)}`;
  expect(made).toContain(tried(1));
  // Each new address fails here too, and only a file's failure is told.
  expect(await call(id, "edit", { reference, edits: [{ old: dead(1), new: dead(2) }] })).toContain(tried(2));
  expect(await call(id, "edit", { reference, markdown: `# Ferry\nBoard at nine\n[Tickets.pdf](${dead(3)})\n[Site](${dead(7)})` })).toContain(tried(3));
  const link = await call(id, "edit", { reference, edits: [{ old: dead(7), new: dead(8) }] });
  expect(link).toContain("Done.");
  expect(link).not.toContain("not attached");
});

test("while Apple is down, search still finds notes, a new note is not made and the reply says so, the user stays signed in, and Peaam isn't blamed (58.1)", async () => {
  const id = signedIn("outage"), online = globalThis.fetch;
  grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
  noteIndex.upsertFolder(id, { id: "Ideas", title: "Ideas", parentId: null });
  noteIndex.upsertNote(id, { id: "N", title: "Ferry times", snippet: "Board at nine", ...packText("Ferry times\nBoard at nine", []), folderId: "Ideas", modified: 1, created: 1, tag: "1", textTag: "1" });
  noteIndex.saveSyncToken(id, "s", true);
  // Every request out fails, as with no connection to Apple.
  globalThis.fetch = Object.assign(async () => { throw new TypeError("Unable to connect. Is the computer able to access the url?"); }, { preconnect: online.preconnect });
  try {
    const found = await call(id, "search", { query: "ferry" });
    expect(found).toContain("Ferry times");
    const made = await call(id, "create", { folder: "Ideas", markdown: "# Boat trip\nEggs" });
    for (const said of ["isError", "Nothing was changed"]) expect(made).toContain(said);
    for (const doubt of ["may or may not be in", "on the service", "Apple is saving this now"]) expect(made).not.toContain(doubt);
    for (const reply of [found, made]) expect(reply).not.toContain("/settings");
    expect(await call(id, "search", { query: "boat trip" })).not.toContain("Boat trip");
  } finally { globalThis.fetch = online; }
}, 30_000);

test("when iCloud storage is full, nothing is saved, and the next reply says so and how to free space (59.1)", async () => {
  const id = signedIn("full");
  grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
  noteIndex.upsertFolder(id, { id: "Ideas", title: "Ideas", parentId: null });
  noteIndex.saveSyncToken(id, "s", true);
  full = true;
  try {
    const made = await call(id, "create", { folder: "Ideas", markdown: "# Ski trip\nBoots" });
    const next = made.includes("storage is full") ? made : await call(id, "search", { query: "ski" });
    for (const said of ["iCloud storage is full", "Nothing was changed", "free space"]) expect(next).toContain(said);
    expect(await call(id, "search", { query: "ski trip" })).not.toContain("Ski trip");
  } finally { full = false; }
}, 30_000);

test("\"yesterday\" is the user's own day when the AI passes their offset (8.3)", async () => {
  const id = signedIn("zone"), online = globalThis.fetch;
  grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
  noteIndex.upsertFolder(id, { id: "Ideas", title: "Ideas", parentId: null });
  // Written at 00:30 on Dec 28 in Kyiv, still Dec 27 in UTC.
  noteIndex.upsertNote(id, { id: "L", title: "Late idea", snippet: "Soup", ...packText("Late idea\nSoup", []), folderId: "Ideas", modified: Date.parse("2026-12-27T22:30:00Z"), created: 1, tag: "1", textTag: "1" });
  noteIndex.saveSyncToken(id, "s", true);
  globalThis.fetch = Object.assign(async () => { throw new TypeError("Unable to connect. Is the computer able to access the url?"); }, { preconnect: online.preconnect });
  try {
    expect(await call(id, "search", { after: "2026-12-28+02:00" })).toContain("Late idea");
    expect(await call(id, "search", { after: "2026-12-28" })).not.toContain("Late idea");
    expect(await call(id, "search", { after: "2026-12-28+2" })).toContain("must be a real day");
  } finally { globalThis.fetch = online; }
}, 30_000);
