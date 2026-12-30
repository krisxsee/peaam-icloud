import { buildPaperAsset, editPaper, nibWidth, readPaper, type Color, type Ink, type PaperEdit, type PaperRead, type Path, type Placed, type Point, type ReadShape, type ReadStroke, type ReadText, type ShapeInput, type StrokeInput, type TextInput } from "../apple/codec/paperBundle";
import { round, strokePath } from "./curve";
import { EditRefused } from "./edit";
import { textWidth } from "./preview";
import { BASELINE, boxOf, CANVAS, flat, LINE, PAD, readSvg, type Anchor, type Element } from "./svg";

/** A drawing ready to attach: its file, page size, the box around what it shows, an svg picture, and the photos and device shapes that picture lacks. */
export type Paper = { bytes: Uint8Array; width: number; height: number; bounds: { x: number; y: number; width: number; height: number }; picture: string; placed: Placed[]; newerInks: boolean };
/** A drawing written: its paper, how it reads back, and what of the svg it leaves out. */
export type Made = { paper: Paper; svg: string; left: string[] };
/** Work for the drawing worker: read a drawing's file as svg, or write an svg, into the drawing in `bytes` when given. */
export type DrawJob = { id: string } & ({ svg?: undefined; bytes: Uint8Array } | { svg: string; bytes?: Uint8Array; replica: Uint8Array } & Since);
/** What an edit of a drawing starts from: the svg it was made on, when the drawing has changed since, and an earlier file, from which elements come back as they were. */
export type Since = { base?: string; earlier?: Uint8Array; /** Whether this takes the drawing back to an earlier version. */ undo?: boolean };
export type DrawReply = { svg: string | null } | { made: Made } | { refused: string };

// Labels use the font a device stores in its text boxes.
const FAMILY = "Helvetica";
const SMALLEST = 14; // points of the smallest label
const SPARE = 0.5; // points a device leaves under a text box's last line
const EDGE = 4; // points of paper kept past a stroke's outer side, room for its grain
const TIP = 5; // line widths an arrowhead reaches past its line
// Inks an older Notes lacks.
const NEWER = new Set<Ink>(["fountain", "monoline", "crayon", "watercolor"]);

