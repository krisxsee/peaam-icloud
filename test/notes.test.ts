// Notes, tables, drawings, search and the sign-in proof, written and read back by Peaam's own code. Whether Apple takes them is for test/apple.ts. Run: bun test
import { createHash, pbkdf2Sync, randomBytes } from "node:crypto";
import { describe, expect, test } from "bun:test";
import sharp from "sharp";
import { classifyNoteText } from "../src/apple/codec/decodeNoteRecord";
import { decodeTableMarkdown, encodeTableDocument, parseTableDocument } from "../src/apple/codec/decodeTableRecord";
import { reconcileNoteFormat } from "../src/apple/codec/formatReconcile";
import { findMarkdownTableBlocks } from "../src/apple/codec/markdownTable";
import { applyTextEdit, buildInitialNoteDocument, encodeNoteDocument, parseNoteDocument, putStyles, type NoteDocument } from "../src/apple/codec/noteDocument";
import { compressNoteDocument, decompressNoteDocument } from "../src/apple/codec/noteText";
import { buildPaperAsset, readPaper } from "../src/apple/codec/paperBundle";
import { applyTableEdit } from "../src/apple/codec/tableEdit";
import { buildTableDocument } from "../src/apple/codec/tableSeed";
import { draft, standing, type DraftContext } from "../src/core/draft";
import { drawingSvg, newDrawing, redraw } from "../src/core/drawing";
import { applyEdits, fromMarkdown, normalize } from "../src/core/edit";
import { loadIndex } from "../src/core/index";
import { layoutNote, merge, readLayout, type Line } from "../src/core/layout";
import { cellWithEmbeds, changedLines, differing, storedCells } from "../src/core/notes";
import { cardPicture } from "../src/core/preview";
import { cardFields, resultRecord, resultShown } from "../src/core/records";
import { rank, relatedNotes } from "../src/core/search";
import { packText } from "../src/core/text";
import { accounts, noteIndex } from "../src/store";
import { rule, type Random } from "./random";

const [PEAAM, OTHER] = [new Uint8Array(16).fill(3), new Uint8Array(16).fill(4)];
const WORDS = "temple garden river market lantern вулиця храм сніданок 温泉 神社 marché Straße mañana 👨‍👩‍👧 🍜 🇺🇦 שלום مرحبا नमस्ते cafe\u0301 100% C++ a_b 5€ (soon) half/half".split(" ");
const STYLES = ["**#**", "*#*", "~~#~~", "<u>#</u>", "==#==", '<mark color="purple">#</mark>', '<mark color="blue">#</mark>', "[#](https://peaam.com/?a=1)"];
const words = (r: Random, n: number) => r.times(n, () => (r.n(5) ? r.pick(WORDS) : r.pick(STYLES).replace("#", r.pick(WORDS)))).join(" ");
const line = (r: Random) => `${r.pick(["", "", "> ", "- ", "  - ", "+ ", "- [ ] ", "- [x] ", "### "])}Line ${r.n(1e9)} ${words(r, 1 + r.n(6))}`;
const note = (r: Random, size: number) => ["# Trip", ...r.times(size, (i) => [`## Day ${i}`, ...r.times(r.n(6), () => line(r)), ...r.times(r.n(4), (n) => `${n + 1}. Step ${words(r, 2)}`), ...(r.n(3) ? [] : ["### Code", "```ts", `const day = ${i}; # not a title`, "", "```"]), ...(r.n(4) ? [] : ["", "Next"])]).flat()].join("\n");
// Marks that open nothing, close nothing or cross each other, as an AI or a page may send them.
const MESS = ["**", "*", "_", "~~", "==", "`", "```", "<u>", "</u>", "<mark>", "</mark>", "[", "](", ")", "[[", "]]", "|", "| - |", "\\", "#", "# ", "- ", "> ", "1. ", "- [ ] ", "    ", "\t", "\n", "\n\n", "&amp;", "<", ">", "---", "![", "<svg", "\u200b", "\u00a0", "=", "$", "0.", "a", "word", "слово", "温泉", "🍜"];

