import { diff } from "../diff";
import { OBJECT_REPLACEMENT_CHARACTER as FFFC } from "../apple/codec/noteAttachments";
import type { FormatParagraph } from "../apple/codec/noteFormat";
import { codeScanner, numberedLines } from "../apple/codec/parseNoteMarkdown";
import { renderNoteMarkdown } from "../apple/codec/renderNoteMarkdown";
import { DIVIDER } from "../apple/codec/uti";
import { ROW, SEPARATOR } from "./edit";

// What the reader never sees: control characters, zero-width and direction marks. Joiners shape emoji and letters, so they stay.
const INVISIBLE = "\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f\\u200b\\u200e\\u200f\\u202a-\\u202e\\u2060-\\u2064\\ufeff";
export const INVISIBLE_RE = new RegExp(`[${INVISIBLE}]`, "g");
const INVISIBLE_CHAR = new RegExp(`^[${INVISIBLE}]$`);

/** An embed's display text inside a line, and which of the note's embed slots it is. */
type Atom = { start: number; end: number; slot: number };
/** Text in the note that the line doesn't show: invisible characters by position, trailing spaces at the end. */
type Hidden = { at: number; text: string };
/** One markdown line the AI reads, and its paragraph (null for a code fence). */
export type Line = { text: string; para: number | null; atoms: Atom[]; hidden: Hidden[]; trailing: string };
export type Layout = { lines: Line[]; markdown: string };

// Maps every line the AI sees to its paragraph and every embed to its slot, for read and edit. `rendered` is the
// markdown with one U+FFFC per embed; `displays` is what each embed reads as, in order.
export function layoutNote(paragraphs: readonly FormatParagraph[], rendered: string, displays: readonly string[]): Layout {
  const raw = rendered.split("\n");
  const owners: (number | null)[] = [];
  paragraphs.forEach((p, i) => {
    const code = p.kind === "monospaced";
    const sameCode = (q?: FormatParagraph) => q?.kind === "monospaced" && q.blockQuoteLevel === p.blockQuoteLevel;
    if (code && !sameCode(paragraphs[i - 1])) owners.push(null);
    owners.push(i);
    if (code && !sameCode(paragraphs[i + 1])) owners.push(null);
  });
  if (owners.length !== raw.length) throw new Error(`Layout has ${raw.length} lines for ${owners.length} expected.`);

  const lines: Line[] = [];
  let slot = 0;
  raw.forEach((line, i) => {
    const para = owners[i]!;
    const own = para === null ? undefined : paragraphs[para];
    // A device may leave a divider on a heading or bold line, where it still draws as a plain one.
    const source = own?.text === FFFC && !own.blockQuoteLevel && displays[slot] === DIVIDER ? FFFC : line;
    const trailing = own && own.kind !== "monospaced" ? (/[ \t]+$/.exec(own.text)?.[0] ?? "") : "";
    let text = "";
    let atoms: Atom[] = [];
    let hidden: Hidden[] = [];
    let split = false;
    for (const ch of source) {
      if (ch === FFFC) {
        const at = slot++;
        const display = displays[at] ?? FFFC;
        if (display.includes("\n")) {
          // A table reads as many lines, each starting with its pipe; text beside it gets its own lines.
          if (text) lines.push({ text, para, atoms, hidden, trailing: "" });
          for (const part of display.split("\n")) lines.push({ text: part, para, atoms: [], hidden: [], trailing: "" });
          text = "";
          atoms = [];
          hidden = [];
          split = true;
          continue;
        }
        atoms.push({ start: text.length, end: text.length + display.length, slot: at });
        text += display;
      } else if (INVISIBLE_CHAR.test(ch)) {
        const last = hidden[hidden.length - 1];
        if (last && last.at === text.length) last.text += ch;
        else hidden.push({ at: text.length, text: ch });
      } else text += ch;
    }
    if (text || !split) lines.push({ text, para, atoms, hidden, trailing });
  });
  return { lines, markdown: lines.map((l) => l.text).join("\n") };
}

/** The note as the AI reads it. A style that opens at a math result needs tags: markdown's own marks don't open before its space. */
export function readLayout(paragraphs: readonly FormatParagraph[], displays: readonly string[]): Layout {
  let slot = 0;
  const tagged = paragraphs.map(({ text, spans }) => {
    let at = 0, opens = false, before: FormatParagraph["spans"][number] | undefined;
    for (const span of spans) {
      const part = text.slice(at, at + span.length);
      if (part[0] === FFFC && /^\s/.test(displays[slot] ?? "")) opens ||= (["bold", "italic", "strikethrough"] as const).some((s) => span[s] && !before?.[s]);
      slot += part.split(FFFC).length - 1;
      at += span.length;
      before = span;
    }
    slot += text.slice(at).split(FFFC).length - 1;
    return opens;
  });
  return layoutNote(paragraphs, renderNoteMarkdown(paragraphs, tagged), displays);
}

