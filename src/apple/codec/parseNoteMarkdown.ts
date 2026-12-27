/**
 * Parses markdown (embeds already U+FFFC) into `FormatParagraph`s. Every line is read by itself, as Notes holds it:
 * markers give its kind, its column its list depth; only an open code fence changes the lines inside. remark reads what
 * follows the markers. Bare http addresses become links. What Apple lacks keeps its source.
 */

import type { Heading, PhrasingContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified, type Processor } from "unified";
import {
  highlightIndex,
  holdsIndent,
  MARK_OPEN,
  PLAIN_STYLE,
  pushSpan,
  trimTrailingWhitespace,
  type FormatParagraph,
  type InlineSpan,
  type InlineStyle,
} from "./noteFormat.js";
import { ListLayout } from "./listLayout.js";
import { OBJECT_REPLACEMENT_CHARACTER as FFFC } from "./noteAttachments.js";

// The one markdown dialect, read and written: only ~~two tildes~~ strike through.
export const markdown = unified().use(remarkParse).use(remarkGfm, { tablePipeAlign: false, singleTilde: false }).use(highlightMarks).freeze();

/** Teaches remark ==highlight==, leaving code, addresses and \\= alone. A mark is two = with a non-space on one side: a == b stays text. */
function highlightMarks(this: Processor) {
  const data = this.data();
  const space = (code: number | null) => code === null || code < 0 || /\s/.test(String.fromCharCode(code));
  (data.micromarkExtensions ??= []).push({ text: { 61: { name: "highlightMark", previous: (code) => code !== 61, tokenize(effects, ok, nok) {
    const before = this.previous;
    return (code) => {
      effects.enter("highlightMark" as "data");
      effects.consume(code);
      return (second) => {
        if (second !== 61) return nok(second);
        effects.consume(second);
        effects.exit("highlightMark" as "data");
        return (after) => (after === 61 || (space(before) && space(after)) ? nok(after) : ok(after));
      };
    };
  } } } });
  (data.fromMarkdownExtensions ??= []).push({
    enter: { highlightMark(token) { this.enter({ type: "html", value: "==" }, token); } },
    exit: { highlightMark(token) { this.exit(token); } },
  });
}

