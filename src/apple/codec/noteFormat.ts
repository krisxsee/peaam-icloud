/**
 * The formatting this tool renders, between Apple's attribute runs and markdown: paragraph kind, list depth, quote
 * level, todo state, and inline bold, italic, strikethrough, underline, link and highlight. Everything else stays
 * on untouched runs. Wire values: style 0 Title, 1 Heading, 2 Subheading, 3 Body (also when absent), 4 Monospaced,
 * 100 bullet, 101 dash, 102 numbered, 103 checklist; fontHints bit 1 bold, bit 2 italic.
 */

import { isFieldSet } from "@bufbuild/protobuf";
import { ParagraphStyleSchema, type AttributeRun, type ParagraphStyle } from "./gen/topotext_pb.js";

export type ParagraphKind =
  | "title"
  | "heading"
  | "subheading"
  | "body"
  | "monospaced"
  | "bulletList"
  | "dashList"
  | "numberedList"
  | "todoList";

const STYLE_TO_KIND: Record<number, ParagraphKind> = {
  0: "title",
  1: "heading",
  2: "subheading",
  3: "body",
  4: "monospaced",
  100: "bulletList",
  101: "dashList",
  102: "numberedList",
  103: "todoList",
};

export const KIND_TO_STYLE = Object.fromEntries(Object.entries(STYLE_TO_KIND).map(([style, kind]) => [kind, Number(style)])) as Record<ParagraphKind, number>;

export interface InlineStyle {
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  underline: boolean;
  /** Link target URL; empty string means "not a link". */
  link: string;
  /** Highlight colour from `emphasis`: 0 none, 1 purple, 2 pink, 3 orange, 4 mint, 5 blue. */
  highlight: number;
  /** On words an AI wrote as inline code: Notes has no such style, so they land plain, and a # or [[ in them makes no tag or link. */
  literal?: true;
}

export const HIGHLIGHT_NAMES = ["", "purple", "pink", "orange", "mint", "blue"] as const;
// An opening <mark> and the color it names; a bare one is orange.
export const MARK_OPEN = /<mark(?:\s+color="([a-z]+)")?\s*>/i;
// The opening tag read renders for a highlight color: bare for orange, Apple's default.
export const markOpen = (name: string) => (name === "orange" ? "<mark>" : `<mark color="${name}">`);

// Apple offers five highlight colors. A bare <mark> is orange, its default; any other name maps to the nearest.
const HIGHLIGHT_NEAREST: Record<string, number> = { green: 4, yellow: 3, red: 2, cyan: 4, teal: 4, magenta: 2, violet: 1, indigo: 5, lime: 4, amber: 3, coral: 2, salmon: 2, gold: 3, aqua: 4, navy: 5, lavender: 1, rose: 2, peach: 3 };
export function highlightIndex(color: string | undefined): number {
  const name = (color ?? "orange").toLowerCase();
  const index = HIGHLIGHT_NAMES.indexOf(name as (typeof HIGHLIGHT_NAMES)[number]);
  return index > 0 ? index : (HIGHLIGHT_NEAREST[name] ?? 3);
}

export interface InlineSpan extends InlineStyle {
  /** UTF-16 length; a paragraph's spans cover its text exactly, in order. */
  length: number;
}

export interface FormatParagraph {
  kind: ParagraphKind;
  /** How far the line stands in, on list items and plain lines with text; 0 on the rest. */
  indent: number;
  blockQuoteLevel: number;
  /** Checklist state; only present on `todoList`. */
  done?: boolean;
  /** `startingListItemNumber`; only meaningful on `numberedList` (0 = default). */
  startNumber: number;
  /** Paragraph text, without its trailing newline. */
  text: string;
  spans: InlineSpan[];
  /** UTF-16 offset of `text` within the note's full text. */
  start: number;
}

type DecodeNoteFormatResult =
  | { status: "ok"; paragraphs: FormatParagraph[] }
  | { status: "unsupported"; reason: string };

export const PLAIN_STYLE: InlineStyle = { bold: false, italic: false, strikethrough: false, underline: false, link: "", highlight: 0 };

