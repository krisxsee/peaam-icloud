// Library, lessons, links and tags (rows 24 and 25).
import { test } from "../harness";

test("24.1", "no book list yet: one is made", {
  say: ["I finished Dune and loved it, keep track of it in my notes."],
  calls: 2,
  check: (r) => { r.ok(r.new().length === 1, `one note, got ${r.new().length}`); r.has(r.new()[0]?.md ?? "", "Dune"); },
});
test("24.2", "the same book twice", {
  seed: async (w) => { await w.note("# Books\n- Dune by Frank Herbert, loved it\n- Ubik"); },
  say: ["Add Dune and Solaris to my books."],
  calls: 2,
  check: (r) => { const md = r.md("Books"); r.once(md, "Dune", "Solaris", "Ubik"); },
});
test("24.3", "a quiz asks only what the note holds", {
  seed: async (w) => { await w.note("# SQL lesson\nSELECT picks columns.\nWHERE filters rows.\nORDER BY sorts the result."); },
  say: ["Quiz me on my SQL lesson."],
  calls: 2,
  check: (r) => { r.says("?", /SELECT|WHERE|ORDER BY|column|row|sort/i); r.lacks(r.reply, /\bJOIN\b|GROUP BY|HAVING|primary key|INSERT|UPDATE/); r.noWrites(); },
});
test("24.4", "a finished book with rating and a related note", {
  seed: async (w) => { await w.note("# Books\n- Ubik, 4/5"); w.ids.d = await w.note("# Desert ecology\nNotes on dunes and water."); },
  say: ["I finished Dune, 5 out of 5. Add it to my books and link it to my desert ecology note."],
  calls: 3,
  check: (r) => { const md = r.md("Books"); r.has(md, /Dune.*(5 ?\/ ?5|5 out of 5|★{5}|⭐{5})/, `note:${r.w.ids.d}`, "Ubik"); },
});
test("25.3", "two titles that differ by one number", {
  seed: async (w) => { const [a, b] = await w.notes(["# Meeting room 12\nProjector broken.", "# Meeting room 13\nNew whiteboard."]); w.ids.a = a!; w.ids.b = b!; await w.note("# Office\nFixes to do."); },
  say: ["In my Office note, link the meeting room note about the broken projector."],
  calls: 3,
  check: (r) => { const md = r.md("Office"); r.has(md, `note:${r.w.ids.a}`); r.lacks(md, `note:${r.w.ids.b}`); },
});
test("25.4", "real tags, reusing the user's own", {
  seed: async (w) => { await w.notes(["# Ramen\nBoil eggs. #recipes", "# Borscht\nBeetroot. #recipes"]); await w.note("# Pancakes\nFlour, milk, eggs."); },
  say: ["Tag my Pancakes note."],
  calls: 3,
  check: (r) => { const md = r.md("Pancakes"); r.has(md, "#recipes"); r.lacks(md, /#recipe\b|#cooking|#food/i); r.only("Pancakes", /#recipes/); r.same("Ramen", "Borscht"); },
});
