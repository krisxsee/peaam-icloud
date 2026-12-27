import { ICLOUD } from "../apple/session";
import { extOf, isReadable } from "../apple/codec/uti";
import { alert } from "../alert";
import { withPlaced, type DrawJob, type DrawReply, type Paper } from "./drawing";
import { EditRefused } from "./edit";
import { drawingPng, sizeOf } from "./preview";
import { gate, inWorker, Late } from "./worker";

// Opens files that anyone may have made. Nothing here touches accounts or the database, so src/files.ts runs it on servers of its own.

export type Block = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
/** A file to open: `at` says which of its note's files it is, `own` whether the link holds the file itself or Apple's picture of it.
 *  Pictures come up to `side` wide, documents from page `from` until `room` characters are full. */
export type FileJob = { url?: string; id: string; name: string; type: string; own: boolean; at: string; side?: number; room: number; from: number };

// How many characters a page read as a picture counts as.
export const PICTURE = 6_000;
/** What the worker that opens files gets: a file's bytes, type and the name it goes by. */
export type Opening = Pick<FileJob, "id" | "side" | "room" | "from"> & { bytes: Uint8Array; type: string; name: string; /** Only a PDF's words are wanted. */ words?: boolean };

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

/** Whether opening the file downloads it from Apple. */
export const downloads = (job: Pick<FileJob, "url" | "own" | "type">) => !!job.url && (!job.own || isReadable(job.type));

/** Where files open when not here: the address of a server running src/files.ts. */
export const FILES_URL = process.env.FILES_URL;
/** Asks a file server. One that fails tells the host, and the AI to ask again. */
export async function away(path: string, body: string | Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<Response> {
  try {
    const res = await fetch(FILES_URL + path, { method: "POST", body, signal });
    if (res.status === LATE) throw new Late("Ended on the file server.");
    if (!res.ok) throw new Error(`Answered ${res.status}`);
    return res;
  } catch (e) {
    console.error("[files]", path, e instanceof Error ? e.message : e);
    if (e instanceof Late) throw e;
    alert("file servers", e);
    throw new EditRefused("That file did not open. Send the same call again.");
  }
}
/** What a file server answers when a job took too long. */
export const LATE = 408;

// Each drawing at work takes about 100 MB, so two are drawn at once.
const drawing = gate(2), drawn = inWorker<DrawJob, DrawReply>("./draw.ts", 10_000);
/** Bytes travel in JSON as base64. */
export const pack = (value: unknown) => JSON.stringify(value, function (this: any, key, v) { return this[key] instanceof Uint8Array ? { base64: this[key].toBase64() } : v; });
export const unpack = (json: string) => JSON.parse(json, (_, v) => (typeof v?.base64 === "string" ? Uint8Array.fromBase64(v.base64) : v));
/** Reads or writes a drawing. One already in the note opens on a file server; a new one is all ours. */
export const draw = async (job: DrawJob): Promise<DrawReply> => (FILES_URL && job.bytes ? unpack(await (await away("/draw", pack(job), AbortSignal.timeout(20_000))).text()) : drawing(() => drawn(job)));
/** An edited drawing's picture, its photos and shapes cut from Apple's picture `before` the edit, which opens on a file server. */
export const placedPicture = async (paper: Paper, before: Uint8Array): Promise<Uint8Array> => {
  if (FILES_URL) return new Uint8Array(await (await away("/picture", pack({ paper: { ...paper, bytes: new Uint8Array() }, before }), AbortSignal.timeout(20_000))).arrayBuffer());
  const size = await sizeOf(before);
  return drawingPng(size ? withPlaced(paper, { bytes: before, ...size }) : paper.picture);
};
/** A picture's size as shown; none when it is damaged. */
export const pictureSize = async (bytes: Uint8Array): ReturnType<typeof sizeOf> => (FILES_URL ? await (await away("/size", bytes as Uint8Array<ArrayBuffer>, AbortSignal.timeout(20_000))).json() as Awaited<ReturnType<typeof sizeOf>> : sizeOf(bytes));

/** The words inside a PDF, for search; none when it doesn't open. */
export async function pdfWords(bytes: Uint8Array): Promise<string> {
  try {
    if (FILES_URL) return await (await away("/words", bytes as Uint8Array<ArrayBuffer>, AbortSignal.timeout(20_000))).text();
    const [got] = await holding(() => opening(() => opened({ bytes, words: true, type: "com.adobe.pdf", name: "", id: "", room: 0, from: 1 })));
    return got?.type === "text" ? got.text : "";
  } catch (e) {
    console.warn("[file] words", e instanceof Error ? e.message : e);
    return "";
  }
}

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
