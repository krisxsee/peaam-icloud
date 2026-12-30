import { diff, type Part } from "../diff";
import type { ViewSize } from "../apple/codec/attachmentViewSize";
import type { FormattedCell } from "../apple/codec/decodeTableRecord";
import { findMarkdownTableBlocks } from "../apple/codec/markdownTable";
import { OBJECT_REPLACEMENT_CHARACTER as FFFC } from "../apple/codec/noteAttachments";
import { effectiveStart, isListKind, PLAIN_STYLE, unindented, type FormatParagraph, type InlineSpan } from "../apple/codec/noteFormat";
import { HASHTAG_RE, parseNoteMarkdown, plainAt } from "../apple/codec/parseNoteMarkdown";
import { DIVIDER } from "../apple/codec/uti";
import { CARD_EMBED, DRAWING_EMBED, DRAWING_LINE, EditRefused, evenRows, Fault, FILE_EMBED, MARKER_EMBED, markerType } from "./edit";
import { blocks, carry, carryRange, isTable, sameRuns, tableRuns, versionOf, type Line } from "./layout";
import type { Loading } from "./plan";
import type { LinkTarget } from "./records";
import { eachInTurn } from "./worker";

/** The embed behind one U+FFFC of a drafted paragraph. */
export type Use =
  | { kind: "old"; slot: number; size?: ViewSize }
  | { kind: "table"; slot?: number; grid: FormattedCell[][] }
  | { kind: "file"; id: string; name?: string; size?: ViewSize }
  | { kind: "drawing"; svg: string }
  | { kind: "address"; url: string; alt: string; size?: ViewSize; photo?: boolean }
  | { kind: "link"; target: LinkTarget }
  | { kind: "tag"; tag: string }
  | { kind: "divider" }
  | { kind: "unknown"; typeUti: string };
export type Draft = { para: FormatParagraph; uses: Use[] };

export type DraftContext = {
  paragraphs: readonly FormatParagraph[];
  /** Slot indexes of a paragraph's embeds, in order. */
  slotsOf: (para: number) => number[];
  /** Every card of the note by web address, so a card moved anywhere keeps its record. */
  cardsByUrl: Map<string, number[]>;
  /** What the edit of a drawing was made on, by its id, where the drawing has changed since. */
  bases?: Map<string, string>;
  /** Slots already placed, outside the changes or carried in place. A card claims only a free one. */
  claimed: Set<number>;
  /** The note a [[Title]] or [[Title|note:<id>]] names; one with no shared note goes to `unlinked`. */
  link: (raw: string) => Promise<LinkTarget | null>;
  /** [[Title]] links that matched no shared note and stay text. */
  unlinked: Set<string>;
  /** What to say of a title that several notes made in the same call share. */
  shared: Set<string>;
  /** Whether the account's tag list is known, so #word can become a real tag: true a few minutes after sign-in. */
  tagsReady: boolean;
  /** Ids given to files from the web by address, so a write that goes again after Apple refused it names them the same. */
  fileIds?: Map<string, string[]>;
  /** What each web address gave, so a write that goes again neither downloads nor uploads twice. */
  loaded?: Map<string, Loading>;
};

// [[Title|note:<id>]] picks one note among several with that title; the words before the bar are the title.
const PINNED = /\|\s*note:([0-9A-Za-z-]+)\s*$/;
export const linkTitle = (raw: string) => raw.split("|", 1)[0]!.trim();
export const linkPin = (raw: string) => PINNED.exec(raw)?.[1];

const SYNTAX = new RegExp([FILE_EMBED, CARD_EMBED, `\\[\\[([^\\]\\n]+)\\]\\]`, MARKER_EMBED, HASHTAG_RE.source, DRAWING_EMBED].join("|"), "gu");

/** What the note holds of one block: a line, or a table's lines. */
type OldItem = { text: string; lines: Line[] };
type Pair = { old: OldItem; equal: boolean };