export function inlineStyleOfRun(run: AttributeRun): InlineStyle {
  const emphasis = run.emphasis ?? 0;
  return {
    bold: (run.fontHints & 1) !== 0,
    italic: (run.fontHints & 2) !== 0,
    strikethrough: run.strikethrough === 1,
    underline: run.underline === 1,
    link: run.link,
    highlight: emphasis > 5 ? 0 : emphasis,
  };
}

/** Writes onto a run the inline fields where `desired` differs from `current`; bold and italic live in `fontHints` alone, as Apple's apps write them. */
export function overlayInlineStyle(piece: AttributeRun, current: InlineStyle, desired: InlineStyle): void {
  if (current.bold !== desired.bold || current.italic !== desired.italic) {
    // No bold or italic clears the field, as Apple's apps do: an explicit 0 reads as "not bold" and thins a heading.
    const hints = (desired.bold ? 1 : 0) | (desired.italic ? 2 : 0);
    if (hints) piece.fontHints = hints;
    else delete (piece as { fontHints?: number }).fontHints;
    // A named weight would contradict the new hints.
    piece.font = undefined;
  }
  if (current.strikethrough !== desired.strikethrough) {
    if (desired.strikethrough) piece.strikethrough = 1;
    else delete (piece as { strikethrough?: number }).strikethrough;
  }
  if (current.underline !== desired.underline) {
    if (desired.underline) piece.underline = 1;
    else delete (piece as { underline?: number }).underline;
  }
  // No link clears the field, as Apple's apps do: an empty one still shows as a link on a Mac.
  if (desired.link) piece.link = desired.link;
  else delete (piece as { link?: string }).link;
  if (current.highlight !== desired.highlight) {
    piece.emphasis = desired.highlight;
  }
}

/** Appends a span, extending the previous one when the style matches. */
export function pushSpan(spans: InlineSpan[], style: InlineStyle, length: number): void {
  const previous = spans[spans.length - 1];
  if (previous && previous.literal === style.literal && inlineStylesEqual(previous, style)) {
    previous.length += length;
  } else {
    spans.push({ ...style, length });
  }
}

export function inlineStylesEqual(a: InlineStyle, b: InlineStyle): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.strikethrough === b.strikethrough &&
    a.underline === b.underline &&
    a.link === b.link &&
    a.highlight === b.highlight
  );
}

function paragraphKindOf(ps: ParagraphStyle | undefined): ParagraphKind | undefined {
  // No style field means Body.
  if (!ps || !isFieldSet(ps, ParagraphStyleSchema.field.style)) {
    return "body";
  }
  return STYLE_TO_KIND[ps.style];
}

/**
 * One paragraph per line; its style comes from the run at its newline (the last character on the final line).
 * Runs may under-cover the text (the rest is plain Body) but never overshoot it.
 */
export function decodeNoteFormat(text: string, attributeRuns: readonly AttributeRun[]): DecodeNoteFormatResult {
  let covered = 0;
  for (const run of attributeRuns) {
    covered += run.length;
  }
  if (covered > text.length) {
    return { status: "unsupported", reason: "the note's formatting runs overshoot its text" };
  }
  for (const run of attributeRuns) {
    if (run.paragraphStyle && paragraphKindOf(run.paragraphStyle) === undefined) {
      return {
        status: "unsupported",
        reason: `the note uses a paragraph style (${run.paragraphStyle.style}) this tool doesn't understand`,
      };
    }
  }

  interface RunInterval {
    run: AttributeRun;
    start: number;
    end: number;
  }
  const intervals: RunInterval[] = [];
  {
    let runOffset = 0;
    for (const run of attributeRuns) {
      if (run.length > 0) {
        intervals.push({ run, start: runOffset, end: runOffset + run.length });
      }
      runOffset += run.length;
    }
  }
  // Reads walk forward, so a cursor finds each run in one pass instead of rescanning every run per character.
  let cursor = 0;
  const runAt = (charIndex: number): RunInterval | undefined => {
    if (cursor >= intervals.length || intervals[cursor]!.start > charIndex) cursor = 0;
    while (cursor < intervals.length && intervals[cursor]!.end <= charIndex) cursor += 1;
    const hit = intervals[cursor];
    return hit && charIndex >= hit.start ? hit : undefined;
  };

  const paragraphs: FormatParagraph[] = [];
  const lines = text.split("\n");
  let offset = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    const lineStart = offset;
    const lineEnd = lineStart + line.length;
    const hasNewline = lineIndex < lines.length - 1;
    offset = lineEnd + (hasNewline ? 1 : 0);

    const anchorIndex = hasNewline ? lineEnd : lineEnd - 1;
    const anchorRun = anchorIndex >= lineStart ? runAt(anchorIndex)?.run : undefined;
    const ps = anchorRun?.paragraphStyle;
    const kind = paragraphKindOf(ps) ?? "body";

    const spans: InlineSpan[] = [];
    for (let at = lineStart; at < lineEnd; ) {
      const interval = runAt(at);
      const spanEnd = interval === undefined ? lineEnd : Math.min(lineEnd, interval.end);
      pushSpan(spans, interval === undefined ? PLAIN_STYLE : inlineStyleOfRun(interval.run), spanEnd - at);
      at = spanEnd;
    }

    paragraphs.push({
      kind,
      indent: holdsIndent(kind, line) ? ps?.indent ?? 0 : 0,
      blockQuoteLevel: ps?.blockQuoteLevel ?? 0,
      ...(kind === "todoList" ? { done: ps?.todo?.done === 1 } : {}),
      startNumber: ps?.startingListItemNumber ?? 0,
      text: line,
      spans,
      start: lineStart,
    });
  }
  return { status: "ok", paragraphs };
}

