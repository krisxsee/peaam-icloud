/**
 * The incremental table write engine: diffs a grid and edits a parsed `TableDocument` in place under Apple's table CRDT rules.
 *
 *  - Join as a real replica in both clock systems. CRDT side: insert our UUID at the end of the `uuidItem` replica segment, shifting every identity `UUIDIndex` up by one.
 *    Topotext side: `ttTimestamp` is a set sorted by UUID and `CharID.replicaID` is a rank in it, so our clock goes in at its sorted place and every displaced `CharID` is remapped; a wrong rank makes Apple's merge double every cell.
 *  - Every row/column is an identity pair: an ordering identity (in `attachments`, self-paired in `set`) and a content identity (keying `cellColumns` and row-maps), joined forever by a redirect.
 *  - The U+FFFC mirror changes by topotext splice under our clocks. Every tombstone, in mirrors and cells, is restamped `max(old style clock + 8, the table's highest style stamp at save start)`, since Apple ignores a remote tombstone whose style timestamp is not strictly greater.
 *  - Deletes physically remove dictionary elements and cell-text objects and compact the pool; redirects, identity objects and UUIDs stay forever.
 *  - New `Dictionary.Element`s are stamped base+2 and never restamped; our version element ends at base+2 for structural saves, base+1 for text-only ones.
 *  - Existing UUIDs, redirects, orphaned identities and `typeItem` entries are never reused or renumbered. Apple's unused bookkeeping replicas and `typeItem` pairs are skipped; merging needs neither.
 *
 * New pair UUIDs append to the end of `uuidItem` where Apple places them beside their axis; the mapping is index-based, so appending leaves every existing `UUIDIndex` untouched.
 *
 * `applyTableEdit` lines columns, then rows, up by content and adds or removes only those that differ, then fills cells, each step in its own write session. A moved row is removed and added again, and our edits win over concurrent ones.
 */

import { randomBytes } from "node:crypto";
import { clearField, clone, create, isFieldSet } from "@bufbuild/protobuf";
import {
  identityUuidIndexes,
  parseOrderedSet,
  parseRefPairList,
  positionOf,
  resolveRef,
  resolveTable,
  uuidIndexOfRef,
  gridFromTableDocument,
  cellKey,
  EMPTY_CELL,
  OBJECT_INDEX_FIELD,
  type FormattedCell,
  type TableDocument,
  type CellEmbed,
} from "./decodeTableRecord.js";
import { adjustAttributeRuns, bytesEqual, compareBytes, computeSplice, TOMBSTONE_BIAS, visibleLength } from "./noteDocument.js";
import { formattedCellsEqual, gridsEqual } from "./markdownTable.js";
import {
  applyCellTextEdit,
  encodeCellDocument,
  insertVisibleText,
  newCellDocument,
  parseCellDocument,
  tombstoneVisibleRange,
  validateCellInvariants,
  type TableCellDocument,
  type TopotextClockSource,
} from "./tableCellEdit.js";
import { pushObject, pushUuid, requireKeyIndex, stampedDictionaryElement, type VersionStamp } from "./mergeableDataPool.js";
import { OBJECT_REPLACEMENT_CHARACTER } from "./noteAttachments.js";
import {
  DictionarySchema,
  Document_CustomObjectSchema,
  Document_CustomObject_MapEntrySchema,
  Document_DocObjectSchema,
  ObjectIDSchema,
  StringArray_ArrayAttachmentSchema,
  VectorTimestamp_ElementSchema,
  type Dictionary,
  type Document_DocObject,
  type ObjectID,
  type OrderedSet,
  type VectorTimestamp_Element,
} from "./gen/crdt_pb.js";
import {
  AttachmentInfoSchema,
  AttributeRunSchema,
  ParagraphStyleSchema,
  VectorTimestamp_ClockSchema as TtClockSchema,
  VectorTimestamp_Clock_ReplicaClockSchema as TtReplicaClockSchema,
  type AttributeRun,
  type ParagraphStyle,
  type Substring,
} from "./gen/topotext_pb.js";
import { inlineStyleOfRun, overlayInlineStyle, PLAIN_STYLE, type InlineSpan } from "./noteFormat.js";

/** The identity objects' `typeItem` entry, looked up by name. */
const IDENTITY_TYPE_NAME = "com.apple.CRDT.NSUUID";

// --- grid diffing ------------------------------------------------------

interface CellEdit {
  row: number;
  column: number;
  cell: FormattedCell;
  /** The cell as it reads before the edit. */
  was: FormattedCell;
}

// --- the write session: our replica in both clock systems -----------------

/** One save's clock state for our replica, opened by `beginWriteSession` and closed by `finalizeWriteSession`. */
interface TableWriteSession {
  doc: TableDocument;
  /** Our position in `Document.version` / the `uuidItem` replica segment. */
  replicaIndex: number;
  /** Our live element inside `doc.version`. */
  versionElement: VectorTimestamp_Element;
  /** Our version clock at the start of this save. */
  baseClock: number;
  /** Whether this save created or removed structure; it then lands on base+2. */
  structural: boolean;
  /** Our topotext clock, backed by our live `ttTimestamp` entry. */
  textClock: TopotextClockSource;
}

/** The base+2 stamp shared by every `Dictionary.Element` created in this save; marks the save structural. */
function elementStamp(session: TableWriteSession): VersionStamp {
  session.structural = true;
  return { replicaIndex: session.replicaIndex, clock: session.baseClock + 2 };
}

