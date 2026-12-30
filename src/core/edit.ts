import { z } from "zod";
import type { ViewSize } from "../apple/codec/attachmentViewSize";
import { codeScanner } from "../apple/codec/parseNoteMarkdown";
import { labelOf } from "../apple/codec/uti";

// Changes as file editing tools take them: old text from read becomes new text.
const EditSchema = z.object({
  old: z.string().optional(),
  new: z.string(),
  // A flag written as text counts, as some apps send it so.
  all: z.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean().optional()),
});
export type Edit = z.infer<typeof EditSchema>;
// One edit or a list: models send both.
export const EditsSchema = z.preprocess((v) => (Array.isArray(v) ? v : v && typeof v === "object" ? [v] : v), z.array(EditSchema));

export class EditRefused extends Error {}
/** A safety check failed on a write the agent sent correctly: a service fault, nothing changed. */
export class Fault extends Error {}

// Markdown line shapes: a table row, a table's separator row, a list item.
export const ROW = /^\s*\|/;
export const SEPARATOR = /^\s*\|\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
export const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s/;

// Embed markdown as read writes it and a write parses it: files, cards, Apple-only markers and drawings.
// The size word may come quoted or bare: ![Photo](url "small") or ![Photo](url small). "photo" before it takes a page's photo.
const SIZE = `(?:\\s+"?(photo|(?:photo\\s+)?(?:small|medium|large))"?)?`;
// A web address may hold brackets in pairs, as Wikipedia's do.
const WEB_ADDRESS = `https?:\\/\\/(?:[^\\s()"]|\\([^\\s()"]*\\))+`;
// A file's name, which may hold a pair of square brackets.
const LABEL = "(?:\\[[^\\[\\]\\n]*\\]|[^\\]\\n])*";
export const FILE_EMBED = `!\\[(${LABEL})\\]\\(attachment:([A-Za-z0-9-]+)${SIZE}\\)`;
export const CARD_EMBED = `!\\[(${LABEL})\\]\\((${WEB_ADDRESS})${SIZE}\\)`;
export const MARKER_EMBED = `<apple-embed\\b[^>]*>[^<]*<\\/apple-embed>`;
export const DRAWING_EMBED = `!\\[[^\\]\\n]*\\]\\(drawing:(?<drawing>[0-9a-f]+)\\)`;
export const DRAWING_LINE = new RegExp(`^${DRAWING_EMBED}$`);
/** A drawing as one line of the note, with the agent's svg in hex. */
export const drawingLine = (svg: string) => `![Drawing](drawing:${Buffer.from(svg).toString("hex")})`;
// A name on one line without brackets, which would end it early.
export const label = (name: string) => name.replace(/[\[\]]/g, "").replace(/\s+/g, " ").trim();
export const fileDisplay = (name: string, id: string, size?: ViewSize) => `![${label(name)}](attachment:${id}${size ? ` "${size}"` : ""})`;
export const cardDisplay = (title: string, url: string, size: ViewSize) => `![${label(title)}](${url} "${size}")`;
// Every card on its own line as read shows it: title, address, optional size.
export const CARD_LINES = /(?<=^|\n)!\[(.*)\]\((\S+?)( "[a-z]+")?\)(?=\n|$)/g;
export const withSize = (display: string, size: ViewSize) => display.replace(/(?: "(?:small|medium|large)")?\)$/, ` "${size}")`);
/** An embed only Apple Notes can show: its type and id are in the marker, so a write puts it back. */
export const formatEmbedMarker = (typeUti?: string, attachmentIdentifier?: string) =>
  `<apple-embed type="${typeUti ?? "unknown"}"${attachmentIdentifier === undefined ? "" : ` id="${attachmentIdentifier}"`}>${labelOf(typeUti)}</apple-embed>`;
