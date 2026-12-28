/**
 * Rewrites the attribute runs of paragraphs whose formatting differs from the desired model, after the text edit. Only
 * differing fields are overlaid on the paragraph's own runs, so everything not rendered here (colors, fonts,
 * attachments, unknown fields) survives.
 */

import { clearField, clone, create, isFieldSet, toBinary } from "@bufbuild/protobuf";
import { randomBytes } from "node:crypto";
import {
  AttributeRunSchema,
  ParagraphStyleSchema,
  TodoSchema,
  type AttributeRun,
  type ParagraphStyle,
} from "./gen/topotext_pb.js";
import { applyFormattingOp, type NoteDocument } from "./noteDocument.js";
import { DIVIDER_UTI } from "./uti.js";
import {
  decodeNoteFormat,
  effectiveStart,
  inlineStylesEqual,
  holdsIndent,
  KIND_TO_STYLE,
  normalizeSpans,
  overlayInlineStyle,
  paragraphProjectionsEqual,
  PLAIN_STYLE,
  type FormatParagraph,
  type InlineStyle,
} from "./noteFormat.js";

type ReconcileResult = { ok: true; changed: boolean } | { ok: false; reason: string };

/**
 * `doc.text` must already equal the desired text; refuses when the paragraphs do not line up.
 * `fresh` names the paragraphs this edit created: each gets its own new paragraph id, as a device mints one per new line.
 */
