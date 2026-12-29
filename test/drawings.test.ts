// Drawings and long notes, written and read back by Peaam's own code, over a store in memory for Apple's records. Whether Apple takes them is for test/apple.ts. Run: bun test
import { randomUUID } from "node:crypto";
import { expect, test } from "bun:test";
import { buildPaperAsset, readPaper } from "../src/apple/codec/paperBundle";
import { drawingSvg, newDrawing, redraw } from "../src/core/drawing";
import { drain } from "../src/later";
import { handleMcp } from "../src/mcp";
import { rule } from "./random";
import { OTHER, unpack, fresh, useApple } from "./icloud";

useApple();

test("a drawing reads back as drawn, and a changed shape leaves the others' strokes alone (40.1)", async () => {
  const shapes = ['<path id="rail" d="M60 220 L700 220" fill="none" stroke="#222222"/>', '<circle id="sun" cx="600" cy="90" r="40" fill="none" stroke="#222222"/>', '<text id="label" x="60" y="60" font-size="32">Київ 京都</text>'];
  const { call, make, text, records, file } = fresh(), reference = await make(`# Map\n<svg guide="kohaku" viewBox="0 0 768 300" ink="pen">\n${shapes.join("\n")}\n</svg>`);
  const paper = () => readPaper(file(records("com.apple.paper").findLast((r) => !r.fields.Deleted?.value)!.fields.PaperDatabase.value))!, svg = () => text(reference, { svg: true });
  for (const s of shapes) expect(await svg()).toContain(s);
  const was = paper(), edit = async (old: string, to: string) => expect((await call("edit", { reference, edits: [{ old, new: to }] })).failed).toBe(false);
  await edit('cx="600"', 'cx="500"');
  const moved = shapes.map((s) => s.replace('cx="600"', 'cx="500"'));
  for (const s of moved) expect(await svg()).toContain(s);
  const now = paper(), kept = now.items.filter((i) => was.items.some((w) => JSON.stringify(w) === JSON.stringify(i)));
  expect([was.items.length, now.items.length, kept.length, now.texts]).toEqual([2, 2, 1, was.texts]);
  await edit(`${moved[1]}\n${moved[2]}\n`, "");
  const left = await svg();
  expect([left.includes(moved[0]!), /id="(sun|label)"/.test(left), paper().items, paper().texts]).toEqual([true, false, kept, []]);
}, 30_000);

test("a photo or shape placed on a device stays through an edit, goes when left out, and is never moved (41.2)", async () => {
  const box = { text: "", anchor: "start" as const, x: 100, y: 120, width: 160, height: 90, font: "Helvetica", family: "Helvetica", size: 18, color: [0, 0, 0, 1] as [number, number, number, number] };
  const drawing = (id: string) => buildPaperAsset({ id, width: 768, height: 300, strokes: [{ points: [[10, 10], [60, 60], [90, 20]], ink: "pen", color: [0, 0, 0, 1], width: 4 }], texts: [box] }).bytes;
  const start = async () => {
    const app = fresh(), id = app.device("Sketch\n\uFFFC"), reference = `note:${id}`, sketch = randomUUID().toUpperCase();
    app.embed(id, unpack(app.raw(id)), [{ uti: "com.apple.paper", type: "Attachment", id: sketch, fields: { PaperDatabase: app.keep(drawing(sketch)) } }]);
    const svg = () => app.text(reference, { svg: true }), was = await svg(), image = /<image [^>]*>/.exec(was)?.[0] ?? "";
    expect(image).toContain('x="100" y="120" width="160" height="90"');
    return { ...app, reference, svg, was, image };
  };
  const mine = '<circle id="mine" cx="300" cy="200" r="40" fill="none" stroke="#ff0066"/>';
  const added = await start();
  expect((await added.call("edit", { reference: added.reference, edits: [{ old: "</svg>", new: `${mine}</svg>` }] })).failed).toBe(false);
  const kept = await added.svg();
  expect([kept.includes(added.image), kept.includes(mine)]).toEqual([true, true]);
  const removed = await start();
  expect((await removed.call("edit", { reference: removed.reference, edits: [{ old: removed.image, new: "" }] })).failed).toBe(false);
  expect(await removed.svg()).not.toContain("<image id");
  const moved = await start(), before = moved.written(), refused = await moved.call("edit", { reference: moved.reference, edits: [{ old: 'x="100"', new: 'x="5"' }] });
  expect([refused.failed || /mov|stay/i.test(refused.text), moved.written(), await moved.svg()]).toEqual([true, before, moved.was]);
});

