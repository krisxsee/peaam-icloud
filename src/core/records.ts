import type { AppleClient, RecordCreate } from "../apple/client";
import { CARD_PICTURE_MS } from "../config";
import { recordRef, type CloudKitRecord } from "../apple/codec/cloudkit";
import { b64 } from "../apple/codec/encodeNoteRecord";
import { DIVIDER, DIVIDER_UTI, HASHTAG_UTI, LINK_UTI, PAPER_UTI, TABLE_UTI, URL_PREVIEW_UTI } from "../apple/codec/uti";
import type { Paper } from "./drawing";
import type { Cover } from "./preview";
import type { WebFile } from "./web";

// Field shapes Apple's own client writes, copied from captured records.

/** A new file's bytes saved at Apple, waiting for their records. */
export type Upload = { mediaId: string; asset: Record<string, unknown>; fields: Record<string, { value: number }>; /** A PDF's words, which only Peaam keeps. */ words?: string };
/** An attachment of a shared note, with its Media record when it has a file. */
export type AttachmentSource = { attachment: CloudKitRecord; media?: CloudKitRecord; /** A new file name. */ name?: string };
export type LinkTarget = { id: string; title: string; owner: string };

/** A new record name, upper case as Apple's clients write them. */
export const newId = () => crypto.randomUUID().toUpperCase();


const ATTACHMENT_BASE = {
  MinimumSupportedNotesVersion: { value: 14 }, Deleted: { value: 0 }, Orientation: { value: 0 }, ImageFilterType: { value: 0 },
  HandwritingSummaryVersion: { value: 0 }, ImageClassificationSummaryVersion: { value: 0 }, OcrSummaryVersion: { value: 0 },
  CroppingQuadBottomLeftX: { value: 0 }, CroppingQuadBottomLeftY: { value: 0 }, CroppingQuadBottomRightX: { value: 1 }, CroppingQuadBottomRightY: { value: 0 },
  CroppingQuadTopLeftX: { value: 0 }, CroppingQuadTopLeftY: { value: 1 }, CroppingQuadTopRightX: { value: 1 }, CroppingQuadTopRightY: { value: 1 },
};

/** The account's replica version map, the same on every attachment. A new attachment carries a copy, so a device has nothing to save on open. */
type VersionMap = string | undefined;

function attachment(id: string, noteId: string, uti: string, now: number, extra: Record<string, unknown>, versionMap: VersionMap): RecordCreate {
  return {
    recordName: id,
    recordType: "Attachment",
    parentRecordName: noteId,
    fields: { ...ATTACHMENT_BASE, UTI: { value: uti }, UTIEncrypted: { value: b64(uti) }, CreationDate: { value: now }, LastModificationDate: { value: now }, Note: { value: recordRef(noteId) }, ...(versionMap ? { ReplicaIDToNotesVersionDataEncrypted: { value: versionMap } } : {}), ...extra },
  };
}

// `summary` is the cell text one per line, the form Apple's devices index for on-device search.
export function tableRecord(id: string, noteId: string, mergeableDataBase64: string, now: number, summary: string, versionMap: VersionMap): RecordCreate {
  return attachment(id, noteId, TABLE_UTI, now, {
    MinimumSupportedNotesVersion: { value: 14 },
    SummaryEncrypted: { value: b64(summary) },
    FallbackTitle: { value: "Table" },
    FallbackSubtitleMac: { value: "Upgrade macOS to view this table." },
    FallbackSubtitleIOS: { value: "Upgrade iOS to view this table." },
    MergeableDataEncrypted: { value: mergeableDataBase64 },
  }, versionMap);
}

// An inline embed's record: what it shows and what it points at. One in a table cell names the table as `parent`.
function inlineRecord(id: string, noteId: string, uti: string, altText: string, token: string, now: number, parent?: string): RecordCreate {
  return {
    recordName: id,
    recordType: "InlineAttachment",
    parentRecordName: noteId,
    fields: {
      MinimumSupportedNotesVersion: { value: 14 }, Deleted: { value: 0 }, CreationDate: { value: now },
      UTIEncrypted: { value: b64(uti) },
      AltTextEncrypted: { value: b64(altText) },
      TokenContentIdentifierEncrypted: { value: b64(token) },
      Note: { value: recordRef(noteId) },
      ...(parent ? { ParentAttachment: { value: recordRef(parent) } } : {}),
    },
  };
}

// A native note link names the target note in its token and shows its title.
const NOTE_TOKEN = "applenotes:note/";
export const linkRecord = (id: string, noteId: string, target: LinkTarget, now: number, parent?: string) =>
  inlineRecord(id, noteId, LINK_UTI, target.title, `${NOTE_TOKEN}${target.id.toLowerCase()}?ownerIdentifier=${target.owner}`, now, parent);
