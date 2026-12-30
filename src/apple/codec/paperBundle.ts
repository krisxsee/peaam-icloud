/** Builds a drawing (`com.apple.paper`) as Notes stores one: a zipped SQLite of CRDT records, laid out as in captured drawings. */

import { BinaryReader, BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const INKS = ["pen", "monoline", "pencil", "marker", "fountain", "watercolor", "crayon"] as const;
export type Ink = (typeof INKS)[number];
export type Point = [number, number];
/** RGBA, each 0 to 1. */
export type Color = [number, number, number, number];
/** Moves (0), lines (1), curves with one (2) or two control points (3) and closings (4), and the points they take in turn. */
export type Path = { codes: number[]; points: Point[] };
/** `width` is the stroke width in points as Notes paints it. */
export type StrokeInput = { points: Point[]; ink: Ink; color: Color; width: number };
type Frame = { x: number; y: number; width: number; height: number };
/** A text box: frame in points from the top left, alignment, size in points. */
export type TextInput = Frame & { kind: "text"; text: string; anchor: "start" | "middle" | "end"; size: number; color: Color };
/** A shape with its fill, its line and the arrowheads at the line's ends. A path's points are in page points. */
export type ShapeInput = Frame & { fill: Color | null; stroke: Color | null; line: number; tips: [boolean, boolean] } & ({ kind: "rect" | "ellipse" } | { kind: "path"; path: Path });
/** `id` is the drawing attachment's identifier: a device finds the stroke canvas by it, and starts a new one when missing. `page` holds shapes and text boxes back to front. */
type DrawingInput = { id: string; width: number; height: number; strokes: StrokeInput[]; page: (TextInput | ShapeInput)[] };

// ---- protobuf writing ---------------------------------------------------------

const varint = (n: number | bigint): Uint8Array => new BinaryWriter().uint64(n).finish();

const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

const vi = (field: number, value: number | bigint) => concat(varint(field << 3), varint(value));
const len = (field: number, value: Uint8Array | string) => {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return concat(varint((field << 3) | 2), varint(bytes.length), bytes);
};
const f32 = (field: number, value: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, value, true);
  return concat(varint((field << 3) | 5), b);
};
const f64 = (field: number, value: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, value, true);
  return concat(varint((field << 3) | 1), b);
};

// ---- CRDT pieces -----------------------------------------------------------------

const uuid = () => new Uint8Array(randomBytes(16));
const objectId = (u: Uint8Array) => concat(Uint8Array.of(0x02), u);
const DEFAULT_ID = new TextEncoder().encode("\x01default");
/** Every stroke's point list carries this same table entry in captures. */
const STROKE_TABLE_UUID = Uint8Array.from(Buffer.from("d9534048e8d2467581808e822dd01ad4", "hex"));

/** A set of clock values as (gap, run) pairs: `(0,3)` is clocks 0-2, `(1,1)(1,n)` is clock 1 then 3..3+n-1. */
const clocks = (...pairs: [number, number][]) => concat(...pairs.map(([gap, run]) => concat(varint(gap), varint(run))));
const stamp = (site: number, set: Uint8Array) => concat(len(1, Uint8Array.of(site)), len(2, len(2, set)));
/** A pointer to another record, as it appears inside values: field 8 -> 5 -> 2 -> id. */
const ref = (id: Uint8Array) => len(8, len(5, len(2, id)));
const version = (set: Uint8Array, replica: Uint8Array) => concat(len(2, len(7, concat(len(1, Uint8Array.of(0)), len(2, len(2, set))))), len(6, len(1, replica)));
const childCounts = (ids: Uint8Array[]) => concat(...ids.map((id) => len(2, len(2, id))), len(3, new Uint8Array(ids.length).fill(1)));
/** Big-endian floats of `size` bytes each: a rect is four doubles, a color four singles. */
const floatsBE = (size: 4 | 8, ...values: number[]) => {
  const b = new Uint8Array(values.length * size), v = new DataView(b.buffer);
  values.forEach((n, i) => (size === 8 ? v.setFloat64(i * 8, n) : v.setFloat32(i * 4, n)));
  return b;
};
const rect = (x: number, y: number, w: number, h: number) => floatsBE(8, x, y, w, h);
const NULL_RECT = rect(Infinity, Infinity, 0, 0);
const table = (uuids: Uint8Array[], keys: string[]) => len(6, concat(len(1, concat(...uuids)), ...keys.map((k) => len(2, k))));
const CRDT_HEADER = Uint8Array.from([0x63, 0x72, 0x64, 0x74, 6, 0, 0, 0]);
const record = (body: Uint8Array) => concat(CRDT_HEADER, body);
const keyIndexes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i);
const entry = (header: Uint8Array, value: Uint8Array) => len(2, len(1, concat(len(1, header), len(2, value))));

/** Each tool as captured: Apple's ink name, its steady 16-bit point values, `scale`, its measured (weight, stroke width) pairs, and `bound`, whether its width stays inside that measured range, and `fade`, measured (opacity, stroke width) pairs for a tool that lightens as it widens. */
type InkSpec = { name: string; variant?: string; aspect: number; force: number; azimuth: number; altitude: number; opacity: number; scale: [number, number][]; bound?: true; fade?: [number, number][]; extra?: Uint8Array };
const INK: Record<Ink, InkSpec> = {
  pen: { name: "pen", aspect: 1000, force: 1062, azimuth: 34061, altitude: 15854, opacity: 32767, scale: [[-1, 2.7604], [-0.5, 3.0283], [0, 3.4832], [0.5, 4.2096], [1, 6.3563]], bound: true },
  monoline: { name: "pen", variant: "fixed-width", aspect: 1000, force: 1248, azimuth: 34115, altitude: 17689, opacity: 32767, scale: [[0.5, 2.5], [1, 3], [2, 4], [3, 5], [4, 6]] },
  pencil: { name: "pencil", aspect: 1000, force: 1609, azimuth: 28101, altitude: 23606, opacity: 14066, scale: [[-1, 1.2], [-0.5, 1.9], [0, 2.6], [0.5, 3.3], [1, 4]], bound: true, fade: [[21120, 1.2], [18373, 1.9], [14066, 2.6], [10644, 3.3], [4762, 4]] },
  marker: { name: "marker", variant: "linear", aspect: 819, force: 1452, azimuth: 37578, altitude: 16038, opacity: 32767, scale: [[-1, 5], [-0.5, 14.639], [0, 24.711], [0.5, 34.735], [1, 44.497]], bound: true },
  fountain: { name: "fountainpen", aspect: 1000, force: 1735, azimuth: 18115, altitude: 11150, opacity: 32767, scale: [[1.5, 2.433], [2.5, 2.693], [4, 3.04], [8, 3.699], [14, 4.11]], bound: true, extra: Uint8Array.of(0x38, 3) },
  watercolor: { name: "watercolor", aspect: 1000, force: 1286, azimuth: 32444, altitude: 17807, opacity: 5354, scale: [[10, 9.33], [20, 19.74], [40, 39.56], [60, 60.09], [80, 76.57]] },
  crayon: { name: "crayon", aspect: 1000, force: 1841, azimuth: 12764, altitude: 6191, opacity: 31836, scale: [[10, 5.49], [20, 11.18], [30, 15.81], [40, 23.08], [50, 26.71]] },
};
// Notes paints a liner or pen stroke of stored width w as 2w - 4 points, measured from 2.5 to 30; other tools paint their stored width.
const stored = (ink: InkSpec, width: number) => (ink.name === "pen" ? width / 2 + 2 : width);
const shown = (ink: InkSpec, width: number) => (ink.name === "pen" ? width * 2 - 4 : width);
const THINNEST = 0.5; // points of the thinnest line a read shows
/** The width a tool paints when asked for `width`: pen, pencil, marker and fountain pen stay inside their measured range. */
export const nibWidth = (ink: Ink, width: number) => {
  const spec = INK[ink], { scale, bound } = spec;
  return bound ? Math.max(shown(spec, scale[0]![1]), Math.min(shown(spec, scale[scale.length - 1]![1]), width)) : width;
};
/** The width for a stored weight (`from` 0), or the weight for a width (`from` 1): interpolated between measured pairs, flat beyond the ends. */
const interpolate = (scale: [number, number][], value: number, from: 0 | 1) => {
  const above = scale.findIndex((pair) => pair[from] >= value);
  const i = above < 0 ? scale.length - 1 : Math.max(above, 1);
  const a = scale[i - 1]!, b = scale[i]!, to = from ? 0 : 1;
  return a[to] + Math.max(0, Math.min(1, (value - a[from]) / (b[from] - a[from]))) * (b[to] - a[to]);
};
const widthFor = (scale: [number, number][], weight: number) => interpolate(scale, weight, 0);
const weightFor = (scale: [number, number][], width: number) => interpolate(scale, width, 1);
export const APPLE_EPOCH = Date.UTC(2001, 0, 1);

