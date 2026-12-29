// Files, web pages and drawings through the tools. Pages are served inside the test and Apple's records are a store in memory that saves and returns them. Run: bun test test/files.test.ts
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import https from "node:https";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import sharp from "sharp";
import { readPaper } from "../src/apple/codec/paperBundle";
import { drain } from "../src/later";
import { handleMcp } from "../src/mcp";
import { accounts, grants, kept } from "../src/store";

const APPLE = "https://files.apple.test", online = globalThis.fetch;
type Stored = { recordName: string; recordType: string; fields: Record<string, any>; [more: string]: any };
const stores = new Map<string, (path: string, body: any, signal?: AbortSignal | null) => Promise<Response>>();

/** A signed-in account whose records are saved and handed back, with one shared folder. */
function account(name = randomUUID().slice(0, 13), folder = "Ideas") {
  const zone = new Map<string, Stored & { seq: number }>(), files: Uint8Array[] = [];
  let seq = 0;
  const put = (r: Stored) => {
    for (const f of Object.values(r.fields)) if (f?.value?.receipt) f.type = "ASSETID";
    const at = { timestamp: Date.now() }, now = { created: zone.get(r.recordName)?.created ?? at, ...r, modified: at, recordChangeTag: String(++seq), seq };
    zone.set(r.recordName, now);
    return now;
  };
  const asset = (bytes: Uint8Array) => { const n = files.push(bytes) - 1; return { receipt: `r${n}`, downloadURL: `${APPLE}/${name}/file/${n}`, size: bytes.length, fileChecksum: `c${n}` }; };
  let stalled: (bytes: Uint8Array) => boolean = () => false;
  // The requests Apple got, and the kinds it answers late, after that many ms.
  const requests: string[] = [], held = new Map<string, number>();
  stores.set(name, async (path, body, signal) => {
    const kind = /private\/([^?]+)/.exec(path)?.[1] ?? path.split("/")[0]!;
    requests.push(kind);
    if (held.has(kind)) await new Promise((yes, no) => { signal?.addEventListener("abort", () => no(signal.reason)); if (held.get(kind)! < Infinity) setTimeout(yes, held.get(kind)); });
    if (path.startsWith("file/")) return new Response(files[Number(path.slice(5))] as Uint8Array<ArrayBuffer>);
    if (path === "upload") {
      const bytes = new Uint8Array(await new Response(body).arrayBuffer());
      if (stalled(bytes)) await new Promise((_, no) => signal?.addEventListener("abort", () => no(signal.reason)));
      return Response.json({ singleFile: asset(bytes) });
    }
    const sent = JSON.parse(String(body)), op = /private\/([^?]+)/.exec(path)![1];
    if (op === "records/lookup") return Response.json({ records: sent.records.map(({ recordName }: Stored) => zone.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) });
    if (op === "records/modify") return Response.json({ records: sent.operations.map(({ record }: { record: Stored }) => put({ ...record, fields: { ...zone.get(record.recordName)?.fields, ...record.fields } })) });
    if (op === "assets/upload") return Response.json({ tokens: sent.tokens.map((t: object) => ({ ...t, url: `${APPLE}/${name}/upload` })) });
    if (op === "changes/zone") return Response.json({ zones: [{ records: [...zone.values()].filter((r) => r.seq > Number(sent.zones[0].syncToken ?? 0)), syncToken: String(seq), moreComing: false }] });
    // A copied file goes to its new record: the store hands back the file it saved, with a receipt as for an upload.
    if (op === "assets/rereference") return Response.json({ assets: sent.assets.map((a: { recordName: string; fieldName: string; listIndex?: number }) => { const v = zone.get(a.recordName)!.fields[a.fieldName].value; return { ...(Array.isArray(v) ? v[a.listIndex ?? 0] : v), receipt: `again${++seq}` }; }) });
    return new Response(`The store has no ${op}`, { status: 500 });
  });
  const id = accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/${name}`, trustToken: null, sessionToken: null } }).account.id;
  grants.replace(id, [{ folder_id: folder, include_children: true }]);
  // Whose notes these are, which Peaam learns from any note a device made. A card's size is stored only when it is known.
  kept.put(id, "owner", "_owner");
  const call = async (tool: string, args: object) => {
    const res = await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }) }), id);
    const { result } = (await res.json()) as { result: { isError?: boolean; content: { text?: string }[] } };
    return { failed: !!result.isError, text: result.content.map((c) => c.text ?? "").join("") };
  };
  put({ recordName: folder, recordType: "Folder", fields: { TitleEncrypted: { value: Buffer.from(folder).toString("base64") } } });
  const make = async (markdown: string) => {
    const made = await call("create", { folder, markdown });
    // The files land after the reply.
    await drain(5_000);
    const found = /note:([0-9A-F-]{36})/.exec(made.text);
    expect([made.failed, made.text.slice(0, 300), !!found]).toEqual([false, made.text.slice(0, 300), true]);
    return { reference: `note:${found![1]}`, reply: made.text, /** The reference the chat that made it goes on under. */ own: /note:[0-9A-F-]{36}@\d+/.exec(made.text)![0] };
  };
  /** The note as the AI reads it, without the reply's header and tail. */
  const text = async (reference: string, more = {}) => {
    const reply = (await call("read", { reference, attachments: false, ...more })).text;
    return reply.slice(reply.indexOf("\n\n") + 2).replace(/(\n*---\n\nNewest edits[\s\S]*?)?Notes given in full[\s\S]*$/, "").trimEnd();
  };
  const of = (type: string) => [...zone.values()].filter((r) => r.recordType === type);
  const file = (value: { downloadURL: string }) => files[Number(value.downloadURL.split("/").pop())]!;
  const decoded = (v?: { value: string }) => Buffer.from(v?.value ?? "", "base64").toString();
  /** Each attached file as stored: its name, kind and bytes. */
  const attached = () => of("Media").map((m) => {
    const id = m.recordName, holder = of("Attachment").find((a) => a.fields.Media?.value.recordName === id)!;
    return { name: decoded(m.fields.FilenameEncrypted), uti: (holder.fields.UTI?.value as string) || decoded(holder.fields.UTIEncrypted), bytes: file(m.fields.Asset.value), holder };
  });
  /** The stored cards, by their address. */
  const cards = () => new Map(of("Attachment").filter((r) => r.fields.URLStringEncrypted).map((r) => [decoded(r.fields.URLStringEncrypted), r]));
  /** The drawing on the page now, as stored. */
  const paper = () => readPaper(file(of("Attachment").findLast((r) => r.fields.PaperDatabase && !r.fields.Deleted?.value)!.fields.PaperDatabase.value))!;
  return { id, zone, put, asset, call, make, text, of, file, attached, cards, paper, requests, stall: (which: typeof stalled) => { stalled = which; }, hold: (kind: string, ms = Infinity) => held.set(kind, ms) };
}

beforeAll(() => {
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    const [, name, path] = new RegExp(`^${APPLE}/([^/]+)/(.*)$`).exec(String(url)) ?? [];
    return name ? stores.get(name)!(path!, init?.body, init?.signal) : online(url, init);
  }, { preconnect: online.preconnect });
});
afterAll(() => { globalThis.fetch = online; });

// The web, at a public address, answering inside the test through Peaam's own download. An address it doesn't know is a 404.
const WEB = "https://93.184.215.14";
type Page = { status?: number; type?: string; body?: Uint8Array | string; headers?: Record<string, string>; hang?: "answer" | "body"; /** How long the site takes to answer, in ms. */ wait?: number };
function web(pages: Record<string, Page>) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const spy = spyOn(https, "request").mockImplementation(((url: URL, options: { headers: Record<string, string>; signal: AbortSignal }, answered: (res: Readable) => void) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void };
    req.end = async () => {
      asked.push({ url: url.href, headers: options.headers });
      const page = pages[url.pathname] ?? { status: 404, type: "text/html", body: "Not found" };
      let res: Readable | undefined;
      options.signal?.addEventListener("abort", () => (res ? res.readableEnded || res.destroy(new Error("aborted")) : req.emit("error", new Error("aborted"))));
      if (page.hang === "answer") return;
      if (page.wait) await new Promise((done) => setTimeout(done, page.wait));
      const body = Buffer.from(page.body ?? "");
      res = page.hang === "body" ? new Readable({ read() {} }) : Readable.from(body.length ? [body] : []);
      answered(Object.assign(res, { statusCode: page.status ?? 200, headers: { "content-type": page.type ?? "text/plain", ...page.headers } }));
    };
    return req;
  }) as any);
  return { asked, stop: () => spy.mockRestore() };
}
const html = (head: string): Page => ({ type: "text/html; charset=utf-8", body: `<!doctype html><html><head>${head}</head><body>Hi</body></html>` });
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");
const pdf: Page = { type: "application/pdf", body: PDF };
const png = async (width: number, height: number) => new Uint8Array(await sharp({ create: { width, height, channels: 3, background: "#c33" } }).png().toBuffer());
const FILE_LINE = /!\[[^\]]*\]\(attachment:([0-9A-F-]{36})[^)]*\)/g;
const ids = (text: string) => [...text.matchAll(FILE_LINE)].map((m) => m[1]!);
// An edit's own time and the one that undoes it.
const times = (reply: string) => (reply.match(/\d{4}-\d\d-\d\dT[\d:]{8}Z/g) ?? []).slice(-2);

describe("files from the web", () => {
  test("a video or sound from the web in any common format is stored as that kind and found by its type (8.4)", async () => {
    const clips: Record<string, [string, string]> = { "/train.webm": ["video/webm", "video"], "/walk.m4v": ["video/x-m4v", "video"], "/old.avi": ["video/x-msvideo", "video"], "/bird.aac": ["audio/aac", "audio"] };
    const site = web(Object.fromEntries(Object.entries(clips).map(([path, [type]]) => [path, { type, body: "clip" }])));
    try {
      const it = account(), made: Record<string, string[]> = { video: [], audio: [] };
      for (const [path, [, kind]] of Object.entries(clips)) made[kind]!.push((await it.make(`# ${path.slice(1)}\n![Clip](${WEB}${path})`)).reference.slice(5));
      for (const kind of ["video", "audio"]) {
        const found = (await it.call("search", { type: kind })).text;
        expect([kind, made[kind]!.filter((id) => !found.includes(id))]).toEqual([kind, []]);
      }
    } finally { site.stop(); }
  });
  test("a web page asked for as a photo lands its main photo, or a card without one, and the reply says which (34.2)", async () => {
    const photo = await png(640, 480);
    const site = web({ "/trip": html(`<title>Trip</title><meta property="og:image" content="${WEB}/cover.png">`), "/cover.png": { type: "image/png", body: photo }, "/plain": html("<title>Plain page</title>") });
    try {
      const it = account(), with_ = await it.make(`# Trip\n![Temple](${WEB}/trip "photo")`);
      const [file, more] = it.attached();
      expect([more, file!.uti, Buffer.from(file!.bytes).equals(photo)]).toEqual([undefined, "public.png", true]);
      expect(ids(await it.text(with_.reference))).toEqual([file!.holder.recordName]);
      expect(with_.reply).not.toMatch(/\bcard\b/i);
      expect(with_.reply).toContain(file!.holder.recordName);
      const bare = await it.make(`# Plain\n![Temple](${WEB}/plain "photo")`);
      expect([it.attached().length, it.cards().has(`${WEB}/plain`)]).toEqual([1, true]);
      expect(await it.text(bare.reference)).toContain(`(${WEB}/plain`);
      expect(bare.reply).toMatch(/\bcard\b/i);
    } finally { site.stop(); }
  });

  test("a file over 25 MB stays a link and the reply says so, also when the site names no size (34.3)", async () => {
    const big = Buffer.alloc(25 * 1024 * 1024 + 1, 1), type = "application/zip";
    const site = web({ "/told.zip": { type, body: "x", headers: { "content-length": String(big.length) } }, "/untold.zip": { type, body: big } });
    try {
      for (const name of ["told.zip", "untold.zip"]) {
        const it = account(), { reference, reply } = await it.make(`# Big\n![${name}](${WEB}/${name})\nAfter`);
        expect([name, it.attached().length]).toEqual([name, 0]);
        expect(await it.text(reference)).toBe(`# Big\n[${name}](${WEB}/${name})\nAfter`);
        expect(reply).toContain(name);
        expect(reply).toMatch(/25 ?MB/);
      }
    } finally { site.stop(); }
  });

  test("a slow site: the note lands with its text and the reply names what is missing (34.4)", async () => {
    // Peaam's waits for a site run a hundred times faster.
    const timer = globalThis.setTimeout, fast = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0, ...more: unknown[]) => (timer as any)(run, ms >= 10_000 ? ms / 100 : ms, ...more)) as any);
    const site = web({ "/silent.pdf": { hang: "answer" }, "/stuck.pdf": { type: "application/pdf", hang: "body" }, "/fine.pdf": pdf });
    try {
      const it = account(), { reference, reply } = await it.make(`# Ferry\n![Silent.pdf](${WEB}/silent.pdf)\n![Stuck.pdf](${WEB}/stuck.pdf)\n![Fine.pdf](${WEB}/fine.pdf)\nBoard at nine`);
      const now = await it.text(reference);
      expect(now.replace(FILE_LINE, "FILE")).toBe(`# Ferry\n[Silent.pdf](${WEB}/silent.pdf)\n[Stuck.pdf](${WEB}/stuck.pdf)\nFILE\nBoard at nine`);
      for (const missing of ["silent.pdf", "stuck.pdf"]) expect(reply).toContain(missing);
    } finally { fast.mockRestore(); site.stop(); }
  });

  test("an odd or missing file name gets a name with its kind's extension (34.5)", async () => {
    const image = await png(20, 20);
    const site = web({ "/": pdf, "/download": { ...pdf }, "/p": { type: "image/png", body: image }, "/a%20b%3F%23%25.pdf": pdf });
    try {
      const it = account();
      await it.make(`# Names\n![](${WEB}/)\n![](${WEB}/download)\n![Photo](${WEB}/p)\n![](${WEB}/a%20b%3F%23%25.pdf)`);
      const got = it.attached();
      expect(got.map((f) => f.uti).sort()).toEqual(["com.adobe.pdf", "com.adobe.pdf", "com.adobe.pdf", "public.png"]);
      for (const f of got) expect([f.name, f.uti, new RegExp(`^[^/\\\\]+\\.${f.uti === "public.png" ? "png" : "pdf"}$`, "i").test(f.name)]).toEqual([f.name, f.uti, true]);
    } finally { site.stop(); }
  });

  test("a site receives only the address asked for: no account name, sign-in or note text (34.7)", async () => {
    const site = web({ "/tickets": html(`<title>Tickets</title><meta property="og:image" content="${WEB}/c.png">`), "/c.png": { type: "image/png", body: await png(8, 8) }, "/list.pdf": pdf });
    try {
      const it = account("olena.kovalenko");
      const { reference } = await it.make(`# Chemotherapy schedule\nRoom Zanzibar\n![Tickets](${WEB}/tickets)\n![List.pdf](${WEB}/list.pdf)`);
      await it.call("edit", { reference, edits: [{ new: `![More.pdf](${WEB}/more.pdf)` }] });
      expect(site.asked.map((a) => a.url)).toEqual(expect.arrayContaining([`${WEB}/tickets`, `${WEB}/c.png`, `${WEB}/list.pdf`, `${WEB}/more.pdf`]));
      for (const { url, headers } of site.asked) {
        expect(JSON.stringify([url, headers])).not.toMatch(/olena|kovalenko|example\.test|Chemotherapy|Zanzibar/i);
        expect(Object.keys(headers).filter((h) => /cookie|authorization|referer|from/i.test(h))).toEqual([]);
      }
    } finally { site.stop(); }
  });

  test("a file with a given name attaches under that name, every byte as the site sent it (34.8)", async () => {
    const photo = await png(5000, 3000);
    const site = web({ "/x": { type: "image/png", body: photo }, "/y": pdf });
    try {
      const it = account(), { reference } = await it.make(`# Plans\n![Floor plan.png](${WEB}/x)\n![Квитки на пором.pdf](${WEB}/y)`);
      const got = it.attached();
      expect(got.map((f) => f.name)).toEqual(["Floor plan.png", "Квитки на пором.pdf"]);
      expect(got.map((f) => Buffer.from(f.bytes).length)).toEqual([photo.length, PDF.length]);
      expect([Buffer.from(got[0]!.bytes).equals(photo), Buffer.from(got[1]!.bytes).equals(PDF)]).toEqual([true, true]);
      expect(await it.text(reference)).toMatch(/!\[Floor plan\.png\][\s\S]*!\[Квитки на пором\.pdf\]/);
    } finally { site.stop(); }
  });

  test("a new file for an old one takes its place, and the old one leaves (35.2)", async () => {
    const site = web({ "/old.pdf": pdf, "/new.pdf": { type: "application/pdf", body: `${PDF}\n%new` } });
    try {
      for (const rewrite of [false, true]) {
        const it = account(), { reference, own } = await it.make(`# Ferry\nBefore\n![Old.pdf](${WEB}/old.pdf)\nAfter`);
        const was = await it.text(reference), line = was.match(FILE_LINE)![0], [old] = ids(was), next = `![New.pdf](${WEB}/new.pdf)`;
        expect((await it.call("edit", { reference: own, ...(rewrite ? { markdown: was.replace(line, next) } : { edits: [{ old: line, new: next }] }) })).failed).toBe(false);
        const now = await it.text(reference);
        expect(now.replace(FILE_LINE, "FILE")).toBe("# Ferry\nBefore\nFILE\nAfter");
        const got = it.attached().find((f) => f.name === "New.pdf")!;
        expect([ids(now), Buffer.from(got.bytes).toString().endsWith("%new")]).toEqual([[got.holder.recordName], true]);
        expect(it.zone.get(old!)!.fields.Deleted?.value).toBe(1);
      }
    } finally { site.stop(); }
  });
});

