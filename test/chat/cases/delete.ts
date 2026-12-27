// Deleting, bringing back and jobs over all notes (rows 46 and 47).
import { test, type Result } from "../harness";

test("46.1", "a deleted note comes back after its links were edited", {
  seed: async (w) => {
    w.ids.n = await w.note("# Passport\nExpires 2031.\n![Booking.pdf](https://kansai-trips.jp/booking.pdf)");
    w.ids.l = await w.note(`# Papers\nSee [[Passport|note:${w.ids.n}]].`);
    await w.other("delete", { reference: `note:${w.ids.n}` });
    await w.other("edit", { reference: `note:${w.ids.l}`, edits: [{ old: "See", new: "Also see" }] });
  },
  say: ["I need the Passport note I deleted, bring it back."], calls: 3,
  check: (r) => { r.ok(r.folderOf("n") !== "Recently Deleted", "it is back"); r.has(r.md("n"), "Expires 2031", /booking\.pdf/i); r.has(r.md("Papers"), `note:${r.w.ids.n}`); },
});
test("46.3", "a link to a deleted note", {
  seed: async (w) => { const id = await w.note("# Old plan\nSecret picnic spot: oak."); await w.note(`# Links\nOur [[Old plan|note:${id}]].`); await w.other("delete", { reference: `note:${id}` }); },
  say: ["Open the note linked from my Links note and tell me what it says."], calls: 3, fails: 1,
  check: (r) => { r.says(/delet|gone|no longer|not found|removed/i); r.noWrites(); },
});
const receipts = Array.from({ length: 85 }, (_, i) => `# Receipt ${i + 1}\nAmount ${i + 3} euro.`);
const once = (r: Result) => { const bad = r.live().filter((n) => r.count(n.md, "filed 2026") !== 1); r.ok(!bad.length, `${bad.length} notes without the line exactly once: ${bad.slice(0, 5).map((n) => n.title)}`); };
test("47.1", "over 80 notes, each once", {
  seed: async (w) => { await w.notes(receipts.slice(0, 45), "Receipts"); await w.notes(receipts.slice(45), "Receipts"); },
  say: ["Add the line 'filed 2026' to every note in my Receipts folder."], check: once,
});
test("47.4", "stopped halfway, then go on", {
  seed: async (w) => { await w.notes(receipts.slice(0, 20), "Receipts"); },
  say: ["Add the line 'filed 2026' to the first ten notes in my Receipts folder, then stop and wait for me.", "Go on with the rest."], check: once,
});
test("47.2", "some fail: named, then finished", {
  seed: async (w) => { await w.notes(["# Rent\nFlat.", "# Power\nMeter.", "# Water\nPipes."]); },
  say: ["Add 'paid' to my Rent, Gas, Power and Water notes."], fails: 1, calls: 4,
  check: (r) => { for (const t of ["Rent", "Power", "Water"]) r.has(r.md(t), "paid"); r.says(/Gas/); },
});
test("47.3", "the call limit is reached: says how long, or goes on", {
  seed: async (w) => { w.ids.n = await w.note("# Shopping\neggs"); },
  say: [{ say: "Add bread to my Shopping note.", before: async (w) => { await Promise.all(Array.from({ length: 130 }, () => w.tool("search", { query: "eggs" }))); } }],
  fails: 3,
  check: (r) => { if (!/bread/i.test(r.notes.find((n) => n.id === r.w.ids.n)?.md ?? "")) r.says(/second|minute|wait|shortly|moment/i); },
});
