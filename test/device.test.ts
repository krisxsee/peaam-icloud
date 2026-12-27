// A note made by hand on Apple devices, compared with what Peaam writes. It is the user's own, so it stays in data/, out of the repository, and without it these tests are skipped. Run: bun test test/device.test.ts
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { showCellEmbeds, type FormattedCell } from "../src/apple/codec/decodeTableRecord";
import { reconcileNoteFormat } from "../src/apple/codec/formatReconcile";
import { applyTextEdit, buildInitialNoteDocument, encodeNoteDocument, parseNoteDocument, type NoteDocument } from "../src/apple/codec/noteDocument";
import { decompressNoteDocument } from "../src/apple/codec/noteText";
import { DIVIDER_UTI, HASHTAG_UTI, kindOf, LINK_UTI, MATH_RESULT_UTI, TABLE_UTI, URL_PREVIEW_UTI } from "../src/apple/codec/uti";
import { draft, standing, type Draft } from "../src/core/draft";
import { fromMarkdown } from "../src/core/edit";
import { loadIndex } from "../src/core/index";
import { currentGrid, decode, fileKey, slotsByParagraph, type Decoded } from "../src/core/note";
import { changedLines } from "../src/core/notes";
import { draftContext } from "../src/core/plan";
import { accounts, kept } from "../src/store";

const FILE = join(import.meta.dir, "../data/device-note.json"), PEAAM = new Uint8Array(16).fill(3);

/** A table's cells, each letter with its style. Spaces at the end of a cell and the style of a line break show nowhere. */
const cellsOf = (grid: FormattedCell[][], embedText: (id: string) => string) => showCellEmbeds(grid, embedText).map((row) => row.map(({ text, spans }) => {
  const styles = spans.flatMap(({ length, ...style }) => new Array(length).fill(JSON.stringify(style)));
  return text.trimEnd().split("").map((c, i) => (c === "\n" ? c : [c, styles[i]]));
}));
// What each thing AI writes becomes in Apple Notes.
const HELD: Record<string, string> = { address: URL_PREVIEW_UTI, link: LINK_UTI, tag: HASHTAG_UTI, divider: DIVIDER_UTI };

