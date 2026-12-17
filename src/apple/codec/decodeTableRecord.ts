/**
 * Reads and writes a table's `MergeableDataEncrypted` payload (`com.apple.notes.table`): a GFM pipe table on one side, Apple's object-pool CRDT on the other.
 *
 * Shape after decompression (`proto/crdt.proto` holds the field names):
 *
 *   versioned_document.Document > Version.data (see `versionedDocument.ts`)
 *   CRDT.Document
 *     .object[]    object pool, addressed by an ObjectID's `objectIndex` ("ref N")
 *     .keyItem[]   key-name table
 *     .uuidItem[]  UUID table (16-byte UUIDs)
 *     .version     version vector (see `mergeableDataPool.ts`)
 *
 * `pool[0]` is the table object: a `custom` object whose `crRows`, `crColumns` and `cellColumns` keys each hold a ref.
 *
 * `crRows`/`crColumns` are `tsOrderedSet` objects:
 *  - `.array.array.attachments[]` is the visual order, each entry a 16-byte identity UUID; `attachmentIndex` is redundant.
 *  - `.array.array.contents` mirrors that list, one U+FFFC per entry, for Apple's concurrent-insert merge; decode ignores it, every edit maintains it by topotext splice.
 *  - `.array.dictionary` redirects each entry's ordering identity to its content identity; `parseOrderedSet` follows it.
 *  - `.set` holds one `{key, value}` self-pair per live entry; decode ignores it, every edit keeps it in sync.
 *
 * A row/column identity object is a `custom` object with one `UUIDIndex` entry, an inline number into the UUID table; that number, never the pool ref, is the join key.
 * Every row/column is born as a pair: an ordering identity (in `attachments` and `set`) and a content identity (keying `cellColumns` and row-maps), joined by a redirect.
 * Deletion keeps both identities and the redirect forever, so long-lived tables carry identities no live position uses.
 *
 * `cellColumns` maps column identity ref to row-map ref; each row-map maps row identity ref to cell-text ref.
 * A cell-text object is a `topotext.String` whose `.string` is the cell text decode reads directly (`tableCellEdit.ts` maintains its run history).
 *
 * Row 0 is an ordinary row; it renders as the GFM header only because GFM requires one.
 */

import { fromBinary, isFieldSet, toBinary } from "@bufbuild/protobuf";
import { compressNoteDocument, decompressNoteDocument } from "./noteText.js";
import { renderMarkdownTable } from "./markdownTable.js";
import { inlineStyleOfRun, inlineStylesEqual, PLAIN_STYLE, pushSpan, type InlineSpan } from "./noteFormat.js";
import { requireKeyIndex, type MergeableDataPool } from "./mergeableDataPool.js";
import {
  DocumentSchema as CrdtDocumentSchema,
  ObjectIDSchema,
  type Document as CrdtDocument,
  type Document_DocObject as DocObject,
  type ObjectID,
  type OrderedSet as OrderedSetMessage,
} from "./gen/crdt_pb.js";
import type { AttributeRun, String as TopotextString } from "./gen/topotext_pb.js";
import { parseVersionedDocument, encodeVersionedDocument, type VersionedDocument } from "./versionedDocument.js";
import { bytesEqual } from "./noteDocument.js";

// protobuf-es v2 tracks proto2 explicit-presence fields via hasOwnProperty.
// When fromBinary parses a required field whose wire value equals the default (0),
// the value stays on the prototype and hasOwnProperty returns false, so toBinary
// throws "required field not set." Forcing an own property fixes it.
const own = (obj: any, key: string) => { if (!Object.prototype.hasOwnProperty.call(obj, key)) Object.defineProperty(obj, key, { value: obj[key], writable: true, enumerable: true, configurable: true }); };

function fixRequiredFields(doc: CrdtDocument): void {
  for (const obj of doc.object) {
    if (obj.string) fixTopotextString(obj.string);
  }
}

function fixTopotextString(s: TopotextString): void {
  for (const sub of s.substring) {
    own(sub, "length");
    if (sub.charID) { own(sub.charID, "replicaID"); own(sub.charID, "clock"); }
    if (sub.timestamp) { own(sub.timestamp, "replicaID"); own(sub.timestamp, "clock"); }
  }
  if (s.timestamp) {
    for (const clock of s.timestamp.clock) {
      own(clock, "replicaUUID");
      for (const rc of clock.replicaClock) { own(rc, "clock"); }
    }
  }
}

