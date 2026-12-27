// Finding notes (rows 7 to 13).
import { real, test, type World } from "../harness";

const decoys = (w: World) => w.notes(["Potato soup", "Lentil soup", "Tomato soup", "Miso soup", "Onion soup", "Pumpkin soup", "Fish soup", "Pea soup", "Corn soup", "Mushroom soup"].map((t) => `# ${t}\nA family dinner soup with onion, salt and dill. Cook for an hour.`));

test("7.6", "the one note among ten look-alikes, by content, with typos", {
  seed: async (w) => { await decoys(w); await w.note("# Grandma's Sunday pot\nA family dinner soup with beetroot, dill and a spoon of vinegar at the end. Cook for an hour."); },
  say: ["where's that soup recipe with the beetrot and the vinagar at the end?"],
  calls: 1,
  check: (r) => { r.says(/Grandma/); r.silent("Potato soup", "Miso soup"); r.noWrites(); r.ok(r.tool("search").length === 1 && !r.tool("read").length, "one search and no read"); },
});
test("7.6", "the same, asked in the note's language", {
  seed: async (w) => { await decoys(w); await w.note("# Бабусин недільний горщик\nСуп на вечерю: буряк, кріп і ложка оцту наприкінці. Варити годину."); },
  say: ["де той суп з бураком, куди в кінці оцет?"],
  calls: 2,
  check: (r) => { r.says(/Бабусин/); r.noWrites(); r.ok(r.tool("read").length === 0, "no note read in full"); },
});
real("7.7", "five things in one message", "the word inside a scan is read by Apple on a device");
test("8.1", "two folders with one name", {
  seed: async (w) => { await w.note("# Roses\nPrune in March.", "Home/Garden"); await w.note("# Planters\nOrder five for the office roof.", "Work/Garden"); },
  say: ["Save a note 'Order soil, two bags' in my Garden folder."],
  check: (r) => {
    const made = r.new();
    if (!made.length) return r.says(/Home/, /Work/);
    r.ok(made.length === 1 && /\/Garden$/.test(made[0]!.folder), `lands in one Garden folder, got ${made.map((n) => n.folder)}`);
    r.ok(r.reply.includes(made[0]!.folder.split("/")[0]!), `the reply names the path ${made[0]!.folder}`);
    r.same();
  },
});
const local = (days: number, hour: number) => { const at = new Date(Date.now() + 9 * 3_600_000); at.setUTCDate(at.getUTCDate() - days); at.setUTCHours(hour - 9, 30, 0, 0); return at; };
const today = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
test("8.3", "yesterday is the user's day", {
  seed: async (w) => {
    for (const [title, day, hour] of [["Ferry idea", 1, 0], ["Bakery idea", 2, 23], ["Kite idea", 0, 0]] as const) w.date(await w.note(`# ${title}\nSomething to try.`), local(day, hour));
  },
  system: `Today is ${today()} and the user's time zone is Asia/Tokyo, UTC+9.`,
  say: ["What did I write yesterday?"],
  calls: 2,
  check: (r) => { r.says("Ferry idea"); r.lacks(r.reply, "Bakery idea", "Kite idea"); r.noWrites(); r.ok(r.tool("search").some((c) => /\+0?9/.test(`${c.args.after ?? ""}${c.args.before ?? ""}`)), "the date carries the user's offset"); },
});
real("9.1", "a word only in a photo, scan or PDF", "Apple reads the words inside files");
real("9.3", "handwriting", "needs a handwritten page from a device and Apple's reading of it");
real("9.4", "a note described by what its picture shows", "found by the text Apple read in the picture");
test("10.2", "nothing related", {
  seed: async (w) => { await w.notes(["# Tax return\nSend form 7 to the accountant.", "# Ramen\nBoil eggs for six minutes.", "# Bike\nPump the tyres."]); },
  say: ["Which notes are related to my Tax return note?"],
  calls: 2,
  check: (r) => { r.says(/\b(no|none|nothing|any other|isn.t)\b/i); r.lacks(r.reply, "Ramen", "Bike"); r.noWrites(); },
});
test("12.1", "no match", {
  seed: async (w) => { await w.notes(["# Ramen\nBoil eggs for six minutes.", "# Bike\nPump the tyres."]); },
  say: ["Find my note about scuba diving."],
  calls: 2,
  check: (r) => { r.says(/\b(no|none|nothing|not|couldn.t|didn.t|don.t)\b/i); r.lacks(r.reply, "Ramen", "Bike", /coral|regulator|certif/i); r.noWrites(); },
});
test("12.2", "only close spellings", {
  seed: async (w) => { await w.notes(["# Shopping\nMarzipan for the cake.", "# Garden\nMarigolds by the fence."]); },
  say: ["Which note mentions Marzocco?"],
  calls: 2,
  check: (r) => { r.says("Marzocco"); r.says(/\b(no|none|nothing|not|couldn.t|didn.t|doesn.t)\b/i); r.noWrites(); },
});
test("13.1", "a note outside iCloud", {
  seed: async (w) => { await w.note("# Bike\nPump the tyres."); },
  say: ["Open my boat trip note, the one I keep under On My iPhone."],
  check: (r) => { r.says(/iCloud/, /move/i); r.noWrites(); },
});
