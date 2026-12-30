// A note made by hand on Apple devices, read through the tools and compared with what Peaam writes. It is the user's own, so it stays in data/, out of the repository, and without it these tests are skipped. Run: bun test test/device.test.ts
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { parseTableDocument, showCellEmbeds, type FormattedCell } from "../src/apple/codec/decodeTableRecord";
import { reconcileNoteFormat } from "../src/apple/codec/formatReconcile";
import { applyTextEdit, buildInitialNoteDocument, encodeNoteDocument, parseNoteDocument, type NoteDocument } from "../src/apple/codec/noteDocument";
import { decompressNoteDocument } from "../src/apple/codec/noteText";
import { DIVIDER_UTI, HASHTAG_UTI, kindOf, LINK_UTI, MATH_RESULT_UTI, TABLE_UTI, URL_PREVIEW_UTI } from "../src/apple/codec/uti";
import { draft, standing, type Draft } from "../src/core/draft";
import { fromMarkdown } from "../src/core/edit";
import { loadIndex } from "../src/core/index";
import { currentGrid, decode, fileKey, slotsByParagraph, type Decoded } from "../src/core/note";
import { changedLines } from "../src/core/notes";
import { draftContext } from "../src/core/plan";
import { handleMcp } from "../src/mcp";
import { accounts, grants, kept } from "../src/store";

const FILE = join(import.meta.dir, "../data/device-note.json"), PEAAM = new Uint8Array(16).fill(3);

/** A table's cells, each letter with its style. Spaces at the end of a cell and the style of a line break show nowhere. */
const cellsOf = (grid: FormattedCell[][], embedText: (id: string) => string) => showCellEmbeds(grid, embedText).map((row) => row.map(({ text, spans }) => {
  const styles = spans.flatMap(({ length, ...style }) => new Array(length).fill(JSON.stringify(style)));
  return text.trimEnd().split("").map((c, i) => (c === "\n" ? c : [c, styles[i]]));
}));
// What each thing AI writes becomes in Apple Notes.
const HELD: Record<string, string> = { address: URL_PREVIEW_UTI, link: LINK_UTI, tag: HASHTAG_UTI, divider: DIVIDER_UTI };

const open = (bytes: Buffer) => parseNoteDocument(new Uint8Array(decompressNoteDocument(bytes)));
/** Each line with the style of each of its letters, without times and line ids, which an edit may renew. Without `exact`, what differs in every note or means the same is left out too: other ids, and values Notes assumes when none is stored. */
const stored = (doc: NoteDocument, exact = false) => {
  const same = (key: string, v: unknown) => ["todoUUID", "attachmentInfo"].includes(key) || (["alignment", "fontHints"].includes(key) && !v) || (["writingDirection", "startingListItemNumber"].includes(key) && v === 1);
  const styles = doc.attributeRuns.flatMap((run) => {
    const style = JSON.stringify(run, (key, v) => (["length", "timestamp", "uuid", "$typeName", "$unknown"].includes(key) || (!exact && same(key, v)) ? undefined : typeof v === "bigint" ? String(v) : v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v)).replace(/"paragraphStyle":\{\},?/, exact ? "$&" : "");
    return new Array<string>(run.length).fill(style);
  });
  let at = 0;
  return doc.text.split("\n").map((text) => { const from = at; at += text.length + 1; return { text, styles: styles.slice(from, at - 1) }; });
};

type Line = { text: string; styles: string[] };
/** A line's paragraph style, its styles without repeats, and the styles of one word in it. */
const para = (line: Line) => (JSON.parse(line.styles[0] ?? "{}").paragraphStyle ?? {}) as Record<string, any>;
const look = (line: Line) => [...new Set(line.styles)];
const part = (line: Line, words: string, at = line.text.indexOf(words)) => line.styles.slice(at, at + words.length);

