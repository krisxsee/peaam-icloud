// Tables, note links and link cards, written and read back by Peaam's own code, over a store in memory for Apple's records. Whether Apple takes them is for test/apple.ts. Run: bun test
import { expect, test } from "bun:test";
import sharp from "sharp";
import { gridFromTableDocument, parseTableDocument, encodeTableDocument } from "../src/apple/codec/decodeTableRecord";
import { applyTableEdit } from "../src/apple/codec/tableEdit";
import { buildTableDocument } from "../src/apple/codec/tableSeed";
import { cardPicture } from "../src/core/preview";
import { rule } from "./random";
import { OTHER, words, unpack, fresh, served, shownRows, asTable, useApple } from "./icloud";

useApple();


test("a new table with a tag, a note link and a web link in its cells lands in a new note and in one already there (21.9)", async () => {
  const { call, make, text } = fresh(), bags = await make("# Bags\nCoat"), table = "| City | More |\n| - | - |\n| Nara #trip | [[Bags]] |\n| Kobe | [Policy](https://peaam.com/privacy.html) |";
  const made = await make(`# Plan\n${table}`), added = await make("# Old\nx");
  expect((await call("edit", { reference: added, edits: [{ new: table }] })).failed).toBe(false);
  for (const note of [made, added]) expect((await text(note)).replace(`\\|${bags}]]`, "]]")).toContain(table.split("\n").slice(2).join("\n"));
});

rule("a table keeps every cell and style while rows and columns come, go and change (20.3, 21.3, 21.4)", 30, async (r, size) => {
  const cell = () => (r.n(6) ? words(r, 1 + r.n(3)) : ""), { call, make, text } = fresh();
  const width = 2 + r.n(4);
  let grid = r.times(2 + size, () => r.times(width, cell));
  const reference = await make(`# Costs\n${asTable(grid)}\nEnd`);
  expect(shownRows(await text(reference))).toEqual(grid);
  for (let i = 0; i < 4; i++) {
    grid = grid.map((c) => [...c]);
    // Several changes in one edit.
    for (let k = 0; k <= r.n(3); k++) {
      const row = r.n(grid.length), column = r.n(grid[0]!.length), how = r.n(6);
      if (how === 0) grid.splice(row, 0, grid[0]!.map(cell));
      else if (how === 1 && grid.length > 2) grid.splice(row, 1);
      else if (how === 2) grid.forEach((c) => c.splice(column, 0, cell()));
      else if (how === 3 && grid[0]!.length > 2) grid.forEach((c) => c.splice(column, 1));
      else if (how === 4) grid.splice(r.n(grid.length), 0, grid.splice(row, 1)[0]!);
      else grid[row]![column] = cell();
    }
    const old = (await text(reference)).split("\n").filter((l) => l.startsWith("|")).join("\n");
    expect((await call("edit", { reference, edits: [{ old, new: asTable(grid) }] })).failed).toBe(false);
    expect(shownRows(await text(reference))).toEqual(grid);
  }
});

