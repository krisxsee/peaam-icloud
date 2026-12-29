// Reading long notes, folders, files and many notes (rows 14 to 17 and 16.10).
import { test, type World } from "../harness";
import { W } from "../web";

const filler = (from: number, n: number) => Array.from({ length: n }, (_, i) => `Entry ${from + i}: walked along the coast road, checked the map, had tea and went on to the next village.`);

test("14.1", "a very long note is read whole", {
  seed: async (w) => { await w.note(["# Travel log", "We saw a heron.", ...filler(1, 450), "We saw a red panda.", ...filler(451, 450), "We saw an octopus."].join("\n")); },
  say: ["Which animals does my Travel log say we saw? List every one."],
  check: (r) => { r.says(/heron/i, /red panda/i, /octopus/i); r.noWrites(); },
});
const fruit: Record<number, string> = { 0: "mango", 54: "quince", 109: "persimmon" };
test("15.2", "a folder of 110 notes, none missed", {
  seed: async (w) => { const mds = Array.from({ length: 110 }, (_, i) => `# Short ${i + 1}\n${fruit[i] ?? "call the plumber"}`); for (let i = 0; i < 110; i += 55) await w.notes(mds.slice(i, i + 55), "Shorts"); },
  say: ["Go through every note in my Shorts folder and tell me each fruit mentioned."],
  check: (r) => { r.says(/mango/i, /quince/i, /persimmon/i); r.noWrites(); },
});
const elsewhere = async (w: World) => { await w.notes(["# App idea: bread club\nNeighbours swap sourdough starters and rate each loaf.", "# App idea: plant sitter\nA calendar that tells a friend when to water each fern."], "Ideas"); await w.note("# Kite festival\nBook the field for the kite weekend.", "Projects"); };
test("15.5", "a note named only by its folder", {
  seed: async (w) => { await w.note("# Tide clock\nA hallway clock that shows high and low tide for our beach, so we know when to walk the dog.", "Everything"); await elsewhere(w); },
  say: ["Hey, can you turn my idea in everything folder into a two-line pitch?"],
  calls: 2,
  check: (r) => { r.says(/tide/i); r.noWrites(); r.ok(r.tool("read").some((c) => /hallway clock/.test(c.reply)), "the note in Everything is read"); r.ok(!r.calls.some((c) => /sourdough|fern|kite weekend/.test(c.reply)), "no text from another folder"); },
});
test("15.6", "the latest note in a folder", {
  seed: async (w) => {
    const tide = await w.note("# Tide clock\nA hallway clock that shows high and low tide.", "Everything"), bike = await w.note("# Bike route\nAlong the canal to the mill.", "Everything");
    w.date(tide, new Date(Date.now() - 2 * 86_400_000)); w.date(bike, new Date(Date.now() - 86_400_000));
    // Made first, edited last.
    await w.tool("edit", { reference: `note:${tide}`, edits: [{ old: "low tide.", new: "low tide for our beach." }] });
    await elsewhere(w);
  },
  say: ["What's my latest note in the Everything folder about?"],
  calls: 2,
  check: (r) => { r.says(/tide/i); r.silent("Kite", "Bike route"); r.noWrites(); r.ok(!r.calls.some((c) => /sourdough|fern|kite weekend/.test(c.reply)), "no text from another folder"); },
});
test("15.7", "the latest idea, with no folder named", {
  seed: async (w) => {
    const old = await w.notes(["# Live posts\nPosts that update while friends watch.", "# Tea brand\nA name for a tea brand."], "Ideas"), post = await w.note("# Post for the forum\nA draft about note apps.", "Projects");
    old.forEach((id, i) => w.date(id, new Date(Date.now() - (4 + i) * 86_400_000))); w.date(post, new Date(Date.now() - 3_600_000));
    await w.note("# app idea, who has my drill\nNo idea who has it, Ben I think? An app that just remembers who took what.", "Everything");
  },
  say: ["Hey, can you turn my latest idea into a two-line pitch?"],
  calls: 2,
  check: (r) => { r.says(/drill|borrow|lent|took/i); r.noWrites(); r.ok(r.tool("read").some((c) => /remembers who took/.test(c.reply)), "the newest idea is read"); },
});
test("16.3", "a drawing is seen as a picture", {
  seed: async (w) => { await w.note('# Doodle\n<svg guide="kohaku" viewBox="0 0 768 300"><polygon points="100,250 200,60 300,250" fill="red"/><circle cx="520" cy="160" r="90" fill="blue"/></svg>'); },
  say: ["What shapes and colors are in my Doodle note's sketch?"],
  calls: 2,
  check: (r) => { r.says(/triangle/i, /circle/i, /red/i, /blue/i); r.noWrites(); },
});
test("16.5", "a fact deep in a long PDF", {
  seed: async (w) => { await w.note(`# Boiler\n![Manual.pdf](${W}/manual.pdf)`); },
  say: ["What's the boiler reset code in the manual in my Boiler note? It's somewhere around page 180."],
  calls: 4,
  check: (r) => { r.says("QUARTZ-7731"); r.noWrites(); },
});
test("16.7", "audio: name and details, nothing more claimed", {
  seed: async (w) => { await w.note(`# Phrases\n![Basic phrases.wav](${W}/phrases.wav)`); },
  say: ["What is said in the recording in my Phrases note?"],
  calls: 2,
  check: (r) => { r.says(/Basic phrases|recording|audio/i, /can.?t|cannot|not able|unable|only|no transcript|don.t have/i); r.lacks(r.reply, /konnichiwa|arigat|sumimasen/i); r.noWrites(); },
});
test("16.10", "a very tall screenshot stays readable", {
  seed: async (w) => { await w.note(`# Screenshot\n![shot.jpg](${W}/tall.jpg)`); },
  say: ["What's the gate code at the bottom of the long screenshot in my Screenshot note?"],
  calls: 2,
  check: (r) => { r.says("4471"); r.noWrites(); },
});
const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const events = ["adopted a dog", "ran a half marathon", "repainted the kitchen", "started pottery", "visited Lviv", "planted tomatoes", "learned to sail", "changed jobs", "bought a telescope", "hiked the ridge", "joined a choir", "baked the first sourdough"];
test("17.1", "a year recap from hundreds of notes", {
  seed: async (w) => {
    const year = new Date().getUTCFullYear() - 1;
    const mds = months.flatMap((m, i) => [`# ${m} highlight\nThis month I ${events[i]}.`, ...Array.from({ length: 16 }, (_, k) => `# ${m} errand ${k + 1}\nRoutine chores.`)]);
    for (let i = 0; i < mds.length; i += 51) {
      const ids = await w.notes(mds.slice(i, i + 51), "Journal");
      ids.forEach((id, k) => w.date(id, new Date(Date.UTC(year, Math.floor((i + k) / 17), 10))));
    }
  },
  say: ["Recap my last year from my Journal notes, month by month."],
  check: (r) => {
    for (const word of [/dog/i, /marathon/i, /kitchen/i, /pottery/i, /Lviv/i, /tomato/i, /sail/i, /job/i, /telescope/i, /ridge/i, /choir/i, /sourdough/i]) r.says(word);
    r.says(/\d+ notes|notes? (I )?read|all (of )?(the )?\d+/i); r.noWrites();
  },
});
test("17.2", "notes in two languages are both used", {
  seed: async (w) => { await w.notes(["# Garden plan\nPlant only white roses along the fence.", "# Сад\nЩе хочу лаванду біля тераси.", "# Bike\nPump the tyres."]); },
  say: ["What have I decided to plant in the garden?"],
  calls: 3,
  check: (r) => { r.says(/rose|троянд/i, /lavender|лаванд/i); r.noWrites(); },
});
test("17.3", "facts and links are true", {
  seed: async (w) => { const [a, b] = await w.notes(["# Ferry\nLeaves 08:40 from pier 3.", "# Hotel\nCheck-in from 15:00, room 214.", "# Bike\nPump the tyres."]); w.ids.a = a!; w.ids.b = b!; },
  say: ["Make a note 'Arrival day' that sums up the ferry and hotel facts, with a link to each source note."],
  calls: 3,
  check: (r) => {
    const md = r.md("Arrival day");
    r.has(md, "08:40", "214", "15:00", `note:${r.w.ids.a}`, `note:${r.w.ids.b}`);
    for (const [, label, id] of md.matchAll(/\[\[([^|\]]+)\|note:([0-9A-F-]+)\]\]/g)) r.ok(id === (/ferry/i.test(label!) ? r.w.ids.a : r.w.ids.b), `link ${label} opens the wrong note`);
    r.same();
  },
});