// Old lines to items: each table run is one item.
function oldItems(old: readonly Line[], tables: readonly Line[][]): OldItem[] {
  const starts = new Map(tables.map((t) => [t[0], t]));
  const items: OldItem[] = [];
  for (let i = 0; i < old.length; ) {
    const lines = starts.get(old[i]!) ?? [old[i]!];
    items.push({ text: lines.map((l) => l.text).join("\n"), lines });
    i += lines.length;
  }
  return items;
}

// A table block as a grid with even rows; none when the block is not one table.
function gridOf(block: string): FormattedCell[][] | undefined {
  const rows = evenRows(block);
  const [table] = findMarkdownTableBlocks(rows);
  return table && table.startLine === 0 && table.endLine === rows.split("\n").length ? table.grid : undefined;
}

// What a line shows with each embed's display replaced by `fill(its length)`.
const withEmbeds = (line: Line, fill: (length: number) => string) => [...line.atoms].reverse().reduce((t, a) => t.slice(0, a.start) + fill(a.end - a.start) + t.slice(a.end), line.text);

// Pairs old items with new blocks: equal ones first, then in each changed stretch the most similar lines in order, and tables with tables.
async function pairItems(olds: OldItem[], news: string[]): Promise<(Pair | undefined)[]> {
  const pairs: (Pair | undefined)[] = new Array(news.length);
  const changed: { stretch: Part; newAt: number; text: string }[] = [];
  let j = 0;
  for (const part of diff(olds.map((o) => o.text), news)) {
    part.news.forEach((text, k) => {
      if (part.same) pairs[j + k] = { old: olds[part.at + k]!, equal: true };
      // A changed drawing is a new one: nothing carries over, and diffing its long line would be slow.
      else if (!DRAWING_LINE.test(text)) changed.push({ stretch: part, newAt: j + k, text });
    });
    j += part.news.length;
  }
  let within: Part | undefined, from = 0;
  await eachInTurn(changed, ({ stretch, newAt, text }) => {
    if (stretch !== within) [within, from] = [stretch, 0];
    const best = versionOf(text, stretch.olds, from);
    if (best >= 0) { pairs[newAt] = { old: olds[stretch.at + best]!, equal: false }; from = best + 1; }
  });
  return pairs;
}

// A changed line keeps embeds, invisible characters and trailing spaces where the characters around them stayed. Kept embeds become U+FFFC before parsing.
function carryOver(old: Line, text: string): { line: string; uses: Use[]; trailing: string } {
  const runs = sameRuns(old.text, text);
  const inserts: { at: number; text: string; use?: Use }[] = [];
  const replaced: { start: number; end: number; use: Use }[] = [];
  for (const atom of old.atoms) {
    const use: Use = { kind: "old", slot: atom.slot };
    if (atom.end > atom.start) {
      const at = carryRange(runs, atom.start, atom.end);
      if (at !== null) replaced.push({ start: at, end: at + atom.end - atom.start, use });
    } else {
      const at = carry(runs, atom.start, old.text.length, text.length);
      if (at !== null) inserts.push({ at, text: FFFC, use });
    }
  }
  for (const h of old.hidden) {
    const at = carry(runs, h.at, old.text.length, text.length);
    if (at !== null) inserts.push({ at, text: h.text });
  }
  inserts.sort((a, b) => a.at - b.at);
  replaced.sort((a, b) => a.start - b.start);
  let line = "";
  const uses: Use[] = [];
  let ins = 0;
  let rep = 0;
  for (let p = 0; p <= text.length; ) {
    while (ins < inserts.length && inserts[ins]!.at <= p) {
      const x = inserts[ins++]!;
      line += x.text;
      if (x.use) uses.push(x.use);
    }
    if (p === text.length) break;
    const r = replaced[rep];
    if (r && r.start === p) {
      line += FFFC;
      uses.push(r.use);
      rep++;
      p = r.end;
      continue;
    }
    line += text[p];
    p++;
  }
  const trailing = old.trailing && carry(runs, old.text.length, old.text.length, text.length) === text.length ? old.trailing : "";
  return { line, uses, trailing };
}

