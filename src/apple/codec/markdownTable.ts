/**
 * The markdown side of tables: render a grid as a GFM pipe table, parse one back, and find table blocks in a note's text, where a table's markdown sits inline with no other marker.
 *
 * All parsing and serialization goes through unified/remark. The raw-line checks below only guard what remark parsed: GFM accepts rows without outer pipes and absorbs a paragraph line under a table as a row, but a block must end where the strict shape ends so the block count can be checked against the note's table attachments.
 */

import type { PhrasingContent, Root, Table, TableCell, TableRow } from "mdast";
import type { FormattedCell } from "./decodeTableRecord.js";
import { inlineStylesEqual, PLAIN_STYLE, pushSpan, type InlineSpan } from "./noteFormat.js";
import { flattenInline, lineFromPieces, markdown as dialect } from "./parseNoteMarkdown.js";
import { phrasing, readsAlike, writer } from "./renderNoteMarkdown.js";

interface MarkdownTableBlock {
  /** Line index (0-based) of the block's header row. */
  startLine: number;
  /** Line index one past the block's last row. */
  endLine: number;
  grid: FormattedCell[][];
}

// --- rendering -------------------------------------------------------------

/** Renders the grid as markdown that parses back to it: in markdown's own symbols, or in tags where those would misread a cell. */
export function renderMarkdownTable(grid: readonly FormattedCell[][]): string {
  if (!grid[0]) {
    throw new Error("Table has no rows - refusing to guess at its structure");
  }
  const rendered = stringifyGrid(grid, false);
  const back = findMarkdownTableBlocks(rendered)[0]?.grid;
  const same = grid.every((row, r) => row.every((cell, c) => readsAlike(cell, back?.[r]?.[c])));
  return same ? rendered : stringifyGrid(grid, true);
}

function stringifyGrid(grid: readonly FormattedCell[][], tagged: boolean): string {
  const table: Table = {
    type: "table",
    children: grid.map(
      (row): TableRow => ({
        type: "tableRow",
        children: row.map((cell): TableCell => ({ type: "tableCell", children: cellChildren(cell, tagged) })),
      }),
    ),
  };
  return writer.stringify({ type: "root", children: [table] }).replace(/\n$/, "");
}

function cellChildren(cell: FormattedCell, tagged: boolean): PhrasingContent[] {
  const children: PhrasingContent[] = [];
  let offset = 0;
  cell.text.split(/\r?\n/).forEach((part, index) => {
    if (index > 0) {
      children.push({ type: "html", value: "<br>" });
      offset += 1;
    }
    if (part.length > 0) {
      const spans = sliceSpans(cell.spans, offset, part.length);
      // A link equal to its own text reads as the bare address, as in a line.
      let at = 0;
      children.push(...phrasing(part, tagged ? spans : spans.map((span) => (span.link === part.slice(at, (at += span.length)) ? { ...span, link: "" } : span)), tagged));
    }
    offset += part.length;
  });
  return children;
}

function sliceSpans(spans: readonly InlineSpan[], offset: number, length: number): InlineSpan[] {
  const out: InlineSpan[] = [];
  let at = 0;
  for (const span of spans) {
    const spanEnd = at + span.length;
    const start = Math.max(at, offset);
    const end = Math.min(spanEnd, offset + length);
    if (end > start) pushSpan(out, span, end - start);
    at = spanEnd;
  }
  return out;
}

// --- parsing ----------------------------------------------------------------

/**
 * Finds strictly-shaped root-level pipe-table blocks in document order; a table inside a blockquote or list is never one of ours.
 * A block ends at its last strict row: a wrong column count or a row without outer pipes, such as prose GFM absorbed, ends it. Callers check the block count against the note's table attachments.
 */
export function findMarkdownTableBlocks(text: string): MarkdownTableBlock[] {
  const lines = text.split("\n");
  const blocks: MarkdownTableBlock[] = [];
  let fromLine = 0;
  while (fromLine < lines.length) {
    const remainder = lines.slice(fromLine).join("\n");
    const table = firstRootTable(dialect.parse(remainder));
    if (!table) {
      break;
    }
    const startLine = nodeStartLine(table);
    const headerRow = table.children[0];
    if (!headerRow) {
      throw new Error("Markdown table node has no header row");
    }
    const headerLine = lines[fromLine + startLine];
    const separatorLine = lines[fromLine + startLine + 1];
    if (headerLine === undefined || separatorLine === undefined || !isStrictPipeLine(headerLine) || !isStrictPipeLine(separatorLine)) {
      // Remark accepted a table the strict shape rejects: skip its header line and rescan.
      fromLine += startLine + 1;
      continue;
    }

    const header = headerRow.children.map((cell) => parseCellContent(cell, remainder));
    const grid: FormattedCell[][] = [header];
    let endLine = startLine + 2;
    for (const row of table.children.slice(1)) {
      const rowLine = lines[fromLine + nodeStartLine(row)];
      if (row.children.length !== header.length || rowLine === undefined || !isStrictPipeLine(rowLine)) {
        break;
      }
      grid.push(row.children.map((cell) => parseCellContent(cell, remainder)));
      endLine = nodeStartLine(row) + 1;
    }

    blocks.push({ startLine: fromLine + startLine, endLine: fromLine + endLine, grid });
    fromLine += endLine;
  }
  return blocks;
}

function firstRootTable(root: Root): Table | undefined {
  return root.children.find((node): node is Table => node.type === "table");
}

/** 0-based line index of a node's first line, relative to the parsed text. */
function nodeStartLine(node: Table | TableRow): number {
  const line = node.position?.start.line;
  if (line === undefined) {
    throw new Error("Markdown table node is missing its source position");
  }
  return line - 1;
}

/** The strict row shape our renderer emits: outer pipes on both ends. */
function isStrictPipeLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= 2 && trimmed.startsWith("|") && trimmed.endsWith("|");
}

function parseCellContent(cell: TableCell, source: string): FormattedCell {
  const { text, spans } = lineFromPieces(flattenInline(cell.children, source));
  return { text, spans: spans.every((s) => inlineStylesEqual(s, PLAIN_STYLE)) ? [] : spans };
}

export function formattedCellsEqual(a: FormattedCell, b: FormattedCell): boolean {
  if (a.text !== b.text || (a.embeds ?? []).map((e) => e.id).join() !== (b.embeds ?? []).map((e) => e.id).join()) return false;
  if (a.spans.length === 0 && b.spans.length === 0) return true;
  const aSpans = a.spans.length === 0 ? [{ ...PLAIN_STYLE, length: a.text.length }] : a.spans;
  const bSpans = b.spans.length === 0 ? [{ ...PLAIN_STYLE, length: b.text.length }] : b.spans;
  if (aSpans.length !== bSpans.length) return false;
  return aSpans.every((s, i) => s.length === bSpans[i]!.length && inlineStylesEqual(s, bSpans[i]!));
}

export function gridsEqual(a: readonly (readonly FormattedCell[])[], b: readonly (readonly FormattedCell[])[]): boolean {
  return a.length === b.length && a.every((row, r) => row.length === b[r]!.length && row.every((cell, c) => formattedCellsEqual(cell, b[r]![c]!)));
}
