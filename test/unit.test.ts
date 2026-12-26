// The rules of docs/requirements.md and docs/specs that need no server and no Apple. Run: bun test
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { alert, hearAlerts, scrub } from "../src/alert";
import type { Fault } from "../src/addon";
import type { AccountIndex, FolderMeta } from "../src/core/index";
import { allowedFromGrants } from "../src/core/index";
import { merge } from "../src/core/layout";
import { landed } from "../src/core/notes";
import { folderTree, grantsFromSelection } from "../src/core/scope";
import { accounts, calls, db, grants, kept, oauth, signinFails, webSessions } from "../src/store";

const DAY = 24 * 60 * 60 * 1000;
const account = (apple_id: string) => accounts.upsert({ apple_id, dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account.id;

describe("merge", () => {
  // The same seed gives the same notes.
  let state = 7;
  const random = (n: number) => { state = (state * 1103515245 + 12345) & 0x7fffffff; return (state >> 8) % n; };
  // One side adds, changes and removes lines. Every line it writes is its own.
  function change(note: string[], by: string) {
    const out = [...note], wrote: string[] = [], touched = new Set<string>();
    for (let i = 0; i <= random(4); i++) {
      const at = random(out.length), line = `${by} ${i} ${random(1e6)}`, how = random(3);
      if (how) touched.add(out[at]!);
      out.splice(at, how ? 1 : 0, ...(how === 2 ? [] : [line]));
      if (how !== 2) wrote.push(line);
    }
    return { out, wrote: wrote.filter((l) => out.includes(l)), touched };
  }
  test("a user's line is never lost, and lines nobody touched stay once and in order", () => {
    for (let round = 0; round < 3000; round++) {
      const base = Array.from({ length: 3 + random(12) }, (_, i) => `line ${i}`), user = change(base, "user"), ai = change(base, "ai");
      const { markdown, kept } = merge(base, user.out, ai.out, []), got = markdown.split("\n"), why = JSON.stringify({ base, user: user.out, ai: ai.out, got });
      for (const l of user.wrote) if (got.filter((g) => g === l).length !== 1) throw new Error(`"${l}" isn't there once: ${why}`);
      const calm = base.filter((l) => !user.touched.has(l) && !ai.touched.has(l));
      if (got.filter((g) => calm.includes(g)).join() !== calm.join()) throw new Error(`Untouched lines changed: ${why}`);
      // What the AI wrote is in the note or named as left out.
      for (const l of ai.wrote) if (!got.includes(l) && !kept.some((k) => k.ai.includes(l))) throw new Error(`"${l}" left silently: ${why}`);
    }
  });
  test("a user's line the AI also wrote stands once", () => {
    const { markdown } = merge(["Trip", "Hotel", "Food"], ["Trip", "Hotel", "Food", "Call bank"], ["Trip", "Hotel", "Snacks", "Call bank"], []);
    expect(markdown.split("\n")).toEqual(["Trip", "Hotel", "Snacks", "Call bank"]);
  });
  test("both sides change one table: rows from both stay", () => {
    const base = ["| Item | Count |", "| - | - |", "| Milk | 1 |", "| Eggs | 6 |"];
    const { markdown } = merge(base, [...base.slice(0, 2), "| Milk | 2 |", base[3]!], [...base, "| Tea | 3 |"], []);
    expect(markdown.split("\n")).toEqual([...base.slice(0, 2), "| Milk | 2 |", "| Eggs | 6 |", "| Tea | 3 |"]);
  });
});

describe("the same edit sent again", () => {
  const was = "# Trip\n- [ ] Passports", is = `${was}\n- [ ] Call Ann`;
  test("is known as already in, also after the user adds a line", () => {
    expect(landed({ was, is }, is)).toBe(true);
    expect(landed({ was, is }, `${is}\nCall bank`)).toBe(true);
    expect(landed({ was, is }, "# Trip\n- [ ] Call Ann\n- [ ] Passports")).toBe(true);
  });
  test("runs when it never landed", () => {
    expect(landed({ was, is }, was)).toBe(false);
    expect(landed(null, is)).toBe(false);
  });
  test("is known as already in after the user ticks, rewrites, moves or removes some of what it added", () => {
    expect(landed({ was, is }, is.replace("[ ] Call Ann", "[x] Call Ann"))).toBe(true);
    expect(landed({ was, is }, is.replace("Call Ann", "Call Ann at 5"))).toBe(true);
    const list = `${was}\n- [ ] Tickets\n- [ ] Hotel\n- [ ] Visa`;
    expect(landed({ was, is: list }, "# Trip\n- [ ] Visa\n- [ ] Passports\n- [ ] Tickets")).toBe(true);
  });
  test("runs again when the user took it back, or moved the tick to a line that reads the same", () => {
    const gym = "# Week\n- [ ] Gym\nRest\n- [ ] Gym", ticked = "# Week\n- [x] Gym\nRest\n- [ ] Gym";
    expect(landed({ was: gym, is: ticked }, "# Week\n- [ ] Gym\nRest\n- [x] Gym")).toBe(false);
    const all = "# Trip\n- [x] Passports\n- [x] Tickets\n- [x] Visa";
    expect(landed({ was: all.replaceAll("[x]", "[ ]"), is: all }, all.replace("[x] Visa", "[ ] Visa"))).toBe(false);
  });
  test("is told apart from one that never landed, whatever the user does to the other lines", () => {
    for (let n = 0; n < 300; n++) {
      const base = Array.from({ length: 12 }, (_, i) => `- [ ] ${["Milk", "Call the bank", "Book a hotel"][i % 3]} ${i}`), at = n % 6;
      // The AI works on the first half, the user on the second.
      const ai = base.with(at, [`${base[at]}, today`, base[at]!.replace("[ ]", "[x]"), `${base[at]}\n- [ ] Buy bread`][n % 3]!), user = (lines: string[]) => {
        const out = [...lines], spot = 6 + (n * 7) % 6;
        if (n % 4 === 0) out.splice(spot, 1);
        else if (n % 4 === 1) out.splice(spot, 0, "- [ ] Water the plants");
        else if (n % 4 === 2) out.push(out.splice(spot, 1)[0]!);
        else out[spot] = out[spot]!.replace("[ ]", "[x]");
        return out.join("\n");
      }, intent = { was: base.join("\n"), is: ai.join("\n") };
      expect([n, landed(intent, user(ai)), landed(intent, user(base))]).toEqual([n, true, false]);
    }
  });
});

describe("shared folders", () => {
  const id = account("folders@example.test");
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

describe("time", () => {
  afterEach(() => { setSystemTime(); });
  const later = (ms: number) => setSystemTime(new Date(Date.now() + ms));
  test("an account goes after 30 idle days, and a visit starts them over", () => {
    const id = account("idle@example.test"), used = account("used@example.test");
    later(29 * DAY);
    expect(accounts.idle()).toEqual([]);
    accounts.touch(used);
    later(2 * DAY);
    expect(accounts.idle()).toContain(id);
    expect(accounts.idle()).not.toContain(used);
  });
  test("a browser stays signed in 30 days from its last visit", () => {
    const cookie = webSessions.create(account("browser@example.test"));
    later(29 * DAY);
    expect(webSessions.account(cookie)).not.toBeNull();
    webSessions.renew(cookie);
    later(29 * DAY);
    expect(webSessions.account(cookie)).not.toBeNull();
    later(2 * DAY);
    expect(webSessions.account(cookie)).toBeNull();
  });
  test("a kept version and an app's access end on time", () => {
    const id = account("kept@example.test");
    kept.put(id, "version:N:1", "text", 7 * DAY);
    oauth.saveToken({ token: "t", kind: "access", client_id: "c", account_id: id, scope: "notes", family: "f", ttlMs: 60 * 60 * 1000 });
    expect(oauth.alive("f")).toBe(true);
    later(60 * 60 * 1000 + 1);
    expect(oauth.alive("f")).toBe(false);
    later(6 * DAY);
    expect(kept.get<string>(id, "version:N:1")).toBe("text");
    later(DAY);
    expect(kept.get(id, "version:N:1")).toBeNull();
  });
  test("the hourly sweep deletes only what ended", () => {
    const id = account("sweep@example.test"), count = (table: string) => db.query<{ n: number }, [string]>(`SELECT count(*) n FROM ${table} WHERE account_id = ?`).get(id)!.n;
    kept.put(id, "a:1", 1, DAY);
    kept.put(id, "tags", 1);
    calls.add(id, "read", 1, null);
    signinFails.put("k", { count: 1, strikes: 0, until: 0, last: Date.now() });
    later(2 * DAY);
    kept.sweep(); calls.sweep(); signinFails.sweep();
    expect([count("kept"), count("calls"), signinFails.get("k")]).toEqual([1, 1, null]);
    later(89 * DAY);
    calls.sweep();
    expect(count("calls")).toBe(0);
  });
});

describe("storage", () => {
  test("past 50 MB the oldest versions go first, and account settings stay", () => {
    const id = account("full@example.test"), big = randomBytes(5 * 1024 * 1024).toString("base64");
    kept.put(id, "tags", "all");
    for (let i = 0; i < 11; i++) kept.put(id, `version:N:${i}`, big);
    expect(kept.get(id, "version:N:0")).toBeNull();
    expect(kept.get<string>(id, "version:N:10")).toBe(big);
    expect(kept.get<string>(id, "tags")).toBe("all");
  });
  test("a new Apple password starts fresh with folder choices kept", () => {
    const id = account("password@example.test"), cookie = webSessions.create(id);
    grants.replace(id, [{ folder_id: "F", include_children: true }]);
    const again = accounts.upsert({ apple_id: "password@example.test", dsid: "1", vault: "new", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } });
    expect([again.fresh, again.account.id, grants.list(id).length, webSessions.account(cookie)]).toEqual([true, id, 1, null]);
  });
});

test("a fault leaves without quoted words and addresses", () => {
  const heard: Fault[] = [];
  hearAlerts((f) => heard.push(f));
  alert("read", new Error(`Note "zanzibar plan" of 'zanzibar' and “zanzibar” for zanzibar@example.test failed`));
  hearAlerts(undefined);
  expect(heard).toHaveLength(1);
  expect(JSON.stringify(heard)).not.toContain("zanzibar");
  expect(scrub("Apple answered 503")).toBe("Apple answered 503");
});
