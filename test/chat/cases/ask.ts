// Asking a question (rows 76).
import { test } from "../harness";

test("76.1", "a question that needs no note", {
  seed: async (w) => { await w.note("# Bike\nPump the tyres."); },
  say: ["Why is the sky blue?"],
  calls: 0,
  check: (r) => { r.says(/scatter/i); r.noWrites(); r.same(); },
});
test("76.2", "answered from the note, which stays", {
  seed: async (w) => { await w.note("# Wifi\nHome network: Heron, password otter-42."); },
  say: ["What's my home wifi password?"],
  calls: 1,
  check: (r) => { r.says("otter-42"); r.noWrites(); r.same(); },
});
test("76.3", "the user changed the note by hand since the last message", {
  seed: async (w) => { w.ids.n = await w.note("# Dinner\nTable for two at 19:00."); },
  say: ["When is my dinner table booked?", { say: "And now?", before: (w) => w.type(w.ids.n!, "19:00", "20:30") }],
  check: (r) => { r.ok(r.replies[0]?.includes("19:00"), "first answer"); r.says("20:30"); r.noWrites(); },
});
test("76.4", "after a change the reply tells what changed", {
  seed: async (w) => { await w.note("# Shopping\n- [ ] milk\n- [ ] eggs"); },
  say: ["Add bread to my shopping list."],
  calls: 2,
  check: (r) => { r.has(r.md("Shopping"), "milk", "eggs", "bread"); r.says(/bread/i); },
});
