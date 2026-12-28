// Apple away, slow or silent, on a store in memory that stands in for Apple's storage. Run: bun test
import { expect, test } from "bun:test";
import { useClock } from "./data";
import { WEB_COOKIE } from "../src/config";
import { webSessions } from "../src/store";
import { webRoutes } from "../src/web/routes";
import { account, pause, useStore } from "./store";

const later = useClock();

useStore();

async function ferry(name: string) {
  const it = account(name, ["Ideas"]);
  it.store.note("Ideas", "Ferry times", "Board at nine");
  expect(await it.call("search", { query: "ferry" })).toContain("Ferry times");
  later(1100);
  return it;
}

test("while Apple is down, AI says so, nothing is lost, and the user stays signed in (58.1)", async () => {
  const { store, call } = await ferry("outage"), online = globalThis.fetch;
  const boats = () => store.of("Note").length - 1;
  let found = "", made = "", next = "";
  // Every request out fails, as with no connection to Apple.
  globalThis.fetch = Object.assign(async () => { throw new TypeError("Unable to connect. Is the computer able to access the url?"); }, { preconnect: online.preconnect });
  try {
    found = await call("search", { query: "ferry" });
    made = await call("create", { folder: "Ideas", markdown: "# Boat trip\nEggs" });
    await pause(500);
    next = await call("search", { query: "boat trip" });
  } finally { globalThis.fetch = online; }
  expect(found).toContain("Ferry times");
  expect(found).toMatch(/Apple (?!Notes)/);
  const outcome = /on its way|saving/i.test(made) ? next : made;
  expect(outcome).toMatch(/not (done|saved|confirm)|nothing was (changed|saved)|did not|didn't|send the same call again/i);
  for (const reply of [found, made, next]) expect(reply).not.toContain("/settings");
  later(1100);
  const back = await call("search", { query: "ferry" });
  expect(back).toContain("Ferry times");
  expect(back).not.toContain("/settings");
  // There once at most, and not at all when the reply said nothing was changed.
  expect(boats()).toBeLessThanOrEqual(/nothing was (changed|saved)|not (done|saved)/i.test(outcome) ? 0 : 1);
}, 30_000);

test("while Apple is slow, search says so, and a new note lands once (58.1)", async () => {
  const { store, call } = await ferry("slow");
  store.delay = 500;
  const found = await call("search", { query: "ferry" });
  expect(found).toContain("Ferry times");
  expect(found).toMatch(/Apple (?!Notes)/);
  const made = await call("create", { folder: "Ideas", markdown: "# Boat trip\nEggs" });
  expect(made).not.toContain("isError");
  store.delay = 0;
  await pause(1200);
  expect(await call("search", { query: "boat trip" })).toContain("Boat trip");
  expect(store.of("Note").length).toBe(2);
}, 30_000);

test("when Apple takes a save and never confirms it, AI hears Apple is busy and to send again, and sending again makes no second copy (58.6)", async () => {
  const { store, call } = await ferry("unconfirmed"), answer = store.answer.bind(store);
  const boat = { folder: "Ideas", markdown: "# Boat trip\nEggs" }, notes = () => store.of("Note").length;
  // Apple saves the note, then nothing comes back from it, to this request or any later one.
  let silent = false;
  store.answer = async (operation, body) => {
    if (!silent && operation !== "records/modify") return answer(operation, body);
    if (!silent) await answer(operation, body);
    silent = true;
    throw new TypeError("Unable to connect. Is the computer able to access the url?");
  };
  const spied = Bun.sleep, timer = globalThis.setTimeout, timeout = AbortSignal.timeout;
  // Peaam gives up after about 3 minutes of retries, so every long wait runs much faster.
  const fast = (ms: number) => (ms >= 500 ? ms / 100 : ms);
  globalThis.setTimeout = ((fn: () => void, ms = 0, ...args: []) => timer(fn, fast(ms), ...args)) as typeof setTimeout;
  Bun.sleep = ((ms: number) => spied(ms >= 500 ? ms / 10 : ms)) as typeof Bun.sleep;
  AbortSignal.timeout = (ms) => timeout.call(AbortSignal, fast(ms));
  const said: string[] = [], unsure = /busy and didn't answer\. Send the same call again/;
  try {
    said.push(await call("create", boat));
    // The retries give up after a few seconds here; the next call then hears how the save ended.
    for (let i = 0; i < 15 && !/didn't answer for|did not go through/.test(said.at(-1)!); i++) {
      await new Promise((done) => timer(done, 1500));
      said.push(await call("search", { query: "ferry" }));
    }
  } finally {
    Object.assign(globalThis, { setTimeout: timer });
    Bun.sleep = spied;
    AbortSignal.timeout = timeout;
  }
  expect(notes()).toBe(2);
  expect(said.at(-1)).toMatch(unsure);
  for (const reply of said) {
    expect(reply).not.toMatch(/nothing was (changed|saved)|not (done|saved)/i);
    expect(reply).not.toContain("/settings");
  }
  // Apple answers again, and the AI sends the same note once more.
  store.answer = answer;
  later(1100);
  await call("create", boat);
  later(1100);
  await call("search", { query: "boat trip" });
  expect(notes()).toBe(2);
}, 30_000);

test("when Apple takes long to save, the reply comes without waiting and says the change is on its way (51.6)", async () => {
  const { store, call } = await ferry("long-save"), saved = Promise.withResolvers<void>(), answer = store.answer.bind(store);
  store.answer = async (operation, body) => { if (operation === "records/modify") await saved.promise; return answer(operation, body); };
  const reply = await Promise.race([call("create", { folder: "Ideas", markdown: "# Boat trip\nEggs" }), pause(2000).then(() => "no reply while Apple saves")]);
  expect(reply).toMatch(/on its way|saving/i);
  expect(reply).not.toContain("isError");
  expect(store.of("Note").length).toBe(1);
  saved.resolve();
  await pause(100);
  expect(store.of("Note").length).toBe(2);
});

test("pages open at once from what Peaam knows while Apple is slow to answer (61.3)", async () => {
  const { id, store } = await ferry("slow-pages"), headers = { Cookie: `${WEB_COOKIE}=${webSessions.create(id)}` };
  store.delay = 3000;
  for (const [path, shown] of [["/settings", "1 folder, 1 note"], ["/folders", "Ideas"]] as const) {
    const began = performance.now(), res = await webRoutes.request(path, { headers }), page = await res.text();
    expect([path, res.status, page.includes(shown), performance.now() - began < 1000]).toEqual([path, 200, true, true]);
  }
  store.delay = 0;
});
