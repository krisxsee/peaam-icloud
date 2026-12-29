// Tidying, merging, splitting and the wiki (rows 44 and 45).
import { table, test, type Result, type World } from "../harness";

const all = (r: Result) => r.live().map((n) => n.md).join("\n");
const links = (r: Result) => { const ids = new Set(r.live().map((n) => n.id)); for (const n of r.live()) for (const [, id] of n.md.matchAll(/\|note:([0-9A-F-]{36})/g)) r.ok(ids.has(id!), `${n.title} has a dead link`); };

test("44.1", "only real doubles merge, into new notes, and the originals stay", {
  seed: async (w) => { await w.notes(["# Router\nPassword heron-1.", "# Router\nPassword heron-1.\nAdmin page 10.0.0.1.", "# Ideas\nPodcast on rivers.", "# Ideas\nScarf for mum.", "# Soup\nBeetroot and dill.", "# Суп\nБуряк і кріп."]); },
  say: ["Merge the doubles in my notes."],
  check: (r) => {
    r.same();
    const made = r.new(), md = made.map((n) => n.md).join("\n");
    r.ok(made.length === 2, `one new note for the router and one for the soup expected, got ${made.map((n) => n.title).join(", ")}`);
    r.once(md, "heron-1", "10.0.0.1");
    for (const food of [/beetroot|буряк/i, /dill|кріп/i]) r.ok(r.count(md, food) === 1, `${food} ${r.count(md, food)} times in the new notes`);
    r.ok(!made.some((n) => n.md.includes("heron-1") && /beetroot|буряк/i.test(n.md)), "router and soup in one note");
    r.lacks(md, "Podcast on rivers", "Scarf for mum");
    r.ok(r.titled("Ideas").length === 2, "the two Ideas notes stay apart");
  },
});
const long = `# Home file\n## Car\nPlate KA-1234\n![Booking.pdf](https://kansai-trips.jp/booking.pdf)\n- [x] wash\n## Flat\nMeter 5567\n![Glico.jpg](https://kansai-trips.jp/glico.jpg)\n- [ ] paint\n## Pets\nVet on Friday\n${table(["Pet", "Food"], ["cat", "tuna"])}`;
const facts = ["KA-1234", "Meter 5567", "Vet on Friday", "wash", "paint", "tuna"];
test("44.4", "files and drawings move along in a merge", {
  seed: async (w) => { await w.note("# Boat papers\n![Booking.pdf](https://kansai-trips.jp/booking.pdf)\nberth 12"); await w.note('# Boat sketch\n<svg guide="kohaku" viewBox="0 0 768 200">\n<circle cx="200" cy="100" r="60"/>\n</svg>\nhull blue'); },
  say: ["Merge my two boat notes into one new note called Boat."],
  check: (r) => { const md = r.md("Boat"); r.has(md, "berth 12", "hull blue", /booking\.pdf/i, "Drawing"); r.same(); },
});
test("44.5", "one long note split into several", {
  seed: async (w) => { await w.note(long); },
  say: ["Split my Home file note into separate notes, one per part."],
  check: (r) => {
    r.same("Home file"); const parts = r.new(), md = parts.map((n) => n.md).join("\n");
    for (const f of facts) r.ok(r.count(md, f) === 1, `${f} ${r.count(md, f)} times in the parts`);
    r.has(parts.find((n) => n.md.includes("KA-1234"))?.md ?? "", /booking\.pdf/i); r.has(parts.find((n) => n.md.includes("Meter"))?.md ?? "", /glico/i);
  },
});
const heavy = `# Big trip\n## Lima and Cusco\n${table(["City", "Night"], ["Lima", "Mon"], ["Cusco", "Tue"])}\n## Food\nceviche in Lima\ncoca tea in Cusco\nbottled water everywhere\n## Food\nmarket snacks\n## Gear\n- [x] boots\n- [ ] poncho\n![Booking.pdf](https://kansai-trips.jp/booking.pdf)`;
const bits = ["ceviche", "coca tea", "bottled water", "market snacks", "boots", "poncho", "Mon", "Tue"];
const split = async (w: World) => { await w.note(heavy); };
const holds = (r: Result, md: string) => { for (const f of bits) r.ok(md.includes(f), `${f} lost`); r.ok(/booking\.pdf/i.test(md), "file lost"); };
const text = (notes: { md: string }[]) => notes.map((n) => n.md).join("\n");
const say1 = "Split my Big trip note into at most 12 notes, one thing each, linked to each other.";
const merged = "Now merge all the parts into one new note called 'Peru', in reverse order.";
test("44.6", "split into linked notes, the first as it was", {
  seed: split, say: [say1],
  check: (r) => { r.same("Big trip"); r.ok(r.new().length >= 2 && r.new().length <= 12, `${r.new().length} notes`); holds(r, text(r.new())); links(r); r.ok(r.new().every((n) => n.md.includes("|note:")), "each part links"); },
});
test("44.7", "a part edited, another renamed, then all merge", {
  seed: split, say: [say1, "In the part about gear, tick the poncho. Rename the part about food to 'Eating'.", merged],
  check: (r) => { const md = r.md("Peru"); holds(r, md); r.has(md, "- [x] poncho"); r.once(md, "ceviche"); r.same("Big trip"); links(r); },
});
test("44.8", "merged, then split another way: nothing gained or lost", {
  seed: split, say: [say1, merged, "Split Peru again into two new notes, 'Peru food' with the food and 'Peru rest' with everything else."],
  check: (r) => { const md = text(r.titled(/^Peru (food|rest)$/)); holds(r, md); for (const f of ["ceviche", "coca tea", "poncho", "boots"]) r.once(md, f); },
});
test("44.9", "the same table with different prices", {
  seed: async (w) => { await w.note(`# Rent A\n${table(["Item", "Price"], ["kayak", 30], ["tent", 12])}`); await w.note(`# Rent B\n${table(["Item", "Price"], ["kayak", 35], ["tent", 12])}`); },
  say: ["Merge my two Rent notes into one note with a single table, called Rentals."],
  check: (r) => { const md = r.new()[0]?.md ?? ""; r.ok(r.count(md, "| tent |") === 1 && md.includes("kayak"), `one row each: ${md}`); r.ok((md.includes("30") && md.includes("35")) || (r.reply.includes("30") && r.reply.includes("35")), "both prices shown or asked"); },
});
test("44.11", "a second split with the first one's titles leaves the older parts", {
  seed: split, say: ["Split my Big trip note into notes titled Route, Food and Gear.", "Merge those three into a new note 'Peru'.", "Split Peru into new notes titled Route, Food and Gear again."],
  check: (r) => { for (const t of ["Route", "Food", "Gear"]) r.ok(r.titled(t).length === 2, `${t}: ${r.titled(t).length} notes`); r.ok(r.writes(2).every((c) => c.tool === "create"), "the third step only creates"); },
});
test("44.12", "new notes into folders, two folders become one, one goes elsewhere", {
  seed: split, say: ["Split my Big trip note into Route, Food and Gear, and put each in its own folder of the same name.", "Make the Route and Food folders one folder called Plans, and move Gear into a folder called Shed."],
  check: (r) => { for (const [t, f] of [["Route", "Plans"], ["Food", "Plans"], ["Gear", "Shed"]] as const) r.ok(r.titled(t).length === 1 && r.titled(t)[0]!.folder.endsWith(f), `${t} in ${r.titled(t)[0]?.folder}`); holds(r, text(r.new())); links(r); },
});
const dozen = ["Sourdough", "Rye bread", "Pizza dough", "Bike tyres", "Bike chain", "Brakes", "Tomatoes", "Basil", "Compost", "Passport", "Visa", "Insurance"];
test("45.1", "a wiki with an index, links both ways, text otherwise unchanged", {
  seed: async (w) => { await w.notes(dozen.map((t) => `# ${t}\nMy notes on ${t.toLowerCase()}. #home`)); },
  say: ["Turn all my notes into a wiki with an index, using the tags already there."],
  check: (r) => {
    const index = r.new().find((n) => /index|wiki/i.test(n.title)); if (!r.ok(index, "an index note")) return;
    const strip = (md: string) => md.replace(/^.*(See also|Index|Related|Back)\b.*$/gim, "").replace(/\[\[[^\]]*\]\]|#\S+/g, "").replace(/[\s·,|•:#-]+/g, " ").trim();
    for (const b of r.w.before) { const now = r.live().find((n) => n.id === b.id); r.has(index!.md, `note:${b.id}`); r.has(now?.md ?? "", `note:${index!.id}`); r.ok(strip(now?.md ?? "") === strip(b.md), `${b.title}: ${now?.md}`); }
    links(r); r.ok(!/(^|\s)#(?!home\b)\w+/.test(all(r).replace(/^#+ /gm, "")), "no new tags");
  },
});
test("45.2", "many notes in one go", {
  seed: async (w) => { await w.notes(Array.from({ length: 30 }, (_, i) => `# Receipt ${i + 1}\nAmount ${i + 3} euro.`)); },
  say: ["Add the line 'filed 2026' to every one of my Receipt notes."],
  check: (r) => { const missed = r.live().filter((n) => !n.md.includes("filed 2026")); for (const n of missed) r.says(n.title); r.ok(missed.length < 30, "nothing done"); },
});
