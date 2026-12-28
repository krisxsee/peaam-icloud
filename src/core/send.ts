import { busyAnswer, CloudKitError, Unsure, type AppleClient, type ModifyResult, type RecordCreate } from "../apple/client";
import type { CloudKitRecord, RecordDelete, RecordUpdate } from "../apple/codec/cloudkit";
import { encodeViewSize, userSpecificRecordName, type ViewSize } from "../apple/codec/attachmentViewSize";
import { supportCode } from "../crypto";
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

// CloudKit refuses a new record's parent link when the same batch touches the parent. Devices add the link on their next
// rewrite, as Apple's client does. The op drops it, so remembered records match what Apple stored.
function modify(client: AppleClient, ops: (RecordUpdate | RecordCreate | RecordDelete)[], atomic: boolean): Promise<ModifyResult[]> {
  const touched = new Set(ops.map((o) => o.recordName));
  for (const o of ops) if (!("recordChangeTag" in o) && o.parentRecordName && touched.has(o.parentRecordName)) o.parentRecordName = undefined;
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
export const commitNew = (client: AppleClient, recordName: string, ops: (RecordUpdate | RecordCreate)[], again = true): Promise<Map<string, CloudKitRecord>> =>
  commit(client, ops).catch((e) => recheck(e, async () => {
    const [landed] = await client.lookup([recordName]);
    if (landed) return new Map([[recordName, landed]]);
    if (again && (e instanceof Unsure || e instanceof Conflict)) return commitNew(client, recordName, ops, false);
    throw e;
  }));
