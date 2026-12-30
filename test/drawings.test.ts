// Drawings and long notes, written and read back by Peaam's own code, over a store in memory for Apple's records. Whether Apple takes them is for test/apple.ts. Run: bun test
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { expect, spyOn, test } from "bun:test";
import { buildPaperAsset, readPaper, readPaperDatabase, zip, type PaperRead } from "../src/apple/codec/paperBundle";
import { drawingSvg, newDrawing, redraw } from "../src/core/drawing";
import { readSvg } from "../src/core/svg";
import { applyEdits, drawingLine, withElements } from "../src/core/edit";
import { drain } from "../src/later";
import { handleMcp } from "../src/mcp";
import { rule } from "./random";
import { OTHER, unpack, fresh, later, times, useApple } from "./icloud";

useApple();

const SUN = '<svg viewBox="0 0 768 100"><circle id="sun" cx="50" cy="50" r="30" stroke="#222222"/></svg>';
const parentOf = (r: unknown) => (r as { parent?: { recordName: string } }).parent?.recordName;
test("a new note lands before its drawings, and every drawing links to its note, also one added later (39.18)", async () => {
  const app = fresh(), reference = await app.make(`# Sky\n${SUN}\nDay\n${SUN}`), id = reference.slice(5);
  await drain(5_000);
  const drawings = () => app.records("com.apple.paper");
  expect([app.gate.saves.filter((s) => s.some((t) => t !== "Folder")).slice(0, 2), drawings().map(parentOf)]).toEqual([[["Note"], ["Attachment", "Attachment"]], [id, id]]);
  expect((await app.call("edit", { reference, edits: [{ old: "Day", new: `Day\n${SUN}` }] })).failed).toBe(false);
  await drain(5_000);
  expect(drawings().map(parentOf)).toEqual([id, id, id]);
});

test("a drawing Apple turns down at first still lands, and a note whose drawings never land doesn't stand without them (39.19)", async () => {
  const app = fresh(), wait = spyOn(Bun, "sleep").mockImplementation(() => new Promise((done) => setTimeout(done, 0)));
  const lands = async (refused: number) => {
    app.gate.saves.length = 0;
    // The save after the note's is the drawings'.
    const push = app.gate.saves.push.bind(app.gate.saves);
    app.gate.saves.push = (...s) => { if (s[0]!.includes("Note")) app.gate.refuse = refused; return push(...s); };
    await app.call("create", { folder: "Ideas", markdown: `# Sky ${refused}\n${SUN}` });
    await drain(10_000);
    app.gate.saves.push = push;
    app.gate.refuse = 0;
    return app.records("com.apple.paper").length;
  };
  try {
    expect(await lands(2)).toBe(1);
    expect(await lands(4)).toBe(1);
    expect((await app.call("search", { query: "Sky 4" })).text).not.toMatch(/^- Sky 4/m);
  } finally { wait.mockRestore(); }
});

type Rgba = [number, number, number, number];
const BLACK: Rgba = [0, 0, 0, 1], REPLICA = new Uint8Array(16).fill(4);
const name = (e: { id: string }) => e.id.slice(2, 10);
const lineOf = (svg: string, id: string) => svg.split("\n").find((l) => l.includes(` id="${id}"`))!;
const byId = (read: PaperRead) => new Map([...read.items, ...read.page].map((e) => [e.id, e] as const));
const paperIn = (app: ReturnType<typeof fresh>) => readPaper(app.file(app.records("com.apple.paper").findLast((r) => !r.fields.Deleted?.value)!.fields.PaperDatabase.value))!;
/** A drawing whose file is changed as a device would, by `change` on its database. */
const onDevice = (bytes: Uint8Array, change: (db: Database) => void) => { const db = Database.deserialize(readPaperDatabase(bytes)!); change(db); return zip([{ name: "data.sqlite3", bytes: new Uint8Array(db.serialize()) }]); };
/** Strokes whose width changes along the line, as a hand presses: each point holds its width where it held its time. */
const pressed = (bytes: Uint8Array) => onDevice(bytes, (db) => {
  for (const row of db.query("SELECT rowid AS n, Data FROM Reference").all() as { n: number; Data: Uint8Array }[]) {
    const data = Buffer.from(row.Data), at = data.indexOf(Buffer.from([0x20, 3, 0x28, 0xfc, 7]));
    if (at < 0) continue;
    data[at + 1] = 5; data[at + 3] = 0xfa;
    db.run("UPDATE Reference SET Data = ? WHERE rowid = ?", [data, row.n]);
  }
});

