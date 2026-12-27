import type * as MuPDF from "mupdf";
import { isImage, isPlainText, mimeOf } from "../apple/codec/uti";
import { PICTURE, text, type Block, type Opening } from "./files";
import { OVERLAP, previewImages } from "./preview";

// Runs as a worker of files.ts, which ends it when a file takes too long.
declare const self: Worker;
// Loads with the first document: Bun drops a job sent to a worker whose imports are still loading.
let mupdf: typeof MuPDF;
self.onmessage = async ({ data }: MessageEvent<Opening>) => postMessage(await content(data));

// A document page with fewer characters than this is mostly picture, and reads as one.
const WORDS = 200;
// A page drawn as a picture, in pixels: this wide, and at most this tall.
const PAGE_WIDTH = 1400, PAGE_HEIGHT = 5600;

// A page's text, one line per printed line: a PDF can store a word in pieces, so pieces that stand side by side join.
function pageText(page: MuPDF.Page): string {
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

// Whether a page draws more shapes than it has words, as a map, plan or diagram does. Straight lines don't count: they rule tables.
function isDrawn(page: MuPDF.Page, text: string): boolean {
  let shapes = 0;
  const count = (path: MuPDF.Path) => {
    let x = 0, y = 0, bent = false;
    path.walk({ moveTo: (a, b) => { [x, y] = [a, b]; }, lineTo: (a, b) => { bent ||= Math.abs(a - x) > 1 && Math.abs(b - y) > 1; [x, y] = [a, b]; }, curveTo: () => { bent = true; } });
    if (bent) shapes++;
  };
  const device = new mupdf.Device({ fillPath: count, strokePath: count });
  try { page.run(device, mupdf.Matrix.identity); device.close(); } finally { device.destroy(); }
  return shapes > text.split(/\s+/).length;
}

type Page = { text?: string; jpeg?: Uint8Array };
// A page as text, as a picture when it holds few words, and as both when it is mostly drawn.
function pageOf(doc: MuPDF.Document, i: number): Page {
  const page = doc.loadPage(i);
  try {
    const t = pageText(page), text = t.length >= WORDS ? t : undefined;
    if (text && !isDrawn(page, text)) return { text };
    const [x0, y0, x1, y1] = page.getBounds(), zoom = Math.min(PAGE_WIDTH / (x1 - x0), PAGE_HEIGHT / (y1 - y0));
    const map = page.toPixmap(mupdf.Matrix.scale(zoom, zoom), mupdf.ColorSpace.DeviceRGB);
    try { return { text, jpeg: map.asJPEG(80) }; } finally { map.destroy(); }
  } finally {
    // MuPDF frees nothing by itself, and keeps every picture it decoded.
    page.destroy();
    mupdf.emptyStore();
  }
}

// Windows-1251 from byte 0x80 to 0xBF; the letters А to я follow.
const CYRILLIC = "ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—\x98™љ›њќћџ\xa0ЎўЈ¤Ґ¦§Ё©Є«¬\xad®Ї°±Ііґµ¶·ё№є»јЅѕї";
// A text file as UTF-8, else as older Windows wrote Cyrillic when three such letters stand in a row, which UTF-8 never has.
function readText(bytes: Uint8Array): string {
  const plain = new TextDecoder().decode(bytes);
  if (!plain.includes("\ufffd")) return plain;
  const raw = Buffer.from(bytes).toString("latin1");
  return /[\xc0-\xff]{3}/.test(raw) ? raw.replace(/[\x80-\xff]/g, (c) => { const at = c.charCodeAt(0); return at < 0xc0 ? CYRILLIC[at - 0x80]! : String.fromCharCode(at + 0x350); }) : plain;
}

// A file's content under its name: pictures as images, documents page by page.
async function content({ bytes, type, name, id, side, room, from }: Opening): Promise<Block[]> {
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
  const plain = isPlainText(type) ? readText(bytes) : undefined, cuts = plain?.match(/[^]{1,5000}/gu) ?? (plain === undefined ? undefined : [""]);
  let doc: MuPDF.Document | undefined, total: number;
  try {
    if (!cuts) mupdf ??= await import("mupdf");
    doc = cuts ? undefined : mupdf.Document.openDocument(bytes, mimeOf(type) ?? "");
    if (doc?.needsPassword()) return [text(`${name}: the file is locked with a password.`)];
    total = cuts?.length ?? doc!.countPages();
  } catch (e) { console.error("[file]", type, e instanceof Error ? e.message : e); return [text(`${name}: the file could not be opened.`)]; }
  const parts: Block[] = [text(`${name}, ${total} page${total > 1 ? "s" : ""}${plain?.includes("\ufffd") ? ", some characters unreadable" : ""}`)];
  for (let i = from - 1; i < total; i++) {
    let page: Page;
    try { page = cuts ? { text: cuts[i]! } : pageOf(doc!, i); }
    catch (e) { console.error("[page]", type, e instanceof Error ? e.message : e); page = { text: "This page could not be read." }; }
    room -= (page.text?.length ?? 0) + (page.jpeg ? PICTURE : 0);
    // The first page always shows.
    if (room < 0 && i >= from) { parts.push(text(`The rest, from page ${i + 1} of ${total}, is not shown yet: read the note with attachments ["${id}"] and cursor "${i + 1}".`)); break; }
    if (page.text !== undefined) parts.push(text(`Page ${i + 1}\n${page.text}`));
    if (page.jpeg) parts.push(text(`Page ${i + 1}, a picture:`), { type: "image", data: Buffer.from(page.jpeg).toString("base64"), mimeType: "image/jpeg" });
  }
  doc?.destroy();
  return parts;
}
