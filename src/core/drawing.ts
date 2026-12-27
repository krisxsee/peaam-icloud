import { buildPaperAsset, editPaper, INKS, nibWidth, readPaper, type Ink, type PaperRead, type Placed, type StrokeInput, type TextInput } from "../apple/codec/paperBundle";
import { EditRefused } from "./edit";
import { decodeEntities } from "./text";

/** A drawing ready to attach: stroke file, canvas size, the box around its strokes, an svg picture, and the photos and shapes that picture lacks. */
export type Paper = { bytes: Uint8Array; width: number; height: number; bounds: { x: number; y: number; width: number; height: number }; picture: string; placed: Placed[]; newerInks: boolean };

type Point = [number, number];
type Matrix = [number, number, number, number, number, number];
type Color = [number, number, number, number];
type Shape = { points: Point[]; closed: boolean };
/** A filled area. `odd` leaves out what its outlines cover an even number of times; else only opposite outlines make holes. */
type Area = { shapes: Shape[]; odd: boolean };
/** What ink stays inside: any of these areas, or up to `slack` points past their edge. `tile` marks a pattern's own shape. */
type Clip = { areas: Area[]; slack: number; tile?: boolean };
/** What a shape draws: an outline of a set width, or a filled area. */
type Mark = ({ points: Point[]; ink: Ink; color: Color; width: number; sway: boolean; dash?: number[] } | (Area & { color: Color; sway: boolean; ink: Ink })) & { part: number; cut: Eraser[]; clip: Clip[] };
/** A dark part of a mask: an area, or a line with the half width it erases on each side. */
type Eraser = { points: Point[]; reach: number };
type Style = { fill: string; stroke: string; strokeWidth: number; opacity: number; fillOpacity: number; strokeOpacity: number; ink: Ink; weight: Weight | null; sway: boolean; dash: number[]; matrix: Matrix; fontSize: number; anchor: string; baseline: string; odd: boolean; tips: [string, string]; mask: Eraser[]; clip: Clip[] };

/** The width of an Apple Notes drawing canvas, in points. */
export const CANVAS = 768;
const STEP = 3; // points between samples along an outline; Notes smooths the rest
const FILL_STEP = 12; // points between samples along a fill row, which is straight
const FILL_MAX = 10; // widest fill row
// Labels use Notes' handwriting font, its family and PostScript names captured from Notes text boxes.
const FAMILY = "Bradley Hand", FONT = "BradleyHandITCTT-Bold";
const SWAY = 1.2; // points the paper drifts at most under a swaying drawing
const EDGE = 4; // points of paper kept past a line's outer side, room for its sway and grain
const PITCH = 0.75; // row spacing as a share of row width; the overlap hides the seams
const LONGEST = 1500; // points in one fill stroke; the rows after start another
const MOST = 100_000; // points in one drawing
const READ = 1_000_000; // points taken from one svg, each copy of a shape, mask and clip path counted
const TILES = 10_000; // pattern tiles in one drawing
const LONG = 16_000_000; // characters in an svg with its copies written out

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m: Matrix, [x, y]: Point): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
const invert = ([a, b, c, d, e, f]: Matrix): Matrix => { const k = a * d - b * c || 1; return [d / k, -b / k, -c / k, a / k, (c * f - d * e) / k, (b * e - a * f) / k]; };
const numbers = (text: string) => (text.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ?? []).map(Number).filter(Number.isFinite);
// An element's first number in attribute `name`, a percent as a share of `whole`, ems of the text's size; none when it holds no number.
const attr = (a: Record<string, string>, name: string, whole = 1, em = 16) => {
  const value = a[name] ?? "", n = numbers(value)[0];
  return n === undefined ? n : /%\s*$/.test(value) ? (n / 100) * whole : /em\s*$/.test(value) ? n * em : n;
};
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
const clamp = (n: number, low: number, high: number) => Math.min(Math.max(n, low), high);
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

/** Counts points against a budget before they are made. */
type Spend = (n: number) => void;
// Points along a curve from `from`, their count set by its rough length.
function curve(from: Point, hull: Point[], at: (t: number) => Point, out: Point[], spend: Spend) {
  let length = 0;
  [from, ...hull].forEach((p, i, all) => { if (i) length += Math.hypot(p[0] - all[i - 1]![0], p[1] - all[i - 1]![1]); });
  const n = Math.max(8, Math.min(200, Math.ceil(length / 2)));
  spend(n);
  for (let i = 1; i <= n; i++) out.push(at(i / n));
}

// An SVG arc as its centre form, per the SVG implementation notes.
function arc(from: Point, rx: number, ry: number, turn: number, large: boolean, sweep: boolean, to: Point, out: Point[], spend: Spend) {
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
  spend(n);
  for (let i = 1; i < n; i++) {
    const a = start + (span * i) / n;
    out.push([cx + rx * Math.cos(a) * cos - ry * Math.sin(a) * sin, cy + rx * Math.cos(a) * sin + ry * Math.sin(a) * cos]);
  }
  out.push(to);
}

/** The shapes of an SVG path: every command, absolute and relative, one shape per move. */
function pathShapes(d: string, spend: Spend): Shape[] {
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
      curve(from, [a, b, p], (t) => { const u = 1 - t; return [u ** 3 * from[0] + 3 * u * u * t * a[0] + 3 * u * t * t * b[0] + t ** 3 * p[0], u ** 3 * from[1] + 3 * u * u * t * a[1] + 3 * u * t * t * b[1] + t ** 3 * p[1]]; }, points, spend);
      control = b; at = p;
    } else if (c === "Q" || c === "T") {
      const a = c === "Q" ? point() : mirror(), p = point();
      curve(from, [a, p], (t) => { const u = 1 - t; return [u * u * from[0] + 2 * u * t * a[0] + t * t * p[0], u * u * from[1] + 2 * u * t * a[1] + t * t * p[1]]; }, points, spend);
      control = a; at = p;
    } else if (c === "A") {
      const rx = num(), ry = num(), turn = num(), large = flag(), sweep = flag(), p = point();
      arc(from, rx, ry, turn, large, sweep, p, points, spend);
      at = p;
    } else break;
    last = c;
  }
  return shapes.filter((s) => s.points.length > 1);
}

const ellipse = (cx: number, cy: number, rx: number, ry: number, spend: Spend): Shape[] =>
  rx > 0 && ry > 0 ? pathShapes(`M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}Z`, spend) : [];

function shapesOf(tag: string, a: Record<string, string>, spend: Spend): Shape[] {
  const n = (name: string) => attr(a, name) ?? 0;
  if (tag === "path") return pathShapes(a.d ?? "", spend);
  if (tag === "line") return [{ points: [[n("x1"), n("y1")], [n("x2"), n("y2")]], closed: false }];
  if (tag === "circle") return ellipse(n("cx"), n("cy"), n("r"), n("r"), spend);
  if (tag === "ellipse") return ellipse(n("cx"), n("cy"), n("rx"), n("ry"), spend);
  if (tag === "polyline" || tag === "polygon") {
    const v = numbers(a.points ?? ""), points: Point[] = [];
    for (let i = 0; i + 1 < v.length; i += 2) points.push([v[i]!, v[i + 1]!]);
    return points.length > 1 ? [{ points, closed: tag === "polygon" }] : [];
  }
  const x = n("x"), y = n("y"), w = n("width"), h = n("height");
  if (!(w > 0 && h > 0)) return [];
  const rx = Math.min(a.rx ? n("rx") : n("ry"), w / 2), ry = Math.min(a.ry ? n("ry") : n("rx"), h / 2);
  if (!rx || !ry) return [{ points: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], closed: true }];
  return pathShapes(`M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`, spend);
}

