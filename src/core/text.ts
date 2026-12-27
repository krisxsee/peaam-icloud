import type { Embed } from "./index";

/** What memory holds of a note's text: its size in bytes and a mark that changes with it. The text itself stays in the database. */
export type Text = { size: number; mark?: string };
export const NO_TEXT: Text = { size: 0 };

/** A note's body and the texts of its embeds, compressed together as the database keeps them. */
export function packText(body: string, embeds: Embed[]): { text: Text; data: Uint8Array | null; embeds: Omit<Embed, "text">[] } {
  const texts = [body, ...embeds.map((e) => e.text)], size = texts.reduce((sum, t) => sum + Buffer.byteLength(t), 0), whole = JSON.stringify(texts);
  return { text: size ? { size, mark: Bun.hash(whole).toString(36) } : NO_TEXT, data: size ? Bun.zstdCompressSync(whole) : null, embeds: embeds.map(({ id, uti }) => ({ id, uti })) };
}
export function unpackText(data: Uint8Array | null, embeds: Omit<Embed, "text">[] = []): { body: string; embeds: Embed[] } {
  const [body = "", ...texts] = data ? JSON.parse(Bun.zstdDecompressSync(data).toString()) as string[] : [];
  return { body, embeds: embeds.map((e, i) => ({ ...e, text: texts[i] ?? "" })) };
}

// HTML and svg text with entities turned into characters; an invalid number stays as written.
export const decodeEntities = (s: string): string => s.replace(/&(#x[\da-f]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (raw, entity: string) => {
  const key = entity.toLowerCase();
  if (key[0] === "#") {
    const point = key[1] === "x" ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
    return point <= 0x10ffff ? String.fromCodePoint(point) : raw;
  }
  return ({ amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: " " } as Record<string, string>)[key]!;
});
