import { ICLOUD } from "../apple/session";
import { extOf, isReadable } from "../apple/codec/uti";

// Opens files for the model. Nothing here touches accounts or the database, so src/files.ts runs it on servers of its own.

export type Block = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
/** A file to open: `at` says which of its note's files it is, `own` whether the link holds the file itself or Apple's picture of it.
 *  Pictures come up to `side` wide, documents from page `from` until `room` characters are full. */
export type FileJob = { url?: string; id: string; name: string; type: string; own: boolean; at: string; side?: number; room: number; from: number };

// How many characters a page read as a picture counts as.
export const PICTURE = 6_000;
/** What the worker that opens files gets: a file's bytes, type and the name it goes by. */
export type Opening = Pick<FileJob, "id" | "side" | "room" | "from"> & { bytes: Uint8Array; type: string; name: string };
// How long a file may take to open.
const OPEN_MS = 20_000;

export const text = (t: string): Block => ({ type: "text", text: `\n\n${t}` });

// Lets `most` tasks run at once; the others wait their turn.
function gate(most: number) {
  const queue: (() => void)[] = [];
  let running = 0;
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (running < most) running++; else await new Promise<void>((go) => queue.push(go));
    try { return await run(); } finally { const next = queue.shift(); if (next) next(); else running--; }
  };
}
/** Files held in memory at once, up to 25 MB each. */
export const holding = gate(8);
// Opening takes many times a file's size.
const opening = gate(1);

// Files open in a worker, so a slow one holds up nothing here, and one that never ends is ended with its worker.
let worker: Worker | undefined;
const open = (file: Opening, signal: AbortSignal, late: () => Block[]) => opening(() => new Promise<Block[]>((resolve) => {
  if (signal.aborted) return resolve(late());
  const w = worker ??= new Worker(new URL("./open.ts", import.meta.url).href);
  const drop = (why: string) => { clearTimeout(timer); w.terminate(); worker = undefined; console.error("[file]", file.type, why); resolve([text(`${file.name}: the file ${why}.`)]); };
  const timer = setTimeout(() => drop("takes too long to open"), OPEN_MS);
  w.onmessage = (e: MessageEvent<Block[]>) => { clearTimeout(timer); resolve(e.data); };
  w.onerror = () => drop("could not be opened");
  w.postMessage(file);
}));

// Asset downloads are signed URLs; no cookies, short expiry. None when the file does not arrive whole before `signal`.
export async function download(url: string, signal = AbortSignal.timeout(30_000)): Promise<Uint8Array | undefined> {
  try {
    const res = await fetch(url, { headers: ICLOUD, signal });
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    console.warn(`[apple] download ${res.status}`);
  } catch (e) { console.warn("[apple] download", e instanceof Error ? e.name : e); }
}

const named = (job: FileJob, name = job.name) => `${job.at}: ${name} (attachment:${job.id})`;
export const notLoaded = (job: FileJob) => [text(`${named(job)}: This file did not load. Read the note with this id alone in attachments to load it.`)];

/** A file as the model takes it. One that fails or is late says so, and the others still return. */
export async function openFile(job: FileJob, signal: AbortSignal): Promise<Block[]> {
  const { url, id, side, room, from } = job;
  if (job.own && !isReadable(job.type)) return [text(`${named(job)}: This kind of file opens only in Apple Notes.`)];
  if (!url) return [text(`${named(job)}: No downloadable file behind this attachment.`)];
  return holding(async () => {
    const bytes = await download(url, signal);
    if (!bytes) return notLoaded(job);
    const opened = (type: string, name: string) => open({ bytes, type, name, id, side, room, from }, signal, () => notLoaded(job));
    if (job.own) return opened(job.type, named(job));
    // Apple's picture of a drawing or marked PDF says in its first bytes what it is.
    const type = bytes[0] === 0x25 && bytes[1] === 0x50 ? "com.adobe.pdf" : bytes[0] === 0x89 && bytes[1] === 0x50 ? "public.png" : "public.jpeg";
    return opened(type, named(job, `${job.name.replace(/\.[^.]*$/, "")}.${extOf(type)}`));
  });
}
