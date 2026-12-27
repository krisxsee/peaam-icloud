/** Lets `most` tasks run at once; the others wait their turn. */
export function gate(most: number) {
  const queue: (() => void)[] = [];
  let running = 0;
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (running < most) running++; else await new Promise<void>((go) => queue.push(go));
    try { return await run(); } finally { const next = queue.shift(); if (next) next(); else running--; }
  };
}

// Longest a long job holds up other accounts at a time.
export const SLICE_MS = 20;
/** Goes through a list, letting other accounts work in between. */
export async function eachInTurn<T>(list: Iterable<T>, work: (item: T, at: number) => void) {
  await Bun.sleep(0);
  let until = performance.now() + SLICE_MS, at = 0;
  for (const item of list) {
    work(item, at++);
    if (performance.now() > until) { await Bun.sleep(0); until = performance.now() + SLICE_MS; }
  }
}

/** A job ended for taking too long. */
export class Late extends Error {}

/** Runs each job in a worker of its own, keeping one for the next job. One past `ms` is ended with its worker. */
export function inWorker<Job, Result>(file: string, ms: number): (job: Job, signal?: AbortSignal) => Promise<Result> {
  let spare: Worker | undefined;
  return (job, signal) => new Promise<Result>((resolve, reject) => {
    signal?.throwIfAborted();
    const w = spare ?? new Worker(new URL(file, import.meta.url).href);
    spare = undefined;
    const end = (why: Error) => { clearTimeout(timer); w.terminate(); reject(why); };
    const timer = setTimeout(() => end(new Late(`Ended after ${ms / 1000} seconds.`)), ms);
    w.onmessage = (e: MessageEvent<Result>) => { clearTimeout(timer); if (spare) w.terminate(); else spare = w; resolve(e.data); };
    w.onerror = (e) => end(new Error(e.message));
    w.postMessage(job);
  });
}