test("each svg shape is one object that reads back as drawn, and a change to one leaves the others as stored (40.1)", async () => {
  const shapes = ['<path d="M60 220 L700 220" fill="none" stroke="#222222"/>', '<circle cx="600" cy="90" r="40" fill="#ffcc00" stroke="#222222" stroke-width="3"/>', '<text x="60" y="60" font-size="32">Київ 京都</text>', '<path d="M60 260 L300 260" stroke="#ff0066" stroke-width="3" ink="pencil"/>'];
  const app = fresh(), { call, make, text } = app, reference = await make(`# Map\n<svg viewBox="0 0 768 300">\n${shapes.join("\n")}\n</svg>`);
  const svg = () => text(reference, { svg: true }), was = paperIn(app), code = await svg();
  expect([was.page.map((e) => e.kind), was.items.length]).toEqual([["path", "ellipse", "text"], 1]);
  for (const part of ['d="M60,220L700,220" fill="none" stroke="#222222" stroke-width="1"', 'cx="600" cy="90" rx="40" ry="40" fill="#ffcc00" stroke="#222222" stroke-width="3"', 'x="60" y="60" font-size="32" text-anchor="start" fill="#000000">Київ 京都</text>', 'fill="none" stroke="#ff0066" stroke-width="3" ink="pencil"']) expect(code).toContain(part);
  const edit = async (old: string, to: string) => expect((await call("edit", { reference, edits: [{ old, new: to }] })).failed).toBe(false);
  await edit('cx="600"', 'cx="500"');
  const now = paperIn(app), [rail, sun, label] = was.page;
  expect([now.items, now.page[0], now.page[2]]).toEqual([was.items, rail!, label!]);
  expect(now.page[1]).toEqual({ ...sun!, x: 460 });
  await edit(`${lineOf(await svg(), name(sun!))}\n${lineOf(await svg(), name(label!))}\n`, "");
  expect([paperIn(app).items, paperIn(app).page]).toEqual([was.items, [rail!]]);
}, 30_000);

test("a shape only a device makes stays through an edit, goes when left out, and is never moved (41.2)", async () => {
  // A rectangle with words in it, which the service can't draw.
  const drawing = (id: string) => onDevice(buildPaperAsset({ id, width: 768, height: 300, strokes: [{ points: [[10, 10], [60, 60], [90, 20]], ink: "pen", color: BLACK, width: 4 }], page: [{ kind: "path", path: { codes: [0, 1, 1, 4], points: [[100, 120], [260, 120], [260, 210]] }, x: 100, y: 120, width: 160, height: 90, fill: BLACK, stroke: null, line: 0, tips: [false, false] }] }).bytes, (db) => {
    for (const row of db.query("SELECT rowid AS n, Data FROM Reference").all() as { n: number; Data: Uint8Array }[]) {
      const data = Buffer.from(row.Data), at = data.indexOf(Buffer.from([0x0a, 4, 0, 1, 1, 4]));
      if (at < 0) continue;
      data[at + 5] = 9;
      db.run("UPDATE Reference SET Data = ? WHERE rowid = ?", [data, row.n]);
    }
  });
  const start = async () => {
    const app = fresh(), id = app.device("Sketch\n\uFFFC"), reference = `note:${id}`, sketch = randomUUID().toUpperCase();
    app.embed(id, unpack(app.raw(id)), [{ uti: "com.apple.paper", type: "Attachment", id: sketch, fields: { PaperDatabase: app.keep(drawing(sketch)) } }]);
    const svg = () => app.text(reference, { svg: true }), was = await svg(), image = /<image [^>]*>/.exec(was)?.[0] ?? "";
    expect(image).toContain('alt="shape" x="100" y="120" width="160" height="90"');
    return { ...app, reference, svg, was, image };
  };
  const added = await start();
  expect((await added.call("edit", { reference: added.reference, edits: [{ old: "</svg>", new: '<circle cx="300" cy="200" r="40" fill="none" stroke="#ff0066"/></svg>' }] })).failed).toBe(false);
  const kept = await added.svg();
  expect([kept.includes(added.image), kept.includes('cx="300" cy="200" rx="40"')]).toEqual([true, true]);
  const removed = await start();
  expect((await removed.call("edit", { reference: removed.reference, edits: [{ old: removed.image, new: "" }] })).failed).toBe(false);
  expect(await removed.svg()).not.toContain("<image id");
  const moved = await start(), before = moved.written(), refused = await moved.call("edit", { reference: moved.reference, edits: [{ old: 'x="100"', new: 'x="5"' }] });
  expect([refused.failed && /stay/i.test(refused.text), moved.written(), await moved.svg()]).toEqual([true, before, moved.was]);
});

