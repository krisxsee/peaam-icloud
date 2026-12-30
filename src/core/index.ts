import { alert, calling } from "../alert";
import { AppleClient, CloudKitError, failed, ReconnectError, type ReconnectReason } from "../apple/client";
import type { CloudKitRecord } from "../apple/codec/cloudkit";
import { isGone } from "../apple/codec/decodeNoteRecord";
import { TRASH_FOLDER_RECORD_NAME } from "../apple/codec/encodeNoteRecord";
import { decodeNoteString } from "../apple/codec/noteText";
import { decodeNoteEmbedSlots, OBJECT_REPLACEMENT_CHARACTER } from "../apple/codec/noteAttachments";
import { gridFromTableDocument, parseTableDocument, showCellEmbeds, tableEmbedIds } from "../apple/codec/decodeTableRecord";
import { kindOf, TABLE_UTI } from "../apple/codec/uti";
import { folderOrder } from "../apple/codec/folderOrder";
import { accounts, db, grants, kept, noteIndex, type Grant } from "../store";
import { lock, lockIdle, lookupHash, supportCode } from "../crypto";
import { EditRefused } from "./edit";
import { closeTable } from "./search";
import { NO_TEXT, packText, type Text } from "./text";

export const DEFAULT_FOLDER = "DefaultFolder-CloudKit";
/** Quick Notes: Apple flags its notes on their per-user record while their own folder stays Notes. */
export const QUICK_NOTES = "SystemPaper-CloudKit";
// Apple's own folders, Quick Notes and Recently Deleted: they take no new notes and never change.
export const fixedFolder = (id: string) => id === QUICK_NOTES || id === TRASH_FOLDER_RECORD_NAME;
/** Whether a folder reference, path or name means Recently Deleted, in English or the account's language. */
export const isTrash = (index: AccountIndex, folder: string) => {
  const name = folder.trim().replace(/^folder:\s*/, "").replace(/^\/+|\/+$/g, "").toLowerCase();
  return [TRASH_FOLDER_RECORD_NAME, "Recently Deleted", index.folders.get(TRASH_FOLDER_RECORD_NAME)?.title].some((t) => t?.toLowerCase() === name);
};

/**
 * Every note's structure comes from the zone walk; title, snippet and text are fetched only in granted folders.
 * `textTag` is the change tag the text was fetched at; text is fresh while it equals `tag`.
 */
export type NoteMeta = { id: string; title: string; snippet: string; text: Text; folderId: string; modified: number; created: number; tag?: string; textTag?: string; embeds?: Omit<Embed, "text">[] };
/** An embed a note holds. A file keeps its text for search, its name on line one; other text is part of the body. */
export type Embed = { id: string; uti: string; text: string };
export type FolderMeta = { id: string; title: string; parentId: string | null };
/** A note as last read or written, with its files, their preview sizes and its table cells' links. `null` marks one Apple doesn't have. */
export type Seen = { record: CloudKitRecord; related: Map<string, CloudKitRecord | null> };
/** The replica maps devices stamp on the account's notes and attachments, copied onto new ones. */
export type ReplicaMaps = { notesVersion?: string; userId?: string; attachments?: string };

type Progress = { pages: number; records: number; startedAt: number; error?: string };

/** Everything the service holds in memory for one account. */
export type AccountIndex = {
  accountId: string;
  folders: Map<string, FolderMeta>;
  notes: Map<string, NoteMeta>;
  syncToken: string | undefined;
  ready: boolean;
  syncedAt: number;
  /** When the sync under way, or the last one, began. */
  askedAt: number;
  /** Apple's latest changes didn't come in time, so a list may show notes as they were. */
  behind: boolean;
  /** The last time Apple was asked where the shared folders are, ahead of its late changes. */
  foldersAsked: { at: number; run: Promise<void> } | null;
  /** A failed walk waits until then before the next attempt. */
  retryAt: number;
  usedAt: number;
  /** Bytes of text search covers. */
  size: number;
  inflight: Promise<void> | null;
  /** The account's tags by `tagKey`, never their text, since some are on unshared notes only; each with its Hashtag record. Complete once the index is ready. */
  tags: Map<string, string>;
  /** Notes Apple keeps in Quick Notes. */
  paper: Set<string>;
  /** Subfolder ids in Apple's sidebar order, by parent folder id; "" holds the top level. */
  order: Map<string, string[]>;
  /** What Apple needs from the user before the walk can continue; the picker and settings show it. */
  blocked: ReconnectReason | null;
  hydrating: Promise<void> | null;
  hydrateAgain: boolean;
  progress: Progress | null;
  /** Notes recently read or written, newest last, so the next call on one needs no lookup. */
  seen: Map<string, Seen>;
  /** The zone owner, which names note links and preview sizes. */
  owner: string | undefined;
};

// The walk carries structure only: folders, and which folder each note is in.
const WALK_KEYS = ["TitleEncrypted", "Folder", "ParentFolder", "ModificationDate", "CreationDate", "Deleted", "StandardizedContentEncrypted", "IsSystemPaper", "Note", "MergeableDataEncrypted"];
const WALK_TYPES = ["Note", "Folder", "Hashtag", "Note_UserSpecific", "Folder_UserSpecific", "AccountData"];
// Once built, the walk also tells which notes' embeds changed.
const EMBED_TYPES = ["Attachment", "InlineAttachment", "Attachment_UserSpecific"];
// Text is looked up per note, only for notes in granted folders.
const TEXT_KEYS = ["TitleEncrypted", "SnippetEncrypted", "TextDataEncrypted", "Folder", "ModificationDate", "CreationDate", "Deleted", "ReplicaIDToNotesVersionDataEncrypted", "ReplicaIDToUserIDEncrypted"];
const TITLE_KEYS = TEXT_KEYS.filter((k) => k !== "TextDataEncrypted");
const EMBED_TEXT_KEYS = ["MergeableDataEncrypted", "AltTextEncrypted", "SummaryEncrypted", "HandwritingSummaryEncrypted", "TitleEncrypted", "URLStringEncrypted"];
// Notes whose text is fetched and held at once.
const TEXT_BATCH = 200;
// Calls this close together, and the steps of one write, share a sync.
const FRESH_MS = 1_000;
const BACKOFF_MS = 30_000;
const IDLE_MS = 60 * 60 * 1000;

