import { diff } from "../diff";
import { Unsure, type AppleClient, type RecordCreate } from "../apple/client";
import type { CloudKitRecord, RecordUpdate } from "../apple/codec/cloudkit";
import { classifyNoteRecord, classifyNoteText } from "../apple/codec/decodeNoteRecord";
import { gridFromTableDocument, parseTableDocument } from "../apple/codec/decodeTableRecord";
import { buildNoteCreateFields, buildNoteUpdateFields } from "../apple/codec/encodeNoteRecord";
import { reconcileNoteFormat } from "../apple/codec/formatReconcile";
import { attachEmbedRun, OBJECT_REPLACEMENT_CHARACTER as FFFC, parseAssetField, placeholderOffsets, type EmbedSlot } from "../apple/codec/noteAttachments";
import { applyTextEdit, buildInitialNoteDocument, computeSplices, encodeNoteDocument, noteDocumentRoundTrips, parseNoteDocument, putStyles, validateDocumentInvariants, writtenTo, type NoteDocument } from "../apple/codec/noteDocument";
import { formatsRoundTripEqual, type FormatParagraph } from "../apple/codec/noteFormat";
import { compressNoteDocument, decompressNoteDocument } from "../apple/codec/noteText";
import { paperWrittenTo } from "../apple/codec/paperBundle";
import { tableWrittenTo } from "../apple/codec/tableEdit";
import { userSpecificRecordName, type ViewSize } from "../apple/codec/attachmentViewSize";
import { kindOf } from "../apple/codec/uti";
import { RETRY_MS } from "../config";
import { lookupHash } from "../crypto";
import { calls, kept, replicaId } from "../store";
import { filesAgain, applyEdits, CARD_LINES, EditRefused, Fault, fromMarkdown, normalize, toMarkdown, withDrawings, drawingsMet, withElements, withSvgs, type Edit } from "./edit";
import { draft } from "./draft";
import { merge, tableRuns, typedOnto, unnumbered, type Kept } from "./layout";
import { titleKey, titleOf, stamp, folderPath, noteById, sharedTitle, rememberNote, rememberOwner, rememberTag, replicaMaps, type AccountIndex, type Seen } from "./index";
import { away, type Block, downloads, FAULT, type FileJob, FILES_URL, notLoaded, openFile } from "./files";
import { alert } from "../alert";
import { newId } from "./records";
import { Conflict, type CreateInput, type Decoded, type EditInput, Gone, type Peer, type ReadNote, type Tell, type WriteResult, accountOwner, decode, decodeField, drawn, fileKey, fill, isDeleted, lookupMap, parseViewSizeRecords, refName, remember, slotKey, slotsEqual, tableBytes, tableFields, updatedTable, visibleNote, withLock, zoneOwner } from "./note";
import { OUTSIDE, REWRITE, type Stored, askKey, brief, bySource, changedBy, drawingBefore, drawingLeft, changedSince, handOut, handedOut, isoTime, keepRead, keepVersion, linesLost, listed, newRead, nextVersion, plain, plainLinks, readsKey, retitled, missedFiles, rememberMissed, rememberSources, solid, takenOut, unread, versionBy, wholeReads } from "./versions";
import { type Loading, type Plan, Replan, draftContext, drawing, embedsOf, listText, planWrite, revive, titleFirst, trashed } from "./plan";
import { commit, commitNew, landFiles, linkDrawings, linkFiles, recheck, sizeOps } from "./send";

export async function readNote(client: AppleClient, index: AccountIndex, noteId: string, drawn = false, time?: string): Promise<ReadNote> {
  const { record, folderId, related } = await visibleNote(client, index, noteId);
  const then = time ? versionBy(client.accountId, noteId, time) : null, now = then && classifyNoteRecord(record);
  // A version's files keep their own records, so its text finds them. It is not what the next edit starts from.
  const d = await decode(client, index, then ? { ...record, fields: { ...record.fields, TextDataEncrypted: { ...record.fields.TextDataEncrypted!, value: then.text } } } : record, then ? new Map(related) : related, drawn);
  if (!then) handOut(client.accountId, record.recordName, d.markdown);
  const merged = then ? "" : changedSince(client.accountId, record.recordName, d.markdown);
  return {
    ...(merged ? { merged } : {}),
    ...(now ? { still: new Set((now.status === "ok" ? now.embedSlots : []).flatMap((s) => (s.kind === "attachment" ? [s.ref.attachmentIdentifier] : []))) } : {}),
    id: record.recordName,
    title: titleOf(d.classified.titleLine),
    folderId,
    folder: folderPath(index, folderId),
    modified: then?.at ?? stamp(record, "modified"),
    created: stamp(record, "created"),
    markdown: then && !drawn ? then.note : d.markdown,
    editable: !d.readOnly,
    reason: d.readOnly,
    attachments: d.attachments,
    files: d.attachmentRecords,
  };
}

const openFault = (why: string) => alert("open file", new Error(why));
const openAway = async (job: FileJob, signal: AbortSignal): Promise<Block[]> => {
  try {
    const res = await away("/", JSON.stringify(job), signal);
    const fault = res.headers.get(FAULT);
    if (fault) openFault(decodeURIComponent(fault));
    return await res.json() as Block[];
  } catch {
    return notLoaded(job);
  }
};

/** Files of a note just read, by id, as the model takes them, until `signal`. Drawings and annotated PDFs have no Media record; Apple keeps a picture of them on the attachment. */
export async function readFiles(client: AppleClient, note: ReadNote, ids: string[], signal: AbortSignal, how: (id: string, type: string) => Pick<FileJob, "at" | "side" | "room" | "from">): Promise<Block[][]> {
  const wanted = ids.flatMap((id) => note.attachments.find((a) => a.id === id) ?? []);
  // Download links expire, so each file and its picture are asked for now.
  const mediaOf = (id: string) => refName(note.files.get(id)?.fields.Media) ?? id;
  const fresh = await lookupMap(client, [...new Set(wanted.flatMap((a) => [a.id, mediaOf(a.id)]))]);
  return Promise.all(wanted.map(({ id, name, type }) => {
    const att = fresh.get(id), own = parseAssetField(fresh.get(mediaOf(id))?.fields.Asset);
    const asset = own ?? parseAssetField(att?.fields.FallbackImage) ?? parseAssetField(att?.fields.FallbackPDF);
    const job: FileJob = { ...how(id, type), id, name, type, url: asset?.downloadURL, own: !!own };
    // A file server keeps Apple's answer to itself, so only the request counts.
    if (downloads(job)) calls.apple(client.accountId, "download", "sent");
    return (FILES_URL ? openAway : openFile)(job, signal, openFault);
  }));
}