// Whether Apple keeps the shared file once a record goes is for bun run check.
test("photos go to a second note together, one of them twice: each opens, and Apple gets few requests (36.8)", async () => {
  const photos = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => png(n * 20, 30)));
  const site = web(Object.fromEntries(photos.map((body, n) => [`/${n}.png`, { type: "image/png", body }])));
  try {
    const it = account(), first = await it.make(`# Trip\n${photos.map((_, n) => `![Photo ${n}](${WEB}/${n}.png)`).join("\n")}`), from = ids(await it.text(first.reference));
    it.requests.length = 0;
    const second = await it.make(`# Album\n${[...from, from[0]!].map((id, n) => `![Photo ${n}.png](attachment:${id})`).join("\n")}`), sent = [...it.requests];
    const copies = ids(await it.text(second.reference)), stored = new Map(it.attached().map((f) => [f.holder.recordName, f.bytes]));
    expect(copies.map((id) => Buffer.from(stored.get(id)!).equals(Buffer.from(photos[[0, 1, 2, 3, 4, 5, 0][copies.indexOf(id)]!]!)))).toEqual(Array(7).fill(true));
    expect([new Set([...from, ...copies]).size, sent.filter((k) => k === "assets/rereference").length <= 2]).toEqual([13, true]);
  } finally { site.stop(); }
});