rule("a random drawing reads back the same, a change writes that element alone, and the user's own strokes stay (40.1, 41.1)", 60, async (r, size) => {
  const color = () => r.pick(["#222222", "#e4007c", "#1f7a4d", "#3355ff"]), at = () => 60 + r.n(600), pen = () => `fill="${r.pick(["none", color()])}" stroke="${color()}" stroke-width="${1 + r.n(9)}"${r.pick(["", "", ` ink="${r.pick(["pencil", "pen", "fountain", "marker", "monoline", "crayon", "watercolor"])}"`])}`;
  const shape = () => r.pick([
    () => `<path d="M${at()} ${at()} L${at()} ${at()} L${at()} ${at()}" ${pen()}/>`, () => `<path d="M${at()} ${at()} C${at()} ${at()} ${at()} ${at()} ${at()} ${at()} Z" ${pen()}/>`,
    () => `<circle cx="${at()}" cy="${at()}" r="${5 + r.n(50)}" ${pen()}/>`, () => `<rect x="${at()}" y="${at()}" width="${20 + r.n(60)}" height="${20 + r.n(60)}" rx="${r.n(2) * 8}" ${pen()}/>`,
    () => `<path d="M${at()} ${at()} Q${at()} ${at()} ${at()} ${at()} T${at()} ${at()}" ${pen()} marker-end="url(#a)" marker-start="url(#a)"/>`, () => `<rect x="20" y="20" width="60" height="40" transform="translate(${at()} ${at()}) rotate(${r.n(90)})" ${pen()} stroke-dasharray="8 5"/>`,
    () => `<text x="${at()}" y="${at()}" font-size="${14 + r.n(12)}" text-anchor="${r.pick(["start", "middle", "end"])}" fill="${color()}">${r.pick(["Київ", "京都", "Hall 2"])}</text>`,
  ])();
  const first = await newDrawing(`<svg viewBox="0 0 768 768"><defs><marker id="a"/></defs>${r.times(size + 1, shape).join("")}</svg>`, "D"), was = readPaper(first.paper.bytes)!, again = await redraw(first.paper.bytes, "D", first.svg, OTHER);
  expect([again.svg, readPaper(again.paper.bytes)]).toEqual([first.svg, was]);
  // One element of the page, or a stroke, in another color.
  const all = [...was.page, ...was.items], one = all[r.n(all.length)]!, line = lineOf(first.svg, name(one)), other = line.includes(' d="') && !line.includes("fill=") ? line.replace("/>", ' stroke="#00ffaa"/>') : line.replace(/(fill|stroke)="#[0-9a-f]{6}"/, '$1="#00ffaa"');
  const next = await redraw(first.paper.bytes, "D", first.svg.replace(line, other), OTHER), now = byId(readPaper(next.paper.bytes)!);
  expect(next.svg).toContain("#00ffaa");
  for (const [id, e] of byId(was)) if (id !== one.id) expect(now.get(id)).toEqual(e);
  // A sketch the user pressed: a shape drawn beside its strokes leaves each one as it was.
  const paper = pressed(buildPaperAsset({ id: "D", width: 768, height: 768, strokes: r.times(size, () => ({ points: r.times(3, () => [at(), at()] as [number, number]), ink: r.pick(["pen", "pencil", "marker"] as const), color: BLACK, width: 2 + r.n(6) })), page: [] }).bytes), sketch = readPaper(paper)!;
  const over = readPaper((await redraw(paper, "D", drawingSvg("D", sketch).replace("</svg>", '<circle cx="300" cy="300" r="200" fill="#ffcc00"/></svg>'), OTHER)).paper.bytes)!;
  expect([over.items, over.page.length]).toEqual([sketch.items, 1]);
});

test("a drawing the user erased part of still reads, and an edit leaves the rest as it was (41.5)", async () => {
  const line = (y: number) => ({ points: [[100, y], [200, y], [300, y]] as [number, number][], ink: "pencil" as const, color: BLACK, width: 3 });
  const whole = buildPaperAsset({ id: "D", width: 768, height: 300, strokes: [line(50), line(100), line(150)], page: [] }).bytes, [first, erased, last] = readPaper(whole)!.items;
  // The element stays listed after its record is gone.
  const paper = onDevice(whole, (db) => db.run("DELETE FROM Reference WHERE Id = ?", [Buffer.from(erased!.id, "hex")])), read = readPaper(paper)!;
  expect([read.items, read.held]).toEqual([[first!, last!], [erased!.id]]);
  const next = readPaper((await redraw(paper, "D", drawingSvg("D", read).replace("</svg>", '<circle cx="500" cy="200" r="40"/></svg>'), OTHER)).paper.bytes)!;
  expect([next.items, next.page.length, next.held]).toEqual([[first!, last!], 1, [erased!.id]]);
});

test("an edit of handwriting removes and adds single strokes, leaves the others as they were, and moves none (41.4)", async () => {
  const app = fresh(), id = app.device("Loop\n\uFFFC"), reference = `note:${id}`, sketch = randomUUID().toUpperCase();
  const line = (y: number) => ({ points: Array.from({ length: 12 }, (_, i): [number, number] => [100 + i * 4, y + (i % 3)]), ink: "pencil" as const, color: BLACK, width: 2.6 });
  const drawing = pressed(buildPaperAsset({ id: sketch, width: 768, height: 300, strokes: [line(50), line(100), line(150)], page: [] }).bytes);
  app.embed(id, unpack(app.raw(id)), [{ uti: "com.apple.paper", type: "Attachment", id: sketch, fields: { PaperDatabase: app.keep(drawing) } }]);
  const [first, second, third] = readPaper(drawing)!.items, before = app.written();
  expect(first!.strokes[0]!.even).toBe(false);
  // Moved, recolored: refused with the way on, and nothing is written.
  for (const change of ['transform="translate(100 0)"', 'stroke="#ff0000"']) {
    const refused = await app.call("edit", { reference, edits: [{ old: `<path id="${name(second!)}"/>`, new: `<path id="${name(second!)}" ${change}/>` }] });
    expect([change, refused.failed, /draw a new path/.test(refused.text), app.written()]).toEqual([change, true, true, before]);
  }
  const got = await app.call("edit", { reference, edits: [{ old: `<path id="${name(first!)}"/>`, new: "" }, { old: "</svg>", new: '<path d="M300 200 C310 180 330 180 330 200" stroke="#000000" stroke-width="2.6" ink="pencil"/></svg>' }] });
  expect([got.failed, got.text]).toEqual([false, expect.any(String)]);
  const now = paperIn(app).items, added = now[2]!.strokes[0]!;
  expect([now.length, now.slice(0, 2)]).toEqual([3, [second!, third!]]);
  expect([added.ink, added.even, Math.round(added.width * 10), added.points[0]]).toEqual(["pencil", true, 26, [300, 200]]);
});

