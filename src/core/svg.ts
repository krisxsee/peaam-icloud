import { INKS, isLine, type Color, type Ink, type Path, type Point } from "../apple/codec/paperBundle";
import { EditRefused } from "./edit";
import { decodeEntities } from "./text";

/** One thing an svg draws, in page points: a shape, a label at its baseline, a stroke of ink, or a photo or shape that stays as placed on a device. */
export type Element = { id?: string } & (
  | { kind: "rect" | "ellipse"; x: number; y: number; width: number; height: number; paint: Paint }
  | { kind: "path"; path: Path; paint: Paint }
  | { kind: "text"; text: string; x: number; y: number; size: number; anchor: Anchor; color: Color; /** Where it wraps, when the svg says. */ wrap?: number }
  | { kind: "stroke"; points: Point[]; ink: Ink; color: Color; width: number }
  | { kind: "image"; x: number; y: number; width: number; height: number });
export type Anchor = "start" | "middle" | "end";
export type Paint = { fill: Color | null; stroke: Color | null; width: number; /** Whether the line starts and ends in an arrowhead. */ tips: [boolean, boolean] };
/** An svg read: its elements back to front, its page size, and what it holds that a drawing can't. */
export type Svg = { elements: Element[]; wide: number; tall: number; left: string[] };

type Matrix = [number, number, number, number, number, number];
type Style = { id?: string; color: string; fill: string; stroke: string; width: number; opacity: number; fillOpacity: number; strokeOpacity: number; ink?: Ink; dash: number[]; matrix: Matrix; size: number; anchor: string; baseline: string; odd: boolean; tips: [boolean, boolean]; wrap?: number; keeps?: boolean };

/** The width of an Apple Notes drawing, in points. */
export const CANVAS = 768;
/** A text box as Notes paints it: points beside its words, and its line height and baseline as shares of the text size. */
export const PAD = 5, LINE = 1.149, BASELINE = 0.92;
const HEAD = 4; // line widths an arrowhead is long
const MOST = 1_000_000; // points in one svg, each copy of a shape counted
const STEP = 3; // points between samples along a stroke; Notes smooths the rest

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const multiply = (m: Matrix, n: Matrix): Matrix => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const apply = (m: Matrix, [x, y]: Point): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const scaleOf = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
const NUMBER = /[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi;
const numbers = (text = "") => (text.match(NUMBER) ?? []).map(Number).filter(Number.isFinite);
// An attribute's number: a percent as a share of `whole`, ems of the text's size; none when it holds no number.
const attr = (a: Record<string, string>, name: string, whole = 1, em = 16) => {
  const value = a[name] ?? "", n = numbers(value)[0];
  return n === undefined ? n : /%\s*$/.test(value) ? (n / 100) * whole : /em\s*$/.test(value) ? n * em : n;
};
function transformOf(text: string): Matrix {
  let m = IDENTITY;
  for (const [, name, args] of text.matchAll(/(\w+)\s*\(([^)]*)\)/g)) {
    const [a = 0, b, c, d, e, f] = numbers(args), r = (a * Math.PI) / 180;
    if (name === "matrix") m = multiply(m, [a, b ?? 0, c ?? 0, d ?? 1, e ?? 0, f ?? 0]);
    else if (name === "translate") m = multiply(m, [1, 0, 0, 1, a, b ?? 0]);
    else if (name === "scale") m = multiply(m, [a, 0, 0, b ?? a, 0, 0]);
    else if (name === "rotate") m = multiply(multiply(multiply(m, [1, 0, 0, 1, b ?? 0, c ?? 0]), [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0]), [1, 0, 0, 1, -(b ?? 0), -(c ?? 0)]);
    else if (name === "skewX") m = multiply(m, [1, 0, Math.tan(r), 1, 0, 0]);
    else if (name === "skewY") m = multiply(m, [1, Math.tan(r), 0, 1, 0, 0]);
  }
  return m;
}
// A color as Notes shows it in the other mode: same hue, inverted lightness (measured on device screenshots).
function flip([r, g, b, a]: Color): Color {
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, l2 = 1 - l;
  if (max === min) return [l2, l2, l2, a];
  const sat = (max - min) / (1 - Math.abs(2 * l - 1)), c = (1 - Math.abs(2 * l2 - 1)) * sat, low = l2 - c / 2, k = c / (max - min);
  return [low + (r - min) * k, low + (g - min) * k, low + (b - min) * k, a];
}

