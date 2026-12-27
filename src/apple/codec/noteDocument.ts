/**
 * Editable model of a note body: versioned_document > topotext.String (text, Substring runs, replica clocks, attribute runs).
 * Domain names map to wire names: TextRun = Substring, coord = charID, anchor = style timestamp, sequence = child edges.
 * Invariants: lengths and clocks count UTF-16 units; visible text is the non-tombstoned runs in order; replica indexes
 * are 1-based (0 is the origin run and end sentinel); attribute-run lengths sum to the text length.
 * Callers must check `noteDocumentRoundTrips` before editing: anything the model misses fails the byte-for-byte round trip.
 */

import { clone, create, fromBinary, isFieldSet, toBinary } from "@bufbuild/protobuf";
import { diff } from "../../diff.js";
import {
  AttributeRunSchema,
  CharIDSchema,
  StringSchema,
  SubstringSchema,
  VectorTimestampSchema,
  VectorTimestamp_ClockSchema,
  VectorTimestamp_Clock_ReplicaClockSchema,
  type AttributeRun as GenAttributeRun,
  type Substring as GenSubstring,
  type VectorTimestamp_Clock as GenReplicaClockTable,
} from "./gen/topotext_pb.js";
import { DocumentSchema as VersionedDocumentSchema, VersionSchema } from "./gen/versioned_document_pb.js";
import { parseVersionedDocument } from "./versionedDocument.js";

const TOMBSTONE_FIELD = SubstringSchema.fields.find((f) => f.localName === "tombstone")!;
const CLOCK_FIELD = VectorTimestamp_Clock_ReplicaClockSchema.fields.find((f) => f.localName === "clock")!;
const SUBCLOCK_FIELD = VectorTimestamp_Clock_ReplicaClockSchema.fields.find((f) => f.localName === "subclock")!;

export interface RunCoord {
  replica: number;
  clock: number;
}

export interface TextRun {
  coord: RunCoord;
  length: number;
  anchor: RunCoord;
  tombstone: boolean;
  /** Child edges in the insertion graph: indexes into the runs array, always forward. Several on a branch; none on the end sentinel. */
  sequence: number[];
}

export interface ReplicaEntry {
  id: Uint8Array;
  /** Text clock (UTF-16 units inserted), then style clock; any later entries are kept verbatim. */
  counters: number[];
  /** Counters Apple wrote with no value (it omits zero); re-encoded the same way while still zero to round-trip. */
  omitted?: boolean[];
}

/** The generated message itself, so fields this tool does not model survive untouched. */
export type AttributeRun = GenAttributeRun;

export interface NoteDocument {
  rootSerializationVersion: number;
  versionSerializationVersion: number;
  minimumSupportedVersion: number;
  text: string;
  runs: TextRun[];
  replicas: ReplicaEntry[];
  attributeRuns: AttributeRun[];
}

const SENTINEL_CLOCK = 0xffffffff;

export function parseNoteDocument(raw: Uint8Array): NoteDocument {
  const { wrapper, data } = parseVersionedDocument(raw);
  const version = wrapper.version[0]!;
  const str = fromBinary(StringSchema, data);
  if (!str.timestamp) {
    throw new Error("Note document is missing its replica clock table (String field 4)");
  }

  return {
    rootSerializationVersion: wrapper.serializationVersion,
    versionSerializationVersion: version.serializationVersion,
    minimumSupportedVersion: version.minimumSupportedVersion,
    text: str.string,
    runs: str.substring.map(parseTextRun),
    replicas: str.timestamp.clock.map(parseReplicaEntry),
    attributeRuns: str.attributeRun,
  };
}