export const OBJECT_INDEX_FIELD = ObjectIDSchema.fields.find((f) => f.localName === "objectIndex")!;
const UNSIGNED_INTEGER_VALUE_FIELD = ObjectIDSchema.fields.find((f) => f.localName === "unsignedIntegerValue")!;
const STRING_VALUE_FIELD = ObjectIDSchema.fields.find((f) => f.localName === "stringValue")!;

/** A parsed, editable table: the outer wrapper kept verbatim, the inner `CRDT.Document` mutated in place, and the three top-level refs.
 * The pool arrays are the document's own; mutate them in place, never reassign. `resolveTable` computes rows and cells fresh, since any structural edit stales them. */
export interface TableDocument extends MergeableDataPool {
  wrapper: VersionedDocument;
  document: CrdtDocument;
  crRowsRef: number;
  crColumnsRef: number;
  cellColumnsRef: number;
}

export interface TableCell {
  /** Pool index of the cell-text object (a `string`, field 10). */
  textRef: number;
  text: string;
  spans: InlineSpan[];
  embeds?: CellEmbed[];
}

/** An attachment a cell's U+FFFC stands for: a tag or a note link, by its record and Apple's type. */
export type CellEmbed = { id: string; uti: string };

export interface FormattedCell {
  text: string;
  spans: InlineSpan[];
  /** The attachment each U+FFFC in `text` stands for, in order: tags and note links typed in the cell. */
  embeds?: CellEmbed[];
}

interface ResolvedTable {
  rowCount: number;
  columnCount: number;
  /** Keyed by `cellKey`. */
  cells: Map<string, TableCell>;
}

const TABLE_OBJECT_INDEX = 0;
const LEFT_TO_RIGHT_DIRECTION = "CRTableColumnDirectionLeftToRight";

// `embedText` names what a cell's tag or note link reads as; without it the placeholder stays.
export function decodeTableMarkdown(compressedMergeableData: Buffer, embedText?: (id: string) => string | undefined): string {
  const doc = parseTableDocument(compressedMergeableData);
  return renderMarkdownTable(showCellEmbeds(gridFromTableDocument(doc), embedText));
}

export function showCellEmbeds(grid: FormattedCell[][], embedText?: (id: string) => string | undefined): FormattedCell[][] {
  if (!embedText) return grid;
  return grid.map((row) => row.map((cell) => {
    if (!cell.embeds) return cell;
    let i = 0;
    const show = (part: string) => part.replace(/\uFFFC/g, () => embedText(cell.embeds![i++]?.id ?? "") ?? "\uFFFC");
    if (!cell.spans.length) return { text: show(cell.text), spans: [] };
    // Each span grows by what its placeholders read as, so styling stays on its own characters.
    let at = 0;
    const spans = cell.spans.map((span) => { const part = show(cell.text.slice(at, at + span.length)); at += span.length; return { ...span, length: part.length, part }; });
    return { text: spans.map((s) => s.part).join(""), spans: spans.map(({ part: _, ...s }) => s) };
  }));
}

/** Every attachment a table's cells hold, so their records can load with the note's. */
export function tableEmbedIds(compressedMergeableData: Buffer): string[] {
  return gridFromTableDocument(parseTableDocument(compressedMergeableData)).flat().flatMap((c) => (c.embeds ?? []).map((e) => e.id));
}

export const EMPTY_CELL: FormattedCell = { text: "", spans: [] };

export function gridFromTableDocument(doc: TableDocument): FormattedCell[][] {
  const resolved = resolveTable(doc);
  if (resolved.columnCount === 0) {
    throw new Error("Table has no columns - refusing to guess at its structure");
  }
  return Array.from({ length: resolved.rowCount }, (_, row) => Array.from({ length: resolved.columnCount }, (_, column) => {
    const cell = resolved.cells.get(cellKey(row, column));
    return cell ? { text: cell.text, spans: cell.spans, ...(cell.embeds ? { embeds: cell.embeds } : {}) } : EMPTY_CELL;
  }));
}

/** Keys cells by visual position, since `cellColumns` names the content identity while `crRows`/`crColumns` name the ordering one. */
export function cellKey(rowPosition: number, columnPosition: number): string {
  return `${rowPosition},${columnPosition}`;
}