test("a photo standing twice loses one, is copied to a second note, and the copy stays when the first note is deleted (36.6)", async () => {
  const photo = await png(64, 48), site = web({ "/temple.png": { type: "image/png", body: photo } });
  try {
    const it = account(), one = await it.make(`# Kyoto\n![Temple.png](${WEB}/temple.png)\nMiddle`), two = await it.make("# Album\nBest");
    const line = (await it.text(one.reference)).match(FILE_LINE)![0];
    expect((await it.call("edit", { reference: one.own, edits: [{ old: "Middle", new: `Middle\n${line}` }] })).failed).toBe(false);
    const both = await it.text(one.reference);
    expect(ids(both)).toHaveLength(2);
    expect((await it.call("edit", { reference: one.own, markdown: both.replace(`${both.match(FILE_LINE)![0]}\n`, "") })).failed).toBe(false);
    const [left, more] = ids(await it.text(one.reference));
    expect([!!left, more]).toEqual([true, undefined]);
    expect((await it.call("edit", { reference: two.reference, edits: [{ new: (await it.text(one.reference)).match(FILE_LINE)![0] }] })).failed).toBe(false);
    const [copy] = ids(await it.text(two.reference));
    expect((await it.call("delete", { reference: one.reference })).failed).toBe(false);
    expect(ids(await it.text(two.reference))).toEqual([copy!]);
    const holder = it.zone.get(copy!)!, media = it.zone.get(holder.fields.Media.value.recordName)!;
    // The copy has a file record of its own.
    expect(it.of("Attachment").filter((a) => a.fields.Media?.value.recordName === media.recordName).map((a) => a.recordName)).toEqual([copy!]);
    expect([copy !== left, holder.fields.Deleted?.value ?? 0, media.fields.Deleted?.value ?? 0, holder.fields.Note.value.recordName]).toEqual([true, 0, 0, two.reference.slice(5)]);
    expect(Buffer.from(it.file(media.fields.Asset.value)).equals(photo)).toBe(true);
  } finally { site.stop(); }
});