const hex = (c: Color) => `#${c.slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
/** A record's id as the agent sees it: eight hex digits of its uuid. */
const short = (record: string) => record.slice(2, 10);

// ---- placing ---------------------------------------------------------------------

const boundsOf = (e: Element): Point[] => (e.kind === "path" ? flat(e.path).flat() : e.kind === "stroke" ? e.points : e.kind === "text" ? [[e.x, e.y - e.size], [e.x, e.y]] : [[e.x, e.y], [e.x + e.width, e.y + e.height]]);
// Elements past the page's edge move and shrink together until they fit.
function fitted(elements: Element[]): Element[] {
  const { left, top, right } = boxOf(elements.flatMap(boundsOf));
  if (left >= -1 && right <= CANVAS + 1 && top >= -1) return elements;
  const k = Math.min(1, CANVAS / (right - left)), dx = Math.max(-k * left, Math.min(0, CANVAS - k * right)), dy = Math.max(0, -k * top), move = (p: Point): Point => [p[0] * k + dx, p[1] * k + dy];
  return elements.map((e): Element => {
    if (e.kind === "stroke") return { ...e, points: e.points.map(move), width: e.width * k };
    if (e.kind === "path") return { ...e, path: { ...e.path, points: e.path.points.map(move) }, paint: { ...e.paint, width: e.paint.width * k } };
    const [x, y] = move([e.x, e.y]);
    if (e.kind === "text") return { ...e, x, y, size: e.size * k, ...(e.wrap && { wrap: e.wrap * k }) };
    const box = { x, y, width: e.width * k, height: e.height * k };
    return e.kind === "image" ? { ...e, ...box } : { ...e, ...box, paint: { ...e.paint, width: e.paint.width * k } };
  });
}
// How wide a label's box is from its anchor to the page's edges, the same on both sides of a centered one. Notes aligns the words inside, so none is measured.
const roomAt = (anchor: Anchor, x: number) => (anchor === "start" ? CANVAS - x : anchor === "end" ? x : 2 * Math.min(x, CANVAS - x));
const leftOf = (anchor: Anchor, x: number, width: number) => (anchor === "start" ? x - PAD : anchor === "end" ? x - width + PAD : x - width / 2);
const anchorOf = (t: { anchor: Anchor; x: number; width: number }) => (t.anchor === "start" ? t.x + PAD : t.anchor === "end" ? t.x + t.width - PAD : t.x + t.width / 2);
// No letter is wider than its size, so a short label is known to fit.
const fits = (line: string, size: number, room: number) => line.length * size <= room;
/** A text's lines as a box `room` wide wraps them. */
async function linesOf(text: string, size: number, room: number): Promise<string[]> {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (fits(line, size, room) || (await textWidth(line, size)) <= room) { out.push(line); continue; }
    let now = "";
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: "word" }).segment(line)) {
      if (now.trim() && segment.trim() && !fits(now + segment, size, room) && (await textWidth(now + segment, size)) > room) { out.push(now.trimEnd()); now = ""; }
      now += segment;
    }
    out.push(now.trimEnd());
  }
  return out;
}
// A label's box, its text no smaller than `least`: its baseline where the svg puts it. One that would pass the page's edge moves inside.
async function labelled({ text, x, y, size: asked, anchor, color, wrap }: Element & { kind: "text" }, least = SMALLEST): Promise<TextInput> {
  const size = Math.max(least, asked), longest = text.split("\n").reduce((a, b) => (b.length > a.length ? b : a)), inside = 2 * PAD;
  if (!wrap && !fits(longest, size, roomAt(anchor, x) - inside)) {
    const wide = Math.min(CANVAS - 2 * inside, (await textWidth(longest, size)) * 1.02), share = anchor === "start" ? 0 : anchor === "end" ? 1 : 0.5;
    x = Math.max(inside, Math.min(CANVAS - inside - wide, x - wide * share)) + wide * share;
  }
  const width = wrap ? wrap + inside : roomAt(anchor, x);
  return { kind: "text", text, anchor, x: leftOf(anchor, x, width), y: y - size * BASELINE, width, height: (await linesOf(text, size, width - inside)).length * size * LINE + SPARE, size, color };
}
function shaped(e: Element & { kind: "rect" | "ellipse" | "path" }): ShapeInput {
  const { fill, stroke, width: line, tips } = e.paint;
  if (e.kind !== "path") return { kind: e.kind, x: e.x, y: e.y, width: e.width, height: e.height, fill, stroke, line, tips };
  const { left, top, right, bottom } = boxOf(flat(e.path).flat());
  return { kind: "path", path: e.path, x: left, y: top, width: right - left, height: bottom - top, fill, stroke, line, tips };
}
const inked = ({ points, ink, color, width }: Element & { kind: "stroke" }): StrokeInput => ({ points, ink, color, width: nibWidth(ink, width) });
const deep = (e: TextInput | ShapeInput | StrokeInput) => ("ink" in e ? Math.max(...e.points.map((p) => p[1])) + e.width / 2 : e.y + e.height + (e.kind === "text" ? 0 : e.line / 2));

// ---- reading back ----------------------------------------------------------------

const paintOf = (name: string, c: Color | null) => ` ${name}="${c ? hex(c) : "none"}"${c && c[3] < 0.995 ? ` ${name}-opacity="${Math.round(c[3] * 100) / 100}"` : ""}`;
function pathData({ codes, points }: Path): string {
  let at = 0;
  const next = (n: number) => points.slice(at, (at += n)).map((p) => p.map(round).join(",")).join(" ");
  return codes.map((c) => "MLQCZ"[c]! + next([1, 1, 2, 3, 0][c]!)).join("");
}
function shapeTag(s: ReadShape): string {
  const turn = s.rotation ? ` transform="rotate(${round((s.rotation * 180) / Math.PI)} ${round(s.x + s.width / 2)} ${round(s.y + s.height / 2)})"` : "";
  const place = s.kind === "path" ? `d="${pathData(s.path)}"` : s.kind === "rect" ? `x="${round(s.x)}" y="${round(s.y)}" width="${round(s.width)}" height="${round(s.height)}"` : `cx="${round(s.x + s.width / 2)}" cy="${round(s.y + s.height / 2)}" rx="${round(s.width / 2)}" ry="${round(s.height / 2)}"`;
  return `<${s.kind} id="${short(s.id)}" ${place}${paintOf("fill", s.fill)}${paintOf("stroke", s.stroke)}${s.stroke ? ` stroke-width="${round(s.line)}"` : ""}${s.tips.map((t, i) => (t ? ` marker-${i ? "end" : "start"}="url(#arrow)"` : "")).join("")}${s.opacity < 1 ? ` opacity="${Math.round(s.opacity * 100) / 100}"` : ""}${turn}/>`;
}
function textTag(t: ReadText, lines = t.text.split("\n")): string {
  const x = round(anchorOf(t)), wraps = t.fixed && Math.abs(t.width - roomAt(t.anchor, anchorOf(t))) > 1;
  return `<text id="${short(t.id)}" x="${x}" y="${round(t.y + t.size * BASELINE)}" font-size="${round(t.size)}" text-anchor="${t.anchor}"${paintOf("fill", t.color)}${/^\s|\s$|\s\s/m.test(t.text) ? ' xml:space="preserve"' : ""}${wraps ? ` inline-size="${round(t.width - 2 * PAD)}"` : ""}>${lines.map((l, i) => (i ? `<tspan x="${x}" dy="${(t.size * LINE).toFixed(2)}">${escape(l)}</tspan>` : escape(l))).join("")}</text>`;
}
const placedTag = (p: Placed) => `<image id="${short(p.id)}" alt="${p.kind === "photo" ? "photo" : "shape"}" x="${round(p.x)}" y="${round(p.y)}" width="${round(p.width)}" height="${round(p.height)}"/>`;
const ARROW = '<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="context-stroke"/></marker></defs>';
const headed = (read: PaperRead) => (read.page.some((e) => "tips" in e && e.tips.some(Boolean)) ? [ARROW] : []);
const penOf = (s: ReadStroke) => ` fill="none"${paintOf("stroke", s.color)} stroke-width="${round(s.width)}" ink="${s.ink}"`;
/**
 * A drawing as the agent reads it, in page points, back to front with each element's id: shapes, labels, photos, then
 * the strokes over them. Strokes of one pen that follow each other share a group.
 */
export function drawingSvg(id: string, read: PaperRead): string {
  const lines: string[] = read.page.map((e) => (e.kind === "text" ? textTag(e) : "tips" in e ? shapeTag(e) : placedTag(e)));
  let pen = "";
  for (const { id: record, strokes } of read.items) {
    const all = [...new Set(strokes.map(penOf))], shared = all.length === 1 ? all[0]! : "";
    if (shared !== pen) { if (pen) lines.push("</g>"); if (shared) lines.push(`<g${shared}>`); pen = shared; }
    const path = (s: ReadStroke, name = "") => `<path${name} d="${strokePath(s.points)}"${shared ? "" : penOf(s)}/>`, name = ` id="${short(record)}"`;
    lines.push(strokes.length === 1 ? path(strokes[0]!, name) : `<g${name}>${strokes.map((s) => path(s)).join("")}</g>`);
  }
  if (pen) lines.push("</g>");
  return [`<svg xmlns="http://www.w3.org/2000/svg" id="${id}" viewBox="0 0 ${CANVAS} ${Math.ceil(read.height)}">`, ...(read.unseen ? [`<!-- ${read.unseen} more of the user's strokes can't be shown here. They stay in the drawing. -->`] : []), ...headed(read), ...lines, "</svg>"].join("\n");
}
// A drawing's file with its picture, as Notes paints it: strokes over everything, a soft one as dark as it was pressed.
async function paperOf(bytes: Uint8Array, read: PaperRead): Promise<Paper> {
  const strokes = read.items.flatMap((i) => i.strokes), tall = Math.ceil(read.height), tags: string[] = [];
  for (const e of read.page) tags.push(e.kind === "text" ? textTag(e, await linesOf(e.text, e.size, e.width - 2 * PAD)) : "tips" in e ? shapeTag(e) : `<svg x="${e.x}" y="${e.y}" width="${e.width}" height="${e.height}" viewBox="${e.x} ${e.y} ${e.width} ${e.height}"><use href="#before"/></svg>`);
  // Notes shows the drawing cut to this box, so it takes in each line's width.
  const box = boxOf([...strokes.map((s) => [s.points, s.width / 2 + EDGE] as const), ...read.page.map((e) => [e.kind === "path" ? flat(e.path).flat() : [[e.x, e.y], [e.x + e.width, e.y + ("height" in e ? e.height : e.size * LINE)]] as Point[], "tips" in e ? (e.line / 2) * (e.tips.some(Boolean) ? TIP : 1) : 0] as const)]
    .flatMap(([points, reach]) => { const b = boxOf(points); return [[b.left - reach, b.top - reach], [b.right + reach, b.bottom + reach]] as Point[]; }));
  const picture = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${tall}" width="${CANVAS}" height="${tall}"><rect width="100%" height="100%" fill="white"/>${headed(read).join("")}<g font-family="${FAMILY}">${tags.join("")}</g><g fill="none" stroke-linecap="round" stroke-linejoin="round">${strokes.map((s) => `<path d="M${s.points.map((p) => p.map(round).join(",")).join("L")}" stroke="${hex(s.color)}" stroke-opacity="${(s.color[3] * s.dark).toFixed(2)}" stroke-width="${round(s.width)}"/>`).join("")}</g></svg>`;
  return {
    bytes, width: CANVAS, height: tall, picture, placed: read.page.filter((e): e is Placed => e.kind === "photo" || e.kind === "other"), newerInks: strokes.some((s) => NEWER.has(s.ink)),
    bounds: { x: Math.floor(box.left), y: Math.floor(box.top), width: Math.ceil(box.right - box.left), height: Math.ceil(box.bottom - box.top) },
  };
}
/** The drawing's picture with its photos and device shapes cut from Apple's picture of the drawing before the edit, which shows the page at its full width. */
export const withPlaced = ({ picture }: Paper, before: { bytes: Uint8Array; width: number; height: number }): string =>
  picture.replace('fill="white"/>', (page) => `${page}<defs><image id="before" width="${CANVAS}" height="${(CANVAS / before.width) * before.height}" href="data:image/png;base64,${Buffer.from(before.bytes).toString("base64")}"/></defs>`);

