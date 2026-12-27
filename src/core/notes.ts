import { diff } from "../diff";
import { busyAnswer, CloudKitError, Unsure, type AppleClient, type ModifyResult, type RecordCreate } from "../apple/client";
import type { CloudKitRecord, RecordDelete, RecordUpdate } from "../apple/codec/cloudkit";
import { classifyNoteRecord, isLocked, classifyNoteText, isGone, type OkNoteDecodeResult } from "../apple/codec/decodeNoteRecord";
import { decodeTableMarkdown, encodeTableDocument, gridFromTableDocument, parseTableDocument, roundTrippedTable, showCellEmbeds, tableEmbedIds, type CellEmbed, type FormattedCell } from "../apple/codec/decodeTableRecord";
import { b64, buildFolderCreateFields, buildFolderMoveFields, buildFolderRenameFields, buildNoteCreateFields, buildNoteMoveFields, buildNoteUpdateFields, TRASH_FOLDER_RECORD_NAME } from "../apple/codec/encodeNoteRecord";
import { reconcileNoteFormat } from "../apple/codec/formatReconcile";
import { renderMarkdownTable } from "../apple/codec/markdownTable";
import { attachEmbedRun, decodeAttachmentFilename, OBJECT_REPLACEMENT_CHARACTER as FFFC, parseAssetField, placeholderOffsets, renderPlaceholders, type EmbedSlot } from "../apple/codec/noteAttachments";
import { applyTextEdit, buildInitialNoteDocument, computeSplices, encodeNoteDocument, noteDocumentRoundTrips, parseNoteDocument, putStyles, validateDocumentInvariants, type NoteDocument } from "../apple/codec/noteDocument";
import { formatsRoundTripEqual, PLAIN_STYLE, type FormatParagraph } from "../apple/codec/noteFormat";
import { codeScanner, HASHTAG_RE } from "../apple/codec/parseNoteMarkdown";
import { compressNoteDocument, decompressNoteDocument } from "../apple/codec/noteText";
import { applyTableEdit } from "../apple/codec/tableEdit";
import { buildTableDocument } from "../apple/codec/tableSeed";
import { decodeViewSize, encodeViewSize, userSpecificRecordName, type ViewSize } from "../apple/codec/attachmentViewSize";
import { defaultSizeOf, DIVIDER, DIVIDER_UTI, HASHTAG_UTI, kindOf, LINK_UTI, MATH_RESULT_UTI, mimeOf, PAPER_UTI, sizesOf, TABLE_UTI, URL_PREVIEW_UTI, utiOfName } from "../apple/codec/uti";
import { RETRY_MS } from "../config";
import { calls, grants, kept, noteIndex, replicaId } from "../store";
import { applyEdits, CARD_LINES, cardDisplay, drawingLine, EditRefused, Fault, fileDisplay, formatEmbedMarker, fromMarkdown, LIST_ITEM, normalize, ROW, SEPARATOR, svgId, toMarkdown, withDrawings, withSize, withSvgs, type Edit, type Unfit } from "./edit";
import { asLink, draft, standing, linkPin, linkTitle, type Draft, type DraftContext, type Use } from "./draft";
import { distance, INVISIBLE_RE, merge, readBy, readLayout, tableRuns, type Kept, type Layout } from "./layout";
import { DEFAULT_FOLDER, QUICK_NOTES, STILL_READING, UNPLACED, descendants, fixedFolder, isTrash, titleKey, titleOf, placement, stamp, embedText, folderPath, noteById, refreshFolders, refreshIndex, rememberFolder, sharedTitle, rememberMaps, rememberNote, rememberOwner, rememberPlacement, rememberTag, replicaMaps, syncIndex, type AccountIndex, type Embed, type NoteMeta, type ReplicaMaps, type Seen } from "./index";
import { allowedFolders, defaultFolder } from "./scope";
import { findFolder } from "./search";
import type { DrawJob, DrawReply, KeptDrawing } from "./drawing";
import { gate, Late } from "./worker";
import { away, type Block, download, downloads, draw, FAULT, type FileJob, FILES_URL, notLoaded, openFile, placedPicture } from "./files";
import { alert } from "../alert";
import { drawingPng } from "./preview";
import { dividerRecord, fileRecords, paperRecord, hashtagListRecord, hashtagRecord, linkRecord, linkTargetId, newId, resultRecord, resultShown, resultText, standardTag, tableRecord, uploadFile, urlPreviewRecord, type AttachmentSource, type LinkTarget, type Upload } from "./records";
import { fetchAddress, type Fetched } from "./web";

export class NotFound extends Error {}
/** The note or folder named is gone or outside the shared folders. */
export class Gone extends NotFound {}
export class Conflict extends Error {}
/** A change that landed in part: the message says what did, the cause why the rest did not. */
export class Partly extends Error { constructor(done: string, cause: unknown) { super(done, { cause }); } }

const PARALLEL_FETCHES = 12;
const DAY = 24 * 60 * 60 * 1000;

type AttachmentInfo = { id: string; name: string; type: string };
type ReadNote = {
  id: string; title: string; folderId: string; folder: string; modified: number; created: number; markdown: string;
  editable: boolean; reason?: string; attachments: AttachmentInfo[]; files: Map<string, CloudKitRecord>;
  /** Lines devices changed since this service's last write. */
  merged?: string;
  /** For a version: the files the note still has now. */
  still?: Set<string>;
};
/** A drawing just written, as a PNG. */
export type WriteResult = { id: string; changed: boolean; summary: string; title: string; /** The version this edit made, and the one before it. */ at?: number; before?: number; /** [[Titles]] that name no shared note and stay plain text. */ unlinked?: string[]; /** Each drawing this write made, as PNG. */ pictures?: Uint8Array[] };
/** Hears what a change will answer once it is checked and about to go to Apple. */
export type Tell = (r: WriteResult) => void;
type TellAll = (results: Map<string, WriteResult | Error>) => void;
/** A note made in the same call. A [[Title]] means it before any older note of that name, and waits as text until it has an id. */
type Peer = { title: string; id: string; fresh?: boolean };
/** The whole note as it should read, edits on it, a time to bring it back to, or a new title. */
type EditInput = { noteId: string; markdown?: string; edits?: Edit[]; /** The requests these edits come from, when several were joined. */ asks?: string[]; restore?: string; title?: string };
type CreateInput = { folderId: string; markdown: string; requestId: string; peers?: Peer[] };

type Decoded = {
  record: CloudKitRecord;
  classified: OkNoteDecodeResult;
  /** Null when the note reads but cannot be written here. */
  layout: Layout | null;
  /** Why the note cannot be written here; absent when it can. */
  readOnly?: string;
  markdown: string;
  /** What each embed reads as, in document order. */
  displays: string[];
  attachments: AttachmentInfo[];
  attachmentRecords: Map<string, CloudKitRecord>;
  viewSizes: Map<string, ViewSize>;
  /** What a tag or note link inside a table cell reads as, by attachment id. */
  cellText: Map<string, string>;
};

// ---- helpers ----------------------------------------------------------------

// One writer per note at a time in this process; Apple's change tag catches the rest.
const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(key, run);
  try {
    return await run;
  } finally {
    if (locks.get(key) === run) locks.delete(key);
  }
}

