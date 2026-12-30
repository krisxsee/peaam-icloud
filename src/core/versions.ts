import type { AppleClient } from "../apple/client";
import type { CloudKitRecord } from "../apple/codec/cloudkit";
import type { ViewSize } from "../apple/codec/attachmentViewSize";
import { PAPER_UTI, TABLE_UTI } from "../apple/codec/uti";
import { kept } from "../store";
import { CARD_LINES, EditRefused, SEPARATOR, toMarkdown } from "./edit";
import { unnumbered } from "./layout";
import type { AccountIndex, Seen } from "./index";
import { DAY, fileKey, type ReadNote, parseViewSizeRecords, visibleNote } from "./note";

// The markdown last handed out, kept a day: the next edit merges from it. Several copies are kept, newest first, so each chat edits from the one it read.
const COPIES = 10;
const copiesKey = (noteId: string) => `copies:${noteId}`;
export const handedOut = (accountId: string, noteId: string) => kept.get<string[]>(accountId, copiesKey(noteId)) ?? [];
export const handOut = (accountId: string, noteId: string, markdown: string) => kept.put(accountId, copiesKey(noteId), [markdown, ...handedOut(accountId, noteId).filter((m) => m !== markdown)].slice(0, COPIES), DAY);
// A note's versions, each under its time to the second: after every edit, and before one when the note had changed elsewhere.
// Each keeps the note as Apple stores it: its text, its tables, its preview sizes and where each drawing's file is kept. Other files keep their own records.
export type Stored = { text: string; tables: Record<string, string>; sizes: Record<string, ViewSize>; drawings?: Record<string, string> };
type Version = Stored & { note: string; made: string };
const storedAs = ({ record, related }: Seen): Stored => {
  const all = [...related.values()].flatMap((r) => r ?? []);
  return {
    text: record.fields.TextDataEncrypted!.value as string,
    tables: Object.fromEntries(all.flatMap((r) => (r.fields.UTI?.value === TABLE_UTI && typeof r.fields.MergeableDataEncrypted?.value === "string" ? [[r.recordName, r.fields.MergeableDataEncrypted.value]] : []))),
    sizes: Object.fromEntries(parseViewSizeRecords(all)),
    drawings: Object.fromEntries(all.flatMap((r) => { const file = r.fields.UTI?.value === PAPER_UTI && fileKey(r.fields); return file ? [[r.recordName, file]] : []; })),
  };
};
export const OUTSIDE = "changed outside this service";
const VERSION_DAYS = 7, SECOND = 1000, HOUR = 3_600_000;
const versionKey = (noteId: string) => `version:${noteId}:`;
const versionTimes = (accountId: string, noteId: string) => kept.keys(accountId, versionKey(noteId)).map((k) => Number(k.slice(versionKey(noteId).length)));
const versionAt = (accountId: string, noteId: string, at: number) => kept.get<Version>(accountId, versionKey(noteId) + at);
export const nextVersion = (last: number) => Math.max(Math.floor(Date.now() / SECOND) * SECOND, last + SECOND);
// Keeps the note as it is, and returns its version's time, the one already named to the AI when still free. Versions within one second take the next one, so a time names one.
export function keepVersion(accountId: string, noteId: string, markdown: string, made: string, seen: Seen, named = 0): number {
  const times = versionTimes(accountId, noteId), last = times.at(-1) ?? 0, now = { note: toMarkdown(markdown), ...storedAs(seen) };
  const was = last ? versionAt(accountId, noteId, last) : null;
  if (was && Bun.deepEquals({ ...now, made: was.made }, was)) { kept.put(accountId, versionKey(noteId) + last, was, VERSION_DAYS * DAY); return last; }
  // Past a day only the last version of each hour stays, and the oldest, which is the note before the first edit.
  times.forEach((t, i) => { if (i && t < Date.now() - DAY && Math.floor(t / HOUR) === Math.floor((times[i + 1] ?? 0) / HOUR)) kept.delete(accountId, versionKey(noteId) + t); });
  const at = named > last ? named : nextVersion(last);
  kept.put(accountId, versionKey(noteId) + at, { ...now, made } satisfies Version, VERSION_DAYS * DAY);
  return at;
}
const drawingFile = (accountId: string, file: string | undefined) => { const bytes = file ? kept.get<string>(accountId, file) : null; return bytes ? new Uint8Array(Buffer.from(bytes, "base64")) : undefined; };
/** A drawing's file in the version before it last changed, or in a named one. */
export function drawingBefore(accountId: string, noteId: string, att: CloudKitRecord, version?: Stored): Uint8Array | undefined {
  const now = fileKey(att.fields), of = (v: Stored | null) => v?.drawings?.[att.recordName];
  if (version) return drawingFile(accountId, of(version));
  for (const at of versionTimes(accountId, noteId).reverse()) { const file = of(versionAt(accountId, noteId, at)); if (file && file !== now) return drawingFile(accountId, file); }
}
/** A drawing's file as this service last left it, so what came later is the user's. */
export const drawingLeft = (accountId: string, noteId: string, id: string): Uint8Array | undefined => {
  for (const at of versionTimes(accountId, noteId).reverse()) { const v = versionAt(accountId, noteId, at); if (v && v.made !== OUTSIDE) return drawingFile(accountId, v.drawings?.[id]); }
};
// The texts agents read, newest first, kept a day, each under the number its reference carries: chats look the same, so a rewrite
// names the text it was made from. A long one keeps how far it was shown, and only one shown to its end may be replaced whole.
type Read = { no: string; text: string; to?: number };
export const readsKey = (noteId: string) => `whole:${noteId}`;
// Reads kept by 0.9.5 and before are texts alone.
const readsOf = (accountId: string, noteId: string): Read[] => (kept.get<(string | Read)[]>(accountId, readsKey(noteId)) ?? []).map((r) => (typeof r === "string" ? { no: "", text: r } : r));
export const newRead = () => String(Math.floor(Math.random() * 1e9)).padStart(9, "0");
/** Keeps a read in place of the last one under its number. One shown in part leaves the last whole one until it is whole itself. */
export const keepRead = (accountId: string, noteId: string, read: Read) =>
  kept.put(accountId, readsKey(noteId), [read, ...readsOf(accountId, noteId).filter((r) => r.no !== read.no || (read.to !== undefined && r.to === undefined))].slice(0, COPIES), DAY);