// ---- paths -----------------------------------------------------------------------

const MOVE = 0, TO = 1, BEND = 2, CURVE = 3, CLOSE = 4;
/** Points each path code takes. */
export const TAKES = [1, 1, 2, 3, 0];
// An svg arc as curves of a quarter turn or less.
function arc(from: Point, rx: number, ry: number, turn: number, large: boolean, sweep: boolean, to: Point): Point[] {
  const phi = (turn * Math.PI) / 180, cos = Math.cos(phi), sin = Math.sin(phi), dx = (from[0] - to[0]) / 2, dy = (from[1] - to[1]) / 2;
  const x1 = cos * dx + sin * dy, y1 = -sin * dx + cos * dy, grow = Math.max(1, Math.hypot(x1 / rx, y1 / ry));
  rx *= grow; ry *= grow;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry) / (rx * rx * y1 * y1 + ry * ry * x1 * x1) - 1));
  const cx = (k * rx * y1) / ry, cy = (-k * ry * x1) / rx, start = Math.atan2((y1 - cy) / ry, (x1 - cx) / rx);
  let span = Math.atan2((-y1 - cy) / ry, (-x1 - cx) / rx) - start;
  if (sweep && span < 0) span += 2 * Math.PI;
  if (!sweep && span > 0) span -= 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(span) / (Math.PI / 2) - 1e-9)), h = (4 / 3) * Math.tan(span / n / 4), m: Matrix = [rx * cos, rx * sin, -ry * sin, ry * cos, cos * cx - sin * cy + (from[0] + to[0]) / 2, sin * cx + cos * cy + (from[1] + to[1]) / 2];
  const out = Array.from({ length: n }, (_, i) => {
    const [a, b] = [start + (span * i) / n, start + (span * (i + 1)) / n];
    return ([[Math.cos(a) - h * Math.sin(a), Math.sin(a) + h * Math.cos(a)], [Math.cos(b) + h * Math.sin(b), Math.sin(b) - h * Math.cos(b)], [Math.cos(b), Math.sin(b)]] as Point[]).map((p) => apply(m, p));
  }).flat();
  out[out.length - 1] = to;
  return out;
}
/** An svg path's data with every command, absolute and relative, as moves, lines and curves. */
function pathOf(d: string): Path {
  const tokens = d.match(/[a-z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ?? [], path: Path = { codes: [], points: [] };
  let at: Point = [0, 0], start = at, control: Point | undefined, i = 0, cmd = "", last = "", open = false;
  const more = () => i < tokens.length && !/^[a-z]$/i.test(tokens[i]!), num = () => (more() ? Number(tokens[i++]) : 0);
  // An arc's flags may run into the number after them.
  const flag = () => { const t = tokens[i] ?? ""; if (t.length > 1 && /^[01]/.test(t)) { tokens[i] = t.slice(1); return t[0] === "1"; } i++; return t === "1"; };
  const add = (code: number, ...points: Point[]) => {
    if (!open) { path.codes.push(MOVE); path.points.push(at); open = true; }
    path.codes.push(code); path.points.push(...points);
    at = points.at(-1) ?? at;
  };
  while (i < tokens.length) {
    if (/^[a-z]$/i.test(tokens[i]!)) cmd = tokens[i++]!;
    else if (!cmd) break;
    const c = cmd.toUpperCase(), from = at, rel = cmd !== c, point = (): Point => { const x = num(), y = num(); return rel ? [from[0] + x, from[1] + y] : [x, y]; };
    if (c === "Z") { if (open) path.codes.push(CLOSE); at = start; open = false; last = c; cmd = ""; continue; }
    if (!more()) { cmd = ""; continue; }
    const mirror = (kinds: string): Point => (control && kinds.includes(last) ? [2 * from[0] - control[0], 2 * from[1] - control[1]] : from);
    if (c === "M") { at = start = point(); open = false; cmd = rel ? "l" : "L"; }
    else if (c === "L") add(TO, point());
    else if (c === "H") add(TO, [num() + (rel ? from[0] : 0), from[1]]);
    else if (c === "V") add(TO, [from[0], num() + (rel ? from[1] : 0)]);
    else if (c === "C" || c === "S") { const a = c === "C" ? point() : mirror("CS"); control = point(); add(CURVE, a, control, point()); }
    else if (c === "Q" || c === "T") {
      control = c === "Q" ? point() : mirror("QT"); add(BEND, control, point());
    } else if (c === "A") {
      const rx = Math.abs(num()), ry = Math.abs(num()), turn = num(), large = flag(), sweep = flag(), to = point();
      if (!rx || !ry || (from[0] === to[0] && from[1] === to[1])) add(TO, to);
      else { const curves = arc(from, rx, ry, turn, large, sweep, to); for (let k = 0; k < curves.length; k += 3) add(CURVE, ...curves.slice(k, k + 3)); }
    } else break;
    last = c;
  }
  return path;
}
// A path's separate outlines.
function outlines({ codes, points }: Path): Path[] {
  const out: Path[] = [];
  let at = 0;
  for (const code of codes) { if (code === MOVE) out.push({ codes: [], points: [] }); const o = out.at(-1)!; o.codes.push(code); o.points.push(...points.slice(at, (at += TAKES[code]!))); }
  return out;
}
/** Each outline of a path as points at most `step` apart along its curves, a closed one ending where it starts. */
export function flat(path: Path, step = STEP): Point[][] {
  return outlines(path).map(({ codes, points }) => {
    const out = [points[0]!];
    let at = 1;
    for (const code of codes.slice(1)) {
      const a = out.at(-1)!;
      if (code === CLOSE) { if (a[0] !== points[0]![0] || a[1] !== points[0]![1]) out.push(points[0]!); continue; }
      const [b, c, z] = points.slice(at, (at += TAKES[code]!)) as [Point, Point, Point];
      if (code === TO) { out.push(b); continue; }
      // A curve with one control point, as one with two.
      const [p, q, to] = z ? [b, c, z] : [[a[0] + ((b[0] - a[0]) * 2) / 3, a[1] + ((b[1] - a[1]) * 2) / 3], [c[0] + ((b[0] - c[0]) * 2) / 3, c[1] + ((b[1] - c[1]) * 2) / 3], c] as [Point, Point, Point];
      const n = Math.min(200, Math.max(8, Math.ceil((Math.hypot(p[0] - a[0], p[1] - a[1]) + Math.hypot(q[0] - p[0], q[1] - p[1]) + Math.hypot(to[0] - q[0], to[1] - q[1])) / step)));
      const on = (t: number, k: 0 | 1) => (1 - t) ** 3 * a[k] + 3 * (1 - t) ** 2 * t * p[k] + 3 * (1 - t) * t * t * q[k] + t ** 3 * to[k];
      for (let i = 1; i <= n; i++) out.push([on(i / n, 0), on(i / n, 1)]);
    }
    return out;
  });
}
// A line with a point at least every step, corners kept.
const sampled = (points: Point[]) => points.flatMap((b, i): Point[] => {
  const a = points[i - 1];
  if (!a) return [b];
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP));
  return Array.from({ length: n }, (_, k) => [a[0] + ((b[0] - a[0]) * (k + 1)) / n, a[1] + ((b[1] - a[1]) * (k + 1)) / n]);
});
const areaOf = (ring: Point[]) => ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]!; return sum + p[0] * q[1] - q[0] * p[1]; }, 0);
const holds = (ring: Point[], [x, y]: Point) => ring.reduce((inside, p, i) => { const q = ring[(i + 1) % ring.length]!; return p[1] > y !== q[1] > y && x < p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]) ? !inside : inside; }, false);
// Apple fills whatever an outline goes around, so by the even-odd rule each hole is turned to run against the outline it lies in.
function holed(path: Path): Path {
  const rings = flat(path), all = outlines(path).map((o, i) => {
    const deep = rings.filter((ring, k) => k !== i && holds(ring, rings[i]![0]!)).length;
    return areaOf(rings[i]!) > 0 === (deep % 2 === 0) ? o : turned(o);
  });
  return { codes: all.flatMap((o) => o.codes), points: all.flatMap((o) => o.points) };
}
// Cuts lines into dashes, the pattern going on through corners.
function dashed(lines: Point[][], pattern: number[], spend: (n: number) => void): Point[][] {
  const lengths = pattern.length % 2 ? [...pattern, ...pattern] : pattern, out: Point[][] = [];
  for (const line of lines) {
    let i = 0, left = lengths[0]!, run: Point[] = [line[0]!];
    for (let k = 1; k < line.length; k++) {
      let a = line[k - 1]!, far = Math.hypot(line[k]![0] - a[0], line[k]![1] - a[1]);
      const b = line[k]!;
      while (far > left) {
        spend(1);
        a = [a[0] + ((b[0] - a[0]) * left) / far, a[1] + ((b[1] - a[1]) * left) / far];
        far -= left;
        if (!(i % 2)) out.push([...run, a]);
        run = [a];
        i = (i + 1) % lengths.length;
        left = lengths[i]!;
      }
      left -= far;
      if (!(i % 2)) run.push(b);
    }
    if (!(i % 2) && run.length > 1) out.push(run);
  }
  return out;
}
// An open path without its last `back` points of length, and those as a straight line for an arrowhead to end.
function headed({ codes, points }: Path, back: number): [Path | undefined, Path] {
  const n = TAKES[codes.at(-1)!]!, last = points.slice(-n - 1), tip = last.at(-1)!;
  // The segment's part up to `t`, by de Casteljau.
  const upTo = (t: number) => { let row = last; const part = [row[0]!]; while (row.length > 1) { row = row.slice(1).map((p, i): Point => [row[i]![0] + (p[0] - row[i]![0]) * t, row[i]![1] + (p[1] - row[i]![1]) * t]); part.push(row[0]!); } return part; };
  let t = 1;
  while (t > 0 && Math.hypot(upTo(t).at(-1)![0] - tip[0], upTo(t).at(-1)![1] - tip[1]) < back) t -= 1 / 256;
  const part = t > 0 ? upTo(t) : [last[0]!], before = points.slice(0, -n), kept = { codes: t > 0 ? codes : codes.slice(0, -1), points: [...before, ...part.slice(1)] };
  return [kept.codes.length > 1 ? kept : undefined, { codes: [MOVE, TO], points: [part.at(-1)!, tip] }];
}
// The same line drawn from its other end.
const turned = (path: Path): Path => {
  const all = outlines(path).toReversed().map(({ codes, points }) => { const closed = codes.at(-1) === CLOSE; return { codes: [MOVE, ...codes.slice(1, closed ? -1 : undefined).toReversed(), ...(closed ? [CLOSE] : [])], points: points.toReversed() }; });
  return { codes: all.flatMap((o) => o.codes), points: all.flatMap((o) => o.points) };
};
const linesPath = (lines: Point[][]): Path => ({ codes: lines.flatMap((l) => l.map((_, i) => (i ? TO : MOVE))), points: lines.flat() });
/** The box around some points. */
export function boxOf(points: Iterable<Point>) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x, y] of points) { if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y; }
  return { left, top, right, bottom };
}

