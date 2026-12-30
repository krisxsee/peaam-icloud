import convert from "heic-convert";
import sharp, { type Metadata } from "sharp";
import { mimeOf } from "../apple/codec/uti";
import { gate } from "./worker";

// Pictures are opened once each, so none stays in memory after, and one thread needs the least of it.
sharp.cache(false);
sharp.concurrency(1);

// What current models see at full size: up to 2576 px on the long side and 3.75 megapixels, as JPEG or PNG up to 5 MB.
const MAX_SIDE = 2576;
const MAX_PIXELS = 3_750_000;
const MODEL_IMAGE_BYTES = 5 * 1024 * 1024;
// Rows shared by slices of a tall picture, 120 points of a drawing, so every handwritten line is whole on one.
export const OVERLAP = 240;
// A picture taller than this shrinks, so it comes in a few dozen slices at most.
const MOST_ROWS = 20 * (MAX_SIDE - OVERLAP);

type Preview = { bytes: Uint8Array; mime: "image/jpeg" | "image/png"; width: number; height: number; original: boolean };

/** The picture on a link card. */
export type Cover = { bytes: Uint8Array; width: number; height: number };

/** A drawing's svg as PNG at twice its size, as Apple renders drawings, lightly compressed for speed. */
export async function drawingPng(svg: string): Promise<Uint8Array> {
  return new Uint8Array(await sharp(Buffer.from(svg), { density: 144 }).png({ compressionLevel: 3 }).toBuffer());
}

/** How wide a line of text shows in the drawing's font, in points. */
export async function textWidth(text: string, size: number): Promise<number> {
  const { width = 0 } = await sharp({ text: { text: text.replace(/&/g, "&amp;").replace(/</g, "&lt;"), font: `Helvetica ${size}`, dpi: 72 } }).metadata();
  // The server has no font for the wide letters, as in Chinese or Japanese, each as wide as its size.
  return Math.max(width, (Bun.stringWidth(text) - [...text].length) * size);
}

// Some formats unpack whole in memory, whatever the file's size, so card pictures have a limit and open one at a time.
const CARD_PIXELS = 50_000_000;
const oneCard = gate(1);
/** A page's picture as a device keeps it on a link card: PNG, up to 1024 wide. Throws past 50 megapixels. */
export async function cardPicture(bytes: Uint8Array): Promise<Cover> {
  const { data, info } = await oneCard(() => sharp(bytes, { limitInputPixels: CARD_PIXELS }).rotate().resize({ width: 1024, height: 2048, fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true }));
  return { bytes: new Uint8Array(data), width: info.width, height: info.height };
}

/** A picture's size as shown, turned the way its camera noted; none when it is damaged. */
export async function sizeOf(bytes: Uint8Array): Promise<{ width: number; height: number } | null> {
  const { width, height, orientation = 1 } = await sharp(bytes).metadata().catch(() => ({ width: 0, height: 0, orientation: 1 }));
  return !width || !height ? null : orientation >= 5 ? { width: height, height: width } : { width, height };
}

// Copies the model can see at full resolution, up to `side` wide; the original bytes when they already fit.
export async function previewImages(bytes: Uint8Array, uti: string, side = MAX_SIDE): Promise<Preview[]> {
  try {
    const mime = mimeOf(uti);
    let src: Uint8Array = bytes;
    if (mime === "image/heic" || mime === "image/heif") src = new Uint8Array(await convert({ buffer: bytes, format: "JPEG", quality: 0.92 }));
    const meta = await sharp(src).metadata();
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    const fits = (mime === "image/jpeg" || mime === "image/png") && (meta.orientation ?? 1) === 1 && bytes.length <= MODEL_IMAGE_BYTES && width <= side && Math.max(width, height) <= MAX_SIDE && width * height <= MAX_PIXELS;
    if (fits) return [{ bytes, mime, width, height, original: true }];
    return await slices(src, mime === "image/png" && !!meta.hasAlpha, meta, side);
  } catch (e) {
    console.error("[preview]", e instanceof Error ? e.message : e);
    return [];
  }
}

// Turns a picture upright and fits its width; a wide one shrinks, a tall one is cut into slices.
async function slices(src: Uint8Array, png: boolean, meta: Metadata, side: number): Promise<Preview[]> {
  const { width: x = 1, height: y = 1, orientation = 1 } = meta;
  const [w, h] = orientation >= 5 ? [y, x] : [x, y];
  const fit = Math.floor(Math.min(side, MAX_SIDE, h > w ? Infinity : Math.sqrt((MAX_PIXELS * w) / h)));
  const { data, info } = await sharp(src).rotate().resize({ width: fit, height: MOST_ROWS, fit: "inside", withoutEnlargement: true }).raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const tall = Math.min(MAX_SIDE, Math.floor(MAX_PIXELS / width));
  const out: Preview[] = [];
  for (let top = 0; ; top += tall - OVERLAP) {
    const rows = Math.min(tall, height - top);
    const image = sharp(data, { raw: { width, height, channels } }).extract({ left: 0, top, width, height: rows });
    const bytes = await (png ? image.png() : image.jpeg({ quality: 90 })).toBuffer();
    out.push({ bytes: new Uint8Array(bytes), mime: png ? "image/png" : "image/jpeg", width, height: rows, original: false });
    if (top + rows >= height) return out;
  }
}