test("a stroke of the AI's named by its id moves and recolors, wherever it is placed, and a second edit leaves the first's (41.6)", async () => {
  const line = (y: number) => ({ points: Array.from({ length: 12 }, (_, i): [number, number] => [50 + i * 4, y + (i % 3)]), ink: "pen" as const, color: BLACK, width: 2 });
  const asset = buildPaperAsset({ id: "D", width: 768, height: 300, strokes: [line(50), line(100), line(150)], page: [] }).bytes, items = readPaper(asset)!.items;
  const svg = drawingSvg("D", readPaper(asset)!), [first, second, third] = items.map(name), named = (text: string, pen = false) => withElements(text, drawingLine(svg), pen);
  const { text, unfit } = applyEdits(svg, [
    { old: named(`<path id="${first}"/>`), new: named(`<path id="${first}" transform="translate(100 0)"/>`, true) },
    { old: named(`<path id="${second}"/>`), new: named(`<path stroke="#ff0000" id="${second}"/>`, true) },
    { old: named(`<path id="${third}"/>`), new: "" },
    { old: "</svg>", new: named(`<path id="${third}"/></svg>`, true) },
  ]);
  expect(unfit).toEqual([]);
  const once = await redraw(asset, "D", text, REPLICA), now = readPaper(once.paper.bytes)!.items;
  expect(now.map((i) => [Math.round(i.strokes[0]!.points[0]![0]), i.strokes[0]!.color[0], i.strokes[0]!.ink])).toEqual([[150, 0, "pen"], [50, 1, "pen"], [50, 0, "pen"]]);
  expect(now[2]).toEqual(items[2]!);
  const twice = await redraw(once.paper.bytes, "D", once.svg.replace("</svg>", '<path d="M400 100 L440 100" stroke="#000" ink="pen"/></svg>'), REPLICA);
  expect(readPaper(twice.paper.bytes)!.items.slice(0, 3)).toEqual(now);
});

test("a shape brought to the front changes places and keeps its record, and new ones land where the svg has them (41.6)", async () => {
  const { paper, svg } = await newDrawing('<svg viewBox="0 0 768 300"><rect x="10" y="10" width="50" height="50" fill="#ff0000"/><circle cx="60" cy="60" r="20" fill="#00aa00"/><text x="20" y="200">Hi</text></svg>', "D");
  const [box, dot, words] = readPaper(paper.bytes)!.page, line = lineOf(svg, name(box!)), next = await redraw(paper.bytes, "D", svg.replace(`${line}\n`, '<rect x="300" y="10" width="9" height="9" fill="#0000ff"/>\n').replace("</svg>", `${line}\n</svg>`), REPLICA), page = readPaper(next.paper.bytes)!.page;
  expect([page.length, page.slice(1)]).toEqual([4, [dot!, words!, box!]]);
  // The order stands after another edit.
  const third = await redraw(next.paper.bytes, "D", next.svg.replace("#00aa00", "#00aabb"), REPLICA);
  expect(readPaper(third.paper.bytes)!.page.map((e) => e.id)).toEqual(page.map((e) => e.id));
});

test("a drawing of shapes alone has no stroke list, through an edit too, and takes strokes later (39.21)", async () => {
  const canvas = (bytes: Uint8Array) => { const db = Database.deserialize(readPaperDatabase(bytes)!); return (db.query("SELECT Data, ChildRetainCounts AS kids FROM Reference").all() as { Data: Uint8Array; kids: Uint8Array | null }[]).map((r) => ({ text: Buffer.from(r.Data).toString("latin1"), kids: r.kids })).find((r) => r.text.includes("canvasBounds"))!; };
  const id = randomUUID().toUpperCase(), { paper, svg } = await newDrawing(SUN, id);
  expect([canvas(paper.bytes).text.includes("strokes"), canvas(paper.bytes).kids]).toEqual([false, null]);
  const moved = (await redraw(paper.bytes, id, svg.replace('cx="50"', 'cx="90"'), REPLICA)).paper.bytes;
  expect(moved).not.toEqual(paper.bytes);
  expect(canvas(moved).text).not.toContain("strokes");
  const drawn = readPaper((await redraw(moved, id, svg.replace('cx="50"', 'cx="90"').replace("</svg>", '<path d="M10 10L90 90" stroke="#222222" ink="pen"/></svg>'), REPLICA)).paper.bytes)!;
  expect([drawn.items.length, drawn.page.length]).toEqual([1, 1]);
});

test("a photo or shape named by its id alone stays, one moved with a group is refused, and blank boxes stay through every edit (41.2, 41.6)", async () => {
  const box = (text: string, y: number) => ({ kind: "text" as const, text, anchor: "start" as const, x: 40, y, width: 200, height: 30, size: 12, color: BLACK });
  const bytes = buildPaperAsset({ id: "D", width: 768, height: 300, strokes: [], page: [box("  ", 10), box("Milk    3\n    - oat", 60), { kind: "rect", x: -100, y: 120, width: 200, height: 40, fill: [1, 0, 0, 1], stroke: null, line: 0, tips: [false, false] }] }).bytes;
  const read = readPaper(bytes)!, svg = drawingSvg("D", read), [blank, words, off] = read.page;
  const edited = async (from: string, to: string) => readPaper((await redraw(bytes, "D", svg.replace(from, to), REPLICA)).paper.bytes)!.page;
  const added = await edited("</svg>", '<circle cx="300" cy="200" r="40"/></svg>');
  expect(added.slice(0, 3)).toEqual(read.page);
  // A recolored label keeps its spaces and size, and a recolored shape past the edge its place.
  const line = lineOf(svg, name(words!)), again = (await edited(line, line.replace("#000000", "#ff0000"))).find((e) => e.kind === "text" && e.id !== blank!.id)!;
  expect(again).toMatchObject({ text: "Milk    3\n    - oat", size: 12, color: [1, 0, 0, 1] });
  expect((await edited("#ff0000", "#00ff00")).find((e) => e.id === off!.id)).toMatchObject({ x: -100, width: 200 });
  // A photo or device shape is an <image> in the svg.
  const note = drawingLine('<svg id="D" viewBox="0 0 768 300">\n<image id="1a2b3c4d" alt="photo" x="1" y="2" width="30" height="40"/>\n<rect id="abcdef12" x="0" y="0" width="9" height="9" transform="rotate(30 5 5)"/>\n</svg>');
  expect(withElements('<image id="1a2b3c4d"/>', note)).toContain('x="1" y="2" width="30" height="40"');
  expect(withElements('<rect id="abcdef12" transform="translate(50 0)"/>', note)).toContain('transform="translate(50 0) rotate(30 5 5)"');
  expect(readSvg('<svg viewBox="0 0 768 300"><g transform="translate(0 500)"><image id="a" alt="photo" x="1" y="2" width="30" height="40"/></g></svg>').elements).toMatchObject([{ x: 1, y: 502 }]);
});