// --- round-trip projection ---------------------------------------------------

/**
 * Spans as markdown shows them: a link equal to its own text reads as the bare address (writes pass `selfLinks` to keep
 * it), monospaced paragraphs lose inline styling, and bold, italic and strikethrough retreat off edge whitespace, since
 * CommonMark will not parse `* text*` as emphasis.
 */
export function normalizeSpans(paragraph: FormatParagraph, selfLinks = false): InlineSpan[] {
  if (paragraph.kind === "monospaced") {
    return paragraph.text.length === 0 ? [] : [{ ...PLAIN_STYLE, length: paragraph.text.length }];
  }
  const out: InlineSpan[] = [];
  let at = 0;
  for (const span of paragraph.spans) {
    const coveredText = paragraph.text.slice(at, at + span.length);
    at += span.length;
    pushSpan(out, { ...span, literal: undefined, link: !selfLinks && span.link === coveredText ? "" : span.link }, span.length);
  }
  // Merged spans may now cover exactly their link text.
  let start = 0;
  for (const span of out) {
    if (!selfLinks && span.link !== "" && paragraph.text.slice(start, start + span.length) === span.link) {
      span.link = "";
    }
    start += span.length;
  }
  const merged: InlineSpan[] = [];
  for (const span of trimDelimiterStylesOffWhitespace(paragraph.text, out)) {
    pushSpan(merged, span, span.length);
  }
  return merged;
}

const DELIMITER_DIMENSIONS = ["bold", "italic", "strikethrough"] as const;

/** Turns bold, italic and strikethrough off on whitespace at their edges; underline and links keep their extents. */
function trimDelimiterStylesOffWhitespace(text: string, spans: readonly InlineSpan[]): InlineSpan[] {
  if (spans.length === 0 || !DELIMITER_DIMENSIONS.some((dim) => spans.some((span) => span[dim]))) {
    return [...spans];
  }
  const styles: InlineStyle[] = [];
  for (const span of spans) {
    for (let i = 0; i < span.length; i += 1) {
      styles.push(span);
    }
  }
  const isWhitespace = (index: number): boolean => /\s/.test(text[index] ?? "");

  for (const dimension of DELIMITER_DIMENSIONS) {
    let i = 0;
    while (i < styles.length) {
      if (!styles[i]![dimension]) {
        i += 1;
        continue;
      }
      let end = i;
      while (end < styles.length && styles[end]![dimension]) {
        end += 1;
      }
      for (let k = i; k < end && isWhitespace(k); k += 1) {
        styles[k] = { ...styles[k]!, [dimension]: false };
      }
      for (let k = end - 1; k >= i && isWhitespace(k); k -= 1) {
        styles[k] = { ...styles[k]!, [dimension]: false };
      }
      i = end;
    }
  }

  const out: InlineSpan[] = [];
  for (const style of styles) {
    pushSpan(out, style, 1);
  }
  return out;
}