/** Whether a block is a table: the only block of several lines. */
export const isTable = (block: string) => block.includes("\n");

/** The note's tables: each paragraph's run of two or more pipe lines. */
export function tableRuns(lines: readonly Line[]): Line[][] {
  const runs: Line[][] = [];
  for (let i = 0; i < lines.length; ) {
    let end = i + 1;
    if (lines[i]!.para !== null && ROW.test(lines[i]!.text)) while (end < lines.length && lines[end]!.para === lines[i]!.para && ROW.test(lines[end]!.text)) end++;
    if (end - i > 1) runs.push(lines.slice(i, end));
    i = end;
  }
  return runs;
}

// Markdown lines as blocks: a table is one block, any other line its own. A known table, matched verbatim, includes pipe
// rows added under it; elsewhere, outside code, a row then a separator starts a table.
export function blocks(lines: readonly string[], tables: readonly Line[][]): string[] {
  const out: string[] = [];
  const known = (at: number) => tables.find((t) => t.every((l, k) => lines[at + k] === l.text));
  const rows = (from: number) => { let end = from; while (end < lines.length && ROW.test(lines[end]!) && !known(end)) end++; return end; };
  const scan = codeScanner();
  for (let i = 0; i < lines.length; ) {
    const table = known(i);
    let end = i;
    if (table) end = rows(i + table.length);
    else if (!scan(lines[i]!) && ROW.test(lines[i]!) && SEPARATOR.test(lines[i + 1] ?? "")) end = rows(i + 2);
    if (end > i) { out.push(lines.slice(i, end).join("\n")); i = end; } else out.push(lines[i++]!);
  }
  return out;
}

// Pairs of blocks past which a rewritten stretch counts as one change.
const MOST_PAIRS = 1_000;
/** A change to blocks as they were: [start, end) become `to`. */
type Change = { start: number; end: number; to: string[] };
/** Lines the user changed since the read. */
type Report = { removed: string[]; added: string[] };
/** Lines both changed: the user's version stays, the AI's is left out. */
export type Kept = { user: string[]; ai: string[] };

// How many characters a line shares with others in the same order, 32 at a time, after Hyyrö.
function sharedWith(text: string): (other: string) => number {
  const words = Math.ceil(text.length / 32), places = new Map<number, Int32Array>();
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i), at = places.get(code) ?? places.set(code, new Int32Array(words)).get(code)!;
    at[i >> 5]! |= 1 << (i & 31);
  }
  return (other) => {
    const row = new Int32Array(words).fill(-1);
    for (let j = 0; j < other.length; j++) {
      const at = places.get(other.charCodeAt(j));
      if (!at) continue;
      let carry = 0;
      for (let w = 0; w < words; w++) {
        const was = row[w]!, hit = was & at[w]!, sum = (was >>> 0) + (hit >>> 0) + carry;
        carry = sum > 0xffffffff ? 1 : 0;
        row[w] = sum | (was & ~hit);
      }
    }
    let shared = 0;
    for (let i = 0; i < text.length; i++) if (!((row[i >> 5]! >>> (i & 31)) & 1)) shared++;
    return shared;
  };
}
// A table row's filled cells.
const cellsOf = (row: string) => row.split(/(?<!\\)\|/).map((c) => c.trim()).filter(Boolean);
/** How much of a line stayed the same in another, 0 to 1. Table rows compare by their cells, as their pipes and spaces always match. */
function likenessTo(text: string): (other: string) => number {
  if (ROW.test(text)) {
    const cells = cellsOf(text), chars = sharedWith(text);
    return (other) => {
      const theirs = ROW.test(other) ? cellsOf(other) : [], shared = cells.filter((c) => theirs.includes(c)).length;
      // Of rows sharing as many cells, the one with more of the same letters is closer.
      return shared && (2 * shared) / (cells.length + theirs.length) + chars(other) / (100 * (text.length + other.length));
    };
  }
  const shared = text.length <= BY_WORD ? sharedWith(text) : undefined;
  return (other) => {
    if (!text.length && !other.length) return 1;
    const same = shared && other.length <= BY_WORD ? shared(other) : sameRuns(other, text).reduce((n, r) => n + r.length, 0);
    return (2 * same) / (text.length + other.length);
  };
}
/** The block of `from`, at `start` or later, that `text` is a version of: a table's next table, a line's most similar line; -1 when none is. */
export function versionOf(text: string, from: readonly string[], start: number): number {
  if (isTable(text)) return from.findIndex((f, i) => i >= start && isTable(f));
  const likeness = likenessTo(text);
  let best = -1, most = 0;
  for (let i = start; i < from.length; i++) {
    const like = isTable(from[i]!) ? 0 : likeness(from[i]!);
    if (like >= 0.3 && like > most) [best, most] = [i, like];
  }
  return best;
}

