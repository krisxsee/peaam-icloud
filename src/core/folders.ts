import { busyAnswer, CloudKitError, Unsure, type AppleClient } from "../apple/client";
import type { CloudKitRecord, RecordUpdate } from "../apple/codec/cloudkit";
import { buildFolderCreateFields, buildFolderMoveFields, buildFolderRenameFields, buildNoteMoveFields, TRASH_FOLDER_RECORD_NAME } from "../apple/codec/encodeNoteRecord";
import { grants, kept, noteIndex } from "../store";
import { isGone } from "../apple/codec/decodeNoteRecord";
import { EditRefused } from "./edit";
import { QUICK_NOTES, built, descendants, folderDeletedKey, fixedFolder, isTrash, titleOf, folderPath, refreshFolders, rememberFolder, rememberPlacement, stillReading, syncIndex, type AccountIndex } from "./index";
import { allowedFolders, defaultFolder } from "./scope";
import { findFolder, namesakes } from "./search";
import { newId } from "./records";
import { Conflict, DAY, Gone, Partly, type Tell, type TellAll, type WriteResult, decodeField, isDeleted, lookupMap, refName, visibleFolder, withLock } from "./note";
import { brief, deletedKey, listed } from "./versions";
import { NOTES_PER_REQUEST, commit, commitNew, recheck, send } from "./send";

// The Notes app shows folders five levels deep and lists deeper ones side by side.
const LEVELS = 5;
function fits(index: AccountIndex, parentId: string, levels: number) {
  const depth = (id: string | null | undefined): number => (id ? 1 + depth(index.folders.get(id)?.parentId) : 0);
  if (depth(parentId) + levels > LEVELS) throw new EditRefused(`Nothing was changed: Apple Notes nests folders ${LEVELS} levels deep, and this would make ${depth(parentId) + levels}. Use a shorter path, or a folder higher up.`);
}

async function createFolder(client: AppleClient, index: AccountIndex, name: string, parentId: string, allowed: Set<string>): Promise<string> {
  if (!allowed.has(parentId)) throw new EditRefused("Parent folder is not shared. Name a path inside a shared folder.");
  const recordName = newId();
  await commitNew(client, recordName, [{ recordName, recordType: "Folder", parentRecordName: parentId, fields: buildFolderCreateFields(name, parentId, Date.now()) }]);
  rememberFolder(client.accountId, index, { id: recordName, title: name, parentId });
  stayShared(client.accountId, index, recordName);
  allowed.add(recordName);
  return recordName;
}

// A folder made or moved inside a shared one is shared, with its own grant when the parent's doesn't cover children.
function stayShared(accountId: string, index: AccountIndex, folderId: string) {
  if (!allowedFolders(accountId, index).has(folderId)) grants.replace(accountId, [...grants.list(accountId), { folder_id: folderId, include_children: true }]);
}

// Every folder Apple has now, and which of them are shared.
export async function syncAllowed(client: AppleClient, index: AccountIndex, allowed: Set<string>, sync = syncIndex) {
  await sync(client);
  allowed.clear();
  for (const id of allowedFolders(client.accountId, index)) allowed.add(id);
}

// Resolves a folder by reference, path or name, creating missing parts under the nearest shared parent. One at a time per path, so two writes make one folder.
// `under` is how many levels of folders are to go inside it.
export function resolveOrCreateFolder(client: AppleClient, index: AccountIndex, folderInput: string, allowed: Set<string>, under = 0): Promise<{ id: string; made: boolean }> {
  return withLock(`${client.accountId}:folder:${folderInput.trim().toLowerCase()}`, () => createPath(client, index, folderInput, allowed, under));
}

