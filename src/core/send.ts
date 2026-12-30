import { busyAnswer, CloudKitError, Unsure, type AppleClient, type ModifyResult, type RecordCreate } from "../apple/client";
import type { CloudKitRecord, RecordDelete, RecordUpdate } from "../apple/codec/cloudkit";
import { encodeViewSize, userSpecificRecordName, type ViewSize } from "../apple/codec/attachmentViewSize";
import { supportCode } from "../crypto";
import { kept } from "../store";
import { EditRefused } from "./edit";
import { Conflict, Gone, withLock } from "./note";

// Preview sizes, written in the note's own batch: an update where one exists, else a create. `null` removes one.
export function sizeOps(owner: string, noteId: string, sizes: Map<string, ViewSize | null>, tags: Map<string, string>): (RecordUpdate | RecordCreate)[] {
  return [...sizes].flatMap(([id, size]) => {
    const recordName = userSpecificRecordName(owner, id);
    const tag = tags.get(recordName);
    if (size === null && !tag) return [];
    const fields = size === null ? { Deleted: { value: 1 } } : { MergeablePreferredViewSizeEncrypted: { value: encodeViewSize(size) }, NoteUUID: { value: noteId }, Deleted: { value: 0 } };
    return [{ recordName, recordType: "Attachment_UserSpecific", ...(tag ? { recordChangeTag: tag } : {}), fields }];
  });
}

// A record shown twice, like one card on two lines, is changed once: Apple refuses a record twice in a batch.
function dedupe(ops: (RecordUpdate | RecordCreate | RecordDelete)[]): (RecordUpdate | RecordCreate | RecordDelete)[] {
  const once = new Map<string, RecordUpdate | RecordCreate | RecordDelete>();
  for (const o of ops) {
    const was = once.get(o.recordName);
    once.set(o.recordName, was && "fields" in was && "fields" in o ? { ...was, ...o, fields: { ...was.fields, ...o.fields } } : o);
  }
  return [...once.values()];
}

// CloudKit refuses a parent link when the same batch touches the parent. The op leaves it out, which keeps the link a record has.
function modify(client: AppleClient, ops: (RecordUpdate | RecordCreate | RecordDelete)[], atomic: boolean): Promise<ModifyResult[]> {
  const touched = new Set(ops.map((o) => o.recordName));
  for (const o of ops) if (!("delete" in o) && o.parentRecordName && touched.has(o.parentRecordName)) o.parentRecordName = undefined;
  return client.modify(ops, atomic);
}

// An account's writes go to Apple one at a time, since parallel ones make Apple answer "try again". Waiting writes go as
// one request; when Apple refuses it, each runs alone so only the bad one fails.
type Sending = { ops: (RecordUpdate | RecordCreate | RecordDelete)[]; atomic: boolean; answer: (r: ModifyResult[] | Error) => void };
const sending = new Map<string, Sending[]>();
// Apple saves about 7 notes a second, and a write waits 30 seconds.
export const MAX_OPS = 100;
// A Mac with a note open quits when that note's change lands amid many others, so a request carries a few notes, as a device's does.
export const NOTES_PER_REQUEST = 5;
const notes = (ops: Sending["ops"]) => ops.filter((o) => o.recordType === "Note").length;
export function send(client: AppleClient, ops: (RecordUpdate | RecordCreate | RecordDelete)[], atomic: boolean): Promise<ModifyResult[]> {
  const key = client.accountId;
  return new Promise((resolve, reject) => {
    const me: Sending = { ops: dedupe(ops), atomic, answer: (r) => (r instanceof Error ? reject(r) : resolve(r)) };
    const group = sending.get(key);
    if (group) return void group.push(me);
    const all = [me];
    sending.set(key, all);
    void withLock(`${key}:send`, async () => {
      sending.delete(key);
      while (all.length) {
        // Joined writes share no record and stay within one request; the rest go next.
        const batch: Sending[] = [], names = new Set<string>();
        let joined = 0;
        for (const s of [...all]) {
          if (batch.length && (s.atomic !== batch[0]!.atomic || names.size + s.ops.length > MAX_OPS || joined + notes(s.ops) > NOTES_PER_REQUEST || s.ops.some((o) => names.has(o.recordName)))) continue;
          batch.push(s); all.splice(all.indexOf(s), 1); joined += notes(s.ops);
          for (const o of s.ops) names.add(o.recordName);
        }
        try {
          const results = await modify(client, batch.flatMap((s) => s.ops), batch[0]!.atomic);
          // Records that stand alone already have their answers.
          if (batch.length > 1 && batch[0]!.atomic && results.some((r) => !r.ok)) for (const s of batch) s.answer(await modify(client, s.ops, s.atomic).catch((e) => e as Error));
          else for (const s of batch) s.answer(results.filter((r) => s.ops.some((o) => o.recordName === r.recordName)));
        } catch (e) {
          for (const s of batch) s.answer(e as Error);
        }
      }
    });
  });
}

