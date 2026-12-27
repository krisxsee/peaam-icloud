// Styles, tables and math (rows 20 to 22).
import { rows, table, test, type Result } from "../harness";

const days = "# Trip days\n- **Mon** fly to Oslo\n- Tue fjord cruise [tickets](https://fjords.no)\n- Wed free day\n- [x] Thu train to Bergen\n- Fri fly home";
const step = (r: Result) => r.md("Trip days");
test("20.8", "days colored by status, one recolored, all color removed", {
  seed: async (w) => { await w.note(days); },
  say: ["In Trip days highlight Mon and Fri blue as travel, Tue and Thu mint as booked, and Wed pink as still to book.", "Make the booked ones purple instead.", "Now take all the color away."],
  calls: 8,
  check: (r) => {
    r.ok(step(r) === r.was("Trip days"), `only color was added and removed, note now: ${step(r)}`);
    const args = JSON.stringify(r.writes().map((c) => c.args));
    for (const color of ["blue", "mint", "pink", "purple"]) r.ok(args.includes(color), `no ${color} step`);
  },
});
const messy = "Kitchen\nthings to buy\npan\nkettle\nthings to fix\ntap drips\ndrawer sticks";
test("20.12", "look clean, same words", {
  seed: async (w) => { await w.note(messy); },
  say: ["Make my Kitchen note look clean, but leave my words."],
  calls: 3,
  check: (r) => {
    const words = (md: string) => md.match(/\p{L}+/gu)?.filter((x) => x !== "x").join(" ").toLowerCase();
    const md = r.md("Kitchen");
    r.ok(words(md) === words(messy), `words differ: ${words(md)}`);
    r.has(md, /^(##|###|- |\*\*)/m);
  },
});
const flights = table(["City", "Price", "Note", "Days"], ["**Rome**", 120, "[site](https://rome.example.org)", 3], ["Paris", 90, '<mark color="pink">rainy</mark>', 2], ["Oslo", 210, "cold", 4], ["Porto", 60, "*cheap*", 5]);
const cells = (md: string) => rows(md).slice(1).map((c) => c.join("|")).sort();
test("21.4", "column added, column removed, sorted by price, styles stay", {
  seed: async (w) => { await w.note(`# Cities\n${flights}`); },
  say: ["In my Cities table add a Visa column with 'no' for each, remove the Days column, move Oslo above Rome and then sort all rows by price, cheapest first."],
  calls: 3,
  check: (r) => {
    const t = rows(r.md("Cities"));
    r.ok(t[0]!.join("|") === "City|Price|Note|Visa", `header ${t[0]}`);
    r.ok(t.slice(1).map((c) => c[0]!.replace(/\*/g, "")).join() === "Porto,Paris,Rome,Oslo", `order ${t.slice(1).map((c) => c[0])}`);
    for (const c of rows(flights).slice(1)) r.ok(t.some((n) => n.slice(0, 3).join("|") === c.slice(0, 3).join("|") && n[3] === "no"), `row ${c[0]} lost its text, style or link: ${r.md("Cities")}`);
  },
});
const stays = table(["City", "Stay", "Price"], ["Rome", "**Hotel Sol**", 100], ["Rome", "Flat Uno", 80], ["Milan", "[Inn](https://inn.example.org)", 95], ["Milan", "Casa Verde", 70]);
test("21.6", "one table per city, then one again with a new column", {
  seed: async (w) => { await w.note(`# Stays\n${stays}`); },
  say: ["Split the table in my Stays note into one table per city.", "Now make it one table again, with a new column 'Booked' saying no."],
  calls: 5,
  check: (r) => {
    const t = rows(r.md("Stays"));
    r.ok(t.length === 5, `5 lines with the header, got ${t.length}`);
    for (const c of rows(stays).slice(1)) r.ok(t.some((n) => c.every((v) => n.includes(v)) && n.includes("no")), `row ${c[1]} lost: ${r.md("Stays")}`);
  },
});
const chores = table(["Task", "Done"], ["Book van", "yes"], ["Pack books", "no"], ["Cancel internet", "yes"], ["Read meters", "no"]);
test("21.7", "table to checklist and back", {
  seed: async (w) => { await w.note(`# Move\n${chores}`); },
  say: ["Turn the table in my Move note into a checklist, ticking what's done.", "Actually make it a table again, like before."],
  calls: 5,
  check: (r) => { r.ok(r.writes(0).length && r.writes(1).length, "both steps change the note"); r.ok(cells(r.md("Move")).join() === cells(chores).join(), `rows or done states differ: ${r.md("Move")}`); },
});
const budget = `# Japan budget\n${table(["Item", "Yen", "Euro"], ["Hotel", "60000", "360"], ["Trains", "30000", "180"], ["Food", "20000", "120"], ["Total", "110000", "660"])}\nSpending money: 40000 yen = 240 euro\nEverything: 150000 yen = 900 euro\nRate: 1 euro is 166.67 yen`;
test("22.1", "three prices change, everything that depends follows", {
  seed: async (w) => { await w.note(budget); },
  say: ["In my Japan budget the hotel is now 72000 yen, trains 36000 and food 24000. Update everything."],
  calls: 3,
  check: (r) => { const md = r.md("Japan budget").replace(/[, ¥€*]/g, ""); r.has(md, "72000", "36000", "24000", "132000", /\|Total\|132000\|79[12](\.\d+)?\|/, "172000", /=10(31|32)(\.\d+)?euro/); r.lacks(md, "110000", "150000"); },
});
test("22.2", "percentages and two currencies", {
  say: ["Save a note 'Split': the dinner was 180 euro, add a 15% tip, split between 4 people, and show each share in US dollars too at 1.10 dollars per euro."],
  calls: 1,
  check: (r) => { const md = r.md("Split"); r.has(md, "207", /51[.,]75/, /56[.,]9[23]/); },
});
test("22.6", "a budget asked in plain words comes as live math with bold answers", {
  say: ["Put a budget for the party in my notes: 30 guests at 12 euro each, cake 80, music 150, and the total."],
  calls: 1,
  check: (r) => { const md = r.new()[0]?.md ?? ""; r.has(md, /(30 ?[*×x] ?12|12 ?[*×x] ?30|guests ?= ?30)/i, /\*\*[^*\n]*360[^*\n]*\*\*/, /\*\*[^*\n]*590[^*\n]*\*\*/); },
});