// A shape element's path, or the box of one Notes has a shape for.
function shapeOf(tag: string, a: Record<string, string>, wide: number, tall: number): Path | { ellipse: boolean; x: number; y: number; width: number; height: number } {
  const n = (name: string) => attr(a, name, /^(y|cy|ry|h)/.test(name) ? tall : wide) ?? 0;
  if (tag === "path") return pathOf(a.d ?? "");
  if (tag === "line") return linesPath([[[n("x1"), n("y1")], [n("x2"), n("y2")]]]);
  if (tag === "polyline" || tag === "polygon") {
    const v = numbers(a.points), points = Array.from({ length: v.length >> 1 }, (_, i): Point => [v[i * 2]!, v[i * 2 + 1]!]), path = linesPath([points]);
    return tag === "polygon" ? { codes: [...path.codes, CLOSE], points } : path;
  }
  if (tag !== "rect") { const [rx, ry] = tag === "circle" ? [n("r"), n("r")] : [n("rx"), n("ry")]; return { ellipse: true, x: n("cx") - rx, y: n("cy") - ry, width: rx * 2, height: ry * 2 }; }
  const [x, y, w, h] = [n("x"), n("y"), n("width"), n("height")], rx = Math.min(a.rx ? n("rx") : n("ry"), w / 2), ry = Math.min(a.ry ? n("ry") : n("rx"), h / 2);
  return rx > 0 && ry > 0 ? pathOf(`M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`) : { ellipse: false, x, y, width: w, height: h };
}

