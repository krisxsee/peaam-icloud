import type { CloudKitRecord } from "./cloudkit.js";
import { decodeNoteEmbedSlots, type AttachmentReference, type EmbedSlot } from "./noteAttachments.js";
import { decodeNoteFormat, type FormatParagraph } from "./noteFormat.js";
import { decodeNoteString } from "./noteText.js";
import { renderNoteMarkdown } from "./renderNoteMarkdown.js";

export type OkNoteDecodeResult = {
  status: "ok";
  /** The note's real first line; Apple's stored title is truncated display metadata. */
  titleLine: string;
  /** The note's plain visible text, the text the CRDT stores. */
  bodyText: string;
  /** The note as markdown with U+FFFC placeholders in place, or `bodyText` when the note is read-only. */
  markdownText: string;
  /** The formatting behind `markdownText`; undefined exactly when `markdownText` falls back to `bodyText`. */
  format: FormatParagraph[] | undefined;
  /** One entry per U+FFFC in `bodyText`, in order; empty when the embeds cannot be placed. */
  embedSlots: EmbedSlot[];
  /** The fully identified references among `embedSlots`, in the same order. */
  attachments: AttachmentReference[];
  /** False when an edit could lose content: embeds that can't be placed, or an unknown paragraph style. */
  publishable: boolean;
  unpublishableReason?: string | undefined;
};

/** "undecodable" is permanent; "missing-body" may pass. */
type NoteDecodeResult =
  | { status: "deleted" }
  | { status: "unsyncable"; reason: "undecodable" | "missing-body" | "locked" }
  | OkNoteDecodeResult;

/** Whether a password locks the note in Apple Notes. */
export const isLocked = (record: CloudKitRecord) => !!(record.fields.CryptoSalt || record.fields.CryptoWrappedKey);

export function classifyNoteRecord(record: CloudKitRecord): NoteDecodeResult {
  if (isGone(record)) {
    return { status: "deleted" };
  }

  if (isLocked(record)) {
    return { status: "unsyncable", reason: "locked" };
  }

  const textField = record.fields.TextDataEncrypted;
  if (!textField || typeof textField.value !== "string") {
    return { status: "unsyncable", reason: "missing-body" };
  }

  return classifyNoteText(Buffer.from(textField.value, "base64"));
}

/** A note's compressed text as read sees it. A write checks what it sends with this. */
export function classifyNoteText(compressed: Buffer): NoteDecodeResult {
  let str: ReturnType<typeof decodeNoteString>;
  try {
    str = decodeNoteString(compressed);
  } catch {
    return { status: "unsyncable", reason: "undecodable" };
  }
  const bodyText = str.string;
  const attributeRuns = str.attributeRun;

  // Devices title a note by its first line with text.
  const titleLine = bodyText.split("\n").find((l) => l.trim()) ?? "";
  const embedSlots = decodeNoteEmbedSlots(str);
  if (embedSlots === undefined) {
    // Placeholders can't be trusted, so the note reads as plain text and is read-only.
    return {
      status: "ok",
      titleLine,
      bodyText,
      markdownText: bodyText,
      format: undefined,
      embedSlots: [],
      attachments: [],
      publishable: false,
      unpublishableReason: "contains unrecognized embedded content this tool couldn't parse or place precisely",
    };
  }

  const attachments = embedSlots.filter((slot): slot is EmbedSlot & { kind: "attachment" } => slot.kind === "attachment").map((slot) => slot.ref);
  const base = { status: "ok" as const, titleLine, bodyText, embedSlots, attachments };

  const format = decodeNoteFormat(bodyText, attributeRuns);
  if (format.status !== "ok") {
    return {
      ...base,
      markdownText: bodyText,
      format: undefined,
      publishable: false,
      unpublishableReason: format.reason,
    };
  }
  return { ...base, markdownText: renderNoteMarkdown(format.paragraphs), format: format.paragraphs, publishable: true };
}

/** Deleted or flagged deleted; a note in Recently Deleted is live. A tombstone may come without fields. */
export function isGone(record: { deleted?: boolean | undefined; fields?: CloudKitRecord["fields"] }): boolean {
  const deleted = record.fields?.Deleted?.value;
  return record.deleted === true || (typeof deleted === "number" && deleted !== 0);
}