const cache = new Map<string, AccountIndex>();
const watchers = new Map<string, Set<() => void>>();

/** Calls `fn` when the account's folder walk or its calls progress; returns the way to stop. */
export function watch(accountId: string, fn: () => void): () => void {
  const set = watchers.get(accountId) ?? watchers.set(accountId, new Set()).get(accountId)!;
  set.add(fn);
  return () => set.delete(fn);
}
export const changed = (accountId: string) => { for (const fn of watchers.get(accountId) ?? []) fn(); };

/** Signing out all devices and the 30-day purge: removes the account from the database and memory. */
export function forgetAccount(accountId: string) {
  dropIndex(accountId);
  lock(accountId);
  accounts.delete(accountId);
}

// A new password started the account fresh: its index rebuilds from Apple on the next call.
export function dropIndex(accountId: string) {
  const index = cache.get(accountId);
  if (index) closeTable(index, false);
  cache.delete(accountId);
}

// The most memory all accounts' lists of notes take together, on a server with 1 GB. Search tables have their own.
const MOST_MEMORY = 250 * 1024 * 1024;
const estimate = (notes: number) => notes * 1024;
const memory = (index: AccountIndex) => estimate(index.notes.size);
const working = (index: AccountIndex) => index.inflight || index.hydrating;
function unload(accountId: string, index: AccountIndex) {
  cache.delete(accountId);
  closeTable(index);
}
// Past the most, the accounts idle longest leave memory, all but `keep` and those at work, until a fifth is free; their next call reloads them.
function makeRoom(keep?: AccountIndex) {
  let total = 0;
  for (const index of cache.values()) total += memory(index);
  const before = total;
  if (total <= MOST_MEMORY) return;
  for (const [id, index] of [...cache].sort(([, a], [, b]) => a.usedAt - b.usedAt)) {
    if (total <= MOST_MEMORY * 0.8) break;
    if (index === keep || busy(id, index)) continue;
    unload(id, index);
    total -= memory(index);
  }
  // What left is freed now, before the next account fills in.
  if (total < before) Bun.gc(true);
}

// Calls under way for each account, with the memory it takes once loaded.
const calls = new Map<string, { count: number; size: number }>();
const busy = (accountId: string, index: AccountIndex) => calls.has(accountId) || working(index);
const waiting = new Set<{ accountId: string; size: number; go: (fits: boolean) => void }>();
// The longest a call waits for room.
const ROOM_MS = 20_000;
/** Runs a call once its account fits beside those at work, so a rush never fills memory. Past the wait it runs with `fits` false and must leave the account unloaded. */
export async function withRoom<T>(accountId: string, work: (fits: boolean) => Promise<T>): Promise<T> {
  const index = cache.get(accountId), size = index ? memory(index) : estimate(noteIndex.count(accountId));
  const fits = await new Promise<boolean>((go) => {
    const w = { accountId, size, go };
    waiting.add(w);
    admit();
    if (waiting.has(w)) setTimeout(() => { if (waiting.delete(w)) go(false); }, ROOM_MS);
  });
  if (!fits) return work(false);
  try {
    return await work(true);
  } finally {
    leave(accountId);
  }
}
function leave(accountId: string) {
  if (!--calls.get(accountId)!.count) calls.delete(accountId);
  makeRoom();
  admit();
}
/** Keeps the account of a call in memory until work that outlives the call ends. */
export function hold(accountId: string, work: Promise<unknown>) {
  calls.get(accountId)!.count++;
  void work.finally(() => leave(accountId));
}
// Lets in every waiting call that fits, first come first. One too large for that runs alone.
function admit() {
  let used = 0;
  for (const [id, index] of cache) if (busy(id, index)) used += memory(index);
  for (const [id, call] of calls) if (!cache.has(id)) used += call.size;
  for (const w of waiting) {
    const index = cache.get(w.accountId), call = calls.get(w.accountId);
    const size = call || (index && working(index)) ? 0 : w.size;
    if (used && used + size > MOST_MEMORY) continue;
    used += size;
    waiting.delete(w);
    calls.set(w.accountId, { count: (call?.count ?? 0) + 1, size: w.size });
    w.go(true);
  }
}

// Accounts take turns to fetch text, a batch each, this many at once.
const TURNS = 4;
const filling = new Set<AccountIndex>();
let moved = Promise.withResolvers<void>();
async function turn(index: AccountIndex) {
  endTurn(index);
  filling.add(index);
  while (![...filling].slice(0, TURNS).includes(index)) await moved.promise;
}
function endTurn(index: AccountIndex) {
  filling.delete(index);
  moved.resolve();
  moved = Promise.withResolvers();
}

/** Accounts idle for an hour leave memory, keys included; the next call reloads them. */
export function unloadIdle() {
  for (const [id, index] of cache) if (Date.now() - index.usedAt > IDLE_MS && !busy(id, index)) { unload(id, index); lock(id); }
  lockIdle(IDLE_MS, (id) => cache.has(id));
}

const utf8 = new TextDecoder();
const text = (field: any): string => (typeof field?.value === "string" ? utf8.decode(Buffer.from(field.value, "base64")) : "");
const ref = (field: any): string | null => (typeof field?.value?.recordName === "string" ? field.value.recordName : null);
const num = (field: any): number => (typeof field?.value === "number" ? field.value : 0);
// When a record was made or edited: its own date field, else when iCloud saw it, else 0.
export const stamp = (record: CloudKitRecord, which: "created" | "modified"): number =>
  num(record.fields[which === "created" ? "CreationDate" : "ModificationDate"]) || record[which]?.timestamp || 0;