// A polyline with a point at least every `step`, corners kept. Each point is counted against the budget before it is made.
function resample(points: Point[], step: number, spend: Spend): Point[] {
  const out: Point[] = [points[0]!];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    spend(n);
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

// A coarser line: a point goes when it lies under `step` from the last one kept and the line has turned under `bend` since.
function thinned(points: Point[], step: number, bend: number): Point[] {
  const out = [points[0]!];
  for (let i = 1, turned = 0; i < points.length - 1; i++) {
    const a = points[i - 1]!, p = points[i]!, b = points[i + 1]!, last = out.at(-1)!;
    const ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
    turned += Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
    if (turned >= bend || Math.hypot(p[0] - last[0], p[1] - last[1]) >= step) { out.push(p); turned = 0; }
  }
  out.push(points.at(-1)!);
  return out;
}

// Cuts a line into dashes, continuing the pattern through corners. Each dash is shortened by the pen's width, so round ends leave the gap open.
function dashed(points: Point[], pattern: number[], width: number, spend: Spend): Point[][] {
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

// Where a level line crosses the edges, as the stretches inside.
function spansAt(edges: [Point, Point][], y: number, odd: boolean): [number, number][] {
  const crossings: [number, number][] = [];
  for (const [p, q] of edges) if ((p[1] <= y) !== (q[1] <= y)) crossings.push([p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]), q[1] > p[1] ? 1 : -1]);
  const spans: [number, number][] = [];
  let turns = 0, from = 0;
  for (const [x, turn] of crossings.sort((a, b) => a[0] - b[0])) {
    const next = odd ? 1 - turns : turns + turn;
    if (!turns && next) from = x; else if (turns && !next) spans.push([from, x]);
    turns = next;
  }
  return spans;
}
type Edges = { edges: [Point, Point][]; odd: boolean };
const holds = ({ edges, odd }: Edges, [x, y]: Point) => spansAt(edges, y, odd).some(([l, r]) => x > l && x < r);
// The box around every point, in one pass.
function boundsOf(lists: Point[][]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const points of lists) for (const [x, y] of points) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  return { minX, minY, maxX, maxY };
}
// Two corners of the box some points paint, `reach` past them on every side.
const around = (lists: Point[][], reach: number): Point[] => { const b = boundsOf(lists); return [[b.minX - reach, b.minY - reach], [b.maxX + reach, b.maxY + reach]]; };
const edgesOf = (shapes: Shape[]) => shapes.flatMap((s) => s.points.map((p, i): [Point, Point] => [p, s.points[(i + 1) % s.points.length]!]));
// Twice the area a ring holds, negative when it runs the other way.
const windOf = (ring: Point[]) => ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]!; return sum + p[0] * q[1] - q[0] * p[1]; }, 0);
// A closed outline without points repeated in place, which have no direction.
const ringOf = (points: Point[]) => points.filter((p, i) => { const q = points[(i + 1) % points.length]!; return p[0] !== q[0] || p[1] !== q[1]; });
// Offsets a closed outline by `r` along each corner's bisector: out when positive, in when negative, at most twice `r` at sharp corners.
function offsetRing(outline: Point[], r: number): Point[] {
  const points = ringOf(outline), at = (i: number) => points[(i + points.length) % points.length]!;
  const unit = (x: number, y: number): Point => { const d = Math.hypot(x, y) || 1; return [x / d, y / d]; };
  const area = windOf(points);
  return points.map((p, i) => {
    const u = unit(p[0] - at(i - 1)[0], p[1] - at(i - 1)[1]), v = unit(at(i + 1)[0] - p[0], at(i + 1)[1] - p[1]), n = unit(u[0] + v[0], u[1] + v[1]);
    const far = Math.min(2, 1 / Math.max(0.05, Math.hypot(u[0] + v[0], u[1] + v[1]) / 2)), k = (area > 0 ? -1 : 1) * r * far;
    return [p[0] - n[1] * k, p[1] + n[0] * k];
  });
}
/** What ink is cut by: areas it may not enter, or with `keep` may not leave. */
type Cover = { areas: Edges[]; box: ReturnType<typeof boundsOf>; keep?: boolean };
// An eraser widened by a stroke's half width, so ink stops at the hole's edge: a line becomes a band, an area grows.
function grown(eraser: Eraser, by: number): Cover {
  const ring = eraserRing(eraser, by);
  return { areas: [{ edges: edgesOf([{ points: ring, closed: true }]), odd: true }], box: boundsOf([ring]) };
}
// An area shrunk by a stroke's half width: only ink fully under it is cut, and ink clipped to it stays inside.
function shrunk(areas: Area[], by: number, keep = false): Cover {
  const all: Point[][] = [];
  return { keep, areas: areas.map(({ shapes, odd }) => {
    const rings = shapes.map((s) => s.points).filter((p) => p.length > 2), alone = rings.map((points): Edges => ({ edges: edgesOf([{ points, closed: true }]), odd: true }));
    const turns = rings.map((ring) => (odd ? 1 : Math.sign(windOf(ring)))), filled = (n: number) => (odd ? n % 2 !== 0 : n !== 0);
    const moved = rings.map((ring, i) => {
      const under = turns.reduce((n, turn, j) => (j !== i && holds(alone[j]!, ring[0]!) ? n + turn : n), 0);
      // A hole's edge moves out, any other edge in.
      return offsetRing(ring, filled(under) && !filled(under + turns[i]!) ? by : -by);
    });
    all.push(...moved);
    return { edges: edgesOf(moved.map((points) => ({ points, closed: true }))), odd };
  }), box: boundsOf(all) };
}
// The outline an eraser clears, `by` past its edge: a line's band, or its area grown.
function eraserRing({ points, reach }: Eraser, by: number): Point[] {
  const r = reach + by;
  if (points.length > 2) return offsetRing(points, r);
  const [a, b] = points as [Point, Point], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = ((b[0] - a[0]) / d) * r, uy = ((b[1] - a[1]) / d) * r;
  return [[a[0] - ux - uy, a[1] - uy + ux], [b[0] + ux - uy, b[1] + uy + ux], [b[0] + ux + uy, b[1] + uy - ux], [a[0] - ux + uy, a[1] - uy - ux]];
}
// Fills an area with back and forth rows inside the outline; where rows split or merge, a new stroke starts.
function fillRows({ shapes, odd }: Area, width: number, spend: Spend, step = FILL_STEP): Point[][] {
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
    const spans = [y - width * 0.49, y, y + width * 0.49].map((level) => spansAt(edges, level, odd)).reduce((kept, next) => kept.flatMap(([l, r]) => next.map(([m, n]): [number, number] => [Math.max(l, m), Math.min(r, n)])).filter(([l, r]) => r > l));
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

// A line's stretches outside an area painted over it, cut where it crosses the edge.
function uncovered(points: Point[], { areas, box, keep }: Cover): Point[][] {
  const runs: Point[][] = [[]], edges = areas.flatMap((a) => a.edges);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, dx = b[0] - a[0], dy = b[1] - a[1];
    const near = keep || Math.max(a[0], b[0]) >= box.minX && Math.min(a[0], b[0]) <= box.maxX && Math.max(a[1], b[1]) >= box.minY && Math.min(a[1], b[1]) <= box.maxY;
    const cuts = !near ? [] : edges.flatMap(([p, q]) => {
      const ex = q[0] - p[0], ey = q[1] - p[1], d = dx * ey - dy * ex, t = ((p[0] - a[0]) * ey - (p[1] - a[1]) * ex) / d, u = ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / d;
      return d && t > 0 && t < 1 && u >= 0 && u <= 1 ? [t] : [];
    }).sort((x, y) => x - y);
    const at = (t: number): Point => [a[0] + dx * t, a[1] + dy * t];
    [0, ...cuts].forEach((from, k) => {
      const to = cuts[k] ?? 1, middle = at((from + to) / 2), run = runs[runs.length - 1]!;
      if (near && areas.some((a) => holds(a, middle)) !== !!keep) { if (run.length) runs.push([]); }
      else run.push(...(run.length ? [] : [at(from)]), at(to));
    });
  }
  return runs.filter((r) => r.length > 1);
}

// A closed outline moved inward by `by`, so a stroke along it stays inside: one ring, or open runs where points had no room.
function inset(points: Point[], by: number, inside: (p: Point) => boolean): Point[][] {
  const ring = ringOf(points);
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
  // The longest name wins, so "pencil" beats "pen".
  return name ? INKS.filter((ink) => name.startsWith(ink)).sort((a, b) => b.length - a.length)[0] : undefined;
}
const WEIGHTS = ["thin", "medium", "thick"] as const;
type Weight = (typeof WEIGHTS)[number];
// Points each ink draws at thin, medium and thick.
const WIDTH: Record<Ink, [number, number, number]> = { pencil: [1.5, 2.5, 3.5], fountain: [2, 3, 4], pen: [2.5, 4, 7], marker: [5, 14.6, 24.7], monoline: [2, 4.5, 7], crayon: [7, 9.5, 14], watercolor: [10, 20, 40] };
const widthOf = (ink: Ink, weight: Weight) => WIDTH[ink][WEIGHTS.indexOf(weight)]!;
const weightOf = (text: string | undefined) => WEIGHTS.find((w) => w === text?.trim().toLowerCase());
// A thin pencil doodle unless the agent names another tool.
const DEFAULT: { ink: Ink; weight: Weight } = { ink: "pencil", weight: "thin" };

