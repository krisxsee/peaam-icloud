/** Renders the formatting model as markdown, one line per note paragraph, each readable by itself. remark-stringify handles inline notation and escaping. */

import type { Heading, Paragraph, PhrasingContent, Table } from "mdast";
import remarkStringify, { type Options } from "remark-stringify";
import {
  effectiveStart,
  formatsRoundTripEqual,
  HIGHLIGHT_NAMES,
  markOpen,
  isListKind,
  normalizeSpans,
  PLAIN_STYLE,
  trimTrailingWhitespace,
  type FormatParagraph,
  type InlineSpan,
  type ParagraphKind,
} from "./noteFormat.js";
import { ListLayout } from "./listLayout.js";
import { OBJECT_REPLACEMENT_CHARACTER as FFFC } from "./noteAttachments.js";
import { isLanguage, isPlain, markdown, parseNoteMarkdown } from "./parseNoteMarkdown.js";

// remark-stringify escapes every symbol that could be syntax somewhere. These are plain text where they stand:
const INERT = new RegExp(
  [
    String.raw`(?<![\p{L}\p{N}])(?:https?:\/\/|www\.)[^\s<]*[^\s<?!.,:*_~)&;'"]`, // a bare address
    String.raw`(?<!\\)(?:${[
      String.raw`(?<!~)~(?!~)`, // one tilde
      String.raw`(?<=[\p{L}\p{N}])_+(?=[\p{L}\p{N}])`, // snake_case
      String.raw`(?<=[ \t])(?:\*+|_+)(?=\s)`, // nights * rate
      String.raw`(?!(?<=\n)\[[ xX]\])\[(?=\[?[^[\]\n]*\]{1,2}(?![(\[:\]]))`, // [text] and [[Note]], never a checkbox or a link
      String.raw`\](?<=\[[^[\]\n]*\]?\])(?!\]?[(\[:])`,
      String.raw`#+(?=[^\s#])|(?<=[^\s#])#+`, // #tag, C#
      String.raw`=+(?=[ \t]*[^\s=])`,
      String.raw`-+(?=[^\s|:-])`,
      String.raw`&(?!#?\w+;)`, // AT&T
      String.raw`(?<=[Ww])\.|@|:(?=\/)`, // flow.ts, me@x.com, ftps://
    ].join("|")})`,
  ].join("|"),
  "gu",
);
// Unicode noncharacters, never found in text, stand in for inert symbols while remark-stringify escapes the rest.
const SYMBOLS = "*_~[]#=-&.@:";
const hide = (text: string) => text.replace(/[*_~[\]#=\-&.@:]/g, (c) => String.fromCharCode(0xfdd0 + SYMBOLS.indexOf(c)));
const show = (text: string) => text.replace(/[\ufdd0-\ufddb]/g, (c) => SYMBOLS[c.charCodeAt(0) - 0xfdd0]!);
const text: NonNullable<NonNullable<Options["handlers"]>["text"]> = (node, _, state, info) => {
  const hidden = `${info.before}${node.value}${info.after}`.replace(INERT, hide);
  return state.safe(hidden.slice(info.before.length, hidden.length - info.after.length), info);
};

const writer = markdown().use(remarkStringify, { bullet: "*", handlers: { text } }).freeze();
/** Writes one block: symbols that mean nothing where they stand go out as they are. */
export function write(block: Paragraph | Heading | Table): string {
  const [only, more] = block.children;
  if (block.type !== "table" && only?.type === "text" && !more && isPlain(only.value)) return (block.type === "heading" ? `${"#".repeat(block.depth)} ` : "") + only.value;
  return show(writer.stringify({ type: "root", children: [block] }).replace(/\n$/, ""));
}

const HEADING_DEPTHS: Partial<Record<ParagraphKind, 1 | 2 | 3>> = {
  title: 1,
  heading: 2,
  subheading: 3,
};

/** Renders markdown that parses back to the same note, with tags on lines where markdown's symbols would misread. */
export function renderNoteMarkdown(rawParagraphs: readonly FormatParagraph[]): string {
  const paragraphs = rawParagraphs.map(trimTrailingWhitespace);
  const rendered = renderLines(paragraphs);
  const back = parseNoteMarkdown(rendered).paragraphs;
  const misread = paragraphs.map((paragraph, i) => !readsAlike(paragraph, back[i]));
  return misread.includes(true) ? renderLines(paragraphs, misread) : rendered;
}

/** Whether a line or table cell came back with its text and styles. */
export function readsAlike(a: Pick<FormatParagraph, "text" | "spans">, b: typeof a | undefined): boolean {
  const line = ({ text, spans }: typeof a): FormatParagraph => ({ kind: "body", indent: 0, blockQuoteLevel: 0, startNumber: 0, start: 0, text, spans: spans.length ? [...spans] : [{ ...PLAIN_STYLE, length: text.length }] });
  return b !== undefined && formatsRoundTripEqual([line(a)], [line(b)]);
}

function renderLines(paragraphs: readonly FormatParagraph[], tagged: readonly boolean[] = []): string {
  const lines: string[] = [];
  const lists = new ListLayout();
  for (let i = 0; i < paragraphs.length; i += 1) {
    const paragraph = paragraphs[i]!;
    const { kind, indent, blockQuoteLevel } = paragraph;
    const push = (line: string) => lines.push(line ? "> ".repeat(blockQuoteLevel) + line : ">".repeat(blockQuoteLevel));
    const inline = (node: Paragraph | Heading) => {
      const styled = (tags: boolean) => write({ ...node, children: phrasing(paragraph.text, normalizeSpans(paragraph, tags), tags) });
      const line = styled(tagged[i] ?? false);
      // Symbols that work only with a neighbouring letter written as a code (`&#x65;`) become tags too.
      return SPELLED.test(line) ? styled(true) : line;
    };
    if (blockQuoteLevel !== paragraphs[i - 1]?.blockQuoteLevel) lists.close();

    if (kind === "monospaced") {
      let end = i;
      while (paragraphs[end]?.kind === "monospaced" && paragraphs[end]!.blockQuoteLevel === blockQuoteLevel) end += 1;
      const code = paragraphs.slice(i, end).map((p) => p.text);
      // The fence outgrows every run of backticks inside it.
      const fence = "`".repeat(Math.max(3, ...code.flatMap((text) => text.match(/`+/g) ?? []).map((run) => run.length + 1)));
      if (code.length > 1 && isLanguage(code[0]!)) code[0] = fence + code[0]!;
      else code.unshift(fence);
      [...code, fence].forEach(push);
      lists.close();
      i = end - 1;
      continue;
    }

    const depth = HEADING_DEPTHS[kind];
    if (depth !== undefined) {
      push(inline({ type: "heading", depth, children: [] }));
      lists.close();
      continue;
    }

    // A divider is a line of three dashes.
    const text = paragraph.text === "---" && !tagged[i] ? paragraph.text : paragraph.text && inline({ type: "paragraph", children: [] });
    if (!isListKind(kind)) {
      // A divider or a file alone on its line stands at the edge.
      push((indent && text !== "---" && text.trim() !== FFFC ? " ".repeat(lists.columnFor(indent)) : "") + text);
      lists.unnumbered();
      continue;
    }
    // Bullets and checklists read as -, dashed items as +.
    let marker = kind === "dashList" ? "+" : kind === "todoList" ? `- [${paragraph.done ? "x" : " "}]` : "-";
    if (kind === "numberedList") marker = `${lists.number(indent, effectiveStart(paragraph.startNumber)).shown}.`;
    else lists.unnumbered(indent);
    push(" ".repeat(lists.columnFor(indent)) + marker + (text && ` ${text}`));
  }
  return lines.join("\n");
}

// --- inline content ----------------------------------------------------------

interface StyledText {
  text: string;
  span: InlineSpan;
}

/** One line's inline content. `tagged` writes styles as tags and escapes the text. */
export function phrasing(text: string, spans: readonly InlineSpan[], tagged: boolean): PhrasingContent[] {
  const out = buildPhrasing(styledPieces(text, spans), INLINE_DIMENSIONS, tagged);
  // Markdown drops a line's leading spaces unless they are spelled.
  if (out[0]?.type === "html") out[0].value = out[0].value.replace(/^[ \t]+/, (space) => space.replace(/./g, (c) => `&#x${c.charCodeAt(0).toString(16)};`));
  return out;
}

/** One piece per non-empty span; text past the spans is plain. */
function styledPieces(text: string, spans: readonly InlineSpan[]): StyledText[] {
  const pieces: StyledText[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.length > 0) {
      pieces.push({ text: text.slice(at, at + span.length), span });
    }
    at += span.length;
  }
  if (at < text.length) {
    pieces.push({ text: text.slice(at), span: { ...PLAIN_STYLE, length: text.length - at } });
  }
  return pieces;
}

const INLINE_DIMENSIONS = ["link", "bold", "italic", "strikethrough", "underline", "highlight"] as const;
type InlineDimension = (typeof INLINE_DIMENSIONS)[number];

function dimensionValue(span: InlineSpan, dimension: InlineDimension): string | boolean {
  return dimension === "highlight" ? (span.highlight === 0 ? false : HIGHLIGHT_NAMES[span.highlight] ?? "purple") : span[dimension];
}

// Every symbol markdown could read inside a line or at its start.
const SYNTAX = /[\\`*_[\]<>#~|&@:=]|(?<=^\d*)[-+.)]|(?<=www)\./gi;
const escaped = (text: string) => text.replace(SYNTAX, "\\$&");
const SPELLED = /&#x(?!20;|9;)/i;
const STYLE_TAGS = { bold: "b", italic: "i", strikethrough: "s", underline: "u" } as const;

/** Inline code holds no children, so bold and italic go outside the backticks. */
function leafPhrasing(pieces: readonly StyledText[], tagged: boolean): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  let i = 0;
  while (i < pieces.length) {
    if (!pieces[i]!.span.code) {
      out.push(tagged ? { type: "html", value: escaped(pieces[i]!.text) } : { type: "text", value: pieces[i]!.text });
      i += 1;
      continue;
    }
    let value = "";
    while (i < pieces.length && pieces[i]!.span.code) {
      value += pieces[i]!.text;
      i += 1;
    }
    out.push(tagged ? { type: "html", value: `<code>${escaped(value)}</code>` } : { type: "inlineCode", value });
  }
  return out;
}

/**
 * Wraps pieces in inline constructs, the style with the fewest groups outermost and of those the longest, so delimiters never pile up
 * (`***word** rest*`, never `***word****rest*`). Underline and highlight go out as raw `<u>` and `<mark>` pairs.
 */
function buildPhrasing(
  pieces: readonly StyledText[],
  dimensions: readonly InlineDimension[],
  tagged: boolean,
): PhrasingContent[] {
  let dimension: InlineDimension | undefined;
  let fewestGroups = Number.POSITIVE_INFINITY;
  let longest = 0;
  for (const candidate of dimensions) {
    let groups = 0;
    let styled = 0;
    let previous: string | boolean | undefined;
    for (const piece of pieces) {
      const value = dimensionValue(piece.span, candidate);
      if (value !== previous) {
        groups += 1;
        previous = value;
      }
      if (value !== false && value !== "") {
        styled += piece.text.length;
      }
    }
    if (styled && (groups < fewestGroups || (groups === fewestGroups && styled > longest))) {
      dimension = candidate;
      longest = styled;
      fewestGroups = groups;
    }
  }
  if (dimension === undefined) {
    return leafPhrasing(pieces, tagged);
  }
  const rest = dimensions.filter((candidate) => candidate !== dimension);
  const out: PhrasingContent[] = [];
  let i = 0;
  while (i < pieces.length) {
    const value = dimensionValue(pieces[i]!.span, dimension);
    let end = i;
    while (end < pieces.length && dimensionValue(pieces[end]!.span, dimension) === value) {
      end += 1;
    }
    const inner = buildPhrasing(pieces.slice(i, end), rest, tagged);
    if (value === false || value === "") {
      out.push(...inner);
    } else if (dimension === "link") {
      out.push({ type: "link", url: (value as string).replace(/&(?!#?\w+;)/g, hide), children: inner });
    } else if (tagged && dimension !== "highlight") {
      const tag = STYLE_TAGS[dimension];
      out.push({ type: "html", value: `<${tag}>` }, ...inner, { type: "html", value: `</${tag}>` });
    } else if (dimension === "bold") {
      out.push({ type: "strong", children: inner });
    } else if (dimension === "italic") {
      out.push({ type: "emphasis", children: inner });
    } else if (dimension === "strikethrough") {
      out.push({ type: "delete", children: inner });
    } else if (dimension === "highlight") {
      // Orange, the default, reads as ==text== around plain words and as <mark> around other styles and addresses, which would break the ==.
      const plain = !tagged && inner.length === 1 && inner[0]!.type === "text" && !/=|:\/\/|www\./i.test(inner[0]!.value);
      const [open, close] = plain && value === "orange" ? ["==", "=="] : [markOpen(String(value)), "</mark>"];
      out.push({ type: "html", value: open }, ...inner, { type: "html", value: close });
    } else {
      out.push({ type: "html", value: "<u>" }, ...inner, { type: "html", value: "</u>" });
    }
    i = end;
  }
  return out;
}
