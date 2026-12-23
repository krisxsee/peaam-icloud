/** Lets `most` tasks run at once; the others wait their turn. */
export function gate(most: number) {
  const queue: (() => void)[] = [];
  let running = 0;
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (running < most) running++; else await new Promise<void>((go) => queue.push(go));
    try { return await run(); } finally { const next = queue.shift(); if (next) next(); else running--; }
  };
}

/** A job ended for taking too long. */
export class Late extends Error {}

/** Runs jobs in a worker one by one, so a slow one holds up nothing here. One past `ms` is ended with its worker. */
export function inWorker<Job, Result>(file: string, ms: number): (job: Job, signal?: AbortSignal) => Promise<Result> {
  const turn = gate(1);
  let worker: Worker | undefined;
  return (job, signal) => turn(() => new Promise<Result>((resolve, reject) => {
    signal?.throwIfAborted();
    const w = worker ??= new Worker(new URL(file, import.meta.url).href);
    const end = (why: Error) => { clearTimeout(timer); w.terminate(); worker = undefined; reject(why); };
    const timer = setTimeout(() => end(new Late(`Ended after ${ms / 1000} seconds.`)), ms);
    w.onmessage = (e: MessageEvent<Result>) => { clearTimeout(timer); resolve(e.data); };
    w.onerror = (e) => end(new Error(e.message));
    w.postMessage(job);
  }));
}