// Inks an older Notes lacks.
const NEWER = new Set<Ink>(["fountain", "monoline", "crayon", "watercolor"]);
// Inks that darken where strokes cross, so a fill is thin rows inside one lap.
const SEE_THROUGH = new Set<Ink>(["marker", "watercolor"]);
const SHAPES = new Set(["path", "line", "polyline", "polygon", "rect", "circle", "ellipse"]);
const HIDDEN = new Set(["defs", "clippath", "mask", "pattern", "symbol", "marker", "style", "title", "desc", "metadata", "filter", "lineargradient", "radialgradient"]);
// Definitions an element keeps beside it, so it reads back and edits as drawn.
const WORN = new Set(["mask", "clippath", "pattern", "marker"]);
// What an svg may hold that a drawing can't.
const LEFT_OUT = new Set(["image", "style", "foreignobject", "use"]);
const TAG = /<(\/)?([A-Za-z][\w:-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/)?>/g;

/** An svg element: its attributes, opening tag, place in the source and content. */
type Node = { tag: string; a: Record<string, string>; raw: string; from: number; to: number; kids: (Node | string)[] };
// An svg as a tree. A shape holds nothing drawn, so one left open ends at its tag.
function parse(svg: string): Node[] {
  const root: Node = { tag: "", a: {}, raw: "", from: 0, to: svg.length, kids: [] }, open = [root];
  let read = 0, shape: Node | undefined;
  for (const m of svg.matchAll(TAG)) {
    const tag = m[2]!.toLowerCase(), end = m.index + m[0].length, up = open.at(-1)!;
    if (m.index > read) up.kids.push(svg.slice(read, m.index));
    read = end;
    if (m[1]) {
      if (shape?.tag === tag) { shape.to = end; shape = undefined; continue; }
      const at = open.findLastIndex((n) => n.tag === tag);
      if (at > 0) open.splice(at).forEach((n, i) => (n.to = i ? m.index : end));
      continue;
    }
    const node: Node = { tag, a: attrsOf(m[3]!), raw: m[0], from: m.index, to: end, kids: [] };
    up.kids.push(node);
    if (SHAPES.has(tag)) shape = m[4] ? undefined : node;
    else if (!m[4]) { node.to = svg.length; open.push(node); }
  }
  return nodesIn(root);
}
const nodesIn = (node: Node) => node.kids.filter((k): k is Node => typeof k !== "string");
const below = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...below(nodesIn(n))]);
const byIdIn = (nodes: Node[]) => new Map(nodes.toReversed().flatMap((n) => (n.a.id ? [[n.a.id, n] as const] : [])));
const URL_ID = /url\(\s*["']?#([^"')]+)["']?\s*\)/g;
const idOfUrl = (value: string | undefined) => [...(value ?? "").matchAll(URL_ID)][0]?.[1] ?? "";
const linkedId = (n: Node) => (n.a.href ?? n.a["xlink:href"] ?? "").replace(/^#/, "");
const tagText = (tag: string, a: Record<string, string>) => `<${tag}${Object.entries(a).map(([k, v]) => ` ${k}="${v.replace(/"/g, "'")}"`).join("")}>`;

// How the root's paint reaches what it holds; its ink, weight and sway stay on it, for elements added later.
const PAINT = ["fill", "stroke", "stroke-width", "stroke-dasharray", "opacity", "fill-opacity", "stroke-opacity", "fill-rule", "font-size", "text-anchor", "dominant-baseline", "marker-start", "marker-end", "transform"];
/**
 * An svg in the few forms that draw: each copy and inner svg becomes a group, percents become points, gradients their
 * first color, and the root's paint and offset a group around its content. Also names what is left out.
 */