/** Whether an embed is a file or card rather than text of the note. */
export const isFile = (e: Pick<Embed, "uti">) => !["table", "other"].includes(kindOf(e.uti));
// Searchable text: everything after the title paragraph, then tables, tags and links. Files keep their own.
const bodyOf = (text: string, embeds: Embed[]) => [text.slice(text.indexOf("\n") + 1).replaceAll(OBJECT_REPLACEMENT_CHARACTER, " "), ...embeds.flatMap((e) => (isFile(e) ? [] : e.text))].filter(Boolean).join("\n");
const searchable = (body: string, embeds: Embed[]) => packText(body, embeds.map((e) => (isFile(e) ? e : { ...e, text: "" })));
// The most text one account keeps for search, so none fills the server's memory.
const MOST_TEXT = 50 * 1024 * 1024;
const weight = (n: NoteMeta) => Buffer.byteLength(n.title) + Buffer.byteLength(n.snippet) + n.text.size;
// A copy: a piece cut from a text keeps all of it in memory.
const own = (s: string) => Buffer.from(s.slice(0, 1000)).toString();
// Past the most, the oldest notes keep only their title and first line. Then the account's new size may send others out of memory. Returns when the newest of those last changed.
function trim(accountId: string, index: AccountIndex): number {
  const notes = [...index.notes.values()].map((n) => ({ n, size: weight(n) }));
  let size = notes.reduce((sum, w) => sum + w.size, 0), cut = 0;
  if (size > MOST_TEXT) for (const { n, size: was } of notes.sort((a, b) => a.n.modified - b.n.modified)) {
    if (size <= MOST_TEXT) break;
    cut = n.modified;
    if (!n.text.size && was <= 8000) continue;
    n.title = own(n.title); n.snippet = own(n.snippet); n.text = NO_TEXT;
    size += weight(n) - was;
    noteIndex.upsertNote(accountId, n);
  }
  index.size = size;
  makeRoom(index);
  return cut;
}
// A note's title as the user sees it: its whole first line without embeds. Apple stores a long one cut, ending with ….
export const titleOf = (text: string): string => (text.split("\n").find((l) => l.trim()) ?? "").replaceAll(OBJECT_REPLACEMENT_CHARACTER, "").trim();

// A stored format this service can't read, which may mean Apple changed it.
function unreadable(what: string, name: string, e: any) {
  console.warn("[index] unreadable", what, name, e?.name);
  alert("unreadable note", new Error(what));
}

// A note's text and the objects embedded in it, whose text lives in their own records. What can't be read counts as empty.
function readText(name: string, field: any): { text: string; embeds: { id: string; uti: string }[] } {
  let text = "";
  if (typeof field?.value !== "string") return { text, embeds: [] };
  try {
    const note = decodeNoteString(Buffer.from(field.value, "base64"));
    text = note.string;
    return { text, embeds: (decodeNoteEmbedSlots(note) ?? []).flatMap((s) => (s.kind === "attachment" ? [{ id: s.ref.attachmentIdentifier, uti: s.ref.typeUti }] : [])) };
  } catch (e: any) { unreadable("text", name, e); return { text, embeds: [] }; }
}

// What search sees of an embed: table cells one row per line with tags and links, a hashtag, or a file's name or link's title, then text Apple read in it.
export function embedText(uti: string, record: CloudKitRecord | null | undefined, cellText: (id: string) => string | undefined = () => undefined): string {
  if (!record) return "";
  const f: any = record.fields;
  if (uti === TABLE_UTI) {
    const data = f.MergeableDataEncrypted?.value;
    try { return typeof data === "string" ? showCellEmbeds(gridFromTableDocument(parseTableDocument(Buffer.from(data, "base64"))), cellText).map((row) => row.map((c) => c.text.replaceAll(OBJECT_REPLACEMENT_CHARACTER, " ")).join(" ")).join("\n") : ""; }
    catch (e: any) { unreadable("table", record.recordName, e); return ""; }
  }
  return [text(f.TitleEncrypted), text(f.AltTextEncrypted), text(f.URLStringEncrypted), text(f.SummaryEncrypted), text(f.HandwritingSummaryEncrypted)].filter(Boolean).join("\n");
}

/** Where the words Peaam read in a PDF are kept: Apple's record holds none until a device reads the file. */
export const wordsKey = (attachmentId: string) => `words:${attachmentId}`;
// A file with the words Peaam read in it, after what its record says.
function withWords(accountId: string, e: Embed): Embed {
  const words = e.text && kindOf(e.uti) === "pdf" && kept.get<string>(accountId, wordsKey(e.id));
  return words ? { ...e, text: `${e.text}\n${words}` } : e;
}

