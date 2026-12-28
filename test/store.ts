// A store in memory that stands in for one account's storage at Apple, and the AI's tools on it.
import { afterAll, beforeAll, spyOn } from "bun:test";
import { gzipSync } from "node:zlib";
import { buildInitialNoteDocument, encodeNoteDocument } from "../src/apple/codec/noteDocument";
import { handleMcp } from "../src/mcp";
import { accounts, grants } from "../src/store";

export type Stored = { recordName: string; recordType: string; recordChangeTag: string; fields: Record<string, any> };
export const real = globalThis.fetch, APPLE = "https://loading.test";
/** One account's records. Its change feed gives those up to `upTo`, and waits for `release` to go on. */
export class Store {
  records = new Map<string, Stored>();
  last = 0;
  upTo = Infinity;
  delay = 0;
  private gate = Promise.withResolvers<void>();
  put(r: Omit<Stored, "recordChangeTag">) { const now = { ...r, recordChangeTag: String(++this.last) }; this.records.set(r.recordName, now); return now; }
  release(upTo = Infinity) { this.upTo = upTo; this.gate.resolve(); this.gate = Promise.withResolvers(); }
  folder(name: string, parent?: string, id = name) { this.put({ recordName: id, recordType: "Folder", fields: { TitleEncrypted: { value: Buffer.from(name).toString("base64") }, ...(parent && { ParentFolder: { value: { recordName: parent } } }) } }); }
  /** A note written on a phone. */
  note(folder: string, title: string, body: string, modified = Date.parse("2026-01-01T00:00:00Z")) {
    const id = crypto.randomUUID().toUpperCase(), text = (t: string) => ({ value: Buffer.from(t).toString("base64") }), ref = { recordName: folder };
    this.put({ recordName: id, recordType: "Note", fields: { TitleEncrypted: text(title), SnippetEncrypted: text(body), TextDataEncrypted: { value: gzipSync(encodeNoteDocument(buildInitialNoteDocument(`${title}\n${body}`, new Uint8Array(16).fill(4)))).toString("base64") }, Folder: { value: ref }, Folders: { value: [ref] }, CreationDate: { value: modified }, ModificationDate: { value: modified }, Deleted: { value: 0 } } });
    return id;
  }
  of(type: string) { return [...this.records.values()].filter((r) => r.recordType === type); }
  async answer(operation: string, body: any): Promise<unknown> {
    if (this.delay) await new Promise((done) => setTimeout(done, this.delay));
    if (operation === "records/lookup") return { records: body.records.map(({ recordName }: Stored) => this.records.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) };
    if (operation === "assets/upload") return { tokens: body.tokens.map((t: object) => ({ ...t, url: `${APPLE}/upload` })) };
    if (operation === "records/modify") return { records: body.operations.map(({ record }: { record: Stored }) => this.put(record)) };
    const since = Number(body.zones[0].syncToken ?? 0);
    while (since >= this.upTo) await this.gate.promise;
    const to = Math.min(this.upTo, this.last);
    return { zones: [{ records: [...this.records.values()].filter((r) => Number(r.recordChangeTag) > since && Number(r.recordChangeTag) <= to), syncToken: String(to), moreComing: to < this.last }] };
  }
}
export const stores = new Map<string, Store>();
/** A signed-in account with its own records, the folders it shares, and the AI's tools on it. */
export function account(name: string, shared: string[]) {
  const store = new Store();
  stores.set(name, store);
  for (const [folder, parent] of [["Projects"], ["Ideas"], ["Secret"]] as [string, string?][]) store.folder(folder, parent);
  const id = accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/${name}`, trustToken: null, sessionToken: null } }).account.id;
  grants.replace(id, shared.map((folder_id) => ({ folder_id, include_children: true })));
  const ask = async (method: string, params: object) => ((await (await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }), id)).json()) as any).result;
  const call = async (tool: string, args: object) => JSON.stringify(await ask("tools/call", { name: tool, arguments: args }));
  return { id, store, ask, call };
}
export const noteIn = (reply: string) => `note:${/note:([0-9A-F-]{36})/.exec(reply)![1]}`;

export const sleep = Bun.sleep;
export const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Each file using the store calls this once: Apple's addresses answer from it, and a call's wait for a large account takes a tenth of its time. */
export function useStore() {
  let wait: ReturnType<typeof spyOn>;
  beforeAll(() => {
    wait = spyOn(Bun, "sleep").mockImplementation((ms) => sleep(Number(ms) / 10));
    globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
      if (String(url) === `${APPLE}/upload`) return Response.json({ singleFile: { receipt: "r", fileChecksum: "c", size: 1 } });
      if (!String(url).startsWith(APPLE)) return real(url, init);
      return Response.json(await stores.get(new URL(String(url)).pathname.split("/")[1]!)!.answer(/private\/([^?]+)/.exec(String(url))![1]!, JSON.parse(String(init!.body))));
    }, { preconnect: real.preconnect });
  });
  afterAll(() => { wait.mockRestore(); for (const s of stores.values()) s.release(); globalThis.fetch = real; });
}
