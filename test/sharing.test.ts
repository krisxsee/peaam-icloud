// Which folders and notes an AI reaches, by what the user ticked, saved in Settings and asked through the tools. Apple's storage is a store in memory. Run: bun test
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { useClock } from "./data";
import { BASE_URL, WEB_COOKIE } from "../src/config";
import { handleMcp } from "../src/mcp";
import { accounts, db, grants, kept, noteIndex, webSessions } from "../src/store";
import { webRoutes } from "../src/web/routes";

const later = useClock();

const APPLE = "https://sharing.test", real = globalThis.fetch;
type Stored = { recordName: string; recordType?: string; recordChangeTag: string; deleted?: boolean; fields: Record<string, any> };

/** An account whose notes live in memory: saved records are handed out again, and listed by what changed since. */
function cloud(name: string) {
  const zone = new Map<string, Stored>();
  let seq = 0, held: Promise<unknown> | null = null;
  const put = (recordName: string, recordType: string, fields: Record<string, any>) => zone.set(recordName, { recordName, recordType, fields, recordChangeTag: String(++seq) }).get(recordName)!;
  const words = (text: string) => ({ value: Buffer.from(text).toString("base64") }), into = (folder: string) => ({ value: { recordName: folder } });
  const folder = (id: string, parent?: string) => put(id, "Folder", { TitleEncrypted: words(id), ...(parent && { ParentFolder: into(parent) }) });
  // What the user does on a device.
  const move = (id: string, field: "Folder" | "ParentFolder", to: string) => { const r = zone.get(id)!; put(id, r.recordType!, { ...r.fields, [field]: into(to) }); };
  const remove = (id: string) => zone.set(id, { recordName: id, deleted: true, fields: {}, recordChangeTag: String(++seq) });
  async function answer(operation: string, body: any) {
    if (operation === "assets/upload") return { tokens: body.tokens.map((token: object) => ({ ...token, url: `${APPLE}/upload` })) };
    if (operation === "records/lookup") return { records: body.records.flatMap((r: Stored) => zone.get(r.recordName) ?? []) };
    if (operation === "records/modify") return { records: body.operations.map(({ record }: { record: Stored }) => put(record.recordName, record.recordType ?? zone.get(record.recordName)!.recordType!, { ...zone.get(record.recordName)?.fields, ...record.fields })) };
    const since = Number(body.zones[0].syncToken ?? 0);
    // While part is held back, the feed's first page comes empty and says more follows.
    if (held && !since) return { zones: [{ records: [], syncToken: "0.5", moreComing: true }] };
    if (since === 0.5) await held;
    return { zones: [{ records: [...zone.values()].filter((r) => Number(r.recordChangeTag) > Math.floor(since)), syncToken: String(seq), moreComing: false }] };
  }
  const { id } = accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/${name}`, trustToken: null, sessionToken: null } }).account;
  clouds.set(name, answer);
  const rpc = async (method: string, params: object) => ((await (await handleMcp(new Request(`${BASE_URL}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), id)).json()) as any).result;
  const call = async (tool: string, args: object) => { const res = await rpc("tools/call", { name: tool, arguments: args }); return { text: (res.content as { text?: string }[]).map((c) => c.text ?? "").join("\n"), error: !!res.isError }; };
  const cookie = webSessions.create(id);
  // Ticks the folders and saves, as the picker in Settings does.
  const headers = { Origin: BASE_URL, Cookie: `${WEB_COOKIE}=${cookie}` };
  const tick = async (...names: string[]) => {
    await webRoutes.request("/folders", { headers });
    expect((await webRoutes.request("/folders", { method: "POST", headers, body: new URLSearchParams(names.map((n): [string, string] => ["folder", n])) })).status).toBeLessThan(400);
  };
  const note = async (folderId: string, title: string) => { const made = await call("create", { folder: `folder:${folderId}`, markdown: `# ${title}\nshared words` }); return /note:([0-9A-Fa-f-]{36})/.exec(made.text)![1]!; };
  return { id, zone, folder, move, remove, call, rpc, tick, note, hold: (until: Promise<unknown>) => { held = until; } };
}
const clouds = new Map<string, (operation: string, body: any) => Promise<unknown>>();
// A call's wait for a loading account, in a tenth of its time.
const sleep = Bun.sleep, wait = spyOn(Bun, "sleep").mockImplementation((ms) => sleep(Number(ms) / 10));
beforeAll(() => {
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    const at = String(url);
    if (!at.startsWith(APPLE)) return real(url, init);
    // A file's bytes go to a store that hands back a receipt.
    if (at === `${APPLE}/upload`) return Response.json({ singleFile: { receipt: "r", fileChecksum: "c", size: 1 } });
    return Response.json(await clouds.get(new URL(at).pathname.split("/")[1]!)!(/private\/([^?]+)/.exec(at)![1]!, JSON.parse(String(init!.body))));
  }, { preconnect: real.preconnect });
});
afterAll(() => { wait.mockRestore(); globalThis.fetch = real; });

