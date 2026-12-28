import type { LookupAddress } from "node:dns";
import { Resolver } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { BASE_URL, CARD_PICTURE_MS, transferMs } from "../config";
import { version } from "../../package.json";
import { extOfMime, isImage, utiOfName } from "../apple/codec/uti";
import { EditRefused } from "./edit";
import { holding, pictureSize } from "./files";
import { cardPicture, type Cover } from "./preview";
import { decodeEntities } from "./text";

const FILE_LIMIT = 25 * 1024 * 1024;
const PAGE_LIMIT = 2 * 1024 * 1024;
const COVER_LIMIT = 5 * 1024 * 1024;
const tooBig = () => new EditRefused(`The file is over ${FILE_LIMIT / 1024 / 1024} MB. Use a smaller file.`);
const MAX_REDIRECTS = 3;
// How long a site has to answer.
const ANSWER_MS = 12_000;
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
export const fetchPublic = async (raw: string, limit: number): Promise<Uint8Array> => (await answer(raw)).read(limit);

// A name server drops questions when many come at once, so each is asked again soon.
const names = new Resolver({ timeout: 500, tries: 4 });
async function destination(url: URL): Promise<LookupAddress[]> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const literal = isIP(host);
  if (literal) {
    if (!publicAddress(host)) throw new EditRefused("Private network addresses cannot be fetched.");
    return [{ address: host, family: literal }];
  }
  // Asks the name servers directly: the system's lookup runs one at a time, so a page of links timed out.
  // An IPv6 address only serves a host without IPv4: many networks can't reach one.
  const addresses = await names.resolve4(host).catch((e) => (e.code === "ETIMEOUT" ? [] : names.resolve6(host).catch(() => [])));
  if (!addresses.length) throw new EditRefused("That address's host could not be found.");
  if (!addresses.every(publicAddress)) throw new EditRefused("Private network addresses cannot be fetched.");
  return addresses.map((address) => ({ address, family: isIP(address) }));
}

// A site that answered with an error: the address exists unless it said not found or gone.
class Answered extends EditRefused {
  constructor(readonly status: number) { super(`That address answered ${status}.`); }
}
/** What a site answered, with its body still on the way: `read` takes it whole or, for a page, its head, up to the limit. */
type Answer = { status: number; location?: string; contentType: string; sentName: string; read: (limit: number, cut?: boolean) => Promise<Uint8Array>; drop: () => void };

function requestOnce(url: URL, pinned: LookupAddress[], until?: AbortSignal): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const ending = new AbortController(), end = () => ending.abort();
    let timer = setTimeout(end, ANSWER_MS);
    until?.addEventListener("abort", end);
    const request = url.protocol === "https:" ? https.request : http.request;
    const req = request(url, {
      agent: false,
      signal: ending.signal,
      // One server that refuses hands over to the host's next.
      lookup: (_host, options, callback) => (options.all ? callback(null, pinned) : callback(null, pinned[0]!.address, pinned[0]!.family)),
      headers: {
        Accept: "*/*",
        "Accept-Encoding": "identity",
        // Our own name, as sites ask of programs: one posing as a browser gets throttled.
        "User-Agent": `Peaam/${version} (+${BASE_URL})`,
      },
    }, (res) => {
      clearTimeout(timer);
      // A body cut off before it is read shows as an error once read.
      res.on("error", () => {});
      const read = async (limit: number, cut = false): Promise<Uint8Array> => {
        const length = Number(res.headers["content-length"] ?? NaN);
        if (!cut && length > limit) { end(); throw tooBig(); }
        timer = setTimeout(end, transferMs(cut ? 0 : Math.min(length || 0, limit)));
        try {
          const chunks: Buffer[] = [];
          let room = limit, tail = "";
          for await (const chunk of res as AsyncIterable<Buffer>) {
            if (chunk.length > room && !cut) throw tooBig();
            chunks.push(chunk.subarray(0, room));
            room -= chunk.length;
            if (!cut) continue;
            tail = tail.slice(-6) + chunk.toString("latin1").toLowerCase();
            if (room <= 0 || tail.includes("</head")) break;
          }
          if (ending.signal.aborted || (!cut && length > limit - room)) throw new Error("Cut off");
          return Buffer.concat(chunks);
        } catch (e) {
          throw e instanceof EditRefused ? e : unloaded();
        } finally {
          clearTimeout(timer);
          end();
        }
      };
      resolve({
        status: res.statusCode ?? 0,
        location: typeof res.headers.location === "string" ? res.headers.location : undefined,
        contentType: String(res.headers["content-type"] ?? ""),
        sentName: /filename\*?\s*=\s*"?([^";]+)/i.exec(String(res.headers["content-disposition"] ?? ""))?.[1]?.trim() ?? "",
        read,
        drop: end,
      });
    });
    req.on("error", (e) => { clearTimeout(timer); reject(e); });
    req.end();
  });
}
const unloaded = () => new EditRefused("That address could not be downloaded. Check it, or use another address.");