test("arrowheads on dashed and ink lines, styled words, own origins and inherited colors draw as in a browser (39.20)", async () => {
  const elements = (inside: string) => readSvg(`<svg viewBox="0 0 768 300">${inside}</svg>`).elements, RED = [1, 0, 0, 1];
  const [dash, head] = elements('<line x1="0" y1="10" x2="95" y2="10" stroke="red" stroke-width="2" stroke-dasharray="20 10" marker-end="url(#a)"/>');
  expect(dash).toMatchObject({ kind: "path", paint: { tips: [false, false] }, path: { codes: [0, 1, 0, 1, 0, 1] } });
  expect(head).toMatchObject({ kind: "path", paint: { tips: [false, true] }, path: { codes: [0, 1], points: [[expect.closeTo(87, 0), 10], [95, 10]] } });
  const ink = elements('<line x1="0" y1="50" x2="100" y2="50" stroke="red" ink="pen" marker-end="url(#a)"/>');
  expect(ink.map((e) => e.kind)).toEqual(["stroke", "stroke"]);
  expect(ink[1]).toMatchObject({ points: expect.arrayContaining([[100, 50]]) });
  expect(elements('<text x="10" y="50"><tspan fill="red" font-size="30">Hi</tspan></text>')).toMatchObject([{ text: "Hi", size: 30, color: RED }]);
  expect(elements('<text x="10" y="50" style="font: bold 32px sans-serif">Hi</text>')).toMatchObject([{ size: 32 }]);
  const [turned] = elements('<rect x="100" y="100" width="100" height="20" transform="rotate(90)" transform-origin="150 110" fill="red"/>');
  expect(turned!.kind === "path" && turned!.path.points[0]!.map(Math.round)).toEqual([160, 60]);
  expect(elements('<g fill="red" color="red"><rect width="9" height="9" fill="inherit"/><rect width="9" height="9" fill="currentColor"/><rect width="9" height="9" visibility="hidden"/></g>')).toMatchObject([{ paint: { fill: RED } }, { paint: { fill: RED } }]);
  expect(readSvg('<svg viewBox="0 0 9 9"><text><textPath href="#p">Round</textPath></text></svg>').left).toEqual(["textPath"]);
});

