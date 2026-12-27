import { diff } from "../diff";
import type { ViewSize } from "../apple/codec/attachmentViewSize";
import type { FormattedCell } from "../apple/codec/decodeTableRecord";
import { findMarkdownTableBlocks } from "../apple/codec/markdownTable";
import { OBJECT_REPLACEMENT_CHARACTER as FFFC } from "../apple/codec/noteAttachments";
import { effectiveStart, isListKind, PLAIN_STYLE, type FormatParagraph, type InlineSpan } from "../apple/codec/noteFormat";
import { HASHTAG_RE, parseNoteMarkdown, plainAt } from "../apple/codec/parseNoteMarkdown";
import { DIVIDER } from "../apple/codec/uti";
import { CARD_EMBED, DRAWING_EMBED, DRAWING_LINE, EditRefused, evenRows, Fault, FILE_EMBED, MARKER_EMBED, markerType } from "./edit";
import { blocks, carry, carryRange, isTable, sameRuns, tableRuns, versionOf, type Line } from "./layout";
import type { LinkTarget } from "./records";

/** The embed behind one U+FFFC of a drafted paragraph. */
export type Use =
  | { kind: "old"; slot: number; size?: ViewSize }
  | { kind: "table"; slot?: number; grid: FormattedCell[][] }
  | { kind: "file"; id: string; size?: ViewSize }
  | { kind: "drawing"; svg: string }
  | { kind: "address"; url: string; alt: string; size?: ViewSize; photo?: boolean }
  | { kind: "link"; target: LinkTarget }
  | { kind: "tag"; tag: string }
  | { kind: "result"; value: string }
  | { kind: "divider" }
  | { kind: "unknown"; typeUti: string };
export type Draft = { para: FormatParagraph; uses: Use[] };

export type DraftContext = {
  paragraphs: readonly FormatParagraph[];
  /** Slot indexes of a paragraph's embeds, in order. */
  slotsOf: (para: number) => number[];
  /** Every card of the note by web address, so a card moved anywhere keeps its record. */
  cardsByUrl: Map<string, number[]>;
  /** Slots already placed, outside the changes or carried in place. A card claims only a free one. */
  claimed: Set<number>;
  /** The note a [[Title]] or [[Title|note:<id>]] names; one with no shared note goes to `unlinked`. */
  link: (raw: string) => Promise<LinkTarget | null>;
  /** [[Title]] links that matched no shared note and stay text. */
  unlinked: Set<string>;
  /** Live math results by slot, as they show. */
  results: Map<number, string>;
  /** Math answers written: live ones, those left as plain text, and live ones only Notes can work out again. */
  answers: { live: string[]; plain: string[]; old: string[] };
  /** Whether the account's tag list is known, so #word can become a real tag: true a few minutes after sign-in. */
  tagsReady: boolean;
};

// [[Title|note:<id>]] picks one note among several with that title; the words before the bar are the title.
const PINNED = /\|\s*note:([0-9A-Za-z-]+)\s*$/;
export const linkTitle = (raw: string) => raw.split("|", 1)[0]!.trim();
export const linkPin = (raw: string) => PINNED.exec(raw)?.[1];

const SYNTAX = new RegExp([FILE_EMBED, CARD_EMBED, `\\[\\[([^\\]\\n]+)\\]\\]`, MARKER_EMBED, HASHTAG_RE.source, DRAWING_EMBED].join("|"), "gu");

