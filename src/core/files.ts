import * as mupdf from "mupdf";
import { ICLOUD } from "../apple/session";
import { extOf, isImage, isPlainText, mimeOf } from "../apple/codec/uti";
import { OVERLAP, previewImages } from "./preview";

// Opens files for the model. Nothing here touches accounts or the database, so src/files.ts runs it on servers of its own.

export type Block = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
/** A file to open: `at` says which of its note's files it is, `own` whether the link holds the file itself or Apple's picture of it.
 *  Pictures come up to `side` wide, documents from page `from` until `room` characters are full. */
export type FileJob = { url?: string; id: string; name: string; type: string; own: boolean; at: string; side?: number; room: number; from: number };

// How many characters a page read as a picture counts as.
export const PICTURE = 6_000;
// A document page with fewer characters than this is mostly picture, and reads as one.
const WORDS = 200;
// Where files open when not here: the address of a server running src/files.ts.
const FILES_URL = process.env.FILES_URL;

const text = (t: string): Block => ({ type: "text", text: `\n\n${t}` });

// Lets `most` tasks run at once; the others wait their turn.
function gate(most: number) {
  const queue: (() => void)[] = [];
  let running = 0;
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (running < most) running++; else await new Promise<void>((go) => queue.push(go));
    try { return await run(); } finally { const next = queue.shift(); if (next) next(); else running--; }
  };
}
// Files held in memory, and files opened, which takes many times their size.
const holding = gate(8), opening = gate(1);

// Asset downloads are signed URLs; no cookies, short expiry. None when the file does not arrive whole before `signal`.
export async function download(url: string, signal = AbortSignal.timeout(30_000)): Promise<Uint8Array | undefined> {
  try {
    const res = await fetch(url, { headers: ICLOUD, signal });
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    console.warn(`[apple] download ${res.status}`);
  } catch (e) { console.warn("[apple] download", e instanceof Error ? e.name : e); }
}

/** A file as the model takes it. One that fails or is late says so, and the others still return. */
export async function openFile(job: FileJob, signal: AbortSignal): Promise<Block[]> {
  const named = (name: string) => `${job.at}: ${name} (attachment:${job.id})`;
  const late = [text(`${named(job.name)}: This file did not load. Read the note with this id alone in attachments to load it.`)];
  const { url } = job;
  if (!url) return [text(`${named(job.name)}: No downloadable file behind this attachment.`)];
  if (FILES_URL) {
    try {
      const res = await fetch(FILES_URL, { method: "POST", body: JSON.stringify(job), signal });
      if (res.ok) return await res.json() as Block[];
      console.error(`[files] ${res.status}`);
    } catch (e) { console.error("[files]", e instanceof Error ? e.name : e); }
    return late;
  }
  return holding(async () => {
    const bytes = await download(url, signal);
    if (!bytes) return late;
    if (job.own) return opening(() => content(bytes, job.type, named(job.name), job));
    // Apple's picture of a drawing or marked PDF says in its first bytes what it is.
    const type = bytes[0] === 0x25 && bytes[1] === 0x50 ? "com.adobe.pdf" : bytes[0] === 0x89 && bytes[1] === 0x50 ? "public.png" : "public.jpeg";
    return opening(() => content(bytes, type, named(`${job.name.replace(/\.[^.]*$/, "")}.${extOf(type)}`), job));
  });
}

// A page's text, one line per printed line: a PDF can store a word in pieces, so pieces that stand side by side join.
function pageText(page: mupdf.Page): string {
  type Line = { text: string; bbox: { x: number; y: number; w: number; h: number } };
  const blocks = JSON.parse(page.toStructuredText("preserve-whitespace").asJSON()).blocks as { lines?: Line[] }[];
  let out = "", last: Line["bbox"] | undefined;
  for (const { text, bbox: b } of blocks.flatMap((x) => x.lines ?? [])) {
    if (!text.trim()) continue;
    const level = last && Math.abs(b.y + b.h / 2 - last.y - last.h / 2) < Math.min(b.h, last.h) / 2, gap = level ? b.x - last!.x - last!.w : -Infinity;
    out += (gap < -b.h / 2 ? "\n" : gap > b.h / 4 ? " " : "") + text;
    last = b;
  }
  return out.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
}

// A file's content under its name: pictures as images, documents page by page, a page of few words as a picture.
async function content(bytes: Uint8Array, type: string, name: string, { id, side, room, from }: FileJob): Promise<Block[]> {
  if (isImage(type)) {
    const parts = await previewImages(bytes, type, side);
    if (!parts.length) return [text(`${name}: image could not be decoded.`)];
    // A tall picture comes in slices top to bottom, each at full resolution.
    return parts.flatMap((p, i): Block[] => [
      text(`${name}${parts.length > 1 ? `, part ${i + 1} of ${parts.length} from the top${i ? `, its top ${OVERLAP} px repeat the end of part ${i}` : ""}` : p.original ? "" : `, a ${p.width}x${p.height} copy`}`),
      { type: "image", data: Buffer.from(p.bytes).toString("base64"), mimeType: p.mime },
    ]);
  }
  // A plain text file has no pages of its own, so it is cut into some.
  const cuts = isPlainText(type) ? new TextDecoder().decode(bytes).match(/[^]{1,5000}/g) ?? [""] : undefined;
  let doc: mupdf.Document | undefined, total: number;
  try { doc = cuts ? undefined : mupdf.Document.openDocument(bytes, mimeOf(type) ?? ""); total = cuts?.length ?? doc!.countPages(); }
  catch (e) { console.error("[file]", type, e instanceof Error ? e.message : e); return [text(`${name}: the file could not be opened.`)]; }
  const parts: Block[] = [text(`${name}, ${total} page${total > 1 ? "s" : ""}`)];
  for (let i = from - 1; i < total; i++) {
    const page = doc?.loadPage(i), t = cuts?.[i] ?? pageText(page!), written = !page || t.length >= WORDS;
    room -= written ? t.length : PICTURE;
    // The first page always shows.
    const full = room < 0 && i >= from;
    if (full) parts.push(text(`The rest, from page ${i + 1} of ${total}, is not shown yet: read the note with attachments ["${id}"] and cursor "${i + 1}".`));
    else if (written) parts.push(text(`Page ${i + 1}\n${t}`));
    else {
      const [x0, , x1] = page.getBounds(), zoom = 1400 / (x1 - x0), map = page.toPixmap(mupdf.Matrix.scale(zoom, zoom), mupdf.ColorSpace.DeviceRGB);
      parts.push(text(`Page ${i + 1}, a picture:`), { type: "image", data: Buffer.from(map.asJPEG(80)).toString("base64"), mimeType: "image/jpeg" });
      map.destroy();
    }
    // MuPDF frees nothing by itself, and keeps every picture it decoded.
    page?.destroy();
    mupdf.emptyStore();
    if (full) break;
  }
  doc?.destroy();
  return parts;
}