/** Work holds Open and Closed, Closed holds Deep, Home stands alone, each with one note. */
async function tree(name: string) {
  const user = cloud(name), notes: Record<string, string> = {};
  for (const [folder, parent] of [["Work"], ["Open", "Work"], ["Closed", "Work"], ["Deep", "Closed"], ["Home"]] as [string, string?][]) user.folder(folder, parent);
  await user.tick("Work", "Open", "Closed", "Deep", "Home");
  for (const folder of ["Work", "Open", "Closed", "Deep", "Home"]) notes[folder] = await user.note(folder, `Zed${folder}`);
  // The folders whose note a search and a read by id both give.
  const sees = async () => {
    const found = (await user.call("search", { query: "shared words" })).text, open: string[] = [];
    for (const [folder, id] of Object.entries(notes)) {
      const read = await user.call("read", { reference: `note:${id}` });
      expect([folder, found.includes(`Zed${folder}`)]).toEqual([folder, !read.error]);
      if (read.error) expect(read.text).toMatch(/not found/i);
      else open.push(folder);
    }
    return open.sort().join(" ");
  };
  return { ...user, notes, sees };
}

describe("shared folders", () => {
  test("only the ticked folders open, and one unticked mid-chat closes on the next call (3.2, 56.2)", async () => {
    const user = await tree("ticked");
    expect(await user.sees()).toBe("Closed Deep Home Open Work");
    await user.tick("Work", "Open", "Deep", "Home");
    expect(await user.sees()).toBe("Deep Home Open Work");
    await user.tick("Deep");
    expect(await user.sees()).toBe("Deep");
  });
  test("a folder added later opens only inside one ticked whole (3.3)", async () => {
    const user = await tree("added");
    await user.tick("Work", "Open", "Home");
    user.folder("NewInWork", "Work");
    user.folder("NewInHome", "Home");
    later(1100);
    const into = async (folder: string) => (await user.call("create", { folder, markdown: "# Added\nx" })).error;
    expect([await into(`folder:NewInHome`), await into(`folder:NewInWork`)]).toEqual([false, true]);
  }, 15_000);
  test("a note moved out of sharing closes on the next call (53.2)", async () => {
    const user = await tree("moved");
    await user.tick("Work", "Open");
    expect(await user.sees()).toBe("Open Work");
    user.move(user.notes.Open!, "Folder", "Home");
    later(1100);
    const read = await user.call("read", { reference: `note:${user.notes.Open}` });
    expect([read.error, /not found/i.test(read.text), read.text.includes("shared words")]).toEqual([true, true, false]);
    expect((await user.call("search", { query: "shared words" })).text).not.toContain("ZedOpen");
  }, 15_000);
  test("a partly ticked folder the AI moves into a fully ticked one keeps what was unticked private (53.2)", async () => {
    for (const [name, ticked] of [["carried-in", ["Work", "Open", "Home"]], ["carried-deep", ["Work", "Open", "Deep", "Home"]]] as const) {
      const user = await tree(name);
      await user.tick(...ticked);
      const before = await user.sees();
      expect((await user.call("move", { reference: "folder:Work", folder: "folder:Home" })).error).toBe(false);
      later(1100);
      expect((user.zone.get("Work")!.fields.ParentFolder as any).value.recordName).toBe("Home");
      expect(await user.sees()).toBe(before);
    }
  }, 30_000);
  test("a shared folder deleted on a device reads as not found on the next call", async () => {
    const user = await tree("gone");
    await user.tick("Home", "Open");
    user.remove(user.notes.Open!);
    user.remove("Open");
    later(1100);
    for (const reference of ["folder:Open", "Work/Open", `note:${user.notes.Open}`]) {
      const read = await user.call("read", { reference });
      expect([reference, read.error, /not found|no (shared )?(note|folder)/i.test(read.text), read.text.includes("shared words")]).toEqual([reference, true, true, false]);
    }
  }, 15_000);
  test("unticking everything while folders still load leaves the AI connected and seeing nothing (3.1)", async () => {
    const user = cloud("empty-while-loading"), rest = Promise.withResolvers<void>();
    user.folder("Home");
    await user.tick("Home");
    const id = await user.note("Home", "ZedHome");
    user.hold(rest.promise);
    await user.tick();
    const found = await user.call("search", { query: "shared words" }), read = await user.call("read", { reference: `note:${id}` });
    rest.resolve();
    expect([found.text.includes("ZedHome"), read.error, read.text.includes("shared words")]).toEqual([false, true, false]);
    expect((await user.rpc("tools/list", {})).tools.length).toBeGreaterThan(0);
  });
});

