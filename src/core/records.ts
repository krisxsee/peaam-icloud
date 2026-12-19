import sharp from "sharp";
import type { AppleClient, RecordCreate } from "../apple/client";
import { recordRef, type CloudKitRecord } from "../apple/codec/cloudkit";
import { b64 } from "../apple/codec/encodeNoteRecord";
import type { ViewSize } from "../apple/codec/attachmentViewSize";
import { HASHTAG_UTI, isImage, LINK_UTI, PAPER_UTI, TABLE_UTI, URL_PREVIEW_UTI } from "../apple/codec/uti";
import type { Paper } from "./drawing";

// Field shapes Apple's own client writes, copied from captured records.

/** A new file's bytes saved at Apple, waiting for their records. */
export type Upload = { mediaId: string; asset: Record<string, unknown> };
/** A file to attach: new bytes, or a copy of another note's attachment. */
type NewFile = { name: string; uti: string; bytes: Uint8Array; upload: Upload } | { source: AttachmentSource };
/** An attachment of a shared note, with its Media record when it has a file. */
export type AttachmentSource = { attachment: CloudKitRecord; media?: CloudKitRecord };
export type LinkTarget = { id: string; title: string; owner: string };

/** A new record name, upper case as Apple's clients write them. */
export const newId = () => crypto.randomUUID().toUpperCase();


const ATTACHMENT_BASE = {
  MinimumSupportedNotesVersion: { value: 0 }, Deleted: { value: 0 }, Orientation: { value: 0 }, ImageFilterType: { value: 0 },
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
    // A device recomputes this from content and rewrites the record when it differs: a table needs 2.
    MinimumSupportedNotesVersion: { value: 2 },
    SummaryEncrypted: { value: b64(summary) },
    FallbackTitle: { value: "Table" },
    FallbackSubtitleMac: { value: "Upgrade macOS to view this table." },
    FallbackSubtitleIOS: { value: "Upgrade iOS to view this table." },
    MergeableDataEncrypted: { value: mergeableDataBase64 },
  }, versionMap);
}

// An inline embed's record: what it shows and what it points at.
function inlineRecord(id: string, noteId: string, uti: string, altText: string, token: string, now: number): RecordCreate {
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
    },
  };
}

// A native note link names the target note in its token and shows its title.
const NOTE_TOKEN = "applenotes:note/";
export const linkRecord = (id: string, noteId: string, target: LinkTarget, now: number) =>
  inlineRecord(id, noteId, LINK_UTI, target.title, `${NOTE_TOKEN}${target.id.toLowerCase()}?ownerIdentifier=${target.owner}`, now);
/** The note a link's token names. */
export const linkTargetId = (token: string) => new RegExp(`${NOTE_TOKEN}([0-9a-f-]+)`, "i").exec(token)?.[1];

// A tag's identity as Apple stores it: upper case without accents, so #café and #cafe are one tag.
export const standardTag = (tag: string) => tag.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase();

export const hashtagRecord = (id: string, noteId: string, tag: string, now: number) => inlineRecord(id, noteId, HASHTAG_UTI, `#${tag}`, standardTag(tag), now);

// The account-wide entry that makes a tag real; without it the tag shows grey.
export function hashtagListRecord(id: string, tag: string, now: number): RecordCreate {
  return {
    recordName: id,
    recordType: "Hashtag",
    fields: { CreationDate: { value: now }, StandardizedContentEncrypted: { value: b64(standardTag(tag)) }, DisplayTextEncrypted: { value: b64(tag) }, MinimumSupportedNotesVersion: { value: 0 }, Deleted: { value: 0 } },
  };
}

// A card's metadata names its size for a device without a stored one: big icons show it large.
export const cardMetadataSize = (metadata: string): ViewSize => (/"small_icons"\s*:\s*false/.test(metadata) ? "large" : "small");
export function urlPreviewRecord(id: string, noteId: string, url: string, title: string, size: ViewSize, now: number, versionMap: VersionMap): RecordCreate {
  return attachment(id, noteId, URL_PREVIEW_UTI, now, {
    URLStringEncrypted: { value: b64(url) },
    TitleEncrypted: { value: b64(title) },
    MetadataData: { value: b64(JSON.stringify({ small_icons: size === "small" })) },
  }, versionMap);
}

// An image carries its pixel size; without it a device draws it in the wrong shape.
async function imageSize(bytes: Uint8Array, uti: string): Promise<Record<string, { value: number }>> {
  if (!isImage(uti)) return {};
  try {
    const m = await sharp(bytes).metadata();
    if (!m.width || !m.height) return {};
    const turned = (m.orientation ?? 1) >= 5;
    return { Width: { value: turned ? m.height : m.width }, Height: { value: turned ? m.width : m.height } };
  } catch {
    return {};
  }
}