function plain(written: string): { root?: Node; ids: Map<string, Node>; svg: string; left: string[]; tall?: number } {
  let svg = written.replace(/<!--[\s\S]*?-->/g, "");
  const found = parse(svg).find((n) => n.tag === "svg");
  if (!found) return { ids: new Map(), svg, left: [] };
  const [vx = 0, vy = 0, vw, vh] = numbers(found.a.viewbox ?? ""), wide = vw ?? attr(found.a, "width", CANVAS) ?? CANVAS, tall = vh ?? attr(found.a, "height", CANVAS) ?? CANVAS;
  // An svg wider than the paper shrinks to fit.
  const move = `${wide > CANVAS ? `scale(${CANVAS / wide}) ` : ""}${vx || vy ? `translate(${-vx} ${-vy}) ` : ""}`, paint = Object.fromEntries(PAINT.flatMap((k) => (found.a[k] === undefined ? [] : [[k, found.a[k]!]])));
  const given = vh ?? attr(found.a, "height", 0);
  if (move) paint.transform = move + (paint.transform ?? "");
  if (Object.keys(paint).length) {
    const from = found.from + found.raw.length, inner = svg.slice(from, found.to).replace(/<\/svg\s*>\s*$/i, "");
    svg = `${found.raw}${tagText("g", paint)}${inner}</g></svg>`;
  }
  svg = svg.replace(TAG, (tag, _, name: string) => (SHAPES.has(name.toLowerCase()) || /^(use|text|tspan)$/i.test(name)
    ? tag.replace(/(\s(x|y|width|height|cx|cy|r|rx|ry|x1|x2|y1|y2)\s*=\s*["']\s*)(-?[\d.]+)%/g, (_all, head: string, key: string, n: string) => head + (Number(n) / 100) * (/^(y|h|cy|ry)/.test(key) ? tall : wide)) : tag));
  let nodes = below(parse(svg)), ids = byIdIn(nodes);
  // Copies may hold copies; one that holds itself stops here.
  for (let round = 0; round < 5; round++) {
    let out = "", read = 0;
    for (const n of nodes) {
      const target = n.tag === "use" ? ids.get(linkedId(n)) : n.tag === "svg" && n.from > nodes[0]!.from ? n : undefined;
      if (!target || n.from < read) continue;
      const { href: _h, "xlink:href": _x, x: _1, y: _2, width: _w, height: _t, viewbox: _v, xmlns: _n, style: _s, ...rest } = n.a;
      const framed = target.tag === "svg" || target.tag === "symbol", own = svg.slice(target.from + target.raw.length, target.to);
      const [bx = 0, by = 0, bw = 0, bh = 0] = numbers(framed ? target.a.viewbox ?? "" : ""), w = attr(n.a, "width", wide) ?? attr(target.a, "width", wide), h = attr(n.a, "height", tall) ?? attr(target.a, "height", tall);
      const size = bw > 0 && bh > 0 ? Math.min((w ?? bw) / bw, (h ?? bh) / bh) : 1;
      const place = `${rest.transform ?? ""} translate(${(attr(n.a, "x") ?? 0) + ((w ?? 0) && bw ? (w! - bw * size) / 2 : 0)} ${(attr(n.a, "y") ?? 0) + ((h ?? 0) && bh ? (h! - bh * size) / 2 : 0)})${bw && bh ? ` scale(${size}) translate(${-bx} ${-by})` : ""}`.trim();
      const inner = framed ? own.replace(/<\/(?:svg|symbol)\s*>\s*$/i, "") : target.raw.replace(/\sid\s*=\s*(?:"[^"]*"|'[^']*')/i, "") + own;
      out += `${svg.slice(read, n.from)}${tagText("g", { ...rest, transform: place })}${inner}</g>`;
      if (out.length > LONG) throw new EditRefused("The drawing repeats its shapes too many times. Use fewer <use> copies.");
      read = n.to;
    }
    if (!read) break;
    svg = out + svg.slice(read);
    nodes = below(parse(svg));
    ids = byIdIn(nodes);
  }
  const left = [...new Set(nodes.flatMap((n) => [...(LEFT_OUT.has(n.tag) ? [n.tag] : []), ...(n.tag === "filter" || (n.a.filter ?? "none") !== "none" ? ["filter"] : [])]))];
  if (nodes.some((n) => n.tag === "mask" && below(nodesIn(n)).some((k) => k.tag === "text"))) left.push("text in a mask");
  // Ink has one color per stroke, so a gradient becomes its first color.
  const first = (n: Node | undefined, hops = 0): string | undefined => (!n || hops > 3 ? undefined : below(nodesIn(n)).find((k) => k.a["stop-color"])?.a["stop-color"] ?? first(ids.get(linkedId(n)), hops + 1));
  svg = svg.replace(URL_ID, (whole, id: string) => { const n = ids.get(id); return n && WORN.has(n.tag) ? whole : (n?.tag.endsWith("gradient") && first(n)) || "black"; });
  const top = parse(svg);
  return { root: top.find((n) => n.tag === "svg"), ids: byIdIn(below(top)), svg, left, ...(given && { tall: given * Math.min(1, CANVAS / wide) }) };
}

/** One element the agent drew: its id (or its group's), and its text with the groups around it. */
type Part = { id: string; fragment: string };
/** An svg as strokes and text boxes, each with the part it came from, the height it was written with, and the page height. */
type Drawn = { strokes: (StrokeInput & { part: number })[]; texts: (TextInput & { part: number })[]; parts: Part[]; height: number; dark: boolean; look?: string; brief?: string; left: string[]; tall?: number };
type Label = { text: string; at: Point; size: number; anchor: "start" | "middle" | "end"; color: Color; part: number };
type Read = Omit<Drawn, "strokes" | "texts" | "height"> & { marks: Mark[]; labels: Label[] };

// Raised when a drawing passes the point budget at the detail it was drawn with.
const TOO_HEAVY = new Error("too heavy");
// The transform that brings ink lying past the page's edge inside it, the user's strokes, `theirs`, not counted.
function inward({ strokes, parts }: Drawn, theirs: Set<string>): Matrix | undefined {
  const ink = strokes.filter((s) => !theirs.has(parts[s.part]!.id)), at = boundsOf(ink.map((s) => s.points));
  if (!(at.minX < -SWAY || at.maxX > CANVAS + SWAY || at.minY < -SWAY)) return;
  const { minX, minY, maxX } = boundsOf(ink.map((s) => around([s.points], s.width / 2 + EDGE))), k = Math.min(1, CANVAS / (maxX - minX));
  return [k, 0, 0, k, Math.max(-k * minX, Math.min(0, CANVAS - k * maxX)), Math.max(0, -k * minY)];
}
// A read svg as strokes; one whose ink passes the page's edge is read again, moved and shrunk to lie inside.
function onPage(written: string, read: Read, capped: boolean, coarse: number, theirs: Set<string>): Drawn {
  const drawn = inked(read, capped, coarse), page = inward(drawn, theirs);
  return page ? inked(readSvg(written, capped, page), capped, coarse) : drawn;
}
// An svg drawn at full detail, or coarser in steps until it fits the point budget.
function fitted(written: string, theirs = new Set<string>()): Drawn & { coarse: number } {
  for (let coarse = 1, read: Read | undefined; ; coarse *= 2) {
    try { return { ...onPage(written, (read ??= readSvg(written)), true, coarse, theirs), coarse }; } catch (e) {
      if (e !== TOO_HEAVY) throw e;
      if (!read || coarse >= 256) throw new EditRefused(read ? `The drawing needs more than ${MOST} points even drawn coarse. Use fewer shapes.` : `The svg takes more than ${READ} points to read. Use fewer or simpler shapes.`);
    }
  }
}

/** An svg being read: what it defines, and what it has drawn so far. */
type Reading = {
  ids: Map<string, Node>; svg: string; dark: boolean; capped: boolean; spend: Spend;
  marks: Mark[]; labels: Label[]; parts: Part[]; tiles: number;
  clips: Map<string, Clip>; masks: Map<string, { erasers: Eraser[]; clip?: Clip }>;
};
const BASE: Style = { fill: "", stroke: "", strokeWidth: widthOf(DEFAULT.ink, DEFAULT.weight), opacity: 1, fillOpacity: 1, strokeOpacity: 1, ink: DEFAULT.ink, weight: DEFAULT.weight, sway: true, dash: [], matrix: IDENTITY, fontSize: 16, anchor: "start", baseline: "", odd: false, tips: ["", ""], mask: [], clip: [] };
const rgbaOf = (text: string, opacity: number): Color | null => {
  const value = text.trim();
  const rgba = value === "none" || value === "transparent" ? null : Bun.color(value === "currentColor" ? "black" : value, "{rgba}");
  return rgba && rgba.a * opacity > 0 ? [rgba.r / 255, rgba.g / 255, rgba.b / 255, rgba.a * opacity] : null;
};
const colorOf = (r: Reading, text: string, opacity: number): Color | null => { const color = rgbaOf(text, opacity); return color && r.dark ? flip(color) : color; };
const paint = (r: Reading, s: Style, kind: "fill" | "stroke") => colorOf(r, s[kind], s.opacity * s[`${kind}Opacity` as const]);

// Inside a definition, shapes start from svg's own defaults.
const BARE = { fill: "", stroke: "none", strokeWidth: 1, weight: null, fillOpacity: 1, strokeOpacity: 1, dash: [], tips: ["", ""] as [string, string] };
const moved = (r: Reading, points: Point[], m: Matrix) => { r.spend(points.length); return points.map((p) => apply(m, p)); };
const placed = (r: Reading, shapes: Shape[], m: Matrix) => shapes.map((s) => ({ ...s, points: moved(r, s.points, m) }));
// An element's own ink, weight or stroke-width wins over its parent's; children inherit.
function styleOf(r: Reading, a: Record<string, string>, up: Style): Style {
  const number = (name: string, inherited: number) => attr(a, name) ?? inherited;
  const tool = inkOf(a.ink ?? a["data-ink"]) ?? up.ink;
  const weight = weightOf(a.weight) ?? (attr(a, "stroke-width") === undefined ? up.weight : null);
  const rule = a["fill-rule"] ?? a["clip-rule"];
  const style: Style = {
    fill: a.fill ?? up.fill, stroke: a.stroke ?? up.stroke, strokeWidth: number("stroke-width", weight ? widthOf(tool, weight) : up.strokeWidth),
    opacity: up.opacity * number("opacity", 1), fillOpacity: number("fill-opacity", up.fillOpacity), strokeOpacity: number("stroke-opacity", up.strokeOpacity),
    ink: tool, weight, sway: a.sway === undefined ? up.sway : !/^(false|0|no|off)$/i.test(a.sway), dash: a["stroke-dasharray"] === undefined ? up.dash : numbers(a["stroke-dasharray"]), matrix: a.transform ? multiply(up.matrix, transformOf(a.transform)) : up.matrix,
    fontSize: attr(a, "font-size", up.fontSize, up.fontSize) ?? up.fontSize, anchor: a["text-anchor"] ?? up.anchor, baseline: a["dominant-baseline"] ?? up.baseline, odd: rule === undefined ? up.odd : rule === "evenodd",
    tips: [a["marker-start"] ?? a.marker ?? up.tips[0], a["marker-end"] ?? a.marker ?? up.tips[1]], mask: up.mask, clip: up.clip,
  };
  const mask = maskOf(r, idOfUrl(a.mask)), clip = clipOf(r, idOfUrl(a["clip-path"]));
  if (mask) style.mask = [...up.mask, ...mask.erasers.map((e) => ({ points: moved(r, e.points, style.matrix), reach: e.reach * scaleOf(style.matrix) }))];
  for (const c of [mask?.clip, clip]) if (c?.areas.length) style.clip = [...style.clip, { ...c, areas: c.areas.map((area) => ({ ...area, shapes: placed(r, area.shapes, style.matrix) })) }];
  return style;
}
// Every shape some elements hold, with the style it draws in.
function each(r: Reading, nodes: Node[], up: Style, visit: (n: Node, s: Style) => void) {
  for (const n of nodes) {
    if (HIDDEN.has(n.tag) || n.tag === "text" || n.a.display === "none") continue;
    const style = styleOf(r, n.a, up);
    if (SHAPES.has(n.tag)) visit(n, style); else each(r, nodesIn(n), style, visit);
  }
}
const placedShapes = (r: Reading, n: Node, s: Style) => placed(r, shapesOf(n.tag, n.a, r.spend), s.matrix);
// A clip path keeps what lies inside its filled shapes.
function clipOf(r: Reading, id: string): Clip | undefined {
  const node = r.ids.get(id);
  if (node?.tag !== "clippath" || r.clips.has(id)) return r.clips.get(id);
  const clip: Clip = { areas: [], slack: 0 };
  r.clips.set(id, clip);
  each(r, nodesIn(node), BASE, (n, s) => { const shapes = placedShapes(r, n, s).filter((shape) => shape.points.length > 2); if (shapes.length) clip.areas.push({ shapes, odd: s.odd }); });
  return clip;
}
// A mask's dark parts erase: an area where it fills, a band where it strokes. Its light areas keep only what they cover.
function maskOf(r: Reading, id: string) {
  const node = r.ids.get(id);
  if (node?.tag !== "mask" || r.masks.has(id)) return r.masks.get(id);
  const mask: { erasers: Eraser[]; clip?: Clip } = { erasers: [] }, light: Area[] = [];
  let lines = false;
  r.masks.set(id, mask);
  const shade = (text: string, opacity: number) => { const c = rgbaOf(text, opacity); return c && ((0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) * c[3] < 0.5 ? "dark" : "light"); };
  each(r, nodesIn(node), { ...BASE, ...BARE }, (n, s) => {
    const shapes = placedShapes(r, n, s), width = s.strokeWidth * scaleOf(s.matrix);
    const fill = n.tag === "line" ? null : shade(s.fill || "black", s.opacity * s.fillOpacity), stroke = width > 0 ? shade(s.stroke, s.opacity * s.strokeOpacity) : null;
    // A light area shows again what was dark under it.
    if (fill === "light") { if (!light.length) mask.erasers = []; light.push({ shapes, odd: s.odd }); }
    if (fill === "dark") for (const { points } of shapes) if (points.length > 2) mask.erasers.push({ points, reach: 0 });
    if (stroke === "light") lines = true;
    if (stroke === "dark") for (const shape of shapes) for (const [p, q] of shape.closed ? edgesOf([shape]) : shape.points.slice(1).map((q, i): [Point, Point] => [shape.points[i]!, q])) mask.erasers.push({ points: [p, q], reach: width / 2 });
  });
  if (light.length && !lines) mask.clip = { areas: light, slack: 1 };
  return mask;
}

// Each element is a part with the groups open around it, so a kept one reads back as written.
function begin(r: Reading, n: Node, groups: Node[]) {
  const around = groups.map((g) => g.raw), worn = new Set<string>();
  const wear = (text: string) => { for (const [, id] of text.matchAll(URL_ID)) { const d = r.ids.get(id!), source = d && WORN.has(d.tag) ? r.svg.slice(d.from, d.to) : ""; if (source && !worn.has(source)) { worn.add(source); wear(source); } } };
  for (const raw of [...around, n.raw]) wear(raw);
  const fragment = [...around, ...worn, r.svg.slice(n.from, n.to), ...groups.toReversed().map((g) => `</${g.tag}>`)].join("");
  // An element with no id is known by its own text.
  r.parts.push({ id: n.a.id ?? groups.findLast((g) => g.a.id)?.a.id ?? String(Bun.hash(normal(fragment)).toString(16)).slice(0, 8), fragment });
  return r.parts.length - 1;
}
// A label is a native text box at its baseline, in the text's fill color. `pen` is where its next words go.
type Pen = { at: Point; fresh: boolean; part: number; /** The labels of a centered or right-aligned line so far, and their width. */ line?: Label[]; wide?: number };
function print(r: Reading, raw: string, style: Style, pen: Pen) {
  const words = decodeEntities(raw).replace(/\s+/g, " ");
  const given = paint(r, style, "fill") ?? paint(r, style, "stroke") ?? colorOf(r, "black", style.opacity);
  if (!words.trim() || !given) return;
  // Space between runs of one line stays; space around a whole label goes.
  const run = pen.fresh ? words.trimStart() : words, text = style.anchor !== "start" ? run.trim() : run;
  if (pen.fresh) Object.assign(pen, { fresh: false, line: [], wide: 0 });
  const size = style.fontSize * scaleOf(style.matrix), long = run.length * style.fontSize * 0.55;
  // Runs of one centered or right-aligned line stand side by side: each new one moves those before it aside.
  const share = style.anchor === "middle" ? 0.5 : style.anchor === "end" ? 1 : 0;
  if (share) for (const l of pen.line!) l.at = [l.at[0] - style.matrix[0] * long * share, l.at[1] - style.matrix[1] * long * share];
  const down = /^(middle|central)$/.test(style.baseline) ? 0.35 : /^(hanging|text-before-edge|text-top)$/.test(style.baseline) ? 0.8 : 0;
  // Notes aligns a label at its anchor.
  const label: Label = { text, at: apply(style.matrix, [pen.at[0] + (share ? pen.wide! * (1 - share) : 0), pen.at[1] + down * style.fontSize]), size, anchor: style.anchor === "middle" || style.anchor === "end" ? style.anchor : "start", color: given, part: pen.part };
  r.labels.push(label);
  if (share) { pen.line!.push(label); pen.wide! += long; } else pen.at = [pen.at[0] + long, pen.at[1]];
}
function write(r: Reading, n: Node, style: Style, pen: Pen) {
  const at = (name: string) => attr(n.a, name, 1, style.fontSize), x = at("x");
  if (x !== undefined) pen.fresh = true;
  pen.at = [(x ?? pen.at[0]) + (at("dx") ?? 0), (at("y") ?? pen.at[1]) + (at("dy") ?? 0)];
  for (const kid of n.kids) if (typeof kid === "string") print(r, kid, style, pen); else if (!HIDDEN.has(kid.tag)) write(r, kid, styleOf(r, kid.a, style), pen);
}

// A shape's marks: its pattern tiles, its fill, its outline, then the markers at its ends.
function draw(r: Reading, node: Node, style: Style, part: number, depth = 0) {
  const { tag, a } = node, own = shapesOf(tag, a, r.spend), shapes = placed(r, own, style.matrix);
  if (!shapes.length) return;
  if (r.capped && r.marks.length > MOST) throw TOO_HEAVY;
  const pattern = tag === "line" || depth > 2 ? undefined : r.ids.get(idOfUrl(style.fill));
  if (pattern?.tag === "pattern") tile(r, pattern, own, shapes, style, part, depth);
  const fill = tag === "line" ? null : paint(r, style, "fill");
  // A shape is an outline unless it names a fill. One naming neither draws in black, and so does a line with an ink and no color; fill="none" alone draws nothing.
  const stroke = style.strokeWidth > 0 ? paint(r, style, "stroke") ?? (!style.fill || (style.fill === "none" && !style.stroke) ? colorOf(r, "black", style.opacity * style.strokeOpacity) : null) : null;
  // Every ink draws by hand unless sway="false" straightens it.
  const { ink, sway, odd, mask: cut, clip } = style, scale = scaleOf(style.matrix);
  // A fill is colored in with the shape's own tool.
  if (fill) r.marks.push({ shapes, odd, color: fill, sway, ink, part, cut, clip });
  if (stroke) for (const s of shapes) r.marks.push({ points: s.closed ? [...s.points, s.points[0]!] : s.points, ink, color: stroke, width: style.strokeWidth * scale, sway, dash: style.dash.map((d) => d * scale), part, cut, clip });
  if (depth > 2 || tag === "rect" || tag === "circle" || tag === "ellipse") return;
  for (const { points } of own) style.tips.forEach((value, end) => {
    const marker = r.ids.get(idOfUrl(value)), at = points.at(-end)!, near = (end ? points.toReversed() : points).find((p) => p[0] !== at[0] || p[1] !== at[1]);
    if (marker?.tag === "marker" && near) tip(r, marker, at, end ? [at[0] - near[0], at[1] - near[1]] : [near[0] - at[0], near[1] - at[1]], !end, style, part, depth);
  });
}
// A marker, as an arrowhead, turned along the line it ends and sized by the line's width.
function tip(r: Reading, { a, ...marker }: Node, [x, y]: Point, [dx, dy]: Point, start: boolean, style: Style, part: number, depth: number) {
  const orient = a.orient ?? "0", turn = orient.startsWith("auto") ? Math.atan2(dy, dx) + (start && orient !== "auto" ? Math.PI : 0) : ((numbers(orient)[0] ?? 0) * Math.PI) / 180;
  const [, , vw = 0, vh = 0] = numbers(a.viewbox ?? ""), size = (a.markerunits === "userSpaceOnUse" ? 1 : style.strokeWidth) * (vw > 0 && vh > 0 ? Math.min((attr(a, "markerwidth") ?? 3) / vw, (attr(a, "markerheight") ?? 3) / vh) : 1);
  const [cos, sin] = [Math.cos(turn) * size, Math.sin(turn) * size];
  const matrix = multiply(style.matrix, multiply([cos, sin, -sin, cos, x, y], [1, 0, 0, 1, -(attr(a, "refx") ?? 0), -(attr(a, "refy") ?? 0)]));
  const line = (value: string) => (value === "context-stroke" ? style.stroke : value === "context-fill" ? style.fill : value);
  each(r, nodesIn({ a, ...marker }), { ...style, ...BARE, matrix }, (n, s) => draw(r, n, { ...s, fill: line(s.fill), stroke: line(s.stroke) }, part, depth + 1));
}
// Pattern tiles cover the shape's box and are cut to the shape, so lines on a tile's edge meet the next tile.
function tile(r: Reading, p: Node, own: Shape[], shapes: Shape[], style: Style, part: number, depth: number) {
  const n = (name: string) => attr(p.a, name) ?? 0, box = boundsOf(own.map((s) => s.points)), byBox = p.a.patternunits !== "userSpaceOnUse";
  const [bw, bh] = byBox ? [box.maxX - box.minX, box.maxY - box.minY] : [1, 1], [ox, oy] = byBox ? [box.minX, box.minY] : [0, 0];
  const x = ox + n("x") * bw, y = oy + n("y") * bh, w = n("width") * bw, h = n("height") * bh;
  const area = shapes.filter((s) => s.points.length > 2);
  if (!(w > 0 && h > 0) || !area.length) return;
  const place = transformOf(p.a.patterntransform ?? ""), back = invert(place);
  const span = boundsOf([([[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]] as Point[]).map((c) => apply(back, c))]);
  const [i0, i1, j0, j1] = [Math.floor((span.minX - x) / w), Math.ceil((span.maxX - x) / w), Math.floor((span.minY - y) / h), Math.ceil((span.maxY - y) / h)];
  if ((r.tiles += (i1 - i0) * (j1 - j0)) > TILES && r.capped) throw new EditRefused(`The drawing's patterns repeat more than ${TILES} times. Use larger tiles.`);
  const clip: Clip[] = [...style.clip, { areas: [{ shapes: area, odd: style.odd }], slack: 0, tile: true }];
  for (let i = i0; i < i1; i++) for (let j = j0; j < j1; j++) {
    const matrix = multiply(style.matrix, multiply(place, [1, 0, 0, 1, x + i * w, y + j * h]));
    each(r, nodesIn(p), { ...style, ...BARE, strokeWidth: style.strokeWidth, weight: style.weight, matrix, clip }, (k, s) => draw(r, k, s, part, depth + 1));
  }
}
function walk(r: Reading, nodes: Node[], up: Style, groups: Node[]) {
  for (const n of nodes) {
    if (HIDDEN.has(n.tag) || n.a.display === "none") continue;
    const style = styleOf(r, n.a, up);
    if (SHAPES.has(n.tag)) draw(r, n, style, begin(r, n, groups));
    else if (n.tag === "text") write(r, n, style, { at: [0, 0], fresh: true, part: begin(r, n, groups) });
    else walk(r, nodesIn(n), style, n.tag === "g" || n.tag === "a" ? [...groups, n] : groups);
  }
}

/** An svg's shapes and labels, back to front, each with the element it came from. `capped` stops one that repeats too much. */
function readSvg(written: string, capped = true, page = IDENTITY): Read {
  const { root, ids, svg, left, tall } = plain(written);
  // For dark mode, colors are stored inverted, so Notes shows what the agent chose.
  const dark = root?.a.mode?.toLowerCase() === "dark";
  // The svg's ink, weight, sway and <desc> read back on it, so later edits draw the same way.
  const brief = /<desc\b[^>]*>[\s\S]*?<\/desc\s*>/i.exec(svg)?.[0];
  const look = root?.raw.match(/\s(?:ink|weight|sway)\s*=\s*(?:"[^"]*"|'[^']*')/gi)?.join("");
  let budget = READ;
  const spend = (n: number) => { if (capped && !((budget -= n) >= 0)) throw TOO_HEAVY; };
  const r: Reading = { ids, svg, dark, capped, spend, marks: [], labels: [], parts: [], tiles: 0, clips: new Map(), masks: new Map() };
  // The root's paint already sits on a group inside it.
  if (root) walk(r, nodesIn(root), styleOf(r, Object.fromEntries(["ink", "data-ink", "weight", "sway"].flatMap((k) => (root.a[k] === undefined ? [] : [[k, root.a[k]!]]))), { ...BASE, matrix: page }), []);
  if (!r.marks.length && !r.labels.length) throw new EditRefused("The svg draws nothing: it needs path, line, polyline, polygon, rect, circle, ellipse or text elements.");
  return { marks: r.marks, labels: r.labels, parts: r.parts, dark, left, ...(tall && { tall }), ...(look && { look }), ...(brief && { brief }) };
}

// A text box's words as the lines it wraps them into.
function linesOf({ text, size, width }: { text: string; size: number; width: number }): string[] {
  const most = Math.max(1, Math.floor(width / (size * 0.65) + 0.01));
  return text.length <= most ? [text] : text.match(new RegExp(`\\s*(?:.{1,${most}}(?=\\s|$)|\\S{${most}})`, "g"))!.map((line) => line.trim()).filter(Boolean);
}
// The box a label takes: kept inside the page, its words wrapped when wider than it.
function boxOf({ text, at: [x, y], size, anchor }: Label) {
  const letter = size * 0.65, lines = linesOf({ text, size, width: CANVAS });
  // Wider than its words so a line never wraps by itself, the spare width going first where the edge is near.
  const words = Math.max(...lines.map((line) => line.length)) * letter, room = anchor === "start" ? CANVAS - x : anchor === "end" ? x : 2 * Math.min(x, CANVAS - x);
  const width = Math.min(words + 48, Math.max(words, room), CANVAS);
  return { lines, width, x: clamp(x - anchorShift(anchor, width), 0, CANVAS - width), y: Math.max(0, y - size * 0.95) };
}

// The room a label's words take, where a line that crosses them opens. A line drawn for the label itself, as a strike or a ring, lies all around its words and stays whole.
function wordsUnder(line: Point[], labels: Label[]): Eraser[] {
  const at = boundsOf([line]);
  return labels.flatMap((label) => {
    const { size, anchor } = label, box = boxOf(label), x = box.x + anchorShift(anchor, box.width);
    return box.lines.flatMap((text, i): Eraser[] => {
      const y = box.y + size * (0.95 + i * 1.2), long = text.trimEnd().length * size * 0.55, left = x - anchorShift(anchor, long), middle = y - size * 0.27, reach = size * 0.55, inset = Math.min(reach / 2, long / 2);
      if (at.minX >= left - size && at.maxX <= left + long + size && at.minY >= y - size * 2 && at.maxY <= y + size) return [];
      return [{ points: [[left + inset, middle], [left + long - inset, middle]], reach }];
    });
  });
}

/**
 * Shapes as Apple Notes strokes, one unit a canvas point: outlines and fills become strokes. `coarse` spaces samples and
 * widens fill rows for a drawing too heavy at full detail.
 */
function inked({ marks, labels, ...rest }: Read, capped = true, coarse = 1): Drawn {
  // The page is as tall as written and grows to hold everything, so a line on its bottom edge shows whole.
  const painted = [
    ...marks.map((m) => ("shapes" in m ? around(m.shapes.map((s) => s.points), 0) : around([m.points], nibWidth(m.ink, m.width) / 2 + EDGE))),
    ...labels.map((l) => { const box = boxOf(l); return around([[[box.x, box.y], [box.x + box.width, box.y + l.size * (1.25 + (box.lines.length - 1) * 1.2)]]], 0); }),
  ];
  const height = Math.ceil(Math.max(rest.tall ?? 1, boundsOf(painted).maxY));
  // Every point counts against one budget, so a heavy svg stops before it takes the memory.
  let budget = MOST;
  const spend = (n: number) => { if (capped && !((budget -= n) >= 0)) throw TOO_HEAVY; };
  // A coarser drawing also drops points its curves and corners can spare, more of them each step.
  const sampled = (points: Point[]) => resample(coarse > 1 ? thinned(points, STEP * coarse, (coarse * Math.PI) / 24) : points, STEP * coarse, spend);
  // Strokes as painted, each opaque area noting which lie under it.
  const drawn: (StrokeInput & { sway?: boolean; part: number; cut: Eraser[]; clip: Clip[] })[] = [], covers: { from: number; areas: Area[]; box: ReturnType<typeof boundsOf> }[] = [];
  for (const m of marks) {
    if ("shapes" in m && m.color[3] >= 1) covers.push({ from: drawn.length, areas: [m], box: boundsOf(m.shapes.map((s) => s.points)) });
    if ("points" in m) {
      const { dash = [], ...line } = m, width = nibWidth(m.ink, m.width), half = Math.min(width, CANVAS) / 2;
      // A line along the paper's edge moves in by half its width, so it shows whole.
      const onPaper = m.points.every(([x, y]) => x >= 0 && x <= CANVAS && y >= 0);
      const points = onPaper ? m.points.map(([x, y]): Point => [Math.min(Math.max(x, half), CANVAS - half), Math.max(y, half)]) : m.points;
      const cut = SEE_THROUGH.has(m.ink) ? m.cut : [...m.cut, ...wordsUnder(points, labels)];
      for (const run of dashed(points, dash, width, spend)) drawn.push({ ...line, cut, points: sampled(run), width });
      continue;
    }
    const { shapes, odd } = m;
    // Row width follows the area's thickness: its size over its outline, half a circle's radius.
    let size = 0, outline = 0;
    for (const s of shapes) s.points.forEach((p, i) => { const q = s.points[(i + 1) % s.points.length]!; size += (p[0] * q[1] - q[0] * p[1]) / 2; outline += Math.hypot(q[0] - p[0], q[1] - p[1]); });
    const ink = m.ink, clear = SEE_THROUGH.has(ink), width = nibWidth(ink, Math.max(1, Math.min((clear ? FILL_MAX / 2 : FILL_MAX) * coarse, Math.abs(size) / (outline || 1))));
    const paint = (points: Point[], wide: number, clip = m.clip) => drawn.push({ points, ink, color: m.color, width: wide, sway: m.sway, part: m.part, cut: m.cut, clip });
    for (const points of fillRows(m, width, spend, FILL_STEP * coarse)) paint(points, width);
    // The edge is closed first by the tool's thinnest lap, which keeps corners sharp, each next lap runs along the inner side of the one before, so no corner stays open. The fountain pen draws thin down the page, so its laps lie closer.
    const laps: { by: number; wide: number }[] = [];
    for (let wide = nibWidth(ink, clear ? width : 1), by = wide / 2; by < width * (ink === "fountain" ? 1.5 : 1); by += wide / (ink === "fountain" ? 4 : 2), wide = nibWidth(ink, by * 2)) laps.push({ by, wide });
    const edges = edgesOf(shapes), inside = ([x, y]: Point) => spansAt(edges, y, odd).some(([from, to]) => x >= from && x <= to);
    for (const s of shapes) for (const { by, wide } of laps) for (const run of inset(s.points, by, inside)) paint(sampled(run), wide);
    // Each hole is closed the same way from its edge outward, and each clip path's edge inward, both only inside the shape.
    const rims = [...m.cut.map((e) => (by: number) => eraserRing(e, by)), ...m.clip.filter((c) => !c.tile).flatMap((c) => c.areas.flatMap((a) => a.shapes.map((s) => (by: number) => offsetRing(s.points, -by))))];
    const within = [...m.clip, { areas: [m], slack: 0 }];
    for (const rim of rims) for (const { by, wide } of laps) { const ring = rim(by + 0.05); paint(sampled([...ring, ring[0]!]), wide, within); }
  }
  // Cuts away what a later area covers, a mask erases or a clip path leaves out, so see-through ink never shows it, then sways
  // the drawing. Strokes of one width share each cut.
  const cuts = new Map<object, Map<number, Cover>>();
  const cutBy = (what: object, half: number, make: () => Cover) => { const known = cuts.get(what) ?? new Map<number, Cover>(); cuts.set(what, known); return known.get(half) ?? (known.set(half, make()), known.get(half)!); };
  const strokes: Drawn["strokes"] = drawn.flatMap(({ sway: hand, cut, clip, ...stroke }, i) => {
    const half = stroke.width / 2, box = boundsOf([stroke.points]);
    // Only an area over a stroke's own box can cut it.
    const over = covers.filter(({ from, box: b }) => from > i && b.minX <= box.maxX && b.maxX >= box.minX && b.minY <= box.maxY && b.maxY >= box.minY);
    return [...over.map((c) => cutBy(c, half, () => shrunk(c.areas, half))), ...cut.map((e) => cutBy(e, half, () => grown(e, half))), ...clip.map((c) => cutBy(c, half, () => shrunk(c.areas, Math.max(0, half - c.slack), true)))]
      .reduce((runs, cover) => runs.flatMap((run) => uncovered(run, cover)), [stroke.points])
      .map((points) => ({ ...stroke, points: hand ? points.map(drift) : points }));
  });
  // A text box sits on the label's baseline, extending from its anchor by its alignment.
  const texts: Drawn["texts"] = labels.map((l) => {
    const { lines, x, y, width } = boxOf(l);
    return { text: l.text, anchor: l.anchor, x, y, width, height: l.size * 1.2 * lines.length, font: FONT, family: FAMILY, size: l.size, color: l.color, part: l.part };
  });
  return { ...rest, strokes, texts, height };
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
// A text box's height, one line or more.
const tallOf = (box: { text: string; size: number; width: number }) => box.size * 1.2 * linesOf(box).length;
// An element's text with even spacing, so a copy with other spacing is the same element.
const normal = (fragment: string) => fragment.replace(/\s+/g, " ").replace(/\s*(\/?>)\s*/g, "$1").trim();
type Box = { text: string; anchor: "start" | "middle" | "end"; x: number; y: number; width: number; size: number; color: Color };

/** A drawing ready to attach: its stroke file, size and picture. In the picture a stroke in one place is a dot and text lies under strokes, as Notes paints it. */
function paperOf(bytes: Uint8Array, strokes: StrokeInput[], texts: Box[], height: number, placed: Placed[] = []): Paper {
  const boxes = [...texts.map((t): Point[] => [[t.x, t.y], [t.x + t.width, t.y + tallOf(t)]]), ...placed.map((p): Point[] => [[p.x, p.y], [p.x + p.width, p.y + p.height]])];
  // Notes shows the drawing cut to this box, so it takes in each line's width.
  const { minX, minY, maxX, maxY } = boundsOf([...strokes.map((s) => around([s.points], s.width / 2 + EDGE)), ...boxes]);
  const tall = Math.ceil(height);
  const picture = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS} ${tall}" width="${CANVAS}" height="${tall}"><rect width="100%" height="100%" fill="white"/>${texts.map((t) => `<text x="${(t.x + anchorShift(t.anchor, t.width)).toFixed(1)}" text-anchor="${t.anchor}" y="${(t.y + t.size * 0.95).toFixed(1)}" font-family="${FAMILY}" font-size="${t.size.toFixed(1)}" fill="${rgba(t.color)}">${linesOf(t).map((line, i) => (i ? `<tspan x="${(t.x + anchorShift(t.anchor, t.width)).toFixed(1)}" dy="${(t.size * 1.2).toFixed(1)}">${escape(line)}</tspan>` : escape(line))).join("")}</text>`).join("")}${strokes.map((s) => (s.points.every((p) => Math.hypot(p[0] - s.points[0]![0], p[1] - s.points[0]![1]) < 0.5) ? `<circle cx="${s.points[0]![0].toFixed(1)}" cy="${s.points[0]![1].toFixed(1)}" r="${(s.width / 2).toFixed(1)}" fill="${rgba(s.color)}"/>` : `<polyline points="${s.points.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ")}" fill="none" stroke="${rgba(s.color)}" stroke-width="${s.width.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round"/>`)).join("")}</svg>`;
  return {
    bytes, width: CANVAS, height: tall,
    bounds: { x: Math.floor(minX), y: Math.floor(minY), width: Math.ceil(maxX - minX), height: Math.ceil(maxY - minY) },
    picture, placed, newerInks: strokes.some((s) => NEWER.has(s.ink)),
  };
}
// Room around a shape for its line's width and arrowhead.
const OUTLINE = 12;
/** The drawing's picture with its photos and shapes cut from Apple's picture of the drawing before the edit, which shows the page at its full width. */
export const withPlaced = ({ picture, placed }: Paper, before: { bytes: Uint8Array; width: number; height: number }): string =>
  picture.replace('fill="white"/>', (page) => `${page}<clipPath id="placed">${placed.map((p) => { const room = p.kind === "shape" ? OUTLINE : 0; return `<rect x="${p.x - room}" y="${p.y - room}" width="${p.width + room * 2}" height="${p.height + room * 2}"/>`; }).join("")}</clipPath><image clip-path="url(#placed)" width="${CANVAS}" height="${(CANVAS / before.width) * before.height}" href="data:image/png;base64,${Buffer.from(before.bytes).toString("base64")}"/>`);

/** An element the agent drew, with the records drawing it made, kept under the drawing's id. `seen` is how they looked then. */
type KeptPart = { id: string; fragment: string; records: string[]; seen?: Look };
type Look = { at: number[]; words: string };
/** What the service keeps of the elements it drew in one drawing. */
export type KeptDrawing = { parts: KeptPart[]; dark?: boolean; look?: string; brief?: string };

// How records look on the page: the box around them, their first color in hundredths, and their words.
function lookIn(read: PaperRead): (records: string[]) => Look {
  const all = new Map<string, { points: Point[]; color: Color; words?: string }>([
    ...read.items.map((i) => [i.id, { points: i.strokes.flatMap((s) => s.points), color: i.strokes[0]!.color }] as const),
    ...read.texts.map((t) => [t.id, { points: [[t.x, t.y], [t.x + t.size, t.y + t.size]] as Point[], color: t.color, words: t.text }] as const),
  ]);
  return (records) => {
    const found = records.flatMap((r) => all.get(r) ?? []), { minX, minY, maxX, maxY } = boundsOf(found.map((f) => f.points));
    return { at: [minX, minY, maxX, maxY, ...(found[0]?.color ?? []).map((v) => v * 100)].map(Math.round), words: found.map((f) => f.words ?? "").join("\n") };
  };
}
// The parts drawn here with the records each made; parts of one id join.
function keepParts(d: Drawn, read: PaperRead, strokeRecords: (string | undefined)[], textRecords: (string | undefined)[], old = new Map<string, KeptPart>()): KeptPart[] {
  const records = d.parts.map((): string[] => []);
  d.strokes.forEach((s, i) => strokeRecords[i] && records[s.part]!.push(strokeRecords[i]!));
  d.texts.forEach((t, i) => textRecords[i] && records[t.part]!.push(textRecords[i]!));
  const byId = new Map<string, KeptPart>();
  d.parts.forEach((p, i) => {
    // An unchanged part keeps its records, in its new place in the svg.
    const same = old.get(p.id);
    if (same) return void byId.set(same.id, same);
    const mine = records[i]!;
    if (!mine.length) return;
    const { id, fragment } = p, got = byId.get(id);
    if (got) { got.fragment += fragment; got.records.push(...mine); } else byId.set(id, { id, fragment, records: [...mine] });
  });
  const look = lookIn(read);
  return [...byId.values()].map((p) => (p.seen ? p : { ...p, seen: look(p.records) }));
}

/** A drawing written: its paper, what to keep of its elements, how it reads back, and what of the svg it leaves out. */
export type Made = { paper: Paper; kept: KeptDrawing; svg: string; left: string[] };
/** Work for the drawing worker: read a stroke file as svg, or write an svg, into the drawing in `bytes` when given. */
export type DrawJob = { id: string; kept: KeptDrawing | null } & ({ svg?: undefined; bytes: Uint8Array } | { svg: string; bytes?: Uint8Array; replica: Uint8Array });
export type DrawReply = { svg: string | null } | { made: Made } | { refused: string };

// What was just written, read back from its own file.
function readBack(id: string, bytes: Uint8Array, d: Drawn, keep: (read: PaperRead) => KeptDrawing) {
  const read = readPaper(bytes);
  if (!read) throw new Error("the written drawing does not read back");
  const kept = keep(read);
  return { read, kept, svg: drawingSvg(id, read, kept).svg, left: d.left };
}

/** A new drawing from the agent's svg. */
export function newDrawing(svg: string, id: string): Made {
  const d = fitted(svg);
  const built = buildPaperAsset({ id, width: CANVAS, height: d.height, strokes: d.strokes, texts: d.texts });
  const { read: _, ...made } = readBack(id, built.bytes, d, (read) => ({ parts: keepParts(d, read, built.items, built.texts), ...(d.dark && { dark: true }), ...(d.look && { look: d.look }), ...(d.brief && { brief: d.brief }) }));
  return { paper: paperOf(built.bytes, d.strokes, d.texts, d.height), ...made };
}

/**
 * A drawing as the agent reads it, in canvas points with its id on the svg: the agent's own elements as written while
 * all their records remain as they were drawn, other strokes as paths, strokes moved together as a group, text boxes as
 * text, placed photos and shapes as images. Returns the svg, the records behind each element id, and which ids are the agent's own.
 */
export function drawingSvg(id: string, read: PaperRead, kept: KeptDrawing | null): { svg: string; records: Map<string, string[]>; own: Set<string> } {
  const present = new Set([...read.items.map((i) => i.id), ...read.texts.map((t) => t.id)]);
  const owner = new Map<string, KeptPart>();
  // Kept parts stand in the order the agent wrote them.
  const order = new Map<KeptPart, number>();
  const look = lookIn(read);
  // A device's move, recolor or retyped label shows as it is now. Apple rounds places, so 2 points off still counts as unmoved.
  const unmoved = ({ records, seen }: KeptPart) => { const now = seen && look(records); return !now || (now.words === seen.words && now.at.every((v, i) => Math.abs(v - seen.at[i]!) <= 2)); };
  for (const p of kept?.parts ?? []) if (p.records.every((r) => present.has(r)) && unmoved(p)) { order.set(p, order.size); for (const r of p.records) owner.set(r, p); }
  const lines: { text: string; place?: number }[] = read.placed.map((p) => ({ text: placedTag(p) })), records = new Map<string, string[]>();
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
  const bottom = Math.max(read.height, ...read.items.flatMap((i) => i.strokes.flatMap((s) => s.points.map((p) => p[1] + s.width / 2))), ...read.texts.map((t) => t.y + tallOf(t)), ...read.placed.map((p) => p.y + p.height));
  return { svg: [`<svg xmlns="http://www.w3.org/2000/svg" id="${id}"${kept?.dark ? ' mode="dark"' : ""}${kept?.look ?? ""} viewBox="0 0 ${CANVAS} ${Math.ceil(bottom)}">`, ...(kept?.brief ? [kept.brief] : []), ...nest(lines.flatMap((l) => top(l.text))), "</svg>"].join("\n"), records, own: new Set([...order.keys()].map((p) => p.id)) };
}

const placedTag = (p: Placed) => `<image id="${short(p.id)}" alt="${p.kind}" x="${round(p.x)}" y="${round(p.y)}" width="${round(p.width)}" height="${round(p.height)}"/>`;
// An svg without the tags of placed photos and shapes, and the records of those it holds.
function liftPlaced(svg: string, placed: Placed[]): { svg: string; stay: string[] } {
  const stay: string[] = [];
  let out = "", at = 0;
  for (const n of below(parse(svg))) {
    const p = n.tag === "image" && placed.find((q) => short(q.id) === n.a.id);
    if (!p) continue;
    const was = parse(placedTag(p))[0]!.a;
    if (["x", "y", "width", "height"].some((k) => Number(n.a[k]) !== Number(was[k])) || n.a.transform) throw new EditRefused(`The ${p.kind} "${n.a.id}" was placed by the user and can only stay where it is or be left out. The user can move it in Notes.`);
    out += svg.slice(at, n.from);
    at = n.to;
    stay.push(p.id);
  }
  return { svg: out + svg.slice(at), stay };
}

// An svg's top-level elements, each with all it holds.
const top = (svg: string) => parse(svg).map((n) => svg.slice(n.from, n.to));
// Neighbours in the same group share one, so each group opens once.
function nest(elements: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < elements.length; ) {
    const first = elements[i]!, open = /^<g\b[^>]*>/.exec(first)?.[0];
    let end = i + 1;
    while (open && end < elements.length && elements[end]!.startsWith(open)) end++;
    out.push(end - i > 1 ? `${open}\n${nest(elements.slice(i, end).flatMap((e) => top(e.slice(open!.length, -4)))).join("\n")}\n</g>` : first);
    i = end;
  }
  return out;
}

// What each svg element says, and what it paints: its strokes as cut by shapes over it, and its text boxes.
const saidById = (parts: Part[]) => { const out = new Map<string, string>(); for (const p of parts) out.set(p.id, (out.get(p.id) ?? "") + normal(p.fragment)); return out; };
const paintById = (d: Drawn) => {
  const out = saidById(d.parts);
  const add = (part: number, what: unknown) => { const { id } = d.parts[part]!; out.set(id, out.get(id)! + JSON.stringify(what)); };
  for (const { part, points, ...rest } of d.strokes) add(part, [rest, points.map(([x, y]) => [Math.round(x * 10), Math.round(y * 10)])]);
  for (const { part, ...box } of d.texts) add(part, box);
  return out;
};

/**
 * Writes the agent's svg into an existing drawing: an unchanged element keeps its records, a removed one is erased, a
 * new or changed one is drawn in its place, all under the service's `replica`.
 */
export function redraw(asset: Uint8Array, id: string, svg: string, kept: KeptDrawing | null, replica: Uint8Array): Made {
  const read = readPaper(asset);
  if (!read) throw new EditRefused("This drawing holds strokes the service cannot read, so it stays as it is. To add to it, draw a new <svg> with no id.");
  const now = drawingSvg(id, read, kept);
  const { svg: drawnOver, stay } = liftPlaced(svg, read.placed);
  const theirs = new Set([...now.records.keys()].filter((pid) => !now.own.has(pid)));
  const next = fitted(drawnOver, theirs), said = saidById(next.parts), paints = paintById(next);
  // An empty drawing draws nothing before.
  let was: Drawn | undefined;
  const before = liftPlaced(now.svg, read.placed).svg;
  try { was = onPage(before, readSvg(before, false), false, next.coarse, theirs); } catch (e) { if (!(e instanceof EditRefused)) throw e; }
  const saidBefore = saidById(was?.parts ?? []), paintsBefore = was ? paintById(was) : saidBefore;
  // The user's strokes stay unless their own text changed. One of the agent's shapes also counts as changed when another
  // moves on or off it, and is drawn whole again.
  const same = (pid: string) => now.records.has(pid) && (now.own.has(pid) ? paintsBefore.get(pid) === paints.get(pid) : saidBefore.get(pid) === said.get(pid));
  // A part's strokes go in the canvas list and its text boxes in the drawing's.
  const boxes = new Set(read.texts.map((t) => t.id)), placed = { strokes: new Set<string>(), texts: new Set<string>() };
  const once = (pid: string, kind: "strokes" | "texts") => (placed[kind].has(pid) ? [] : (placed[kind].add(pid), now.records.get(pid)!.filter((r) => boxes.has(r) === (kind === "texts"))));
  // Back to front as in the svg: kept elements by their records, new strokes and text boxes to write.
  const items: (string | StrokeInput)[] = [], at: number[] = [];
  // The user's strokes keep their place even where a shape hides them whole.
  let seen = 0;
  const hidden = (to: number) => { for (; seen < to; seen++) { const pid = next.parts[seen]!.id; if (!now.own.has(pid) && same(pid)) items.push(...once(pid, "strokes")); } };
  next.strokes.forEach((s, i) => { hidden(s.part); const pid = next.parts[s.part]!.id; if (same(pid)) items.push(...once(pid, "strokes")); else { at[i] = items.length; const { part: _, ...stroke } = s; items.push(stroke); } });
  hidden(next.parts.length);
  const texts: (string | TextInput)[] = [], textAt: number[] = [];
  next.texts.forEach((t, i) => { const pid = next.parts[t.part]!.id; if (same(pid)) texts.push(...once(pid, "texts")); else { textAt[i] = texts.length; const { part: _, ...box } = t; texts.push(box); } });
  const done = editPaper(asset, { items, texts, placed: stay, height: next.height }, replica, id);
  const left = new Map((kept?.parts ?? []).filter((p) => now.own.has(p.id) && same(p.id) && (placed.strokes.has(p.id) || placed.texts.has(p.id))).map((p) => [p.id, p]));
  const brief = next.brief ?? kept?.brief;
  const { read: after, ...made } = readBack(id, done.bytes, next, (after) => ({
    parts: keepParts(next, after, next.strokes.map((_, i) => (at[i] === undefined ? undefined : done.items[at[i]!])), next.texts.map((_, i) => (textAt[i] === undefined ? undefined : done.texts[textAt[i]!])), left),
    ...(next.dark && { dark: true }), ...(next.look && { look: next.look }), ...(brief && { brief }),
  }));
  return { paper: paperOf(done.bytes, after.items.flatMap((i) => i.strokes), after.texts, Math.max(after.height, next.height), after.placed), ...made };
}
