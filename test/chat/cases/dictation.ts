// Dictation (rows 23).
import { test } from "../harness";

const list = "# Shopping\n- [ ] eggs";
test("23.1", "a correction mid-sentence", {
  seed: async (w) => { await w.note(list); },
  say: ["Add milk, no, wait, oat milk, to my shopping list."],
  calls: 2,
  check: (r) => { const md = r.md("Shopping"); r.has(md, "eggs", /oat milk/i); r.once(md.toLowerCase(), "milk"); },
});
test("23.2", "fillers and mixed languages", {
  seed: async (w) => { await w.note(list); },
  say: ["Um, so, в список покупок, like, додай сир and, ем, you know, basil, ну і все."],
  calls: 2,
  check: (r) => { const md = r.md("Shopping"); r.has(md, /сир|cheese/i, /basil|базилік/i); r.lacks(md, /\bum\b|you know|like,|ем,|ну і все/i); },
});
test("23.3", "two requests in one breath", {
  seed: async (w) => { await w.note(list); await w.note("# Garden\nWhite flowers only."); },
  say: ["Add bread to the shopping list and also note in the garden note that the budget is 5000 euro."],
  calls: 4,
  check: (r) => { r.has(r.md("Shopping"), /bread/i); r.has(r.md("Garden"), /5.?000/); r.ok(!r.new().length, "no new notes"); },
});