test("holes, dashes, arrows, copies, groups and turned shapes draw as in the svg (39.20)", async () => {
  const draw = async (inside: string) => { const { svg } = await newDrawing(`<svg viewBox="0 0 768 300"><defs><marker id="a"/><g id="tree"><rect x="0" y="0" width="8" height="20" fill="#8a5a2b"/></g></defs>${inside}</svg>`, "D"); return svg.split("\n").filter((l) => /^<(path|rect|ellipse|text)/.test(l)).map((l) => l.replace(/ id="\w+"/, "")); };
  // A hole runs against the outline around it.
  const [ring] = await draw('<path fill-rule="evenodd" fill="#3373f2" d="M100 100H200V200H100Z M130 130H170V170H130Z"/>');
  expect(ring).toContain('d="M100,100L200,100L200,200L100,200ZM130,170L170,170L170,130L130,130Z"');
  const [dashes] = await draw('<path d="M0 10H100" stroke="#000000" stroke-dasharray="30 10"/>');
  expect(dashes).toContain('d="M0,10L30,10M40,10L70,10M80,10L100,10"');
  // Notes colors an arrowhead only on a line of one segment, straight or with a single bend, so every arrowhead stands on one.
  const arrow = async (d: string, tips: string) => (await draw(`<path d="${d}" fill="none" stroke="#000000" ${tips}/>`)).map((l) => [/ d="([^"]*)"/.exec(l)![1]!, l.includes("marker-start"), l.includes("marker-end")] as const), START = 'marker-start="url(#a)"', END = 'marker-end="url(#a)"';
  expect(await arrow("M10 10H90", `${START} ${END}`)).toEqual([["M10,10L90,10", true, true]]);
  expect(await arrow("M10 10Q50 50 90 10", END)).toEqual([["M10,10Q50,50 90,10", false, true]]);
  expect(await arrow("M10 10V50H90V10", `${START} ${END}`)).toEqual([["M10,14.1L10,50L90,50L90,14.1", false, false], ["M90,14.1L90,10", false, true], ["M10,14.1L10,10", false, true]]);
  const bent = await arrow("M10 10C10 90 90 90 90 10", END);
  expect(bent.map((l) => l.slice(1))).toEqual([[false, false], [false, true]]);
  expect(bent[1]![0]).toEndWith("L90,10");
  expect(await draw('<use href="#tree" x="100" y="50"/><g transform="translate(10 20) scale(2)" fill="#ff0000"><use href="#tree"/></g>')).toEqual(['<rect x="100" y="50" width="8" height="20" fill="#8a5a2b" stroke="none"/>', '<rect x="10" y="20" width="16" height="40" fill="#8a5a2b" stroke="none"/>']);
  expect((await draw('<rect x="100" y="100" width="100" height="50" transform="rotate(90 100 100)" fill="#ff0000"/>'))[0]).toContain('d="M100,100L100,200L50,200L50,100Z"');
});

test("an svg of over 1,000,000 points is refused with the fix, and one just under draws", async () => {
  const points = Array.from({ length: 1000 }, (_, i) => `${i % 700},${(i * 7) % 300}`).join(" ");
  const drawing = (copies: number) => `# Dots\n<svg guide="kohaku" viewBox="0 0 768 300"><defs><polyline id="l" points="${points}" fill="none" stroke="#222"/></defs>${'<use href="#l"/>'.repeat(copies)}</svg>`;
  const { call, records, file, written } = fresh(), before = written(), over = await call("create", { folder: "Ideas", markdown: drawing(1100) });
  expect([over.failed, /fewer|simpl|smaller|less/i.test(over.text), written()]).toEqual([true, true, before]);
  const under = await call("create", { folder: "Ideas", markdown: drawing(900) });
  expect(under.failed).toBe(false);
  // A slow machine saves the drawing after the reply.
  await drain(30_000);
  const paper = records("com.apple.paper").find((r) => !r.fields.Deleted?.value)!;
  expect(readPaper(file(paper.fields.PaperDatabase.value))!.page.length).toBe(900);
}, 60_000);
test("a long note translated whole lands, and another account is served meanwhile (51.4)", async () => {
  const lines = (from: string) => Array.from({ length: 400 }, (_, i) => Array.from({ length: 10 }, (_, k) => from.split(" ")[(i * 7 + k * k + (i >> 3)) % 8]).join(" ")).join("\n");
  const one = fresh(), two = fresh(), long = await one.make(`# Trip\n${lines("река город фонарь улица завтрак поезд билет письмо")}`), small = await two.make("# Shop\nMilk");
  const { reference: own } = await one.reads(long);
  await two.text(small);
  const want = `# Trip\n${lines("river city lantern street breakfast train ticket letter")}`;
  // The other account reads again and again until the rewrite is answered; a gap between two answers is time it was held up.
  let last = performance.now(), slowest = 0, done = false;
  const rewrite = one.call("edit", { reference: own, markdown: want }).finally(() => { done = true; });
  do {
    await Bun.sleep(1);
    expect(await two.text(small)).toBe("# Shop\nMilk");
    const now = performance.now();
    slowest = Math.max(slowest, now - last);
    last = now;
  } while (!done);
  expect((await rewrite).failed).toBe(false);
  expect(slowest).toBeLessThan(1000);
  expect(await one.text(long)).toBe(want);
}, 30_000);

test("a plain svg lands on the first call, and the guide reaches no note without a drawing (39.14, 39.15)", async () => {
  const { call, make, text, records } = fresh(), svg = (more = "") => `<svg${more} viewBox="0 0 768 100"><circle cx="50" cy="50" r="30" fill="none" stroke="#222222"/></svg>`, guide = (await call("read", { reference: "guide:drawing" })).text;
  const has = (reply: string) => reply.includes(guide.split("\n", 1)[0]!);
  // Neither the tool text nor a note without a drawing brings the guide.
  const listed = await (await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }), null)).text();
  expect([listed.includes("guide:drawing"), has(listed)]).toEqual([true, false]);
  // How to draw is said only in the guide.
  expect([listed.includes("<svg"), guide.includes("<svg")]).toEqual([false, true]);
  const plain = await call("create", { folder: "Ideas", markdown: `# Logo\n\`\`\`\n${svg()}\n\`\`\`` }), reference = await make("# Shop\nMilk");
  expect([plain.failed, has(plain.text), has((await call("read", { reference })).text)]).toEqual([false, false, false]);
  // Every way to send a drawing: plain svg, and with the key older chats still send.
  const drawn = () => records("com.apple.paper").filter((r) => !r.fields.Deleted?.value).length, before = drawn();
  for (const [tool, args] of [["create", { folder: "Ideas", markdown: `# Sun\n${svg()}` }], ["create", { folder: "Ideas", title: "Moon", body: svg() }], ["create", { folder: "Ideas", notes: ["# Plain\nText", `# Star\n${svg(' guide="kohaku"')}`] }], ["edit", { reference, edits: [{ old: "Milk", new: svg() }] }]] as const) {
    const made = await call(tool, args);
    expect([tool, made.failed]).toEqual([tool, false]);
  }
  expect(drawn()).toBe(before + 4);
  // Its code comes with the guide, and goes back changed.
  const code = (await call("read", { reference, svg: true })).text, own = /<svg[^]*<\/svg>/.exec(code)![0];
  expect([has(code), own.includes("<ellipse")]).toEqual([true, true]);
  expect((await call("edit", { reference, edits: [{ old: own, new: own.replace('rx="30"', 'rx="40"') }] })).failed).toBe(false);
  expect(await text(reference, { svg: true })).toContain('rx="40"');
}, 30_000);