// A point's channels by mask bit, in bytes: place, time, width, aspect, edge, force, azimuth, altitude, opacity, second scale, and what later inks add.
const CHANNELS = [8, 4, 4, 2, 2, 2, 2, 2, 2, 4, 2, 2, 2, 2, 2, 2], WIDE = 2, OPACITY = 8;
// Where a mask's channels start, by bit; `size` is all of them together.
function channels(mask: number): { at: Map<number, number>; size: number } {
  const at = new Map<number, number>();
  let size = 0;
  CHANNELS.forEach((bytes, bit) => { if ((mask >> bit) & 1) { at.set(bit, size); size += bytes; } });
  return { at, size };
}
// A stroke whose points hold only place and time presses evenly all along, as the ones written here.
const EVEN = 3;

type Row = { id: Uint8Array; version: Uint8Array; retain: number; children?: Uint8Array[]; data: Uint8Array };

function strokeRows(s: StrokeInput, clock: number, replica: Uint8Array, seq: number): { node: Uint8Array; rows: Row[] } {
  const nodeId = objectId(uuid());
  const propsId = objectId(uuid());
  const inkId = objectId(uuid());
  const strokeId = objectId(uuid());
  const set = clocks([clock, 1]);
  const ver = version(set, replica);
  const n = s.points.length;

  // Points carry x, y and seconds since the stroke began; width, force and tilt are stored once in field 6, as Apple does.
  const pts = new Uint8Array(n * 12);
  const v = new DataView(pts.buffer);
  s.points.forEach(([x, y], i) => {
    v.setFloat32(i * 12, x, true);
    v.setFloat32(i * 12 + 4, y, true);
    v.setFloat32(i * 12 + 8, i * 0.01, true);
  });
  const ink = INK[s.ink];
  const constants = new Uint8Array(20);
  const c = new DataView(constants.buffer);
  const width = stored(ink, s.width);
  c.setFloat32(0, width, true);
  [ink.aspect, 0, ink.force, ink.azimuth, ink.altitude, ink.fade ? Math.round(weightFor(ink.fade, s.width)) : ink.opacity].forEach((value, i) => c.setUint16(4 + i * 2, value, true));
  // Watercolor stores its bleed radius here, four fifths of its width in captures; other tools store 1.
  c.setFloat32(16, s.ink === "watercolor" ? s.width * 0.8 : 1, true);
  const stroke = record(concat(
    len(1, len(10, len(1, concat(
      len(1, concat(len(1, Uint8Array.of(0)), len(2, len(2, clocks([0, n]))))),
      len(2, concat(len(1, uuid()), f64(2, (Date.now() - APPLE_EPOCH) / 1000 + seq), vi(3, n), vi(4, EVEN), vi(5, 1020), len(6, constants), len(7, pts), vi(8, 1))),
    )))),
    table([STROKE_TABLE_UUID], []),
  ));

  const [r, g, b, a] = s.color;
  const weight = weightFor(ink.scale, width);
  const rgbaOf = (field: number, k: number, alpha: number) => len(field, concat(f32(1, r * k), f32(2, g * k), f32(3, b * k), f32(4, alpha)));
  const inkValue = len(9, len(1, len(4, concat(
    rgbaOf(1, 1, a),
    len(2, `com.apple.ink.${ink.name}`),
    vi(3, 3),
    ...(ink.variant ? [len(4, ink.variant)] : []),
    // A device's marker keeps two darker shades of its color beside it.
    ...(s.ink === "marker" ? [rgbaOf(5, 0.15, 1), rgbaOf(6, 0.85, 1)] : []),
    ...(ink.extra ? [ink.extra] : []),
    f64(8, weight),
  ))));
  const inkRow = record(concat(len(1, len(4, concat(len(1, keyIndexes(1)), entry(vi(2, 1), inkValue)))), table([uuid()], ["ink"])));

  const properties = len(14, concat(len(1, Uint8Array.of(0, 2, 3, 7)), len(2, vi(1, 4582371208384 + seq * 4096)), len(2, vi(5, 0)), len(2, ref(strokeId)), len(2, vi(6, 2))));
  const props = record(concat(
    len(1, len(4, concat(len(1, keyIndexes(2)), entry(new Uint8Array(), ref(inkId)), entry(concat(vi(1, 1), vi(2, 5)), properties)))),
    table([uuid(), uuid(), uuid()], ["inherited", "properties"]),
  ));

  const node = record(concat(len(1, len(1, concat(len(1, new Uint8Array()), len(2, len(12, len(2, ref(propsId))))))), table([uuid()], [])));

  return {
    node: nodeId,
    rows: [
      { id: nodeId, version: ver, retain: 1, children: [propsId], data: node },
      { id: propsId, version: ver, retain: 1, children: [strokeId, inkId], data: props },
      { id: inkId, version: ver, retain: 1, data: inkRow },
      { id: strokeId, version: ver, retain: 1, data: stroke },
    ],
  };
}

// Notes' alignment values: 0 left, 2 center, 4 right.
const ALIGN = { start: 0, middle: 2, end: 4 } as const;

const FONT = "Helvetica";
// A text box as captured from Notes: one record with its frame, font, color and editable text.
function textRow(t: TextInput): Uint8Array {
  const keys = ["frame", "strokeColor", "strokeWidth", "type", "opacity", "color", "direction", "font", FONT, "alignment", "text", "emptyStringAttributes", "resizeBehavior", "secondaryProperties"];
  const at = (k: string) => keys.indexOf(k);
  const length = t.text.length;
  const font = len(14, concat(len(2, vi(3, at(FONT))), len(2, f32(15, t.size)), len(2, vi(5, 0)), len(2, vi(3, at(FONT)))));
  const color = len(4, floatsBE(4, ...t.color));
  const runs = [[at("color"), color], [at("direction"), vi(5, 1)], [at("font"), font], [at("alignment"), vi(5, ALIGN[t.anchor])]] as const;
  const text = len(5, concat(
    len(1, t.text),
    len(3, concat(len(1, vi(1, 5)), len(4, Uint8Array.of(1)))),
    len(3, concat(len(1, vi(1, 6)), vi(2, length), len(3, vi(1, 7)), len(4, Uint8Array.of(2)))),
    len(3, len(1, concat(vi(1, 5), vi(2, 0xffffffff)))),
    len(4, stamp(6, clocks([0, length]))),
    len(5, stamp(7, clocks([0, length]))),
    len(6, concat(vi(1, length), ...runs.map(([key, value]) => len(2, concat(vi(1, key), len(2, value)))), len(3, concat(vi(1, 8), vi(2, 1))))),
  ));
  const empty = len(9, len(1, len(11, concat(...runs.flatMap(([key, value]) => [len(1, vi(3, key)), len(1, value)])))));
  const secondary = len(2, len(4, concat(len(1, Uint8Array.of(at("text"), at("emptyStringAttributes"), at("resizeBehavior"))), len(2, text), entry(concat(vi(1, 9), vi(2, 1)), empty), entry(concat(vi(1, 10), vi(2, 2)), vi(5, 4)))));
  return record(concat(
    len(1, len(4, concat(
      len(1, Uint8Array.of(0, 1, 2, 3, 4, at("secondaryProperties"))),
      entry(vi(2, 1), len(4, rect(t.x, t.y, t.width, t.height))),
      entry(vi(1, 1), len(9, len(1, len(4, new Uint8Array(16))))),
      entry(concat(vi(1, 2), vi(2, 1)), f64(2, 5)),
      entry(vi(1, 3), len(12, len(2, len(14, new Uint8Array())))),
      entry(vi(1, 4), f64(2, 1)),
      secondary,
    ))),
    table(Array.from({ length: 11 }, (_, i) => (i === 5 ? new Uint8Array(16) : uuid())), keys),
  ));
}