test("right after sign-in, a shared folder not yet sent is never made anew: the reply says how far the loading is and names the folders open now (5.1, 5.2)", async () => {
  const user = cloud("early"), rest = Promise.withResolvers<void>();
  for (const [folder, parent] of [["Work"], ["Trips", "Work"], ["Home"]] as [string, string?][]) user.folder(folder, parent);
  user.hold(rest.promise);
  grants.replace(user.id, ["Work", "Home"].map((folder_id) => ({ folder_id, include_children: true })));
  const found = await user.call("search", {});
  expect(found.text).toMatch(/still|loading|so far/i);
  const made = await user.call("create", { folder: "Work/Trips", markdown: "# Norway\nPack" });
  rest.resolve();
  expect(made.error).toBe(true);
  expect(made.text).toMatch(/still|loading|so far/i);
  for (const open of ["Work", "Home"]) expect(made.text).toContain(open);
  expect(made.text).not.toMatch(/not shared|no folders? shared/i);
  expect([...user.zone.values()].filter((r) => r.recordType === "Folder").map((r) => r.recordName).sort()).toEqual(["Home", "Trips", "Work"]);
});

/** A private note with words of its own, beside the tree's shared one. */
const secretIn = async (user: Awaited<ReturnType<typeof tree>>) => /note:([0-9A-Fa-f-]{36})/.exec((await user.call("create", { folder: "folder:Closed", markdown: "# Kettle\nquokka under the stairs" })).text)![1]!;

