import { buildPaperAsset, editPaper, INKS, nibWidth, readPaper, type Ink, type PaperRead, type StrokeInput, type TextInput } from "../apple/codec/paperBundle";
import { EditRefused } from "./edit";
import { decodeEntities } from "./web";

/** A drawing ready to attach: stroke file, canvas size, the box around its strokes, and an svg picture. */
/** `picture` is stored, for light paper; `view` shows the mode the agent drew for. */
export type Paper = { bytes: Uint8Array; width: number; height: number; bounds: { x: number; y: number; width: number; height: number }; picture: string; view: string };

type Point = [number, number];
type Matrix = [number, number, number, number, number, number];
type Color = [number, number, number, number];
type Shape = { points: Point[]; closed: boolean };
/** What a shape draws: an outline of a set width, or a filled area. */
type Mark = ({ points: Point[]; ink: Ink; color: Color; width: number; sway: boolean; dash?: number[]; drop?: Shape[] } | { shapes: Shape[]; color: Color; sway: boolean; ink: Ink }) & { part: number; cut: Eraser[]; clip: Point[][][] };
/** A dark part of a mask: an area, or a line with the half width it erases on each side. */
type Eraser = { points: Point[]; reach: number };
type Style = { fill: string; stroke: string; strokeWidth: number; opacity: number; fillOpacity: number; strokeOpacity: number; ink: Ink; weight: Weight | null; named: boolean; sway: boolean; dash: number[]; matrix: Matrix; fontSize: number; anchor: string; bold: boolean; mask: Eraser[]; clip: Point[][][] };

/** The width of an Apple Notes drawing canvas, in points. */
export const CANVAS = 768;
const STEP = 3; // points between samples along an outline; Notes smooths the rest
const FILL_STEP = 12; // points between samples along a fill row, which is straight
const FILL_MAX = 10; // widest fill row: a hand colors side to side
// Labels use Notes' handwriting font, its family and PostScript names captured from Notes text boxes.
const FAMILY = "Bradley Hand", FONT = "BradleyHandITCTT-Bold";
const SWAY = 1.2; // points the paper drifts at most under a swaying drawing
const EDGE = 4; // points of paper kept past a line's outer side, room for its sway and grain
const PITCH = 0.75; // row spacing as a share of row width; the overlap hides the seams
const LONGEST = 1500; // points in one fill stroke; the rows after start another
const MOST = 100_000; // points in one drawing
const TILES = 4000; // pattern tiles in one filled shape

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m: Matrix, [x, y]: Point): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
const invert = ([a, b, c, d, e, f]: Matrix): Matrix => { const k = a * d - b * c || 1; return [d / k, -b / k, -c / k, a / k, (c * f - d * e) / k, (b * e - a * f) / k]; };
const numbers = (text: string) => (text.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ?? []).map(Number).filter(Number.isFinite);
// An element's first number in attribute `name`; none when it is missing or holds no number.
const attr = (a: Record<string, string>, name: string) => numbers(a[name] ?? "")[0];
// A color as Notes shows it in the other mode: same hue, inverted lightness (measured on device screenshots).
function flip([r, g, b, a]: Color): Color {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, l2 = 1 - l;
  if (max === min) return [l2, l2, l2, a];
  const sat = (max - min) / (1 - Math.abs(2 * l - 1)), c = (1 - Math.abs(2 * l2 - 1)) * sat, low = l2 - c / 2, k = c / (max - min);
  return [low + (r - min) * k, low + (g - min) * k, low + (b - min) * k, a];
}
// A tag's attributes by lowercase name, inline CSS winning as in a browser.
function attrsOf(raw: string): Record<string, string> {
  const a: Record<string, string> = {};
  for (const [, name, double, single] of raw.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[name!.toLowerCase()] = double ?? single ?? "";
  for (const rule of (a.style ?? "").split(";")) { const at = rule.indexOf(":"); if (at > 0) a[rule.slice(0, at).trim().toLowerCase()] = rule.slice(at + 1).trim(); }
  return a;
}
// How far a text box's left edge sits from its anchor, for a box `w` wide.
const anchorShift = (anchor: string, w: number) => (anchor === "middle" ? w / 2 : anchor === "end" ? w : 0);

function transformOf(text: string): Matrix {
  let m = IDENTITY;
  for (const [, name, args] of text.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const [a = 0, b, c, d, e, f] = numbers(args!);
    const r = (a * Math.PI) / 180;
    if (name === "matrix") m = multiply(m, [a, b ?? 0, c ?? 0, d ?? 1, e ?? 0, f ?? 0]);
    else if (name === "translate") m = multiply(m, [1, 0, 0, 1, a, b ?? 0]);
    else if (name === "scale") m = multiply(m, [a, 0, 0, b ?? a, 0, 0]);
    else if (name === "rotate") m = multiply(multiply(multiply(m, [1, 0, 0, 1, b ?? 0, c ?? 0]), [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]), [1, 0, 0, 1, -(b ?? 0), -(c ?? 0)]);
    else if (name === "skewX") m = multiply(m, [1, 0, Math.tan(r), 1, 0, 0]);
    else if (name === "skewY") m = multiply(m, [1, Math.tan(r), 0, 1, 0, 0]);
  }
  return m;
}

// Points along a curve from `from`, their count set by its rough length.
function curve(from: Point, hull: Point[], at: (t: number) => Point, out: Point[]) {
  let length = 0;
  [from, ...hull].forEach((p, i, all) => { if (i) length += Math.hypot(p[0] - all[i - 1]![0], p[1] - all[i - 1]![1]); });
  const n = Math.max(8, Math.min(200, Math.ceil(length / 2)));
  for (let i = 1; i <= n; i++) out.push(at(i / n));
}

// An SVG arc as its centre form, per the SVG implementation notes.
function arc(from: Point, rx: number, ry: number, turn: number, large: boolean, sweep: boolean, to: Point, out: Point[]) {
  if (!rx || !ry) { out.push(to); return; }
  const phi = (turn * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi);
  const dx = (from[0] - to[0]) / 2, dy = (from[1] - to[1]) / 2;
  const x1 = cos * dx + sin * dy, y1 = -sin * dx + cos * dy;
  rx = Math.abs(rx); ry = Math.abs(ry);
  const grow = Math.sqrt((x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry));
  if (grow > 1) { rx *= grow; ry *= grow; }
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1) / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
  const cx1 = (k * rx * y1) / ry, cy1 = (-k * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2, cy = sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2;
  const start = Math.atan2((y1 - cy1) / ry, (x1 - cx1) / rx);
  let span = Math.atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - start;
  if (sweep && span < 0) span += 2 * Math.PI;
  if (!sweep && span > 0) span -= 2 * Math.PI;
  const n = Math.max(8, Math.min(200, Math.ceil((Math.abs(span) * Math.max(rx, ry)) / 2)));
  for (let i = 1; i <= n; i++) {
    const a = start + (span * i) / n;
    out.push([cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos]);
  }
}

/** The shapes of an SVG path: every command, absolute and relative, one shape per move. */
function pathShapes(d: string): Shape[] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ?? [];
  const shapes: Shape[] = [];
  let shape: Shape | null = null;
  let at: Point = [0, 0], start: Point = [0, 0], control: Point | null = null;
  let i = 0, cmd = "", last = "";
  const more = () => i < tokens.length && !/^[a-zA-Z]$/.test(tokens[i]!);
  const num = () => (more() ? numbers(tokens[i++]!)[0] ?? 0 : 0);
  const flag = () => { const t = tokens[i]!; if (t.length > 1 && /^[01]/.test(t)) { tokens[i] = t.slice(1); return t[0] === "1"; } i++; return t === "1"; };
  const open = () => (shape ??= (shapes.push({ points: [at], closed: false }), shapes[shapes.length - 1]!));
  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i]!)) cmd = tokens[i++]!;
    else if (!cmd) break;
    const rel = cmd === cmd.toLowerCase(), c = cmd.toUpperCase();
    const point = (): Point => { const x = num(), y = num(); return rel ? [at[0] + x, at[1] + y] : [x, y]; };
    const mirror = (): Point => (control && "CSQT".includes(last) ? [2 * at[0] - control[0], 2 * at[1] - control[1]] : at);
    if (c === "Z") { const closing = shapes[shapes.length - 1]; if (shape && closing) closing.closed = true; at = start; shape = null; control = null; last = c; cmd = ""; continue; }
    if (!more()) { cmd = ""; continue; }
    if (c === "M") { at = start = point(); shape = null; control = null; cmd = rel ? "l" : "L"; last = "M"; continue; }
    const from = at, points = open().points;
    if (c === "L") points.push((at = point()));
    else if (c === "H") { const x = num(); points.push((at = [rel ? at[0] + x : x, at[1]])); }
    else if (c === "V") { const y = num(); points.push((at = [at[0], rel ? at[1] + y : y])); }
    else if (c === "C" || c === "S") {
      const a = c === "C" ? point() : mirror(), b = point(), p = point();
      curve(from, [a, b, p], (t) => { const u = 1 - t; return [u ** 3 * from[0] + 3 * u * u * t * a[0] + 3 * u * t * t * b[0] + t ** 3 * p[0], u ** 3 * from[1] + 3 * u * u * t * a[1] + 3 * u * t * t * b[1] + t ** 3 * p[1]]; }, points);
      control = b; at = p;
    } else if (c === "Q" || c === "T") {
      const a = c === "Q" ? point() : mirror(), p = point();
      curve(from, [a, p], (t) => { const u = 1 - t; return [u * u * from[0] + 2 * u * t * a[0] + t * t * p[0], u * u * from[1] + 2 * u * t * a[1] + t * t * p[1]]; }, points);
      control = a; at = p;
    } else if (c === "A") {
      const rx = num(), ry = num(), turn = num(), large = flag(), sweep = flag(), p = point();
      arc(from, rx, ry, turn, large, sweep, p, points);
      at = p;
    } else break;
    last = c;
  }
  return shapes.filter((s) => s.points.length > 1);
}