async function createPath(client: AppleClient, index: AccountIndex, folderInput: string, allowed: Set<string>, under: number): Promise<{ id: string; made: boolean }> {
  // Syncs folders first, so one made on a device is found and one deleted there takes no note. When the feed is late, a known folder is asked for itself, and only an unknown one waits.
  if (!index.ready && !allowed.has(findFolder(index, allowed, folderInput) ?? "")) await built(index);
  if (index.ready) {
    await syncAllowed(client, index, allowed, refreshFolders);
    const known = index.behind ? findFolder(index, allowed, folderInput) : null;
    if (index.behind && !(known && (await client.lookup([known])).some((r) => !isDeleted(r)))) await syncAllowed(client, index, allowed);
  }
  if (isTrash(index, folderInput)) throw new EditRefused("Nothing was changed: only the delete tool puts notes and folders in Recently Deleted. Call delete with the same reference.");
  const direct = findFolder(index, allowed, folderInput);
  if (direct === QUICK_NOTES) throw new EditRefused(QUICK_NOTES_FIXED);
  if (direct && allowed.has(direct)) return { id: direct, made: false };
  if (!index.ready) throw new EditRefused(stillReading(index));
  if (/^\s*folder:/.test(folderInput)) throw new Gone("Folder not found.");
  const segments = folderInput.split("/").map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) throw new EditRefused("Folder path is empty. Pass a folder name, or leave folder out for the default.");
  let parentId: string | null = null;
  let made = false;
  for (let i = 0; i < segments.length; i++) {
    const want = segments[i]!.toLowerCase();
    // Only shared folders and their visible parents count: an unshared folder reads as missing, and one of the same name is made in the shared space.
    const existing = findFolder(index, allowed, segments.slice(0, i + 1).join("/")) ?? [...allowed].map((id) => index.folders.get(id)).find((f) => f?.title.toLowerCase() === want && f.parentId === parentId)?.id;
    if (existing) { parentId = existing; continue; }
    // A new folder with no shared parent named goes where a note with no folder goes.
    if (!parentId) parentId = defaultFolder(index, allowed);
    if (!parentId || !allowed.has(parentId)) throw new EditRefused(`Cannot create "${segments[i]}": ${i ? `"${segments.slice(0, i).join("/")}" is` : "the top level is"} not shared. Leave folder out for the default, or name a path inside a shared folder.`);
    if (!made) fits(index, parentId, segments.length - i + under);
    parentId = await createFolder(client, index, segments[i]!, parentId, allowed);
    made = true;
  }
  if (!parentId || !allowed.has(parentId)) throw new EditRefused(`"${folderInput}" exists but is not shared.`);
  // Apple reports a folder's deletion only after a sync has seen the folder.
  if (made) syncIndex(client).catch(() => {});
  return { id: parentId, made };
}

// Only the user's devices move notes in or out of Quick Notes.
const QUICK_NOTES_FIXED = "Quick Notes is Apple's own folder: notes enter and leave it only on the user's devices. Pick another folder.";

function resolveFolder(index: AccountIndex, allowed: Set<string>, ref: string): string {
  const id = ref.trim().replace(/^folder:/, "");
  const found = allowed.has(id) ? id : findFolder(index, allowed, ref);
  if (!found || !allowed.has(found)) throw index.ready ? new Gone("Folder not found.") : new EditRefused(stillReading(index));
  if (fixedFolder(found)) throw new EditRefused(`"${index.folders.get(found)?.title}" is Apple's own folder and stays as it is.`);
  return found;
}

// Apple updates a folder itself when notes land in it, so a write to one that just changed, or that Apple didn't confirm, fetches it again and goes once more.
async function writeFolder(client: AppleClient, folderId: string, fields: Record<string, unknown>, parentRecordName?: string, tell?: () => void): Promise<void> {
  const write = async () => {
    const [record] = await client.lookup([folderId]);
    if (!record || record.recordType !== "Folder") throw new Gone("Folder not found.");
    tell?.();
    await commit(client, [{ recordName: folderId, recordType: "Folder", recordChangeTag: record.recordChangeTag ?? "", fields: fields as RecordUpdate["fields"], ...(parentRecordName ? { parentRecordName } : {}) }]);
  };
  await write().catch((e) => { if (!(e instanceof Conflict || e instanceof Unsure)) throw e; return recheck(e, write); });
}

export async function renameFolder(client: AppleClient, index: AccountIndex, folderInput: string, name: string, allowed: Set<string>, tell?: Tell): Promise<WriteResult> {
  if (name.includes("/")) throw new EditRefused("A folder name has no slashes. To put the folder elsewhere, pass folder.");
  await syncAllowed(client, index, allowed, refreshFolders);
  const folderId = resolveFolder(index, allowed, folderInput);
  const answer: WriteResult = { id: folderId, changed: true, summary: `Renamed to "${name}".`, title: name };
  await writeFolder(client, folderId, buildFolderRenameFields(name, Date.now()), undefined, () => tell?.(answer));
  rememberFolder(client.accountId, index, { id: folderId, title: name, parentId: index.folders.get(folderId)?.parentId ?? null });
  return answer;
}