// The old blocks and the new ones that are versions of them, in order: the most alike pair first, and no two pairs crossing.
function pairs(olds: string[], news: string[]): [number, number][] {
  const alike = news.flatMap((text, k) => olds.flatMap((old, at) => {
    const like = isTable(text) || isTable(old) ? Number(isTable(text) && isTable(old)) : likenessTo(text)(old);
    return like >= 0.3 ? [{ at, k, like }] : [];
  }));
  const out: [number, number][] = [];
  for (const { at, k } of alike.sort((a, b) => b.like - a.like)) if (out.every(([i, j]) => (at - i) * (k - j) > 0)) out.push([at, k]);
  return out.sort((a, b) => a[0] - b[0]);
}

// What `to` changes in `from`, block by block: in a stretch that grew or shrank, each new block meets the old one it is a version of.
function changes(from: string[], to: string[]): Change[] {
  return inPlace(from, diff(from, to).filter((p) => !p.same).flatMap(({ at: offset, olds, news }) => {
    const out: Change[] = [];
    let i = 0, j = 0;
    const until = (oldEnd: number, newEnd: number) => {
      if (oldEnd - i === newEnd - j) for (; i < oldEnd; i++, j++) { if (olds[i] !== news[j]) out.push({ start: offset + i, end: offset + i + 1, to: [news[j]!] }); }
      else out.push({ start: offset + i, end: offset + oldEnd, to: news.slice(j, newEnd) });
      [i, j] = [oldEnd, newEnd];
    };
    if (olds.length * news.length <= MOST_PAIRS) for (const [at, k] of pairs(olds, news)) { until(at, k); until(at + 1, k + 1); }
    until(olds.length, news.length);
    return out;
  }));
}

// Among equal lines, one rewritten can read as one added and another removed. It is a rewrite of the line in its place, so both sides see the others as untouched.
function inPlace(from: string[], list: Change[]): Change[] {
  const out: Change[] = [];
  for (const c of list) {
    const last = out.at(-1), [put, cut] = last?.to.length ? [last, c] : [c, last], size = put.to.length;
    if (last && cut && size && put.start === put.end && !cut.to.length && cut.end - cut.start === size) {
      const start = Math.min(put.start, cut.start), end = Math.max(put.start, cut.end);
      if (from.slice(start, end - size).every((line, i) => line === from[start + i + size])) { out[out.length - 1] = put === last ? { start, end: start + size, to: put.to } : { start: end - size, end, to: put.to }; continue; }
    }
    out.push(c);
  }
  return out;
}

const flat = (list: string[]) => list.flatMap((b) => b.split("\n"));
const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);

// The changes with the lines in `stay` left where they stood.
function without(list: Change[], stay: ReadonlySet<number>, base: string[]): Change[] {
  const lines = new Set([...stay].map((i) => base[i]!));
  return list.flatMap((m) => {
    const to = m.to.filter((line) => !lines.has(line)), out: Change[] = [];
    for (let i = m.start; i < m.end; i++) {
      if (stay.has(i)) continue;
      if (out.at(-1)?.end === i) out.at(-1)!.end++;
      else out.push({ start: i, end: i + 1, to: [] });
    }
    if (out[0]) out[0].to = to;
    else if (to.length) out.push({ start: m.start, end: m.start, to });
    return out;
  });
}

/** A list's lines without their numbers, which shift when another line comes or goes. */
export const unnumbered = (text: string) => text.replace(/^([^\S\n]*)\d+\. /gm, "$11. ");

