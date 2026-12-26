/** A stretch of two lists: the same in both, or `olds` at `at` that became `news`. */
export type Part = { same: boolean; at: number; olds: string[]; news: string[] };
type Match = { i: number; j: number; before: Match | null };

/** Compares two lists by their longest common sequence, after Hunt and McIlroy. */
export function diff(a: readonly string[], b: readonly string[]): Part[] {
  const places = new Map<string, number[]>();
  b.forEach((item, j) => { const at = places.get(item); if (at) at.push(j); else places.set(item, [j]); });
  // The best end of a common sequence of each length; their places in `b` only grow, so the one a match extends is found by halving.
  const ends: Match[] = [{ i: -1, j: -1, before: null }];
  a.forEach((item, i) => {
    let at = 0, held = ends[0]!;
    for (const j of places.get(item) ?? []) {
      let low = at, high = ends.length;
      while (low < high) { const mid = (low + high) >> 1; if (ends[mid]!.j < j) low = mid + 1; else high = mid; }
      if (low === at || ends[low]?.j === j) continue;
      const before = ends[low - 1]!;
      ends[at] = held;
      [at, held] = [low, { i, j, before }];
      if (at === ends.length) break;
    }
    ends[at] = held;
  });
  const parts: Part[] = [];
  let i = a.length, j = b.length, run = 0;
  const same = () => { if (run) parts.push({ same: true, at: i, olds: a.slice(i, i + run), news: b.slice(j, j + run) }); run = 0; };
  for (let m: Match | null = ends.at(-1)!; m; m = m.before) {
    if (i > m.i + 1 || j > m.j + 1) {
      same();
      parts.push({ same: false, at: m.i + 1, olds: a.slice(m.i + 1, i), news: b.slice(m.j + 1, j) });
    }
    [i, j] = [m.i, m.j];
    run++;
  }
  run--; [i, j] = [0, 0]; same();
  return parts.reverse();
}