export async function moveFolder(client: AppleClient, index: AccountIndex, folderInput: string, targetInput: string, allowed: Set<string>, tell?: Tell): Promise<WriteResult> {
  await syncAllowed(client, index, allowed, refreshFolders);
  const folderId = resolveFolder(index, allowed, folderInput);
  const inside = new EditRefused("Nothing was changed: a folder can't move into itself. Name a folder outside it.");
  // Checked along the path first, so a refused move makes no folder.
  const parts = targetInput.split("/");
  if (parts.some((_, i) => findFolder(index, allowed, parts.slice(0, i + 1).join("/")) === folderId)) throw inside;
  const levels = (id: string): number => 1 + Math.max(0, ...[...index.folders.values()].filter((f) => f.parentId === id).map((f) => levels(f.id)));
  const targetId = (await resolveOrCreateFolder(client, index, targetInput, allowed, levels(folderId))).id;
  if (descendants(index, folderId).has(targetId)) throw inside;
  if (index.folders.get(folderId)?.parentId === targetId) return { id: folderId, changed: false, summary: `Already in ${folderPath(index, targetId)}.`, title: index.folders.get(folderId)?.title ?? "" };
  fits(index, targetId, levels(folderId));
  const title = index.folders.get(folderId)?.title ?? "", answer: WriteResult = { id: folderId, changed: true, summary: `Moved to ${folderPath(index, targetId)}.`, title };
  await writeFolder(client, folderId, buildFolderMoveFields(targetId, Date.now()), targetId, () => tell?.(answer));
  rememberFolder(client.accountId, index, { id: folderId, title, parentId: targetId });
  stayShared(client.accountId, index, folderId);
  return answer;
}

// Folders go to Recently Deleted with their notes: all notes together, then folders deepest first. A full sync
// comes first, so a note just added on a device goes too. A folder whose notes couldn't all move stays and says why.
export async function deleteFolders(client: AppleClient, index: AccountIndex, ids: string[], allowed: Set<string>, tell?: TellAll): Promise<Map<string, WriteResult | Error>> {
  const out = new Map<string, WriteResult | Error>();
  await syncAllowed(client, index, allowed);
  // A folder goes only when it and every folder inside are shared and the user's own.
  ids = ids.filter((id) => {
    try {
      resolveFolder(index, allowed, id);
      if ([...descendants(index, id)].some((f) => !allowed.has(f))) throw new EditRefused("A folder inside it is not shared, so it stays. Delete its notes instead.");
      return true;
    } catch (e) {
      out.set(id, e as Error);
      return false;
    }
  });
  const trees = new Map(ids.map((id) => [id, descendants(index, id)]));
  const inside = new Set([...trees.values()].flatMap((t) => [...t]));
  const notes = [...index.notes.values()].filter((n) => inside.has(n.folderId)).map((n) => [n.id, n.folderId] as const);
  const gone = (id: string, moved: number): WriteResult => ({ id, changed: true, summary: moved ? `Deleted; its ${moved} note${moved === 1 ? " is" : "s are"} in Recently Deleted.` : "Deleted.", title: titles.get(id)! });
  const titles = new Map(ids.map((id) => [id, index.folders.get(id)?.title ?? ""]));
  if (ids.length) tell?.(new Map([...out, ...ids.map((id) => [id, gone(id, notes.filter(([, folder]) => trees.get(id)!.has(folder)).length)] as const)]));
  const [trashed, records] = await Promise.all([trashNotes(client, index, notes.map(([id]) => id), allowed), client.lookup([...inside])]);
  const going = new Set<string>();
  for (const id of ids) {
    const results = notes.filter(([, folder]) => trees.get(id)!.has(folder)).map(([note]) => trashed.get(note));
    const failed = results.find((r) => r instanceof Error);
    const moved = results.filter((r) => r && !(r instanceof Error) && r.changed).length;
    if (failed) { out.set(id, moved ? new Partly(`The folder stays, since a note in it could not be deleted; ${moved} of its notes are in Recently Deleted.`, failed) : failed); continue; }
    for (const f of trees.get(id)!) going.add(f);
    out.set(id, gone(id, moved));
  }
  const depth = (id: string) => folderPath(index, id).split("/").length;
  const folders = records.filter((r) => r.recordType === "Folder" && going.has(r.recordName));
  const drop = (id: string) => { index.folders.delete(id); allowed.delete(id); noteIndex.deleteFolder(client.accountId, id); };
  try {
    for (const level of [...new Set(folders.map((r) => depth(r.recordName)))].sort((a, b) => b - a)) {
      const batch = folders.filter((r) => depth(r.recordName) === level), names = batch.map((r) => r.recordName);
      await commit(client, batch.map((r) => ({ recordName: r.recordName, recordType: "Folder", recordChangeTag: r.recordChangeTag ?? "", delete: true as const })))
        .catch((e) => recheck(e, async () => { if ((await client.lookup(names)).length) throw e; }));
      names.forEach(drop);
      for (const id of names) kept.put(client.accountId, folderDeletedKey(id), Date.now(), DAY);
    }
    going.forEach(drop);
  } catch (e) {
    for (const id of ids) if (going.has(id) && index.folders.has(id)) out.set(id, new Partly("The notes in this folder are in Recently Deleted. The folder itself was not deleted.", e));
  }
  return out;
}

