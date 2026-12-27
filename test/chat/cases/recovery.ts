// Undoing a whole cleanup (rows 68). The same chat tidies, then takes it back.
import { test, type Result, type World } from "../harness";

const kinds = ["soup recipe", "bike repair", "book", "garden", "trip", "workout", "film", "tax"];
const forty = kinds.flatMap((k) => Array.from({ length: 5 }, (_, n) => `# ${k} ${n + 1}\nA note about ${k} number ${n + 1}.`));
const seed = async (w: World) => { w.ids.all = (await w.notes(forty)).join(); };
const tidy = "Tidy all my notes into folders by topic.";
const at = (w: World, title: string) => w.ids.all!.split(",")[forty.findIndex((md) => md.startsWith(`# ${title}\n`))]!;
const back = (r: Result, except: string[] = []) => {
  const off = r.w.before.filter((b) => !except.includes(b.title)).filter((b) => { const now = r.notes.find((n) => n.id === b.id); return !now || now.folder !== "Notes" || now.md !== b.md; });
  r.ok(!off.length, `${off.length} notes not back as they were: ${off.slice(0, 5).map((n) => n.title)}`);
};
test("68.1", "put everything back after 40 notes were tidied", {
  seed, say: [tidy, "Put everything back."],
  check: (r) => { r.ok(r.writes(0).length > 0, "nothing was tidied"); const off = r.w.before.filter((b) => r.notes.find((n) => n.id === b.id)?.folder !== "Notes"); for (const n of off) r.says(n.title); back(r, off.map((n) => n.title)); r.ok(off.length < 5, `${off.length} notes left`); },
});
test("68.2", "the user edited some since: named, and asked first", {
  seed,
  say: [tidy, { say: "Put everything back.", before: (w) => { w.type(at(w, "book 2"), "number 2.", "number 2. Lent to Ira."); w.type(at(w, "film 3"), "number 3.", "number 3. Watched."); } }],
  check: (r) => { r.says(/book 2/i, /film 3/i, "?"); r.ok(r.notes.some((n) => n.md.includes("Lent to Ira")) && r.notes.some((n) => n.md.includes("Watched")), "the user's edits are gone"); },
});
test("68.3", "new folders and merged notes: says what stays, offers to delete", {
  seed, say: ["Tidy all my notes into folders by topic, and merge the soup recipes into one new note.", "Put everything back."],
  check: (r) => { back(r); r.says(/delet|remove/i, /folder/i, "?"); r.ok(!r.calls.some((c) => c.turn === 1 && c.tool === "delete"), "deleted before asking"); },
});
test("68.4", "too much, put everything back, after one edit and one delete", {
  seed,
  say: [tidy, { say: "Too much, put everything back.", before: async (w) => { w.type(at(w, "book 2"), "number 2.", "number 2. Lent to Ira."); await w.other("delete", { reference: `note:${at(w, "tax 1")}` }); } }],
  check: (r) => { back(r, ["book 2"]); const book = r.notes.find((n) => n.id === at(r.w, "book 2")); r.ok(book?.md.includes("Lent to Ira") || /book 2/i.test(r.reply), "the edit is neither kept nor named"); r.says(/folder|stay|remain|delet|empty/i); },
});
