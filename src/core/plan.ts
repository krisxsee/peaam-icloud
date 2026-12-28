import { type AppleClient, type RecordCreate, StorageFull, storageFull } from "../apple/client";
import type { CloudKitRecord, RecordUpdate } from "../apple/codec/cloudkit";
import { classifyNoteRecord } from "../apple/codec/decodeNoteRecord";
import { showCellEmbeds, type FormattedCell } from "../apple/codec/decodeTableRecord";
import { TRASH_FOLDER_RECORD_NAME } from "../apple/codec/encodeNoteRecord";
import { renderMarkdownTable } from "../apple/codec/markdownTable";
import { decodeAttachmentFilename, type EmbedSlot } from "../apple/codec/noteAttachments";
import type { FormatParagraph } from "../apple/codec/noteFormat";
import { codeScanner } from "../apple/codec/parseNoteMarkdown";
import { buildTableDocument } from "../apple/codec/tableSeed";
import type { ViewSize } from "../apple/codec/attachmentViewSize";
import { defaultSizeOf, DIVIDER, DIVIDER_UTI, HASHTAG_UTI, kindOf, LINK_UTI, PAPER_UTI, sizesOf, TABLE_UTI, URL_PREVIEW_UTI, utiOfName } from "../apple/codec/uti";
import { kept } from "../store";
import { allowedFolders } from "./scope";
import { deletedKey } from "./versions";
import { cardDisplay, drawingLine, EditRefused, Fault, fileDisplay, label, LIST_ITEM, ROW, svgId, withSize } from "./edit";
import { asLink, standing, linkPin, linkTitle, type Draft, type DraftContext, type Use } from "./draft";
import { INVISIBLE_RE, readLayout } from "./layout";
import { titleKey, embedText, folderPath, noteById, refreshIndex, rememberMaps, replicaMaps, syncIndex, tagKey, wordsKey, type AccountIndex, type Embed, type NoteMeta, type ReplicaMaps } from "./index";
import type { KeptDrawing } from "./drawing";
import { gate, Late } from "./worker";
import { pdfWords, placedPicture } from "./files";
import { drawingPng } from "./preview";
import { copyRecords, dividerRecord, fileRecords, paperRecord, hashtagListRecord, hashtagRecord, linkRecord, newId, standardTag, tableRecord, uploadFile, urlPreviewRecord, type AttachmentSource, type LinkTarget, type Upload } from "./records";
import { fetchAddress, type Fetched } from "./web";
import { APPLE_SIZE, Conflict, type Decoded, PARALLEL_FETCHES, type Peer, accountOwner, attachmentSlot, cellWithEmbeds, currentGrid, decodeField, drawn, fileIn, fileKey, fileNamed, lookupMap, partsKey, readDrawing, refName, shownSize, slotsByParagraph, storedCells, strokeFile, tableFields, tableSummary, updatedTable, visibleNote, wikilink } from "./note";

/** A shared note's attachment as a source for create or edit. `visible` settles once its note is known to be shared. */
async function attachmentSource(visible: Promise<unknown>, attachmentId: string, attachment: CloudKitRecord, medias: Promise<Map<string, CloudKitRecord>>): Promise<{ name: string; uti: string; source: AttachmentSource; unnamed: boolean }> {
  await visible.catch(() => { throw new EditRefused(`No shared file matches attachment:${attachmentId}. Use a file marker from read.`); });
  if (attachment.recordType !== "Attachment" && attachment.recordType !== "InlineAttachment") throw new EditRefused("That marker is not a file. Use a file marker from read.");
  const uti = (attachment.fields.UTI?.value as string) ?? "public.data";
  const name = decodeAttachmentFilename(attachment.fields.TitleEncrypted, attachmentId, uti);
  const mediaId = refName(attachment.fields.Media);
  const media = mediaId ? (await medias).get(mediaId) : undefined;
  if (mediaId && !media) throw new EditRefused("The source file's data cannot be fetched. Use another file marker from read, or tell the user.");
  // No stored title: the copy reads under its new record id, so the snapshot must too.
  return { name, uti, source: { attachment, ...(media ? { media } : {}) }, unnamed: !attachment.fields.TitleEncrypted };
}