test("small text is drawn at 14 points (39.16)", async () => {
  const sizes = async (svg: string) => readPaper((await newDrawing(svg, "D")).paper.bytes)!.page.flatMap((e) => (e.kind === "text" ? [Math.round(e.size)] : []));
  expect(await sizes('<svg viewBox="0 0 768 100"><text x="20" y="40" font-size="9">tiny</text><text x="20" y="80" font-size="20">big</text></svg>')).toEqual([14, 20]);
  // A wide drawing shrinks to the page, and its text with it, never below 14.
  expect(await sizes('<svg viewBox="0 0 1536 200"><text x="40" y="80" font-size="20">half</text><rect x="10" y="10" width="1500" height="180"/></svg>')).toEqual([14]);
});

test("each label stands where the svg puts it, in a box with room to spare (39.17)", async () => {
  // Widths measured in Helvetica on a Mac.
  const labels = [["start", 100, "My shelf", 34, 126.59], ["middle", 384, "Give something", 24, 166.75], ["end", 600, "3 weeks", 18, 66.03], ["middle", 384, "Купити квитки", 24, 167.48]] as const;
  const app = fresh();
  await app.make(`# Labels\n<svg viewBox="0 0 768 400">\n${labels.map(([anchor, x, words, size], i) => `<text x="${x}" y="${80 + i * 80}" font-size="${size}" text-anchor="${anchor}">${words}</text>`).join("\n")}\n</svg>`);
  await drain(5_000);
  const { page } = paperIn(app);
  for (const [i, [anchor, x, words, size, wide]] of labels.entries()) {
    const box = page[i]!, left = box.x + 5, right = box.x + box.width - 5, at = anchor === "start" ? left : anchor === "end" ? right : (left + right) / 2;
    expect([box.kind === "text" && box.text, Math.abs(at - x) < 0.1, box.width > wide * 1.1, Math.abs(box.y + size * 0.92 - (80 + i * 80)) < 0.1]).toEqual([words, true, true, true]);
  }
});

/** A note a device made, with one drawing: a line, a circle and a label, and two strokes pressed by hand. */
const sketched = async () => {
  const app = fresh(), id = app.device("Yard\n\uFFFC"), reference = `note:${id}`, sketch = randomUUID().toUpperCase();
  const stroke = (y: number) => ({ points: Array.from({ length: 12 }, (_, i): [number, number] => [100 + i * 4, y + (i % 3)]), ink: "pencil" as const, color: BLACK, width: 2.6 }), round = { kind: "ellipse" as const, x: 300, y: 40, width: 60, height: 60, fill: BLACK, stroke: null, line: 0, tips: [false, false] as [boolean, boolean] };
  const drawing = pressed(buildPaperAsset({ id: sketch, width: 768, height: 300, strokes: [stroke(50), stroke(100)], page: [round, { kind: "text", text: "Oak", anchor: "start", x: 40, y: 200, width: 200, height: 30, size: 20, color: BLACK }] }).bytes);
  app.embed(id, unpack(app.raw(id)), [{ uti: "com.apple.paper", type: "Attachment", id: sketch, fields: { UTI: { value: "com.apple.paper" }, PaperDatabase: app.keep(drawing) } }]);
  const file = () => app.file(app.record(sketch).fields.PaperDatabase.value), svg = () => app.text(reference, { svg: true });
  /** What the user changes on a device, which has the drawing as it is now. */
  const draws = async (change: (svg: string) => string) => app.change(sketch, { PaperDatabase: app.keep((await redraw(file(), sketch, change(drawingSvg(sketch, readPaper(file())!)), OTHER)).paper.bytes) });
  return { ...app, reference, sketch, file, svg, draws, read: () => readPaper(file())! };
};
const LINE = '<path d="M400 250 L500 250" stroke="#000000" stroke-width="2" ink="pen"/></svg>';
const live = (app: { records: (uti: string) => { recordName: string; fields: Record<string, any> }[] }) => app.records("com.apple.paper").filter((r) => !r.fields.Deleted?.value).map((r) => r.recordName);

test("what the user draws, recolors and writes after the AI read the drawing stays beside the AI's edit (41.3)", async () => {
  const it = await sketched(), { reference, seen } = await it.reads(it.reference), code = await it.svg(), [round, label] = it.read().page;
  expect(seen).toContain(it.sketch);
  await it.draws((svg) => svg.replace("</svg>", LINE).replace(/(<ellipse[^>]*fill=)"#000000"/, '$1"#ff0000"').replace("Oak", "Old oak"));
  const mine = code.replace(/cx="330"/, 'cx="430"').replace("Oak", "Pine"), body = /<svg[^]*?<\/svg>/.exec(mine)![0], was = /<svg[^]*?<\/svg>/.exec(code)![0];
  const got = await it.call("edit", { reference, edits: [{ old: was, new: body }] });
  expect([got.failed, got.text]).toEqual([false, expect.any(String)]);
  const now = it.read();
  expect(live(it)).toEqual([it.sketch]);
  expect(now.items.length).toBe(3);
  expect(now.page.find((e) => e.id === round!.id)).toMatchObject({ x: 400, fill: [1, 0, 0, 1] });
  expect(now.page.flatMap((e) => (e.kind === "text" ? [e.text] : []))).toEqual(["Old oak"]);
  expect(label!.kind).toBe("text");
});

