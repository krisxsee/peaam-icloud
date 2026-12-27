// Which folders and notes an AI reaches, by what the user ticked and locked. Run: bun test
import { describe, expect, test } from "bun:test";
import { allowedFromGrants, loadIndex, type AccountIndex, type FolderMeta } from "../src/core/index";
import { folderTree, grantsFromSelection } from "../src/core/scope";
import { noteVersions } from "../src/core/versions";
import { accounts, grants, kept } from "../src/store";

describe("shared folders", () => {
  const { id } = accounts.upsert({ apple_id: "folders@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
  // Work holds Open and Closed; Closed holds Deep. Home stands alone.
  const parents: Record<string, string | null> = { Work: null, Open: "Work", Closed: "Work", Deep: "Closed", Home: null };
  const index = (changed: Record<string, string | null> = {}) => ({ folders: new Map(Object.entries({ ...parents, ...changed }).map(([f, parentId]): [string, FolderMeta] => [f, { id: f, title: f, parentId }])), notes: new Map(), order: new Map(), ready: true }) as unknown as AccountIndex;
  const tick = (...names: string[]) => grantsFromSelection(id, index(), folderTree(index()), new Set(names));
  const opens = (list: ReturnType<typeof tick>, now = index()) => [...allowedFromGrants(list, now)].sort().join(" ");
  test("only ticked folders open", () => {
    expect(opens([])).toBe("");
    expect(opens(tick("Work", "Open"))).toBe("Open Work");
    expect(opens(tick("Deep"))).toBe("Deep");
  });
  test("a folder added later opens only inside one ticked whole", () => {
    expect(opens(tick("Work", "Open", "Closed", "Deep"), index({ New: "Work" }))).toBe("Closed Deep New Open Work");
    expect(opens(tick("Work", "Open"), index({ New: "Work" }))).toBe("Open Work");
    expect(opens(tick("Work", "Open"), index({ New: "Closed" }))).toBe("Open Work");
  });
  test("moving a folder opens nothing that was unticked", () => {
    expect(opens(tick("Work", "Open"), index({ Work: "Home" }))).toBe("Open Work");
    expect(opens(tick("Work", "Open"), index({ Closed: "Home" }))).toBe("Open Work");
    expect(opens(tick("Home"), index({ Open: "Home" }))).toBe("Home Open");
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