const MATH = /^\s*([\p{L}\p{N}_]+)(\s*=\s*(\S.*?))\s*$/u;
const NUMBER = /^[-−]?\s*(?:\p{Sc}|[A-Z]{3})?\s*\d[\d.,'’\s]*(?:\p{Sc}|[A-Z]{3}|%)?$/u;
// A calculation that ends right before its =, and the number after it.
const SUM = /(?<![\p{L}\p{N}\p{Sc}_.,]|[+\-−–×*/÷^]\s*)[(\p{Sc}\d][\d\s+\-−–×*/÷()%^\p{Sc}]*$/u, ANSWER = /(\s*=\s*)([-−]?\s*\p{Sc}?\s*\d(?:[\d.,'’]*\d)?(?:\s*(?:\p{Sc}|mm|cm|km|m|mg|kg|g|ml|l)(?![\p{L}\p{N}]))?)(?=[\s.,;:!?)]|$)/gu;
// Units a calculation may mix, by kind, each with its size.
const UNITS: Record<string, number>[] = [{ mm: 0.001, cm: 0.01, m: 1, km: 1000 }, { mg: 0.001, g: 1, kg: 1000 }, { ml: 0.001, l: 1 }];
const OPERATOR = /sqrt\s*\(|[\p{L}\p{N}%)]\s*[+\-−–×*/÷^]\s*[-−(\p{Sc}\p{L}\p{N}]/u;
const CURRENCY = /\p{Sc}|(?<=\d\s*)[A-Z]{3}\b|\b[A-Z]{3}(?=\s*\d)/gu;

/** The names Notes can work out so far in a note, null for one it can't; `sum` marks a calculation. */
type Solved = { sum: boolean; money: boolean; value: number };
type Names = Map<string, Solved | null>;

// Works out a calculation from the names above it. Whole numbers only: a dot or comma means thousands in one region and decimals in another.
function solve(names: Names, text: string, decimals = false): Solved | null {
  let money = text.match(CURRENCY) !== null, solved = true;
  const bare = text.replace(CURRENCY, "");
  const rest = bare.replace(WORD, (word) => {
    const known = names.get(word);
    if (known) money ||= known.money;
    else if (known === null || !(word in OWN)) solved = false;
    return "";
  });
  if (!solved || (decimals ? /\d[,'’\s]+\d/ : /\d[.,'’\s]+\d/).test(rest) || /[^\d\s+\-−–×*/÷()%^.]/u.test(rest)) return null;
  return { sum: !NUMBER.test(text), money, value: calculate(names, bare.match(TOKEN) ?? []) };
}

const WORD = /\p{L}[\p{L}\p{N}_]*/gu, TOKEN = /\p{L}[\p{L}\p{N}_]*|\d+(?:\.\d+)?|\S/gu;
// Words Notes knows by itself, until the note gives them a value.
const OWN = { sqrt: NaN, pi: Math.PI };
// The value of a calculation, NaN for one that doesn't read. A percent counts only in a product: beside + or - its meaning is Notes' own.
function calculate(names: Names, tokens: string[]): number {
  if (tokens.length > 500) return NaN;
  let at = 0;
  const next = (signs: string) => at < tokens.length && signs.includes(tokens[at]!);
  const atom = (): number => {
    const token = tokens[at++] ?? "";
    if (token === "(") { const inner = sum(); return tokens[at++] === ")" ? inner : NaN; }
    if (token === "sqrt" && !names.has(token)) return next("(") ? Math.sqrt(atom()) : NaN;
    return /^\d/.test(token) ? Number(token) : names.get(token)?.value ?? OWN[token as keyof typeof OWN] ?? NaN;
  };
  const factor = (inProduct: boolean): number => {
    if (next("-−–")) { at++; return -factor(inProduct); }
    let value = atom();
    if (next("^")) { at++; value **= factor(false); }
    if (!next("%")) return value;
    at++;
    return inProduct || next("×*/÷") ? value / 100 : NaN;
  };
  const product = (): number => {
    let value = factor(false);
    while (next("×*/÷")) value = "×*".includes(tokens[at++]!) ? value * factor(true) : value / factor(true);
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (next("+-−–")) value = tokens[at++] === "+" ? value + product() : value - product();
    return value;
  };
  const value = sum();
  return at === tokens.length ? Number(value.toFixed(9)) : NaN;
}

// A result written the way `shown` is, which stays when it is right; none when the value isn't known.
function resultLike(shown: string, value: number): string | undefined {
  const digits = /\d(?:[\d.,'’\s]*\d)?/u.exec(shown)?.[0];
  if (!digits || !Number.isFinite(value) || shown.includes("%")) return undefined;
  // Three digits after a lone dot or comma are thousands, unless read as decimals they are the value.
  const tail = /([.,])(\d+)$/.exec(digits), marks = new Set(digits.match(/\D/g));
  const decimal = tail && (tail[2]!.length !== 3 || marks.size > 1 || digits.startsWith("0") || Math.abs(Number(digits.replace(",", ".")) - Math.abs(value)) < 0.001) ? tail : null;
  const whole = decimal ? digits.slice(0, decimal.index) : digits, places = decimal?.[2]!.length ?? 0;
  const was = Number(`${whole.replace(/\D/g, "")}.${decimal?.[2] ?? 0}`) * (/[-−]/.test(shown) ? -1 : 1);
  if (Math.abs(was - value) <= 0.5 / 10 ** places + 1e-9) return shown;
  const money = shown.match(CURRENCY) !== null, group = /\D/.exec(whole)?.[0] ?? "";
  const fixed = Math.abs(value).toFixed(Math.max(places, 2)), [int, rest] = (money ? fixed : String(Number(fixed))).split(".");
  const cents = rest && (Number(rest) || places) ? `${decimal?.[1] ?? (group === "." ? "," : ".")}${rest}` : "";
  return (value < 0 ? "-" : "") + shown.replace(/[-−]\s*/, "").replace(digits, () => int!.replace(/\B(?=(\d{3})+$)/g, group) + cents);
}

// The calculation a line ends with before its =: the whole line, or the numbers and signs at the end of a sentence.
function calculation(names: Names, line: string, decimals = false): Solved | null {
  const whole = solve(names, line, decimals);
  if (whole) return whole;
  const end = SUM.exec(line)?.[0];
  return end ? solve(names, end, decimals) : null;
}

// The answer a calculation has, written as `shown` is. A dot or comma between digits is read both ways, and the reading that gives `shown` wins.
function answer(names: Names, text: string, shown: string): string | undefined {
  const unit = /\p{L}+$/u.exec(shown)?.[0], kind = unit ? UNITS.find((u) => unit in u) : undefined;
  const readings = /\d[.,]\d/.test(text) ? [text.replace(/(?<=\d)\.(?=\d{3})/g, "").replace(/(?<=\d),(?=\d)/g, "."), text.replace(/(?<=\d),(?=\d{3})/g, "")] : [text];
  const lines = kind ? readings.map((l) => l.replace(/(\d+(?:\.\d+)?)\s*(\p{L}+)/gu, (all, n: string, u: string) => (u in kind ? `(${n} * ${kind[u]!} / ${kind[unit!]!})` : all))) : readings;
  const answers = lines.flatMap((l) => {
    const own = calculation(names, l, true);
    return own?.sum && own.money === (shown.match(CURRENCY) !== null) ? (resultLike(shown, own.value) ?? []) : [];
  });
  return answers.find((a) => a === shown) ?? (lines.length === 1 ? answers[0] : undefined);
}

// The answers a line gives to calculations without a name: `price * 2 = 80`, `4 × 15 = 60 and a tip`. One over names is the note's own math, so
// a wrong number is put right. One over plain numbers counts only when it is right: a date or a phone number is no math.
function nameless(names: Names, text: string): { start: number; end: number; value: string; line: string; live: boolean; named: boolean }[] {
  // A division by zero has an answer that shows nothing.
  const none = /\s*=\s*$/.exec(text), sum = none && text.slice(0, none.index).trim();
  if (none && sum && Math.abs(calculation(names, sum)?.value ?? 0) === Infinity) return [{ start: none.index, end: text.length, value: "", line: sum, live: true, named: false }];
  return [...text.matchAll(ANSWER)].flatMap((m) => {
    const before = text.slice(0, m.index).trim(), value = m[2]!.trim();
    // name = 5 + 5 = 10 holds two signs, which Notes doesn't solve as one line.
    if (before.includes("=") || !OPERATOR.test(before)) return [];
    const right = answer(names, before, value);
    const named = (before.match(WORD) ?? []).some((w) => names.get(w)), live = right !== undefined && (right === value || named);
    // Of the rest, only a line that is all calculation is one the AI must update by hand.
    if (!live && !/^[\p{L}\p{N}\s.,+\-−–×*/÷()%^\p{Sc}]+$/u.test(before)) return [];
    return [{ start: m.index, end: m.index + m[1]!.length + m[2]!.trimEnd().length, value, line: before, live, named }];
  });
}

// Reads a name = value line. Notes solves names in Latin letters.
function define(names: Names, name: string, value: string): void {
  names.set(name, names.get(name) !== null && /^\p{Script=Latin}+$/u.test(name) ? solve(names, value) : null);
}

// Works out a line's live results again from the lines above, so a changed number changes every total under it.
function settle(names: Names, { para, uses }: Draft, ctx: DraftContext, edited: boolean): void {
  let at = -1;
  uses.forEach((use, k) => {
    at = para.text.indexOf(FFFC, at + 1);
    const shown = use.kind === "result" ? use.value : use.kind === "old" ? ctx.results.get(use.slot) : undefined;
    if (shown === undefined) return;
    const line = para.text.slice(0, at).trim(), math = MATH.exec(line);
    if (math) define(names, math[1]!, math[3]!);
    const value = resultLike(shown, solve(names, math?.[3] ?? line)?.value ?? NaN) ?? (math ? undefined : answer(names, line, shown));
    if (use.kind === "old" && (value ?? shown) === shown) {
      if (value === undefined && edited) ctx.answers.old.push(`${line} = ${shown}`);
      return;
    }
    uses[k] = { kind: "result", value: value ?? shown };
    ctx.answers.live.push(`${line} = ${value ?? shown}`);
  });
}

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
function pairItems(olds: OldItem[], news: string[]): (Pair | undefined)[] {
  const pairs: (Pair | undefined)[] = new Array(news.length);
  let i = 0;
  let j = 0;
  for (const part of diff(olds.map((o) => o.text), news)) {
    if (part.same) {
      for (let k = 0; k < part.olds.length; k++) pairs[j + k] = { old: olds[i + k]!, equal: true };
      i += part.olds.length;
      j += part.olds.length;
      continue;
    }
    let from = 0;
    for (let k = 0; k < part.news.length; k++) {
      const text = news[j + k]!;
      // A changed drawing is a new one: nothing carries over, and diffing its long line would be slow.
      if (DRAWING_LINE.test(text)) continue;
      const best = versionOf(text, part.olds, from);
      if (best >= 0) { pairs[j + k] = { old: olds[i + best]!, equal: false }; from = best + 1; }
    }
    i += part.olds.length;
    j += part.news.length;
  }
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
  const pairs = pairItems(olds, news);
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
  const rows = news.flatMap((text, k): Row[] => {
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
  });
  if (!rows.length) return [];

  const parsed = parseNoteMarkdown(rows.map((r) => r.input).join("\n"));
  const made = rows.map(() => [] as number[]);
  parsed.lines.forEach((r, j) => made[r]!.push(j));
  const drafts: Draft[] = [];
  const placed = new Set<number>();
  const names: Names = new Map();
  let edited = false;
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
      const math = was.kind === "monospaced" || was.text.includes(FFFC) ? null : MATH.exec(was.text);
      if (math) {
        // A plain answer under a changed number is named, so the AI updates it.
        if (edited && names.has(math[1]!) && names.get(math[1]!)?.sum !== false && NUMBER.test(math[3]!)) ctx.answers.plain.push(math[0].trim());
        define(names, math[1]!, math[3]!);
      } else if (edited && was.kind !== "monospaced") for (const { line, value, named } of nameless(names, was.text)) if (named) ctx.answers.plain.push(`${line} = ${value}`);
      const j = made[r]![0];
      const para = j === undefined ? undefined : parsed.paragraphs[j]!;
      if (para) renumber(para, row.keep);
      const prev = j === undefined ? undefined : parsed.paragraphs[j - 1];
      const opens = !(prev?.kind === "numberedList" && prev.indent === para?.indent);
      const restart = was.kind === "numberedList" && para?.kind === "numberedList" && opens && effectiveStart(was.startNumber) !== effectiveStart(para.startNumber);
      const moved = !!para && (was.kind === "monospaced") !== (para.kind === "monospaced");
      drafts.push({ para: moved ? para : restart ? { ...was, startNumber: para!.startNumber } : was, uses: ctx.slotsOf(row.keep).map((slot) => ({ kind: "old", slot })) });
      settle(names, drafts.at(-1)!, ctx, edited);
      continue;
    }
    for (const j of made[r]!) {
      const para = parsed.paragraphs[j]!;
      if (row.from !== undefined && j === made[r]![0]) renumber(para, row.from);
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
          const [whole, , fileId, fileSize, alt, url, urlSize, link, tag] = m;
          if (row.plainBefore.includes(whole)) continue;
          let use: Use | null = null;
          // "photo" asks for the page's photo, never its card.
          const words = (fileSize ?? urlSize ?? "").split(/\s+/), photo = words.includes("photo"), named = words.find((w) => w && w !== "photo"), size = named ? { size: named as ViewSize } : {};
          if (m.groups?.drawing) use = { kind: "drawing", svg: Buffer.from(m.groups.drawing, "hex").toString() };
          else if (fileId) use = { kind: "file", id: fileId, ...size };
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
        // name = number under that name's calculation is its live result, unless Notes would lose its currency.
        edited ||= MATH.test(para.text);
        const math = hits.length || found.length ? null : MATH.exec(para.text);
        if (math) {
          const [, name, tail, value] = math as unknown as [string, string, string, string], start = para.text.indexOf(tail), own = names.get(name);
          if (own?.sum && NUMBER.test(value) && own.money === (value.match(CURRENCY) !== null) && plainAt(para, start)) {
            hits.push({ start, end: start + tail.length, use: { kind: "result", value } });
          } else {
            if (own !== undefined && own?.sum !== false && NUMBER.test(value)) ctx.answers.plain.push(`${name} = ${value}`);
            define(names, name, value);
          }
        } else for (const { start, end, value, line, live } of nameless(names, para.text)) {
          if (hits.some((h) => h.start < end && h.end > start) || para.text.slice(start, end).includes(FFFC) || !plainAt(para, start)) continue;
          if (live) hits.push({ start, end, use: { kind: "result", value } });
          else ctx.answers.plain.push(`${line} = ${value}`);
        }
        hits.sort((a, b) => a.start - b.start);
        for (const h of [...hits].reverse()) {
          // A link to no shared note becomes its title as plain text: Notes has no [[ ]].
          const text = "use" in h ? FFFC : h.text;
          // A result is styled as its number: `total = **5**` stays bold.
          replaceText(para, h.start, h.end, text, undefined, "use" in h && h.use.kind === "result" && h.use.value ? h.end - 1 : h.start);
          for (const f of found) if (f.at > h.start) f.at += text.length - (h.end - h.start);
          if ("use" in h) found.push({ at: h.start, use: h.use });
        }
      }
      if (j === made[r]![0] && row.trailing) appendText(para, row.trailing);
      drafts.push({ para, uses: found.sort((a, b) => a.at - b.at).map((f) => f.use) });
      settle(names, drafts.at(-1)!, ctx, edited);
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
  // A note ends with a newline, or a Mac adds it on open and saves the note again. An empty last list item needs it too, since its style is on that newline.
  const last = paragraphs.at(-1);
  if (last && (last.text || last.kind !== "body")) paragraphs.push({ kind: "body", indent: 0, blockQuoteLevel: 0, startNumber: 0, text: "", spans: [], start: at });
  return paragraphs;
}