test("undo brings back a hand-drawn stroke exactly, redo takes it again, and the user's new line stays (41.7)", async () => {
  const it = await sketched(), was = it.read(), code = await it.svg(), gone = lineOf(code, name(was.items[0]!));
  const done = await it.call("edit", { reference: it.reference, edits: [{ old: gone, new: "" }, { old: 'cx="330"', new: 'cx="430"' }] });
  expect([done.failed, done.text]).toEqual([false, expect.any(String)]);
  expect([it.read().items, live(it)]).toEqual([[was.items[1]!], [it.sketch]]);
  const [, undo] = times(done.text);
  await it.draws((svg) => svg.replace("</svg>", LINE));
  later(2_000);
  const back = await it.call("edit", { reference: it.reference, restore: undo });
  expect([back.failed, back.text]).toEqual([false, expect.any(String)]);
  const now = it.read(), [, redo] = times(back.text);
  expect(now.page).toEqual(was.page);
  for (const item of was.items) expect(now.items.find((i) => i.id === item.id)).toEqual(item);
  expect([now.items.length, live(it)]).toEqual([3, [it.sketch]]);
  later(2_000);
  const again = await it.call("edit", { reference: it.reference, restore: redo });
  expect([again.failed, again.text]).toEqual([false, expect.any(String)]);
  expect(it.read().items.some((i) => i.id === was.items[0]!.id)).toBe(false);
  expect(it.read().items.length).toBe(2);
  expect(it.read().page[0]).toMatchObject({ x: 400 });
});

test("a drawing with no link to its note is linked before it changes (41.8)", async () => {
  const it = await sketched();
  expect(parentOf(it.record(it.sketch))).toBeUndefined();
  await it.svg();
  it.gate.saves.length = 0;
  expect((await it.call("edit", { reference: it.reference, edits: [{ old: 'cx="330"', new: 'cx="430"' }] })).failed).toBe(false);
  expect([it.gate.saves[0], parentOf(it.record(it.sketch))]).toEqual([["Attachment"], it.reference.slice(5)]);
  it.gate.saves.length = 0;
  expect((await it.call("edit", { reference: it.reference, edits: [{ old: 'cx="430"', new: 'cx="530"' }] })).failed).toBe(false);
  expect(it.gate.saves.filter((s) => s.length === 1 && s[0] === "Attachment")).toEqual([]);
});

/** Each list and map of a drawing's file as stored, by record. */
const stored = (bytes: Uint8Array) => { const db = Database.deserialize(readPaperDatabase(bytes)!); return new Map((db.query("SELECT Id, Data FROM Reference").all() as { Id: Uint8Array; Data: Uint8Array }[]).map((r) => [Buffer.from(r.Id).toString("hex"), Buffer.from(r.Data).subarray(8)])); };
/** Every value of a protobuf path, numbers and messages alike. */
const at = (bytes: Uint8Array, ...path: number[]): (Uint8Array | number)[] => {
  const out: (Uint8Array | number)[] = [], b = Buffer.from(bytes);
  for (let i = 0; i < b.length; ) {
    const int = () => { let n = 0, m = 1; for (;;) { const c = b[i++] ?? 0; n += (c & 127) * m; m *= 128; if (c < 128) return n; } };
    const tag = int(), kind = tag & 7, n = kind === 1 ? 8 : kind === 5 ? 4 : int(), value = kind === 0 ? n : b.subarray(i, i + n);
    if (kind) i += n;
    if (tag >> 3 === path[0]) out.push(...(path.length === 1 ? [value] : typeof value === "number" ? [] : at(value, ...path.slice(1))));
  }
  return out;
};
/** All clocks a vector holds, over its sites. */
const ticks = (vectors: (Uint8Array | number)[]) => vectors.flatMap((v) => at(v as Uint8Array, 2, 2)).reduce<number>((sum, set) => sum + [...(set as Uint8Array)].filter((_, i) => i % 2).reduce((a, n) => a + n, 0), 0);

test("an erase takes a clock of its own, and a change stamps only what it changed (41.9)", async () => {
  const { paper, svg } = await newDrawing('<svg viewBox="0 0 768 300"><rect x="10" y="10" width="50" height="50" fill="#ff0000"/><circle cx="60" cy="60" r="20" fill="#00aa00"/></svg>', "D"), [box, dot] = readPaper(paper.bytes)!.page;
  const next = (await redraw(paper.bytes, "D", svg.replace(`${lineOf(svg, name(box!))}\n`, "").replace("#00aa00", "#0000ff"), REPLICA)).paper.bytes, was = stored(paper.bytes), now = stored(next);
  const listIn = (rows: Map<string, Uint8Array>) => [...rows.values()].flatMap((r) => at(r, 1, 4, 2, 9) as Uint8Array[]).find((l) => at(l, 2, 3).length > 0 && at(l, 1, 4).length > 0 && at(l, 1, 4).length <= 2)!;
  const clocksOf = (rows: Map<string, Uint8Array>) => [ticks(at(listIn(rows), 1, 2)), ticks(at(listIn(rows), 2, 5))];
  expect(clocksOf(now)).toEqual(clocksOf(was).map((n) => n + 1));
  // Entries of the circle's record: the one with the color alone differs.
  const entries = (rows: Map<string, Uint8Array>) => at(rows.get(dot!.id)!, 1, 4, 2).map((e) => Buffer.from(e as Uint8Array).toString("hex"));
  const before = entries(was), after = entries(now);
  expect([before.length, after.filter((e) => !before.includes(e)).length]).toEqual([after.length, 1]);
});