const WORDS = /[\p{L}\p{N}]+/gu;
// Style tags and link addresses aren't words anyone typed.
const wordsIn = (lines: readonly string[]) => new Set(lines.join("\n").replace(/<[^>\n]*>|\]\([^)\n]*\)/g, " ").toLowerCase().match(WORDS) ?? []);
/** Which text the AI rewrote, of those it was shown, newest first. Two chats look the same, so when a rewrite keeps most of an older text and nothing of what came after, it was made from the older one. */
export function readBy(shown: readonly string[], ai: string): number {
  const lines = (text: string) => unnumbered(text).split("\n").filter((l) => l.trim()), wrote = lines(ai), has = new Set(wrote);
  // Whether the rewrite fits the older read better than the newer one; null when it keeps a line typed between them, so it read that far.
  const older = (newer: number, at: number) => {
    const was = lines(shown[at]!), then = new Set(was), now = lines(shown[newer]!), stands = new Set(now);
    const typed = now.filter((l) => !then.has(l)), left = was.filter((l) => !stands.has(l));
    if (typed.some((l) => has.has(l))) return null;
    if (was.filter((l) => has.has(l)).length * 2 < was.length) return false;
    if (!typed.length) return left.some((l) => has.has(l));
    // Typed words that the AI put elsewhere or in its own words show that it read them. One or two letters or digits match by chance.
    const old = wordsIn(was), fresh = [...wordsIn(typed)].filter((w) => w.length > 2 && !old.has(w)), said = wordsIn(wrote.filter((l) => !then.has(l)));
    return !fresh.length || fresh.filter((w) => said.has(w)).length * 2 <= fresh.length;
  };
  // A read the rewrite keeps little of, as after many lines typed, doesn't hide an older one.
  let best = 0;
  for (let at = 1; at < shown.length; at++) {
    const fits = older(best, at);
    if (fits === null) break;
    if (fits) best = at;
  }
  return best;
}