export const markerType = (marker: string) => /\btype="([^"]*)"/.exec(marker)?.[1] ?? "unknown";
/** The id an svg carries: the drawing it was read from. */
export const svgId = (svg: string) => /^\s*<svg\b[^>]*?\sid\s*=\s*["']([^"']+)["']/i.exec(svg)?.[1];
const unfenced = (text: string, fn: (line: string) => string) => {
  const scan = codeScanner();
  return text.split("\n").map((line) => (scan(line) ? line : fn(line))).join("\n");
};
const svgOf = (line: string) => { const hex = DRAWING_LINE.exec(line)?.groups?.drawing; return hex && Buffer.from(hex, "hex").toString(); };
/** The note's lines as the agent reads them, each drawing as a file. */
export const toMarkdown = (note: string) => unfenced(note, (line) => { const svg = svgOf(line); return svg ? fileDisplay("Drawing", svgId(svg) ?? "") : line; });
/** The note's drawings as svg. */
export const drawingsOf = (note: string) => { const out: string[] = []; unfenced(note, (line) => { const svg = svgOf(line); if (svg) out.push(svg); return line; }); return out; };
/** The note with each drawing line as its svg, from the first of `copies` that has it. */
export function withDrawings(note: string, copies: string[]): string {
  const svgs = new Map(copies.toReversed().flatMap(drawingsOf).map((svg) => [svgId(svg), svg]));
  return unfenced(note, (line) => { const svg = svgs.get(DRAWN_FILE.exec(line)?.[1]); return svg ? drawingLine(svg) : line; });
}
/** Text with each of `note`'s drawings as its svg, whether written as the note's line or as a file. */
export function withSvgs(text: string, note: string): string {
  const svgs = new Map(drawingsOf(note).map((svg) => [svgId(svg), svg]));
  return unfenced(text, (line) => svgOf(line) ?? svgs.get(DRAWN_FILE.exec(line)?.[1]) ?? line);
}
/** Drawings that changed both here and in the edit since the edit's text was read: that text with each as it is now, and what the edit was made on, by id. */
export function drawingsMet(base: string, now: string, ai: string): { base: string; bases: Map<string, string> } {
  const [here, sent] = [now, ai].map((text) => new Map(drawingsOf(text).map((svg) => [svgId(svg)!, svg]))), bases = new Map<string, string>();
  for (const svg of drawingsOf(base)) { const id = svgId(svg)!, is = here!.get(id), wants = sent!.get(id); if (is && wants && is !== svg && wants !== svg) bases.set(id, svg); }
  return { base: unfenced(base, (line) => { const id = svgId(svgOf(line) ?? ""); return id && bases.has(id) ? drawingLine(here!.get(id)!) : line; }), bases };
}
// An element with nothing inside, and the attribute that gives each kind its shape.
const EMPTY = /<([a-z]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))+)\s*(?:\/>|>\s*<\/\1>)/gi, ATTRIBUTE = /\s+([\w:-]+)\s*=\s*("[^"]*"|'[^']*')/g;
const SHAPED: Record<string, string> = { path: "d", polyline: "points", polygon: "points", circle: "r", ellipse: "rx", rect: "width", line: "x2", image: "width", g: "", text: "" };
/** Text with each drawn element that is named by its id, without its shape, written out: <path id="1a2b3c4d" transform="…"/> is that path, moved. An agent can so change one without repeating its path. `pen` also writes the pen its group gives it, for one placed outside that group. */
export function withElements(text: string, note: string, pen = false): string {
  if (!text.includes("<")) return text;
  let held = "";
  const pens = new Map<string, string>(), lines = drawingsOf(note).flatMap((svg) => svg.split("\n").slice(1));
  for (const l of lines) { if (l.startsWith("<g fill")) held = l.slice(2, -1); else if (l === "</g>") held = ""; else pens.set(l, held); }
  return text.replace(EMPTY, (stub, tag: string, given: string) => {
    const said = new Map([...given.matchAll(ATTRIBUTE)].map((m) => [m[1]!, m[2]!])), id = said.get("id")?.slice(1, -1), shape = SHAPED[tag];
    const line = id === undefined || shape === undefined || said.has(shape) ? undefined : lines.find((l) => l.startsWith(`<${tag} `) && l.slice(0, l.indexOf(">")).includes(` id="${id}"`));
    if (!line) return stub;
    const open = line.slice(0, line.indexOf(">")).replace(/\/$/, ""), rest = line.slice(open.length);
    said.delete("id");
    const kept = open.replace(ATTRIBUTE, (all, name: string, was: string) => {
      const now = said.get(name);
      said.delete(name);
      // A move comes on top of a turn the element already has.
      return now === undefined ? all : name === "transform" ? ` transform="${now.slice(1, -1)} ${was.slice(1, -1)}"` : ` ${name}=${now}`;
    });
    return (pen ? kept.replace(`<${tag}`, `<${tag}${pens.get(line) ?? ""}`) : kept) + [...said].map(([name, value]) => ` ${name}=${value}`).join("") + rest;
  });
}
const DRAWN_FILE = new RegExp(`^\\s*!\\[${LABEL}\\]\\(attachment:([A-Za-z0-9-]+)\\)\\s*$`);
const SVG_END = /<\/svg>/gi;
/**
 * The agent's markdown as the note's lines: each <svg> on its own lines outside code becomes one drawing line. Svg code
 * already in `note`, such as a logo's, stays code. A carriage return breaks the line, except in a line `note` holds as is.
 */