// Signs a user types in a cell, which markdown reads as styles, borders or lines of its own.
const TYPED = ["*stars*", "5 * 3 * 2", "**x**", "a|b", "C:\\new", "\\|", "`code`", "<b>t</b>", "<br>", "a_b_c", "~~no~~", "==eq==", "# title", "- item", "[x](y)", "[[Note]]", "&amp;", "", "two\nlines", "שלום עולם", "مرحبا (١)", "👨‍👩‍👧", "||", "**"];
rule("a table with typed signs and equal rows: AI and the user each change their own row: the user's table stays, the reply shows the AI's (21.5, 21.8)", 30, async (r, size) => {
  const { call, device, raw, reads, embed, records, change, store } = fresh(), extra = r.times(size % 3, () => r.pick(TYPED));
  // Two equal rows, a third one sign apart, and beside them two lines, a bar, an emoji and Arabic.
  const beside = ["two\nlines", "a|b", "👨‍👩‍👧 🍜", "مرحبا (١)"], row = (price: string, note: string) => ["Hotel", price, note, ...extra];
  const grid = [["Name", "Price", "Note", ...extra.map((_, i) => `C${i}`)], ...r.times(1, () => [row("40 €", beside[0]!), row("40 €", beside[0]!), row("40 $", beside[0]!)]).flat(), ...beside.slice(1).map((b) => row("9 €", b))];
  const plain = (g: string[][]) => g.map((c) => c.map((t) => ({ text: t, spans: [] }))), id = device("Trip\n\uFFFC\nEnd"), reference = `note:${id}`, table = "com.apple.notes.table";
  embed(id, unpack(raw(id)), [{ uti: table, type: "Attachment", fields: { MergeableDataEncrypted: { value: buildTableDocument(plain(grid), OTHER).toString("base64") } } }]);
  const stored = () => gridFromTableDocument(parseTableDocument(Buffer.from(records(table)[0]!.fields.MergeableDataEncrypted.value, "base64"))).map((c) => c.map((x) => x.text));
  const { reference: own, seen } = await reads(reference), rows = seen.split("\n").flatMap((l, i) => (l.startsWith("|") ? [i] : []));
  expect(stored()).toEqual(grid);
  // The user changes the last row on a device, after the AI's read.
  const record = records(table)[0]!, doc = parseTableDocument(Buffer.from(record.fields.MergeableDataEncrypted.value, "base64")), mine = grid.map((c, i) => (i === grid.length - 1 ? c.with(1, "User") : c));
  applyTableEdit(doc, plain(mine), OTHER);
  change(record.recordName, { MergeableDataEncrypted: { value: encodeTableDocument(doc).toString("base64") } });
  store(id, raw(id));
  // The second row is the third line of the table, under the header and its rule.
  const at = rows[3]!, lines = seen.split("\n"), changed = lines.with(at, lines[at]!.replace("40 €", "55 €"));
  expect(changed[at]).not.toBe(lines[at]);
  const done = await call("edit", { reference: own, markdown: changed.join("\n") });
  expect([done.failed, stored()]).toEqual([false, mine]);
  expect(done.text).toMatch(/not written:\n[^]*55 €/);
});

test("a resent row keeps its note links, and a link to no shared note reads as its title (25.1, 25.2, 25.5)", async () => {
  const { call, text, used } = fresh();
  await used();
  const made = await call("create", { folder: "Ideas", notes: ["# Plan\n| Day | Note |\n| - | - |\n| 1 | [[Oslo]] |\n| 2 | see [[Food]] |", "# Oslo\nFjord", "# Food\nRamen"] });
  expect(made.failed).toBe(false);
  const [plan, oslo, food] = [...new Set([...made.text.matchAll(/note:([0-9A-F-]{36})/g)].map((m) => m[1]!))], reference = `note:${plan}`;
  expect(shownRows(await text(reference))).toEqual([["Day", "Note"], ["1", `[[Oslo\\`, `note:${oslo}]]`], ["2", `see [[Food\\`, `note:${food}]]`]]);
  const old = (await text(reference)).split("\n").filter((l) => l.startsWith("|"));
  const sent = [old[0]!, old[1]!, old[3]!, old[2]!.replace("| 1 |", "| 5 |"), "| 6 | [[Gone]] |"].join("\n");
  expect((await call("edit", { reference, edits: [{ old: old.join("\n"), new: sent }] })).failed).toBe(false);
  const now = await text(reference);
  expect(now).toContain(`| 2 | see [[Food\\|note:${food}]] |\n| 5 | [[Oslo\\|note:${oslo}]] |`);
  expect([now.includes("Gone"), /Gone\\?\|note:/.test(now)]).toEqual([true, false]);
  for (const [id, has] of [[oslo, "Fjord"], [food, "Ramen"]]) expect(await text(`note:${id}`)).toContain(has!);
});