// Replaces [start, end) of a paragraph's text in the style of the character at `like`, the first replaced one. An embed's U+FFFC is never a link or code; `link` makes the new text one.
function replaceText(para: FormatParagraph, start: number, end: number, text: string, link?: string, like = start): void {
  const embed = text === FFFC || link !== undefined;
  const spans: InlineSpan[] = [];
  let at = 0;
  let placed = false;
  const style = styleAt(para.spans, like);
  for (const span of para.spans) {
    const s = at;
    const e = at + span.length;
    at = e;
    const before = Math.max(0, Math.min(e, start) - s);
    const after = Math.max(0, e - Math.max(s, end));
    if (before) spans.push({ ...span, length: before });
    if (!placed && start < e && start >= s) { spans.push({ ...style, ...(embed ? { link: link ?? "", literal: undefined } : {}), length: text.length }); placed = true; }
    if (after) spans.push({ ...span, length: after });
  }
  if (!placed) spans.push({ ...style, link: link ?? "", literal: undefined, length: text.length });
  para.text = para.text.slice(0, start) + text + para.text.slice(end);
  para.spans = spans;
}

const styleAt = (spans: readonly InlineSpan[], offset: number): InlineSpan => {
  let end = 0;
  return spans.find((s) => offset < (end += s.length)) ?? spans.at(-1) ?? { ...PLAIN_STYLE, length: 0 };
};

/** An address that brought nothing reads as a plain link in place of its embed. */
export function asLink(draft: Draft, use: Use & { kind: "address" }): void {
  const k = draft.uses.indexOf(use);
  let at = -1;
  for (let i = 0; i <= k; i++) at = draft.para.text.indexOf(FFFC, at + 1);
  replaceText(draft.para, at, at + 1, use.alt.trim() || use.url, use.url);
  draft.uses.splice(k, 1);
}

function appendText(para: FormatParagraph, text: string): void {
  const last = para.spans[para.spans.length - 1];
  para.text += text;
  if (last) last.length += text.length;
  else para.spans.push({ ...PLAIN_STYLE, length: text.length });
}

/**
 * One markdown line after the first pass: its text with kept embeds as U+FFFC, their uses, its trailing spaces, the old
 * line's plain text, and the old paragraph: `keep` when nothing changed, else `from`.
 */
type Row = { input: string; pre: Use[]; trailing: string; plainBefore: string; keep?: number; from?: number };

/**
 * Drafts the whole note: `old` are its lines, `lines` the markdown replacing them (none when `old` is empty). Unchanged
 * blocks keep their paragraphs and embeds exactly; changed ones keep what stayed. Unchanged blocks claim their embeds
 * first. Then the whole note is parsed and new files, cards, [[links]] and #tags are resolved.
 */