const doublesLE = (values: number[]) => { const b = new Uint8Array(values.length * 8), v = new DataView(b.buffer); values.forEach((n, i) => v.setFloat64(i * 8, n, true)); return b; };
const doublesBE = (values: number[]) => doublesLE(values.toReversed()).reverse();
const KINDS = { rect: 0, ellipse: 1, path: 3 } as const, LINE = 2;
/** Whether a path is what Notes calls a line: one segment, straight or with a single bend. */
export const isLine = ({ codes }: Path) => codes.length === 2 && (codes[1] === 1 || codes[1] === 2);
const HAIR = 0.001; // the least side of a frame, so a level line still has one
// A shape's values by key, as a device names them. Points are parts of the frame: a path's as written, a line's its start, its middle on the curve and its end.
function shapeValues(s: ShapeInput): Map<string, Uint8Array> {
  const paint = (c: Color | null) => len(9, c ? len(1, len(4, floatsBE(4, ...c))) : new Uint8Array()), [w, h] = [Math.max(HAIR, s.width), Math.max(HAIR, s.height)], line = s.kind === "path" && !s.fill && isLine(s.path), kind = line ? LINE : KINDS[s.kind];
  const at = ([x, y]: Point): Point => [(x - s.x) / w, (y - s.y) / h], middle = ([a, b, c = b]: Point[]): Point => (c === b ? [(a![0] + b![0]) / 2, (a![1] + b![1]) / 2] : [(a![0] + 2 * b![0] + c![0]) / 4, (a![1] + 2 * b![1] + c![1]) / 4]);
  const outline = s.kind === "path" && line ? len(14, concat(...[s.path.points[0]!, middle(s.path.points), s.path.points.at(-1)!].map((p) => len(2, len(4, doublesBE(at(p))))))) : s.kind === "path" ? len(4, concat(len(1, Uint8Array.from(s.path.codes)), len(4, doublesLE(s.path.points.flatMap(at))))) : len(14, new Uint8Array());
  return new Map([
    ["frame", len(4, rect(s.x, s.y, w, h))], ["strokeColor", paint(s.stroke)], ["strokeWidth", f64(2, s.line)], ["type", len(12, concat(...(kind ? [vi(1, kind)] : []), len(2, outline)))], ["opacity", f64(2, 1)], ["fillColor", paint(s.fill)],
    ...s.tips.flatMap((tip, i) => (tip ? [[TIPS[i]!, vi(5, 1)] as const] : [])),
  ]);
}
const TIPS = ["startLineEnd", "endLineEnd"];
function shapeRow(s: ShapeInput): Uint8Array {
  const all = [...shapeValues(s)];
  return record(concat(len(1, len(4, concat(len(1, keyIndexes(all.length)), ...all.map(([, v], i) => entry(concat(...(i ? [vi(1, i)] : []), vi(2, 1)), v))))), table(all.map(uuid), all.map(([key]) => key))));
}
const pageRow = (e: TextInput | ShapeInput) => (e.kind === "text" ? textRow(e) : shapeRow(e));

/** The drawing's SQLite database bytes, with the record ids of its strokes and of the page's shapes and text boxes. */
function buildPaperDatabase(input: DrawingInput): { bytes: Uint8Array; items: string[]; page: string[] } {
  const replica = uuid();
  const canvasId = objectId(Uint8Array.from(Buffer.from(input.id.replace(/-/g, ""), "hex")));
  const n = input.strokes.length;
  const strokes = input.strokes.map((s, i) => strokeRows(s, 3 + i, replica, i));

  const tree = len(9, concat(
    len(1, concat(
      vi(1, 4),
      len(2, stamp(5, clocks([0, n]))),
      ...strokes.map((s, i) => len(4, concat(len(1, ref(s.node)), len(3, stamp(5, clocks([i, 1])))))),
    )),
    len(2, concat(
      len(3, concat(len(1, vi(1, 1)), len(4, Uint8Array.of(1)))),
      len(3, concat(len(1, vi(1, 2)), vi(2, n), len(3, vi(1, 3)), len(4, Uint8Array.of(2)))),
      len(3, len(1, concat(vi(1, 1), vi(2, 0xffffffff)))),
      len(4, stamp(2, clocks([0, n]))),
      len(5, stamp(3, clocks([0, n]))),
    )),
    ...strokes.map((_, i) => len(3, vi(1, 6 + i))),
  ));
  // A canvas with no strokes has no stroke list: one with an empty run in it is no list a device writes.
  const canvas = record(concat(
    len(1, len(4, concat(len(1, keyIndexes(n ? 2 : 1)), entry(new Uint8Array(), len(4, NULL_RECT)), ...(n ? [len(2, tree)] : [])))),
    n ? table([uuid(), new Uint8Array(16), uuid(), uuid(), uuid(), uuid(), ...strokes.map(uuid)], ["canvasBounds", "strokes"]) : table([uuid()], ["canvasBounds"]),
  ));

  // The drawing's list of shapes and text boxes has the shape of the canvas's stroke list, its sites two places on for the drawing's extra keys.
  const t = input.page.length;
  const page = input.page.map((e) => ({ id: objectId(uuid()), data: pageRow(e) }));
  const elements = len(9, concat(
    len(1, concat(
      vi(1, 4),
      len(2, stamp(7, clocks([0, t]))),
      ...page.map((box, i) => len(4, concat(len(1, len(12, concat(vi(1, 5), len(2, ref(box.id))))), len(3, stamp(7, clocks([i, 1])))))),
    )),
    len(2, concat(
      len(3, concat(len(1, vi(1, 3)), len(4, Uint8Array.of(1)))),
      len(3, concat(len(1, vi(1, 4)), vi(2, t), len(3, vi(1, 5)), len(4, Uint8Array.of(2)))),
      len(3, len(1, concat(vi(1, 3), vi(2, 0xffffffff)))),
      len(4, stamp(4, clocks([0, t]))),
      len(5, stamp(5, clocks([0, t]))),
    )),
    ...page.map((_, i) => len(3, vi(1, 8 + i))),
  ));

  const bounds = rect(0, 0, input.width, input.height);
  const drawing = record(concat(
    len(1, len(4, concat(len(1, keyIndexes(t ? 4 : 3)), entry(vi(2, 12), len(4, bounds)), entry(concat(vi(1, 1), vi(2, 1)), len(4, bounds)), entry(concat(vi(1, 2), vi(2, 1)), len(9, len(1, ref(canvasId)))), ...(t ? [len(2, elements)] : [])))),
    t ? table([uuid(), uuid(), uuid(), new Uint8Array(16), uuid(), uuid(), uuid(), uuid(), ...page.map(uuid)], ["bounds", "frame", "drawing", "subelements"]) : table([uuid(), uuid(), uuid()], ["bounds", "frame", "drawing"]),
  ));

  const total = 3 + n + t;
  const root = concat(len(3, len(5, len(2, DEFAULT_ID))), len(5, concat(len(1, Uint8Array.of(0)), len(2, len(2, clocks([0, total]))))), len(6, len(1, replica)), len(8, uuid()));

  const rows: Row[] = [
    { id: DEFAULT_ID, version: version(!t ? clocks([0, 3]) : n ? clocks([0, 3], [n, t]) : clocks([0, 3 + t]), replica), retain: 0, children: [...page.map((box) => box.id), canvasId], data: drawing },
    { id: canvasId, version: version(n ? clocks([1, 1], [1, n]) : clocks([1, 1]), replica), retain: 1, ...(n && { children: strokes.map((s) => s.node) }), data: canvas },
    ...strokes.flatMap((s) => s.rows),
    ...page.map((box, i) => ({ id: box.id, version: version(clocks([3 + n + i, 1]), replica), retain: 1, data: box.data })),
  ];

  const db = new Database(":memory:");
  db.exec("PRAGMA application_id = 12345; PRAGMA user_version = 65537;");
  db.exec("CREATE TABLE Reference(Id BLOB PRIMARY KEY NOT NULL, Version BLOB, RetainCount INT, ChildRetainCounts BLOB, Data BLOB NOT NULL)");
  db.exec("CREATE TABLE Assets(Id BLOB PRIMARY KEY NOT NULL, RetainCount INT, Data BLOB)");
  const insert = db.prepare("INSERT INTO Reference VALUES (?, ?, ?, ?, ?)");
  insert.run(Uint8Array.of(0xff), null, 0, null, root);
  for (const r of rows) insert.run(r.id, r.version, r.retain, r.children ? childCounts(r.children) : null, r.data);
  const bytes = db.serialize();
  db.close();
  return { bytes: new Uint8Array(bytes), items: strokes.map((s) => hex(s.node)), page: page.map((box) => hex(box.id)) };
}

// ---- zip -------------------------------------------------------------------------

/** A deflated zip, as devices write it: under half the bytes to upload. */
export function zip(files: { name: string; bytes: Uint8Array }[]): Uint8Array {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    const crc = crc32(f.bytes), packed = new Uint8Array(deflateRawSync(f.bytes));
    const head = new Uint8Array(30);
    const h = new DataView(head.buffer);
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(8, 8, true); h.setUint32(14, crc, true);
    h.setUint32(18, packed.length, true); h.setUint32(22, f.bytes.length, true); h.setUint16(26, name.length, true);
    local.push(head, name, packed);
    const cd = new Uint8Array(46);
    const c = new DataView(cd.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(10, 8, true); c.setUint32(16, crc, true);
    c.setUint32(20, packed.length, true); c.setUint32(24, f.bytes.length, true); c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    central.push(cd, name);
    offset += head.length + name.length + packed.length;
  }
  const centralBytes = concat(...central);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, centralBytes.length, true); e.setUint32(16, offset, true);
  return concat(...local, centralBytes, end);
}

/** The bytes Notes expects in the attachment's `PaperDatabase` asset, with the record ids of its strokes, shapes and text boxes. */
export function buildPaperAsset(input: DrawingInput): { bytes: Uint8Array; items: string[]; page: string[] } {
  const built = buildPaperDatabase(input);
  return { ...built, bytes: zip([{ name: "data.sqlite3", bytes: built.bytes }, { name: "data.sqlite3-wal", bytes: new Uint8Array() }]) };
}

// ---- reading back ----------------------------------------------------------------