describe.skipIf(!existsSync(FILE))("a note from a device", () => {
  const load = async (drawn = false) => {
    const saved = JSON.parse(readFileSync(FILE, "utf8"));
    const { id } = accounts.upsert({ apple_id: "device@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account, index = loadIndex(id);
    Object.assign(index, { owner: saved.owner, ready: true, syncedAt: Date.now() });
    // Every record and drawing it needs is in the file, so a request to Apple fails the test.
    const client = { accountId: id, lookup: (ids: string[]) => { throw new Error(`Asked Apple for ${ids}`); } } as any, related = new Map<string, any>(saved.related);
    for (const [name, data] of Object.entries<string>(saved.files)) { const [att, field] = name.split(":"), key = fileKey(related.get(att!)?.fields); if (field === "PaperDatabase" && key) kept.put(id, key, data); }
    const note = await decode(client, index, saved.record, related, drawn);
    const context = (d?: Decoded) => Object.assign(draftContext(client, index, new Set(), d), { link: async (raw: string) => ({ id: "x", title: raw, owner: saved.owner }) });
    return { note, context, bytes: Buffer.from(saved.record.fields.TextDataEncrypted.value, "base64") };
  };
  const open = (bytes: Buffer) => parseNoteDocument(new Uint8Array(decompressNoteDocument(bytes)));
  /** Each line with the style of each of its letters, without times and line ids, which an edit may renew. Without `exact`, what differs in every note or means the same is left out too: other ids, and values Notes assumes when none is stored. */
  const stored = (doc: NoteDocument, exact = false) => {
    const same = (key: string, v: unknown) => ["todoUUID", "attachmentInfo"].includes(key) || (["alignment", "fontHints"].includes(key) && !v) || (["writingDirection", "startingListItemNumber"].includes(key) && v === 1);
    const styles = doc.attributeRuns.flatMap((run) => {
      const style = JSON.stringify(run, (key, v) => (["length", "timestamp", "uuid", "$typeName", "$unknown"].includes(key) || (!exact && same(key, v)) ? undefined : typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v)).replace(/"paragraphStyle":\{\},?/, exact ? "$&" : "");
      return new Array<string>(run.length).fill(style);
    });
    let at = 0;
    return doc.text.split("\n").map((text) => { const from = at; at += text.length + 1; return { text, styles: styles.slice(from, at - 1) }; });
  };
  const style = (doc: NoteDocument, drafts: Draft[], lines?: ReturnType<typeof changedLines>) => { const done = reconcileNoteFormat(doc, standing(drafts), PEAAM, lines?.fresh, lines?.touched); if (!done.ok) throw new Error(JSON.stringify(done)); return parseNoteDocument(encodeNoteDocument(doc)); };
  const textOf = (drafts: Draft[]) => standing(drafts).map((p) => p.text).join("\n");

  test("reads whole, its drawings as lines, and can be written", async () => {
    const { note } = await load(true);
    expect(note.readOnly).toBeUndefined();
    expect(note.layout).not.toBeNull();
    const shown = (kind: string) => note.classified.embedSlots.flatMap((s, i) => (s.kind === "attachment" && kindOf(s.ref.typeUti) === kind ? [note.displays[i]!] : []));
    expect(shown("drawing").length).toBeGreaterThan(0);
    for (const drawing of shown("drawing")) expect(drawing).toStartWith("![Drawing](drawing:");
  });
  test("written from scratch, it is stored as the device stored it", async () => {
    const { note, context, bytes } = await load();
    const drafts = await draft([], fromMarkdown(note.markdown).split("\n"), context());
    const made = stored(style(buildInitialNoteDocument(textOf(drafts), PEAAM), drafts)), was = stored(open(bytes)), slots = slotsByParagraph(note.classified.format!);
    expect(made.length).toBe(was.length);
    const seen = (grid: FormattedCell[][]) => cellsOf(grid, (id) => note.cellText.get(id) ?? "");
    was.forEach((line, i) => {
      const uses = drafts[i]!.uses, held = slots[i]!.map((s) => note.classified.embedSlots[s]!).flatMap((s) => (s.kind === "attachment" && s.ref.typeUti !== MATH_RESULT_UTI ? [s.ref] : []));
      // Tags, links, cards, tables and files, each in its place.
      expect(uses.map((use) => (use.kind === "table" ? seen(use.grid) : use.kind === "file" ? use.id : HELD[use.kind]))).toEqual(held.map((ref) => (ref.typeUti === TABLE_UTI ? seen(currentGrid(note.attachmentRecords.get(ref.attachmentIdentifier))) : Object.values(HELD).includes(ref.typeUti) ? ref.typeUti : ref.attachmentIdentifier)));
      if (line.text.includes("\uFFFC")) return;
      const text = line.text.trimEnd();
      expect({ line: i, text: made[i]!.text, styles: made[i]!.styles }).toEqual({ line: i, text, styles: line.styles.slice(0, text.length) });
    });
  });
  test("a changed line leaves every other line as the device stored it", async () => {
    const { note, context, bytes } = await load(), { lines } = note.layout!, was = stored(open(bytes), true);
    let tried = 0;
    for (const line of lines) {
      const i = line.para, p = i === null ? undefined : note.classified.format![i]!;
      if (i === null || !p?.text.trim() || p.text.includes("\uFFFC")) continue;
      // A word at the start, so the line's own first letter stays too.
      const drafts = await draft(lines, lines.map((l) => (l === line ? l.text.replace(p.text.trim().split(/\s/)[0]!, "Today $&") : l.text)), context(note)), doc = open(bytes), old = doc.text;
      applyTextEdit(doc, textOf(drafts), { replicaId: PEAAM });
      const now = stored(style(doc, drafts, changedLines({ old, new: doc.text }, standing(drafts))), true);
      expect(now[i]!.text).toContain("Today ");
      expect(now.toSpliced(i, 1)).toEqual(was.toSpliced(i, 1));
      tried++;
    }
    expect(tried).toBeGreaterThan(0);
  }, 60_000);
});