// ---- writing ---------------------------------------------------------------------

async function made(id: string, bytes: Uint8Array, left: string[]): Promise<Made> {
  const read = readPaper(bytes);
  if (!read) throw new Error("the written drawing does not read back");
  return { paper: await paperOf(bytes, read), svg: drawingSvg(id, read), left };
}
const written = async (e: Element, least?: number): Promise<TextInput | ShapeInput | StrokeInput | undefined> => (e.kind === "text" ? labelled(e, least) : e.kind === "stroke" ? inked(e) : e.kind === "image" ? undefined : shaped(e));

/** A new drawing from the agent's svg. */
export async function newDrawing(svg: string, id: string): Promise<Made> {
  const { elements, tall, left } = readSvg(svg), strokes: StrokeInput[] = [], page: (TextInput | ShapeInput)[] = [];
  let height = tall || 1;
  for (const e of fitted(elements.filter((e) => e.kind !== "image"))) { const to = (await written(e))!; height = Math.max(height, deep(to)); if ("ink" in to) strokes.push(to); else page.push(to); }
  if (elements.some((e) => e.kind === "image")) left.push("image");
  return made(id, buildPaperAsset({ id, width: CANVAS, height: Math.ceil(height), strokes, page }).bytes, left);
}

/**
 * Writes the agent's svg into an existing drawing: an unchanged element keeps its record, one left out is erased, a
 * changed shape changes in its own record, and a new element joins where the svg has it, all under the service's `replica`.
 * What the user changed since `base` stays, and an undo leaves what was placed or drawn by hand where it is now.
 */
