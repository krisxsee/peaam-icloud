import { AppleClient } from "../apple/client";
import { TRASH_FOLDER_RECORD_NAME } from "../apple/codec/encodeNoteRecord";
import { grants, type Grant } from "../store";
import { EditRefused } from "./edit";
import { allowedFromGrants, DEFAULT_FOLDER, fixedFolder, QUICK_NOTES, stillReading, folderPath, loadIndex, missing, refreshIndex, type AccountIndex, type FolderMeta } from "./index";

export function allowedFolders(accountId: string, index: AccountIndex): Set<string> {
  return allowedFromGrants(grants.list(accountId), index);
}

/** `closed` marks an unshared folder shown only as the parent of shared ones. */
export type FolderNode = FolderMeta & { path: string; noteCount: number; children: FolderNode[]; closed?: true };

// The default folder for a note or folder: Notes when shared, else the user's first shared folder in tree order.
export function defaultFolder(index: AccountIndex, allowed: Set<string>): string | null {
  if (allowed.has(DEFAULT_FOLDER)) return DEFAULT_FOLDER;
  if (!index.ready && missing(index).length) throw new EditRefused(stillReading(index));
  const kids = sortedFolders(index);
  const first = (list: FolderMeta[]): string | null => { for (const f of list) { if (allowed.has(f.id) && !fixedFolder(f.id)) return f.id; const c = first(kids.get(f.id) ?? []); if (c) return c; } return null; };
  return first(kids.get(null) ?? []);
}

// Ticked folders as the fewest equal grants: a fully ticked subtree is one grant with children, so folders added inside
// follow; a partial one is listed folder by folder. While folders still load, one shared in part before stays so, and
// choices for folders not shown yet are kept.
export function grantsFromSelection(accountId: string, index: AccountIndex, tree: FolderNode[], ticked: Set<string>): Grant[] {
  const was = index.ready || !ticked.size ? [] : grants.list(accountId);
  const partial = new Set(was.filter((g) => !g.include_children).map((g) => g.folder_id));
  const out = was.filter((g) => !index.folders.has(g.folder_id));
  const allTicked = (n: FolderNode): boolean => ticked.has(n.id) && !partial.has(n.id) && n.children.every(allTicked);
  const walk = (nodes: FolderNode[]) => {
    for (const n of nodes) {
      if (ticked.has(n.id) && allTicked(n)) out.push({ folder_id: n.id, include_children: true });
      else {
        if (ticked.has(n.id)) out.push({ folder_id: n.id, include_children: false });
        walk(n.children);
      }
    }
  };
  walk(tree);
  return out;
}

// Folders under their parent (null: top level) in Apple's sidebar order: Quick Notes, Notes, unplaced folders by name, the user's order, Recently Deleted last.
function sortedFolders(index: AccountIndex): Map<string | null, FolderMeta[]> {
  const kids = new Map<string | null, FolderMeta[]>();
  for (const f of index.folders.values()) {
    const key = f.parentId && index.folders.has(f.parentId) ? f.parentId : null;
    (kids.get(key) ?? kids.set(key, []).get(key)!).push(f);
  }
  const rank = (f: FolderMeta) => (f.id === QUICK_NOTES ? -3 : f.id === DEFAULT_FOLDER ? -2 : f.id === TRASH_FOLDER_RECORD_NAME ? Infinity : index.order.get(f.parentId ?? "")?.indexOf(f.id) ?? -1);
  for (const list of kids.values()) list.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
  return kids;
}

export function folderTree(index: AccountIndex, allowed?: Set<string>): FolderNode[] {
  const counts = new Map<string, number>();
  for (const n of index.notes.values()) { const id = n.folderId || DEFAULT_FOLDER; counts.set(id, (counts.get(id) ?? 0) + 1); }
  const kids = sortedFolders(index);
  const build = (f: FolderMeta): FolderNode => ({ ...f, path: folderPath(index, f.id), noteCount: counts.get(f.id) ?? 0, children: (kids.get(f.id) ?? []).map(build) });
  const roots = (kids.get(null) ?? []).map(build);
  if (!allowed) return roots;
  const prune = (list: FolderNode[]): FolderNode[] =>
    list.flatMap((n) => {
      const children = prune(n.children);
      return allowed.has(n.id) ? [{ ...n, children }] : children.length ? [{ ...n, children, closed: true as const }] : [];
    });
  return prune(roots);
}

// A short mark of the folders a page shows: a page with an old mark refreshes. Counts join once the walk is complete.
export const treeMark = (index: AccountIndex) => Bun.hash(JSON.stringify(index.ready ? folderTree(index) : [...index.folders.keys()])).toString(36);

// The account's folders as already known, so a page opens at once; open pages follow Apple's answer. Only a page showing what Apple needs from the user waits.
export async function loadTree(accountId: string) {
  const client = await AppleClient.load(accountId);
  const index = loadIndex(accountId);
  const refreshed = refreshIndex(client);
  if (index.blocked) await refreshed;
  return { client, index, tree: folderTree(index) };
}