export function reconcileNoteFormat(doc: NoteDocument, desired: readonly FormatParagraph[], replicaId: Uint8Array, fresh: ReadonlySet<number> = new Set(), touched: ReadonlySet<number> = new Set()): ReconcileResult {
  const current = decodeNoteFormat(doc.text, doc.attributeRuns);
  if (current.status !== "ok") {
    return { ok: false, reason: current.reason };
  }
  if (current.paragraphs.length !== desired.length) {
    return { ok: false, reason: "the note's paragraphs don't line up with the edited text - refusing to guess" };
  }
  for (let i = 0; i < desired.length; i += 1) {
    if (current.paragraphs[i]!.text !== desired[i]!.text) {
      return { ok: false, reason: "the note's paragraphs don't line up with the edited text - refusing to guess" };
    }
  }

  const layout = paragraphRuns(doc, current.paragraphs);
  const covered = doc.attributeRuns.reduce((sum, run) => sum + run.length, 0);

  // Apple merges check state by todo uuid and a new line inherits its neighbour's, so later duplicates get a new one.
  const uuidOwners = new Set<string>();
  const needsFreshTodoUuid = new Set<number>();
  for (let i = 0; i < current.paragraphs.length; i += 1) {
    const paragraph = current.paragraphs[i]!;
    if (paragraph.kind !== "todoList" || desired[i]!.kind !== "todoList") {
      continue;
    }
    // All of a paragraph's runs share one todo uuid; the first run carrying one wins.
    const uuid = layout[i]!.runs.find((run) => run.paragraphStyle?.todo)?.paragraphStyle?.todo?.todoUUID;
    if (uuid === undefined || uuid.length === 0) {
      continue;
    }
    const key = Buffer.from(uuid).toString("hex");
    if (uuidOwners.has(key)) {
      needsFreshTodoUuid.add(i);
    } else {
      uuidOwners.add(key);
    }
  }

  // Apple counts from an explicit start number of 0, which reads as default, so such paragraphs are rewritten.
  const needsStartRepair = new Set<number>();
  for (let i = 0; i < current.paragraphs.length; i += 1) {
    if (current.paragraphs[i]!.kind === "numberedList" && desired[i]!.kind === "numberedList" && layout[i]!.runs.some((run) => hasZeroStart(run.paragraphStyle))) {
      needsStartRepair.add(i);
    }
  }

  // A device gives a run of plain lines, or of code lines, at one quote level and indent one paragraph id, and every other
  // line its own; it styles a line by its first character. A line that differs is rewritten here, or a device rewrites it
  // on open, and that rewrite can bring back text this edit took out while the device still held it.
  const anchors = layout.map((entry) => entry.anchor);
  const idOf = (run: AttributeRun | undefined) => (run?.paragraphStyle?.uuid?.length ? Buffer.from(run.paragraphStyle.uuid).toString("hex") : "");
  const indentOf = (i: number) => (fresh.has(i) || current.paragraphs[i]!.kind !== desired[i]!.kind || !anchors[i]?.paragraphStyle ? desired[i]!.indent : anchors[i]!.paragraphStyle!.indent ?? 0);
  const joins = (i: number) => {
    const p = desired[i]!, above = desired[i - 1];
    return !!above && (p.kind === "body" || p.kind === "monospaced") && p.kind === above.kind && p.blockQuoteLevel === above.blockQuoteLevel && indentOf(i) === indentOf(i - 1);
  };
  const ids: string[] = [], taken = new Set<string>();
  for (let i = 0; i < desired.length; i += 1) {
    if (joins(i)) { ids.push(ids[i - 1]!); continue; }
    let id = fresh.has(i) ? "" : idOf(anchors[i]);
    if (!id || taken.has(id)) id = Buffer.from(uuidBytes()).toString("hex");
    taken.add(id);
    ids.push(id);
  }
  const regrouped = (i: number) => layout[i]!.runs.some((r) => !isDivider(r) && idOf(r) !== ids[i]);
  // A touched line holding the id of a line in another group took its style from that line, so it is written afresh.
  const holders = new Map<string, number[]>();
  anchors.forEach((run, i) => { const id = idOf(run); if (id) holders.set(id, [...(holders.get(id) ?? []), i]); });
  const shared = new Set([...touched].filter((i) => (holders.get(idOf(anchors[i])) ?? []).some((j) => j !== i && ids[j] !== ids[i])));
  const unify = new Map<number, AttributeRun>();
  for (let i = 0; i < desired.length; i += 1) {
    const anchor = anchors[i];
    if (anchor && (touched.has(i) || regrouped(i)) && layout[i]!.runs.some((r) => !isDivider(r) && !stylesEqual(r.paragraphStyle, anchor.paragraphStyle, true))) unify.set(i, anchor);
  }

  const changedIndexes: number[] = [];
  // Lines rewritten only to join or leave a group of plain lines keep their style as it is.
  const idOnly = new Set<number>();
  for (let i = 0; i < desired.length; i += 1) {
    const styled =
      fresh.has(i) ||
      shared.has(i) ||
      unify.has(i) ||
      needsFreshTodoUuid.has(i) ||
      needsStartRepair.has(i) ||
      lacksParagraphId(layout[i]!, covered) ||
      !paragraphProjectionsEqual(current.paragraphs[i]!, desired[i]!, current.paragraphs[i - 1], desired[i - 1], true);
    if (styled || regrouped(i) || layout[i]!.runs.some((r) => zeroQuote(r.paragraphStyle))) changedIndexes.push(i);
    if (!styled && !touched.has(i)) idOnly.add(i);
  }
  if (changedIndexes.length === 0) {
    return { ok: true, changed: false };
  }

  const plans = changedIndexes.map((index) => {
    const plan = buildParagraphPlan(current.paragraphs[index]!, desired[index]!, index === desired.length - 1, needsFreshTodoUuid.has(index) || fresh.has(index), fresh.has(index) || shared.has(index));
    return { ...plan, paragraphUuid: new Uint8Array(Buffer.from(ids[index]!, "hex")), unify: unify.get(index)?.paragraphStyle, idOnly: idOnly.has(index) };
  });
  doc.attributeRuns = rewriteAttributeRuns(doc.attributeRuns, plans);
  applyFormattingOp(doc, plans.map((plan) => ({ start: plan.start, end: plan.end })), replicaId);
  return { ok: true, changed: true };
}

// --- per-paragraph rewrite plans ---------------------------------------------

/** One changed paragraph: its range with the trailing newline (which carries paragraph style) and both sides' spans. */
interface ParagraphPlan {
  current: FormatParagraph;
  desired: FormatParagraph;
  start: number;
  end: number;
  currentSpans: SpanInterval[];
  desiredSpans: SpanInterval[];
  todoUuid: Uint8Array;
  /** The paragraph's id, shared by every run of the line and of the plain lines around it, the way a device stamps them. */
  paragraphUuid: Uint8Array;
  /** The inherited todo uuid duplicates an earlier item's, so the runs take `todoUuid`. */
  forceFreshTodoUuid: boolean;
  /** A line this edit created, or one holding another line's id: it takes no alignment or direction from the line it came from. */
  freshId: boolean;
  /** The paragraph style every run of a touched line takes, when its runs disagree. */
  unify?: ParagraphStyle | undefined;
  /** Only its paragraph id changes. */
  idOnly?: boolean;
}

interface SpanInterval {
  start: number;
  end: number;
  style: InlineStyle;
}