// Puts the AI's changes on the note as it is now. Both sides apply, the user's first at one place. Where both changed
// the same blocks, the user's stay and the AI's are kept aside; a table merges by rows.
function weave(base: string[], now: string[], ai: string[], rows = false): { out: string[]; kept: Kept[]; user: Report[] } {
  const users = changes(base, now);
  let landed: Change[] = [];
  const clashed = new Set<Change>();
  const dropped: Change[] = [];
  const kept: Kept[] = [];
  const keptBy = new Map<Change, Kept>();
  const user: Report[] = [];
  // A line the AI moved and the user changed, moved or removed stays as the user has it.
  let mine = changes(base, ai);
  const stay = new Set<number>(), had = new Set(base), homes = new Map<string, number>();
  // The base line each new line is a version of, worked out once per line.
  const homeOf = (l: string) => homes.get(l) ?? homes.set(l, versionOf(l, base, 0)).get(l)!;
  /** What a side turned a line into, when that side took the line from its place, and whether it put it elsewhere. */
  const became = (side: Change[], i: number) => {
    const at = side.find((c) => c.start <= i && i < c.end);
    if (!at || at.to.includes(base[i]!)) return null;
    // Of the new lines closer to this one than to any other.
    const fresh = side.flatMap((c) => c.to).filter((l) => !had.has(l) && !isTable(l) && homeOf(l) === i), line = fresh[versionOf(base[i]!, fresh, 0)];
    return { at, line, moved: line !== undefined && !at.to.includes(line) };
  };
  // A line both changed, and either moved, stands once as the user has it.
  base.forEach((line, i) => {
    if (!line.trim() || isTable(line)) return;
    const theirs = became(users, i), own = theirs && became(mine, i);
    if (!theirs || !own || own.line === undefined || own.line === theirs.line || !(own.moved || theirs.moved)) return;
    mine = mine.map((m) => ({ ...m, to: m.to.filter((l) => l !== own.line) }));
    stay.add(i);
    clashed.add(theirs.at);
    kept.push({ user: flat(theirs.line === undefined ? [] : [theirs.line]), ai: flat([own.line]) });
  });
  const added = new Set(mine.flatMap((m) => m.to));
  for (const m of mine) for (let i = m.start; i < m.end; i++) {
    const line = base[i]!, u = line.trim() && added.has(line) && users.find((c) => c.start <= i && i < c.end);
    if (!u) continue;
    stay.add(i);
    // Unless both moved it to the same place, the AI's move didn't land.
    const landsAt = (c: Change) => c.to.includes(line) && mine.some((a) => a.start === c.start && a.end === c.end && a.to.includes(line));
    if (!users.some(landsAt)) { clashed.add(u); kept.push({ user: flat(u.to), ai: flat([line]) }); }
  }
  /** The lines a change of the AI takes out that the user left alone. */
  const alone = (m: Change): Change[] => Array.from({ length: m.end - m.start }, (_, k) => m.start + k).filter((i) => !users.some((u) => u.start <= i && i < u.end)).map((i) => ({ start: i, end: i + 1, to: [] }));
  for (const m of stay.size ? without(mine, stay, base) : mine) {
    // Both added the same lines at one place, or the AI's are already in.
    if (users.some((u) => u.start === m.start && u.end === m.end && same(u.to, m.to))) continue;
    const hit = users.filter((u) => m.start < u.end && u.start < m.end);
    const [u] = hit;
    hit.forEach((c) => clashed.add(c));
    if (!u) landed.push(m);
    // Both made the same change, the AI on more lines: those go too.
    else if (same(hit.flatMap((c) => c.to), m.to)) landed.push(...alone(m));
    else if (!rows && hit.length === 1 && u.start === m.start && u.end === m.end && m.end === m.start + 1 && u.to.length === 1 && m.to.length === 1 && [base[m.start]!, u.to[0]!, m.to[0]!].every(isTable)) {
      const sub = weave(base[m.start]!.split("\n"), u.to[0]!.split("\n"), m.to[0]!.split("\n"), true);
      u.to = [sub.out.join("\n")];
      kept.push(...sub.kept);
      user.push(...sub.user);
    } else {
      dropped.push(m);
      // Every AI change that hits the same user change joins one entry, so the user's lines show once.
      const k = keptBy.get(u);
      // Lines of it that the user left alone stay too, so they are shown with the user's.
      const stood = flat(alone(m).map(({ start }) => base[start]!));
      if (!m.to.length) landed.push(...alone(m));
      if (k) { k.ai.push(...flat(m.to)); if (m.to.length) k.user.push(...stood); }
      else { const entry = { user: [...flat(hit.flatMap((c) => c.to)), ...(m.to.length ? stood : [])], ai: flat(m.to) }; keptBy.set(u, entry); kept.push(entry); }
    }
  }
  // A line the AI moved to a place that gave way stays where it was.
  const homeless = new Set(dropped.flatMap((m) => m.to).filter((line) => line.trim() && !landed.some((m) => m.to.includes(line))));
  // Also one it rewrote on the way: it stays as it was, shown with what didn't land.
  base.forEach((line, i) => {
    const b = became(mine, i);
    if (!b?.moved || !dropped.some((m) => m.to.includes(b.line!)) || became(users, i)) return;
    homeless.add(line);
    kept.find((k) => k.ai.includes(b.line!))?.user.push(...flat([line]));
  });
  const home = new Set(landed.flatMap((m) => Array.from({ length: m.end - m.start }, (_, k) => m.start + k)).filter((i) => homeless.has(base[i]!)));
  if (home.size) landed = without(landed, home, base);
  // One it moved elsewhere leaves its old place, also when the rest of the change there gave way.
  const twice = landed.flatMap((m) => m.to);
  for (const m of dropped) landed.push(...alone(m).filter(({ start }) => base[start]!.trim() && twice.includes(base[start]!)));
  // One it moved and rewrote doesn't land beside itself when its old place gave way.
  base.forEach((line, i) => {
    const b = became(mine, i), takes = (c: Change) => c.start <= i && i < c.end && !c.to.includes(line);
    const into = b?.moved && landed.find((c) => c.to.includes(b.line!));
    if (!into || users.some(takes) || landed.some(takes)) return;
    into.to = into.to.filter((l) => l !== b!.line);
    kept.push({ user: flat([line]), ai: flat([b!.line!]) });
  });
  // A line both added stands once, where the AI put it.
  for (const u of users) {
    if (clashed.has(u)) continue;
    u.to = u.to.filter((line) => { const i = line.trim() ? twice.indexOf(line) : -1; if (i >= 0) twice.splice(i, 1); return i < 0; });
    for (const part of diff(flat(base.slice(u.start, u.end)), flat(u.to))) if (!part.same) user.push({ removed: part.olds, added: part.news });
  }
  const out: string[] = [];
  let at = 0;
  for (const c of [...users, ...landed].sort((a, b) => a.start - b.start || a.end - b.end)) {
    out.push(...base.slice(at, c.start), ...c.to);
    at = c.end;
  }
  out.push(...base.slice(at));
  if (!rows) return { out, kept, user };
  const table = squared(aligned(out, base, now, ai)), names = (row = "") => row.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim()), heads = names(table[0]);
  // The AI's header, once all its columns are in, landed: the reply doesn't name it.
  const joins = names(ai[0]).every((c) => heads.includes(c)), named = (k: Kept) => !joins || !k.ai.includes(ai[0]!);
  return { out: table, kept: kept.filter((k) => named(k) || k.ai.some((l) => l !== ai[0])).map((k) => (named(k) ? k : { ...k, ai: k.ai.filter((l) => l !== ai[0]) })), user };
}

