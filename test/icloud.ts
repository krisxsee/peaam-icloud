// Apple as a store in memory for its records, and notes written and read as Peaam writes them, for the notes tests.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, spyOn } from "bun:test";
import { classifyNoteText } from "../src/apple/codec/decodeNoteRecord";
import { reconcileNoteFormat } from "../src/apple/codec/formatReconcile";
import { applyTextEdit, buildInitialNoteDocument, encodeNoteDocument, parseNoteDocument, type NoteDocument } from "../src/apple/codec/noteDocument";
import { attachEmbedRun } from "../src/apple/codec/noteAttachments";
import { compressNoteDocument, decompressNoteDocument } from "../src/apple/codec/noteText";
import { draft, standing, type DraftContext } from "../src/core/draft";
import { fromMarkdown, normalize } from "../src/core/edit";
import { layoutNote, merge, type Line } from "../src/core/layout";
import { changedLines } from "../src/core/notes";
import { cardPicture } from "../src/core/preview";
import * as web from "../src/core/web";
import { handleMcp } from "../src/mcp";
import { accounts, grants } from "../src/store";
import { type Random } from "./random";

export const [PEAAM, OTHER] = [new Uint8Array(16).fill(3), new Uint8Array(16).fill(4)];
export const WORDS = "temple garden river market lantern вулиця храм сніданок 温泉 神社 marché Straße mañana 👨‍👩‍👧 🍜 🇺🇦 שלום مرحبا नमस्ते cafe\u0301 100% C++ a_b 5€ (soon) half/half".split(" ");
export const STYLES = ['<mark color="pink">#</mark>', '<mark color="mint">#</mark>', "**#**", "*#*", "~~#~~", "<u>#</u>", "==#==", '<mark color="purple">#</mark>', '<mark color="blue">#</mark>', "[#](https://peaam.com/?a=1)"];
export const words = (r: Random, n: number) => r.times(n, () => (r.n(5) ? r.pick(WORDS) : r.pick(STYLES).replace("#", r.pick(WORDS)))).join(" ");
export const line = (r: Random) => `${r.pick(["", "", "> ", "- ", "  - ", "+ ", "- [ ] ", "- [x] ", "### "])}Line ${r.n(1e9)} ${words(r, 1 + r.n(6))}`;
export const note = (r: Random, size: number) => ["# Trip", ...r.times(size, (i) => [`## Day ${i}`, ...r.times(r.n(6), () => line(r)), ...r.times(r.n(4), (n) => `${n + 1}. Step ${words(r, 2)}`), ...(r.n(3) ? [] : ["### Code", "```", `const day = ${i}; # not a title`, "", "```"]), ...(r.n(4) ? [] : ["", "Next"])]).flat()].join("\n");
// Every kind of line, list and block the requirements name, with a link to the note `to`.
export const everything = (r: Random, size: number, to: string) => {
  const text = () => `Line ${r.n(1e9)} ${words(r, 1 + r.n(4))}`, cell = () => words(r, 1 + r.n(2));
  return ["# Trip", ...r.times(size, (i) => [`## Day ${i}`, ...r.times(1 + r.n(5), () => r.pick(["", "> ", "- ", "  - ", "+ ", "- [ ] ", "- [x] ", "### ", "  "]) + text()), ...r.times(r.n(3), (n) => `${n + 1}. ${text()}`),
    ...r.pick([[], ["---"], ["```", `const day = ${i}; # not a title`, "", "```"], [`| ${cell()} | ${cell()} |`, "| - | - |", `| ${cell()} | ${cell()} |`], [`${text()} #trip [[Food|note:${to}]]`], [`price${i} = 40`, `12 + ${i} = ${12 + i}`, `**<u>Line ${r.n(1e9)}</u>**`]])]).flat()].join("\n");
};
// Marks that open nothing, close nothing or cross each other, as an AI or a page may send them.
export const MESS = ["**", "*", "_", "~~", "==", "`", "```", "<u>", "</u>", "<mark>", "</mark>", "[", "](", ")", "[[", "]]", "|", "| - |", "\\", "#", "# ", "- ", "> ", "1. ", "- [ ] ", "    ", "\t", "\n", "\n\n", "&amp;", "<", ">", "---", "![", "<svg", "\u200b", "\u00a0", "=", "$", "0.", "a", "word", "слово", "温泉", "🍜"];