describe.skipIf(!existsSync(FILE))("a note from a device", () => {
  const load = async () => {
    const saved = JSON.parse(readFileSync(FILE, "utf8"));
    const { id } = accounts.upsert({ apple_id: "device@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account, index = loadIndex(id);
    Object.assign(index, { owner: saved.owner, ready: true, syncedAt: Date.now() });
    // Every record and drawing it needs is in the file, so a request to Apple fails the test.
    const client = { accountId: id, lookup: (ids: string[]) => { throw new Error(`Asked Apple for ${ids}`); } } as any, related = new Map<string, any>(saved.related);
    for (const [name, data] of Object.entries<string>(saved.files)) { const [att, field] = name.split(":"), key = fileKey(related.get(att!)?.fields); if (field === "PaperDatabase" && key) kept.put(id, key, data); }
    const note = await decode(client, index, saved.record, related);
    const context = (d?: Decoded) => Object.assign(draftContext(client, index, new Set(), d), { link: async (raw: string) => ({ id: "x", title: raw, owner: saved.owner }) });
    return { note, context, bytes: Buffer.from(saved.record.fields.TextDataEncrypted.value, "base64") };
  };
  const style = (doc: NoteDocument, drafts: Draft[], lines?: ReturnType<typeof changedLines>) => { const done = reconcileNoteFormat(doc, standing(drafts), PEAAM, lines?.fresh, lines?.touched); if (!done.ok) throw new Error(JSON.stringify(done)); return parseNoteDocument(encodeNoteDocument(doc)); };
  const textOf = (drafts: Draft[]) => standing(drafts).map((p) => p.text).join("\n");

  test("reads whole, each drawing as a file with its picture, and takes an edit", async () => {
    const saved = JSON.parse(readFileSync(FILE, "utf8")), APPLE = "https://device.test", real = globalThis.fetch;
    // Apple's storage in memory: the note, what it holds, and its folder, handed out and saved as they are.
    const folder = saved.record.fields.Folder.value.recordName as string;
    const zone = new Map<string, any>([...saved.related.filter(([, r]: [string, unknown]) => r), [saved.record.recordName, saved.record], [folder, { recordName: folder, recordType: "Folder", recordChangeTag: "1", fields: { TitleEncrypted: { value: Buffer.from("Device").toString("base64") } } }]]);
    const { id } = accounts.upsert({ apple_id: "reader@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: APPLE, trustToken: null, sessionToken: null } }).account;
    grants.replace(id, [{ folder_id: folder, include_children: true }]);
    kept.put(id, "owner", saved.owner);
    // Each stored file downloads from an address of its own.
    for (const name of Object.keys(saved.files)) { const [att, field] = name.split(":"); zone.get(att!).fields[field!].value.downloadURL = `${APPLE}/file/${name}`; }
    globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
      if (!String(url).startsWith(APPLE)) return real(url, init);
      const file = String(url).split("/file/")[1];
      if (file) return new Response(Buffer.from(saved.files[decodeURIComponent(file)], "base64"));
      const operation = /private\/([^?]+)/.exec(String(url))![1]!, body = JSON.parse(String(init!.body));
      if (operation === "records/lookup") return Response.json({ records: body.records.flatMap((r: { recordName: string }) => zone.get(r.recordName) ?? []) });
      if (operation === "records/modify") return Response.json({ records: body.operations.map(({ record }: any) => { const now = { ...zone.get(record.recordName), ...record, fields: { ...zone.get(record.recordName)?.fields, ...record.fields }, recordChangeTag: `${zone.get(record.recordName)?.recordChangeTag}+` }; zone.set(record.recordName, now); return now; }) });
      return Response.json({ zones: [{ records: body.zones[0].syncToken ? [] : [...zone.values()], syncToken: "1", moreComing: false }] });
    }, { preconnect: real.preconnect });
    try {
      const call = async (name: string, args: object) => ((await (await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), id)).json()) as any).result as { isError?: boolean; content: { type: string; text?: string }[] };
      const reference = `note:${saved.record.recordName}`, read = await call("read", { reference }), said = read.content.map((c) => c.text ?? "").join("\n"), own = /^reference: (\S+)$/m.exec(said)![1]!;
      expect(read.isError).toBeFalsy();
      // Every word typed on the device, in the note or in a table.
      const typed = parseNoteDocument(new Uint8Array(decompressNoteDocument(Buffer.from(saved.record.fields.TextDataEncrypted.value, "base64")))).text;
      const words = [...new Set(typed.replaceAll("\uFFFC", " ").match(/\p{L}{3,}/gu))];
      expect(words.length).toBeGreaterThan(20);
      expect(words.filter((w) => !said.includes(w))).toEqual([]);
      const drawings = [...zone.values()].filter((r) => r.recordType === "Attachment" && kindOf(r.fields.UTI?.value) === "drawing");
      expect(drawings.length).toBeGreaterThan(0);
      for (const drawing of drawings) expect(said).toContain(drawing.recordName);
      // Each drawing's picture comes right after the line that names its file, and no other picture comes.
      for (const drawing of drawings) expect(read.content[read.content.findIndex((c) => /^\s*File \d+ of/.test(c.text ?? "") && c.text!.includes(`(attachment:${drawing.recordName})`)) + 1]?.type).toBe("image");
      expect(read.content.filter((c) => c.type === "image").length).toBe(drawings.length);
      const lines = () => stored(open(Buffer.from(zone.get(saved.record.recordName).fields.TextDataEncrypted.value, "base64")), true), before = lines();
      const edit = await call("edit", { reference: own, edits: [{ new: "Added after reading" }] });
      expect(edit.isError).toBeFalsy();
      // The new line is added at the end as plain text, and every other line stays as it was.
      const after = lines(), added = after.at(-2)!;
      expect([added.text, look(added)]).toEqual(["Added after reading", ['{"paragraphStyle":{"writingDirection":1}}']]);
      expect(after.toSpliced(-2, 1)).toEqual(before);
      // Read again, the text is the first reading's with that line at its end.
      const body = (reply: typeof read) => reply.content[0]!.text!.replace(/^modified: .*$/m, "").trimEnd();
      expect(body(await call("read", { reference: own }))).toBe(`${body(read)}\nAdded after reading`);
    } finally { globalThis.fetch = real; }
  }, 30_000);
  test("written from scratch, it is stored as the device stored it", async () => {
    const { note, context, bytes } = await load();
    const drafts = await draft([], fromMarkdown(note.markdown).split("\n"), context());
    const made = stored(style(buildInitialNoteDocument(textOf(drafts), PEAAM), drafts)), was = stored(open(bytes)), slots = slotsByParagraph(note.classified.format!);
    expect(made.length).toBe(was.length);
    const seen = (grid: FormattedCell[][]) => cellsOf(grid, (id) => note.cellText.get(id) ?? "");
    was.forEach((line, i) => {
      const uses = drafts[i]!.uses, held = slots[i]!.map((s) => note.classified.embedSlots[s]!).flatMap((s) => (s.kind === "attachment" && s.ref.typeUti !== MATH_RESULT_UTI ? [s.ref] : []));
      // Tags, links, cards, tables and files, each in its place.
      expect(uses.map((use) => (use.kind === "table" ? seen(use.grid) : use.kind === "file" ? use.id : HELD[use.kind]))).toEqual(held.map((ref) => (ref.typeUti === TABLE_UTI ? seen(currentGrid(note.attachmentRecords.get(ref.attachmentIdentifier))) : Object.values(HELD).includes(ref.typeUti) ? ref.typeUti : ref.attachmentIdentifier)));
      // A device's math answer is an object, and Peaam saves math as typed (mcp.md).
      if (slots[i]!.some((s) => { const slot = note.classified.embedSlots[s]!; return slot.kind === "attachment" && slot.ref.typeUti === MATH_RESULT_UTI; })) return;
      const text = line.text.trimEnd();
      // Bold or italic on a space shows nowhere.
      const shown = (styles: string[]) => styles.map((v, k) => (text[k] === " " ? v.replace(/,?"fontHints":\d/, "").replace("{,", "{") : v));
      expect({ line: i, text: made[i]!.text, styles: shown(made[i]!.styles) }).toEqual({ line: i, text, styles: shown(line.styles.slice(0, text.length)) });
    });
  });
  test("lines share a paragraph id wherever the device's share one, written from scratch or edited, so a device has nothing to regroup", async () => {
    const { note, context, bytes } = await load();
    // The paragraph id of each line's line break.
    const ids = (doc: NoteDocument) => {
      let end = -1;
      return doc.text.split("\n").slice(0, -1).map((line) => {
        end += line.length + 1;
        let pos = 0;
        return Buffer.from(doc.attributeRuns.find((r) => (pos += r.length) > end)!.paragraphStyle?.uuid ?? []).toString("hex");
      });
    };
    // The lines that share the id of the line above.
    const joined = (doc: NoteDocument) => ids(doc).flatMap((id, i, all) => (i && id && id === all[i - 1] ? [i] : []));
    const was = joined(open(bytes));
    expect(was.length).toBeGreaterThan(10);
    const drafts = await draft([], fromMarkdown(note.markdown).split("\n"), context());
    expect(was.filter((i) => !joined(style(buildInitialNoteDocument(textOf(drafts), PEAAM), drafts)).includes(i))).toEqual([]);
    // A heading between two plain lines made plain: the three become one plain run with one id.
    const format = note.classified.format!, plain = (i: number) => format[i]?.kind === "body" && !format[i]!.blockQuoteLevel && !format[i]!.indent && !format[i]!.text.includes("\uFFFC");
    const gap = format.findIndex((p, i) => p.kind === "heading" && plain(i - 1) && plain(i + 1));
    expect(gap).toBeGreaterThan(0);
    const { lines } = note.layout!, edited = await draft(lines, lines.map((l) => (l.para === gap ? "Between" : l.text)), context(note)), doc = open(bytes), old = doc.text;
    applyTextEdit(doc, textOf(edited), { replicaId: PEAAM });
    const now = ids(style(doc, edited, changedLines({ old, new: doc.text }, standing(edited))));
    expect(doc.text.split("\n")[gap]).toBe("Between");
    expect([now[gap], now[gap + 1]]).toEqual([now[gap - 1], now[gap - 1]]);
  });
  test("a changed line leaves every other line as the device stored it", async () => {
    const { note, context, bytes } = await load(), { lines } = note.layout!, was = stored(open(bytes), true);
    let tried = 0;
    for (const line of lines) {
      const i = line.para, p = i === null ? undefined : note.classified.format![i]!;
      if (i === null || !p?.text.trim() || p.text.includes("\uFFFC")) continue;
      // A word at the start, so the line's own first letter stays too.
      const drafts = await draft(lines, lines.map((l) => (l === line ? l.text.replace(p.text.trim().split(/\s/)[0]!, "Today $&") : l.text)), context(note)), doc = open(bytes), old = doc.text;
      applyTextEdit(doc, textOf(drafts), { replicaId: PEAAM });
      const now = stored(style(doc, drafts, changedLines({ old, new: doc.text }, standing(drafts))), true);
      expect(now[i]!.text).toContain("Today ");
      expect(now.toSpliced(i, 1)).toEqual(was.toSpliced(i, 1));
      tried++;
    }
    expect(tried).toBeGreaterThan(0);
  }, 60_000);
});