const context = (over: Partial<DraftContext> = {}): DraftContext => ({ paragraphs: [], slotsOf: () => [], cardsByUrl: new Map(), claimed: new Set(), link: async () => null, unlinked: new Set(), results: new Map(), answers: { live: [], plain: [], old: [] }, tagsReady: false, ...over });
const drafted = async (markdown: string, old: readonly Line[] = [], ctx = context()) => standing(await draft(old, normalize(markdown, new Set(old.map((l) => l.text))).split("\n"), ctx));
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
const write = async (markdown: string, ctx = context()) => { const p = await drafted(fromMarkdown(markdown), [], ctx); return styled(buildInitialNoteDocument(textOf(p), PEAAM), p, PEAAM); };
const replaced = (markdown: string, edits: { old: string; new: string }[]) => { const { text, unfit } = applyEdits(markdown, edits); if (unfit.length) throw unfit[0]!.why; return text; };
/** The note after a writer who knew it as `base` made it `text`, joined with what others changed since, as an edit does it. */
async function save(bytes: Buffer, base: string, text: string, by = PEAAM) {
  const { markdown, format } = open(bytes), { lines } = layoutNote(format, markdown, []), merged = merge(base.split("\n"), lines.map((l) => l.text), fromMarkdown(text, base).split("\n"), []);
  const p = await drafted(merged.markdown, lines, context({ paragraphs: format })), doc = unpack(bytes), was = doc.text;
  applyTextEdit(doc, textOf(p), { replicaId: by });
  return { bytes: styled(doc, p, by, changedLines({ old: was, new: doc.text }, p)), kept: merged.kept };
}
const edit = async (bytes: Buffer, edits: { old: string; new: string }[], by = PEAAM) => { const { markdown } = open(bytes); return (await save(bytes, markdown, replaced(markdown, edits), by)).bytes; };
const back = (bytes: Buffer, version: Buffer) => { const doc = unpack(bytes), then = unpack(version); applyTextEdit(doc, then.text, { replicaId: PEAAM, whole: true }); putStyles(doc, then.attributeRuns, PEAAM); return pack(doc); };
const own = (text: string) => text.split("\n").filter((l) => l.includes("Line "));