/** The note a link's token names. */
export const linkTargetId = (token: string) => new RegExp(`${NOTE_TOKEN}([0-9a-f-]+)`, "i").exec(token)?.[1];

// A tag's identity as Apple stores it: upper case without accents, so #café and #cafe are one tag.
export const standardTag = (tag: string) => tag.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();

export const hashtagRecord = (id: string, noteId: string, tag: string, now: number, parent?: string) => inlineRecord(id, noteId, HASHTAG_UTI, `#${tag}`, standardTag(tag), now, parent);

export const dividerRecord = (id: string, noteId: string, now: number) => inlineRecord(id, noteId, DIVIDER_UTI, DIVIDER, DIVIDER_UTI, now);

/** A stored math result as the AI reads it. */
export const resultShown = (text: string) => text.replace(/\u200e/g, "").replace(/\u2009/g, " ");

// The account-wide entry that makes a tag real; without it the tag shows grey.
export function hashtagListRecord(id: string, tag: string, now: number): RecordCreate {
  return {
    recordName: id,
    recordType: "Hashtag",
    fields: { CreationDate: { value: now }, StandardizedContentEncrypted: { value: b64(standardTag(tag)) }, DisplayTextEncrypted: { value: b64(tag) }, MinimumSupportedNotesVersion: { value: 0 }, Deleted: { value: 0 } },
  };
}

/** What a link card shows. */
export type Card = { url: string; title: string; summary?: string; cover?: Cover };
// The page's own picture and words go with the card, as a device saves them. `small_icons` says the page has an icon and no picture; the size lives in a record of its own.
export async function urlPreviewRecord(client: AppleClient, id: string, noteId: string, card: Card, now: number, versionMap: VersionMap): Promise<RecordCreate> {
  const { cover } = card;
  const picture = cover && await client.uploadAsset({ recordName: id, recordType: "Attachment", fieldName: "PreviewImages", bytes: cover.bytes, wait: CARD_PICTURE_MS }).catch((e) => { console.warn(`[card] ${id} without its picture:`, e instanceof Error ? e.message : e); return undefined; });
  return attachment(id, noteId, URL_PREVIEW_UTI, now, cardFields(card, picture, now), versionMap);
}
/** The fields of a link card, with the picture Apple has stored for it. */
export function cardFields({ url, title, summary, cover }: Card, picture: unknown, now: number): Record<string, { value: unknown }> {
  const map = URL.parse(url)?.hostname === "maps.apple.com";
  return {
    MinimumSupportedNotesVersion: { value: 14 },
    URLStringEncrypted: { value: b64(url) },
    TitleEncrypted: { value: b64(title) },
    ...(summary ? { SummaryEncrypted: { value: b64(summary) } } : {}),
    ...(map ? {} : { MetadataData: { value: b64(JSON.stringify({ small_icons: !(cover && picture) })) } }),
    ...(cover && picture ? { PreviewImages: { value: [picture] }, PreviewWidths: { value: [cover.width] }, PreviewHeights: { value: [cover.height] }, PreviewScales: { value: [1] }, PreviewScaleWhenDrawings: { value: [1] }, PreviewAppearances: { value: [0] }, PreviewUpdateDate: { value: now } } : {}),
  };
}

// A drawing keeps its stroke file and picture on the Attachment itself, with no Media record. Reads see the picture until a device opens the note and renders its own.
export async function paperRecord(client: AppleClient, id: string, paper: Paper, png: Promise<Uint8Array>, noteId: string, now: number, versionMap: VersionMap, before?: CloudKitRecord): Promise<RecordCreate> {
  // The photos on an edited drawing are files Apple already stores, listed on its record.
  const photos = ((before?.fields.PaperAssets?.value as unknown[] | undefined) ?? []).map((_, listIndex) => ({ recordName: before!.recordName, fieldName: "PaperAssets", listIndex }));
  const [{ newerInks, ...fields }, assets] = await Promise.all([paperFields(client, id, paper, png, before), photos.length ? client.reuseAssets(photos) : []]);
  // The version follows the newest ink its metadata names (apple.md); what a device drew before may need a later one.
  const version = Math.max(newerInks ? 13 : 10, Number(before?.fields.MinimumSupportedNotesVersion?.value ?? 0));
  return attachment(id, noteId, PAPER_UTI, now, { ...fields, PaperAssets: { value: assets }, MinimumSupportedNotesVersion: { value: version } }, versionMap);
}
// A drawing's stroke file, picture, size and the canvas metadata a device writes. Devices draw the thumbnails on open.
async function paperFields(client: AppleClient, id: string, paper: Paper, png: Promise<Uint8Array>, before?: CloudKitRecord) {
  const upload = (fieldName: string, bytes: Uint8Array | Promise<Uint8Array>) => client.uploadAsset({ recordName: id, recordType: "Attachment", fieldName, bytes });
  const [database, fallback] = await Promise.all([upload("PaperDatabase", paper.bytes), upload("FallbackImage", png)]);
  const b = paper.bounds;
  // Ink keys a device set stay with its strokes.
  const was = before?.fields.MetadataData ? JSON.parse(Buffer.from(before.fields.MetadataData.value as string, "base64").toString()) : {};
  const newerInks: boolean = paper.newerInks || !!was.hasNewInks2023Key;
  const metadata = { ...(newerInks && { hasNewInks2023Key: true }), ...(was.hasNewInksSpring2024Key && { hasNewInksSpring2024Key: true }), paperContentBoundsOriginXKey: b.x, paperContentBoundsOriginYKey: b.y, paperContentBoundsWidthKey: b.width, paperContentBoundsHeightKey: b.height, hasNewInksKey: true, hasEnhancedCanvasKey: true };
  return { newerInks, PaperDatabase: { value: database }, FallbackImage: { value: fallback }, Width: { value: paper.width }, Height: { value: paper.height }, MetadataData: { value: b64(JSON.stringify(metadata)) } };
}