const ellipse = (cx: number, cy: number, rx: number, ry: number): Shape[] =>
  rx > 0 && ry > 0 ? pathShapes(`M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`) : [];

function shapesOf(tag: string, a: Record<string, string>): Shape[] {
  const n = (name: string) => attr(a, name) ?? 0;
  if (tag === "path") return pathShapes(a.d ?? "");
  if (tag === "line") return [{ points: [[n("x1"), n("y1")], [n("x2"), n("y2")]], closed: false }];
  if (tag === "circle") return ellipse(n("cx"), n("cy"), n("r"), n("r"));
  if (tag === "ellipse") return ellipse(n("cx"), n("cy"), n("rx"), n("ry"));
  if (tag === "polyline" || tag === "polygon") {
    const v = numbers(a.points ?? ""), points: Point[] = [];
    for (let i = 0; i + 1 < v.length; i += 2) points.push([v[i]!, v[i + 1]!]);
    return points.length > 1 ? [{ points, closed: tag === "polygon" }] : [];
  }
  const x = n("x"), y = n("y"), w = n("width"), h = n("height");
  if (!(w > 0 && h > 0)) return [];
  const rx = Math.min(a.rx ? n("rx") : n("ry"), w / 2), ry = Math.min(a.ry ? n("ry") : n("rx"), h / 2);
  if (!rx || !ry) return [{ points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true }];
  return pathShapes(`M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`);
}

// A polyline with a point at least every `step`, corners kept. Each point is counted against the budget before it is made.
function resample(points: Point[], step: number, spend: (n: number) => void): Point[] {
  const out: Point[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    spend(n);
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

// Cuts a line into dashes, continuing the pattern through corners. Each dash is shortened by the pen's width, so round ends leave the gap open.
function dashed(points: Point[], pattern: number[], width: number, spend: (n: number) => void): Point[][] {
  const pairs = pattern.length % 2 ? [...pattern, ...pattern] : pattern;
  if (pairs.some((n) => n < 0) || pairs.reduce((sum, n) => sum + n, 0) < 1) return [points];
  const lengths = pairs.map((n, i) => (i % 2 ? n + Math.min(pairs[i - 1]!, width) : Math.max(0, n - width)));
  const out: Point[][] = [[points[0]!]];
  let i = 0, left = lengths[0]!;
  for (let k = 1; k < points.length; k++) {
    let a = points[k - 1]!;
    const b = points[k]!;
    let far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    while (far > left) {
      spend(1);
      const t = left / far;
      a = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      far -= left;
      if (i % 2) out.push([a]); else out[out.length - 1]!.push(a);
      i = (i + 1) % lengths.length;
      left = lengths[i]!;
    }
    left -= far;
    if (!(i % 2)) out[out.length - 1]!.push(b);
  }
  return out.filter((run) => run.length > 1);
}

// Where a level line crosses the shapes, as inside stretches under the even-odd rule.
function spansAt(edges: [Point, Point][], y: number): [number, number][] {
  const xs = edges.filter(([p, q]) => (p[1] <= y) !== (q[1] <= y)).map(([p, q]) => p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0])).sort((a, b) => a - b);
  const spans: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) spans.push([xs[i]!, xs[i + 1]!]);
  return spans;
}
// The box around every point, in one pass.
function boundsOf(lists: Point[][]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const points of lists) for (const [x, y] of points) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  return { minX, minY, maxX, maxY };
}
// Two corners of the box some points paint, `reach` past them on every side.
const around = (lists: Point[][], reach: number): Point[] => { const b = boundsOf(lists); return [[b.minX - reach, b.minY - reach], [b.maxX + reach, b.maxY + reach]]; };
const edgesOf = (shapes: Shape[]) => shapes.flatMap((s) => s.points.map((p, i): [Point, Point] => [p, s.points[(i + 1) % s.points.length]!]));
// Offsets a closed outline by `r` along each corner's bisector: out when positive, in when negative, at most twice `r` at sharp corners.
function offsetRing(points: Point[], r: number): Point[] {
  const at = (i: number) => points[(i + points.length) % points.length]!;
  const unit = (x: number, y: number): Point => { const d = Math.hypot(x, y) || 1; return [x / d, y / d]; };
  const area = points.reduce((sum, p, i) => sum + p[0] * at(i + 1)[1] - at(i + 1)[0] * p[1], 0);
  return points.map((p, i) => {
    const u = unit(p[0] - at(i - 1)[0], p[1] - at(i - 1)[1]), v = unit(at(i + 1)[0] - p[0], at(i + 1)[1] - p[1]), n = unit(u[0] + v[0], u[1] + v[1]);
    const far = Math.min(2, 1 / Math.max(0.05, Math.hypot(u[0] + v[0], u[1] + v[1]) / 2)), k = (area > 0 ? -1 : 1) * r * far;
    return [p[0] - n[1] * k, p[1] + n[0] * k];
  });
}
// An eraser widened by a stroke's half width, so ink stops at the hole's edge: a line becomes a band, an area grows.
function grown(eraser: Eraser, by: number): Cover {
  const ring = eraserRing(eraser, by);
  return { from: 0, edges: edgesOf([{ points: ring, closed: true }]), box: boundsOf([ring]) };
}
// What a clip path erases: everything outside its shapes, which shrink by `by` so ink stays inside.
function outside(rings: Point[][], by: number): Cover {
  const far: Point[] = [[-FAR, -FAR], [FAR, -FAR], [FAR, FAR], [-FAR, FAR]];
  return { from: 0, edges: edgesOf([far, ...rings.map((r) => offsetRing(r, -by))].map((points) => ({ points, closed: true }))), box: boundsOf([far]) };
}
// The outline an eraser clears, `by` past its edge: a line's band, or its area grown.
function eraserRing({ points, reach }: Eraser, by: number): Point[] {
  const r = reach + by;
  if (points.length > 2) return offsetRing(points, r);
  const [a, b] = points as [Point, Point], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = ((b[0] - a[0]) / d) * r, uy = ((b[1] - a[1]) / d) * r;
  return [[a[0] - ux - uy, a[1] - uy + ux], [b[0] + ux - uy, b[1] + uy + ux], [b[0] + ux + uy, b[1] + uy - ux], [a[0] - ux + uy, a[1] - uy - ux]];
}
// An opaque area shrunk by a stroke's half width, so only ink fully under it is cut and no paper shows at its edge.
function shrunk(area: Shape[], from: number, by: number): Cover {
  const rings = area.map((s) => s.points).filter((p) => p.length > 2);
  const hole = (ring: Point[]) => rings.filter((o) => o !== ring && spansAt(edgesOf([{ points: o, closed: true }]), ring[0]![1]).some(([l, r]) => ring[0]![0] > l && ring[0]![0] < r)).length % 2 === 1;
  const moved = rings.map((ring) => offsetRing(ring, hole(ring) ? by : -by));
  return { from, edges: edgesOf(moved.map((points) => ({ points, closed: true }))), box: boundsOf(moved) };
}

