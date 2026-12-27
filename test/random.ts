// Rules tried on random content, new on every run. A failure names the smallest case it finds and the command that runs it again.
import { test } from "bun:test";

export class Random {
  constructor(private state: number) {}
  /** A whole number from 0 to n - 1. */
  n(n: number): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * n);
  }
  pick<T>(list: readonly T[]): T { return list[this.n(list.length)]!; }
  times<T>(n: number, make: (i: number) => T): T[] { return Array.from({ length: n }, (_, i) => make(i)); }
}

const DEEP = Number(process.env.DEEP ?? 1), REPLAY = process.env.REPLAY?.split(":").map(Number);
const LARGEST = 8;

/** A rule that holds for `count` random cases, small ones first; `size` runs from 1 to 8. DEEP=20 runs 20 times as many. */
export function rule(name: string, count: number, holds: (random: Random, size: number) => unknown): void {
  test(name, async () => {
    const fault = async (seed: number, size: number) => { try { await holds(new Random(seed), size); } catch (e) { return { seed, size, e: e as Error }; } };
    if (REPLAY) { const found = await fault(REPLAY[0]!, REPLAY[1]!); if (found) throw found.e; return; }
    const total = Math.ceil(count * DEEP), start = crypto.getRandomValues(new Uint32Array(1))[0]! % 1e9;
    for (let i = 0; i < total; i++) {
      let found = await fault(start + i, 1 + Math.floor((i * LARGEST) / total));
      if (!found) continue;
      // A smaller case that breaks the same rule is easier to read.
      search: for (let size = 1; size < found.size; size++) for (let k = 0; k < 40; k++) { const less = await fault(k, size); if (less) { found = less; break search; } }
      throw new Error(`Case ${i + 1} of ${total}. Run it again: REPLAY=${found.seed}:${found.size} bun test -t ${JSON.stringify(name)}\n${found.e.message}`, { cause: found.e });
    }
  }, 600_000);
}