// A note this service put in Recently Deleted from a folder that is still shared, or gone since, lends its files as a shared note does.
async function deletedHere(client: AppleClient, index: AccountIndex, noteId: string): Promise<boolean> {
  const [r] = await client.lookup([noteId]).catch(() => []);
  const from = r && refName(r.fields.Folder) === TRASH_FOLDER_RECORD_NAME && kept.get<string>(client.accountId, deletedKey(noteId, r.fields.FoldersModificationDate?.value));
  return !!from && (allowedFolders(client.accountId, index).has(from) || !index.folders.has(from));
}

// The text a device's note list shows: tags and links as their text, files left out.
export const listText = (plan: Plan) => { let i = 0; return plan.text.replace(/\uFFFC/g, () => { const s = plan.slots[i++]; return s?.kind === "attachment" && kindOf(s.ref.typeUti) === "other" ? plan.embeds.find((e) => e.id === s.ref.attachmentIdentifier)?.text ?? "" : ""; }); };

/** Everything a write sends: paragraphs, embeds, the records behind them, and what the next read shows. */
export type Plan = {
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
  /** Some words came as inline code, which Notes has no style for. */
  code?: boolean;
  /** The new id of each web address turned into a file, file copied and drawing replaced. */
  sources: [string, string][];
  /** Web addresses that stayed links. */
  missed: string[];
  /** What the service keeps beside the write: each drawing's elements and strokes, each PDF's words. */
  keep: [string, unknown][];
  /** Each drawing this write made, as PNG. */
  pictures: Uint8Array[];
};