// Fills an area with back and forth rows inside the outline; where rows split or merge, a new stroke starts.
function fillRows(shapes: Shape[], width: number, spend: (n: number) => void, step = FILL_STEP): Point[][] {
  const edges = edgesOf(shapes);
  const { minY: top, maxY: bottom } = boundsOf(shapes.map((s) => s.points));
  const rows = Math.max(1, Math.ceil((bottom - top - width) / (width * PITCH)) + 1);
  spend(rows); // each row costs a point up front, so a tall area that draws little stops as early
  const pitch = rows > 1 ? (bottom - top - width) / (rows - 1) : 0;
  const strokes: Point[][] = [];
  let open: { stroke: Point[]; from: number; to: number }[] = [];
  for (let r = 0; r < rows; r++) {
    const y = rows === 1 ? (top + bottom) / 2 : top + width / 2 + pitch * r;
    // A row runs only where its full thickness fits, so its round ends stay inside the outline.
    const spans = [y - width * 0.49, y, y + width * 0.49].map((level) => spansAt(edges, level)).reduce((kept, next) => kept.flatMap(([l, r]) => next.map(([m, n]): [number, number] => [Math.max(l, m), Math.min(r, n)])).filter(([l, r]) => r > l));
    const next: typeof open = [];
    spans.forEach(([left, right], i) => {
      const from = left + width / 2, to = right - width / 2;
      if (to <= from) return;
      // Each row joins the overlapping one above, so a shape is filled in one stroke.
      const over = spans.length === open.length && open[i]!.from <= to && open[i]!.to >= from ? open[i] : undefined;
      const joined = over && over.stroke.length < LONGEST ? over.stroke : (strokes.push([]), strokes[strokes.length - 1]!);
      joined.push(...resample(r % 2 ? [[to, y], [from, y]] : [[from, y], [to, y]], step, spend));
      next.push({ stroke: joined, from, to });
    });
    open = next.length === spans.length ? next : [];
  }
  return strokes.filter((s) => s.length > 1);
}

type Cover = { from: number; edges: [Point, Point][]; box: ReturnType<typeof boundsOf> };
// A line's stretches outside an area painted over it, cut where it crosses the edge.
function uncovered(points: Point[], { edges, box }: Cover): Point[][] {
  const runs: Point[][] = [[]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, dx = b[0] - a[0], dy = b[1] - a[1];
    const near = Math.max(a[0], b[0]) >= box.minX && Math.min(a[0], b[0]) <= box.maxX && Math.max(a[1], b[1]) >= box.minY && Math.min(a[1], b[1]) <= box.maxY;
    const cuts = !near ? [] : edges.flatMap(([p, q]) => {
      const ex = q[0] - p[0], ey = q[1] - p[1], d = dx * ey - dy * ex, t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / d, u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / d;
      return d && t > 0 && t < 1 && u >= 0 && u <= 1 ? [t] : [];
    }).sort((x, y) => x - y);
    const at = (t: number): Point => [a[0] + dx * t, a[1] + dy * t];
    [0, ...cuts].forEach((from, k) => {
      const to = cuts[k] ?? 1, [mx, my] = at((from + to) / 2), run = runs[runs.length - 1]!;
      if (near && spansAt(edges, my).some(([l, r]) => mx > l && mx < r)) { if (run.length) runs.push([]); }
      else run.push(...(run.length ? [] : [at(from)]), at(to));
    });
  }
  return runs.filter((r) => r.length > 1);
}

// A closed outline moved inward by `by`, so a stroke along it stays inside: one ring, or open runs where points had no room.
function inset(points: Point[], by: number, inside: (p: Point) => boolean): Point[][] {
  const ring = points.filter((p, i) => { const q = points[(i + 1) % points.length]!; return p[0] !== q[0] || p[1] !== q[1]; });
  const at = (i: number) => ring[((i % ring.length) + ring.length) % ring.length]!;
  const unit = (from: Point, to: Point): Point => { const d = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1; return [(to[0] - from[0]) / d, (to[1] - from[1]) / d]; };
  // A corner moves along its bisector until the stroke is `by` from both edges.
  const corners = ring.map((p, i) => {
    const u = unit(at(i - 1), p), v = unit(p, at(i + 1));
    return { n: unit([0, 0], [u[0] + v[0], u[1] + v[1]]), far: 1 / Math.max(0.05, (1 + u[0] * v[0] + u[1] * v[1]) / (Math.hypot(u[0] + v[0], u[1] + v[1]) || 1)) };
  });
  const moved = (sign: number) => ring.map((p, i): Point => [p[0] - corners[i]!.n[1] * by * sign * corners[i]!.far, p[1] + corners[i]!.n[0] * by * sign * corners[i]!.far]);
  const one = moved(1), kept = one.filter(inside).length * 2 >= one.length ? one : moved(-1);
  const near = (q: Point, a: Point, b: Point) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(q[0] - a[0] - dx * t, q[1] - a[1] - dy * t) < by * 0.98;
  };
  // A moved point closer than `by` to any edge is dropped: it would loop past a corner or cross a narrow tip.
  const room = (q: Point) => inside(q) && !ring.some((p, j) => near(q, p, at(j + 1)));
  // A dropped point breaks the ring, so the stroke never bridges a gap across the paper.
  const runs: Point[][] = [[]];
  kept.forEach((q) => (room(q) ? runs[runs.length - 1]!.push(q) : runs[runs.length - 1]!.length && runs.push([])));
  if (runs.length === 1) return runs[0]!.length > 2 ? [[...runs[0]!, runs[0]![0]!]] : [];
  if (room(kept[0]!) && room(kept[kept.length - 1]!)) runs[0] = [...runs.pop()!, ...runs[0]!];
  return runs.filter((r) => r.length > 1);
}

// The whole drawing sways in two slow waves, the same at each spot, so a fill and its outline move together.
const drift = ([x, y]: Point): Point => [
  x + SWAY * (0.65 * Math.sin(y / 24 + 1.3) + 0.35 * Math.sin((x + y) / 9 + 4.1)),
  y + SWAY * (0.65 * Math.sin(x / 24 + 2.7) + 0.35 * Math.sin((x - y) / 9 + 0.6)),
];

function inkOf(text: string | undefined): Ink | undefined {
  const name = text?.toLowerCase().replace(/[^a-z]/g, "");
  // The longest name wins, so "pencil" is the pencil and never the pen.
  return name ? INKS.filter((ink) => name.startsWith(ink)).sort((a, b) => b.length - a.length)[0] : undefined;
}
const WEIGHTS = ["thin", "medium", "thick"] as const;
type Weight = (typeof WEIGHTS)[number];
// Points each ink draws at thin, medium and thick.
const WIDTH: Record<Ink, [number, number, number]> = { pencil: [1.5, 2.5, 3.5], fountain: [2, 3, 4], pen: [2.5, 4, 7], marker: [5, 7, 10.5], monoline: [2, 4.5, 7], crayon: [7, 9.5, 14], watercolor: [10, 20, 40] };
const widthOf = (ink: Ink, weight: Weight) => WIDTH[ink][WEIGHTS.indexOf(weight)]!;
const weightOf = (text: string | undefined) => WEIGHTS.find((w) => w === text?.trim().toLowerCase());
// A thin pencil doodle unless the agent names another tool.
const DEFAULT: { ink: Ink; weight: Weight } = { ink: "pencil", weight: "thin" };
// Points past any canvas edge.
const FAR = 1e5;