export function encodeNoteDocument(doc: NoteDocument): Uint8Array {
  const str = create(StringSchema, {
    string: doc.text,
    substring: doc.runs.map(encodeTextRun),
    timestamp: create(VectorTimestampSchema, { clock: doc.replicas.map(encodeReplicaEntry) }),
    attributeRun: doc.attributeRuns,
  });
  const wrapper = create(VersionedDocumentSchema, {
    serializationVersion: doc.rootSerializationVersion,
    version: [
      create(VersionSchema, {
        serializationVersion: doc.versionSerializationVersion,
        minimumSupportedVersion: doc.minimumSupportedVersion,
        data: toBinary(StringSchema, str),
      }),
    ],
  });
  return toBinary(VersionedDocumentSchema, wrapper);
}

/** True only when the model re-encodes `raw` byte for byte. */
export function noteDocumentRoundTrips(raw: Uint8Array): boolean {
  let reencoded: Uint8Array;
  try {
    reencoded = encodeNoteDocument(parseNoteDocument(raw));
  } catch {
    return false;
  }
  return bytesEqual(raw, reencoded);
}

interface ApplyTextEditOptions {
  /** 16-byte replica UUID identifying this tool's edits in the CRDT. */
  replicaId: Uint8Array;
  /** Stand-ins of the same length for the diff to read: one character per embed tells embeds apart. */
  diffAs?: { old: string; new: string };
  /** Replaces each changed line whole, so no piece of its old text stays: going back to a version. */
  whole?: boolean;
}

/**
 * Applies a text edit in place, one splice per changed hunk: removed text is tombstoned (other replicas need it to
 * merge) and inserted text becomes a new run or extends our own trailing one. Text between hunks keeps its runs and
 * authorship; re-authoring it lets a device with unmerged history revive its copy and duplicate the text.
 * Returns false when nothing changed.
 */
export function applyTextEdit(doc: NoteDocument, newText: string, options: ApplyTextEditOptions): boolean {
  const oldText = doc.text;
  if (oldText === newText && options.diffAs?.old === options.diffAs?.new) {
    return false;
  }
  validateDocumentInvariants(doc);

  const splices = computeSplices(options.diffAs?.old ?? oldText, options.diffAs?.new ?? newText, options.whole);
  const replicaIndex = ensureReplica(doc, options.replicaId);
  // One style-clock floor for the whole pass, as Apple does.
  const styleClockFloor = styleClockSeed(doc, replicaIndex);
  let maxAssignedStyleClock = -1;

  let structuralChange = false;
  let insertedNewRun = false;
  // Splices carry ascending old-text offsets; `delta` shifts each by the length change so far.
  let delta = 0;
  let current = oldText;
  for (const { start: oldStart, deleteLength, insertText: keyed } of splices) {
    const start = oldStart + delta;
    const insertText = newText.slice(start, start + keyed.length);
    // Text typed at the start of a line takes that line's style.
    const lineStart = start > 0 && current[start - 1] === "\n" && start + deleteLength < current.length;
    current = current.slice(0, start) + insertText + current.slice(start + deleteLength);
    if (deleteLength > 0) {
      maxAssignedStyleClock = Math.max(
        maxAssignedStyleClock,
        restampVisibleRange(doc, start, start + deleteLength, replicaIndex, styleClockFloor, true),
      );
      structuralChange = true;
    }
    if (insertText.length > 0) {
      const newRun = insertVisibleText(doc, start, insertText, replicaIndex);
      insertedNewRun = insertedNewRun || newRun;
      structuralChange = newRun || structuralChange;
    }
    doc.attributeRuns = adjustAttributeRuns(doc.attributeRuns, start, deleteLength, insertText.length, lineStart);
    delta += insertText.length - deleteLength;
  }

  // Style clock: untouched by a pure extension, at least 1 after a new run, past the highest tombstone stamp.
  if (structuralChange) {
    const replica = doc.replicas[replicaIndex - 1];
    if (replica) {
      replica.counters[1] = Math.max(maxAssignedStyleClock + 1, styleClockFloor, insertedNewRun ? 1 : 0);
    }
  }

  doc.text = newText;
  coalesceRuns(doc.runs);
  validateDocumentInvariants(doc);
  return true;
}