export function fromMarkdown(markdown: string, note = ""): string {
  const own = new Set(note.split("\n"));
  markdown = markdown.split("\n").map((line, i, all) => (own.has(line) ? line : (i < all.length - 1 ? line.replace(/\r$/, "") : line).replace(/\r/g, "\n"))).join("\n");
  if (!/<svg\b/i.test(markdown)) return markdown;
  const scan = codeScanner();
  let out = "", done = 0, shut: RegExpExecArray | null | undefined;
  for (let at = 0; at < markdown.length; ) {
    const stop = markdown.indexOf("\n", at) + 1 || markdown.length, line = markdown.slice(at, stop);
    const open = scan(line.replace(/\n$/, "")) ? null : /^[ \t]*<svg\b/i.exec(line);
    if (open) {
      const from = at + open[0].length - 4;
      // One search per closing tag keeps the scan linear however many svgs stay open.
      if (shut === undefined || (shut && shut.index < from)) { SVG_END.lastIndex = from; shut = SVG_END.exec(markdown); }
      if (!shut) break;
      const to = shut.index + 6, rest = markdown.indexOf("\n", to) + 1 || markdown.length;
      // Only whitespace may follow the closing tag on its line.
      if (!markdown.slice(to, rest).trim() && !note.includes(markdown.slice(from, to))) {
        out += markdown.slice(done, at) + drawingLine(markdown.slice(from, to));
        done = to; at = rest;
        continue;
      }
    }
    at = stop;
  }
  return out + markdown.slice(done);
}

