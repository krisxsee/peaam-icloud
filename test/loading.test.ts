// The first chat, files and dates, on a store in memory that stands in for Apple's storage. Run: bun test
import { expect, spyOn, test } from "bun:test";
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import * as format from "../src/apple/codec/formatReconcile";
import { tellNext } from "../src/later";
import { accounts, grants } from "../src/store";
import { APPLE, account, noteIn, pause, useStore } from "./store";

useStore();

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
  expect(read).toContain("Room 4 at ten");
  for (const other of ["Lab results", "zebra"]) expect(read).not.toContain(other);
  // Asked by topic, both come with an excerpt.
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
      return { reference, own: /note:[0-9A-F-]{36}@\d+/.exec(made)![0], read: async () => await call("read", { reference, attachments: false }) };
    };
    const [a, b, c] = [await note(1), await note(2), await note(3)];
    const attached = /!\[Tickets\.pdf\]\(attachment:[0-9A-F-]{36}/;
    await call("edit", { reference: a.reference, edits: [{ old: dead(1), new: good(1) }] });
    await call("edit", { reference: b.reference, edits: [{ old: `![Tickets.pdf](${dead(2)})`, new: `[Tickets.pdf](${good(2)})` }] });
    await call("edit", { reference: c.own, markdown: `# Ferry 3\nBoard at nine\n[Tickets.pdf](${good(3)})\n[Site](${dead(7)})` });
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