describe("preview cards", () => {
  test("a site that blocks visitors lands as a link or a small card, and the reply says so (37.2)", async () => {
    const site = web({ "/members": { status: 403, type: "text/html", body: "<title>Just a moment</title>Forbidden" } });
    try {
      const it = account(), { reference, reply } = await it.make(`# Club\n![Members](${WEB}/members)\nAfter`);
      expect([`# Club\n[Members](${WEB}/members)\nAfter`, `# Club\n![Members](${WEB}/members "small")\nAfter`]).toContain(await it.text(reference));
      expect(it.attached().length).toBe(0);
      expect(reply).toContain(`${WEB}/members`);
      expect(reply).toMatch(/403|block|refus/i);
    } finally { site.stop(); }
  });

  test("an address asked for as a card is a card whatever it serves, and one named as a file attaches that file (37.4)", async () => {
    const site = web({ "/venue": { type: "application/json", body: '{"name":"Venue"}' }, "/menu.pdf": pdf });
    try {
      const it = account(), { reference } = await it.make(`# Venue\n![Venue page](${WEB}/venue "small")\n![Menu](${WEB}/menu.pdf "large")`);
      expect([it.attached().map((f) => f.uti), [...it.cards().keys()]]).toEqual([["com.adobe.pdf"], [`${WEB}/venue`]]);
      expect(await it.text(reference)).toContain(`(${WEB}/venue "small")`);
    } finally { site.stop(); }
  });

  test("a site's address that answers data, sent with no size, is a small card; a file named in its address attaches (37.4)", async () => {
    const site = web({ "/delay/10": { type: "application/json", body: '{"origin":"1.2.3.4"}' }, "/guests.json": { type: "application/json", body: '{"guests":[]}' } });
    try {
      const it = account(), { reference } = await it.make(`# Wedding\n![Slow site](${WEB}/delay/10)\n![Guests](${WEB}/guests.json)`);
      expect([it.attached().map((f) => f.uti), [...it.cards().keys()]]).toEqual([["public.json"], [`${WEB}/delay/10`]]);
      expect(await it.text(reference)).toContain(`![Slow site](${WEB}/delay/10 "small")`);
    } finally { site.stop(); }
  });

  test("a link added with no size named is a small card, and a plain link stays a line of text (37.4)", async () => {
    const site = web({ "/a": html("<title>Page A</title>"), "/b": html("<title>Page B</title>") });
    try {
      const it = account(), { reference } = await it.make("# Links\nStart");
      await it.call("edit", { reference, edits: [{ new: `![A](${WEB}/a)\n[B](${WEB}/b)\n${WEB}/b` }] });
      expect([...it.cards().keys()]).toEqual([`${WEB}/a`]);
      const now = (await it.text(reference)).split("\n");
      expect(now[2]).toMatch(new RegExp(`^!\\[[^\\]]*\\]\\(${WEB}/a "small"\\)$`));
      expect(now.slice(3)).toEqual([`[B](${WEB}/b)`, expect.stringContaining(`${WEB}/b`)]);
      expect(now[4]).not.toStartWith("!");
      expect(site.asked.map((a) => a.url)).toEqual([`${WEB}/a`]);
    } finally { site.stop(); }
  });

  test("a huge card picture is left out, and the card stands without it (37.5)", async () => {
    const page = (name: string) => html(`<title>Gallery ${name}</title><meta property="og:image" content="${WEB}/${name}.png">`);
    // One picture over 5 MB, one over 50 megapixels.
    const heavy = Buffer.concat([await png(8, 8), Buffer.alloc(5 * 1024 * 1024)]);
    const site = web({ "/heavy": page("heavy"), "/heavy.png": { type: "image/png", body: heavy }, "/wide": page("wide"), "/wide.png": { type: "image/png", body: await png(8064, 6300) } });
    try {
      for (const name of ["heavy", "wide"]) {
        const it = account(), { reference } = await it.make(`# Art\n![Gallery](${WEB}/${name})`), card = it.cards().get(`${WEB}/${name}`)!;
        expect([name, card && Buffer.from(card.fields.TitleEncrypted.value, "base64").toString(), card?.fields.PreviewImages]).toEqual([name, "Gallery", undefined]);
        expect(await it.text(reference)).toContain(`(${WEB}/${name} "small")`);
      }
    } finally { site.stop(); }
  });

  test("a card picture that never arrives, or that Apple never takes, is left out after 15 seconds, and the card stands as one without a photo (37.6)", async () => {
    // Peaam's waits run a hundred times faster.
    const timer = globalThis.setTimeout, fast = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0, ...more: unknown[]) => (timer as any)(run, ms >= 10_000 ? ms / 100 : ms, ...more)) as any);
    const limit = AbortSignal.timeout, soon = spyOn(AbortSignal, "timeout").mockImplementation((ms) => limit.call(AbortSignal, ms >= 10_000 ? ms / 100 : ms));
    const page = (name: string) => html(`<title>Gallery</title><meta property="og:image" content="${WEB}/${name}.png">`);
    const site = web({ "/silent": page("silent"), "/silent.png": { hang: "answer" }, "/stuck": page("stuck"), "/stuck.png": { type: "image/png", hang: "body" }, "/fine": page("fine"), "/fine.png": { type: "image/png", body: await png(640, 480) } });
    try {
      for (const name of ["silent", "stuck", "fine"]) {
        const it = account();
        if (name === "fine") it.hold("upload");
        const began = performance.now(), { reference } = await it.make(`# Art\n![Gallery](${WEB}/${name})`), took = performance.now() - began, { fields } = it.cards().get(`${WEB}/${name}`)!;
        expect([name, took < 290, fields.PreviewImages, Buffer.from(fields.MetadataData.value, "base64").toString()]).toEqual([name, true, undefined, '{"small_icons":true}']);
        expect(await it.text(reference)).toContain(`(${WEB}/${name} "small")`);
      }
    } finally { fast.mockRestore(); soon.mockRestore(); site.stop(); }
  });
});