/** A new note's document: the empty skeleton (origin run, end sentinel), then the text inserted like any edit. */
export function buildInitialNoteDocument(text: string, replicaId: Uint8Array): NoteDocument {
  if (text.length === 0) {
    throw new Error("A new note needs some text - refusing to create an empty document");
  }
  const doc: NoteDocument = {
    rootSerializationVersion: 0,
    versionSerializationVersion: 0,
    minimumSupportedVersion: 0,
    text: "",
    runs: emptyRuns(),
    replicas: [],
    attributeRuns: [],
  };
  applyTextEdit(doc, text, { replicaId });
  return doc;
}

/** The runs of empty text, as Apple writes them for a new note or table cell: an origin run and an end sentinel. */
export function emptyRuns(): TextRun[] {
  return [
    { coord: { replica: 0, clock: 0 }, length: 0, anchor: { replica: 0, clock: 0 }, tombstone: false, sequence: [1] },
    { coord: { replica: 0, clock: SENTINEL_CLOCK }, length: 0, anchor: { replica: 0, clock: SENTINEL_CLOCK }, tombstone: false, sequence: [] },
  ];
}

// --- child-edge surgery -----------------------------------------------------

/** Shifts every child edge at or past `threshold`; needed after every splice of the runs array. */
function shiftChildEdges(runs: readonly TextRun[], threshold: number, delta: number): void {
  for (const run of runs) {
    for (let i = 0; i < run.sequence.length; i += 1) {
      if (run.sequence[i]! >= threshold) {
        run.sequence[i]! += delta;
      }
    }
  }
}

/** Splits `runs[index]` at `offset` as Apple does: the tail at `index + 1` takes the children, the head points at the tail. */
function splitRunAt(runs: TextRun[], index: number, offset: number): TextRun {
  const run = runs[index];
  if (!run || offset <= 0 || offset >= run.length) {
    throw new Error(`Cannot split run ${index} at offset ${offset} - CRDT model out of sync`);
  }
  shiftChildEdges(runs, index + 1, 1);
  const tail: TextRun = {
    coord: { replica: run.coord.replica, clock: run.coord.clock + offset },
    length: run.length - offset,
    anchor: { replica: run.anchor.replica, clock: run.anchor.clock },
    tombstone: run.tombstone,
    sequence: run.sequence,
  };
  run.length = offset;
  run.sequence = [index + 1];
  runs.splice(index + 1, 0, tail);
  return tail;
}

/**
 * Rejoins split pieces as Apple does on every save: a run whose only child is the next run, that run's only parent,
 * continuing its ids with the same style stamp and deletion state, becomes one run.
 */
function coalesceRuns(runs: TextRun[]): void {
  const parents = new Array<number>(runs.length).fill(0);
  for (const run of runs) for (const child of run.sequence) parents[child] = (parents[child] ?? 0) + 1;
  for (let i = 1; i < runs.length - 1; ) {
    const run = runs[i]!;
    const next = runs[i + 1]!;
    const joins =
      !isSentinel(next) &&
      run.sequence.length === 1 &&
      run.sequence[0] === i + 1 &&
      parents[i + 1] === 1 &&
      next.coord.replica === run.coord.replica &&
      next.coord.clock === run.coord.clock + run.length &&
      next.tombstone === run.tombstone &&
      next.anchor.replica === run.anchor.replica &&
      next.anchor.clock === run.anchor.clock;
    if (!joins) {
      i += 1;
      continue;
    }
    run.length += next.length;
    run.sequence = next.sequence;
    runs.splice(i + 1, 1);
    parents.splice(i + 1, 1);
    shiftChildEdges(runs, i + 2, -1);
  }
}

/**
 * Inserts `run` at `index` and into the graph as Apple does: it takes the predecessor's edge to the displaced run,
 * or, when there is none, all of the predecessor's children.
 */
