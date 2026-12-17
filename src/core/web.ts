import { resolve4, resolve6 } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import sharp from "sharp";
import { BASE_URL } from "../config";
import { version } from "../../package.json";
import { extOfMime, kindOf, utiOfName } from "../apple/codec/uti";
import { EditRefused, type Media } from "./edit";

const FILE_LIMIT = 25 * 1024 * 1024;
const PAGE_LIMIT = 2 * 1024 * 1024;
const tooBig = () => new EditRefused(`The file is over ${FILE_LIMIT / 1024 / 1024} MB. Use a smaller file.`);
const MAX_REDIRECTS = 3;
const blocked = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24],
  ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(ip, bits, "ipv4");
for (const [ip, bits] of [["2001::", 32], ["2001:20::", 28], ["2001:db8::", 32], ["2002::", 16]] as const) blocked.addSubnet(ip, bits, "ipv6");

function publicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  // Global unicast only; the exclusions above remove transition and documentation ranges.
  return family === 6 && /^[23]/.test(address) && !blocked.check(address, "ipv6");
}

function publicUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new EditRefused("Use a full public web address."); }
  if (raw.length > 2048 || !["http:", "https:"].includes(url.protocol) || url.username || url.password ||
      (url.port && url.port !== (url.protocol === "https:" ? "443" : "80"))) {
    throw new EditRefused("Use a public http or https URL on its normal port.");
  }
  url.hash = "";
  return url;
}

/** Fetches a small public document at the address its host was checked at, so a fetch can't reach the internal network. */
export const fetchPublic = async (raw: string, limit: number): Promise<Uint8Array> => (await download(raw, limit)).bytes;

async function destination(url: URL): Promise<{ address: string; family: 4 | 6 }> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host);
  if (literal) {
    if (!publicAddress(host)) throw new EditRefused("Private network addresses cannot be fetched.");
    return { address: host, family: literal as 4 | 6 };
  }
  // Asks the name servers directly: the system's lookup runs one at a time, so a page of links timed out.
  const addresses = await resolve4(host).catch(() => resolve6(host)).catch(() => []);
  const address = addresses[0];
  if (!address) throw new EditRefused("That address's host could not be found.");
  if (!addresses.every(publicAddress)) throw new EditRefused("Private network addresses cannot be fetched.");
  return { address, family: isIP(address) as 4 | 6 };
}

// A site that answered with an error: the address exists unless it said not found or gone.
class Answered extends EditRefused {
  constructor(readonly status: number) { super(`That address answered ${status}.`); }
}
type Download = { url: URL; status: number; location?: string; contentType: string; bytes: Uint8Array };

