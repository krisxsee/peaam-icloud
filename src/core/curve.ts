import type { Point } from "../apple/codec/paperBundle";

/** A coordinate as an svg writes it. */
export const round = (n: number) => Math.round(n * 10) / 10;
// A stroke as an svg path within a third of a point: lines where straight, cubic curves elsewhere, corners kept.
export const strokePath = (points: Point[]) => `M${points[0]!.map(round).join(",")}${fit(points, toward(points, 0, 1), toward(points, points.length - 1, -1)).map((c) => (c.length === 1 ? "L" : "C") + c.map((p) => p.map(round).join(",")).join(" ")).join("")}`;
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
