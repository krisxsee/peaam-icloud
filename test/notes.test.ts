// Notes, tables, drawings, search and the sign-in proof, written and read back by Peaam's own code, over a store in memory for Apple's records. Whether Apple takes them is for test/apple.ts. Run: bun test
import { createHash, pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import sharp from "sharp";
import { classifyNoteText } from "../src/apple/codec/decodeNoteRecord";
import { gridFromTableDocument, parseTableDocument, encodeTableDocument } from "../src/apple/codec/decodeTableRecord";
import { reconcileNoteFormat } from "../src/apple/codec/formatReconcile";
import { applyTextEdit, buildInitialNoteDocument, encodeNoteDocument, parseNoteDocument, type NoteDocument } from "../src/apple/codec/noteDocument";
import { attachEmbedRun } from "../src/apple/codec/noteAttachments";
import { compressNoteDocument, decompressNoteDocument } from "../src/apple/codec/noteText";
import { buildPaperAsset, readPaper } from "../src/apple/codec/paperBundle";
import { applyTableEdit } from "../src/apple/codec/tableEdit";
import { buildTableDocument } from "../src/apple/codec/tableSeed";
import { draft, standing, type DraftContext } from "../src/core/draft";
import { drawingSvg, newDrawing, redraw } from "../src/core/drawing";
import { fromMarkdown, normalize } from "../src/core/edit";
import { loadIndex } from "../src/core/index";
import { layoutNote, merge, type Line } from "../src/core/layout";
import { changedLines } from "../src/core/notes";
import { cardPicture } from "../src/core/preview";
import { rank } from "../src/core/search";
import { packText } from "../src/core/text";
import * as web from "../src/core/web";
import { handleMcp } from "../src/mcp";
import { accounts, grants, noteIndex } from "../src/store";
import { rule, type Random } from "./random";

const [PEAAM, OTHER] = [new Uint8Array(16).fill(3), new Uint8Array(16).fill(4)];
const WORDS = "temple garden river market lantern вулиця храм сніданок 温泉 神社 marché Straße mañana 👨‍👩‍👧 🍜 🇺🇦 שלום مرحبا नमस्ते cafe\u0301 100% C++ a_b 5€ (soon) half/half".split(" ");
const STYLES = ['<mark color="pink">#</mark>', '<mark color="mint">#</mark>', "**#**", "*#*", "~~#~~", "<u>#</u>", "==#==", '<mark color="purple">#</mark>', '<mark color="blue">#</mark>', "[#](https://peaam.com/?a=1)"];
const words = (r: Random, n: number) => r.times(n, () => (r.n(5) ? r.pick(WORDS) : r.pick(STYLES).replace("#", r.pick(WORDS)))).join(" ");
const line = (r: Random) => `${r.pick(["", "", "> ", "- ", "  - ", "+ ", "- [ ] ", "- [x] ", "### "])}Line ${r.n(1e9)} ${words(r, 1 + r.n(6))}`;
const note = (r: Random, size: number) => ["# Trip", ...r.times(size, (i) => [`## Day ${i}`, ...r.times(r.n(6), () => line(r)), ...r.times(r.n(4), (n) => `${n + 1}. Step ${words(r, 2)}`), ...(r.n(3) ? [] : ["### Code", "```", `const day = ${i}; # not a title`, "", "```"]), ...(r.n(4) ? [] : ["", "Next"])]).flat()].join("\n");
// Every kind of line, list and block the requirements name, with a link to the note `to`.
const everything = (r: Random, size: number, to: string) => {
  const text = () => `Line ${r.n(1e9)} ${words(r, 1 + r.n(4))}`, cell = () => words(r, 1 + r.n(2));
  return ["# Trip", ...r.times(size, (i) => [`## Day ${i}`, ...r.times(1 + r.n(5), () => r.pick(["", "> ", "- ", "  - ", "+ ", "- [ ] ", "- [x] ", "### ", "  "]) + text()), ...r.times(r.n(3), (n) => `${n + 1}. ${text()}`),
    ...r.pick([[], ["---"], ["```", `const day = ${i}; # not a title`, "", "```"], [`| ${cell()} | ${cell()} |`, "| - | - |", `| ${cell()} | ${cell()} |`], [`${text()} #trip [[Food|note:${to}]]`], [`price${i} = 40`, `12 + ${i} = ${12 + i}`, `**<u>Line ${r.n(1e9)}</u>**`]])]).flat()].join("\n");
};
// Marks that open nothing, close nothing or cross each other, as an AI or a page may send them.
const MESS = ["**", "*", "_", "~~", "==", "`", "```", "<u>", "</u>", "<mark>", "</mark>", "[", "](", ")", "[[", "]]", "|", "| - |", "\\", "#", "# ", "- ", "> ", "1. ", "- [ ] ", "    ", "\t", "\n", "\n\n", "&amp;", "<", ">", "---", "![", "<svg", "\u200b", "\u00a0", "=", "$", "0.", "a", "word", "слово", "温泉", "🍜"];

const context = (over: Partial<DraftContext> = {}): DraftContext => ({ paragraphs: [], slotsOf: () => [], cardsByUrl: new Map(), claimed: new Set(), link: async () => null, unlinked: new Set(), tagsReady: false, ...over });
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
/** The note after a writer who knew it as `base` made it `text`, joined with what others changed since, as an edit does it. */
async function save(bytes: Buffer, base: string, text: string, by = PEAAM) {
  const { markdown, format } = open(bytes), { lines } = layoutNote(format, markdown, []), merged = merge(base.split("\n"), lines.map((l) => l.text), fromMarkdown(text, base).split("\n"), []);
  const p = await drafted(merged.markdown, lines, context({ paragraphs: format })), doc = unpack(bytes), was = doc.text;
  applyTextEdit(doc, textOf(p), { replicaId: by });
  return { bytes: styled(doc, p, by, changedLines({ old: was, new: doc.text }, p)), kept: merged.kept };
}
const own = (text: string) => text.split("\n").filter((l) => l.includes("Line "));

// The service as an AI app calls it, over Apple as a store in memory: records, their changes and their files.
const APPLE = "https://notes.apple.test", online = globalThis.fetch;
type Stored = { recordName: string; recordType: string; fields: Record<string, any>; [more: string]: any };
function icloud(name: string) {
  const zone = new Map<string, Stored & { seq: number }>(), files: Uint8Array[] = [];
  let seq = 0;
  // A reference comes back naming the zone it points into, its owner included.
  const put = (r: Stored) => { for (const f of Object.values(r.fields)) { if (f?.value?.receipt) f.type = "ASSETID"; if (f?.value?.zoneID) f.value = { ...f.value, zoneID: { ...f.value.zoneID, ownerRecordName: "_owner" } }; } const at = { timestamp: Date.now() }, now = { created: zone.get(r.recordName)?.created ?? at, ...r, modified: at, recordChangeTag: String(++seq), seq }; zone.set(r.recordName, now); return now; };
  const asset = (bytes: Uint8Array) => { const n = files.push(bytes) - 1; return { receipt: `r${n}`, downloadURL: `${APPLE}/${name}/file/${n}`, size: bytes.length, fileChecksum: `c${n}` }; };
  // Apple's saves wait for this, to stand for a slow one.
  const gate = { saving: Promise.resolve() as Promise<unknown>, refuse: 0, slow: null as { id: string; until: Promise<unknown> } | null, notes: [] as number[] };
  apples.set(name, async (path, body) => {
    if (path.startsWith("file/")) return new Response(files[Number(path.slice(5))] as Uint8Array<ArrayBuffer>);
    if (path === "upload") return Response.json({ singleFile: asset(new Uint8Array(await new Response(body).arrayBuffer())) });
    const sent = JSON.parse(String(body)), op = /private\/([^?]+)/.exec(path)![1];
    if (op === "records/lookup" && gate.slow && sent.records.some((r: Stored) => r.recordName === gate.slow!.id)) await gate.slow.until;
    if (op === "records/lookup") return Response.json({ records: sent.records.map(({ recordName }: Stored) => zone.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) });
    if (op === "records/modify") await gate.saving;
    if (op === "records/modify") gate.notes.push(sent.operations.filter(({ record }: { record: Stored }) => record.recordType === "Note").length);
    // Apple turns down a save when the note changed a moment before, as when another chat moves it.
    if (op === "records/modify" && gate.refuse > 0 && gate.refuse--) return Response.json({ records: sent.operations.map(({ record }: { record: Stored }) => ({ recordName: record.recordName, serverErrorCode: "CONFLICT", reason: "record changed" })) });
    if (op === "records/modify") return Response.json({ records: sent.operations.map(({ operationType, record }: { operationType: string; record: Stored }) => operationType === "forceDelete" ? put({ recordName: record.recordName, deleted: true, fields: {} } as unknown as Stored) : put({ ...record, fields: { ...zone.get(record.recordName)?.fields, ...record.fields } })) });
    if (op === "assets/upload") return Response.json({ tokens: [{ url: `${APPLE}/${name}/upload` }] });
    if (op === "assets/rereference") return Response.json({ assets: sent.assets.map((a: { recordName: string; fieldName: string }) => ({ ...zone.get(a.recordName)!.fields[a.fieldName].value })) });
    return Response.json({ zones: [{ records: [...zone.values()].filter((r) => r.seq > Number(sent.zones[0].syncToken ?? 0)), syncToken: String(seq), moreComing: false }] });
  });
  const b64 = (text: string) => ({ value: Buffer.from(text).toString("base64") });
  put({ recordName: "Ideas", recordType: "Folder", fields: { TitleEncrypted: b64("Ideas") } });
  const id = accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/${name}`, trustToken: null, sessionToken: null } }).account.id;
  grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
  const call = async (tool: string, args: object) => {
    const res = await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }) }), id);
    const { result } = (await res.json()) as { result: { isError?: boolean; content: { text?: string }[] } };
    return { failed: !!result.isError, text: result.content.map((c) => c.text ?? "").join("") };
  };
  // A note as a device made it, its first line as the title. An empty one had its text typed and deleted.
  const device = (text: string) => { const noteId = randomUUID().toUpperCase(), doc = buildInitialNoteDocument(text || "x", OTHER); if (!text) applyTextEdit(doc, "", { replicaId: OTHER }); put({ recordName: noteId, recordType: "Note", fields: { TextDataEncrypted: { value: pack(doc).toString("base64") }, TitleEncrypted: b64(text.split("\n")[0]!), Folder: { value: { recordName: "Ideas", zoneID: { zoneName: "Notes" } } } } }); return noteId; };
  const make = async (markdown: string) => { const made = await call("create", { folder: "Ideas", markdown }); expect(made.failed).toBe(false); return `note:${/note:([0-9A-F-]{36})/.exec(made.text)![1]}`; };
  const raw = (noteId: string) => Buffer.from(zone.get(noteId)!.fields.TextDataEncrypted.value, "base64");
  // What a device saves over a record, and over a note's text. It happens seconds after the last call.
  const change = (recordName: string, fields: Record<string, unknown>) => { later += 5_000; const r = zone.get(recordName)!; put({ ...r, fields: { ...r.fields, ...fields } }); };
  const store = (noteId: string, bytes: Buffer) => change(noteId, { TextDataEncrypted: { value: bytes.toString("base64") } });
  const text = async (reference: string, more = {}) => body((await call("read", { reference, attachments: false, ...more })).text);
  // A device's inline things: each stands where the note's text has its mark.
  const embed = (noteId: string, doc: NoteDocument, things: { uti: string; fields: Record<string, unknown>; type?: string; id?: string }[]) => {
    let at = -1;
    for (const { uti, fields, type = "InlineAttachment", id: thing = randomUUID().toUpperCase() } of things) {
      at = doc.text.indexOf("\uFFFC", at + 1);
      attachEmbedRun(doc, at, { attachmentIdentifier: thing, typeUti: uti });
      put({ recordName: thing, recordType: type, fields: { UTIEncrypted: b64(uti), Note: { value: { recordName: noteId } }, ...fields } });
    }
    store(noteId, pack(doc));
  };
  const records = (uti: string) => [...zone.values()].filter((r) => Buffer.from(r.fields.UTIEncrypted?.value ?? "", "base64").toString() === uti);
  const file = (value: { downloadURL: string }) => new Uint8Array(files[Number(value.downloadURL.split("/").pop())]!);
  const keep = (bytes: Uint8Array) => ({ value: asset(bytes) });
  // An account with a note from a device, which names the account's zone.
  const used = async (text = "Old\nAn earlier note") => { const noteId = device(text); await call("search", {}); return noteId; };
  // Changes with every record written.
  const written = () => [...zone.values()].map((r) => r.recordChangeTag).join();
  const record = (recordName: string) => zone.get(recordName)!;
  // A folder as a device made it, inside another when one is named.
  const folder = (recordName: string, title: string, parent?: string) => put({ recordName, recordType: "Folder", fields: { TitleEncrypted: b64(title), ...(parent && { ParentFolder: { value: { recordName: parent, zoneID: { zoneName: "Notes" } } } }) } });
  return { id, call, device, make, raw, change, store, text, embed, records, record, folder, gate, file, keep, used, written };
}
const apples = new Map<string, (path: string, body: any) => Promise<Response>>();
// How far the clock has moved past a device's change.
let later = 0;
const clock = Date.now;
beforeAll(() => {
  Date.now = () => clock() + later;
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    const [, name, path] = new RegExp(`^${APPLE}/([^/]+)/(.*)$`).exec(String(url)) ?? [];
    return name ? apples.get(name)!(path!, init?.body) : online(url, init);
  }, { preconnect: online.preconnect });
});
afterAll(() => { globalThis.fetch = online; Date.now = clock; });
const fresh = () => icloud(randomUUID().slice(0, 13));
// The note in a reply, without its header and what follows it.
const body = (reply: string) => reply.slice(reply.indexOf("\n\n") + 2).replace(/(\n*---\n\nNewest edits[\s\S]*?)?Notes given in full[\s\S]*$/, "").trimEnd();
// An edit's own time and the one that undoes it.
const times = (reply: string) => (reply.match(/\d{4}-\d\d-\d\dT[\d:]{8}Z/g) ?? []).slice(-2);
// The web: what each address serves. An address it doesn't know is dead.
type Served = { name?: string; bytes?: Uint8Array; uti?: string; page?: { title: string; summary?: string; cover?: Awaited<ReturnType<typeof cardPicture>> } };
const served = (at: Record<string, Served>) => spyOn(web, "fetchAddress").mockImplementation(async (url, name, _photo, save) => {
  const it = at[url], file = { name: name ?? it?.name ?? "", uti: it?.uti ?? "public.plain-text", bytes: it?.bytes ?? new TextEncoder().encode("Pack the adapter") };
  if (!it) return { kind: "page", title: "", unreachable: "404 Not Found" };
  return it.page ? { kind: "page", ...it.page } : { kind: "file", name: file.name, uti: file.uti, saved: await save(file) };
});

describe("notes", () => {
  rule("a note reads back as written, and after each edit by either writer only what was asked differs (20.4, 27.8)", 40, async (r, size) => {
    const { call, make, raw, store, text, written, used } = fresh(), food = await used("Food\nRamen");
    let want = everything(r, size, food);
    const reference = await make(want), id = reference.slice(5);
    expect(await text(reference)).toBe(want);
    for (let i = 0; i < 4; i++) {
      const old = r.pick(own(want));
      if (r.n(2)) {
        const next = r.pick([line(r), `${old} more`, `${old}\n${line(r)}`, `${line(r)}\n${old}`]);
        // A new line beside a table, code or a list would join it, so it takes the old line's place only at its own kind.
        const to = /^(\||\d)/.test(old) || /\n/.test(next) ? `${old} more` : next;
        expect((await call("edit", { reference, edits: [{ old, new: to }] })).failed).toBe(false);
        want = want.replace(old, () => to);
      } else {
        // The user types a digit on a device, at the end of a line's number.
        const word = /Line \d+/.exec(old)![0], doc = unpack(raw(id));
        applyTextEdit(doc, doc.text.replace(word, `${word}0`), { replicaId: OTHER });
        if (old.startsWith("|")) continue;
        store(id, pack(doc));
        want = want.replace(word, `${word}0`);
      }
      expect(await text(reference)).toBe(want);
    }
    const before = written();
    expect((await call("edit", { reference, markdown: await text(reference) })).failed).toBe(false);
    expect([await text(reference), written()]).toEqual([want, before]);
  });
  rule("any earlier version comes back exactly, styles and files too, and so does the one it replaced (31.3)", 20, async (r, size) => {
    const site = served({ "https://peaam.com/list.txt": { name: "List.txt" } });
    try {
      const { call, make, raw, store, text } = fresh(), reference = await make(`${note(r, size)}\n![List.txt](https://peaam.com/list.txt)`), id = reference.slice(5), versions = new Map<string, string>();
      for (let i = 0; i < 2 + r.n(4); i++) {
        if (i && !r.n(3)) { const doc = unpack(raw(id)); applyTextEdit(doc, doc.text.replace("Trip", `Trip ${i}`), { replicaId: OTHER }); store(id, pack(doc)); }
        const was = await text(reference), file = /^!\[List\.txt\].*$/m.exec(was)?.[0];
        const edit = file && !r.n(3) ? { old: file, new: "No list" } : { old: r.pick(own(was)) ?? "# Trip", new: "" };
        const done = await call("edit", { reference, edits: [edit.new ? edit : { old: edit.old, new: `${edit.old}\n${line(r)}` }] });
        expect(done.failed).toBe(false);
        const [at, undo] = times(done.text);
        versions.set(undo!, was).set(at!, await text(reference));
      }
      for (let i = 0; i < 3; i++) {
        const [at, want] = r.pick([...versions]), left = await text(reference), back = await call("edit", { reference, restore: at });
        expect([at, await text(reference)]).toEqual([at, want]);
        const undo = times(back.text)[1];
        if (want === left) continue;
        await call("edit", { reference, restore: undo });
        expect(await text(reference)).toBe(left);
      }
    } finally { site.mockRestore(); }
  });
  rule("the user and the AI change one note at once: the user's lines all stay, and the AI's are in or named (29.1, 29.2, 29.3)", 40, async (r, size) => {
    // One line between two that stay, which both writers change in every case.
    const shared = "Line 0 both", { call, make, raw, store, text } = fresh(), reference = await make(`${note(r, size)}\n### Both\nAbove\n${shared}\nBelow`), id = reference.slice(5), base = await text(reference);
    const change = (by: string) => {
      const lines = base.split("\n"), wrote: string[] = [], gone: string[] = [], at = new Map<string, string>(), mine = new Set<string>();
      for (let i = 0; i < 1 + r.n(size); i++) {
        // A writer touches each line once.
        const made = `${by} Line ${r.n(1e9)}`, places = lines.flatMap((l, k) => (l.includes("Line ") && l !== shared && !mine.has(l) ? [k] : [])), k = places.length ? r.pick(places) : 0, old = lines[k]!;
        if (!k || !r.n(3)) { lines.splice(k + 1, 0, made); wrote.push(made); mine.add(made); }
        else if (/^- \[[ x]\] /.test(old) && r.n(2)) { lines[k] = old.replace(/\[([ x])\]/, (_, done) => (done === "x" ? "[ ]" : "[x]")); wrote.push(lines[k]!); mine.add(lines[k]!); }
        else if (r.n(2)) { lines[k] = `${made} ${words(r, 2)}`; wrote.push(lines[k]!); at.set(old, lines[k]!); mine.add(lines[k]!); }
        else { lines.splice(k, 1); gone.push(old); }
      }
      const both = `${by} Line ${r.n(1e9)} both`;
      lines[lines.indexOf(shared)] = both;
      wrote.push(both);
      at.set(shared, both);
      return { text: lines.join("\n"), wrote: wrote.filter((l) => lines.includes(l)), gone, at };
    };
    const user = change("User"), ai = change("AI");
    store(id, (await save(raw(id), open(raw(id)).markdown, user.text, OTHER)).bytes);
    const reply = await call("edit", { reference, markdown: ai.text });
    expect(reply.failed).toBe(false);
    const got = (await text(reference)).split("\n"), times_ = (l: string) => got.filter((g) => g === l).length, named = (l: string) => reply.text.includes(/(User|AI) Line \d+|Line \d+/.exec(l)![0]);
    for (const l of user.wrote) expect([l, times_(l)]).toEqual([l, 1]);
    for (const l of user.gone) expect([l, got.includes(l)]).toEqual([l, false]);
    for (const l of ai.wrote) if (times_(l) !== 1) expect([l, "named", named(l)]).toEqual([l, "named", true]);
    const theirsBoth = user.at.get(shared)!, mineBoth = ai.at.get(shared)!;
    expect([times_(theirsBoth), times_(mineBoth), named(theirsBoth), named(mineBoth)]).toEqual([1, 0, true, true]);
    // Both changed one line, with the lines beside it left alone: the user's stands, and the reply shows both.
    const lines = base.split("\n"), alone = (text: string, old: string, now: string) => { const k = lines.indexOf(old); return `\n${text}\n`.includes(`\n${[lines[k - 1], now, lines[k + 1]].filter((l) => l !== undefined).join("\n")}\n`); };
    for (const [old, theirs] of user.at) { const mine = ai.at.get(old); if (mine && alone(user.text, old, theirs) && alone(ai.text, old, mine)) expect([theirs, times_(mine), named(theirs), mine, named(mine)]).toEqual([theirs, 0, true, mine, true]); }
  });
  rule("broken markdown loses no word, and an edit beside it leaves it as it was", 150, async (r, size) => {
    const mess = r.times(size * 3, (i) => (r.n(4) ? r.pick(MESS) : `kept${i}x `)).join(r.pick(["", "", " "]));
    const { call, text } = fresh(), made = await call("create", { folder: "Ideas", markdown: `Title\nLine 1\n${mess}` });
    expect([mess, made.failed && made.text]).toEqual([mess, false]);
    const reference = `note:${/note:([0-9A-F-]{36})/.exec(made.text)![1]}`, seen = await text(reference);
    // A code fence's language is left out, as Notes code has none.
    const sent = mess.replace(/^([ \t>]*(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(?:`{3,}(?=[^`\n]*$)|~{3,})[ \t]*)\S*(?=[ \t]*$|[ \t]+(?:\{|[\w-]+=))/gm, "$1");
    for (const [word] of sent.matchAll(/kept\d+x/g)) if (!seen.includes(word) && !made.text.includes(word)) throw new Error(`${word} is lost:\n${mess}\nreads\n${seen}`);
    expect((await call("edit", { reference, edits: [{ old: "Line 1", new: "Line 1\nLine 2" }] })).failed).toBe(false);
    expect([mess, await text(reference)]).toEqual([mess, seen.replace("Line 1", "Line 1\nLine 2")]);
  });
  test("inline code lands as plain words, and a # or [[ in it makes no tag or link", async () => {
    const asked: string[] = [], ctx = context({ tagsReady: true, link: async (raw) => (asked.push(raw), null) }), bytes = await write("Trip\nRun `npm test`, not **`#build`** or <code>[[Home]]</code>", ctx);
    expect(read(bytes)).toBe("Trip\nRun npm test, not **#build** or [[Home]]");
    expect(asked).toEqual([]);
    expect(unpack(bytes).attributeRuns.some((run) => run.font || run.emphasis || run.attachmentInfo)).toBe(false);
  });
  test("a reply says when inline code landed plain, in a line, an edit or a table, and only then", async () => {
    const { call, make, records } = fresh(), said = async (tool: string, args: object) => { const { text } = await call(tool, args); return [/inline code/i.test(text), /reads as sent/i.test(text)]; };
    const made = async (markdown: string) => said("create", { folder: "Ideas", markdown });
    expect(await made("# Setup\nRun `npm test` first")).toEqual([true, false]);
    expect(await made("# Setup\n| Step | Run |\n|---|---|\n| One | `npm test` |")).toEqual([true, false]);
    expect(await made("# Setup\nRun npm test first\n```\nnpm test\n```")).toEqual([false, true]);
    const reference = await make("# Trip\nRun `one`\nTwo\nThree");
    expect(await made("# Setup\nSee\n| Tag |\n|---|\n| `#build` |")).toEqual([true, false]);
    expect((await call("search", {})).text).not.toMatch(/Tags in use:.*#build/);
    expect(await said("edit", { reference, edits: [{ old: "Two", new: "Two `2`" }] })).toEqual([true, false]);
    expect(await said("edit", { reference, edits: [{ old: "Three", new: "Four" }] })).toEqual([false, true]);
    expect(records("com.apple.notes.inlinetextattachment.hashtag")).toEqual([]);
  });
  test("three dashes on their own line are Apple's divider, also one a device made", async () => {
    const { call, make, device, raw, text, embed, records } = fresh(), written = "Trip\n---\nDay 1\n```\n---\n```", reference = await make(written);
    expect(await text(reference)).toBe(`# ${written}`);
    const b64 = (t: string) => ({ value: Buffer.from(t).toString("base64") }), divider = "com.apple.notes.inlinetextattachment.dividerline";
    expect(records(divider).map((r) => [r.fields.AltTextEncrypted.value, r.fields.TokenContentIdentifierEncrypted.value])).toEqual([[b64("---").value, b64(divider).value]]);
    const id = device("Walk\n\uFFFC\nDay 2");
    embed(id, unpack(raw(id)), [{ uti: divider, fields: { AltTextEncrypted: b64("---"), TokenContentIdentifierEncrypted: b64(divider) } }]);
    const made = await text(`note:${id}`);
    expect(made).toContain("\n---\nDay 2");
    expect((await call("edit", { reference: `note:${id}`, edits: [{ old: "Day 2", new: "Day 3" }] })).failed).toBe(false);
    expect(await text(`note:${id}`)).toBe(made.replace("Day 2", "Day 3"));
    expect([records(divider).length, unpack(raw(id)).text.includes("\uFFFC")]).toEqual([2, true]);
  });
  test("text a user typed that looks like markdown stays as typed", async () => {
    const { call, device, raw, text, written } = fresh(), typed = "Trip\nHotel\n```\n[[see you]]\n**not bold**\n# not a heading\n- [ ] not a box\n| not | a table |\nFood", id = device(typed), reference = `note:${id}`, was = await text(reference);
    const before = written();
    expect((await call("edit", { reference, markdown: was })).failed).toBe(false);
    expect([unpack(raw(id)).text.trimEnd(), written()]).toEqual([typed, before]);
    expect((await call("edit", { reference, edits: [{ old: "Hotel", new: "Hotel, 2 nights" }] })).failed).toBe(false);
    expect(unpack(raw(id)).text.trimEnd()).toBe(typed.replace("Hotel", "Hotel, 2 nights"));
    expect(await text(reference)).toBe(was.replace("Hotel", "Hotel, 2 nights"));
  });
});