/** Every run of every mergeable string: cells and both ordering mirrors. */
function* allRuns(doc: TableDocument): Generator<Substring> {
  for (const entry of doc.objects) {
    for (const str of [entry.string, entry.tsOrderedSet?.array?.array?.contents]) {
      yield* str?.substring ?? [];
    }
  }
}

/** Rewrites every non-origin `CharID`, run coordinate and style anchor alike; replica 0 is the origin sentinel. */
function remapCharIds(doc: TableDocument, map: (oldReplicaId: number) => number): void {
  for (const run of allRuns(doc)) {
    for (const id of [run.charID, run.timestamp]) {
      if (id && id.replicaID !== 0) {
        id.replicaID = map(id.replicaID);
      }
    }
  }
}

/** Sorts a `ttTimestamp` an older build of this tool left unsorted, remapping `CharID`s from wire index to sorted rank.
 * Apple always writes it sorted, so an unsorted table without our UUID is foreign and refused. */
function normalizeTopotextOrder(doc: TableDocument, replicaUuid: Uint8Array): void {
  const tt = doc.document.ttTimestamp;
  if (!tt || tt.clock.length < 2) {
    return;
  }
  const order = tt.clock.map((_clock, index) => index);
  order.sort((a, b) => compareBytes(tt.clock[a]!.replicaUUID, tt.clock[b]!.replicaUUID));
  if (order.every((oldIndex, newIndex) => oldIndex === newIndex)) {
    return;
  }
  if (!tt.clock.some((clock) => bytesEqual(clock.replicaUUID, replicaUuid))) {
    throw new Error("Table's topotext clock table isn't in sorted UUID order and isn't this tool's own residue - refusing to edit");
  }
  const oldToNew = new Map<number, number>();
  order.forEach((oldIndex, newIndex) => oldToNew.set(oldIndex + 1, newIndex + 1));
  tt.clock = order.map((oldIndex) => tt.clock[oldIndex]!);
  remapCharIds(doc, (oldReplicaId) => {
    const next = oldToNew.get(oldReplicaId);
    if (next === undefined) {
      throw new Error(`Table run references topotext replica ${oldReplicaId}, outside the clock table - refusing to edit`);
    }
    return next;
  });
}

/** Runs only on a document that just passed `validateTableDocumentInvariants`. */
function beginWriteSession(doc: TableDocument, replicaUuid: Uint8Array): TableWriteSession {
  if (replicaUuid.length !== 16) {
    throw new Error("Table write replica UUID must be 16 bytes");
  }

  const replicaCount = doc.version.element.length;
  let replicaIndex = -1;
  for (let i = 0; i < replicaCount; i += 1) {
    if (bytesEqual(doc.uuidTable[i]!, replicaUuid)) {
      replicaIndex = i;
      break;
    }
  }
  let versionElement: VectorTimestamp_Element;
  if (replicaIndex === -1) {
    // First contact: our UUID ends the replica segment, so every identity UUIDIndex shifts up by one.
    replicaIndex = replicaCount;
    doc.uuidTable.splice(replicaCount, 0, new Uint8Array(replicaUuid));
    shiftIdentityUuidIndexes(doc, replicaCount);
    versionElement = create(VectorTimestamp_ElementSchema, { replicaIndex: BigInt(replicaIndex), clock: 0n });
    doc.version.element.push(versionElement);
  } else {
    versionElement = doc.version.element[replicaIndex]!;
  }
  const baseClock = Number(versionElement.clock);

  const tt = doc.document.ttTimestamp!;
  let ttIndex = tt.clock.findIndex((clock) => bytesEqual(clock.replicaUUID, replicaUuid));
  if (ttIndex === -1) {
    // Insert at our sorted rank, shifting displaced ranks' CharIDs up; a new entry starts at text clock 0, style clock 1, as Apple's do.
    const position = tt.clock.filter((clock) => compareBytes(clock.replicaUUID, replicaUuid) < 0).length;
    if (position < tt.clock.length) {
      remapCharIds(doc, (oldReplicaId) => (oldReplicaId >= position + 1 ? oldReplicaId + 1 : oldReplicaId));
    }
    tt.clock.splice(
      position,
      0,
      create(TtClockSchema, {
        replicaUUID: new Uint8Array(replicaUuid),
        replicaClock: [create(TtReplicaClockSchema, { clock: 0 }), create(TtReplicaClockSchema, { clock: 1 })],
      }),
    );
    ttIndex = position;
  }
  const ttClock = tt.clock[ttIndex]!;
  const textCounter = ttClock.replicaClock[0];
  if (!textCounter) {
    throw new Error("Table's topotext clock entry has no text counter - refusing to guess");
  }
  // Apple floors every tombstone in a save at the style clock from the save's start, so two can share an anchor: the
  // highest stamp in the table, one more when its holder wins the UUID tie-break, never below our own counter, as notes do.
  const styleCounter = ttClock.replicaClock[1];
  let top = -1, holder: Uint8Array | undefined;
  for (const run of allRuns(doc)) {
    const at = run.timestamp, who = at && at.replicaID !== 0 ? tt.clock[at.replicaID - 1]?.replicaUUID : undefined;
    if (at && who && (at.clock > top || (at.clock === top && holder && compareBytes(who, holder) > 0))) { top = at.clock; holder = who; }
  }
  const styleFloor = Math.max(holder ? top + (compareBytes(holder, replicaUuid) >= 0 ? 1 : 0) : 0, styleCounter ? Number(styleCounter.clock) : 0);

  return {
    doc,
    replicaIndex,
    versionElement,
    baseClock,
    structural: false,
    textClock: {
      // 1-based; 0 is the origin sentinel.
      replicaIndex: ttIndex + 1,
      take(units: number): number {
        const value = Number(textCounter.clock);
        textCounter.clock = value + units;
        return value;
      },
      takeTombstoneAnchor(previousClock: number): number {
        if (!styleCounter) {
          throw new Error("Table's topotext clock entry is missing its style clock - refusing to guess");
        }
        const assigned = Math.max(previousClock + TOMBSTONE_BIAS, styleFloor);
        styleCounter.clock = Math.max(Number(styleCounter.clock), assigned + 1);
        return assigned;
      },
    },
  };
}