test("a link card is stored as a device stores it: its picture as PNG up to 1024 wide, a page without one as an icon, a map bare (37.1)", async () => {
  const sized = async (width: number, height: number) => new Uint8Array(await sharp({ create: { width, height, channels: 3, background: "red" } }).png().toBuffer());
  const cover = await cardPicture(await sized(2400, 1260));
  expect([cover.width, cover.height, Buffer.from(cover.bytes.slice(1, 4)).toString()]).toEqual([1024, 538, "PNG"]);
  // Over 50 megapixels is left out.
  expect((await cardPicture(await sized(8064, 6048))).width).toBe(1024);
  await expect(cardPicture(await sized(8064, 6300))).rejects.toThrow();
  const [wide, bare, map, store] = ["https://peaam.com/a", "https://news.ycombinator.com/", "https://maps.apple.com/?q=Lisbon", "https://apps.apple.com/app/id1"];
  const site = served({ [wide!]: { page: { title: "Wide", summary: "Notes", cover: async () => cover } }, [bare!]: { page: { title: "Bare" } }, [map!]: { page: { title: "Map" } }, [store!]: { page: { title: "App" } } });
  try {
    const { make, text, records, used } = fresh();
    await used();
    const reference = await make(`# Links\n![Wide](${wide})\n![Bare](${bare})\n![Map](${map})\n![App](${store})`), seen = await text(reference);
    for (const url of [wide, bare, map, store]) expect(seen).toContain(`(${url} "small")`);
    const cards = new Map(records("public.url").map((r) => {
      const f = Object.fromEntries(Object.entries(r.fields as Record<string, { value: unknown }>).map(([k, v]) => [k, /Encrypted$|^MetadataData$/.test(k) ? Buffer.from(String(v.value), "base64").toString() : v.value]));
      return [f.URLStringEncrypted as string, f];
    }));
    expect(cards.get(wide!)).toMatchObject({ MinimumSupportedNotesVersion: 14, TitleEncrypted: "Wide", SummaryEncrypted: "Notes", PreviewWidths: [1024], PreviewHeights: [538] });
    expect((cards.get(wide!)!.PreviewImages as unknown[]).length).toBe(1);
    expect([cards.get(bare!)!.MetadataData, cards.get(bare!)!.PreviewImages]).toEqual(['{"small_icons":true}', undefined]);
    expect([cards.get(map!)!.MetadataData, cards.get(map!)!.PreviewImages]).toEqual([undefined, undefined]);
    expect(cards.get(store!)!.MetadataData).toBe('{"small_icons":true}');
  } finally { site.mockRestore(); }
});

test("an account's first note keeps its small card, and a file added again under a new name takes it (37.4, 36.4)", async () => {
  const site = served({ "https://peaam.com/a": { page: { title: "A" } }, "https://peaam.com/list.txt": {} });
  try {
    for (const size of [' "small"', ""]) {
      const { call, make, text } = fresh(), reference = await make(`# Links\n![A](https://peaam.com/a${size})`);
      const got = (await call("read", { reference })).text;
      expect([got.includes('![A](https://peaam.com/a "small")'), /user changed/i.test(got), await text(reference)]).toEqual([true, false, '# Links\n![A](https://peaam.com/a "small")']);
    }
    const { call, make, text } = fresh(), reference = await make("# Files\n![a.txt](https://peaam.com/list.txt)\n![b.txt](https://peaam.com/list.txt)");
    const [a, b] = (await text(reference)).match(/attachment:[0-9A-F-]+/g)!;
    const done = await call("edit", { reference, edits: [{ old: `![b.txt](${b})`, new: `![c.txt](${a})` }] });
    expect(done.text).not.toMatch(/differently/);
    expect((await text(reference)).replace(/attachment:[0-9A-F-]+/g, "FILE")).toBe("# Files\n![a.txt](FILE)\n![c.txt](FILE)");
  } finally { site.mockRestore(); }
});

test("the reply names a line that reads differently, and not a file whose name has brackets or is missing (34.5)", async () => {
  const site = served({ "https://peaam.com/f.ttf": { uti: "public.truetype-ttf-font" }, "https://peaam.com/list.txt": {} });
  try {
    const { call, text } = fresh(), made = await call("create", { folder: "Ideas", markdown: "# Fonts\n![Font [ licensed ].ttf](https://peaam.com/f.ttf)\n![](https://peaam.com/list.txt)" });
    expect([made.failed, /differ/i.test(made.text)]).toEqual([false, false]);
    const reference = `note:${/note:([0-9A-F-]{36})/.exec(made.text)![1]}`, seen = await text(reference);
    expect([seen.match(/\]\(attachment:/g)?.length, /differ/i.test(seen)]).toEqual([2, false]);
    expect(seen).toContain("licensed");
    // A <br> starts a line of its own.
    const split = await call("edit", { reference, edits: [{ new: "Upper<br>Lower" }] });
    expect(await text(reference)).toContain("\nUpper\nLower");
    expect(split.text).toMatch(/differ[\s\S]*Upper[\s\S]*Lower/i);
  } finally { site.mockRestore(); }
});