// One record from the change feed, into memory and the database together.
function apply(accountId: string, index: AccountIndex, record: any) {
  const f = record.fields ?? {};
  const gone = isGone(record);
  if (gone && !record.recordType) {
    // A tombstone may arrive without its type; the name is unique across the zone.
    forgetFolder(accountId, index, record.recordName);
    index.notes.delete(record.recordName);
    forgetTag(index, record.recordName);
    index.paper.delete(record.recordName);
    noteIndex.deleteNote(accountId, record.recordName);
    kept.delete(accountId, wordsKey(record.recordName));
  } else if (record.recordType === "Hashtag") {
    forgetTag(index, record.recordName);
    const name = text(f.StandardizedContentEncrypted);
    if (!gone && name) index.tags.set(tagKey(name), record.recordName);
  } else if (record.recordType === "AccountData") {
    if (typeof f.MergeableDataEncrypted?.value === "string") index.order.set("", folderOrder(f.MergeableDataEncrypted.value));
  } else if (record.recordType === "Folder") {
    if (typeof f.MergeableDataEncrypted?.value === "string" && !gone) index.order.set(record.recordName, folderOrder(f.MergeableDataEncrypted.value));
    else index.order.delete(record.recordName);
    const folder = { id: record.recordName, title: text(f.TitleEncrypted) || "Untitled", parentId: ref(f.ParentFolder) ?? record.parent?.recordName ?? null };
    const deletedAt = gone ? 0 : kept.get<number>(accountId, folderDeletedKey(record.recordName)) ?? 0;
    if (gone) forgetFolder(accountId, index, record.recordName);
    // A folder this service deleted stays out: a feed page older than the delete still shows it, and a device that still syncs it saves it back.
    else if (deletedAt && (record.modified?.timestamp ?? 0) <= deletedAt) return;
    else if (deletedAt) back(accountId).set(record.recordName, folder);
    else rememberFolder(accountId, index, folder);
  } else if (record.recordType === "Folder_UserSpecific") {
    if (!gone && record.recordName.endsWith(`::${QUICK_NOTES}`)) rememberFolder(accountId, index, { id: QUICK_NOTES, title: text(f.TitleEncrypted) || "Quick Notes", parentId: null });
  } else if (record.recordType === "Note_UserSpecific") {
    const noteId = ref(f.Note);
    if (!noteId) return;
    const paper = !gone && num(f.IsSystemPaper) === 1;
    if (paper) index.paper.add(noteId);
    else index.paper.delete(noteId);
    const note = index.notes.get(noteId);
    const folderId = note && [QUICK_NOTES, DEFAULT_FOLDER, UNPLACED].includes(note.folderId) ? placement(index, noteId, DEFAULT_FOLDER) : note?.folderId;
    if (note && folderId !== undefined && note.folderId !== folderId) { note.folderId = folderId; noteIndex.upsertNote(accountId, note); }
  } else if (EMBED_TYPES.includes(record.recordType)) {
    // A file changed elsewhere, such as a photo a device has just read: its note's text is fetched again.
    const note = index.notes.get(ref(f.Note) ?? "");
    if (note?.textTag && ![...index.seen.values()].some((s) => s.related.get(record.recordName)?.recordChangeTag === record.recordChangeTag)) { note.textTag = ""; noteIndex.upsertNote(accountId, note); }
  } else if (record.recordType === "Note") {
    if (gone) {
      index.notes.delete(record.recordName);
      noteIndex.deleteNote(accountId, record.recordName);
      return;
    }
    // Text stays as last fetched; a new tag marks it stale until the next hydrate.
    const was = index.notes.get(record.recordName);
    const cut = titleOf(text(f.TitleEncrypted));
    const meta: NoteMeta = {
      id: record.recordName,
      // The full title stays while Apple's cut one still begins it; a renamed note takes the new one.
      title: cut.endsWith("…") && was?.title.startsWith(cut.slice(0, -1)) ? was.title : cut || was?.title || "",
      snippet: was?.snippet ?? "",
      text: was?.text ?? NO_TEXT,
      folderId: placement(index, record.recordName, ref(f.Folder)),
      modified: stamp(record, "modified"),
      created: stamp(record, "created"),
      tag: record.recordChangeTag,
      textTag: was?.textTag,
      embeds: was?.embeds,
    };
    index.notes.set(meta.id, meta);
    noteIndex.upsertNote(accountId, meta);
  }
}

/** A note Apple files in Notes while the first sync runs: its Quick Notes mark may still come, so no share covers it. */
export const UNPLACED = "";
/** The folder a note shows in: a quick note shows in Quick Notes until it moves to another folder. */
export function placement(index: AccountIndex, noteId: string, folder: string | null | undefined): string {
  if (folder && folder !== DEFAULT_FOLDER) return folder;
  if (index.paper.has(noteId)) return QUICK_NOTES;
  // One this service just wrote is known to be in Notes.
  return index.ready || index.notes.get(noteId)?.folderId === DEFAULT_FOLDER ? DEFAULT_FOLDER : UNPLACED;
}

// How a title matches: case and outer spaces aside.
export const titleKey = (title: string) => title.trim().toLowerCase();
/** The current title of a shared note, for links to it; an unshared note's stays with Apple's stored text. */
export const sharedTitle = (note: NoteMeta | undefined): string => (note?.textTag === undefined ? "" : note.title);
/** A note by id in any case: Apple names notes in upper case, note links in lower. */
export const noteById = (index: AccountIndex, id: string): NoteMeta | undefined =>
  index.notes.get(id) ?? index.notes.get(id.toUpperCase()) ?? [...index.notes.values()].find((n) => n.id.toLowerCase() === id.toLowerCase());

// Folder ids the AI may see, by stable record id. A folder with its own grant follows it wherever it moves; any other follows the nearest one above.
export function allowedFromGrants(list: Grant[], index: AccountIndex): Set<string> {
  const out = new Set<string>();
  const children = childrenOf(index, new Set(list.map((g) => g.folder_id)));
  for (const g of list) {
    if (!index.folders.has(g.folder_id)) continue;
    if (g.include_children) for (const id of descendants(index, g.folder_id, children)) out.add(id);
    else out.add(g.folder_id);
  }
  return out;
}

/** True while a granted note has no text yet, so search waits or says so. A changed note searches by its old text until the next hydrate. */
export const textPending = (index: AccountIndex, scope: Set<string>) => [...index.notes.values()].some((n) => scope.has(n.folderId) && n.textTag === undefined);

// What is kept for single notes: texts handed out and kept as versions, pending rewrites and web addresses.
const NOTE_KEPT = ["copies:", "version:", "whole:", "ask:", "sources:", "missed:"];
// All of it goes once a note is no longer shared, with what is kept for its files and drawings: those of `purged` notes and
// of their versions. A note this service deleted keeps it all while the folder it came from is shared, so it can come back whole.
function forgetUnshared(accountId: string, index: AccountIndex, allowed: Set<string>, purged: NoteMeta[]) {
  const shared = (id: string) => {
    const note = index.notes.get(id);
    return !note || allowed.has(note.folderId) || (note.folderId === TRASH_FOLDER_RECORD_NAME && kept.keys(accountId, `deleted:${id}:`).some((key) => allowed.has(kept.get<string>(accountId, key)!)));
  };
  const gone = NOTE_KEPT.flatMap((prefix) => kept.keys(accountId, prefix)).filter((key) => !shared(key.split(":")[1]!));
  const embeds = new Set(purged.filter((n) => !shared(n.id)).flatMap((n) => (n.embeds ?? []).map((e) => e.id)));
  if (!gone.length && !embeds.size) return;
  db.transaction(() => {
    for (const key of gone) {
      // A version may hold a file or drawing the note no longer has.
      if (key.startsWith("version:")) for (const e of readText(key, { value: kept.get<{ text: string }>(accountId, key)?.text }).embeds) embeds.add(e.id);
      kept.delete(accountId, key);
    }
    for (const id of embeds) for (const key of [`parts:${id}`, wordsKey(id)]) kept.delete(accountId, key);
    // Stroke files aren't known by their note: all go, and a shared one downloads again.
    for (const key of kept.keys(accountId, "paperfile:")) kept.delete(accountId, key);
  })();
}