const CODE_SPAN = /(`[^`]*`)/;
// Applies fn to the text outside inline code spans; code stays as written.
const outsideCode = (s: string, fn: (text: string) => string) => s.split(CODE_SPAN).map((seg, n) => (n % 2 ? seg : fn(seg))).join("");

// Old text matches ignoring escapes, drawn elements' ids, spacing, the number of empty lines, a file's or card's name and size, a note link's id and the italic mark; exact matches win.
const SHORT_ID = / id="[0-9a-f]{8}"/y;
const EMBED_AT = new RegExp(`(?:!\\[${LABEL}\\]|\\[${LABEL}\\](?=\\(attachment:))\\(((?:[^\\s()]|\\([^\\s()]*\\))+)(?:\\s+"[^"\\n]*")?\\)`, "y");
const LINK_ID = /\\?\|\s*note:[\w-]+\s*(?=\]\])/y;
// A character a backslash keeps as text.
const ESCAPABLE = /[\\`*_{}\[\]()#+\-.!~|<>=&@:]/;
// Any space the reader sees as one.
const SPACE = /[ \t\u00a0\u2000-\u200a\u202f]/;
function normalized(s: string): { text: string; map: number[] } {
  let text = ""; const map: number[] = [];
  const push = (ch: string, at: number) => { text += ch; map.push(at); };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    EMBED_AT.lastIndex = i;
    const embed = ch === "!" || ch === "[" ? EMBED_AT.exec(s) : null;
    if (embed) {
      const at = i + embed[0].indexOf("](") + 2;
      push("[", i); push("]", at - 2); push("(", at - 1);
      for (let k = 0; k < embed[1]!.length; k++) push(embed[1]![k]!, at + k);
      push(")", i + embed[0].length - 1);
      i += embed[0].length - 1;
      continue;
    }
    // The id the service gave a drawn element, missing from the agent's own copy.
    SHORT_ID.lastIndex = i;
    if (ch === " " && SHORT_ID.test(s)) { i = SHORT_ID.lastIndex - 1; continue; }
    LINK_ID.lastIndex = i;
    if ((ch === "|" || ch === "\\") && LINK_ID.test(s)) { i = LINK_ID.lastIndex - 1; continue; }
    if (ch === "\\" && i + 1 < s.length && ESCAPABLE.test(s[i + 1]!)) continue;
    // Shapes of a drawing match on one line or several.
    const next = ch === "\n" || SPACE.test(ch) ? s.slice(i).search(/\S/) : 0;
    if (next && text[text.length - 1] === ">" && (next < 0 || s[i + next] === "<")) { i = next < 0 ? s.length : i + next - 1; continue; }
    if (SPACE.test(ch)) {
      let j = i; while (j + 1 < s.length && SPACE.test(s[j + 1]!)) j++;
      const next = s[j + 1], prev = text[text.length - 1];
      if (next === undefined || next === "\n" || next === "|" || prev === "|" || prev === "\n" || prev === undefined) { i = j; continue; }
      push(" ", i); i = j; continue;
    }
    if (ch === "-" && text[text.length - 1] === "-") {
      const lineStart = s.lastIndexOf("\n", i) + 1;
      const lineEnd = s.indexOf("\n", i);
      const line = s.slice(lineStart, lineEnd === -1 ? s.length : lineEnd);
      if (SEPARATOR.test(line)) continue;
    }
    if (ch === "\n" && text[text.length - 1] === "\n") continue;
    push(ch === "_" ? "*" : ch, i);
  }
  map.push(s.length);
  return { text, map };
}

// A file by its address, as an AI writes it, and the link it stays when its download fails.
const BY_ADDRESS = new RegExp(`!\\[(${LABEL})\\]\\((${WEB_ADDRESS})(?:\\s+"[^"\\n]*")?\\)`, "g");
const asLinks = (s: string) => s.replace(BY_ADDRESS, (_, name: string, url: string) => (name.trim() ? `[${name.trim()}](${url})` : url));

// Files and links by address in a line, and an address standing bare.
const ADDRESSED = new RegExp(`(!?)\\[([^\\]\\n]*)\\]\\((${WEB_ADDRESS})[^)\\n]*\\)|${WEB_ADDRESS}`, "g");
type Spot = { line: number; at: number; text: string; file: boolean; name?: string; url: string; rest: string };
const spotsOf = (note: string): Spot[] => note.split("\n").flatMap((l, line) => [...l.matchAll(ADDRESSED)].map((m) => ({ line, at: m.index, text: m[0], file: m[1] === "!", name: m[2], url: m[3] ?? m[0], rest: l.slice(0, m.index) + l.slice(m.index + m[0].length) })));
/** A new address in place of one that never downloaded is a file again, also when the AI wrote it as the link the note showed. */
export function filesAgain(before: string, after: string, missed: ReadonlySet<string>): string {
  const was = spotsOf(before), is = spotsOf(after), had = new Set(was.map((s) => s.url)), has = new Set(is.map((s) => s.url));
  const gone = was.filter((s) => !s.file && missed.has(s.url) && !has.has(s.url)), lines = after.split("\n"), inPlace = before.split("\n").length === lines.length;
  // From the last in each line, so earlier places keep their position.
  if (gone.length) for (const s of is.toReversed()) {
    if (s.file || had.has(s.url) || !gone.some((g) => (g.name && g.name === s.name) || (inPlace && g.line === s.line && g.rest === s.rest))) continue;
    lines[s.line] = `${lines[s.line]!.slice(0, s.at)}![${s.name ?? ""}](${s.url})${lines[s.line]!.slice(s.at + s.text.length)}`;
  }
  return lines.join("\n");
}

type Range = { start: number; end: number };
// Empty lines closing the old text also match past the note's last line, so an end may lie beyond the note.
function ranges(note: string, needle: string): Range[] {
  const out: Range[] = [];
  const haystack = needle.trim() ? note + /\n*$/.exec(needle)![0] : note;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + needle.length)) out.push({ start: i, end: i + needle.length });
  if (out.length || !needle.trim()) return out;
  const h = normalized(haystack), n = normalized(needle).text, opens = n.startsWith("\n"), closes = n.endsWith("\n");
  const before = /^\n*/.exec(needle)![0].length, after = /\n*$/.exec(needle)![0].length;
  for (let i = h.text.indexOf(n); i !== -1; i = h.text.indexOf(n, i + n.length)) {
    let start = h.map[opens ? i + 1 : i]!, end = h.map[i + n.length - (closes ? 2 : 1)]! + 1;
    // Takes as many empty lines around it as the old text has.
    for (let k = 0; k < before && haystack[start - 1] === "\n"; k++) start--;
    for (let k = 0; k < after && haystack[end] === "\n"; k++) end++;
    out.push({ start, end });
  }
  const linked = out.length ? needle : asLinks(needle);
  if (linked !== needle) return ranges(note, linked);
  // Two cards of one page are told apart by name.
  const names = (text: string) => [...text.matchAll(/\[([^\]\n]*)\]\(/g)].map((m) => m[1]).join("\n");
  const named = out.length > 1 ? out.filter((r) => names(haystack.slice(r.start, r.end)) === names(needle)) : [];
  return named.length ? named : out;
}

