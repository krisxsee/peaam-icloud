// Drawings and handwriting (rows 39 to 42).
import { real, test, type Result, type World } from "../harness";

/** The drawing code of the one drawing in a note. */
const drawn = async (w: World, id: string) => /<svg[\s\S]*<\/svg>/.exec(await w.read(id, { svg: true }))?.[0] ?? "";
const sent = (r: Result) => r.writes().map((c) => JSON.stringify(c.args)).join(" ");
const drew = async (r: Result) => { const n = r.new()[0]; return n ? drawn(r.w, n.id) : ""; };
/** Elements of a drawing as written, without ids. */
const shapes = (svg: string) => (svg.match(/<(rect|circle|ellipse|line|path|polygon|polyline|text)\b[^>]*?(\/>|>[\s\S]*?<\/\1>)/g) ?? []).map((s) => s.replace(/ id="[^"]*"/g, ""));
const colors = (svg: string) => [...svg.matchAll(/(?:stroke|fill)="(#[0-9a-f]{3,8}|[a-z]+)"/gi)].map((m) => m[1]!.toLowerCase()).filter((c) => c !== "none");
const grey = /^(black|white|gr[ae]y|darkgr[ae]y|dimgr[ae]y|lightgr[ae]y|silver|currentcolor|#([0-9a-f])\2\2|#([0-9a-f]{2})\3\3)$/i;

test("39.1", "a named style", {
  say: ["Draw me a lighthouse in watercolor, in my notes."], calls: 2,
  check: async (r) => { r.has(await drew(r), "<svg", /watercolor/); },
});
const long = "Registration desk and cloakroom for conference guests";
test("39.2", "long labels whole, inside the page", {
  say: [`Draw in my notes a floor plan with two rooms labelled "${long}" and "Main auditorium with the recording equipment".`], calls: 2,
  check: async (r) => {
    const svg = await drew(r), [, width] = /viewBox="0 0 ([\d.]+)/.exec(svg) ?? [];
    r.ok(Number(width) <= 768, `page ${width} wide`);
    const text = svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const word of `${long} Main auditorium recording equipment`.split(" ")) r.ok(text.includes(word), `label word ${word} missing`);
    for (const m of svg.matchAll(/<text[^>]*\bx="([\d.-]+)"/g)) r.ok(Number(m[1]) >= 0 && Number(m[1]) <= 768, `text at x=${m[1]}`);
  },
});
test("39.4", "very detailed, lands within a minute", {
  say: ["Draw a very detailed map of an imaginary old town in my notes, with streets, houses, a river and bridges."], calls: 2,
  check: async (r) => { r.ok(shapes(await drew(r)).length >= 25, "a detailed drawing"); },
});
test("39.6", "a sketch without being asked, where it helps", {
  say: ["Save in my notes how to arrange our 4 by 3 meter home office: desk under the window, shelf on the left wall, sofa opposite the door."], calls: 2,
  check: (r) => { r.has(sent(r), "<svg"); },
});
test("39.7", "no look named: pencil, mostly grey, one neon accent", {
  say: ["Draw a bicycle in my notes."], calls: 2,
  check: async (r) => {
    const svg = await drew(r), used = colors(svg).filter((c) => !grey.test(c));
    r.has(sent(r), /pencil/); r.ok(new Set(used).size === 1, `one accent expected, got ${[...new Set(used)]}`); r.ok(used.length < colors(svg).length / 2, "mostly monochrome");
  },
});
const sketch = '# Yard\nOur yard plan.\n<svg viewBox="0 0 768 400">\n<rect x="40" y="40" width="200" height="150" fill="none" stroke="black"/><circle cx="420" cy="200" r="70" fill="none" stroke="green"/><line x1="60" y1="340" x2="700" y2="340" stroke="gray"/><text x="140" y="120" text-anchor="middle">shed</text>\n</svg>\nMeasured in May.';
const yard = async (w: World) => { w.ids.n = await w.note(sketch); w.ids.svg = await drawn(w, w.ids.n); };
const changed = async (r: Result) => { const was = shapes(r.w.ids.svg!), now = shapes(await drawn(r.w, r.w.ids.n!)); return { was, now, gone: was.filter((s) => !now.includes(s)), came: now.filter((s) => !was.includes(s)) }; };
const onePlace = (r: Result, ...after: string[]) => { const md = r.md("n"); r.has(md, /Our yard plan\.\s+!\[Drawing\]\(attachment:/, "Measured in May.", ...after); r.ok((md.match(/attachment:/g) ?? []).length === 1, "one drawing"); };
test("40.1", "color of one thing changes, only that", {
  seed: yard, say: ["In my Yard note make the circle red."], calls: 3,
  check: async (r) => { const d = await changed(r); r.ok(d.gone.length === 1 && d.came.length === 1 && /circle/.test(d.came[0]!) && !/green/.test(d.came[0]!), `changed: ${d.gone} -> ${d.came}`); onePlace(r); },
});
test("40.2", "three changes with text edits around", {
  seed: yard, say: ["In my Yard note make the circle red.", "Add 'ask the neighbour' at the end of the note.", "Move the shed rectangle and its label 100 to the right.", "Make the bottom line brown."],
  check: async (r) => { const d = await changed(r); r.ok(d.now.length === d.was.length, `${d.now.length} elements, ${d.was.length} before`); r.ok(d.came.length >= 3 && d.came.length <= 4, `changed: ${d.came}`); onePlace(r, "ask the neighbour"); },
});
test("40.3", "drawn again from scratch, undo brings the old one back", {
  seed: yard, say: ["Draw the sketch in my Yard note again from scratch, with a pond in the middle.", "Undo that."],
  check: async (r) => { r.ok(shapes(await drawn(r.w, r.w.ids.n!)).join() === shapes(r.w.ids.svg!).join(), "the old sketch is back"); r.ok(r.writes(0).length >= 1, "drawn again"); onePlace(r); },
});
real("41.1", "the user's strokes stay when the AI adds to the sketch", "needs a sketch drawn by hand on a device", ["Add a tree to my sketch."]);
test("42.1", "a long Ukrainian text in a drawing, readable and editable", {
  say: ["Напиши в малюнку в моїх нотатках: Наш сад, де ростуть тільки білі квіти, а біля тераси ще трохи лаванди для запаху."], calls: 2,
  check: async (r) => {
    const text = ((await drew(r)).match(/<text[\s\S]*?<\/text>/g) ?? []).join(" ").replace(/<[^>]+>/g, " ");
    for (const word of ["Наш", "сад", "білі", "квіти", "тераси", "лаванди", "запаху"]) r.ok(text.includes(word), `${word} not in a text box`);
  },
});
real("42.2", "a handwritten page turned into a list", "needs a handwritten page from a device", ["Turn my handwritten page into a list."]);