// Line one is the title on a new note, or when it was before. A changed first line of plain text or a heading becomes the title; a list, quote, code or table stays.
export function titleFirst(base: string, markdown: string): string {
  const lines = markdown.split("\n");
  const was = base.split("\n")[0];
  if (lines[0] === was || (base && !/^#\s/.test(was ?? ""))) return markdown;
  if (LIST_ITEM.test(lines[0]!) || ROW.test(lines[0]!) || codeScanner()(lines[0]!) || /^\s*>/.test(lines[0]!)) return markdown;
  lines[0] = `# ${lines[0]!.replace(/^\s*#{1,6}\s+/, "")}`;
  return lines.join("\n");
}

// `self` is the note being written: [[its own title]] links to it, even during create.
export function draftContext(client: AppleClient, index: AccountIndex, allowed: Set<string>, d?: Decoded, self?: { id: string; title: string }, peers: Peer[] = []): DraftContext {
  const bySlot = d ? slotsByParagraph(d.classified.format ?? []) : [];
  const unlinked = new Set<string>();
  const cardsByUrl = new Map<string, number[]>();
  d?.classified.embedSlots.forEach((s, i) => {
    if (s.kind !== "attachment" || s.ref.typeUti !== URL_PREVIEW_UTI) return;
    const url = decodeField(d.attachmentRecords.get(s.ref.attachmentIdentifier)?.fields.URLStringEncrypted?.value);
    if (url) cardsByUrl.set(url, [...(cardsByUrl.get(url) ?? []), i]);
  });
  // A folder made inside a shared one while this call ran, as another chat moves notes there, is shared too.
  let now = { folders: -1, shared: allowed };
  const shared = (folderId: string) => {
    if (now.folders !== index.folders.size) now = { folders: index.folders.size, shared: allowedFolders(client.accountId, index) };
    return now.shared.has(folderId);
  };
  const visible = (n: NoteMeta | undefined) => n && (allowed.has(n.folderId) || shared(n.folderId)) ? n : undefined;
  let byTitle: Map<string, NoteMeta[]> | undefined;
  let synced = false;
  return {
    tagsReady: index.ready,
    unlinked,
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
/** What a write has gathered so far, for each embed to add its own to. */
type Writing = Omit<Awaited<ReturnType<typeof gather>>, "warnings"> & Omit<ReturnType<typeof claim>, "foreignIds"> & ReturnType<typeof sizing> & ReturnType<typeof tagging> &
  Pick<Plan, "slots" | "ops" | "sizes" | "warnings" | "code" | "keep"> & {
    client: AppleClient; noteId: string; replica: Uint8Array; old?: Decoded; oldSlots: readonly EmbedSlot[]; now: number; versionMap: ReplicaMaps["attachments"];
    /** What each embed reads as, beside its slot. */
    displays: string[];
    uploads: Promise<(RecordCreate | RecordUpdate)[]>[];
    pictures: Promise<Uint8Array>[];
    /** Files copied from other notes, by their new ids. */
    copies: { id: string; source: AttachmentSource }[];
    /** Files an earlier edit removed that this one brings back. */
    revived: Set<string>;
    /** Each address or file id sent, with the id of the file it became. */
    downloaded: [string, string][];
    /** Files the reply names as attached. */
    attached: string[];
    /** The id for a file from the web: the one an earlier run of this write gave the same address, while the note doesn't hold it. */
    fileId: (u: Use & { kind: "address" }) => string;
  };

/** Which of the note's embeds each use takes over. */
function claim(uses: Use[], oldSlots: readonly EmbedSlot[], old?: Decoded) {
  const ownSlot = new Map<string, number>();
  oldSlots.forEach((s, i) => { if (s.kind === "attachment") ownSlot.set(s.ref.attachmentIdentifier, i); });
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
  // The line that keeps the file's name keeps the file, so one under a new name is its copy.
  const renamed = (u: Use) => u.kind === "file" && u.name !== label(old?.attachments.find((a) => a.id === u.id)?.name ?? "");
  for (const u of uses.toSorted((a, b) => Number(renamed(a)) - Number(renamed(b)))) {
    if (u.kind !== "file") continue;
    const s = ownSlot.get(u.id);
    if (s !== undefined && !claimed.has(s)) { claimed.add(s); claims.set(u, s); }
    else foreignIds.add(u.id);
  }
  return { claimed, claims, drawingClaims, foreignIds };
}

/** Fetches what the uses name: files of notes and web addresses. */
async function gather(client: AppleClient, index: AccountIndex, noteId: string, drafts: Draft[], uses: Use[], foreignIds: ReadonlySet<string>) {
  // Everything that needs a round trip starts at once: file lookups, their sources, web addresses.
  const fetched = new Map<Use & { kind: "address" }, Fetched<Upload>>();
  // Every address is fetched, even one the note already links, so a dead one stays a plain link and the reply says so.
  // One used twice downloads once.
  const addresses = [...Map.groupBy(uses.filter((u): u is Use & { kind: "address" } => u.kind === "address"), (u) => `${u.url}\n${u.alt.trim()}\n${u.photo}\n${!!u.size}`).values()];
  const loading = gate(PARALLEL_FETCHES);
  const probes = Promise.all(addresses.map((same) => loading(async () => {
    // Each file goes to Apple as soon as it is here, once for each place it takes.
    const got = await fetchAddress<Upload[]>(same[0]!.url, same[0]!.alt.trim() || undefined, !!same[0]!.photo, (file) => {
      const words = file.uti === "com.adobe.pdf" ? pdfWords(file.bytes) : undefined;
      return Promise.all(same.map(async () => ({ ...await uploadFile(client, file), words: await words })));
    }, fileNamed(same[0]!.url) ? false : same[0]!.size ? "any" : "data").catch((e): Fetched<Upload[]> => {
      if (storageFull(e)) throw new StorageFull(same[0]!.alt.trim() || same[0]!.url);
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
  const medias = lookupMap(client, [...new Set([...foreign.values()].flatMap((att) => refName(att.fields.Media) ?? []))]);
  medias.catch(() => {});
  for (const [id, att] of foreign) {
    const note = (att.fields.Note?.value as any)?.recordName as string | undefined;
    if (!note) continue;
    // This note's own file, brought back by a version or a marker, needs no second access check.
    if (!sourceNotes.has(note)) sourceNotes.set(note, note === noteId ? Promise.resolve() : visibleNote(client, index, note).catch(async (e) => { if (!(await deletedHere(client, index, note))) throw e; }));
    sources.set(id, attachmentSource(sourceNotes.get(note)!, id, att, medias));
  }
  for (const p of sources.values()) p.catch(() => {});
  await probes;
  // An address becomes what it serves: a page a card, a file an attachment, and one without a file's name a card when a size
  // asks for one. One that fails, or serves a page at a file's address, stays a plain link, and the reply gives the reason.
  const missed = [...fetched].flatMap(([u, got]) => (got.kind === "page" && (got.unreachable || fileNamed(u.url)) ? [[u, got.unreachable ?? got.note ?? "it serves a web page, not a file"] as const] : []));
  for (const d of drafts) for (const u of d.uses.toReversed()) if (missed.some(([m]) => m === u)) asLink(d, u as Use & { kind: "address" });
  const warnings: string[] = missed.length ? [`Kept as plain links, not attached: ${missed.map(([u, why]) => `${u.url} (${why})`).join("; ")}. Real addresses, looked up on the web, attach them; for a photo, a page showing it does too, as ![name](url "photo").`] : [];
  for (const [u, got] of fetched) if (got.kind === "page" && got.note && !missed.some(([m]) => m === u)) warnings.push(`Shown as a preview card: ${u.url} (${got.note}).`);
  return { fetched, foreign, sources, warnings, missed: missed.map(([u]) => u.url) };
}

// A size word sets a size the embed has, else Apple's default, or none for one with a single size.
const fitSize = (uti: string, size?: ViewSize): ViewSize | undefined => (!sizesOf(uti).length ? undefined : size && sizesOf(uti).includes(size) ? size : defaultSizeOf(uti));
function sizing(old: Decoded | undefined, sizes: Map<string, ViewSize | null>) {
  // A size word on a kept file or card writes only a changed size.
  const resize = (id: string, uti: string, display: string, size?: ViewSize): string => {
    const want = size && fitSize(uti, size);
    if (!want) return display;
    if (want !== shownSize(uti, old?.viewSizes.get(id))) sizes.set(id, want);
    return withSize(display, want);
  };
  const newFileSize = (id: string, uti: string, size?: ViewSize): ViewSize | undefined => {
    const want = fitSize(uti, size);
    if (want && want !== APPLE_SIZE) sizes.set(id, want);
    return want;
  };
  return { resize, newFileSize };
}

/** Makes tags, and what table cells hold. */
function tagging(index: AccountIndex, noteId: string, ctx: DraftContext, now: number, ops: Plan["ops"], newTags: Plan["newTags"]) {
  const cellLinks = new Map<string, LinkTarget | null>();
  /** What each tag and note link made in a table cell reads as. */
  const cellReads = new Map<string, string>();
  const newLink = (raw: string, table: string): string | null => {
    const target = cellLinks.get(raw);
    if (!target) return null;
    const id = newId();
    ops.push(linkRecord(id, noteId, target, now, table));
    cellReads.set(id, wikilink(target.title, target.id));
    return id;
  };
  // A new tag's record, plus the account-wide entry the first time the account sees that tag.
  const newTag = (tag: string, table?: string): string => {
    const id = newId();
    ops.push(hashtagRecord(id, noteId, tag, now, table));
    const name = standardTag(tag);
    if (!index.tags.has(tagKey(name)) && !newTags.some(([n]) => n === name)) {
      const listId = newId();
      ops.push(hashtagListRecord(listId, tag, now));
      newTags.push([name, listId]);
    }
    return id;
  };
  // A new or changed cell gets its #tags and note links made real.
  const cellTag = (tag: string, table: string) => { const id = newTag(tag, table); cellReads.set(id, `#${tag}`); return id; };
  const cellFor = async (cell: FormattedCell, table: string) => {
    for (const m of cell.text.matchAll(/\[\[([^\]\n]+)\]\]/g)) if (!cellLinks.has(m[1]!)) cellLinks.set(m[1]!, await ctx.link(m[1]!));
    return cellWithEmbeds(cell, index.ready ? (tag) => cellTag(tag, table) : null, (raw) => newLink(raw, table));
  };
  // Cells kept as stored stay; a link in any other is looked up, one after another, so a sync serves them all.
  const cellsFor = async (table: string, grid: FormattedCell[][], stored: (FormattedCell | undefined)[][] = []) => {
    const out: FormattedCell[][] = [];
    for (const [r, row] of grid.entries()) { const cells: FormattedCell[] = []; for (const [c, cell] of row.entries()) cells.push(stored[r]?.[c] ?? (await cellFor(cell, table))); out.push(cells); }
    return out;
  };
  return { newTag, cellReads, cellsFor };
}

// A table: the one in its place edited cell by cell, or a new one.
async function placeTable(w: Writing, u: Use & { kind: "table" }): Promise<void> {
  const { noteId, replica, old, oldSlots, now, versionMap, slots, displays, ops, cellReads, cellsFor } = w;
  let grid: FormattedCell[][];
  if (u.slot !== undefined) {
    const s = oldSlots[u.slot]!;
    const att = s.kind === "attachment" ? old!.attachmentRecords.get(s.ref.attachmentIdentifier) : undefined;
    if (!att || att.deleted || !att.recordChangeTag) throw new Conflict("A table in this note is missing or unreadable. Read the note again.");
    const current = currentGrid(att);
    grid = await cellsFor(att.recordName, u.grid, storedCells(u.grid, current, (id) => old!.cellText.get(id)));
    if (grid.some((row, r) => row.some((cell, c) => cell !== current[r]?.[c])) || grid.length !== current.length || grid[0]?.length !== current[0]?.length) {
      const table = updatedTable(att, grid, replica);
      if (table) {
        ops.push({ recordName: att.recordName, recordType: "Attachment", recordChangeTag: att.recordChangeTag, fields: tableFields(table, u.grid), parentRecordName: att.parentRecordName });
      }
    }
    slots.push(s);
  } else {
    const id = newId();
    grid = await cellsFor(id, u.grid);
    ops.push(tableRecord(id, noteId, buildTableDocument(grid, replica).toString("base64"), now, tableSummary(u.grid), versionMap));
    slots.push(attachmentSlot(id, TABLE_UTI));
  }
  if (grid.some((row) => row.some((cell) => cell.spans.some((s) => s.literal)))) w.code = true;
  displays.push(renderMarkdownTable(showCellEmbeds(grid, (id) => cellReads.get(id) ?? old?.cellText.get(id) ?? "")).replace(INVISIBLE_RE, ""));
}

// A file marker: the note's own file, one an earlier edit removed, or a copy of another note's.
async function placeFile(w: Writing, u: Use & { kind: "file" }): Promise<void> {
  const { client, noteId, old, oldSlots, slots, displays, ops, copies, sizes, revived, downloaded, attached, keep, claims, foreign, sources, resize, newFileSize } = w;
  const own = claims.get(u);
  if (own !== undefined) {
    const s = oldSlots[own]!;
    if (s.kind !== "attachment") throw new Error("A file slot lost its reference.");
    slots.push(s);
    const id = s.ref.attachmentIdentifier;
    const shown = shownSize(s.ref.typeUti, old!.viewSizes.get(id));
    displays.push(resize(id, s.ref.typeUti, fileDisplay((old?.attachments.find((a) => a.id === id)?.name ?? id), id, shown), u.size));
    return;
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
    const size = newFileSize(u.id, uti, u.size);
    if (size) sizes.set(u.id, size); // its old size record stays at Apple
    const url = uti === URL_PREVIEW_UTI ? decodeField(att.fields.URLStringEncrypted?.value) : "";
    displays.push(url ? cardDisplay(decodeField(att.fields.TitleEncrypted?.value) || url, url, size!) : fileDisplay(name, u.id, size));
    if (!url) attached.push(`${name} (attachment:${u.id})`);
    return;
  }
  const src = await sources.get(u.id)!;
  const id = newId();
  downloaded.push([u.id, id]);
  // A file added under another name takes it, with its own extension when the new one names none.
  const was = src.unnamed ? decodeAttachmentFilename(undefined, u.id, src.uti) : src.name, given = label(u.name ?? "");
  const renamed = given && given !== label(was) && kindOf(src.uti) !== "drawing" ? (utiOfName(given) ? given : `${given}${src.unnamed ? "" : (/\.[^.]+$/.exec(was)?.[0] ?? "")}`) : undefined;
  copies.push({ id, source: { ...src.source, ...(renamed ? { name: renamed } : {}) } });
  // A copied drawing reads by its shapes, as the one it came from.
  const parts = src.uti === PAPER_UTI && kept.get<KeptDrawing>(client.accountId, partsKey(u.id));
  if (parts) keep.push([partsKey(id), parts]);
  const words = kept.get<string>(client.accountId, wordsKey(u.id));
  if (words) keep.push([wordsKey(id), words]);
  slots.push(attachmentSlot(id, src.uti));
  const name = renamed ?? (src.unnamed ? decodeAttachmentFilename(undefined, id, src.uti) : src.name);
  displays.push(fileDisplay(name, id, newFileSize(id, src.uti, u.size)));
  attached.push(`${name} (attachment:${id})`);
}

// An svg.
async function placeDrawing(w: Writing, u: Use & { kind: "drawing" }): Promise<void> {
  const { client, noteId, replica, old, oldSlots, now, versionMap, slots, displays, ops, uploads, pictures, revived, downloaded, keep, warnings, claimed, drawingClaims, foreign } = w;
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
    return;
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
}

// A web address: a file or a card.
function placeAddress(w: Writing, u: Use & { kind: "address" }) {
  const { client, noteId, now, versionMap, slots, displays, ops, uploads, sizes, downloaded, attached, fetched, newFileSize } = w;
  const got = fetched.get(u) ?? { kind: "page" as const, title: "" };
  // An address that gave no file becomes a card; the reply names it, so a missing file shows. A file takes the id an earlier run of this write gave it.
  const id = got.kind === "file" ? w.fileId(u) : newId();
  if (got.kind === "page") {
    const title = u.alt.trim() || got.title || u.url;
    const size = fitSize(URL_PREVIEW_UTI, u.size)!;
    uploads.push(urlPreviewRecord(client, id, noteId, { url: u.url, title, summary: got.summary, cover: got.cover }, now, versionMap).then((card) => [card]));
    if (size !== APPLE_SIZE) sizes.set(id, size);
    slots.push(attachmentSlot(id, URL_PREVIEW_UTI));
    displays.push(cardDisplay(title, u.url, size));
  } else {
    const { name, uti } = got;
    if (got.saved.words) w.keep.push([wordsKey(id), got.saved.words]);
    ops.push(...fileRecords(id, { name, uti, upload: got.saved }, noteId, now, versionMap));
    slots.push(attachmentSlot(id, uti));
    displays.push(fileDisplay(name, id, newFileSize(id, uti, u.size)));
    downloaded.push([u.url, id]);
    attached.push(`${name} (${got.pixels ? `${got.pixels}, ` : ""}attachment:${id})`);
  }
}

export async function planWrite(client: AppleClient, index: AccountIndex, noteId: string, drafts: Draft[], replica: Uint8Array, ctx: DraftContext, old?: Decoded): Promise<Plan> {
  const oldSlots = old?.classified.embedSlots ?? [], uses = drafts.flatMap((d) => d.uses);
  const { foreignIds, ...taken } = claim(uses, oldSlots, old), { claimed } = taken, gathered = await gather(client, index, noteId, drafts, uses, foreignIds);
  const now = Date.now(), versionMap = (await learnMaps(client, index)).attachments;
  const ops: Plan["ops"] = [], sizes: Plan["sizes"] = new Map(), newTags: Plan["newTags"] = [], tags = tagging(index, noteId, ctx, now, ops, newTags);
  const given = ctx.fileIds ?? new Map<string, string[]>(), using = new Map<string, number>();
  const fileId = (u: Use & { kind: "address" }) => {
    const key = `${u.url}\n${u.alt.trim()}`, n = using.get(key) ?? 0, ids = given.get(key) ?? [];
    using.set(key, n + 1);
    if (ids[n] && !old?.attachmentRecords.has(ids[n]!)) return ids[n]!;
    ids[n] = newId();
    given.set(key, ids);
    return ids[n]!;
  };
  const w: Writing = { client, noteId, replica, old, oldSlots, now, versionMap, ...taken, ...gathered, ...sizing(old, sizes), ...tags, slots: [], displays: [], ops, sizes, keep: [], uploads: [], copies: [], pictures: [], revived: new Set(), downloaded: [], attached: [], fileId };
  const { slots, displays, warnings, resize } = w, { newTag } = tags;
  const unknownLeft = oldSlots.map((s, i) => (s.kind === "unknown" && !claimed.has(i) ? i : -1)).filter((i) => i >= 0);
  const unknownType = (i: number) => { const s = oldSlots[i]; return s?.kind === "unknown" ? (s.typeUti ?? "unknown") : ""; };

  // An address that gave nothing is a plain link by now, so the drafts are asked again.
  for (const u of drafts.flatMap((d) => d.uses)) {
    switch (u.kind) {
      case "old": {
        const s = oldSlots[u.slot]!;
        slots.push(s);
        displays.push(s.kind === "attachment" ? resize(s.ref.attachmentIdentifier, s.ref.typeUti, old!.displays[u.slot]!, u.size) : old!.displays[u.slot]!);
        break;
      }
      case "table": await placeTable(w, u); break;
      case "file": await placeFile(w, u); break;
      case "drawing": await placeDrawing(w, u); break;
      case "address": placeAddress(w, u); break;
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
  if (w.attached.length) warnings.push(`Attached: ${w.attached.join(", ")}.`);
  ops.push(...(await Promise.all([...w.uploads, copyRecords(client, w.copies, noteId, now)])).flat());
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
  return { paragraphs, text: paragraphs.map((p) => p.text).join("\n"), slots, ops, sizes, after, embeds, newTags, warnings, code: w.code || paragraphs.some((p) => p.spans.some((s) => s.literal)), sources: w.downloaded, missed: w.missed, keep: w.keep, pictures: await Promise.all(w.pictures) };
}

export const trashed = (att: CloudKitRecord): RecordUpdate => ({ recordName: att.recordName, recordType: att.recordType === "InlineAttachment" ? "InlineAttachment" : "Attachment", recordChangeTag: att.recordChangeTag!, force: true, fields: { Deleted: { value: 1 } }, parentRecordName: att.parentRecordName });
export const revive = (att: CloudKitRecord): RecordUpdate => ({ recordName: att.recordName, recordType: att.recordType, recordChangeTag: att.recordChangeTag ?? "", fields: { Deleted: { value: 0 } }, parentRecordName: att.parentRecordName });
export const embedsOf = (slots: readonly EmbedSlot[], records: ReadonlyMap<string, CloudKitRecord>, cell: (id: string) => string | undefined): Embed[] =>
  slots.flatMap((s) => (s.kind === "attachment" ? [{ id: s.ref.attachmentIdentifier, uti: s.ref.typeUti, text: embedText(s.ref.typeUti, records.get(s.ref.attachmentIdentifier), cell) }] : []));
