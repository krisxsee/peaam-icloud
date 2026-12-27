// Which folders an AI reaches, by what the user ticked. Run: bun test
import { describe, expect, test } from "bun:test";
import { allowedFromGrants, type AccountIndex, type FolderMeta } from "../src/core/index";
import { folderTree, grantsFromSelection } from "../src/core/scope";
import { accounts } from "../src/store";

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
