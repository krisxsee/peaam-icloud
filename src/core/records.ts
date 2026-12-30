import type { AppleClient, RecordCreate } from "../apple/client";
import { CARD_PICTURE_MS } from "../config";
import { recordRef, type CloudKitRecord, type RecordUpdate } from "../apple/codec/cloudkit";
import { b64 } from "../apple/codec/encodeNoteRecord";
import { DIVIDER, DIVIDER_UTI, HASHTAG_UTI, LINK_UTI, PAPER_UTI, TABLE_UTI, URL_PREVIEW_UTI } from "../apple/codec/uti";
import type { Paper } from "./drawing";
import type { Cover } from "./preview";
import type { WebFile } from "./web";

// Field shapes Apple's own client writes, copied from captured records.

/** A new file on its way to Apple. */
export type Upload = { mediaId: string; asset: Promise<Record<string, unknown>>; fields: Record<string, { value: number }>; /** A PDF's words, which only Peaam keeps. */ words?: Promise<string> };
/** Records whose files are still on their way: `ready` settles once each names what Apple stored, and only then can they be saved. */
type Pending = { records: RecordCreate[]; ready: Promise<unknown> };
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
export const cardRecord = (id: string, noteId: string, card: Card, now: number, versionMap: VersionMap) => attachment(id, noteId, URL_PREVIEW_UTI, now, cardFields(card, undefined, now), versionMap);
/** A card's picture as Apple stored it, or none when it did not load or save. */
export async function cardAsset(client: AppleClient, id: string, load?: () => Promise<Cover | undefined>): Promise<{ cover: Cover; picture: unknown } | undefined> {
  const cover = await load?.();
  const picture = cover && await client.uploadAsset({ recordName: id, recordType: "Attachment", fieldName: "PreviewImages", bytes: cover.bytes, wait: CARD_PICTURE_MS }).catch((e) => { console.warn(`[card] ${id} without its picture:`, e instanceof Error ? e.message : e); return undefined; });
  return cover && picture ? { cover: { ...cover, bytes: new Uint8Array() }, picture } : undefined;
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
export function paperRecord(client: AppleClient, id: string, paper: Paper, png: Promise<Uint8Array>, noteId: string, now: number, versionMap: VersionMap): Pending {
  const record = attachment(id, noteId, PAPER_UTI, now, { ...paperFields(paper), PaperAssets: { value: [] } }, versionMap);
  return { records: [record], ready: paperFiles(client, record, paper, png) };
}
/** An edited drawing in its own record, which keeps the photos and all else a device stored. */
export function paperUpdate(client: AppleClient, att: CloudKitRecord, paper: Paper, png: Promise<Uint8Array>, noteId: string, now: number): { record: RecordUpdate; ready: Promise<unknown> } {
  const record = { recordName: att.recordName, recordType: "Attachment", recordChangeTag: att.recordChangeTag!, fields: { ...paperFields(paper, att), LastModificationDate: { value: now } }, parentRecordName: noteId };
  return { record, ready: paperFiles(client, record, paper, png) };
}
const paperFiles = (client: AppleClient, record: RecordCreate | RecordUpdate, paper: Paper, png: Promise<Uint8Array>): Promise<unknown> => {
  const upload = (fieldName: string, bytes: Uint8Array | Promise<Uint8Array>) => client.uploadAsset({ recordName: record.recordName, recordType: "Attachment", fieldName, bytes });
  return Promise.all([upload("PaperDatabase", paper.bytes), upload("FallbackImage", png)]).then(([database, fallback]) => Object.assign(record.fields, { PaperDatabase: { value: database }, FallbackImage: { value: fallback } }));
};
// A drawing's size and the canvas metadata a device writes. Devices draw the thumbnails on open.
function paperFields(paper: Paper, before?: CloudKitRecord) {
  const b = paper.bounds;
  // Ink keys a device set stay with its strokes.
  const was = before?.fields.MetadataData ? JSON.parse(Buffer.from(before.fields.MetadataData.value as string, "base64").toString()) : {};
  const newerInks: boolean = paper.newerInks || !!was.hasNewInks2023Key;
  const metadata = { ...(newerInks && { hasNewInks2023Key: true }), ...(was.hasNewInksSpring2024Key && { hasNewInksSpring2024Key: true }), paperContentBoundsOriginXKey: b.x, paperContentBoundsOriginYKey: b.y, paperContentBoundsWidthKey: b.width, paperContentBoundsHeightKey: b.height, hasNewInksKey: true, hasEnhancedCanvasKey: true };
  // The version follows the newest ink its metadata names (apple.md); what a device drew before may need a later one.
  const version = Math.max(newerInks ? 13 : 10, Number(before?.fields.MinimumSupportedNotesVersion?.value ?? 0));
  return { MinimumSupportedNotesVersion: { value: version }, Width: { value: paper.width }, Height: { value: paper.height }, MetadataData: { value: b64(JSON.stringify(metadata)) } };
}

export function uploadFile(client: AppleClient, { bytes, width, height }: WebFile): Upload {
  const mediaId = newId();
  // An image carries its pixel size; without it a device draws it in the wrong shape.
  const fields = { FileSize: { value: bytes.length }, ...(width && height ? { Width: { value: width }, Height: { value: height } } : {}) };
  return { mediaId, asset: client.uploadAsset({ recordName: mediaId, recordType: "Media", fieldName: "Asset", bytes }), fields };
}

// A file: its uploaded bytes on a Media record, plus the Attachment the note points at.
export function fileRecords(id: string, file: { name: string; uti: string; upload: Upload }, noteId: string, now: number, versionMap: VersionMap): Pending {
  const { mediaId, asset, fields } = file.upload;
  const records = [
    { recordName: mediaId, recordType: "Media", parentRecordName: noteId, fields: { MinimumSupportedNotesVersion: { value: 14 }, Deleted: { value: 0 }, FilenameEncrypted: { value: b64(file.name) } } as Record<string, unknown> },
    attachment(id, noteId, file.uti, now, { TitleEncrypted: { value: b64(file.name) }, Media: { value: recordRef(mediaId) }, ...fields }, versionMap),
  ];
  return { records, ready: asset.then((value) => { records[0]!.fields.Asset = { value }; }) };
}

/** Copies of other notes' attachments, each with its new id: the same records under new names, pointing at the files Apple already stores. One request asks for all the files, and one more for each time the same attachment repeats. */
export function copyRecords(client: AppleClient, all: { id: string; source: AttachmentSource }[], noteId: string, now: number): Pending {
  const uses = new Map<string, number>();
  const rounds = Map.groupBy(all, ({ source: { attachment: { recordName } } }) => { const n = uses.get(recordName) ?? 0; uses.set(recordName, n + 1); return n; });
  const made = [...rounds.values()].map((round) => copyOnce(client, round, noteId, now));
  return { records: made.flatMap((m) => m.records), ready: Promise.all(made.map((m) => m.ready)) };
}
function copyOnce(client: AppleClient, all: { id: string; source: AttachmentSource }[], noteId: string, now: number): Pending {
  const copies = all.flatMap(({ id, source }) => {
    const mediaId = source.media && newId();
    const named = source.name ? { TitleEncrypted: b64(source.name), FilenameEncrypted: b64(source.name) } : {};
    const set: Record<string, unknown> = { ...named, Note: recordRef(noteId), ...(mediaId ? { Media: recordRef(mediaId) } : {}), CreationDate: now, LastModificationDate: now, Deleted: 0 };
    return [...(source.media ? [{ record: source.media, recordName: mediaId!, set }] : []), { record: source.attachment, recordName: id, set }];
  });
  const records: RecordCreate[] = copies.map(({ record, recordName, set }) => ({
    recordName, recordType: record.recordType, parentRecordName: noteId,
    fields: Object.fromEntries(Object.entries(record.fields).map(([key, field]) => [key, { value: set[key] ?? field.value }])),
  }));
  const files = copies.flatMap(({ record }, at) => Object.entries(record.fields).flatMap(([fieldName, { type, value }]) =>
    type === "ASSETID" ? [{ at, asset: { recordName: record.recordName, fieldName } }]
    : type === "ASSETID_LIST" ? (value as unknown[]).map((_, listIndex) => ({ at, asset: { recordName: record.recordName, fieldName, listIndex } })) : []));
  const ready = files.length ? client.reuseAssets(files.map((f) => f.asset)).then((stored) => {
    const lists = new Map<string, unknown[]>();
    files.forEach(({ at, asset }, n) => {
      if (!("listIndex" in asset)) { records[at]!.fields[asset.fieldName] = { value: stored[n] }; return; }
      const key = `${at} ${asset.fieldName}`, list = lists.get(key) ?? [];
      list.push(stored[n]);
      lists.set(key, list);
      records[at]!.fields[asset.fieldName] = { value: list };
    });
  }) : Promise.resolve();
  return { records, ready };
}
