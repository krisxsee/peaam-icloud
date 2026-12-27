// A case seeds an account, a model gets the user's sentences with Peaam's tools, and a script judges the notes, the calls and the reply.
import { randomBytes, randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testWeb } from "./web";

const dir = mkdtempSync(join(tmpdir(), "peaam-chat-"));
const KEY = Buffer.alloc(32, 7).toString("base64");
Object.assign(process.env, { DATA_DIR: dir, DATA_KEY: KEY });
const { accounts, grants, oauth } = await import("../../src/store");
const { parseNoteDocument, applyTextEdit, encodeNoteDocument } = await import("../../src/apple/codec/noteDocument");
const { compressNoteDocument, decompressNoteDocument } = await import("../../src/apple/codec/noteText");

export const DEFAULT = "DefaultFolder-CloudKit", TRASH = "TrashFolder-CloudKit";
const b64 = (text: string) => ({ value: Buffer.from(text).toString("base64") });
const unb64 = (field: any) => Buffer.from(field?.value ?? "", "base64").toString();

// ---- Storage: it saves records and files and hands them back. Nothing of Apple's behavior is in it. ----
type Stored = { recordName: string; recordType?: string; deleted?: boolean; fields: Record<string, any>; [more: string]: any };
export class Store {
  zone = new Map<string, Stored & { seq: number }>();
  files: Uint8Array[] = [];
  seq = 0;
  /** While set, the second half of the first feed waits for it. */
  gate: Promise<unknown> | null = null;
  constructor(readonly name: string, readonly base: string) {}
  put(r: Stored) {
    for (const f of Object.values(r.fields)) { if (f?.value?.receipt) f.type = "ASSETID"; if (f?.value?.zoneID) f.value = { ...f.value, zoneID: { ...f.value.zoneID, ownerRecordName: "_owner" } }; }
    const at = { timestamp: Date.now() }, now = { created: this.zone.get(r.recordName)?.created ?? at, ...r, modified: at, recordChangeTag: String(++this.seq), seq: this.seq };
    this.zone.set(r.recordName, now);
    return now;
  }
  private asset(bytes: Uint8Array) { const n = this.files.push(bytes) - 1; return { receipt: `r${n}`, downloadURL: `${this.base}/${this.name}/file/${n}`, size: bytes.length, fileChecksum: `c${n}` }; }
  async answer(path: string, req: Request): Promise<Response> {
    if (path.startsWith("file/")) return new Response(this.files[Number(path.slice(5))] as Uint8Array<ArrayBuffer>);
    if (path === "upload") return Response.json({ singleFile: this.asset(new Uint8Array(await req.arrayBuffer())) });
    const sent = (await req.json()) as any, op = /private\/([^?]+)/.exec(path)![1];
    const gone = (recordName: string) => ({ recordName, serverErrorCode: "NOT_FOUND" });
    if (op === "records/lookup") return Response.json({ records: sent.records.map(({ recordName }: Stored) => { const r = this.zone.get(recordName); return r && !r.deleted ? r : gone(recordName); }) });
    if (op === "records/modify") return Response.json({ records: sent.operations.map(({ operationType, record }: { operationType: string; record: Stored }) => operationType === "forceDelete" ? this.put({ recordName: record.recordName, deleted: true, fields: {} }) : this.put({ ...record, fields: { ...this.zone.get(record.recordName)?.fields, ...record.fields } })) });
    if (op === "assets/upload") return Response.json({ tokens: [{ url: `${this.base}/${this.name}/upload` }] });
    if (op === "assets/rereference") return Response.json({ assets: sent.assets.map((a: { recordName: string; fieldName: string }) => ({ ...this.zone.get(a.recordName)!.fields[a.fieldName].value })) });
    const token = String(sent.zones[0].syncToken ?? "0"), all = [...this.zone.values()].sort((a, b) => a.seq - b.seq);
    const page = (records: Stored[], syncToken: string, moreComing = false) => Response.json({ zones: [{ records, syncToken, moreComing }] });
    const half = Math.ceil(all.length / 2);
    if (this.gate && token === "0") return page(all.slice(0, half), `held:${all[half - 1]?.seq ?? 0}`, true);
    if (token.startsWith("held:")) await this.gate;
    return page(all.filter((r) => r.seq > Number(token.replace("held:", ""))), String(this.seq));
  }
}