// ---- move and trash -----------------------------------------------------------

type Relocation = { fields: Record<string, unknown>; parentRecordName?: string } | null;
type Relocated = { record: CloudKitRecord; tag: string; changed: boolean };

// Moves notes together, each landing or failing alone, from the notes and folders as Apple has them now. One that changed
// meanwhile is fetched once more, and one Apple was too busy for up to four times, with a longer wait each time; found in
// place after its write went out, it was moved by it.
const MOVE_TRIES = 5;
async function relocate(client: AppleClient, ids: string[], target: (record: CloudKitRecord) => Relocation | Promise<Relocation>, tell?: (moving: Map<string, Relocated | Error>) => void): Promise<Map<string, Relocated | Error>> {
  const out = new Map<string, Relocated | Error>();
  const sent = new Map<string, CloudKitRecord>();
  let todo = ids, busy = false;
  for (let attempt = 0; todo.length && attempt < MOVE_TRIES; attempt++) {
    if (busy) await Bun.sleep(500 * 2 ** (attempt - 1));
    busy = false;
    const fetched = await Promise.all([lookupMap(client, todo), refreshFolders(client)]).then(([notes]) => notes, (e: Error) => e);
    if (fetched instanceof Error) { for (const id of todo) out.set(id, sent.has(id) ? new Unsure() : fetched); break; }
    const again: string[] = [];
    const ops: RecordUpdate[] = [];
    for (const id of todo) {
      const record = fetched.get(id);
      if (!record || record.recordType !== "Note") { out.set(id, new Gone("Note not found.")); continue; }
      try {
        const op = await target(record);
        const first = sent.get(id);
        if (op) {
          sent.set(id, record);
          ops.push({ recordName: id, recordType: "Note", recordChangeTag: record.recordChangeTag ?? "", fields: op.fields as RecordUpdate["fields"], parentRecordName: op.parentRecordName });
        } else if (first) out.set(id, { record: first, tag: record.recordChangeTag ?? "", changed: true });
        else out.set(id, { record, tag: record.recordChangeTag ?? "", changed: false });
      } catch (e) {
        out.set(id, e instanceof Error ? e : new Error(String(e)));
      }
    }
    if (!attempt && ops.length) tell?.(new Map([...out, ...[...sent].map(([id, record]) => [id, { record, tag: "", changed: true }] as const)]));
    const parts = Array.from({ length: Math.ceil(ops.length / NOTES_PER_REQUEST) }, (_, i) => ops.slice(i * NOTES_PER_REQUEST, (i + 1) * NOTES_PER_REQUEST));
    const answers = await Promise.all(parts.map(async (part) => ({ part, results: await send(client, part, false).catch((e: Error) => e) })));
    for (const { part, results } of answers) if (results instanceof Error) for (const { recordName: id } of part) {
      if (results instanceof Unsure && attempt < MOVE_TRIES - 1) { busy = true; again.push(id); } else out.set(id, results);
    }
    else for (const r of results) {
      const record = sent.get(r.recordName)!;
      if (r.ok) out.set(r.recordName, { record, tag: r.record.recordChangeTag ?? "", changed: true });
      else {
        const refused = r.code === "CONFLICT" ? new Conflict("Apple rejected the write because the note changed. Send it again.") : new CloudKitError(200, r.code, r.reason);
        // Apple can turn down a whole batch over one changed note: the others go again too.
        if (busyAnswer(refused) && attempt < MOVE_TRIES - 1) { busy = true; again.push(r.recordName); }
        else if (!attempt && (refused instanceof Conflict || r.code === "ATOMIC_ERROR")) again.push(r.recordName);
        else out.set(r.recordName, busyAnswer(refused) ? new Unsure() : refused);
      }
    }
    todo = again;
  }
  return out;
}