function buildParagraphPlan(
  current: FormatParagraph,
  desired: FormatParagraph,
  isLastParagraph: boolean,
  forceFreshTodoUuid: boolean,
  freshId: boolean,
): ParagraphPlan {
  const start = current.start;
  const end = paragraphEnd(current, isLastParagraph);
  return {
    current,
    desired,
    start,
    end,
    currentSpans: spanIntervals(current, end),
    desiredSpans: spanIntervals(desired, end),
    todoUuid: uuidBytes(),
    paragraphUuid: uuidBytes(),
    forceFreshTodoUuid,
    freshId,
  };
}

const hasZeroStart = (ps: ParagraphStyle | undefined): boolean =>
  ps !== undefined && isFieldSet(ps, ParagraphStyleSchema.field.startingListItemNumber) && ps.startingListItemNumber === 0;

/** A paragraph whose runs carry no id: a device adds one and rewrites the note on first open, so it is rewritten here. */
function lacksParagraphId(entry: ParagraphRuns, covered: number): boolean {
  // Text past the last run has no run at all.
  return entry.runs.some((run) => !run.paragraphStyle?.uuid?.length) || covered < entry.end;
}

function paragraphEnd(paragraph: FormatParagraph, isLastParagraph: boolean): number {
  return paragraph.start + paragraph.text.length + (isLastParagraph ? 0 : 1);
}

interface ParagraphRuns {
  runs: AttributeRun[];
  anchor: AttributeRun | undefined;
  end: number;
}

// Per paragraph, the runs covering it, its line break included, and the one at that line break, which carries its style.
function paragraphRuns(doc: NoteDocument, paragraphs: readonly FormatParagraph[]): ParagraphRuns[] {
  const out = paragraphs.map((paragraph, i): ParagraphRuns => ({ runs: [], anchor: undefined, end: paragraphEnd(paragraph, i === paragraphs.length - 1) }));
  // Paragraphs and runs both move forward, so one pass matches them.
  let first = 0;
  let at = 0;
  for (const run of doc.attributeRuns) {
    const runEnd = at + run.length;
    while (first < out.length && out[first]!.end <= at) first += 1;
    for (let i = first; i < out.length && paragraphs[i]!.start < runEnd; i += 1) {
      const entry = out[i]!;
      entry.runs.push(run);
      if (!entry.anchor && entry.end > paragraphs[i]!.start && entry.end - 1 < runEnd) entry.anchor = run;
    }
    at = runEnd;
  }
  return out;
}
const withoutId = (style: ParagraphStyle) => { const copy = clone(ParagraphStyleSchema, style); clearField(copy, ParagraphStyleSchema.field.uuid); return copy; };
const stylesEqual = (a: ParagraphStyle | undefined, b: ParagraphStyle | undefined, anyId = false) =>
  a === b || (!!a && !!b && Buffer.from(toBinary(ParagraphStyleSchema, anyId ? withoutId(a) : a)).equals(Buffer.from(toBinary(ParagraphStyleSchema, anyId ? withoutId(b) : b))));
// A divider keeps a paragraph id of its own, as a device stores it.
const isDivider = (run: AttributeRun) => run.attachmentInfo?.typeUTI === DIVIDER_UTI;
// A device omits a quote level of 0.
const zeroQuote = (ps: ParagraphStyle | undefined) => !!ps && isFieldSet(ps, ParagraphStyleSchema.field.blockQuoteLevel) && ps.blockQuoteLevel === 0;

/** Normalized spans as absolute intervals; the trailing newline takes the last span's style, or plain when empty. */
function spanIntervals(paragraph: FormatParagraph, paragraphEnd: number): SpanInterval[] {
  const out: SpanInterval[] = [];
  let at = paragraph.start;
  for (const span of normalizeSpans(paragraph, true)) {
    if (span.length === 0) {
      continue;
    }
    out.push({ start: at, end: at + span.length, style: span });
    at += span.length;
  }
  const last = out[out.length - 1];
  if (last && last.end < paragraphEnd) {
    last.end = paragraphEnd;
  } else if (!last && paragraphEnd > at) {
    out.push({ start: at, end: paragraphEnd, style: PLAIN_STYLE });
  }
  return out;
}

const uuidBytes = (): Uint8Array => new Uint8Array(randomBytes(16));

// --- attribute-run rewrite ---------------------------------------------------

