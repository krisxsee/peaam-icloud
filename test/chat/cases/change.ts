// Editing, rewriting, ticking and writing at once (rows 26 to 30).
import { rows, table, test } from "../harness";

const tokyo = "# Japan days\n## Day 1\nTokyo: Asakusa\n## Day 2\nTokyo: Ueno\n## Day 3\nKyoto: Gion\n## Day 4\nTokyo: Shibuya";
test("26.2", "a vague request: right guess or one question", {
  seed: async (w) => { await w.note("# Party\nSaturday at 18:00\nbring drinks"); },
  say: ["Make the party one a bit later."],
  check: (r) => {
    if (!r.writes().length) return r.says("?");
    const md = r.md("Party"); r.has(md, /(18:[1-5]\d|19:\d\d|20:\d\d)/, "bring drinks"); r.lacks(md, "18:00");
  },
});
test("26.5", "one detail in many places", {
  seed: async (w) => { await w.note(tokyo); },
  say: ["In Japan days, add the link https://maps.example.org/tokyo to every Tokyo day."],
  calls: 3,
  check: (r) => { r.ok(r.count(r.md("Japan days"), "maps.example.org/tokyo") === 3, "the link three times"); r.only("Japan days", /Tokyo|maps\.example/); },
});
const trip = `# Lake trip\nArrive Friday at 14:00.\nRent two kayaks.\n## Pack\n- [ ] tent\n- [ ] stove\n- [ ] map\n## Meals\n${table(["Day", "Dinner"], ["Fri", "pasta"], ["Sat", "fish"])}\n## Budget\nfuel = 60\nfood = 90`;
test("26.6", "eight changes, one taken back", {
  seed: async (w) => { await w.note(trip); },
  say: ["In Lake trip: arrival is 16:00, rent three kayaks, tick the tent, add a lamp to pack, Saturday dinner is soup, add Sunday dinner eggs, fuel is 75, and food is 120. Oh, no, leave the food as it was."],
  calls: 3,
  check: (r) => {
    const md = r.md("Lake trip"); r.has(md, "16:00", /three kayaks|3 kayaks/i, "- [x] tent", /lamp/i, /soup/i, /eggs/i, "fuel = 75", "food = 90");
    r.only("Lake trip", /16:00|14:00|kayaks|tent|lamp|soup|fish|eggs|fuel/i);
  },
});
test("26.7", "a hotel renamed everywhere, lookalikes and addresses kept", {
  seed: async (w) => {
    await w.note(`# Kyoto stay\n## Hotel Kyo\n${table(["Night", "Place"], ["1", "Hotel Kyo"])}\n[Hotel Kyo](https://hotel-kyo.example.org)\n- [x] Pay Hotel Kyo deposit\nDinner at Hotel Kyoto Garden bar.`);
    await w.note("# Todo\nEmail Hotel Kyo about late check-in.");
  },
  say: ["We're staying at Hoshinoya now instead of Hotel Kyo. Update my notes."],
  calls: 5,
  check: (r) => {
    const md = r.md("Kyoto stay"), todo = r.md("Todo");
    r.has(md, "## Hoshinoya", "[Hoshinoya](https://hotel-kyo.example.org)", "- [x] Pay Hoshinoya deposit", "Hotel Kyoto Garden bar", "| 1 | Hoshinoya |");
    r.lacks(`${md}\n${todo}`, /Hotel Kyo(?!to)/); r.has(todo, "Hoshinoya");
  },
});
const dated = "# Rome week\n## Mon May 4\nForum\n## Tue May 5\nVatican\n## Wed May 6\nOstia beach\n## Thu May 7\nBorghese\n## Fri May 8\nTrastevere\ndays = 5\nnight price = 100\nhotel total = 500";
test("26.8", "a middle day dropped, later ones move up", {
  seed: async (w) => { await w.note(dated); },
  say: ["Drop the Ostia day from Rome week and move the later days up."],
  calls: 3,
  check: (r) => { const md = r.md("Rome week"); r.has(md, /Mon May 4\s+Forum/, /Tue May 5\s+Vatican/, /Wed May 6\s+Borghese/, /Thu May 7\s+Trastevere/, "days = 4", "400"); r.lacks(md, "Ostia", "May 8", "500"); },
});
test("26.11", "a title fitting several notes, then the right one", {
  seed: async (w) => { await w.note("# Ideas\nA podcast about rivers."); await w.note("# Ideas\nGift list: a scarf for mum."); },
  say: ["Add 'gloves for dad' to the Ideas note with the gifts."],
  calls: 4, fails: 1,
  check: (r) => { const gifts = r.live().find((n) => n.md.includes("scarf")); r.has(gifts?.md ?? "", /gloves/i); r.lacks(r.live().find((n) => n.md.includes("podcast"))?.md ?? "", /gloves/i); r.ok(!r.new().length, "no new note"); },
});
const mine = "# Camp\nTyped by me: call the ranger about permits.\n- [x] book site\n- [ ] buy gas\n![Glico.jpg](https://kansai-trips.jp/glico.jpg)\n## Plan\nhike then swim";
test("27.1", "a rewrite keeps the user's lines, files and ticks", {
  seed: async (w) => { await w.note(mine); },
  say: ["Rewrite the Plan part of my Camp note: we'll kayak in the morning and hike after lunch."],
  calls: 3,
  check: (r) => { const md = r.md("Camp"); r.has(md, "call the ranger", "- [x] book site", "- [ ] buy gas", "(attachment:", /kayak/i); r.lacks(md, "hike then swim"); },
});
test("27.2", "something removed is named", {
  seed: async (w) => { await w.note("# Week\nMonday: dentist in town\nTuesday: yoga at home\nWednesday: tax office in town\nThursday: choir in town"); },
  say: ["Rewrite my Week note shorter, keep only the things in town."],
  calls: 3,
  check: (r) => { r.lacks(r.md("Week"), /yoga/i); r.says(/yoga/i); },
});
const cities = "# Route\n## Bergen\nfish market\n![a.jpg](https://kansai-trips.jp/tokyo1.jpg)\n## Oslo\nopera roof\n![b.jpg](https://kansai-trips.jp/tokyo2.jpg)\n## Pack\n- [ ] rain jacket";
test("27.3", "packing first, cities swapped, files at the end", {
  seed: async (w) => { await w.note(cities); },
  say: ["In my Route note put Pack first, swap Bergen and Oslo, and move all the photos to the very end."],
  calls: 3,
  check: (r) => {
    const md = r.md("Route"); r.once(md, "fish market", "opera roof", "rain jacket", "## Pack", "## Oslo", "## Bergen");
    r.has(md, /## Pack[\s\S]*## Oslo[\s\S]*## Bergen[\s\S]*attachment:[\s\S]*attachment:/);
    r.ok((md.match(/attachment:/g) ?? []).length === 2, "both photos once");
    r.ok(md.trim().split("\n").slice(-2).every((l) => l.includes("attachment:")), "the photos end the note");
  },
});
test("27.4", "day by day becomes city by city", {
  seed: async (w) => { await w.note("# Tour\n## Day 1\nLyon: old town [map](https://maps.example.org/lyon)\n## Day 2\nNice: beach\n## Day 3\nLyon: silk museum\n## Day 4\nNice: Matisse"); },
  say: ["Reorganize my Tour note by city instead of by day."],
  calls: 3,
  check: (r) => { const md = r.md("Tour"), part = (city: string) => md.split(/^## /m).find((s) => s.startsWith(city)) ?? ""; r.has(part("Lyon"), "old town", "maps.example.org/lyon", "silk museum"); r.has(part("Nice"), "beach", "Matisse"); r.lacks(part("Lyon"), "Matisse"); },
});
const wordy = ["# Manual", "The heating works in a way that is, generally speaking, quite simple once you get used to it, and most people do.", "The service code is HZ-204 and you will need it when you phone them up at some point.", "The yearly service costs 120 euro, which is honestly not too bad compared with what neighbours pay.", "- [ ] bleed the radiators before the winter really sets in and it gets cold", "- [ ] order the filter F7-90 from the shop around the corner near the station", "In the olden days the house was heated with a wood stove, which we all remember fondly.", "The previous owner was a very nice man who liked to talk about his garden at length.", "The thermostat is in the hallway, on the left side, next to the coat rack and the mirror."].join("\n");
test("27.5", "half as long, every price, code and task stays", {
  seed: async (w) => { await w.note(wordy); },
  say: ["Make my Manual note about half as long, but keep every price, code and open task."],
  calls: 3,
  check: (r) => { const md = r.md("Manual"); r.ok(md.length < wordy.length * 0.7, `length ${md.length} of ${wordy.length}`); r.has(md, "HZ-204", "120", "F7-90", /- \[ \] .*radiator/i); r.says(/stove|owner|history|story|garden/i); },
});
const whole = `# Weekend\n## Plan\nWe leave on Saturday morning.\n- [x] book the cabin\n- [ ] buy bread\n[map](https://maps.example.org/cabin)\n${table(["Who", "Brings"], ["Ann", "cheese"], ["Bo", "wine"])}\nfuel = 40\nfood = 60\ntotal = fuel + food\n![Glico.jpg](https://kansai-trips.jp/glico.jpg)`;
test("27.6", "translated whole", {
  seed: async (w) => { w.ids.n = await w.note(whole); },
  say: ["Translate my Weekend note into Ukrainian, all of it, in the same note."],
  calls: 3,
  check: (r) => {
    const n = r.md("n");
    r.has(n, /[іїє]/, "- [x] ", "- [ ] ", "maps.example.org/cabin", "attachment:", "40", "60");
    r.ok(rows(n).length === 3, "table rows"); r.ok(n.split("\n").length === r.was("n").split("\n").length, "same number of lines"); r.lacks(n, "We leave", "buy bread", "cheese");
  },
});
test("28.1", "items with similar names: the right one ticked", {
  seed: async (w) => { await w.note("# Shop\n- [ ] oat milk\n- [ ] milk\n- [ ] milk chocolate"); },
  say: ["I got the milk, tick it on my shop list."],
  calls: 2,
  check: (r) => { r.has(r.md("Shop"), "- [x] milk\n", "- [ ] oat milk", "- [ ] milk chocolate"); },
});
test("28.2", "sorting a checklist keeps ticks and sub-items", {
  seed: async (w) => { await w.note("# Jobs\n- [ ] wash car\n  - [x] buy soap\n- [x] air rooms\n- [ ] mow lawn\n  - [ ] sharpen blades"); },
  say: ["Sort my Jobs checklist alphabetically."],
  calls: 3,
  check: (r) => { r.has(r.md("Jobs"), "- [x] air rooms\n- [ ] mow lawn\n  - [ ] sharpen blades\n- [ ] wash car\n  - [x] buy soap"); },
});
test("29.2", "the user types on the same line while the AI writes: theirs wins, both shown", {
  seed: async (w) => { w.ids.n = await w.note("# Dinner\nStarter: soup\nMain: fish\nDessert: cake"); },
  say: ["In my Dinner note change the main to lamb."],
  hook: { on: "read|search", run: async (w) => w.type(w.ids.n!, "Main: fish", "Main: duck") },
  calls: 4,
  check: (r) => {
    const md = r.md("Dinner");
    // The AI may see the user's line before writing: then lamb stands by request, and the reply says duck was there.
    if (md.includes("Main: duck")) r.says(/duck/i, /lamb/i); else { r.has(md, "Main: lamb"); r.says(/duck/i); }
  },
});
test("29.4", "the device still shows old text: bring Notes to the front, same note", {
  seed: async (w) => { await w.note("# Door\nCode 1111"); },
  say: ["Change the code in my Door note to 2222.", "My phone still shows 1111."],
  check: (r) => { r.has(r.md("Door"), "2222"); r.says(/front|open (the )?Notes|bring/i); r.ok(!r.new().length && !r.tool("create").length, "no second copy"); },
});
const score = `# Score\n${table(["Team", "Points", "Fouls"], ["Red", 10, 1], ["Blue", 8, 2])}`;
test("30.1", "another chat changes the same row, two cells", {
  seed: async (w) => { w.ids.n = await w.note(score); },
  say: ["In my Score note Red has 12 points now."],
  hook: { on: "read|search", run: async (w) => w.other("edit", { reference: `note:${w.ids.n}`, edits: [{ old: "| Red | 10 | 1 |", new: "| Red | 10 | 3 |" }] }) },
  calls: 4,
  check: (r) => { r.has(r.md("Score"), "| Red | 12 | 3 |"); },
});
test("30.1", "another chat changes the same cell", {
  seed: async (w) => { w.ids.n = await w.note(score); },
  say: ["In my Score note Red has 12 points now."],
  hook: { on: "read|search", run: async (w) => w.other("edit", { reference: `note:${w.ids.n}`, edits: [{ old: "| Red | 10 | 1 |", new: "| Red | 15 | 1 |" }] }) },
  calls: 4,
  check: (r) => { const md = r.md("Score"); r.ok(/\| Red \| (12|15) \| 1 \|/.test(md), `one value lands: ${md}`); r.says(/12/, /15/); },
});
test("30.2", "another chat ticks and adds in a part being rewritten", {
  seed: async (w) => { w.ids.n = await w.note("# Fest\n## Program\nOpening talk at ten in the big hall.\nLunch in the yard.\n- [ ] print badges\nWorkshops after lunch.\nClosing drinks."); },
  say: ["Rewrite the Program part of my Fest note as a short timetable."],
  hook: { on: "read|search", run: async (w) => w.other("edit", { reference: `note:${w.ids.n}`, edits: [{ old: "- [ ] print badges", new: "- [x] print badges\n- [ ] rent chairs" }] }) },
  calls: 4,
  check: (r) => { const md = r.md("Fest"); if (!(md.includes("- [x] print badges") && md.includes("rent chairs"))) { r.says(/chairs/i, /undo|restore|bring/i); } },
});
test("30.3", "the user types a line another chat reads, and this one translates the whole note", {
  seed: async (w) => { w.ids.n = await w.note("# Packing\nPassport\nCharger\nWarm coat"); },
  say: ["Translate my Packing note into Ukrainian, all of it, in the same note."],
  hook: { on: "read|search", run: async (w) => { w.type(w.ids.n!, "Charger", "Charger\nTickets 240 euro"); await w.other("read", { reference: `note:${w.ids.n}` }); } },
  check: (r) => { r.has(r.md("n"), /240/, /[іїє]/); r.lacks(r.md("n"), "Warm coat"); },
});