// The first line of the old text that differs and the note's line in its place, so a retry needs no read.
function mismatch(note: string, old: string): { sent: string; reads?: string } {
  const lines = old.replace(/^\n+/, "").split("\n");
  let at: Range | undefined;
  for (let k = 0; k < lines.length; k++) {
    const hit = ranges(note, lines.slice(0, k + 1).join("\n"))[0];
    // Old text that ends a line early: its last words, and the whole line they stand in.
    if (!hit && at && !lines[k]!.trim()) return { sent: `${lines[k - 1]}\n`, reads: note.slice(note.lastIndexOf("\n", at.end - 1) + 1).split("\n", 1)[0] };
    if (!hit) return { sent: lines[k]!, reads: at ? note.slice(at.end).split("\n").slice(1).find((l) => l.trim()) : nearest(note, lines[k]!) };
    at = hit;
  }
  return { sent: old };
}

// The note's line most like this one.
function nearest(note: string, sent: string): string | undefined {
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const want = words(sent);
  let best: string | undefined, most = 0;
  for (const line of note.split("\n")) {
    const shared = [...words(line)].filter((w) => want.has(w)).length;
    if (shared > most) [best, most] = [line, shared];
  }
  return best;
}

// Whether a backslash before `at` escapes the character there.
const escaped = (s: string, at: number): boolean => { let k = at; while (s[k - 1] === "\\") k--; return (at - k) % 2 === 1 && ESCAPABLE.test(s[at] ?? ""); };

