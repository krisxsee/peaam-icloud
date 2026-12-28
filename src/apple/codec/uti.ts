import type { ViewSize } from "./attachmentViewSize.js";

// The one table of types: Apple's type ids for embeds, with each file type's extensions, web type and kind.
export const TABLE_UTI = "com.apple.notes.table";
export const HASHTAG_UTI = "com.apple.notes.inlinetextattachment.hashtag";
export const LINK_UTI = "com.apple.notes.inlinetextattachment.link";
export const DIVIDER_UTI = "com.apple.notes.inlinetextattachment.dividerline";
/** What a divider reads as. */
export const DIVIDER = "---";
export const MATH_RESULT_UTI = "com.apple.notes.inlinetextattachment.calculateresult";
export const URL_PREVIEW_UTI = "public.url";
export const PAPER_UTI = "com.apple.paper";

export type Kind = "image" | "drawing" | "scan" | "pdf" | "audio" | "video" | "link" | "table" | "file";
type FileType = { kind: Kind; ext: string[]; mime?: string };

// A new file takes the first type that names its extension or web type.
const TYPES: Record<string, FileType> = {
  "public.jpeg": { kind: "image", ext: ["jpg", "jpeg"], mime: "image/jpeg" },
  "public.png": { kind: "image", ext: ["png"], mime: "image/png" },
  "com.compuserve.gif": { kind: "image", ext: ["gif"], mime: "image/gif" },
  "public.gif": { kind: "image", ext: ["gif"], mime: "image/gif" },
  "public.heic": { kind: "image", ext: ["heic"], mime: "image/heic" },
  "public.heif": { kind: "image", ext: ["heif"], mime: "image/heif" },
  "public.tiff": { kind: "image", ext: ["tiff", "tif"], mime: "image/tiff" },
  "org.webmproject.webp": { kind: "image", ext: ["webp"], mime: "image/webp" },
  "public.webp": { kind: "image", ext: ["webp"], mime: "image/webp" },
  "public.avif": { kind: "image", ext: ["avif"], mime: "image/avif" },
  "com.adobe.pdf": { kind: "pdf", ext: ["pdf"], mime: "application/pdf" },
  "com.apple.paper.doc.pdf": { kind: "pdf", ext: ["pdf"], mime: "application/pdf" },
  "com.apple.paper.doc.scan": { kind: "scan", ext: ["pdf"], mime: "application/pdf" },
  "com.apple.paper": { kind: "drawing", ext: [] },
  "com.apple.drawing": { kind: "drawing", ext: [] },
  "com.apple.drawing.2": { kind: "drawing", ext: [] },
  [TABLE_UTI]: { kind: "table", ext: [] },
  [URL_PREVIEW_UTI]: { kind: "link", ext: [] },
  "public.plain-text": { kind: "file", ext: ["txt"], mime: "text/plain" },
  "net.daringfireball.markdown": { kind: "file", ext: ["md", "markdown"], mime: "text/markdown" },
  "public.comma-separated-values-text": { kind: "file", ext: ["csv"], mime: "text/csv" },
  "public.json": { kind: "file", ext: ["json"], mime: "application/json" },
  "public.html": { kind: "file", ext: ["html", "htm"], mime: "text/html" },
  "public.xml": { kind: "file", ext: ["xml"], mime: "application/xml" },
  "public.yaml": { kind: "file", ext: ["yaml", "yml"], mime: "application/yaml" },
  "public.rtf": { kind: "file", ext: ["rtf"], mime: "application/rtf" },
  "com.apple.m4a-audio": { kind: "audio", ext: ["m4a"], mime: "audio/mp4" },
  "public.mp3": { kind: "audio", ext: ["mp3"], mime: "audio/mpeg" },
  "com.microsoft.waveform-audio": { kind: "audio", ext: ["wav"], mime: "audio/wav" },
  "public.aac-audio": { kind: "audio", ext: ["aac"], mime: "audio/aac" },
  "public.mpeg-4": { kind: "video", ext: ["mp4"], mime: "video/mp4" },
  "com.apple.quicktime-movie": { kind: "video", ext: ["mov"], mime: "video/quicktime" },
  "com.apple.m4v-video": { kind: "video", ext: ["m4v"], mime: "video/x-m4v" },
  "org.webmproject.webm": { kind: "video", ext: ["webm"], mime: "video/webm" },
  "public.avi": { kind: "video", ext: ["avi"], mime: "video/x-msvideo" },
  "public.zip-archive": { kind: "file", ext: ["zip"], mime: "application/zip" },
  "com.apple.disk-image-udif": { kind: "file", ext: ["dmg"] },
  "org.idpf.epub-container": { kind: "file", ext: ["epub"], mime: "application/epub+zip" },
  "com.microsoft.word.doc": { kind: "file", ext: ["doc"], mime: "application/msword" },
  "org.openxmlformats.wordprocessingml.document": { kind: "file", ext: ["docx"], mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  "com.microsoft.excel.xls": { kind: "file", ext: ["xls"], mime: "application/vnd.ms-excel" },
  "org.openxmlformats.spreadsheetml.sheet": { kind: "file", ext: ["xlsx"], mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  "com.microsoft.powerpoint.ppt": { kind: "file", ext: ["ppt"], mime: "application/vnd.ms-powerpoint" },
  "org.openxmlformats.presentationml.presentation": { kind: "file", ext: ["pptx"], mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  // A device names a document saved as one file "sff", and one saved as a package without it.
  "com.apple.iwork.pages.sffpages": { kind: "file", ext: ["pages"] },
  "com.apple.iwork.pages.pages": { kind: "file", ext: ["pages"] },
  "com.apple.iwork.numbers.sffnumbers": { kind: "file", ext: ["numbers"] },
  "com.apple.iwork.numbers.numbers": { kind: "file", ext: ["numbers"] },
  "com.apple.iwork.keynote.sffkey": { kind: "file", ext: ["key"] },
  "com.apple.iwork.keynote.key": { kind: "file", ext: ["key"] },
};

const byExt = new Map<string, string>();
const byMime = new Map<string, string>();
for (const [uti, type] of Object.entries(TYPES)) {
  for (const ext of type.ext) if (!byExt.has(ext)) byExt.set(ext, uti);
  if (type.mime && !byMime.has(type.mime)) byMime.set(type.mime, uti);
}

/** An embed's kind for search and folder lists; tags, note links and math results are "other". */
export const kindOf = (uti: string): Kind | "other" => TYPES[uti]?.kind ?? (uti.startsWith("com.apple.notes.inlinetextattachment") ? "other" : "file");
export const isImage = (uti: string) => TYPES[uti]?.kind === "image";
export const mimeOf = (uti: string): string | undefined => TYPES[uti]?.mime;
export const extOf = (uti: string): string | undefined => TYPES[uti]?.ext[0];
/** The type a file name's extension names, if any. */
export const utiOfName = (name: string): string | undefined => byExt.get(/\.([^./]+)$/.exec(name)?.[1]?.toLowerCase() ?? "");
/** The extension a web content type names, if any. */
export const extOfMime = (mime: string): string | undefined => { const uti = byMime.get(mime); return uti && extOf(uti); };

/** The preview sizes Notes offers for an embed; none when it has one size. */
export function sizesOf(uti: string): ViewSize[] {
  const kind = TYPES[uti]?.kind;
  return kind === "image" || kind === "link" ? ["small", "large"] : kind === "pdf" || kind === "scan" ? ["small", "medium", "large"] : [];
}
/** The size a new embed gets when none is asked for: a card small, a file large. */
export const defaultSizeOf = (uti: string): ViewSize => (TYPES[uti]?.kind === "link" ? "small" : "large");

/** Files stored as plain text. */
export const isPlainText = (uti: string) => /^text\/|\/(json|xml|yaml)$/.test(TYPES[uti]?.mime ?? "");
/** Files a model can take: pictures, PDFs, scans, drawings, text, and the documents MuPDF opens. */
export const isReadable = (uti: string) => ["image", "pdf", "scan", "drawing"].includes(kindOf(uti)) || isPlainText(uti) || /openxmlformats|epub/.test(TYPES[uti]?.mime ?? "");

/** What an embed reads as when only its type is known. */
export function labelOf(uti: string | undefined): string {
  const type = uti === undefined ? undefined : TYPES[uti];
  if (!type) return uti === undefined ? "unidentified embed" : uti.startsWith("dyn.") ? "file" : uti;
  return type.kind === "file" ? `${type.ext[0]} file` : type.kind === "link" ? "link preview" : type.kind;
}