export function insertRunAt(runs: TextRun[], index: number, run: TextRun): void {
  shiftChildEdges(runs, index, 1);
  const predecessor = index > 0 ? runs[index - 1] : undefined;
  if (predecessor) {
    const successorEdge = predecessor.sequence.indexOf(index + 1);
    if (successorEdge !== -1) {
      predecessor.sequence[successorEdge] = index;
      run.sequence = [index + 1];
    } else {
      run.sequence = predecessor.sequence;
      predecessor.sequence = [index];
    }
  } else {
    // No origin run: the new run starts the graph.
    run.sequence = [index + 1];
  }
  runs.splice(index, 0, run);
}

// --- parsing ---------------------------------------------------------------

/** Table cells reuse the same Substring shape. */
export function parseTextRun(run: GenSubstring): TextRun {
  const coord = run.charID;
  const anchor = run.timestamp;
  if (!coord || !anchor) {
    throw new Error("Substring is missing charID, length, or timestamp");
  }
  let tombstone = false;
  if (isFieldSet(run, TOMBSTONE_FIELD)) {
    if (run.tombstone !== 1) {
      throw new Error(`Substring tombstone flag has unexpected value ${run.tombstone}`);
    }
    tombstone = true;
  }
  return {
    coord: { replica: coord.replicaID, clock: coord.clock },
    length: run.length,
    anchor: { replica: anchor.replicaID, clock: anchor.clock },
    tombstone,
    sequence: run.child,
  };
}

function parseReplicaEntry(entry: GenReplicaClockTable): ReplicaEntry {
  if (entry.replicaUUID.length !== 16) {
    throw new Error("Replica clock entry does not start with a 16-byte UUID");
  }
  return {
    id: entry.replicaUUID,
    counters: entry.replicaClock.map((counter) => {
      // The model cannot carry a subclock through an edit, so refuse rather than drop it.
      if (isFieldSet(counter, SUBCLOCK_FIELD)) {
        throw new Error("Replica clock entry carries a subclock this tool doesn't understand - refusing to touch this note");
      }
      return counter.clock ?? 0;
    }),
    omitted: entry.replicaClock.map((counter) => !isFieldSet(counter, CLOCK_FIELD)),
  };
}

// --- encoding --------------------------------------------------------------

export function encodeTextRun(run: TextRun): GenSubstring {
  return create(SubstringSchema, {
    charID: create(CharIDSchema, { replicaID: run.coord.replica, clock: run.coord.clock }),
    length: run.length,
    timestamp: create(CharIDSchema, { replicaID: run.anchor.replica, clock: run.anchor.clock }),
    // Tombstone is written only when true, as Apple does.
    ...(run.tombstone ? { tombstone: 1 } : {}),
    child: run.sequence,
  });
}

function encodeReplicaEntry(entry: ReplicaEntry): GenReplicaClockTable {
  return create(VectorTimestamp_ClockSchema, {
    replicaUUID: entry.id,
    replicaClock: entry.counters.map((clock, i) => create(VectorTimestamp_Clock_ReplicaClockSchema, clock === 0 && entry.omitted?.[i] ? {} : { clock })),
  });
}

// --- editing ---------------------------------------------------------------

interface Splice {
  start: number;
  deleteLength: number;
  insertText: string;
}

/** Minimal single-splice diff over UTF-16 units, never splitting a surrogate pair. */
export function computeSplice(oldText: string, newText: string): Splice {
  let prefix = 0;
  const maxPrefix = Math.min(oldText.length, newText.length);
  while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) {
    prefix += 1;
  }
  while (prefix > 0 && isHighSurrogate(oldText.charCodeAt(prefix - 1))) {
    prefix -= 1;
  }

  let suffix = 0;
  const maxSuffix = Math.min(oldText.length, newText.length) - prefix;
  while (suffix < maxSuffix && oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]) {
    suffix += 1;
  }
  while (suffix > 0 && isLowSurrogate(oldText.charCodeAt(oldText.length - suffix))) {
    suffix -= 1;
  }

  return {
    start: prefix,
    deleteLength: oldText.length - prefix - suffix,
    insertText: newText.slice(prefix, newText.length - suffix),
  };
}