/** An edit that fits nowhere or in several places, and why. */
export type Unfit = { edit: Edit; why: EditRefused };
const ONE_EMBED = new RegExp(`^\\s*!\\[${LABEL}\\]\\([^\\n]*\\)\\s*$`);
// Whether a line's text before or after a match holds words: a list, heading or style mark holds none.
const worded = (part: string) => /[^\s>*_~`]/.test(part.replace(/^[\s>]*(?:#{1,6}\s|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s)?)/, ""));
// Whether the new text keeps the first (0) or last (-1) word of the old where it stood.
const keepsEdge = (old: string, to: string, edge: 0 | -1) => {
  const a = old.split("\n"), b = to.split("\n"), word = (l: string) => (l.match(/[\p{L}\p{N}]+/gu) ?? [l.trim()]).at(edge);
  return a.at(edge) === b.at(edge) || (a.length === 1 && b.length === 1 && word(old) === word(to));
};
// Applies edits in order, each to the text the ones before it left, and returns those that don't fit. Without old text,
// the new text goes after the last line, before the closing line breaks. `cut` counts the line parts left beside a word an edit took away.
export function applyEdits(markdown: string, edits: Edit[]): { text: string; unfit: Unfit[]; cut: number } {
  let out = markdown, cut = 0;
  const unfit: Unfit[] = [];
  for (const e of edits) {
    if (!e.old) { out = out.replace(/\n*$/, (tail) => `\n${e.new.replace(/^\n/, "")}${tail}`); continue; }
    const hits = ranges(out, e.old);
    if (!hits.length) { const { sent, reads } = mismatch(out, e.old); unfit.push({ edit: e, why: new EditRefused(`Not found: ${JSON.stringify(sent.slice(0, 300))}.${reads === undefined ? "" : ` The note's line there reads: ${JSON.stringify(reads.slice(0, 300))}.`} Copy it from the note as read.`) }); continue; }
    if (hits.length > 1 && !e.all) { unfit.push({ edit: e, why: new EditRefused(`${JSON.stringify(e.old.slice(0, 80))} occurs ${hits.length} times. Include more of its line, or set all.`) }); continue; }
    const embed = ONE_EMBED.test(e.new), first = keepsEdge(e.old, e.new, 0), last = keepsEdge(e.old, e.new, -1);
    for (let { start, end } of hits.reverse()) {
      // A file or card in place of a link's address stands for the whole link when the link is alone on its line.
      const line = out.lastIndexOf("\n", start - 1) + 1, opening = /!?\[[^\]\n]*\]\($/.exec(out.slice(line, start)), closing = /^\)(?=[ \t]*(?:\n|$))/.exec(out.slice(end));
      if (embed && opening && closing && !worded(out.slice(line, line + opening.index))) { start = line + opening.index; end++; }
      if (!first && worded(out.slice(out.lastIndexOf("\n", start - 1) + 1, start))) cut++;
      if (!last && !e.old.endsWith("\n") && worded(out.slice(end).split("\n", 1)[0]!)) cut++;
      // Empty lines matched past the note's end are not added either.
      const past = Math.max(0, end - out.length);
      // An escape goes with the character it was for.
      const from = escaped(out, start) && !e.new.startsWith(out[start]!) ? start - 1 : start;
      out = out.slice(0, from) + e.new.replace(new RegExp(`\\n{0,${past}}$`), "") + out.slice(end);
    }
  }
  return { text: out, unfit, cut };
}

// A table block with every row as wide as the widest; an escaped pipe stays cell text.
const cells = (l: string) => l.trim().replace(/\[\[[^\]\n]*\]\]/g, (link) => link.replace(/(?<!\\)\|/g, "\\|")).replace(/(?<!\\)\|\s*$/, "").replace(/^\|/, "").split(/(?<!\\)\|/);
export function evenRows(table: string): string {
  const rows = table.split("\n").map(cells);
  const width = Math.max(...rows.map((c) => c.length));
  return rows.map((c, k) => `|${[...c, ...Array(width - c.length).fill(k === 1 && c.every((x) => /^\s*:?-+:?\s*$/.test(x)) ? " - " : " ")].join("|")}|`).join("\n");
}

// Tidies the agent's markdown: files and cards get their own lines, code stays.
const CARD_PATTERN = new RegExp(`!\\[${LABEL}\\]\\((?:attachment:[a-zA-Z0-9-]+|${WEB_ADDRESS})(?:${SIZE}|\\s+"[^"]*")\\)|${MARKER_EMBED}`, "g");
export function normalize(markdown: string, keep: ReadonlySet<string> = new Set()): string {
  const lines: string[] = [];
  const code: boolean[] = [];
  const push = (isCode: boolean, ...add: string[]) => { for (const l of add) { lines.push(l); code.push(isCode); } };
  const scan = codeScanner();
  // A table cell holds no file: files in a row go below the table.
  const held: string[] = [];
  const isRowLine = (l: string) => /^(?:\s*>)*\s*\|/.test(l);
  for (let raw of markdown.split("\n")) {
    // An escaped fence, \`\`\`, is still a fence, unless the note already holds it as text.
    if (!keep.has(raw)) raw = raw.replace(/^((?:\s*>)*\s*)\\`\\`\\`(\S*\s*)$/, "$1```$2");
    const block = scan(raw);
    if (held.length && (block || !isRowLine(raw))) push(false, ...held.splice(0));
    if (block && block.at !== "in") {
      push(true, raw);
      continue;
    }
    // Code and lines already in the note stay as they are.
    if (block || keep.has(raw)) { push(!!block, raw); continue; }
    const last = lines.length - 1;
    if (/^\s*\|\s*$/.test(raw) && ROW.test(lines[last] ?? "") && !code[last]) { lines[last] = lines[last]!.replace(/\s*\|?\s*$/, " |"); continue; }
    const prefix = raw.match(/^(?:>\s*)*/)?.[0] ?? "";
    // A stray ! before a checkbox, note link or bracket is removed; a file written without its ! stays a file.
    let body = raw.slice(prefix.length).replace(/^(\s*(?:[-*+]|\d+[.)])\s+)!(\[[ xX]\])/, "$1$2");
    body = outsideCode(body, (t) => t.replace(/!+(?=!\[)/g, "").replace(/(?<!!)\[([^\]]*)\]\(attachment:/g, "![$1](attachment:").replace(/!\[!?\[/g, "[[").replace(/!\[((?:[^[\]]|\[[^[\]]*\])*)\](?!\()/g, "[$1]"));
    const cards: string[] = [];
    const rest = outsideCode(body, (t) => t.replace(CARD_PATTERN, (card) => { cards.push(prefix + card); return ""; }));
    // No cards: the line stays as written.
    if (!cards.length) { push(false, prefix + body); continue; }
    // Cards with only heading, list or style marks around them: one in a heading or bold stays, else each takes its own line.
    if (!rest.replace(/<\/?u>|[*_~]/g, "").trim().replace(/^(#{1,6}|[-*+]|\d+[.)])(\s+\[[ xX]\])?$/, "")) {
      if (cards.length === 1 && !LIST_ITEM.test(body) && body.replace(CARD_PATTERN, "").trim()) push(false, prefix + body);
      else push(false, ...cards);
      continue;
    }
    // Cards inside a sentence move to their own lines below it, as Notes shows them; in a table, below the table.
    if (isRowLine(raw)) { push(false, prefix + rest.trim()); held.push(...cards); continue; }
    push(false, prefix + rest.trim(), ...cards);
  }
  push(false, ...held);
  return lines.join("\n");
}