// Fetches missing or stale text of granted notes and drops text of notes no longer granted. One pass at a time per account; one asked for meanwhile follows it.
function hydrate(client: AppleClient, index: AccountIndex): Promise<void> {
  if (index.hydrating) { index.hydrateAgain = true; return index.hydrating; }
  const run = calling.run(supportCode(client.accountId), async () => {
    const allowed = allowedFromGrants(grants.list(client.accountId), index);
    const purge: NoteMeta[] = [];
    // A note never shared is in no search table.
    let searched = false;
    const want: NoteMeta[] = [];
    for (const n of index.notes.values()) {
      if (!allowed.has(n.folderId)) { if (n.textTag !== undefined || n.title || n.text.size || n.snippet) purge.push(n); }
      else if (n.textTag === undefined || n.textTag !== n.tag) want.push(n);
    }
    if (index.ready) forgetUnshared(client.accountId, index, allowed, purge);
    for (const n of purge) { for (const e of n.embeds ?? []) kept.delete(client.accountId, wordsKey(e.id)); searched ||= n.textTag !== undefined; n.title = ""; n.snippet = ""; n.text = NO_TEXT; n.textTag = undefined; n.embeds = undefined; }
    if (purge.length) db.transaction(() => { if (searched) closeTable(index, false); for (const n of purge) noteIndex.upsertNote(client.accountId, n); })();
    // Newest first. Once the account is full, notes older than what it keeps come with their title alone.
    want.sort((a, b) => b.modified - a.modified);
    let cut = trim(client.accountId, index);
    for (let i = 0; i < want.length; i += TEXT_BATCH) {
      await turn(index);
      const batch = want.slice(i, i + TEXT_BATCH);
      cut = Math.max(cut, await fetchTexts(client, index, new Map(batch.map((n) => [n.id, n.tag])), batch[0]!.modified > cut ? TEXT_KEYS : TITLE_KEYS));
    }
  });
  index.hydrating = run;
  run.catch(() => {}).finally(() => {
    if (index.hydrating === run) index.hydrating = null;
    endTurn(index);
    const again = index.hydrateAgain;
    index.hydrateAgain = false;
    if (again && cache.get(client.accountId) === index) hydrate(client, index).catch((e) => failed(client.accountId, "note texts", e));
    makeRoom();
    admit();
  });
  return run;
}

// Fetches the notes in `tags`, each with the tag it is wanted at, and keeps their text within the account's most. Returns what `trim` does.
async function fetchTexts(client: AppleClient, index: AccountIndex, tags: Map<string, string | undefined>, keys: string[]): Promise<number> {
  // Each note comes with its embeds, so table cells, hashtags, image text and file names are searchable.
  const found = new Map((await client.lookup([...tags.keys()], keys)).map((r) => [r.recordName, r]));
  // Newest first, until these alone would fill the account: the rest are never unpacked.
  const records = [...tags.keys()].flatMap((id) => found.get(id) ?? []), texts = new Map<string, ReturnType<typeof readText>>();
  let room = MOST_TEXT;
  for (const r of records) if (room > 0) { const t = readText(r.recordName, (r.fields as any)?.TextDataEncrypted); texts.set(r.recordName, t); room -= t.text.length; }
  const embedIds = [...texts.values()].flatMap((t) => t.embeds);
  const embedRecords = new Map((await client.lookup(embedIds.map((e) => e.id), EMBED_TEXT_KEYS)).map((t) => [t.recordName, t]));
  // Tags and links typed in table cells live in records of their own, one lookup more.
  const cellIds = embedIds.flatMap((e) => { const data = (embedRecords.get(e.id)?.fields as any)?.MergeableDataEncrypted?.value; try { return e.uti === TABLE_UTI && typeof data === "string" ? tableEmbedIds(Buffer.from(data, "base64")) : []; } catch { return []; } });
  for (const t of cellIds.length ? await client.lookup(cellIds, EMBED_TEXT_KEYS) : []) embedRecords.set(t.recordName, t);
  let maps: ReplicaMaps | undefined, cut = 0;
  room = MOST_TEXT;
  const still = allowedFromGrants(grants.list(client.accountId), index);
  db.transaction(() => {
    for (const r of records) {
      const n = index.notes.get(r.recordName);
      // A note unshared or changed since this pass began waits for the next one.
      if (!n || !still.has(n.folderId) || n.tag !== tags.get(n.id)) { index.hydrateAgain = true; continue; }
      const f: any = r.fields ?? {};
      if (isGone(r)) { index.notes.delete(r.recordName); noteIndex.deleteNote(client.accountId, r.recordName); continue; }
      if (typeof f.ReplicaIDToNotesVersionDataEncrypted?.value === "string" && typeof f.ReplicaIDToUserIDEncrypted?.value === "string") maps = { notesVersion: f.ReplicaIDToNotesVersionDataEncrypted.value, userId: f.ReplicaIDToUserIDEncrypted.value };
      const { text: body, embeds: inside } = texts.get(r.recordName) ?? { text: "", embeds: [] };
      if (!texts.has(r.recordName)) cut = Math.max(cut, n.modified);
      const embeds = inside.map((e) => { const read = room > 0 ? withWords(client.accountId, { ...e, text: embedText(e.uti, embedRecords.get(e.id), (id) => embedText("", embedRecords.get(id)) || undefined) }) : { ...e, text: "" }; room -= read.text.length; return read; });
      n.title = titleOf(body) || titleOf(text(f.TitleEncrypted));
      n.snippet = text(f.SnippetEncrypted);
      const { data, ...held } = searchable(bodyOf(body, embeds), embeds);
      Object.assign(n, held);
      n.modified = num(f.ModificationDate) || n.modified;
      n.tag = r.recordChangeTag;
      n.textTag = r.recordChangeTag;
      noteIndex.upsertNote(client.accountId, { ...n, data });
    }
    cut = Math.max(cut, trim(client.accountId, index));
  })();
  if (maps) rememberMaps(client.accountId, maps);
  return cut;
}

