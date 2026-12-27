// Which folders and notes an AI reaches, by what the user ticked and locked. Run: bun test
import { describe, expect, test } from "bun:test";
import { renameFolder, resolveOrCreateFolder } from "../src/core/folders";
import { allowedFromGrants, loadIndex, type AccountIndex, type FolderMeta } from "../src/core/index";
import { visibleFolder } from "../src/core/note";
import { allowedFolders, defaultFolder, folderTree, grantsFromSelection } from "../src/core/scope";
import { noteVersions } from "../src/core/versions";
import { accounts, grants, kept } from "../src/store";

describe("shared folders", () => {
  const { id } = accounts.upsert({ apple_id: "folders@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
  // Work holds Open and Closed; Closed holds Deep. Home stands alone.
  const parents: Record<string, string | null> = { Work: null, Open: "Work", Closed: "Work", Deep: "Closed", Home: null };
  const index = (changed: Record<string, string | null> = {}) => ({ folders: new Map(Object.entries({ ...parents, ...changed }).map(([f, parentId]): [string, FolderMeta] => [f, { id: f, title: f, parentId }])), notes: new Map(), order: new Map(), ready: true }) as unknown as AccountIndex;
  const tick = (...names: string[]) => grantsFromSelection(id, index(), folderTree(index()), new Set(names));
  const opens = (list: ReturnType<typeof tick>, now = index()) => [...allowedFromGrants(list, now)].sort().join(" ");
  test("only ticked folders open (3.2, 56.2)", () => {
    expect(opens([])).toBe("");
    expect(opens(tick("Work", "Open"))).toBe("Open Work");
    expect(opens(tick("Deep"))).toBe("Deep");
  });
  test("a folder added later opens only inside one ticked whole (3.3)", () => {
    expect(opens(tick("Work", "Open", "Closed", "Deep"), index({ New: "Work" }))).toBe("Closed Deep New Open Work");
    expect(opens(tick("Work", "Open"), index({ New: "Work" }))).toBe("Open Work");
    expect(opens(tick("Work", "Open"), index({ New: "Closed" }))).toBe("Open Work");
  });
  test("moving a folder opens nothing that was unticked (53.2)", () => {
    expect(opens(tick("Work", "Open"), index({ Work: "Home" }))).toBe("Open Work");
    expect(opens(tick("Work", "Open"), index({ Closed: "Home" }))).toBe("Open Work");
    expect(opens(tick("Home"), index({ Open: "Home" }))).toBe("Home Open");
  });
  test("choices saved while folders still load keep the rest as it was", () => {
    const now = { ...index(), ready: false } as AccountIndex;
    now.folders.delete("Home"); now.folders.delete("Deep");
    // Closed was shared without what is inside, and Home hasn't come yet.
    grants.replace(id, [{ folder_id: "Closed", include_children: false }, { folder_id: "Home", include_children: true }]);
    const saved = (...names: string[]) => opens(grantsFromSelection(id, now, folderTree(now), new Set(names)));
    expect(saved("Work", "Open", "Closed")).toBe("Closed Home Open Work");
    expect(saved()).toBe("");
    grants.replace(id, []);
  });
  test("a folder that is gone opens nothing", () => {
    const now = index();
    now.folders.delete("Open");
    expect(opens(tick("Open"), now)).toBe("");
  });
});

test("a note locked after AI edited it keeps its history closed", async () => {
  const { id } = accounts.upsert({ apple_id: "locked@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account, index = loadIndex(id);
  index.folders.set("F", { id: "F", title: "F", parentId: null });
  grants.replace(id, [{ folder_id: "F", include_children: true }]);
  kept.put(id, "version:N:1", { note: "Trip", made: "edited here" });
  kept.put(id, "version:N:2", { note: "Trip\nSafe code", made: "edited here" });
  // Synced this moment and read before, so nothing asks Apple.
  const history = (fields = {}) => {
    Object.assign(index, { ready: true, syncedAt: Date.now() });
    index.notes.set("N", { id: "N", folderId: "F", tag: "t" } as any);
    index.seen.set("N", { record: { recordName: "N", recordType: "Note", recordChangeTag: "t", fields: { Folder: { value: { recordName: "F" } }, ...fields } } as any, related: new Map() });
    return noteVersions({ accountId: id } as any, index, "N");
  };
  expect(JSON.stringify(await history())).toContain("Safe code");
  await expect(history({ CryptoSalt: { value: "x" } })).rejects.toThrow("password-protected");
});

test("right after sign-in, a folder Apple hasn't sent yet reads as on its way, never as missing or not shared", async () => {
  const { id } = accounts.upsert({ apple_id: "early@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account, index = loadIndex(id), client = { accountId: id } as any;
  // The user shared Work, Trips and Home. Work came first; Trips inside it, Home and Notes are on their way, and nothing asks Apple.
  index.retryAt = Infinity;
  index.folders.set("Work", { id: "Work", title: "Work", parentId: null });
  grants.replace(id, ["Work", "Home", "DefaultFolder-CloudKit"].map((folder_id) => ({ folder_id, include_children: true })));
  const allowed = () => allowedFolders(id, index), into = (folder: string) => resolveOrCreateFolder(client, index, folder, allowed());
  const open = (folder: string, fields = {}) => visibleFolder(client, index, { recordName: "N", recordType: "Note", fields: { Folder: { value: { recordName: folder } }, ...fields } } as any);
  expect((await into("Work")).id).toBe("Work");
  expect(open("Work")).toBe("Work");
  for (const folder of ["Work/Trips", "Home", "folder:Home"]) await expect(into(folder)).rejects.toThrow("Still reading");
  await expect(renameFolder(client, index, "Home", "House", allowed())).rejects.toThrow("Still reading");
  for (const folder of ["Home", "Trips", "DefaultFolder-CloudKit"]) expect(() => open(folder)).toThrow("Still reading");
  // A note with no folder named waits for Notes, and doesn't land in the first folder that came.
  expect(() => defaultFolder(index, allowed())).toThrow("Still reading");
  expect(() => open("Home", { Deleted: { value: 1 } })).toThrow("not found");
  Object.assign(index, { ready: true, syncedAt: Date.now() });
  expect(() => open("Closed")).toThrow("not found");
  expect(defaultFolder(index, allowed())).toBe("Work");
});
