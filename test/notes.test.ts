// Notes, tables, drawings, search and the sign-in proof, written and read back by Peaam's own code. Whether Apple takes them is for test/regression.ts. Run: bun test
import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { classifyNoteText } from "../src/apple/codec/decodeNoteRecord";
import { decodeTableMarkdown, encodeTableDocument, parseTableDocument } from "../src/apple/codec/decodeTableRecord";
import { reconcileNoteFormat } from "../src/apple/codec/formatReconcile";
import { findMarkdownTableBlocks } from "../src/apple/codec/markdownTable";
import { applyTextEdit, buildInitialNoteDocument, encodeNoteDocument, parseNoteDocument, putStyles, type NoteDocument } from "../src/apple/codec/noteDocument";
import { compressNoteDocument, decompressNoteDocument } from "../src/apple/codec/noteText";
import { applyTableEdit } from "../src/apple/codec/tableEdit";
import { buildTableDocument } from "../src/apple/codec/tableSeed";
import { draft, standing, type DraftContext } from "../src/core/draft";
import { newDrawing, redraw } from "../src/core/drawing";
import { applyEdits, fromMarkdown, normalize } from "../src/core/edit";
import { loadIndex } from "../src/core/index";
import { layoutNote, type Line } from "../src/core/layout";
import { changedLines } from "../src/core/notes";
import { rank, relatedNotes } from "../src/core/search";
import { packText } from "../src/core/text";
import { accounts, noteIndex } from "../src/store";

// The same seed gives the same notes.
let state = 11;
const random = (n: number) => { state = (state * 1103515245 + 12345) & 0x7fffffff; return (state >> 8) % n; };
const pick = <T>(list: readonly T[]) => list[random(list.length)]!;
const times = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const [PEAAM, OTHER] = [new Uint8Array(16).fill(3), new Uint8Array(16).fill(4)];

const WORDS = "temple garden river market lantern вулиця храм сніданок 温泉 神社 marché Straße mañana 👨‍👩‍👧 🍜".split(" ");
const STYLES = ["**#**", "*#*", "~~#~~", "<u>#</u>", "==#==", "`#`", '<mark color="purple">#</mark>', '<mark color="blue">#</mark>', "[#](https://peaam.com/?a=1)"];
const words = (n: number) => times(n, () => (random(5) ? pick(WORDS) : pick(STYLES).replace("#", pick(WORDS)))).join(" ");
const line = () => `${pick(["", "", "> ", "- ", "  - ", "+ ", "- [ ] ", "- [x] ", "### "])}Line ${random(1e6)} ${words(5)}`;
const note = () => ["# Trip", ...times(8, (i) => [`## Day ${i}`, ...times(4, line), ...times(random(4), (n) => `${n + 1}. Step ${words(2)}`), "### Code", "```ts", `const day = ${i}; # not a title`, "```"]).flat()].join("\n");

const context = (over: Partial<DraftContext> = {}): DraftContext => ({ paragraphs: [], slotsOf: () => [], cardsByUrl: new Map(), claimed: new Set(), link: async () => null, unlinked: new Set(), results: new Map(), answers: { live: [], plain: [], old: [] }, tagsReady: false, ...over });
const drafted = async (markdown: string, old: readonly Line[] = [], ctx = context()) => standing(await draft(old, normalize(markdown).split("\n"), ctx));
const textOf = (paragraphs: { text: string }[]) => paragraphs.map((p) => p.text).join("\n");
const pack = (doc: NoteDocument) => compressNoteDocument(encodeNoteDocument(doc));
const unpack = (bytes: Buffer) => parseNoteDocument(new Uint8Array(decompressNoteDocument(bytes)));
const styled = (doc: NoteDocument, paragraphs: Awaited<ReturnType<typeof drafted>>, by: Uint8Array, lines?: ReturnType<typeof changedLines>) => { const done = reconcileNoteFormat(doc, paragraphs, by, lines?.fresh, lines?.touched); if (!done.ok) throw new Error(done.reason); return pack(doc); };
function open(bytes: Buffer) {
  const read = classifyNoteText(bytes);
  if (read.status !== "ok" || !read.format) throw new Error("The note does not read.");
  return { markdown: read.markdownText, format: read.format };
}
// A note ends with an empty line, as devices keep it.
const read = (bytes: Buffer) => open(bytes).markdown.trimEnd();
const write = async (markdown: string) => { const p = await drafted(fromMarkdown(markdown)); return styled(buildInitialNoteDocument(textOf(p), PEAAM), p, PEAAM); };
async function edit(bytes: Buffer, edits: { old: string; new: string }[], by = PEAAM) {
  const { markdown, format } = open(bytes), { lines } = layoutNote(format, markdown, []), { text, unfit } = applyEdits(markdown, edits);
  if (unfit.length) throw unfit[0]!.why;
  const p = await drafted(fromMarkdown(text, markdown), lines, context({ paragraphs: format })), doc = unpack(bytes), was = doc.text;
  applyTextEdit(doc, textOf(p), { replicaId: by });
  return styled(doc, p, by, changedLines({ old: was, new: doc.text }, p));
}