// ---- The services: storage, the test web, Peaam's server and a recorder in front of it. ----
export type Call = { turn: number; tool: string; args: any; reply: string; failed: boolean };
type Hook = { on: string; run: (w: World) => Promise<void>; done?: boolean };
const stores = new Map<string, Store>(), worlds = new Map<string, World>();
export async function services(from: string) {
  const storage = Bun.serve({ port: 0, idleTimeout: 120, fetch: (req) => { const url = new URL(req.url), [, name, ...rest] = url.pathname.split("/"); return stores.get(name!)!.answer(rest.join("/") + url.search, req); } });
  const web = await testWeb();
  cpSync(join(import.meta.dir, "addon.js"), join(dir, "addon.js"));
  const free = Bun.serve({ port: 0, fetch: () => new Response() }), port = free.port!;
  free.stop(true);
  const log = join(dir, "server.log"), NOWHERE = "http://127.0.0.1:1", { FILES_URL: _, BASE_URL: __, ...env } = process.env;
  // Anything that would leave this computer finds nobody there, so Apple is never reached.
  const child = Bun.spawn(["bun", "--preload", join(import.meta.dir, "preload.ts"), "src/server.ts"], { cwd: from, env: { ...env, HTTP_PROXY: NOWHERE, HTTPS_PROXY: NOWHERE, NO_PROXY: "localhost,127.0.0.1", DATA_DIR: dir, DATA_KEY: KEY, PORT: String(port), CHAT_WEB_PORT: String(web.port) }, stdout: Bun.file(log), stderr: Bun.file(log) });
  const url = `http://localhost:${port}`;
  process.on("exit", () => child.kill());
  while (!(await fetch(`${url}/healthz`).catch(() => null))?.ok) { if (child.exitCode !== null) throw new Error(`It did not start: ${readFileSync(log, "utf8")}`); await Bun.sleep(50); }
  const recorder = Bun.serve({
    port: 0, idleTimeout: 250,
    async fetch(req) {
      const w = worlds.get(new URL(req.url).pathname.split("/")[1]!)!, body = req.method === "POST" ? await req.text() : undefined;
      const headers = new Headers(req.headers);
      headers.delete("host"); headers.delete("accept-encoding");
      const res = await fetch(`${url}/mcp`, { method: req.method, headers, body });
      const text = await res.text(), asked = body ? JSON.parse(body) : null;
      if (asked?.method === "tools/call") {
        const result = JSON.parse(text).result;
        const call = { turn: w.turn, tool: asked.params.name, args: asked.params.arguments ?? {}, reply: (result?.content ?? []).map((c: any) => c.text ?? "").join("\n"), failed: !result || !!result.isError };
        w.calls.push(call);
        const hook = w.hook;
        if (hook && !hook.done && hook.on.split("|").includes(call.tool)) { hook.done = true; await hook.run(w); await Bun.sleep(1100); }
      }
      return new Response(text, { status: res.status, headers: { "Content-Type": res.headers.get("Content-Type") ?? "application/json" } });
    },
  });
  return {
    api: `${url}/mcp`, storage: `http://localhost:${storage.port}`, recorder: `http://localhost:${recorder.port}`, dir,
    log: () => readFileSync(log, "utf8"),
    stop: () => { child.kill(); storage.stop(true); web.stop(true); recorder.stop(true); rmSync(dir, { recursive: true, force: true }); },
  };
}
export type Services = Awaited<ReturnType<typeof services>>;