export const context = (over: Partial<DraftContext> = {}): DraftContext => ({ paragraphs: [], slotsOf: () => [], cardsByUrl: new Map(), claimed: new Set(), link: async () => null, unlinked: new Set(), shared: new Set(), tagsReady: false, ...over });
export const drafted = async (markdown: string, old: readonly Line[] = [], ctx = context()) => standing(await draft(old, normalize(markdown, new Set(old.map((l) => l.text))).split("\n"), ctx));
export const textOf = (paragraphs: { text: string }[]) => paragraphs.map((p) => p.text).join("\n");
export const pack = (doc: NoteDocument) => compressNoteDocument(encodeNoteDocument(doc));
export const unpack = (bytes: Buffer) => parseNoteDocument(new Uint8Array(decompressNoteDocument(bytes)));
export const styled = (doc: NoteDocument, paragraphs: Awaited<ReturnType<typeof drafted>>, by: Uint8Array, lines?: ReturnType<typeof changedLines>) => { const done = reconcileNoteFormat(doc, paragraphs, by, lines?.fresh, lines?.touched); if (!done.ok) throw new Error(done.reason); return pack(doc); };
export function open(bytes: Buffer) {
  const read = classifyNoteText(bytes);
  if (read.status !== "ok" || !read.format) throw new Error("The note does not read.");
  return { markdown: read.markdownText, format: read.format };
}
// A note ends with an empty line, as devices keep it.
export const read = (bytes: Buffer) => open(bytes).markdown.trimEnd();
export const write = async (markdown: string, ctx = context()) => { const p = await drafted(fromMarkdown(markdown), [], ctx); return styled(buildInitialNoteDocument(textOf(p), PEAAM), p, PEAAM); };
/** The note after a writer who knew it as `base` made it `text`, joined with what others changed since, as an edit does it. */
export async function save(bytes: Buffer, base: string, text: string, by = PEAAM) {
  const { markdown, format } = open(bytes), { lines } = layoutNote(format, markdown, []), merged = merge(base.split("\n"), lines.map((l) => l.text), fromMarkdown(text, base).split("\n"), []);
  const p = await drafted(merged.markdown, lines, context({ paragraphs: format })), doc = unpack(bytes), was = doc.text;
  applyTextEdit(doc, textOf(p), { replicaId: by });
  return { bytes: styled(doc, p, by, changedLines({ old: was, new: doc.text }, p)), kept: merged.kept };
}
export const own = (text: string) => text.split("\n").filter((l) => l.includes("Line "));

