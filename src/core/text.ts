import type { Embed } from "./index";

/** A note's text as memory holds it: compressed, with its size in bytes before. */
export type Packed = { data: Uint8Array | null; size: number };
export const NO_TEXT: Packed = { data: null, size: 0 };
type Texts = { text: Packed; embeds?: Omit<Embed, "text">[] };

/** A note's body and the texts of its embeds, compressed together. */
export function packText(body: string, embeds: Embed[]): Required<Texts> {
  const texts = [body, ...embeds.map((e) => e.text)], size = texts.reduce((sum, t) => sum + Buffer.byteLength(t), 0);
  return { text: size ? { data: Bun.zstdCompressSync(JSON.stringify(texts)), size } : NO_TEXT, embeds: embeds.map(({ id, uti }) => ({ id, uti })) };
}
export function unpackText({ text, embeds = [] }: Texts): { body: string; embeds: Embed[] } {
  const [body = "", ...texts] = text.data ? JSON.parse(Bun.zstdDecompressSync(text.data).toString()) as string[] : [];
  return { body, embeds: embeds.map((e, i) => ({ ...e, text: texts[i] ?? "" })) };
}