// A row only one side wrote moves each cell under its header in the merged table; a column of that side's the header lacks joins it.
function aligned(rows: string[], base: string[], now: string[], ai: string[]): string[] {
  const split = (row = "") => row.split(/(?<!\\)\|/).slice(1, -1), top = split(rows[0]), was = split(base[0]).length, out = [...rows];
  for (const [side, other] of [[now, new Set(ai)], [ai, new Set(now)]] as const) {
    const theirs = split(side[0]), own = new Set(side);
    if (top.map((c) => c.trim()).join("|") === theirs.map((c) => c.trim()).join("|")) continue;
    let to: number[] | undefined;
    out.forEach((row, i) => {
      if (i < 2 || !own.has(row) || other.has(row)) return;
      // By the same header, else in its old place, else in a new column.
      to ??= theirs.reduce<number[]>((taken, c, j) => {
        const k = top.findIndex((t, k) => t.trim() === c.trim() && !taken.includes(k));
        return [...taken, k >= 0 ? k : j < was && !taken.includes(j) ? j : top.push(c) - 1];
      }, []);
      const cells: string[] = [];
      split(row).forEach((c, j) => { cells[to![j] ?? j] = c; });
      out[i] = `|${Array.from(cells, (c) => c ?? "  ").join("|")}|`;
    });
  }
  out[0] = `|${top.join("|")}|`;
  return out;
}

// Which table of `side` each table of `base` became, by the rows they share, else by the same top row: the most alike first.
function tableVersions(base: string[], side: string[]): Map<number, number> {
  const tables = (list: string[]) => list.flatMap((b, at) => (isTable(b) ? [{ at, text: b, head: b.split("\n", 1)[0], rows: new Set(b.split("\n").slice(2)) }] : []));
  const news = tables(side), pairs = tables(base).flatMap((b) => news.map((n) => ({ b: b.at, n: n.at, like: b.text === n.text ? Infinity : [...b.rows].filter((r) => n.rows.has(r)).length || (b.head === n.head ? 0.5 : 0) }))).filter((p) => p.like);
  const out = new Map<number, number>(), used = new Set<number>();
  for (const { b, n } of pairs.sort((x, y) => y.like - x.like)) if (!out.has(b) && !used.has(n)) { out.set(b, n); used.add(n); }
  return out;
}

// Rows from both sides may differ in columns, and a cell past the header's would be dropped, so the header grows to the widest and every row fills to it.
function squared(rows: string[]): string[] {
  const split = (row: string) => row.split(/(?<!\\)\|/).slice(1, -1);
  const [head = "", , ...body] = rows, top = split(head), width = Math.max(top.length, ...body.map((r) => split(r).length));
  const row = (cells: string[], fill: string) => `|${[...cells, ...Array<string>(width - cells.length).fill(fill)].join("|")}|`;
  return [row(top, "  "), row(Array<string>(width).fill(" - "), ""), ...body.map((r) => row(split(r), "  "))];
}

type Merged = { markdown: string; user: Report[]; kept: Kept[] };
// A numbered line's place in its list: its number, whether it opens the list, the number the list opens with, and the list's lines with its own spot among them.
type Place = { shown: number; opens: boolean; first: number; items: string[]; spot: number };
const NUMBER = /^([\s>]*)\d+(?=[.)])/;
const bareOf = (line: string) => line.replace(NUMBER, (_, before: string) => `${before}1`);
/** The numbered lines as they stand and without their numbers, the place each had, and the numbered text outside lists, as in code. */
function listsIn(lines: readonly string[]) {
  const places = new Map<string, Place[]>(), raw = new Map<string, string>(), lists: { first: number; items: string[] }[] = [], at = new Set<number>();
  for (const { line, indent, shown, opens } of numberedLines(lines)) {
    const text = bareOf(lines[line]!);
    at.add(line);
    if (opens) lists[indent] = { first: shown, items: [] };
    const { first, items } = lists[indent]!;
    if (!raw.has(text)) { raw.set(text, lines[line]!); places.set(text, []); }
    places.get(text)!.push({ shown, opens, first, items, spot: items.push(text) - 1 });
  }
  return { places, raw, at, outside: lines.filter((l, i) => !at.has(i) && NUMBER.test(l)).map(bareOf) };
}