// ---- elements --------------------------------------------------------------------

const SHAPES = new Set(["path", "line", "polyline", "polygon", "rect", "circle", "ellipse"]);
// What draws only where something names it.
const DEFINED = new Set(["defs", "symbol", "marker", "title", "desc", "metadata", "lineargradient", "radialgradient"]);
const GROUPS = new Set(["g", "a", "svg", "switch"]);
const NAMES: Record<string, string> = { clippath: "clip path", "clip-path": "clip path", foreignobject: "foreignObject" };
const TAG = /<(\/)?([A-Za-z][\w:-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/)?>/g;
type Node = { tag: string; a: Record<string, string>; kids: (Node | string)[] };
// A tag's attributes by lowercase name, inline CSS winning as in a browser.
function attrsOf(raw: string): Record<string, string> {
  const a: Record<string, string> = {};
  for (const [, name, double, single] of raw.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[name!.toLowerCase()] = decodeEntities(double ?? single ?? "");
  for (const rule of (a.style ?? "").split(";")) { const at = rule.indexOf(":"); if (at > 0) a[rule.slice(0, at).trim().toLowerCase()] = rule.slice(at + 1).trim(); }
  for (const name in a) if (a[name] === "inherit") delete a[name];
  const size = /[\d.]+(px|pt|r?em|%)/.exec(a.font ?? "")?.[0];
  if (size) a["font-size"] ??= size;
  return a;
}
// An svg as a tree. A shape holds nothing drawn, so one left open ends at its tag.
function parse(svg: string): Node {
  const root: Node = { tag: "", a: {}, kids: [] }, open = [root];
  let read = 0;
  for (const m of svg.matchAll(TAG)) {
    const tag = m[2]!.toLowerCase(), up = open.at(-1)!;
    if (m.index > read) up.kids.push(svg.slice(read, m.index));
    read = m.index + m[0].length;
    if (m[1]) { const at = open.findLastIndex((n) => n.tag === tag); if (at > 0) open.splice(at); continue; }
    const node: Node = { tag, a: attrsOf(m[3]!), kids: [] };
    up.kids.push(node);
    if (!m[4] && !SHAPES.has(tag)) open.push(node);
  }
  return root;
}
const nodesIn = (node: Node) => node.kids.filter((k): k is Node => typeof k !== "string");
const below = (node: Node): Node[] => nodesIn(node).flatMap((n) => [n, ...below(n)]);
const linked = (value: string | undefined) => /#([^"')\s]+)/.exec(value ?? "")?.[1] ?? "";
const inkOf = (name: string) => { const word = name.toLowerCase().replace(/[^a-z]/g, ""); return INKS.filter((ink) => word.startsWith(ink)).sort((a, b) => b.length - a.length)[0]; };

/** Reads an svg's elements in page points, shrunk when it is wider than the page. */
export function readSvg(written: string): Svg {
  const tree = parse(written.replace(/<!--[\s\S]*?-->/g, "")), root = nodesIn(tree).find((n) => n.tag === "svg");
  if (!root) throw new EditRefused("The drawing has no <svg>.");
  const [vx = 0, vy = 0, vw, vh] = numbers(root.a.viewbox), wide = vw ?? attr(root.a, "width", CANVAS) ?? CANVAS, tall = vh ?? attr(root.a, "height", CANVAS) ?? 0, page = Math.min(1, CANVAS / wide);
  const ids = new Map(below(tree).toReversed().flatMap((n) => (n.a.id ? [[n.a.id, n] as const] : []))), dark = root.a.mode === "dark", elements: Element[] = [], left = new Set<string>();
  let budget = MOST;
  const spend = (n: number) => { if ((budget -= n) < 0) throw new EditRefused(`The svg draws more than ${MOST} points. Use fewer or simpler shapes.`); };
  // A gradient paints as its first color, its own or one it borrows.
  const first = (id: string, hops = 0): string => { const n = ids.get(id); return n && hops < 4 ? below(n).find((k) => k.a["stop-color"])?.a["stop-color"] ?? first(linked(n.a.href ?? n.a["xlink:href"]), hops + 1) : "black"; };
  const colorOf = (text: string, opacity: number, current: string): Color | null => {
    const said = text.includes("url(") ? first(linked(text)) : text.trim(), named = /^currentcolor$/i.test(said) ? current : said, c = !named || named === "none" || named === "transparent" ? null : Bun.color(named, "{rgba}");
    if (!c || !(c.a * opacity > 0)) return null;
    const color: Color = [c.r / 255, c.g / 255, c.b / 255, Math.round(c.a * opacity * 100) / 100];
    return dark ? flip(color) : color;
  };
  const styled = (a: Record<string, string>, up: Style): Style => {
    for (const name of ["mask", "clip-path", "filter"]) if ((a[name] ?? "none") !== "none") left.add(NAMES[name] ?? name);
    for (const name of ["fill", "stroke"]) if (a[name]?.includes("url(") && ids.get(linked(a[name]))?.tag === "pattern") left.add("pattern");
    // A transform turns about its origin; one given by the shape's own box is unknown here.
    const [ox = 0, oy = 0] = numbers(a["transform-origin"]), about = a.transform && a["transform-origin"];
    if (about && !/^[-\d.\s,px]+$/.test(about)) left.add("transform-origin");
    const turn = about && /^[-\d.\s,px]+$/.test(about) ? multiply(multiply([1, 0, 0, 1, ox, oy], transformOf(a.transform!)), [1, 0, 0, 1, -ox, -oy]) : transformOf(a.transform ?? "");
    const rule = a["fill-rule"], tip = (name: string, was: boolean) => { const value = a[name] ?? a.marker; return value === undefined ? was : value !== "none"; };
    return {
      id: a.id ?? up.id, color: a.color ?? up.color, fill: a.fill ?? up.fill, stroke: a.stroke ?? up.stroke, width: attr(a, "stroke-width") ?? up.width,
      opacity: up.opacity * (attr(a, "opacity") ?? 1), fillOpacity: attr(a, "fill-opacity") ?? up.fillOpacity, strokeOpacity: attr(a, "stroke-opacity") ?? up.strokeOpacity,
      ink: a.ink === undefined ? up.ink : inkOf(a.ink), dash: a["stroke-dasharray"] === undefined ? up.dash : numbers(a["stroke-dasharray"]),
      matrix: a.transform ? multiply(up.matrix, turn) : up.matrix, size: attr(a, "font-size", up.size, up.size) ?? up.size, anchor: a["text-anchor"] ?? up.anchor, baseline: a["dominant-baseline"] ?? up.baseline,
      odd: rule === undefined ? up.odd : rule === "evenodd", tips: [tip("marker-start", up.tips[0]), tip("marker-end", up.tips[1])], wrap: attr(a, "inline-size") ?? up.wrap,
    };
  };
  const draw = ({ tag, a }: Node, s: Style) => {
    const shape = shapeOf(tag, a, wide, tall), m = s.matrix, scale = scaleOf(m), level = Math.abs(m[1]) + Math.abs(m[2]) < 1e-9;
    if ("ellipse" in shape ? !(shape.width > 0 && shape.height > 0) : shape.points.length < 2) return;
    // A shape is an outline unless it names a fill, black when it names no color at all.
    const fill = tag === "line" ? null : colorOf(s.fill, s.opacity * s.fillOpacity, s.color), width = s.width * scale;
    const stroke = width > 0 ? colorOf(s.stroke || (s.fill ? "" : "black"), s.opacity * s.strokeOpacity, s.color) : null;
    if (!fill && !stroke) return;
    const add = (more: Partial<Paint> = {}, path?: Path) => {
      const paint: Paint = { fill, stroke, width: stroke ? width : 0, tips: [false, false], ...more };
      if (path || !("ellipse" in shape)) return void elements.push({ id: s.id, kind: "path", path: path!, paint });
      const [p, q] = [apply(m, [shape.x, shape.y]), apply(m, [shape.x + shape.width, shape.y + shape.height])];
      elements.push({ id: s.id, kind: shape.ellipse ? "ellipse" : "rect", x: Math.min(p[0], q[0]), y: Math.min(p[1], q[1]), width: Math.abs(q[0] - p[0]), height: Math.abs(q[1] - p[1]), paint });
    };
    const outline = (): Path => {
      const { x = 0, y = 0, width: w = 0, height: h = 0 } = "ellipse" in shape ? shape : {};
      const own = !("ellipse" in shape) ? shape : pathOf(shape.ellipse ? `M${x} ${y + h / 2}a${w / 2} ${h / 2} 0 1 1 ${w} 0a${w / 2} ${h / 2} 0 1 1 ${-w} 0Z` : `M${x} ${y}h${w}v${h}h${-w}Z`);
      spend(own.points.length);
      const path = { codes: own.codes, points: own.points.map((p) => apply(m, p)) };
      return fill && s.odd ? holed(path) : path;
    };
    const cut = s.dash.some((n) => n > 0) && s.dash.every((n) => n >= 0) && s.dash.reduce((sum, n) => sum + n, 0) * scale >= 1;
    const own = "ellipse" in shape && level && !s.ink && !cut ? undefined : outline();
    const tips: Paint["tips"] = !own || own.codes.at(-1) === CLOSE ? [false, false] : s.tips, bare = !tips[0] && !tips[1];
    if (!own || !stroke || (!s.ink && !cut && (bare || (isLine(own) && !fill)))) return add({ tips }, own);
    if (fill) add({ stroke: null, width: 0 }, own);
    if (!s.ink) {
      // Notes colors an arrowhead only at the end of a line of one segment, so any other line gives its last bit to one.
      const heads: Path[] = [];
      let body: Path | undefined = own;
      for (const from of [false, true]) if (tips[from ? 0 : 1] && body) {
        const [rest, head]: [Path | undefined, Path] = headed(from ? turned(body) : body, width * HEAD);
        heads.push(head);
        body = rest && from ? turned(rest) : rest;
      }
      const line = body && cut ? linesPath(dashed(flat(body), s.dash.map((n) => n * scale), spend)) : body;
      if (line?.codes.length) add({ fill: null }, line);
      for (const head of heads) add({ fill: null, tips: [false, true] }, head);
      return;
    }
    const whole = flat(own), lines = cut ? dashed(whole, s.dash.map((n) => n * scale), spend) : whole;
    const piece = (line: Point[], back: number): Point[] => { const tip = line.at(-1)!; return [sampled(line).findLast((p) => Math.hypot(p[0] - tip[0], p[1] - tip[1]) >= back) ?? line[0]!, tip]; };
    const ends = [...(tips[0] && whole[0]!.length > 1 ? [whole[0]!.toReversed()] : []), ...(tips[1] && whole.at(-1)!.length > 1 ? [whole.at(-1)!] : [])];
    // Ink has no arrowheads of its own, so each is a stroke of two short lines.
    const arm = Math.max(10, width * 4);
    for (const line of ends) {
      const [from, tip] = piece(line, arm) as [Point, Point], turn = Math.atan2(from[1] - tip[1], from[0] - tip[0]);
      lines.push([turn - 0.5, turn + 0.5].map((a): Point => [tip[0] + arm * Math.cos(a), tip[1] + arm * Math.sin(a)]).toSpliced(1, 0, tip));
    }
    for (const line of lines) { spend(line.reduce((sum, p, i) => sum + (i ? Math.hypot(p[0] - line[i - 1]![0], p[1] - line[i - 1]![1]) / STEP : 1), 0)); elements.push({ id: s.id, kind: "stroke", points: sampled(line), ink: s.ink, color: stroke, width }); }
  };
  // A label is one text box; a line that starts at its own place is another, unless it follows as a device spaces lines.
  const write = (node: Node, s: Style) => {
    type Run = { text: string; at: Point; s: Style };
    const runs: Run[] = [], start: Point = [0, 0];
    // Gives where the text after it stands.
    const walkText = (n: Node, style: Style, at: Point): Point => {
      const num = (name: string) => attr(n.a, name, name.endsWith("x") ? wide : tall, style.size), x = num("x"), y = num("y"), dy = num("dy") ?? 0;
      let next: Point = [(x ?? at[0]) + (num("dx") ?? 0), (y ?? at[1]) + dy];
      const last = runs.at(-1);
      if (n === node || x !== undefined || y !== undefined || dy) {
        const follows = last?.text.trim() && next[0] === last.at[0] && Math.abs(next[1] - last.at[1] - style.size * LINE * last.text.split("\n").length) < style.size * 0.05;
        if (last && follows) last.text += "\n"; else runs.push({ text: "", at: next, s: style });
      }
      const keeps = (n.a["xml:space"] ?? node.a["xml:space"]) === "preserve";
      for (const kid of n.kids) if (typeof kid === "string") {
        const run = runs.at(-1)!, text = decodeEntities(kid);
        // A box has one look, that of its first words.
        if (!run.text.trim() && text.trim()) run.s = { ...style, keeps };
        run.text += keeps ? text.replace(/\s/g, (c) => (c === "\n" ? " " : c)) : text.replace(/\s+/g, " ");
      } else if (kid.tag === "textpath") left.add("textPath"); else if (kid.tag === "tspan" || kid.tag === "a") next = walkText(kid, styled(kid.a, style), next);
      return next;
    };
    walkText(node, s, start);
    for (const { text, at, s } of runs) {
      const words = s.keeps ? text : text.split("\n").map((l) => l.trim()).join("\n"), color = colorOf(s.fill, s.opacity * s.fillOpacity, s.color) ?? colorOf(s.stroke, s.opacity * s.strokeOpacity, s.color) ?? colorOf("black", s.opacity, ""), down = /^(middle|central)$/.test(s.baseline) ? 0.35 : /^(hanging|text-before-edge|text-top)$/.test(s.baseline) ? 0.8 : 0;
      if (!words.trim() || !color) continue;
      spend(words.length);
      if (Math.abs(s.matrix[1]) > 1e-9) left.add("turned text, which stands level");
      const [x, y] = apply(s.matrix, [at[0], at[1] + down * s.size]), scale = scaleOf(s.matrix);
      elements.push({ id: s.id, kind: "text", text: words, x, y, size: s.size * scale, anchor: s.anchor === "middle" || s.anchor === "end" ? s.anchor : "start", color, ...(s.wrap && { wrap: s.wrap * scale }) });
    }
  };
  const walk = (nodes: Node[], up: Style, deep = 0) => {
    for (const n of nodes) {
      if (DEFINED.has(n.tag) || n.a.display === "none" || n.a.visibility === "hidden") continue;
      const s = styled(n.a, up);
      spend(1);
      if (SHAPES.has(n.tag)) draw(n, s);
      else if (n.tag === "text") write(n, s);
      else if (GROUPS.has(n.tag)) walk(nodesIn(n), n.tag === "svg" ? framed(n, n, s) : s, deep);
      else if (n.tag === "image" && n.a.alt && n.a.id && !n.a.href) { const [x, y] = apply(s.matrix, [attr(n.a, "x") ?? 0, attr(n.a, "y") ?? 0]), k = scaleOf(s.matrix); elements.push({ id: n.a.id, kind: "image", x, y, width: (attr(n.a, "width") ?? 0) * k, height: (attr(n.a, "height") ?? 0) * k }); }
      else if (n.tag === "use") {
        const target = ids.get(linked(n.a.href ?? n.a["xlink:href"]));
        if (!target) { left.add("use of a missing id"); continue; }
        if (deep > 20) spend(MOST);
        const copy = framed(n, target, { ...s, id: n.a.id ?? up.id }), { id: _, ...a } = target.a;
        walk(target.tag === "symbol" || target.tag === "svg" ? nodesIn(target) : [{ ...target, a }], copy, deep + 1);
      } else left.add(NAMES[n.tag] ?? n.tag);
    }
  };
  // Where a copy or an inner svg stands: at its place, its own viewBox fitted to its size.
  const framed = (n: Node, target: Node, s: Style): Style => {
    const [bx = 0, by = 0, bw = 0, bh = 0] = numbers(target.tag === "symbol" || target.tag === "svg" ? target.a.viewbox : ""), w = attr(n.a, "width", wide) ?? attr(target.a, "width", wide) ?? bw, h = attr(n.a, "height", tall) ?? attr(target.a, "height", tall) ?? bh, k = bw > 0 && bh > 0 ? Math.min(w / bw, h / bh) : 1;
    return { ...s, matrix: multiply(s.matrix, [k, 0, 0, k, (attr(n.a, "x", wide) ?? 0) + (bw ? (w - bw * k) / 2 : 0) - bx * k, (attr(n.a, "y", tall) ?? 0) + (bh ? (h - bh * k) / 2 : 0) - by * k]) };
  };
  const base: Style = { color: "black", fill: "", stroke: "", width: 1, opacity: 1, fillOpacity: 1, strokeOpacity: 1, dash: [], matrix: [page, 0, 0, page, -vx * page, -vy * page], size: 16, anchor: "start", baseline: "", odd: false, tips: [false, false] };
  walk(nodesIn(root), { ...styled(root.a, base), id: undefined });
  return { elements, wide: wide * page, tall: tall * page, left: [...left] };
}