describe("notes", () => {
  rule("a note reads back as written, and after each edit by either writer only what was asked differs", 300, async (r, size) => {
    let want = note(r, size), bytes = await write(want);
    expect(read(bytes)).toBe(want);
    for (let i = 0; i < 4 && own(want).length; i++) {
      const old = r.pick(own(want)), fresh = r.pick([line(r), `${old} more`, `${old}\n${line(r)}`, `${line(r)}\n${old}`]);
      want = want.replace(old, () => fresh);
      bytes = await edit(bytes, [{ old, new: fresh }], r.pick([PEAAM, OTHER]));
      expect(read(bytes)).toBe(want);
    }
  });
  rule("any earlier version comes back exactly, styles too, and so does the one it replaced", 150, async (r, size) => {
    let bytes = await write(note(r, size));
    const versions = [bytes];
    for (let i = 0; i < 1 + r.n(5); i++) {
      const old = r.pick([...own(read(bytes)), "# Trip"]);
      bytes = r.n(4) ? await edit(bytes, [old === "# Trip" || r.n(2) ? { old, new: `${old}\n${line(r)}` } : { old: `${old}\n`, new: "" }].filter((e) => read(bytes).includes(e.old)), r.pick([PEAAM, OTHER])) : back(bytes, r.pick(versions));
      versions.push(bytes);
    }
    for (let i = 0; i < 3; i++) {
      const to = r.pick(versions), left = bytes;
      bytes = back(bytes, to);
      expect(open(bytes)).toEqual(open(to));
      expect(open(back(bytes, left))).toEqual(open(left));
    }
  });
  rule("the user and the AI change one note at once: the user's lines all stay, and the AI's are in or named", 300, async (r, size) => {
    const first = await write(note(r, size)), base = open(first).markdown;
    const change = (text: string, by: string) => {
      const lines = text.split("\n"), wrote: string[] = [];
      for (let i = 0; i < 1 + r.n(size); i++) {
        const fresh = `${by} Line ${r.n(1e9)} ${words(r, 3)}`, places = lines.flatMap((l, k) => (l.includes("Line ") ? [k] : [])), at = places.length ? r.pick(places) : 0;
        if (!at || r.n(2)) { lines.splice(at + 1, 0, fresh); wrote.push(fresh); }
        else if (r.n(2)) { lines[at] = fresh; wrote.push(fresh); }
        else lines.splice(at, 1);
      }
      return { text: lines.join("\n"), wrote: wrote.filter((l) => lines.includes(l)) };
    };
    const user = change(base, "User"), ai = change(base, "AI"), now = (await save(first, base, user.text, OTHER)).bytes;
    expect(open(now).markdown).toBe(user.text);
    const { bytes, kept } = await save(now, base, ai.text), got = open(bytes).markdown.split("\n");
    for (const l of user.wrote) expect([l, got.filter((g) => g === l).length]).toEqual([l, 1]);
    for (const l of ai.wrote) if (!kept.some((k) => k.ai.includes(l))) expect([l, got.filter((g) => g === l).length]).toEqual([l, 1]);
    for (const l of own(base)) if (user.text.includes(l) && ai.text.includes(l)) expect(got).toContain(l);
    // Going back to what the user had returns it exactly.
    expect(open(back(bytes, now))).toEqual(open(now));
  });
  rule("broken markdown loses no word, and an edit beside it leaves it as it was", 1500, async (r, size) => {
    const mess = r.times(size * 3, (i) => (r.n(4) ? r.pick(MESS) : `kept${i}x `)).join(r.pick(["", "", " "]));
    // A [[link|name]] to no note stays as its title, and the reply names the link whole.
    const named: string[] = [], bytes = await write(`Title\nLine 1\n${mess}`, context({ link: async (raw) => (named.push(raw), null) })), seen = open(bytes).markdown, all = (text: string) => [...text.matchAll(/kept\d+x/g)].map((m) => m[0]);
    for (const word of all(mess)) if (!all(seen).includes(word) && !named.some((n) => n.includes(word))) throw new Error(`${word} is lost:\n${mess}\nreads\n${seen}`);
    expect([mess, open(await edit(bytes, [{ old: "Line 1", new: "Line 1\nLine 2" }], OTHER)).markdown]).toEqual([mess, seen.replace("Line 1", "Line 1\nLine 2")]);
  });
  test("inline code lands as plain words, and a # or [[ in it makes no tag or link", async () => {
    const asked: string[] = [], ctx = context({ tagsReady: true, link: async (raw) => (asked.push(raw), null) }), bytes = await write("Trip\nRun `npm test`, not **`#build`** or <code>[[Home]]</code>", ctx);
    expect(read(bytes)).toBe("Trip\nRun npm test, not **#build** or [[Home]]");
    expect(asked).toEqual([]);
    expect(unpack(bytes).attributeRuns.some((run) => run.font || run.emphasis || run.attachmentInfo)).toBe(false);
  });
  test("three dashes on their own line are Apple's divider, and one a device put on a heading line reads the same", async () => {
    const uses = (await draft([], "Trip\n---\nDay 1\n> ---\n```\n---\n```".split("\n"), context())).map((d) => d.uses.map((u) => u.kind));
    expect(uses).toEqual([[], ["divider"], [], [], []]);
    const heading = open(await write("Trip\n## Day 1")).format.map((p) => (p.text === "Day 1" ? { ...p, text: "\uFFFC", spans: [] } : p));
    expect(layoutNote(heading.slice(0, 2), "# Trip\n## \uFFFC", ["---"]).markdown).toBe("# Trip\n---");
  });
  test("``` typed as text stays text when another line changes, [[|name]] keeps its words, and a link with no words shows its address", async () => {
    const bytes = await write("Trip\nHotel\n[[|see you]]\n[](https://peaam.com/a)\n\u200b```\nFood"), was = open(bytes).markdown;
    expect(was).toContain("see you");
    expect(was).toContain("https://peaam.com/a");
    expect(open(await edit(bytes, [{ old: "Hotel", new: "Hotel, 2 nights" }])).markdown).toBe(was.replace("Hotel", "Hotel, 2 nights"));
  });
  rule("a changed number changes every total that hangs on it, checked by math of its own", 400, async (r, size) => {
    // Each name with its value worked out here, apart from Peaam.
    const names: { name: string; value: () => number; text: string; sum: boolean; number: number }[] = [], money = r.pick(["", "€"]);
    const input = () => 1 + r.n(5000);
    for (let i = 0; i < 2; i++) { const it = { name: `in${"abcdefgh"[i]}`, number: input(), text: "", sum: false, value: () => it.number }; names.push(it); }
    for (let i = 0; i < size; i++) {
      const [a, b] = [r.pick(names), r.pick(names)], n = 2 + r.n(9);
      const [text, value] = r.pick<[string, () => number]>([
        [`${a.name} + ${b.name}`, () => a.value() + b.value()], [`${a.name} - ${b.name}`, () => a.value() - b.value()], [`${a.name} * ${n}`, () => a.value() * n], [`${a.name} / ${n}`, () => a.value() / n],
        [`(${a.name} + ${b.name}) / ${n}`, () => (a.value() + b.value()) / n], [`${a.name} + ${b.name} * ${n}`, () => a.value() + b.value() * n], [`${a.name} * ${n}%`, () => (a.value() * n) / 100], [`${a.name} - ${b.name} - ${a.name}`, () => a.value() - b.value() - a.value()],
      ]);
      names.push({ name: `sum${"abcdefgh"[i]}`, text, value, sum: true, number: 0 });
    }
    const shown = (n: number) => `${Number(n.toFixed(2))}${money}`;
    const text = () => ["Sums", ...names.flatMap((n) => (n.sum ? [`${n.name} = ${n.text}`, `${n.name} = ${shown(n.value())}`] : [`${n.name} = ${n.number}${money}`]))];
    const first = await draft([], text(), context()), results = new Map<number, string>(), slots = first.map((d) => d.uses.map((u) => { if (u.kind !== "result") throw new Error(u.kind); return results.set(results.size, u.value).size - 1; }));
    expect(results.size).toBe(size);
    const paragraphs = first.map((d) => d.para), { lines, markdown } = layoutNote(paragraphs, textOf(paragraphs), [...results.values()].map((v) => ` = ${v}`)), was = markdown.split("\n");
    names[r.n(2)]!.number = input();
    // The AI changes the number alone and leaves the old totals under it.
    const next = await draft(lines, text().map((l, i) => (names.some((n) => !n.sum && l.startsWith(`${n.name} = `)) ? l : was[i]!)), context({ paragraphs, results, slotsOf: (p) => slots[p] ?? [] }));
    const totals = next.flatMap((d) => d.uses).map((u) => (u.kind === "old" ? results.get(u.slot)! : u.kind === "result" ? u.value : u.kind));
    names.filter((n) => n.sum).forEach((n, i) => { const places = /\.(\d+)/.exec(totals[i]!)?.[1]!.length ?? 0; if (!(Math.abs(Number(totals[i]!.replace("€", "")) - n.value()) <= 0.5 / 10 ** places + 1e-6) || totals[i]!.endsWith("€") !== !!money) throw new Error(`${n.name} = ${n.text} shows ${totals[i]} for ${n.value()} in\n${text().join("\n")}`); });
  });
});