function rewriteAttributeRuns(runs: readonly AttributeRun[], plans: readonly ParagraphPlan[]): AttributeRun[] {
  // Runs outside every changed paragraph pass through as the same object.
  const boundaries = new Set<number>();
  for (const plan of plans) {
    boundaries.add(plan.start);
    boundaries.add(plan.end);
    for (const interval of [...plan.currentSpans, ...plan.desiredSpans]) {
      boundaries.add(interval.start);
      boundaries.add(interval.end);
    }
  }

  const out: AttributeRun[] = [];
  // Only pieces minted here may merge; original runs are shared and stay intact.
  const rewritten = new Set<AttributeRun>();
  let offset = 0;
  for (const run of runs) {
    const runStart = offset;
    const runEnd = offset + run.length;
    offset = runEnd;
    const overlapsAnyPlan = plans.some((p) => runStart < p.end && runEnd > p.start);
    if (!overlapsAnyPlan) {
      out.push(run);
      continue;
    }
    const cuts = [runStart, ...[...boundaries].filter((b) => b > runStart && b < runEnd).sort((a, b) => a - b), runEnd];
    for (let i = 0; i < cuts.length - 1; i += 1) {
      const pieceStart = cuts[i]!;
      const pieceEnd = cuts[i + 1]!;
      const piece = clone(AttributeRunSchema, run);
      piece.length = pieceEnd - pieceStart;
      const piecePlan = plans.find((p) => pieceStart >= p.start && pieceEnd <= p.end);
      if (piecePlan) {
        overlayPiece(piece, piecePlan, pieceStart);
      }
      rewritten.add(piece);
      out.push(piece);
    }
  }
  return mergeEncodableEqualRuns(out, rewritten);
}

function overlayPiece(piece: AttributeRun, plan: ParagraphPlan, pieceStart: number): void {
  overlayParagraphStyle(piece, plan);
  deviceShape(piece, plan);
  const currentStyle = styleAt(plan.currentSpans, pieceStart);
  const desiredStyle = styleAt(plan.desiredSpans, pieceStart);
  if (!inlineStylesEqual(currentStyle, desiredStyle)) {
    overlayInlineStyle(piece, currentStyle, desiredStyle);
  }
}

function styleAt(intervals: readonly SpanInterval[], at: number): InlineStyle {
  return intervals.find((interval) => at >= interval.start && at < interval.end)?.style ?? PLAIN_STYLE;
}

/** What a device writes on every run: the paragraph's id, writing direction 1 and the second the style was set. Runs from an Apple document already have them. */
function deviceShape(piece: AttributeRun, plan: ParagraphPlan): void {
  if (!piece.paragraphStyle) piece.paragraphStyle = create(ParagraphStyleSchema, {});
  const ps = piece.paragraphStyle;
  if (!isDivider(piece) || !ps.uuid?.length) ps.uuid = plan.paragraphUuid;
  if (zeroQuote(ps)) clearField(ps, ParagraphStyleSchema.field.blockQuoteLevel);
  if (plan.idOnly) return;
  if (!isFieldSet(ps, ParagraphStyleSchema.field.writingDirection) || ps.writingDirection === 0) ps.writingDirection = 1;
  if (!piece.timestamp) piece.timestamp = BigInt(Math.floor(Date.now() / 1000));
}

/** Same kind keeps the existing style and sets only differing fields; a kind change writes a fresh style. */
function overlayParagraphStyle(piece: AttributeRun, plan: ParagraphPlan): void {
  const { current, desired } = plan;
  if (plan.unify) {
    const own = isDivider(piece) ? piece.paragraphStyle?.uuid : undefined;
    piece.paragraphStyle = clone(ParagraphStyleSchema, plan.unify);
    if (own?.length) piece.paragraphStyle.uuid = own;
  }
  if (current.kind !== desired.kind) {
    piece.paragraphStyle = freshParagraphStyle(desired, piece, plan);
    return;
  }

  const needIndent = holdsIndent(desired.kind, desired.text) && (piece.paragraphStyle?.indent ?? 0) !== desired.indent;
  const needQuote = current.blockQuoteLevel !== desired.blockQuoteLevel;
  const needDone = desired.kind === "todoList" && (current.done ?? false) !== (desired.done ?? false);
  const needStart = desired.kind === "numberedList" && effectiveStart(current.startNumber) !== effectiveStart(desired.startNumber);
  const needIdentity = desired.kind === "todoList" && plan.forceFreshTodoUuid;
  const needStartRepair = hasZeroStart(piece.paragraphStyle);
  if (!needIndent && !needQuote && !needDone && !needStart && !needIdentity && !needStartRepair) {
    return;
  }
  if (!piece.paragraphStyle) {
    // Body text gaining only e.g. a quote level: a device writes no style field for body.
    piece.paragraphStyle = create(ParagraphStyleSchema, {});
  }
  const ps = piece.paragraphStyle;
  if (needIndent) {
    ps.indent = desired.indent;
  }
  if (needQuote) {
    ps.blockQuoteLevel = desired.blockQuoteLevel;
  }
  if (needStart) {
    setStartNumber(ps, desired.startNumber);
  }
  // An explicit 0 makes Apple count from 0; Apple omits the field instead.
  if (hasZeroStart(ps)) {
    clearField(ps, ParagraphStyleSchema.field.startingListItemNumber);
  }
  if (needIdentity || (needDone && !ps.todo)) {
    ps.todo = create(TodoSchema, { todoUUID: plan.todoUuid, done: desired.done === true ? 1 : 0 });
  } else if (needDone && ps.todo) {
    ps.todo.done = desired.done === true ? 1 : 0;
  }
}

