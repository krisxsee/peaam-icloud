import { randomBytes } from "node:crypto";
import { clearField, clone, create, isFieldSet } from "@bufbuild/protobuf";
import type { CloudKitFieldValue } from "./cloudkit.js";
import type { NoteDocument } from "./noteDocument.js";
import type { decodeNoteString } from "./noteText.js";
import { AttachmentInfoSchema, AttributeRunSchema, ParagraphStyleSchema, type AttributeRun } from "./gen/topotext_pb.js";
import { extOf, kindOf, TABLE_UTI } from "./uti.js";

/** One embedded attachment reference found in a note's body, in document order. */
export interface AttachmentReference {
  /** UUID that is *also* the CloudKit recordName of a separate `Attachment` record. */
  attachmentIdentifier: string;
  /** Uniform Type Identifier, e.g. "public.jpeg", "com.apple.m4a-audio". */
  typeUti: string;
}

/** One U+FFFC placeholder's embed: fully identified, or unknown when its `attachmentInfo` run is missing or incomplete. */
export type EmbedSlot =
  | { kind: "attachment"; ref: AttachmentReference }
  | { kind: "unknown"; typeUti?: string | undefined };

/**
 * Maps every U+FFFC to an `EmbedSlot` in document order, placed by each `attachmentInfo` run's character offset.
 * Undefined when an `attachmentInfo` run is not one character on a U+FFFC, or the runs overshoot the text: such a note is read-only.
 */
export function decodeNoteEmbedSlots(str: ReturnType<typeof decodeNoteString>): EmbedSlot[] | undefined {
  const text = str.string;

  const infoByOffset = new Map<number, NonNullable<(typeof str.attributeRun)[number]["attachmentInfo"]>>();
  let offset = 0;
  for (const run of str.attributeRun) {
    if (run.attachmentInfo !== undefined) {
      if (run.length !== 1 || text[offset] !== OBJECT_REPLACEMENT_CHARACTER) {
        return undefined;
      }
      infoByOffset.set(offset, run.attachmentInfo);
    }
    offset += run.length;
  }
  // Overshooting runs make every offset suspect; under-covering runs are fine, a placeholder there is unknown.
  if (offset > text.length) {
    return undefined;
  }

  return placeholderOffsets(text).map((i): EmbedSlot => {
    const info = infoByOffset.get(i);
    if (info !== undefined && isFieldSet(info, AttachmentInfoSchema.field.attachmentIdentifier) && isFieldSet(info, AttachmentInfoSchema.field.typeUTI)) {
      return { kind: "attachment", ref: { attachmentIdentifier: info.attachmentIdentifier, typeUti: info.typeUTI } };
    }
    return { kind: "unknown", typeUti: info !== undefined && isFieldSet(info, AttachmentInfoSchema.field.typeUTI) ? info.typeUTI : undefined };
  });
}

/** Apple's placeholder character for any embedded object. */
export const OBJECT_REPLACEMENT_CHARACTER = "\uFFFC";

/** Replaces each U+FFFC, in order, with its entry in `replacements`; a missing entry leaves the placeholder. */
export function renderPlaceholders(bodyText: string, replacements: readonly (string | undefined)[]): string {
  if (replacements.length === 0) {
    return bodyText;
  }
  let index = 0;
  return bodyText.replaceAll(OBJECT_REPLACEMENT_CHARACTER, () => {
    const replacement = replacements[index];
    index += 1;
    return replacement ?? OBJECT_REPLACEMENT_CHARACTER;
  });
}

/** A Media record's file name, or its record name with a guessed extension. Every drawing is named Drawing. */
export function decodeAttachmentFilename(field: CloudKitFieldValue | undefined, recordName: string, typeUti: string): string {
  if (kindOf(typeUti) === "drawing") return "Drawing";
  if (field && typeof field.value === "string") {
    const name = Buffer.from(field.value, "base64").toString("utf-8");
    if (name.length > 0) {
      return name;
    }
  }
  const ext = extOf(typeUti);
  return ext ? `${recordName}.${ext}` : recordName;
}

interface AttachmentAsset {
  downloadURL: string;
  fileChecksum: string;
  size?: number;
}

/** The download URL and checksum of an ASSETID field, such as a Media record's `Asset`. */
export function parseAssetField(field: CloudKitFieldValue | undefined): AttachmentAsset | undefined {
  if (!field || field.type !== "ASSETID" || typeof field.value !== "object" || field.value === null) {
    return undefined;
  }
  const value = field.value as Record<string, unknown>;
  if (typeof value.downloadURL !== "string" || typeof value.fileChecksum !== "string") {
    return undefined;
  }
  return { downloadURL: value.downloadURL, fileChecksum: value.fileChecksum, ...(typeof value.size === "number" ? { size: value.size } : {}) };
}

/** Offsets of every placeholder in a text, in order. */
export function placeholderOffsets(text: string): number[] {
  const out: number[] = [];
  for (let i = text.indexOf(OBJECT_REPLACEMENT_CHARACTER); i !== -1; i = text.indexOf(OBJECT_REPLACEMENT_CHARACTER, i + 1)) out.push(i);
  return out;
}

// Marks the U+FFFC at `offset` as an embed, as Apple's clients do: one attribute run of length 1 with attachmentInfo,
// its own paragraph id and no link field, or the Mac editor rewrites the note on open. Files also carry the direction
// flag; tables don't.
export function attachEmbedRun(doc: NoteDocument, offset: number, ref: AttachmentReference): void {
  if (doc.text[offset] !== OBJECT_REPLACEMENT_CHARACTER) throw new Error(`No placeholder at offset ${offset}`);
  // The marker takes the style of the run it splits, or none when no run covers the placeholder.
  const marker = (from?: AttributeRun) => {
    const run = from ? clone(AttributeRunSchema, from) : create(AttributeRunSchema, {});
    run.length = 1;
    run.attachmentInfo = create(AttachmentInfoSchema, { attachmentIdentifier: ref.attachmentIdentifier, typeUTI: ref.typeUti });
    clearField(run, AttributeRunSchema.field.link);
    run.paragraphStyle ??= create(ParagraphStyleSchema, {});
    if (!run.paragraphStyle.uuid?.length) run.paragraphStyle.uuid = new Uint8Array(randomBytes(16));
    if (ref.typeUti === TABLE_UTI) clearField(run.paragraphStyle, ParagraphStyleSchema.field.writingDirection);
    else run.paragraphStyle.writingDirection ||= 1;
    return run;
  };
  const out: AttributeRun[] = [];
  let at = 0;
  let done = false;
  for (const run of doc.attributeRuns) {
    const start = at;
    const end = at + run.length;
    at = end;
    if (done || offset < start || offset >= end) {
      out.push(run);
      continue;
    }
    if (offset > start) out.push(Object.assign(clone(AttributeRunSchema, run), { length: offset - start }));
    out.push(marker(run));
    if (end > offset + 1) out.push(Object.assign(clone(AttributeRunSchema, run), { length: end - offset - 1 }));
    done = true;
  }
  if (!done) {
    // Runs may under-cover the text: a plain run pads up to the placeholder.
    if (offset > at) out.push(create(AttributeRunSchema, { length: offset - at }));
    out.push(marker());
  }
  doc.attributeRuns = out;
}
