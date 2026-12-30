import type * as MuPDF from "mupdf";
import { inflateRawSync } from "node:zlib";
import { isImage, isPlainText, mimeOf } from "../apple/codec/uti";
import { PICTURE, text, type Block, type Opening } from "./files";
import { OVERLAP, previewImages } from "./preview";

// Runs as a worker of files.ts, which ends it when a file takes too long.
declare const self: Worker;
// Loads with the first document: Bun drops a job sent to a worker whose imports are still loading.
let mupdf: typeof MuPDF;
self.onmessage = async ({ data }: MessageEvent<Opening>) => postMessage(await content(data));

// The most characters of one PDF search keeps.
const MOST_WORDS = 500_000;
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

// Whether a page draws more shapes than it has words, as a map, plan, diagram or grid does, or shows a photo on a twentieth of it or more, over a logo's size.
function isDrawn(page: MuPDF.Page, text: string): boolean {
  const [x0, y0, x1, y1] = page.getBounds(), least = ((x1 - x0) * (y1 - y0)) / 20;
  let shapes = 0, photo = false;
  const count = () => { shapes++; };
  const device = new mupdf.Device({ fillPath: count, strokePath: count, fillImage: (_, [a, b, c, d]) => { photo ||= Math.abs(a * d - b * c) >= least; } });
  try { page.run(device, mupdf.Matrix.identity); device.close(); } finally { device.destroy(); }
  return photo || shapes > text.split(/\s+/).length;
}

type Page = { text?: string; jpeg?: Uint8Array };
// A page as text, as a picture when it holds few words, and as both when it is mostly drawn or holds a photo.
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

// The words of a PDF's pages, for search; none when it is locked or damaged.
async function pdfText(bytes: Uint8Array): Promise<string> {
  let out = "";
  try {
    mupdf ??= await import("mupdf");
    const doc = mupdf.Document.openDocument(bytes, "application/pdf");
    for (let i = 0, total = doc.needsPassword() ? 0 : doc.countPages(); i < total && out.length < MOST_WORDS; i++) {
      const page = doc.loadPage(i);
      try { out += `${pageText(page)}\n`; } finally { page.destroy(); mupdf.emptyStore(); }
    }
    doc.destroy();
  } catch (e) { console.error("[file] words", e instanceof Error ? e.message : e); }
  return out.slice(0, MOST_WORDS).trim();
}

// MuPDF reads no words an Excel cell holds itself, so each such cell is written as a formula's text result, which it reads.
function withCellWords(bytes: Uint8Array): Uint8Array {
  const zip = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), end = zip.lastIndexOf("PK\x05\x06");
  const local: Uint8Array[] = [], central: Buffer[] = [];
  let at = 0, changed = false;
  for (let i = 0, dir = zip.readUInt32LE(end + 16); i < zip.readUInt16LE(end + 10); i++) {
    const entry = Buffer.from(zip.subarray(dir, dir + 46 + zip.readUInt16LE(dir + 28) + zip.readUInt16LE(dir + 30) + zip.readUInt16LE(dir + 32)));
    const name = entry.subarray(46, 46 + entry.readUInt16LE(28)), start = entry.readUInt32LE(42);
    const from = start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28);
    let data = zip.subarray(from, from + entry.readUInt32LE(20));
    if (/worksheets\/[^/]+\.xml$/.test(name.toString())) {
      const xml = (entry.readUInt16LE(10) ? inflateRawSync(data, { maxOutputLength: 100 * 1024 * 1024 }) : data).toString();
      if (xml.includes("inlineStr")) {
        const cells = xml.replace(/<((?:\w+:)?)c\b([^>]*?)\st="inlineStr"([^>]*)(?<!\/)>([^]*?)<\/\1c>/g, (_, ns: string, before: string, after: string, inside: string) =>
          `<${ns}c${before} t="str"${after}><${ns}v>${[...inside.replace(/<((?:\w+:)?)rPh\b[^]*?<\/\1rPh>/g, "").matchAll(/<(?:\w+:)?t\b[^>]*(?<!\/)>([^<]*)</g)].map((t) => t[1]).join("")}</${ns}v></${ns}c>`);
        data = Buffer.from(cells);
        entry.writeUInt16LE(0, 10); entry.writeUInt32LE(Bun.hash.crc32(data), 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24);
        changed = true;
      }
    }
    // Sizes go in the entry's own header, so none follow its data.
    entry.writeUInt16LE(entry.readUInt16LE(8) & ~8, 8); entry.writeUInt32LE(at, 42);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); entry.copy(head, 6, 8, 28); head.writeUInt16LE(name.length, 26);
    local.push(head, name, data); central.push(entry);
    at += 30 + name.length + data.length;
    dir += entry.length;
  }
  if (!changed) return bytes;
  const dirs = Buffer.concat(central), tail = Buffer.from(zip.subarray(end, end + 22));
  tail.writeUInt32LE(dirs.length, 12); tail.writeUInt32LE(at, 16); tail.writeUInt16LE(0, 20);
  return Buffer.concat([...local, dirs, tail]);
}

// A file's content under its name: pictures as images, documents page by page.
async function content({ bytes, type, name, id, side, room, from, words }: Opening): Promise<Block[]> {
  if (words) return [{ type: "text", text: await pdfText(bytes) }];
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
    const mime = mimeOf(type) ?? "";
    doc = cuts ? undefined : mupdf.Document.openDocument(mime.includes("spreadsheetml") ? withCellWords(bytes) : bytes, mime);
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