/** The text read whole under a number, or every text read whole, newest first. */
export const wholeReads = (accountId: string, noteId: string, no?: string) => [...new Set(readsOf(accountId, noteId).flatMap((r) => (r.to === undefined && (!no || r.no === no) ? [r.text] : [])))];
/** The number for a reply that shows a note from `start`: the one the call names, else of the read it goes on from, or a new one at the top. */
export const readNo = (accountId: string, note: ReadNote, start: number, named?: string) => named ?? (start ? readsOf(accountId, note.id).find((r) => r.text === note.markdown && (r.to ?? start) >= start)?.no : newRead());
/** Counts a part of a note as shown. A read in parts is whole once every part of the same text was shown from the top. */
export function noteShown(accountId: string, { id, markdown: text }: ReadNote, start: number, end: number, no: string) {
  const shown = Math.max(0, ...readsOf(accountId, id).map((r) => (r.no === no && r.text === text ? r.to ?? text.length : 0)));
  if (start > shown) return;
  const to = Math.max(shown, end);
  keepRead(accountId, id, { no, text, ...(to < text.length && { to }) });
  // A rewrite sent after a new read is a new change.
  if (to >= text.length) for (const ask of kept.keys(accountId, askKey(id, REWRITE))) kept.delete(accountId, ask);
}
// A link shows its note's id only while that note is there and shared, so texts are compared without it.
export const plainLinks = (markdown: string) => markdown.replace(/\\?\|note:[^\]|\s]+\]\]/g, "]]");
// Versions kept by 0.9.3 and before lack joiners and narrow spaces, so texts are compared without them.
const unjoined = (text: string) => text.replace(/[\u200c\u200d\u2000-\u200a\u202f]/g, "");
// Devices retitle a card from its page, so cards are compared by address and size.
export const plain = (markdown: string) => unjoined(plainLinks(markdown)).replace(CARD_LINES, (line, _title, url: string, size = "") => (url.startsWith("http") ? `![](${url}${size})` : line));
// A link's title, before the note's id. A link follows its note's rename, so it isn't a change.
const LINK_TITLE = /\[\[[^\]|\\\n]*(?=\\?\|\s*note:([\w-]+)\s*\]\])/g;
export const retitled = (was: string, now: string) => {
  const titles = new Map([...now.matchAll(LINK_TITLE)].map(([title, id]) => [id, title]));
  return was.replace(LINK_TITLE, (title, id: string) => titles.get(id) ?? title);
};
// What devices changed since this service's last write, until a read has shown the note whole as it is. A device types on
// an old copy until it syncs, which takes minutes with Notes in the background, and Apple then joins both texts into one line.
export function changedSince(accountId: string, noteId: string, markdown: string): string {
  if (wholeReads(accountId, noteId).includes(markdown)) return "";
  const { at, added, removed } = changedBy(accountId, noteId, markdown);
  const lines = [...added.map((l) => `+ ${brief(l)}`), ...removed.map((l) => `- ${brief(l)}`)];
  return lines.length ? `${listed(`The user changed these lines since your write at ${isoTime(at)}, and they stay:`, lines).trim()}\nIf two texts ran together in a line, fix that line here with edit.` : "";
}
/** Lines devices added and took out since this service's last write, that write's text, and the time of the version before it. */
export function changedBy(accountId: string, noteId: string, markdown: string): { at: number; added: string[]; removed: string[]; wrote?: string; before?: number } {
  let last: Version | null = null;
  // A version kept before a write that Apple refused is the user's, not this service's.
  const all = versionTimes(accountId, noteId), at = all.findLast((t) => (last = versionAt(accountId, noteId, t)) && last.made !== OUTSIDE);
  if (!at) return { at: 0, added: [], removed: [] };
  const current = toMarkdown(markdown), was = plain(retitled(last!.note, current)), now = plain(current);
  if (was === now) return { at, added: [], removed: [] };
  // A device writes its math answers in its own number format, so a line whose answer keeps its value is unchanged.
  const added = solid(linesLost(now, was)), removed = solid(linesLost(was, now)), left = removed.map(byValue);
  const moved = added.filter((l) => { const i = left.indexOf(byValue(l)); if (i >= 0) left[i] = "\0"; return i < 0; });
  return { at, added: moved, removed: removed.filter((_, i) => left[i] !== "\0"), wrote: last!.note, before: all.findLast((t) => t < at) };
}
// A math answer written with any grouping and decimal mark, as its value: = 48.400,00 and = 48400 are one.
const byValue = (line: string) => line.replace(/(?<=\s=\s.*)(?:\d[\d.,'\u00a0\u202f\u2009]*\d|\d)/g, (n) => {
  const mark = Math.max(n.lastIndexOf("."), n.lastIndexOf(",")), tail = mark < 0 ? "" : n.slice(mark + 1);
  const whole = mark < 0 || /^\d{3}$/.test(tail) ? n : n.slice(0, mark);
  return String(Number(`${whole.replace(/\D/g, "")}.${whole === n ? "" : tail.replace(/\D/g, "")}`));
});
/** A version's time as the agent reads and passes it. */
export const isoTime = (at: number) => new Date(at).toISOString().replace(".000", "");
// The note as it was at a time: the newest version by then.
export function versionBy(accountId: string, noteId: string, time: string): Version & { at: number } {
  const at = versionTimes(accountId, noteId).findLast((t) => t <= Date.parse(time)), version = at ? versionAt(accountId, noteId, at) : undefined;
  if (!at || !version?.text) throw new EditRefused(`No version of this note from ${time}. Read it with history: true for the times it has.`);
  return { ...version, at };
}
// Lines of one text missing from another, each counted as often as it stands. A list line under another number is still there.
export const linesLost = (from: string, to: string) => {
  const left = new Map<string, number>(), bare = unnumbered(from).split("\n");
  for (const l of unnumbered(to).split("\n")) left.set(l, (left.get(l) ?? 0) + 1);
  return from.split("\n").filter((_, i) => { const l = bare[i]!, n = left.get(l) ?? 0; left.set(l, n - 1); return n <= 0; });
};
export const solid = (lines: string[]) => lines.filter((l) => l.trim() && !SEPARATOR.test(l));
/** A line short enough to recognize. */
export const brief = (line: string) => (line.length > 100 ? `${line.slice(0, 100)}…` : line);
export const takenOut = (before: string, after: string, head = "Taken out:", typed: string[] = []) => {
  // A line pushed deeper or shallower is still there.
  const bare = (text: string) => unnumbered(text).split("\n").map((l) => l.trim()).join("\n");
  const gone = linesLost(bare(before), bare(after)), mine = new Set(typed.map((l) => plain(bare(l))));
  const out = solid(before.split("\n").filter((l) => { const i = gone.indexOf(bare(l)); if (i >= 0) gone.splice(i, 1); return i >= 0; }));
  // Lines the user typed since the last write here are named apart, so the AI tells the user.
  const theirs = out.filter((l) => mine.has(plain(bare(l))));
  return listed("Typed by the user in Notes since the last write here, and taken out too:", theirs.map(brief), 20) + listed(head, out.filter((l) => !theirs.includes(l)).map(brief), 20);
};
/** A shared note's versions, newest first: when each came, how, and what it changed from the one before. */
export async function noteVersions(client: AppleClient, index: AccountIndex, noteId: string) {
  await visibleNote(client, index, noteId);
  let before: string | undefined;
  return versionTimes(client.accountId, noteId).flatMap((at) => {
    const v = versionAt(client.accountId, noteId, at);
    if (!v) return [];
    const was = before ?? v.note;
    before = v.note;
    return [{ at, made: v.made, removed: solid(linesLost(was, v.note)), added: solid(linesLost(v.note, was)) }];
  }).reverse();
}
// The folder a note was in when this service deleted it: move may bring the note back while that folder is shared or gone.
// Its key holds the time of that move, so once the user moves the note, it no longer fits.
export const deletedKey = (noteId: string, at: unknown) => `deleted:${noteId}:${at}`;
/** An agent's text with each note's id alone, without the number of a read. */
export const unread = (text: string) => text.replace(/(\bnote:[0-9A-F]{8}-[0-9A-F-]{27})@\d+/gi, "$1");
// Web addresses turned into files and files copied by an edit, kept a day per note, so an agent can still use the old address or id.
const sourcesKey = (noteId: string) => `sources:${noteId}`;
export function rememberSources(accountId: string, noteId: string, sources: [string, string][]) {
  if (sources.length) kept.put(accountId, sourcesKey(noteId), { ...kept.get<Record<string, string>>(accountId, sourcesKey(noteId)), ...Object.fromEntries(sources) }, DAY);
}
export function bySource(accountId: string, noteId: string, note: string): (text: string) => string {
  const known = Object.entries(kept.get<Record<string, string>>(accountId, sourcesKey(noteId)) ?? {});
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (text) => known.reduce((t, [url, id]) => !url.startsWith("http") ? (note.includes(url) ? t : t.replaceAll(url, id)) : t.replace(new RegExp(`(!\\[[^\\]\\n]*\\]\\()${escape(url)}(?=[\\s)])`, "g"), `$1attachment:${id}`), unread(text));
}
// Web addresses whose download failed, so a new address in their place is known to be the file's.
const missedKey = (noteId: string) => `missed:${noteId}`;
export const missedFiles = (accountId: string, noteId: string): Set<string> => new Set(kept.get<string[]>(accountId, missedKey(noteId)));
export function rememberMissed(accountId: string, noteId: string, urls: string[]) {
  if (urls.length) kept.put(accountId, missedKey(noteId), [...missedFiles(accountId, noteId).union(new Set(urls))], VERSION_DAYS * DAY);
}
// The lines that differ from what was sent, so the AI needs no read to check.
export const listed = (head: string, lines: string[], most = 8) => (lines.length ? `\n${head}\n${lines.slice(0, most).join("\n")}${lines.length > most ? `\n…and ${lines.length - most} more lines.` : ""}` : "");
export const REWRITE = "whole:";
export const askKey = (noteId: string, ask: string) => `ask:${noteId}:${ask}`;