rule("a random drawing reads back as drawn, a change redraws that shape alone, and the user's own strokes stay (40.1, 41.1)", 60, (r, size) => {
  // Each shape has a cell of its own and labels stand under them all, so nothing covers or crosses another.
  const color = () => r.pick(["#222222", "#e4007c", "#1f7a4d", "#3355ff"]), pen = () => `fill="none" stroke="${color()}" ink="${r.pick(["pencil", "pen", "fountain", "marker", "monoline", "crayon", "watercolor"])}" stroke-width="${2 + r.n(9)}"`;
  const defs = '<defs><linearGradient id="g"><stop offset="0" stop-color="#e4007c"/><stop offset="1" stop-color="#3355ff"/></linearGradient><pattern id="p" width="12" height="12" patternUnits="userSpaceOnUse"><path d="M0 0L12 12" stroke="#222222"/></pattern><clipPath id="c"><rect x="0" y="0" width="768" height="768"/></clipPath><mask id="m"><rect x="0" y="0" width="768" height="768" fill="white"/></mask><marker id="a" markerWidth="8" markerHeight="8" refX="4" refY="4"><circle cx="4" cy="4" r="3"/></marker><circle id="stamp" r="20" fill="none" stroke="#1f7a4d"/></defs>';
  const shape = (id: string, cell: number) => {
    const x = () => 40 + (cell % 4) * 180 + r.n(70), y = () => 40 + Math.floor(cell / 4) * 180 + r.n(70), box = () => `x="${x()}" y="${y()}" width="${20 + r.n(60)}" height="${20 + r.n(60)}"`, round = () => `cx="${x() + 30}" cy="${y() + 30}" r="${10 + r.n(40)}"`;
    return r.pick([
      () => `<path id="${id}" d="M${x()} ${y()} L${x()} ${y()} L${x()} ${y()}" ${pen()}/>`, () => `<path id="${id}" d="M${x()} ${y()} C${x()} ${y()} ${x()} ${y()} ${x()} ${y()}" ${pen()}/>`,
      () => `<circle id="${id}" ${round()} ${pen()}/>`, () => `<rect id="${id}" ${box()} ${pen()}/>`,
      () => `<line id="${id}" x1="${x()}" y1="${y()}" x2="${x() + 3}" y2="${y() + 3}" ${pen()}/>`, () => `<rect id="${id}" ${box()} fill="${color()}"/>`,
      () => { const a = x(), b = y(); return `<polygon id="${id}" points="${a},${b} ${a + 90},${b + 10} ${a + 30},${b + 60}" fill="${color()}"/>`; }, () => `<rect id="${id}" ${box()} fill="url(#g)"/>`,
      () => `<rect id="${id}" ${box()} fill="url(#p)"/>`, () => `<circle id="${id}" ${round()} clip-path="url(#c)" ${pen()}/>`,
      () => `<rect id="${id}" ${box()} mask="url(#m)" ${pen()}/>`, () => `<path id="${id}" d="M${x()} ${y()} L${x()} ${y()}" marker-end="url(#a)" ${pen()}/>`, () => `<use id="${id}" href="#stamp" x="${x() + 20}" y="${y() + 20}"/>`,
    ])();
  };
  const label = (id: string) => `<text id="${id}" x="${40 + r.n(500)}" y="${720 + r.n(30)}" font-size="${14 + r.n(12)}" fill="${color()}">${r.pick(["Київ", "京都", "Hall 2"])}</text>`;
  const svg = (list: string[], id = "") => `<svg${id && ` id="${id}"`} viewBox="0 0 768 768">\n${defs}\n${list.join("\n")}\n</svg>`, records = (made: ReturnType<typeof newDrawing>) => new Map(made.kept.parts.map((p) => [p.id, p.records]));
  const shapes = [...r.times(size + 1, (i) => shape(`s${i}`, i)), label("t0")], first = newDrawing(svg(shapes), "D");
  // Plain shapes and text read as written; what stands on a definition keeps its id.
  const reads = (out: string, list: string[]) => { for (const s of list) expect(out).toContain(/^<use|url\(/.test(s) ? `id="${/id="(\w+)"/.exec(s)![1]}"` : s); };
  reads(first.svg, shapes);
  const turn = r.n(shapes.length), name = turn === shapes.length - 1 ? "t0" : `s${turn}`, changed = shapes.with(turn, name === "t0" ? label(name) : shape(name, turn)), next = redraw(first.paper.bytes, "D", svg(changed, "D"), first.kept, OTHER);
  reads(next.svg, changed);
  const [was, is] = [records(first), records(next)];
  for (const id of was.keys()) if (id !== name) expect([id, is.get(id)]).toEqual([id, was.get(id)]);
  // A sketch the service knows nothing about: a shape drawn over its strokes leaves each one as it was.
  const at = () => 40 + r.n(560), paper = buildPaperAsset({ id: "D", width: 768, height: 768, strokes: r.times(size, () => ({ points: r.times(3, () => [at(), at()] as [number, number]), ink: r.pick(["pen", "pencil", "marker"] as const), color: [0, 0, 0, 1] as [number, number, number, number], width: 2 + r.n(6) })), texts: [] }).bytes;
  const strokes = (bytes: Uint8Array) => new Map(readPaper(bytes)!.items.map((i) => [i.id, i] as const));
  const sketch = drawingSvg("D", readPaper(paper)!, null).svg, over = redraw(paper, "D", sketch.replace("</svg>", '<circle id="mine" cx="300" cy="300" r="200" fill="#ffcc00"/></svg>'), null, OTHER), after = strokes(over.paper.bytes);
  for (const [id, s] of strokes(paper)) expect(after.get(id)).toEqual(s);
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
  expect(readPaper(file(paper.fields.PaperDatabase.value))!.items.length).toBe(900);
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
  expect([has(code), own.includes("<circle")]).toEqual([true, true]);
  expect((await call("edit", { reference, edits: [{ old: own, new: own.replace('r="30"', 'r="40"') }] })).failed).toBe(false);
  expect(await text(reference, { svg: true })).toContain('r="40"');
}, 30_000);

test("small text is drawn at 14 points (39.16)", () => {
  const sizes = (svg: string) => readPaper(newDrawing(svg, "D").paper.bytes)!.texts.map((t) => Math.round(t.size));
  expect(sizes('<svg viewBox="0 0 768 100"><text x="20" y="40" font-size="9">tiny</text><text x="20" y="80" font-size="20">big</text></svg>')).toEqual([14, 20]);
  // A wide drawing shrinks to the page, and its text with it, never below 14.
  expect(sizes('<svg viewBox="0 0 1536 200"><text x="40" y="80" font-size="20">half</text><rect x="10" y="10" width="1500" height="180"/></svg>')).toEqual([14]);
});