// Stamps each embed's placeholder with its record and clears runs that lost theirs; kept embeds stay byte for byte. Then
// seals the document and checks it against the plan.
function seal(doc: NoteDocument, plan: Pick<Plan, "text" | "slots" | "paragraphs">): string {
  const offsets = placeholderOffsets(doc.text);
  if (offsets.length !== plan.slots.length) throw new Fault("Placeholder count does not match the embed plan.");
  const want = new Map(offsets.map((o, i) => [o, plan.slots[i]!] as const));
  const fits = (at: number, length: number, info: { attachmentIdentifier?: string; typeUTI?: string }) => {
    const s = want.get(at);
    return length === 1 && s?.kind === "attachment" && s.ref.attachmentIdentifier === info.attachmentIdentifier && s.ref.typeUti === info.typeUTI;
  };
  const stamped = new Set<number>();
  let at = 0;
  for (const run of doc.attributeRuns) {
    const info = run.attachmentInfo;
    if (info?.attachmentIdentifier) {
      if (fits(at, run.length, info)) stamped.add(at);
      else run.attachmentInfo = undefined;
    }
    at += run.length;
  }
  offsets.forEach((offset, i) => {
    const slot = plan.slots[i]!;
    if (slot.kind === "attachment" && !stamped.has(offset)) attachEmbedRun(doc, offset, slot.ref);
  });
  validateDocumentInvariants(doc);
  const compressed = compressNoteDocument(encodeNoteDocument(doc));
  // Checks that what will be sent reads back as planned: same text, embeds and formatting, still editable.
  const built = classifyNoteText(compressed);
  if (built.status !== "ok") throw new Fault("Rebuilt document failed to decode.");
  if (built.bodyText !== plan.text) throw new Fault("Rebuilt document failed text verification.");
  if (!built.publishable) throw new Fault(`The written note would turn read-only: ${built.unpublishableReason}.`);
  if (!slotsEqual(built.embedSlots, plan.slots)) throw new Fault("Rebuilt document failed embed verification.");
  if (!formatsRoundTripEqual(built.format!, plan.paragraphs)) throw new Fault("Rebuilt document failed formatting verification.");
  return compressed.toString("base64");
}

// Kept before the write goes out, so what lands is always known under its new id: a drawing's elements and strokes, a PDF's words.
const keepDrawings = (accountId: string, plan: Plan) => { for (const [key, value] of plan.keep) kept.put(accountId, key, value); };

// Records just saved, their text as Apple stored it, under their new change tags, so the next call on the note needs no lookup.
function rememberSaved(index: AccountIndex, noteId: string, seen: Seen | undefined, ops: (RecordUpdate | RecordCreate)[], saved: Map<string, CloudKitRecord>) {
  const related = seen?.related ?? new Map<string, CloudKitRecord | null>();
  let record = seen?.record;
  for (const o of ops) {
    const stored = saved.get(o.recordName);
    if (!stored) continue;
    const texts = Object.fromEntries(Object.entries(stored.fields ?? {}).filter(([, f]) => typeof (f as { value?: unknown }).value === "string"));
    const was = o.recordName === noteId ? record : related.get(o.recordName) ?? undefined;
    const now = { ...was, recordName: o.recordName, recordType: o.recordType, recordChangeTag: stored.recordChangeTag ?? "", parentRecordName: o.parentRecordName ?? was?.parentRecordName, ...(stored.parent && { parent: stored.parent }), fields: { ...was?.fields, ...(o.fields as CloudKitRecord["fields"]), ...texts } } as CloudKitRecord;
    if (o.recordName === noteId) record = now;
    // An update to a record not in memory holds only what changed, so the next write looks it up whole.
    else if (was || !("recordChangeTag" in o)) related.set(o.recordName, now);
    // A new file has a preview size only when this write set one.
    const size = !("recordChangeTag" in o) && index.owner && userSpecificRecordName(index.owner, o.recordName);
    if (size && !related.has(size)) related.set(size, null);
  }
  if (record) remember(index, noteId, { record, related });
}

// Reads a note just saved the way the next read will, from Apple's own answer, and compares it with what was meant. A
// difference opens the reply, so the AI can fix it before the user sees it, and goes to the host.
async function checked(client: AppleClient, index: AccountIndex, noteId: string, meant: string, summary: string): Promise<string> {
  const { record, related } = index.seen.get(noteId)!;
  const wrong = (what: string, lines: string[] = []) => { alert("wrong edit", new Error(what)); return `Saved, but ${what}. Put it right with another edit or undo it, and tell the user if it stays wrong.${listed("These lines are off:", lines)}\n${summary.replace(AS_SENT, "")}`; };
  try {
    // Notes names a file sent without a name, so files are compared by id.
    const bare = (text: string) => plainLinks(text).replace(/!\[[^\]\n]*\]\(attachment:/g, "![](attachment:").split("\n");
    const now = (await decode(client, index, record, related)).markdown, want = bare(meant);
    // A drawing reads as its picture here and as svg there.
    const lines = now.split("\n"), off = lines.filter((l, i) => bare(l)[0] !== want[i] && !want[i]?.startsWith("![Drawing](drawing:"));
    return off.length || lines.length !== want.length ? wrong("the note differs from what was meant", off) : summary;
  } catch (e) {
    // Apple too busy for the check says nothing about the note.
    return e instanceof EditRefused || e instanceof Gone ? wrong("the note can't be read back") : summary;
  }
}

// Remembers a write: its records, new tags and text, so search finds it at once.
function rememberWrite(client: AppleClient, index: AccountIndex, noteId: string, seen: Seen | undefined, ops: (RecordUpdate | RecordCreate)[], saved: Map<string, CloudKitRecord>, plan: Plan, folderId: string, created: number): string {
  rememberSaved(index, noteId, seen, ops, saved);
  for (const [name, id] of plan.newTags) rememberTag(client.accountId, index, name, id);
  const title = titleOf(plan.text);
  rememberNote(client.accountId, index, { id: noteId, title, text: plan.text, embeds: plan.embeds, folderId, modified: Date.now(), created, tag: saved.get(noteId)?.recordChangeTag ?? "" });
  return title;
}

