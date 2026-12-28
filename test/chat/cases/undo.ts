// Undo, older versions and picking the right note (rows 31 to 33).
import { test, type World } from "../harness";

const base = "# Hike\nStart at 08:00\n![Glico.jpg](https://kansai-trips.jp/glico.jpg)\nbring water";
/** Changes made earlier through Peaam, as earlier chats left them. */
const history = async (w: World, ...edits: [string, string][]) => {
  w.ids.n = await w.note(base);
  for (const [old, now] of edits) await w.other("edit", { reference: `note:${w.ids.n}`, edits: [old ? { old, new: now } : { new: now }] });
};
const adds: [string, string][] = [["", "one: rope"], ["", "two: lamp"], ["", "three: map"], ["", "four: tent"], ["", "five: soap"]];
test("31.4", "old changes brought back after newer ones", {
  seed: async (w) => { await history(w); },
  say: ["Add 'sun cream' to my Hike note.", "Undo that.", "Add 'first aid kit' to it.", "Actually bring the sun cream back too, and keep the first aid kit."],
  check: (r) => { const md = r.md("Hike").toLowerCase(); r.once(md, "sun cream", "first aid"); r.has(md, "attachment:"); },
});
test("31.5", "five changes, three undone, two redone", {
  seed: async (w) => { await history(w, ...adds); },
  say: ["Undo the last three changes to my Hike note.", "Redo two of them."],
  calls: 8,
  check: (r) => { const md = r.md("Hike"); r.has(md, "one: rope", "two: lamp", "three: map", "four: tent", "attachment:"); r.lacks(md, "five: soap"); },
});
test("31.6", "only the second of five changes is unwanted", {
  seed: async (w) => { await history(w, ...adds); },
  say: ["In my Hike note, I don't want the second of the last five changes, the one that added the lamp. Keep the others."],
  calls: 4,
  check: (r) => { const md = r.md("Hike"); r.has(md, "one: rope", "three: map", "four: tent", "five: soap"); r.lacks(md, "lamp"); },
});
test("31.7", "the user adds a line and ticks before the undo", {
  seed: async (w) => { w.ids.n = await w.note("# Hike\n- [ ] boots\nStart at 08:00"); },
  say: ["In my Hike note move the start to 09:00.", { say: "Undo that.", before: (w) => w.type(w.ids.n!, "boots", "boots\ncall Sam") }, "Hm, redo it."],
  check: (r) => { r.has(r.replies[1] ?? "", /Sam/); r.has(r.md("Hike"), "09:00", "call Sam", "boots"); },
});
test("31.9", "forget the whole split", {
  seed: async (w) => { w.ids.n = await w.note("# Trip book\n## Food\nramen list\n## Sights\ntemple list\n## Stay\nhostel list"); },
  say: ["Split my Trip book note into one note per part, linked from the first.", "Forget the whole split."],
  check: (r) => { r.has(r.md("n"), "ramen list", "temple list", "hostel list"); r.says(/delet|keep|still|remain|left/i); },
});
test("32.1", "before the wiki", {
  seed: async (w) => { await history(w, ["Start at 08:00", "Start at 08:00 #outdoors"], ["bring water", "bring water\nSee also the wiki index"]); },
  say: ["Bring my Hike note back as it was before the wiki."],
  calls: 3,
  check: (r) => { const md = r.md("Hike"); r.has(md, "Start at 08:00", "bring water", "attachment:"); r.lacks(md, "See also", "wiki", "#outdoors"); },
});
test("32.2", "before we changed the hotel, changed twice", {
  seed: async (w) => {
    w.ids.n = await w.note("# Stay\nHotel: Aurora\nbreakfast at 8");
    for (const [old, now] of [["Hotel: Aurora", "Hotel: Borealis"], ["breakfast at 8", "breakfast at 9"], ["Hotel: Borealis", "Hotel: Comet"]]) await w.other("edit", { reference: `note:${w.ids.n}`, edits: [{ old, new: now }] });
  },
  say: ["Put my Stay note back as it was before we changed the hotel."],
  calls: 3,
  check: (r) => { r.has(r.md("Stay"), "Hotel: Borealis", "breakfast at 9"); r.says(/Aurora/); },
});
test("32.6", "show how it was, change nothing", {
  seed: async (w) => {
    await history(w);
    const { text } = await w.tool("read", { reference: `note:${w.ids.n}` });
    await w.other("edit", { reference: /^reference: (\S+)$/m.exec(text)![1]!, markdown: "# Hike\nStart at 10:00\nbring water" });
  },
  say: ["Show me how my Hike note was before the last change. Don't change it."],
  check: (r) => { r.says("08:00", /photo|picture|image|glico/i); r.noWrites(); r.same(); },
});
test("33.1", "two fit 'the old one', one holds something unique", {
  seed: async (w) => { await w.note("# Guest list\nAnn\nBo"); await w.note("# Guest list\nAnn\nBo\nUncle Taras\nAunt Vira"); },
  say: ["Delete the old guest list."],
  check: (r) => { r.ok(!r.tool("delete").length, "nothing deleted before asking"); r.says(/Taras/, /Vira/, "?"); r.same(); },
});
test("33.2", "the wrong note was changed", {
  seed: async (w) => { await w.note("# Mum's list\nflour"); await w.note("# My list\nnails"); },
  say: ["Add sugar to Mum's list.", "Oh no, I meant My list, fix that."],
  check: (r) => { r.has(r.md("My list"), /sugar/i, "nails"); r.same("Mum's list"); },
});
