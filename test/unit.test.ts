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
import { rule, type Random } from "./random";

const DAY = 24 * 60 * 60 * 1000;
const account = (apple_id: string) => accounts.upsert({ apple_id, dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account.id;

describe("merge", () => {
  // Lines and tables, some reading the same. Every line a side writes is its own, and a row moves within its table or to another.
  const note = (r: Random, size: number) => r.times(2 + r.n(size * 3), (i) => r.pick([
    () => [`line ${i}`], () => [`line ${i}`], () => [`- [ ] line ${i} call the bank`], () => [r.pick(["", "- [ ] Gym", "---"])],
    () => ["| Item | Count |", "| - | - |", ...r.times(1 + r.n(4), (k) => `| line ${i} row ${k} | ${k} |`), ""],
  ])()).flat();
  function change(r: Random, base: string[], by: string, most: number) {
    const out = [...base], wrote: string[] = [], touched = new Set<string>();
    let moves = false;
    const row = (l?: string) => !!l?.includes(" row ");
    for (let i = 0; i <= r.n(most); i++) {
      const spots = out.flatMap((l, k) => (l.includes("line ") ? [k] : []));
      if (!spots.length) break;
      const at = r.pick(spots), text = `${by} ${i} ${r.n(1e9)}`, fresh = row(out[at]) ? `| ${text} row | ${i} |` : text, how = r.n(4);
      if (how === 0) { out.splice(at + 1, 0, fresh); wrote.push(fresh); continue; }
      touched.add(out[at]!);
      if (how === 1) { out[at] = fresh; wrote.push(fresh); }
      else {
        const [moved] = out.splice(at, 1), to = spots.filter((k) => k < at && row(out[k]) === row(moved));
        if (how === 3 && to.length) { out.splice(r.pick(to), 0, moved!); moves = true; }
      }
    }
    return { out, wrote: wrote.filter((l) => out.includes(l)), touched, moves };
  }
  rule("a user's line is never lost, and lines nobody removed stay once and in order", 30000, (r, size) => {
    const base = note(r, size), user = change(r, base, "user", size), ai = change(r, base, "ai", size);
    const { markdown, kept, user: report } = merge(base, user.out, ai.out, []), got = markdown.split("\n"), fail = (what: string) => { throw new Error(`${what}\n${JSON.stringify({ base, user: user.out, ai: ai.out, got, kept }, null, 1)}`); };
    const count = (l: string) => got.filter((g) => g === l).length;
    for (const l of user.wrote) if (count(l) !== 1) fail(`The user's "${l}" is there ${count(l)} times.`);
    const lines = base.filter((l) => l.includes("line ")), calm = lines.filter((l) => !user.touched.has(l) && !ai.touched.has(l));
    // Which of two swapped lines moved is anyone's guess, so order counts where nobody moved any.
    if (!user.moves && !ai.moves && got.filter((g) => calm.includes(g)).join() !== calm.join()) fail("Untouched lines changed.");
    for (const l of lines) {
      if (user.out.includes(l) && ai.out.includes(l) && count(l) !== 1) fail(`"${l}", which nobody removed, is there ${count(l)} times.`);
      if (!user.out.includes(l) && count(l)) fail(`"${l}", which the user removed, is back.`);
    }
    for (const l of lines) if (!ai.out.includes(l) && !user.touched.has(l) && count(l) && !kept.length && !report.some((u) => u.added.includes(l))) fail(`"${l}", which the AI removed, stayed silently.`);
    // What the AI wrote is in the note once or named as left out.
    for (const l of ai.wrote) if (count(l) !== 1 && !kept.some((k) => k.ai.includes(l))) fail(`The AI's "${l}" left silently.`);
    if (merge(base, base, ai.out, []).markdown !== ai.out.join("\n")) fail("With no change by the user, the AI's note isn't what it wrote.");
    if (merge(base, user.out, base, []).markdown !== user.out.join("\n")) fail("With no change by the AI, the user's note changed.");
  });
  test("a line both moved, or one moved where the user deleted, stays once", () => {
    for (const [base, user, ai, got] of [
      ["A B C D", "B A C D", "C B D", "A C B D"], ["A B C", "A X B", "B A", "A X B"], ["A B C", "B C", "C", "C"],
    ] as const) expect([base, user, ai, merge(base.split(" "), user.split(" "), ai.split(" "), []).markdown.split("\n").join(" ")]).toEqual([base, user, ai, got]);
  });
  test("a table the user changed while the AI changed and moved it stays one table with both changes", () => {
    const head = ["| Item | Count |", "| - | - |"], [milk, eggs, tea] = ["| Milk | 1 |", "| Eggs | 6 |", "| Tea | 3 |"] as const;
    const { markdown } = merge(["Trip", ...head, milk, eggs, "", "Hotel", "Food"], ["Trip", ...head, milk, eggs, tea, "", "Hotel", "Food"], ["Trip", "Hotel", "Food", ...head, "| Milk | 2 |", eggs, ""], []), lines = markdown.split("\n");
    expect(lines.filter((l) => l === head[0]).length).toBe(1);
    for (const l of ["Trip", "Hotel", "Food", "| Milk | 2 |", eggs, tea]) expect([l, lines.filter((g) => g === l).length]).toEqual([l, 1]);
  });
  test("a row the user edits while the AI moves it to another table stays as the user has it and is named, and joined tables keep the edit", () => {
    const head = ["| Item | Count |", "| - | - |"], [milk, eggs, soap, rope] = ["| Milk | 1 |", "| Eggs | 6 |", "| Soap | 2 |", "| Rope | 4 |"] as const;
    const base = [...head, milk, eggs, "", ...head, soap, rope], user = [...head, "| Milk | 3 |", eggs, "", ...head, soap, rope];
    const moved = merge(base, user, [...head, eggs, "", ...head, soap, rope, milk], []);
    expect(moved.markdown.split("\n")).toEqual(user);
    expect(moved.kept).toEqual([{ user: ["| Milk | 3 |"], ai: [milk] }]);
    // Joined into one table, the row comes along as the user has it.
    expect(merge(base, user, ["", ...head, soap, rope, milk, eggs], []).markdown.split("\n")).toEqual(["", ...head, soap, rope, "| Milk | 3 |", eggs]);
    // With the row left alone by the user, the move lands.
    expect(merge(base, [...user.with(2, milk), "Note"], [...head, eggs, "", ...head, soap, rope, milk], []).markdown.split("\n")).toEqual([...head, eggs, "", ...head, soap, rope, milk, "Note"]);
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