// --- parse / encode / round-trip ------------------------------------------

export function parseTableDocument(compressedMergeableData: Buffer): TableDocument {
  const raw = decompressNoteDocument(compressedMergeableData);
  const wrapper = parseVersionedDocument(raw);
  const document = fromBinary(CrdtDocumentSchema, wrapper.data);
  fixRequiredFields(document);
  const pool = poolFromMessage(document);
  assertLeftToRight(pool);
  const refs = resolveTableRefs(pool);
  return { ...pool, wrapper, document, ...refs };
}

/** Encodes `doc.document` as currently mutated. */
export function encodeTableDocument(doc: TableDocument): Buffer {
  const raw = encodeVersionedDocument(doc.wrapper, toBinary(CrdtDocumentSchema, doc.document));
  return compressNoteDocument(raw);
}

/** The parsed table, when its grid, with text, styling and every cell tag, survives parse, encode, parse unchanged. Bytes differ because Apple and protobuf-es order fields differently. */
export function roundTrippedTable(compressedMergeableData: Buffer): TableDocument | undefined {
  try {
    const doc = parseTableDocument(compressedMergeableData);
    return JSON.stringify(gridFromTableDocument(doc)) === JSON.stringify(gridFromTableDocument(parseTableDocument(encodeTableDocument(doc)))) ? doc : undefined;
  } catch (e) {
    console.error("[table-gate] exception:", e instanceof Error ? e.message : e);
    return undefined;
  }
}

function poolFromMessage(document: CrdtDocument): MergeableDataPool {
  const version = document.version;
  if (!version) {
    throw new Error("Table document is missing its version vector (CRDT.Document field 1)");
  }
  return {
    objects: document.object,
    keyNames: document.keyItem,
    uuidTable: document.uuidItem,
    version,
  };
}

function resolveTableRefs(pool: MergeableDataPool): { crRowsRef: number; crColumnsRef: number; cellColumnsRef: number } {
  const tableObject = pool.objects[TABLE_OBJECT_INDEX];
  if (!tableObject) {
    throw new Error("Table object pool is empty");
  }
  const table = parseDictByName(pool, tableObject, "table object");
  return {
    crRowsRef: resolveRef(requireEntry(table, "crRows"), "crRows"),
    crColumnsRef: resolveRef(requireEntry(table, "crColumns"), "crColumns"),
    cellColumnsRef: resolveRef(requireEntry(table, "cellColumns"), "cellColumns"),
  };
}

// --- resolving rows/columns/cells ------------------------------------------

export function resolveTable(doc: TableDocument): ResolvedTable {
  const { arrayUuidIndexes: rows, positions: rowPositions } = parseOrderedSet(doc, doc.crRowsRef);
  const { arrayUuidIndexes: columns, positions: columnPositions } = parseOrderedSet(doc, doc.crColumnsRef);
  // Every row and column needs an identity object; duplicates never matter, since identity is always compared by UUID-table index.
  const known = new Set([...identityUuidIndexes(doc)].map(([, value]) => Number(value.unsignedIntegerValue)));
  const missing = [...rows, ...columns].find((uuidIndex) => !known.has(uuidIndex));
  if (missing !== undefined) {
    throw new Error(`Table array entry's UUID-table index ${missing} has no matching identity object in the pool`);
  }

  const cells = new Map<string, TableCell>();
  for (const { a: columnRef, b: rowMapRef } of parseRefPairList(doc, doc.cellColumnsRef, "cellColumns")) {
    const columnPosition = positionOf(doc, columnPositions, columnRef, "cellColumns entry column ref");
    if (columnPosition === undefined) {
      throw new Error("Table column reference does not resolve to a known column position");
    }
    for (const { a: rowRef, b: cellTextRef } of parseRefPairList(
      doc,
      resolveRef(rowMapRef, "cellColumns entry row-map ref"),
      "column row-map",
    )) {
      const rowPosition = positionOf(doc, rowPositions, rowRef, "row-map entry row ref");
      if (rowPosition === undefined) {
        throw new Error("Table row reference does not resolve to a known row position");
      }
      const textRef = resolveRef(cellTextRef, "row-map entry cell-text ref");
      const { text, spans, embeds } = resolveCellContent(doc, textRef);
      cells.set(cellKey(rowPosition, columnPosition), { textRef, text, spans, ...(embeds ? { embeds } : {}) });
    }
  }

  return { rowCount: rows.length, columnCount: columns.length, cells };
}