// A drawing keeps its stroke file and picture on the Attachment itself, with no Media record. Reads see the picture until a device opens the note and renders its own.
export async function paperRecord(client: AppleClient, id: string, paper: Paper, png: Promise<Uint8Array>, noteId: string, now: number, versionMap: VersionMap): Promise<RecordCreate> {
  // Its new inks need Notes 10, the version a device writes for them.
  return attachment(id, noteId, PAPER_UTI, now, { ...(await paperFields(client, id, paper, png)), PaperAssets: { value: [] }, MinimumSupportedNotesVersion: { value: 10 } }, versionMap);
}
// A drawing's stroke file, picture, size and the canvas metadata a device writes. Devices draw the thumbnails on open.
async function paperFields(client: AppleClient, id: string, paper: Paper, png: Promise<Uint8Array>) {
  const upload = (fieldName: string, bytes: Uint8Array | Promise<Uint8Array>) => client.uploadAsset({ recordName: id, recordType: "Attachment", fieldName, bytes });
  const [database, fallback] = await Promise.all([upload("PaperDatabase", paper.bytes), upload("FallbackImage", png)]);
  const b = paper.bounds;
  const metadata = { paperContentBoundsOriginXKey: b.x, paperContentBoundsOriginYKey: b.y, paperContentBoundsWidthKey: b.width, paperContentBoundsHeightKey: b.height, hasNewInksKey: true, hasEnhancedCanvasKey: true };
  return { PaperDatabase: { value: database }, FallbackImage: { value: fallback }, Width: { value: paper.width }, Height: { value: paper.height }, MetadataData: { value: b64(JSON.stringify(metadata)) } };
}

export async function uploadFile(client: AppleClient, bytes: Uint8Array): Promise<Upload> {
  const mediaId = newId();
  return { mediaId, asset: await client.uploadAsset({ recordName: mediaId, recordType: "Media", fieldName: "Asset", bytes }) };
}

// A file: its uploaded bytes on a Media record, plus the Attachment the note points at.
export async function fileRecords(client: AppleClient, id: string, file: NewFile, noteId: string, now: number, versionMap: VersionMap): Promise<RecordCreate[]> {
  if ("source" in file) return copyAttachmentRecords(client, id, file.source, noteId, now);
  const { mediaId, asset } = file.upload;
  return [
    { recordName: mediaId, recordType: "Media", parentRecordName: noteId, fields: { MinimumSupportedNotesVersion: { value: 14 }, Deleted: { value: 0 }, FilenameEncrypted: { value: b64(file.name) }, Asset: { value: asset } } },
    attachment(id, noteId, file.uti, now, { TitleEncrypted: { value: b64(file.name) }, FileSize: { value: file.bytes.length }, Media: { value: recordRef(mediaId) }, ...(await imageSize(file.bytes, file.uti)) }, versionMap),
  ];
}

// A copy of another note's attachment: the same records under new names, every asset uploaded again because Apple needs a new receipt.
async function copyAttachmentRecords(client: AppleClient, id: string, source: AttachmentSource, noteId: string, now: number): Promise<RecordCreate[]> {
  const mediaId = source.media ? newId() : undefined;
  // Uploads every field of both records in parallel.
  const copyFields = async (record: CloudKitRecord, recordId: string): Promise<Record<string, unknown>> =>
    Object.fromEntries(await Promise.all(Object.entries(record.fields).map(async ([key, field]): Promise<[string, unknown]> => {
      if (key === "Note") return [key, { value: recordRef(noteId) }];
      if (key === "Media" && mediaId) return [key, { value: recordRef(mediaId) }];
      if (key === "CreationDate" || key === "LastModificationDate") return [key, { value: now }];
      if (field.type !== "ASSETID" && field.type !== "ASSETID_LIST") return [key, { value: field.value }];
      const assets = field.type === "ASSETID_LIST" ? (field.value as any[]) : [field.value];
      const uploaded = await Promise.all(assets.map(async (asset: any) => {
        if (!asset?.downloadURL) throw new Error(`Apple did not provide original bytes for ${key}.`);
        const response = await client.download(asset.downloadURL);
        if (!response.ok) throw new Error(`Apple could not download ${key} (${response.status}).`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        return client.uploadAsset({ recordName: recordId, recordType: record.recordType, fieldName: key, bytes });
      }));
      return [key, { value: field.type === "ASSETID_LIST" ? uploaded : uploaded[0] }];
    })));
  const [mediaFields, attachmentFields] = await Promise.all([source.media && mediaId ? copyFields(source.media, mediaId) : null, copyFields(source.attachment, id)]);
  const media = mediaFields && mediaId ? [{ recordName: mediaId, recordType: "Media", parentRecordName: noteId, fields: mediaFields }] : [];
  return [...media, { recordName: id, recordType: source.attachment.recordType, parentRecordName: noteId, fields: attachmentFields }];
}