/** Drops trailing spaces and tabs, invisible in Notes and unwritable in markdown; code blocks keep theirs. */
export function trimTrailingWhitespace(paragraph: FormatParagraph): FormatParagraph {
  if (paragraph.kind === "monospaced") {
    return paragraph;
  }
  const text = paragraph.text.replace(/[ \t]+$/, "");
  if (text.length === paragraph.text.length) {
    return paragraph;
  }
  const spans: InlineSpan[] = [];
  let remaining = text.length;
  for (const span of paragraph.spans) {
    if (remaining === 0) {
      break;
    }
    const length = Math.min(span.length, remaining);
    spans.push({ ...span, length });
    remaining -= length;
  }
  return { ...paragraph, text, spans };
}

const LIST_KINDS: ReadonlySet<ParagraphKind> = new Set(["bulletList", "dashList", "numberedList", "todoList"]);

export function isListKind(kind: ParagraphKind): boolean {
  return LIST_KINDS.has(kind);
}

/** A plain line with the tabs it starts with counted as its indent, as markdown shows it: a device indents such a line with tabs. */
export function unindented(paragraph: FormatParagraph): FormatParagraph {
  const tabs = paragraph.kind === "body" ? /^\t*/.exec(paragraph.text)![0].length : 0, text = paragraph.text.slice(tabs);
  // A file or a divider alone on its line stands at the edge, so its tabs stay part of the text.
  if (!tabs || ["", "\uFFFC", "---"].includes(text.trim())) return paragraph;
  let cut = tabs;
  const spans = paragraph.spans.flatMap((span) => { const drop = Math.min(cut, span.length); cut -= drop; return span.length > drop ? [{ ...span, length: span.length - drop }] : []; });
  return { ...paragraph, indent: paragraph.indent + tabs, text, spans };
}

/** Whether a line's indent shows in markdown: a list item, or a plain line with text. */
export const holdsIndent = (kind: ParagraphKind, text: string): boolean => isListKind(kind) || (kind === "body" && text.trim() !== "");

/** A numbered list's first number: 0 means Apple's default, 1. */
export const effectiveStart = (startNumber: number): number => (startNumber === 0 ? 1 : startNumber);

/** Whether two paragraphs agree on everything rendered; only a numbered group's first item compares its start number. */
export function paragraphProjectionsEqual(
  rawA: FormatParagraph,
  rawB: FormatParagraph,
  previousA: FormatParagraph | undefined,
  previousB: FormatParagraph | undefined,
  selfLinks = false,
): boolean {
  const a = trimTrailingWhitespace(rawA);
  const b = trimTrailingWhitespace(rawB);
  if (a.kind !== b.kind || a.text !== b.text) {
    return false;
  }
  if (a.blockQuoteLevel !== b.blockQuoteLevel) {
    return false;
  }
  if (a.indent !== b.indent) {
    return false;
  }
  if (a.kind === "todoList" && (a.done ?? false) !== (b.done ?? false)) {
    return false;
  }
  if (a.kind === "numberedList") {
    const startsGroupA = !previousA || previousA.kind !== "numberedList" || previousA.indent !== a.indent;
    const startsGroupB = !previousB || previousB.kind !== "numberedList" || previousB.indent !== b.indent;
    if (startsGroupA !== startsGroupB) {
      return false;
    }
    if (startsGroupA && effectiveStart(a.startNumber) !== effectiveStart(b.startNumber)) {
      return false;
    }
  }
  const spansA = normalizeSpans(a, selfLinks);
  const spansB = normalizeSpans(b, selfLinks);
  if (spansA.length !== spansB.length) {
    return false;
  }
  for (let j = 0; j < spansA.length; j += 1) {
    if (spansA[j]!.length !== spansB[j]!.length || !inlineStylesEqual(spansA[j]!, spansB[j]!)) {
      return false;
    }
  }
  return true;
}

/** Whether two versions of a note agree on everything markdown renders. */
export function formatsRoundTripEqual(a: readonly FormatParagraph[], b: readonly FormatParagraph[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (!paragraphProjectionsEqual(a[i]!, b[i]!, a[i - 1], b[i - 1])) {
      return false;
    }
  }
  return true;
}