describe("notes", () => {
  test("40 notes read back as written, and after edits by two writers only what was asked differs", async () => {
    for (let n = 0; n < 40; n++) {
      let want = note(), bytes = await write(want);
      expect(read(bytes)).toBe(want);
      for (let i = 0; i < 4; i++) {
        const old = pick(want.split("\n").filter((l) => l.includes("Line "))), fresh = pick([line(), `${old} more`, `${old}\n${line()}`]);
        want = want.replace(old, () => fresh);
        bytes = await edit(bytes, [{ old, new: fresh }], i % 2 ? OTHER : PEAAM);
        expect(read(bytes)).toBe(want);
      }
    }
  });
  test("a removed line leaves alone, and going back to a version returns it exactly", async () => {
    for (let n = 0; n < 20; n++) {
      const first = await write(note()), was = open(first), gone = pick(was.markdown.split("\n").filter((l) => l.includes("Line ")));
      const less = await edit(first, [{ old: `${gone}\n`, new: "" }]);
      expect(open(less).markdown).toBe(was.markdown.replace(`${gone}\n`, ""));
      const doc = unpack(less), then = unpack(first);
      applyTextEdit(doc, then.text, { replicaId: PEAAM, whole: true });
      putStyles(doc, then.attributeRuns, PEAAM);
      expect(open(pack(doc))).toEqual(was);
    }
  });
  test("a changed number changes its live totals, in the money they were written in", async () => {
    const SLOT = "\uFFFC", sums = "Sums\nfence = 1200€\nsoil = 300€\ntotal = fence + soil\ntotal = 1500€\nhalf = total / 4\nhalf = 375€";
    const first = await draft([], sums.split("\n"), context()), results = new Map<number, string>(), slots = first.map((d) => d.uses.map((u) => { if (u.kind !== "result") throw new Error(u.kind); return results.set(results.size, u.value).size - 1; }));
    expect([...results.values()]).toEqual(["1500€", "375€"]);
    const paragraphs = first.map((d) => d.para), { lines, markdown } = layoutNote(paragraphs, textOf(paragraphs), [...results.values()].map((v) => ` = ${v}`));
    expect([markdown, textOf(paragraphs).split(SLOT).length]).toEqual([sums, 3]);
    const next = await draft(lines, sums.replace("1200", "1350").split("\n"), context({ paragraphs, results, slotsOf: (p) => slots[p] ?? [] }));
    expect(next.flatMap((d) => d.uses).map((u) => u.kind === "result" && u.value)).toEqual(["1650€", "412.50€"]);
  });
});

