import { recordRef, type CloudKitRecord } from "./cloudkit.js";

// Field sets for `records/modify`, matching what Apple's own clients send.

// Cuts a long first line at a word within 76 characters and ends it with …, as a Mac stores it; devices derive the title again on their own edits.
const TITLE_MAX_LENGTH = 76;

// A Mac cuts the snippet at 255 characters, mid-word.
const SNIPPET_MAX_LENGTH = 255;

// The part of the first line the title keeps: all of it, or up to a word within 76 characters.
function titlePart(text: string): string {
  const lineEnd = text.indexOf("\n");
  const firstLine = lineEnd === -1 ? text : text.slice(0, lineEnd);
  if (firstLine.length <= TITLE_MAX_LENGTH) return firstLine;
  const wordBoundary = firstLine.lastIndexOf(" ", TITLE_MAX_LENGTH);
  return wordBoundary > 0 ? firstLine.slice(0, wordBoundary) : firstLine.slice(0, TITLE_MAX_LENGTH);
}

// Empty lines above the first line with text, which devices skip for the title and snippet.
const fromText = (text: string) => text.slice(/^(?:[^\S\n]*\n)*/.exec(text)![0].length);

// The title Apple stores: the first line with text, or its cut part ending with ….
function deriveNoteTitle(all: string): string {
  const text = fromText(all);
  const part = titlePart(text), lineEnd = text.indexOf("\n");
  return part.length < (lineEnd === -1 ? text.length : lineEnd) ? `${part}…` : part;
}

// The rest of a cut first line, or else the next line; empty when nothing follows.
function deriveNoteSnippet(all: string): string {
  const text = fromText(all);
  const afterTitle = text.slice(titlePart(text).length).replace(/^\s+/, "");
  const lineEnd = afterTitle.indexOf("\n");
  return (lineEnd === -1 ? afterTitle : afterTitle.slice(0, lineEnd)).slice(0, SNIPPET_MAX_LENGTH);
}

/** Text as CloudKit stores an encrypted string field: UTF-8 in base64. */
export const b64 = (text: string): string => Buffer.from(text, "utf-8").toString("base64");

/** Copies a field of the current record, value only, when present. */
function echo(fields: Record<string, UpdateFieldValue>, current: CloudKitRecord, name: string): void {
  const field = current.fields[name];
  if (field !== undefined) fields[name] = { value: field.value };
}

/** A write field is a bare `{value}`; types only appear on reads. */
interface UpdateFieldValue {
  value: unknown;
}

// Echoed verbatim from the current record on every update, in this order.
const ECHOED_FIELDS = [
  "MinimumSupportedNotesVersion",
  "Folders",
  "Deleted",
  "Folder",
  "CreationDate",
  "ReplicaIDToNotesVersionDataEncrypted",
  "FoldersModificationDate",
  "AttachmentViewType",
  "PaperStyleType",
  "ReplicaIDToUserIDEncrypted",
] as const;

// Updates send these as their current value or null; moves and creates send empty objects (`{value: undefined}` serializes to `{}`).
const PLACEHOLDER_FIELDS = ["FirstAttachmentThumbnail", "FirstAttachmentUTIEncrypted", "TextDataAsset"] as const;

/** Deleting a note is an ordinary update that moves it here; Apple never force-deletes. */
export const TRASH_FOLDER_RECORD_NAME = "TrashFolder-CloudKit";

// Moves a note to a folder, Recently Deleted included. Fields are copied without decoding, so a broken note still moves.
export function buildNoteMoveFields(current: CloudKitRecord, folderRecordName: string, nowMs: number): Record<string, UpdateFieldValue> {
  const fields: Record<string, UpdateFieldValue> = {};
  echo(fields, current, "CreationDate");
  fields.ModificationDate = { value: nowMs };
  echo(fields, current, "TitleEncrypted");
  fields.Folders = { value: [recordRef(folderRecordName)] };
  fields.FoldersModificationDate = { value: nowMs };
  fields.Folder = { value: recordRef(folderRecordName) };
  echo(fields, current, "SnippetEncrypted");
  for (const name of PLACEHOLDER_FIELDS) {
    fields[name] = { value: undefined };
  }
  echo(fields, current, "TextDataEncrypted");
  return fields;
}

/** The account's replica maps devices stamp on every note: replica to Notes version, replica to user. */
type NoteMaps = { notesVersion?: string; userId?: string };

export function buildNoteCreateFields(
  newTextDataBase64: string,
  newText: string,
  nowMs: number,
  folderRecordName: string,
  maps: NoteMaps,
): Record<string, UpdateFieldValue> {
  const folder = recordRef(folderRecordName);
  const fields: Record<string, UpdateFieldValue> = {
    CreationDate: { value: nowMs },
    Folders: { value: [folder] },
    Folder: { value: folder },
    // Devices merge folder membership by this date; without it a stale local copy can win.
    FoldersModificationDate: { value: nowMs },
    // The fields a device writes on a new note, sent up front so it has nothing to add.
    MinimumSupportedNotesVersion: { value: 14 },
    AttachmentViewType: { value: 0 },
    PaperStyleType: { value: 0 },
    ...(maps.notesVersion && maps.userId ? { ReplicaIDToNotesVersionDataEncrypted: { value: maps.notesVersion }, ReplicaIDToUserIDEncrypted: { value: maps.userId } } : {}),
    Deleted: { value: 0 },
    ModificationDate: { value: nowMs },
    TitleEncrypted: { value: b64(deriveNoteTitle(newText)) },
    SnippetEncrypted: { value: b64(deriveNoteSnippet(newText)) },
  };
  for (const name of PLACEHOLDER_FIELDS) {
    fields[name] = { value: undefined };
  }
  fields.TextDataEncrypted = { value: newTextDataBase64 };
  return fields;
}

export function buildFolderCreateFields(title: string, parentRecordName: string, nowMs: number): Record<string, UpdateFieldValue> {
  return {
    TitleEncrypted: { value: b64(title) },
    TitleModificationDate: { value: nowMs },
    MinimumSupportedNotesVersion: { value: 0 },
    ParentFolder: { value: recordRef(parentRecordName) },
    ParentModificationDate: { value: nowMs },
  };
}

export function buildFolderRenameFields(title: string, nowMs: number): Record<string, UpdateFieldValue> {
  return {
    TitleEncrypted: { value: b64(title) },
    TitleModificationDate: { value: nowMs },
  };
}

export function buildFolderMoveFields(parentRecordName: string, nowMs: number): Record<string, UpdateFieldValue> {
  return {
    ParentFolder: { value: recordRef(parentRecordName) },
    ParentModificationDate: { value: nowMs },
  };
}

/** New text and derived title and snippet; everything else echoed from the current record. */
export function buildNoteUpdateFields(
  current: CloudKitRecord,
  newTextDataBase64: string,
  newText: string,
  modificationDateMs: number,
): Record<string, UpdateFieldValue> {
  const fields: Record<string, UpdateFieldValue> = {
    ModificationDate: { value: modificationDateMs },
    TitleEncrypted: { value: b64(deriveNoteTitle(newText)) },
  };

  for (const name of ECHOED_FIELDS) echo(fields, current, name);

  fields.SnippetEncrypted = { value: b64(deriveNoteSnippet(newText)) };

  for (const name of PLACEHOLDER_FIELDS) {
    fields[name] = { value: current.fields[name]?.value ?? null };
  }

  fields.TextDataEncrypted = { value: newTextDataBase64 };
  return fields;
}
