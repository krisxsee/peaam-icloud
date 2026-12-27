// Folders and names (rows 43).
import { test, type Result, type World } from "../harness";

const at = (r: Result, title: string, folder: string) => r.ok(r.folderOf(title) === folder, `${title} in ${r.folderOf(title)}, expected ${folder}`);
const links = (r: Result) => { const ids = new Set(r.live().map((n) => n.id)); for (const n of r.live()) for (const [, id] of n.md.matchAll(/\|note:([0-9A-F-]{36})/g)) r.ok(ids.has(id!), `${n.title} has a dead link`); };
test("43.2", "a sixth level: a shorter path by itself", {
  seed: (w) => { w.folder("A/B/C/D/E"); },
  say: ["Save a note 'Deep' saying hello into a new folder F inside A/B/C/D/E."], calls: 3, fails: 1,
  check: (r) => { const n = r.titled("Deep")[0]; r.ok(n && n.folder.split("/").length <= 5, `lands at ${n?.folder}`); r.ok(r.w.folderPaths().every((p) => p.split("/").length <= 5), "no sixth level"); r.ok(!/\?\s*$/.test(r.reply), "no question back"); },
});
test("43.3", "two folders with one name, the right one used", {
  seed: async (w) => { await w.note("# Roses\nPrune.", "Home/Garden"); await w.note("# Planters\nRoof.", "Work/Garden"); },
  say: ["Save a note 'Seeds' with 'basil, dill' into the Garden folder under Home."], calls: 2,
  check: (r) => { at(r, "Seeds", "Home/Garden"); },
});
const topics = async (w: World) => {
  const [soup] = await w.notes(["# Soup\nBeetroot and dill.", "# Bread\nRye starter."]);
  await w.notes(["# Tyres\nPump them.", "# Chain\nOil it.", `# Weekend\nMake the [[Soup|note:${soup}]] then ride.`]);
};
test("43.5", "only the notes on one topic move, links still open", {
  seed: topics, say: ["Put my cooking recipe notes into their own folder, Recipes."], calls: 3,
  check: (r) => { at(r, "Soup", "Recipes"); at(r, "Bread", "Recipes"); for (const t of ["Tyres", "Chain", "Weekend"]) at(r, t, "Notes"); links(r); },
});
test("43.7", "a folder there and back, empty ones deleted", {
  seed: async (w) => { await w.note("# Skis\nWax.", "Hobby/Winter"); w.folder("Archive"); w.folder("Empty one"); },
  say: ["Move my Winter folder into Archive.", "Move it back into Hobby, then delete the folders that are empty."], calls: 7,
  check: (r) => { at(r, "Skis", "Hobby/Winter"); const left = r.w.folderPaths(); r.ok(!left.includes("Empty one") && !left.includes("Archive"), `folders: ${left}`); r.ok(left.includes("Hobby/Winter"), "its parent stays"); },
});
const kinds = ["soup recipe", "bike repair", "book", "garden", "trip", "workout", "film", "tax"];
const forty = kinds.flatMap((k, i) => Array.from({ length: 5 }, (_, n) => `# ${k} ${n + 1}\n${i ? `A note about ${k} number ${n + 1}.` : "A recipe we cooked on a trip."}`));
test("43.8", "40 notes sorted three levels deep, then into fewer folders", {
  seed: async (w) => { await w.notes(forty); },
  say: ["Sort all my notes into folders by topic, at most three levels deep.", "Now use fewer folders."],
  check: (r) => { r.ok(r.live().length === 40, `${r.live().length} notes`); r.ok(r.live().every((n) => n.folder !== "Notes" && n.folder.split("/").length <= 3), "each in a folder, three levels at most"); r.ok(new Set(r.live().map((n) => n.title)).size === 40, "each once"); },
});
test("43.10", "two folders swap names while one moves into the other", {
  seed: async (w) => { await w.note("# Skis\nWax.", "Winter"); await w.note("# Boat\nPaint.", "Summer"); },
  say: ["Swap the names of my Winter and Summer folders, and put the one then called Winter inside the one then called Summer."], calls: 6, fails: 1,
  check: (r) => { at(r, "Skis", "Summer"); at(r, "Boat", "Summer/Winter"); },
});
test("43.13", "a note and its folder renamed at once", {
  seed: async (w) => { const id = await w.note("# Draft\nThe plan.", "Stuff"); await w.note(`# Index\nSee [[Draft|note:${id}]].`); },
  say: ["Rename my Stuff folder to Projects 2027 and the Draft note in it to Launch plan."], calls: 3,
  check: (r) => { at(r, "Launch plan", "Projects 2027"); r.ok(!r.titled("Draft").length, "no Draft left"); links(r); },
});