// Symbols markdown could read, a list's start, an address, and spaces at the ends.
const SYNTAX = /[\\`*_~[\]<>#&|=@\p{Cc}\ufdd0-\ufdef]|^[-+:\s]|^\d+[.)]|:\/|www|\s$/iu;
/** Whether a line reads and writes as itself, so it can skip remark, which takes most of a note's time. */
export const isPlain = (line: string): boolean => line !== "" && !SYNTAX.test(line);

type ParseNoteMarkdownResult = { paragraphs: FormatParagraph[]; text: string; /** 0-based source line of each paragraph. */ lines: number[] };

// A line's kind from its start, after any quote markers; the text may hold Apple's soft line breaks.
const FENCE = /^([ \t]*)(?:(?:[-+*]|\d{1,9}[.)])[ \t]+)?(`{3,}(?=[^`]*$)|~{3,})[ \t]*(.*?)[ \t]*$/s;
const HEADING = /^[ \t]*(#{1,6})(?:[ \t]+(.*?))??(?:[ \t]+#+)?[ \t]*$/s;
const DIVIDER = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LIST = /^([ \t]*)([-+*]|(\d{1,9})[.)])(?:[ \t]+(.*))?$/s;
const CHECKBOX = /^\[([ xX])\](?:[ \t]+(.*))?$/s;

// Notes code has no language, so a block's first line holds it. Only these names read back as one: any other first line is code.
const LANGUAGES = new Set("bash c c# c++ clojure cpp cs csharp css csv dart diff docker dockerfile elixir erlang fish fortran go graphql groovy haskell html ini java javascript js json json5 jsonc jsx julia kotlin kt latex lisp lua makefile markdown matlab md mermaid nginx objc objective-c ocaml perl php plaintext powershell proto protobuf ps1 py python r rb rs ruby rust sass scala scss sh shell sql svelte svg swift terraform tex toml ts tsx typescript vb vim vue xml yaml yml zig zsh".split(" "));
export const isLanguage = (line: string) => LANGUAGES.has(line.trimEnd().toLowerCase());

/** What a line is to a code block, with its text as code; the line that opens one has its language. */
type CodeLine = { at: "opens" | "in" | "closes"; text: string };
/** Follows a note's code blocks line by line, for every reader of markdown: null for a line outside them. */
export function codeScanner(): (raw: string) => CodeLine | null {
  let fence: { close: RegExp; indent: RegExp; quote: number } | undefined;
  return (raw) => {
    if (fence) {
      const { count, rest } = quoteMarkers(raw, fence.quote);
      if (count === fence.quote) {
        if (!fence.close.test(rest)) return { at: "in", text: rest.replace(fence.indent, "") };
        fence = undefined;
        return { at: "closes", text: "" };
      }
      fence = undefined;
    }
    const { count, rest } = quoteMarkers(raw), opens = FENCE.exec(rest);
    if (!opens) return null;
    const mark = opens[2]!;
    fence = { close: new RegExp(`^[ \\t]*${mark[0]}{${mark.length},}[ \\t]*$`), indent: new RegExp(`^[ \\t]{0,${opens[1]!.length}}`), quote: count };
    return { at: "opens", text: opens[3]! };
  };
}

type LineStart = Pick<FormatParagraph, "kind" | "indent" | "blockQuoteLevel" | "done" | "startNumber">;
/** One line of the note: its start, its inline markdown or code, and its source line. */
type NoteLine = LineStart & { inline?: string; code?: string; line: number; place?: { shown: number; opens: boolean } };

// Every markdown has a form here: a construct Apple Notes lacks keeps its source text.
export function parseNoteMarkdown(source: string): ParseNoteMarkdownResult {
  const noteLines = readLines(source.split(/\r?\n/));
  // Parses each line's inline markdown as its own heading, so one parse covers all and no line affects another.
  const inline = noteLines.filter((l) => l.inline !== undefined && !isPlain(l.inline)).map((l) => `# ${l.inline!.replace(/\r/g, " ").replace(/(?<=^|[ \t])#+[ \t]*$/, "\\$&")}`).join("\n");
  const headings = markdown.parse(inline).children as Heading[];
  const paragraphs: FormatParagraph[] = [];
  const lines: number[] = [];
  let next = 0;
  let start = 0;
  for (const { inline: marked, code, line, place: _, ...at } of noteLines) {
    const push = (from: LineStart, text: string, spans: InlineSpan[]) => {
      // Trailing whitespace is outside the projection, so an edit deletes it instead of failing verification.
      const paragraph = trimTrailingWhitespace({ ...from, indent: holdsIndent(from.kind, text) ? from.indent : 0, text, spans, start });
      paragraphs.push(paragraph);
      lines.push(line);
      start += paragraph.text.length + 1;
    };
    if (marked === undefined) {
      push(at, code!, []);
      continue;
    }
    // A <br> opens a body line below its own; in a heading, which is one line, it is a space.
    const rows: InlinePiece[][] = [[]];
    const joins = at.kind === "title" || at.kind === "heading" || at.kind === "subheading";
    for (const piece of isPlain(marked) ? [{ text: marked, style: PLAIN_STYLE }] : flattenInline(headings[next++]!.children, inline)) {
      (joins ? [piece.text.replaceAll("\n", " ")] : piece.text.split("\n")).forEach((text, i) => {
        if (i > 0) rows.push([]);
        if (text) rows[rows.length - 1]!.push({ text, style: piece.style });
      });
    }
    rows.forEach((pieces, i) => {
      const { text, spans } = lineFromPieces(pieces);
      push(i === 0 ? at : body(at.blockQuoteLevel), text, spans);
    });
  }
  return { paragraphs, text: paragraphs.map((paragraph) => paragraph.text).join("\n"), lines };
}

const body = (blockQuoteLevel: number): LineStart => ({ kind: "body", indent: 0, blockQuoteLevel, startNumber: 0 });

function readLines(lines: readonly string[]): NoteLine[] {
  const out: NoteLine[] = [];
  const lists = new ListLayout();
  let quote = 0;
  const scan = codeScanner();
  // The line of an open fence with nothing in it yet.
  let empty: number | undefined;
  const code = (text: string, line: number) => { out.push({ ...body(quote), kind: "monospaced", code: text, line }); empty = undefined; };
  lines.forEach((raw, line) => {
    const block = scan(raw);
    if (block?.at === "in") return void code(block.text, line);
    // A fence with nothing in it is one empty line of code.
    if (empty !== undefined) code("", empty);
    if (block?.at === "closes") return;
    const { count, rest } = quoteMarkers(raw);
    if (count !== quote) lists.close();
    quote = count;
    if (block) {
      lists.close();
      if (block.text) code(block.text, line);
      else empty = line;
      return;
    }
    const heading = HEADING.exec(rest);
    if (heading) {
      lists.close();
      const depth = heading[1]!.length;
      out.push({ ...body(quote), kind: depth === 1 ? "title" : depth === 2 ? "heading" : "subheading", inline: heading[2] ?? "", line });
      return;
    }
    const list = DIVIDER.test(rest) ? null : LIST.exec(rest);
    if (!list) {
      lists.unnumbered();
      const words = rest.replace(/^[ \t]+/, ""), column = columns(rest.slice(0, rest.length - words.length));
      // One space is a slip; two stand a plain line in, as in a list.
      const indent = column > 1 && words && words !== FFFC && !DIVIDER.test(rest) ? lists.indentAt(column) : 0;
      out.push({ ...body(quote), indent, inline: DIVIDER.test(rest) ? "---" : words, line });
      return;
    }
    const [, space, marker, number, text = ""] = list;
    const indent = lists.indentAt(columns(space!));
    const box = CHECKBOX.exec(text);
    if (box || number === undefined) {
      lists.unnumbered(indent);
      out.push({ ...body(quote), kind: box ? "todoList" : marker === "+" ? "dashList" : "bulletList", indent, ...(box ? { done: box[1] !== " " } : {}), inline: box ? box[2] ?? "" : text, line });
      return;
    }
    // Only the number that opens a list counts; 1 is Apple's default.
    const place = lists.number(indent, Number(number));
    out.push({ ...body(quote), kind: "numberedList", indent, startNumber: place.opens && number !== "1" ? Number(number) : 0, inline: text, line, place });
  });
  if (empty !== undefined) code("", empty);
  return out;
}

/** The lines that are items of numbered lists, each with the number it shows and whether it opens its list. */
export const numberedLines = (lines: readonly string[]) => readLines(lines).flatMap(({ line, indent, place }) => (place ? [{ line, indent, ...place }] : []));

/** The column leading whitespace reaches, a tab stopping every four. */
const columns = (space: string): number => [...space].reduce((at, c) => (c === "\t" ? at + 4 - (at % 4) : at + 1), 0);

/** A tag: # then letters in any alphabet, digits, _ - or /, holding at least one letter. Never inside a word, an address or after another #. */
export const HASHTAG_RE = /(?<![\p{L}\p{M}\p{N}_&/#:.])#((?=[\p{L}\p{M}\p{N}_\-/]*\p{L})[\p{L}\p{M}\p{N}_][\p{L}\p{M}\p{N}_\-/]*)/gu;

/** Whether the character at `offset` is plain text: outside inline code and links. */
export function plainAt(paragraph: FormatParagraph, offset: number): boolean {
  let at = 0;
  for (const span of paragraph.spans) {
    if (offset < at + span.length) return !span.literal && span.link === "";
    at += span.length;
  }
  return true;
}

/** A run of same-styled text; a line break is a "\n" of its own. */
type InlinePiece = { text: string; style: InlineStyle };

const TAGS: Record<string, "bold" | "italic" | "strikethrough" | "underline" | "literal"> = { b: "bold", strong: "bold", i: "italic", em: "italic", s: "strikethrough", del: "strikethrough", strike: "strikethrough", u: "underline", code: "literal" };

/**
 * Flattens inline markdown into styled pieces, in notes and table cells alike. Tags are sibling open and close
 * nodes, so `state` tracks their depth; `<b>`, `<i>`, `<s>` and `<code>` style what symbols cannot reach. `[..](..)`, `<..>` and a bare address make a link; a bare `www.` or email,
 * whose address differs from its text, stays plain. A line break, `<br>` included, is a "\n"; anything else Apple Notes
 * has no form for keeps its source text.
 */
export function flattenInline(children: readonly PhrasingContent[], source: string, style: InlineStyle = PLAIN_STYLE, state = { literal: 0, bold: 0, italic: 0, strikethrough: 0, underline: 0, highlight: [] as number[], marked: false, paired: pairedMarks(children) }): InlinePiece[] {
  const out: InlinePiece[] = [];
  const styled = (literal = state.literal > 0): InlineStyle => ({ ...style, ...(literal ? { literal } : {}), bold: style.bold || state.bold > 0, italic: style.italic || state.italic > 0, strikethrough: style.strikethrough || state.strikethrough > 0, underline: state.underline > 0, highlight: state.marked ? highlightIndex(undefined) : state.highlight[state.highlight.length - 1] ?? 0 });
  for (const child of children) {
    switch (child.type) {
      case "text":
        out.push({ text: child.value, style: styled() });
        break;
      case "inlineCode":
        out.push({ text: child.value, style: styled(true) });
        break;
      case "strong":
        out.push(...flattenInline(child.children, source, { ...style, bold: true }, state));
        break;
      case "emphasis":
        out.push(...flattenInline(child.children, source, { ...style, italic: true }, state));
        break;
      case "delete":
        out.push(...flattenInline(child.children, source, { ...style, strikethrough: true }, state));
        break;
      case "link": {
        const at = child.position?.start.offset ?? 0;
        const linked = source[at] === "[" || source[at] === "<" || source.startsWith(child.url, at);
        const label = flattenInline(child.children, source, linked ? { ...style, link: child.url } : style, state);
        // A link with no words shows its address.
        out.push(...(label.some((l) => l.text.trim()) ? label : [{ text: child.url, style: { ...styled(), link: child.url } }]));
        break;
      }
      case "html": {
        const mark = MARK_OPEN.exec(child.value);
        const tag = /^<(\/?)(\w+)>$/.exec(child.value);
        const dimension = TAGS[tag?.[2]!.toLowerCase() ?? ""];
        // Pairs of == on a line highlight everything between them, bold and links included.
        if (child.value === "==" && state.paired) state.marked = !state.marked;
        else if (/^<br\s*\/?>$/i.test(child.value)) out.push({ text: "\n", style: styled() });
        else if (dimension) state[dimension] = Math.max(0, state[dimension] + (tag![1] ? -1 : 1));
        else if (mark?.[0] === child.value) state.highlight.push(highlightIndex(mark[1]));
        else if (/^<\/mark>$/i.test(child.value)) state.highlight.pop();
        else out.push({ text: child.value, style: styled() });
        break;
      }
      case "break":
        out.push({ text: "\n", style: styled() });
        break;
      default:
        out.push({ text: source.slice(child.position?.start.offset ?? 0, child.position?.end.offset ?? 0), style: styled() });
    }
  }
  return out;
}

export function lineFromPieces(pieces: readonly InlinePiece[]): { text: string; spans: InlineSpan[] } {
  let text = "";
  const spans: InlineSpan[] = [];
  for (const piece of pieces) {
    text += piece.text;
    pushSpan(spans, piece.style, piece.text.length);
  }
  return { text, spans };
}

/** Leading `>` markers on a raw line (each after up to three spaces, per CommonMark) up to `most`, and the text after them. */
function quoteMarkers(rawLine: string, most = Infinity): { count: number; rest: string } {
  let count = 0;
  let at = 0;
  for (;;) {
    let spaces = 0;
    while (spaces < 3 && rawLine[at + spaces] === " ") {
      spaces += 1;
    }
    if (count === most || rawLine[at + spaces] !== ">") {
      return { count, rest: rawLine.slice(at) };
    }
    at += spaces + 1;
    count += 1;
    if (rawLine[at] === " ") {
      at += 1;
    }
  }
}

// Whether a line's ==marks== pair up, counted across bold, italic and links.
function pairedMarks(children: readonly PhrasingContent[]): boolean {
  const count = (nodes: readonly PhrasingContent[]): number => nodes.reduce((n, c) => n + (c.type === "html" && c.value === "==" ? 1 : "children" in c ? count(c.children as PhrasingContent[]) : 0), 0);
  return count(children) % 2 === 0;
}