function requestOnce(url: URL, pinned: { address: string; family: 4 | 6 }, limit: number): Promise<Omit<Download, "url">> {
  // A page is read only for its title, up to the page limit; a file past its limit refuses.
  let truncate = false;
  return new Promise((resolve, reject) => {
    const request = url.protocol === "https:" ? https.request : http.request;
    const req = request(url, {
      agent: false,
      signal: AbortSignal.timeout(12_000),
      lookup: (_host, options, callback) => options.all
        ? callback(null, [{ address: pinned.address, family: pinned.family }])
        : callback(null, pinned.address, pinned.family),
      headers: {
        Accept: "*/*",
        "Accept-Encoding": "identity",
        // Our own name, as sites ask of programs: one posing as a browser gets throttled.
        "User-Agent": `Peaam/${version} (+${BASE_URL})`,
      },
    }, (res) => {
      const status = res.statusCode ?? 0;
      const location = typeof res.headers.location === "string" ? res.headers.location : undefined;
      const contentType = String(res.headers["content-type"] ?? "");
      // A page only needs its head for the title; the rest never downloads.
      if (isHtml(contentType)) { truncate = true; limit = Math.min(limit, PAGE_LIMIT); }
      if (status < 200 || status > 299) {
        res.resume();
        resolve({ status, location, contentType, bytes: new Uint8Array() });
        return;
      }
      if (!truncate && Number(res.headers["content-length"] ?? 0) > limit) {
        res.destroy();
        reject(tooBig());
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (chunk: Buffer) => {
        const available = limit - size;
        if (chunk.length > available) {
          if (!truncate) {
            res.destroy();
            reject(tooBig());
            return;
          }
          if (available > 0) chunks.push(chunk.subarray(0, available));
          size = limit;
          resolve({ status, location, contentType, bytes: Buffer.concat(chunks, size) });
          res.destroy();
          return;
        }
        chunks.push(chunk);
        size += chunk.length;
      });
      res.on("end", () => resolve({ status, location, contentType, bytes: Buffer.concat(chunks, size) }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

async function download(raw: string, limit: number): Promise<Download> {
  let url = publicUrl(raw);
  const visited = new Set<string>();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (visited.has(url.href)) throw new EditRefused("That address redirects in a loop.");
    visited.add(url.href);
    const result = await requestOnce(url, await destination(url), limit).catch((e) => {
      if (e instanceof EditRefused) throw e;
      throw new EditRefused("That address could not be downloaded. Check it, or use another address.");
    });
    if (result.status >= 300 && result.status < 400 && result.location) {
      try { url = publicUrl(new URL(result.location, url).href); }
      catch { throw new EditRefused("That address redirects somewhere invalid."); }
      continue;
    }
    // Any other answer, a 202 robot check included, carries no page.
    if (result.status !== 200) throw new Answered(result.status);
    return { url, ...result };
  }
  throw new EditRefused("That address redirects too many times.");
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

// A page's own name for itself: og:title, else <title>.
function pageTitle(page: string): string {
  // The head is enough; the download already stops at the page limit.
  const html = page.split(/<\/head>/i)[0]!;
  const og = /<meta\b[^>]*property\s*=\s*["']og:title["'][^>]*>/i.exec(html)?.[0];
  const content = og && /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(og);
  const title = content ? content[1] ?? content[2] : /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  return decodeEntities(title ?? "").replace(/\s+/g, " ").trim();
}

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? "").trim() : "";
};

// A page's main files of one kind, best first: the link preview's, then every video or audio it plays, links to or names in a script.
function pageMedia(page: string, base: URL, media: Media): string[] {
  const head = page.split(/<\/head>/i)[0]!;
  const file = (src: string) => src.split(/[?#]/)[0]!.split("/").pop()!;
  const names = media === "photo" ? ["og:image", "og:image:url", "twitter:image"] : [`og:${media}:secure_url`, `og:${media}:url`, `og:${media}`];
  const named = names.map((name) => attr(new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${name}["'][^>]*>`, "i").exec(head)?.[0] ?? "", "content"));
  const linked = [...page.matchAll(/\bsrc\s*=\s*["']([^"']+)["']/gi), ...page.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi), ...page.replaceAll("\\/", "/").matchAll(/(https?:\/\/[^\s"'<>)]+)/gi)].map((m) => decodeEntities(m[1]!)).filter((src) => kindOf(utiOfName(src.split(/[?#]/)[0]!) ?? "") === media);
  // A page showing a smaller copy of a picture links the original under the same name.
  const originals = media !== "photo" ? [] : [...page.matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)].map((m) => decodeEntities(m[1]!)).filter((src) => file(src) && named.some((n) => file(n).endsWith(`px-${file(src)}`)));
  return [...new Set([...originals, ...named, ...linked])].flatMap((src) => { try { return src ? [new URL(src, base).href] : []; } catch { return []; } }).slice(0, 10);
}

// Free files of one kind on Wikimedia Commons small enough to attach that match every word.
async function commons(words: string, media: Media): Promise<string> {
  try {
    const search = `${words.match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? ""} filetype:${media === "photo" ? "bitmap" : media} filesize:0,${FILE_LIMIT / 1024}`;
    const { bytes } = await download(`https://commons.wikimedia.org/w/api.php?${new URLSearchParams({ action: "query", list: "search", srnamespace: "6", srlimit: "3", format: "json", srsearch: search })}`, PAGE_LIMIT);
    const hits: { title: string }[] = JSON.parse(new TextDecoder().decode(bytes)).query.search;
    if (hits.length) return `These attach with "${media}": ${hits.map((h) => encodeURI(`https://commons.wikimedia.org/wiki/${h.title.replaceAll(" ", "_")}`)).join(" , ")}`;
  } catch { /* no suggestion, then */ }
  return `Another page that ${media === "photo" ? "shows" : "plays"} one may.`;
}

function imageFormat(bytes: Uint8Array): "jpg" | "png" | "gif" | "webp" | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
  if (b.length >= 6 && ["GIF87a", "GIF89a"].includes(b.toString("ascii", 0, 6))) return "gif";
  if (b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

function fileName(url: URL, name: string | undefined, format: string): string {
  let base = name?.trim();
  if (!base) {
    try { base = decodeURIComponent(url.pathname.split("/").pop() || "file"); }
    catch { base = "file"; }
  }
  base = base.replace(/[\\/\x00-\x1f]/g, "-").replace(new RegExp(`\\.${format}$|\\.jpe?g$`, "i"), "").slice(0, 120).trim() || "file";
  if (!name && base.toLowerCase() === format) base = "file";
  return `${base}.${format}`;
}

const isHtml = (contentType: string) => /^text\/html|^application\/xhtml\+xml/i.test(contentType);

// What an address serves, a page or a file, in one fetch; a failure says why and the write decides.
type Fetched = { kind: "page"; title: string; unreachable?: string } | { kind: "file"; name: string; bytes: Uint8Array; pixels?: string };

export async function fetchAddress(url: string, name?: string, media?: Media): Promise<Fetched> {
  // A file not found stays a link, and the reply names ones that attach.
  const missing = async (why: string, title = ""): Promise<Fetched> => ({ kind: "page", title, unreachable: media ? `${why} ${await commons(name ?? title, media)}` : why });
  let file: Awaited<ReturnType<typeof download>>;
  try {
    file = await download(url, FILE_LIMIT);
  } catch (e) {
    // A site that blocks robots still has the page, so it becomes a card.
    if (e instanceof Answered && e.status !== 404 && e.status !== 410) return media ? missing("That site turns the service away.") : { kind: "page", title: "" };
    if (e instanceof EditRefused) return missing(e.message);
    throw e;
  }
  if (isHtml(file.contentType) || file.bytes.length === 0) {
    const page = new TextDecoder().decode(file.bytes.subarray(0, PAGE_LIMIT));
    const title = pageTitle(page);
    // A deep page naming only its site is a missing page, like a removed video. A home page may be one level down, as /en/.
    const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const home = /^\/[^/]*\/?$/.test(file.url.pathname) && !file.url.search;
    if (!home && (!bare(title) || file.url.hostname.split(".").some((label) => bare(label) === bare(title)))) {
      return { kind: "page", title, unreachable: "The page there is empty: it names only its site." };
    }
    // Only a format Apple plays counts.
    let why: string | undefined;
    for (const src of media ? pageMedia(page, file.url, media) : []) {
      const got = await fetchAddress(src, name || title || undefined);
      if (got.kind === "file" && (media === "photo" ? imageFormat(got.bytes) : kindOf(utiOfName(got.name) ?? "") === media)) return got;
      if (got.kind === "page") why ??= got.unreachable;
    }
    return media ? missing(why ?? `That page gives no ${media} file.`, title) : { kind: "page", title };
  }
  const image = imageFormat(file.bytes);
  if (image) {
    let pixels: string;
    try {
      const meta = await sharp(file.bytes).metadata();
      if (!meta.width || !meta.height) throw new Error("Missing dimensions");
      // A tracking pixel or blank placeholder, as shops serve for a missing cover, counts as no picture.
      if (meta.width < 16 && meta.height < 16) return { kind: "page", title: "", unreachable: "The image there is a blank placeholder." };
      pixels = `${meta.width}x${meta.height}`;
    } catch {
      return { kind: "page", title: "", unreachable: "The image there is damaged." };
    }
    return { kind: "file", name: fileName(file.url, name, image), bytes: file.bytes, pixels };
  }
  const type = file.contentType.split(";")[0]!.trim().toLowerCase();
  const fromUrl = /\.([a-z0-9]{1,5})$/i.exec(file.url.pathname)?.[1]?.toLowerCase();
  // A specific type names the file; a generic one leaves it to the address, so README.md served as plain text stays .md. An unknown type attaches as a plain binary file.
  const named = type === "text/plain" ? undefined : extOfMime(type);
  const ext = named ?? fromUrl ?? extOfMime(type) ?? "bin";
  return { kind: "file", name: fileName(file.url, name, ext), bytes: file.bytes };
}