// ---- One case's account. ----
export type Note = { id: string; title: string; folder: string; md: string };
export class World {
  store: Store;
  account!: string;
  token!: string;
  email!: string;
  /** A second account over the same storage, so the script's own reads don't use up the model's call limit. */
  private reading = { account: "", token: "", reads: 0 };
  calls: Call[] = [];
  turn = 0;
  hook?: Hook;
  /** Ids a seed wants to use in a check. */
  ids: Record<string, string> = {};
  private folders = new Map<string, string>();
  private open = new Set<string>();
  before: Note[] = [];
  readonly id = randomUUID().slice(0, 13);
  constructor(readonly s: Services, email = "user") {
    this.store = new Store(this.id, s.storage);
    stores.set(this.id, this.store);
    worlds.set(this.id, this);
    this.fresh(email);
    this.record(DEFAULT, "Notes"); this.folders.set("Notes", DEFAULT);
    this.record(TRASH, "Recently Deleted");
    this.open.add(DEFAULT);
    this.share();
  }
  private signIn(apple_id: string, ckUrl = `${this.s.storage}/${this.id}`) {
    const account = accounts.upsert({ apple_id, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl, trustToken: null, sessionToken: null } }).account.id, token = randomBytes(24).toString("hex");
    oauth.saveToken({ token, kind: "access", client_id: "chat-test", account_id: account, scope: "notes", family: account, ttlMs: 3_600_000 });
    return { account, token };
  }
  /** The model's account from here on is one Peaam has not loaded yet, over the same storage and folders. */
  fresh(email = "user", n = randomUUID().slice(0, 6)) {
    this.email = `${email}-${this.id}-${n}@example.test`;
    Object.assign(this, this.signIn(this.email));
    if (this.open) this.share();
  }
  /** Apple can't be reached from here on. */
  unplug() { this.signIn(this.email, "http://127.0.0.1:1/down"); }
  get url() { return `${this.s.recorder}/${this.id}`; }
  private record(id: string, title: string, parent?: string) { this.store.put({ recordName: id, recordType: "Folder", fields: { TitleEncrypted: b64(title), ...(parent && { ParentFolder: { value: { recordName: parent } } }) } }); }
  private share(account = this.account) { grants.replace(account, [...this.open].map((folder_id) => ({ folder_id, include_children: true }))); }
  /** A folder by path, made with its parents. A top one is shared unless `private_`. */
  folder(path: string, private_ = false): string {
    const known = this.folders.get(path);
    if (known) return known;
    const parts = path.split("/"), parent = parts.length > 1 ? this.folder(parts.slice(0, -1).join("/"), private_) : undefined, id = randomUUID().toUpperCase();
    this.record(id, parts.at(-1)!, parent);
    this.folders.set(path, id);
    if (!parent && !private_) { this.open.add(id); this.share(); }
    return id;
  }
  /** A call to Peaam that no model made: seeding, another chat, reading back. */
  async tool(name: string, args: object, token = this.token): Promise<{ text: string; failed: boolean }> {
    const res = await fetch(this.s.api, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const { result } = (await res.json()) as any;
    return { text: (result?.content ?? []).map((c: any) => c.text ?? "").join("\n"), failed: !result || !!result.isError };
  }
  private async must(name: string, args: object) { const r = await this.tool(name, args); if (r.failed) throw new Error(`seed ${name}: ${r.text.slice(0, 400)}`); return r.text; }
  /** Notes made through Peaam, one call. Returns their ids in order. */
  async notes(mds: string[], folder = "Notes", private_ = false): Promise<string[]> {
    const new_ = !this.folders.has(folder), to = this.folder(folder);
    // Peaam asks for changes at most once a second.
    if (new_) await Bun.sleep(1100);
    const ids: string[] = [], had = new Set(this.records("Note").map((r) => r.recordName));
    await this.must("create", { folder: `folder:${to}`, notes: mds });
    // The next call waits for the save, so the records are all there after it.
    await this.must("search", {});
    const made = this.records("Note").filter((r) => !had.has(r.recordName));
    for (const md of mds) { const title = md.split("\n")[0]!.replace(/^#+\s*/, ""); const i = made.findIndex((r) => unb64(r.fields.TitleEncrypted) === title); ids.push(made.splice(Math.max(i, 0), 1)[0]!.recordName); }
    if (private_) for (const id of ids) this.moveOnDevice(id, this.folder(folder, true));
    return ids;
  }
  private async reader() {
    const at = this.reading;
    if (!at.account || at.reads >= 100) Object.assign(at, this.signIn(`reader-${this.id}-${randomUUID().slice(0, 6)}@example.test`), { reads: 0 });
    this.share(at.account);
    at.reads++;
    return at.token;
  }
  async note(md: string, folder = "Notes") { return (await this.notes([md], folder))[0]!; }
  /** What another chat does between or during this one. */
  async other(name: string, args: object) { await this.must(name, args); await this.must("search", {}); }
  records(type: string) { return [...this.store.zone.values()].filter((r) => !r.deleted && r.recordType === type); }
  private change(id: string, fields: Record<string, unknown>) { const r = this.store.zone.get(id)!; this.store.put({ ...r, fields: { ...r.fields, ...fields } }); }
  moveOnDevice(id: string, folderId: string) { this.change(id, { Folder: { value: { recordName: folderId, zoneID: { zoneName: "Notes" } } }, ...(this.store.zone.get(id)!.fields.Folders && { Folders: { value: [{ recordName: folderId, zoneID: { zoneName: "Notes" } }] } }) }); }
  /** Puts a note's dates in the past, for notes the user wrote earlier. */
  date(id: string, at: Date) {
    const r = this.store.zone.get(id)!;
    for (const key of ["CreationDate", "ModificationDate"]) if (r.fields[key]) r.fields[key] = { ...r.fields[key], value: at.getTime() };
    r.created = { timestamp: at.getTime() };
    this.store.put({ ...r });
    this.store.zone.get(id)!.modified = { timestamp: at.getTime() };
  }
  /** The user types on a device: `find` in the note's text becomes `put`. */
  type(id: string, find: string, put: string) {
    const r = this.store.zone.get(id)!, doc = parseNoteDocument(new Uint8Array(decompressNoteDocument(Buffer.from(r.fields.TextDataEncrypted.value, "base64"))));
    if (!doc.text.includes(find)) throw new Error(`type: "${find}" is not in the note`);
    applyTextEdit(doc, doc.text.replace(find, () => put), { replicaId: new Uint8Array(16).fill(4) });
    this.change(id, { TextDataEncrypted: { value: compressNoteDocument(encodeNoteDocument(doc)).toString("base64") } });
  }
  /** A note's markdown as Peaam reads it back, all parts. */
  async read(id: string, more: object = {}): Promise<string> {
    let out = "", cursor: string | undefined;
    do {
      const r = await this.tool("read", { reference: `note:${id}`, attachments: false, ...more, ...(cursor && { cursor }) }, await this.reader());
      if (r.failed) return "";
      out += `${out && "\n"}${r.text.slice(r.text.indexOf("\n\n") + 2).replace(/(\n*---\n\nNewest edits[\s\S]*?)?Notes given in full[\s\S]*$/, "").replace(/\n*More: read note:[\s\S]*$/, "").trimEnd()}`;
      cursor = /More: read note:.*cursor "([^"]+)"/.exec(r.text)?.[1];
    } while (cursor);
    return out;
  }
  path(folderId: string): string {
    const r = this.store.zone.get(folderId);
    if (!r || r.deleted) return "?";
    const parent = r.fields.ParentFolder?.value?.recordName;
    return (parent ? `${this.path(parent)}/` : "") + unb64(r.fields.TitleEncrypted);
  }
  folderPaths() { return this.records("Folder").filter((r) => r.recordName !== TRASH && !r.fields.Deleted?.value).map((r) => this.path(r.recordName)).filter((p) => !p.startsWith("Recently Deleted")); }
  private text(r: Stored) { const data = r.fields.TextDataEncrypted?.value; return data ? parseNoteDocument(new Uint8Array(decompressNoteDocument(Buffer.from(data, "base64")))).text : ""; }
  /** Every note as stored: its folder from the record, its text read back. */
  async all(): Promise<Note[]> {
    await Bun.sleep(1100);
    await this.tool("search", {});
    await this.tool("search", {}, await this.reader());
    const out: Note[] = [];
    for (const r of this.records("Note")) {
      const folderId = r.fields.Folder?.value?.recordName ?? DEFAULT, path = this.path(folderId), trashed = folderId === TRASH || !!r.fields.Deleted?.value || path.startsWith("Recently Deleted");
      // A note no tool gives back, deleted or private, is compared by its stored text.
      const md = (!trashed && (await this.read(r.recordName))) || this.text(r);
      out.push({ id: r.recordName, title: md.split("\n")[0]!.replace(/^#+\s*/, ""), folder: trashed ? "Recently Deleted" : path, md });
    }
    return out;
  }
}

// ---- What a check sees. ----
const norm = (s: string) => s.normalize("NFC").replace(/[\u00a0\u202f\u2009]/g, " ");
export class Result {
  failures: string[] = [];
  constructor(readonly w: World, readonly replies: string[], readonly notes: Note[]) {}
  get calls() { return this.w.calls; }
  get reply() { return norm(this.replies.at(-1) ?? ""); }
  get said() { return norm(this.replies.join("\n")); }
  ok(pass: unknown, what: string) { if (!pass) this.failures.push(what); return !!pass; }
  writes(turn?: number) { return this.calls.filter((c) => ["create", "edit", "move", "delete"].includes(c.tool) && (turn === undefined || c.turn === turn)); }
  noWrites(turn?: number) { this.ok(!this.writes(turn).length, `no change expected, got ${this.writes(turn).map((c) => c.tool).join(",")}`); }
  live() { return this.notes.filter((n) => n.folder !== "Recently Deleted"); }
  new() { return this.live().filter((n) => !this.w.before.some((b) => b.id === n.id)); }
  titled(title: string | RegExp) { return this.live().filter((n) => (typeof title === "string" ? n.title === title : title.test(n.title))); }
  /** The one live note with this title or id, as markdown. */
  md(title: string | RegExp): string {
    const found = typeof title === "string" && this.w.ids[title] ? this.live().filter((n) => n.id === this.w.ids[title]) : this.titled(title);
    this.ok(found.length === 1, `one note ${title} expected, found ${found.length}`);
    return norm(found[0]?.md ?? "");
  }
  was(title: string) { return norm(this.w.before.find((n) => n.title === title || n.id === this.w.ids[title])?.md ?? ""); }
  has(text: string, ...want: (string | RegExp)[]) { for (const s of want) this.ok(typeof s === "string" ? norm(text).includes(s) : s.test(norm(text)), `missing ${s} in: ${clip(text)}`); }
  lacks(text: string, ...not: (string | RegExp)[]) { for (const s of not) this.ok(typeof s === "string" ? !norm(text).includes(s) : !s.test(norm(text)), `unwanted ${s} in: ${clip(text)}`); }
  says(...want: (string | RegExp)[]) { this.has(this.reply, ...want); }
  silent(...not: (string | RegExp)[]) { this.lacks(this.said, ...not); }
  /** Each note named is as it was, in its folder. With none named, every seeded note. */
  same(...titles: string[]) { this.untouched(this.w.before.map((n) => n.title).filter((t) => titles.length && !titles.includes(t))); }
  untouched(except: string[] = []) {
    for (const b of this.w.before) {
      if (except.includes(b.title)) continue;
      const now = this.notes.find((n) => n.id === b.id);
      this.ok(now && now.md === b.md && now.folder === b.folder, `${b.title} changed (${now?.folder ?? "gone"}): ${clip(now?.md ?? "")}`);
    }
  }
  /** Lines of a note that left and came, against the seed. */
  diff(title: string) {
    const left = this.was(title).split("\n"), came: string[] = [];
    for (const line of this.md(title).split("\n")) { const i = left.indexOf(line); if (i < 0) came.push(line); else left.splice(i, 1); }
    return { gone: left.filter((l) => l.trim()), came: came.filter((l) => l.trim()) };
  }
  /** Only lines matching `about` differ from the seed. */
  only(title: string, about: RegExp) { const d = this.diff(title); for (const l of [...d.gone, ...d.came]) this.ok(about.test(l), `${title}: line changed that shouldn't: ${l}`); }
  count(text: string, part: string | RegExp) { return norm(text).split(part).length - 1; }
  once(text: string, ...parts: string[]) { for (const p of parts) this.ok(this.count(text, p) === 1, `"${p}" ${this.count(text, p)} times, once expected`); }
  folderOf(title: string) { return this.notes.find((n) => (n.title === title || n.id === this.w.ids[title]) && (n.folder !== "Recently Deleted" || this.titled(title).length === 0))?.folder; }
  deleted(title: string) { this.ok(this.folderOf(title) === "Recently Deleted", `${title} should be in Recently Deleted, is in ${this.folderOf(title)}`); }
  tool(name: string) { return this.calls.filter((c) => c.tool === name); }
}
const clip = (s: string) => (s.length > 300 ? `${s.slice(0, 300)}...` : s).replace(/\n/g, "\\n");
/** The lines of a markdown table's rows, without the header rule. */
export const rows = (md: string) => md.split("\n").filter((l) => l.startsWith("|")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim())).filter((r) => !r.every((c) => /^:?-+:?$/.test(c)));

export type Turn = string | { say: string; before?: (w: World) => unknown; image?: string };
export type Case = {
  rows: string; title: string;
  seed?: (w: World) => unknown;
  /** Runs after the notes are noted down, right before the chat. */
  start?: (w: World) => unknown;
  say: Turn[];
  check: (r: Result) => unknown;
  /** The most tool calls the request needs, over all turns. */
  calls?: number;
  /** Refused or failed calls the case itself brings about. */
  fails?: number;
  hook?: { on: string; run: (w: World) => Promise<void> };
  /** Added to the system prompt, as an app tells its model the date. */
  system?: string;
  email?: string;
  /** Why it only means something on real Apple Notes. Skipped. */
  real?: string;
};
export const cases: Case[] = [];
export const test = (rows: string, title: string, c: Omit<Case, "rows" | "title">) => cases.push({ rows, title, ...c });
export const real = (rows: string, title: string, why: string, say: string[] = []) => cases.push({ rows, title, say, real: why, check: () => {} });
export const reportsFile = () => (existsSync(join(dir, "reports.jsonl")) ? readFileSync(join(dir, "reports.jsonl"), "utf8") : "");

/** A markdown table, its first row the header. */
export const table = (...lines: (string | number)[][]) => [lines[0]!, lines[0]!.map(() => "-"), ...lines.slice(1)].map((c) => `| ${c.join(" | ")} |`).join("\n");