async function answer(raw: string, until?: AbortSignal): Promise<Answer & { url: URL }> {
  let url = publicUrl(raw);
  const visited = new Set<string>();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (visited.has(url.href)) throw new EditRefused("That address redirects in a loop.");
    visited.add(url.href);
    const at = await destination(url);
    const result = await requestOnce(url, at, until).catch((e) => { console.warn(`[web] no answer: ${e.code ?? e.message}`); throw unloaded(); });
    if (result.status !== 200) result.drop();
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

// What a page's head says of itself: its <title>, and what it declares for link previews under each name.
function readHead(html: string): { title: string; declared: Map<string, string> } {
  let raw = "", titles = 0;
  const declared = new Map<string, string>();
  new HTMLRewriter()
    .on("title", { element() { titles++; }, text(t) { if (titles === 1) raw += t.text; } })
    .on("meta", { element(e) {
      const name = (e.getAttribute("property") ?? e.getAttribute("name"))?.toLowerCase(), content = e.getAttribute("content");
      if (name && content && !declared.has(name)) declared.set(name, decodeEntities(content).trim());
    } })
    .transform(html.split(/<\/head>/i, 1)[0]!);
  return { title: (declared.get("og:title") ?? decodeEntities(raw)).replace(/\s+/g, " ").trim(), declared };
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

/** A file from the web, named and typed, with its size in pixels when it is a picture. */
export type WebFile = { name: string; uti: string; bytes: Uint8Array; width?: number; height?: number };
/** A page, or a file as `save` left it. `unreachable` says why nothing usable is there, `note` what a card lacks, `summary` and `cover` what it shows, the picture loaded when asked for. */
export type Fetched<T> = { kind: "page"; title: string; unreachable?: string; note?: string; summary?: string; cover?: () => Promise<Cover | undefined> } | { kind: "file"; name: string; uti: string; pixels?: string; saved: T };

// What a site's interface answers, rather than a document someone keeps.
const isData = (contentType: string) => /^application\/(?:[\w.-]+\+)?(?:json|xml)\b|^text\/(?:plain|xml)\b/i.test(contentType);
/** What an address serves, in one fetch. With `photo`, a page gives the picture it declares for link previews. With `card` "any", a file is shown as a card too; with "data", only data like JSON is. A file stays in memory only until `save` is done, and `sent` when it goes on past the answer. */
export async function fetchAddress<T>(url: string, name: string | undefined, photo: boolean, save: (file: WebFile) => Promise<T>, card: "any" | "data" | false = false, sent?: (saved: T) => Promise<unknown>): Promise<Fetched<T>> {
  const page = (title: string, more: Omit<Fetched<T> & { kind: "page" }, "kind" | "title"> = {}) => ({ kind: "page" as const, title, ...more });
  const held = (file: Answer & { url: URL }, name: string | undefined, picture: boolean) => new Promise<Fetched<T>>((done, fail) => void holding(async () => {
    const got = await take(file, name, save, picture);
    done(got);
    if (got.kind === "file") await sent?.(got.saved);
  }).catch(fail));
  try {
    const got = await answer(url);
    if (!isHtml(got.contentType) && !photo && (card === "any" || (card === "data" && isData(got.contentType)))) { got.drop(); return page(""); }
    if (!isHtml(got.contentType)) return await held(got, name, false);
    const { title: read, declared } = readHead(new TextDecoder().decode(await got.read(PAGE_LIMIT, true)));
    // A title in an encoding this can't read says nothing about the page.
    const garbled = read.includes("\ufffd"), title = garbled ? "" : read;
    // A deep page naming only its site is a missing page, like a removed video. A home page may be one level down, as /en/.
    const bare = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const home = /^\/[^/]*\/?$/.test(got.url.pathname) && !got.url.search;
    if (!garbled && !home && (!bare(title) || got.url.hostname.split(".").some((label) => bare(label) === bare(title)))) return page(title, { unreachable: "The page there is empty: it names only its site." });
    const picture = declared.get("og:image") || declared.get("twitter:image"), summary = garbled ? undefined : declared.get("og:description") ?? declared.get("description");
    if (!photo) return page(title, { summary, cover: () => coverOf(picture, got.url) });
    const none = page(title, { note: "that page names no photo that loads" });
    if (!picture || !URL.canParse(picture, got.url.href)) return none;
    try {
      const file = await answer(new URL(picture, got.url).href);
      return await held(file, name || title || undefined, true);
    } catch (e) {
      if (e instanceof EditRefused) return none;
      throw e;
    }
  } catch (e) {
    // A site that turns programs away still has the page, so it becomes a card.
    if (e instanceof Answered && e.status !== 404 && e.status !== 410) return page("", { note: `that site answered ${e.status}` });
    if (e instanceof EditRefused) return page("", { unreachable: e.message });
    throw e;
  }
}

// Notes draws its own cards for these, from the address alone.
const DRAWN_BY_NOTES = /^(maps|apps)\.apple\.com$/;
// The picture for a page's card. A card without one still stands, so a slow or broken picture is left out.
async function coverOf(picture: string | undefined, page: URL): Promise<Cover | undefined> {
  if (!picture || !URL.canParse(picture, page.href) || DRAWN_BY_NOTES.test(page.hostname)) return undefined;
  const late = new AbortController(), timer = setTimeout(() => late.abort(), CARD_PICTURE_MS);
  try {
    const file = await answer(new URL(picture, page.href).href, late.signal);
    if (isHtml(file.contentType)) { file.drop(); return undefined; }
    return await holding(async () => cardPicture(await file.read(COVER_LIMIT)));
  } catch { return undefined; } finally { clearTimeout(timer); }
}

// A file the site sent, saved under its name. Only a picture will do for a page's photo.
async function take<T>(file: Answer & { url: URL }, name: string | undefined, save: (file: WebFile) => Promise<T>, picture: boolean): Promise<Fetched<T>> {
  if (picture && isHtml(file.contentType)) { file.drop(); throw new EditRefused("That picture is a page."); }
  const bytes = await file.read(FILE_LIMIT);
  if (!bytes.length) throw new EditRefused("The file there is empty.");
  const type = file.contentType.split(";")[0]!.trim().toLowerCase();
  // The name the site sends with a download counts before the address, which may be just an id.
  const fromName = [file.sentName, file.url.pathname].map((s) => /\.([a-z0-9]{1,8})$/i.exec(s)?.[1]?.toLowerCase()).find(Boolean);
  // A specific type names the file; a generic one leaves it to the name, so README.md served as plain text stays .md. An unknown type attaches as a plain binary file.
  const named = type === "text/plain" ? undefined : extOfMime(type), image = imageFormat(bytes);
  const full = fileName(file.url, name, image ?? named ?? fromName ?? extOfMime(type) ?? "bin"), uti = utiOfName(full) ?? "public.data";
  const size = isImage(uti) ? await pictureSize(bytes) : undefined;
  if (picture && !size) throw new EditRefused("That picture is damaged.");
  if (image && !size) throw new EditRefused("The image there is damaged.");
  // A tracking pixel or blank placeholder, as shops serve for a missing cover, counts as no picture.
  if (size && size.width < 16 && size.height < 16) throw new EditRefused("The image there is a blank placeholder.");
  return { kind: "file", name: full, uti, ...(size ? { pixels: `${size.width}x${size.height}` } : {}), saved: await save({ name: full, uti, bytes, ...size }) };
}