/** Every identity object (one `custom` entry, an inline `UUIDIndex` number) with its pool ref and live value. */
export function* identityUuidIndexes(pool: MergeableDataPool): Generator<[number, ObjectID]> {
  const uuidIndexKey = requireKeyIndex(pool, "UUIDIndex");
  for (const [ref, entry] of pool.objects.entries()) {
    const [mapEntry] = entry.custom?.mapEntry.length === 1 ? entry.custom.mapEntry : [];
    if (mapEntry?.key === uuidIndexKey && mapEntry.value && isFieldSet(mapEntry.value, UNSIGNED_INTEGER_VALUE_FIELD)) yield [ref, mapEntry.value];
  }
}

/** Finds the column direction the way `AppleNotesEmbeddedTable.rb` does: the one-entry dict keyed by the name right after `crTableColumnDirection`.
 * Column order ignores direction, so a right-to-left table would render reversed; refuse it. */
function assertLeftToRight(pool: MergeableDataPool): void {
  const directionKeyIndex = pool.keyNames.indexOf("crTableColumnDirection") + 1;
  const directionKeyName = pool.keyNames[directionKeyIndex];
  if (directionKeyName === undefined) {
    throw new Error("Table's key-name table is missing the column-direction marker's key");
  }

  for (const object of pool.objects) {
    let dict: Map<string, ObjectID>;
    try {
      dict = parseDictByName(pool, object, "direction candidate");
    } catch {
      continue;
    }
    if (dict.size !== 1) {
      continue;
    }
    const value = dict.get(directionKeyName);
    if (!value || !isFieldSet(value, STRING_VALUE_FIELD)) {
      continue;
    }
    const direction = value.stringValue;
    if (direction !== LEFT_TO_RIGHT_DIRECTION) {
      throw new Error(`Table has unsupported column direction "${direction}" - refusing to guess at column order`);
    }
    return;
  }
  throw new Error("Table is missing its column-direction marker");
}

/** Resolves a `custom` object (field 13) into its key-name to ObjectID pairs. */
function parseDictByName(pool: MergeableDataPool, entry: DocObject, label: string): Map<string, ObjectID> {
  const customMap = entry.custom;
  if (!customMap) {
    throw new Error(`Expected ${label} to be a custom object (field 13)`);
  }
  const result = new Map<string, ObjectID>();
  for (const pair of customMap.mapEntry) {
    const keyName = pool.keyNames[pair.key];
    if (keyName !== undefined && pair.value) {
      result.set(keyName, pair.value);
    }
  }
  return result;
}

function requireEntry(dict: Map<string, ObjectID>, key: string): ObjectID {
  const value = dict.get(key);
  if (!value) {
    throw new Error(`Table object is missing expected key "${key}"`);
  }
  return value;
}

/** Resolves an `ObjectID` known to be a pool reference (`objectIndex`). */
export function resolveRef(objectId: ObjectID, label: string): number {
  if (!isFieldSet(objectId, OBJECT_INDEX_FIELD)) {
    throw new Error(`Expected ${label} to be a pool reference`);
  }
  return objectId.objectIndex;
}

/** Resolves an `ObjectID` known to be an inline number (`unsignedIntegerValue`). */
function resolveNumber(objectId: ObjectID, label: string): number {
  if (!isFieldSet(objectId, UNSIGNED_INTEGER_VALUE_FIELD)) {
    throw new Error(`Expected ${label} to be an inline number`);
  }
  return Number(objectId.unsignedIntegerValue);
}

/** A row/column identity object's UUID-table index. */
export function uuidIndexOfRef(pool: MergeableDataPool, poolRef: number): number {
  const entry = pool.objects[poolRef];
  if (!entry) {
    throw new Error(`Table pool reference ${poolRef} is out of range`);
  }
  const dict = parseDictByName(pool, entry, `pool[${poolRef}] identity object`);
  return resolveNumber(requireEntry(dict, "UUIDIndex"), `pool[${poolRef}] UUIDIndex`);
}

function findUuidTableIndex(pool: MergeableDataPool, uuidBytes: Uint8Array): number {
  const index = pool.uuidTable.findIndex((candidate) => bytesEqual(candidate, uuidBytes));
  if (index === -1) {
    throw new Error("Table array entry's UUID was not found in the document UUID table");
  }
  return index;
}