describe("math", () => {
  test("math the AI writes is stored as written, for Notes to work out (22.1, 22.3)", async () => {
    const math = "price = 40\nprice * 2 = 80\ntotal = price + 10\n12 + 30 =\nLunch: 4 × 15 = 60 and a tip\n**7 + 8 = 15**", { make, raw, text } = fresh(), reference = await make(`# Budget\n${math}`);
    const doc = unpack(raw(reference.slice(5)));
    expect([doc.text.trimEnd(), doc.attributeRuns.filter((run) => run.attachmentInfo)]).toEqual([`Budget\n${math.replace(/\*\*/g, "")}`, []]);
    expect(await text(reference)).toBe(`# Budget\n${math}`);
  });

  // A device's answer, as the Apple notes spec stores it.
  const answer = (value: string) => ({ uti: "com.apple.notes.inlinetextattachment.calculateresult", fields: { MinimumSupportedNotesVersion: { value: 15 }, AltTextEncrypted: { value: Buffer.from(`\u200E\u2009=\u2009${value}`).toString("base64") }, TokenContentIdentifierEncrypted: { value: Buffer.from("ICInlineAttachmentCalculateStateValidLTR").toString("base64") } } });
  const answers = (doc: NoteDocument) => doc.attributeRuns.flatMap((run) => (run.attachmentInfo ? [run.attachmentInfo.attachmentIdentifier] : []));

  test("a device's answers stay when the AI changes their line or another, and read with ordinary spaces (22.1, 22.4)", async () => {
    const { call, device, raw, text, embed, records } = fresh(), id = device("Title\nprice = 40\ntotal = price * 2\uFFFC\n4 × 15\uFFFC and a tip"), reference = `note:${id}`;
    embed(id, unpack(raw(id)), [answer("80"), answer("60")]);
    expect(await text(reference)).toBe("Title\nprice = 40\ntotal = price * 2 = 80\n4 × 15 = 60 and a tip");
    const was = answers(unpack(raw(id)));
    expect((await call("edit", { reference, edits: [{ old: "price = 40", new: "price = 50" }, { old: "and a tip", new: "and a big tip" }] })).failed).toBe(false);
    expect(await text(reference)).toBe("Title\nprice = 50\ntotal = price * 2 = 80\n4 × 15 = 60 and a big tip");
    expect([answers(unpack(raw(id))), records("com.apple.notes.inlinetextattachment.calculateresult").map((r) => r.fields.Deleted?.value ?? 0)]).toEqual([was, [0, 0]]);
  });

  test("an answer styled on a device reads without stray marks, and its style survives an edit", async () => {
    for (const [mark, style] of [["**", "bold"], ["*", "italic"], ["~~", "strikethrough"]] as const) for (const kind of ["### ", "## ", "- ", ""]) {
      const { call, device, raw, store, text, embed } = fresh(), id = device("x"), reference = `note:${id}`;
      store(id, await write(`Title\nfees = 12 * 80\n${kind}fees ${mark}X${mark}`));
      const doc = unpack(raw(id));
      doc.text = doc.text.replace("X", "\uFFFC");
      embed(id, doc, [answer("960")]);
      const shown = async () => (await text(reference)).split("\n")[2]!, was = await shown(), styled = () => !!open(raw(id)).format[2]!.spans.at(-1)?.[style];
      // The style reads as its mark, or as its tag where markdown would misread it, around the value.
      const tag = style[0], marked = new RegExp(`(${mark.replace(/\*/g, "\\*")}|<${tag}>)\\s*= 960\\s*(${mark.replace(/\*/g, "\\*")}|</${tag}>)`);
      expect([kind, was, marked.test(was), styled()]).toEqual([kind, was, true, true]);
      const ids = answers(unpack(raw(id)));
      expect((await call("edit", { reference, edits: [{ old: was, new: was.replace("fees", "all fees") }] })).failed).toBe(false);
      expect([await shown(), answers(unpack(raw(id))), styled()]).toEqual([was.replace("fees", "all fees"), ids, true]);
    }
  });
});