/** Our version element always advances, since Apple discards a document whose vector ascends nowhere.
 * The direction marker's `registerLatest` stays untouched, as a foreign device leaves it, so we never contend for a value we don't change. */
function finalizeWriteSession(session: TableWriteSession): void {
  session.versionElement.clock = BigInt(session.baseClock + (session.structural ? 2 : 1));
}

/** Shifts every identity UUIDIndex up by one for a UUID inserted at `insertedAt`, the replica-segment end; an index below it is refused. */
function shiftIdentityUuidIndexes(doc: TableDocument, insertedAt: number): void {
  for (const [, value] of identityUuidIndexes(doc)) {
    const current = Number(value.unsignedIntegerValue);
    if (current < insertedAt) {
      throw new Error(
        `Table identity object references UUID-table index ${current}, inside the replica segment (${insertedAt}) - refusing to edit`,
      );
    }
    value.unsignedIntegerValue = BigInt(current + 1);
  }
}

// --- applying a plan --------------------------------------------------

/** Edits `doc` in place toward `desiredGrid` under `replicaUuid`; false when already equal. On a throw `doc` may be half-mutated, so callers re-parse. */
export function applyTableEdit(doc: TableDocument, desiredGrid: readonly FormattedCell[][], replicaUuid: Uint8Array): boolean {
  const desiredCols = desiredGrid[0]?.length ?? 0;
  if (desiredGrid.length === 0 || desiredCols === 0) {
    throw new Error("Cannot edit a table down to no rows or no columns");
  }
  for (const row of desiredGrid) if (row.length !== desiredCols) throw new Error("Every row must have the same number of columns");

  normalizeTopotextOrder(doc, replicaUuid);
  validateTableDocumentInvariants(doc);
  const current = gridFromTableDocument(doc);
  if (gridsEqual(current, desiredGrid)) return false;

  // Columns pair by similar cells, then rows by their cells in kept columns, so adding, removing or editing one keeps the others' ids.
  const column = (grid: readonly FormattedCell[][], c: number) => grid.map((cells) => cells[c]!.text);
  const columns = align((current[0] ?? []).map((_, c) => column(current, c)), desiredGrid[0]!.map((_, c) => column(desiredGrid, c)), (a, b) => common(a, b) / Math.max(a.length, b.length, 1));
  const row = (cells: readonly FormattedCell[], side: 0 | 1) => columns.kept.map((pair) => cells[pair[side]]!.text);
  const rows = align(current.map((cells) => row(cells, 0)), desiredGrid.map((cells) => row(cells, 1)), (a, b) => (a.length ? a.filter((t, i) => t === b[i]).length / a.length : 1));

  // Each step runs in its own session and is validated before the next builds on it.
  const step = (edit: (session: TableWriteSession) => void) => {
    const session = beginWriteSession(doc, replicaUuid);
    edit(session);
    finalizeWriteSession(session);
    validateTableDocumentInvariants(doc);
  };
  const reshape = (plan: { removed: number[]; added: number[] }, remove: typeof deleteRowAt, insert: typeof insertRowAt): boolean => {
    if (!plan.removed.length && !plan.added.length) return false;
    step((session) => {
      for (const i of plan.removed.toReversed()) remove(session, i);
      for (const i of plan.added) insert(session, i);
    });
    return true;
  };
  const reshapedColumns = reshape(columns, deleteColumnAt, insertColumnAt);
  const reshaped = reshape(rows, deleteRowAt, insertRowAt) || reshapedColumns;

  const now = reshaped ? gridFromTableDocument(doc) : current;
  const edits: CellEdit[] = [];
  desiredGrid.forEach((row, r) => row.forEach((cell, c) => {
    const was = now[r]?.[c] ?? EMPTY_CELL;
    if (!formattedCellsEqual(was, cell)) edits.push({ row: r, column: c, cell, was });
  }));
  if (edits.length) step((session) => applyCellEdits(session, edits));

  if (!gridsEqual(gridFromTableDocument(doc), desiredGrid)) throw new Error("Table edit did not produce the desired grid");
  return true;
}

/**
 * Pairs two sequences in order by similarity; items under half alike pair by position if nothing better fits. The rest
 * are removed from the first or added from the second, by ascending index.
 */
function align<T>(from: readonly T[], to: readonly T[], like: (a: T, b: T) => number): { kept: [number, number][]; removed: number[]; added: number[] } {
  // Equal ends pair at once, so a small change in a large table compares only what lies between.
  const most = Math.min(from.length, to.length);
  let head = 0, tail = 0;
  while (head < most && like(from[head]!, to[head]!) === 1) head++;
  while (tail < most - head && like(from[from.length - 1 - tail]!, to[to.length - 1 - tail]!) === 1) tail++;
  const n = from.length - head - tail, m = to.length - head - tail;
  const middle = to.slice(head, head + m);
  const pair = from.slice(head, head + n).map((a) => middle.map((b) => { const s = like(a, b); return s >= 0.5 ? s : 0; }));
  const best = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, pair[i]![j]! + best[i + 1]![j + 1]!);
  const kept = Array.from({ length: head }, (_, k): [number, number] => [k, k]), removed: number[] = [], added: number[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (best[i]![j] === pair[i]![j]! + best[i + 1]![j + 1]!) kept.push([head + i++, head + j++]);
    else if (best[i]![j] === best[i + 1]![j]) removed.push(head + i++);
    else added.push(head + j++);
  }
  while (i < n) removed.push(head + i++);
  while (j < m) added.push(head + j++);
  for (let k = 0; k < tail; k++) kept.push([head + n + k, head + m + k]);
  return { kept, removed, added };
}