// Every length-delimited field `n` of a message, in order.
const fields = (bytes: Uint8Array | undefined, n: number): Uint8Array[] => {
  const out: Uint8Array[] = [];
  const r = new BinaryReader(bytes ?? new Uint8Array());
  while (r.pos < r.len) {
    const [no, type] = r.tag();
    if (no === n && type === WireType.LengthDelimited) out.push(r.bytes());
    else r.skip(type, no);
  }
  return out;
};
const field = (bytes: Uint8Array | undefined, n: number): Uint8Array | undefined => fields(bytes, n)[0];
// A stroke record's stroke message, and a text box record's text message.
const strokeOf = (body: Uint8Array | undefined) => field(field(field(field(body, 1), 10), 1), 2);

// The most bytes a drawing may unpack to.
const UNPACKED = { maxOutputLength: 50 * 1024 * 1024 };
/** The database a drawing's zip holds, stored as ours or deflated as a device's, with any changes still in its write log applied. */
export function readPaperDatabase(zip: Uint8Array): Uint8Array | undefined {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = zip.length - 22;
  while (end > 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  const files = new Map<string, Uint8Array>();
  for (let at = v.getUint32(end + 16, true), left = v.getUint16(end + 10, true); left--; at += 46 + v.getUint16(at + 28, true) + v.getUint16(at + 30, true) + v.getUint16(at + 32, true)) {
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + v.getUint16(at + 28, true))).split("/").pop()!;
    if (!name.startsWith("data.sqlite3")) continue;
    const local = v.getUint32(at + 42, true), from = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = zip.subarray(from, from + v.getUint32(at + 20, true));
    files.set(name, v.getUint16(at + 10, true) ? new Uint8Array(inflateRawSync(raw, UNPACKED)) : raw.slice());
  }
  const database = files.get("data.sqlite3"), log = files.get("data.sqlite3-wal");
  if (!database) return;
  // A device can save in log mode, which SQLite can't open from memory: an empty log is ignored, a full one is applied on disk.
  if (!log?.length) { database[18] = database[19] = 1; return database; }
  const dir = mkdtempSync(join(tmpdir(), "paper-"));
  try {
    writeFileSync(join(dir, "data.sqlite3"), database);
    writeFileSync(join(dir, "data.sqlite3-wal"), log);
    // A checkpoint moves the log's pages into the file, which then reads in full.
    const db = new Database(join(dir, "data.sqlite3"));
    db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;");
    db.close();
    return new Uint8Array(readFileSync(join(dir, "data.sqlite3")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Each field `n` of a message as numbers: varints as integers, fixed32 as floats.
const values = (bytes: Uint8Array | undefined, n: number): number[] => {
  const out: number[] = [];
  const r = new BinaryReader(bytes ?? new Uint8Array());
  while (r.pos < r.len) {
    const [no, type] = r.tag();
    if (no === n && type === WireType.Varint) out.push(Number(r.uint64()));
    else if (no === n && type === WireType.Bit32) out.push(r.float());
    else if (no === n && type === WireType.Bit64) out.push(r.double());
    else r.skip(type, no);
  }
  return out;
};
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes ?? new Uint8Array());
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
// A message's field numbers with wire types and sizes, so one log line shows an unknown layout.
const layout = (bytes: Uint8Array | undefined): string => {
  const out: string[] = [];
  const r = new BinaryReader(bytes ?? new Uint8Array());
  while (r.pos < r.len) {
    const [no, type] = r.tag(), at = r.pos;
    r.skip(type, no);
    out.push(`${no}:${type}/${r.pos - at}`);
  }
  return out.join(" ");
};
// A message's fields in order, each with its own bytes, so one can change while the rest stay.
const pieces = (bytes: Uint8Array) => {
  const out: { no: number; raw: Uint8Array; value?: Uint8Array }[] = [];
  const r = new BinaryReader(bytes);
  while (r.pos < r.len) {
    const at = r.pos, [no, type] = r.tag();
    const value = type === WireType.LengthDelimited ? r.bytes() : (r.skip(type, no), undefined);
    out.push({ no, raw: bytes.subarray(at, r.pos), value });
  }
  return out;
};
/** The message with its `nth` length-delimited field `no` changed; `nth` of -1 changes every one. */
const rewrite = (bytes: Uint8Array, no: number, change: (value: Uint8Array) => Uint8Array, nth = 0) => {
  let k = 0;
  return concat(...pieces(bytes).map((p) => (p.no === no && p.value && (nth < 0 || k++ === nth) ? len(no, change(p.value)) : p.raw)));
};
const known = (bytes: Uint8Array | undefined, numbers: number[]) => pieces(bytes ?? new Uint8Array()).every((p) => numbers.includes(p.no));
const packed = (bytes: Uint8Array | undefined): number[] => {
  const out: number[] = [];
  const r = new BinaryReader(bytes ?? new Uint8Array());
  while (r.pos < r.len) out.push(r.uint32());
  return out;
};
const pack = (ns: number[]) => concat(...ns.map(varint));
const chunks = (bytes: Uint8Array | undefined): Uint8Array[] => Array.from({ length: (bytes?.length ?? 0) / 16 }, (_, i) => bytes!.slice(i * 16, i * 16 + 16));
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

// A clock set's runs end here: the next clock a new run counts its gap from.
const setEnd = (set: Uint8Array | undefined) => packed(set).reduce((at, n) => at + n, 0);
const setTop = (set: Uint8Array | undefined) => {
  const v = packed(set);
  let at = 0, top = -1;
  for (let i = 0; i + 1 < v.length; i += 2) { at += v[i]!; if (v[i + 1]) top = at + v[i + 1]! - 1; at += v[i + 1]!; }
  return top;
};
/** The clocks used per site, each set in its own message; sites are indexes into a uuid table. */
type Vector = { sites: number[]; sets: Uint8Array[] };
const readVector = (bytes: Uint8Array | undefined): Vector => ({ sites: packed(field(bytes, 1)), sets: fields(bytes, 2).map((s) => field(s, 2) ?? new Uint8Array()) });
const vectorBytes = (v: Vector) => concat(len(1, pack(v.sites)), ...v.sets.map((s) => len(2, len(2, s))));
const addClocks = (v: Vector, site: number, from: number, n: number) => {
  let i = v.sites.indexOf(site);
  if (i < 0) { v.sites.push(site); v.sets.push(new Uint8Array()); i = v.sites.length - 1; }
  v.sets[i] = concat(v.sets[i]!, clocks([from - setEnd(v.sets[i]), n]));
};

// A record's uuid table and keys, which its sites and entries index.
const uuidsOf = (body: Uint8Array) => chunks(field(field(body, 6), 1));
const keysOf = (body: Uint8Array) => fields(field(body, 6), 2).map(text);
const withUuids = (body: Uint8Array, uuids: Uint8Array[]) => rewrite(body, 6, (t) => rewrite(t, 1, () => concat(...uuids)));
// A record's list: the entry of its map that holds a list rather than a value.
const listIndex = (body: Uint8Array) => fields(field(field(body, 1), 4), 2).findIndex((e) => pieces(e).some((p) => p.no === 9));
const listOf = (body: Uint8Array) => { const i = listIndex(body); return i < 0 ? undefined : field(fields(field(field(body, 1), 4), 2)[i], 9); };
const withList = (body: Uint8Array, list: Uint8Array) => { const i = listIndex(body); return rewrite(body, 1, (m) => rewrite(m, 4, (map) => rewrite(map, 2, (e) => rewrite(e, 9, () => list), i))); };
// The record an element's value points at: a stroke's node, or a text box behind its wrapper.
const pointee = (value: Uint8Array) => field(field(field(value, 8), 5), 2) ?? field(field(field(field(field(value, 12), 2), 8), 5), 2);

type Char = { site: number; clock: number; ts?: [number, number] };
/** A list's elements in page order, and every character of its order, erased ones included. */
function decodeList(list: Uint8Array) {
  const elements = field(list, 1), order = field(list, 2);
  const subs = fields(order, 3);
  if (!known(list, [1, 2, 3]) || !known(elements, [1, 2, 4]) || !known(order, [3, 4, 5]) || !subs.every((s) => known(s, [1, 2, 3, 4]))) throw new Error(`drawing list in an unknown layout: ${layout(list)}`);
  const id = (b: Uint8Array | undefined): [number, number] => [values(b, 1)[0] ?? 0, values(b, 2)[0] ?? 0];
  const parsed = subs.map((s) => ({ char: id(field(s, 1)), length: values(s, 2)[0] ?? 0, ts: field(s, 3) ? id(field(s, 3)) : undefined, kids: packed(field(s, 4)) }));
  // The order reads start to end, each substring before its children, as a device chains it.
  const chars: Char[] = [], seen = new Set<number>(), stack = [0];
  while (stack.length) {
    const i = stack.pop()!;
    if (seen.has(i) || !parsed[i]) continue;
    seen.add(i);
    const s = parsed[i]!;
    for (let k = 0; k < s.length; k++) chars.push({ site: s.char[0], clock: s.char[1] + k, ts: s.ts && [s.ts[0], s.ts[1] + k] });
    stack.push(...s.kids.toReversed());
  }
  const entries = fields(elements, 4), positions = fields(list, 3);
  if (chars.filter((c) => c.ts).length !== entries.length || entries.length !== positions.length) throw new Error("drawing list out of step with its order");
  const end = parsed.find((s) => s.char[1] === 0xffffffff)?.char ?? [parsed[0]!.char[0], 0xffffffff];
  return { dict: values(elements, 1)[0] ?? 0, elementClocks: readVector(field(elements, 2)), entries, positions, chars, start: parsed[0]!.char, end, charClocks: readVector(field(order, 4)), tsClocks: readVector(field(order, 5)) };
}

/**
 * A list after an edit, as a device writes one: kept elements keep their characters, an erased one keeps its character
 * without a timestamp and takes a clock of its own, new ones take new sites and the next clocks, placed after the element
 * they follow. Returns the elements' values in page order.
 */
function editList(list: Uint8Array, uuids: Uint8Array[], keep: Set<number>, adds: Map<number, Uint8Array[]>): { list: Uint8Array; values: Uint8Array[] } {
  const l = decodeList(list);
  const site = () => uuids.push(new Uint8Array(randomBytes(16))) - 1;
  const total = [...adds.values()].reduce((n, a) => n + a.length, 0);
  const ticks = total + l.entries.length - keep.size, charSite = total ? site() : 0, [tsSite, elementSite] = ticks ? [site(), site()] : [0, 0];
  const first = Math.max(-1, ...l.chars.map((c) => c.clock)) + 1;
  let clock = first, made = 0;
  const chars: Char[] = [], entries: Uint8Array[] = [], positions: Uint8Array[] = [], out: Uint8Array[] = [];
  const add = (values: Uint8Array[] | undefined) => {
    for (const value of values ?? []) {
      chars.push({ site: charSite, clock: clock++, ts: [tsSite, made] });
      entries.push(concat(len(1, value), len(3, vectorBytes({ sites: [elementSite], sets: [clocks([made, 1])] }))));
      positions.push(vi(1, site()));
      out.push(value);
      made++;
    }
  };
  add(adds.get(-1));
  let shown = 0;
  for (const c of l.chars) {
    if (!c.ts) { chars.push(c); continue; }
    const v = shown++;
    if (keep.has(v)) { chars.push(c); entries.push(l.entries[v]!); positions.push(l.positions[v]!); out.push(field(l.entries[v], 1)!); }
    else chars.push({ site: c.site, clock: c.clock });
    add(adds.get(v));
  }
  if (total) addClocks(l.charClocks, charSite, first, total);
  if (ticks) { addClocks(l.tsClocks, tsSite, 0, ticks); addClocks(l.elementClocks, elementSite, 0, ticks); }
  // Runs of characters that follow on in site, clock and timestamp, chained start to end.
  const runs: (Char & { length: number })[] = [];
  for (const c of chars) {
    const last = runs.at(-1);
    if (last && last.site === c.site && last.clock + last.length === c.clock && !last.ts === !c.ts && (!c.ts || (last.ts![0] === c.ts[0] && last.ts![1] + last.length === c.ts[1]))) last.length++;
    else runs.push({ ...c, length: 1 });
  }
  const charId = ([s, k]: [number, number]) => concat(s ? vi(1, s) : new Uint8Array(), k ? vi(2, k) : new Uint8Array());
  const subs = [
    len(3, concat(len(1, charId(l.start)), len(4, pack([1])))),
    ...runs.map((r, i) => len(3, concat(len(1, charId([r.site, r.clock])), vi(2, r.length), r.ts ? len(3, charId(r.ts)) : new Uint8Array(), len(4, pack([i + 2]))))),
    len(3, len(1, charId(l.end))),
  ];
  const vector = (n: number, v: Vector) => (v.sites.length ? len(n, vectorBytes(v)) : new Uint8Array());
  return {
    list: concat(
      len(1, concat(vi(1, l.dict), vector(2, l.elementClocks), ...entries.map((e) => len(4, e)))),
      len(2, concat(...subs, vector(4, l.charClocks), vector(5, l.tsClocks))),
      ...positions.map((p) => len(3, p)),
    ),
    values: out,
  };
}

// Adds an empty list under `key`: a drawing with no strokes or no text boxes lacks one.
function ensureList(body: Uint8Array, key: string): Uint8Array {
  if (listOf(body)) return body;
  const uuids = uuidsOf(body), keys = keysOf(body);
  let k = keys.indexOf(key);
  if (k < 0) { body = rewrite(body, 6, (t) => concat(t, len(2, key))); k = keys.length; }
  let zero = uuids.findIndex((u) => u.every((b) => b === 0));
  if (zero < 0) zero = uuids.push(new Uint8Array(16)) - 1;
  const dict = uuids.push(new Uint8Array(randomBytes(16))) - 1;
  const empty = concat(len(1, vi(1, dict)), len(2, concat(len(3, concat(len(1, vi(1, zero)), len(4, pack([1])))), len(3, len(1, concat(vi(1, zero), vi(2, 0xffffffff)))))));
  body = rewrite(body, 1, (m) => rewrite(m, 4, (map) => concat(rewrite(map, 1, (ks) => concat(ks, varint(k))), len(2, len(9, empty)))));
  return withUuids(body, uuids);
}

type Ref = { Id: Uint8Array; Version: Uint8Array | null; RetainCount: number; ChildRetainCounts: Uint8Array | null; Data: Uint8Array };
const childIds = (r: Ref) => fields(r.ChildRetainCounts ?? undefined, 2).map((c) => field(c, 2)!);
const bodyOf = (r: Ref) => (r.Data[0] === CRDT_HEADER[0] ? r.Data.subarray(CRDT_HEADER.length) : r.Data);
// Opens a drawing's database. Devices write plain tables; a view, trigger or computed column would run its author's own query.
function openPaper(bytes: Uint8Array): Database {
  const db = Database.deserialize(bytes);
  const made = db.query<{ sql: string | null }, []>("SELECT sql FROM sqlite_master").all();
  if (made.every(({ sql }) => sql === null || (/^CREATE (TABLE|(UNIQUE )?INDEX)\s/i.test(sql) && !/\bAS\b/i.test(sql)))) return db;
  db.close();
  throw new Error("drawing file holds more than plain tables");
}
// A database's records by id, in file order.
function references(db: Database) {
  const rows = new Map<string, Ref>();
  for (const r of db.query<Ref, []>("SELECT Id, Version, RetainCount, ChildRetainCounts, Data FROM Reference ORDER BY rowid").all()) rows.set(hex(r.Id), r);
  // The root names the drawing's record.
  const top = field(field(field(rows.get("ff")?.Data, 3), 5), 2);
  const drawing = top && rows.get(hex(top));
  const canvas = drawing && childIds(drawing).map((id) => rows.get(hex(id))).find((r) => r && keysOf(bodyOf(r)).includes("canvasBounds"));
  return { rows, drawing, canvas };
}
// Each entry of a record's map with its key, by the map's key index list, which a device may reorder.
const keyed = (body: Uint8Array) => {
  const map = field(field(body, 1), 4), at = packed(field(map, 1)), keys = keysOf(body);
  return fields(map, 2).map((e, i) => ({ key: keys[at[i]!], e }));
};
const rectOf = (e: Uint8Array) => { const r = field(field(field(e, 1), 2), 4); return r?.length === 32 ? r : undefined; };
// A record's transform: six doubles a, b, c, d, x, y.
const matrixOf = (body: Uint8Array) => {
  const e = keyed(body).find((k) => k.key === "transform")?.e, t = e && field(field(field(e, 1), 2), 4);
  return t?.length === 48 ? Array.from({ length: 6 }, (_, i) => new DataView(t.buffer, t.byteOffset, 48).getFloat64(i * 8, false)) : undefined;
};
// The drawing's height: its bounds' bottom.
const heightOf = (drawing: Ref) => {
  const r = keyed(bodyOf(drawing)).map(({ key, e }) => (key === "bounds" ? rectOf(e) : undefined)).find(Boolean);
  return r ? new DataView(r.buffer, r.byteOffset, 32).getFloat64(24, false) : 0;
};

const rgbaIn = (value: Uint8Array | undefined): Color | null => { const c = field(value, 4); if (c?.length !== 16) return null; const v = new DataView(c.buffer, c.byteOffset, 16), color = [0, 4, 8, 12].map((o) => v.getFloat32(o, false)) as Color; return color[3] > 0 ? color : null; };
// A shape this service draws too; none for one with parts only a device makes, as a bubble or a star.
function shapeIn(type: Uint8Array | undefined, { x, y, width, height }: Frame): { kind: "rect" | "ellipse" } | { kind: "path"; path: Path } | undefined {
  const kind = values(type, 1)[0] ?? 0, value = field(type, 2), at = field(field(value, 4), 4), codes = [...(field(field(value, 4), 1) ?? [])];
  if (type && kind < 2 && !field(value, 14)?.length) return { kind: kind ? "ellipse" : "rect" };
  if (kind === LINE) {
    const [a, m, b] = fields(field(value, 14), 2).flatMap((p): Point[] => { const f = field(p, 4); if (f?.length !== 16) return []; const v = new DataView(f.buffer, f.byteOffset, 16); return [[x + v.getFloat64(0) * width, y + v.getFloat64(8) * height]]; });
    if (!a || !m || !b) return;
    // A middle that stands on the straight line between the ends bends nothing.
    const bend: Point = [2 * m[0] - (a[0] + b[0]) / 2, 2 * m[1] - (a[1] + b[1]) / 2], off = Math.abs((b[0] - a[0]) * (bend[1] - a[1]) - (b[1] - a[1]) * (bend[0] - a[0])) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1);
    return { kind: "path", path: off < 0.01 ? { codes: [0, 1], points: [a, b] } : { codes: [0, 2], points: [a, bend, b] } };
  }
  if (kind !== 3 || !at || codes[0] !== 0 || codes.some((c) => c > 4) || at.length !== codes.reduce((n, c) => n + [1, 1, 2, 3, 0][c]!, 0) * 16) return;
  const v = new DataView(at.buffer, at.byteOffset, at.length);
  return { kind: "path", path: { codes, points: Array.from({ length: at.length / 16 }, (_, i): Point => [x + v.getFloat64(i * 16, true) * width, y + v.getFloat64(i * 16 + 8, true) * height]) } };
}
// Where a shape shows: its frame and its points, stored as parts of the frame, as a bubble's tail lies outside it.
const reach = (type: Uint8Array | undefined, x: number, y: number, width: number, height: number) => {
  const points = fields(field(field(field(type, 12), 2), 14), 2).flatMap((p): [number, number][] => { const at = field(p, 4); if (at?.length !== 16) return []; const v = new DataView(at.buffer, at.byteOffset, 16); return [[x + v.getFloat64(0, false) * width, y + v.getFloat64(8, false) * height]]; });
  const all = [[x, y], [x + width, y + height], ...points], [xs, ys] = [all.map((p) => p[0]!), all.map((p) => p[1]!)], left = Math.min(...xs), top = Math.min(...ys);
  return { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
};

/** `fixed` is a box whose width the user or service set, where the words wrap. */
export type ReadText = Omit<TextInput, "height"> & { id: string; fixed: boolean };
export type ReadShape = ShapeInput & { id: string; opacity: number; /** Radians, about its middle. */ rotation: number };
/** A photo, or a shape only a device makes, which an edit keeps or removes whole. */
export type Placed = Frame & { id: string; kind: "photo" | "other" };
/** A stroke as read. `dark` is how dark it shows, up to 1: a pencil that barely touched the page leaves almost nothing. `even` is one that presses the same all along, so it can be drawn again. */
export type ReadStroke = StrokeInput & { dark: number; even: boolean };
/** A drawing by record id: canvas elements (a stroke, or strokes moved together), and over the page, back to front, its shapes, text boxes and photos. */
export type PaperRead = { items: { id: string; strokes: ReadStroke[] }[]; page: (ReadText | ReadShape | Placed)[]; /** Listed elements this service can't show, as ones an eraser emptied; every edit keeps them. */ held: string[]; /** Strokes among those. */ unseen: number; height: number };
/** A drawing's strokes, and its page's elements in order; none when its file holds no drawing. */
export function readPaper(asset: Uint8Array): PaperRead | undefined {
  try {
    const bytes = readPaperDatabase(asset);
    if (!bytes) { console.warn("[paper] unreadable drawing: no database in the file"); return; }
    const db = openPaper(bytes);
    const { rows: refs, drawing, canvas } = references(db);
    db.close();
    if (!drawing) { console.warn("[paper] unreadable drawing: no drawing record"); return; }
    const rows = new Map([...refs].map(([id, r]) => { const body = bodyOf(r); return [id, { children: childIds(r), body, keys: keysOf(body) }]; }));
    const row = (id: Uint8Array | undefined) => (id ? rows.get(hex(id)) : undefined);
    const pointsOf = (body: Uint8Array) => field(strokeOf(body), 7);
    const inks = [...rows.entries()].filter(([, r]) => r.keys.includes("ink")).map(([id, r]) => ({ ...r, id: Buffer.from(id, "hex") }));
    // Only listed items are on the page: an erased stroke or text box may keep its record.
    const listed = (r: { body: Uint8Array } | undefined) => { const list = r && listOf(r.body); return list ? decodeList(list).entries.map((e) => pointee(field(e, 1)!)!) : []; };
    // An element is a stroke's holder, or a group of elements, as a lasso move or paste makes. One that
    // doesn't decode whole is held as it is, and the rest of the drawing reads.
    const strokesOf = (id: Uint8Array): ReadStroke[] | undefined => {
      const holders: NonNullable<ReturnType<typeof row>>[] = [];
      const walk = (at: Uint8Array, seen: Set<string>) => {
        const r = row(at);
        if (!r || seen.has(hex(at))) return;
        seen.add(hex(at));
        if (r.children.some((c) => { const p = row(c); return p && pointsOf(p.body); })) holders.push(r);
        else for (const c of r.children) walk(c, seen);
      };
      walk(id, new Set());
      const strokes: ReadStroke[] = [];
      for (const holder of holders) {
        // The ink is a child, or down a chain of inherited styles, or a record pointed at by id; strokes may share it.
        const parts = holder.children.map(row);
        const below: NonNullable<ReturnType<typeof row>>[] = [];
        for (const queue = [...holder.children]; queue.length && below.length < 64; ) { const r = row(queue.shift()); if (r) { below.push(r); queue.push(...r.children); } }
        const near = [holder.body, ...below.map((p) => p.body)].map((b) => Buffer.from(b));
        const messageOf = (p: { body: Uint8Array } | undefined) => field(field(field(field(field(p && keyed(p.body).find((k) => k.key === "ink")?.e, 1), 2), 9), 1), 4);
        const inkRow = below.find(messageOf) ?? inks.find((ink) => messageOf(ink) && near.some((b) => b.includes(ink.id)));
        if (!inkRow) { console.warn("[paper] listed stroke without its ink record"); return; }
        const m = messageOf(inkRow);
        // A stroke moved or resized on a device keeps its points and carries where they show.
        const [a, b, c, d, x, y] = below.map((p) => matrixOf(p.body)).find(Boolean) ?? [1, 0, 0, 1, 0, 0], scale = Math.sqrt(Math.abs(a! * d! - b! * c!));
        const name = text(field(m, 2)).replace("com.apple.ink.", ""), variant = text(field(m, 4));
        const ink = INKS.find((k) => INK[k].name === name && (INK[k].variant ?? "") === variant) ?? INKS.find((k) => INK[k].name === name);
        for (const strokeRow of parts) {
          if (!strokeRow || strokeRow === inkRow || !pointsOf(strokeRow.body)) continue;
          const st = strokeOf(strokeRow.body), pts = pointsOf(strokeRow.body), constants = field(st, 6) ?? new Uint8Array();
          const n = values(st, 3)[0] ?? 0, mask = values(st, 4)[0] ?? 0, fixed = values(st, 5)[0] ?? 0, each = channels(mask), once = channels(fixed), stride = each.size;
          if (!ink || !m || !pts || !n || !(mask & 1) || pts.length !== n * stride || constants.length !== once.size) {
            console.warn(`[paper] stroke the reader cannot read: ink ${name}${variant ? `/${variant}` : ""}, ${n} points, ${pts?.length ?? 0} point bytes, stroke fields ${layout(st)}, record fields ${layout(field(field(strokeRow.body, 1), 10))}`);
            return;
          }
          const rgba = field(m, 1), color = [1, 2, 3, 4].map((k) => values(rgba, k)[0]);
          const v = new DataView(pts.buffer, pts.byteOffset, pts.byteLength), wide = each.at.get(WIDE), wideOnce = once.at.get(WIDE);
          // The width is stored per point or once, the average standing for the stroke; a marker stores 0 and keeps its size in the ink's weight.
          const size = wide !== undefined ? Array.from({ length: n }, (_, i) => v.getFloat32(i * stride + wide, true)).reduce((sum, w) => sum + w, 0) / n : wideOnce !== undefined ? new DataView(constants.buffer, constants.byteOffset, constants.byteLength).getFloat32(wideOnce, true) : 0, weight = values(m, 8)[0];
          const faint = each.at.get(OPACITY), faintOnce = once.at.get(OPACITY);
          const opacity = faint !== undefined ? Array.from({ length: n }, (_, i) => v.getUint16(i * stride + faint, true)).reduce((sum, o) => sum + o, 0) / n : faintOnce !== undefined ? new DataView(constants.buffer, constants.byteOffset, constants.byteLength).getUint16(faintOnce, true) : INK[ink].opacity;
          const known = size > 0 ? size : weight !== undefined ? widthFor(INK[ink].scale, weight) : 0, width = known > 0 ? Math.max(THINNEST, shown(INK[ink], known)) * scale : 0;
          if (!(width > 0) || color.some((c) => c === undefined)) {
            console.warn(`[paper] stroke without a readable color or width: ink ${name}${variant ? `/${variant}` : ""}, ink fields ${layout(m)}, color fields ${layout(rgba)}, constants ${Buffer.from(constants).toString("hex")}`);
            return;
          }
          const points = Array.from({ length: n }, (_, i): Point => { const px = v.getFloat32(i * stride, true), py = v.getFloat32(i * stride + 4, true); return [a! * px + c! * py + x!, b! * px + d! * py + y!]; });
          strokes.push({ points, ink, color: color as Color, width, even: mask === EVEN, dark: Math.min(1, opacity / INK[ink].opacity) });
        }
      }
      return strokes;
    };
    const items: PaperRead["items"] = [], held: string[] = [];
    let unseen = 0;
    const strokesIn = (id: Uint8Array, seen = new Set<string>()): number => { const r = row(id); if (!r || seen.has(hex(id))) return 0; seen.add(hex(id)); return (pointsOf(r.body) ? 1 : 0) + r.children.reduce((sum, c) => sum + strokesIn(c, seen), 0); };
    for (const id of listed(canvas && rows.get(hex(canvas.Id)))) {
      const strokes = strokesOf(id);
      if (!strokes?.length) { held.push(hex(id)); unseen += strokesIn(id); continue; }
      items.push({ id: hex(id), strokes });
    }
    const page: PaperRead["page"] = [];
    for (const id of listed(rows.get(hex(drawing.Id)))) {
      // An element's parts are found by key, since a device may reorder them.
      const box = row(id), names = box?.keys ?? [], parts = new Map(box ? keyed(box.body).map(({ key, e }) => [key, e]) : []), byKey = new Map([...parts].map(([key, e]) => [key, field(field(e, 1), 2)])), inner = field(parts.get("secondaryProperties"), 4);
      const second = (key: string) => fields(inner, 2)[packed(field(inner, 1)).findIndex((k) => names[k] === key)];
      const frame = field(byKey.get("frame"), 4), body = field(second("text"), 5), words = field(body, 1);
      // A marked PDF keeps its pages in the same list, and is no drawing.
      if (names.includes("pdfPage")) return;
      if (!box || !frame || frame.length < 32) { held.push(hex(id)); continue; }
      const v = new DataView(frame.buffer, frame.byteOffset, 32), [x, y, width, height] = [0, 8, 16, 24].map((o) => v.getFloat64(o, false)) as [number, number, number, number], at = { id: hex(id), x, y, width, height };
      const colorOf = (key: string) => rgbaIn(field(field(byKey.get(key), 9), 1)), fill = colorOf("fillColor"), stroke = colorOf("strokeColor");
      if (words?.length && !fill && !stroke) {
        let size = 18, anchor: ReadText["anchor"] = "start", color: Color = [0, 0, 0, 1];
        for (const run of fields(field(body, 6), 2)) {
          const key = names[values(run, 1)[0] ?? -1], value = field(run, 2);
          if (key === "font") for (const sub of fields(field(value, 14), 2)) size = values(sub, 15)[0] ?? size;
          if (key === "color") color = rgbaIn(value) ?? color;
          if (key === "alignment") anchor = ({ 2: "middle", 4: "end" } as const)[values(value, 5)[0] as 2 | 4] ?? "start";
        }
        page.push({ kind: "text", id: at.id, text: text(words), anchor, x, y, width, size, color, fixed: values(field(field(second("resizeBehavior"), 1), 2), 5)[0] === 4 });
        continue;
      }
      const shape = byKey.has("image") || words?.length ? undefined : shapeIn(field(byKey.get("type"), 12), at), one = (key: string, no: number, missing: number) => values(byKey.get(key), no)[0] ?? missing;
      if (!shape) { page.push(byKey.has("image") ? { ...at, kind: "photo" } : { ...at, kind: "other", ...reach(byKey.get("type"), x, y, width, height) }); continue; }
      page.push({ ...at, ...shape, fill, stroke, line: stroke ? one("strokeWidth", 2, 0) : 0, opacity: one("opacity", 2, 1), rotation: one("rotation", 2, 0), tips: TIPS.map((key) => one(key, 5, 0) > 0) as [boolean, boolean] });
    }
    if (!items.length && !page.length) console.warn(`[paper] nothing on the page among ${rows.size} records`);
    // A file with strokes but none found on the page is unreadable, so an edit never loses them.
    const filed = [...rows.values()].filter((r) => pointsOf(r.body)).length;
    if (filed && !items.length && !held.length) { console.warn(`[paper] unreadable drawing: ${filed} strokes in the file, none on the page, canvas ${canvas ? "list empty" : "missing"}`); return; }
    return { items, page, held, unseen, height: heightOf(drawing) };
  } catch (e) {
    console.warn("[paper] unreadable drawing:", e instanceof Error ? e.message : e);
    return undefined;
  }
}

/** An element taken as it stands in an earlier file of the drawing. */
type Back = { back: string };
/** A drawing after an edit, back to front: strokes and page elements kept by record id, shapes changed in their own record, ones brought back, and new ones. The ones `held` always stay. The page grows to `height`. */
export type PaperEdit = { items: (string | Back | StrokeInput)[]; page: (string | Back | { id: string; from: ShapeInput; to: ShapeInput } | TextInput | ShapeInput)[]; held: string[]; height: number };

/** How far a replica's changes reach in a drawing's file. */
export function paperWrittenTo(asset: Uint8Array, replica: Uint8Array): number {
  const database = readPaperDatabase(asset);
  if (!database) return 0;
  const db = openPaper(database);
  try {
    const root = references(db).rows.get("ff")?.Data, at = chunks(field(field(root, 6), 1)).findIndex((r) => same(r, replica)), { sites, sets } = readVector(field(root, 5));
    return at < 0 ? 0 : setTop(sets[sites.indexOf(at)]) + 1;
  } finally {
    db.close();
  }
}

// A map entry with a new value under a later stamp: a site of this edit's own, the counter one on, so two edits at once rank alike on every device.
const later = (e: Uint8Array, value: Uint8Array, site: number) => len(1, concat(len(1, concat(vi(1, site), vi(2, (values(field(field(e, 1), 1), 2)[0] ?? 0) + 1))), len(2, value)));
// A record with the values of some keys changed, and keys it lacks added. All else a device stored in it stays.
function withValues(body: Uint8Array, change: Map<string, Uint8Array>): Uint8Array {
  const was = keyed(body).map((k) => k.key!), uuids = uuidsOf(body), keys = keysOf(body), added = [...change].filter(([key]) => !was.includes(key));
  let i = 0;
  const entries = added.map(([, value]) => entry(concat(vi(1, uuids.push(uuid()) - 1), vi(2, 1)), value)), at = added.map(([key]) => { const k = keys.indexOf(key); return k < 0 ? keys.push(key) - 1 : k; });
  body = rewrite(body, 1, (m) => rewrite(m, 4, (map) => concat(rewrite(rewrite(map, 2, (e) => { const value = change.get(was[i++]!); return value ? later(e, value, uuids.push(uuid()) - 1) : e; }, -1), 1, (ks) => concat(ks, pack(at))), ...entries)));
  return rewrite(body, 6, () => concat(len(1, concat(...uuids)), ...keys.map((k) => len(2, k))));
}

/**
 * Edits the drawing in place, as a device does: kept records stay byte for byte, a dropped element leaves its list and
 * its records go, new ones join after the element they follow, all stamped with `replica`'s next clocks. Returns the
 * stroke file. `earlier` is the file that elements come back from.
 */
export function editPaper(asset: Uint8Array, edit: PaperEdit, replica: Uint8Array, id: string, earlier?: Uint8Array): Uint8Array {
  const opened = (file: Uint8Array) => { const database = readPaperDatabase(file); if (!database) throw new Error("drawing file holds no database"); return openPaper(database); };
  const past = earlier && (() => { const db = opened(earlier); try { return references(db); } finally { db.close(); } })();
  const db = opened(asset);
  try {
    const { rows, drawing, canvas } = references(db);
    const root = rows.get("ff");
    if (!root || !drawing || !canvas) throw new Error("drawing file lacks its root, drawing or canvas record");
    // The replica's clocks go on from its last one in the root's list.
    const replicas = chunks(field(field(root.Data, 6), 1));
    let replicaAt = replicas.findIndex((r) => same(r, replica));
    if (replicaAt < 0) replicaAt = replicas.push(replica) - 1;
    const rootClocks = readVector(field(root.Data, 5));
    const start = setTop(rootClocks.sets[rootClocks.sites.indexOf(replicaAt)]) + 1;
    let clock = start;
    const stamp = (r: Ref) => {
      const tick = clock++;
      const reps = chunks(field(field(r.Version ?? undefined, 6), 1));
      let at = reps.findIndex((x) => same(x, replica));
      if (at < 0) at = reps.push(replica) - 1;
      const v = readVector(field(field(r.Version ?? undefined, 2), 7));
      addClocks(v, at, tick, 1);
      r.Version = concat(len(2, len(7, vectorBytes(v))), len(6, len(1, concat(...reps))));
    };
    const fresh: Ref[] = [];
    const doomed = new Set<string>();
    const doom = (id: Uint8Array) => {
      const r = rows.get(hex(id));
      if (!r || doomed.has(hex(id))) return;
      doomed.add(hex(id));
      for (const c of childIds(r)) doom(c);
    };
    const changed: Ref[] = [];
    const inks = [...(past?.rows ?? [])].flatMap(([key, r]) => (keysOf(bodyOf(r)).includes("ink") ? [[key, Buffer.from(r.Id)] as const] : []));
    // An element comes back with all its records and the value its list held. Strokes can share an ink they only point at.
    const bring = (key: string) => {
      const here = rows.get(key), r = here ?? past?.rows.get(key);
      if (!r) return;
      if (here) { if (!here.RetainCount) { here.RetainCount = 1; changed.push(here); } } else { rows.set(key, r); fresh.push(r); }
      for (const c of childIds(r)) bring(hex(c));
      for (const [ink, id] of inks) if (!rows.has(ink) && Buffer.from(r.Data).includes(id)) bring(ink);
    };
    const listed = new Map([past?.canvas, past?.drawing].flatMap((r) => { const list = r && listOf(bodyOf(r)); return list ? decodeList(list).entries.map((e) => { const value = field(e, 1)!; return [hex(pointee(value)!), value] as const; }) : []; }));
    const broughtBack = ({ back }: Back) => { bring(back); return listed.get(back)!; };
    // One list's edit: ids kept, new values placed after the element before them.
    const apply = (r: Ref, key: string, want: (string | Uint8Array)[]) => {
      let body = ensureList(bodyOf(r), key);
      const uuids = uuidsOf(body), list = listOf(body)!;
      const { entries } = decodeList(list), old = entries.map((e) => hex(pointee(field(e, 1)!)!));
      const keep = new Set<number>(), adds = new Map<number, Uint8Array[]>();
      let after = -1;
      for (const w of want) {
        if (typeof w !== "string") { adds.set(after, [...(adds.get(after) ?? []), w]); continue; }
        const i = old.indexOf(w);
        // One brought in front or sent back takes a new place in the order.
        if (i > after) { keep.add(i); after = i; } else if (i >= 0) adds.set(after, [...(adds.get(after) ?? []), field(entries[i], 1)!]);
      }
      old.forEach((id, i) => { if (edit.held.includes(id)) keep.add(i); });
      old.forEach((id, i) => { if (!keep.has(i) && !want.includes(id)) doom(Buffer.from(id, "hex")); });
      const edited = editList(list, uuids, keep, adds);
      body = withUuids(withList(body, edited.list), uuids);
      r.Data = concat(CRDT_HEADER, body);
      stamp(r);
      return edited.values.map((v) => pointee(v)!);
    };

    const add = (id: Uint8Array, version: Uint8Array, data: Uint8Array, retain = 1, children?: Uint8Array[]) => fresh.push({ Id: id, Version: version, RetainCount: retain, ChildRetainCounts: children ? childCounts(children) : null, Data: data });
    // A canvas with no strokes gets its list only when one is added.
    const items = !edit.items.length && !listOf(bodyOf(canvas)) ? [] : apply(canvas, "strokes", edit.items.map((it, seq) => {
      if (typeof it === "string") return it;
      if ("back" in it) return broughtBack(it);
      const made = strokeRows(it, clock++, replica, seq);
      for (const r of made.rows) add(r.id, r.version, r.data, r.retain, r.children);
      return ref(made.node);
    }));
    // An element whose record is gone or uncounted stays uncounted.
    const counted = new Set(childIds(canvas).map(hex)), count = items.filter((id) => !edit.held.includes(hex(id)) || counted.has(hex(id)));
    canvas.ChildRetainCounts = count.length ? childCounts(count) : null;

    const before = childIds(drawing).filter((id) => !same(id, canvas.Id));
    // A drawing with nothing on its page gets its list only when something is added.
    const page = !edit.page.length && !listOf(bodyOf(drawing)) ? [] : apply(drawing, "subelements", edit.page.map((e) => {
      if (typeof e === "string") return e;
      if ("back" in e) return broughtBack(e);
      const was = "to" in e && rows.get(e.id);
      if (was) {
        // Only what the edit changed takes a new stamp, so a change a device made to the rest at the same time stays.
        const body = bodyOf(was), keys = keyed(body).map((k) => k.key), from = shapeValues(e.from), to = shapeValues(e.to);
        const values = new Map([...to].filter(([key, value]) => !from.has(key) || !same(from.get(key)!, value)));
        // An outline's points are parts of its frame, so both go together. A turned shape's new outline is already turned.
        if (values.has("frame") || values.has("type")) { for (const key of ["frame", "type"]) values.set(key, to.get(key)!); if (keys.includes("rotation")) values.set("rotation", f64(2, 0)); }
        for (const key of TIPS) if (from.has(key) && !to.has(key)) values.set(key, vi(5, 0));
        was.Data = concat(CRDT_HEADER, withValues(body, values));
        stamp(was);
        changed.push(was);
        return e.id;
      }
      const id = objectId(uuid());
      add(id, version(clocks([clock++, 1]), replica), pageRow("to" in e ? e.to : e));
      return len(12, concat(vi(1, 5), len(2, ref(id))));
    }));
    // The drawing counts its canvas and page elements as before, without the erased and with the new at the end.
    const kids = childIds(drawing).filter((id) => same(id, canvas.Id) || page.some((t) => same(t, id)));
    drawing.ChildRetainCounts = childCounts([...kids, ...page.filter((t) => !before.some((o) => same(o, t)))]);
    // The page grows to fit: bounds and frame take the new height under the next stamp.
    if (edit.height > heightOf(drawing)) {
      const body = bodyOf(drawing), taller = new Map<string, Uint8Array>();
      for (const { key, e } of keyed(body)) {
        const box = rectOf(e)?.slice();
        if ((key !== "bounds" && key !== "frame") || !box || !known(field(e, 1)!, [1, 2]) || !known(field(field(e, 1), 1) ?? new Uint8Array(), [1, 2])) continue;
        new DataView(box.buffer).setFloat64(24, Math.ceil(edit.height), false);
        taller.set(key, len(4, box));
      }
      drawing.Data = concat(CRDT_HEADER, withValues(body, taller));
    }

    // A dropped record stays while a kept one points at it, as strokes can share ink.
    const live = () => [...rows.values(), ...fresh].filter((r) => !doomed.has(hex(r.Id)));
    for (let spared = true; spared; ) {
      spared = false;
      for (const id of doomed) {
        const raw = Buffer.from(id, "hex");
        if (live().some((r) => childIds(r).some((c) => same(c, raw)) || Buffer.from(r.Data).includes(raw))) { doomed.delete(id); spared = true; }
      }
    }
    addClocks(rootClocks, replicaAt, start, clock - start);
    root.Data = concat(...pieces(root.Data).map((p) => (p.no === 5 ? len(5, vectorBytes(rootClocks)) : p.no === 6 ? len(6, rewrite(p.value!, 1, () => concat(...replicas))) : p.raw)));

    const drop = db.prepare("DELETE FROM Reference WHERE Id = ?");
    for (const id of doomed) drop.run(Buffer.from(id, "hex"));
    const save = db.prepare("UPDATE Reference SET Version = ?, RetainCount = ?, ChildRetainCounts = ?, Data = ? WHERE Id = ?");
    for (const r of [root, canvas, drawing, ...changed]) save.run(r.Version, r.RetainCount, r.ChildRetainCounts, r.Data, r.Id);
    const insert = db.prepare("INSERT INTO Reference VALUES (?, ?, ?, ?, ?)");
    for (const r of fresh) insert.run(r.Id, r.Version, r.RetainCount, r.ChildRetainCounts, r.Data);
    // A device finds the canvas by the drawing's id and starts an empty one when missing, so the canvas takes the new drawing's id everywhere it is named.
    const named = objectId(Uint8Array.from(Buffer.from(id.replace(/-/g, ""), "hex")));
    if (!same(canvas.Id, named)) {
      const swap = (b: Uint8Array | null) => {
        if (!b) return b;
        const out = Buffer.from(b), old = Buffer.from(canvas.Id);
        for (let at = out.indexOf(old); at >= 0; at = out.indexOf(old, at + old.length)) out.set(named, at);
        return out;
      };
      db.prepare("UPDATE Reference SET Id = ? WHERE Id = ?").run(named, canvas.Id);
      const rename = db.prepare("UPDATE Reference SET ChildRetainCounts = ?, Data = ? WHERE Id = ?");
      for (const r of db.query<{ Id: Uint8Array; ChildRetainCounts: Uint8Array | null; Data: Uint8Array }, []>("SELECT Id, ChildRetainCounts, Data FROM Reference").all()) rename.run(swap(r.ChildRetainCounts), swap(r.Data), r.Id);
    }
    const bytes = new Uint8Array(db.serialize());
    return zip([{ name: "data.sqlite3", bytes }, { name: "data.sqlite3-wal", bytes: new Uint8Array() }]);
  } finally {
    db.close();
  }
}
