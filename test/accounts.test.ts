// What Peaam keeps about a user, how long, and what a fault report leaves out. Run: bun test
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { alert, hearAlerts, scrub } from "../src/alert";
import type { Fault } from "../src/addon";
import { accounts, calls, db, grants, kept, oauth, signinFails, webSessions } from "../src/store";

const DAY = 24 * 60 * 60 * 1000;
const account = (apple_id: string) => accounts.upsert({ apple_id, dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account.id;

describe("time", () => {
  afterEach(() => { setSystemTime(); });
  const later = (ms: number) => setSystemTime(new Date(Date.now() + ms));
  test("an account goes after 30 idle days, and a visit starts them over (57.2)", () => {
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
  test("a kept version and an app's access end on time (32.3)", () => {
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
    calls.apple(id, "records/lookup", "ok"); calls.apple(id, "records/lookup", "ok"); calls.apple(id, "records/lookup", "THROTTLED");
    expect(db.query("SELECT answer, count FROM apple_requests WHERE account_id = ? ORDER BY answer").all(id)).toEqual([{ answer: "THROTTLED", count: 1 }, { answer: "ok", count: 2 }]);
    signinFails.put("k", { count: 1, strikes: 0, until: 0, last: Date.now() });
    later(2 * DAY);
    kept.sweep(); calls.sweep(); signinFails.sweep();
    expect([count("kept"), count("calls"), count("apple_requests"), signinFails.get("k")]).toEqual([1, 1, 2, null]);
    later(89 * DAY);
    calls.sweep();
    expect([count("calls"), count("apple_requests")]).toEqual([0, 0]);
    calls.apple("erased", "records/lookup", "ok");
    expect(db.query("SELECT 1 FROM apple_requests WHERE account_id = 'erased'").get()).toBeNull();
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
  test("a new Apple password starts fresh with folder choices kept (57.3, 69.2)", () => {
    const id = account("password@example.test"), cookie = webSessions.create(id);
    grants.replace(id, [{ folder_id: "F", include_children: true }]);
    const again = accounts.upsert({ apple_id: "password@example.test", dsid: "1", vault: "new", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } });
    expect([again.fresh, again.account.id, grants.list(id).length, webSessions.account(cookie)]).toEqual([true, id, 1, null]);
  });
});

test("a fault leaves without quoted words and addresses (57.4, 65.2)", () => {
  const heard: Fault[] = [];
  hearAlerts((f) => heard.push(f));
  alert("read", new Error(`Note "zanzibar plan" of 'zanzibar' and “zanzibar” for zanzibar@example.test failed`));
  hearAlerts(undefined);
  expect(heard).toHaveLength(1);
  expect(JSON.stringify(heard)).not.toContain("zanzibar");
  expect(scrub("Apple answered 503")).toBe("Apple answered 503");
});