test("tables keep every cell and style while rows and columns come, go and change", () => {
  const cell = () => (random(6) ? words(1 + random(3)) : ""), show = (grid: string[][]) => [grid[0]!, grid[0]!.map(() => "-"), ...grid.slice(1)].map((r) => `| ${r.join(" | ")} |`).join("\n");
  const cells = (grid: string[][]) => findMarkdownTableBlocks(show(grid))[0]!.grid;
  // The table as its cells read, since an empty cell has more than one spelling.
  const shown = (bytes: Buffer) => findMarkdownTableBlocks(decodeTableMarkdown(bytes))[0]!.grid;
  for (let n = 0; n < 60; n++) {
    let grid = times(2 + random(6), () => times(2 + random(4), () => "")).map((_, __, all) => all[0]!.map(cell)), bytes = buildTableDocument(cells(grid), PEAAM);
    expect(shown(bytes)).toEqual(cells(grid));
    for (let i = 0; i < 5; i++) {
      grid = grid.map((r) => [...r]);
      const row = random(grid.length), column = random(grid[0]!.length), how = random(5);
      if (how === 0) grid.splice(row, 0, grid[0]!.map(cell));
      else if (how === 1 && grid.length > 2) grid.splice(row, 1);
      else if (how === 2) grid.forEach((r) => r.splice(column, 0, cell()));
      else if (how === 3 && grid[0]!.length > 2) grid.forEach((r) => r.splice(column, 1));
      else grid[row]![column] = cell();
      const doc = parseTableDocument(bytes);
      applyTableEdit(doc, cells(grid), i % 2 ? OTHER : PEAAM);
      bytes = encodeTableDocument(doc);
      expect(shown(bytes)).toEqual(cells(grid));
    }
  }
});

test("a drawing reads back as drawn, and a changed shape leaves the others' strokes alone", () => {
  const shapes = ['<path id="rail" d="M60 220 L700 220" fill="none" stroke="#222222"/>', '<circle id="sun" cx="600" cy="90" r="40" fill="none" stroke="#222222"/>', '<text id="label" x="60" y="60" font-size="32">Київ 京都</text>'];
  const svg = (list: string[], id = "") => `<svg${id} viewBox="0 0 768 300" ink="pen">\n${list.join("\n")}\n</svg>`, records = (made: ReturnType<typeof newDrawing>) => new Map(made.kept.parts.map((p) => [p.id, p.records]));
  const first = newDrawing(svg(shapes), "D");
  for (const s of shapes) expect(first.svg).toContain(s);
  const moved = shapes.map((s) => s.replace('cx="600"', 'cx="500"')), next = redraw(first.paper.bytes, "D", svg(moved, ' id="D"'), first.kept, OTHER);
  for (const s of moved) expect(next.svg).toContain(s);
  const [was, is] = [records(first), records(next)];
  expect([is.get("rail"), is.get("label")]).toEqual([was.get("rail"), was.get("label")]);
  expect(is.get("sun")).not.toEqual(was.get("sun"));
  expect(redraw(next.paper.bytes, "D", svg([moved[0]!], ' id="D"'), next.kept, OTHER).kept.parts.map((p) => p.id)).toEqual(["rail"]);
});