/** The merged note, what the user changed since the read, and what the AI wrote that gave way. List lines merge by their text and get their numbers after. */
export function merge(base: readonly string[], now: readonly string[], ai: readonly string[], tables: readonly Line[][]): Merged {
  const [was, user, mine] = [listsIn(base), listsIn(now), listsIn(ai)];
  if (![was, user, mine].some((s) => s.at.size)) return mergeLines(base, now, ai, tables);
  // A line that is a list's on one side and code on another is the same line, so it keeps its number.
  const outside = new Set([was, user, mine].flatMap((s) => s.outside));
  const bare = (lines: readonly string[], { at }: { at: Set<number> }) => lines.map((l, i) => { const text = at.has(i) ? bareOf(l) : l; return outside.has(text) ? l : text; });
  const [from, theirs, own] = [bare(base, was), bare(now, user), bare(ai, mine)];
  const merged = mergeLines(from, theirs, own, tables);
  const out = merged.markdown.split("\n"), stands = new Set(out.map(bareOf)), times = new Map<string, number>(), counts: number[] = [], listed = new Set<number>();
  // The line of the read that each line a side rewrote was.
  let rewrote: Map<string, string> | undefined;
  const before = (text: string) => (rewrote ??= new Map([theirs, own].flatMap((side) => changes(from, side)).flatMap((c) => (c.end - c.start === 1 && c.to.length === 1 ? [[bareOf(c.to[0]!), bareOf(from[c.start]!)] as const] : [])))).get(text);
  for (const { line, opens, indent } of numberedLines(out)) {
    const text = bareOf(out[line]!), nth = times.get(text) ?? 0;
    const place = ({ places }: { places: Map<string, Place[]> }) => { const all = places.get(text) ?? places.get(before(text) ?? ""); return all?.[nth] ?? all?.at(-1); };
    times.set(text, nth + 1);
    listed.add(line);
    if (opens) {
      const [b, u, a] = [place(was), place(user), place(mine)], stood = u ?? a;
      // A list opens with the number the AI gave it. A line that only kept its old number counts as in the note now: from its place there, or from the list's first number once all above it left.
      if (a?.opens && a.shown !== b?.shown) counts[indent] = a.shown;
      else counts[indent] = !stood ? 1 : stood.items.some((l, i) => i < stood.spot && stands.has(l)) ? stood.shown : stood.first;
    } else counts[indent]!++;
    out[line] = out[line]!.replace(NUMBER, (_, before: string) => before + counts[indent]);
  }
  const back = (lines: string[], ...sides: { raw: Map<string, string> }[]) => lines.map((l) => (outside.has(l) ? l : sides.map((s) => s.raw.get(l)).find((r) => r !== undefined) ?? l));
  return {
    // A list line that landed in code has its own number again.
    markdown: out.map((l, i) => (listed.has(i) ? l : back([l], user, mine, was)[0]!)).join("\n"),
    user: merged.user.map((r) => ({ removed: back(r.removed, was), added: back(r.added, user) })),
    kept: merged.kept.map((k) => ({ user: back(k.user, user), ai: back(k.ai, mine, was) })),
  };
}