export async function redraw(asset: Uint8Array, id: string, svg: string, replica: Uint8Array, { base, earlier, undo }: Since = {}): Promise<Made> {
  const read = readPaper(asset);
  if (!read) throw new EditRefused("This drawing's file can't be read, so it stays as it is. To add to it, draw a new <svg> with no id.");
  const was = readSvg(base ?? drawingSvg(id, read)), next = readSvg(svg), before = Map.groupBy(was.elements, (e) => e.id!), after = Map.groupBy(next.elements, (e) => e.id ?? "");
  const items = new Map(read.items.map((i) => [short(i.id), i])), page = new Map(read.page.map((e) => [short(e.id), e])), done = new Set<string>();
  // Same as it read, whatever the svg writes around it.
  // A label or stroke both changed stays as the user has it.
  const now = base === undefined ? before : Map.groupBy(readSvg(drawingSvg(id, read)).elements, (e) => e.id!), theirs = (e: Element) => (e.kind === "text" || e.kind === "stroke") && now.has(e.id!) && JSON.stringify(now.get(e.id!)) !== JSON.stringify(before.get(e.id!));
  const byHand = (id: string) => ["photo", "other"].includes(page.get(id)?.kind ?? "") || !!items.get(id)?.strokes.some((s) => !s.even);
  const same = (e: Element) => e.id !== undefined && (JSON.stringify(before.get(e.id)) === JSON.stringify(after.get(e.id)) || (before.has(e.id) && theirs(e)) || (!!undo && byHand(e.id)));
  // An element that left the drawing and is sent as it was comes back as itself, pen pressure and photo included.
  const past = earlier && readPaper(earlier), then = Map.groupBy(past ? readSvg(drawingSvg(id, past)).elements : [], (e) => e.id!), left = new Map(past ? [...past.items, ...past.page].map((e) => [short(e.id), e.id]) : []);
  const back = new Map(next.elements.flatMap((e) => (e.id && left.has(e.id) && !items.has(e.id) && !page.has(e.id) && !before.has(e.id) && JSON.stringify(then.get(e.id)) === JSON.stringify(after.get(e.id)) ? [[e.id, left.get(e.id)!] as const] : [])));
  for (const e of next.elements) if (e.id && !same(e)) {
    const placed = page.get(e.id), stroke = items.get(e.id);
    if (placed?.kind === "photo" || placed?.kind === "other") throw new EditRefused(`The ${placed.kind === "photo" ? "photo" : "shape"} "${e.id}" was placed by the user and can only stay where it is or be left out. The user can move it in Notes.`);
    if (stroke?.strokes.some((s) => !s.even)) throw new EditRefused(`The stroke "${e.id}" was drawn by hand, so it can only stay as it is or be left out. To change it, leave it out and draw a new path without its id, or the user can move it in Notes.`);
  }
  // An element the drawing already has stays where the svg puts it, past the page's edge too.
  const added = next.elements.filter((e) => e.kind !== "image" && !before.has(e.id!) && !back.has(e.id!)), placed = new Map(fitted(added).map((e, i) => [added[i]!, e]));
  // What shows nothing, as an empty text box, can't be left out by the svg, so it stays.
  const blank = [...read.page, ...read.items].filter((e) => !before.has(short(e.id)) && !after.has(short(e.id))).map((e) => e.id);
  const strokes: PaperEdit["items"] = [], elements: PaperEdit["page"] = [];
  let height = Math.max(read.height, next.tall);
  for (const e of next.elements) {
    // One the user took out since stays out.
    if (same(e)) { if (!done.has(e.id!)) { done.add(e.id!); if (items.has(e.id!)) strokes.push(items.get(e.id!)!.id); else if (page.has(e.id!)) elements.push(page.get(e.id!)!.id); } continue; }
    if (back.has(e.id!)) { if (!done.has(e.id!)) { done.add(e.id!); (e.kind === "stroke" ? strokes : elements).push({ back: back.get(e.id!)! }); } continue; }
    if (e.id && before.has(e.id) && !page.has(e.id) && !items.has(e.id)) continue;
    const own = e.id ? page.get(e.id) : undefined, to = await written(placed.get(e) ?? e, own?.kind === "text" ? Math.min(SMALLEST, own.size) : undefined);
    if (!to) continue;
    height = Math.max(height, deep(to));
    if ("ink" in to) strokes.push(to);
    else if (to.kind !== "text" && own && "tips" in own && before.has(e.id!) && after.get(e.id!)!.length === 1) elements.push({ id: own.id, from: shaped(before.get(e.id!)![0] as Parameters<typeof shaped>[0]), to });
    else elements.push(to);
  }
  if (next.elements.some((e) => e.kind === "image" && !page.has(e.id ?? "") && !back.has(e.id ?? "") && !before.has(e.id ?? ""))) next.left.push("image");
  return made(id, editPaper(asset, { items: strokes, page: elements, held: [...read.held, ...blank], height: Math.ceil(height) }, replica, id, earlier), next.left);
}
