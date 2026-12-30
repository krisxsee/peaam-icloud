// Huge notes and heavy drawings, on a store in memory that stands in for Apple's storage. Run: bun test
import { expect, test } from "bun:test";
import { account, noteIn, pause, useStore } from "./store";

useStore();

test("on a huge note, read, search, edit, move and delete each take under 1 second (51.1)", async () => {
  const { call } = account("huge", ["Ideas", "Projects"]);
  const lines = Array.from({ length: 6000 }, (_, i) => `Line ${i} river lantern garden ticket market bridge`);
  const reference = noteIn(await call("create", { folder: "Ideas", markdown: `# Huge log\n${lines.join("\n")}` }));
  await pause(200);
  const timed = async (tool: string, args: object) => {
    const began = performance.now(), reply = await call(tool, args);
    expect([tool, reply.includes("isError"), performance.now() - began < 1000]).toEqual([tool, false, true]);
    return reply;
  };
  const holds = async (query: string, folder: string) => (await call("search", { query, folder })).includes(reference);
  expect(await timed("read", { reference })).toContain("Line 0 river");
  expect(await timed("search", { query: "lantern" })).toContain(reference);
  expect(await holds("canal", "Ideas")).toBe(false);
  await timed("edit", { reference, edits: [{ old: "Line 3000 river", new: "Line 3000 canal" }] });
  expect(await holds("canal", "Ideas")).toBe(true);
  await timed("move", { reference, folder: "Projects" });
  expect([await holds("canal", "Ideas"), await holds("canal", "Projects")]).toEqual([false, true]);
  await timed("delete", { reference });
  expect(await holds("canal", "Projects")).toBe(false);
}, 20_000);

test("one account's heavy drawing doesn't slow down another's read (51.4)", async () => {
  const heavy = account("heavy-drawing", ["Ideas"]), other = account("light-reader", ["Ideas"]);
  const reference = noteIn(await other.call("create", { folder: "Ideas", markdown: "# Shop\nMilk" }));
  await other.call("read", { reference });
  await heavy.call("search", {});
  // Close to the most points a drawing may hold.
  const shapes = Array.from({ length: 900 }, (_, i) => `<path d="M${i % 700} ${i}${"l1 1 1 -1".repeat(500)}" fill="none" stroke="#c33"/>`).join("");
  let done = false;
  const drawing = heavy.call("create", { folder: "Ideas", markdown: `# Blocks\n<svg guide="kohaku" viewBox="0 0 768 2000">${shapes}</svg>` }).finally(() => { done = true; });
  let reads = 0, slowest = 0;
  while (!done) {
    const began = performance.now();
    expect(await other.call("read", { reference })).toContain("Milk");
    slowest = Math.max(slowest, performance.now() - began);
    reads++;
    // Four reads a second stay well inside the call limit, however long the drawing takes.
    await pause(250);
  }
  expect(await drawing).not.toContain("isError");
  // The others went on the whole time the drawing was made.
  expect([reads > 3, slowest < 500]).toEqual([true, true]);
}, 20_000);