export async function uploadFile(client: AppleClient, { bytes, width, height }: WebFile): Promise<Upload> {
  const mediaId = newId();
  // An image carries its pixel size; without it a device draws it in the wrong shape.
  const fields = { FileSize: { value: bytes.length }, ...(width && height ? { Width: { value: width }, Height: { value: height } } : {}) };
  return { mediaId, asset: await client.uploadAsset({ recordName: mediaId, recordType: "Media", fieldName: "Asset", bytes }), fields };
}

// A file: its uploaded bytes on a Media record, plus the Attachment the note points at.
export function fileRecords(id: string, file: { name: string; uti: string; upload: Upload }, noteId: string, now: number, versionMap: VersionMap): RecordCreate[] {
  const { mediaId, asset, fields } = file.upload;
  return [
    { recordName: mediaId, recordType: "Media", parentRecordName: noteId, fields: { MinimumSupportedNotesVersion: { value: 14 }, Deleted: { value: 0 }, FilenameEncrypted: { value: b64(file.name) }, Asset: { value: asset } } },
    attachment(id, noteId, file.uti, now, { TitleEncrypted: { value: b64(file.name) }, Media: { value: recordRef(mediaId) }, ...fields }, versionMap),
  ];
}

/** Copies of other notes' attachments, each with its new id: the same records under new names, pointing at the files Apple already stores. One request asks for all the files, and one more for each time the same attachment repeats. */
export async function copyRecords(client: AppleClient, all: { id: string; source: AttachmentSource }[], noteId: string, now: number): Promise<RecordCreate[]> {
  const uses = new Map<string, number>();
  const rounds = Map.groupBy(all, ({ source: { attachment: { recordName } } }) => { const n = uses.get(recordName) ?? 0; uses.set(recordName, n + 1); return n; });
  return (await Promise.all([...rounds.values()].map((round) => copyOnce(client, round, noteId, now)))).flat();
}
async function copyOnce(client: AppleClient, all: { id: string; source: AttachmentSource }[], noteId: string, now: number): Promise<RecordCreate[]> {
  const copies = all.flatMap(({ id, source }) => {
    const mediaId = source.media && newId();
    const named = source.name ? { TitleEncrypted: b64(source.name), FilenameEncrypted: b64(source.name) } : {};
    const set: Record<string, unknown> = { ...named, Note: recordRef(noteId), ...(mediaId ? { Media: recordRef(mediaId) } : {}), CreationDate: now, LastModificationDate: now, Deleted: 0 };
    return [...(source.media ? [{ record: source.media, recordName: mediaId!, set }] : []), { record: source.attachment, recordName: id, set }];
  });
  const stored = copies.flatMap(({ record }) => Object.entries(record.fields).flatMap(([fieldName, { type, value }]) =>
    type === "ASSETID" ? [{ recordName: record.recordName, fieldName }]
    : type === "ASSETID_LIST" ? (value as unknown[]).map((_, listIndex) => ({ recordName: record.recordName, fieldName, listIndex })) : []));
  const reused = stored.length ? await client.reuseAssets(stored) : [];
  return copies.map(({ record, recordName, set }) => ({
    recordName, recordType: record.recordType, parentRecordName: noteId,
    fields: Object.fromEntries(Object.entries(record.fields).map(([key, field]) => {
      const assets = reused.filter((_, n) => stored[n]!.recordName === record.recordName && stored[n]!.fieldName === key);
      return [key, { value: field.type === "ASSETID_LIST" ? assets : assets[0] ?? set[key] ?? field.value }];
    })),
  }));
}