describe("private folders", () => {
  test("a private note asked for by its exact name reads as not found (53.1)", async () => {
    const user = await tree("by-name"), id = await secretIn(user);
    await user.tick("Work", "Open");
    for (const [tool, args] of [["read", { reference: "Kettle" }], ["read", { reference: "Work/Closed" }], ["read", { reference: "folder:Closed" }], ["edit", { reference: "Kettle", edits: [{ new: "Added" }] }], ["delete", { reference: "Kettle" }]] as const) {
      const reply = await user.call(tool, args);
      expect([tool, reply.error, /not found|no (shared )?(note|folder)/i.test(reply.text), reply.text.includes("quokka"), reply.text.includes(id)]).toEqual([tool, true, true, false, false]);
    }
    const found = (await user.call("search", { query: "Kettle quokka" })).text;
    expect([found.includes("under the stairs"), found.includes(id)]).toEqual([false, false]);
  }, 15_000);
  test("a link to a private note shows nothing of it (53.3)", async () => {
    const user = await tree("linked"), id = await secretIn(user);
    await user.call("edit", { reference: `note:${user.notes.Open}`, edits: [{ new: `See [[Kettle|note:${id}]]` }] });
    await user.tick("Work", "Open");
    later(1100);
    const linking = await user.call("read", { reference: `note:${user.notes.Open}` });
    expect([linking.error, linking.text.includes("Kettle"), linking.text.includes("under the stairs")]).toEqual([false, true, false]);
    const followed = await user.call("read", { reference: `note:${id}` });
    expect([followed.error, followed.text.includes("Kettle"), followed.text.includes("quokka")]).toEqual([true, false, false]);
  }, 15_000);
  test("of a folder never shared only the name is kept: no note text, tags or drawings (53.7)", async () => {
    // The notes are written on a device into a private folder: made by another account, their records moved here.
    const maker = cloud("maker"), user = cloud("keeper");
    maker.folder("Away");
    await maker.tick("Away");
    const made = /note:([0-9A-Fa-f-]{36})/.exec((await maker.call("create", { folder: "folder:Away", markdown: '# Zanzibar\nquokka under the stairs #wombat\n<svg guide="kohaku" viewBox="0 0 768 100"><rect x="10" y="10" width="50" height="50" fill="#c33"/></svg>' })).text)![1]!;
    await sleep(200);
    user.folder("Home");
    user.folder("Vault");
    for (const r of maker.zone.values()) if (r.recordType !== "Folder") user.zone.set(r.recordName, { ...r, fields: { ...r.fields, ...(r.fields.Folder && { Folder: { value: { recordName: "Vault" } }, Folders: { value: [{ recordName: "Vault" }] } }) } });
    await user.tick("Home");
    await user.note("Home", "ZedHome");
    expect((await user.call("search", {})).text).not.toMatch(/Zanzibar|quokka|wombat/);
    await sleep(200);
    expect(noteIndex.loadFolders(user.id).map((f) => f.title).sort()).toEqual(["Home", "Vault"]);
    expect(noteIndex.text(user.id, made)).toBeNull();
    const table = db.query<{ layout: string }, [string]>("SELECT layout FROM idx_search WHERE account_id = ?").all(user.id).map(({ layout }) => Buffer.from(noteIndex.table(user.id, layout)!).toString());
    const notes = noteIndex.loadNotes(user.id).filter((n) => n.id === made).map((n) => [n.title, n.snippet, n.embeds]);
    const held = JSON.stringify([notes, table, kept.keys(user.id, "").filter((k) => k.includes(made))]);
    expect(held).not.toMatch(/zanzibar|quokka|wombat/i);
    expect(db.query("SELECT key FROM kept WHERE account_id = ? AND instr(key, ?)").all(user.id, made)).toEqual([]);
    expect(JSON.stringify(kept.keys(user.id, "").map((key) => kept.get(user.id, key)))).not.toMatch(/zanzibar|quokka|wombat/i);
  }, 15_000);
  test("a shared folder with a private one inside is moved and renamed: the private one stays closed to every tool (53.8)", async () => {
    const user = await tree("carried"), id = user.notes.Closed!;
    await user.tick("Work", "Open");
    const record = () => JSON.stringify(user.zone.get(id)), before = record();
    const closed = async () => {
      expect(await user.sees()).toBe("Open Work");
      for (const [tool, args] of [["read", { reference: `note:${id}` }], ["read", { reference: "ZedClosed" }], ["edit", { reference: `note:${id}`, edits: [{ new: "Added" }] }], ["move", { reference: `note:${id}`, name: "Renamed" }], ["delete", { reference: `note:${id}` }]] as const) {
        const reply = await user.call(tool, args);
        expect([tool, reply.error, reply.text.includes("shared words")]).toEqual([tool, true, false]);
      }
      expect(record()).toBe(before);
    };
    // On a device.
    user.move("Work", "ParentFolder", "Home");
    later(1100);
    await closed();
    // By the AI.
    expect((await user.call("move", { reference: "folder:Work", name: "Job" })).error).toBe(false);
    later(1100);
    await closed();
  }, 20_000);
  test("while Apple can't say where folders are, nothing opens or changes, and the reply says why (53.9)", async () => {
    const user = await tree("cut-off"), id = user.notes.Open!;
    await user.call("edit", { reference: `note:${id}`, edits: [{ new: `${"filler line\n".repeat(200)}the very last wombat` }] });
    await user.tick("Work", "Open");
    later(1100);
    const answer = clouds.get("cut-off")!, records = () => JSON.stringify([...user.zone.values()]), before = records();
    clouds.set("cut-off", () => Promise.reject(new TypeError("Unable to connect. Is the computer able to access the url?")));
    try {
      for (const [tool, args] of [["read", { reference: `note:${id}` }], ["edit", { reference: `note:${id}`, edits: [{ new: "Added" }] }], ["create", { folder: "folder:Open", markdown: "# Boat" }], ["move", { reference: `note:${id}`, folder: "folder:Work" }], ["delete", { reference: `note:${id}` }]] as const) {
        const reply = await user.call(tool, args);
        expect([tool, reply.error, /Apple/.test(reply.text), reply.text.includes("wombat")]).toEqual([tool, true, true, false]);
      }
      expect((await user.call("search", { query: "shared words" })).text).not.toContain("the very last wombat");
    } finally { clouds.set("cut-off", answer); }
    expect(records()).toBe(before);
  }, 30_000);
  test("unticking a folder takes its text and earlier versions off Peaam's disk (56.3)", async () => {
    const user = await tree("unkept"), id = await secretIn(user);
    const read = async (args: object = {}) => (await user.call("read", { reference: `note:${id}`, ...args })).text;
    const version = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/.exec((await user.call("edit", { reference: `note:${id}`, edits: [{ old: "stairs", new: 'porch\n<svg guide="kohaku" viewBox="0 0 768 100"><rect x="10" y="10" width="50" height="50" fill="#c33"/></svg>' }] })).text)![0];
    expect(await read({ history: true })).toContain(version);
    const keys = () => db.query<{ key: string }, [string, string]>("SELECT key FROM kept WHERE account_id = ? AND instr(key, ?)").all(user.id, id).map((r) => r.key);
    await read({ svg: true });
    const drawings = () => db.query<{ key: string }, [string]>("SELECT key FROM kept WHERE account_id = ? AND (key LIKE 'parts:%' OR key LIKE 'paperfile:%')").all(user.id);
    expect([noteIndex.text(user.id, id) !== null, keys().length > 0, drawings().length > 0]).toEqual([true, true, true]);
    await user.tick("Work", "Open");
    await user.call("search", {});
    later(1100);
    expect([noteIndex.text(user.id, id), keys(), drawings()]).toEqual([null, [], []]);
    expect(noteIndex.loadNotes(user.id).filter((n) => n.id === id).map((n) => [n.title, n.snippet])).toEqual([["", ""]]);
    await user.tick("Work", "Open", "Closed", "Deep");
    later(1100);
    expect(await read({ history: true })).not.toContain(version);
  }, 20_000);
  test("deleting a shared folder with a private one inside keeps it, and never names the private note (68.6)", async () => {
    const user = await tree("emptied"), id = await secretIn(user);
    user.folder("Spare", "Work");
    await user.tick("Work", "Open", "Spare");
    later(1100);
    const hidden = () => JSON.stringify([user.zone.get(id), user.zone.get("Closed"), user.zone.get("Work")]), before = hidden();
    const reply = await user.call("delete", { references: ["folder:Spare", "folder:Work"] });
    expect(reply.text).not.toMatch(/Kettle|quokka|ZedClosed/);
    later(1100);
    expect(hidden()).toBe(before);
    expect((await user.call("read", { reference: "folder:Work" })).error).toBe(false);
    expect((await user.call("read", { reference: "folder:Spare" })).error).toBe(true);
  }, 20_000);
});