describe("search", () => {
  const { id } = accounts.upsert({ apple_id: "search@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
  noteIndex.upsertFolder(id, { id: "F", title: "Travel", parentId: null });
  const add = (name: string, title: string, body: string, files: string[] = []) => noteIndex.upsertNote(id, { id: name, title, snippet: "", ...packText(`${title}\n${body}`, files.map((text, i) => ({ id: `${name}${i}`, uti: "com.adobe.pdf", text }))), folderId: "F", modified: 1, created: 1, tag: "1", textTag: "1" });
  add("japan", "Japan", "Breakfast at Zefirka, then the onsen in Hakone. #family", ["Guide.pdf\nseat reservations"]);
  add("onsen", "Hot springs", "Hakone has an onsen with a garden view.");
  add("kyiv", "Київ", "Снідали в кав'ярні біля храму.");
  add("kyoto", "旅行", "京都の温泉と神社");
  for (let i = 0; i < 20; i++) add(`other${i}`, `Bill ${i}`, `Electricity invoice number ${i}, paid by card.`);
  noteIndex.saveSyncToken(id, "s", true);
  const first = async (query: string) => { const index = loadIndex(id); return (await rank([...index.notes.values()], index, query)).hits[0]?.note.id; };
  test("finds a note by a word, a typo, a tag, a word in a file, and in any language", async () => {
    for (const [query, want] of [["zefirka", "japan"], ["zefrika", "japan"], ["#family", "japan"], ["reservations", "japan"], ["springs", "onsen"], ["храм", "kyiv"], ["温泉", "kyoto"], ["nothinglikeit", undefined]] as const) expect([query, await first(query)]).toEqual([query, want]);
  });
  test("a related note shares telling words, and others stay out", () => {
    const index = loadIndex(id);
    expect(relatedNotes(index.notes.get("japan")!, [...index.notes.values()], index).map((r) => r.note.id)).toEqual(["onsen"]);
  });
});

test("the browser's proof of a password holds by the standard's own math, and a wrong one fails", async () => {
  // Public math of SRP-6a (RFC 5054), worked out here on its own: what a verifier must accept.
  const source = await Bun.file(new URL("../src/web/static/srp.js", import.meta.url)).text(), page: { AppleSRP?: any } = {};
  new Function("window", source)(page);
  // The 2048-bit group of RFC 5054.
  const N = BigInt("0xAC6BDB41324A9A9BF166DE5E1389582FAF72B6651987EE07FC3192943DB56050A37329CBB4A099ED8193E0757767A13DD52312AB4B03310DCD7F48A9DA04FD50E8083969EDB767B0CF6095179A163AB3661A05FBD5FAAAE82918A9962F0B93B855F97993EC975EEAA80D740ADBF4FF747359D041D5C33EA71D281E446B14773BCA97B43A23FB801676BD207A436C6481F1D2B9078717461A5B9D32E688F87748544523B524B0D57D5EA77A2775D2ECFA032CFBDBF52FB3786160279004E57AE6AF874E7303CE53299CCC041C7BC308D82A5698F3A8D0C38271AE35F8E9DBFBB694B5C803D89F7AE435DE236D525F54759B65E372FCD68EF20FA7111F9E4AFF73");
  const power = (base: bigint, by: bigint) => { let out = 1n; for (base %= N; by; by >>= 1n, base = (base * base) % N) if (by & 1n) out = (out * base) % N; return out; };
  const hash = (...parts: (string | Uint8Array)[]) => { const h = createHash("sha256"); for (const p of parts) h.update(p); return h.digest(); };
  const number = (bytes: Uint8Array) => BigInt(`0x${Buffer.from(bytes).toString("hex")}`), bytes = (n: bigint) => Buffer.from(n.toString(16).padStart(512, "0"), "hex");
  for (const protocol of ["s2k", "s2k_fo"]) {
    const salt = randomBytes(16), iteration = 1000, secret = hash("correct horse"), key = pbkdf2Sync(protocol === "s2k" ? secret : secret.toString("hex"), salt, iteration, 32, "sha256");
    const verifier = power(2n, number(hash(salt, hash(":", key)))), b = number(randomBytes(32)), B = (number(hash(bytes(N), bytes(2n))) * verifier + power(2n, b)) % N;
    const client = await page.AppleSRP.generateClient(), A = number(Buffer.from(client.aBase64, "base64"));
    const session = hash(bytes(power(A * power(verifier, number(hash(bytes(A), bytes(B)))), b))), g = hash(bytes(2n));
    const m1 = hash(hash(bytes(N)).map((v, i) => v ^ g[i]!), hash("me@example.test"), salt, bytes(A), bytes(B), session), m2 = hash(bytes(A), m1, session);
    const prove = (password: string) => page.AppleSRP.computeProof("Me@example.test", password, client, { salt: salt.toString("base64"), b: bytes(B).toString("base64"), iteration, protocol, c: "c" });
    expect(await prove("correct horse")).toEqual({ m1: m1.toString("base64"), m2: m2.toString("base64"), c: "c" });
    expect((await prove("wrong horse")).m1).not.toBe(m1.toString("base64"));
  }
});