// A line's words alone, without markup or the names Notes gives files and links.
const wordsOf = (line: string) => (/^\|[\s:|-]+\|$/.test(line.trim()) ? "" : line.replace(/\[\[[^\]\n]*\]\]/g, (link) => link.replace(/\s*#[^\s|\]]+/g, "")).replace(/!?\[(?:[^[\]\n]|\[[^[\]\n]*\])*\]\(([^\s)]+)[^)\n]*\)/g, "$1").replace(/\\?\|note:[\w-]+(?=\]\])/g, "").replace(/<\/?[a-z][^>]*>|[#*_~=`\\[\]\s]/g, ""));
const AS_SENT = " The note reads as sent.";
export const differing = (after: string, sent: string, sources: [string, string][] = [], head = "Now reads differently from what was sent:") => {
  // A note link's label is the note's title, whatever the AI wrote, and a tag in that title is the note's.
  sent = retitled(sent, after);
  // Only a file line turns its address into the attachment; a plain link stays as sent.
  // A copied file's line stands as sent where the file itself stays.
  const own = new Set(sent.split("\n").flatMap((l) => [l, l.startsWith("![") ? sources.reduce((t, [url, id]) => t.replaceAll(url, url.startsWith("http") ? `attachment:${id}` : id), l) : l]).map(wordsOf));
  // A drawing's picture in the reply shows it, so its lines stay out.
  const lines = after.split("\n").filter((l) => wordsOf(l) && !own.has(wordsOf(l)) && !l.startsWith("![Drawing](drawing:"));
  return listed(head, lines);
};
// What of a write landed otherwise than sent.
const readsBack = (plan: Plan, sent: string) => `${plan.code ? " Words sent as inline code are plain text now, as Notes has no such style." : ""}${differing(plan.after, sent, plan.sources)}`;

// Each embed diffs as its own character, so a placeholder stays only for the same embed: a card added above another is
// new and the old one stays, as in Apple's apps. Open devices merge that cleanly, but not a placeholder switched to
// another embed.
function embedKeys(before: string, oldSlots: readonly EmbedSlot[], after: string, newSlots: readonly EmbedSlot[]): { old: string; new: string } {
  const chars = new Map<string, string>();
  let next = 0xe000;
  const key = (s: EmbedSlot) => {
    const k = slotKey(s);
    if (!chars.has(k)) {
      while (before.includes(String.fromCharCode(next)) || after.includes(String.fromCharCode(next))) next++;
      chars.set(k, String.fromCharCode(next++));
    }
    return chars.get(k)!;
  };
  const keyed = (text: string, slots: readonly EmbedSlot[]) => { let i = 0; return text.replaceAll(FFFC, () => key(slots[i++]!)); };
  return { old: keyed(before, oldSlots), new: keyed(after, newSlots) };
}

// Lines this edit created, by a new first character, get their own paragraph id. Every line it touched keeps one style across its runs.
export function changedLines(keys: { old: string; new: string }, paragraphs: readonly FormatParagraph[]): { fresh: Set<number>; touched: Set<number> } {
  const inserted: [number, number][] = [];
  let delta = 0;
  for (const s of computeSplices(keys.old, keys.new)) {
    inserted.push([s.start + delta, s.start + delta + s.insertText.length]);
    delta += s.insertText.length - s.deleteLength;
  }
  const fresh = new Set<number>();
  const touched = new Set<number>();
  // A line is new when its first character is, or its line break when empty; text added at its end keeps it old.
  paragraphs.forEach((p, i) => {
    const anchor = p.text.length ? p.start : p.start - 1;
    if (anchor >= 0 && inserted.some(([a, b]) => anchor >= a && anchor < b)) fresh.add(i);
    const end = p.start + p.text.length + 1;
    if (inserted.some(([a, b]) => a < end && b >= p.start)) touched.add(i);
  });
  return { fresh, touched };
}

// What an edit tells the AI: how many lines changed, warnings, lines others changed since its read, and what Apple filled in or the edit took out.
function editSummary(before: string, after: string, warnings: string[], others: string, differs: string, lines: string): string {
  const parts = diff(unnumbered(before).split("\n"), unnumbered(after).split("\n")).filter((p) => !p.same);
  const count = Math.max(solid(parts.flatMap((p) => p.olds)).length, solid(parts.flatMap((p) => p.news)).length);
  return `Done.${count ? ` ${count} line${count === 1 ? "" : "s"} changed.` : ""}${warnings.map((w) => ` ${w}`).join("")}${others}${differs}${lines}`;
}

// Lines others changed since the agent's read.
function meanwhile(user: { removed: string[]; added: string[] }[]): string {
  const lines = user.flatMap((u) => [...u.removed.map((l) => `- ${toMarkdown(l)}`), ...u.added.map((l) => `+ ${toMarkdown(l)}`)]);
  return lines.length ? `\nChanged since that read, and kept:\n${lines.join("\n")}` : "";
}

// Lines both changed: the user's stay, and the agent sees both.
function keptNote(kept: Kept[], head = "These lines changed since that read, so the note keeps them as they are now.", other = "Yours, not written:"): string {
  if (!kept.length) return "";
  const show = (lines: string[]) => (lines.some((l) => l.trim()) ? toMarkdown(lines.join("\n")).split("\n").slice(0, 12).join("\n") : "(removed)");
  return `\n${head}${kept.map((k) => `\nNow:\n${show(k.user)}\n${other}\n${show(k.ai)}`).join("")}`;
}

// ---- edit -------------------------------------------------------------------

// What a request to edit was about to do, kept before it goes out. `clock` is how far Peaam's writes reach once it is in, in the record `at`: the note, or the table when only cells change.
export type Intent = { was: string; is: string; unmade: string; at: string; clock: number };
const askOf = (sent: Edit[] | string) => (typeof sent === "string" ? REWRITE : "") + Bun.hash(JSON.stringify(sent));
const asksOf = (input: EditInput) => { const sent = input.edits ?? input.markdown ?? input.restore; return input.asks ?? (sent === undefined ? [] : [askOf(sent)]); };
const reach = (accountId: string, record: CloudKitRecord | undefined, replica: Uint8Array): number => {
  const text = record?.fields.TextDataEncrypted?.value, table = tableBytes(record), file = fileKey(record?.fields), drawing = file && kept.get<string>(accountId, file);
  if (drawing) return paperWrittenTo(Buffer.from(drawing, "base64"), replica);
  return typeof text === "string" ? writtenTo(parseNoteDocument(new Uint8Array(decompressNoteDocument(Buffer.from(text, "base64")))), replica) : table ? tableWrittenTo(parseTableDocument(table), replica) : 0;
};
// The user took a change back when a line it took out stands again, or its own lines are gone with nothing in their place.
export const takenBack = ({ was, is }: Pick<Intent, "was" | "is">, now: string): boolean => {
  // Numbers shift with the lines around them.
  const [from, to, here] = [unnumbered(was), unnumbered(is), unnumbered(now)];
  const news = diff(to.split("\n"), here.split("\n")).flatMap((p) => (p.same ? [] : solid(p.news))), added = solid(linesLost(to, from)), stand = new Set(here.split("\n"));
  return solid(linesLost(from, to)).some((l) => news.includes(l)) || (added.length > 0 && !news.length && !added.some((l) => stand.has(l)));
};
// When Apple refuses a write because the note just changed, or doesn't say, the note is fetched again and the write runs once more; a second refusal stands. A write that had landed finds its change already there.
type Sent = { after?: string; finish?: (title: string) => WriteResult; tell?: Tell; fileIds?: Map<string, string[]>; loaded?: Map<string, Loading> };
const attempt = (client: AppleClient, index: AccountIndex, input: EditInput, allowed: Set<string>, tell?: Tell) => {
  const sent: Sent = { tell };
  return edit(client, index, input, sent, allowed).catch((e) => {
    if (!(e instanceof Conflict || e instanceof Unsure)) throw e;
    // The copy at hand is old, so the next look asks Apple again.
    index.syncedAt = 0;
    index.seen.delete(input.noteId);
    return recheck(e, () => edit(client, index, input, sent, allowed));
  });
};
// Edits waiting behind a write go to Apple as one write, in order. When one can't apply, each runs alone so only that one is refused.
type Waiting = { input: EditInput; tell?: Tell; answer: (r: WriteResult | Error) => void };
const joining = new Map<string, Waiting[]>();
export function editNote(client: AppleClient, index: AccountIndex, input: EditInput, allowed: Set<string>, tell?: Tell): Promise<WriteResult> {
  const lock = `${client.accountId}:${input.noteId}`, key = `${lock}@${input.read}`;
  if (!input.edits?.length) return withLock(lock, () => attempt(client, index, input, allowed, tell));
  return new Promise((resolve, reject) => {
    const waiting = { input, tell, answer: (r: WriteResult | Error) => (r instanceof Error ? reject(r) : resolve(r)) };
    const group = joining.get(key);
    if (group) return void group.push(waiting);
    const inputs: Waiting[] = [waiting];
    joining.set(key, inputs);
    void withLock(lock, async () => {
      joining.delete(key);
      // The same request waiting twice goes out once.
      const asks = new Map(inputs.map((w) => [askOf(w.input.edits!), w.input.edits!]));
      const all = { ...input, edits: [...asks.values()].flat(), asks: [...asks.keys()] };
      try {
        const result = await attempt(client, index, all, allowed, (r) => { for (const w of inputs) w.tell?.(r); });
        for (const w of inputs) w.answer(result);
      } catch (e) {
        if (inputs.length === 1 || !(e instanceof EditRefused)) { for (const w of inputs) w.answer(e as Error); return; }
        for (const w of inputs) await attempt(client, index, w.input, allowed, w.tell).then(w.answer, w.answer);
      }
    });
  });
}

async function edit(client: AppleClient, index: AccountIndex, input: EditInput, sent: Sent, allowed: Set<string>, drawn = false): Promise<WriteResult> {
  const seen = await visibleNote(client, index, input.noteId);
  const { record, related } = seen;
  const accountId = client.accountId;
  const noteId = record.recordName;
  // Drawings load as svg only for an edit that holds svg; every copy of the note reads the same way.
  drawn ||= /<svg\b|\]\(drawing:/i.test(JSON.stringify(input));
  const d = await decode(client, index, record, related, drawn);
  const copies = handedOut(accountId, noteId), alike = (c: string) => (drawn ? withDrawings(c, [...copies, d.markdown]) : toMarkdown(c)), copied = copies.map(alike);
  const whole = wholeReads(accountId, noteId), asks = asksOf(input);
  // The text this chat read whole. Chats look the same, so only the number in the reference tells.
  const from = input.read ? wholeReads(accountId, noteId, input.read)[0] : undefined;
  const unchanged = async (summary: string): Promise<WriteResult> => { handOut(accountId, noteId, d.markdown); return { id: noteId, changed: false, summary, title: d.classified.titleLine }; };
  if (d.readOnly || !d.layout) throw new EditRefused(`This note is read-only here: ${d.readOnly ?? "its content has no markdown form"}. Edit it in Apple Notes.`);
  if (sent.after === d.markdown) return sent.finish!(d.classified.titleLine);
  const replica = replicaId(), isIn = (i: Intent | null) => !!i && reach(accountId, i.at === noteId ? record : d.attachmentRecords.get(i.at), replica) >= i.clock;
  // A write this call has just sent is not sent over what the user did since.
  const done = asks.map((ask) => kept.get<Intent>(accountId, askKey(noteId, ask))).find((i) => isIn(i) && (sent.after !== undefined || !takenBack(i!, plain(toMarkdown(d.markdown)))));
  if (done) {
    // Joined requests then go out one by one.
    if (asks.length > 1) throw new EditRefused("One of these changes is already in.");
    return unchanged(`Already in: this change landed when it was first sent.${done.unmade ?? ""}`);
  }

  const back = input.restore ? versionBy(accountId, noteId, input.restore) : null;
  // Edits of this call that did not fit; the rest land.
  let unmade = "";
  const asking = (): Asking => ({
    remember: (is, at, clock) => { for (const ask of asks) kept.put(accountId, askKey(noteId, ask), { was: plain(toMarkdown(d.markdown)), is: plain(toMarkdown(is)), unmade, at, clock } satisfies Intent, RETRY_MS); },
    // A write Apple never took can't land once a later one has, and that one's clock would pass for its own.
    settle: () => { for (const key of kept.keys(accountId, askKey(noteId, ""))) if (!asks.some((ask) => key === askKey(noteId, ask)) && !isIn(kept.get<Intent>(accountId, key))) kept.delete(accountId, key); },
  });
  // Taking back this service's last write leaves in what the user typed since.
  const since = back && changedBy(accountId, noteId, d.markdown);
  const typed = since?.added.length && since.before === back!.at ? typedOnto(retitled(since.wrote!, d.markdown).split("\n"), toMarkdown(d.markdown).split("\n"), retitled(back!.note, d.markdown).split("\n"), tableRuns(d.layout.lines)) : undefined;
  if (back && !typed) return goBack(client, index, seen, d, back, sent, unchanged, asking());

  let base = d.markdown;
  let ai = d.markdown;
  // The chat's read with this change in it, when the read holds the text the change starts from.
  let own: string | undefined;
  if (typed) ai = withSvgs(typed.markdown, d.markdown);
  else if (input.markdown !== undefined) {
    // The agent's markdown is based on a text it saw whole, so later device changes merge instead of being undone.
    if (from === undefined) throw new EditRefused(input.read || !whole.length ? "markdown replaces the whole note, and you have not read all of it. Read every part first, or change it with edits." : "markdown replaces the whole note, so its reference has to name the read it was written from. Send it again with the reference that read gave, note:<id>@<number>.");
    base = alike(from);
    own = ai = fromMarkdown(withElements(withSvgs(bySource(accountId, noteId, toMarkdown(d.markdown))(input.markdown), base), base, true), base);
  } else if (input.title !== undefined) {
    const [first = "", ...rest] = base.split("\n");
    ai = [(/^#{1,3}\s+/.exec(first)?.[0] ?? "") + input.title.trim(), ...rest].join("\n");
  } else {
    // Edits apply to the note now. Old text that has changed is looked up in the newest copy that has it, so the merge keeps the note's line and says so.
    // When no copy has it all, the edits that fit the note now land.
    let stands: ReturnType<typeof applyEdits> | undefined;
    const named = bySource(accountId, noteId, toMarkdown(d.markdown));
    const source = (text: string, pen = false) => withElements(withSvgs(named(text.replace(/\r\n?/g, "\n")), d.markdown), d.markdown, pen);
    const edits = (input.edits ?? []).map((e) => ({ ...e, ...(e.old ? { old: source(e.old) } : {}), new: source(e.new, true) }));
    const apply = (text: string) => applyEdits(withSvgs(text, text), edits);
    // Words typed at a line's edge since the chat's read stay on their line only when the edit applies to that read.
    const read = from === undefined ? copied[0] : alike(from), then = read === undefined || read === d.markdown ? undefined : apply(read);
    const first = then && !then.unfit.length && apply(d.markdown).cut > then.cut ? [read!] : [];
    for (const candidate of new Set([...first, d.markdown, ...copied])) {
      const tried = apply(candidate);
      if (tried.unfit.length) { stands ??= tried; continue; }
      stands = tried;
      base = candidate;
      break;
    }
    const { text, unfit } = stands!;
    // Old text found nowhere may be a piece of a drawing's svg.
    if (unfit.length && !drawn && d.attachments.some((a) => kindOf(a.type) === "drawing")) return edit(client, index, input, sent, allowed, true);
    if (unfit.length) {
      const whys = unfit.map((u) => u.why.message).join("\n");
      // Text moves by two edits, and half a move would lose or double it. Requests joined in one write go out one by one.
      const from = withSvgs(base, base), lost = solid(linesLost(from, text)), added = solid(linesLost(text, from));
      const torn = unfit.some(({ edit: e }) => lost.some((l) => e.new.includes(l)) || added.some((l) => e.old!.includes(l)));
      if (unfit.length === edits.length || torn || asks.length > 1) throw new EditRefused(whys);
      unmade = `\n${unfit.length} of ${edits.length} edits not made. Send only ${unfit.length > 1 ? "those" : "that one"} again:\n${whys}`;
    }
    ai = fromMarkdown(text, base);
    if (from !== undefined && !unfit.length) own = !then ? ai : then.unfit.length ? undefined : fromMarkdown(then.text, read!);
  }
  ai = filesAgain(base, titleFirst(base, ai), missedFiles(accountId, noteId));

  const now = d.layout.lines;
  // Devices retitle cards from the page. A title the AI left alone takes the device's, so it never counts as a user change. Note links follow renames the same way.
  const titles = new Map<string, [string, string]>();
  // Cards of one page are told apart by title, so theirs stay.
  const cards = [...base.matchAll(CARD_LINES)];
  for (const [, title, url] of cards) if (cards.filter((c) => c[2] === url).length === 1) titles.set(url!, [title!, title!]);
  for (const [, title, url] of d.layout.markdown.matchAll(CARD_LINES)) { const t = titles.get(url!); if (t && title !== t[0]) t[1] = title!; }
  const adopt = (text: string) => text.replace(CARD_LINES, (line, title: string, url: string, size = "") => { const t = titles.get(url); return t && title === t[0] ? `![${t[1]}](${url}${size})` : line; })
    .replace(/\[\[[^\]|\\\n]*(?=\\?\|\s*note:([\w-]+)\s*\]\])/g, (link, id: string) => { const title = sharedTitle(noteById(index, id)); return title ? `[[${title.replace(/[\[\]]/g, "")}` : link; });
  base = adopt(base);
  ai = adopt(ai);
  // A drawing both changed merges by its elements.
  const met = drawingsMet(base, d.markdown, ai);
  base = met.base;
  const merged = merge(base.split("\n"), now.map((l) => l.text), ai.split("\n"), tableRuns(now));
  // An edit applies to the note now, so what the user changed since the note last went to the AI is told here.
  const known = whole.length && base === d.markdown ? plain(retitled(copied[0] ?? alike(whole[0]!), base)) : null, read = plain(base);
  const clashes = typed ? keptNote(typed.kept, "The user changed these lines since the edit this takes back, so they stay as the user has them.", "Before that edit:") : keptNote(merged.kept);
  const others = typed ? `${listed("Typed by the user in Notes since the last write here, and kept:", since!.added.map(brief), 20)}${clashes}` : meanwhile(known === null ? merged.user : [{ removed: solid(linesLost(known, read)), added: solid(linesLost(read, known)) }]) + clashes + unmade;
  const settled = () => unchanged(`${clashes || unmade ? "" : "No change: the note already reads that way."}${others}`.trim());
  const undone = typed && (await drawingsBack(client, noteId, d.attachmentRecords, back!, replica));
  if (merged.markdown === d.layout.markdown && !undone?.ops.length) return settled();

  // The whole note is drafted: every unchanged paragraph goes back as Apple stored it.
  const ctx = { ...draftContext(client, index, allowed, d, { id: noteId, title: d.classified.titleLine }), fileIds: sent.fileIds ??= new Map(), loaded: sent.loaded ??= new Map(), bases: met.bases };
  const tidy = (text: string) => text && normalize(text, new Set(now.map((l) => l.text)));
  const target = tidy(merged.markdown);
  const drafts = await draft(now, target ? target.split("\n") : [], ctx);
  if (!drafts.length) throw new EditRefused("The note would be empty. Keep at least its title, or delete the note instead.");

  const plan = await planWrite(client, index, noteId, drafts, replica, ctx, d);
  if (undone) join(plan, undone);

  const was = toMarkdown(d.markdown), will = toMarkdown(plan.after);
  // A whole rewrite can drop lines by accident, so it shows those taken out.
  const summary = editSummary(d.markdown, plan.after, [...(back ? [`The note is as it was at ${isoTime(back.at)}, with what the user typed since.`, LEFT_BEHIND] : []), ...plan.warnings], others, readsBack(plan, target) || (others || ctx.unlinked.size ? "" : AS_SENT), (back || input.markdown !== undefined ? takenOut(was, will) : "") + (back ? takenOut(will, was, "Back in the note:") : ""));
  return save(client, index, seen, d, plan, replica, sent, {
    made: back ? wentBack(back.at) : "edited here", summary, settled, unlinked: [...ctx.unlinked],
    style: (doc, { fresh, touched }) => {
      const styled = reconcileNoteFormat(doc, plan.paragraphs, replica, fresh, touched);
      if (!styled.ok) throw new Fault(`Formatting change: ${styled.reason}`);
      return styled.changed;
    },
    asking: asking(),
    // The chat's read gains this change alone, so its next rewrite keeps the lines the user typed since. Other chats' reads stay without it.
    after: () => { if (back) kept.delete(accountId, readsKey(noteId)); else if (from !== undefined) keepRead(accountId, noteId, { no: input.read!, text: merge((own === undefined ? d.markdown : target).split("\n"), plan.after.split("\n"), (own === undefined ? alike(from) : tidy(own)).split("\n"), tableRuns(now)).markdown }); },
  });
}

const wentBack = (at: number) => `went back to ${isoTime(at)}`;
const LEFT_BEHIND = "Notes and folders made since stay: name those this undo leaves behind and offer to delete them, and delete only after the user says yes.";
type Undone = Pick<Plan, "ops" | "keep" | "pictures" | "warnings"> & { ready: Promise<unknown> };
// Drawings go back by an edit too, from this service's last write to the version, so what the user drew since stays.
async function drawingsBack(client: AppleClient, noteId: string, records: ReadonlyMap<string, CloudKitRecord | null>, back: Stored, replica: Uint8Array): Promise<Undone> {
  const undone: Undone = { ops: [], keep: [], pictures: [], warnings: [], ready: Promise.resolve() }, files: Promise<unknown>[] = [];
  for (const id of Object.keys(back.drawings ?? {})) {
    const att = records.get(id);
    if (!att || back.drawings![id] === fileKey(att.fields)) continue;
    const then = drawingBefore(client.accountId, noteId, att, back);
    if (!then) { undone.warnings.push(`The drawing ${id} stays as it is now: how it was then is not kept.`); continue; }
    const left = drawingLeft(client.accountId, noteId, id), svgIn = async (bytes: Uint8Array) => { const r = await drawn(client.accountId, { id, bytes }); return "svg" in r ? r.svg ?? undefined : undefined; };
    const svg = await svgIn(then);
    if (!svg) continue;
    const { op, png, ready } = await drawing(client, noteId, id, { svg, replica, base: left && (await svgIn(left)), earlier: then, undo: true }, Date.now(), undefined, att);
    undone.ops.push(op);
    undone.pictures.push(await png);
    files.push(ready.then((keep) => { undone.keep.push(...keep); }));
  }
  undone.ready = Promise.all(files);
  undone.ready.catch(() => {});
  return undone;
}
const join = (plan: Plan, { ops, keep, pictures, warnings, ready }: Undone) => {
  const sent = plan.sent;
  plan.ops.push(...ops);
  plan.pictures.push(...pictures);
  plan.warnings.push(...warnings);
  plan.sent = async () => { await Promise.all([sent(), ready]); plan.keep.push(...keep); };
};
// Puts a version back as Apple stored it: its text and styles, tables, drawings and sizes, and its files out of the note's trash.
async function goBack(client: AppleClient, index: AccountIndex, seen: Seen & { folderId: string }, d: Decoded, back: Stored & { at: number }, sent: Sent, unchanged: (summary: string) => Promise<WriteResult>, asking: Asking): Promise<WriteResult> {
  const { related } = seen, noteId = d.record.recordName;
  const then = classifyNoteText(Buffer.from(back.text, "base64"));
  if (then.status !== "ok" || !then.format) throw new Fault("The kept version does not read.");
  const ids = then.embedSlots.flatMap((s) => (s.kind === "attachment" ? [s.ref.attachmentIdentifier] : []));
  await fill(client, related, [...ids, ...(index.owner ? ids.map((id) => userSpecificRecordName(index.owner!, id)) : [])]);
  const ops: Plan["ops"] = [], records = new Map(related), replica = replicaId();
  for (const id of ids) {
    const att = related.get(id), table = back.tables[id];
    if (!att?.recordChangeTag) throw new EditRefused("A file of that version is gone from iCloud, so the version can't come back whole. Read it with history and put back the lines you need.");
    if (att.fields.Deleted?.value === 1) ops.push(revive(att));
    // A table goes back by an edit, as a device undoes one: its old document beside the new would join with it.
    const grid = table ? gridFromTableDocument(parseTableDocument(Buffer.from(table, "base64"))) : null;
    const data = grid && updatedTable(att, grid, replica);
    if (!data) continue;
    const fields = tableFields(data, grid);
    ops.push({ recordName: id, recordType: "Attachment", recordChangeTag: att.recordChangeTag, fields, parentRecordName: att.parentRecordName });
    records.set(id, { ...att, fields: { ...att.fields, ...(fields as unknown as CloudKitRecord["fields"]) } });
  }
  const slots = then.embedSlots, stay = new Set(ids);
  for (const [id, att] of d.attachmentRecords) if (!stay.has(id) && att.recordChangeTag) ops.push(trashed(att));
  // Sizes go back first, so the text reads with them.
  const sizeId = (id: string) => userSpecificRecordName(index.owner!, id), now = parseViewSizeRecords(index.owner ? ids.flatMap((id) => related.get(sizeId(id)) ?? []) : []);
  const sizes = new Map<string, ViewSize | null>([...stay].flatMap((id) => { const size = back.sizes[id] ?? null; return size === (now.get(id) ?? null) ? [] : [[id, size]]; }));
  if (index.owner) for (const o of sizeOps(index.owner, noteId, sizes, new Map(ids.map((id) => [sizeId(id), related.get(sizeId(id))?.recordChangeTag ?? ""])))) records.set(o.recordName, { ...related.get(o.recordName), ...o } as CloudKitRecord);
  const is = await decode(client, index, { ...d.record, fields: { ...d.record.fields, TextDataEncrypted: { ...d.record.fields.TextDataEncrypted!, value: back.text } } }, records);
  const plan: Plan = { paragraphs: then.format, text: then.bodyText, slots, ops, sizes, after: is.markdown, embeds: embedsOf(slots, is.attachmentRecords, (cell) => is.cellText.get(cell)), newTags: [], warnings: [], sources: [], missed: [], keep: [], pictures: [], sent: async () => {} };
  join(plan, await drawingsBack(client, noteId, new Map(ids.map((id) => [id, related.get(id) ?? null])), back, replica));
  const was = toMarkdown(d.markdown), will = toMarkdown(plan.after);
  const runs = parseNoteDocument(new Uint8Array(decompressNoteDocument(Buffer.from(back.text, "base64")))).attributeRuns;
  return save(client, index, seen, d, plan, replica, sent, {
    made: wentBack(back.at), whole: true, settled: () => unchanged("No change: the note already reads that way."),
    summary: editSummary(d.markdown, plan.after, [`The note is as it was at ${isoTime(back.at)}.`, LEFT_BEHIND, ...plan.warnings], "", "", takenOut(was, will, undefined, changedBy(client.accountId, noteId, d.markdown).added) + takenOut(will, was, "Back in the note:")),
    style: (now) => putStyles(now, runs, replica),
    asking,
    // The version came back unseen.
    after: () => kept.delete(client.accountId, readsKey(noteId)),
  });
}

/** Keeps what a request is about to do, and once it is in, forgets earlier ones that never got in. */
type Asking = { remember: (is: string, at: string, clock: number) => void; settle: () => void };
type Saving = {
  /** How the version it makes came to be, for the note's history. */
  made: string;
  summary: string;
  /** The answer when nothing is left to write. */
  settled: () => Promise<WriteResult>;
  /** Styles the text once it is in place; true when that changed something. */
  style: (doc: NoteDocument, lines: ReturnType<typeof changedLines>) => boolean;
  /** Whether each changed line is replaced whole. */
  whole?: boolean;
  unlinked?: string[];
  asking: Asking;
  after: () => void;
};
// Writes a plan over the note as it stands, keeping a version before and after.
async function save(client: AppleClient, index: AccountIndex, seen: Seen & { folderId: string }, d: Decoded, plan: Plan, replica: Uint8Array, sent: Sent, how: Saving): Promise<WriteResult> {
  const { record, related, folderId } = seen, accountId = client.accountId, noteId = record.recordName;
  // Text: byte round-trip gate, splice, formatting overlay, seal. Embeds may only appear where the plan says.
  const textField = record.fields.TextDataEncrypted?.value;
  if (typeof textField !== "string") throw new EditRefused("The note has no readable text. Edit it in Apple Notes.");
  const raw = new Uint8Array(decompressNoteDocument(Buffer.from(textField, "base64")));
  if (!noteDocumentRoundTrips(raw)) throw new EditRefused("The note's document does not round-trip through the editor model. Edit it in Apple Notes.");
  const doc = parseNoteDocument(raw);
  if (doc.text !== d.classified.bodyText) throw new Fault("Decoder disagreement on the note's current text.");
  const keys = embedKeys(d.classified.bodyText, d.classified.embedSlots, plan.text, plan.slots);
  const textChanged = applyTextEdit(doc, plan.text, { replicaId: replica, diffAs: keys, whole: how.whole });
  const styled = how.style(doc, changedLines(keys, plan.paragraphs));
  const owner = plan.sizes.size ? await accountOwner(client, index) : undefined;
  // A file brought back keeps its size record at Apple, which is looked up; new files have none.
  const made = new Set(plan.ops.filter((o) => !("recordChangeTag" in o)).map((o) => o.recordName));
  if (owner) await fill(client, related, [...plan.sizes.keys()].filter((id) => !made.has(id)).map((id) => userSpecificRecordName(owner, id)));
  const sizeTags = new Map([...related.values()].flatMap((r) => (r?.recordType === "Attachment_UserSpecific" ? [[r.recordName, r.recordChangeTag ?? ""] as const] : [])));
  const sizes = owner ? sizeOps(owner, noteId, plan.sizes, sizeTags) : [];
  const answer = (title: string, at: number): WriteResult => ({ id: noteId, changed: true, summary: how.summary, title, at, before, unlinked: how.unlinked ?? [], pictures: plan.pictures });
  let named = 0;
  const finish = (title: string) => {
    const at = keepVersion(accountId, noteId, plan.after, how.made, index.seen.get(noteId)!, named);
    handOut(accountId, noteId, plan.after);
    how.asking.settle();
    how.after();
    rememberSources(accountId, noteId, plan.sources);
    rememberMissed(accountId, noteId, plan.missed);
    return answer(title, at);
  };

  const textSame = !textChanged && !styled && slotsEqual(d.classified.embedSlots, plan.slots) && plan.ops.length === 0;
  if (textSame && !sizes.length) return how.settled();
  // The way back is kept before the write goes out, whatever Apple answers.
  const before = keepVersion(accountId, noteId, d.markdown, OUTSIDE, seen);
  if (textSame) {
    rememberSaved(index, noteId, seen, sizes, await commit(client, sizes));
    return finish(d.classified.titleLine);
  }
  const payload = seal(doc, plan);
  const fields = buildNoteUpdateFields(record, payload, listText(plan), Date.now());
  const ops = [...plan.ops, ...sizes, { recordName: noteId, recordType: "Note", recordChangeTag: record.recordChangeTag ?? "", fields, parentRecordName: record.parentRecordName }];
  named = nextVersion(before);
  sent.tell?.(answer(titleOf(plan.text), named));
  await plan.sent();
  keepDrawings(accountId, plan);
  const inside = textChanged || styled ? undefined : plan.ops.find((o) => "recordChangeTag" in o && (o.fields?.MergeableDataEncrypted || o.fields?.PaperDatabase));
  how.asking.remember(plan.after, inside?.recordName ?? noteId, inside ? reach(accountId, inside as unknown as CloudKitRecord, replica) : writtenTo(doc, replica));
  // Kept for a second run, should Apple save this write yet not say so.
  sent.after = plan.after;
  sent.finish = finish;
  await linkDrawings(client, noteId, ops, related);
  const saved = await commit(client, ops);
  await linkFiles(client, noteId, ops, saved);
  const created = stamp(record, "created");
  const result = finish(rememberWrite(client, index, noteId, seen, ops, saved, plan, folderId, created));
  return { ...result, summary: await checked(client, index, noteId, plan.after, result.summary) };
}
// ---- create -----------------------------------------------------------------

const pendingKey = (requestId: string) => `pending:${requestId}`, reservedKey = (title: string) => `reserved:${lookupHash(titleKey(title))}`;
/** The id a create under way gave its note. */
export const pendingNote = (accountId: string, requestId: string) => kept.get<string>(accountId, pendingKey(requestId)) ?? "";
const firstLine = (markdown: string) => markdown.trim().split("\n", 1)[0]!.replace(/^#+\s*/, "");
/** Gives notes made in one call their ids ahead: the ones a resend already has, new ones for the rest. */
export async function reserveNotes(client: AppleClient, notes: { requestId: string; markdown: string }[]): Promise<Peer[]> {
  const known = notes.map((n) => kept.get<string>(client.accountId, pendingKey(n.requestId)));
  const sent = known.filter((id): id is string => !!id);
  const gone = new Set((sent.length ? await client.lookup(sent) : []).filter(isDeleted).map((r) => r.recordName));
  // The same note given twice is one note.
  const ids = new Map<string, string>();
  return notes.map((n, i) => {
    const old = known[i] && !gone.has(known[i]!) ? known[i]! : undefined, id = ids.get(n.requestId) ?? old ?? newId(), title = firstLine(n.markdown);
    ids.set(n.requestId, id);
    kept.put(client.accountId, pendingKey(n.requestId), id, RETRY_MS);
    kept.put(client.accountId, reservedKey(title), id, RETRY_MS);
    return { id, title, fresh: !old };
  });
}

export const createNote = (client: AppleClient, index: AccountIndex, input: CreateInput, allowed: Set<string>, tell?: Tell) => withLock(`${client.accountId}:create:${input.requestId}`, () => create(client, index, input, allowed, tell));

async function create(client: AppleClient, index: AccountIndex, input: CreateInput, allowed: Set<string>, tell?: Tell): Promise<WriteResult> {
  // The record name is set before the call to Apple, so a retry after a crash finds the note. Past the retry window the same input is a new note.
  const key = pendingKey(input.requestId), sent = kept.get<string>(client.accountId, key);
  // A note that failed among others and comes back corrected takes the id their links point to.
  const reserved = reservedKey(firstLine(input.markdown)), pending = sent ?? kept.get<string>(client.accountId, reserved);
  // A resend finds the live note it made; after a delete it makes a new one.
  const [existing] = pending && !input.peers?.some((p) => p.id === pending && p.fresh) ? await client.lookup([pending]) : [];
  if (sent && existing && !isDeleted(existing)) await landFiles(client, sent);
  if (sent && existing && !isDeleted(existing)) return { id: existing.recordName, changed: false, summary: "Already created.", title: titleOf(decodeField(existing.fields.TitleEncrypted?.value)) };
  const recordName = pending && !existing ? pending : newId();
  if (recordName !== sent) kept.put(client.accountId, key, recordName, RETRY_MS);
  // A reserved id goes to one note, so another note with the same title made meanwhile gets its own. It is free again when this one fails.
  const taken = kept.get<string>(client.accountId, reserved) === recordName;
  if (taken) kept.delete(client.accountId, reserved);
  const once = { loaded: new Map<string, Loading>(), read: newRead() }, write = () => made(client, index, { ...input, markdown: unread(input.markdown) }, allowed, recordName, once, tell);
  return write().catch((e) => { if (e instanceof Replan) return write(); throw e; }).catch((e) => {
    if (taken) kept.put(client.accountId, reserved, recordName, RETRY_MS);
    throw e;
  });
}

async function made(client: AppleClient, index: AccountIndex, input: CreateInput, allowed: Set<string>, recordName: string, { loaded, read }: { loaded: Map<string, Loading>; read: string }, tell?: Tell): Promise<WriteResult> {
  // A new note is an edit of an empty one: every line is new.
  const markdown = normalize(titleFirst("", fromMarkdown(input.markdown)));
  const ctx = { ...draftContext(client, index, allowed, undefined, { id: recordName, title: markdown.split("\n")[0]!.replace(/^#+\s*/, "") }, input.peers), loaded };
  const drafts = await draft([], markdown.split("\n"), ctx);
  const replica = replicaId();
  const plan = await planWrite(client, index, recordName, drafts, replica, ctx);
  if (!plan.text.trim()) throw new EditRefused("The note is empty.");
  const doc = buildInitialNoteDocument(plan.text, replica);
  const reconciled = reconcileNoteFormat(doc, plan.paragraphs, replica);
  if (!reconciled.ok) throw new Fault(`Formatting: ${reconciled.reason}`);
  const payload = seal(doc, plan);

  const now = Date.now();
  const note: RecordCreate = { recordName, recordType: "Note", parentRecordName: input.folderId, fields: buildNoteCreateFields(payload, listText(plan), now, input.folderId, replicaMaps(client.accountId)) };
  const owner = plan.sizes.size ? await accountOwner(client, index) : undefined;
  const ops = [note, ...plan.ops, ...(owner ? sizeOps(owner, recordName, plan.sizes, new Map()) : [])];
  const answer: WriteResult = { id: recordName, changed: true, summary: `Created in ${folderPath(index, input.folderId)}.${[...plan.warnings, ...ctx.shared].map((w) => ` ${w}`).join("")}${readsBack(plan, markdown) || (ctx.unlinked.size ? "" : AS_SENT)}`, title: titleOf(plan.text), read, unlinked: [...ctx.unlinked], pictures: plan.pictures };
  tell?.(answer);
  await plan.sent();
  keepDrawings(client.accountId, plan);
  const saved = await commitNew(client, recordName, ops);
  // An account's first note names the owner only once saved, and preview sizes are stored under it.
  const named = plan.sizes.size && !owner ? saved.get(recordName) : undefined;
  if (named) rememberOwner(index, zoneOwner(named));
  if (named && index.owner) {
    const late = sizeOps(index.owner, recordName, plan.sizes, new Map());
    for (const [name, r] of await commit(client, late)) saved.set(name, r);
    ops.push(...late);
  }
  handOut(client.accountId, recordName, plan.after);
  keepRead(client.accountId, recordName, { no: answer.read!, text: plan.after });
  rememberSources(client.accountId, recordName, plan.sources);
  rememberMissed(client.accountId, recordName, plan.missed);
  rememberWrite(client, index, recordName, undefined, ops, saved, plan, input.folderId, now);
  keepVersion(client.accountId, recordName, plan.after, "created here", index.seen.get(recordName)!);
  return { ...answer, summary: await checked(client, index, recordName, plan.after, answer.summary) };
}