/** Line diff to find each changed hunk, tightened to characters unless `whole`; ascending, non-overlapping old-text offsets. */
export function computeSplices(oldText: string, newText: string, whole = false): Splice[] {
  if (oldText === newText) {
    return [];
  }
  const oldLines = splitLinesInclusive(oldText);
  const newLines = splitLinesInclusive(newText);
  const oldOffsets = lineStartOffsets(oldLines);

  const splices: Splice[] = [];
  for (const { same, at, olds, news } of diff(oldLines, newLines)) {
    if (same) continue;
    const oldStart = oldOffsets[at]!;
    const oldHunk = olds.join("");
    const newHunk = news.join("");
    // A whole hunk keeps only its shared last line break, which holds the paragraph's place.
    const end = whole && oldHunk.endsWith("\n") && newHunk.endsWith("\n") ? 1 : 0;
    const inner = whole ? { start: 0, deleteLength: oldHunk.length - end, insertText: newHunk.slice(0, newHunk.length - end) } : computeSplice(oldHunk, newHunk);
    if (inner.deleteLength === 0 && inner.insertText.length === 0) {
      continue;
    }
    splices.push({ start: oldStart + inner.start, deleteLength: inner.deleteLength, insertText: inner.insertText });
  }
  return splices;
}

/** Lines with their "\n" kept, so line indexes sum to character offsets. */
function splitLinesInclusive(text: string): string[] {
  const lines = text.split("\n").map((line) => `${line}\n`);
  const last = lines[lines.length - 1]!;
  if (last === "\n") {
    lines.pop();
  } else {
    lines[lines.length - 1] = last.slice(0, -1);
  }
  return lines;
}

