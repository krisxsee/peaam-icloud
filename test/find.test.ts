// Finding and reading notes (use cases 7-17), asked through the tools. Apple's storage is a store in memory that saves records and files and hands them back. Run: bun test
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { useClock } from "./data";
import * as mupdf from "mupdf";
import sharp from "sharp";
import * as web from "../src/core/web";
import { handleMcp } from "../src/mcp";
import { accounts, grants } from "../src/store";
import { keepZone, startOf, timeOf, zoneOf } from "../src/core/zone";

const later = useClock();

const APPLE = "https://find.apple.test", online = globalThis.fetch;
type Stored = { recordName: string; recordType?: string; fields: Record<string, any>; seq?: number; [more: string]: any };
type Block = { type: string; text?: string; data?: string; mimeType?: string };
const b64 = (text: string) => ({ value: Buffer.from(text).toString("base64") });

/** One account's records and files. */
function cloud(shared = ["Ideas"]) {
  const name = randomUUID().slice(0, 13), zone = new Map<string, Stored>(), files: Uint8Array[] = [];
  let seq = 0;
  const hold = { files: null as Promise<void> | null };
  const put = (r: Stored) => { for (const f of Object.values(r.fields)) { if (f?.value?.receipt) f.type = "ASSETID"; if (f?.value?.zoneID) f.value = { ...f.value, zoneID: { ...f.value.zoneID, ownerRecordName: "_owner" } }; } const at = { timestamp: Date.now() }, now = { created: zone.get(r.recordName)?.created ?? at, ...r, modified: at, recordChangeTag: String(++seq), seq }; zone.set(r.recordName, now); return now; };
  const asset = (bytes: Uint8Array) => { const n = files.push(bytes) - 1; return { receipt: `r${n}`, downloadURL: `${APPLE}/${name}/file/${n}`, size: bytes.length, fileChecksum: `c${n}` }; };
  clouds.set(name, async (path, body, signal) => {
    if (path.startsWith("file/")) {
      if (hold.files) await Promise.race([hold.files, new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)))]);
      return new Response(files[Number(path.slice(5))] as Uint8Array<ArrayBuffer>);
    }
    if (path === "upload") return Response.json({ singleFile: asset(new Uint8Array(await new Response(body).arrayBuffer())) });
    const sent = JSON.parse(String(body)), op = /private\/([^?]+)/.exec(path)![1];
    if (op === "records/lookup") return Response.json({ records: sent.records.map(({ recordName }: Stored) => zone.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) });
    if (op === "records/modify") return Response.json({ records: sent.operations.map(({ record }: { record: Stored }) => put({ ...record, fields: { ...zone.get(record.recordName)?.fields, ...record.fields } })) });
    if (op === "assets/upload") return Response.json({ tokens: [{ url: `${APPLE}/${name}/upload` }] });
    if (op === "assets/rereference") return Response.json({ assets: sent.assets.map((a: { recordName: string; fieldName: string }) => ({ ...zone.get(a.recordName)!.fields[a.fieldName].value })) });
    return Response.json({ zones: [{ records: [...zone.values()].filter((r) => r.seq! > Number(sent.zones[0].syncToken ?? 0)), syncToken: String(seq), moreComing: false }] });
  });
  const folder = (id: string) => put({ recordName: id, recordType: "Folder", fields: { TitleEncrypted: b64(id) } });
  for (const id of new Set(["Ideas", ...shared])) folder(id);
  const id = accounts.upsert({ apple_id: `${name}@example.test`, dsid: name, vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/${name}`, trustToken: null, sessionToken: null } }).account.id;
  grants.replace(id, shared.map((folder_id) => ({ folder_id, include_children: true })));
  const ask = async (tool: string, args: object) => {
    const res = await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }) }), id);
    const { result } = (await res.json()) as { result: { isError?: boolean; content: Block[] } };
    return { failed: !!result.isError, blocks: result.content, text: result.content.map((c) => c.text ?? "").join("") };
  };
  const call = async (tool: string, args: object) => { const got = await ask(tool, args); expect([tool, got.failed, got.failed ? got.text : ""]).toEqual([tool, false, ""]); return got; };
  const make = async (markdown: string, into = "Ideas") => ids((await call("create", { folder: into, markdown })).text)[0]!;
  return { id, zone, put, asset, folder, ask, call, make, hold };
}
const clouds = new Map<string, (path: string, body: any, signal?: AbortSignal | null) => Promise<Response>>();
beforeAll(() => {
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    const [, name, path] = new RegExp(`^${APPLE}/([^/]+)/(.*)$`).exec(String(url)) ?? [];
    return name ? clouds.get(name)!(path!, init?.body, init?.signal) : online(url, init);
  }, { preconnect: online.preconnect });
});
afterAll(() => { globalThis.fetch = online; });

const ids = (reply: string) => [...new Set([...reply.matchAll(/note:([0-9A-F-]{36})/g)].map((m) => m[1]!))];
const cursorOf = (reply: string) => /cursor[^\n]*?["'`]([^"'`\s]+)["'`]/i.exec(reply)?.[1];
/** Every page of a reply, following the cursor it names. */
async function pages(user: ReturnType<typeof cloud>, tool: string, args: object) {
  const got: string[] = [];
  for (let cursor: string | undefined, i = 0; i < 40; i++) {
    const reply = (await user.call(tool, { ...args, ...(cursor && { cursor }) })).text;
    got.push(reply);
    cursor = cursorOf(reply);
    if (!cursor) return got;
  }
  throw new Error("The pages never end.");
}

/** The web: each file at its address. */
type File = { name: string; uti: string; bytes: Uint8Array };
const served = (at: Record<string, File>) => spyOn(web, "fetchAddress").mockImplementation(async (url, name, _photo, save) => {
  const it = at[url];
  if (!it) return { kind: "page", title: "", unreachable: "404 Not Found" };
  return { kind: "file", name: name ?? it.name, uti: it.uti, saved: await save({ name: name ?? it.name, uti: it.uti, bytes: it.bytes }) };
});
/** A note with these files attached, each from its own address. */
async function noteWith(user: ReturnType<typeof cloud>, title: string, list: File[]) {
  const at = Object.fromEntries(list.map((f) => [`https://peaam.com/${randomUUID()}/${f.name}`, f])), site = served(at);
  try { return await user.make(`# ${title}\n${Object.entries(at).map(([url, f]) => `![${f.name}](${url})`).join("\n")}`); }
  finally { site.mockRestore(); }
}
const bytes = (text: string) => new TextEncoder().encode(text);
const pdf = (content: string[]) => {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  for (const page of content) doc.insertPage(-1, doc.addPage([0, 0, 600, 800], 0, doc.addObject({ Font: { F: font } }), page));
  return doc.saveToBuffer("").asUint8Array().slice();
};
const words = (page: string, lines = 10) => `BT /F 9 Tf 9 780 Td ${Array.from({ length: lines }, () => `(${page}) Tj 0 -12 Td`).join(" ")} ET`;
/** A zip of stored entries, which is what Word, Excel, slides and EPUB files are. */
function zip(entries: Record<string, string>) {
  const local: Buffer[] = [], central: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text), path = Buffer.from(name), head = Buffer.alloc(30), dir = Buffer.alloc(46), crc = Bun.hash.crc32(data);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(data.length, 22); head.writeUInt16LE(path.length, 26);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(data.length, 24); dir.writeUInt16LE(path.length, 28); dir.writeUInt32LE(at, 42);
    local.push(head, path, data); central.push(dir, path); at += 30 + path.length + data.length;
  }
  const dirs = Buffer.concat(central), end = Buffer.alloc(22), count = Object.keys(entries).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10); end.writeUInt32LE(dirs.length, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...local, dirs, end]));
}
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", TYPE = "application/vnd.openxmlformats-officedocument";
const rels = (list: [string, string][]) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([type, to], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${type}" Target="${to}"/>`).join("")}</Relationships>`;
const types = (list: [string, string][]) => `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${list.map(([part, type]) => `<Override PartName="${part}" ContentType="${TYPE}.${type}+xml"/>`).join("")}</Types>`;
// A full page of words: a page of few words comes as a picture.
const LONG = "with every clause read aloud to the whole family at the kitchen table. ".repeat(20);
const MONTHS = Array.from({ length: 30 }, (_, i) => `Water and light for the month ${i}`);
const OFFICE: File[] = [
  { name: "Letter.docx", uti: "org.openxmlformats.wordprocessingml.document", bytes: zip({
    "[Content_Types].xml": types([["/word/document.xml", "wordprocessingml.document.main"]]), "_rels/.rels": rels([["officeDocument", "word/document.xml"]]),
    "word/document.xml": `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Marzipan lease until spring, ${LONG}</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": rels([]) }) },
  { name: "Costs.xlsx", uti: "org.openxmlformats.spreadsheetml.sheet", bytes: zip({
    "[Content_Types].xml": types([["/xl/workbook.xml", "spreadsheetml.sheet.main"], ["/xl/worksheets/sheet1.xml", "spreadsheetml.worksheet"], ["/xl/sharedStrings.xml", "spreadsheetml.sharedStrings"]]), "_rels/.rels": rels([["officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="Costs" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": rels([["worksheet", "worksheets/sheet1.xml"], ["sharedStrings", "sharedStrings.xml"]]),
    "xl/sharedStrings.xml": `${XML}<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${["Kumquat rent", ...MONTHS].map((t) => `<si><t>${t}</t></si>`).join("")}</sst>`,
    "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>735</v></c></row>${MONTHS.map((_, i) => `<row r="${i + 2}"><c r="A${i + 2}" t="s"><v>${i + 1}</v></c><c r="B${i + 2}"><v>${i}</v></c></row>`).join("")}</sheetData></worksheet>` }) },
  { name: "Talk.pptx", uti: "org.openxmlformats.presentationml.presentation", bytes: zip({
    "[Content_Types].xml": types([["/ppt/presentation.xml", "presentationml.presentation.main"], ["/ppt/slides/slide1.xml", "presentationml.slide"]]), "_rels/.rels": rels([["officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": `${XML}<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="${REL}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels([["slide", "slides/slide1.xml"]]),
    "ppt/slides/slide1.xml": `${XML}<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Persimmon roadmap, ${LONG}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>` }) },
  { name: "Book.epub", uti: "org.idpf.epub-container", bytes: zip({
    mimetype: "application/epub+zip",
    "META-INF/container.xml": `${XML}<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    "book.opf": `${XML}<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">1</dc:identifier><dc:title>Book</dc:title></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
    "c.xhtml": `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head><body><p>Tamarind chapter one, ${LONG}</p></body></html>` }) },
];
const images = (blocks: Block[]) => blocks.filter((b) => b.type === "image");
const size = async (b: Block) => await sharp(Buffer.from(b.data!, "base64")).metadata();
// A 64 by 64 photo as an iPhone camera stores one.
const HEIC = Buffer.from("AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABwm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZlAgAAAQACAABFeGlmAAAAABppcmVmAAAAAAAAAA5jZHNjAAIAAQABAAAA5WlwcnAAAADEaXBjbwAAABNjb2xybmNseAACAAIABoAAAAAMY2xsaQDLAEAAAAAUaXNwZQAAAAAAAABAAAAAQAAAAAlpcm90AAAAABBwaXhpAAAAAAMICAgAAABwaHZjQwEDcAAAALAAAAAAAB7wAPz9+PgAAAsDoAABABdAAQwB//8DcAAAAwCwAAADAAADAB5wJKEAAQAiQgEBA3AAAAMAsAAAAwAAAwAeoBQgQcGPiHuRZVNwICBgCKIAAQAJRAHAYXLIRFNkAAAAGWlwbWEAAAAAAAAAAQABBoECA4QFhgAAACxpbG9jAAAAAEQAAAIAAQAAAAEAAAJCAAAALQACAAAAAQAAAfYAAABMAAAAAW1kYXQAAAAAAAAAiQAAAAZFeGlmAABNTQAqAAAACAADARoABQAAAAEAAAAyARsABQAAAAEAAAA6ASgAAwAAAAEAAgAAAAAAAAAAABkAAAABAAAAGQAAAAEAAAApKAGvou5GxX/yy/4x//YJ+M9xE//7v8j/8X/v/wHk/p/9Pm4HCZjiqPw=", "base64");

describe("search", () => {
  test("a note told by its content, with a typo, in Ukrainian, among ten that share its common words, comes first (7.6)", async () => {
    const user = cloud(), common = "Квиток на поїзд, сніданок у готелі, план на вихідні, список речей.";
    const want = await user.make(`# Осінь\n${common} Майстерня гончара біля мосту.`);
    for (let i = 0; i < 10; i++) await user.make(`# Поїздка ${i}\n${common}`);
    const got = (await user.call("search", { query: "майстреня гончара квиток на поїзд сніданок план" })).text;
    expect(ids(got)[0]).toBe(want);
  });

  test("a note renamed and moved a minute after it was made is found under its new name and place (7.8)", async () => {
    const user = cloud(), id = await user.make("# Draft\nSourdough starter schedule");
    await user.call("search", { query: "sourdough" });
    await user.call("move", { reference: `note:${id}`, name: "Bread plan", folder: "Ideas/Kitchen" });
    for (const query of ["sourdough", "bread plan"]) {
      const got = (await user.call("search", { query })).text;
      expect([query, ids(got), got.includes("Bread plan"), got.includes("Kitchen"), /\bDraft\b/.test(got)]).toEqual([query, [id], true, true, false]);
    }
    expect((await user.call("search", { folder: "Ideas/Kitchen" })).text).toContain("Bread plan");
  });

  test("two folders with one name: the AI gets both full paths, and each path gives its own notes (8.1)", async () => {
    const user = cloud(), work = await user.make("# Offsite\nAgenda", "Ideas/Work/Trips"), home = await user.make("# Lake\nTent", "Ideas/Home/Trips");
    const bare = (await user.ask("search", { folder: "Trips" })).text;
    for (const path of ["Work/Trips", "Home/Trips"]) expect(bare).toContain(path);
    for (const [folder, own] of [["Ideas/Work/Trips", work], ["Ideas/Home/Trips", home]] as const) expect([folder, ids((await user.call("search", { folder })).text)]).toEqual([folder, [own]]);
  });

  test("a search with nothing passed lists folders, the tags in use and the newest notes (8.5)", async () => {
    const user = cloud();
    const old = await user.make("# Old list\n#retired", "Ideas/Garden"), id = await user.make("# Seeds\n#spring", "Ideas/Garden");
    await user.call("edit", { reference: `note:${old}`, edits: [{ old: "#retired", new: "done" }] });
    const got = (await user.call("search", {})).text;
    for (const said of ["Ideas/Garden", "Seeds", `note:${id}`, "Old list"]) expect(got).toContain(said);
    const tags = got.split("\n").filter((l) => /^tags\b/i.test(l)).join("\n");
    expect([tags.includes("#spring"), got.includes("#retired")]).toEqual([true, false]);
    // Edited last, so it is the newer of the two.
    await new Promise((done) => setTimeout(done, 5));
    await user.call("edit", { reference: `note:${old}`, edits: [{ new: "again" }] });
    expect(ids((await user.call("search", {})).text)[0]).toBe(old);
  });

  test("a word only in a table cell, or only in a file's name, finds the note, and the file is named (7.10)", async () => {
    const user = cloud(), table = await user.make("# Fares\n| City | Price |\n| - | - |\n| Nara | bergamot |");
    const file = await noteWith(user, "Papers", [{ name: "Quittance-zephyr.txt", uti: "public.plain-text", bytes: bytes("paid") }]);
    expect(ids((await user.call("search", { query: "bergamot" })).text)).toEqual([table]);
    const got = (await user.call("search", { query: "zephyr" })).text;
    expect([ids(got), got.includes("Quittance-zephyr.txt")]).toEqual([[file], true]);
  });

  test("a PDF is found by the words inside it as soon as it is added, and so is its copy (9.1)", async () => {
    const user = cloud(), id = await noteWith(user, "Flat", [{ name: "lease.pdf", uti: "com.adobe.pdf", bytes: pdf([words("cover page"), words("quillwort deposit")]) }]);
    const found = (await user.call("search", { query: "quillwort" })).text;
    expect([ids(found), found.includes("lease.pdf")]).toEqual([[id], true]);
    // Apple's records hold nothing a device didn't write: the words stay in Peaam.
    for (const r of user.zone.values()) if (r.recordType === "Attachment") expect(Object.keys(r.fields).filter((k) => /Summary(Encrypted)?$/.test(k))).toEqual([]);
    const file = /attachment:([\w-]+)/.exec((await user.call("read", { reference: `note:${id}` })).text)![1]!;
    const copy = await user.make(`# Copy\n![lease.pdf](attachment:${file})`);
    expect(ids((await user.call("search", { query: "quillwort" })).text).sort()).toEqual([id, copy].sort());
  });

  test("a folder of 110 notes and a search with over one page of matches come page by page, every note once (7.11, 15.2)", async () => {
    const user = cloud(), notes = Array.from({ length: 110 }, (_, i) => `# Receipt ${i}\nquince jam ${i}`);
    const made = ids((await user.call("create", { folder: "Ideas/Receipts", notes })).text).sort();
    expect(made).toHaveLength(110);
    const listed = ids;
    const found = await pages(user, "search", { query: "quince" });
    expect(found.length).toBeGreaterThan(1);
    expect(found.flatMap(listed).sort()).toEqual(made);
    // A listed note and one not listed yet change between two pages of the folder, and none is skipped or listed twice.
    const first = (await user.call("read", { reference: "folder:" + [...user.zone.values()].find((r) => r.recordType === "Folder" && Buffer.from(r.fields.TitleEncrypted.value, "base64").toString() === "Receipts")!.recordName })).text;
    const cursor = cursorOf(first)!;
    expect(cursor).toBeDefined();
    await user.call("edit", { reference: `note:${listed(first)[0]}`, edits: [{ new: "changed" }] });
    await user.call("edit", { reference: `note:${made.find((id) => !listed(first).includes(id))}`, edits: [{ new: "changed" }] });
    const rest = (await user.call("read", { reference: "Ideas/Receipts", cursor })).text;
    expect([cursorOf(rest), [...listed(first), ...listed(rest)].sort()]).toEqual([undefined, made]);
    // The same holds for a search, with words and without.
    for (const args of [{ query: "quince" }, { folder: "Ideas/Receipts" }]) {
      const got = [(await user.call("search", args)).text];
      for (let cursor = cursorOf(got[0]!); cursor; cursor = cursorOf(got.at(-1)!)) {
        const seen = got.flatMap(listed);
        for (const id of [seen[0]!, made.find((m) => !seen.includes(m))!]) await user.call("edit", { reference: `note:${id}`, edits: [{ new: "quince again" }] });
        got.push((await user.call("search", { ...args, cursor })).text);
      }
      expect([args, got.flatMap((reply) => [...reply.matchAll(/\(note:([0-9A-F-]{36})/g)].map((m) => m[1]!)).sort()]).toEqual([args, made]);
    }
  }, 30_000);

  test("a folder lists its notes last edited first (15.6)", async () => {
    const user = cloud(), make = async (md: string) => ids((await user.call("create", { folder: "Ideas/Yard", markdown: md })).text)[0]!;
    const tide = await make("# Tide clock\nhigh tide"), bike = await make("# Bike route\nalong the canal");
    await user.call("edit", { reference: `note:${tide}`, edits: [{ new: "low tide" }] });
    expect(ids((await user.call("read", { reference: "Ideas/Yard" })).text)).toEqual([tide, bike]);
  });

  test("a day is the user's own, by the time zone Peaam knows, the offset the AI sends, or UTC said plainly (8.3)", async () => {
    const user = cloud(), day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), before = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
    // Changed at 2 in the morning in Tokyo, which is still the day before in UTC.
    const night = await user.make("# Night\nwalnut"), r = user.zone.get(night)!;
    user.put({ ...r, fields: { ...r.fields, ModificationDate: { value: Date.parse(`${day}T02:00:00+09:00`) } } });
    later(1100);
    const on = async (args: object) => { const { text } = await user.call("search", args); return [ids(text).includes(night), text] as const; };
    const [unknown, plain] = await on({ after: day });
    expect([unknown, plain.includes("days are in UTC")]).toEqual([false, true]);
    expect((await on({ after: `${day}+09:00` }))[0]).toBe(true);
    // ChatGPT gives the zone with a call, in a hint that may be missing or odd.
    for (const zone of [undefined, 9, "Mars/Base", "Asia/Tokyo"]) keepZone(user.id, zone);
    const [known, own] = await on({ after: day });
    expect([known, own.includes("Asia/Tokyo"), own.includes(`${day} 02:00 +09:00`)]).toEqual([true, true, true]);
    expect((await on({ after: before, before: day }))[0]).toBe(false);
    expect((await on({ after: `${day}Z` }))[0]).toBe(false);
  });
  test("days begin at the user's midnight across a clock change, and times show its offset (8.3)", () => {
    for (const [day, zone, at] of [["2026-03-29", "Europe/Kyiv", "2026-03-28T22:00:00Z"], ["2026-03-30", "Europe/Kyiv", "2026-03-29T21:00:00Z"], ["2026-10-26", "Europe/Kyiv", "2026-10-25T22:00:00Z"], ["2026-11-01", "America/New_York", "2026-11-01T04:00:00Z"], ["2026-07-01", "Asia/Kolkata", "2026-06-30T18:30:00Z"], ["2026-07-01", null, "2026-07-01T00:00:00Z"]] as const) expect([day, zone, startOf(day, zone)]).toEqual([day, zone, Date.parse(at)]);
    expect(startOf("2026-13-45", "Asia/Tokyo")).toBeNaN();
    expect([timeOf(Date.parse("2026-07-01T20:05:00Z"), "Asia/Kolkata"), timeOf(Date.parse("2026-07-01T20:05:00Z"), "UTC"), timeOf(Date.parse("2026-07-01T20:05:00Z"), null)]).toEqual(["2026-07-02 01:35 +05:30", "2026-07-01 20:05 +00:00", "2026-07-01 20:05 UTC"]);
  });
  test("ChatGPT's location hint sets the time zone (8.3)", async () => {
    const user = cloud();
    await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: {}, _meta: { "openai/userLocation": { city: "Osaka", timezone: "Asia/Tokyo" } } } }) }), user.id);
    expect(zoneOf(user.id)).toBe("Asia/Tokyo");
  });

  test("what was deleted, or moved to a private folder on a device, is left out of today's notes (11.2)", async () => {
    const user = cloud(), kept = await user.make("# Kept\nwalnut"), deleted = await user.make("# Deleted\nwalnut"), moved = await user.make("# Moved\nwalnut");
    const today = { after: new Date().toISOString().slice(0, 10) + "+00:00" };
    expect(ids((await user.call("search", today)).text).sort()).toEqual([kept, deleted, moved].sort());
    await user.call("delete", { reference: `note:${deleted}` });
    user.folder("Private");
    const r = user.zone.get(moved)!, into = { value: { recordName: "Private" } };
    user.put({ ...r, fields: { ...r.fields, Folder: into, Folders: { value: [into.value] } } });
    later(1100);
    for (const args of [today, { query: "walnut" }, {}]) expect([args, ids((await user.call("search", args)).text)]).toEqual([args, [kept]]);
  }, 15_000);

  test("past 50 MB of text, the oldest note is found by its title and still opens whole (7.9)", async () => {
    const source = cloud(), old = await source.make("# Heirloom ledger\nfirst line\nsecond line holds cardamom");
    const big = await source.make(`# Filler\n${"river lantern garden ticket market bridge\n".repeat(12_000)}`);
    const user = cloud(), filler = source.zone.get(big)!, first = source.zone.get(old)!;
    const dated = (r: Stored, recordName: string, at: number) => user.put({ ...r, recordName, fields: { ...r.fields, ModificationDate: { value: at }, CreationDate: { value: at } } });
    dated(first, old, Date.parse("2020-01-01"));
    // Each copy is about half a megabyte, so together they pass 50 MB.
    for (let i = 0; i < 106; i++) dated(filler, randomUUID().toUpperCase(), Date.parse("2025-01-01") + i * 60_000);
    let got = "";
    for (let i = 0; i < 30 && !got.includes(old); i++) got = (await user.call("search", { query: "heirloom ledger" })).text;
    expect(ids(got)).toContain(old);
    // Its title and first line still find it; the rest of its words are past the cap.
    expect(ids((await user.call("search", { query: "first line" })).text)).toContain(old);
    expect(ids((await user.call("search", { query: "cardamom" })).text)).not.toContain(old);
    const read = (await user.call("read", { reference: `note:${old}` })).text;
    for (const said of ["# Heirloom ledger", "first line", "second line holds cardamom"]) expect(read).toContain(said);
  }, 60_000);

  test("each file type in turn gives only the notes holding that kind (8.4)", async () => {
    const user = cloud(), one = (name: string, uti: string, data = bytes("x")) => noteWith(user, `With ${name}`, [{ name, uti, bytes: data }]);
    const want: Record<string, string> = {
      image: await one("a.png", "public.png", new Uint8Array(await sharp({ create: { width: 40, height: 40, channels: 3, background: "#c33" } }).png().toBuffer())),
      pdf: await one("b.pdf", "com.adobe.pdf", pdf([words("ticket")])),
      audio: await one("c.mp3", "public.mp3"),
      video: await one("d.mp4", "public.mpeg-4"),
      file: await one("e.zip", "public.zip-archive"),
      drawing: await user.make('# Sketch\n<svg guide="kohaku" viewBox="0 0 768 100"><circle cx="50" cy="50" r="30" stroke="#222" fill="none"/></svg>'),
    };
    await user.make("# Plain\nwords only, with a [link](https://peaam.com)");
    for (const [type, id] of Object.entries(want)) expect([type, ids((await user.call("search", { type })).text)]).toEqual([type, [id]]);
  });
});