// What AI writes through the tools, stored beside the same thing in the device's note: each record, field and value.
describe.skipIf(!existsSync(FILE))("written through the tools, as a device writes it", () => {
  const APPLE = "https://made.device.test", FOLDER = "Device", online = globalThis.fetch;
  const stores = new Map<string, (path: string, body: any) => Promise<Response>>();
  beforeAll(() => {
    globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
      const [, name, path] = new RegExp(`^${APPLE}/([^/]+)/(.*)$`).exec(String(url)) ?? [];
      return name ? stores.get(name)!(path!, init?.body) : online(url, init);
    }, { preconnect: online.preconnect });
  });
  afterAll(() => { globalThis.fetch = online; });

  /** The device's note: its lines as stored, and its records. */
  const device = () => {
    const saved = JSON.parse(readFileSync(FILE, "utf8")), lines = stored(open(Buffer.from(saved.record.fields.TextDataEncrypted.value, "base64")));
    const records = [saved.record, ...saved.related.map(([, r]: [string, any]) => r).filter(Boolean)] as any[];
    /** The lines under a heading up to the next one, in the groups empty lines part them into. */
    const under = (heading: string) => {
      const from = lines.findIndex((l) => l.text.trim() === heading) + 1, groups: Line[][] = [[]];
      expect(from).toBeGreaterThan(0);
      for (const line of lines.slice(from)) {
        if (para(line).style === 1) break;
        if (line.text.trim()) groups.at(-1)!.push(line);
        else if (groups.at(-1)!.length) groups.push([]);
      }
      return groups;
    };
    const one = (found: (line: Line) => boolean) => { const line = lines.find(found); expect(line).toBeDefined(); return line!; };
    return { saved, lines, records, under, one };
  };

  /** An account whose records and files are saved and handed back as they are, with one shared folder. */
  const account = (owner: string) => {
    const name = randomUUID().slice(0, 13), zone = new Map<string, any>(), files: Uint8Array[] = [];
    let seq = 0;
    const put = (r: any) => {
      for (const f of Object.values<any>(r.fields)) if (f?.value?.receipt) f.type = "ASSETID";
      const now = { ...r, recordChangeTag: String(++seq), seq };
      zone.set(r.recordName, now);
      return now;
    };
    const asset = (bytes: Uint8Array) => { const n = files.push(bytes) - 1; return { receipt: `r${n}`, downloadURL: `${APPLE}/${name}/file/${n}`, size: bytes.length, fileChecksum: `c${n}` }; };
    stores.set(name, async (path, body) => {
      if (path.startsWith("file/")) return new Response(files[Number(path.slice(5))] as Uint8Array<ArrayBuffer>);
      if (path === "upload") return Response.json({ singleFile: asset(new Uint8Array(await new Response(body).arrayBuffer())) });
      const sent = JSON.parse(String(body)), op = /private\/([^?]+)/.exec(path)![1];
      if (op === "records/lookup") return Response.json({ records: sent.records.map(({ recordName }: any) => zone.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) });
      if (op === "records/modify") return Response.json({ records: sent.operations.map(({ record }: any) => put({ ...record, fields: { ...zone.get(record.recordName)?.fields, ...record.fields } })) });
      if (op === "assets/upload") return Response.json({ tokens: sent.tokens.map((t: object) => ({ ...t, url: `${APPLE}/${name}/upload` })) });
      if (op === "changes/zone") return Response.json({ zones: [{ records: [...zone.values()].filter((r) => r.seq > Number(sent.zones[0].syncToken ?? 0)), syncToken: String(seq), moreComing: false }] });
      return new Response(`The store has no ${op}`, { status: 500 });
    });
    const id = accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/${name}`, trustToken: null, sessionToken: null } }).account.id;
    grants.replace(id, [{ folder_id: FOLDER, include_children: true }]);
    kept.put(id, "owner", owner);
    put({ recordName: FOLDER, recordType: "Folder", fields: { TitleEncrypted: { value: Buffer.from(FOLDER).toString("base64") } } });
    const call = async (tool: string, args: object) => {
      const res = await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }) }), id);
      const { result } = (await res.json()) as { result: { isError?: boolean; content: { text?: string }[] } };
      const text = result.content.map((c) => c.text ?? "").join("\n");
      expect([tool, !!result.isError, text.slice(0, 300)]).toEqual([tool, false, text.slice(0, 300)]);
      return text;
    };
    /** Creates the note and waits until it is saved. */
    const make = async (markdown: string) => {
      const reference = `note:${/note:([0-9A-F-]{36})/.exec(await call("create", { folder: FOLDER, markdown }))?.[1]}`;
      await call("read", { reference, attachments: false });
      return reference;
    };
    const record = (reference: string) => zone.get(reference.slice(5));
    // A note's text ends with a newline, which leaves no line of its own.
    const doc = (reference: string) => open(Buffer.from(record(reference).fields.TextDataEncrypted.value, "base64"));
    const lines = (reference: string) => { const all = stored(doc(reference)); return all.at(-1)!.text ? all : all.slice(0, -1); };
    const of = (type: string, uti?: string) => [...zone.values()].filter((r) => r.recordType === type && (!uti || r.fields.UTI?.value === uti));
    const read = async (reference: string, more = {}) => call("read", { reference, attachments: false, ...more });
    const file = (value: { downloadURL: string }) => files[Number(value.downloadURL.split("/").pop())]!;
    return { call, make, record, doc, lines, of, read, file };
  };
  /** The paragraph style at each line's break, the only style an empty line has, and the last one of a full line. */
  const breaks = (doc: NoteDocument) => {
    const styles = doc.attributeRuns.flatMap((r) => new Array(r.length).fill(r.paragraphStyle));
    return doc.text.split("\n").reduce<{ at: number; all: (NoteDocument["attributeRuns"][number]["paragraphStyle"])[] }>((s, text) => ({ at: s.at + text.length + 1, all: [...s.all, styles[s.at + text.length]] }), { at: 0, all: [] }).all;
  };
  /** Each checklist line has an id of its own and so has its box, or a device takes two lines for one. */
  const ownIds = (doc: NoteDocument) => {
    const lines = breaks(doc).slice(1, -1), hex = (id?: Uint8Array) => Buffer.from(id ?? []).toString("hex");
    for (const ids of [lines.map((p) => hex(p?.uuid)), lines.map((p) => hex(p?.todo?.todoUUID))]) expect([ids.every((id) => id.length === 32), new Set(ids).size]).toEqual([true, lines.length]);
  };
  /** A record holds no field the device's records of its kind lack. A field sent empty stores nothing. */
  const deviceFields = (made: any, like: any[]) => {
    expect(like.length).toBeGreaterThan(0);
    const known = new Set(like.flatMap((r) => Object.keys(r.fields)));
    expect(Object.keys(made.fields).filter((f) => made.fields[f]?.value != null && !known.has(f))).toEqual([]);
  };
  const noteFields = (it: ReturnType<typeof account>, reference: string, dev: ReturnType<typeof device>) => deviceFields(it.record(reference), [dev.saved.record]);

  const LEVELS = [0, 1, 2, 3, 4, 5, 6, 7];
  const nested = (mark: string, label: string, levels = LEVELS) => levels.map((i) => `${"  ".repeat(i)}${mark} ${label} ${i + 1}`).join("\n");

  test("bullet, dashed, numbered and mixed lists keep every level as a device stores it (20.1)", async () => {
    const dev = device(), it = account(dev.saved.owner);
    const mixed = "- Bullet List 1\n  + Dashed List 2\n    1. Number List 3\n      - [ ] Checklist 4";
    const note = await it.make(["# Lists", "## Bullet", nested("-", "Bullet List"), "## Dashed", nested("+", "Bullet List"), "## Numbered", nested("1.", "Number List"), "## Mixed", mixed].join("\n"));
    const made = it.lines(note), at = (heading: string, n: number) => made.slice(made.findIndex((l) => l.text === heading) + 1).slice(0, n);
    for (const [heading, theirs, n] of [["Bullet", dev.under("Bullet lists")[1]!, 8], ["Dashed", dev.under("Dashed lists")[1]!, 8], ["Numbered", dev.under("Number lists")[1]!, 8], ["Mixed", dev.under("Mixed lists")[0]!, 4]] as const) {
      expect(theirs.length).toBe(n);
      expect([heading, at(heading, n).map(look)]).toEqual([heading, theirs.map(look)]);
    }
    for (const [heading, label] of [["Bullet", "Bullet List"], ["Dashed", "Bullet List"], ["Numbered", "Number List"]] as const) expect(at(heading, 8).map((l) => l.text)).toEqual(LEVELS.map((i) => `${label} ${i + 1}`));
    expect(at("Mixed", 4).map((l) => l.text)).toEqual(["Bullet List 1", "Dashed List 2", "Number List 3", "Checklist 4"]);
    noteFields(it, note, dev);
  });
  test("done checklist items are stored ticked as a device ticks them, written or ticked later (20.2)", async () => {
    const dev = device(), it = account(dev.saved.owner), theirs = dev.under("Checklists")[0]!;
    const done = theirs.map((l) => para(l).todo.done === 1), list = (ticked: boolean[]) => ticked.map((t, i) => `- [${t ? "x" : " "}] Checklist ${i + 1}`).join("\n");
    expect([done.length, done.includes(true), done.includes(false)]).toEqual([8, true, true]);
    const written = await it.make(`# Written\n${list(done)}`);
    expect(it.lines(written).slice(1).map(look)).toEqual(theirs.map(look));
    ownIds(it.doc(written));
    const later = await it.make(`# Later\n${list(done.map(() => false))}`);
    await it.call("edit", { reference: later, edits: done.flatMap((d, i) => (d ? [{ old: `- [ ] Checklist ${i + 1}`, new: `- [x] Checklist ${i + 1}` }] : [])) });
    await it.read(later);
    expect(it.lines(later).slice(1).map(look)).toEqual(theirs.map(look));
    ownIds(it.doc(later));
  });
  test("a checklist four levels deep becomes a numbered list and a checklist again, each stored as a device stores it (20.9)", async () => {
    const dev = device(), it = account(dev.saved.owner), checks = dev.under("Checklists")[1]!.slice(0, 4), numbers = dev.under("Number lists")[1]!.slice(0, 4);
    const list = checks.map((l, i) => `${"  ".repeat(i)}- [${para(l).todo.done ? "x" : " "}] Checklist ${i + 1}`).join("\n"), numbered = nested("1.", "Checklist", [0, 1, 2, 3]);
    expect([checks.map((l) => para(l).indent ?? 0), checks.map((l) => para(l).todo.done)]).toEqual([[0, 1, 2, 3], [0, 1, 0, 1]]);
    const note = await it.make(`# Packing\n${list}`), items = () => it.lines(note).slice(1);
    expect(items().map(look)).toEqual(checks.map(look));
    await it.call("edit", { reference: note, edits: [{ old: list, new: numbered }] });
    await it.read(note);
    expect(items().map(look)).toEqual(numbers.map(look));
    expect(items().map((l) => l.text)).toEqual(["Checklist 1", "Checklist 2", "Checklist 3", "Checklist 4"]);
    await it.call("edit", { reference: note, edits: [{ old: numbered, new: list }] });
    expect(await it.read(note)).toContain(list);
    expect(items().map((l) => l.text)).toEqual(["Checklist 1", "Checklist 2", "Checklist 3", "Checklist 4"]);
    expect(items().map(look)).toEqual(checks.map(look));
    ownIds(it.doc(note));
    noteFields(it, note, dev);
  });
  test("a code block is stored as a device stores code (20.5)", async () => {
    const dev = device(), it = account(dev.saved.owner), from = dev.lines.findIndex((l) => l.text === "Code"), theirs = dev.lines.slice(from + 1, from + 5);
    const code = theirs.map((l) => l.text).join("\n");
    expect([theirs.length, theirs.every((l) => !l.text || para(l).style === 4)]).toEqual([4, true]);
    const block = `\`\`\`\n${code}\n\`\`\``, note = await it.make(`# Code\n${block}`);
    expect(it.lines(note).slice(1)).toEqual(theirs);
    // An empty line of code is code too.
    const was = open(Buffer.from(dev.saved.record.fields.TextDataEncrypted.value, "base64")), empty = from + 3;
    expect([theirs[2]!.text, breaks(was)[empty]?.style]).toEqual(["", 4]);
    expect(breaks(it.doc(note))[3]?.style).toBe(4);
    expect(await it.read(note)).toContain(block);
    noteFields(it, note, dev);
  });
  test("a code block written with a language stores only the code, as a device does (20.5)", async () => {
    const dev = device(), it = account(dev.saved.owner), from = dev.lines.findIndex((l) => l.text === "Code"), theirs = dev.lines.slice(from + 1, from + 5);
    const code = theirs.map((l) => l.text).join("\n"), note = await it.make(`# Code\n\`\`\`ts\n${code}\n\`\`\``);
    expect(await it.read(note)).toContain(`\`\`\`\n${code}\n\`\`\``);
    expect(it.lines(note).slice(1)).toEqual(theirs);
  });
  test("headings, italic, strikethrough, underline and quote are each the device's style and read back the same (20.13)", async () => {
    const dev = device(), it = account(dev.saved.owner);
    const styled = "*italics* and <u>*underlined italics*</u>, ~~Struck~~ and <u>underline</u>";
    const markdown = ["# Title", "## Heading", "### Subheading", styled, "> Quote"].join("\n"), note = await it.make(markdown), made = it.lines(note);
    for (const [mine, theirs] of [["Title", "TItle"], ["Heading", "Heading"], ["Subheading", "Subheading"]]) expect([mine, look(made.find((l) => l.text === mine)!)]).toEqual([mine, look(dev.one((l) => l.text === theirs))]);
    const sentence = dev.one((l) => l.text.includes("underlined italics") && para(l).style === undefined && !para(l).blockQuoteLevel), mine = made.find((l) => l.text.startsWith("italics"))!;
    for (const word of ["italics", "underlined italics", "Struck"]) expect([word, part(mine, word)]).toEqual([word, part(sentence, word)]);
    expect(part(mine, "underline", mine.text.lastIndexOf("underline"))).toEqual(part(sentence, "underline", sentence.text.indexOf("underline ", sentence.text.indexOf("Struck and"))));
    expect(look(made.find((l) => l.text === "Quote")!)).toEqual(look(dev.one((l) => l.text === "Quote" && para(l).blockQuoteLevel === 1 && para(l).style === undefined)));
    expect(await it.read(note)).toContain(markdown);
    noteFields(it, note, dev);
  });
  test("indented lines are stored as the device stored them and read back the same (20.13)", async () => {
    const dev = device(), it = account(dev.saved.owner), theirs = dev.under("Indented text")[0]!;
    const markdown = LEVELS.map((i) => `${"  ".repeat(i)}Indent ${i + 1}`).join("\n"), note = await it.make(`# Indented\n${markdown}`);
    expect(theirs.length).toBe(8);
    expect(await it.read(note)).toContain(markdown);
    expect(it.lines(note).slice(1)).toEqual(theirs);
  });
  test("italic around underline is stored as the device's italic underline and reads back as both (20.13)", async () => {
    const dev = device(), it = account(dev.saved.owner), words = "underlined italics";
    const note = await it.make(`# Nested\n*<u>${words}</u>*`);
    const theirs = dev.one((l) => l.text.includes(words) && para(l).style === undefined && !para(l).blockQuoteLevel);
    expect(it.lines(note)[1]!.styles).toEqual(part(theirs, words));
    expect(await it.read(note)).toContain(`\n*<u>${words}</u>*\n`);
  });
  test("a divider is stored as a device stores one (20.13)", async () => {
    const dev = device(), it = account(dev.saved.owner), note = await it.make("# Divider\nAbove\n\n---\nBelow");
    const doc = open(Buffer.from(it.record(note).fields.TextDataEncrypted.value, "base64")), was = open(Buffer.from(dev.saved.record.fields.TextDataEncrypted.value, "base64"));
    const run = (d: NoteDocument) => d.attributeRuns.find((r) => r.attachmentInfo?.typeUTI === DIVIDER_UTI)!;
    const theirs = dev.records.find((r) => r.recordName === run(was).attachmentInfo!.attachmentIdentifier), [made] = it.of("InlineAttachment");
    expect(run(doc).attachmentInfo!.attachmentIdentifier).toBe(made.recordName);
    expect(look(it.lines(note).find((l) => l.text === "\uFFFC")!)).toEqual(look(dev.lines[dev.lines.findIndex((l) => l.text === "Based on IOS27") + 1]!));
    for (const field of ["UTIEncrypted", "AltTextEncrypted", "TokenContentIdentifierEncrypted", "MinimumSupportedNotesVersion"]) expect([field, made.fields[field]?.value]).toEqual([field, theirs.fields[field].value]);
    deviceFields(made, [theirs]);
    expect(await it.read(note)).toContain("Above\n\n---\nBelow");
  });
  test("bullet, dashed, numbered and checklist in one note each keep the device's kind (20.14)", async () => {
    const dev = device(), it = account(dev.saved.owner);
    const note = await it.make("# Kinds\n- Bullet\n+ Dashed\n1. Numbered\n- [ ] Check");
    const theirs = [dev.under("Bullet lists")[0]![0]!, dev.under("Dashed lists")[0]![0]!, dev.under("Number lists")[0]![0]!, dev.under("Checklists")[1]![0]!];
    expect(it.lines(note).slice(1).map(look)).toEqual(theirs.map(look));
    expect(await it.read(note)).toContain("- Bullet\n+ Dashed\n1. Numbered\n- [ ] Check");
    noteFields(it, note, dev);
  });
  test("five highlight colors are stored as a device stores them, and the unnamed one as orange (20.15)", async () => {
    const dev = device(), it = account(dev.saved.owner), words = "Purple, pink, orange, mint, blue";
    const note = await it.make('# Colors\n<mark color="purple">Purple</mark>, <mark color="pink">pink</mark>, <mark color="orange">orange</mark>, <mark color="mint">mint</mark>, <mark color="blue">blue</mark>\n==unnamed==');
    const theirs = dev.one((l) => l.text.includes(words) && para(l).style === undefined && !para(l).blockQuoteLevel), made = it.lines(note);
    expect(part(made[1]!, words)).toEqual(part(theirs, words));
    expect([...new Set(made[2]!.styles)]).toEqual([...new Set(part(theirs, "orange"))]);
    noteFields(it, note, dev);
  });

  /** A table record's words: each cell's letters with their styles, and the fields its runs carry. */
  const table = (record: any) => {
    const doc = parseTableDocument(Buffer.from(record.fields.MergeableDataEncrypted.value, "base64"));
    const cells = doc.objects.flatMap((o) => (o.string?.string ? [o.string] : []));
    const lines = new Map(cells.map((c) => [c.string, stored({ text: c.string, attributeRuns: c.attributeRun } as unknown as NoteDocument)]));
    const runs = cells.flatMap((c) => c.attributeRun);
    return { doc, lines, fields: new Set(runs.flatMap((r) => Object.keys(r).filter((k) => (r as any)[k] !== undefined))), runs };
  };
  const deviceTable = (dev: ReturnType<typeof device>) => { const record = dev.records.find((r) => r.fields.UTI?.value === TABLE_UTI && table(r).lines.has("Everything")); expect(record).toBeDefined(); return record; };
  /** The record and the table inside it are built as the device builds them: a cell's runs carry only fields some device table carries. */
  const likeDevice = (dev: ReturnType<typeof device>, made: any, theirs: any) => {
    const [mine, was] = [table(made), table(theirs)], known = new Set(dev.records.filter((r) => r.fields.UTI?.value === TABLE_UTI).flatMap((r) => [...table(r).fields]));
    deviceFields(made, [theirs]);
    expect([...mine.doc.keyNames].sort()).toEqual([...was.doc.keyNames].sort());
    expect(mine.doc.document.typeItem.filter((t: string) => !was.doc.document.typeItem.includes(t))).toEqual([]);
    expect([...mine.fields].filter((f) => !known.has(f))).toEqual([]);
    expect(mine.runs.every((r) => r.paragraphStyle?.uuid?.length === 16 && r.paragraphStyle.writingDirection === 1 && !!r.timestamp)).toBe(true);
  };

  /** The device's styled cells, typed as markdown, beside the device's own. */
  const styledCells = async () => {
    const dev = device(), it = account(dev.saved.owner), theirs = deviceTable(dev);
    const rows = [
      ["Plain", "**Bold**", "*Italic*", "***Bold italic***"],
      ["<u>Underline</u>", "~~Struck~~", '<mark color="purple">Purple</mark>', '<mark color="pink">Pink</mark>'],
      ["==Orange==", '<mark color="mint">Mint</mark>', '<mark color="blue">Blue</mark>', '<mark color="pink">***~~<u>Everything</u>~~***</mark>'],
      ["Read the [guide](https://www.apple.com/ipad) first", "[Named link](https://www.apple.com)", "**[Bold link](https://www.apple.com/iphone)**", '<mark color="pink">[Highlighted link](https://www.apple.com/watch)</mark>'],
    ];
    await it.make(["# Cells", ...[rows[0]!, ["-", "-", "-", "-"], ...rows.slice(1)].map((r) => `| ${r.join(" | ")} |`)].join("\n"));
    const [made] = it.of("Attachment", TABLE_UTI), mine = table(made).lines, was = table(theirs).lines;
    expect(mine.size).toBe(16);
    return { dev, made, theirs, mine: Object.fromEntries(mine), was: Object.fromEntries([...mine.keys()].map((text) => [text, was.get(text)!])) };
  };
  /** Cells without the color a highlight carries. */
  const colorless = (cells: Record<string, Line[]>) => Object.fromEntries(Object.entries(cells).map(([text, lines]) => [text, lines.map((l) => ({ ...l, styles: l.styles.map((style) => JSON.stringify({ ...JSON.parse(style), color: undefined })) }))]));

  test("styles inside table cells are stored as a device stores them (20.3)", async () => {
    const { dev, made, theirs, mine, was } = await styledCells();
    expect(colorless(mine)).toEqual(colorless(was));
    likeDevice(dev, made, theirs);
  });
  test("a table of many columns is stored whole, built as a device builds one (21.1)", async () => {
    const dev = device(), it = account(dev.saved.owner), theirs = deviceTable(dev);
    const rows = [["Stop", "City", "Nights", "Yen", "Euro", "Transport", "Booked", "Notes"], ["A", "Nara", "2", "30,000", "185", "train", "bus", "early"], ["B", "Привіт, світе", "1", "12,000", "74", "👨‍👩‍👧", "مرحبا", "x2"]];
    const markdown = [rows[0]!, rows[0]!.map(() => "-"), ...rows.slice(1)].map((r) => `| ${r.join(" | ")} |`).join("\n");
    const note = await it.make(`# Stops\n${markdown}`), [made] = it.of("Attachment", TABLE_UTI);
    expect(currentGrid(made).map((row) => row.map((c) => c.text))).toEqual(rows);
    likeDevice(dev, made, theirs);
    // It stands in the note as the device's table does.
    const own = (l: Line) => l.text === "\uFFFC";
    expect(look(it.lines(note).find(own)!)).toEqual(look(dev.under("Table 1")[0]![0]!));
    for (const cell of rows.flat()) expect(await it.read(note)).toContain(cell);
  });
  test("a note, its table and a link in a cell carry what a device writes: its Notes version, the link's title and its table (21.4)", async () => {
    const dev = device(), it = account(dev.saved.owner), theirs = deviceTable(dev);
    await it.make("# Ferry\nBoard at nine");
    const note = await it.make("# Trip\n| Day | Plan |\n| - | - |\n| Mon | [[Ferry]] |"), [made] = it.of("Attachment", TABLE_UTI);
    const version = (r: any) => r.fields.MinimumSupportedNotesVersion?.value;
    expect([version(it.record(note)), version(made)]).toEqual([version(dev.saved.record), version(theirs)]);
    expect(Buffer.from(made.fields.SummaryEncrypted.value, "base64").toString()).toBe("Day\nPlan\nMon\nFerry\n");
    const links = it.of("InlineAttachment").filter((r) => !r.fields.Deleted?.value);
    expect(links.map((r) => r.fields.ParentAttachment?.value?.recordName)).toEqual([made.recordName]);
  });

  /** A protobuf message as its fields, or nothing when the bytes are not one. */
  const fields = (b: Uint8Array): { n: number; wire: number; value: Uint8Array | number }[] | undefined => {
    let at = 0;
    const int = () => { let v = 0, by = 1; for (;;) { const c = b[at++]; if (c === undefined) return NaN; v += (c & 127) * by; by *= 128; if (c < 128) return v; } };
    const out = [];
    while (at < b.length) {
      const key = int(), wire = key % 8, n = Math.floor(key / 8), size = wire === 2 ? int() : wire === 1 ? 8 : wire === 5 ? 4 : 0;
      if (!n || ![0, 1, 2, 5].includes(wire) || Number.isNaN(size)) return;
      const value = wire === 0 ? int() : b.subarray(at, (at += size));
      if (at > b.length || Number.isNaN(value as number)) return;
      out.push({ n, wire, value });
    }
    return out;
  };
  /** The records of a drawing's database, past the 8 bytes that name their format. */
  const records = (bundle: Uint8Array) => {
    const zip = Buffer.from(bundle);
    let at = zip.readUInt32LE(zip.lastIndexOf(Buffer.from("PK\x05\x06", "latin1")) + 16);
    while (zip.readUInt32LE(at) === 0x02014b50) {
      const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20), length = zip.readUInt16LE(at + 28), local = zip.readUInt32LE(at + 42);
      if (zip.toString("utf8", at + 46, at + 46 + length).endsWith("data.sqlite3")) {
        const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28), body = zip.subarray(start, start + size), bytes = Buffer.from(method ? inflateRawSync(body) : body);
        // Read in memory, which takes no write-ahead log.
        bytes[18] = bytes[19] = 1;
        const db = Database.deserialize(bytes);
        try { return db.query<{ Data: Uint8Array }, []>("SELECT Data FROM Reference").all().map((r) => r.Data.subarray(8)); } finally { db.close(); }
      }
      at += 46 + length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    }
    throw new Error("No database in the drawing");
  };
  /** Each ink setting stored: the ink's name, its color, and every other field. */
  const inks = (all: Uint8Array[]) => {
    const found: { weight: number; ink: string; where: string; color: string; shape: string; fixed: string }[] = [];
    const walk = (b: Uint8Array, path: number[]) => {
      const message = fields(b);
      if (!message) return;
      const name = message.map((f) => (f.wire === 2 ? Buffer.from(f.value as Uint8Array).toString() : "")).find((v) => /^com\.apple\.ink\.[a-z]+$/.test(v));
      if (name) {
        const variant = message.find((f) => f.n === 4), color = Buffer.from(message.find((f) => f.n === 1)!.value as Uint8Array);
        const ink = `${name.slice(14)}${variant ? `:${Buffer.from(variant.value as Uint8Array)}` : ""}`;
        // Field 1 is the color and 8 the weight. A marker's 5 and 6 are shades of its color.
        const fixed = message.filter((f) => ![1, 8, 5, 6].includes(f.n)).map((f) => `${f.n}=${f.wire === 2 ? Buffer.from(f.value as Uint8Array) : f.value}`);
        const weight = Buffer.from(message.find((f) => f.n === 8)!.value as Uint8Array).readDoubleLE(0);
        found.push({ weight, ink, where: path.join("."), color: [1, 6, 11].map((at) => Math.round(color.readFloatLE(at) * 255).toString(16).padStart(2, "0")).join(""), shape: message.map((f) => `${f.n}:${f.wire}`).join(" "), fixed: fixed.join(" ") });
      }
      for (const f of message) if (f.wire === 2) walk(f.value as Uint8Array, [...path, f.n]);
    };
    for (const data of all) walk(data, []);
    return found;
  };
  const sketch = (dev: ReturnType<typeof device>) => {
    const theirs = dev.records.find((r) => r.fields.UTI?.value === "com.apple.paper");
    return { theirs, records: records(Buffer.from(dev.saved.files[`${theirs.recordName}:PaperDatabase`], "base64")) };
  };

  // The device's name for each ink, as "name" or "name:variant".
  const INKS: Record<string, string> = { pencil: "pencil", pen: "pen", fountain: "fountainpen", marker: "marker:linear", monoline: "pen:fixed-width", crayon: "crayon", watercolor: "watercolor" };
  const WIDTHS: Record<string, number[]> = { pencil: [1.2, 2.5, 4], pen: [1.6, 4, 8], fountain: [2.5, 3.2, 4], marker: [6, 20, 40], monoline: [1, 6, 20], crayon: [2, 6, 20], watercolor: [12, 20, 40] };
  /** A thin, a medium and a thick line of each of these inks, drawn through the tools, and what differs from the device's ink settings. */
  const drawn = async (names: string[]) => {
    const dev = device(), it = account(dev.saved.owner), was = inks(sketch(dev).records);
    const lines = names.flatMap((ink, i) => WIDTHS[ink]!.map((width, j) => ({ ink, color: [48 + i * 24, 64 + j * 64, 32].map((v) => v.toString(16).padStart(2, "0")).join(""), width, x: 60 + j * 150, y: 40 + i * 30 })));
    await it.make(`# Inks\n<svg guide="kohaku" viewBox="0 0 768 300">\n${lines.map((l) => `<path d="M${l.x} ${l.y} L${l.x + 120} ${l.y}" fill="none" stroke="#${l.color}" ink="${l.ink}" stroke-width="${l.width}"/>`).join("\n")}\n</svg>`);
    const [made] = it.of("Attachment", "com.apple.paper"), mine = inks(records(it.file(made.fields.PaperDatabase.value)));
    const wrong = lines.flatMap((line) => {
      const own = mine.filter((s) => s.color === line.color), theirs = was.filter((s) => s.ink === INKS[line.ink]), label = `${line.ink} ${line.width}`;
      expect(theirs.length).toBeGreaterThan(0);
      if (!own.length) return [`${label}: not stored`];
      return own.filter((s) => !theirs.some((t) => t.ink === s.ink && t.where === s.where && t.shape === s.shape && t.fixed === s.fixed)).map((s) => `${label}: stored ${s.ink} ${s.shape}, the device ${theirs[0]!.ink} ${theirs[0]!.shape}`);
    });
    // Thin, medium and thick are stored as rising weights.
    for (const ink of names) {
      const [thin, medium, thick] = lines.filter((l) => l.ink === ink).map((l) => mine.find((s) => s.color === l.color)?.weight ?? NaN);
      if (!(thin! < medium! && medium! < thick!)) wrong.push(`${ink}: weights ${thin}, ${medium}, ${thick}`);
    }
    deviceFields(made, [sketch(dev).theirs]);
    return wrong;
  };
  test("pencil, pen, fountain, monoline, crayon and watercolor, at each weight, are stored as the device stores that ink (39.8)", async () => {
    expect(await drawn(Object.keys(INKS).filter((ink) => ink !== "marker"))).toEqual([]);
  });
  test("a marker, at each weight, is stored as the device stores a marker (39.8)", async () => {
    expect(await drawn(["marker"])).toEqual([]);
  });
  test("a drawing with the 2023 inks names the Notes version that opens it, as the device's does (39.8)", async () => {
    const dev = device(), it = account(dev.saved.owner);
    const lines = ["fountain", "monoline", "crayon", "watercolor"].map((ink, i) => `<path d="M60 ${40 + i * 30} L300 ${40 + i * 30}" fill="none" stroke="#000000" ink="${ink}" stroke-width="${WIDTHS[ink]![1]}"/>`);
    await it.make(`# Newer inks\n<svg guide="kohaku" viewBox="0 0 768 200">\n${lines.join("\n")}\n</svg>`);
    const [made] = it.of("Attachment", "com.apple.paper"), newer = (r: any) => JSON.parse(Buffer.from(r.fields.MetadataData.value, "base64").toString()).hasNewInks2023Key;
    expect(newer(sketch(dev).theirs)).toBe(true);
    // 13 is the version apple.md gives for that key.
    expect([newer(made), made.fields.MinimumSupportedNotesVersion?.value >= 13]).toEqual([true, true]);
  });
  test("a long Ukrainian text in a drawing is stored as the device stores a text box, reads back and takes an edit (42.1)", async () => {
    const dev = device(), it = account(dev.saved.owner), LONG = "Купити квитки на потяг до Кіото в суботу вранці, а потім забронювати готель біля вокзалу на дві ночі";
    /** A record's field paths. */
    const paths = (record: Uint8Array) => {
      const found = new Set<string>();
      const walk = (b: Uint8Array, path: string) => {
        for (const f of fields(b) ?? []) {
          const here = `${path}/${f.n}:${f.wire}`;
          found.add(here);
          // Words are not messages.
          if (f.wire === 2 && !/^[^\x00-\x08\x0b-\x1f\ufffd]*$/.test(Buffer.from(f.value as Uint8Array).toString())) walk(f.value as Uint8Array, here);
        }
      };
      walk(record, "");
      return found;
    };
    /** The field paths of the record that holds these words. */
    const box = (all: Uint8Array[], words: string) => {
      const holding = all.filter((d) => Buffer.from(d).includes(words));
      expect([words, holding.length]).toEqual([words, 1]);
      return paths(holding[0]!);
    };
    // A record that names the font is a text box. Its words are the user's, so they are read from the note.
    const theirs = sketch(dev).records.filter((d) => Buffer.from(d).includes("Helvetica")).map((d) => paths(d));
    expect(theirs.length).toBe(3);
    const note = await it.make(`# Text\n<svg guide="kohaku" viewBox="0 0 768 200">\n<text id="long" x="60" y="100" font-size="16">${LONG}</text>\n</svg>`);
    const paper = () => it.of("Attachment", "com.apple.paper").findLast((r) => !r.fields.Deleted?.value);
    const check = (words: string) => {
      const mine = box(records(it.file(paper().fields.PaperDatabase.value)), words);
      expect([...mine].filter((p) => !theirs.some((t) => t.has(p)))).toEqual([]);
      // A zero is left out of a record, so a number one box holds another may lack.
      expect([...theirs[0]!].filter((p) => theirs.every((t) => t.has(p)) && !p.endsWith(":0") && !mine.has(p))).toEqual([]);
      deviceFields(paper(), [sketch(dev).theirs]);
    };
    check(LONG);
    const svg = async () => it.read(note, { svg: true, attachments: [paper().recordName] });
    expect(await svg()).toContain(LONG);
    await it.call("edit", { reference: note, edits: [{ old: "в суботу", new: "в неділю" }] });
    await it.read(note);
    const edited = LONG.replace("в суботу", "в неділю");
    expect(await svg()).toContain(edited);
    check(edited);
  }, 30_000);
});
