import type { AppleClient } from "../apple/client";
import type { CloudKitRecord } from "../apple/codec/cloudkit";
import { classifyNoteRecord, isLocked, isGone, type OkNoteDecodeResult } from "../apple/codec/decodeNoteRecord";
import { decodeTableMarkdown, encodeTableDocument, gridFromTableDocument, parseTableDocument, roundTrippedTable, showCellEmbeds, tableEmbedIds, type CellEmbed, type FormattedCell } from "../apple/codec/decodeTableRecord";
import { b64, TRASH_FOLDER_RECORD_NAME } from "../apple/codec/encodeNoteRecord";
import { decodeAttachmentFilename, OBJECT_REPLACEMENT_CHARACTER as FFFC, parseAssetField, renderPlaceholders, type EmbedSlot } from "../apple/codec/noteAttachments";
import { PLAIN_STYLE, type FormatParagraph } from "../apple/codec/noteFormat";
import { HASHTAG_RE } from "../apple/codec/parseNoteMarkdown";
import { applyTableEdit } from "../apple/codec/tableEdit";
import { decodeViewSize, userSpecificRecordName, type ViewSize } from "../apple/codec/attachmentViewSize";
import { DIVIDER, DIVIDER_UTI, HASHTAG_UTI, kindOf, LINK_UTI, MATH_RESULT_UTI, mimeOf, sizesOf, TABLE_UTI, URL_PREVIEW_UTI, utiOfName } from "../apple/codec/uti";
import { calls, kept } from "../store";
import { cardDisplay, drawingLine, EditRefused, Fault, fileDisplay, formatEmbedMarker, type Edit } from "./edit";
import { linkTitle } from "./draft";
import { INVISIBLE_RE, readLayout, type Layout } from "./layout";
import { placement, noteById, refreshFolders, sharedTitle, stillReading, rememberMaps, rememberOwner, type AccountIndex, type Seen } from "./index";
import { allowedFolders } from "./scope";
import type { DrawJob, DrawReply, KeptDrawing } from "./drawing";
import { download, draw } from "./files";
import { linkTargetId, resultShown } from "./records";

export class NotFound extends Error {}
/** The note or folder named is gone or outside the shared folders. */
export class Gone extends NotFound {}
export class Conflict extends Error {}
/** A change that landed in part: the message says what did, the cause why the rest did not. */
export class Partly extends Error { constructor(done: string, cause: unknown) { super(done, { cause }); } }

export const PARALLEL_FETCHES = 12;
export const DAY = 24 * 60 * 60 * 1000;

type AttachmentInfo = { id: string; name: string; type: string };
export type ReadNote = {
  id: string; title: string; folderId: string; folder: string; modified: number; created: number; markdown: string;
  editable: boolean; reason?: string; attachments: AttachmentInfo[]; files: Map<string, CloudKitRecord>;
  /** Lines devices changed since this service's last write. */
  merged?: string;
  /** For a version: the files the note still has now. */
  still?: Set<string>;
};
/** A drawing just written, as a PNG. */
export type WriteResult = { id: string; changed: boolean; summary: string; title: string; /** The number its reference carries. */ read?: string; /** The version this edit made, and the one before it. */ at?: number; before?: number; /** [[Titles]] that name no shared note and stay plain text. */ unlinked?: string[]; /** Each drawing this write made, as PNG. */ pictures?: Uint8Array[] };
/** Hears what a change will answer once it is checked and about to go to Apple. */
export type Tell = (r: WriteResult) => void;
export type TellAll = (results: Map<string, WriteResult | Error>) => void;
/** A note made in the same call. A [[Title]] means it before any older note of that name, and waits as text until it has an id. */
export type Peer = { title: string; id: string; fresh?: boolean };
/** The whole note as it should read, edits on it, a time to bring it back to, or a new title. */
export type EditInput = { noteId: string; /** The number of the read it was made from. */ read?: string; markdown?: string; edits?: Edit[]; /** The requests these edits come from, when several were joined. */ asks?: string[]; restore?: string; title?: string };
export type CreateInput = { folderId: string; markdown: string; requestId: string; peers?: Peer[] };