const FILE = join(import.meta.dir, "../data/device-note.json");
test.skipIf(!existsSync(FILE))("each file type finds a note made on a device that holds it, scans and recordings too (8.4)", async () => {
  const saved = JSON.parse(readFileSync(FILE, "utf8")), folder = saved.record.fields.Folder.value.recordName as string, user = cloud([folder]);
  for (const [, r] of saved.related) if (r) user.put(r);
  user.put(saved.record);
  const bare = await user.make("# Plain\nwords only", `folder:${folder}`), note = saved.record.recordName as string;
  for (const type of ["image", "drawing", "scan", "pdf", "audio", "video", "link", "file"]) {
    const got = (await user.call("search", { type })).text;
    expect([type, got.includes(note), got.includes(bare)]).toEqual([type, true, false]);
  }
});

describe("read", () => {
  test("a very long note reads in parts, each naming the next, with nothing skipped (14.1)", async () => {
    const user = cloud(), want = `# Chronicle\n${Array.from({ length: 2500 }, (_, i) => `Entry ${i} of the long walk along the river`).join("\n")}`, id = await user.make(want);
    const parts = await pages(user, "read", { reference: `note:${id}` });
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) expect(part.length).toBeLessThan(45_000);
    expect(parts.join("\n").split("\n").filter((l) => /^Entry \d+ /.test(l))).toEqual(want.split("\n").slice(1));
  });

  test("a section with a heading that isn't there: the reply names it (15.3)", async () => {
    const user = cloud(), id = await user.make("# Trip\n## Food\nRamen\n## Hotel\nCheck in");
    const got = (await user.ask("read", { reference: `note:${id}`, section: "Flights" })).text;
    expect(got).toContain("Flights");
    expect(got).toMatch(/no (heading|section)|not found|isn't|is not|doesn't|does not|none/i);
    const both = (await user.call("read", { reference: `note:${id}`, section: ["Food", "Flights"] })).text;
    for (const said of ["Ramen", "Flights"]) expect(both).toContain(said);
    expect(both).not.toContain("Check in");
  });

  test("several large notes in one read: those that don't fit are named to read next, and come whole (15.4)", async () => {
    const user = cloud(), notes: { id: string; last: string }[] = [];
    for (let n = 0; n < 4; n++) {
      const last = `End of book ${n}`;
      notes.push({ last, id: await user.make(`# Book ${n}\n${Array.from({ length: 400 }, (_, i) => `Page ${i} of book ${n} about lanterns`).join("\n")}\n${last}`) });
    }
    let ask = notes.map((n) => `note:${n.id}`), seen = "";
    for (let turn = 0; ask.length; turn++) {
      expect(turn).toBeLessThan(4);
      const got = (await user.call("read", { references: ask })).text;
      const left = ask.filter((reference) => !got.includes(notes.find((n) => `note:${n.id}` === reference)!.last));
      // What did not come is named, and no note comes cut off.
      for (const reference of left) expect([reference, got.includes(reference), got.includes(`Page 0 of book ${notes.findIndex((n) => `note:${n.id}` === reference)} `)]).toEqual([reference, true, false]);
      if (!turn) expect(left.length).toBeGreaterThan(0);
      expect(left.length).toBeLessThan(ask.length);
      seen += got;
      ask = left;
    }
    for (const { last } of notes) expect(seen).toContain(last);
  });

  test("a broken file is named, and the note still opens (16.2)", async () => {
    const user = cloud(), id = await noteWith(user, "Ferry\nBoard at nine", [{ name: "tickets.pdf", uti: "com.adobe.pdf", bytes: crypto.getRandomValues(new Uint8Array(3000)) }]);
    const got = await user.call("read", { reference: `note:${id}` });
    expect(got.text).toContain("Board at nine");
    expect(got.text).toMatch(/tickets\.pdf[^]*(could not|couldn't|can't|cannot|did not|didn't)/i);
    expect(images(got.blocks)).toHaveLength(0);
  });

  test("a drawing in a note, and a PDF page of drawings, come as pictures (16.3)", async () => {
    const user = cloud(), drawn = await user.make('# Sketch\n<svg guide="kohaku" viewBox="0 0 768 200"><rect x="40" y="40" width="200" height="100" fill="#d22" stroke="#222"/></svg>');
    const sketch = images((await user.call("read", { reference: `note:${drawn}` })).blocks);
    expect(sketch).toHaveLength(1);
    const { data, info } = await sharp(Buffer.from(sketch[0]!.data!, "base64")).flatten({ background: "#fff" }).raw().toBuffer({ resolveWithObject: true });
    let red = 0;
    for (let i = 0; i < data.length; i += info.channels) if (data[i]! > 150 && data[i + 1]! < 120 && data[i + 2]! < 120) red++;
    expect(red).toBeGreaterThan(500);
    const lines = Array.from({ length: 30 }, (_, i) => `40 ${40 + i * 24} m 560 ${740 - i * 20} l S`).join(" ");
    const plan = await noteWith(user, "Plan", [{ name: "plan.pdf", uti: "com.adobe.pdf", bytes: pdf([lines]) }]);
    expect(images((await user.call("read", { reference: `note:${plan}` })).blocks)).toHaveLength(1);
  });

  test("Word, Excel, slides and EPUB files are read as text (16.4)", async () => {
    const user = cloud(), id = await noteWith(user, "Papers", OFFICE);
    const got = (await user.call("read", { reference: `note:${id}` })).text;
    for (const said of ["Marzipan lease until spring", "Kumquat rent", "735", "Persimmon roadmap", "Tamarind chapter one"]) expect(got).toContain(said);
  });

  // Excel files may keep a cell's words in the cell itself, as some apps that export them do.
  test("an Excel file that keeps its words inside its cells reads them too (16.4)", async () => {
    const sheet = zip({
      "[Content_Types].xml": types([["/xl/workbook.xml", "spreadsheetml.sheet.main"], ["/xl/worksheets/sheet1.xml", "spreadsheetml.worksheet"]]), "_rels/.rels": rels([["officeDocument", "xl/workbook.xml"]]),
      "xl/workbook.xml": `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="Costs" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": rels([["worksheet", "worksheets/sheet1.xml"]]),
      "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${MONTHS.map((t, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>${t}</t></is></c><c r="B${i + 1}"><v>${i}</v></c></row>`).join("")}</sheetData></worksheet>`,
    });
    const user = cloud(), id = await noteWith(user, "Export", [{ name: "Export.xlsx", uti: "org.openxmlformats.spreadsheetml.sheet", bytes: sheet }]);
    expect((await user.call("read", { reference: `note:${id}` })).text).toContain("Water and light for the month 7");
  });

  test("a PDF of hundreds of pages names the page to read on from, and reads on from the page asked (16.5)", async () => {
    const user = cloud(), id = await noteWith(user, "Manual", [{ name: "manual.pdf", uti: "com.adobe.pdf", bytes: pdf(Array.from({ length: 300 }, (_, i) => words(`Chapter mark${i + 1}end of the pump manual`))) }]);
    const first = (await user.call("read", { reference: `note:${id}` })).text, file = /attachment:([A-Za-z0-9-]+)/.exec(first)![1]!;
    expect(first).toContain("mark1end");
    expect(first).not.toContain("mark300end");
    const next = Number(cursorOf(first) ?? /(?:page|cursor)\D{0,12}?(\d+)/i.exec(first.slice(first.lastIndexOf("end of the pump manual")))?.[1]);
    expect(next).toBeGreaterThan(1);
    const on = (await user.call("read", { reference: `note:${id}`, attachments: [file], cursor: String(next) })).text;
    // It starts at that page: none lost between the parts.
    for (const [page, there] of [[next - 1, false], [next, true]] as const) expect([page, on.includes(`mark${page}end`)]).toEqual([page, there]);
    const asked = (await user.call("read", { reference: `note:${id}`, attachments: [file], cursor: "180" })).text;
    for (const [page, there] of [[179, false], [180, true]] as const) expect([page, asked.includes(`mark${page}end`)]).toEqual([page, there]);
  }, 30_000);

  test("ten files in one note all come, none silently dropped (16.6)", async () => {
    const png = new Uint8Array(await sharp({ create: { width: 60, height: 40, channels: 3, background: "#36c" } }).png().toBuffer());
    const list: File[] = [
      ...OFFICE,
      { name: "notes.txt", uti: "public.plain-text", bytes: bytes("Guava packing list") },
      { name: "one.pdf", uti: "com.adobe.pdf", bytes: pdf([words("Lychee boarding pass for seat four")]) },
      { name: "two.pdf", uti: "com.adobe.pdf", bytes: pdf([words("Papaya insurance for the whole trip")]) },
      { name: "photo.png", uti: "public.png", bytes: png },
      { name: "memo.mp3", uti: "public.mp3", bytes: bytes("ID3") },
      { name: "clip.mp4", uti: "public.mpeg-4", bytes: bytes("ftyp") },
    ];
    const user = cloud(), id = await noteWith(user, "Ten", list), got = await user.call("read", { reference: `note:${id}` });
    for (const { name } of list) expect([name, got.text.includes(name)]).toEqual([name, true]);
    for (const said of ["Marzipan", "Kumquat", "Persimmon", "Tamarind", "Guava packing list", "Lychee boarding pass", "Papaya insurance"]) expect(got.text).toContain(said);
    expect(images(got.blocks)).toHaveLength(1);
  });

  test("video and audio come as name and details, with nothing of their content (16.7)", async () => {
    const user = cloud(), id = await noteWith(user, "Recordings", [
      { name: "memo.mp3", uti: "public.mp3", bytes: bytes("SECRETAUDIO".repeat(100)) },
      { name: "clip.mp4", uti: "public.mpeg-4", bytes: bytes("SECRETVIDEO".repeat(100)) },
    ]);
    const got = await user.call("read", { reference: `note:${id}` });
    // The details of each: its name, and that it opens only in Apple Notes (mcp.md).
    for (const name of ["memo.mp3", "clip.mp4"]) {
      expect(got.text).toMatch(new RegExp(`!\\[${name.replace(".", "\\.")}\\]\\(attachment:[0-9A-F-]{36}`));
      expect(got.text).toMatch(new RegExp(`${name.replace(".", "\\.")} [^\\n]*only in Apple Notes`));
    }
    expect(got.text).not.toMatch(/SECRET/);
    expect(got.blocks.filter((b) => b.type !== "text")).toHaveLength(0);
  });

  test("files too slow to arrive are named within a minute, and the note still comes (16.8)", async () => {
    const user = cloud(), list = Array.from({ length: 6 }, (_, i) => ({ name: `scan${i}.pdf`, uti: "com.adobe.pdf", bytes: pdf([words(`Slowpage ${i}`)]) }));
    const id = await noteWith(user, "Archive\nBox three", list);
    const never = Promise.withResolvers<void>(), sleep = Bun.sleep, timer = globalThis.setTimeout, timeout = AbortSignal.timeout;
    user.hold.files = never.promise;
    // Every wait of a second or more runs a hundred times as fast: a minute takes 600 ms.
    const fast = (ms: number) => (ms >= 1000 ? ms / 100 : ms);
    globalThis.setTimeout = ((fn: () => void, ms = 0, ...args: []) => timer(fn, fast(ms), ...args)) as typeof setTimeout;
    Bun.sleep = ((ms: number) => sleep(fast(ms))) as typeof Bun.sleep;
    AbortSignal.timeout = (ms) => timeout.call(AbortSignal, fast(ms));
    try {
      const got = await Promise.race([user.call("read", { reference: `note:${id}` }), new Promise<null>((done) => timer(() => done(null), 700))]);
      expect(got).not.toBeNull();
      expect(got!.text).toContain("Box three");
      for (const { name } of list) expect(got!.text).toMatch(new RegExp(`${name.replace(".", "\\.")}[^\\n]*(did not|later|not (yet )?(loaded|arrived)|still|again|could not|couldn't)`, "i"));
    } finally {
      never.resolve();
      Object.assign(globalThis, { setTimeout: timer });
      Bun.sleep = sleep;
      AbortSignal.timeout = timeout;
    }
  });

  test("a HEIC photo comes as a picture the AI can open, and the note keeps the original (16.9)", async () => {
    const user = cloud(), id = await noteWith(user, "Camera", [{ name: "IMG_1.heic", uti: "public.heic", bytes: new Uint8Array(HEIC) }]);
    const got = await user.call("read", { reference: `note:${id}` }), [picture] = images(got.blocks);
    expect(images(got.blocks)).toHaveLength(1);
    expect(["image/jpeg", "image/png", "image/webp", "image/gif"]).toContain(picture!.mimeType!);
    const meta = await size(picture!);
    expect([meta.width, meta.height, ["jpeg", "png", "webp", "gif"].includes(meta.format!)]).toEqual([64, 64, true]);
    const original = [...user.zone.values()].flatMap((r) => (r.recordType === "Media" ? Object.values(r.fields) : [])).find((f) => f?.value?.downloadURL)!;
    const stored = await (await fetch(original.value.downloadURL)).arrayBuffer();
    expect(Buffer.from(stored).equals(HEIC)).toBe(true);
    expect(got.text).toContain("IMG_1.heic");
  });

  test("a very tall screenshot comes in slices that keep its width, down to the bottom (16.10)", async () => {
    const width = 1170, height = 12_000, red = await sharp({ create: { width, height: 100, channels: 3, background: "#f00" } }).png().toBuffer();
    const tall = await sharp({ create: { width, height, channels: 3, background: "#fff" } }).composite([{ input: red, top: height - 100, left: 0 }]).png().toBuffer();
    const user = cloud(), id = await noteWith(user, "Thread", [{ name: "shot.png", uti: "public.png", bytes: new Uint8Array(tall) }]);
    const slices = images((await user.call("read", { reference: `note:${id}` })).blocks);
    let shown = 0;
    for (const slice of slices) {
      const meta = await size(slice);
      expect(meta.width).toBe(width);
      expect(Math.max(meta.width!, meta.height!)).toBeLessThanOrEqual(2576);
      expect(meta.width! * meta.height!).toBeLessThanOrEqual(3_750_000);
      shown += meta.height!;
    }
    // Slices overlap, so together they hold at least the whole height.
    expect(shown).toBeGreaterThanOrEqual(height);
    const last = await sharp(Buffer.from(slices.at(-1)!.data!, "base64")).raw().toBuffer({ resolveWithObject: true }), at = last.data.length - last.info.channels * width * 50;
    expect([last.data[at]! > 200, last.data[at + 1]! < 80]).toEqual([true, true]);
  });
});