const utf8 = new TextDecoder();
const decodeField = (v: unknown): string => (typeof v === "string" ? utf8.decode(Buffer.from(v, "base64")).replace(INVISIBLE_RE, "") : "");
const refName = (field: unknown): string | undefined => (field as any)?.value?.recordName;
const slotKey = (s: EmbedSlot) => (s.kind === "attachment" ? `${s.ref.attachmentIdentifier}|${s.ref.typeUti}` : `?|${s.typeUti ?? ""}`);
const slotsEqual = (a: readonly EmbedSlot[], b: readonly EmbedSlot[]) => a.length === b.length && a.every((s, i) => slotKey(s) === slotKey(b[i]!));
const attachmentSlot = (id: string, typeUti: string): EmbedSlot => ({ kind: "attachment", ref: { attachmentIdentifier: id, typeUti } });
// The agent's elements are kept under the drawing's id.
const partsKey = (id: string) => `parts:${id}`;
// Stroke files are kept by checksum, so a drawing downloads at most once per change.
const fileKey = (fields: Record<string, unknown> | undefined) => {
  const sum = ((fields?.PaperDatabase as { value?: { fileChecksum?: unknown } } | undefined)?.value)?.fileChecksum;
  return typeof sum === "string" ? `paperfile:${sum}` : undefined;
};
// Download links expire, so the record in memory is asked for again.
const fileIn = async (client: AppleClient, att: CloudKitRecord, field: "PaperDatabase" | "FallbackImage") => {
  const [fresh] = await client.lookup([att.recordName]), asset = parseAssetField(fresh?.fields[field]);
  const bytes = asset ? await download(asset.downloadURL) : undefined;
  if (asset) calls.apple(client.accountId, "download", bytes ? "ok" : "none");
  return bytes;
};
const strokeFile = async (client: AppleClient, att: CloudKitRecord | undefined) => {
  const key = fileKey(att?.fields), known = key ? kept.get<string>(client.accountId, key) : null;
  if (known) return new Uint8Array(Buffer.from(known, "base64"));
  const bytes = att && (await fileIn(client, att, "PaperDatabase"));
  if (bytes && key) kept.put(client.accountId, key, Buffer.from(bytes).toString("base64"));
  return bytes;
};
async function readDrawing(client: AppleClient, id: string, att: CloudKitRecord | undefined): Promise<[string, string | null]> {
  // A missing, failed or unreadable file reads as a file this time; a later read tries again.
  const bytes = await strokeFile(client, att);
  if (!bytes) { console.warn(`[paper] ${id} stroke file missing or not downloaded`); return [id, null]; }
  const reply = await drawn(client.accountId, { id, bytes, kept: kept.get<KeptDrawing>(client.accountId, partsKey(id)) }).catch((e): DrawReply => { console.warn(`[paper] ${id} not read:`, e instanceof Error ? e.message : e); return { svg: null }; });
  return [id, "svg" in reply ? reply.svg : null];
}
// One drawing at a time for each account, so a heavy one holds up only its owner.
const drawn = (accountId: string, job: DrawJob) => withLock(`${accountId}:draw`, () => draw(job));
// An address whose path ends like a file other than a web page is fetched even when the note already links it. A site's
// own name doesn't count: obsidian.md serves a page.
const fileNamed = (url: string) => { const uti = utiOfName(url.replace(/^https?:\/\/[^/?#]*|[?#].*/g, "")); return !!uti && mimeOf(uti) !== "text/html"; };
// The size an embed shows: the stored one, else Apple's, large for all.
const APPLE_SIZE: ViewSize = "large";
const shownSize = (uti: string, stored?: ViewSize) => stored ?? (sizesOf(uti).length ? APPLE_SIZE : undefined);

// Each account's newest notes stay in memory, so the next read or write of one needs no fetch.
const SEEN_LIMIT = 100;
function remember(index: AccountIndex, noteId: string, seen: Seen) {
  index.seen.delete(noteId);
  index.seen.set(noteId, seen);
  if (index.seen.size > SEEN_LIMIT) index.seen.delete(index.seen.keys().next().value!);
}

// Records looked up into `related`; one Apple doesn't have is kept as null, so it is asked for once.
async function fill(client: AppleClient, related: Map<string, CloudKitRecord | null>, ids: Iterable<string>) {
  const missing = [...new Set(ids)].filter((id) => !related.has(id));
  if (!missing.length) return;
  for (const r of await client.lookup(missing)) related.set(r.recordName, r);
  for (const id of missing) if (!related.has(id)) related.set(id, null);
}

// A live note's folder inside the grant as it stands now; anything else reads as not found.
function visibleFolder(client: AppleClient, index: AccountIndex, record: CloudKitRecord): string {
  const folderId = placement(index, record.recordName, refName(record.fields.Folder));
  if (folderId === UNPLACED && allowedFolders(client.accountId, index).has(DEFAULT_FOLDER)) throw new EditRefused(STILL_READING);
  if (isGone(record) || !allowedFolders(client.accountId, index).has(folderId)) throw new Gone("Note not found.");
  return folderId;
}

// A live note inside the grant: the copy last seen while the change feed says it stands, else fetched in one trip with its files, also when the feed is late.
async function visibleNote(client: AppleClient, index: AccountIndex, noteId: string): Promise<Seen & { folderId: string }> {
  // A first use asks the feed alongside the note, so a folder just moved out of sharing is known.
  const synced = refreshFolders(client);
  if (index.seen.has(noteId)) await synced;
  const seen = index.seen.get(noteId), meta = index.notes.get(noteId);
  if (seen && index.ready && !index.behind && seen.record.recordChangeTag === meta?.tag) return { ...seen, folderId: openFolder(client, index, seen.record) };
  const asked = [...new Set([...(seen?.related.keys() ?? []), ...(meta?.embeds ?? []).flatMap((e) => [e.id, ...(index.owner ? [userSpecificRecordName(index.owner, e.id)] : [])])])];
  const [found] = await Promise.all([lookupMap(client, [...new Set([noteId, ...asked])]), synced]);
  const record = found.get(noteId);
  if (!record || record.recordType !== "Note") throw new Gone("Note not found.");
  const fresh: Seen = { record, related: new Map(asked.map((id) => [id, found.get(id) ?? null])) };
  remember(index, noteId, fresh);
  return { ...fresh, folderId: openFolder(client, index, record) };
}
// The folder of a shared note that has no lock. A locked one keeps its history and files closed too.
function openFolder(client: AppleClient, index: AccountIndex, record: CloudKitRecord): string {
  const folderId = visibleFolder(client, index, record);
  if (isLocked(record)) throw new EditRefused("This note is password-protected in Apple Notes. Unlock it there first.");
  return folderId;
}

async function lookupMap(client: AppleClient, ids: string[]): Promise<Map<string, CloudKitRecord>> {
  return new Map((await client.lookup(ids)).map((r) => [r.recordName, r]));
}

const zoneOwner = (record: CloudKitRecord): string | undefined => (record.fields.Folder?.value as any)?.zoneID?.ownerRecordName;
// The owner of the account's zone, from any note; it names note links and preview sizes.
async function accountOwner(client: AppleClient, index: AccountIndex): Promise<string | undefined> {
  const any = index.owner ? undefined : index.notes.keys().next().value;
  if (any) { const [r] = await client.lookup([any]); rememberOwner(index, r && zoneOwner(r)); }
  return index.owner;
}

function parseViewSizeRecords(records: CloudKitRecord[]): Map<string, ViewSize> {
  const sizes = new Map<string, ViewSize>();
  for (const r of records) {
    const attId = r.recordName.split("::").pop();
    if (!attId) continue;
    const field = r.fields.MergeablePreferredViewSizeEncrypted;
    if (r.fields.Deleted?.value !== 1 && field && typeof field.value === "string") sizes.set(attId, decodeViewSize(field.value));
  }
  return sizes;
}

// A link carries its target's id, so it reads the same whatever other notes are titled.
const wikilink = (title: string, target?: string) => `[[${title.replace(/[\[\]]/g, "")}${target ? `|note:${target}` : ""}]]`;

// A native note link shows as [[Title]]: the target's current title, else Apple's stored text.
function wikilinkText(index: AccountIndex, att: CloudKitRecord | undefined): string {
  const id = linkTargetId(decodeField(att?.fields.TokenContentIdentifierEncrypted?.value));
  const target = id ? noteById(index, id) : undefined;
  return wikilink(sharedTitle(target) || decodeField(att?.fields.AltTextEncrypted?.value) || "Untitled", target?.id);
}

// A table's stored document, when it has one.
const tableBytes = (att: CloudKitRecord | undefined) => { const v = att?.fields.MergeableDataEncrypted?.value; return typeof v === "string" ? Buffer.from(v, "base64") : null; };

// The table as Apple stores it, tags and note links in its cells included.
function currentGrid(att: CloudKitRecord | undefined): FormattedCell[][] {
  const bytes = tableBytes(att);
  try { return bytes ? gridFromTableDocument(parseTableDocument(bytes)) : []; } catch { return []; }
}

// A table edited to the new grid and checked both ways: its new document, or null when unchanged.
function updatedTable(att: CloudKitRecord, grid: FormattedCell[][], replica: Uint8Array): string | null {
  const bytes = tableBytes(att);
  const doc = bytes && roundTrippedTable(bytes);
  if (!doc) throw new Fault("Table change: the table's document does not round-trip.");
  if (!applyTableEdit(doc, grid, replica)) return null;
  const encoded = encodeTableDocument(doc);
  if (!roundTrippedTable(encoded)) throw new Fault("Table change: the edited table failed its round-trip gate.");
  return encoded.toString("base64");
}

const tableSummary = (grid: FormattedCell[][]) => grid.flat().map((c) => c.text).join("\n") + "\n";
const tableFields = (data: string, grid: FormattedCell[][]) => ({ MergeableDataEncrypted: { value: data }, SummaryEncrypted: { value: b64(tableSummary(grid)) } });

// What a cell reads as to the AI: no invisible characters, no padding.
const cellSeen = (c: FormattedCell) => JSON.stringify({ text: c.text.replace(INVISIBLE_RE, "").trim(), spans: c.text.trim() === c.text ? c.spans : [] });

// Hands out things by what they read as, each once, in order.
function byText<T>(list: [string, T][]): (text: string) => T | undefined {
  const left = new Map<string, T[]>();
  for (const [text, thing] of list) (left.get(text) ?? left.set(text, []).get(text)!).push(thing);
  return (text) => left.get(text)?.shift();
}

/** The cells of `grid` that stay as Apple stored them: a row that reads the same, wherever it moved, and in the other rows a cell. */
export function storedCells(grid: FormattedCell[][], current: FormattedCell[][], embedText: (id: string) => string | undefined): (FormattedCell | undefined)[][] {
  const shown = showCellEmbeds(current, (id) => embedText(id) ?? "");
  const rowSeen = (row: FormattedCell[]) => row.map(cellSeen).join("\n");
  const rowLeft = byText(shown.map((row, r): [string, FormattedCell[]] => [rowSeen(row), current[r]!]));
  const rows = grid.map((row) => rowLeft(rowSeen(row)));
  const cellLeft = byText(shown.flatMap((row, r) => (rows.includes(current[r]!) ? [] : row.map((cell, c): [string, FormattedCell] => [cellSeen(cell), current[r]![c]!]))));
  return grid.map((row, r) => rows[r] ?? row.map((cell) => cellLeft(cellSeen(cell))));
}

// Turns #tags and [[note links]] in a cell's text into placeholders, shrinking each span. A link to no shared note becomes its title as plain text.
const CELL_EMBED = new RegExp(`\\[\\[([^\\]\\n]+)\\]\\]|${HASHTAG_RE.source}`, "gu");
export function cellWithEmbeds(cell: FormattedCell, newTag: ((tag: string) => string) | null, newLink: (raw: string) => string | null): FormattedCell {
  if (!cell.text.includes("#") && !cell.text.includes("[[")) return cell;
  const spans = cell.spans.length ? cell.spans : [{ ...PLAIN_STYLE, length: cell.text.length }];
  const starts = spans.map((_, i) => spans.slice(0, i).reduce((n, s) => n + s.length, 0));
  const spanAt = (at: number) => starts.findLastIndex((s) => s <= at);
  const saved = spans.map(() => 0);
  const embeds: CellEmbed[] = [];
  const text = cell.text.replace(CELL_EMBED, (whole, link: string | undefined, tag: string | undefined, at: number) => {
    const i = spanAt(at);
    const span = spans[i]!;
    if (span.literal || span.link || spanAt(at + whole.length - 1) !== i) return whole;
    const id = link !== undefined ? newLink(link) : newTag ? newTag(tag!) : null;
    const out = id ? FFFC : link !== undefined ? linkTitle(link) : whole;
    if (id) embeds.push({ id, uti: link !== undefined ? LINK_UTI : HASHTAG_UTI });
    saved[i]! += whole.length - out.length;
    return out;
  });
  if (text === cell.text) return cell;
  return { text, spans: cell.spans.length ? spans.map((s, i) => ({ ...s, length: s.length - saved[i]! })) : [], ...(embeds.length ? { embeds } : {}) };
}

// ---- read -------------------------------------------------------------------

// Embeds read as text the AI can copy back: tables as markdown, links as [[Title]], files as markers. Records come from
// `related`, looked up when missing; it then holds exactly what the note needs, so the next lookup fetches them
// together. `drawn` loads a drawing's svg in the file's place.
async function decode(client: AppleClient, index: AccountIndex, record: CloudKitRecord, related: Map<string, CloudKitRecord | null>, drawn = false): Promise<Decoded> {
  const classified = classifyNoteRecord(record);
  if (classified.status === "deleted") throw new Gone("Note was deleted.");
  if (classified.status === "unsyncable") {
    // The note exists and is shared but its body can't be read: the reply says that, never "not found".
    throw new EditRefused(classified.reason === "missing-body" ? "Note body is unavailable right now. Try again shortly." : "Note body cannot be decoded here. Edit it in Apple Notes.");
  }

  const ids = classified.embedSlots.flatMap((s) => (s.kind === "attachment" ? [s.ref.attachmentIdentifier] : []));
  rememberOwner(index, zoneOwner(record));
  const owner = index.owner;
  const usIds = owner ? ids.map((id) => userSpecificRecordName(owner, id)) : [];
  await fill(client, related, [...ids, ...usIds]);
  const attachmentRecords = new Map(ids.flatMap((id) => { const r = related.get(id); return r ? [[id, r] as const] : []; }));
  const sizeRecords = usIds.flatMap((id) => related.get(id) ?? []);
  const viewSizes = parseViewSizeRecords(sizeRecords);
  const versionMap = [...attachmentRecords.values()].find((a) => typeof a.fields.ReplicaIDToNotesVersionDataEncrypted?.value === "string")?.fields.ReplicaIDToNotesVersionDataEncrypted?.value as string | undefined;
  if (versionMap) rememberMaps(client.accountId, { attachments: versionMap });

  // Tags and note links typed inside table cells live in their own records.
  const cellIds = [...new Set(classified.embedSlots.flatMap((s) => { if (s.kind !== "attachment" || s.ref.typeUti !== TABLE_UTI) return []; try { const b = tableBytes(attachmentRecords.get(s.ref.attachmentIdentifier)); return b ? tableEmbedIds(b) : []; } catch { return []; } }))];
  await fill(client, related, cellIds);
  const needed = new Set([...ids, ...usIds, ...cellIds]);
  for (const id of related.keys()) if (!needed.has(id)) related.delete(id);
  const cellText = new Map<string, string>();
  for (const id of cellIds) {
    const r = related.get(id);
    if (r) cellText.set(id, decodeField(r.fields.UTIEncrypted?.value) === LINK_UTI ? wikilinkText(index, r) : decodeField(r.fields.AltTextEncrypted?.value) || "#tag");
  }
  const attachments: AttachmentInfo[] = [];
  // Embeds that stand alone on a plain line: only there does a drawing have its svg.
  const format = classified.format ?? [];
  const alone = new Set(!drawn ? [] : slotsByParagraph(format).flatMap((s, p) => (format[p]!.text === FFFC && format[p]!.kind === "body" && !format[p]!.blockQuoteLevel ? s : [])));
  const svgs = new Map(await Promise.all(classified.embedSlots.flatMap((s, i) => (s.kind === "attachment" && kindOf(s.ref.typeUti) === "drawing" && alone.has(i) ? [readDrawing(client, s.ref.attachmentIdentifier, attachmentRecords.get(s.ref.attachmentIdentifier))] : []))));
  const displays = classified.embedSlots.map((slot, i) => {
    if (slot.kind === "unknown") return formatEmbedMarker(slot.typeUti);
    const { attachmentIdentifier: id, typeUti } = slot.ref;
    const att = attachmentRecords.get(id);
    const storedSize = viewSizes.get(id);
    if (typeUti === LINK_UTI) return wikilinkText(index, att);
    if (typeUti === HASHTAG_UTI) return decodeField(att?.fields.AltTextEncrypted?.value) || "#tag";
    if (typeUti === URL_PREVIEW_UTI) {
      const url = decodeField(att?.fields.URLStringEncrypted?.value);
      return cardDisplay(decodeField(att?.fields.TitleEncrypted?.value) || url, url, shownSize(typeUti, storedSize)!);
    }
    if (typeUti === DIVIDER_UTI) return DIVIDER;
    if (typeUti === MATH_RESULT_UTI) return resultShown(decodeField(att?.fields.AltTextEncrypted?.value)).replace(INVISIBLE_RE, "");
    if (typeUti === TABLE_UTI) {
      const bytes = tableBytes(att);
      try {
        if (bytes) return decodeTableMarkdown(bytes, (cid) => cellText.get(cid) ?? "").replace(INVISIBLE_RE, "");
      } catch { /* an unreadable table keeps its marker */ }
      return formatEmbedMarker(typeUti, id);
    }
    const name = decodeAttachmentFilename(att?.fields.TitleEncrypted, id, typeUti);
    if (!attachments.some((a) => a.id === id)) attachments.push({ id, name, type: typeUti });
    const svg = alone.has(i) && svgs.get(id);
    return svg ? drawingLine(svg) : fileDisplay(name, id, shownSize(typeUti, storedSize));
  });
  const layout = classified.format ? readLayout(classified.format, displays) : null;
  const markdown = layout?.markdown ?? renderPlaceholders(classified.markdownText, displays).replace(INVISIBLE_RE, "");
  const readOnly = record.fields.TextDataAsset?.value != null ? "it stores its text as a separate asset" : classified.publishable ? undefined : classified.unpublishableReason ?? "its content has no markdown form";
  return { record, classified, layout, markdown, ...(readOnly ? { readOnly } : {}), displays, attachments, attachmentRecords, viewSizes, cellText };
}

// The markdown last handed out, kept a day: the next edit merges from it. Several copies are kept, newest first, so each chat edits from the one it read.
const COPIES = 10;
const copiesKey = (noteId: string) => `copies:${noteId}`;
const handedOut = (accountId: string, noteId: string) => kept.get<string[]>(accountId, copiesKey(noteId)) ?? [];
const handOut = (accountId: string, noteId: string, markdown: string) => kept.put(accountId, copiesKey(noteId), [markdown, ...handedOut(accountId, noteId).filter((m) => m !== markdown)].slice(0, COPIES), DAY);
// A note's versions, each under its time to the second: after every edit, and before one when the note had changed elsewhere.
// Each keeps the note as Apple stores it: its text, its tables and its preview sizes. Files keep their own records.
type Stored = { text: string; tables: Record<string, string>; sizes: Record<string, ViewSize> };
type Version = Partial<Stored> & { note: string; made: string };
const storedAs = ({ record, related }: Seen): Stored => {
  const all = [...related.values()].flatMap((r) => r ?? []);
  return {
    text: record.fields.TextDataEncrypted!.value as string,
    tables: Object.fromEntries(all.flatMap((r) => (r.fields.UTI?.value === TABLE_UTI && typeof r.fields.MergeableDataEncrypted?.value === "string" ? [[r.recordName, r.fields.MergeableDataEncrypted.value]] : []))),
    sizes: Object.fromEntries(parseViewSizeRecords(all)),
  };
};
const OUTSIDE = "changed outside this service";
const VERSION_DAYS = 7, SECOND = 1000, HOUR = 3_600_000;
const versionKey = (noteId: string) => `version:${noteId}:`;
const versionTimes = (accountId: string, noteId: string) => kept.keys(accountId, versionKey(noteId)).map((k) => Number(k.slice(versionKey(noteId).length)));
const versionAt = (accountId: string, noteId: string, at: number) => kept.get<Version>(accountId, versionKey(noteId) + at);
const nextVersion = (last: number) => Math.max(Math.floor(Date.now() / SECOND) * SECOND, last + SECOND);
// Keeps the note as it is, and returns its version's time, the one already named to the AI when still free. Versions within one second take the next one, so a time names one.
function keepVersion(accountId: string, noteId: string, markdown: string, made: string, seen: Seen, named = 0): number {
  const times = versionTimes(accountId, noteId), last = times.at(-1) ?? 0, now = { note: toMarkdown(markdown), ...storedAs(seen) };
  const was = last ? versionAt(accountId, noteId, last) : null;
  if (was && Bun.deepEquals({ ...now, made: was.made }, was)) { kept.put(accountId, versionKey(noteId) + last, was, VERSION_DAYS * DAY); return last; }
  // Past a day only the last version of each hour stays, and the oldest, which is the note before the first edit.
  times.forEach((t, i) => { if (i && t < Date.now() - DAY && Math.floor(t / HOUR) === Math.floor((times[i + 1] ?? 0) / HOUR)) kept.delete(accountId, versionKey(noteId) + t); });
  const at = named > last ? named : nextVersion(last);
  kept.put(accountId, versionKey(noteId) + at, { ...now, made } satisfies Version, VERSION_DAYS * DAY);
  return at;
}
// The texts agents have seen whole, newest first, kept a day: only those may be replaced whole. A note read in parts counts
// once every part of the same text was shown from the top.
const wholeKey = (noteId: string) => `whole:${noteId}`, partKey = (noteId: string) => `part:${noteId}`;
// Version 0.9.5 and before kept one text alone.
const seenWhole = (accountId: string, noteId: string) => [kept.get<string | string[]>(accountId, wholeKey(noteId)) ?? []].flat();
const keepWhole = (accountId: string, noteId: string, texts: string[]) => kept.put(accountId, wholeKey(noteId), [...new Set(texts)].slice(0, 4), DAY);
export function noteShown(accountId: string, note: ReadNote, start: number, end: number) {
  const of = String(Bun.hash(note.markdown)), part = kept.get<{ of: string; to: number }>(accountId, partKey(note.id));
  const from = start ? (part?.of === of ? part.to : 0) : end;
  if (start > from) return;
  if (Math.max(from, end) >= note.markdown.length) {
    keepWhole(accountId, note.id, [note.markdown, ...seenWhole(accountId, note.id)]);
    // A rewrite sent after a new read is a new change.
    for (const ask of kept.keys(accountId, askKey(note.id, REWRITE))) kept.delete(accountId, ask);
  }
  else kept.put(accountId, partKey(note.id), { of, to: Math.max(from, end) }, DAY);
}
// A link shows its note's id only while that note is there and shared, so texts are compared without it.
const plainLinks = (markdown: string) => markdown.replace(/\|note:[^\]|\s]+\]\]/g, "]]");
// Versions kept by 0.9.3 and before lack joiners and narrow spaces, so texts are compared without them.
const unjoined = (text: string) => text.replace(/[\u200c\u200d\u2000-\u200a\u202f]/g, "");
// Devices retitle a card from its page, so cards are compared by address and size.
const plain = (markdown: string) => unjoined(plainLinks(markdown)).replace(CARD_LINES, (line, _title, url: string, size = "") => (url.startsWith("http") ? `![](${url}${size})` : line));
// What devices changed since this service's last write. A device types on an old copy until it syncs, which takes minutes
// with Notes in the background, and Apple then joins both texts into one line.
function changedSince(accountId: string, noteId: string, markdown: string): string {
  let last: Version | null = null;
  // A version kept before a write that Apple refused is the user's, not this service's.
  const at = versionTimes(accountId, noteId).findLast((t) => (last = versionAt(accountId, noteId, t)) && last.made !== OUTSIDE);
  if (!at) return "";
  const was = plain(last!.note), now = plain(toMarkdown(markdown));
  if (was === now) return "";
  const lines = [...solid(linesLost(now, was)).map((l) => `+ ${brief(l)}`), ...solid(linesLost(was, now)).map((l) => `- ${brief(l)}`)];
  return lines.length ? `${listed(`The user changed these lines since your write at ${isoTime(at)}, and they stay:`, lines).trim()}\nIf two texts ran together in a line, fix that line here with edit.` : "";
}
/** A version's time as the agent reads and passes it. */
export const isoTime = (at: number) => new Date(at).toISOString().replace(".000", "");
// The note as it was at a time: the newest version by then.
function versionBy(accountId: string, noteId: string, time: string): Version & { at: number } {
  const at = versionTimes(accountId, noteId).findLast((t) => t <= Date.parse(time)), version = at && versionAt(accountId, noteId, at);
  if (!version) throw new EditRefused(`No version of this note from ${time}. Read it with history: true for the times it has.`);
  return { ...version, at };
}
// Lines of one text missing from another, each counted as often as it stands.
const linesLost = (from: string, to: string) => {
  const left = new Map<string, number>();
  for (const l of to.split("\n")) left.set(l, (left.get(l) ?? 0) + 1);
  return from.split("\n").filter((l) => { const n = left.get(l) ?? 0; left.set(l, n - 1); return n <= 0; });
};
const solid = (lines: string[]) => lines.filter((l) => l.trim() && !SEPARATOR.test(l));
/** A line short enough to recognize. */
export const brief = (line: string) => (line.length > 100 ? `${line.slice(0, 100)}…` : line);
// A list's lines without their numbers, which shift when another line comes or goes.
const unnumbered = (text: string) => text.replace(/^(\s*)\d+\. /gm, "$11. ");
const takenOut = (before: string, after: string, head = "Taken out:") => {
  // A line pushed deeper or shallower is still there.
  const bare = (text: string) => unnumbered(text).split("\n").map((l) => l.trim()).join("\n");
  const gone = linesLost(bare(before), bare(after));
  return listed(head, solid(before.split("\n").filter((l) => { const i = gone.indexOf(bare(l)); if (i >= 0) gone.splice(i, 1); return i >= 0; })).map(brief), 20);
};
/** A shared note's versions, newest first: when each came, how, and what it changed from the one before. */
export async function noteVersions(client: AppleClient, index: AccountIndex, noteId: string) {
  await visibleNote(client, index, noteId);
  let before: string | undefined;
  return versionTimes(client.accountId, noteId).flatMap((at) => {
    const v = versionAt(client.accountId, noteId, at);
    if (!v) return [];
    const was = before ?? v.note;
    before = v.note;
    return [{ at, made: v.made, removed: solid(linesLost(was, v.note)), added: solid(linesLost(v.note, was)) }];
  }).reverse();
}
// The folder a note was in when this service deleted it: move may bring the note back while that folder is shared or gone.
// Its key holds the time of that move, so once the user moves the note, it no longer fits.
const deletedKey = (noteId: string, at: unknown) => `deleted:${noteId}:${at}`;
// Web addresses turned into files and drawings replaced by an edit, kept a day per note, so an agent can still use the old address or id.
const sourcesKey = (noteId: string) => `sources:${noteId}`;
function rememberSources(accountId: string, noteId: string, sources: [string, string][]) {
  if (sources.length) kept.put(accountId, sourcesKey(noteId), { ...kept.get<Record<string, string>>(accountId, sourcesKey(noteId)), ...Object.fromEntries(sources) }, DAY);
}
function bySource(accountId: string, noteId: string, note: string): (text: string) => string {
  const known = Object.entries(kept.get<Record<string, string>>(accountId, sourcesKey(noteId)) ?? {});
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (text) => known.reduce((t, [url, id]) => !url.startsWith("http") ? (note.includes(url) ? t : t.replaceAll(url, id)) : t.replace(new RegExp(`(!\\[[^\\]\\n]*\\]\\()${escape(url)}(?=[\\s)])`, "g"), `$1attachment:${id}`), text);
}

export async function readNote(client: AppleClient, index: AccountIndex, noteId: string, drawn = false, time?: string): Promise<ReadNote> {
  const { record, folderId, related } = await visibleNote(client, index, noteId);
  const then = time ? versionBy(client.accountId, noteId, time) : null, now = then && classifyNoteRecord(record);
  // A version's files keep their own records, so its text finds them. It is not what the next edit starts from.
  const d = await decode(client, index, then?.text ? { ...record, fields: { ...record.fields, TextDataEncrypted: { ...record.fields.TextDataEncrypted!, value: then.text } } } : record, then ? new Map(related) : related, drawn);
  if (!then) handOut(client.accountId, record.recordName, d.markdown);
  const merged = then ? "" : changedSince(client.accountId, record.recordName, d.markdown);
  return {
    ...(merged ? { merged } : {}),
    ...(now ? { still: new Set((now.status === "ok" ? now.embedSlots : []).flatMap((s) => (s.kind === "attachment" ? [s.ref.attachmentIdentifier] : []))) } : {}),
    id: record.recordName,
    title: titleOf(d.classified.titleLine),
    folderId,
    folder: folderPath(index, folderId),
    modified: then?.at ?? stamp(record, "modified"),
    created: stamp(record, "created"),
    markdown: then && !drawn ? then.note : d.markdown,
    editable: !d.readOnly,
    reason: d.readOnly,
    attachments: d.attachments,
    files: d.attachmentRecords,
  };
}

/** A shared note's attachment as a source for create or edit. `visible` settles once its note is known to be shared. */
async function attachmentSource(client: AppleClient, visible: Promise<unknown>, attachmentId: string, attachment: CloudKitRecord): Promise<{ name: string; uti: string; source: AttachmentSource; unnamed: boolean }> {
  await visible.catch(() => { throw new EditRefused(`No shared file matches attachment:${attachmentId}. Use a file marker from read.`); });
  if (attachment.recordType !== "Attachment" && attachment.recordType !== "InlineAttachment") throw new EditRefused("That marker is not a file. Use a file marker from read.");
  const uti = (attachment.fields.UTI?.value as string) ?? "public.data";
  const name = decodeAttachmentFilename(attachment.fields.TitleEncrypted, attachmentId, uti);
  const mediaId = refName(attachment.fields.Media);
  const [media] = mediaId ? await client.lookup([mediaId]) : [];
  if (mediaId && !media) throw new EditRefused("The source file's data cannot be fetched. Use another file marker from read, or tell the user.");
  // No stored title: the copy reads under its new record id, so the snapshot must too.
  return { name, uti, source: { attachment, ...(media ? { media } : {}) }, unnamed: !attachment.fields.TitleEncrypted };
}

const openFault = (why: string) => alert("open file", new Error(why));
const openAway = async (job: FileJob, signal: AbortSignal): Promise<Block[]> => {
  try {
    const res = await away("/", JSON.stringify(job), signal);
    const fault = res.headers.get(FAULT);
    if (fault) openFault(decodeURIComponent(fault));
    return await res.json() as Block[];
  } catch {
    return notLoaded(job);
  }
};

/** Files of a note just read, by id, as the model takes them, until `signal`. Drawings and annotated PDFs have no Media record; Apple keeps a picture of them on the attachment. */
export async function readFiles(client: AppleClient, note: ReadNote, ids: string[], signal: AbortSignal, how: (id: string, type: string) => Pick<FileJob, "at" | "side" | "room" | "from">): Promise<Block[][]> {
  const wanted = ids.flatMap((id) => note.attachments.find((a) => a.id === id) ?? []);
  // Download links expire, so each file and its picture are asked for now.
  const mediaOf = (id: string) => refName(note.files.get(id)?.fields.Media) ?? id;
  const fresh = await lookupMap(client, [...new Set(wanted.flatMap((a) => [a.id, mediaOf(a.id)]))]);
  return Promise.all(wanted.map(({ id, name, type }) => {
    const att = fresh.get(id), own = parseAssetField(fresh.get(mediaOf(id))?.fields.Asset);
    const asset = own ?? parseAssetField(att?.fields.FallbackImage) ?? parseAssetField(att?.fields.FallbackPDF);
    const job: FileJob = { ...how(id, type), id, name, type, url: asset?.downloadURL, own: !!own };
    // A file server keeps Apple's answer to itself, so only the request counts.
    if (downloads(job)) calls.apple(client.accountId, "download", "sent");
    return (FILES_URL ? openAway : openFile)(job, signal, openFault);
  }));
}

// ---- write planning ---------------------------------------------------------

// The text a device's note list shows: tags and links as their text, files left out.
const listText = (plan: Plan) => { let i = 0; return plan.text.replace(/\uFFFC/g, () => { const s = plan.slots[i++]; return s?.kind === "attachment" && kindOf(s.ref.typeUti) === "other" ? plan.embeds.find((e) => e.id === s.ref.attachmentIdentifier)?.text ?? "" : ""; }); };

/** Everything a write sends: paragraphs, embeds, the records behind them, and what the next read shows. */
type Plan = {
  paragraphs: FormatParagraph[];
  text: string;
  slots: EmbedSlot[];
  ops: (RecordUpdate | RecordCreate)[];
  /** Stored preview sizes to write; null removes one. */
  sizes: Map<string, ViewSize | null>;
  /** The markdown the next read returns. */
  after: string;
  /** The note's embeds as search keeps them. */
  embeds: Embed[];
  /** Tags this write adds to the account's list, by standardized text: remembered once the write lands. */
  newTags: [string, string][];
  /** What the AI should know about how the write went, beyond the lines. */
  warnings: string[];
  /** The new id of each web address turned into a file, file copied and drawing replaced. */
  sources: [string, string][];
  /** What the service keeps beside the write: each drawing's elements and strokes. */
  keep: [string, unknown][];
  /** Each drawing this write made, as PNG. */
  pictures: Uint8Array[];
};

// Line one is the title on a new note, or when it was before. A changed first line of plain text or a heading becomes the title; a list, quote, code or table stays.
function titleFirst(base: string, markdown: string): string {
  const lines = markdown.split("\n");
  const was = base.split("\n")[0];
  if (lines[0] === was || (base && !/^#\s/.test(was ?? ""))) return markdown;
  if (LIST_ITEM.test(lines[0]!) || ROW.test(lines[0]!) || codeScanner()(lines[0]!) || /^\s*>/.test(lines[0]!)) return markdown;
  lines[0] = `# ${lines[0]!.replace(/^\s*#{1,6}\s+/, "")}`;
  return lines.join("\n");
}

// Slot indexes per paragraph, from the U+FFFC each paragraph holds.
function slotsByParagraph(paragraphs: readonly FormatParagraph[]): number[][] {
  let slot = 0;
  return paragraphs.map((p) => {
    const out: number[] = [];
    for (const ch of p.text) if (ch === FFFC) out.push(slot++);
    return out;
  });
}

// `self` is the note being written: [[its own title]] links to it, even during create.
function draftContext(client: AppleClient, index: AccountIndex, allowed: Set<string>, d?: Decoded, self?: { id: string; title: string }, peers: Peer[] = []): DraftContext {
  const bySlot = d ? slotsByParagraph(d.classified.format ?? []) : [];
  const unlinked = new Set<string>();
  const cardsByUrl = new Map<string, number[]>();
  d?.classified.embedSlots.forEach((s, i) => {
    if (s.kind !== "attachment" || s.ref.typeUti !== URL_PREVIEW_UTI) return;
    const url = decodeField(d.attachmentRecords.get(s.ref.attachmentIdentifier)?.fields.URLStringEncrypted?.value);
    if (url) cardsByUrl.set(url, [...(cardsByUrl.get(url) ?? []), i]);
  });
  const visible = (n: NoteMeta | undefined) => n && allowed.has(n.folderId) ? n : undefined;
  let byTitle: Map<string, NoteMeta[]> | undefined;
  let synced = false;
  return {
    tagsReady: index.ready,
    unlinked,
    results: new Map(d?.classified.embedSlots.flatMap((s, i) => (s.kind === "attachment" && s.ref.typeUti === MATH_RESULT_UTI ? [[i, d.displays[i]!.replace(/^\s*=\s*/, "").trim()] as const] : []))),
    answers: { live: [], plain: [], old: [] },
    paragraphs: d?.classified.format ?? [],
    slotsOf: (para) => bySlot[para] ?? [],
    cardsByUrl,
    claimed: new Set(),
    // A title means a note made in the same call, else a shared one; a title several shared notes have needs [[Title|note:<id>]].
    link: async (raw) => {
      const title = linkTitle(raw), id = linkPin(raw);
      const near = id ? [] : peers.filter((p) => p.id !== self?.id && titleKey(p.title) === titleKey(title));
      let target: { id: string; title: string } | undefined;
      if (id) target = visible(noteById(index, id));
      else if (near.length) target = near[0];
      else {
        const build = () => {
          byTitle = new Map();
          for (const n of index.notes.values()) {
            if (!visible(n)) continue;
            const key = titleKey(n.title);
            byTitle.set(key, [...(byTitle.get(key) ?? []), n]);
          }
          return byTitle;
        };
        let hits = (byTitle ?? build()).get(titleKey(title)) ?? [];
        // None or several: a device may have just made or deleted one. Sync once, whole, then look again.
        if (hits.length !== 1 && !synced) { synced = true; await (index.ready ? syncIndex(client).catch(() => {}) : refreshIndex(client)); hits = build().get(titleKey(title)) ?? []; }
        if (hits.length > 1) throw new EditRefused(`${hits.length} shared notes are titled "${title}". Pick one: ${hits.map((n) => `[[${title}|note:${n.id}]] (${folderPath(index, n.folderId)}, ${new Date(n.modified).toISOString().replace("T", " ").slice(0, 16)})`).join(", ")}.`);
        target = hits[0];
        if (!target && self && titleKey(title) === titleKey(self.title)) target = self;
      }
      const owner = target && await accountOwner(client, index);
      if (target && owner) return { id: target.id, title: target.title || title, owner };
      unlinked.add(raw);
      return null;
    },
  };
}

// The replica maps devices write on notes and attachments, read once from the account's records when a write needs them first.
async function learnMaps(client: AppleClient, index: AccountIndex) {
  const known = replicaMaps(client.accountId);
  const learned = known.notesVersion && known.userId;
  if (learned && known.attachments) return known;
  const notes = [...index.notes.values()].filter((n) => n.folderId !== TRASH_FOLDER_RECORD_NAME);
  const withFile = notes.find((n) => n.embeds?.some((e) => kindOf(e.uti) !== "other"));
  if (learned && !withFile) return known;
  const found = await client.lookup([...new Set([notes[0]?.id, withFile?.id].filter((id): id is string => !!id))], ["ReplicaIDToNotesVersionDataEncrypted", "ReplicaIDToUserIDEncrypted", "TextDataEncrypted"]);
  const maps: ReplicaMaps = {};
  const note = found.find((r) => typeof r.fields.ReplicaIDToNotesVersionDataEncrypted?.value === "string" && typeof r.fields.ReplicaIDToUserIDEncrypted?.value === "string");
  if (note) Object.assign(maps, { notesVersion: note.fields.ReplicaIDToNotesVersionDataEncrypted!.value, userId: note.fields.ReplicaIDToUserIDEncrypted!.value });
  const decoded = found.find((r) => r.recordName === withFile?.id);
  const classified = decoded && classifyNoteRecord(decoded);
  const ids = classified?.status === "ok" ? classified.attachments.map((a) => a.attachmentIdentifier) : [];
  const [file] = ids.length ? (await client.lookup(ids, ["ReplicaIDToNotesVersionDataEncrypted"])).filter((r) => typeof r.fields.ReplicaIDToNotesVersionDataEncrypted?.value === "string") : [];
  if (file) maps.attachments = file.fields.ReplicaIDToNotesVersionDataEncrypted!.value as string;
  rememberMaps(client.accountId, maps);
  return replicaMaps(client.accountId);
}

/**
 * Turns drafted paragraphs into Apple's form: each embed becomes a kept, moved, revived, copied or new record. `old` is
 * the note being edited, absent on create. Embeds no paragraph keeps go to the note's trash.
 */
async function planWrite(client: AppleClient, index: AccountIndex, noteId: string, drafts: Draft[], replica: Uint8Array, ctx: DraftContext, old?: Decoded): Promise<Plan> {
  const oldSlots = old?.classified.embedSlots ?? [];
  const ownSlot = new Map<string, number>();
  oldSlots.forEach((s, i) => { if (s.kind === "attachment") ownSlot.set(s.ref.attachmentIdentifier, i); });
  let uses = drafts.flatMap((d) => d.uses);
  const claimed = new Set<number>();
  for (const u of uses) if ((u.kind === "old" || u.kind === "table") && u.slot !== undefined) claimed.add(u.slot);
  // A file marker takes its own file when it is free; a second use becomes a copy.
  const claims = new Map<Use, number>();
  const foreignIds = new Set<string>();
  // An svg naming one of the note's drawings edits it; a second copy of it is a new drawing.
  const drawingClaims = new Map<Use, number>();
  for (const u of uses) {
    if (u.kind !== "drawing") continue;
    const s = ownSlot.get(svgId(u.svg) ?? ""), slot = s === undefined ? undefined : oldSlots[s];
    if (s !== undefined && !claimed.has(s) && slot?.kind === "attachment" && kindOf(slot.ref.typeUti) === "drawing") { claimed.add(s); drawingClaims.set(u, s); }
    else if (svgId(u.svg)) foreignIds.add(svgId(u.svg)!);
  }
  for (const u of uses) {
    if (u.kind !== "file") continue;
    const s = ownSlot.get(u.id);
    if (s !== undefined && !claimed.has(s)) { claimed.add(s); claims.set(u, s); }
    else foreignIds.add(u.id);
  }
  // Everything that needs a round trip starts at once: file lookups, their sources, web addresses.
  const fetched = new Map<Use & { kind: "address" }, Fetched<Upload>>();
  // Every address is fetched, even one the note already links, so a dead one stays a plain link and the reply says so.
  // One used twice downloads once.
  const addresses = [...Map.groupBy(uses.filter((u): u is Use & { kind: "address" } => u.kind === "address"), (u) => `${u.url}\n${u.alt.trim()}\n${u.photo}`).values()];
  const loading = gate(PARALLEL_FETCHES);
  const probes = Promise.all(addresses.map((same) => loading(async () => {
    // Each file goes to Apple as soon as it is here, once for each place it takes.
    const got = await fetchAddress<Upload[]>(same[0]!.url, same[0]!.alt.trim() || undefined, !!same[0]!.photo, (file) => Promise.all(same.map(() => uploadFile(client, file)))).catch((e): Fetched<Upload[]> => {
      // One too slow stays a link, so the rest of the note lands.
      if (!(e instanceof Error && e.name === "TimeoutError")) throw e;
      return { kind: "page", title: "", unreachable: "Apple took too long to save this file; a smaller one attaches" };
    });
    same.forEach((u, n) => fetched.set(u, got.kind === "file" ? { ...got, saved: got.saved[n]! } : got));
  })));
  probes.catch(() => {}); // awaited below; this only keeps an early failure from counting as unhandled
  const foreign = await lookupMap(client, [...foreignIds]);
  const sources = new Map<string, Promise<Awaited<ReturnType<typeof attachmentSource>>>>();
  const sourceNotes = new Map<string, Promise<unknown>>();
  for (const [id, att] of foreign) {
    const note = (att.fields.Note?.value as any)?.recordName as string | undefined;
    if (!note) continue;
    // This note's own file, brought back by a version or a marker, needs no second access check.
    if (!sourceNotes.has(note)) sourceNotes.set(note, note === noteId ? Promise.resolve() : visibleNote(client, index, note));
    sources.set(id, attachmentSource(client, sourceNotes.get(note)!, id, att));
  }
  for (const p of sources.values()) p.catch(() => {});
  await probes;
  // An address becomes what it serves: a page a card, a file an attachment. One that fails, or serves a page at a file's
  // address, stays a plain link, and the reply gives the reason.
  const missed = [...fetched].flatMap(([u, got]) => (got.kind === "page" && (got.unreachable || fileNamed(u.url)) ? [[u, got.unreachable ?? got.note ?? "it serves a web page, not a file"] as const] : []));
  for (const d of drafts) for (const u of d.uses.toReversed()) if (missed.some(([m]) => m === u)) asLink(d, u as Use & { kind: "address" });
  if (missed.length) uses = drafts.flatMap((d) => d.uses);
  const attached: string[] = [];
  const keep: [string, unknown][] = [];
  const warnings: string[] = missed.length ? [`Kept as plain links, not attached: ${missed.map(([u, why]) => `${u.url} (${why})`).join("; ")}. Real addresses, looked up on the web, attach them; for a photo, a page showing it does too, as ![name](url "photo").`] : [];
  for (const [u, got] of fetched) if (got.kind === "page" && got.note && !missed.some(([m]) => m === u)) warnings.push(`Shown as a preview card: ${u.url} (${got.note}).`);

  const now = Date.now();
  const versionMap = (await learnMaps(client, index)).attachments;
  const slots: EmbedSlot[] = [];
  const displays: string[] = [];
  const ops: (RecordUpdate | RecordCreate)[] = [];
  const cellLinks = new Map<string, LinkTarget | null>();
  /** What each tag and note link made in a table cell reads as. */
  const cellReads = new Map<string, string>();
  const newLink = (raw: string): string | null => {
    const target = cellLinks.get(raw);
    if (!target) return null;
    const id = newId();
    ops.push(linkRecord(id, noteId, target, now));
    cellReads.set(id, wikilink(target.title, target.id));
    return id;
  };
  const uploads: Promise<(RecordCreate | RecordUpdate)[]>[] = [];
  const pictures: Promise<Uint8Array>[] = [];
  const sizes = new Map<string, ViewSize | null>();
  const revived = new Set<string>();
  const newTags: [string, string][] = [];
  const downloaded: [string, string][] = [];
  const unknownLeft = oldSlots.map((s, i) => (s.kind === "unknown" && !claimed.has(i) ? i : -1)).filter((i) => i >= 0);
  const unknownType = (i: number) => { const s = oldSlots[i]; return s?.kind === "unknown" ? (s.typeUti ?? "unknown") : ""; };
  const oldName = (id: string) => old?.attachments.find((a) => a.id === id)?.name ?? id;
  // A size word sets a size the embed has, else Apple's default, or none for one with a single size; the reply names a miss.
  const fitSize = (name: string, uti: string, size?: ViewSize): ViewSize | undefined => {
    const want = !sizesOf(uti).length ? undefined : size && sizesOf(uti).includes(size) ? size : defaultSizeOf(uti);
    if (size && size !== want) warnings.push(want ? `${name} has no ${size} size, so it shows ${want}.` : `${name} shows in one size, so ${size} does not apply.`);
    return want;
  };
  // A size word on a kept file or card writes only a changed size.
  const resize = (id: string, uti: string, display: string, size?: ViewSize): string => {
    const want = size && fitSize(/^!\[([^\]]*)\]/.exec(display)?.[1] ?? id, uti, size);
    if (!want) return display;
    if (want !== shownSize(uti, old?.viewSizes.get(id))) sizes.set(id, want);
    return withSize(display, want);
  };
  const newFileSize = (id: string, name: string, uti: string, size?: ViewSize): ViewSize | undefined => {
    const want = fitSize(name, uti, size);
    if (want && want !== APPLE_SIZE) sizes.set(id, want);
    return want;
  };

  // A new tag's record, plus the account-wide entry the first time the account sees that tag.
  const newTag = (tag: string): string => {
    const id = newId();
    ops.push(hashtagRecord(id, noteId, tag, now));
    const name = standardTag(tag);
    if (!index.tags.has(name) && !newTags.some(([n]) => n === name)) {
      const listId = newId();
      ops.push(hashtagListRecord(listId, tag, now));
      newTags.push([name, listId]);
    }
    return id;
  };
  // A new or changed cell gets its #tags and note links made real.
  const cellTag = (tag: string) => { const id = newTag(tag); cellReads.set(id, `#${tag}`); return id; };
  const cellFor = async (cell: FormattedCell) => {
    for (const m of cell.text.matchAll(/\[\[([^\]\n]+)\]\]/g)) if (!cellLinks.has(m[1]!)) cellLinks.set(m[1]!, await ctx.link(m[1]!));
    return cellWithEmbeds(cell, index.ready ? cellTag : null, newLink);
  };
  // Cells kept as stored stay; a link in any other is looked up, one after another, so a sync serves them all.
  const cellsFor = async (grid: FormattedCell[][], stored: (FormattedCell | undefined)[][] = []) => {
    const out: FormattedCell[][] = [];
    for (const [r, row] of grid.entries()) { const cells: FormattedCell[] = []; for (const [c, cell] of row.entries()) cells.push(stored[r]?.[c] ?? (await cellFor(cell))); out.push(cells); }
    return out;
  };

  for (const u of uses) {
    switch (u.kind) {
      case "old": {
        const s = oldSlots[u.slot]!;
        slots.push(s);
        displays.push(s.kind === "attachment" ? resize(s.ref.attachmentIdentifier, s.ref.typeUti, old!.displays[u.slot]!, u.size) : old!.displays[u.slot]!);
        break;
      }
      case "table": {
        let grid: FormattedCell[][];
        if (u.slot !== undefined) {
          const s = oldSlots[u.slot]!;
          const att = s.kind === "attachment" ? old!.attachmentRecords.get(s.ref.attachmentIdentifier) : undefined;
          if (!att || att.deleted || !att.recordChangeTag) throw new Conflict("A table in this note is missing or unreadable. Read the note again.");
          const current = currentGrid(att);
          grid = await cellsFor(u.grid, storedCells(u.grid, current, (id) => old!.cellText.get(id)));
          if (grid.some((row, r) => row.some((cell, c) => cell !== current[r]?.[c])) || grid.length !== current.length || grid[0]?.length !== current[0]?.length) {
            const table = updatedTable(att, grid, replica);
            if (table) {
              ops.push({ recordName: att.recordName, recordType: "Attachment", recordChangeTag: att.recordChangeTag, fields: tableFields(table, u.grid), parentRecordName: att.parentRecordName });
            }
          }
          slots.push(s);
        } else {
          const id = newId();
          grid = await cellsFor(u.grid);
          ops.push(tableRecord(id, noteId, buildTableDocument(grid, replica).toString("base64"), now, tableSummary(u.grid), versionMap));
          slots.push(attachmentSlot(id, TABLE_UTI));
        }
        displays.push(renderMarkdownTable(showCellEmbeds(grid, (id) => cellReads.get(id) ?? old?.cellText.get(id) ?? "")).replace(INVISIBLE_RE, ""));
        break;
      }
      case "file": {
        const own = claims.get(u);
        if (own !== undefined) {
          const s = oldSlots[own]!;
          if (s.kind !== "attachment") throw new Error("A file slot lost its reference.");
          slots.push(s);
          const id = s.ref.attachmentIdentifier;
          const shown = shownSize(s.ref.typeUti, old!.viewSizes.get(id));
          displays.push(resize(id, s.ref.typeUti, fileDisplay(oldName(id), id, shown), u.size));
          break;
        }
        const att = foreign.get(u.id);
        const source = (att?.fields.Note?.value as any)?.recordName as string | undefined;
        if (!att || !source) throw new EditRefused(`No file matches attachment:${u.id}. Use a file marker from read, or a web address.`);
        const uti = (att.fields.UTI?.value as string) ?? "public.data";
        if (source === noteId && att.fields.Deleted?.value === 1 && !revived.has(u.id)) {
          // A file removed by an earlier edit comes back as itself, so a version is exact.
          revived.add(u.id);
          old?.attachmentRecords.set(u.id, att);
          ops.push(revive(att));
          slots.push(attachmentSlot(u.id, uti));
          const name = decodeAttachmentFilename(att.fields.TitleEncrypted, u.id, uti);
          const size = newFileSize(u.id, name, uti, u.size);
          if (size) sizes.set(u.id, size); // its old size record stays at Apple
          const url = uti === URL_PREVIEW_UTI ? decodeField(att.fields.URLStringEncrypted?.value) : "";
          displays.push(url ? cardDisplay(decodeField(att.fields.TitleEncrypted?.value) || url, url, size!) : fileDisplay(name, u.id, size));
          if (!url) attached.push(`${name} (attachment:${u.id})`);
          break;
        }
        const src = await sources.get(u.id)!;
        const id = newId();
        downloaded.push([u.id, id]);
        uploads.push(fileRecords(client, id, { source: src.source }, noteId, now, versionMap));
        // A copied drawing reads by its shapes, as the one it came from.
        const parts = src.uti === PAPER_UTI && kept.get<KeptDrawing>(client.accountId, partsKey(u.id));
        if (parts) keep.push([partsKey(id), parts]);
        slots.push(attachmentSlot(id, src.uti));
        const name = src.unnamed ? decodeAttachmentFilename(undefined, id, src.uti) : src.name;
        displays.push(fileDisplay(name, id, newFileSize(id, name, src.uti, u.size)));
        attached.push(`${name} (attachment:${id})`);
        break;
      }
      case "drawing": {
        // An edited drawing keeps every untouched stroke but lands as a new drawing in the same spot: a device saves its old
        // copy over an edit in place. Any other svg is a new drawing.
        const own = drawingClaims.get(u), slot = own === undefined ? undefined : oldSlots[own];
        // A drawing removed by an earlier edit and sent back as it read comes back as itself, ink included.
        const sid = svgId(u.svg), gone = own === undefined && sid ? foreign.get(sid) : undefined;
        if (gone && sid && (gone.fields.Note?.value as any)?.recordName === noteId && gone.fields.Deleted?.value === 1 && !revived.has(sid) && (await readDrawing(client, sid, gone))[1]?.trim() === u.svg.trim()) {
          revived.add(sid);
          old?.attachmentRecords.set(sid, gone);
          ops.push({ recordName: sid, recordType: gone.recordType, recordChangeTag: gone.recordChangeTag ?? "", fields: { Deleted: { value: 0 } }, parentRecordName: gone.parentRecordName });
          slots.push(attachmentSlot(sid, PAPER_UTI));
          displays.push(drawingLine(u.svg));
          break;
        }
        const att = slot?.kind === "attachment" ? old!.attachmentRecords.get(slot.ref.attachmentIdentifier) : undefined;
        const id = newId();
        if (att) downloaded.push([att.recordName, id]);
        const bytes = att && (await strokeFile(client, att));
        if (att && !bytes) throw new Conflict("A drawing in this note did not load. Read the note again.");
        // The old drawing goes to the note's trash once its successor holds the spot.
        if (own !== undefined) claimed.delete(own);
        const reply = await drawn(client.accountId, { id, svg: u.svg, bytes, replica, kept: att ? kept.get<KeptDrawing>(client.accountId, partsKey(att.recordName)) : null }).catch((e) => { throw e instanceof Late ? new EditRefused("The drawing takes too long to draw. Use fewer or simpler shapes.") : e; });
        if ("refused" in reply) throw new EditRefused(reply.refused);
        if (!("made" in reply)) throw new Fault("The drawing did not draw.");
        const { paper, kept: parts, svg, left } = reply.made;
        if (left.length) warnings.push(`The drawing leaves out what ink can't draw: ${left.join(", ")}.`);
        // Photos and shapes show in the picture until a device draws its own; without Apple's picture they are only missing there.
        const png = paper.placed.length && att ? fileIn(client, att, "FallbackImage").then((before) => (before ? placedPicture(paper, before) : drawingPng(paper.picture))).catch((e) => { console.warn(`[paper] ${id} picture without its photos:`, e instanceof Error ? e.message : e); return drawingPng(paper.picture); }) : drawingPng(paper.picture);
        pictures.push(png);
        uploads.push(paperRecord(client, id, paper, png, noteId, now, versionMap, att).then((record) => {
          const file = fileKey(record.fields);
          keep.push([partsKey(id), parts], ...(file ? [[file, Buffer.from(paper.bytes).toString("base64")] as [string, string]] : []));
          return [record];
        }));
        slots.push(attachmentSlot(id, PAPER_UTI));
        displays.push(drawingLine(svg));
        break;
      }
      case "address": {
        const got = fetched.get(u) ?? { kind: "page" as const, title: "" };
        // An address that gave no file becomes a card; the reply names it, so a missing file shows.
        const id = newId();
        if (got.kind === "page") {
          const title = u.alt.trim() || got.title || u.url;
          const size = fitSize(title, URL_PREVIEW_UTI, u.size)!;
          uploads.push(urlPreviewRecord(client, id, noteId, { url: u.url, title, summary: got.summary, cover: got.cover }, now, versionMap).then((card) => [card]));
          if (size !== APPLE_SIZE) sizes.set(id, size);
          slots.push(attachmentSlot(id, URL_PREVIEW_UTI));
          displays.push(cardDisplay(title, u.url, size));
        } else {
          const { name, uti } = got;
          uploads.push(fileRecords(client, id, { name, uti, upload: got.saved }, noteId, now, versionMap));
          slots.push(attachmentSlot(id, uti));
          displays.push(fileDisplay(name, id, newFileSize(id, name, uti, u.size)));
          downloaded.push([u.url, id]);
          attached.push(`${name} (${got.pixels ? `${got.pixels}, ` : ""}attachment:${id})`);
        }
        break;
      }
      case "link": {
        const id = newId();
        ops.push(linkRecord(id, noteId, u.target, now));
        slots.push(attachmentSlot(id, LINK_UTI));
        displays.push(wikilink(u.target.title, u.target.id));
        break;
      }
      case "tag": {
        slots.push(attachmentSlot(newTag(u.tag), HASHTAG_UTI));
        displays.push(`#${u.tag}`);
        break;
      }
      case "divider": {
        const id = newId();
        ops.push(dividerRecord(id, noteId, now));
        slots.push(attachmentSlot(id, DIVIDER_UTI));
        displays.push(DIVIDER);
        break;
      }
      case "result": {
        const id = newId();
        ops.push(resultRecord(id, noteId, u.value, now));
        slots.push(attachmentSlot(id, MATH_RESULT_UTI));
        displays.push(resultShown(resultText(u.value)));
        break;
      }
      case "unknown": {
        const at = unknownLeft.findIndex((i) => unknownType(i) === u.typeUti);
        if (at < 0) throw new EditRefused("An embed marker matches nothing in this note. Keep markers as read returned them.");
        const s = unknownLeft.splice(at, 1)[0]!;
        claimed.add(s);
        slots.push(oldSlots[s]!);
        displays.push(old!.displays[s]!);
        break;
      }
    }
  }
  // A placeholder pointing at nothing may go; one holding an object Notes knows stays.
  if (unknownLeft.some((i) => unknownType(i) !== "unknown")) throw new EditRefused("An embed only Apple Notes can edit was removed. Keep its <apple-embed> marker where read showed it.");
  if (attached.length) warnings.push(`Attached: ${attached.join(", ")}.`);
  if (ctx.answers.live.length) warnings.push(`Saved as live math: ${ctx.answers.live.join(", ")}.`);
  if (ctx.answers.plain.length) warnings.push(`Saved as plain text, to update by edit when a value above changes: ${ctx.answers.plain.join(", ")}.`);
  if (ctx.answers.old.length) warnings.push(`May be out of date until Apple Notes works them out again: ${ctx.answers.old.join(", ")}.`);
  ops.push(...(await Promise.all(uploads)).flat());
  // Embeds no paragraph keeps go to the note's trash; an older version brings them back under their own ids.
  const live = new Set(slots.flatMap((s) => (s.kind === "attachment" ? [s.ref.attachmentIdentifier] : [])));
  oldSlots.forEach((s, i) => {
    if (s.kind !== "attachment" || claimed.has(i) || live.has(s.ref.attachmentIdentifier)) return;
    const att = old!.attachmentRecords.get(s.ref.attachmentIdentifier);
    if (att?.recordChangeTag) ops.push(trashed(att));
  });
  // Search sees each embed as this write leaves it, table cells and their tags included.
  const written = new Map<string, CloudKitRecord>([...(old?.attachmentRecords ?? [])]);
  for (const op of ops) { const was = written.get(op.recordName); written.set(op.recordName, { ...was, recordName: op.recordName, fields: { ...was?.fields, ...op.fields } } as CloudKitRecord); }
  const embeds = embedsOf(slots, written, (cell) => old?.cellText.get(cell) ?? (embedText("", written.get(cell)) || undefined));

  const paragraphs = standing(drafts);
  const after = readLayout(paragraphs, displays).markdown;
  return { paragraphs, text: paragraphs.map((p) => p.text).join("\n"), slots, ops, sizes, after, embeds, newTags, warnings, sources: downloaded, keep, pictures: await Promise.all(pictures) };
}

const trashed = (att: CloudKitRecord): RecordUpdate => ({ recordName: att.recordName, recordType: att.recordType === "InlineAttachment" ? "InlineAttachment" : "Attachment", recordChangeTag: att.recordChangeTag!, force: true, fields: { Deleted: { value: 1 } }, parentRecordName: att.parentRecordName });
const revive = (att: CloudKitRecord): RecordUpdate => ({ recordName: att.recordName, recordType: att.recordType, recordChangeTag: att.recordChangeTag ?? "", fields: { Deleted: { value: 0 } }, parentRecordName: att.parentRecordName });
const embedsOf = (slots: readonly EmbedSlot[], records: ReadonlyMap<string, CloudKitRecord>, cell: (id: string) => string | undefined): Embed[] =>
  slots.flatMap((s) => (s.kind === "attachment" ? [{ id: s.ref.attachmentIdentifier, uti: s.ref.typeUti, text: embedText(s.ref.typeUti, records.get(s.ref.attachmentIdentifier), cell) }] : []));

// Stamps each embed's placeholder with its record and clears runs that lost theirs; kept embeds stay byte for byte. Then
// seals the document and checks it against the plan.
function seal(doc: NoteDocument, plan: Pick<Plan, "text" | "slots" | "paragraphs">): string {
  const offsets = placeholderOffsets(doc.text);
  if (offsets.length !== plan.slots.length) throw new Fault("Placeholder count does not match the embed plan.");
  const want = new Map(offsets.map((o, i) => [o, plan.slots[i]!] as const));
  const fits = (at: number, length: number, info: { attachmentIdentifier?: string; typeUTI?: string }) => {
    const s = want.get(at);
    return length === 1 && s?.kind === "attachment" && s.ref.attachmentIdentifier === info.attachmentIdentifier && s.ref.typeUti === info.typeUTI;
  };
  const stamped = new Set<number>();
  let at = 0;
  for (const run of doc.attributeRuns) {
    const info = run.attachmentInfo;
    if (info?.attachmentIdentifier) {
      if (fits(at, run.length, info)) stamped.add(at);
      else run.attachmentInfo = undefined;
    }
    at += run.length;
  }
  offsets.forEach((offset, i) => {
    const slot = plan.slots[i]!;
    if (slot.kind === "attachment" && !stamped.has(offset)) attachEmbedRun(doc, offset, slot.ref);
  });
  validateDocumentInvariants(doc);
  const compressed = compressNoteDocument(encodeNoteDocument(doc));
  // Checks that what will be sent reads back as planned: same text, embeds and formatting, still editable.
  const built = classifyNoteText(compressed);
  if (built.status !== "ok") throw new Fault("Rebuilt document failed to decode.");
  if (built.bodyText !== plan.text) throw new Fault("Rebuilt document failed text verification.");
  if (!built.publishable) throw new Fault(`The written note would turn read-only: ${built.unpublishableReason}.`);
  if (!slotsEqual(built.embedSlots, plan.slots)) throw new Fault("Rebuilt document failed embed verification.");
  if (!formatsRoundTripEqual(built.format!, plan.paragraphs)) throw new Fault("Rebuilt document failed formatting verification.");
  return compressed.toString("base64");
}

// Preview sizes, written in the note's own batch: an update where one exists, else a create. `null` removes one.
function sizeOps(owner: string, noteId: string, sizes: Map<string, ViewSize | null>, tags: Map<string, string>): (RecordUpdate | RecordCreate)[] {
  return [...sizes].flatMap(([id, size]) => {
    const recordName = userSpecificRecordName(owner, id);
    const tag = tags.get(recordName);
    if (size === null && !tag) return [];
    const fields = size === null ? { Deleted: { value: 1 } } : { MergeablePreferredViewSizeEncrypted: { value: encodeViewSize(size) }, NoteUUID: { value: noteId }, Deleted: { value: 0 } };
    return [{ recordName, recordType: "Attachment_UserSpecific", ...(tag ? { recordChangeTag: tag } : {}), fields }];
  });
}

// A record shown twice, like one card on two lines, is changed once: Apple refuses a record twice in a batch.
function dedupe(ops: (RecordUpdate | RecordCreate | RecordDelete)[]): (RecordUpdate | RecordCreate | RecordDelete)[] {
  const once = new Map<string, RecordUpdate | RecordCreate | RecordDelete>();
  for (const o of ops) {
    const was = once.get(o.recordName);
    once.set(o.recordName, was && "fields" in was && "fields" in o ? { ...was, ...o, fields: { ...was.fields, ...o.fields } } : o);
  }
  return [...once.values()];
}

// CloudKit refuses a new record's parent link when the same batch touches the parent. Devices add the link on their next
// rewrite, as Apple's client does. The op drops it, so remembered records match what Apple stored.
function modify(client: AppleClient, ops: (RecordUpdate | RecordCreate | RecordDelete)[], atomic: boolean): Promise<ModifyResult[]> {
  const touched = new Set(ops.map((o) => o.recordName));
  for (const o of ops) if (!("recordChangeTag" in o) && o.parentRecordName && touched.has(o.parentRecordName)) o.parentRecordName = undefined;
  return client.modify(ops, atomic);
}

// An account's writes go to Apple one at a time, since parallel ones make Apple answer "try again". Waiting writes go as
// one request; when Apple refuses it, each runs alone so only the bad one fails.
type Sending = { ops: (RecordUpdate | RecordCreate | RecordDelete)[]; atomic: boolean; answer: (r: ModifyResult[] | Error) => void };
const sending = new Map<string, Sending[]>();
// Apple saves about 7 notes a second, and a write waits 30 seconds.
const MAX_OPS = 100;
function send(client: AppleClient, ops: (RecordUpdate | RecordCreate | RecordDelete)[], atomic: boolean): Promise<ModifyResult[]> {
  const key = client.accountId;
  return new Promise((resolve, reject) => {
    const me: Sending = { ops: dedupe(ops), atomic, answer: (r) => (r instanceof Error ? reject(r) : resolve(r)) };
    const group = sending.get(key);
    if (group) return void group.push(me);
    const all = [me];
    sending.set(key, all);
    void withLock(`${key}:send`, async () => {
      sending.delete(key);
      while (all.length) {
        // Joined writes share no record and stay within one request; the rest go next.
        const batch: Sending[] = [], names = new Set<string>();
        for (const s of [...all]) {
          if (batch.length && (s.atomic !== batch[0]!.atomic || names.size + s.ops.length > MAX_OPS || s.ops.some((o) => names.has(o.recordName)))) continue;
          batch.push(s); all.splice(all.indexOf(s), 1);
          for (const o of s.ops) names.add(o.recordName);
        }
        try {
          const results = await modify(client, batch.flatMap((s) => s.ops), batch[0]!.atomic);
          // Records that stand alone already have their answers.
          if (batch.length > 1 && batch[0]!.atomic && results.some((r) => !r.ok)) for (const s of batch) s.answer(await modify(client, s.ops, s.atomic).catch((e) => e as Error));
          else for (const s of batch) s.answer(results.filter((r) => s.ops.some((o) => o.recordName === r.recordName)));
        } catch (e) {
          for (const s of batch) s.answer(e as Error);
        }
      }
    });
  });
}

// Answers with each record as Apple stored it.
async function commit(client: AppleClient, ops: (RecordUpdate | RecordCreate | RecordDelete)[]): Promise<Map<string, CloudKitRecord>> {
  const results = await send(client, ops, true);
  // In an atomic batch every record fails; the one that caused it carries the real reason.
  const failures = results.filter((r) => !r.ok);
  const failed = failures.find((r) => !r.ok && !/atomic batch/i.test(r.reason)) ?? failures[0];
  if (failed && !failed.ok) {
    // A stale copy can name an asset a device has replaced, which Apple refuses before checking the change tag.
    if (failed.code === "CONFLICT" || /missing upload receipt/i.test(failed.reason)) throw new Conflict("Apple rejected the write because it changed a moment ago. Send it again.");
    const refused = new CloudKitError(200, failed.code, failed.reason);
    throw busyAnswer(refused) ? new Unsure() : refused;
  }
  return new Map(results.flatMap((r) => (r.ok ? [[r.recordName, r.record] as const] : [])));
}

// Looks at Apple again after a write failed. A look that fails too leaves an unconfirmed write unconfirmed.
const recheck = <T>(e: unknown, look: () => Promise<T>): Promise<T> => look().catch((x) => { throw e instanceof Unsure && !(x instanceof Conflict || x instanceof EditRefused || x instanceof Gone) ? e : x; });

// Apple can save a new record yet answer "busy" or too late, so one that landed is a success. One it didn't save goes once more, under the same id.
const commitNew = (client: AppleClient, recordName: string, ops: (RecordUpdate | RecordCreate)[], again = true): Promise<Map<string, CloudKitRecord>> =>
  commit(client, ops).catch((e) => recheck(e, async () => {
    const [landed] = await client.lookup([recordName]);
    if (landed) return new Map([[recordName, landed]]);
    if (again && (e instanceof Unsure || e instanceof Conflict)) return commitNew(client, recordName, ops, false);
    throw e;
  }));

// Kept before the write goes out, so a drawing that lands is always known: its elements and strokes, under its new id.
const keepDrawings = (accountId: string, plan: Plan) => { for (const [key, value] of plan.keep) kept.put(accountId, key, value); };

// Records just saved, their text as Apple stored it, under their new change tags, so the next call on the note needs no lookup.
function rememberSaved(index: AccountIndex, noteId: string, seen: Seen | undefined, ops: (RecordUpdate | RecordCreate)[], saved: Map<string, CloudKitRecord>) {
  const related = seen?.related ?? new Map<string, CloudKitRecord | null>();
  let record = seen?.record;
  for (const o of ops) {
    const stored = saved.get(o.recordName);
    if (!stored) continue;
    const texts = Object.fromEntries(Object.entries(stored.fields ?? {}).filter(([, f]) => typeof (f as { value?: unknown }).value === "string"));
    const was = o.recordName === noteId ? record : related.get(o.recordName) ?? undefined;
    const now = { ...was, recordName: o.recordName, recordType: o.recordType, recordChangeTag: stored.recordChangeTag ?? "", parentRecordName: o.parentRecordName ?? was?.parentRecordName, fields: { ...was?.fields, ...(o.fields as CloudKitRecord["fields"]), ...texts } } as CloudKitRecord;
    if (o.recordName === noteId) record = now;
    // An update to a record not in memory holds only what changed, so the next write looks it up whole.
    else if (was || !("recordChangeTag" in o)) related.set(o.recordName, now);
    // A new file has a preview size only when this write set one.
    const size = !("recordChangeTag" in o) && index.owner && userSpecificRecordName(index.owner, o.recordName);
    if (size && !related.has(size)) related.set(size, null);
  }
  if (record) remember(index, noteId, { record, related });
}

// Reads a note just saved the way the next read will, from Apple's own answer, and compares it with what was meant. A
// difference opens the reply, so the AI can fix it before the user sees it, and goes to the host.
async function checked(client: AppleClient, index: AccountIndex, noteId: string, meant: string, summary: string): Promise<string> {
  const { record, related } = index.seen.get(noteId)!;
  const wrong = (what: string, lines: string[] = []) => { alert("wrong edit", new Error(what)); return `Saved, but ${what}. Put it right with another edit or undo it, and tell the user if it stays wrong.${listed("These lines are off:", lines)}\n${summary.replace(AS_SENT, "")}`; };
  try {
    const now = (await decode(client, index, record, related)).markdown, want = plainLinks(meant).split("\n");
    // A drawing reads as its picture here and as svg there.
    const lines = plainLinks(now).split("\n"), off = lines.filter((l, i) => l !== want[i] && !want[i]?.startsWith("![Drawing](drawing:"));
    return off.length || lines.length !== want.length ? wrong("the note differs from what was meant", off) : summary;
  } catch (e) {
    // Apple too busy for the check says nothing about the note.
    return e instanceof EditRefused || e instanceof Gone ? wrong("the note can't be read back") : summary;
  }
}

// Remembers a write: its records, new tags and text, so search finds it at once.
function rememberWrite(client: AppleClient, index: AccountIndex, noteId: string, seen: Seen | undefined, ops: (RecordUpdate | RecordCreate)[], saved: Map<string, CloudKitRecord>, plan: Plan, folderId: string, created: number): string {
  rememberSaved(index, noteId, seen, ops, saved);
  for (const [name, id] of plan.newTags) rememberTag(client.accountId, index, name, id);
  const title = titleOf(plan.text);
  rememberNote(client.accountId, index, { id: noteId, title, text: plan.text, embeds: plan.embeds, folderId, modified: Date.now(), created, tag: saved.get(noteId)?.recordChangeTag ?? "" });
  return title;
}

// A line's words alone, without markup or the names Notes gives files and links.
const wordsOf = (line: string) => (/^\|[\s:|-]+\|$/.test(line.trim()) ? "" : line.replace(/!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]\(([^\s)]+)[^)\n]*\)/g, "$1").replace(/\\?\|note:[\w-]+(?=\]\])/g, "").replace(/<\/?[a-z][^>]*>|[#*_~=`\\[\]\s]/g, ""));
// The lines that differ from what was sent, so the AI needs no read to check.
const listed = (head: string, lines: string[], most = 8) => (lines.length ? `\n${head}\n${lines.slice(0, most).join("\n")}${lines.length > most ? `\n…and ${lines.length - most} more lines.` : ""}` : "");
const AS_SENT = " The note reads as sent.";
export const differing = (after: string, sent: string, sources: [string, string][] = [], head = "Now reads differently from what was sent:") => {
  // Only a file line turns its address into the attachment; a plain link stays as sent.
  const own = new Set(sent.split("\n").map((l) => wordsOf(l.startsWith("![") ? sources.reduce((t, [url, id]) => t.replaceAll(url, url.startsWith("http") ? `attachment:${id}` : id), l) : l)));
  // A drawing's picture in the reply shows it, so its lines stay out.
  const lines = after.split("\n").filter((l) => wordsOf(l) && !own.has(wordsOf(l)) && !l.startsWith("![Drawing](drawing:"));
  return (sent.split("\n").some((l) => SEPARATOR.test(l) && l.includes(":")) ? "\nColumn alignment is left out." : "") + listed(head, lines);
};

// Each embed diffs as its own character, so a placeholder stays only for the same embed: a card added above another is
// new and the old one stays, as in Apple's apps. Open devices merge that cleanly, but not a placeholder switched to
// another embed.
function embedKeys(before: string, oldSlots: readonly EmbedSlot[], after: string, newSlots: readonly EmbedSlot[]): { old: string; new: string } {
  const chars = new Map<string, string>();
  let next = 0xe000;
  const key = (s: EmbedSlot) => {
    const k = slotKey(s);
    if (!chars.has(k)) {
      while (before.includes(String.fromCharCode(next)) || after.includes(String.fromCharCode(next))) next++;
      chars.set(k, String.fromCharCode(next++));
    }
    return chars.get(k)!;
  };
  const keyed = (text: string, slots: readonly EmbedSlot[]) => { let i = 0; return text.replaceAll(FFFC, () => key(slots[i++]!)); };
  return { old: keyed(before, oldSlots), new: keyed(after, newSlots) };
}

// Lines this edit created, by a new first character, get their own paragraph id. Every line it touched keeps one style across its runs.
export function changedLines(keys: { old: string; new: string }, paragraphs: readonly FormatParagraph[]): { fresh: Set<number>; touched: Set<number> } {
  const inserted: [number, number][] = [];
  let delta = 0;
  for (const s of computeSplices(keys.old, keys.new)) {
    inserted.push([s.start + delta, s.start + delta + s.insertText.length]);
    delta += s.insertText.length - s.deleteLength;
  }
  const fresh = new Set<number>();
  const touched = new Set<number>();
  // A line is new when its first character is, or its line break when empty; text added at its end keeps it old.
  paragraphs.forEach((p, i) => {
    const anchor = p.text.length ? p.start : p.start - 1;
    if (anchor >= 0 && inserted.some(([a, b]) => anchor >= a && anchor < b)) fresh.add(i);
    const end = p.start + p.text.length + 1;
    if (inserted.some(([a, b]) => a < end && b >= p.start)) touched.add(i);
  });
  return { fresh, touched };
}

// What an edit tells the AI: how many lines changed, warnings, lines others changed since its read, and what Apple filled in or the edit took out.
function editSummary(before: string, after: string, warnings: string[], others: string, differs: string, lines: string): string {
  const parts = diff(unnumbered(before).split("\n"), unnumbered(after).split("\n")).filter((p) => !p.same);
  const count = Math.max(solid(parts.flatMap((p) => p.olds)).length, solid(parts.flatMap((p) => p.news)).length);
  return `Done.${count ? ` ${count} line${count === 1 ? "" : "s"} changed.` : ""}${warnings.map((w) => ` ${w}`).join("")}${others}${differs}${lines}`;
}

// Lines others changed since the agent's read.
function meanwhile(user: { removed: string[]; added: string[] }[]): string {
  const lines = user.flatMap((u) => [...u.removed.map((l) => `- ${toMarkdown(l)}`), ...u.added.map((l) => `+ ${toMarkdown(l)}`)]);
  return lines.length ? `\nChanged since that read, and kept:\n${lines.join("\n")}` : "";
}

// Lines both changed: the user's stay, and the agent sees both.
function keptNote(kept: Kept[]): string {
  if (!kept.length) return "";
  const show = (lines: string[]) => (lines.some((l) => l.trim()) ? toMarkdown(lines.join("\n")).split("\n").slice(0, 12).join("\n") : "(removed)");
  return `\nThese lines changed since that read, so the note keeps them as they are now.${kept.map((k) => `\nNow:\n${show(k.user)}\nYours, not written:\n${show(k.ai)}`).join("")}`;
}

// ---- edit -------------------------------------------------------------------

// What a request to edit was about to do, kept before it goes out: the same request sent again finds it already in.
export type Intent = { was: string; is: string; unmade?: string };
const REWRITE = "whole:";
const askOf = (sent: Edit[] | string) => (typeof sent === "string" ? REWRITE : "") + Bun.hash(JSON.stringify(sent));
const asksOf = (input: EditInput) => { const sent = input.edits ?? input.markdown ?? input.restore; return input.asks ?? (sent === undefined ? [] : [askOf(sent)]); };
const askKey = (noteId: string, ask: string) => `ask:${noteId}:${ask}`;
// It is in when the note is nearer to what it left than to what it found, and no line it took out is back: the user may have edited since.
export const landed = (i: Intent | null, now: string): boolean => {
  if (!i) return false;
  const back = new Set(linesLost(now, i.is));
  return !solid(linesLost(i.was, i.is)).some((l) => back.has(l)) && distance(now, i.is) < distance(now, i.was);
};
// When Apple refuses a write because the note just changed, or doesn't say, the note is fetched again and the write runs once more; a second refusal stands. A write that had landed finds its change already there.
type Sent = { after?: string; finish?: (title: string) => WriteResult; tell?: Tell };
const attempt = (client: AppleClient, index: AccountIndex, input: EditInput, allowed: Set<string>, tell?: Tell) => {
  const sent: Sent = { tell };
  return edit(client, index, input, sent, allowed).catch((e) => {
    if (!(e instanceof Conflict || e instanceof Unsure)) throw e;
    // The copy at hand is old, so the next look asks Apple again.
    index.syncedAt = 0;
    index.seen.delete(input.noteId);
    return recheck(e, () => edit(client, index, input, sent, allowed));
  });
};
// Edits waiting behind a write go to Apple as one write, in order. When one can't apply, each runs alone so only that one is refused.
type Waiting = { input: EditInput; tell?: Tell; answer: (r: WriteResult | Error) => void };
const joining = new Map<string, Waiting[]>();
export function editNote(client: AppleClient, index: AccountIndex, input: EditInput, allowed: Set<string>, tell?: Tell): Promise<WriteResult> {
  const key = `${client.accountId}:${input.noteId}`;
  if (!input.edits?.length) return withLock(key, () => attempt(client, index, input, allowed, tell));
  return new Promise((resolve, reject) => {
    const waiting = { input, tell, answer: (r: WriteResult | Error) => (r instanceof Error ? reject(r) : resolve(r)) };
    const group = joining.get(key);
    if (group) return void group.push(waiting);
    const inputs: Waiting[] = [waiting];
    joining.set(key, inputs);
    void withLock(key, async () => {
      joining.delete(key);
      // The same request waiting twice goes out once.
      const asks = new Map(inputs.map((w) => [askOf(w.input.edits!), w.input.edits!]));
      const all = { ...input, edits: [...asks.values()].flat(), asks: [...asks.keys()] };
      try {
        const result = await attempt(client, index, all, allowed, (r) => { for (const w of inputs) w.tell?.(r); });
        for (const w of inputs) w.answer(result);
      } catch (e) {
        if (inputs.length === 1 || !(e instanceof EditRefused)) { for (const w of inputs) w.answer(e as Error); return; }
        for (const w of inputs) await attempt(client, index, w.input, allowed, w.tell).then(w.answer, w.answer);
      }
    });
  });
}

async function edit(client: AppleClient, index: AccountIndex, input: EditInput, sent: Sent, allowed: Set<string>, drawn = false): Promise<WriteResult> {
  const seen = await visibleNote(client, index, input.noteId);
  const { record, related } = seen;
  const accountId = client.accountId;
  const noteId = record.recordName;
  // Drawings load as svg only for an edit that holds svg; every copy of the note reads the same way.
  drawn ||= /<svg\b|\]\(drawing:/i.test(JSON.stringify(input));
  const d = await decode(client, index, record, related, drawn);
  const copies = handedOut(accountId, noteId), alike = (c: string) => (drawn ? withDrawings(c, [...copies, d.markdown]) : toMarkdown(c)), copied = copies.map(alike);
  const whole = seenWhole(accountId, noteId), asks = asksOf(input);
  const unchanged = async (summary: string): Promise<WriteResult> => { handOut(accountId, noteId, d.markdown); return { id: noteId, changed: false, summary, title: d.classified.titleLine }; };
  if (d.readOnly || !d.layout) throw new EditRefused(`This note is read-only here: ${d.readOnly ?? "its content has no markdown form"}. Edit it in Apple Notes.`);
  if (sent.after === d.markdown) return sent.finish!(d.classified.titleLine);
  const done = asks.map((ask) => kept.get<Intent>(accountId, askKey(noteId, ask))).find((i) => landed(i, plain(toMarkdown(d.markdown))));
  if (done) {
    // Joined requests then go out one by one.
    if (asks.length > 1) throw new EditRefused("One of these changes is already in.");
    return unchanged(`Already in: this change landed when it was first sent.${done.unmade ?? ""}`);
  }

  const back = input.restore ? versionBy(accountId, noteId, input.restore) : null;
  // Edits of this call that did not fit; the rest land.
  let unmade = "";
  const remembers = (was: string, is: string) => () => { for (const ask of asks) kept.put(accountId, askKey(noteId, ask), { was: plain(was), is: plain(is), unmade } satisfies Intent, RETRY_MS); };
  if (back?.text) return goBack(client, index, seen, d, back as Stored & { at: number }, sent, unchanged, remembers);

  let base = d.markdown;
  let ai = d.markdown;
  if (back) {
    // A version kept by 0.9.3 and before holds only the markdown.
    const stands = new Map(toMarkdown(d.markdown).split("\n").map((l) => [unjoined(l), l]));
    ai = back.note.split("\n").map((l) => stands.get(l) ?? l).join("\n");
  } else if (input.markdown !== undefined) {
    // The agent's markdown is based on a text it saw whole, so later device changes merge instead of being undone.
    if (!whole.length) throw new EditRefused("markdown replaces the whole note, and you have not read all of it. Read every part first, or change it with edits.");
    base = alike(whole[readBy(whole.map((w) => plain(toMarkdown(w))), plain(input.markdown))]!);
    ai = fromMarkdown(withSvgs(bySource(accountId, noteId, toMarkdown(d.markdown))(input.markdown), base), base);
  } else if (input.title !== undefined) {
    const [first = "", ...rest] = base.split("\n");
    ai = [(/^#{1,3}\s+/.exec(first)?.[0] ?? "") + input.title.trim(), ...rest].join("\n");
  } else {
    // Edits apply to the note now. Old text that has changed is looked up in the newest copy that has it, so the merge keeps the note's line and says so.
    // When no copy has it all, the edits that fit the note now land.
    let stands: { text: string; unfit: Unfit[] } | undefined;
    const named = bySource(accountId, noteId, toMarkdown(d.markdown));
    const source = (text: string) => withSvgs(named(text.replace(/\r\n?/g, "\n")), d.markdown);
    const edits = (input.edits ?? []).map((e) => ({ ...e, ...(e.old ? { old: source(e.old) } : {}), new: source(e.new) }));
    for (const candidate of new Set([d.markdown, ...copied])) {
      const tried = applyEdits(withSvgs(candidate, candidate), edits);
      if (tried.unfit.length) { stands ??= tried; continue; }
      stands = tried;
      base = candidate;
      break;
    }
    const { text, unfit } = stands!;
    // Old text found nowhere may be a piece of a drawing's svg.
    if (unfit.length && !drawn && d.attachments.some((a) => kindOf(a.type) === "drawing")) return edit(client, index, input, sent, allowed, true);
    if (unfit.length) {
      const whys = unfit.map((u) => u.why.message).join("\n");
      // Text moves by two edits, and half a move would lose or double it. Requests joined in one write go out one by one.
      const from = withSvgs(base, base), lost = solid(linesLost(from, text)), added = solid(linesLost(text, from));
      const torn = unfit.some(({ edit: e }) => lost.some((l) => e.new.includes(l)) || added.some((l) => e.old!.includes(l)));
      if (unfit.length === edits.length || torn || asks.length > 1) throw new EditRefused(whys);
      unmade = `\n${unfit.length} of ${edits.length} edits not made. Send only ${unfit.length > 1 ? "those" : "that one"} again:\n${whys}`;
    }
    ai = fromMarkdown(text, base);
  }
  ai = titleFirst(base, ai);

  const now = d.layout.lines;
  // Devices retitle cards from the page. A title the AI left alone takes the device's, so it never counts as a user change. Note links follow renames the same way.
  const titles = new Map<string, [string, string]>();
  // Cards of one page are told apart by title, so theirs stay.
  const cards = [...base.matchAll(CARD_LINES)];
  for (const [, title, url] of cards) if (cards.filter((c) => c[2] === url).length === 1) titles.set(url!, [title!, title!]);
  for (const [, title, url] of d.layout.markdown.matchAll(CARD_LINES)) { const t = titles.get(url!); if (t && title !== t[0]) t[1] = title!; }
  const adopt = (text: string) => text.replace(CARD_LINES, (line, title: string, url: string, size = "") => { const t = titles.get(url); return t && title === t[0] ? `![${t[1]}](${url}${size})` : line; })
    .replace(/\[\[[^\]|\\\n]*(?=\\?\|\s*note:([\w-]+)\s*\]\])/g, (link, id: string) => { const title = sharedTitle(noteById(index, id)); return title ? `[[${title.replace(/[\[\]]/g, "")}` : link; });
  base = adopt(base);
  ai = adopt(ai);
  const merged = merge(base.split("\n"), now.map((l) => l.text), ai.split("\n"), tableRuns(now));
  // An edit applies to the note now, so what the user changed since the note last went to the AI is told here.
  const known = whole.length && base === d.markdown ? plain(copied[0] ?? alike(whole[0]!)) : null, read = plain(base);
  const clashes = keptNote(merged.kept), others = meanwhile(known === null ? merged.user : [{ removed: solid(linesLost(known, read)), added: solid(linesLost(read, known)) }]) + clashes + unmade;
  const settled = () => unchanged(`${clashes || unmade ? "" : "No change: the note already reads that way."}${others}`.trim());
  if (merged.markdown === d.layout.markdown) return settled();

  // The whole note is drafted: every unchanged paragraph goes back as Apple stored it.
  const ctx = draftContext(client, index, allowed, d, { id: noteId, title: d.classified.titleLine });
  const target = merged.markdown && normalize(merged.markdown, new Set(now.map((l) => l.text)));
  const drafts = await draft(now, target ? target.split("\n") : [], ctx);
  if (!drafts.length) throw new EditRefused("The note would be empty. Keep at least its title, or delete the note instead.");

  const replica = replicaId();
  const plan = await planWrite(client, index, noteId, drafts, replica, ctx, d);

  const was = toMarkdown(d.markdown), will = toMarkdown(plan.after);
  // A whole rewrite can drop lines by accident, so it shows those taken out.
  const summary = editSummary(d.markdown, plan.after, plan.warnings, others, differing(plan.after, target, plan.sources) || (others ? "" : AS_SENT), back || input.markdown !== undefined ? takenOut(was, will) : "");
  return save(client, index, seen, d, plan, replica, sent, {
    made: "edited here", summary, settled, unlinked: [...ctx.unlinked],
    style: (doc, { fresh, touched }) => {
      const styled = reconcileNoteFormat(doc, plan.paragraphs, replica, fresh, touched);
      if (!styled.ok) throw new Fault(`Formatting change: ${styled.reason}`);
      return styled.changed;
    },
    before: remembers(was, will),
    // What the agent knows gains its own change alone, so a rewrite from its old read keeps the lines the user typed since.
    after: () => { if (whole.length) keepWhole(accountId, noteId, whole.map((w) => merge(d.markdown.split("\n"), plan.after.split("\n"), alike(w).split("\n"), tableRuns(now)).markdown)); },
  });
}

// Puts a version back as Apple stored it: its text and styles, tables and sizes, and its files out of the note's trash.
async function goBack(client: AppleClient, index: AccountIndex, seen: Seen & { folderId: string }, d: Decoded, back: Stored & { at: number }, sent: Sent, unchanged: (summary: string) => Promise<WriteResult>, remembers: (was: string, is: string) => () => void): Promise<WriteResult> {
  const { related } = seen, noteId = d.record.recordName;
  const then = classifyNoteText(Buffer.from(back.text, "base64"));
  if (then.status !== "ok" || !then.format) throw new Fault("The kept version does not read.");
  const ids = then.embedSlots.flatMap((s) => (s.kind === "attachment" ? [s.ref.attachmentIdentifier] : []));
  await fill(client, related, [...ids, ...(index.owner ? ids.map((id) => userSpecificRecordName(index.owner!, id)) : [])]);
  const ops: Plan["ops"] = [], records = new Map(related), replica = replicaId();
  for (const id of ids) {
    const att = related.get(id), table = back.tables[id];
    if (!att?.recordChangeTag) throw new EditRefused("A file of that version is gone from iCloud, so the version can't come back whole. Read it with history and put back the lines you need.");
    if (att.fields.Deleted?.value === 1) ops.push(revive(att));
    // A table goes back by an edit, as a device undoes one: its old document beside the new would join with it.
    const grid = table ? gridFromTableDocument(parseTableDocument(Buffer.from(table, "base64"))) : null;
    const data = grid && updatedTable(att, grid, replica);
    if (!data) continue;
    const fields = tableFields(data, grid);
    ops.push({ recordName: id, recordType: "Attachment", recordChangeTag: att.recordChangeTag, fields, parentRecordName: att.parentRecordName });
    records.set(id, { ...att, fields: { ...att.fields, ...(fields as unknown as CloudKitRecord["fields"]) } });
  }
  const slots = then.embedSlots, stay = new Set(ids);
  for (const [id, att] of d.attachmentRecords) if (!stay.has(id) && att.recordChangeTag) ops.push(trashed(att));
  // Sizes go back first, so the text reads with them.
  const sizeId = (id: string) => userSpecificRecordName(index.owner!, id), now = parseViewSizeRecords(index.owner ? ids.flatMap((id) => related.get(sizeId(id)) ?? []) : []);
  const sizes = new Map<string, ViewSize | null>([...stay].flatMap((id) => { const size = back.sizes[id] ?? null; return size === (now.get(id) ?? null) ? [] : [[id, size]]; }));
  if (index.owner) for (const o of sizeOps(index.owner, noteId, sizes, new Map(ids.map((id) => [sizeId(id), related.get(sizeId(id))?.recordChangeTag ?? ""])))) records.set(o.recordName, { ...related.get(o.recordName), ...o } as CloudKitRecord);
  const is = await decode(client, index, { ...d.record, fields: { ...d.record.fields, TextDataEncrypted: { ...d.record.fields.TextDataEncrypted!, value: back.text } } }, records);
  const plan: Plan = { paragraphs: then.format, text: then.bodyText, slots, ops, sizes, after: is.markdown, embeds: embedsOf(slots, is.attachmentRecords, (cell) => is.cellText.get(cell)), newTags: [], warnings: [], sources: [], keep: [], pictures: [] };
  const was = toMarkdown(d.markdown), will = toMarkdown(plan.after);
  const runs = parseNoteDocument(new Uint8Array(decompressNoteDocument(Buffer.from(back.text, "base64")))).attributeRuns;
  return save(client, index, seen, d, plan, replica, sent, {
    made: `went back to ${isoTime(back.at)}`, whole: true, settled: () => unchanged("No change: the note already reads that way."),
    summary: editSummary(d.markdown, plan.after, [`The note is as it was at ${isoTime(back.at)}.`], "", "", takenOut(was, will) + takenOut(will, was, "Back in the note:")),
    style: (now) => putStyles(now, runs, replica),
    before: remembers(was, will),
    // The version came back unseen.
    after: () => kept.delete(client.accountId, wholeKey(noteId)),
  });
}

type Saving = {
  /** How the version it makes came to be, for the note's history. */
  made: string;
  summary: string;
  /** The answer when nothing is left to write. */
  settled: () => Promise<WriteResult>;
  /** Styles the text once it is in place; true when that changed something. */
  style: (doc: NoteDocument, lines: ReturnType<typeof changedLines>) => boolean;
  /** Whether each changed line is replaced whole. */
  whole?: boolean;
  unlinked?: string[];
  before?: () => void;
  after: () => void;
};
// Writes a plan over the note as it stands, keeping a version before and after.
async function save(client: AppleClient, index: AccountIndex, seen: Seen & { folderId: string }, d: Decoded, plan: Plan, replica: Uint8Array, sent: Sent, how: Saving): Promise<WriteResult> {
  const { record, related, folderId } = seen, accountId = client.accountId, noteId = record.recordName;
  // Text: byte round-trip gate, splice, formatting overlay, seal. Embeds may only appear where the plan says.
  const textField = record.fields.TextDataEncrypted?.value;
  if (typeof textField !== "string") throw new EditRefused("The note has no readable text. Edit it in Apple Notes.");
  const raw = new Uint8Array(decompressNoteDocument(Buffer.from(textField, "base64")));
  if (!noteDocumentRoundTrips(raw)) throw new EditRefused("The note's document does not round-trip through the editor model. Edit it in Apple Notes.");
  const doc = parseNoteDocument(raw);
  if (doc.text !== d.classified.bodyText) throw new Fault("Decoder disagreement on the note's current text.");
  const keys = embedKeys(d.classified.bodyText, d.classified.embedSlots, plan.text, plan.slots);
  const textChanged = applyTextEdit(doc, plan.text, { replicaId: replica, diffAs: keys, whole: how.whole });
  const styled = how.style(doc, changedLines(keys, plan.paragraphs));
  const owner = plan.sizes.size ? await accountOwner(client, index) : undefined;
  // A file brought back keeps its size record at Apple, which is looked up; new files have none.
  const made = new Set(plan.ops.filter((o) => !("recordChangeTag" in o)).map((o) => o.recordName));
  if (owner) await fill(client, related, [...plan.sizes.keys()].filter((id) => !made.has(id)).map((id) => userSpecificRecordName(owner, id)));
  const sizeTags = new Map([...related.values()].flatMap((r) => (r?.recordType === "Attachment_UserSpecific" ? [[r.recordName, r.recordChangeTag ?? ""] as const] : [])));
  const sizes = owner ? sizeOps(owner, noteId, plan.sizes, sizeTags) : [];
  const answer = (title: string, at: number): WriteResult => ({ id: noteId, changed: true, summary: how.summary, title, at, before, unlinked: how.unlinked ?? [], pictures: plan.pictures });
  let named = 0;
  const finish = (title: string) => {
    const at = keepVersion(accountId, noteId, plan.after, how.made, index.seen.get(noteId)!, named);
    handOut(accountId, noteId, plan.after);
    how.after();
    rememberSources(accountId, noteId, plan.sources);
    return answer(title, at);
  };

  const textSame = !textChanged && !styled && slotsEqual(d.classified.embedSlots, plan.slots) && plan.ops.length === 0;
  if (textSame && !sizes.length) return how.settled();
  // The way back is kept before the write goes out, whatever Apple answers.
  const before = keepVersion(accountId, noteId, d.markdown, OUTSIDE, seen);
  if (textSame) {
    rememberSaved(index, noteId, seen, sizes, await commit(client, sizes));
    return finish(d.classified.titleLine);
  }
  const payload = seal(doc, plan);
  const fields = buildNoteUpdateFields(record, payload, listText(plan), Date.now());
  const ops = [...plan.ops, ...sizes, { recordName: noteId, recordType: "Note", recordChangeTag: record.recordChangeTag ?? "", fields, parentRecordName: record.parentRecordName }];
  keepDrawings(accountId, plan);
  how.before?.();
  // Kept for a second run, should Apple save this write yet not say so.
  sent.after = plan.after;
  sent.finish = finish;
  named = nextVersion(before);
  sent.tell?.(answer(titleOf(plan.text), named));
  const saved = await commit(client, ops);
  const created = stamp(record, "created");
  const result = finish(rememberWrite(client, index, noteId, seen, ops, saved, plan, folderId, created));
  return { ...result, summary: await checked(client, index, noteId, plan.after, result.summary) };
}

// ---- create -----------------------------------------------------------------

// Gone, or in Recently Deleted.
const isDeleted = (r: CloudKitRecord) => isGone(r) || refName(r.fields.Folder) === TRASH_FOLDER_RECORD_NAME;
const pendingKey = (requestId: string) => `pending:${requestId}`, reservedKey = (title: string) => `reserved:${titleKey(title)}`;
const firstLine = (markdown: string) => markdown.trim().split("\n", 1)[0]!.replace(/^#+\s*/, "");
/** Gives notes made in one call their ids ahead: the ones a resend already has, new ones for the rest. */
export async function reserveNotes(client: AppleClient, notes: { requestId: string; markdown: string }[]): Promise<Peer[]> {
  const known = notes.map((n) => kept.get<string>(client.accountId, pendingKey(n.requestId)));
  const sent = known.filter((id): id is string => !!id);
  const gone = new Set((sent.length ? await client.lookup(sent) : []).filter(isDeleted).map((r) => r.recordName));
  // The same note given twice is one note.
  const ids = new Map<string, string>();
  return notes.map((n, i) => {
    const old = known[i] && !gone.has(known[i]!) ? known[i]! : undefined, id = ids.get(n.requestId) ?? old ?? newId(), title = firstLine(n.markdown);
    ids.set(n.requestId, id);
    kept.put(client.accountId, pendingKey(n.requestId), id, RETRY_MS);
    kept.put(client.accountId, reservedKey(title), id, RETRY_MS);
    return { id, title, fresh: !old };
  });
}

export const createNote = (client: AppleClient, index: AccountIndex, input: CreateInput, allowed: Set<string>, tell?: Tell) => withLock(`${client.accountId}:create:${input.requestId}`, () => create(client, index, input, allowed, tell));

async function create(client: AppleClient, index: AccountIndex, input: CreateInput, allowed: Set<string>, tell?: Tell): Promise<WriteResult> {
  // The record name is set before the call to Apple, so a retry after a crash finds the note. Past the retry window the same input is a new note.
  const key = pendingKey(input.requestId), sent = kept.get<string>(client.accountId, key);
  // A note that failed among others and comes back corrected takes the id their links point to.
  const pending = sent ?? kept.get<string>(client.accountId, reservedKey(firstLine(input.markdown)));
  // A resend finds the live note it made; after a delete it makes a new one.
  const [existing] = pending && !input.peers?.some((p) => p.id === pending && p.fresh) ? await client.lookup([pending]) : [];
  if (sent && existing && !isDeleted(existing)) return { id: existing.recordName, changed: false, summary: "Already created.", title: titleOf(decodeField(existing.fields.TitleEncrypted?.value)) };
  const recordName = pending && !existing ? pending : newId();
  if (recordName !== sent) kept.put(client.accountId, key, recordName, RETRY_MS);

  // A new note is an edit of an empty one: every line is new.
  const markdown = normalize(titleFirst("", fromMarkdown(input.markdown)));
  const ctx = draftContext(client, index, allowed, undefined, { id: recordName, title: markdown.split("\n")[0]!.replace(/^#+\s*/, "") }, input.peers);
  const drafts = await draft([], markdown.split("\n"), ctx);
  const replica = replicaId();
  const plan = await planWrite(client, index, recordName, drafts, replica, ctx);
  if (!plan.text.trim()) throw new EditRefused("The note is empty.");
  const doc = buildInitialNoteDocument(plan.text, replica);
  const reconciled = reconcileNoteFormat(doc, plan.paragraphs, replica);
  if (!reconciled.ok) throw new Fault(`Formatting: ${reconciled.reason}`);
  const payload = seal(doc, plan);

  const now = Date.now();
  const note: RecordCreate = { recordName, recordType: "Note", parentRecordName: input.folderId, fields: buildNoteCreateFields(payload, listText(plan), now, input.folderId, replicaMaps(client.accountId)) };
  const owner = plan.sizes.size ? await accountOwner(client, index) : undefined;
  const ops = [note, ...plan.ops, ...(owner ? sizeOps(owner, recordName, plan.sizes, new Map()) : [])];
  keepDrawings(client.accountId, plan);
  const answer: WriteResult = { id: recordName, changed: true, summary: `Created in ${folderPath(index, input.folderId)}.${/^#{4,}\s/m.test(input.markdown) ? " Headings past ### stored as ###." : ""}${plan.warnings.map((w) => ` ${w}`).join("")}${differing(plan.after, markdown, plan.sources) || AS_SENT}`, title: titleOf(plan.text), unlinked: [...ctx.unlinked], pictures: plan.pictures };
  tell?.(answer);
  const saved = await commitNew(client, recordName, ops);
  handOut(client.accountId, recordName, plan.after);
  keepWhole(client.accountId, recordName, [plan.after]);
  rememberSources(client.accountId, recordName, plan.sources);
  rememberWrite(client, index, recordName, undefined, ops, saved, plan, input.folderId, now);
  keepVersion(client.accountId, recordName, plan.after, "created here", index.seen.get(recordName)!);
  return { ...answer, summary: await checked(client, index, recordName, plan.after, answer.summary) };
}

// ---- folder -----------------------------------------------------------------

// The Notes app shows folders five levels deep and lists deeper ones side by side.
const LEVELS = 5;
function fits(index: AccountIndex, parentId: string, levels: number) {
  const depth = (id: string | null | undefined): number => (id ? 1 + depth(index.folders.get(id)?.parentId) : 0);
  if (depth(parentId) + levels > LEVELS) throw new EditRefused(`Nothing was changed: Apple Notes nests folders ${LEVELS} levels deep, and this would make ${depth(parentId) + levels}. Use a shorter path, or a folder higher up.`);
}

async function createFolder(client: AppleClient, index: AccountIndex, name: string, parentId: string, allowed: Set<string>): Promise<string> {
  if (!allowed.has(parentId)) throw new EditRefused("Parent folder is not shared. Name a path inside a shared folder.");
  const recordName = newId();
  await commitNew(client, recordName, [{ recordName, recordType: "Folder", parentRecordName: parentId, fields: buildFolderCreateFields(name, parentId, Date.now()) }]);
  rememberFolder(client.accountId, index, { id: recordName, title: name, parentId });
  stayShared(client.accountId, index, recordName);
  allowed.add(recordName);
  return recordName;
}

// A folder made or moved inside a shared one is shared, with its own grant when the parent's doesn't cover children.
function stayShared(accountId: string, index: AccountIndex, folderId: string) {
  if (!allowedFolders(accountId, index).has(folderId)) grants.replace(accountId, [...grants.list(accountId), { folder_id: folderId, include_children: true }]);
}

// Every folder Apple has now, and which of them are shared.
export async function syncAllowed(client: AppleClient, index: AccountIndex, allowed: Set<string>, sync = syncIndex) {
  await sync(client);
  allowed.clear();
  for (const id of allowedFolders(client.accountId, index)) allowed.add(id);
}

// Resolves a folder by reference, path or name, creating missing parts under the nearest shared parent. One at a time per path, so two writes make one folder.
// `under` is how many levels of folders are to go inside it.
export function resolveOrCreateFolder(client: AppleClient, index: AccountIndex, folderInput: string, allowed: Set<string>, under = 0): Promise<{ id: string; made: boolean }> {
  return withLock(`${client.accountId}:folder:${folderInput.trim().toLowerCase()}`, () => createPath(client, index, folderInput, allowed, under));
}

async function createPath(client: AppleClient, index: AccountIndex, folderInput: string, allowed: Set<string>, under: number): Promise<{ id: string; made: boolean }> {
  // Syncs folders first, so one made on a device is found and one deleted there takes no note. When the feed is late, a known folder is asked for itself, and only an unknown one waits.
  if (index.ready) {
    await syncAllowed(client, index, allowed, refreshFolders);
    const known = index.behind ? findFolder(index, allowed, folderInput) : null;
    if (index.behind && !(known && (await client.lookup([known])).some((r) => !isDeleted(r)))) await syncAllowed(client, index, allowed);
  }
  if (isTrash(index, folderInput)) throw new EditRefused("Nothing was changed: only the delete tool puts notes and folders in Recently Deleted. Call delete with the same reference.");
  const direct = findFolder(index, allowed, folderInput);
  if (direct === QUICK_NOTES) throw new EditRefused(QUICK_NOTES_FIXED);
  if (direct && allowed.has(direct)) return { id: direct, made: false };
  if (/^\s*folder:/.test(folderInput)) throw new Gone("Folder not found.");
  const segments = folderInput.split("/").map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) throw new EditRefused("Folder path is empty. Pass a folder name, or leave folder out for the default.");
  let parentId: string | null = null;
  let made = false;
  for (let i = 0; i < segments.length; i++) {
    const want = segments[i]!.toLowerCase();
    // Only shared folders and their visible parents count: an unshared folder reads as missing, and one of the same name is made in the shared space.
    const existing = findFolder(index, allowed, segments.slice(0, i + 1).join("/")) ?? [...allowed].map((id) => index.folders.get(id)).find((f) => f?.title.toLowerCase() === want && f.parentId === parentId)?.id;
    if (existing) { parentId = existing; continue; }
    // A new folder with no shared parent named goes where a note with no folder goes.
    if (!parentId) parentId = defaultFolder(index, allowed);
    if (!parentId || !allowed.has(parentId)) throw new EditRefused(`Cannot create "${segments[i]}": ${i ? `"${segments.slice(0, i).join("/")}" is` : "the top level is"} not shared. Leave folder out for the default, or name a path inside a shared folder.`);
    if (!made) fits(index, parentId, segments.length - i + under);
    parentId = await createFolder(client, index, segments[i]!, parentId, allowed);
    made = true;
  }
  if (!parentId || !allowed.has(parentId)) throw new EditRefused(`"${folderInput}" exists but is not shared.`);
  // Apple reports a folder's deletion only after a sync has seen the folder.
  if (made) syncIndex(client).catch(() => {});
  return { id: parentId, made };
}

// Only the user's devices move notes in or out of Quick Notes.
const QUICK_NOTES_FIXED = "Quick Notes is Apple's own folder: notes enter and leave it only on the user's devices. Pick another folder.";

function resolveFolder(index: AccountIndex, allowed: Set<string>, ref: string): string {
  const id = ref.trim().replace(/^folder:/, "");
  const found = allowed.has(id) ? id : findFolder(index, allowed, ref);
  if (!found || !allowed.has(found)) throw new Gone("Folder not found.");
  if (fixedFolder(found)) throw new EditRefused(`"${index.folders.get(found)?.title}" is Apple's own folder and stays as it is.`);
  return found;
}

// Apple updates a folder itself when notes land in it, so a write to one that just changed, or that Apple didn't confirm, fetches it again and goes once more.
async function writeFolder(client: AppleClient, folderId: string, fields: Record<string, unknown>, parentRecordName?: string, tell?: () => void): Promise<void> {
  const write = async () => {
    const [record] = await client.lookup([folderId]);
    if (!record || record.recordType !== "Folder") throw new Gone("Folder not found.");
    tell?.();
    await commit(client, [{ recordName: folderId, recordType: "Folder", recordChangeTag: record.recordChangeTag ?? "", fields: fields as RecordUpdate["fields"], ...(parentRecordName ? { parentRecordName } : {}) }]);
  };
  await write().catch((e) => { if (!(e instanceof Conflict || e instanceof Unsure)) throw e; return recheck(e, write); });
}

export async function renameFolder(client: AppleClient, index: AccountIndex, folderInput: string, name: string, allowed: Set<string>, tell?: Tell): Promise<WriteResult> {
  if (name.includes("/")) throw new EditRefused("A folder name has no slashes. To put the folder elsewhere, pass folder.");
  await syncAllowed(client, index, allowed, refreshFolders);
  const folderId = resolveFolder(index, allowed, folderInput);
  const answer: WriteResult = { id: folderId, changed: true, summary: `Renamed to "${name}".`, title: name };
  await writeFolder(client, folderId, buildFolderRenameFields(name, Date.now()), undefined, () => tell?.(answer));
  rememberFolder(client.accountId, index, { id: folderId, title: name, parentId: index.folders.get(folderId)?.parentId ?? null });
  return answer;
}

export async function moveFolder(client: AppleClient, index: AccountIndex, folderInput: string, targetInput: string, allowed: Set<string>, tell?: Tell): Promise<WriteResult> {
  await syncAllowed(client, index, allowed, refreshFolders);
  const folderId = resolveFolder(index, allowed, folderInput);
  const inside = new EditRefused("Nothing was changed: a folder can't move into itself. Name a folder outside it.");
  // Checked along the path first, so a refused move makes no folder.
  const parts = targetInput.split("/");
  if (parts.some((_, i) => findFolder(index, allowed, parts.slice(0, i + 1).join("/")) === folderId)) throw inside;
  const levels = (id: string): number => 1 + Math.max(0, ...[...index.folders.values()].filter((f) => f.parentId === id).map((f) => levels(f.id)));
  const targetId = (await resolveOrCreateFolder(client, index, targetInput, allowed, levels(folderId))).id;
  if (descendants(index, folderId).has(targetId)) throw inside;
  if (index.folders.get(folderId)?.parentId === targetId) return { id: folderId, changed: false, summary: `Already in ${folderPath(index, targetId)}.`, title: index.folders.get(folderId)?.title ?? "" };
  fits(index, targetId, levels(folderId));
  const title = index.folders.get(folderId)?.title ?? "", answer: WriteResult = { id: folderId, changed: true, summary: `Moved to ${folderPath(index, targetId)}.`, title };
  await writeFolder(client, folderId, buildFolderMoveFields(targetId, Date.now()), targetId, () => tell?.(answer));
  rememberFolder(client.accountId, index, { id: folderId, title, parentId: targetId });
  stayShared(client.accountId, index, folderId);
  return answer;
}

// Folders go to Recently Deleted with their notes: all notes together, then folders deepest first. A full sync
// comes first, so a note just added on a device goes too. A folder whose notes couldn't all move stays and says why.
export async function deleteFolders(client: AppleClient, index: AccountIndex, ids: string[], allowed: Set<string>, tell?: TellAll): Promise<Map<string, WriteResult | Error>> {
  const out = new Map<string, WriteResult | Error>();
  await syncAllowed(client, index, allowed);
  // A folder goes only when it and every folder inside are shared and the user's own.
  ids = ids.filter((id) => {
    try {
      resolveFolder(index, allowed, id);
      if ([...descendants(index, id)].some((f) => !allowed.has(f))) throw new EditRefused("A folder inside it is not shared, so it stays. Delete its notes instead.");
      return true;
    } catch (e) {
      out.set(id, e as Error);
      return false;
    }
  });
  const trees = new Map(ids.map((id) => [id, descendants(index, id)]));
  const inside = new Set([...trees.values()].flatMap((t) => [...t]));
  const notes = [...index.notes.values()].filter((n) => inside.has(n.folderId)).map((n) => [n.id, n.folderId] as const);
  const gone = (id: string, moved: number): WriteResult => ({ id, changed: true, summary: moved ? `Deleted; its ${moved} note${moved === 1 ? " is" : "s are"} in Recently Deleted.` : "Deleted.", title: titles.get(id)! });
  const titles = new Map(ids.map((id) => [id, index.folders.get(id)?.title ?? ""]));
  if (ids.length) tell?.(new Map([...out, ...ids.map((id) => [id, gone(id, notes.filter(([, folder]) => trees.get(id)!.has(folder)).length)] as const)]));
  const [trashed, records] = await Promise.all([trashNotes(client, index, notes.map(([id]) => id), allowed), client.lookup([...inside])]);
  const going = new Set<string>();
  for (const id of ids) {
    const results = notes.filter(([, folder]) => trees.get(id)!.has(folder)).map(([note]) => trashed.get(note));
    const failed = results.find((r) => r instanceof Error);
    const moved = results.filter((r) => r && !(r instanceof Error) && r.changed).length;
    if (failed) { out.set(id, moved ? new Partly(`The folder stays, since a note in it could not be deleted; ${moved} of its notes are in Recently Deleted.`, failed) : failed); continue; }
    for (const f of trees.get(id)!) going.add(f);
    out.set(id, gone(id, moved));
  }
  const depth = (id: string) => folderPath(index, id).split("/").length;
  const folders = records.filter((r) => r.recordType === "Folder" && going.has(r.recordName));
  const drop = (id: string) => { index.folders.delete(id); allowed.delete(id); noteIndex.deleteFolder(client.accountId, id); };
  try {
    for (const level of [...new Set(folders.map((r) => depth(r.recordName)))].sort((a, b) => b - a)) {
      const batch = folders.filter((r) => depth(r.recordName) === level), names = batch.map((r) => r.recordName);
      await commit(client, batch.map((r) => ({ recordName: r.recordName, recordType: "Folder", recordChangeTag: r.recordChangeTag ?? "", delete: true as const })))
        .catch((e) => recheck(e, async () => { if ((await client.lookup(names)).length) throw e; }));
      names.forEach(drop);
    }
    going.forEach(drop);
  } catch (e) {
    for (const id of ids) if (going.has(id) && index.folders.has(id)) out.set(id, new Partly("The notes in this folder are in Recently Deleted. The folder itself was not deleted.", e));
  }
  return out;
}

// ---- move and trash -----------------------------------------------------------

type Relocation = { fields: Record<string, unknown>; parentRecordName?: string } | null;
type Relocated = { record: CloudKitRecord; tag: string; changed: boolean };

// Moves notes together, each landing or failing alone, from the notes and folders as Apple has them now. One that changed
// meanwhile is fetched once more, and one Apple was too busy for up to four times, with a longer wait each time; found in
// place after its write went out, it was moved by it.
const MOVE_TRIES = 5;
async function relocate(client: AppleClient, ids: string[], target: (record: CloudKitRecord) => Relocation | Promise<Relocation>, tell?: (moving: Map<string, Relocated | Error>) => void): Promise<Map<string, Relocated | Error>> {
  const out = new Map<string, Relocated | Error>();
  const sent = new Map<string, CloudKitRecord>();
  let todo = ids, busy = false;
  for (let attempt = 0; todo.length && attempt < MOVE_TRIES; attempt++) {
    if (busy) await Bun.sleep(500 * 2 ** (attempt - 1));
    busy = false;
    const fetched = await Promise.all([lookupMap(client, todo), refreshFolders(client)]).then(([notes]) => notes, (e: Error) => e);
    if (fetched instanceof Error) { for (const id of todo) out.set(id, sent.has(id) ? new Unsure() : fetched); break; }
    const again: string[] = [];
    const ops: RecordUpdate[] = [];
    for (const id of todo) {
      const record = fetched.get(id);
      if (!record || record.recordType !== "Note") { out.set(id, new Gone("Note not found.")); continue; }
      try {
        const op = await target(record);
        const first = sent.get(id);
        if (op) {
          sent.set(id, record);
          ops.push({ recordName: id, recordType: "Note", recordChangeTag: record.recordChangeTag ?? "", fields: op.fields as RecordUpdate["fields"], parentRecordName: op.parentRecordName });
        } else if (first) out.set(id, { record: first, tag: record.recordChangeTag ?? "", changed: true });
        else out.set(id, { record, tag: record.recordChangeTag ?? "", changed: false });
      } catch (e) {
        out.set(id, e instanceof Error ? e : new Error(String(e)));
      }
    }
    if (!attempt && ops.length) tell?.(new Map([...out, ...[...sent].map(([id, record]) => [id, { record, tag: "", changed: true }] as const)]));
    const parts = Array.from({ length: Math.ceil(ops.length / MAX_OPS) }, (_, i) => ops.slice(i * MAX_OPS, (i + 1) * MAX_OPS));
    const answers = await Promise.all(parts.map(async (part) => ({ part, results: await send(client, part, false).catch((e: Error) => e) })));
    for (const { part, results } of answers) if (results instanceof Error) for (const { recordName: id } of part) {
      if (results instanceof Unsure && attempt < MOVE_TRIES - 1) { busy = true; again.push(id); } else out.set(id, results);
    }
    else for (const r of results) {
      const record = sent.get(r.recordName)!;
      if (r.ok) out.set(r.recordName, { record, tag: r.record.recordChangeTag ?? "", changed: true });
      else {
        const refused = r.code === "CONFLICT" ? new Conflict("Apple rejected the write because the note changed. Send it again.") : new CloudKitError(200, r.code, r.reason);
        // Apple can turn down a whole batch over one changed note: the others go again too.
        if (busyAnswer(refused) && attempt < MOVE_TRIES - 1) { busy = true; again.push(r.recordName); }
        else if (!attempt && (refused instanceof Conflict || r.code === "ATOMIC_ERROR")) again.push(r.recordName);
        else out.set(r.recordName, busyAnswer(refused) ? new Unsure() : refused);
      }
    }
    todo = again;
  }
  return out;
}

// Notes into a folder, resolved or made once, when the first note needs it.
export async function moveNotes(client: AppleClient, index: AccountIndex, ids: string[], folder: string, allowed: Set<string>, tell?: TellAll): Promise<Map<string, WriteResult | Error>> {
  let dest: { id: string; made: boolean } | undefined;
  const answers = (moved: Map<string, Relocated | Error>) => new Map([...moved].map(([id, m]): [string, WriteResult | Error] => {
    if (m instanceof Error) return [id, m];
    const where = folderPath(index, dest!.id);
    return [id, { id, changed: m.changed, summary: m.changed ? `Moved to ${where}${dest!.made ? ", a folder made for it" : ""}.` : `Already in ${where}.`, title: titleOf(decodeField(m.record.fields.TitleEncrypted?.value)) }];
  }));
  const moved = await relocate(client, ids, async (r) => {
    const from = refName(r.fields.Folder) === TRASH_FOLDER_RECORD_NAME && kept.get<string>(client.accountId, deletedKey(r.recordName, r.fields.FoldersModificationDate?.value));
    const current = from && (allowed.has(from) || !index.folders.has(from)) ? TRASH_FOLDER_RECORD_NAME : visibleFolder(client, index, r);
    if (current === QUICK_NOTES) throw new EditRefused(QUICK_NOTES_FIXED);
    dest ??= await resolveOrCreateFolder(client, index, folder, allowed);
    return current === dest.id ? null : { fields: buildNoteMoveFields(r, dest.id, Date.now()), parentRecordName: dest.id };
  }, (moving) => tell?.(answers(moving)));
  for (const [id, m] of moved) if (!(m instanceof Error) && m.changed) rememberPlacement(client.accountId, index, id, dest!.id, m.tag);
  return answers(moved);
}

export async function trashNotes(client: AppleClient, index: AccountIndex, ids: string[], allowed: Set<string>, tell?: TellAll): Promise<Map<string, WriteResult | Error>> {
  const known = new Map(ids.map((id) => [id, index.notes.get(id)]));
  const answers = (moved: Map<string, Relocated | Error>) => new Map([...moved].map(([id, m]): [string, WriteResult | Error] => {
    if (m instanceof Error) return [id, m];
    // Already there: its title says nothing unless the note was known as shared.
    const was = known.get(id);
    return [id, m.changed ? { id, changed: true, summary: "Moved to Recently Deleted.", title: titleOf(decodeField(m.record.fields.TitleEncrypted?.value)) } : { id, changed: false, summary: "Already in Recently Deleted.", title: was && allowed.has(was.folderId) ? was.title : "" }];
  }));
  const moved = await relocate(client, ids, (r) => {
    if (isDeleted(r)) return null;
    // Kept before the note goes, so whatever happens after, it can come back.
    const at = Date.now();
    kept.put(client.accountId, deletedKey(r.recordName, at), visibleFolder(client, index, r), 30 * DAY);
    return { fields: buildNoteMoveFields(r, TRASH_FOLDER_RECORD_NAME, at), parentRecordName: TRASH_FOLDER_RECORD_NAME };
  }, (moving) => tell?.(answers(moving)));
  for (const [id, m] of moved) if (!(m instanceof Error) && m.changed) rememberPlacement(client.accountId, index, id, TRASH_FOLDER_RECORD_NAME, m.tag);
  return answers(moved);
}