// Grants changed: newly granted folders fill in, revoked ones lose their text. Never waits.
export function regrant(client: AppleClient) {
  const index = loadIndex(client.accountId);
  if (index.ready) hydrate(client, index).catch((e) => failed(client.accountId, "note texts", e));
}

/** The replica maps last seen on the account's notes and attachments. */
export const replicaMaps = (accountId: string): ReplicaMaps => kept.get<ReplicaMaps>(accountId, "maps") ?? {};
export function rememberMaps(accountId: string, maps: ReplicaMaps) {
  const was = replicaMaps(accountId);
  const next = { ...was, ...maps };
  if (JSON.stringify(next) !== JSON.stringify(was)) kept.put(accountId, "maps", next);
}

// A note just written: searchable at once, fresh at the tag Apple returned.
export function rememberNote(accountId: string, index: AccountIndex, note: { id: string; title: string; text: string; embeds: Embed[]; folderId: string; modified: number; created: number; tag: string }) {
  const embeds = note.embeds.map((e) => withWords(accountId, e)), body = bodyOf(note.text, embeds), { data, ...held } = searchable(body, embeds);
  const meta: NoteMeta = { id: note.id, title: note.title, snippet: body.split("\n").find((l) => l.trim())?.trim() ?? "", folderId: note.folderId, modified: note.modified, created: note.created, tag: note.tag, textTag: note.tag, ...held };
  index.notes.set(note.id, meta);
  noteIndex.upsertNote(accountId, { ...meta, data });
  trim(accountId, index);
}

// A moved note: its folder changes now, its text stays current at the new tag.
export function rememberPlacement(accountId: string, index: AccountIndex, noteId: string, folderId: string, tag: string) {
  const meta = index.notes.get(noteId);
  if (!meta) return;
  const current = meta.textTag === meta.tag;
  meta.folderId = folderId; meta.tag = tag; meta.modified = Date.now();
  if (current) meta.textTag = tag;
  noteIndex.upsertNote(accountId, meta);
}

/** Keeps the zone owner, so after a break a note's preview sizes are asked for along with the note. */
export function rememberOwner(index: AccountIndex, owner: string | undefined) {
  if (!owner || index.owner) return;
  index.owner = owner;
  kept.put(index.accountId, "owner", owner);
}

// Folders this service deleted, kept a day by id with the time of the delete.
export const folderDeletedKey = (folderId: string) => `folder-deleted:${folderId}`;
const revived = new Map<string, Map<string, FolderMeta>>();
const back = (accountId: string) => revived.get(accountId) ?? revived.set(accountId, new Map()).get(accountId)!;
/** Folders a device saved back after this service deleted them: one with nothing in it goes again, one with notes or folders stays. */
async function deleteAgain(client: AppleClient, index: AccountIndex) {
  const folders = revived.get(client.accountId);
  revived.delete(client.accountId);
  if (!folders?.size) return;
  const used = (id: string) => [...index.notes.values()].some((n) => n.folderId === id) || [...index.folders.values()].some((f) => f.parentId === id) || [...folders.values()].some((f) => f.parentId === id);
  const empty = [...folders.values()].filter((f) => !used(f.id));
  for (const f of folders.values()) if (!empty.includes(f)) { kept.delete(client.accountId, folderDeletedKey(f.id)); rememberFolder(client.accountId, index, f); }
  if (empty.length) await client.modify(empty.map((f) => ({ recordName: f.id, recordType: "Folder", recordChangeTag: "", delete: true as const })));
}

// A folder Apple no longer holds, with everything under it, leaves the index and the database.
function forgetFolder(accountId: string, index: AccountIndex, folderId: string) {
  for (const id of descendants(index, folderId)) { index.folders.delete(id); noteIndex.deleteFolder(accountId, id); }
}

export function rememberFolder(accountId: string, index: AccountIndex, folder: FolderMeta) {
  index.folders.set(folder.id, folder);
  noteIndex.upsertFolder(accountId, folder);
}

function forgetTag(index: AccountIndex, recordName: string) {
  for (const [name, id] of index.tags) if (id === recordName) index.tags.delete(name);
}
export const tagKey = (name: string) => lookupHash(`tag:${name}`);
const saveTags = (accountId: string, index: AccountIndex) => kept.put(accountId, "tag_keys", Object.fromEntries(index.tags));
function storedTags(accountId: string): Map<string, string> {
  // An earlier release saved them by name.
  const named = kept.get<Record<string, string>>(accountId, "tags");
  if (named) {
    kept.put(accountId, "tag_keys", Object.fromEntries(Object.entries(named).map(([name, id]) => [tagKey(name), id])));
    kept.delete(accountId, "tags");
  }
  return new Map(Object.entries(kept.get<Record<string, string>>(accountId, "tag_keys") ?? {}));
}

/** Adds a new tag to the account's list, so the next write reuses it. */
export function rememberTag(accountId: string, index: AccountIndex, name: string, recordName: string) {
  index.tags.set(tagKey(name), recordName);
  saveTags(accountId, index);
}