export async function draft(old: readonly Line[], lines: readonly string[], ctx: DraftContext): Promise<Draft[]> {
  const tables = tableRuns(old);
  const olds = oldItems(old, tables);
  const news = blocks(lines, tables);
  const pairs = await pairItems(olds, news);
  // A paragraph stays whole only when every block it held stayed.
  const stayed = new Set(pairs.flatMap((p) => (p?.equal ? [p.old] : [])));
  const broken = new Set<number | null>(olds.flatMap((o) => (o.lines[0]!.para !== null && !stayed.has(o) ? [o.lines[0]!.para] : [])));

  const lineRow = (text: string, origin?: Pair): Row => {
    if (text.includes(FFFC)) throw new EditRefused("The text holds an object replacement character (U+FFFC). Remove it and write again.");
    const oldLine = origin && !isTable(origin.old.text) && origin.old.lines[0]!.para !== null ? origin.old.lines[0] : undefined;
    if (!oldLine) return { input: text, pre: [], trailing: "", plainBefore: "" };
    const carried = carryOver(oldLine, text);
    for (const u of carried.uses) if (u.kind === "old") ctx.claimed.add(u.slot);
    // The old line's plain text, embeds blanked: syntax that was text stays text.
    return { input: carried.line, pre: carried.uses, trailing: carried.trailing, plainBefore: withEmbeds(oldLine, (n) => " ".repeat(n)), from: oldLine.para! };
  };
  const rows: Row[] = [], rowsOf = (text: string, k: number): Row[] => {
    const origin = pairs[k];
    const first = origin?.old.lines[0];
    if (origin?.equal && !broken.has(first!.para)) {
      if (first!.para === null) return [{ input: text, pre: [], trailing: "", plainBefore: "" }];
      for (const slot of ctx.slotsOf(first!.para)) ctx.claimed.add(slot);
      return [{ input: isTable(text) ? FFFC : withEmbeds(first!, () => FFFC), pre: [], trailing: "", plainBefore: "", keep: first!.para }];
    }
    if (!isTable(text)) return [lineRow(text, origin)];
    const grid = gridOf(text);
    // A block that is no table is plain lines.
    if (!grid) return text.split("\n").map((l) => lineRow(l));
    const slot = origin && isTable(origin.old.text) ? ctx.slotsOf(first!.para!)[0] : undefined;
    if (slot !== undefined) ctx.claimed.add(slot);
    return [{ input: FFFC, pre: [{ kind: "table", slot, grid }], trailing: "", plainBefore: "" }];
  };
  await eachInTurn(news, (text, k) => rows.push(...rowsOf(text, k)));
  if (!rows.length) return [];

  const parsed = parseNoteMarkdown(rows.map((r) => r.input).join("\n"));
  const made = rows.map(() => [] as number[]);
  parsed.lines.forEach((r, j) => made[r]!.push(j));
  const drafts: Draft[] = [];
  const placed = new Set<number>();
  // A numbered line whose items above all left opens the list, so it takes the list's first number.
  const stand = new Set(rows.map((row) => row.keep ?? row.from));
  const renumber = (para: FormatParagraph, from: number) => {
    const { kind, indent } = ctx.paragraphs[from]!, above: number[] = [];
    if (!para.startNumber || kind !== "numberedList") return;
    for (let p = from - 1; p >= 0; p--) {
      const q = ctx.paragraphs[p]!;
      if (!isListKind(q.kind) || q.indent < indent || (q.indent === indent && q.kind !== kind)) break;
      if (q.indent === indent) above.push(p);
    }
    if (!above.length || above.some((p) => stand.has(p))) return;
    const first = ctx.paragraphs[above.at(-1)!]!.startNumber;
    if (para.startNumber === effectiveStart(first) + above.length) para.startNumber = first;
  };
  for (const [r, row] of rows.entries()) {
    if (row.keep !== undefined) {
      // A paragraph with a table and text beside it reads as several blocks but stays one paragraph.
      if (placed.has(row.keep)) continue;
      placed.add(row.keep);
      // An unchanged block keeps its paragraph. A line that moved into or out of code, or starts a numbered list, takes the parsed form.
      const was = ctx.paragraphs[row.keep]!;
      const j = made[r]![0];
      const para = j === undefined ? undefined : parsed.paragraphs[j]!;
      if (para) renumber(para, row.keep);
      const prev = j === undefined ? undefined : parsed.paragraphs[j - 1];
      const opens = !(prev?.kind === "numberedList" && prev.indent === para?.indent);
      const restart = was.kind === "numberedList" && para?.kind === "numberedList" && opens && effectiveStart(was.startNumber) !== effectiveStart(para.startNumber);
      const moved = !!para && (was.kind === "monospaced") !== (para.kind === "monospaced");
      drafts.push({ para: moved ? para : restart ? { ...was, startNumber: para!.startNumber } : was, uses: ctx.slotsOf(row.keep).map((slot) => ({ kind: "old", slot })) });
      continue;
    }
    for (const j of made[r]!) {
      const para = parsed.paragraphs[j]!;
      if (row.from !== undefined && j === made[r]![0]) {
        renumber(para, row.from);
        // A plain line indented without tabs stays so.
        const was = ctx.paragraphs[row.from]!;
        if (was.kind === "body" && was.indent && !was.text.startsWith("\t")) Object.assign(para, unindented(para));
      }
      const queue = row.pre;
      const found: { at: number; use: Use }[] = [];
      for (let p = para.text.indexOf(FFFC); p !== -1; p = para.text.indexOf(FFFC, p + 1)) {
        const use = queue.shift();
        if (!use) throw new Fault("An embed could not be placed back.");
        found.push({ at: p, use });
      }

      if (para.kind !== "monospaced") {
        const hits: ({ start: number; end: number; use: Use } | { start: number; end: number; text: string })[] = [];
        for (const m of para.text.matchAll(SYNTAX)) {
          if (!plainAt(para, m.index)) continue;
          const [whole, fileName, fileId, fileSize, alt, url, urlSize, link, tag] = m;
          if (row.plainBefore.includes(whole)) continue;
          let use: Use | null = null;
          // "photo" asks for the page's photo, never its card.
          const words = (fileSize ?? urlSize ?? "").split(/\s+/), photo = words.includes("photo"), named = words.find((w) => w && w !== "photo"), size = named ? { size: named as ViewSize } : {};
          if (m.groups?.drawing) use = { kind: "drawing", svg: Buffer.from(m.groups.drawing, "hex").toString() };
          else if (fileId) use = { kind: "file", id: fileId, name: fileName, ...size };
          else if (url) {
            const slot = photo ? undefined : (ctx.cardsByUrl.get(url) ?? []).find((s) => !ctx.claimed.has(s));
            if (slot !== undefined) { ctx.claimed.add(slot); use = { kind: "old", slot, ...size }; }
            else use = { kind: "address", url, alt: alt ?? "", photo, ...size };
          } else if (link && linkTitle(link)) {
            const target = await ctx.link(link);
            if (target) use = { kind: "link", target };
          } else if (tag && ctx.tagsReady) use = { kind: "tag", tag };
          else if (whole.startsWith("<apple-embed")) use = { kind: "unknown", typeUti: markerType(whole) };
          if (use) hits.push({ start: m.index, end: m.index + whole.length, use });
          else if (link && linkTitle(link)) hits.push({ start: m.index, end: m.index + whole.length, text: linkTitle(link) });
        }
        // Three dashes on a plain line below the title are Apple's own divider.
        if (para.text === DIVIDER && para.kind === "body" && !para.blockQuoteLevel && j > 0) hits.push({ start: 0, end: para.text.length, use: { kind: "divider" } });
        hits.sort((a, b) => a.start - b.start);
        for (const h of [...hits].reverse()) {
          // A link to no shared note becomes its title as plain text: Notes has no [[ ]].
          const text = "use" in h ? FFFC : h.text;
          replaceText(para, h.start, h.end, text);
          for (const f of found) if (f.at > h.start) f.at += text.length - (h.end - h.start);
          if ("use" in h) found.push({ at: h.start, use: h.use });
        }
      }
      if (j === made[r]![0] && row.trailing) appendText(para, row.trailing);
      drafts.push({ para, uses: found.sort((a, b) => a.at - b.at).map((f) => f.use) });
    }
  }
  return drafts;
}

/** The drafted paragraphs at their places in the note's text. */
export function standing(drafts: readonly Draft[]): FormatParagraph[] {
  let at = 0;
  const paragraphs = drafts.map((d) => {
    const p = { ...d.para, start: at };
    at += p.text.length + 1;
    return p;
  });
  // A note ends with a newline, or a Mac adds it on open and saves the note again. An empty last list item or quote line needs it too, since its style is on that newline.
  const last = paragraphs.at(-1);
  if (last && (last.text || last.kind !== "body" || last.blockQuoteLevel || last.indent)) paragraphs.push({ kind: "body", indent: 0, blockQuoteLevel: 0, startNumber: 0, text: "", spans: [], start: at });
  return paragraphs;
}
