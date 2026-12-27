// A note made by hand on Apple devices, read through the tools and compared with what Peaam writes. It is the user's own, so it stays in data/, out of the repository, and without it these tests are skipped. Run: bun test test/device.test.ts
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
import { handleMcp } from "../src/mcp";
import { accounts, grants, kept } from "../src/store";

const FILE = join(import.meta.dir, "../data/device-note.json"), PEAAM = new Uint8Array(16).fill(3);

/** A table's cells, each letter with its style. Spaces at the end of a cell and the style of a line break show nowhere. */
const cellsOf = (grid: FormattedCell[][], embedText: (id: string) => string) => showCellEmbeds(grid, embedText).map((row) => row.map(({ text, spans }) => {
  const styles = spans.flatMap(({ length, ...style }) => new Array(length).fill(JSON.stringify(style)));
  return text.trimEnd().split("").map((c, i) => (c === "\n" ? c : [c, styles[i]]));
}));
// What each thing AI writes becomes in Apple Notes.
const HELD: Record<string, string> = { address: URL_PREVIEW_UTI, link: LINK_UTI, tag: HASHTAG_UTI, divider: DIVIDER_UTI };

describe.skipIf(!existsSync(FILE))("a note from a device", () => {
  const load = async () => {
    const saved = JSON.parse(readFileSync(FILE, "utf8"));
    const { id } = accounts.upsert({ apple_id: "device@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account, index = loadIndex(id);
    Object.assign(index, { owner: saved.owner, ready: true, syncedAt: Date.now() });
    // Every record and drawing it needs is in the file, so a request to Apple fails the test.
    const client = { accountId: id, lookup: (ids: string[]) => { throw new Error(`Asked Apple for ${ids}`); } } as any, related = new Map<string, any>(saved.related);
    for (const [name, data] of Object.entries<string>(saved.files)) { const [att, field] = name.split(":"), key = fileKey(related.get(att!)?.fields); if (field === "PaperDatabase" && key) kept.put(id, key, data); }
    const note = await decode(client, index, saved.record, related);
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

  test("reads whole, each drawing as a file with its picture, and takes an edit", async () => {
    const saved = JSON.parse(readFileSync(FILE, "utf8")), APPLE = "https://device.test", real = globalThis.fetch;
    // Apple's storage in memory: the note, what it holds, and its folder, handed out and saved as they are.
    const folder = saved.record.fields.Folder.value.recordName as string;
    const zone = new Map<string, any>([...saved.related.filter(([, r]: [string, unknown]) => r), [saved.record.recordName, saved.record], [folder, { recordName: folder, recordType: "Folder", recordChangeTag: "1", fields: { TitleEncrypted: { value: Buffer.from("Device").toString("base64") } } }]]);
    const { id } = accounts.upsert({ apple_id: "reader@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: APPLE, trustToken: null, sessionToken: null } }).account;
    grants.replace(id, [{ folder_id: folder, include_children: true }]);
    kept.put(id, "owner", saved.owner);
    // Each stored file downloads from an address of its own.
    for (const name of Object.keys(saved.files)) { const [att, field] = name.split(":"); zone.get(att!).fields[field!].value.downloadURL = `${APPLE}/file/${name}`; }
    globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
      if (!String(url).startsWith(APPLE)) return real(url, init);
      const file = String(url).split("/file/")[1];
      if (file) return new Response(Buffer.from(saved.files[decodeURIComponent(file)], "base64"));
      const operation = /private\/([^?]+)/.exec(String(url))![1]!, body = JSON.parse(String(init!.body));
      if (operation === "records/lookup") return Response.json({ records: body.records.flatMap((r: { recordName: string }) => zone.get(r.recordName) ?? []) });
      if (operation === "records/modify") return Response.json({ records: body.operations.map(({ record }: any) => { const now = { ...zone.get(record.recordName), ...record, fields: { ...zone.get(record.recordName)?.fields, ...record.fields }, recordChangeTag: `${zone.get(record.recordName)?.recordChangeTag}+` }; zone.set(record.recordName, now); return now; }) });
      return Response.json({ zones: [{ records: body.zones[0].syncToken ? [] : [...zone.values()], syncToken: "1", moreComing: false }] });
    }, { preconnect: real.preconnect });
    try {
      const call = async (name: string, args: object) => ((await (await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), id)).json()) as any).result as { isError?: boolean; content: { type: string; text?: string }[] };
      const reference = `note:${saved.record.recordName}`, read = await call("read", { reference }), said = read.content.map((c) => c.text ?? "").join("\n");
      expect(read.isError).toBeFalsy();
      // Every word typed on the device, in the note or in a table.
      const typed = parseNoteDocument(new Uint8Array(decompressNoteDocument(Buffer.from(saved.record.fields.TextDataEncrypted.value, "base64")))).text;
      const words = [...new Set(typed.replaceAll("\uFFFC", " ").match(/\p{L}{3,}/gu))];
      expect(words.length).toBeGreaterThan(20);
      expect(words.filter((w) => !said.includes(w))).toEqual([]);
      const drawings = [...zone.values()].filter((r) => r.recordType === "Attachment" && kindOf(r.fields.UTI?.value) === "drawing");
      expect(drawings.length).toBeGreaterThan(0);
      for (const drawing of drawings) expect(said).toContain(drawing.recordName);
      expect(read.content.filter((c) => c.type === "image").length).toBeGreaterThanOrEqual(drawings.length);
      const before = zone.get(saved.record.recordName).fields.TextDataEncrypted.value;
      const edit = await call("edit", { reference, edits: [{ new: "Added after reading" }] });
      expect(edit.isError).toBeFalsy();
      await call("read", { reference });
      expect(zone.get(saved.record.recordName).fields.TextDataEncrypted.value).not.toBe(before);
    } finally { globalThis.fetch = real; }
  }, 30_000);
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
      // A device's math answer is an object, and Peaam saves math as typed (mcp.md).
      if (slots[i]!.some((s) => { const slot = note.classified.embedSlots[s]!; return slot.kind === "attachment" && slot.ref.typeUti === MATH_RESULT_UTI; })) return;
      const text = line.text.trimEnd();
      // Bold or italic on a space shows nowhere.
      const shown = (styles: string[]) => styles.map((v, k) => (text[k] === " " ? v.replace(/,?"fontHints":\d/, "").replace("{,", "{") : v));
      expect({ line: i, text: made[i]!.text, styles: shown(made[i]!.styles) }).toEqual({ line: i, text, styles: shown(line.styles.slice(0, text.length)) });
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
