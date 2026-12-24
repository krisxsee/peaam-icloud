import { ICLOUD } from "../apple/session";
import { extOf, isReadable } from "../apple/codec/uti";
import { gate, inWorker, Late } from "./worker";

// Opens files for the model. Nothing here touches accounts or the database, so src/files.ts runs it on servers of its own.

export type Block = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
/** A file to open: `at` says which of its note's files it is, `own` whether the link holds the file itself or Apple's picture of it.
 *  Pictures come up to `side` wide, documents from page `from` until `room` characters are full. */
export type FileJob = { url?: string; id: string; name: string; type: string; own: boolean; at: string; side?: number; room: number; from: number };

// How many characters a page read as a picture counts as.
export const PICTURE = 6_000;
/** What the worker that opens files gets: a file's bytes, type and the name it goes by. */
export type Opening = Pick<FileJob, "id" | "side" | "room" | "from"> & { bytes: Uint8Array; type: string; name: string };

export const text = (t: string): Block => ({ type: "text", text: `\n\n${t}` });

/** Files held in memory at once, up to 25 MB each. */
export const holding = gate(8);
// Opening takes many times a file's size, so one opens at a time, for 20 seconds at most.
const opening = gate(1), opened = inWorker<Opening, Block[]>("./open.ts", 20_000);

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

/** The answer header in which a file server names a file that failed or took too long. */
export const FAULT = "x-fault";
/** A file as the model takes it. One that fails or is late says so, tells `fault`, and the others still return. */
export async function openFile(job: FileJob, signal: AbortSignal, fault: (why: string) => void): Promise<Block[]> {
  const { url, id, side, room, from } = job;
  if (job.own && !isReadable(job.type)) return [text(`${named(job)}: This kind of file opens only in Apple Notes.`)];
  if (!url) return [text(`${named(job)}: No downloadable file behind this attachment.`)];
  return holding(async () => {
    const bytes = await download(url, signal);
    if (!bytes) return notLoaded(job);
    const open = (type: string, name: string) => opening(() => opened({ bytes, type, name, id, side, room, from }, signal)).catch((e) => {
      if (signal.aborted) return notLoaded(job);
      const why = `${type} ${e instanceof Error ? e.message : e}`;
      console.error("[file]", why);
      fault(why);
      return [text(`${name}: the file ${e instanceof Late ? "takes too long to open" : "could not be opened"}.`)];
    });
    if (job.own) return open(job.type, named(job));
    // Apple's picture of a drawing or marked PDF says in its first bytes what it is.
    const type = bytes[0] === 0x25 && bytes[1] === 0x50 ? "com.adobe.pdf" : bytes[0] === 0x89 && bytes[1] === 0x50 ? "public.png" : "public.jpeg";
    return open(type, named(job, `${job.name.replace(/\.[^.]*$/, "")}.${extOf(type)}`));
  });
}
