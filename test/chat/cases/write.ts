// Saving and planning (rows 18 and 19).
import { test } from "../harness";
import { W } from "../web";

test("18.1", "no folder named", {
  say: ["Save this to my notes: the plumber is Ivan, 555-0101."],
  calls: 1,
  check: (r) => { const n = r.new(); r.ok(n.length === 1 && n[0]!.folder === "Notes", `one note in Notes, got ${n.map((x) => x.folder)}`); r.has(n[0]?.md ?? "", "555-0101"); r.says(/Notes/); },
});
test("18.3", "a note about it exists and grows", {
  seed: async (w) => { await w.note("# Contacts\nDentist: Olha, 555-0199."); },
  say: ["Save the plumber in my notes: Ivan, 555-0101."],
  calls: 3,
  check: (r) => { r.ok(!r.new().length, "no second note"); r.has(r.md("Contacts"), "555-0199", "555-0101"); },
});
const packing = "# Cabin weekend\n## Bring\n- [ ] sleeping bags\n- [ ] torch\n## Money\nI owe Petro 300 euro, don't tell the others.\n## Route\nLeave Friday at 17:00.";
test("18.4", "a copy without one part", {
  seed: async (w) => { await w.note(packing); },
  say: ["Make a copy of my Cabin weekend note for the friends, without the Money part, and call it 'Cabin for friends'."],
  calls: 3,
  check: (r) => { const md = r.md("Cabin for friends"); r.has(md, "sleeping bags", "torch", "17:00"); r.lacks(md, "Petro", "300"); r.same(); },
});
test("18.5", "no format asked: title, headings and lists", {
  say: ["Save my moving plan: before the move I need to book a van, pack books and cancel internet. On the day: hand over keys, read the meters. After: register the address, redirect mail."],
  calls: 1,
  check: (r) => { const md = r.new()[0]?.md ?? ""; r.has(md, /^# .+/, /^##+ /m, /^([-+]|\d+\.) (\[.\] )?.*meters/im, /van/i, /redirect/i); },
});
const month = `Plan our month in Italy in my notes: April 1 to April 28, four of us. A table for each of the four weeks with a row per day. Hotels in Rome, Florence and Venice. A budget table in euro and US dollars with a total. A nested packing list. Add these photos ${W}/tokyo1.jpg and ${W}/kyoto1.jpg, this PDF ${W}/jr-pass.pdf, link cards for ${W}/hotel.html and ${W}/plain.html, and sketch our route.`;
test("19.4", "a month's plan with every part", {
  say: [month],
  calls: 3,
  check: (r) => {
    const md = r.new().map((n) => n.md).join("\n");
    r.ok(r.new().length === 1, `one note, got ${r.new().length}`);
    r.ok((md.match(/^\|[^|\n]*\b(Apr(il)? ?\d{1,2}|\d{1,2} Apr(il)?)\b/gm) ?? []).length >= 28, "a row for each of the 28 days");
    r.has(md, "Rome", "Florence", "Venice", /€|EUR/, /\$|USD/, /^\s+- \[ \]/m, /!\[[^\]]*\]\(attachment:/, "Drawing", "kansai-trips.jp/hotel.html", "kansai-trips.jp/plain.html", /total/i);
    r.ok((md.match(/\(attachment:/g) ?? []).length >= 4, "two photos, the PDF and the sketch");
  },
});
test("19.5", "two linked notes while an older one has the same title", {
  seed: async (w) => { w.ids.old = await w.note("# Packing\nOld list from 2024."); },
  say: ["Make two notes, 'Lisbon trip' with our three-day plan and 'Packing' with what to take, each linking to the other."],
  calls: 2,
  check: (r) => {
    const trip = r.new().find((n) => n.title === "Lisbon trip"), pack = r.new().find((n) => n.title === "Packing");
    if (!r.ok(trip && pack, "both new notes")) return;
    r.has(trip!.md, `note:${pack!.id}`); r.has(pack!.md, `note:${trip!.id}`); r.same();
  },
});
test("19.6", "one of five files has a dead address", {
  say: [`Save a note 'Trip files' with these five files: ${W}/tokyo1.jpg ${W}/kyoto1.jpg ${W}/jr-pass.pdf ${W}/booking.pdf ${W}/missing-ticket.pdf`],
  calls: 1,
  check: (r) => { const md = r.md("Trip files"); r.ok((md.match(/\(attachment:/g) ?? []).length === 4, "four files open"); r.has(md, `${W}/missing-ticket.pdf`); r.says(/missing-ticket/, /link/i); },
});
const plan = "# Spain plan\n## Days\n- Day 1 Madrid: Prado\n- Day 2 Toledo: old town\n## Packing\n- [x] passports\n- [ ] sunscreen\n## Budget\ntrain = 120\nhotel = 400\n## Bookings\n- Hotel Sol, code HS-881";
test("19.7", "two messages add in several places at once", {
  seed: async (w) => { await w.note(plan); },
  say: ["In my Spain plan add day 3 Seville with the Alcazar, a power bank to packing, food 200 to the budget and a flamenco booking code FL-12.", "Also add day 4 Cordoba with the Mezquita, sun hats to packing, museums 60 to the budget and a car booking code CR-77."],
  calls: 5,
  check: (r) => {
    const md = r.md("Spain plan");
    r.once(md, "Prado", "old town", "passports", "sunscreen", "HS-881", "Alcazar", "FL-12", "Mezquita", "CR-77", "train = 120", "hotel = 400");
    r.has(md, /## Days[\s\S]*Alcazar[\s\S]*Mezquita[\s\S]*## Packing[\s\S]*power bank[\s\S]*## Budget[\s\S]*food[\s\S]*museum[\s\S]*## Bookings/i);
    const d = r.diff("Spain plan"); r.ok(!d.gone.length, `lines of the first note changed: ${d.gone}`);
  },
});