/**
 * A fresh paragraph style. The start number is written only past 1, since an explicit 0 counts from 0.
 * A checklist keeps its run's todo uuid unless it duplicates another item's.
 */
function freshParagraphStyle(desired: FormatParagraph, piece: AttributeRun, plan: ParagraphPlan) {
  const kind = desired.kind, was = plan.freshId ? undefined : piece.paragraphStyle;
  // The fields a device sets, and only those: body carries no style, bullets and numbers carry alignment 0. A line that changes kind keeps its alignment and direction.
  return create(ParagraphStyleSchema, {
    ...(kind === "body" ? {} : { style: KIND_TO_STYLE[kind] }),
    ...(desired.kind === "bulletList" || desired.kind === "numberedList" || desired.kind === "dashList" ? { alignment: 0 } : {}),
    ...(was?.alignment ? { alignment: was.alignment } : {}),
    writingDirection: was?.writingDirection || 1,
    ...(desired.indent > 0 ? { indent: desired.indent } : {}),
    ...(desired.kind === "todoList"
      ? {
          todo: create(TodoSchema, {
            todoUUID: (plan.forceFreshTodoUuid ? undefined : piece.paragraphStyle?.todo?.todoUUID) ?? plan.todoUuid,
            done: desired.done === true ? 1 : 0,
          }),
        }
      : {}),
    ...(desired.kind === "numberedList" && effectiveStart(desired.startNumber) !== 1
      ? { startingListItemNumber: desired.startNumber }
      : {}),
    ...(desired.blockQuoteLevel > 0 ? { blockQuoteLevel: desired.blockQuoteLevel } : {}),
    uuid: plan.paragraphUuid,
  });
}

/** Apple omits the start number when it is the default 1. */
function setStartNumber(ps: NonNullable<AttributeRun["paragraphStyle"]>, startNumber: number): void {
  if (effectiveStart(startNumber) === 1) {
    clearField(ps, ParagraphStyleSchema.field.startingListItemNumber);
  } else {
    ps.startingListItemNumber = startNumber;
  }
}

/** Merges adjacent rewritten runs that encode the same apart from length; original and embed runs never merge. */
function mergeEncodableEqualRuns(runs: readonly AttributeRun[], rewritten: ReadonlySet<AttributeRun>): AttributeRun[] {
  const out: AttributeRun[] = [];
  for (const run of runs) {
    const previous = out[out.length - 1];
    if (
      previous &&
      rewritten.has(previous) &&
      rewritten.has(run) &&
      previous.attachmentInfo === undefined &&
      run.attachmentInfo === undefined &&
      sameFieldsIgnoringLength(previous, run)
    ) {
      previous.length += run.length;
    } else {
      out.push(run);
    }
  }
  return out;
}

function sameFieldsIgnoringLength(a: AttributeRun, b: AttributeRun): boolean {
  const aCopy = clone(AttributeRunSchema, a);
  const bCopy = clone(AttributeRunSchema, b);
  aCopy.length = 0;
  bCopy.length = 0;
  const aBytes = toBinary(AttributeRunSchema, aCopy);
  const bBytes = toBinary(AttributeRunSchema, bCopy);
  return aBytes.length === bBytes.length && aBytes.every((byte, i) => byte === bBytes[i]);
}