function mergeLines(base: readonly string[], now: readonly string[], ai: readonly string[], tables: readonly Line[][]): Merged {
  const [was, users, mine] = [blocks(base, tables), blocks(now, tables), blocks(ai, tables)];
  const user: Report[] = [], kept: Kept[] = [], toUser = tableVersions(was, users), toAi = tableVersions(was, mine), fromAi = new Map([...toAi].map(([i, a]) => [a, i]));
  const rowsOf = (block?: string) => block?.split("\n").slice(2) ?? [], times = (list: string[], row: string) => list.filter((r) => r === row).length;
  const joined = (i: number, u: number, a: number) => weave(was[i]!.split("\n"), users[u]!.split("\n"), mine[a]!.split("\n"), true);
  // Rows the AI took from one table to another.
  let moves: { to: number; row: string }[] = [], settled = false;
  // A row put back changes how the others join, so they are looked at again.
  while (!settled) { settled = true; moves = []; for (const [i, table] of was.entries()) {
    if (!isTable(table)) continue;
    const u = toUser.get(i), a = toAi.get(i), rows = rowsOf(table), theirs = rowsOf(users[u ?? -1]);
    for (const row of new Set(rows)) {
      if (rowsOf(mine[a ?? -1]).includes(row)) continue;
      const to = mine.findIndex((b, k) => k !== a && isTable(b) && times(rowsOf(b), row) > times(rowsOf(was[fromAi.get(k) ?? -1]), row));
      if (to < 0) continue;
      const there = fromAi.get(to), left = theirs.includes(row) && (a === undefined ? users[u!] === table : !joined(i, u!, a).out.includes(row));
      if (left && (there === undefined || toUser.has(there))) { moves.push({ to, row }); continue; }
      settled = false;
      // The user changed, moved or removed the row, or removed the table it went to: it stays as the user has it.
      const lines = mine[to]!.split("\n");
      lines.splice(lines.lastIndexOf(row), 1);
      mine[to] = lines.join("\n");
      if (a !== undefined) {
        const own = mine[a]!.split("\n"), above = rows.slice(0, rows.indexOf(row)).findLast((r) => own.indexOf(r) > 1);
        own.splice(above === undefined ? 2 : own.indexOf(above) + 1, 0, row);
        mine[a] = own.join("\n");
      }
      const at = rows.indexOf(row);
      if (there === undefined || !rowsOf(users[toUser.get(there) ?? -1]).includes(row)) kept.push({ user: changes(rows, theirs).find((c) => c.start <= at && at < c.end)?.to ?? [row], ai: [row] });
    }
  } }
  // A table both still have merges by rows first, wherever either side moved it.
  for (const [i, u] of toUser) {
    const a = toAi.get(i);
    if (a === undefined) continue;
    const table = joined(i, u, a);
    // A row that came from another table lands also when its place here gave way.
    for (const { to, row } of moves) if (to === a && !table.out.includes(row)) { table.out.push(row); for (const k of table.kept) k.ai = k.ai.filter((l) => l !== row); }
    was[i] = users[u] = mine[a] = table.out.join("\n");
    user.push(...table.user);
    kept.push(...table.kept);
  }
  const note = weave(was, users, mine);
  return { markdown: note.out.join("\n"), user: [...user, ...note.user], kept: [...kept, ...note.kept] };
}

// Characters past which two texts compare word by word.
const BY_WORD = 1_000;
/** Equal stretches between two strings: old offset, new offset, length. */
export type Same = { a: number; b: number; length: number };
export function sameRuns(a: string, b: string): Same[] {
  const x = [...a], y = [...b], most = Math.min(x.length, y.length);
  let head = 0, tail = 0;
  while (head < most && x[head] === y[head]) head++;
  while (tail < most - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const size = (chars: string[]) => chars.join("").length, start = size(x.slice(0, head)), end = size(x.slice(x.length - tail));
  // Both sides split the same way, so a long rewrite compares words instead of every pair of letters.
  const long = Math.max(x.length, y.length) - head - tail > BY_WORD;
  const pieces = (whole: string) => { const text = whole.slice(start, whole.length - end); return long ? text.match(/\S+\s*|\s+/g) ?? [] : [...text]; };
  const out: Same[] = start ? [{ a: 0, b: 0, length: start }] : [];
  let i = start, j = start;
  for (const part of diff(pieces(a), pieces(b))) {
    if (part.same) {
      const length = size(part.olds);
      out.push({ a: i, b: j, length });
      i += length;
      j += length;
    } else {
      i += size(part.olds);
      j += size(part.news);
    }
  }
  if (end) out.push({ a: i, b: j, length: end });
  return out;
}

// Where an old position lands in the new text, when the characters around it stayed. Line ends count as kept when both lines end in the same stretch.
export function carry(runs: readonly Same[], at: number, oldLength: number, newLength: number): number | null {
  for (const r of runs) {
    if (r.a < at && at < r.a + r.length) return r.b + at - r.a;
    if (at === 0 && r.a === 0 && r.b === 0) return 0;
    if (at === oldLength && r.a + r.length === oldLength && r.b + r.length === newLength) return newLength;
  }
  if (oldLength === 0 && newLength === 0) return 0;
  return null;
}

// Where an old range lands, when every character of it stayed in one stretch.
export function carryRange(runs: readonly Same[], start: number, end: number): number | null {
  for (const r of runs) if (r.a <= start && end <= r.a + r.length) return r.b + start - r.a;
  return null;
}