// Answers with each record as Apple stored it.
export async function commit(client: AppleClient, ops: (RecordUpdate | RecordCreate | RecordDelete)[]): Promise<Map<string, CloudKitRecord>> {
  const results = await send(client, ops, true);
  // In an atomic batch every record fails; the one that caused it carries the real reason.
  const failures = results.filter((r) => !r.ok);
  const failed = failures.find((r) => !r.ok && !/atomic batch/i.test(r.reason)) ?? failures[0];
  if (failed && !failed.ok) {
    const { recordType, fields } = ops.find((o) => o.recordName === failed.recordName) as RecordCreate;
    console.warn(`[apple] ${supportCode(client.accountId)} refused a ${recordType} of ${Object.keys(fields ?? {}).join(" ")}: ${failed.code} ${failed.reason}`);
    // A stale copy can name an asset a device has replaced, which Apple refuses before checking the change tag.
    if (failed.code === "CONFLICT" || /missing upload receipt/i.test(failed.reason)) throw new Conflict("Apple rejected the write because it changed a moment ago. Send it again.");
    const refused = new CloudKitError(200, failed.code, failed.reason);
    throw busyAnswer(refused) ? new Unsure() : refused;
  }
  return new Map(results.flatMap((r) => (r.ok ? [[r.recordName, r.record] as const] : [])));
}

// Looks at Apple again after a write failed. A look that fails too leaves an unconfirmed write unconfirmed.
export const recheck = <T>(e: unknown, look: () => Promise<T>): Promise<T> => look().catch((x) => { throw e instanceof Unsure && !(x instanceof Conflict || x instanceof EditRefused || x instanceof Gone) ? e : x; });

// Apple can save a new record yet answer "busy" or too late, so one that landed is a success. One it didn't save goes once more, under the same id.
const commitOne = (client: AppleClient, recordName: string, ops: (RecordUpdate | RecordCreate)[], again = true): Promise<Map<string, CloudKitRecord>> =>
  commit(client, ops).catch((e) => recheck(e, async () => {
    const [landed] = await client.lookup([recordName]);
    if (landed) return new Map([[recordName, landed]]);
    if (again && (e instanceof Unsure || e instanceof Conflict)) return commitOne(client, recordName, ops, false);
    throw e;
  }));

const filesKey = (noteId: string) => `files:${noteId}`;
const TRIES = 4;
/** Saves the files a new note still waits for, those Apple already has left as they are. When they can't be saved, the note goes too, so none stands without its files. */
export async function landFiles(client: AppleClient, noteId: string): Promise<Map<string, CloudKitRecord>> {
  const files = kept.get<RecordCreate[]>(client.accountId, filesKey(noteId)) ?? [], saved = new Map<string, CloudKitRecord>();
  for (let tried = 1; files.length; tried++) {
    try {
      if (tried > 1) for (const r of await client.lookup(files.map((f) => f.recordName))) saved.set(r.recordName, r);
      const left = files.filter((f) => !saved.has(f.recordName));
      if (left.length) for (const [name, r] of await commit(client, left)) saved.set(name, r);
      break;
    } catch (e) {
      if (tried < TRIES) { await Bun.sleep(1000 * tried); continue; }
      const [note] = await client.lookup([noteId]);
      if (note) await commit(client, [{ recordName: noteId, recordType: "Note", recordChangeTag: note.recordChangeTag ?? "", delete: true }]);
      kept.delete(client.accountId, filesKey(noteId));
      throw e;
    }
  }
  kept.delete(client.accountId, filesKey(noteId));
  return saved;
}

/** Saves a new record. A note lands before its files, and each file links to it, as a device sends them. */
export async function commitNew(client: AppleClient, recordName: string, ops: (RecordUpdate | RecordCreate)[]): Promise<Map<string, CloudKitRecord>> {
  const files = ops.filter((o) => o.parentRecordName === recordName);
  // Kept until they land, so a restart in between sends them.
  if (files.length) kept.put(client.accountId, filesKey(recordName), files);
  const saved = await commitOne(client, recordName, ops.filter((o) => !files.includes(o))).catch((e) => { if (!(e instanceof Unsure)) kept.delete(client.accountId, filesKey(recordName)); throw e; });
  return new Map([...saved, ...(await landFiles(client, recordName))]);
}

/** Links files that landed with a note's change to that note, as a device would on its next save. Without the link the note still holds them. */
export async function linkFiles(client: AppleClient, noteId: string, ops: (RecordUpdate | RecordCreate | RecordDelete)[], saved: Map<string, CloudKitRecord>) {
  const links = ops.flatMap((o) => { const r = saved.get(o.recordName); return "recordChangeTag" in o || !r?.recordChangeTag || !FILES.has(o.recordType) ? [] : [{ recordName: o.recordName, recordType: o.recordType, recordChangeTag: r.recordChangeTag, fields: {}, parentRecordName: noteId }]; });
  if (links.length) for (const [name, r] of await commit(client, links).catch((e) => { console.warn(`[apple] ${supportCode(client.accountId)} files stay without a link to their note:`, e instanceof Error ? e.message : e); return []; })) saved.set(name, r);
}
/** Links drawings about to change to their note, those that have no link yet: over a drawing without one a device saves its own copy. */
export async function linkDrawings(client: AppleClient, noteId: string, ops: (RecordUpdate | RecordCreate | RecordDelete)[], records: ReadonlyMap<string, CloudKitRecord | null>) {
  const bare = ops.filter((o): o is RecordUpdate => "recordChangeTag" in o && !("delete" in o) && !!o.fields.PaperDatabase && !records.get(o.recordName)?.parent);
  if (!bare.length) return;
  const saved = await commit(client, bare.map((o) => ({ recordName: o.recordName, recordType: o.recordType, recordChangeTag: o.recordChangeTag, fields: {}, parentRecordName: noteId })));
  for (const o of bare) o.recordChangeTag = saved.get(o.recordName)?.recordChangeTag ?? o.recordChangeTag;
}
const FILES = new Set(["Attachment", "InlineAttachment", "Media"]);