// Each page of the change feed is saved with its sync token in one transaction, so a restart resumes from the last page.
// A rebuild keeps folders until done, so grants keep working, then drops the ones Apple no longer lists.
async function walk(client: AppleClient, index: AccountIndex, fromScratch: boolean) {
  const accountId = client.accountId;
  if (fromScratch) {
    index.notes.clear();
    index.paper.clear();
    index.syncToken = undefined;
    db.transaction(() => {
      noteIndex.clear(accountId);
      for (const f of index.folders.values()) noteIndex.upsertFolder(accountId, f);
    })();
  }
  // Quick Notes is Apple's own folder, always there.
  const unlisted = fromScratch ? new Set([...index.folders.keys()].filter((id) => id !== QUICK_NOTES)) : null;
  const building = !index.ready;
  if (building) index.progress ??= { pages: 0, records: 0, startedAt: Date.now() };
  for (let more = true; more; ) {
    const page = await client.zoneChanges({ syncToken: index.syncToken, desiredKeys: WALK_KEYS, desiredRecordTypes: index.ready ? [...WALK_TYPES, ...EMBED_TYPES] : WALK_TYPES });
    for (const r of page.records) for (const [id, s] of index.seen) if (s.related.has(r.recordName) && s.related.get(r.recordName)?.recordChangeTag !== r.recordChangeTag) index.seen.delete(id);
    more = page.moreComing;
    if (building && !more) index.ready = true;
    db.transaction(() => {
      for (const r of page.records) { apply(accountId, index, r); unlisted?.delete(r.recordName); }
      if (!more) for (const id of unlisted ?? []) forgetFolder(accountId, index, id);
      // Every mark has arrived: the notes held back take their folder.
      if (building && !more) for (const n of index.notes.values()) if (n.folderId === UNPLACED) { n.folderId = placement(index, n.id, DEFAULT_FOLDER); noteIndex.upsertNote(accountId, n); }
      index.syncToken = page.syncToken ?? index.syncToken;
      if (index.syncToken) noteIndex.saveSyncToken(accountId, index.syncToken, index.ready);
      if (page.records.some((r) => r.recordType === "Hashtag" || !r.recordType)) saveTags(accountId, index);
      if (page.records.some((r) => r.recordType === "Note_UserSpecific" || !r.recordType)) kept.put(accountId, "paper", [...index.paper]);
      if (page.records.some((r) => r.recordType === "Folder" || r.recordType === "AccountData")) kept.put(accountId, "order", Object.fromEntries(index.order));
    })();
    if (index.progress) {
      index.progress.pages += 1;
      index.progress.records += page.records.length;
      if (index.progress.pages > 5000) throw new CloudKitError(200, undefined, "Zone sync did not converge");
      changed(accountId);
    }
  }
  if (building) {
    console.log(`[index] built for ${supportCode(accountId)}: ${index.notes.size} notes, ${index.folders.size} folders, ${index.progress?.pages} pages, ${Date.now() - (index.progress?.startedAt ?? 0)}ms`);
    saveTags(accountId, index);
    index.progress = null;
  }
}

// The account's index from memory, else from the database; never an Apple round trip.
export function loadIndex(accountId: string): AccountIndex {
  let index = cache.get(accountId);
  if (!index) {
    index = { accountId, folders: new Map(), notes: new Map(), syncToken: undefined, ready: false, syncedAt: 0, askedAt: 0, behind: false, foldersAsked: null, retryAt: 0, usedAt: 0, size: 0, inflight: null, tags: storedTags(accountId), paper: new Set(kept.get<string[]>(accountId, "paper") ?? []), order: new Map(Object.entries(kept.get<Record<string, string[]>>(accountId, "order") ?? {})), blocked: null, hydrating: null, hydrateAgain: false, progress: null, seen: new Map(), owner: kept.get<string>(accountId, "owner") ?? undefined };
    const stored = noteIndex.syncState(accountId);
    if (stored) {
      for (const f of noteIndex.loadFolders(accountId)) index.folders.set(f.id, f);
      for (const n of noteIndex.loadNotes(accountId)) { index.notes.set(n.id, n); index.size += weight(n); }
      index.syncToken = stored.token;
      index.ready = stored.complete;
    }
    cache.set(accountId, index);
    makeRoom(index);
  }
  index.usedAt = Date.now();
  return index;
}

function sync(client: AppleClient, index: AccountIndex): Promise<void> {
  if (index.inflight) return index.inflight;
  index.askedAt = Date.now();
  const run = calling.run(supportCode(client.accountId), async () => {
    try {
      // Keys are asked for only when needed: a closed private database answers 403, and the client then fetches them or asks for a reconnect.
      await walk(client, index, !index.ready && !index.syncToken).catch(async (e) => {
        if (!(e instanceof CloudKitError && e.code === "BAD_REQUEST" && index.syncToken)) throw e;
        // Apple dropped the sync token: rebuild. One cut short starts over, so folders gone at Apple are found.
        index.ready = false;
        index.progress = null;
        await walk(client, index, true).catch((e) => { index.syncToken = undefined; throw e; });
      });
    } catch (e) {
      if (index.progress) index.progress.error = e instanceof Error ? e.message : String(e);
      index.blocked = e instanceof ReconnectError ? e.reason : null;
      index.retryAt = Date.now() + BACKOFF_MS;
      changed(client.accountId);
      throw e;
    }
    await deleteAgain(client, index).catch((e) => failed(client.accountId, "folder delete", e));
    index.syncedAt = Date.now();
    index.blocked = null;
    changed(client.accountId);
    // Text follows the structure in the background: only search and a folder skim wait for it.
    hydrate(client, index).catch((e) => failed(client.accountId, "note texts", e));
  });
  index.inflight = run;
  // Callers handle the rejection; this chain only clears the slot.
  run.catch(() => {}).finally(() => {
    if (index.inflight === run) index.inflight = null;
    makeRoom();
    admit();
  });
  return run;
}

// Starts or resumes the build without waiting. One walk per account; a failed one waits before the next attempt.
function buildInBackground(client: AppleClient, index: AccountIndex) {
  if (index.ready || index.inflight || Date.now() < index.retryAt) return;
  sync(client, index).catch((e) => failed(client.accountId, "first sync", e));
}