// --- OrderedSet (crRows / crColumns) ------------------------------------

/** An axis's UUID-table indexes in visual order, and each live identity's position by UUID-table index, redirects followed. */
export function parseOrderedSet(pool: MergeableDataPool, poolRef: number): { arrayUuidIndexes: number[]; positions: Map<number, number> } {
  const entry = pool.objects[poolRef];
  if (!entry) {
    throw new Error(`Table pool reference ${poolRef} is out of range`);
  }
  const orderedSet: OrderedSetMessage | undefined = entry.tsOrderedSet;
  if (!orderedSet) {
    throw new Error(`Expected pool[${poolRef}] to be an OrderedSet (field 16)`);
  }
  const ordering = orderedSet.array;
  if (!ordering) {
    throw new Error("OrderedSet is missing its array (ordering) field");
  }
  const stringArray = ordering.array;
  if (!stringArray) {
    throw new Error("OrderedSet ordering is missing its string-array field");
  }

  const arrayUuidIndexes = stringArray.attachments.map((attachment) => findUuidTableIndex(pool, attachment.contents));

  // Stale-identity redirects: value's position mirrors key's.
  const redirects = (ordering.dictionary?.element ?? []).map((pair) => {
    if (!pair.key || !pair.value) {
      throw new Error("OrderedSet redirect pair is missing its key or value");
    }
    return { keyRef: resolveRef(pair.key, "redirect key"), valueRef: resolveRef(pair.value, "redirect value") };
  });
  const positions = new Map(arrayUuidIndexes.map((uuidIndex, position) => [uuidIndex, position]));
  for (const { keyRef, valueRef } of redirects) {
    const position = positions.get(uuidIndexOfRef(pool, keyRef));
    if (position !== undefined) {
      positions.set(uuidIndexOfRef(pool, valueRef), position);
    }
  }
  return { arrayUuidIndexes, positions };
}

/** The visual position an identity ref resolves to, if live. */
export function positionOf(pool: MergeableDataPool, positions: ReadonlyMap<number, number>, id: ObjectID, label: string): number | undefined {
  return positions.get(uuidIndexOfRef(pool, resolveRef(id, label)));
}

// --- cellColumns / row-map / cell text ----------------------------------

/** `cellColumns` and each column's row-map share the same `dictionary`
 * (field 6), repeated `Dictionary.Element {key: ref, value: ref}` shape. */
export function parseRefPairList(pool: MergeableDataPool, poolRef: number, label: string): Array<{ a: ObjectID; b: ObjectID }> {
  const entry = pool.objects[poolRef];
  if (!entry) {
    throw new Error(`Table pool reference ${poolRef} is out of range`);
  }
  const dictionary = entry.dictionary;
  if (!dictionary) {
    throw new Error(`Expected ${label} (pool[${poolRef}]) to be a dictionary (field 6)`);
  }

  return dictionary.element.map((element) => {
    if (!element.key || !element.value) {
      throw new Error(`${label} entry is missing one of its two references`);
    }
    return { a: element.key, b: element.value };
  });
}

function resolveCellContent(pool: MergeableDataPool, poolRef: number): FormattedCell {
  const entry = pool.objects[poolRef];
  if (!entry) {
    throw new Error(`Table pool reference ${poolRef} is out of range`);
  }
  const str = entry.string;
  if (!str) {
    throw new Error(`Expected pool[${poolRef}] to be a cell-text object (field 10)`);
  }
  const embeds = str.attributeRun.flatMap((run) => (run.attachmentInfo?.attachmentIdentifier ? Array(run.length).fill({ id: run.attachmentInfo.attachmentIdentifier, uti: run.attachmentInfo.typeUTI ?? "" }) : []));
  return { text: str.string, spans: cellSpansFromAttributeRuns(str.string, str.attributeRun), ...(embeds.length ? { embeds } : {}) };
}

function cellSpansFromAttributeRuns(text: string, runs: readonly AttributeRun[]): InlineSpan[] {
  const spans: InlineSpan[] = [];
  if (text.length) for (const run of runs) if (run.length) pushSpan(spans, inlineStyleOfRun(run), run.length);
  return spans.every((s) => inlineStylesEqual(s, PLAIN_STYLE)) ? [] : spans;
}