/** Start offset of each line, plus the total length so an append past the last line resolves. */
function lineStartOffsets(lines: readonly string[]): number[] {
  const offsets: number[] = [0];
  for (const line of lines) {
    offsets.push(offsets[offsets.length - 1]! + line.length);
  }
  return offsets;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Restamps the runs under a formatting change and advances our style clock; the caller rewrites the attribute runs. */
export function applyFormattingOp(doc: NoteDocument, ranges: readonly { start: number; end: number }[], replicaId: Uint8Array): void {
  const replicaIndex = ensureReplica(doc, replicaId);
  const replica = doc.replicas[replicaIndex - 1]!;
  const styleClockFloor = styleClockSeed(doc, replicaIndex);
  let maxAssigned = -1;
  for (const range of ranges) {
    maxAssigned = Math.max(maxAssigned, restampVisibleRange(doc, range.start, range.end, replicaIndex, styleClockFloor, false));
  }
  replica.counters[1] = Math.max(maxAssigned + 1, styleClockFloor);
  coalesceRuns(doc.runs);
  validateDocumentInvariants(doc);
}

/** Apple's style-clock step for a deletion, which lets it beat up to 8 concurrent restyles. */
export const TOMBSTONE_BIAS = 8;

/** Calls `mark` on every visible run in [start, end), splitting runs at the edges so each marked run lies inside. */
export function eachVisibleRun(runs: TextRun[], start: number, end: number, mark: (run: TextRun) => void): void {
  if (end > visibleLength(runs)) {
    throw new Error("Range extends past the end of the visible text - CRDT model out of sync");
  }
  let visible = 0;
  for (let i = 0; i < runs.length && visible < end; i += 1) {
    const run = runs[i]!;
    if (run.tombstone || run.length === 0 || isSentinel(run)) {
      continue;
    }
    const runStart = visible;
    const runEnd = runStart + run.length;
    if (runEnd <= start) {
      visible = runEnd;
      continue;
    }
    let target = run;
    let targetIndex = i;
    let targetStart = runStart;
    if (start > runStart) {
      target = splitRunAt(runs, i, start - runStart);
      targetIndex = i + 1;
      targetStart = start;
    }
    if (end < targetStart + target.length) {
      splitRunAt(runs, targetIndex, end - targetStart);
    }
    mark(target);
    visible = targetStart + target.length;
    i = targetIndex;
  }
}

/**
 * Restamps every visible run in [start, end) with (us, max(old clock + step, floor)). A deletion tombstones too and
 * steps by `TOMBSTONE_BIAS`. Returns the highest clock stamped, or -1 when nothing overlapped.
 */
function restampVisibleRange(doc: NoteDocument, start: number, end: number, replicaIndex: number, styleClockFloor: number, tombstone: boolean): number {
  let maxAssigned = -1;
  eachVisibleRun(doc.runs, start, end, (run) => {
    const assigned = Math.max(run.anchor.clock + (tombstone ? TOMBSTONE_BIAS : 1), styleClockFloor);
    if (tombstone) run.tombstone = true;
    run.anchor = { replica: replicaIndex, clock: assigned };
    maxAssigned = Math.max(maxAssigned, assigned);
  });
  return maxAssigned;
}

/** Where text typed at visible position `start` goes among the runs, splitting the run it lands inside. */
export function insertionIndex(runs: TextRun[], start: number): number {
  if (start > visibleLength(runs)) {
    throw new Error("Insertion point is past the end of the visible text - CRDT model out of sync");
  }
  let visible = 0;
  for (let i = 0; i < runs.length; i += 1) {
    const run = runs[i]!;
    if (isSentinel(run)) {
      return i;
    }
    if (run.tombstone || run.length === 0) {
      continue;
    }
    const runEnd = visible + run.length;
    if (start < runEnd) {
      if (start === visible) {
        return i;
      }
      splitRunAt(runs, i, start - visible);
      return i + 1;
    }
    visible = runEnd;
  }
  return runs.length;
}

/** Inserts at a visible position, extending our own newest run when it ends right there; returns whether a new run was added. */
function insertVisibleText(doc: NoteDocument, start: number, text: string, replicaIndex: number): boolean {
  const replica = doc.replicas[replicaIndex - 1];
  const clock = replica?.counters[0];
  if (!replica || clock === undefined) {
    throw new Error("Replica entry has no text clock counter");
  }
  const insertIndex = insertionIndex(doc.runs, start);
  const previous = doc.runs[insertIndex - 1];
  replica.counters[0] = clock + text.length;
  if (
    previous &&
    !previous.tombstone &&
    !isSentinel(previous) &&
    previous.coord.replica === replicaIndex &&
    previous.coord.clock + previous.length === clock
  ) {
    previous.length += text.length;
    return false;
  }
  insertRunAt(doc.runs, insertIndex, {
    coord: { replica: replicaIndex, clock },
    length: text.length,
    // Style timestamp (us, 0) means never restyled, as devices write for typed text.
    anchor: { replica: replicaIndex, clock: 0 },
    tombstone: false,
    sequence: [],
  });
  return true;
}

export function visibleLength(runs: readonly { tombstone?: boolean | number | undefined; length: number }[]): number {
  return runs.reduce((sum, run) => sum + (run.tombstone ? 0 : run.length), 0);
}

/**
 * Our 1-based replica index, added when new. Apple reads a run's replica as its rank in the UUID-sorted table, so we
 * join at our sorted place and every later rank moves up one; appending would hand our text to another device.
 */
function ensureReplica(doc: NoteDocument, replicaId: Uint8Array): number {
  const existing = doc.replicas.findIndex((replica) => bytesEqual(replica.id, replicaId));
  if (existing !== -1) {
    return existing + 1;
  }
  // A joining replica starts both clocks at the table's maxima, so its style changes win over older ones.
  const maxTextClock = Math.max(0, ...doc.replicas.map((replica) => replica.counters[0] ?? 0));
  const maxOpClock = Math.max(0, ...doc.replicas.map((replica) => replica.counters[1] ?? 0));
  const position = doc.replicas.filter((replica) => compareBytes(replica.id, replicaId) < 0).length;
  for (const run of doc.runs) {
    if (run.coord.replica > position) run.coord.replica += 1;
    if (run.anchor.replica > position) run.anchor.replica += 1;
  }
  doc.replicas.splice(position, 0, { id: replicaId, counters: [maxTextClock, maxOpClock] });
  return position + 1;
}

/**
 * The pass's style-clock floor, as Apple's `updateClock`: the highest stamp in the document (clock, then UUID bytes),
 * plus one when its holder would win the UUID tie-break, and never below our own counter. Replica 0 carries no stamps.
 */
function styleClockSeed(doc: NoteDocument, replicaIndex: number): number {
  const ourId = doc.replicas[replicaIndex - 1]?.id;
  if (!ourId) {
    throw new Error("Replica entry is missing while seeding the style clock");
  }
  let maxClock = -1;
  let maxHolder: Uint8Array | undefined;
  for (const run of doc.runs) {
    if (run.anchor.replica === 0) {
      continue;
    }
    const holder = doc.replicas[run.anchor.replica - 1]?.id ?? new Uint8Array(16);
    if (run.anchor.clock > maxClock || (run.anchor.clock === maxClock && maxHolder && compareBytes(holder, maxHolder) > 0)) {
      maxClock = run.anchor.clock;
      maxHolder = holder;
    }
  }
  let seed = 0;
  if (maxHolder !== undefined) {
    seed = maxClock + (compareBytes(maxHolder, ourId) >= 0 ? 1 : 0);
  }
  return Math.max(seed, doc.replicas[replicaIndex - 1]?.counters[1] ?? 0);
}

/** How far a replica's writes in the note reach: every write of its own raises it, and nothing else does. 0 before its first. */
export const writtenTo = (doc: NoteDocument, replicaId: Uint8Array): number => (doc.replicas.find((r) => bytesEqual(r.id, replicaId))?.counters ?? []).reduce((a, b) => a + b, 0);

/** Byte order of two UUIDs, Apple's tie-break for equal clocks and its replica table order. */
export const compareBytes = (a: Uint8Array, b: Uint8Array): number => Buffer.compare(a, b);

/** Gives the whole text the styles of a kept copy of it; false when it has them. */
export function putStyles(doc: NoteDocument, runs: readonly AttributeRun[], replicaId: Uint8Array): boolean {
  const bytes = (list: readonly AttributeRun[]) => Buffer.concat(list.map((r) => toBinary(AttributeRunSchema, r)));
  if (bytes(doc.attributeRuns).equals(bytes(runs))) return false;
  doc.attributeRuns = [...runs];
  applyFormattingOp(doc, [{ start: 0, end: doc.text.length }], replicaId);
  return true;
}

/** The attribute runs after a splice: deleted text leaves its runs, inserted text grows the run before it, or with `fromNext` the run after. */
export function adjustAttributeRuns(runs: readonly AttributeRun[], start: number, deleteLength: number, insertLength: number, fromNext = false): AttributeRun[] {
  const end = start + deleteLength;
  const out: AttributeRun[] = [];
  let visible = 0;
  for (const run of runs) {
    const runStart = visible;
    const runEnd = visible + run.length;
    visible = runEnd;
    const overlap = Math.max(0, Math.min(end, runEnd) - Math.max(start, runStart));
    if (run.length - overlap > 0) {
      const piece = clone(AttributeRunSchema, run);
      piece.length = run.length - overlap;
      out.push(piece);
    }
  }
  if (visible < end) {
    throw new Error("Attribute runs are shorter than the deleted range - document model out of sync");
  }

  if (insertLength > 0) {
    // Inserted text grows the run before it. An embed's run stays one character, so text beside it gets its own run.
    let grown = false;
    let runEnd = 0;
    for (let i = 0; i < out.length; i += 1) {
      const run = out[i]!;
      runEnd += run.length;
      // At a line start the run holding the line's first character grows, so the new text sits inside its own line's style.
      if (fromNext ? start < runEnd : start <= runEnd) {
        if (run.attachmentInfo === undefined) {
          run.length += insertLength;
        } else {
          const piece = clone(AttributeRunSchema, run);
          piece.attachmentInfo = undefined;
          piece.length = insertLength;
          out.splice(fromNext ? i : start === runEnd ? i + 1 : i, 0, piece);
        }
        grown = true;
        break;
      }
    }
    if (!grown) {
      const lastRun = out[out.length - 1];
      if (lastRun && lastRun.attachmentInfo === undefined) {
        lastRun.length += insertLength;
      } else if (lastRun) {
        const piece = clone(AttributeRunSchema, lastRun);
        piece.attachmentInfo = undefined;
        piece.length = insertLength;
        out.push(piece);
      } else {
        // The deletion consumed every run: one plain run covers the new text.
        out.push(create(AttributeRunSchema, { length: insertLength }));
      }
    }
  }
  return out;
}

// --- validation ------------------------------------------------------------

// A note body has no delta form, unlike a table's CRDT.Document, so no partial-document check is needed.
export function validateDocumentInvariants(doc: NoteDocument): void {
  validateTextLengths(doc, "note");

  // A run's replica is a rank in the sorted table, so any other order gives runs the wrong author.
  if (doc.replicas.some((replica, i) => i > 0 && compareBytes(doc.replicas[i - 1]!.id, replica.id) >= 0)) {
    throw new Error("Replica table isn't in sorted UUID order - refusing to touch this note");
  }

  for (const run of doc.runs) {
    if (isSentinel(run)) {
      continue;
    }
    if (run.coord.replica < 0 || run.coord.replica > doc.replicas.length) {
      throw new Error(`Run references replica ${run.coord.replica} outside the replica table - refusing to touch this note`);
    }
    const replica = run.coord.replica === 0 ? undefined : doc.replicas[run.coord.replica - 1];
    if (replica) {
      const clock = replica.counters[0] ?? 0;
      if (run.coord.clock + run.length > clock) {
        throw new Error(
          `Run clocks exceed replica ${run.coord.replica}'s counter (${run.coord.clock}+${run.length} > ${clock}) - refusing to touch this note`,
        );
      }
    }
  }

  validateChildEdges(doc.runs);
}

/** Visible runs and attribute runs each cover the text exactly. */
export function validateTextLengths(doc: { text: string; runs: readonly TextRun[]; attributeRuns: readonly AttributeRun[] }, what: string): void {
  const visible = visibleLength(doc.runs);
  if (visible !== doc.text.length) {
    throw new Error(`Visible run lengths (${visible}) do not match ${what} text length (${doc.text.length}) - refusing to touch this ${what}`);
  }
  const attributeLength = doc.attributeRuns.reduce((sum, run) => sum + run.length, 0);
  if (attributeLength !== doc.text.length) {
    throw new Error(`Attribute run lengths (${attributeLength}) do not match ${what} text length (${doc.text.length}) - refusing to touch this ${what}`);
  }
}

/** Every non-sentinel run has children, each in range and forward (Apple saves in topological order, so no cycles). */
export function validateChildEdges(runs: readonly TextRun[], what = "note"): void {
  runs.forEach((run, index) => {
    if (isSentinel(run)) {
      return;
    }
    if (run.sequence.length === 0) {
      throw new Error(`Run ${index} has no child edge - refusing to touch this ${what}`);
    }
    for (const child of run.sequence) {
      if (!Number.isInteger(child) || child <= index || child >= runs.length) {
        throw new Error(`Run ${index} has a child edge to ${child}, outside the forward range - refusing to touch this ${what}`);
      }
    }
  });
}

function isSentinel(run: TextRun): boolean {
  return run.coord.clock === SENTINEL_CLOCK;
}

// --- small shared helpers ---------------------------------------------------

export const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;