// The index, partial while building. Once built, it syncs changes first, waiting until `WAIT_MS` after the sync began while it goes on; `behind` tells
// when they didn't come. `text` spends what is left of the wait on notes with no text yet, which search and folder lists need.
const WAIT_MS = 1_000;
// How long a call waits for an account's first walk, so a small account is answered whole.
const FIRST_MS = 10_000;
/** The shared folders Apple hasn't sent yet. */
export const missing = (index: AccountIndex) => grants.list(index.accountId).map((g) => g.folder_id).filter((id) => !index.folders.has(id) && !fixedFolder(id));
/** Waits up to `FIRST_MS` for the first walk to end. An account with nothing shared has nothing to wait for. */
export async function built(index: AccountIndex): Promise<void> {
  if (!index.ready && index.inflight && grants.list(index.accountId).length) await Promise.race([index.inflight.catch(() => {}), Bun.sleep(FIRST_MS)]);
}
export const BEHIND = "Apple hasn't sent the latest changes yet, so this list may miss a note just added, changed or deleted on a device.";
export const NOT_YET = "Apple hasn't sent the latest changes yet, so one just made or renamed on a device may be missing. Try again in a moment.";
export async function refreshIndex(client: AppleClient, text = false): Promise<AccountIndex> {
  const index = loadIndex(client.accountId);
  if (!index.ready) {
    buildInBackground(client, index);
    if (missing(index).length) await askFolders(client, index).catch((e) => failed(client.accountId, "folders", e));
    if (text) await built(index);
    return index;
  }
  const began = Date.now(), stale = () => began - index.syncedAt >= FRESH_MS;
  const wait = (p: Promise<void> | null, ms = WAIT_MS) => p && Promise.race([p.catch(() => {}), Bun.sleep(Math.max(0, index.askedAt + ms - Date.now()))]);
  if (stale() && began >= index.retryAt) {
    const run = sync(client, index);
    run.catch((e) => failed(client.accountId, "sync", e));
    // Folders are asked for ahead, so a late sync adds little to the wait.
    await wait(run, WAIT_MS * 0.6);
    if (stale()) askFolders(client, index).catch(() => {});
    await wait(run);
  }
  index.behind = stale();
  if (index.behind) await askFolders(client, index).catch((e) => failed(client.accountId, "folders", e));
  if (text && textPending(index, allowedFromGrants(grants.list(client.accountId), index))) await wait(index.hydrating);
  return index;
}

// Where the shared folders are now, straight from Apple, so one just moved out of sharing closes before its change arrives.
function askFolders(client: AppleClient, index: AccountIndex): Promise<void> {
  const at = Date.now();
  if (index.foldersAsked && at - index.foldersAsked.at < FRESH_MS) return index.foldersAsked.run;
  const run = (async () => {
    const known = new Map([...missing(index), ...allowedFromGrants(grants.list(client.accountId), index)].map((id) => [id, index.folders.get(id)]));
    const records = await client.lookup([...known.keys()], WALK_KEYS);
    // A folder the feed or a write changed meanwhile is newer than this answer.
    db.transaction(() => { for (const r of records) if (r.recordType === "Folder" && !fixedFolder(r.recordName) && r.recordName !== DEFAULT_FOLDER && index.folders.get(r.recordName) === known.get(r.recordName)) apply(client.accountId, index, r); })();
    // Notes is Apple's own folder, always there.
    if (known.has(DEFAULT_FOLDER) && !index.folders.has(DEFAULT_FOLDER)) rememberFolder(client.accountId, index, { id: DEFAULT_FOLDER, title: "Notes", parentId: null });
  })();
  index.foldersAsked = { at, run };
  return run;
}

/** The index synced as `refreshIndex` does, for opening or changing notes: fails when Apple is late and doesn't say where the shared folders are. */
export async function refreshFolders(client: AppleClient): Promise<AccountIndex> {
  const index = await refreshIndex(client);
  if (index.behind) await index.foldersAsked?.run;
  return index;
}

/** What an AI hears while the first walk goes on: how far it is, and the shared folders it can use already. */
export function stillReading(index: AccountIndex): string {
  const open = grants.list(index.accountId).filter((g) => index.folders.has(g.folder_id)).map((g) => folderPath(index, g.folder_id));
  return `Still reading the user's notes from Apple (${index.progress?.pages ?? 0} pages so far), which takes a few minutes for a large account. ${open.length ? `These shared folders take new notes already: ${open.join(", ")}. Folders inside them and older notes` : "The folders are shared, and they"} come when it is done: tell the user, then try again.`;
}
/** The index with every change Apple has, however long it takes, for a write that must see every note, like a folder delete. */
export async function syncIndex(client: AppleClient): Promise<AccountIndex> {
  const index = loadIndex(client.accountId);
  if (!index.ready) throw new EditRefused(stillReading(index));
  if (Date.now() - index.syncedAt >= FRESH_MS) await sync(client, index);
  return index;
}

// Folders and note placement, for the picker and access checks. Never waits: a new account gets what has arrived plus `ready: false`.
export function foldersIndex(client: AppleClient): AccountIndex {
  const index = loadIndex(client.accountId);
  buildInBackground(client, index);
  return index;
}

// The user did what Apple asked: the walk restarts at once.
export function resumeIndex(client: AppleClient) {
  const index = loadIndex(client.accountId);
  index.blocked = null;
  index.retryAt = 0;
  index.syncedAt = 0;
  buildInBackground(client, index);
}

export function folderPath(index: AccountIndex, folderId: string): string {
  const parts: string[] = [];
  let cur: string | null = folderId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const f: FolderMeta | undefined = index.folders.get(cur);
    if (!f) break;
    parts.unshift(f.id === DEFAULT_FOLDER ? "Notes" : f.title);
    cur = f.parentId;
  }
  return parts.join("/") || (folderId === DEFAULT_FOLDER ? "Notes" : "Unknown");
}

const childrenOf = (index: AccountIndex, except?: Set<string>) => {
  const children = new Map<string, string[]>();
  for (const f of index.folders.values()) if (f.parentId && !except?.has(f.id)) (children.get(f.parentId) ?? children.set(f.parentId, []).get(f.parentId)!).push(f.id);
  return children;
};

export function descendants(index: AccountIndex, folderId: string, children = childrenOf(index)): Set<string> {
  const out = new Set<string>();
  const stack = [folderId];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    for (const c of children.get(id) ?? []) stack.push(c);
  }
  return out;
}