describe("math", () => {
  // The note as the AI reads it back, every live answer in curly brackets.
  const saved = async (text: string, old?: { drafts: Awaited<ReturnType<typeof draft>>; lines: readonly Line[]; results: string[] }) => {
    const ctx = context(old && { paragraphs: old.drafts.map((d) => d.para), results: new Map(old.results.entries()), slotsOf: (p) => { let n = old.drafts.slice(0, p).reduce((sum, d) => sum + d.uses.length, 0); return old.drafts[p]!.uses.map(() => n++); } });
    const drafts = await draft(old?.lines ?? [], text.split("\n"), ctx), results = drafts.flatMap((d) => d.uses).map((u) => { if (u.kind === "old") return old!.results[u.slot]!; if (u.kind !== "result") throw new Error(u.kind); return u.value; });
    const paragraphs = drafts.map((d) => d.para);
    let n = 0;
    return { drafts, results, answers: ctx.answers, shown: textOf(paragraphs).replace(/\uFFFC/g, () => `{${results[n++]}}`), ...readLayout(paragraphs, results.map((v) => ` = ${v}`)) };
  };

  test("an answer is live wherever a device makes it live: alone, over names, in a sentence, a list, bold, with units", async () => {
    const live = ["12 + 30 {42}", "50 - 9 {41}", "6 * 7,5 {45}", "6 * 7.5 {45}", "10 / 3 {3,333}", "(2 + 3) * 4 {20}", "2^10 {1.024}", "5 - 9 {-4}", "1500 * 1000 {1.500.000}", "150 * 20% {30}", "$12,50 + $8 {$20,50}", "sqrt(81) {9}", "2 * pi {6,283}", "price = 40", "price * 2 {80}", "price + 10 {50}", "5 km + 300 m {5,3 km}", "Lunch for four: 4 × 15 {60} and a tip", "**7 + 8 {15}**", "10 / 0 {}", "- 9 + 9 {18}", "- [ ] 30 - 5 {25}"];
    const text = live.map((l) => l.replace(/\{(.*?)\}/, (_, v) => `= ${v}`.trimEnd())).join("\n"), note = await saved(text);
    expect(note.shown).toBe(live.join("\n").replace(/\*\*|^- (\[ \] )?| (?=\{)/gm, ""));
    expect(note.markdown.replace(/ +$/gm, "")).toBe(text);
    expect(note.answers.plain).toEqual([]);
  });

  test("a result is stored in the form Notes recalculated, and a device's reads with ordinary spaces", () => {
    const record = (value: string) => resultRecord("A", "N", value, 5).fields;
    const stored = (value: string) => { const fields = record(value); return [fields.AltTextEncrypted, fields.TokenContentIdentifierEncrypted].map((f) => Buffer.from((f as { value: string }).value, "base64")); };
    expect(stored("42")[0]!.toString()).toBe("\u200e = 42");
    expect(record("42").MinimumSupportedNotesVersion).toEqual({ value: 14 });
    // Bytes read from a result made on a Mac.
    expect(resultShown(Buffer.from("e2808ee280893de280893432", "hex").toString())).toBe(" = 42");
    expect([stored("42")[1]!.toString(), stored("")[1]!.toString()]).toEqual(["ICInlineAttachmentCalculateStateValidLTR", "ICInlineAttachmentCalculateStateInvalidLTR"]);
    expect(resultShown(stored("42")[0]!.toString())).toBe(" = 42");
  });

  test("words, dates, codes and wrong sums over plain numbers stay as written", async () => {
    const text = ["a = 5", "x = y", "Flight 12-30 = 5 seats", "2026-12-27 = Sunday", "Call 555-0100 = 24 hours", "2 + 2 = 5", "https://peaam.com/?a-1=2", "3 cats + 2 dogs = 5 pets"].join("\n"), note = await saved(text);
    expect(note.results).toEqual([]);
    expect(note.shown).toBe(text);
  });

  test("a changed number changes the answers without a name that hang on it", async () => {
    const first = await saved("price = 40\nprice * 2 = 80\nTwo nights: 2 * 60 = 120 in all");
    const next = await saved(first.markdown.replace("price = 40", "price = 50").replace("2 * 60", "2 * 70"), first);
    expect(next.shown).toBe("price = 50\nprice * 2{100}\nTwo nights: 2 * 70{140} in all");
  });

  test("an answer styled on a device reads without stray marks, and its style survives an edit", async () => {
    for (const [mark, style] of [["**", "bold"], ["*", "italic"], ["~~", "strikethrough"]] as const) for (const kind of ["### ", "## ", "- ", ""]) {
      const { format } = open(await write(`Title\nfees = 12 * 80\n${kind}fees ${mark}X${mark}`)), { markdown } = readLayout(format.map((p) => ({ ...p, text: p.text.replace("X", "\uFFFC") })), [" = 960"]);
      expect(markdown.split("\n")[2]).not.toMatch(/[*~]/);
      const last = (await saved(markdown)).drafts[2]!.para;
      expect(last.spans.at(-1)![style]).toBe(true);
      expect(last.spans[0]![style]).toBeFalsy();
    }
  });

  test("a styled answer in a heading reads without stray marks and saves back the same", async () => {
    for (const text of ["fees = 12 * 80\n### fees **= 960**", "fees = 12 * 80\n## fees = **960**", "**fees = 12 * 80**\n*fees = 960*", "fees = 12 * 80\nfees ~~= 960~~"]) {
      const first = await saved(text), again = await saved(first.markdown);
      expect(first.results).toEqual(["960"]);
      expect(first.markdown).not.toMatch(/\*\* =|\* =|~~ =/);
      expect(again.drafts.map((d) => [d.para.text, d.para.spans])).toEqual(first.drafts.map((d) => [d.para.text, d.para.spans]));
    }
  });
});

rule("a table keeps every cell and style while rows and columns come, go and change", 300, (r, size) => {
  const cell = () => (r.n(6) ? words(r, 1 + r.n(3)) : ""), show = (grid: string[][]) => [grid[0]!, grid[0]!.map(() => "-"), ...grid.slice(1)].map((c) => `| ${c.join(" | ")} |`).join("\n");
  const cells = (grid: string[][]) => findMarkdownTableBlocks(show(grid))[0]!.grid;
  // The table as its cells read, since an empty cell has more than one spelling.
  const shown = (bytes: Buffer) => findMarkdownTableBlocks(decodeTableMarkdown(bytes))[0]!.grid;
  const width = 2 + r.n(4);
  let grid = r.times(1 + size, () => r.times(width, cell)), bytes = buildTableDocument(cells(grid), PEAAM);
  expect(shown(bytes)).toEqual(cells(grid));
  for (let i = 0; i < 5; i++) {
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
    const doc = parseTableDocument(bytes);
    applyTableEdit(doc, cells(grid), r.pick([PEAAM, OTHER]));
    bytes = encodeTableDocument(doc);
    expect(shown(bytes)).toEqual(cells(grid));
  }
});

test("a resent row keeps its note links without looking them up, and a new link to no shared note reads as its title", () => {
  const grid = (text: string) => findMarkdownTableBlocks(text)[0]!.grid, titles = new Map([["A", "[[Trip]]"], ["B", "[[Food|note:B]]"]]);
  const stored = grid("| Day | Note |\n| - | - |\n| 1 | [[Trip]] |\n| 2 | see [[Food]] |").map((row) => row.map((cell) => cellWithEmbeds(cell, null, (raw) => (raw === "Trip" ? "A" : "B"))));
  const sent = grid("| Day | Note |\n| - | - |\n| 2 | see [[Food\\|note:B]] |\n| 5 | [[Trip]] |\n| 6 | [[Gone]] |"), kept = storedCells(sent, stored, (id) => titles.get(id));
  expect(kept.map((row) => row.map(Boolean))).toEqual([[true, true], [true, true], [false, true], [false, false]]);
  expect(kept[1]![1]!.embeds?.[0]!.id).toBe("B");
  expect(kept[2]![1]!.embeds?.[0]!.id).toBe("A");
  expect(cellWithEmbeds(sent[3]![1]!, null, () => null).text).toBe("Gone");
});

test("a link card is stored as a device stores it: its picture as PNG up to 1024 wide, a page without one as an icon, a map bare", async () => {
  const wide = new Uint8Array(await sharp({ create: { width: 2400, height: 1260, channels: 3, background: "red" } }).jpeg().toBuffer()), cover = await cardPicture(wide);
  expect([cover.width, cover.height, Buffer.from(cover.bytes.slice(1, 4)).toString()]).toEqual([1024, 538, "PNG"]);
  const read = (url: string, more = {}) => Object.fromEntries(Object.entries(cardFields({ url, title: "Page", ...more }, "stored", 5)).map(([k, v]) => [k, typeof v.value === "string" ? Buffer.from(v.value, "base64").toString() : v.value]));
  const plain = (url: string) => ({ MinimumSupportedNotesVersion: 14, URLStringEncrypted: url, TitleEncrypted: "Page" });
  expect(read("https://peaam.com/", { summary: "Notes", cover })).toEqual({ ...plain("https://peaam.com/"), SummaryEncrypted: "Notes", MetadataData: '{"small_icons":false}', PreviewImages: ["stored"], PreviewWidths: [1024], PreviewHeights: [538], PreviewScales: [1], PreviewScaleWhenDrawings: [1], PreviewAppearances: [0], PreviewUpdateDate: 5 });
  expect(read("https://news.ycombinator.com")).toEqual({ ...plain("https://news.ycombinator.com"), MetadataData: '{"small_icons":true}' });
  expect(read("https://maps.apple.com/?q=Lisbon")).toEqual(plain("https://maps.apple.com/?q=Lisbon"));
});

test("the reply names a line that reads differently, and not a file whose name lost its brackets", () => {
  expect(differing('![Font [ licensed ].ttf](attachment:A "large")', '![Font [ licensed ].ttf](attachment:A "large")'.replace("attachment:A", "https://peaam.com/f.ttf"), [["https://peaam.com/f.ttf", "A"]])).toBe("");
  expect(differing("![Font licensed .ttf](attachment:A)\ntotal = 80", "![Font [ licensed ].ttf](attachment:A)\ntotal = 70")).toEndWith(":\ntotal = 80");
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

test("a photo or shape placed on a device stays through an edit, goes when left out, and is never moved", () => {
  const box = { text: "", anchor: "start" as const, x: 100, y: 120, width: 160, height: 90, font: "Helvetica", family: "Helvetica", size: 18, color: [0, 0, 0, 1] as [number, number, number, number] };
  const paper = buildPaperAsset({ id: "D", width: 768, height: 300, strokes: [{ points: [[10, 10], [60, 60], [90, 20]], ink: "pen", color: [0, 0, 0, 1], width: 4 }], texts: [box] }).bytes;
  const was = readPaper(paper)!, svg = drawingSvg("D", was, null).svg, image = /<image [^>]*>/.exec(svg)![0];
  expect(image).toContain('x="100" y="120" width="160" height="90"');
  const over = redraw(paper, "D", svg.replace("</svg>", '<circle id="mine" cx="300" cy="200" r="40" fill="none" stroke="#ff0066"/></svg>'), null, OTHER), now = readPaper(over.paper.bytes)!;
  expect([now.placed, now.items.length, now.items[0], over.left, over.svg.includes(image)]).toEqual([was.placed, 2, was.items[0]!, [], true]);
  expect(readPaper(redraw(paper, "D", svg.replace(image, ""), null, OTHER).paper.bytes)!.placed).toEqual([]);
  expect(() => redraw(paper, "D", svg.replace('x="100"', 'x="5"'), null, OTHER)).toThrow("only stay");
});

rule("a random drawing reads back as drawn, a change redraws that shape alone, and the user's own strokes stay", 60, (r, size) => {
  const at = () => 40 + r.n(640), color = () => r.pick(["#222222", "#e4007c", "#1f7a4d", "#3355ff"]), pen = () => `fill="none" stroke="${color()}" ink="${r.pick(["pencil", "pen", "fountain", "marker", "monoline", "crayon", "watercolor"])}" stroke-width="${2 + r.n(9)}"`;
  const shape = (id: string) => r.pick([
    () => `<path id="${id}" d="M${at()} ${at()} L${at()} ${at()} L${at()} ${at()}" ${pen()}/>`, () => `<path id="${id}" d="M${at()} ${at()} C${at()} ${at()} ${at()} ${at()} ${at()} ${at()}" ${pen()}/>`,
    () => `<circle id="${id}" cx="${100 + r.n(500)}" cy="${100 + r.n(500)}" r="${10 + r.n(60)}" ${pen()}/>`, () => `<rect id="${id}" x="${at()}" y="${at()}" width="${20 + r.n(60)}" height="${20 + r.n(60)}" ${pen()}/>`,
    () => `<line id="${id}" x1="${at()}" y1="${at()}" x2="${at() + 3}" y2="${at() + 3}" ${pen()}/>`, () => `<text id="${id}" x="${40 + r.n(200)}" y="${at()}" font-size="${14 + r.n(40)}" fill="${color()}">${r.pick(["Київ", "京都", "Hall 2"])}</text>`,
  ])();
  const svg = (list: string[], id = "") => `<svg${id && ` id="${id}"`} viewBox="0 0 768 768">\n${list.join("\n")}\n</svg>`, records = (made: ReturnType<typeof newDrawing>) => new Map(made.kept.parts.map((p) => [p.id, p.records]));
  const shapes = r.times(size + 1, (i) => shape(`s${i}`)), first = newDrawing(svg(shapes), "D");
  for (const s of shapes) expect(first.svg).toContain(s);
  const turn = r.n(shapes.length), changed = shapes.with(turn, shape(`s${turn}`)), next = redraw(first.paper.bytes, "D", svg(changed, "D"), first.kept, OTHER);
  for (const s of changed) expect(next.svg).toContain(s);
  const [was, is] = [records(first), records(next)];
  for (const id of was.keys()) if (id !== `s${turn}`) expect([id, is.get(id)]).toEqual([id, was.get(id)]);
  // The same strokes as a user's sketch, which the service knows nothing about: a shape over them leaves each one as it was.
  const paper = first.paper.bytes, strokes = (bytes: Uint8Array) => { const p = readPaper(bytes)!; return new Map<string, unknown>([...p.items.map((i) => [i.id, i] as const), ...p.texts.map((t) => [t.id, t] as const)]); };
  const sketch = drawingSvg("D", readPaper(paper)!, null).svg, over = redraw(paper, "D", sketch.replace("</svg>", `<circle id="mine" cx="300" cy="300" r="200" fill="#ffcc00"/></svg>`), null, OTHER), after = strokes(over.paper.bytes);
  for (const [id, s] of strokes(paper)) expect(after.get(id)).toEqual(s);
});

rule("a damaged note is refused or read, never a crash without a reason", 400, async (r, size) => {
  const raw = Buffer.from(encodeNoteDocument(unpack(await write(note(r, size)))));
  for (let i = 0; i <= r.n(4); i++) raw[r.n(raw.length)] = r.n(256);
  const bytes = compressNoteDocument(r.n(4) ? raw : raw.subarray(0, r.n(raw.length)));
  expect(typeof classifyNoteText(bytes).status).toBe("string");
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
  rule("every word finds its note, also with one letter wrong", 10, async (r, size) => {
    const letters = "abdefghiklmnoprstuvz", rare = () => r.times(10, () => r.pick([...letters])).join(""), who = accounts.upsert({ apple_id: `${rare()}@example.test`, dsid: rare(), vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account.id;
    noteIndex.upsertFolder(who, { id: "F", title: "Travel", parentId: null });
    const words = r.times(size * 40, rare);
    words.forEach((word, i) => noteIndex.upsertNote(who, { id: `n${i}`, title: `Note ${i}`, snippet: "", ...packText(`Note ${i}\n${note(r, 1)}\n${word}`, []), folderId: "F", modified: 1, created: 1, tag: "1", textTag: "1" }));
    noteIndex.saveSyncToken(who, "s", true);
    const index = loadIndex(who), find = async (query: string) => (await rank([...index.notes.values()], index, query)).hits[0]?.note.id;
    for (let k = 0; k < 10; k++) {
      const i = r.n(words.length), word = words[i]!, at = 1 + r.n(8), wrong = word.slice(0, at) + r.pick([...letters].filter((l) => l !== word[at])) + word.slice(at + 1);
      expect([word, await find(word), await find(wrong)]).toEqual([word, `n${i}`, `n${i}`]);
    }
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