// Notes into a folder, resolved or made once, when the first note needs it.
export async function moveNotes(client: AppleClient, index: AccountIndex, ids: string[], folder: string, allowed: Set<string>, tell?: TellAll): Promise<Map<string, WriteResult | Error>> {
  let dest: { id: string; made: boolean } | undefined;
  // The folder each note left.
  const left = new Map<string, string>();
  const answers = (moved: Map<string, Relocated | Error>) => new Map([...moved].map(([id, m]): [string, WriteResult | Error] => {
    if (m instanceof Error) return [id, m];
    const where = folderPath(index, dest!.id);
    return [id, { id, changed: m.changed, summary: m.changed ? `Moved from ${left.get(id)} to ${where}${dest!.made ? ", a folder made for it" : ""}.` : `Already in ${where}.`, title: titleOf(decodeField(m.record.fields.TitleEncrypted?.value)) }];
  }));
  const moved = await relocate(client, ids, async (r) => {
    const from = refName(r.fields.Folder) === TRASH_FOLDER_RECORD_NAME && kept.get<string>(client.accountId, deletedKey(r.recordName, r.fields.FoldersModificationDate?.value));
    if (!from && !isGone(r) && refName(r.fields.Folder) === TRASH_FOLDER_RECORD_NAME) throw new EditRefused("This note is in Recently Deleted in Apple Notes. Only the user restores it, there.");
    const current = from && (allowed.has(from) || !index.folders.has(from)) ? TRASH_FOLDER_RECORD_NAME : visibleFolder(client, index, r);
    if (current === QUICK_NOTES) throw new EditRefused(QUICK_NOTES_FIXED);
    dest ??= await resolveOrCreateFolder(client, index, folder, allowed);
    if (current === dest.id) return null;
    left.set(r.recordName, current === TRASH_FOLDER_RECORD_NAME ? "Recently Deleted" : folderPath(index, current));
    return { fields: buildNoteMoveFields(r, dest.id, Date.now()), parentRecordName: dest.id };
  }, (moving) => tell?.(answers(moving)));
  for (const [id, m] of moved) if (!(m instanceof Error) && m.changed) rememberPlacement(client.accountId, index, id, dest!.id, m.tag);
  return answers(moved);
}

export async function trashNotes(client: AppleClient, index: AccountIndex, ids: string[], allowed: Set<string>, tell?: TellAll): Promise<Map<string, WriteResult | Error>> {
  const known = new Map(ids.map((id) => [id, index.notes.get(id)]));
  // What each note holds that one with a similar name lacks, looked up while its text is still here.
  const lost = new Map([...namesakes(index, ids, allowed)].map(([id, near]) => [id, near.filter(({ only }) => only.length).map(({ note, only }) =>
    `${listed(`"${note.title}" (note:${note.id}) has a similar name and stays. Only the deleted one held:`, only.map(brief))}\nTell the user which of the two went and what only it held, and offer to bring it back with move.`).join("")]));
  const answers = (moved: Map<string, Relocated | Error>) => new Map([...moved].map(([id, m]): [string, WriteResult | Error] => {
    if (m instanceof Error) return [id, m];
    // Already there: its title says nothing unless the note was known as shared.
    const was = known.get(id);
    return [id, m.changed ? { id, changed: true, summary: `Moved to Recently Deleted.${lost.get(id) ?? ""}`, title: titleOf(decodeField(m.record.fields.TitleEncrypted?.value)) } : { id, changed: false, summary: "Already in Recently Deleted.", title: was && allowed.has(was.folderId) ? was.title : "" }];
  }));
  const moved = await relocate(client, ids, (r) => {
    if (isDeleted(r)) return null;
    // Kept before the note goes, so whatever happens after, it can come back.
    const at = Date.now();
    kept.put(client.accountId, deletedKey(r.recordName, at), visibleFolder(client, index, r), 30 * DAY);
    return { fields: buildNoteMoveFields(r, TRASH_FOLDER_RECORD_NAME, at), parentRecordName: TRASH_FOLDER_RECORD_NAME };
  }, (moving) => tell?.(answers(moving)));
  for (const [id, m] of moved) if (!(m instanceof Error) && m.changed) rememberPlacement(client.accountId, index, id, TRASH_FOLDER_RECORD_NAME, m.tag);
  return answers(moved);
}