describe("replies that wait for nothing", () => {
  const timed = async <T>(work: Promise<T>) => { const began = performance.now(), got = await work; return [got, performance.now() - began] as const; };
  const big = (name: string) => `![Hotel ${name}](${WEB}/${name} "large")`;

  test("six big cards, a photo and a drawing answer within 2 seconds while pictures and uploads are slow, and all land after it (51.7)", async () => {
    const names = ["a", "b", "c", "d", "e", "f"], photo = await png(640, 480);
    const site = web({ "/view.png": { type: "image/png", body: photo }, ...Object.fromEntries(names.flatMap((n) => [[`/${n}`, { ...html(`<title>Page ${n}</title><meta property="og:description" content="Rooms of ${n}"><meta property="og:image" content="${WEB}/${n}.png">`), wait: n === "f" ? 2_500 : 200 }], [`/${n}.png`, { type: "image/png", body: photo, wait: 1_000 }]])) });
    try {
      const it = account();
      await it.make("# Old\nx");
      it.hold("upload", 1_000);
      const [made, took] = await timed(it.call("create", { folder: "Ideas", markdown: `# Hotels\n${names.map(big).join("\n")}\n![View.png](${WEB}/view.png)\n<svg guide="kohaku" viewBox="0 0 768 200"><circle cx="100" cy="100" r="40"/></svg>` }));
      expect([made.failed, took < 2_000, it.of("Note").length, made.text.includes(`slow: ${WEB}/f.`)]).toEqual([false, true, 1, true]);
      const now = await it.text(/note:[0-9A-F-]{36}/.exec(made.text)![0]);
      expect([names.every((n) => now.includes(big(n))), /!\[View\.png\]\(attachment:/.test(now), now.includes("![Drawing]")]).toEqual([true, true, true]);
      expect(names.map((n) => { const { fields } = it.cards().get(`${WEB}/${n}`)!; return [fields.PreviewImages.value.length, Buffer.from(fields.SummaryEncrypted.value, "base64").toString(), Buffer.from(fields.MetadataData.value, "base64").toString()]; })).toEqual(names.map((n) => [1, `Rooms of ${n}`, '{"small_icons":false}']));
      // The words a slow site sent later are found.
      expect((await it.call("search", { query: "Rooms of f" })).text).toContain("Hotels");
      expect(it.requests.filter((r) => r === "assets/upload").length).toBeLessThan(9);
    } finally { site.stop(); }
  }, 20_000);

  test("a big card of a slow site whose page turns out dead: the reply names the site, the card lands as a plain link, and the next reply says so once (34.11)", async () => {
    const site = web({ "/fine": html("<title>Fine</title>"), "/gone": { status: 404, type: "text/html", body: "No", wait: 2_500 } });
    try {
      const it = account(), { reference } = await it.make("# Trip\nx");
      const [edited, took] = await timed(it.call("edit", { reference, edits: [{ new: `${big("fine")}\n${big("gone")}` }] }));
      expect([edited.failed, took < 2_000, edited.text.includes(`slow: ${WEB}/gone.`)]).toEqual([false, true, true]);
      const next = (await it.call("read", { reference })).text, after = (await it.call("read", { reference })).text;
      expect([next.includes(`\n[Hotel gone](${WEB}/gone)`), next.includes(big("fine")), next.match(/Kept as plain links, not attached: [^\n]*gone/g)?.length, /Kept as plain links/.test(after)]).toEqual([true, true, 1, false]);
      expect(site.asked.map((a) => a.url).sort()).toEqual([`${WEB}/fine`, `${WEB}/gone`]);
    } finally { site.stop(); }
  }, 20_000);

  test("Apple never takes one of two files: the note lands with the other, once uploaded, and the next reply names the one that stays a link (34.12)", async () => {
    const limit = AbortSignal.timeout, soon = spyOn(AbortSignal, "timeout").mockImplementation((ms) => limit.call(AbortSignal, ms > 30_000 ? 300 : ms));
    const site = web({ "/big.pdf": { ...pdf, body: Buffer.concat([PDF, Buffer.alloc(100, 32)]) }, "/small.pdf": pdf });
    try {
      for (const tool of ["create", "edit"]) {
        const it = account(), { reference } = await it.make("# Old\nx"), files = `![Big.pdf](${WEB}/big.pdf)\n![Small.pdf](${WEB}/small.pdf)`;
        it.stall((bytes) => bytes.length > PDF.length);
        const said = await it.call(tool, tool === "create" ? { folder: "Ideas", markdown: `# Trip\n${files}` } : { reference, edits: [{ new: files }] }), id = /note:[0-9A-F-]{36}/.exec(said.text)![0];
        const next = (await it.call("read", { reference: id })).text;
        expect([tool, said.failed, next.includes(`[Big.pdf](${WEB}/big.pdf)`), /!\[Small\.pdf\]\(attachment:/.test(next), /not attached: [^\n]*big\.pdf/.test(next)]).toEqual([tool, false, true, true, true]);
        expect(it.requests.filter((r) => r === "upload").length).toBe(2);
      }
    } finally { soon.mockRestore(); site.stop(); }
  }, 20_000);

  test("a search while another note is still saving waits at most 2 seconds and names the change on its way (51.8)", async () => {
    const site = web({ "/slow.pdf": pdf });
    try {
      const it = account(), { reference } = await it.make("# Trip\nx");
      it.hold("upload", 4_000);
      expect((await it.call("edit", { reference, edits: [{ new: `![Slow.pdf](${WEB}/slow.pdf)` }] })).failed).toBe(false);
      const [found, took] = await timed(it.call("search", { query: "trip" }));
      expect([found.text.includes(reference), took < 2_500, /slow to take this earlier change/.test(found.text)]).toEqual([true, true, true]);
      await drain(5_000);
    } finally { site.stop(); }
  }, 20_000);
});

const INK = ["pen", "monoline", "pencil", "marker", "fountain", "watercolor", "crayon"] as const;
const drawing = (shapes: string, root = 'viewBox="0 0 768 400" ink="pen" sway="false"') => `<svg guide="kohaku" ${root}>\n${shapes}\n</svg>`;
type Read = NonNullable<ReturnType<typeof readPaper>>;
const points = (read: Read) => read.items.flatMap((i) => i.strokes.flatMap((s) => s.points));
const span = (at: [number, number][]) => [Math.min(...at.map((p) => p[0])), Math.max(...at.map((p) => p[0])), Math.min(...at.map((p) => p[1])), Math.max(...at.map((p) => p[1]))] as const;
const lightness = ([r, g, b]: number[]) => (Math.max(r!, g!, b!) + Math.min(r!, g!, b!)) / 2;
const draws = async (svg: string) => { const it = account(), made = await it.make(`# Sketch\n${svg}`); return { ...it, ...made, read: it.paper() }; };

describe("new drawings", () => {
  test("a drawing asked for as svg by an id the note no longer holds: the reply says no file has that id there", async () => {
    const it = await draws(drawing('<circle cx="100" cy="100" r="40"/>')), gone = randomUUID().toUpperCase();
    const got = (await it.call("read", { reference: it.reference, svg: true, attachments: [gone] })).text;
    expect(got).toContain(`No file with id ${gone} on this note`);
  });

  test("two notes read as svg by the id of one's drawing: neither says a file is missing, and the drawing comes once", async () => {
    const it = await draws(drawing('<circle cx="100" cy="100" r="40"/>')), bags = await it.make("# Bags\nOne each");
    const id = /drawing:([0-9A-F-]{36})|attachment:([0-9A-F-]{36})/.exec(await it.text(it.reference))!.slice(1).find(Boolean)!;
    const got = (await it.call("read", { references: [it.reference, bags.reference], svg: true, attachments: [id] })).text;
    expect([got.match(/<svg xmlns/g)?.length, got]).toEqual([1, expect.not.stringContaining("No file with id")]);
  });

  test("long labels are stored whole and inside the page (39.2)", async () => {
    const long = "Platform nine for the night train to Kyiv and Lviv", longer = Array.from({ length: 6 }, () => "довга назва зупинки біля річки").join(" ");
    const { read } = await draws(drawing(`<text x="600" y="60" font-size="28">${long}</text>\n<text x="384" y="140" font-size="24" text-anchor="middle">${longer}</text>\n<text x="40" y="220" font-size="24" text-anchor="end">${long}</text>`));
    expect(read.texts.map((t) => t.text.replace(/\s+/g, " ")).join(" | ")).toBe([long, longer, long].join(" | "));
    for (const t of read.texts) {
      // A stored box starts at x, whatever the anchor.
      const left = t.x;
      expect([t.text.slice(0, 20), Math.round(left) >= 0, Math.round(left + t.width) <= 768, t.y >= 0 && t.y <= read.height]).toEqual([t.text.slice(0, 20), true, true, true]);
    }
  }, 30_000);

  test("dark mode: colors named as seen on dark are stored turned, so they read on both (39.5)", async () => {
    const lines = ["#ffffff", "#111111", "#e4007c"].map((c, i) => `<path d="M40 ${60 + i * 60} L700 ${60 + i * 60}" fill="none" stroke="${c}"/>`).join("\n");
    const stored = async (mode: string) => (await draws(drawing(lines, `viewBox="0 0 768 300" ink="pen" sway="false"${mode}`))).read.items.map((i) => i.strokes[0]!.color);
    const [white, black, pink] = await stored(' mode="dark"'), plain = await stored("");
    expect([lightness(white!) < 0.15, lightness(black!) > 0.8, Math.abs(lightness(pink!) - 0.45) < 0.15, pink![0]! > pink![1]!]).toEqual([true, true, true, true]);
    expect([lightness(plain[0]!) > 0.95, lightness(plain[1]!) < 0.1]).toEqual([true, true]);
  });

  test("each of the seven inks is stored as itself, thin, medium and thick each wider than the last (39.8)", async () => {
    const shapes = INK.flatMap((ink, i) => ["thin", "medium", "thick"].map((weight, w) => `<path d="M${40 + w * 240} ${40 + i * 60} l180 0" fill="none" stroke="#222222" ink="${ink}" weight="${weight}"/>`));
    const { read } = await draws(drawing(shapes.join("\n"), 'viewBox="0 0 768 460" sway="false"'));
    const strokes = read.items.map((i) => i.strokes[0]!);
    expect(strokes.map((s): string => s.ink)).toEqual(INK.flatMap((ink) => [ink, ink, ink]));
    for (const [i, ink] of INK.entries()) {
      const [thin, medium, thick] = strokes.slice(i * 3, i * 3 + 3).map((s) => s.width);
      expect([ink, thin! < medium!, medium! < thick!]).toEqual([ink, true, true]);
    }
  });

  test("a shape in front hides what it covers (39.9)", async () => {
    const { read } = await draws(drawing('<path d="M40 150 L700 150" fill="none" stroke="#ff0000"/>\n<rect x="300" y="100" width="160" height="100" fill="#0000ff" stroke="#0000ff"/>\n<path d="M40 180 L700 180" fill="none" stroke="#00aa00"/>'));
    const of = (rgb: number) => read.items.flatMap((i) => i.strokes).filter((s) => s.color[rgb]! > 0.5 && s.color.slice(0, 3).filter((c) => c > 0.5).length === 1);
    const under = (at: [number, number][]) => at.filter(([x]) => x > 310 && x < 450).length;
    const red = of(0), green = of(1), all = (s: typeof red) => s.flatMap((l) => l.points);
    // The line behind stays on both sides and is gone under the box; the one drawn after crosses it.
    expect([under(all(red)), span(all(red))[0] < 60, span(all(red))[1] > 680, under(all(green)) > 0, of(2).length > 0]).toEqual([0, true, true, true, true]);
  });

  test("shapes at or past the page edge, or wider than the page, are stored whole inside it (39.10)", async () => {
    const circle = (cx: number, cy: number) => `<circle cx="${cx}" cy="${cy}" r="60" fill="none" stroke="#222222"/>`;
    const got: unknown[][] = [];
    for (const [what, svg] of [
      ["past the edges", drawing([circle(0, 200), circle(820, 200), circle(384, -30), circle(384, 460)].join("\n"))],
      ["a wider page", drawing([circle(60, 100), circle(750, 100), circle(1440, 100), circle(1440, 500)].join("\n"), 'viewBox="0 0 1500 600" ink="pen" sway="false"')],
    ] as const) {
      const { read } = await draws(svg), [left, right, top, bottom] = span(points(read));
      // A circle cut at the edge would no longer be as wide as it is tall.
      const round = read.items.every((item) => { const [a, b, c, d] = span(item.strokes.flatMap((s) => s.points)); return b - a > 30 && Math.abs(b - a - (d - c)) < 3; });
      got.push([what, read.items.length, round, left >= 0, right <= 768, top >= 0, bottom <= read.height]);
    }
    expect(got).toEqual([["past the edges", 4, true, true, true, true, true], ["a wider page", 4, true, true, true, true, true]]);
  });

  test("a filter, image, style block or masked text inside draws nothing, the rest draws, and the reply names them (39.11)", async () => {
    const circle = (more: string) => `<circle cx="600" cy="200" r="40" fill="none" stroke="#222222" ${more}/>`;
    // Each shape's box. The circle that wears a filter or a mask still draws, the image and the mask's text don't.
    const box = [40, 240, 40, 140], round = [560, 640, 160, 240], line = [40, 700, 300, 300];
    for (const [part, named, drawn] of [
      [`<filter id="f"><feGaussianBlur stdDeviation="4"/></filter>${circle('filter="url(#f)"')}`, "filter", [box, round]],
      ['<image href="https://example.test/a.png" x="10" y="10" width="90" height="90"/>', "image", [box]],
      ['<style>path { stroke: red }</style><path d="M40 300 L700 300" fill="none" stroke="#222222"/>', "style", [box, line]],
      [`<mask id="m"><text x="10" y="20">no</text><rect x="0" y="0" width="768" height="400" fill="white"/></mask>${circle('mask="url(#m)"')}`, "text in a mask", [box, round]],
    ] as const) {
      const { read, reply } = await draws(drawing(`<rect x="40" y="40" width="200" height="100" fill="none" stroke="#222222"/>\n${part}`));
      const strokes = read.items.flatMap((i) => i.strokes), boxes = read.items.map((i) => span(i.strokes.flatMap((s) => s.points)).map(Math.round));
      // Every stroke keeps its own dark color, so the style block painted nothing red.
      expect([named, boxes, read.texts.length, strokes.every((s) => lightness(s.color) < 0.2)]).toEqual([named, [...drawn], 0, true]);
      expect(reply).toContain(`leaves out what ink can't draw: ${named}.`);
    }
  });

  const many = async (count: number, path: (k: number) => string) => {
    const { read } = await draws(drawing(Array.from({ length: count }, (_, k) => `<path d="${path(k)}" fill="none" stroke="#222222"/>`).join("\n"), 'viewBox="0 0 768 650" ink="pen" sway="false"'));
    expect(read.items.length).toBe(count);
    for (const item of read.items) { const [a, b] = span(item.strokes.flatMap((s) => s.points)); expect(b - a).toBeGreaterThan(700); }
    return points(read).length;
  };

  test("a huge drawing of straight lines lands, coarser (39.12)", async () => {
    // Drawn as finely as a small one, these take about 150,000 points.
    expect(await many(600, (k) => `M10 ${20 + k} L760 ${20 + k}`)).toBeLessThan(110_000);
  });

  test("a huge drawing of curves lands, coarser (39.12)", async () => {
    // Drawn as finely as a small one, these take about 144,000 points.
    expect(await many(300, (k) => `M10 ${20 + k} ${"q 23 -18 47 0 t 47 0 ".repeat(8)}`)).toBeLessThan(110_000);
  });

  test("an svg that repeats its shapes without end is refused, and another account is answered meanwhile (39.13)", async () => {
    const tenfold = Array.from({ length: 9 }, (_, i) => `<g id="l${i + 1}">${`<use href="#l${i}"/>`.repeat(10)}</g>`).join("");
    const one = account(), two = account();
    const small = await two.make("# Shop\nMilk");
    for (const [what, svg] of [
      ["copies of copies", drawing(`<defs><circle id="l0" r="5" cx="9" cy="9" fill="none" stroke="#222222"/>${tenfold}</defs><use href="#l9"/>`)],
      ["a loop", drawing('<defs><g id="a"><use href="#b"/><use href="#b"/></g><g id="b"><use href="#a"/><use href="#a"/><circle r="5" fill="none" stroke="#222222"/></g></defs><use href="#a"/>')],
    ] as const) {
      const before = one.of("Note").length, began = performance.now(), sent = one.call("create", { folder: "Ideas", markdown: `# Loop\n${svg}` });
      expect(await two.text(small.reference)).toBe("# Shop\nMilk");
      expect(performance.now() - began).toBeLessThan(2000);
      const refused = await sent;
      // A refusal names the fix.
      expect([what, refused.failed, /fewer|simpl|smaller|less/i.test(refused.text), one.of("Note").length]).toEqual([what, true, true, before]);
      expect(performance.now() - began).toBeLessThan(12_000);
    }
  }, 30_000);
});

test("a drawing drawn again from scratch takes the old one's place, and undo brings the old one back (40.3)", async () => {
  const it = account(), first = '<circle id="sun" cx="200" cy="100" r="40" fill="none" stroke="#222222"/>';
  const { reference } = await it.make(`# Plan\nBefore\n${drawing(first)}\nAfter`);
  const was = await it.text(reference), svg = await it.text(reference, { svg: true }), line = was.match(FILE_LINE)![0];
  const done = await it.call("edit", { reference, edits: [{ old: line, new: drawing('<rect id="house" x="400" y="100" width="90" height="70" fill="none" stroke="#222222"/>') }] });
  expect(done.failed).toBe(false);
  const now = await it.text(reference), redrawn = await it.text(reference, { svg: true });
  expect(now.replace(FILE_LINE, "FILE")).toBe("# Plan\nBefore\nFILE\nAfter");
  expect([ids(now).length, ids(now)[0] !== ids(was)[0], redrawn.includes('id="house"'), redrawn.includes('id="sun"'), it.paper().items.length]).toEqual([1, true, true, false, 1]);
  const [, undo] = times(done.text);
  expect((await it.call("edit", { reference, restore: undo })).failed).toBe(false);
  expect(await it.text(reference)).toBe(was);
  expect(await it.text(reference, { svg: true })).toBe(svg);
});

// The user's own sketch and photos, from the note made by hand on Apple devices (test/device.test.ts). Without the file these are skipped.
const DEVICE = join(import.meta.dir, "../data/device-note.json");
describe.skipIf(!existsSync(DEVICE))("the user's sketch", () => {
  /** An account holding the device's note with every record and file as Apple gave them, and its sketches by drawing id. */
  const load = () => {
    const saved = JSON.parse(readFileSync(DEVICE, "utf8"));
    const it = account(undefined, saved.record.fields.Folder.value.recordName);
    kept.put(it.id, "owner", saved.owner);
    for (const [, r] of [...saved.related, [0, saved.record]] as [unknown, Stored | null][]) if (r) it.put(structuredClone(r));
    for (const [name, data] of Object.entries<string>(saved.files)) { const [att, field] = name.split(":"); it.zone.get(att!)!.fields[field!].value.downloadURL = it.asset(Buffer.from(data, "base64")).downloadURL; }
    const sketches = Object.entries<string>(saved.files).filter(([name]) => name.endsWith(":PaperDatabase")).map(([name, data]) => ({ id: name.split(":")[0]!, read: readPaper(Buffer.from(data, "base64")) }))
      .filter((s): s is { id: string; read: Read } => !!s.read && it.zone.get(s.id)!.fields.UTI?.value === "com.apple.paper");
    return { ...it, reference: `note:${saved.record.recordName}`, sketches };
  };
  /** The AI reads the sketch as code and adds a shape to it. */
  const addTo = async (it: ReturnType<typeof load>, id: string) => {
    const code = await it.text(it.reference, { svg: true, attachments: [id] }), svg = /<svg[\s\S]*<\/svg>/.exec(code)?.[0] ?? "";
    expect(svg).not.toBe("");
    const done = await it.call("edit", { reference: it.reference, edits: [{ old: "</svg>", new: '<circle id="mine" cx="700" cy="30" r="12" fill="none" stroke="#ff0066"/></svg>' }] });
    expect([done.failed, done.text.slice(0, 300)]).toEqual([false, done.text.slice(0, 300)]);
    return it.paper();
  };

  test("the AI adds to it, and every stroke and text of the user's stays exactly (41.1)", async () => {
    const it = load(), sketch = it.sketches.find((s) => s.read.items.length)!;
    expect(sketch).toBeDefined();
    const now = await addTo(it, sketch.id), after = new Map(now.items.map((i) => [i.id, i]));
    expect(now.items.length).toBe(sketch.read.items.length + 1);
    for (const item of sketch.read.items) expect(after.get(item.id)).toEqual(item);
    expect(now.texts).toEqual(sketch.read.texts);
  });

  test("a photo inside it stays at its place, with its file, when the AI adds to the sketch (41.2)", async () => {
    const it = load(), sketch = it.sketches.find((s) => s.read.placed.some((p) => p.kind === "photo"))!;
    expect(sketch).toBeDefined();
    const assets = it.zone.get(sketch.id)!.fields.PaperAssets, now = await addTo(it, sketch.id);
    expect(now.placed).toEqual(sketch.read.placed);
    const holder = it.of("Attachment").findLast((r) => r.fields.PaperDatabase && !r.fields.Deleted?.value)!;
    expect(holder.fields.PaperAssets?.value.length).toBe(assets?.value.length);
  });
});