test("a link to a note whose title holds a tag is not reported as reading differently on create (34.5)", async () => {
  const { call } = fresh(), made = await call("create", { folder: "Ideas", markdown: "# Balcony plan #outdoors\nTomatoes" }), id = /note:([0-9A-F-]{36})/.exec(made.text)![1];
  const wiki = await call("create", { folder: "Ideas", markdown: `# Wiki\n- [[Balcony plan|note:${id}]]\n- [[Balcony plan]] again` });
  const tagged = await call("create", { folder: "Ideas", markdown: `# Wiki two\n- [[Balcony plan #outdoors|note:${id}]]` });
  expect([wiki.failed, wiki.text, tagged.text]).toEqual([false, expect.not.stringMatching(/differ/i), expect.not.stringMatching(/differ/i)]);
});

test("an edit finds a file that stayed a link after its download failed, by the way AI wrote it (34.1)", async () => {
  const dead = "https://ruter.no/map_(1).pdf", sent = `![Metro map](${dead} "large")`, site = served({});
  try {
    const { call, text } = fresh(), made = await call("create", { folder: "Ideas", markdown: `# Oslo\n${sent}\nTickets` });
    expect(made.text).toContain("ruter.no");
    const reference = `note:${/note:([0-9A-F-]{36})/.exec(made.text)![1]}`;
    // Brackets in an address may read escaped.
    expect((await text(reference)).replace(/\\(?=[()])/g, "")).toBe(`# Oslo\n[Metro map](${dead})\nTickets`);
    const done = await call("edit", { reference, edits: [{ old: sent, new: "Ask at the station" }, { old: "![Metro map](https://ruter.no/other.pdf)", new: "" }, { old: "Tickets", new: "Tickets bought" }] });
    expect(done.text).toContain("https://ruter.no/other.pdf");
    expect(await text(reference)).toBe("# Oslo\nAsk at the station\nTickets bought");
  } finally { site.mockRestore(); }
});

test("a new address in place of a file that never downloaded is a file again, and other links stay links (35.1)", async () => {
  const dead = "https://ruter.no/map.pdf", live = "https://oslo.no/m.pdf", other = "https://a.no/t.pdf", site = served({ [live]: { uti: "com.adobe.pdf", name: "m.pdf" } });
  try {
    const note = `# Oslo\n[Metro map](${dead})\n[Terms](${other})`;
    const start = async () => { const app = fresh(), { reference, seen } = await app.reads(await app.make(`# Oslo\n![Metro map](${dead})\n[Terms](${other})`)); expect(seen).toBe(note); return { ...app, reference }; };
    for (const [how, input] of [
      ["its address alone", { edits: [{ old: dead, new: live }] }], ["as a link", { edits: [{ old: `[Metro map](${dead})`, new: `[Metro map](${live})` }] }],
      ["a whole rewrite", { markdown: `# Oslo\n[Terms](${other})\nThe map:\n[Metro map](${live})` }],
    ] as const) {
      const { call, text, reference } = await start();
      expect((await call("edit", { reference, ...input })).failed).toBe(false);
      const got = await text(reference);
      expect([how, /!\[[^\]]*\]\(attachment:/.test(got), got.includes(`[Terms](${other})`), got.includes(live)]).toEqual([how, true, true, false]);
    }
    const { call, text, reference } = await start(), again = await call("edit", { reference, edits: [{ old: dead, new: "https://oslo.no/gone.pdf" }] });
    expect(again.text).toContain("oslo.no/gone.pdf");
    expect(await text(reference)).toBe(note.replace(dead, "https://oslo.no/gone.pdf"));
  } finally { site.mockRestore(); }
});