export type Decoded = {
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

// One writer per note at a time in this process; Apple's change tag catches the rest.
const locks = new Map<string, Promise<unknown>>();
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (locks.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  locks.set(key, run);
  try {
    return await run;
  } finally {
    if (locks.get(key) === run) locks.delete(key);
  }
}

const utf8 = new TextDecoder();
export const decodeField = (v: unknown): string => (typeof v === "string" ? utf8.decode(Buffer.from(v, "base64")).replace(INVISIBLE_RE, "") : "");
export const refName = (field: unknown): string | undefined => (field as any)?.value?.recordName;
export const slotKey = (s: EmbedSlot) => (s.kind === "attachment" ? `${s.ref.attachmentIdentifier}|${s.ref.typeUti}` : `?|${s.typeUti ?? ""}`);
export const slotsEqual = (a: readonly EmbedSlot[], b: readonly EmbedSlot[]) => a.length === b.length && a.every((s, i) => slotKey(s) === slotKey(b[i]!));
export const attachmentSlot = (id: string, typeUti: string): EmbedSlot => ({ kind: "attachment", ref: { attachmentIdentifier: id, typeUti } });
// The agent's elements are kept under the drawing's id.
export const partsKey = (id: string) => `parts:${id}`;
// Stroke files are kept by checksum, so a drawing downloads at most once per change.
export const fileKey = (fields: Record<string, unknown> | undefined) => {
  const sum = ((fields?.PaperDatabase as { value?: { fileChecksum?: unknown } } | undefined)?.value)?.fileChecksum;
  return typeof sum === "string" ? `paperfile:${sum}` : undefined;
};
// Download links expire, so the record in memory is asked for again.
export const fileIn = async (client: AppleClient, att: CloudKitRecord, field: "PaperDatabase" | "FallbackImage") => {
  const [fresh] = await client.lookup([att.recordName]), asset = parseAssetField(fresh?.fields[field]);
  const bytes = asset ? await download(asset.downloadURL) : undefined;
  if (asset) calls.apple(client.accountId, "download", bytes ? "ok" : "none");
  return bytes;
};
export const strokeFile = async (client: AppleClient, att: CloudKitRecord | undefined) => {
  const key = fileKey(att?.fields), known = key ? kept.get<string>(client.accountId, key) : null;
  if (known) return new Uint8Array(Buffer.from(known, "base64"));
  const bytes = att && (await fileIn(client, att, "PaperDatabase"));
  if (bytes && key) kept.put(client.accountId, key, Buffer.from(bytes).toString("base64"));
  return bytes;
};
export async function readDrawing(client: AppleClient, id: string, att: CloudKitRecord | undefined): Promise<[string, string | null]> {
  // A missing, failed or unreadable file reads as a file this time; a later read tries again.
  const bytes = await strokeFile(client, att);
  if (!bytes) { console.warn(`[paper] ${id} stroke file missing or not downloaded`); return [id, null]; }
  const reply = await drawn(client.accountId, { id, bytes, kept: kept.get<KeptDrawing>(client.accountId, partsKey(id)) }).catch((e): DrawReply => { console.warn(`[paper] ${id} not read:`, e instanceof Error ? e.message : e); return { svg: null }; });
  return [id, "svg" in reply ? reply.svg : null];
}
// One drawing at a time for each account, so a heavy one holds up only its owner.
export const drawn = (accountId: string, job: DrawJob) => withLock(`${accountId}:draw`, () => draw(job));
// An address whose path ends like a file other than a web page is fetched even when the note already links it. A site's
// own name doesn't count: obsidian.md serves a page.
export const fileNamed = (url: string) => { const uti = utiOfName(url.replace(/^https?:\/\/[^/?#]*|[?#].*/g, "")); return !!uti && mimeOf(uti) !== "text/html"; };
// The size an embed shows: the stored one, else Apple's, large for all.
export const APPLE_SIZE: ViewSize = "large";
export const shownSize = (uti: string, stored?: ViewSize) => stored ?? (sizesOf(uti).length ? APPLE_SIZE : undefined);

// Each account's newest notes stay in memory, so the next read or write of one needs no fetch.
const SEEN_LIMIT = 100;
export function remember(index: AccountIndex, noteId: string, seen: Seen) {
  index.seen.delete(noteId);
  index.seen.set(noteId, seen);
  if (index.seen.size > SEEN_LIMIT) index.seen.delete(index.seen.keys().next().value!);
}

// Records looked up into `related`; one Apple doesn't have is kept as null, so it is asked for once.
export async function fill(client: AppleClient, related: Map<string, CloudKitRecord | null>, ids: Iterable<string>) {
  const missing = [...new Set(ids)].filter((id) => !related.has(id));
  if (!missing.length) return;
  for (const r of await client.lookup(missing)) related.set(r.recordName, r);
  for (const id of missing) if (!related.has(id)) related.set(id, null);
}

// A live note's folder inside the grant as it stands now; anything else reads as not found.
export function visibleFolder(client: AppleClient, index: AccountIndex, record: CloudKitRecord): string {
  const folderId = placement(index, record.recordName, refName(record.fields.Folder));
  const shared = !isGone(record) && allowedFolders(client.accountId, index).has(folderId);
  // Until every folder has arrived, one that is missing may be shared.
  if (!shared) throw index.ready || isDeleted(record) ? new Gone("Note not found.") : new EditRefused(stillReading(index));
  return folderId;
}

// A live note inside the grant: the copy last seen while the change feed says it stands, else fetched in one trip with its files, also when the feed is late.
export async function visibleNote(client: AppleClient, index: AccountIndex, noteId: string): Promise<Seen & { folderId: string }> {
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

export async function lookupMap(client: AppleClient, ids: string[]): Promise<Map<string, CloudKitRecord>> {
  return new Map((await client.lookup(ids)).map((r) => [r.recordName, r]));
}

export const zoneOwner = (record: CloudKitRecord): string | undefined => (record.fields.Folder?.value as any)?.zoneID?.ownerRecordName;
// The owner of the account's zone, from any note; it names note links and preview sizes.
export async function accountOwner(client: AppleClient, index: AccountIndex): Promise<string | undefined> {
  const any = index.owner ? undefined : index.notes.keys().next().value;
  if (any) { const [r] = await client.lookup([any]); rememberOwner(index, r && zoneOwner(r)); }
  return index.owner;
}

export function parseViewSizeRecords(records: CloudKitRecord[]): Map<string, ViewSize> {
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
export const wikilink = (title: string, target?: string) => `[[${title.replace(/[\[\]]/g, "")}${target ? `|note:${target}` : ""}]]`;

// A native note link shows as [[Title]]: the target's current title, else Apple's stored text.
function wikilinkText(index: AccountIndex, att: CloudKitRecord | undefined): string {
  const id = linkTargetId(decodeField(att?.fields.TokenContentIdentifierEncrypted?.value));
  const target = id ? noteById(index, id) : undefined;
  return wikilink(sharedTitle(target) || decodeField(att?.fields.AltTextEncrypted?.value) || "Untitled", target?.id);
}

// A table's stored document, when it has one.
export const tableBytes = (att: CloudKitRecord | undefined) => { const v = att?.fields.MergeableDataEncrypted?.value; return typeof v === "string" ? Buffer.from(v, "base64") : null; };

// The table as Apple stores it, tags and note links in its cells included.
export function currentGrid(att: CloudKitRecord | undefined): FormattedCell[][] {
  const bytes = tableBytes(att);
  try { return bytes ? gridFromTableDocument(parseTableDocument(bytes)) : []; } catch { return []; }
}

// A table edited to the new grid and checked both ways: its new document, or null when unchanged.
export function updatedTable(att: CloudKitRecord, grid: FormattedCell[][], replica: Uint8Array): string | null {
  const bytes = tableBytes(att);
  const doc = bytes && roundTrippedTable(bytes);
  if (!doc) throw new Fault("Table change: the table's document does not round-trip.");
  if (!applyTableEdit(doc, grid, replica)) return null;
  const encoded = encodeTableDocument(doc);
  if (!roundTrippedTable(encoded)) throw new Fault("Table change: the edited table failed its round-trip gate.");
  return encoded.toString("base64");
}

// A note link reads as its title, as a device shows it.
export const tableSummary = (grid: FormattedCell[][]) => grid.flat().map((c) => c.text.replace(/\[\[([^\]|\n]+)(?:\|[^\]\n]*)?\]\]/g, (_, title: string) => title.trim())).join("\n") + "\n";
export const tableFields = (data: string, grid: FormattedCell[][]) => ({ MergeableDataEncrypted: { value: data }, SummaryEncrypted: { value: b64(tableSummary(grid)) } });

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
export async function decode(client: AppleClient, index: AccountIndex, record: CloudKitRecord, related: Map<string, CloudKitRecord | null>, drawn = false): Promise<Decoded> {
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

// Slot indexes per paragraph, from the U+FFFC each paragraph holds.
export function slotsByParagraph(paragraphs: readonly FormatParagraph[]): number[][] {
  let slot = 0;
  return paragraphs.map((p) => {
    const out: number[] = [];
    for (const ch of p.text) if (ch === FFFC) out.push(slot++);
    return out;
  });
}

// Gone, or in Recently Deleted.
export const isDeleted = (r: CloudKitRecord) => isGone(r) || refName(r.fields.Folder) === TRASH_FOLDER_RECORD_NAME;
