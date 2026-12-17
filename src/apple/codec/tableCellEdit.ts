/**
 * Identity-preserving text edits for a table's mergeable strings (`topotext.String`): every cell and both `OrderedSet` U+FFFC mirrors (`tableEdit.ts`).
 *
 * Runs follow the note body's tombstone/splice discipline (`noteDocument.ts`) with one difference: `String.timestamp` is always absent.
 * Every string in a table draws `CharID` clocks from the document-global `CRDT.Document.ttTimestamp`, where `CharID.replicaID` is a 1-based index (0 is the origin sentinel).
 * Callers supply a `TopotextClockSource` wired to that table; this module never numbers clocks on its own.
 */

import { create } from "@bufbuild/protobuf";
import {
  adjustAttributeRuns,
  computeSplice,
  eachVisibleRun,
  emptyRuns,
  encodeTextRun,
  insertionIndex,
  insertRunAt,
  parseTextRun,
  validateChildEdges,
  validateTextLengths,
  type AttributeRun,
  type TextRun,
} from "./noteDocument.js";
import { StringSchema, type String as GenString } from "./gen/topotext_pb.js";

/**
 * A table's shared topotext clock for one replica: its 1-based `CharID.replicaID`, a text counter (UTF-16 units ever inserted) and a style counter.
 * `take` returns the first clock of a new `units`-long run; `takeTombstoneAnchor` returns the style timestamp for a run being tombstoned. Both advance their counter.
 */
export interface TopotextClockSource {
  readonly replicaIndex: number;
  take(units: number): number;
  /**
   * Apple's deletion rule, shared with note bodies: `max(previousClock + 8, style clock at save start)`.
   * Apple stamps a run created and tombstoned in one save `{us, 0}`; we never do both in one save, so that branch is absent.
   */
  takeTombstoneAnchor(previousClock: number): number;
}

export interface TableCellDocument {
  text: string;
  runs: TextRun[];
  attributeRuns: AttributeRun[];
}

export function parseCellDocument(str: GenString): TableCellDocument {
  return {
    text: str.string,
    runs: str.substring.map(parseTextRun),
    attributeRuns: str.attributeRun,
  };
}

export function encodeCellDocument(doc: TableCellDocument): GenString {
  return create(StringSchema, {
    string: doc.text,
    substring: doc.runs.map(encodeTextRun),
    attributeRun: doc.attributeRuns,
  });
}

/** A new empty cell as Apple writes one: an origin run, an end sentinel, no attribute runs. */
export function newCellDocument(): TableCellDocument {
  return { text: "", runs: emptyRuns(), attributeRuns: [] };
}

/** Applies a plain-text edit to a cell in place; false when the text is unchanged. */
export function applyCellTextEdit(cell: TableCellDocument, newText: string, clock: TopotextClockSource): boolean {
  const oldText = cell.text;
  if (oldText === newText) {
    return false;
  }
  validateCellInvariants(cell);

  const { start, deleteLength, insertText } = computeSplice(oldText, newText);

  if (deleteLength > 0) {
    tombstoneVisibleRange(cell, start, deleteLength, clock);
  }
  if (insertText.length > 0) {
    insertVisibleText(cell, start, insertText, clock);
  }
  cell.attributeRuns = adjustAttributeRuns(cell.attributeRuns, start, deleteLength, insertText.length);

  cell.text = newText;
  validateCellInvariants(cell);
  return true;
}

/** Tombstones the visible range [start, start+length). Each tombstone is restamped `{us, takeTombstoneAnchor(old)}`, since Apple adopts a remote tombstone only when its style timestamp is strictly greater. Leaves `text` and attribute runs to the caller. */
export function tombstoneVisibleRange(cell: TableCellDocument, start: number, length: number, clock: TopotextClockSource): void {
  eachVisibleRun(cell.runs, start, start + length, (run) => {
    run.tombstone = true;
    run.anchor = { replica: clock.replicaIndex, clock: clock.takeTombstoneAnchor(run.anchor.clock) };
  });
}

/** Inserts `text` at visible position `start` as one new run anchored at `{us, 0}`. Leaves `text` and attribute runs to the caller. */
export function insertVisibleText(cell: TableCellDocument, start: number, text: string, clock: TopotextClockSource): void {
  insertRunAt(cell.runs, insertionIndex(cell.runs, start), {
    coord: { replica: clock.replicaIndex, clock: clock.take(text.length) },
    length: text.length,
    anchor: { replica: clock.replicaIndex, clock: 0 },
    tombstone: false,
    sequence: [],
  });
}

export function validateCellInvariants(cell: TableCellDocument): void {
  validateTextLengths(cell, "cell");
  validateChildEdges(cell.runs, "cell");
}