// The service as an AI app calls it, over Apple as a store in memory: records, their changes and their files.
export const APPLE = "https://notes.apple.test", online = globalThis.fetch;
export type Stored = { recordName: string; recordType: string; fields: Record<string, any>; [more: string]: any };
export function icloud(name: string) {
  const zone = new Map<string, Stored & { seq: number }>(), files: Uint8Array[] = [];
  let seq = 0;
  // A reference comes back naming the zone it points into, its owner included.
  const put = (r: Stored) => { for (const f of Object.values(r.fields)) { if (f?.value?.receipt) f.type = "ASSETID"; if (f?.value?.zoneID) f.value = { ...f.value, zoneID: { ...f.value.zoneID, ownerRecordName: "_owner" } }; } const at = { timestamp: Date.now() }, now = { created: zone.get(r.recordName)?.created ?? at, ...r, modified: at, recordChangeTag: String(++seq), seq }; zone.set(r.recordName, now); return now; };
  // A save that names no parent leaves the one Apple has.
  const linked = (r: Stored) => { const parent = (r as { parent?: object }).parent ?? (zone.get(r.recordName) as { parent?: object } | undefined)?.parent; return parent ? { parent } : {}; };
  const asset = (bytes: Uint8Array) => { const n = files.push(bytes) - 1; return { receipt: `r${n}`, downloadURL: `${APPLE}/${name}/file/${n}`, size: bytes.length, fileChecksum: `c${n}` }; };
  // Apple's saves wait for this, to stand for a slow one.
  const gate = { saving: Promise.resolve() as Promise<unknown>, refuse: 0, slow: null as { id: string; until: Promise<unknown> } | null, notes: [] as number[], saves: [] as string[][] };
  apples.set(name, async (path, body) => {
    if (path.startsWith("file/")) return new Response(files[Number(path.slice(5))] as Uint8Array<ArrayBuffer>);
    if (path === "upload") return Response.json({ singleFile: asset(new Uint8Array(await new Response(body).arrayBuffer())) });
    const sent = JSON.parse(String(body)), op = /private\/([^?]+)/.exec(path)![1];
    if (op === "records/lookup" && gate.slow && sent.records.some((r: Stored) => r.recordName === gate.slow!.id)) await gate.slow.until;
    if (op === "records/lookup") return Response.json({ records: sent.records.map(({ recordName }: Stored) => zone.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) });
    if (op === "records/modify") await gate.saving;
    if (op === "records/modify") gate.notes.push(sent.operations.filter(({ record }: { record: Stored }) => record.recordType === "Note").length);
    // Apple turns down a link to a record the same save changes.
    if (op === "records/modify") {
      const all: any[] = sent.operations.map((o: { record: Stored }) => o.record), bad = all.find((r) => r.parent && all.some((o) => o.recordName === r.parent.recordName));
      if (bad) return Response.json({ records: all.map((r) => ({ recordName: r.recordName, serverErrorCode: r === bad ? "BAD_REQUEST" : "ATOMIC_ERROR", reason: "parent is part of the save" })) });
    }
    // Apple turns down a save when the note changed a moment before, as when another chat moves it.
    if (op === "records/modify" && gate.refuse > 0 && gate.refuse--) return Response.json({ records: sent.operations.map(({ record }: { record: Stored }) => ({ recordName: record.recordName, serverErrorCode: "CONFLICT", reason: "record changed" })) });
    // Apple turns down a batch where a record points to one that comes after it.
    if (op === "records/modify") {
      const all: Stored[] = sent.operations.map((o: { record: Stored }) => o.record), broken = all.find((r, i) => Object.values(r.fields ?? {}).some((f) => !zone.has(f?.value?.recordName) && all.findIndex((o) => o.recordName === f?.value?.recordName) > i));
      if (broken) return Response.json({ records: all.map((r) => ({ recordName: r.recordName, ...(r === broken ? { serverErrorCode: "VALIDATING_REFERENCE_ERROR", reason: "Record inserted with broken validating reference, rejecting update" } : { serverErrorCode: "ATOMIC_ERROR", reason: "One or more parts of an atomic batch failed" }) })) });
    }
    if (op === "records/modify") gate.saves.push(sent.operations.map(({ record }: { record: Stored }) => record.recordType));
    if (op === "records/modify") return Response.json({ records: sent.operations.map(({ operationType, record }: { operationType: string; record: Stored }) => operationType === "forceDelete" ? put({ recordName: record.recordName, deleted: true, fields: {} } as unknown as Stored) : put({ ...record, ...linked(record), fields: { ...zone.get(record.recordName)?.fields, ...record.fields } })) });
    if (op === "assets/upload") return Response.json({ tokens: sent.tokens.map((t: object) => ({ ...t, url: `${APPLE}/${name}/upload` })) });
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
  const change = (recordName: string, fields: Record<string, unknown>) => { ahead += 5_000; const r = zone.get(recordName)!; put({ ...r, fields: { ...r.fields, ...fields } }); };
  const store = (noteId: string, bytes: Buffer) => change(noteId, { TextDataEncrypted: { value: bytes.toString("base64") } });
  const text = async (reference: string, more = {}) => body((await call("read", { reference, attachments: false, ...more })).text);
  // One chat's read: the text, and the reference its reply gives, which the chat's whole rewrite carries.
  const reads = async (reference: string) => { const reply = (await call("read", { reference, attachments: false })).text; return { reference: /^reference: (\S+)$/m.exec(reply)![1]!, seen: body(reply) }; };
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
  return { id, call, device, make, raw, change, store, text, reads, embed, records, record, folder, gate, file, keep, used, written };
}
const apples = new Map<string, (path: string, body: any) => Promise<Response>>();
// How far the clock has moved past a device's change.
let ahead = 0;
export const later = (ms: number) => { ahead += ms; };
const clock = Date.now;
/** Each file using the store calls this once: Apple's addresses answer from memory, and `later` moves the clock on. */
export function useApple() {
  beforeAll(() => {
    Date.now = () => clock() + ahead;
    globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
      const [, name, path] = new RegExp(`^${APPLE}/([^/]+)/(.*)$`).exec(String(url)) ?? [];
      return name ? apples.get(name)!(path!, init?.body) : online(url, init);
    }, { preconnect: online.preconnect });
  });
  afterAll(() => { globalThis.fetch = online; Date.now = clock; ahead = 0; });
}
export const fresh = () => icloud(randomUUID().slice(0, 13));
// The note in a reply, without its header and what follows it.
export const body = (reply: string) => reply.slice(reply.indexOf("\n\n") + 2).trimEnd();
// An edit's own time and the one that undoes it.
export const times = (reply: string) => (reply.match(/\d{4}-\d\d-\d\dT[\d:]{8}Z/g) ?? []).slice(-2);
// The web: what each address serves. An address it doesn't know is dead.
export type Served = { name?: string; bytes?: Uint8Array; uti?: string; page?: { title: string; summary?: string; cover?: () => Promise<Awaited<ReturnType<typeof cardPicture>>> } };
export const served = (at: Record<string, Served>) => spyOn(web, "fetchAddress").mockImplementation(async (url, name, _photo, save) => {
  const it = at[url], file = { name: name ?? it?.name ?? "", uti: it?.uti ?? "public.plain-text", bytes: it?.bytes ?? new TextEncoder().encode("Pack the adapter") };
  if (!it) return { kind: "page", title: "", unreachable: "404 Not Found" };
  return it.page ? { kind: "page", ...it.page } : { kind: "file", name: file.name, uti: file.uti, saved: await save(file) };
});

// A table's rows as a reply shows them, each cell as its own text.
export const shownRows = (markdown: string) => markdown.split("\n").filter((l) => l.startsWith("|")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim())).filter((_, i) => i !== 1);
export const asTable = (grid: string[][]) => [grid[0]!, grid[0]!.map(() => "-"), ...grid.slice(1)].map((c) => `| ${c.join(" | ")} |`).join("\n");