// Inks that cover in one layer, so overlapping fill rows leave no stripes.
const SOLID = new Set<Ink>(["pen", "monoline", "fountain"]);
const CONTAINERS = new Set(["g", "svg", "a", "text", "tspan"]);
const SHAPES = new Set(["path", "line", "polyline", "polygon", "rect", "circle", "ellipse"]);
const HIDDEN = new Set(["defs", "clippath", "mask", "pattern", "symbol", "marker", "style", "title", "desc", "metadata", "filter", "lineargradient", "radialgradient"]);
const TAG = /<(\/)?([A-Za-z][\w:-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/)?>/g;

/** One element the agent drew: its id (or its group's), and its text with the groups around it. */
type Part = { id?: string; fragment: string; raw: string; open: string[] };
/** An svg as strokes and text boxes, each with the part it came from, and the page height needed. */
type Drawn = { strokes: (StrokeInput & { part: number })[]; texts: (TextInput & { part: number })[]; parts: Part[]; height: number; dark: boolean; look?: string; brief?: string };

// Raised when a drawing passes the point budget at the detail it was drawn with.
const TOO_HEAVY = new Error("too heavy");
// An svg drawn at full detail, or coarser in steps until it fits the point budget.
const fitted = (written: string): Drawn => {
  for (let k = 1; ; k *= 2) {
    try { return drawSvg(written, true, k); } catch (e) { if (e !== TOO_HEAVY || k >= 16) throw e === TOO_HEAVY ? new EditRefused(`The drawing needs more than ${MOST} points even drawn coarse. Use fewer shapes.`) : e; }
  }
};
/**
 * An SVG as Apple Notes strokes, one unit a canvas point: outlines and fills become strokes. `coarse` spaces samples and
 * widens fill rows for a drawing too heavy at full detail.
 */
function drawSvg(written: string, capped = true, coarse = 1): Drawn {
  // Ink has one color per stroke, so a gradient becomes its first color.
  const gradients = new Map<string, string>();
  for (const [, , id, body] of written.matchAll(/<(linear|radial)Gradient\b[^>]*\bid\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/\1Gradient>/g)) {
    const stop = /stop-color\s*[=:]\s*["']?\s*([^"';]+)/.exec(body!)?.[1];
    if (stop) gradients.set(id!, stop.trim());
  }
  // A clip path keeps what lies inside its filled shapes.
  const clips = new Map<string, { source: string; rings: Point[][] }>();
  for (const [source, rawAttrs, body] of written.matchAll(/<clipPath\b([^>]*)>([\s\S]*?)<\/clipPath\s*>/gi)) {
    const id = attrsOf(rawAttrs!).id;
    if (id) clips.set(id, { source: source!, rings: [...body!.matchAll(TAG)].flatMap(([, closing, tag, attrs]) => (closing || !SHAPES.has(tag!.toLowerCase()) ? [] : shapesOf(tag!.toLowerCase(), attrsOf(attrs!)).map((s) => { const m = transformOf(attrsOf(attrs!).transform ?? ""); return s.points.map((p) => apply(m, p)); }))).filter((r) => r.length > 2) });
  }
  // A mask's dark parts erase: an area where it fills, a band where it strokes.
  const masks = new Map<string, { source: string; erasers: Eraser[] }>();
  for (const [source, rawAttrs, body] of written.matchAll(/<mask\b([^>]*)>([\s\S]*?)<\/mask\s*>/gi)) {
    const id = /(?:^|\s)id\s*=\s*["']([^"']+)["']/.exec(rawAttrs!)?.[1];
    if (!id) continue;
    const erasers: Eraser[] = [], groups: { fill?: string; stroke?: string; width?: string; matrix: Matrix }[] = [{ matrix: IDENTITY }];
    for (const [, closing, rawTag, attrs, selfClosing] of body!.matchAll(TAG)) {
      const tag = rawTag!.toLowerCase();
      if (tag === "g") { if (closing) groups.length > 1 && groups.pop(); else if (!selfClosing) { const a = attrsOf(attrs!), up = groups.at(-1)!; groups.push({ fill: a.fill ?? up.fill, stroke: a.stroke ?? up.stroke, width: a["stroke-width"] ?? up.width, matrix: a.transform ? multiply(up.matrix, transformOf(a.transform)) : up.matrix }); } continue; }
      if (closing || !SHAPES.has(tag)) continue;
      const a = attrsOf(attrs!), up = groups.at(-1)!, matrix = a.transform ? multiply(up.matrix, transformOf(a.transform)) : up.matrix;
      const dark = (value: string | undefined) => { const c = value && value !== "none" ? Bun.color(value, "{rgba}") : null; return !!c && ((0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255) * c.a < 0.5; };
      const shapes = shapesOf(tag, a).map((s) => ({ ...s, points: s.points.map((p) => apply(matrix, p)) }));
      if (tag !== "line" && dark(a.fill ?? up.fill ?? "black")) for (const s of shapes) if (s.points.length > 2) erasers.push({ points: s.points, reach: 0 });
      const width = (attr(a, "stroke-width") ?? numbers(up.width ?? "")[0] ?? 1) * scaleOf(matrix);
      if (dark(a.stroke ?? up.stroke) && width > 0) for (const s of shapes) for (const [p, q] of s.closed ? edgesOf([s]) : s.points.slice(1).map((q, i): [Point, Point] => [s.points[i]!, q])) erasers.push({ points: [p, q], reach: width / 2 });
    }
    masks.set(id, { source: source!, erasers });
  }
  // A pattern fills a shape with copies of its tile.
  const patterns = new Map<string, { source: string; a: Record<string, string>; body: RegExpExecArray[] }>();
  for (const [source, rawAttrs, body] of written.matchAll(/<pattern\b([^>]*)>([\s\S]*?)<\/pattern\s*>/gi)) {
    const a = attrsOf(rawAttrs!);
    if (a.id) patterns.set(a.id, { source: source!, a, body: [...body!.matchAll(TAG)] });
  }
  const idOfUrl = (value: string | undefined) => /url\(\s*["']?#([^"')]+)/.exec(value ?? "")?.[1] ?? "";
  const maskOf = (value: string | undefined) => masks.get(idOfUrl(value));
  const svg = written.replace(/url\(\s*["']?#([^"')]+)["']?\s*\)/g, (whole, id: string) => (masks.has(id) || clips.has(id) || patterns.has(id) ? whole : gradients.get(id) ?? "black"));
  // For dark mode, colors are stored inverted, so Notes shows what the agent chose.
  const dark = /<svg\b[^>]*\smode\s*=\s*["']dark["']/i.test(written);
  // The svg's ink, weight, sway and <desc> read back on it, so later edits draw the same way.
  const brief = /<desc\b[^>]*>[\s\S]*?<\/desc\s*>/i.exec(written)?.[0];
  const look = /<svg\b[^>]*>/i.exec(written)?.[0].match(/\s(?:ink|weight|sway)\s*=\s*(?:"[^"]*"|'[^']*')/gi)?.join("");
  const rgbaOf = (text: string, opacity: number): Color | null => {
    const value = text.trim();
    const rgba = value === "none" || value === "transparent" ? null : Bun.color(value === "currentColor" ? "black" : value, "{rgba}");
    return rgba && rgba.a * opacity > 0 ? [rgba.r / 255, rgba.g / 255, rgba.b / 255, rgba.a * opacity] : null;
  };
  const colorOf = (text: string, opacity: number): Color | null => { const color = rgbaOf(text, opacity); return color && dark ? flip(color) : color; };
  const paint = (s: Style, kind: "fill" | "stroke") => colorOf(s[kind], s.opacity * s[`${kind}Opacity` as const]);

  const marks: Mark[] = [];
  const stack: Style[] = [{ fill: "", stroke: "none", strokeWidth: widthOf(DEFAULT.ink, DEFAULT.weight), opacity: 1, fillOpacity: 1, strokeOpacity: 1, ink: DEFAULT.ink, weight: DEFAULT.weight, named: false, sway: true, dash: [], matrix: IDENTITY, fontSize: 16, anchor: "start", bold: false, mask: [], clip: [] }];
  let hidden = 0;
  // A label is a native text box at its baseline, in the text's fill color.
  const labels: { text: string; at: Point; size: number; anchor: "start" | "middle" | "end"; color: Color; part: number }[] = [];
  let pen: Point | null = null, read = 0, fresh = false;
  // Each element is a part with the groups open around it, so a kept one reads back as written.
  const parts: Part[] = [], open: { tag: string; raw: string; id?: string }[] = [];
  let part = -1;
  const idOf = (attrs: string) => /(?:^|\s)id\s*=\s*["']([^"']+)["']/.exec(attrs)?.[1];
  const begin = (raw: string, attrs: string) => {
    const groups = open.filter((g) => g.tag !== "svg");
    const id = idOf(attrs) ?? groups.findLast((g) => g.id)?.id;
    // An element keeps its masks, clip paths and patterns, so it reads back and edits as drawn.
    const worn = [...new Set([...groups.map((g) => g.raw), attrs].flatMap((t) => [...t.matchAll(/url\(\s*["']?#([^"')]+)/g)].map(([, id]) => masks.get(id!)?.source ?? clips.get(id!)?.source ?? patterns.get(id!)?.source)).filter(Boolean))].join("");
    raw = worn + raw;
    const fragment = [...groups.map((g) => g.raw), raw, ...groups.toReversed().map((g) => `</${g.tag}>`)].join("");
    // An element with no id is known by its own text.
    parts.push({ id: id ?? String(Bun.hash(normal(fragment)).toString(16)).slice(0, 8), raw, open: groups.map((g) => g.raw), fragment });
    part = parts.length - 1;
  };
  // The element's own text: the tag, through its closing tag when it has one.
  const through = (at: number, whole: string, tag: string, closed: boolean) => {
    if (closed) return whole;
    const end = new RegExp(`</${tag}\\s*>`, "gi");
    end.lastIndex = at + whole.length;
    const found = end.exec(svg);
    return svg.slice(at, found ? found.index + found[0].length : at + whole.length);
  };
  const print = (raw: string) => {
    const style = stack[stack.length - 1]!;
    const words = decodeEntities(raw).replace(/\s+/g, " ");
    const given = paint(style, "fill") ?? paint(style, "stroke") ?? colorOf("black", style.opacity);
    if (!pen || !words.trim() || !given) return;
    // Space between runs of one line stays; space around a whole label goes.
    const text = style.anchor !== "start" ? words.trim() : fresh ? words.trimStart() : words;
    fresh = false;
    const size = style.fontSize * scaleOf(style.matrix), long = text.length * style.fontSize * 0.55;
    // Notes aligns a label at its anchor.
    labels.push({ text, at: apply(style.matrix, pen), size, anchor: style.anchor === "middle" || style.anchor === "end" ? style.anchor : "start", color: given, part });
    pen = [pen[0] + (style.anchor === "start" ? long : 0), pen[1]];
  };
  // An element's own ink, weight or stroke-width wins over its parent's; children inherit.
  const styleOf = (a: Record<string, string>, up: Style): Style => {
    const number = (name: string, inherited: number) => attr(a, name) ?? inherited;
    const tool = inkOf(a.ink ?? a["data-ink"]) ?? up.ink;
    const weight = weightOf(a.weight) ?? (attr(a, "stroke-width") === undefined ? up.weight : null);
    const style: Style = {
      fill: a.fill ?? up.fill, stroke: a.stroke ?? up.stroke, strokeWidth: number("stroke-width", weight ? widthOf(tool, weight) : up.strokeWidth),
      opacity: up.opacity * number("opacity", 1), fillOpacity: number("fill-opacity", up.fillOpacity), strokeOpacity: number("stroke-opacity", up.strokeOpacity),
      ink: tool, weight, named: up.named || !!inkOf(a.ink ?? a["data-ink"]), sway: a.sway === undefined ? up.sway : !/^(false|0|no|off)$/i.test(a.sway), dash: a["stroke-dasharray"] === undefined ? up.dash : numbers(a["stroke-dasharray"]), matrix: a.transform ? multiply(up.matrix, transformOf(a.transform)) : up.matrix,
      fontSize: number("font-size", up.fontSize), anchor: a["text-anchor"] ?? up.anchor, bold: a["font-weight"] ? /bold|[6-9]00/.test(a["font-weight"]) : up.bold, mask: up.mask, clip: up.clip,
    };
    const worn = maskOf(a.mask);
    if (worn) style.mask = [...up.mask, ...worn.erasers.map((e) => ({ points: e.points.map((p) => apply(style.matrix, p)), reach: e.reach * scaleOf(style.matrix) }))];
    const kept = clips.get(idOfUrl(a["clip-path"]));
    if (kept?.rings.length) style.clip = [...up.clip, kept.rings.map((r) => r.map((p) => apply(style.matrix, p)))];
    return style;
  };
  // A shape's marks: its pattern tiles, its fill, then its outline.
  const draw = (tag: string, a: Record<string, string>, style: Style, depth = 0) => {
    const own = shapesOf(tag, a), shapes = own.map((s) => ({ ...s, points: s.points.map((p) => apply(style.matrix, p)) }));
    if (!shapes.length) return;
    const pattern = tag === "line" || depth > 2 ? undefined : patterns.get(idOfUrl(style.fill));
    if (pattern) tile(pattern, own, shapes, style, depth);
    const n = (name: string) => attr(a, name) ?? 0;
    const fill = tag === "line" ? null : paint(style, "fill");
    // A shape is an outline unless it names a fill. One naming neither draws in black; fill="none" alone draws nothing.
    const stroke = style.strokeWidth > 0 ? paint(style, "stroke") ?? (!style.fill ? colorOf("black", style.opacity * style.strokeOpacity) : null) : null;
    // Every ink draws by hand unless sway="false" straightens it.
    const { ink, sway } = style;
    // A round fill is one dot of ink as wide as the shape; a long ellipse is filled like any area.
    const r = tag === "circle" ? [n("r"), n("r")] : tag === "ellipse" ? [n("rx"), n("ry")] : null;
    // A masked circle is filled as an area, so its holes cut rows.
    const { mask: cut, clip } = style;
    if (fill && r && !cut.length && Math.max(...r) <= Math.min(...r) * 1.3) {
      const [cx, cy] = [n("cx"), n("cy")], half = Math.abs(r[0]! - r[1]!) / 2 + 0.01, wide = r[0]! >= r[1]!;
      marks.push({ points: [apply(style.matrix, wide ? [cx - half, cy] : [cx, cy - half]), apply(style.matrix, wide ? [cx + half, cy] : [cx, cy + half])], ink: "monoline", color: fill, width: 2 * Math.min(...r) * scaleOf(style.matrix), sway, drop: shapes, part, cut, clip });
    // A fill uses the agent's ink when solid, else the pen: see-through rows overlap into stripes.
    } else if (fill) marks.push({ shapes, color: fill, sway, ink: style.named && SOLID.has(ink) ? ink : "monoline", part, cut, clip });
    if (stroke) for (const s of shapes) marks.push({ points: s.closed ? [...s.points, s.points[0]!] : s.points, ink, color: stroke, width: style.strokeWidth * scaleOf(style.matrix), sway, dash: style.dash.map((d) => d * scaleOf(style.matrix)), part, cut, clip });
  };
  // Pattern tiles cover the shape's box and are cut to the shape, so lines on a tile's edge meet the next tile.
  const tile = (p: { a: Record<string, string>; body: RegExpExecArray[] }, own: Shape[], shapes: Shape[], style: Style, depth: number) => {
    const n = (name: string) => attr(p.a, name) ?? 0, box = boundsOf(own.map((s) => s.points)), byBox = p.a.patternunits !== "userSpaceOnUse";
    const [bw, bh] = byBox ? [box.maxX - box.minX, box.maxY - box.minY] : [1, 1], [ox, oy] = byBox ? [box.minX, box.minY] : [0, 0];
    const x = ox + n("x") * bw, y = oy + n("y") * bh, w = n("width") * bw, h = n("height") * bh;
    const area = shapes.filter((s) => s.points.length > 2).map((s) => s.points);
    if (!(w > 0 && h > 0) || !area.length) return;
    const place = transformOf(p.a.patterntransform ?? ""), back = invert(place);
    const span = boundsOf([([[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]] as Point[]).map((c) => apply(back, c))]);
    const [i0, i1, j0, j1] = [Math.floor((span.minX - x) / w), Math.ceil((span.maxX - x) / w), Math.floor((span.minY - y) / h), Math.ceil((span.maxY - y) / h)];
    if ((i1 - i0) * (j1 - j0) > TILES) throw TOO_HEAVY;
    for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) {
      const m = multiply(style.matrix, multiply(place, [1, 0, 0, 1, x + i * w, y + j * h]));
      const groups: Style[] = [{ ...style, fill: "", stroke: "none", fillOpacity: 1, strokeOpacity: 1, dash: [], matrix: m, clip: [...style.clip, area] }];
      for (const [, closing, rawTag, attrs, selfClosing] of p.body) {
        const tag = rawTag!.toLowerCase();
        if (tag === "g") { if (closing) groups.length > 1 && groups.pop(); else if (!selfClosing) groups.push(styleOf(attrsOf(attrs!), groups.at(-1)!)); continue; }
        if (closing || !SHAPES.has(tag)) continue;
        const a = attrsOf(attrs!);
        draw(tag, a, styleOf(a, groups.at(-1)!), depth + 1);
      }
    }
  };
  for (const found of svg.matchAll(TAG)) {
    const [whole, closing, rawTag, rawAttrs, selfClosing] = found;
    const tag = rawTag!.toLowerCase();
    if (pen && !hidden) print(svg.slice(read, found.index));
    read = found.index + whole.length;
    if (closing) { if (HIDDEN.has(tag)) hidden = Math.max(0, hidden - 1); else if (CONTAINERS.has(tag)) { stack.length > 1 && stack.pop(); if (tag === "text") pen = null; else if (tag !== "tspan" && open.at(-1)?.tag === tag) open.pop(); } continue; }
    if (HIDDEN.has(tag)) { if (!selfClosing) hidden++; continue; }
    if (hidden) continue;
    const a = attrsOf(rawAttrs!);
    const style = styleOf(a, stack[stack.length - 1]!);
    if (tag === "text") begin(through(found.index, whole, tag, !!selfClosing), rawAttrs!);
    else if (tag === "g" || tag === "a" || tag === "svg") { if (!selfClosing) open.push({ tag, raw: whole, id: idOf(rawAttrs!) }); }
    else if (SHAPES.has(tag)) begin(through(found.index, whole, tag, !!selfClosing), rawAttrs!);
    if (tag === "text" || tag === "tspan") {
      const at = (name: string) => attr(a, name);
      const start: Point = tag === "text" ? [0, 0] : pen ?? [0, 0];
      fresh = tag === "text" || at("x") !== undefined;
      pen = selfClosing ? null : [(at("x") ?? start[0]) + (at("dx") ?? 0), (at("y") ?? start[1]) + (at("dy") ?? 0)];
    }
    if (CONTAINERS.has(tag)) { if (!selfClosing) stack.push(style); continue; }
    if (SHAPES.has(tag)) draw(tag, a, style);
  }
  if (!marks.length && !labels.length) throw new EditRefused("The svg draws nothing: it needs path, line, polyline, polygon, rect, circle, ellipse or text elements.");

  // The page grows to hold everything, so a line on its bottom edge shows whole.
  const painted = [
    ...marks.map((m) => ("shapes" in m ? around(m.shapes.map((s) => s.points), 0) : around([m.points], nibWidth(m.ink, m.width) / 2 + EDGE))),
    ...labels.map((l) => { const long = l.text.length * l.size * 0.55, left = l.at[0] - anchorShift(l.anchor, long); return around([[[left, l.at[1] - l.size], [left + long, l.at[1] + l.size * 0.3]]], 0); }),
  ];
  const height = Math.ceil(Math.max(1, boundsOf(painted).maxY));
  // Every point counts against one budget, so a heavy svg stops before it takes the memory.
  let budget = MOST;
  const spend = (n: number) => { if (capped && !((budget -= n) >= 0)) throw TOO_HEAVY; };
  // Strokes as painted, each opaque area noting which lie under it.
  const drawn: (StrokeInput & { sway?: boolean; part: number; cut: Eraser[]; clip: Point[][][] })[] = [], covers: { from: number; area: Shape[]; box: ReturnType<typeof boundsOf> }[] = [];
  const boxOf = (m: Mark) => { const a = "shapes" in m ? m.shapes : m.drop; return a && m.color[3] >= 1 ? boundsOf(a.map((s) => s.points)) : null; };
  for (const [k, given] of marks.entries()) {
    // A dot partly covered by an opaque area is filled as an area, so only the covered part is cut.
    const box = "points" in given && given.drop ? boxOf(given) : null;
    const covered = box && marks.slice(k + 1).some((o) => { const b = boxOf(o); return b && b.minX < box.maxX && b.maxX > box.minX && b.minY < box.maxY && b.maxY > box.minY; });
    const m: Mark = covered && "points" in given ? { shapes: given.drop!, color: given.color, sway: given.sway, ink: given.ink, part: given.part, cut: given.cut, clip: given.clip } : given;
    const area = "shapes" in m ? m.shapes : m.drop;
    if (area && m.color[3] >= 1) covers.push({ from: drawn.length, area, box: boundsOf(area.map((s) => s.points)) });
    if ("points" in m) {
      const { drop, dash = [], ...line } = m, width = nibWidth(m.ink, m.width);
      for (const run of dashed(m.points, dash, width, spend)) drawn.push({ ...line, points: resample(run, STEP * coarse, spend), width });
      continue;
    }
    const { shapes } = m;
    // Row width follows the area's thickness: its size over its outline, half a circle's radius.
    let size = 0, outline = 0;
    for (const s of shapes) s.points.forEach((p, i) => { const q = s.points[(i + 1) % s.points.length]!; size += (p[0] * q[1] - q[0] * p[1]) / 2; outline += Math.hypot(q[0] - p[0], q[1] - p[1]); });
    // A fill is colored side to side with the shape's own tool.
    const ink = m.ink, width = nibWidth(ink, Math.max(1, Math.min(FILL_MAX * coarse, Math.abs(size) / (outline || 1))));
    const paint = (points: Point[], wide: number) => drawn.push({ points, ink, color: m.color, width: wide, sway: m.sway, part: m.part, cut: m.cut, clip: m.clip });
    for (const points of fillRows(shapes, width, spend, FILL_STEP * coarse)) paint(points, width);
    // The edge is closed first by a thin, dense lap that keeps corners sharp, each next lap twice as wide until the rows.
    const edges = edgesOf(shapes), inside = ([x, y]: Point) => spansAt(edges, y).some(([from, to]) => x >= from && x <= to);
    for (const s of shapes) for (let by = 0, w = 1; by < width; by += w * PITCH, w *= 2) for (const run of inset(s.points, by + w / 2, inside)) paint(resample(run, STEP * coarse, spend), nibWidth(ink, w));
    // Each hole is closed the same way from its edge outward.
    for (const e of m.cut) for (let by = 0, w = 1; by < width; by += w * PITCH, w *= 2) {
      const ring = eraserRing(e, by + w / 2 + 0.01), runs: Point[][] = [[]];
      for (const p of [...ring, ring[0]!]) if (inside(p)) runs.at(-1)!.push(p); else if (runs.at(-1)!.length) runs.push([]);
      for (const run of runs) if (run.length > 1) paint(resample(run, STEP * coarse, spend), nibWidth(ink, w));
    }
  }
  // Cuts away what a later area covers or a mask erases, so see-through ink never shows it, then sways the drawing. Only areas over a stroke's own box can cut it.
  const over = (a: ReturnType<typeof boundsOf>, b: ReturnType<typeof boundsOf>) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
  const out: Drawn["strokes"] = drawn.flatMap(({ sway: hand, cut, clip, ...stroke }, i) => [...covers.filter((c) => c.from > i && over(c.box, boundsOf([stroke.points]))).map((c) => shrunk(c.area, c.from, stroke.width / 2)), ...cut.map((e) => grown(e, stroke.width / 2)), ...clip.map((rings) => outside(rings, stroke.width / 2))]
    .reduce((runs, cover) => runs.flatMap((run) => uncovered(run, cover)), [stroke.points])
    .map((points) => ({ ...stroke, points: hand ? points.map(drift) : points })));
  // A text box sits on the label's baseline, wider than its words so a line never wraps, extending from its anchor by its alignment.
  const texts: Drawn["texts"] = labels.map((l) => {
    const [x, y] = l.at, size = l.size;
    const width = l.text.length * size * 0.65 + 48;
    return { text: l.text, anchor: l.anchor, x: x - anchorShift(l.anchor, width), y: y - size * 0.95, width, height: size * 1.2, font: FONT, family: FAMILY, size, color: l.color, part: l.part };
  });
  return { strokes: out, texts, parts, height, dark, ...(look && { look }), ...(brief && { brief }) };
}

// A stroke as an svg path within a third of a point: lines where straight, cubic curves elsewhere, corners kept.
const pathOf = (points: Point[]) => `M${points[0]!.map(round).join(",")}${fit(points, toward(points, 0, 1), toward(points, points.length - 1, -1)).map((c) => (c.length === 1 ? "L" : "C") + c.map((p) => p.map(round).join(",")).join(" ")).join("")}`;
// A stroke's direction at a point, averaged over a few to smooth hand jitter.
const toward = (points: Point[], at: number, step: 1 | -1, reach = 3): Point => {
  const a = points[at]!, b = points[Math.min(points.length - 1, Math.max(0, at + step * reach))]!, span = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / span, (b[1] - a[1]) / span];
};
// Schneider's curve fitting: one least-squares curve, refined a few times, split at the farthest point when it misses.
function fit(points: Point[], out: Point, back: Point): Point[][] {
  const a = points[0]!, z = points.at(-1)!, dx = z[0] - a[0], dy = z[1] - a[1], span = Math.hypot(dx, dy);
  const off = ([x, y]: Point) => { const t = span ? Math.min(1, Math.max(0, ((x - a[0]) * dx + (y - a[1]) * dy) / span ** 2)) : 0; return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t); };
  if (points.every((p) => off(p) <= 0.3)) return [[z]];
  let length = 0;
  let ts = points.map((p, i) => (length += i ? Math.hypot(p[0] - points[i - 1]![0], p[1] - points[i - 1]![1]) : 0)).map((l) => l / length);
  const cross = out[0] * back[0] + out[1] * back[1];
  let worst = 1;
  for (let turn = 0; turn < 6; turn++) {
    let aa = 0, ab = 0, bb = 0, ra = 0, rb = 0;
    points.forEach((p, i) => {
      const t = ts[i]!, u = 1 - t, b1 = 3 * u * u * t, b2 = 3 * u * t * t, x = p[0] - a[0] * (u ** 3 + b1) - z[0] * (b2 + t ** 3), y = p[1] - a[1] * (u ** 3 + b1) - z[1] * (b2 + t ** 3);
      aa += b1 * b1; bb += b2 * b2; ab += b1 * b2 * cross; ra += b1 * (out[0] * x + out[1] * y); rb += b2 * (back[0] * x + back[1] * y);
    });
    const det = aa * bb - ab * ab;
    let p = (ra * bb - rb * ab) / det, q = (aa * rb - ab * ra) / det;
    if (!(p > 0 && q > 0 && p < length && q < length)) p = q = length / 3;
    const b: Point = [a[0] + out[0] * p, a[1] + out[1] * p], c: Point = [z[0] + back[0] * q, z[1] + back[1] * q];
    let far = 0;
    ts = points.map(([x, y], i) => {
      const t = ts[i]!, u = 1 - t;
      const on = (k: 0 | 1) => u ** 3 * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t ** 3 * z[k];
      const speed = (k: 0 | 1) => 3 * u * u * (b[k] - a[k]) + 6 * u * t * (c[k] - b[k]) + 3 * t * t * (z[k] - c[k]);
      const bend = (k: 0 | 1) => 6 * u * (c[k] - 2 * b[k] + a[k]) + 6 * t * (z[k] - 2 * c[k] + b[k]);
      const ex = on(0) - x, ey = on(1) - y, d = Math.hypot(ex, ey), slope = speed(0) ** 2 + speed(1) ** 2 + ex * bend(0) + ey * bend(1);
      if (d > far && i && i < points.length - 1) { far = d; worst = i; }
      return slope > 0 ? Math.min(1, Math.max(0, t - (ex * speed(0) + ey * speed(1)) / slope)) : t;
    });
    if (far <= 0.3) return [[b, c, z]];
  }
  let before = toward(points, worst, -1), after = toward(points, worst, 1);
  // A smooth join runs straight through; a corner keeps both its directions.
  if (before[0] * after[0] + before[1] * after[1] < -0.5) { const x = after[0] - before[0], y = after[1] - before[1], l = Math.hypot(x, y); after = [x / l, y / l]; before = [-x / l, -y / l]; }
  return [...fit(points.slice(0, worst + 1), out, before), ...fit(points.slice(worst), after, back)];
}
const hex = (c: number[]) => `#${c.slice(0, 3).map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
const round = (n: number) => Math.round(n * 10) / 10;
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const rgba = (c: Color) => `rgba(${c.slice(0, 3).map((v) => Math.round(v * 255)).join(",")},${c[3].toFixed(2)})`;
// A record's id as the agent sees it: eight hex digits of its uuid.
const short = (record: string) => record.slice(2, 10);
// An element's text with even spacing, so a copy with other spacing is the same element.
const normal = (fragment: string) => fragment.replace(/\s+/g, " ").replace(/\s*(\/?>)\s*/g, "$1").trim();
type Box = { text: string; anchor: "start" | "middle" | "end"; x: number; y: number; width: number; size: number; color: Color };

/** A drawing ready to attach: its stroke file, size and picture. In the picture a stroke in one place is a dot and text lies under strokes, as Notes paints it. */
function paperOf(bytes: Uint8Array, strokes: StrokeInput[], texts: Box[], height: number, dark = false): Paper {
  const boxes = texts.map((t): Point[] => [[t.x, t.y], [t.x + t.width, t.y + t.size * 1.2]]);
  // Notes shows the drawing cut to this box, so it takes in each line's width.
  const { minX, minY, maxX, maxY } = boundsOf([...strokes.map((s) => around([s.points], s.width / 2 + EDGE)), ...boxes]);
  const tall = Math.ceil(height);
  // Dark mode as Notes shows it: its gray paper, every color turned over.
  const draw = (paint: (c: Color) => Color, bg: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${tall}" width="${CANVAS}" height="${tall}"><rect width="100%" height="100%" fill="${bg}"/>${texts.map((t) => `<text x="${(t.x + anchorShift(t.anchor, t.width)).toFixed(1)}" text-anchor="${t.anchor}" y="${(t.y + t.size * 0.95).toFixed(1)}" font-family="${FAMILY}" font-size="${t.size.toFixed(1)}" fill="${rgba(paint(t.color))}">${escape(t.text)}</text>`).join("")}${strokes.map((s) => (s.points.every((p) => Math.hypot(p[0] - s.points[0]![0], p[1] - s.points[0]![1]) < 0.5) ? `<circle cx="${s.points[0]![0].toFixed(1)}" cy="${s.points[0]![1].toFixed(1)}" r="${(s.width / 2).toFixed(1)}" fill="${rgba(paint(s.color))}"/>` : `<polyline points="${s.points.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")}" fill="none" stroke="${rgba(paint(s.color))}" stroke-width="${s.width.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`)).join("")}</svg>`;
  const picture = draw((c) => c, "white");
  return {
    bytes, width: CANVAS, height: tall,
    bounds: { x: Math.floor(minX), y: Math.floor(minY), width: Math.ceil(maxX - minX), height: Math.ceil(maxY - minY) },
    picture, view: dark ? draw(flip, "#1e1e1e") : picture,
  };
}

/** An element the agent drew, with the records drawing it made, kept under the drawing's id. */
type KeptPart = { id: string; fragment: string; records: string[] };
/** What the service keeps of the elements it drew in one drawing. */
export type KeptDrawing = { parts: KeptPart[]; dark?: boolean; look?: string; brief?: string };

// The parts drawn here with the records each made; parts of one id join.
function keepParts(d: Drawn, strokeRecords: (string | undefined)[], textRecords: (string | undefined)[], old = new Map<string, KeptPart>()): KeptPart[] {
  const records = d.parts.map((): string[] => []);
  d.strokes.forEach((s, i) => strokeRecords[i] && records[s.part]!.push(strokeRecords[i]!));
  d.texts.forEach((t, i) => textRecords[i] && records[t.part]!.push(textRecords[i]!));
  const byId = new Map<string, KeptPart>();
  d.parts.forEach((p, i) => {
    // An unchanged part keeps its records, in its new place in the svg.
    const same = p.id ? old.get(p.id) : undefined;
    if (same) return void byId.set(same.id, same);
    const mine = records[i]!;
    if (!mine.length) return;
    const id = p.id!, fragment = p.fragment;
    const got = byId.get(id);
    if (got) { got.fragment += fragment; got.records.push(...mine); } else byId.set(id, { id, fragment, records: [...mine] });
  });
  return [...byId.values()];
}


/** A new drawing from the agent's svg, and what to keep of its elements. */
export function newDrawing(svg: string, id: string): { paper: Paper; kept: KeptDrawing } {
  const d = fitted(svg);
  const built = buildPaperAsset({ id, width: CANVAS, height: d.height, strokes: d.strokes, texts: d.texts });
  return { paper: paperOf(built.bytes, d.strokes, d.texts, d.height, d.dark), kept: { parts: keepParts(d, built.items, built.texts), ...(d.dark && { dark: true }), ...(d.look && { look: d.look }), ...(d.brief && { brief: d.brief }) } };
}

/**
 * A drawing as the agent reads it, in canvas points with its id on the svg: the agent's own elements as written while
 * all their records remain, other strokes as paths, strokes moved together as a group, text boxes as text. Returns the
 * svg and the records behind each element id.
 */
export function drawingSvg(id: string, read: PaperRead, kept: KeptDrawing | null): { svg: string; records: Map<string, string[]> } {
  const present = new Set([...read.items.map((i) => i.id), ...read.texts.map((t) => t.id)]);
  const owner = new Map<string, KeptPart>();
  // Kept parts stand in the order the agent wrote them.
  const order = new Map<KeptPart, number>();
  for (const p of kept?.parts ?? []) if (p.records.every((r) => present.has(r))) { order.set(p, order.size); for (const r of p.records) owner.set(r, p); }
  const lines: { text: string; place?: number }[] = [], records = new Map<string, string[]>();
  // The file lists text boxes apart from strokes, so the agent's go back in the order it wrote them.
  const show = (record: string, line: (id: string) => string, box = false) => {
    const p = owner.get(record);
    if (p && records.has(p.id)) return;
    const place = p && order.get(p);
    const next = box && place !== undefined ? lines.findIndex((l) => l.place !== undefined && l.place > place) : -1;
    lines.splice(next < 0 ? lines.length : next, 0, { text: p ? p.fragment : line(short(record)), place });
    records.set(p ? p.id : short(record), p ? p.records : [record]);
  };
  // A drawing made for dark mode reads in the colors the user sees there.
  const seen = (c: Color) => (kept?.dark ? flip(c) : c);
  const path = (s: StrokeInput, id?: string) => `<path${id ? ` id="${id}"` : ""} d="${pathOf(s.points)}" fill="none" stroke="${hex(seen(s.color))}" stroke-width="${round(s.width)}"${s.color[3] < 1 ? ` stroke-opacity="${round(s.color[3])}"` : ""} ink="${s.ink}"/>`;
  for (const item of read.items) show(item.id, (sid) => (item.strokes.length === 1 ? path(item.strokes[0]!, sid) : `<g id="${sid}">${item.strokes.map((s) => path(s)).join("")}</g>`));
  for (const t of read.texts) show(t.id, (sid) => `<text id="${sid}" x="${round(t.x + anchorShift(t.anchor, t.width))}" y="${round(t.y + t.size * 0.95)}" font-size="${round(t.size)}" text-anchor="${t.anchor}" fill="${hex(seen(t.color))}">${escape(t.text)}</text>`, true);
  const bottom = Math.max(read.height, ...read.items.flatMap((i) => i.strokes.flatMap((s) => s.points.map((p) => p[1] + s.width))), ...read.texts.map((t) => t.y + t.size * 1.2));
  return { svg: [`<svg xmlns="http://www.w3.org/2000/svg" id="${id}"${kept?.dark ? ' mode="dark"' : ""}${kept?.look ?? ""} viewBox="0 0 ${CANVAS} ${Math.ceil(bottom)}">`, ...(kept?.brief ? [kept.brief] : []), ...nest(lines.flatMap((l) => top(l.text))), "</svg>"].join("\n"), records };
}

// An svg's top-level elements, each with all it holds.
function top(svg: string): string[] {
  const out: string[] = [];
  let depth = 0, from = 0;
  for (const m of svg.matchAll(TAG)) {
    if (!depth) from = m.index;
    depth += m[1] ? -1 : m[4] ? 0 : 1;
    if (!depth) out.push(svg.slice(from, m.index + m[0].length));
  }
  return out;
}
// Neighbours in the same group share one, so each group opens once.
function nest(elements: string[]): string[] {
  const out: string[] = [];
  for (const e of elements) {
    const open = /^<g\b[^>]*>/.exec(e)?.[0], last = out.at(-1);
    if (open && last?.startsWith(open) && e.endsWith("</g>") && last.endsWith("</g>")) out[out.length - 1] = open + nest([...top(last.slice(open.length, -4)), ...top(e.slice(open.length, -4))]).join("") + "</g>";
    else out.push(e);
  }
  return out;
}

// What each svg element paints: its strokes as cut by shapes over it, and its text boxes. A shape uncovered by a move counts as changed and is redrawn whole.
const paintById = (d: Drawn) => {
  const out = new Map<string, string>();
  const add = (part: number, what: unknown) => { const pid = d.parts[part]!.id; if (pid) out.set(pid, (out.get(pid) ?? "") + JSON.stringify(what)); };
  for (const p of d.parts) if (p.id) out.set(p.id, (out.get(p.id) ?? "") + normal(p.fragment));
  for (const { part, points, ...rest } of d.strokes) add(part, [rest, points.map(([x, y]) => [Math.round(x * 10), Math.round(y * 10)])]);
  for (const { part, ...box } of d.texts) add(part, box);
  return out;
};

/**
 * Writes the agent's svg into an existing drawing: an unchanged element keeps its records, a removed one is erased, a
 * new or changed one is drawn in its place, all under the service's `replica`.
 */
export function redraw(asset: Uint8Array, id: string, svg: string, kept: KeptDrawing | null, replica: Uint8Array): { paper: Paper; kept: KeptDrawing } {
  const read = readPaper(asset);
  if (!read) throw new EditRefused("This drawing holds strokes the service cannot read, so it stays as it is. To add to it, draw a new <svg> with no id.");
  const now = drawingSvg(id, read, kept);
  let before = new Map<string, string>();
  try { before = paintById(drawSvg(now.svg, false)); } catch (e) { if (!(e instanceof EditRefused)) throw e; }
  const next = fitted(svg), after = paintById(next);
  const same = (pid: string | undefined): pid is string => pid !== undefined && now.records.has(pid) && before.get(pid) === after.get(pid);
  // A part's strokes go in the canvas list and its text boxes in the drawing's.
  const boxes = new Set(read.texts.map((t) => t.id)), placed = { strokes: new Set<string>(), texts: new Set<string>() };
  const once = (pid: string, kind: "strokes" | "texts") => (placed[kind].has(pid) ? [] : (placed[kind].add(pid), now.records.get(pid)!.filter((r) => boxes.has(r) === (kind === "texts"))));
  // Back to front as in the svg: kept elements by their records, new strokes and text boxes to write.
  const items: (string | StrokeInput)[] = [], at: number[] = [];
  next.strokes.forEach((s, i) => { const pid = next.parts[s.part]!.id; if (same(pid)) items.push(...once(pid, "strokes")); else { at[i] = items.length; const { part: _, ...stroke } = s; items.push(stroke); } });
  const texts: (string | TextInput)[] = [], textAt: number[] = [];
  next.texts.forEach((t, i) => { const pid = next.parts[t.part]!.id; if (same(pid)) texts.push(...once(pid, "texts")); else { textAt[i] = texts.length; const { part: _, ...box } = t; texts.push(box); } });
  const done = editPaper(asset, { items, texts, height: next.height }, replica, id);
  const after2 = readPaper(done.bytes);
  if (!after2) throw new Error("edited drawing does not read back");
  const left = new Map((kept?.parts ?? []).filter((p) => same(p.id) && (placed.strokes.has(p.id) || placed.texts.has(p.id))).map((p) => [p.id, p]));
  const parts = keepParts(next, next.strokes.map((_, i) => (at[i] === undefined ? undefined : done.items[at[i]!])), next.texts.map((_, i) => (textAt[i] === undefined ? undefined : done.texts[textAt[i]!])), left);
  const strokes = after2.items.flatMap((i) => i.strokes);
  return { paper: paperOf(done.bytes, strokes, after2.texts, Math.max(after2.height, next.height), next.dark), kept: { parts, ...(next.dark && { dark: true }), ...(next.look && { look: next.look }), ...((next.brief ?? kept?.brief) && { brief: next.brief ?? kept?.brief }) } };
}