// How many items two sequences share in order.
function common(a: readonly string[], b: readonly string[]): number {
  let head = 0, tail = 0;
  while (head < Math.min(a.length, b.length) && a[head] === b[head]) head++;
  while (tail < Math.min(a.length, b.length) - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  a = a.slice(head, a.length - tail);
  b = b.slice(head, b.length - tail);
  let prev = new Array<number>(b.length + 1).fill(0);
  for (const x of a) {
    const next = [0];
    b.forEach((y, k) => next.push(x === y ? prev[k]! + 1 : Math.max(prev[k + 1]!, next[k]!)));
    prev = next;
  }
  return head + prev[b.length]! + tail;
}

function applyCellEdits(session: TableWriteSession, edits: readonly CellEdit[]): void {
  const doc = session.doc;
  const resolved = resolveTable(doc);
  for (const edit of edits) {
    const cell = resolved.cells.get(cellKey(edit.row, edit.column));
    if (!cell) {
      throw new Error(`No cell found at row ${edit.row}, column ${edit.column}`);
    }
    const entry = doc.objects[cell.textRef];
    if (!entry?.string) {
      throw new Error(`Table pool[${cell.textRef}] is not a cell-text object`);
    }
    const cellDoc = parseCellDocument(entry.string);
    const { start, deleteLength, insertText } = computeSplice(cellDoc.text, edit.cell.text);
    const styled = cellDoc.text ? adjustAttributeRuns(cellDoc.attributeRuns, start, deleteLength, insertText.length) : [];
    const line = cellDoc.attributeRuns[0]?.paragraphStyle;
    // A tag that now stands for another is written new: a device follows a new placeholder, not a switched one.
    if ((cell.embeds ?? []).map((e) => e.id).join() !== (edit.cell.embeds ?? []).map((e) => e.id).join()) applyCellTextEdit(cellDoc, cellDoc.text.replaceAll("\uFFFC", ""), session.textClock);
    // A cell whose styling changes is written new too, since a device keeps a kept character's old style.
    if (JSON.stringify(edit.was.spans) !== JSON.stringify(edit.cell.spans)) applyCellTextEdit(cellDoc, "", session.textClock);
    applyCellTextEdit(cellDoc, edit.cell.text, session.textClock);
    setCellAttributeRuns(cellDoc, styled, line, edit.cell.spans, edit.cell.embeds);
    entry.string = encodeCellDocument(cellDoc);
  }
}

// --- row/column insertion -----------------------------------------------

/** A new identity pair: the ordering identity (attachments, set, redirect key) and the content identity (cellColumns and row-map keys, redirect value). */
interface IdentityPair {
  orderingRef: number;
  contentRef: number;
  orderingUuid: Uint8Array;
}

function mintIdentityPair(doc: TableDocument): IdentityPair {
  const uuidIndexKey = requireKeyIndex(doc, "UUIDIndex");
  const identityType = doc.document.typeItem.indexOf(IDENTITY_TYPE_NAME);
  if (identityType === -1) {
    throw new Error(`Table's type table is missing "${IDENTITY_TYPE_NAME}" - refusing to guess an identity object type`);
  }
  const mint = (): { ref: number; uuid: Uint8Array } => {
    const uuid = new Uint8Array(randomBytes(16));
    const uuidIndex = pushUuid(doc, uuid);
    const ref = pushObject(
      doc,
      create(Document_DocObjectSchema, {
        custom: create(Document_CustomObjectSchema, {
          type: identityType,
          mapEntry: [
            create(Document_CustomObject_MapEntrySchema, {
              key: uuidIndexKey,
              value: create(ObjectIDSchema, { unsignedIntegerValue: BigInt(uuidIndex) }),
            }),
          ],
        }),
      }),
    );
    return { ref, uuid };
  };
  const content = mint();
  const ordering = mint();
  return { orderingRef: ordering.ref, contentRef: content.ref, orderingUuid: ordering.uuid };
}

function insertRowAt(session: TableWriteSession, position: number): void {
  const doc = session.doc;
  const stamp = elementStamp(session);
  const pair = mintIdentityPair(doc);
  insertIntoOrderedSet(session, doc.crRowsRef, position, pair, stamp);

  for (const { b: rowMapRef } of parseRefPairList(doc, doc.cellColumnsRef, "cellColumns")) {
    const cellRef = pushEmptyCell(doc);
    requireDictionary(doc, resolveRef(rowMapRef, "cellColumns row-map ref"), "column row-map").element.push(
      stampedDictionaryElement(pair.contentRef, cellRef, stamp),
    );
  }
}

function insertColumnAt(session: TableWriteSession, position: number): void {
  const doc = session.doc;
  const stamp = elementStamp(session);
  const rowContentRefs = contentIdentityRefsByRowPosition(doc);
  const pair = mintIdentityPair(doc);
  insertIntoOrderedSet(session, doc.crColumnsRef, position, pair, stamp);

  const rowMapElements = rowContentRefs.map((rowContentRef) => stampedDictionaryElement(rowContentRef, pushEmptyCell(doc), stamp));
  const rowMapRef = pushObject(
    doc,
    create(Document_DocObjectSchema, { dictionary: create(DictionarySchema, { element: rowMapElements }) }),
  );
  requireDictionary(doc, doc.cellColumnsRef, "cellColumns").element.push(stampedDictionaryElement(pair.contentRef, rowMapRef, stamp));
}

/** Each row's content identity ref by position, read off existing row-map keys, since a new column's row-map must key cells the same way. */
function contentIdentityRefsByRowPosition(doc: TableDocument): number[] {
  const { arrayUuidIndexes, positions: rowPositions } = parseOrderedSet(doc, doc.crRowsRef);
  const refs: (number | undefined)[] = Array.from({ length: arrayUuidIndexes.length }, () => undefined);
  for (const { b: rowMapRef } of parseRefPairList(doc, doc.cellColumnsRef, "cellColumns")) {
    for (const { a: rowRef } of parseRefPairList(doc, resolveRef(rowMapRef, "cellColumns row-map ref"), "column row-map")) {
      const ref = resolveRef(rowRef, "row-map row ref");
      const position = rowPositions.get(uuidIndexOfRef(doc, ref));
      if (position !== undefined && refs[position] === undefined) {
        refs[position] = ref;
      }
    }
  }
  return refs.map((ref, position) => {
    if (ref === undefined) {
      throw new Error(`No existing row-map entry reveals row ${position}'s content identity - refusing to guess`);
    }
    return ref;
  });
}

function pushEmptyCell(doc: TableDocument): number {
  return pushObject(doc, create(Document_DocObjectSchema, { string: encodeCellDocument(newCellDocument()) }));
}

// `styled` are the cell's own runs after the edit: what markdown can't show, such as a text color, stays on them. `line` is
// the paragraph style the cell had, alignment included.
function setCellAttributeRuns(cellDoc: TableCellDocument, styled: readonly AttributeRun[], line: ParagraphStyle | undefined, spans: readonly InlineSpan[], embeds?: readonly CellEmbed[]): void {
  styleCellRuns(cellDoc, styled, spans);
  if (embeds?.length) attachCellEmbeds(cellDoc, embeds);
  markCellParagraphs(cellDoc, line);
}

// Each line of a cell carries a paragraph id, a writing direction and its typing time, as devices write.
function markCellParagraphs(cellDoc: TableCellDocument, line: ParagraphStyle | undefined): void {
  const style = () => { const out = line ? clone(ParagraphStyleSchema, line) : create(ParagraphStyleSchema, { writingDirection: 1 }); out.uuid = uuid; return out; };
  const now = BigInt(Math.floor(Date.now() / 1000));
  const runs: typeof cellDoc.attributeRuns = [];
  let at = 0;
  let uuid = new Uint8Array(randomBytes(16));
  for (const run of cellDoc.attributeRuns) {
    let start = 0;
    for (let k = 0; k < run.length; k++) {
      if (cellDoc.text[at + k] !== "\n") continue;
      runs.push(Object.assign(piece(run, k + 1 - start), { paragraphStyle: style(), timestamp: now }));
      uuid = new Uint8Array(randomBytes(16));
      start = k + 1;
    }
    if (run.length > start) runs.push(Object.assign(piece(run, run.length - start), { paragraphStyle: style(), timestamp: now }));
    at += run.length;
  }
  cellDoc.attributeRuns = runs;
}

// Runs always cover the text, each piece in the style its span asks for.
function styleCellRuns(cellDoc: TableCellDocument, styled: readonly AttributeRun[], spans: readonly InlineSpan[]): void {
  const covered = styled.reduce((n, run) => n + run.length, 0), length = cellDoc.text.length;
  const runs = covered === length ? styled.map((run) => piece(run, run.length)) : [create(AttributeRunSchema, { length })];
  const out: AttributeRun[] = [];
  for (const span of spans.length ? spans : [{ ...PLAIN_STYLE, length }]) for (let left = span.length; left > 0; ) {
    const run = runs[0]!, part = piece(run, Math.min(left, run.length));
    part.attachmentInfo = undefined;
    overlayInlineStyle(part, inlineStyleOfRun(run), span);
    out.push(part);
    left -= part.length;
    run.length -= part.length;
    if (!run.length) runs.shift();
  }
  cellDoc.attributeRuns = out;
}

// A tag or note link in a cell: its placeholder gets its own run pointing at its record.
const piece = (run: AttributeRun, length: number): AttributeRun => { const out = clone(AttributeRunSchema, run); out.length = length; return out; };
function attachCellEmbeds(cellDoc: TableCellDocument, embeds: readonly CellEmbed[]): void {
  const runs: typeof cellDoc.attributeRuns = [];
  let at = 0;
  let next = 0;
  for (const run of cellDoc.attributeRuns) {
    let start = 0;
    for (let k = 0; k < run.length; k++) {
      if (cellDoc.text[at + k] !== "\uFFFC" || next >= embeds.length) continue;
      if (k > start) runs.push(piece(run, k - start));
      const tag = piece(run, 1);
      const embed = embeds[next++]!;
      tag.attachmentInfo = create(AttachmentInfoSchema, { attachmentIdentifier: embed.id, typeUTI: embed.uti });
      // A placeholder carries no link, as a device writes it in a note.
      clearField(tag, AttributeRunSchema.field.link);
      runs.push(tag);
      start = k + 1;
    }
    if (run.length > start) runs.push(piece(run, run.length - start));
    at += run.length;
  }
  cellDoc.attributeRuns = runs;
}

function insertIntoOrderedSet(
  session: TableWriteSession,
  orderedSetRef: number,
  position: number,
  pair: IdentityPair,
  stamp: VersionStamp,
): void {
  const orderedSet = requireOrderedSet(session.doc, orderedSetRef);
  const attachments = orderedSet.array!.array!.attachments;
  attachments.splice(position, 0, create(StringArray_ArrayAttachmentSchema, { attachmentIndex: 0n, contents: pair.orderingUuid }));
  renumberAttachments(orderedSet);

  editMirror(orderedSet, (mirror) => insertVisibleText(mirror, position, OBJECT_REPLACEMENT_CHARACTER, session.textClock));

  // The permanent redirect and the ordering identity's self-pair.
  orderedSet.array!.dictionary!.element.push(stampedDictionaryElement(pair.orderingRef, pair.contentRef, stamp));
  orderedSet.set!.element.push(stampedDictionaryElement(pair.orderingRef, pair.orderingRef, stamp));
}

// --- row/column deletion -------------------------------------------------

function deleteRowAt(session: TableWriteSession, position: number): void {
  const doc = session.doc;
  // Row-maps key the content identity, so match by position, captured before any mutation.
  const { positions: rowPositions } = parseOrderedSet(doc, doc.crRowsRef);

  const freed: number[] = [];
  for (const { b: rowMapRef } of parseRefPairList(doc, doc.cellColumnsRef, "cellColumns")) {
    const dict = requireDictionary(doc, resolveRef(rowMapRef, "cellColumns row-map ref"), "column row-map");
    const index = dict.element.findIndex(
      (el) => el.key !== undefined && positionOf(doc, rowPositions, el.key, "row-map row ref") === position,
    );
    if (index !== -1) {
      const [removed] = dict.element.splice(index, 1);
      if (removed?.value) {
        freed.push(resolveRef(removed.value, "freed cell ref"));
      }
    }
  }
  removeFromOrderedSet(session, doc.crRowsRef, position, rowPositions);
  compactPool(doc, freed);
}

function deleteColumnAt(session: TableWriteSession, position: number): void {
  const doc = session.doc;
  const { positions: columnPositions } = parseOrderedSet(doc, doc.crColumnsRef);

  const cellColumnsDict = requireDictionary(doc, doc.cellColumnsRef, "cellColumns");
  const index = cellColumnsDict.element.findIndex(
    (el) => el.key !== undefined && positionOf(doc, columnPositions, el.key, "cellColumns column ref") === position,
  );
  const freed: number[] = [];
  if (index !== -1) {
    const [removed] = cellColumnsDict.element.splice(index, 1);
    if (removed?.value) {
      const rowMapRef = resolveRef(removed.value, "cellColumns row-map ref");
      for (const { b: cellRef } of parseRefPairList(doc, rowMapRef, "column row-map")) {
        freed.push(resolveRef(cellRef, "freed cell ref"));
      }
      freed.push(rowMapRef);
    }
  }
  removeFromOrderedSet(session, doc.crColumnsRef, position, columnPositions);
  compactPool(doc, freed);
}

/** Drops the attachment and set self-pair and tombstones the mirror character; the redirect and both identities stay, as in Apple's `CRTombstoneOrderedSet.delete`. */
function removeFromOrderedSet(session: TableWriteSession, orderedSetRef: number, position: number, positions: ReadonlyMap<number, number>): void {
  const doc = session.doc;
  const orderedSet = requireOrderedSet(doc, orderedSetRef);

  session.structural = true;
  orderedSet.array!.array!.attachments.splice(position, 1);
  renumberAttachments(orderedSet);

  editMirror(orderedSet, (mirror) => tombstoneVisibleRange(mirror, position, 1, session.textClock));

  const setDict = orderedSet.set!;
  setDict.element = setDict.element.filter(
    (el) => !(el.key !== undefined && positionOf(doc, positions, el.key, "set self-pair key") === position),
  );
}

// --- OrderedSet plumbing ---------------------------------------------------

function requireOrderedSet(doc: TableDocument, poolRef: number): OrderedSet {
  const orderedSet = doc.objects[poolRef]?.tsOrderedSet;
  if (!orderedSet?.array?.array?.contents || !orderedSet.array.dictionary || !orderedSet.set) {
    throw new Error(`Table pool[${poolRef}] is not a well-formed OrderedSet`);
  }
  return orderedSet;
}

/** Apple keeps `attachmentIndex` sequential, so every splice renumbers the list. */
function renumberAttachments(orderedSet: OrderedSet): void {
  orderedSet.array!.array!.attachments.forEach((attachment, index) => {
    attachment.attachmentIndex = BigInt(index);
  });
}

/** Runs one splice on the U+FFFC mirror, then restores its shape: one U+FFFC and one `{length: 1}` attribute run per live entry. */
function editMirror(orderedSet: OrderedSet, splice: (mirror: TableCellDocument) => void): void {
  const stringArray = orderedSet.array!.array!;
  const mirror = parseCellDocument(stringArray.contents!);
  splice(mirror);
  const visible = visibleLength(mirror.runs);
  mirror.text = OBJECT_REPLACEMENT_CHARACTER.repeat(visible);
  mirror.attributeRuns = Array.from({ length: visible }, () => create(AttributeRunSchema, { length: 1 }));
  validateCellInvariants(mirror);
  stringArray.contents = encodeCellDocument(mirror);
}

function requireDictionary(doc: TableDocument, poolRef: number, label: string): Dictionary {
  const dictionary = doc.objects[poolRef]?.dictionary;
  if (!dictionary) {
    throw new Error(`Expected ${label} (pool[${poolRef}]) to be a dictionary`);
  }
  return dictionary;
}

// --- pool compaction -------------------------------------------------------

/** Removes `removedRefs` from the pool and remaps every remaining reference, the three cached on `doc` included. */
function compactPool(doc: TableDocument, removedRefs: readonly number[]): void {
  if (removedRefs.length === 0) {
    return;
  }
  const removedSet = new Set(removedRefs);
  const remap = new Map<number, number>();
  let shift = 0;
  for (let oldIndex = 0; oldIndex < doc.objects.length; oldIndex += 1) {
    if (removedSet.has(oldIndex)) {
      shift += 1;
      continue;
    }
    remap.set(oldIndex, oldIndex - shift);
  }

  // Removed entries may point at other removed ones, which have no remap.
  doc.objects.forEach((entry, index) => {
    if (!removedSet.has(index)) {
      remapEntry(entry, remap);
    }
  });
  doc.crRowsRef = remapRequired(doc.crRowsRef, remap);
  doc.crColumnsRef = remapRequired(doc.crColumnsRef, remap);
  doc.cellColumnsRef = remapRequired(doc.cellColumnsRef, remap);

  for (const ref of [...removedSet].sort((a, b) => b - a)) {
    doc.objects.splice(ref, 1);
  }
}

function remapRequired(ref: number, remap: ReadonlyMap<number, number>): number {
  const next = remap.get(ref);
  if (next === undefined) {
    throw new Error(`Pool compaction: reference to a removed pool index ${ref} - refusing to guess`);
  }
  return next;
}

/** Covers every `ObjectID`-bearing member the schema declares, seen or not. */
function remapEntry(entry: Document_DocObject, remap: ReadonlyMap<number, number>): void {
  for (const register of [entry.registerLatest, entry.registerGreatest, entry.registerLeast]) {
    if (register?.contents) {
      remapObjectId(register.contents, remap);
    }
  }
  for (const dictionary of [entry.set, entry.orderedSet, entry.dictionary]) {
    if (dictionary) {
      remapDictionary(dictionary, remap);
    }
  }
  if (entry.oneof) {
    for (const element of entry.oneof.element) {
      if (element.value) {
        remapObjectId(element.value, remap);
      }
    }
  }
  if (entry.custom) {
    for (const mapEntry of entry.custom.mapEntry) {
      if (mapEntry.value) {
        remapObjectId(mapEntry.value, remap);
      }
    }
  }
  if (entry.array?.dictionary) {
    remapDictionary(entry.array.dictionary, remap);
  }
  if (entry.tsOrderedSet) {
    if (entry.tsOrderedSet.array?.dictionary) {
      remapDictionary(entry.tsOrderedSet.array.dictionary, remap);
    }
    if (entry.tsOrderedSet.set) {
      remapDictionary(entry.tsOrderedSet.set, remap);
    }
  }
}

function remapDictionary(dictionary: Dictionary, remap: ReadonlyMap<number, number>): void {
  for (const element of dictionary.element) {
    if (element.key) {
      remapObjectId(element.key, remap);
    }
    if (element.value) {
      remapObjectId(element.value, remap);
    }
    if (element.index?.contents) {
      remapObjectId(element.index.contents, remap);
    }
  }
}

function remapObjectId(id: ObjectID, remap: ReadonlyMap<number, number>): void {
  if (!isFieldSet(id, OBJECT_INDEX_FIELD)) {
    return;
  }
  id.objectIndex = remapRequired(id.objectIndex, remap);
}

// --- structural invariants ---------------------------------------------------

/** The checkable table CRDT rules, run before and after every edit. */
function validateTableDocumentInvariants(doc: TableDocument): void {
  // A populated `startVersion` marks a delta, a partial graph this engine can't edit; refuse it first and alone.
  // An empty one is the zero vector, which real editable tables carry.
  if ((doc.document.startVersion?.element.length ?? 0) > 0) {
    throw new Error(
      "Table document carries a populated startVersion - it is a CRDT delta, not a full document, and this engine only edits full documents",
    );
  }

  const failures: string[] = [];
  const replicaCount = doc.version.element.length;

  // The version vector: element i belongs to replica i.
  if (replicaCount === 0) {
    failures.push("version vector is empty");
  }
  doc.version.element.forEach((element, i) => {
    if (Number(element.replicaIndex) !== i) {
      failures.push(`version.element[${i}] claims replica ${element.replicaIndex}`);
    }
  });

  // Every identity object's index lands in the identity segment of the UUID table.
  for (const [ref, value] of identityUuidIndexes(doc)) {
    const index = Number(value.unsignedIntegerValue);
    if (index < replicaCount || index >= doc.uuidTable.length) {
      failures.push(`identity object r${ref} references UUID-table index ${index} outside the identity segment`);
    }
  }

  // Every element stamp is dominated by the document's version vector.
  const checkStamp = (label: string, timestamp: { element: readonly { replicaIndex: bigint; clock: bigint }[] } | undefined) => {
    for (const element of timestamp?.element ?? []) {
      const known = doc.version.element[Number(element.replicaIndex)];
      if (!known) {
        failures.push(`${label}: stamped by replica ${element.replicaIndex}, not in the version vector`);
      } else if (element.clock > known.clock) {
        failures.push(`${label}: stamp clock ${element.clock} exceeds replica ${element.replicaIndex}'s vector clock ${known.clock}`);
      }
    }
  };
  doc.objects.forEach((entry, ref) => {
    for (const dictionary of [entry.set, entry.orderedSet, entry.dictionary]) {
      for (const element of dictionary?.element ?? []) {
        checkStamp(`r${ref} dictionary element`, element.timestamp);
      }
    }
    if (entry.tsOrderedSet) {
      for (const element of entry.tsOrderedSet.set?.element ?? []) {
        checkStamp(`r${ref} set element`, element.timestamp);
      }
      for (const element of entry.tsOrderedSet.array?.dictionary?.element ?? []) {
        checkStamp(`r${ref} redirect element`, element.timestamp);
      }
    }
  });

  // Per axis, the mirror, attachment numbering, set self-pairs and position map agree on which entries are live and where.
  for (const axisRef of [doc.crRowsRef, doc.crColumnsRef]) {
    const label = axisRef === doc.crRowsRef ? "crRows" : "crColumns";
    const orderedSet = doc.objects[axisRef]?.tsOrderedSet;
    const stringArray = orderedSet?.array?.array;
    if (!orderedSet || !stringArray?.contents) {
      failures.push(`${label}: not a well-formed OrderedSet`);
      continue;
    }
    const attachments = stringArray.attachments;

    const mirror = stringArray.contents;
    const visible = visibleLength(mirror.substring);
    if (visible !== attachments.length) {
      failures.push(`${label}: mirror visible length ${visible} != ${attachments.length} attachments`);
    }
    if (mirror.string !== OBJECT_REPLACEMENT_CHARACTER.repeat(attachments.length)) {
      failures.push(`${label}: mirror text isn't one U+FFFC per attachment`);
    }
    attachments.forEach((attachment, index) => {
      if (Number(attachment.attachmentIndex) !== index) {
        failures.push(`${label}: attachments[${index}] carries attachmentIndex ${attachment.attachmentIndex}`);
      }
    });

    let positions: Map<number, number>;
    try {
      positions = parseOrderedSet(doc, axisRef).positions;
    } catch (cause) {
      failures.push(`${label}: ${cause instanceof Error ? cause.message : String(cause)}`);
      continue;
    }
    const setPositions: number[] = [];
    for (const element of orderedSet.set?.element ?? []) {
      if (!element.key) {
        failures.push(`${label}: set self-pair with no key`);
        continue;
      }
      const position = positionOf(doc, positions, element.key, "set self-pair key");
      if (position === undefined) {
        failures.push(`${label}: set self-pair references an entry with no live position`);
      } else {
        setPositions.push(position);
      }
    }
    if (new Set(setPositions).size !== attachments.length || setPositions.length !== attachments.length) {
      failures.push(`${label}: set self-pairs cover ${new Set(setPositions).size}/${setPositions.length} vs ${attachments.length} live entries`);
    }
  }

  // Every cellColumns and row-map key lands on a live position, and every position has a cell.
  try {
    const resolved = resolveTable(doc);
    for (let row = 0; row < resolved.rowCount; row += 1) {
      for (let column = 0; column < resolved.columnCount; column += 1) {
        if (!resolved.cells.has(cellKey(row, column))) {
          failures.push(`no cell object at row ${row}, column ${column}`);
        }
      }
    }
  } catch (cause) {
    failures.push(cause instanceof Error ? cause.message : String(cause));
  }

  // `ttTimestamp` is in strict UUID order, and every CharID stays within its rank's text and style clocks.
  const tt = doc.document.ttTimestamp;
  if (!tt) {
    failures.push("document has no topotext clock table (ttTimestamp)");
  } else {
    for (let i = 1; i < tt.clock.length; i += 1) {
      if (compareBytes(tt.clock[i - 1]!.replicaUUID, tt.clock[i]!.replicaUUID) >= 0) {
        failures.push(`ttTimestamp entries ${i - 1} and ${i} are not in strict sorted UUID order`);
      }
    }
    const maxTextEnd = new Map<number, number>();
    const maxStyleAnchor = new Map<number, number>();
    for (const run of allRuns(doc)) {
      if (run.charID && run.charID.replicaID !== 0) {
        const end = run.charID.clock + run.length;
        maxTextEnd.set(run.charID.replicaID, Math.max(maxTextEnd.get(run.charID.replicaID) ?? 0, end));
      }
      if (run.timestamp && run.timestamp.replicaID !== 0) {
        maxStyleAnchor.set(run.timestamp.replicaID, Math.max(maxStyleAnchor.get(run.timestamp.replicaID) ?? 0, run.timestamp.clock));
      }
    }
    for (const [replicaId, end] of maxTextEnd) {
      const clock = tt.clock[replicaId - 1]?.replicaClock[0];
      if (!clock || end > Number(clock.clock)) {
        failures.push(`topotext replica ${replicaId}: run coordinates reach ${end}, beyond its text clock ${clock ? Number(clock.clock) : "(none)"}`);
      }
    }
    for (const [replicaId, anchor] of maxStyleAnchor) {
      const clock = tt.clock[replicaId - 1]?.replicaClock[1];
      if (!clock || anchor > Number(clock.clock)) {
        failures.push(`topotext replica ${replicaId}: style anchors reach ${anchor}, beyond its style clock ${clock ? Number(clock.clock) : "(none)"}`);
      }
    }
  }

  if (failures.length > 0) {
    throw new Error(`Table document violates structural invariants:\n  ${failures.join("\n  ")}`);
  }
}