// A table's rows as a reply shows them, each cell as its own text.
const shownRows = (markdown: string) => markdown.split("\n").filter((l) => l.startsWith("|")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim())).filter((_, i) => i !== 1);
const asTable = (grid: string[][]) => [grid[0]!, grid[0]!.map(() => "-"), ...grid.slice(1)].map((c) => `| ${c.join(" | ")} |`).join("\n");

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
rule("a table with typed signs and equal rows: AI and the user each change only their own row (21.5, 21.8)", 30, async (r, size) => {
  const { call, device, raw, text, embed, records, change, store } = fresh(), extra = r.times(size % 3, () => r.pick(TYPED));
  // Two equal rows, a third one sign apart, and beside them two lines, a bar, an emoji and Arabic.
  const beside = ["two\nlines", "a|b", "👨‍👩‍👧 🍜", "مرحبا (١)"], row = (price: string, note: string) => ["Hotel", price, note, ...extra];
  const grid = [["Name", "Price", "Note", ...extra.map((_, i) => `C${i}`)], ...r.times(1, () => [row("40 €", beside[0]!), row("40 €", beside[0]!), row("40 $", beside[0]!)]).flat(), ...beside.slice(1).map((b) => row("9 €", b))];
  const plain = (g: string[][]) => g.map((c) => c.map((t) => ({ text: t, spans: [] }))), id = device("Trip\n\uFFFC\nEnd"), reference = `note:${id}`, table = "com.apple.notes.table";
  embed(id, unpack(raw(id)), [{ uti: table, type: "Attachment", fields: { MergeableDataEncrypted: { value: buildTableDocument(plain(grid), OTHER).toString("base64") } } }]);
  const stored = () => gridFromTableDocument(parseTableDocument(Buffer.from(records(table)[0]!.fields.MergeableDataEncrypted.value, "base64"))).map((c) => c.map((x) => x.text));
  const seen = await text(reference), rows = seen.split("\n").flatMap((l, i) => (l.startsWith("|") ? [i] : []));
  expect(stored()).toEqual(grid);
  // The user changes the last row on a device, after the AI's read.
  const record = records(table)[0]!, doc = parseTableDocument(Buffer.from(record.fields.MergeableDataEncrypted.value, "base64")), mine = grid.map((c, i) => (i === grid.length - 1 ? c.with(1, "User") : c));
  applyTableEdit(doc, plain(mine), OTHER);
  change(record.recordName, { MergeableDataEncrypted: { value: encodeTableDocument(doc).toString("base64") } });
  store(id, raw(id));
  // The second row is the third line of the table, under the header and its rule.
  const at = rows[3]!, lines = seen.split("\n"), changed = lines.with(at, lines[at]!.replace("40 €", "55 €"));
  expect(changed[at]).not.toBe(lines[at]);
  expect((await call("edit", { reference, markdown: changed.join("\n") })).failed).toBe(false);
  expect(stored()).toEqual(mine.map((c, i) => (i === 2 ? c.with(1, "55 €") : c)));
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
  const site = served({ [wide!]: { page: { title: "Wide", summary: "Notes", cover } }, [bare!]: { page: { title: "Bare" } }, [map!]: { page: { title: "Map" } }, [store!]: { page: { title: "App" } } });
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
    expect(seen.match(/\]\(attachment:/g)).toHaveLength(2);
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
    const start = async () => { const app = fresh(), reference = await app.make(`# Oslo\n![Metro map](${dead})\n[Terms](${other})`); expect(await app.text(reference)).toBe(note); return { ...app, reference }; };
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

test("a line opens around the words of a label it crosses, and what is drawn for the label stays whole", () => {
  const label = '<text id="cruise" x="300" y="200" font-size="20">fjord cruise</text>', gaps = (line: string) => {
    const { strokes } = readPaper(newDrawing(`<svg viewBox="0 0 768 400" ink="pen" sway="false">${line}${label}</svg>`, "D").paper.bytes)!.items.reduce((all, i) => ({ strokes: [...all.strokes, ...i.strokes] }), { strokes: [] as { points: number[][] }[] });
    // The words stand between x 300 and 420, y 186 and 203.
    return [strokes.length, strokes.flatMap((s) => s.points).filter(([x, y]) => x! > 305 && x! < 400 && y! > 187 && y! < 202).length > 0];
  };
  // A route from side to side, and a road down through the words.
  expect(gaps('<path d="M40 196 L700 196" fill="none" stroke="#222"/>')).toEqual([2, false]);
  expect(gaps('<path d="M350 40 L350 360" fill="none" stroke="#222"/>')).toEqual([2, false]);
  // A line past the words, one that strikes them out, and a highlight.
  expect(gaps('<path d="M40 240 L700 240" fill="none" stroke="#222"/>')).toEqual([1, false]);
  expect(gaps('<path d="M296 194 L424 194" fill="none" stroke="#222"/>')).toEqual([1, true]);
  expect(gaps('<path d="M40 194 L700 194" fill="none" stroke="#fd0" ink="marker"/>')).toEqual([1, true]);
});

test("a drawing reads back as drawn, and a changed shape leaves the others' strokes alone (40.1)", async () => {
  const shapes = ['<path id="rail" d="M60 220 L700 220" fill="none" stroke="#222222"/>', '<circle id="sun" cx="600" cy="90" r="40" fill="none" stroke="#222222"/>', '<text id="label" x="60" y="60" font-size="32">Київ 京都</text>'];
  const { call, make, text, records, file } = fresh(), reference = await make(`# Map\n<svg viewBox="0 0 768 300" ink="pen">\n${shapes.join("\n")}\n</svg>`);
  const paper = () => readPaper(file(records("com.apple.paper").findLast((r) => !r.fields.Deleted?.value)!.fields.PaperDatabase.value))!, svg = () => text(reference, { svg: true });
  for (const s of shapes) expect(await svg()).toContain(s);
  const was = paper(), edit = async (old: string, to: string) => expect((await call("edit", { reference, edits: [{ old, new: to }] })).failed).toBe(false);
  await edit('cx="600"', 'cx="500"');
  const moved = shapes.map((s) => s.replace('cx="600"', 'cx="500"'));
  for (const s of moved) expect(await svg()).toContain(s);
  const now = paper(), kept = now.items.filter((i) => was.items.some((w) => JSON.stringify(w) === JSON.stringify(i)));
  expect([was.items.length, now.items.length, kept.length, now.texts]).toEqual([2, 2, 1, was.texts]);
  await edit(`${moved[1]}\n${moved[2]}\n`, "");
  const left = await svg();
  expect([left.includes(moved[0]!), /id="(sun|label)"/.test(left), paper().items, paper().texts]).toEqual([true, false, kept, []]);
});

test("a photo or shape placed on a device stays through an edit, goes when left out, and is never moved (41.2)", async () => {
  const box = { text: "", anchor: "start" as const, x: 100, y: 120, width: 160, height: 90, font: "Helvetica", family: "Helvetica", size: 18, color: [0, 0, 0, 1] as [number, number, number, number] };
  const drawing = (id: string) => buildPaperAsset({ id, width: 768, height: 300, strokes: [{ points: [[10, 10], [60, 60], [90, 20]], ink: "pen", color: [0, 0, 0, 1], width: 4 }], texts: [box] }).bytes;
  const start = async () => {
    const app = fresh(), id = app.device("Sketch\n\uFFFC"), reference = `note:${id}`, sketch = randomUUID().toUpperCase();
    app.embed(id, unpack(app.raw(id)), [{ uti: "com.apple.paper", type: "Attachment", id: sketch, fields: { PaperDatabase: app.keep(drawing(sketch)) } }]);
    const svg = () => app.text(reference, { svg: true }), was = await svg(), image = /<image [^>]*>/.exec(was)?.[0] ?? "";
    expect(image).toContain('x="100" y="120" width="160" height="90"');
    return { ...app, reference, svg, was, image };
  };
  const mine = '<circle id="mine" cx="300" cy="200" r="40" fill="none" stroke="#ff0066"/>';
  const added = await start();
  expect((await added.call("edit", { reference: added.reference, edits: [{ old: "</svg>", new: `${mine}</svg>` }] })).failed).toBe(false);
  const kept = await added.svg();
  expect([kept.includes(added.image), kept.includes(mine)]).toEqual([true, true]);
  const removed = await start();
  expect((await removed.call("edit", { reference: removed.reference, edits: [{ old: removed.image, new: "" }] })).failed).toBe(false);
  expect(await removed.svg()).not.toContain("<image");
  const moved = await start(), before = moved.written(), refused = await moved.call("edit", { reference: moved.reference, edits: [{ old: 'x="100"', new: 'x="5"' }] });
  expect([refused.failed || /mov|stay/i.test(refused.text), moved.written(), await moved.svg()]).toEqual([true, before, moved.was]);
});

rule("a random drawing reads back as drawn, a change redraws that shape alone, and the user's own strokes stay (40.1, 41.1)", 60, (r, size) => {
  // Each shape has a cell of its own and labels stand under them all, so nothing covers or crosses another.
  const color = () => r.pick(["#222222", "#e4007c", "#1f7a4d", "#3355ff"]), pen = () => `fill="none" stroke="${color()}" ink="${r.pick(["pencil", "pen", "fountain", "marker", "monoline", "crayon", "watercolor"])}" stroke-width="${2 + r.n(9)}"`;
  const defs = '<defs><linearGradient id="g"><stop offset="0" stop-color="#e4007c"/><stop offset="1" stop-color="#3355ff"/></linearGradient><pattern id="p" width="12" height="12" patternUnits="userSpaceOnUse"><path d="M0 0L12 12" stroke="#222222"/></pattern><clipPath id="c"><rect x="0" y="0" width="768" height="768"/></clipPath><mask id="m"><rect x="0" y="0" width="768" height="768" fill="white"/></mask><marker id="a" markerWidth="8" markerHeight="8" refX="4" refY="4"><circle cx="4" cy="4" r="3"/></marker><circle id="stamp" r="20" fill="none" stroke="#1f7a4d"/></defs>';
  const shape = (id: string, cell: number) => {
    const x = () => 40 + (cell % 4) * 180 + r.n(70), y = () => 40 + Math.floor(cell / 4) * 180 + r.n(70), box = () => `x="${x()}" y="${y()}" width="${20 + r.n(60)}" height="${20 + r.n(60)}"`, round = () => `cx="${x() + 30}" cy="${y() + 30}" r="${10 + r.n(40)}"`;
    return r.pick([
      () => `<path id="${id}" d="M${x()} ${y()} L${x()} ${y()} L${x()} ${y()}" ${pen()}/>`, () => `<path id="${id}" d="M${x()} ${y()} C${x()} ${y()} ${x()} ${y()} ${x()} ${y()}" ${pen()}/>`,
      () => `<circle id="${id}" ${round()} ${pen()}/>`, () => `<rect id="${id}" ${box()} ${pen()}/>`,
      () => `<line id="${id}" x1="${x()}" y1="${y()}" x2="${x() + 3}" y2="${y() + 3}" ${pen()}/>`, () => `<rect id="${id}" ${box()} fill="${color()}"/>`,
      () => { const a = x(), b = y(); return `<polygon id="${id}" points="${a},${b} ${a + 90},${b + 10} ${a + 30},${b + 60}" fill="${color()}"/>`; }, () => `<rect id="${id}" ${box()} fill="url(#g)"/>`,
      () => `<rect id="${id}" ${box()} fill="url(#p)"/>`, () => `<circle id="${id}" ${round()} clip-path="url(#c)" ${pen()}/>`,
      () => `<rect id="${id}" ${box()} mask="url(#m)" ${pen()}/>`, () => `<path id="${id}" d="M${x()} ${y()} L${x()} ${y()}" marker-end="url(#a)" ${pen()}/>`, () => `<use id="${id}" href="#stamp" x="${x() + 20}" y="${y() + 20}"/>`,
    ])();
  };
  const label = (id: string) => `<text id="${id}" x="${40 + r.n(500)}" y="${720 + r.n(30)}" font-size="${14 + r.n(12)}" fill="${color()}">${r.pick(["Київ", "京都", "Hall 2"])}</text>`;
  const svg = (list: string[], id = "") => `<svg${id && ` id="${id}"`} viewBox="0 0 768 768">\n${defs}\n${list.join("\n")}\n</svg>`, records = (made: ReturnType<typeof newDrawing>) => new Map(made.kept.parts.map((p) => [p.id, p.records]));
  const shapes = [...r.times(size + 1, (i) => shape(`s${i}`, i)), label("t0")], first = newDrawing(svg(shapes), "D");
  // Plain shapes and text read as written; what stands on a definition keeps its id.
  const reads = (out: string, list: string[]) => { for (const s of list) expect(out).toContain(/^<use|url\(/.test(s) ? `id="${/id="(\w+)"/.exec(s)![1]}"` : s); };
  reads(first.svg, shapes);
  const turn = r.n(shapes.length), name = turn === shapes.length - 1 ? "t0" : `s${turn}`, changed = shapes.with(turn, name === "t0" ? label(name) : shape(name, turn)), next = redraw(first.paper.bytes, "D", svg(changed, "D"), first.kept, OTHER);
  reads(next.svg, changed);
  const [was, is] = [records(first), records(next)];
  for (const id of was.keys()) if (id !== name) expect([id, is.get(id)]).toEqual([id, was.get(id)]);
  // A sketch the service knows nothing about: a shape drawn over its strokes leaves each one as it was.
  const at = () => 40 + r.n(560), paper = buildPaperAsset({ id: "D", width: 768, height: 768, strokes: r.times(size, () => ({ points: r.times(3, () => [at(), at()] as [number, number]), ink: r.pick(["pen", "pencil", "marker"] as const), color: [0, 0, 0, 1] as [number, number, number, number], width: 2 + r.n(6) })), texts: [] }).bytes;
  const strokes = (bytes: Uint8Array) => new Map(readPaper(bytes)!.items.map((i) => [i.id, i] as const));
  const sketch = drawingSvg("D", readPaper(paper)!, null).svg, over = redraw(paper, "D", sketch.replace("</svg>", '<circle id="mine" cx="300" cy="300" r="200" fill="#ffcc00"/></svg>'), null, OTHER), after = strokes(over.paper.bytes);
  for (const [id, s] of strokes(paper)) expect(after.get(id)).toEqual(s);
});

test("an svg of over 1,000,000 points is refused with the fix, and one just under draws", async () => {
  const points = Array.from({ length: 1000 }, (_, i) => `${i % 700},${(i * 7) % 300}`).join(" ");
  const drawing = (copies: number) => `# Dots\n<svg viewBox="0 0 768 300"><defs><polyline id="l" points="${points}" fill="none" stroke="#222"/></defs>${'<use href="#l"/>'.repeat(copies)}</svg>`;
  const { call, records, file, written } = fresh(), before = written(), over = await call("create", { folder: "Ideas", markdown: drawing(1100) });
  expect([over.failed, /fewer|simpl|smaller|less/i.test(over.text), written()]).toEqual([true, true, before]);
  const under = await call("create", { folder: "Ideas", markdown: drawing(900) });
  expect(under.failed).toBe(false);
  const paper = records("com.apple.paper").find((r) => !r.fields.Deleted?.value)!;
  expect(readPaper(file(paper.fields.PaperDatabase.value))!.items.length).toBe(900);
}, 60_000);
test("a long note translated whole lands, and another account is served meanwhile (51.4)", async () => {
  const lines = (from: string) => Array.from({ length: 400 }, (_, i) => Array.from({ length: 10 }, (_, k) => from.split(" ")[(i * 7 + k * k + (i >> 3)) % 8]).join(" ")).join("\n");
  const one = fresh(), two = fresh(), long = await one.make(`# Trip\n${lines("река город фонарь улица завтрак поезд билет письмо")}`), small = await two.make("# Shop\nMilk");
  await one.text(long);
  await two.text(small);
  const want = `# Trip\n${lines("river city lantern street breakfast train ticket letter")}`;
  // The other account reads again and again until the rewrite is answered; a gap between two answers is time it was held up.
  let last = performance.now(), slowest = 0, done = false;
  const rewrite = one.call("edit", { reference: long, markdown: want }).finally(() => { done = true; });
  do {
    await Bun.sleep(1);
    expect(await two.text(small)).toBe("# Shop\nMilk");
    const now = performance.now();
    slowest = Math.max(slowest, now - last);
    last = now;
  } while (!done);
  expect((await rewrite).failed).toBe(false);
  expect(slowest).toBeLessThan(1000);
  expect(await one.text(long)).toBe(want);
}, 30_000);
rule("a damaged note is refused with what to do, or reads and keeps its words", 100, async (r, size) => {
  const { call, device, raw, store, written } = fresh(), id = device("x"), reference = `note:${id}`;
  store(id, await write(note(r, size)));
  const bytes = Buffer.from(encodeNoteDocument(unpack(raw(id))));
  for (let i = 0; i <= r.n(4); i++) bytes[r.n(bytes.length)] = r.n(256);
  store(id, compressNoteDocument(r.n(4) ? bytes : bytes.subarray(0, r.n(bytes.length))));
  const before = written(), got = await call("read", { reference }), edit = await call("edit", { reference, edits: [{ new: "Added" }] });
  // A refusal says why and what next, and saves nothing.
  if (edit.failed) expect([written(), /device|Notes|again|open|read|try/i.test(edit.text)]).toEqual([before, true]);
  if (got.failed) expect(got.text).toMatch(/device|Notes|again|open|try/i);
  else if (!edit.failed) {
    const after = body((await call("read", { reference })).text);
    for (const l of body(got.text).split("\n")) expect([l, after.includes(l)]).toEqual([l, true]);
  }
  // Damage that changes letters alone leaves the note readable: it is never refused, and keeps every word.
  const mild = device("x"), other = `note:${mild}`;
  store(mild, await write(note(r, size)));
  const doc = unpack(raw(mild)), whole = Buffer.from(encodeNoteDocument(doc)), from = whole.indexOf(doc.text), end = from + Buffer.byteLength(doc.text);
  const letters = [...whole.keys()].filter((k) => k >= from && k < end && /[a-z]/i.test(String.fromCharCode(whole[k]!)));
  for (let i = 0; i <= r.n(4); i++) whole[r.pick(letters)] = 97 + r.n(26);
  const damaged = whole.subarray(from, end).toString();
  store(mild, compressNoteDocument(whole));
  const shown = await call("read", { reference: other }), added = await call("edit", { reference: other, edits: [{ new: "Added" }] });
  expect([from >= 0, shown.failed && shown.text, added.failed && added.text]).toEqual([true, false, false]);
  for (const [word] of damaged.matchAll(/\p{L}+/gu)) expect([word, shown.text.includes(word)]).toEqual([word, true]);
  expect(unpack(raw(mild)).text.startsWith(damaged.trimEnd())).toBe(true);
});

describe("search", () => {
  const { id } = accounts.upsert({ apple_id: "search@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
  noteIndex.upsertFolder(id, { id: "F", title: "Travel", parentId: null });
  const add = (name: string, title: string, body: string, files: string[] = []) => noteIndex.upsertNote(id, { id: name, title, snippet: "", ...packText(`${title}\n${body}`, files.map((text, i) => ({ id: `${name}${i}`, uti: "com.adobe.pdf", text }))), folderId: "F", modified: 1, created: 1, tag: "1", textTag: "1" });
  add("japan", "Japan", "Breakfast at Zefirka, then the onsen in Hakone. #family", ["Guide.pdf\nseat reservations"]);
  add("onsen", "Hot springs", "Hakone has an onsen with a garden view.");
  add("train", "Timetable", "The Hakone line leaves at nine.");
  add("home", "Moving", "The house needs a purchase licence.");
  add("kyiv", "Київ", "Снідали в кав'ярні біля храму.");
  add("kyoto", "旅行", "京都の温泉と神社");
  add("seoul", "서울 여행", "엄마가 회의를 마치고 서울에서 만났다.");
  add("beijing", "工作", "今天开会讨论了项目预算和旅行安排。", ["发票.pdf\n合计金额"]);
  add("bangkok", "เที่ยว", "เราไปกินข้าวที่ตลาดน้ำ");
  add("delhi", "दिल्ली", "वहाँ किताब खरीदी।");
  add("angkor", "អង្គរ", "យើងញ៉ាំបាយនៅផ្សារ");
  add("shop", "🛒 Groceries", "Oat milk and bread.");
  add("cafe", "Café in Genève", "Crème brûlée and a jalapeño.");
  add("yoga", "Йога", "Заняття йогою щосереди.".normalize("NFD"));
  for (let i = 0; i < 20; i++) add(`other${i}`, `Bill ${i}`, `Electricity invoice number ${i}, paid by card.`);
  noteIndex.saveSyncToken(id, "s", true);
  const first = async (query: string) => { const index = loadIndex(id); return (await rank([...index.notes.values()], index, query)).hits[0]?.note.id; };
  test("finds a note by a word, a typo, a tag, a word in a file, with accents or without, and in any language (7.1, 7.2, 12.1)", async () => {
    for (const [query, want] of [["zefirka", "japan"], ["zefrika", "japan"], ["huose", "home"], ["purchsae", "home"], ["licecne", "home"], ["#family", "japan"], ["reservations", "japan"], ["springs", "onsen"], ["храм", "kyiv"], ["温泉", "kyoto"], ["회의", "seoul"], ["엄마", "seoul"], ["预算", "beijing"], ["金额", "beijing"], ["项目预算表", "beijing"], ["ข้าว", "bangkok"], ["किताब", "delhi"], ["किताम", "delhi"], ["បាយ", "angkor"], ["йогою", "yoga"],
      ["Genève", "cafe"], ["geneve", "cafe"], ["creme brulee", "cafe"], ["jalapeno", "cafe"], ["jalapeño".normalize("NFD"), "cafe"], ["nothinglikeit", undefined]] as const) expect([query, await first(query)]).toEqual([query, want]);
  });
  test("a word no note holds, found only by a close spelling, is named so the AI doesn't present it as the answer (12.2)", async () => {
    const { call, make } = fresh();
    await make("# Hot springs\nHakone has an onsen with a garden view.");
    const search = async (query: string) => (await call("search", { query })).text;
    const near = await search("hakona onsen");
    // The words around the query's own echo say the word is nowhere.
    expect(near.replaceAll('"hakona onsen"', "")).toContain("hakona");
    expect(near).toMatch(/close|spell|similar/i);
    // A list of words with several found only by close spellings names them in one line.
    expect((await search("hakona onsen gardan vew")).match(/No note holds/g)).toHaveLength(1);
    for (const query of ["hakone", "hak", "onsen garden"]) expect([query, /close spell|spelled|spelling|no note (holds|has|contains)/i.test(await search(query))]).toEqual([query, false]);
  });
  test("a note with an emoji in its title is found by the emoji and by its words (7.3)", async () => {
    for (const query of ["🛒", "groceries", "🛒 groceries"]) expect([query, await first(query)]).toEqual([query, "shop"]);
  });
  test("an excerpt shows the note's own text around a word found inside a run of letters", async () => {
    const index = loadIndex(id), found = async (query: string) => (await rank([...index.notes.values()], index, query)).hits[0]!;
    const inText = await found("预算"), inFile = await found("金额");
    expect([inText.note.id, inText.excerpt.includes("预算"), "工作 今天开会讨论了项目预算和旅行安排。".includes(inText.excerpt.replaceAll("…", ""))]).toEqual(["beijing", true, true]);
    expect(inFile.files).toHaveLength(1);
    for (const part of ["pdf", "发票.pdf", "金额"]) expect(inFile.files[0]).toContain(part);
  });
  rule("every word finds its note, also by half of it and with letters wrong (7.1)", 10, async (r, size) => {
    const scripts = ["abdefghiklmnoprstuvz", "абвгдежзиклмнопрстуф", "αβγδεζηθικλμνξοπρστυ"], who = accounts.upsert({ apple_id: `${randomUUID()}@example.test`, dsid: randomUUID(), vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account.id;
    noteIndex.upsertFolder(who, { id: "F", title: "Travel", parentId: null });
    const words = r.times(size * 40, () => { const letters = [...r.pick(scripts)]; return r.times(4 + r.n(11), () => r.pick(letters)).join(""); });
    words.forEach((word, i) => noteIndex.upsertNote(who, { id: `n${i}`, title: `Note ${i}`, snippet: "", ...packText(`Note ${i}\n${note(r, 1)}\n${word}`, []), folderId: "F", modified: 1, created: 1, tag: "1", textTag: "1" }));
    noteIndex.saveSyncToken(who, "s", true);
    const index = loadIndex(who), find = async (query: string) => (await rank([...index.notes.values()], index, query)).hits.map((h) => h.note.id);
    // Each wrong letter at its own place, in the word's own script.
    const wrong = (word: string, at: number) => { const letters = [...scripts.find((s) => s.includes(word[0]!))!]; return word.slice(0, at) + r.pick(letters.filter((l) => l !== word[at])) + word.slice(at + 1); };
    for (let k = 0; k < 10; k++) {
      const i = r.n(words.length), word = words[i]!, half = Math.floor(word.length / 2);
      expect([word, (await find(word))[0]]).toEqual([word, `n${i}`]);
      const near = [wrong(word, r.n(word.length)), ...(word.length < 8 ? [] : [word.slice(0, half), wrong(wrong(word, r.n(half)), half + r.n(word.length - half))])];
      for (const query of near) expect([word, query, (await find(query)).includes(`n${i}`)]).toEqual([word, query, true]);
    }
  });
  test("a loose match comes as an excerpt; one with most of the query, or a telling word of its own, comes whole", async () => {
    const { call, make } = fresh(), filler = "\nThe rest of this note tells about other things, line after line, that nobody asked for just now, down to its very last word: ";
    const notes: Record<string, string> = { "Kyoto stay": "Kyoto hotel booking price 300", "Kyoto trains": "Kyoto booking price 40", "Work trip": "The hotel in Oslo", "Teeth": "Dentist on Friday", "Books": "Price of paper" };
    for (const [title, text] of Object.entries(notes)) await make(`# ${title}\n${text}${filler}zz${title.replace(" ", "")}`);
    for (let i = 0; i < 20; i++) await make(`# Bill ${i}\nElectricity invoice, paid by card`);
    for (const [query, want] of [
      ["kyoto hotel booking price", ["Kyoto stay", "Kyoto trains"]], ["kyoto hotel booking price dentist", ["Kyoto stay", "Kyoto trains", "Teeth"]],
      ["hotel", ["Kyoto stay", "Work trip"]], ["hotel dentist", ["Kyoto stay", "Teeth", "Work trip"]],
    ] as const) {
      const got = (await call("search", { query })).text;
      expect([query, Object.keys(notes).filter((t) => got.includes(`zz${t.replace(" ", "")}`)).sort()]).toEqual([query, [...want].sort()]);
    }
    // The loose ones are still found.
    const got = (await call("search", { query: "kyoto hotel booking price" })).text;
    for (const title of ["Work trip", "Books"]) expect(got).toContain(title);
  });
  test("a query names a note by its whole title, and a one-word title only alone", async () => {
    const { call, make } = fresh(), notes = { "Monday team meeting": "Agenda", "Plan": "Flowers", "Rules": "Monday meeting notes, the team plan for the wedding" };
    for (const [title, text] of Object.entries(notes)) await make(`# ${title}\n${text}`);
    for (const [query, whole] of [
      ["monday team meeting", ["Agenda"]], ["monday team meeting понеділок нарада wedding", ["Agenda"]], ["plan", ["Flowers"]],
      ["plan for the wedding", ["Flowers", notes.Rules]], ["monday meeting", ["Agenda", notes.Rules]],
    ] as const) {
      const got = (await call("search", { query })).text;
      // A note given in full shows its text under its title; the others only title, folder and time.
      const full = Object.entries(notes).filter(([title, text]) => got.includes(`# ${title}\n${text}`)).map(([, text]) => text);
      expect([query, full.sort()]).toEqual([query, [...whole].sort()]);
      for (const title of Object.keys(notes)) if (!got.includes(`# ${title}\n`) && got.includes(title)) expect(got).toContain("Ideas");
    }
  });
  test("a related note shares telling words or a tag, and others stay out (10.1, 10.2)", async () => {
    const { call, make } = fresh(), filler = ["bread", "tram", "violin", "cactus", "ladder", "magnet", "pillow", "rocket", "saddle", "tunnel", "walnut", "zipper"];
    const japan = await make("# Japan\nZefirka ramen in Hakone. #family");
    await make("# Hot springs\nHakone has Zefirka towels.");
    await make("# Grandma\nHer birthday. #family");
    await make("# Noodles\nOnly ramen here.");
    for (const [i, word] of filler.entries()) await make(`# Bill ${i}\n${word} ${word}`);
    const related = async (reference: string) => (await call("search", { related: reference })).text;
    const got = await related(japan);
    expect(["Hot springs", "Grandma", "Noodles", "Bill"].map((title) => got.includes(title))).toEqual([true, true, false, false]);
    const alone = await related(await make("# Quartz\nObsidian basalt."));
    expect([/\bno\b[^.]*share/i.test(alone), /note:[0-9A-F-]{36}/.test(alone)]).toEqual([true, false]);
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

test("Search by words. Very common words: the right note comes first (7.4)", async () => {
  const { id } = accounts.upsert({ apple_id: "common@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
  noteIndex.upsertFolder(id, { id: "F", title: "Travel", parentId: null });
  const add = (name: string, title: string, body: string, modified = 2) => noteIndex.upsertNote(id, { id: name, title, snippet: "", ...packText(`${title}\n${body}`, []), folderId: "F", modified, created: 1, tag: "1", textTag: "1" });
  // The notes asked for are the oldest, among newer ones that repeat the same words.
  add("list", "Things to do this week", "Call the bank.", 1);
  add("plan", "Summer", "This is the plan for the new day at home.", 1);
  for (let i = 0; i < 40; i++) add(`other${i}`, `Note ${i}`, ["things and things to remember", "to do, to go, to see", "this and this and that", "one week, next week, last week", "the plan is the plan", "for you, for me, for now", "a new new thing", "day by day", "at home, at work"][i % 9]!.concat(". ").repeat(5));
  noteIndex.saveSyncToken(id, "s", true);
  const index = loadIndex(id), first = async (query: string) => (await rank([...index.notes.values()], index, query)).hits[0]?.note.id;
  for (const [query, want] of [["things to do this week", "list"], ["the plan for the new day at home", "plan"]] as const) expect([query, await first(query)]).toEqual([query, want]);
});

describe("as an AI app gets it", () => {
  test("Search by folder, tag, date, file type. #café and #cafe: one tag (8.2)", async () => {
    const { call, make } = icloud("tags");
    await make("# Coffee in Lviv\n#café");
    await make("# Beans from Kyiv\n#cafe");
    for (const query of ["#café", "#cafe"]) {
      const found = (await call("search", { query })).text;
      for (const title of ["Coffee in Lviv", "Beans from Kyiv"]) expect([query, title, found.includes(title)]).toEqual([query, title, true]);
    }
    // The overview names folders, tags and newest notes: the tag stands there once.
    const tags = (await call("search", {})).text.split("\n").filter((l) => /^tags\b/i.test(l)).join("\n");
    expect(tags.match(/#caf[eé]/gi)).toHaveLength(1);
  });

  test("Read a note. Empty or without a title: opens (14.2)", async () => {
    const { call, device } = icloud("blank");
    for (const [what, text] of [["empty", ""], ["no title", "\nPassport is in the blue drawer"]] as const) {
      const id = device(text), got = await call("read", { reference: `note:${id}` });
      expect([what, got.failed, got.text.includes(`note:${id}`), got.text.includes(text.trim()), /editable: no/.test(got.text)]).toEqual([what, false, true, true, false]);
    }
  });

  test("Read a section or a whole folder. A heading that repeats: each one comes under its parent heading (15.1)", async () => {
    const { call, make } = icloud("sections");
    const reference = await make("# Trip\n## Monday\n### Food\nRamen at noon\n### Hotel\nCheck in at three\n## Tuesday\n### Food\nSushi at eight");
    const got = (await call("read", { reference, section: "Food" })).text;
    expect(got).toMatch(/## Monday\s+### Food\s+Ramen at noon\s+## Tuesday\s+### Food\s+Sushi at eight/);
    expect(got).not.toContain("Check in at three");
  });

  test("Resize, move, copy, remove, bring back. One file used twice: removing one keeps the other (36.4)", async () => {
    const { call, make } = icloud("twice"), bytes = new TextEncoder().encode("Pack the passport adapter");
    const site = spyOn(web, "fetchAddress").mockImplementation(async (_url, _name, _photo, save) => ({ kind: "file", name: "List.txt", uti: "public.plain-text", saved: await save({ name: "List.txt", uti: "public.plain-text", bytes }) }));
    try {
      const reference = await make("# Packing\n![List.txt](https://peaam.com/list.txt)\nMiddle");
      const read = async () => (await call("read", { reference })).text, files = (text: string) => text.match(/!\[[^\]]*\]\(attachment:[^)]*\)/g) ?? [];
      const [file] = files(await read());
      expect((await call("edit", { reference, edits: [{ old: "Middle", new: `Middle\n${file}` }] })).failed).toBe(false);
      const both = await read();
      expect(files(both)).toHaveLength(2);
      // The first one and its line go, the one under Middle stays.
      const second = files(both)[1]!;
      expect((await call("edit", { reference, markdown: both.slice(both.indexOf("# Packing"), both.indexOf(second) + second.length).replace(`${files(both)[0]}\n`, "") })).failed).toBe(false);
      const left = await read();
      expect(files(left)).toHaveLength(1);
      expect(left).toMatch(/Middle\n!\[[^\]]*\]\(attachment:/);
      expect(left).toContain("Pack the passport adapter");
    } finally { site.mockRestore(); }
  });
});

const inTrash = { Folder: { value: { recordName: "TrashFolder-CloudKit", zoneID: { zoneName: "Notes" } } } };
const idOf = (reply: string) => /note:([0-9A-F-]{36})/.exec(reply)![1]!;
const lines = (markdown: string) => markdown.split("\n");

describe("writing", () => {
  test("a note with no folder named lands in Notes, else the first shared folder, and the reply says where (18.1)", async () => {
    for (const shared of [true, false]) {
      const app = fresh();
      app.folder("DefaultFolder-CloudKit", "Notes");
      if (shared) grants.replace(app.id, [{ folder_id: "Ideas", include_children: true }, { folder_id: "DefaultFolder-CloudKit", include_children: true }]);
      const made = await app.call("create", { markdown: "# Milk\nOat" }), id = idOf(made.text), read = await app.call("read", { reference: `note:${id}` });
      expect([made.failed, app.record(id).fields.Folder.value.recordName, /folder: (.*)/.exec(read.text)![1]]).toEqual([false, shared ? "DefaultFolder-CloudKit" : "Ideas", shared ? "Notes" : "Ideas"]);
      expect(made.text).toContain(shared ? "Notes" : "Ideas");
    }
  });

  test("a folder that doesn't exist is made, and the note is in it (18.2)", async () => {
    const app = fresh(), made = await app.call("create", { folder: "Ideas/Recipes", markdown: "# Soup\nLeek" }), id = idOf(made.text);
    expect([made.failed, made.text.includes("Recipes")]).toEqual([false, true]);
    const folder = app.record(app.record(id).fields.Folder.value.recordName).fields;
    expect([Buffer.from(folder.TitleEncrypted.value, "base64").toString(), folder.ParentFolder.value.recordName]).toEqual(["Recipes", "Ideas"]);
    expect((await app.call("search", { folder: "Recipes" })).text).toContain("Soup");
  });

  test("one of five files with a dead address: four attach, the fifth stays a link, and the reply names it (19.6)", async () => {
    const at = (n: number) => `https://peaam.com/${n}.txt`, site = served(Object.fromEntries([1, 2, 4, 5].map((n) => [at(n), { name: `${n}.txt` }])));
    try {
      const app = fresh(), made = await app.call("create", { folder: "Ideas", markdown: `# Files\n${[1, 2, 3, 4, 5].map((n) => `![File ${n}](${at(n)})`).join("\n")}` });
      expect([made.failed, made.text.includes(at(3))]).toEqual([false, true]);
      const got = await app.text(`note:${idOf(made.text)}`);
      expect(got.match(/!\[[^\]]*\]\(attachment:/g)).toHaveLength(4);
      expect(lines(got)).toContain(`[File 3](${at(3)})`);
    } finally { site.mockRestore(); }
  });

  test("nested and mixed lists keep their levels, and done items stay ticked (20.1, 20.2)", async () => {
    const app = fresh(), want = "# Lists\n- bullet\n  1. numbered\n    - [x] done\n      + dashed\n    - [ ] open\n  - back\n- [x] top", reference = await app.make(want);
    expect(await app.text(reference)).toBe(want);
    expect(open(app.raw(reference.slice(5))).format.slice(1, 8).map((p: any) => [p.kind, p.indent, !!p.done])).toEqual([["bulletList", 0, false], ["numberedList", 1, false], ["todoList", 2, true], ["dashList", 3, false], ["todoList", 2, false], ["bulletList", 1, false], ["todoList", 0, true]]);
  });

  test("code blocks stay code, and a language is never a line of the note (20.5)", async () => {
    const app = fresh(), want = "# Code\n```\nprint(1)\n```\nand\n```\nlet a = 1\n```\nand\n```\nplain\n```", reference = await app.make(want.replace("\n```\nprint", "\n```python\nprint").replace("\n```\nlet", "\n```swift\nlet"));
    expect(await app.text(reference)).toBe(want);
    expect((await app.call("edit", { reference, edits: [{ old: "print(1)", new: "print(2)" }] })).failed).toBe(false);
    expect(await app.text(reference)).toBe(want.replace("print(1)", "print(2)"));
  });

  test("a checklist four levels deep becomes a numbered list and a checklist again with the same order, levels and ticks (20.9)", async () => {
    const list = "- [x] one\n  - [ ] two\n    - [x] three\n      - [x] four\n- [ ] five", app = fresh(), reference = await app.make(`# Steps\n${list}`);
    const swap = async (old: string, to: string) => expect((await app.call("edit", { reference, edits: [{ old, new: to }] })).failed).toBe(false);
    const levels = () => open(app.raw(reference.slice(5))).format.slice(1, 6).map((p: any) => [p.kind, p.indent, !!p.done, p.text]);
    const first = levels(), numbered = "1. one\n  1. two\n    1. three\n      1. four\n2. five";
    await swap(list, numbered);
    expect(levels()).toEqual(first.map(([, indent, , text]) => ["numberedList", indent, false, text]));
    await swap((await app.text(reference)).replace("# Steps\n", ""), list);
    expect([await app.text(reference), levels()]).toEqual([`# Steps\n${list}`, first]);
  });

  test("one word changes in a line that is bold, underlined, colored, linked and tagged, and every style stays (20.10)", async () => {
    const app = fresh(), reference = await app.make('# Plan\n<mark color="blue">**<u>[Visit temple](https://peaam.com/) #trip</u>**</mark>');
    const was = await app.text(reference), styles = () => open(app.raw(reference.slice(5))).format[1]!.spans;
    const before = styles();
    expect(before[0]).toMatchObject({ bold: true, underline: true, highlight: 5, link: "https://peaam.com/" });
    expect((await app.call("edit", { reference, edits: [{ old: "temple", new: "shrine" }] })).failed).toBe(false);
    expect([await app.text(reference), styles()]).toEqual([was.replace("temple", "shrine"), before]);
  });

  test("code with empty lines, #, [[ and ``` stays the same to the sign when the line above changes, and makes no tag or link (20.11)", async () => {
    const app = fresh(), code = "````\n# not a title\n\n\n#tag [[Home]]\n```js\n  two  spaces\n```\n````", reference = await app.make(`# Code\nAbove\n${code}`);
    expect(await app.text(reference)).toBe(`# Code\nAbove\n${code}`);
    expect((await app.call("edit", { reference, edits: [{ old: "Above", new: "Above it" }] })).failed).toBe(false);
    expect(await app.text(reference)).toBe(`# Code\nAbove it\n${code}`);
    expect(unpack(app.raw(reference.slice(5))).text).toContain("# not a title\n\n\n#tag [[Home]]\n```js\n  two  spaces\n```");
    expect(unpack(app.raw(reference.slice(5))).attributeRuns.some((run) => run.attachmentInfo || run.link)).toBe(false);
  });

  test("headings deeper than ### land as ### with their words (20.16)", async () => {
    const app = fresh(), reference = await app.make("# Deep\n#### Four\n###### Six");
    expect(await app.text(reference)).toBe("# Deep\n### Four\n### Six");
  });

  test("highlights are stored under Apple's numbers, orange when none is named (20.15)", async () => {
    const app = fresh(), marked = (color: string) => `<mark color="${color}">${color}</mark>`, reference = await app.make(`# Colors\n${["purple", "pink"].map(marked).join("\n")}\n==orange==\n${["mint", "blue"].map(marked).join("\n")}`);
    const doc = unpack(app.raw(reference.slice(5)));
    // Each run of the stored note, with the word it covers.
    let at = 0;
    const runs = doc.attributeRuns.map((run) => [doc.text.slice(at, (at += run.length)).trim(), run.emphasis ?? 0] as const);
    expect(runs.filter(([, color]) => color)).toEqual([["purple", 1], ["pink", 2], ["orange", 3], ["mint", 4], ["blue", 5]]);
  });

  test("a table with twenty columns keeps them all (21.1)", async () => {
    const app = fresh(), grid = [0, 1, 2].map((row) => Array.from({ length: 20 }, (_, i) => `r${row}c${i}`)), reference = await app.make(`# Wide\n${asTable(grid)}`);
    expect(shownRows(await app.text(reference))).toEqual(grid);
  });

  test("a linked note is renamed and the link follows it (25.1)", async () => {
    const app = fresh(), target = await app.make("# Oslo\nFjord"), reference = await app.make("# Plan\nSee [[Oslo]] first"), id = target.slice(5);
    expect((await app.call("move", { reference: target, name: "Bergen" })).failed).toBe(false);
    expect(await app.text(reference)).toBe(`# Plan\nSee [[Bergen|note:${id}]] first`);
  });

  test("the AI's own rename is not reported as a change by the user (25.1)", async () => {
    const app = fresh(), target = await app.make("# Oslo\nFjord"), reference = await app.make("# Plan\nSee [[Oslo]] first");
    expect((await app.call("move", { reference: target, name: "Bergen" })).failed).toBe(false);
    expect((await app.call("read", { reference })).text).not.toMatch(/user changed/i);
  });

  test("a link that followed a rename after the AI's read is not reported as the user's change on its next edit (25.1)", async () => {
    const app = fresh(), target = await app.make("# Oslo\nFjord"), reference = await app.make("# Plan\nSee [[Oslo]] first\nDay one");
    await app.text(reference);
    expect((await app.call("move", { reference: target, name: "Bergen" })).failed).toBe(false);
    const done = await app.call("edit", { reference, edits: [{ old: "Day one", new: "Day two" }] });
    expect([done.failed, done.text]).toEqual([false, expect.not.stringMatching(/Changed since that read/)]);
  });

  test("two notes with one title that differ by one number: search shows both, a read offers both, and a link opens the chosen one (25.3)", async () => {
    const app = fresh(), one = await app.make("# Rent\nRent is 900"), two = await app.make("# Rent\nRent is 950"), found = (await app.call("search", { query: "Rent" })).text;
    for (const part of [one, two, "900", "950"]) expect(found).toContain(part);
    const offered = await app.call("read", { reference: "Rent" });
    expect([offered.text.includes(one), offered.text.includes(two)]).toEqual([true, true]);
    const linker = await app.make(`# Home\n[[Rent|${two}]]`);
    expect(await app.text(linker)).toBe(`# Home\n[[Rent|${two}]]`);
    expect(await app.text(two)).toContain("950");
  });

  test("a wrong sum in a sentence stays plain text (22.5)", async () => {
    const app = fresh(), want = "# Bill\nWe paid 12 + 30 = 50 at the door", reference = await app.make(want);
    expect(await app.text(reference)).toBe(want);
    expect([unpack(app.raw(reference.slice(5))).text.trimEnd(), unpack(app.raw(reference.slice(5))).attributeRuns.some((run) => run.attachmentInfo)]).toEqual(["Bill\nWe paid 12 + 30 = 50 at the door", false]);
  });
});

describe("changing", () => {
  test("old text not found, a title that fits two notes, or a missing folder: the refusal names the fix, and the next call lands (26.11)", async () => {
    const app = fresh(), one = await app.make("# Rent\nRent is 900"), two = await app.make("# Rent\nRent is 950"), before = app.written();
    const missing = await app.call("edit", { reference: one, edits: [{ old: "Rent is 800", new: "Rent is 1000" }] });
    expect([missing.failed, /read/i.test(missing.text), app.written()]).toEqual([true, true, before]);
    expect((await app.call("edit", { reference: one, edits: [{ old: "Rent is 900", new: "Rent is 1000" }] })).failed).toBe(false);
    const twins = await app.call("edit", { reference: "Rent", edits: [{ new: "Paid" }] });
    expect([twins.failed, twins.text.includes(one), twins.text.includes(two)]).toEqual([true, true, true]);
    expect((await app.call("edit", { reference: two, edits: [{ new: "Paid" }] })).failed).toBe(false);
    const nowhere = await app.call("read", { reference: "Bills" });
    expect([nowhere.failed, /create/i.test(nowhere.text)]).toEqual([true, true]);
    expect((await app.call("create", { folder: "Bills" })).failed).toBe(false);
    expect((await app.call("search", { folder: "Bills" })).failed).toBe(false);
    expect([await app.text(one), await app.text(two)]).toEqual(["# Rent\nRent is 1000", "# Rent\nRent is 950\nPaid"]);
  });

  test("a rewrite keeps the line the user typed, the item the user ticked and the file, and sending it back as read changes nothing (27.1, 27.8)", async () => {
    const site = served({ "https://peaam.com/list.txt": { name: "List.txt" } });
    try {
      const app = fresh(), reference = await app.make("# Trip\nHotel by the river\n- [ ] Passport\n![List.txt](https://peaam.com/list.txt)"), id = reference.slice(5);
      const seen = await app.text(reference), file = /^!\[List\.txt\].*$/m.exec(seen)![0], same = app.written();
      expect((await app.call("edit", { reference, markdown: seen })).failed).toBe(false);
      expect(app.written()).toBe(same);
      const now = open(app.raw(id)).markdown;
      app.store(id, (await save(app.raw(id), now, now.replace("Hotel by the river", "Hotel by the river\nCall Anna").replace("- [ ] Passport", "- [x] Passport"), OTHER)).bytes);
      expect((await app.call("edit", { reference, markdown: seen.replace("river", "park") })).failed).toBe(false);
      const got = lines(await app.text(reference));
      for (const line of ["Hotel by the park", "Call Anna", "- [x] Passport", file]) expect([line, got.filter((l) => l === line).length]).toEqual([line, 1]);
    } finally { site.mockRestore(); }
  });

  test("a rewrite that removes lines names them in the reply (27.2)", async () => {
    const app = fresh(), reference = await app.make("# Trip\nTrain at nine\nLunch in Asakusa\nCall the bank");
    await app.text(reference);
    const done = await app.call("edit", { reference, markdown: "# Trip\nTrain at nine" });
    expect(await app.text(reference)).toBe("# Trip\nTrain at nine");
    for (const line of ["Lunch in Asakusa", "Call the bank"]) expect(done.text).toContain(line);
  });

  test("a whole rewrite from a read made before another chat's change keeps that change and names it apart (30.3)", async () => {
    const plan = "# Japan\n| Day | Plan |\n| - | - |\n| 7 | Osaka castle |\n| 8 | Kyoto temples |\n| 9 | Nara deer |\nHotel in Namba\nTrain passes", app = fresh(), reference = await app.make(plan);
    const seen = await app.text(reference);
    // Another chat adds to day 8, then this one rewrites the note whole from its older read.
    expect((await app.call("edit", { reference, edits: [{ old: "| 8 | Kyoto temples |", new: "| 8 | Kyoto temples, aquarium |" }] })).failed).toBe(false);
    const done = await app.call("edit", { reference, markdown: seen.replace("Hotel in Namba", "Hotel in Umeda").replace("Train passes\n", "").replace(/\nTrain passes$/, "") });
    const got = lines(await app.text(reference));
    expect([done.failed, got.includes("| 8 | Kyoto temples, aquarium |"), got.includes("Hotel in Umeda"), got.includes("Train passes")]).toEqual([false, true, true, false]);
    expect(done.text).toMatch(/Changed since that read, and kept:[^]*aquarium/);
    expect(done.text).not.toMatch(/Taken out:[^]*aquarium/);
  });

  test("a whole rewrite that takes out a photo added in an earlier message takes it out, with no word of anyone changing it (30.3)", async () => {
    const app = fresh(), reference = await app.make("# Kanazawa\nKenroku-en\nOmicho Market");
    await app.text(reference);
    expect((await app.call("edit", { reference, edits: [{ old: "Kenroku-en", new: "Kenroku-en\nKanazawa Castle at dusk" }] })).failed).toBe(false);
    // Next message: the AI reads the note again and rewrites it without the line its own chat added.
    later += 15 * 60_000;
    const seen = await app.text(reference), done = await app.call("edit", { reference, markdown: seen.replace("Kanazawa Castle at dusk\n", "").replace("Omicho Market", "Omicho Market at 9") });
    expect([done.failed, await app.text(reference), done.text]).toEqual([false, "# Kanazawa\nKenroku-en\nOmicho Market at 9", expect.not.stringMatching(/Changed since that read/)]);
  });

  test("a sorted checklist moves its ticks and sub-items with their items (28.2)", async () => {
    const list = "- [ ] Pears\n  - [x] two ripe\n- [x] Apples\n- [ ] Milk\n  - [ ] oat", sorted = "- [x] Apples\n- [ ] Milk\n  - [ ] oat\n- [ ] Pears\n  - [x] two ripe", app = fresh(), reference = await app.make(`# Shop\n${list}`);
    expect((await app.call("edit", { reference, edits: [{ old: list, new: sorted }] })).failed).toBe(false);
    expect(await app.text(reference)).toBe(`# Shop\n${sorted}`);
    expect(open(app.raw(reference.slice(5))).format.slice(1).filter((p: any) => p.text).map((p: any) => [p.text, p.indent, !!p.done])).toEqual([["Apples", 0, true], ["Milk", 0, false], ["oat", 1, false], ["Pears", 0, false], ["two ripe", 1, true]]);
  });

  const row = "| Milk | 2 | shop |", cart = `# List\n| Item | Count | Where |\n| - | - | - |\n${row}`;
  const both = async (first: string, second: string) => {
    const app = fresh(), reference = await app.make(cart);
    await app.text(reference);
    const replies = await Promise.all([first, second].map((to) => app.call("edit", { reference, edits: [{ old: row, new: to }] })));
    return { replies, rows: shownRows(await app.text(reference)) };
  };
  test("two chats change two cells of one table row at once: the first lands, the other is named (30.1)", async () => {
    const { replies, rows } = await both("| Milk | 3 | shop |", "| Milk | 2 | market |");
    expect([replies.map((r) => r.failed), rows.slice(1)]).toEqual([[false, false], [["Milk", "3", "shop"]]]);
    expect(replies[1]!.text).toMatch(/not written:\n.*market/);
  });
  test("two chats change one cell at once: one lands, and the reply shows both texts (30.1)", async () => {
    const { replies, rows } = await both("| Milk | 3 | shop |", "| Milk | 4 | shop |");
    expect(rows.length).toBe(2);
    expect(["3", "4"]).toContain(rows[1]![1]!);
    expect(replies.some((r) => /\| Milk \| 3 \|/.test(r.text) && /\| Milk \| 4 \|/.test(r.text))).toBe(true);
  });

  test("one chat rewrites a long part while another ticks an item and adds a line in it: both are there, or named and undo brings them back (30.2)", async () => {
    const app = fresh(), reference = await app.make("# Trip\n## Pack\n- [ ] Passport\nSocks and shirts\nA warm coat\n## Food\nRamen"), seen = await app.text(reference);
    const other = await app.call("edit", { reference, edits: [{ old: "- [ ] Passport", new: "- [x] Passport\nCharger" }] });
    expect(other.failed).toBe(false);
    const done = await app.call("edit", { reference, markdown: seen.replace("Socks and shirts\nA warm coat", "Three shirts, socks\nOne coat, warm") });
    const got = await app.text(reference);
    expect(done.failed).toBe(false);
    for (const l of ["Three shirts, socks", "One coat, warm"]) expect(lines(got)).toContain(l);
    if (["- [x] Passport", "Charger"].every((l) => lines(got).includes(l))) return;
    for (const l of ["Passport", "Charger"]) expect(done.text).toContain(l);
    expect((await app.call("edit", { reference, restore: times(done.text)[1] })).failed).toBe(false);
    for (const l of ["- [x] Passport", "Charger"]) expect(lines(await app.text(reference))).toContain(l);
  });

  test("undo brings a removed drawing and file back (31.3)", async () => {
    const site = served({ "https://peaam.com/list.txt": { name: "List.txt" } });
    try {
      const app = fresh(), reference = await app.make('# Map\n<svg viewBox="0 0 768 300" ink="pen">\n<circle id="sun" cx="600" cy="90" r="40" fill="none" stroke="#222222"/>\n</svg>\n![List.txt](https://peaam.com/list.txt)');
      const was = await app.text(reference, { svg: true }), gone = await app.call("edit", { reference, markdown: "# Map\nNothing" });
      expect([gone.failed, was.includes('cx="600"'), await app.text(reference)]).toEqual([false, true, "# Map\nNothing"]);
      expect((await app.call("edit", { reference, restore: times(gone.text)[1] })).failed).toBe(false);
      expect(await app.text(reference, { svg: true })).toBe(was);
    } finally { site.mockRestore(); }
  });

  test("undo names the line the user added and the item the user ticked, and redo brings them back (31.7)", async () => {
    const app = fresh(), reference = await app.make("# Trip\n- [ ] Passport"), id = reference.slice(5);
    const made = await app.call("edit", { reference, edits: [{ new: "Hotel booked" }] });
    app.store(id, (await save(app.raw(id), open(app.raw(id)).markdown, `${open(app.raw(id)).markdown.trimEnd().replace("[ ]", "[x]")}\nCall Anna`, OTHER)).bytes);
    const mine = await app.text(reference), undone = await app.call("edit", { reference, restore: times(made.text)[1] });
    expect(await app.text(reference)).toBe("# Trip\n- [ ] Passport");
    for (const part of ["Call Anna", "- [x] Passport"]) expect(undone.text).toContain(part);
    // The user's own lines are named apart from the AI's, so the AI tells the user they left.
    const theirs = /Typed by the user[^\n]*\n((?:.+\n?)*?)(?=Taken out:|$)/.exec(undone.text)?.[1] ?? "";
    expect([theirs.includes("Call Anna"), theirs.includes("Hotel booked"), undone.text.includes("Hotel booked")]).toEqual([true, false, true]);
    expect((await app.call("edit", { reference, restore: times(undone.text)[1] })).failed).toBe(false);
    expect(await app.text(reference)).toBe(mine);
  });

  test("a change to many notes reaches Apple a few notes per request, so a Mac with one of them open stays open (52.5)", async () => {
    const app = fresh(), references = await Promise.all(Array.from({ length: 12 }, (_, i) => app.make(`# Note ${i}\nx`)));
    let open!: () => void;
    app.gate.saving = new Promise<void>((resolve) => (open = resolve));
    app.gate.notes.length = 0;
    const edited = app.call("edit", { references, edits: [{ old: "x", new: "y" }] });
    const moved = app.call("move", { references, folder: "Ideas/Later" });
    await Bun.sleep(50);
    open();
    expect([(await edited).failed, (await moved).failed, Math.max(...app.gate.notes)]).toEqual([false, false, 5]);
  });

  test("one edit of many notes says once what its times are for (27.4)", async () => {
    const app = fresh(), references = await Promise.all(["# One\nx", "# Two\nx", "# Three\nx"].map(app.make));
    const done = await app.call("edit", { references, edits: [{ old: "x", new: "y" }] });
    expect([done.failed, done.text.match(/This version/g)?.length, done.text.match(/for your calls/g)?.length]).toEqual([false, 3, 1]);
  });

  test("one read lists the notes of several folders, beside a note (9.6)", async () => {
    const app = fresh(), trip = await app.make("# Trip\nHotel");
    for (const [folder, title] of [["Ideas/Garden", "Roses"], ["Ideas/Books", "Dune"]]) expect((await app.call("create", { folder, markdown: `# ${title}\nText` })).failed).toBe(false);
    const got = await app.call("read", { references: ["Ideas/Garden", "Ideas/Books", trip] });
    expect([got.failed, ...["Roses", "Dune", "Hotel"].map((w) => got.text.includes(w))]).toEqual([false, true, true, true]);
  });

  test("a folder lists its notes without repeating its own path on each, and names a subfolder's (8.6)", async () => {
    const app = fresh();
    for (const [folder, title] of [["Ideas/Garden", "Roses"], ["Ideas/Garden", "Tulips"], ["Ideas/Garden/Seeds", "Peas"]]) expect((await app.call("create", { folder, markdown: `# ${title}\nText` })).failed).toBe(false);
    const got = (await app.call("read", { reference: "Ideas/Garden" })).text, rows = got.split("\n").filter((l) => l.startsWith("- "));
    expect([rows.length, rows.filter((l) => / · [^·]*Garden · /.test(l)).length, rows.filter((l) => l.includes("Garden/Seeds")).length]).toEqual([3, 0, 1]);
  });

  test("a file of a note the AI deleted comes into another note by its id (31.3)", async () => {
    const site = served({ "https://peaam.com/list.txt": { name: "List.txt" } });
    try {
      const app = fresh(), trains = await app.make("# Trains\n![List.txt](https://peaam.com/list.txt)"), file = /attachment:([0-9A-F-]{36})/.exec(await app.text(trains))![1], plan = await app.make("# Plan\nDay one");
      expect((await app.call("delete", { reference: trains })).failed).toBe(false);
      const done = await app.call("edit", { reference: plan, edits: [{ new: `![List.txt](attachment:${file})` }] });
      expect([done.failed, (await app.text(plan)).split("\n").length]).toEqual([false, 3]);
    } finally { site.mockRestore(); }
  });

  test("a line the user took out while the AI worked stays out of a new note made from the AI's read, and the reply names it (29.4)", async () => {
    const app = fresh(), reference = await app.make("# Trip\n## Pack\n- [ ] Coin purse\n- [x] Socks\nRoute"), id = reference.slice(5), was = await app.text(reference);
    app.store(id, (await save(app.raw(id), open(app.raw(id)).markdown, open(app.raw(id)).markdown.replace("- [ ] Coin purse\n", "").replace("- [x] Socks", "- [ ] Socks"), OTHER)).bytes);
    const made = await app.call("create", { folder: "Ideas", markdown: was.replace("# Trip\n## Pack", "# Packing").replace("\nRoute", "") });
    expect([made.failed, await app.text(`note:${/Note "Packing" \(note:([0-9A-F-]{36})\)/.exec(made.text)![1]}`)]).toEqual([false, "# Packing\n- [x] Socks"]);
    expect(made.text).toMatch(/took them out[^\n]*\n- \[ \] Coin purse/);
  });

  test("a new note keeps its title, though a link in a note the AI read had its words until the linked note was renamed (29.4)", async () => {
    const app = fresh(), kyoto = await app.make("# Kyoto\nTemples"), wiki = await app.make(`# Wiki\n- [[Kyoto|${kyoto}]]\n- Fushimi Inari at dawn`);
    await app.text(wiki);
    expect((await app.call("move", { reference: kyoto, name: "Kanazawa and Kyoto" })).failed).toBe(false);
    const made = await app.call("create", { folder: "Ideas", markdown: `# Kyoto\n[[Kanazawa and Kyoto|${kyoto}]]\nFushimi Inari at dawn` });
    const id = /Note "([^"]*)" \(note:([0-9A-F-]{36})\)/.exec(made.text)!;
    expect([made.failed, made.text, id[1], await app.text(`note:${id[2]}`)]).toEqual([false, expect.not.stringMatching(/Left out/), "Kyoto", `# Kyoto\n[[Kanazawa and Kyoto|${kyoto}]]\nFushimi Inari at dawn`]);
  });

  test("the change after 40 in a row is as fast as the first ones, and nothing came back or went missing (31.10)", async () => {
    const app = fresh(), reference = await app.make("# Log\nLine 0"), took: number[] = [];
    let previous = "Line 0";
    for (let i = 1; i <= 41; i++) {
      const began = performance.now();
      // Each change adds a line and rewrites the one before.
      const done = await app.call("edit", { reference, edits: [{ old: previous, new: `Kept ${i - 1}\nLine ${i}` }] });
      took.push(performance.now() - began);
      expect(done.failed).toBe(false);
      previous = `Line ${i}`;
    }
    expect(await app.text(reference)).toBe(["# Log", ...Array.from({ length: 41 }, (_, i) => `Kept ${i}`), "Line 41"].join("\n"));
    const middle = (list: number[]) => [...list].sort((a, b) => a - b)[2]!;
    expect(middle(took.slice(-5))).toBeLessThan(Math.max(100, 5 * middle(took.slice(0, 5))));
  }, 30_000);

  test("the same change asked again after an undo is made again (31.11)", async () => {
    const app = fresh(), reference = await app.make("# Trip\nHotel"), edit = { reference, edits: [{ new: "Call Ann" }] };
    const made = await app.call("edit", edit);
    expect((await app.call("edit", { reference, restore: times(made.text)[1] })).failed).toBe(false);
    expect(await app.text(reference)).toBe("# Trip\nHotel");
    expect((await app.call("edit", edit)).failed).toBe(false);
    expect(await app.text(reference)).toBe("# Trip\nHotel\nCall Ann");
  });

  test("a day after many edits, the last version of each hour and the oldest stay (32.5)", async () => {
    const hour = 3_600_000, app = fresh();
    // Start a minute into an hour, so each group of edits falls inside one.
    later += hour - (Date.now() % hour) + 60_000;
    const reference = await app.make("# Log\nstart"), after: string[] = [];
    let previous = "start";
    for (const group of ["a", "b"]) {
      for (let i = 1; i <= 3; i++) {
        later += 60_000;
        expect((await app.call("edit", { reference, edits: [{ old: previous, new: `${group}${i}` }] })).failed).toBe(false);
        after.push((previous = `${group}${i}`));
      }
      later += hour - 3 * 60_000;
    }
    later += 26 * hour;
    expect((await app.call("edit", { reference, edits: [{ old: previous, new: "now" }] })).failed).toBe(false);
    const history = (await app.call("read", { reference, history: true })).text, kept: string[] = [];
    for (const at of history.match(/^\d{4}-\d\d-\d\dT[\d:]{8}Z/gm) ?? []) kept.push(lines(await app.text(reference, { history: at })).at(-1)!);
    expect([...new Set(kept)].sort()).toEqual(["a3", "b3", "now", "start"]);
  });

  test("a read right after a write Apple has not saved yet shows the change (26.12)", async () => {
    const app = fresh(), reference = await app.make("# Trip\nHotel");
    await app.text(reference);
    let saved = () => {};
    app.gate.saving = new Promise<void>((done) => (saved = done));
    const edit = await app.call("edit", { reference, edits: [{ old: "Hotel", new: "Hostel" }] });
    expect([edit.failed, unpack(app.raw(reference.slice(5))).text.includes("Hostel")]).toEqual([false, false]);
    setTimeout(saved, 100);
    expect(await app.text(reference)).toBe("# Trip\nHostel");
  });

  test("a sum a device writes in its own number format is not reported as the user's change; a new value is (22.7)", async () => {
    const app = fresh(), reference = await app.make("# Norway\n**subtotal = 48400 NOK**\nBuffer = 2000"), id = reference.slice(5);
    const now = open(app.raw(id)).markdown;
    app.store(id, (await save(app.raw(id), now, now.replace("48400", "48.400,00").replace("2000", "2.000,00"), OTHER)).bytes);
    expect((await app.call("read", { reference })).text).not.toMatch(/user changed/i);
    const then = open(app.raw(id)).markdown;
    app.store(id, (await save(app.raw(id), then, then.replace("48.400,00", "50.000,00"), OTHER)).bytes);
    expect((await app.call("read", { reference })).text).toMatch(/user changed[^]*50\.000,00/i);
  });

  test("what the user changed after the AI's write is listed until a read has shown it whole, and only what changes after that comes again (22.7)", async () => {
    const app = fresh(), reference = await app.make("# Ideas\n- Paint the hallway"), id = reference.slice(5);
    const now = open(app.raw(id)).markdown;
    app.store(id, (await save(app.raw(id), now, `${now}\n- A podcast`, OTHER)).bytes);
    expect((await app.call("read", { reference })).text).toMatch(/user changed[^]*A podcast/i);
    expect((await app.call("read", { reference })).text).not.toMatch(/user changed/i);
    const then = open(app.raw(id)).markdown;
    app.store(id, (await save(app.raw(id), then, `${then}\n- Bake bread`, OTHER)).bytes);
    expect((await app.call("read", { reference })).text).toMatch(/user changed[^]*Bake bread/i);
  });

  test("a note whose first line the user emptied reads with the title a device gives it, its first line with text (14.2)", async () => {
    const app = fresh(), reference = await app.make("# Flights\nRow 12"), id = reference.slice(5);
    const now = open(app.raw(id)).markdown;
    app.store(id, (await save(app.raw(id), now, now.replace("# Flights", "\nAsk for window seatsFlights"), OTHER)).bytes);
    expect((await app.call("read", { reference })).text).toMatch(/^title: Ask for window seatsFlights$/m);
    expect((await app.call("edit", { reference, edits: [{ old: "Row 12", new: "Row 14" }] })).failed).toBe(false);
    expect(Buffer.from(app.record(id).fields.TitleEncrypted.value, "base64").toString()).toBe("Ask for window seatsFlights");
  });

  test("two notes with one title made seconds apart in two calls are two notes, each with its own text and history (25.3)", async () => {
    const app = fresh();
    let saved = () => {};
    app.gate.saving = new Promise<void>((done) => (saved = done));
    const both = await app.call("create", { folder: "Ideas", notes: ["Ideas\n- A podcast", "Shopping\n- Bread"] });
    const other = await app.call("create", { folder: "Ideas", markdown: "Ideas\n- Paint the hallway" });
    saved();
    const [first, second] = [both.text, other.text].map((t) => `note:${/Note "Ideas" \(note:([0-9A-F-]{36})\)/.exec(t)![1]}`);
    expect(first).not.toBe(second);
    expect([await app.text(first!), await app.text(second!)]).toEqual(["# Ideas\n- A podcast", "# Ideas\n- Paint the hallway"]);
    expect((await app.call("read", { reference: first })).text).not.toMatch(/user changed/i);
  });

  test("a note over 10 MB stays untouched and the reply names it (26.9)", async () => {
    const app = fresh(), id = app.device(`Huge\n${"word ".repeat(2_200_000)}`), reference = `note:${id}`, before = app.written();
    const got = await app.call("edit", { reference, edits: [{ new: "Added" }] });
    expect([got.failed, app.written()]).toEqual([true, before]);
    expect(got.text).toMatch(/Apple Notes/);
  }, 30_000);

  test("when one half of a move fits nowhere, neither lands and the reply names it (26.10)", async () => {
    const app = fresh(), reference = await app.make("# Trip\nMuseum\nDay 2\nHotel"), before = app.written();
    const done = await app.call("edit", { reference, edits: [{ old: "Museum\n", new: "" }, { old: "Day 3", new: "Day 3\nMuseum" }] });
    expect([done.text.includes("Day 3"), app.written(), await app.text(reference)]).toEqual([true, before, "# Trip\nMuseum\nDay 2\nHotel"]);
  });

  test("when one of several plain edits fits nowhere, the rest land and the reply names that one (26.13)", async () => {
    const app = fresh(), reference = await app.make("# Trip\nTrain\nLunch\nHotel");
    const done = await app.call("edit", { reference, edits: [{ old: "Train", new: "Bus" }, { old: "Dinner", new: "Supper" }, { old: "Hotel", new: "Hostel" }] });
    expect([done.failed, done.text.includes("Dinner"), await app.text(reference)]).toEqual([false, true, "# Trip\nBus\nLunch\nHostel"]);
  });

  test("a whole rewrite from one section is refused with what to read, and nothing is lost (27.7)", async () => {
    const app = fresh(), id = app.device("Trip\nMonday\nMuseum"), reference = `note:${id}`;
    app.store(id, await write("# Trip\n## Monday\nMuseum\n## Tuesday\nHarbor"));
    expect((await app.call("read", { reference, section: "Monday" })).text).not.toContain("Harbor");
    const before = app.written(), refused = await app.call("edit", { reference, markdown: "# Trip\n## Monday\nPark" });
    expect([refused.failed, /read/i.test(refused.text), app.written()]).toEqual([true, true, before]);
    expect(await app.text(reference)).toBe("# Trip\n## Monday\nMuseum\n## Tuesday\nHarbor");
    expect((await app.call("edit", { reference, markdown: "# Trip\n## Monday\nPark" })).failed).toBe(false);
  });

  test("each loose form of an input is accepted: one item or a list, a title or a path (50.4)", async () => {
    const app = fresh();
    app.folder("Work", "Work");
    grants.replace(app.id, ["Ideas", "Work"].map((folder_id) => ({ folder_id, include_children: true })));
    const reference = await app.make("# Trip\nHotel\nHotel");
    expect((await app.call("create", { folder: "Work", markdown: "# Budget\nCoins" })).failed).toBe(false);
    for (const args of [{ references: reference }, { references: [reference] }, { reference: "Trip" }]) {
      const got = await app.call("read", args);
      expect([args, got.failed, got.text.includes("# Trip\nHotel\nHotel"), got.text.includes("Coins")]).toEqual([args, false, true, false]);
    }
    for (const folder of ["folder:Ideas", "Ideas"]) {
      const got = await app.call("search", { folder });
      expect([folder, got.failed, got.text.includes("Trip"), got.text.includes("Budget")]).toEqual([folder, false, true, false]);
    }
    expect((await app.call("edit", { reference: "Trip", edits: { old: "Hotel", new: "Hostel", all: "true" } })).failed).toBe(false);
    expect(await app.text(reference)).toBe("# Trip\nHostel\nHostel");
    expect((await app.call("edit", { references: [reference], edits: [{ new: "One" }] })).failed).toBe(false);
    expect(await app.text(reference)).toBe("# Trip\nHostel\nHostel\nOne");
  });
});

describe("organizing", () => {
  const folderOf = (app: ReturnType<typeof fresh>, reference: string) => app.record(reference.slice(5)).fields.Folder.value.recordName as string;
  const named = (app: ReturnType<typeof fresh>, id: string) => Buffer.from(app.record(id).fields.TitleEncrypted.value, "base64").toString();
  const inside = (app: ReturnType<typeof fresh>, id: string) => app.record(id).fields.ParentFolder?.value?.recordName as string | undefined;
  const noteIn = async (app: ReturnType<typeof fresh>, folder: string, title: string) => `note:${idOf((await app.call("create", { folder, markdown: `# ${title}\ntext of ${title}` })).text)}`;

  test("a folder deleted just after a folder moved out of it stays deleted when a device saves it back empty; one saved back holding a note stays (43.7)", async () => {
    const app = fresh(), sketch = await noteIn(app, "Ideas/Archive/Sketches", "Pen"), sketches = folderOf(app, sketch), archive = inside(app, sketches)!;
    const old = await noteIn(app, "Ideas/Old", "Draft"), oldFolder = folderOf(app, old);
    expect((await app.call("move", { reference: `folder:${sketches}`, folder: "Ideas" })).failed).toBe(false);
    expect((await app.call("delete", { references: [`folder:${archive}`, `folder:${oldFolder}`] })).failed).toBe(false);
    while (!app.record(archive).deleted || !app.record(oldFolder).deleted) await Bun.sleep(1);
    // A device that still had both saves them back, and one of them with the note it held.
    later += 5_000;
    app.folder(archive, "Archive", "Ideas");
    app.folder(oldFolder, "Old", "Ideas");
    app.change(old.slice(5), { Folder: { value: { recordName: oldFolder, zoneID: { zoneName: "Notes" } } } });
    later += 5_000;
    await app.call("search", {});
    const listed = (await app.call("search", {})).text;
    expect([app.record(archive).deleted, /Archive/.test(listed), /Old/.test(listed), /Sketches/.test(listed)]).toEqual([true, false, true, true]);
  });

  test("a folder is made, renamed and moved, and its notes stay inside (43.1)", async () => {
    const app = fresh(), reference = await noteIn(app, "Ideas/Trips", "Oslo"), trips = folderOf(app, reference);
    expect((await app.call("create", { folder: "Ideas/Archive" })).failed).toBe(false);
    expect((await app.call("move", { reference: "Ideas/Trips", name: "Travel" })).failed).toBe(false);
    expect((await app.call("move", { reference: "Ideas/Travel", folder: "Ideas/Archive" })).failed).toBe(false);
    expect([named(app, trips), named(app, inside(app, trips)!), folderOf(app, reference)]).toEqual(["Travel", "Archive", trips]);
    expect((await app.call("search", { folder: "Ideas/Archive/Travel" })).text).toContain("Oslo");
  });

  test("a sixth level of folders is refused with a shorter way, whether made or moved there (43.2)", async () => {
    const app = fresh();
    expect((await app.call("create", { folder: "Ideas/a/b/c/d" })).failed).toBe(false);
    expect((await app.call("create", { folder: "Ideas/x/y" })).failed).toBe(false);
    const before = app.written();
    for (const [tool, args] of [["create", { folder: "Ideas/a/b/c/d/e" }], ["create", { folder: "Ideas/a/b/c/d/e", markdown: "Deep" }], ["move", { reference: "Ideas/x", folder: "Ideas/a/b/c/d" }]] as const) {
      const got = await app.call(tool, args);
      expect([tool, got.failed, /5/.test(got.text), app.written()]).toEqual([tool, true, true, before]);
    }
  });

  test("deleting a folder with a private one inside leaves the private one and its note where they are (43.4)", async () => {
    const app = fresh();
    app.folder("Trips", "Trips", "Ideas");
    app.folder("Secret", "Secret", "Trips");
    const hidden = app.device("Passport number\n123");
    app.change(hidden, { Folder: { value: { recordName: "Secret", zoneID: { zoneName: "Notes" } } } });
    grants.replace(app.id, [{ folder_id: "Ideas", include_children: false }, { folder_id: "Trips", include_children: false }]);
    await app.call("search", {});
    const before = app.written(), got = await app.call("delete", { reference: "folder:Trips" });
    expect([got.failed, /not shared/i.test(got.text), /Passport|Secret/.test(got.text), app.written()]).toEqual([true, true, false, before]);
    expect([inside(app, "Secret"), inside(app, "Trips")]).toEqual(["Trips", "Ideas"]);
  });

  test("two folders swap names while one moves into the other, and each note stays in its own folder (43.10)", async () => {
    const app = fresh(), red = await noteIn(app, "Ideas/Red", "Apple"), blue = await noteIn(app, "Ideas/Blue", "Sky"), [a, b] = [folderOf(app, red), folderOf(app, blue)];
    for (const args of [{ reference: `folder:${a}`, folder: `folder:${b}` }, { reference: `folder:${a}`, name: "Blue" }, { reference: `folder:${b}`, name: "Red" }]) expect((await app.call("move", args)).failed).toBe(false);
    expect([named(app, a), named(app, b), inside(app, a), inside(app, b), folderOf(app, red), folderOf(app, blue)]).toEqual(["Blue", "Red", b, "Ideas", a, b]);
    expect((await app.call("search", { folder: "Ideas/Red/Blue" })).text).toContain("Apple");
  });

  test("Quick Notes and Recently Deleted can't be renamed, moved or deleted, and nothing changes (43.14)", async () => {
    const app = fresh(), fixed = [["SystemPaper-CloudKit", "Quick Notes"], ["TrashFolder-CloudKit", "Recently Deleted"]] as const;
    // Both folders stand in the account before its first call, and are ticked.
    for (const [id, title] of fixed) { app.folder(id, title); noteIndex.upsertFolder(app.id, { id, title, parentId: null }); }
    grants.replace(app.id, ["Ideas", ...fixed.map(([id]) => id)].map((folder_id) => ({ folder_id, include_children: true })));
    await app.make("# Trip\nHotel");
    for (const [id, title] of fixed) {
      const before = app.written();
      for (const [tool, args] of [["move", { reference: `folder:${id}`, name: "Mine" }], ["move", { reference: `folder:${id}`, folder: "Ideas" }], ["delete", { reference: `folder:${id}` }]] as const) {
        const got = await app.call(tool, args);
        expect([title, tool, got.failed, app.written()]).toEqual([title, tool, true, before]);
      }
    }
  });

  test("a note the user deleted can't be brought back by the AI, and it says where to do it (46.2)", async () => {
    const app = fresh(), reference = await app.make("# Old\nText"), id = reference.slice(5);
    app.folder("TrashFolder-CloudKit", "Recently Deleted");
    app.change(id, inTrash);
    const before = app.written(), got = await app.call("move", { reference, folder: "Ideas" });
    expect([got.failed, /Recently Deleted|in Notes|Apple Notes|device/i.test(got.text), app.written()]).toEqual([true, true, before]);
  });

  test("a link to a deleted note: the reply says the note is gone, and no note is made (46.3)", async () => {
    const app = fresh(), target = await app.make("# Oslo\nFjord"), reference = await app.make("# Plan\n[[Oslo]]");
    expect((await app.call("delete", { reference: target })).failed).toBe(false);
    const linked = /note:[0-9A-F-]{36}/.exec(await app.text(reference))?.[0] ?? target;
    const before = app.written(), got = await app.call("read", { reference: linked });
    expect([got.failed, /deleted/i.test(got.text), got.text.includes("Fjord"), app.written()]).toEqual([true, true, false, before]);
  });

  test("deleting a note or folder already deleted removes nothing for good, and the reply says so (46.4)", async () => {
    const app = fresh(), reference = await noteIn(app, "Ideas/Old", "Oslo"), folder = folderOf(app, reference);
    app.folder("TrashFolder-CloudKit", "Recently Deleted");
    expect((await app.call("delete", { reference })).failed).toBe(false);
    await app.call("search", {});
    const before = app.written(), again = await app.call("delete", { reference });
    expect([/already|nothing (was )?(removed|changed)/i.test(again.text), app.written()]).toEqual([true, before]);
    expect((await app.call("delete", { reference: `folder:${folder}` })).failed).toBe(false);
    await app.call("search", {});
    const gone = app.written(), twice = await app.call("delete", { reference: `folder:${folder}` });
    expect([twice.text.length > 0, app.written(), folderOf(app, reference)]).toEqual([true, gone, "TrashFolder-CloudKit"]);
    expect(twice.text).toMatch(/Recently Deleted|already|not found|No shared/i);
  });

  test("when some of many fail, the rest are done and the reply names the failed one (47.2)", async () => {
    const app = fresh(), one = await app.make("# One\nx"), two = await app.make("# Two\ny");
    expect((await app.call("create", { folder: "Ideas/Done" })).failed).toBe(false);
    const moved = await app.call("move", { references: [one, "Nonexistent", two], folder: "Ideas/Done" });
    expect([moved.text.includes("Nonexistent"), folderOf(app, one), folderOf(app, two) === folderOf(app, one)]).toEqual([true, expect.not.stringMatching(/^Ideas$/), true]);
    const gone = await app.call("delete", { references: [one, "Nonexistent", two] });
    expect([gone.text.includes("Nonexistent"), folderOf(app, one), folderOf(app, two)]).toEqual([true, "TrashFolder-CloudKit", "TrashFolder-CloudKit"]);
  });

  test("the same call failing 5 times in a row pauses with how long to wait and to try another way, and another account goes on (47.5)", async () => {
    const app = fresh(), other = fresh(), args = { reference: "Nonexistent" };
    for (let i = 0; i < 5; i++) expect((await app.call("read", args)).failed).toBe(true);
    const paused = await app.call("read", args);
    expect(paused.failed).toBe(true);
    expect(paused.text).toMatch(/\b(5 minutes|300 seconds)\b/);
    expect(paused.text).toMatch(/different|another/i);
    expect((await other.call("search", {})).failed).toBe(false);
  });

  test("what one app writes, another reads at once (49.1)", async () => {
    const app = fresh();
    let saved = () => {};
    app.gate.saving = new Promise<void>((done) => (saved = done));
    const made = await app.call("create", { folder: "Ideas", markdown: "# Decision\nWe take the night train" });
    setTimeout(saved, 100);
    expect((await app.call("search", { query: "night train" })).text).toContain("We take the night train");
    expect(await app.text(`note:${idOf(made.text)}`)).toBe("# Decision\nWe take the night train");
  });
});

describe("retried writes", () => {
  test("a link to a note that another chat moved into a new folder while the edit ran opens (30.4)", async () => {
    const app = fresh(), week = await app.make("# Week 2\nHakone"), plan = await app.make("# Plan\nDay one");
    // The user typed in the plan, so the edit fetches it from Apple, which is slow to answer.
    app.store(plan.slice(5), app.raw(plan.slice(5)));
    const held = Promise.withResolvers<void>();
    app.gate.slow = { id: plan.slice(5), until: held.promise };
    const linking = app.call("edit", { reference: plan, edits: [{ new: `Next: [[Week 2|${week}]]` }] });
    await Bun.sleep(5);
    // Meanwhile the other chat moves the linked note into a folder made for it.
    expect((await app.call("move", { reference: week, folder: "Ideas/Japan" })).failed).toBe(false);
    held.resolve();
    const done = await linking;
    expect([done.failed, done.text, await app.text(plan)]).toEqual([false, expect.not.stringMatching(/plain text/), `# Plan\nDay one\nNext: [[Week 2|${week}]]`]);
  });

  test("a photo an edit attaches keeps the id its reply gave, when Apple refuses the first save and the edit goes again (30.4)", async () => {
    const site = served({ "https://peaam.com/glico.jpg": { name: "Glico sign.jpg", uti: "public.jpeg", bytes: await sharp({ create: { width: 20, height: 20, channels: 3, background: "red" } }).jpeg().toBuffer() } });
    try {
      const app = fresh(), reference = await app.make("# Osaka\nDotonbori");
      app.gate.refuse = 1;
      const done = await app.call("edit", { reference, edits: [{ new: "![Glico sign](https://peaam.com/glico.jpg)" }] }), given = /attachment:([0-9A-F-]{36})/.exec(done.text)?.[1];
      let text = "";
      for (let i = 0; i < 1000 && !text.includes("attachment:"); i++) { await Bun.sleep(1); text = await app.text(reference); }
      expect([done.failed, app.gate.refuse, /attachment:([0-9A-F-]{36})/.exec(text)?.[1]]).toEqual([false, 0, given]);
    } finally { site.mockRestore(); }
  });
});
