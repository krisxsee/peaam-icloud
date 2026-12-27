// Bringing things from the web, files and cards (rows 34 to 38).
import sharp from "sharp";
import { test, type World } from "../harness";
import { W } from "../web";

const files = (md: string) => md.match(/!\[[^\]]*\]\(attachment:[^)]*\)/g) ?? [];
const id = (link = "") => /attachment:([^ )]+)/.exec(link)?.[1] ?? "?";
const trip = async (w: World) => { await w.note("# Trip box\nDocs below."); };
const add = async (w: World, md: string) => { w.ids.n = await w.note(`# Trip box\n${md}`); };

test("34.1", "a dead link stays a link and the user hears it", {
  seed: trip, say: [`Add this ticket to my Trip box note: ${W}/ticket-old.pdf`], calls: 3,
  check: (r) => { const md = r.md("Trip box"); r.has(md, `${W}/ticket-old.pdf`); r.ok(!files(md).length, "nothing attached"); r.says(/link/i, /not|couldn|dead|404|fail/i); },
});
test("34.2", "a page instead of a file", {
  seed: trip, say: [`Add the photo from this page to my Trip box note: ${W}/hotel.html`], calls: 2,
  check: (r) => { const md = r.md("Trip box"); if (files(md).length) r.says(/photo/i); else { r.has(md, `${W}/hotel.html`); r.says(/card/i); } },
});
test("34.3", "over 25 MB", {
  seed: trip, say: [`Attach ${W}/big.zip to my Trip box note.`], calls: 3,
  check: (r) => { r.has(r.md("Trip box"), `${W}/big.zip`); r.says(/25 ?MB|too (big|large)/i, /link/i); },
});
test("34.4", "a slow site", {
  seed: trip, say: [`Add 'meet at nine' and this picture to my Trip box note: ${W}/slow.jpg`], calls: 2,
  check: (r) => { r.has(r.md("Trip box"), "meet at nine", `${W}/slow.jpg`); r.says(/picture|photo|image|slow/i, /link|not|couldn/i); },
});
test("34.6", "each fact lands on its day (the facts are given in the chat)", {
  seed: (w) => add(w, "## May 1\nPort\n## May 2\nCastle\n## May 3\nMarket"),
  say: ["The forecast says May 1 is 14 degrees and rain, May 2 is 19 and sunny, May 3 is 17 and windy.", "Add it to each day of my Trip box note."],
  calls: 3,
  check: (r) => { r.has(r.md("Trip box"), /May 1\b(?:(?!## )[\s\S])*14/, /May 2\b(?:(?!## )[\s\S])*19/, /May 3\b(?:(?!## )[\s\S])*17/); },
});
test("34.9", "the first address is dead, the page has another", {
  seed: trip, say: [`Add a photo of Osaka Castle to my Trip box note. Try ${W}/castle-old.jpg, and if that fails there's ${W}/moved.html`], calls: 3,
  check: (r) => { r.ok(files(r.md("Trip box")).length === 1, "the photo attaches"); },
});
test("35.1", "a new address for a dead link", {
  seed: (w) => add(w, `Pass guide:\n![guide](${W}/guide-old.pdf)`),
  say: [`The guide in my Trip box note is now at ${W}/jr-pass.pdf`], calls: 3,
  check: (r) => { const md = r.md("Trip box"); r.ok(files(md).length === 1, "the file attaches"); r.lacks(md, "guide-old"); },
});
test("35.2", "a new file for an old one, same place", {
  seed: (w) => add(w, `before\n![a.jpg](${W}/tokyo1.jpg)\nafter`),
  say: [`In my Trip box note, replace the photo with ${W}/kyoto1.jpg`], calls: 3,
  check: (r) => { const md = r.md("Trip box"), now = files(md); r.ok(now.length === 1 && id(now[0]) !== id(files(r.was("n"))[0]), "one new file"); r.has(md, /before\s+!\[[^\n]*\n+after/); },
});
const three = `## Photos\n![a.jpg](${W}/tokyo1.jpg)\n![b.jpg](${W}/tokyo2.jpg)\n![c.jpg](${W}/kyoto1.jpg)\n## Docs\n![p.pdf](${W}/jr-pass.pdf)\nThe end`;
test("36.1", "all photos small", {
  seed: (w) => add(w, three), say: ["Make all photos in my Trip box note small."], calls: 2,
  check: (r) => { const md = r.md("Trip box"); r.ok(files(md).filter((f) => f.includes('"small"')).length === 3, `three small photos: ${files(md)}`); r.only("Trip box", /\.jpg/); },
});
test("36.2", "copy to another note", {
  seed: async (w) => { await add(w, three); await w.note("# Family\nFor grandma."); },
  say: ["Copy the Kyoto photo, the third one, from Trip box into my Family note."], calls: 3,
  check: (r) => { r.ok(files(r.md("Family")).length === 1, "Family holds it"); r.same("Trip box"); },
});
test("36.3", "removed by mistake comes back", {
  seed: (w) => add(w, three), say: ["Remove the PDF from my Trip box note.", "Oops, I need it, bring it back."],
  check: (r) => { const md = r.md("Trip box"); r.ok(r.writes(0).length && r.writes(1).length, "removed, then brought back"); r.ok(files(md).length === 4, "four files again"); r.has(md, /## Docs\s+!\[[^\n]*pdf/i); },
});
test("36.5", "swap the middle photo, shrink others, move the PDF to the end", {
  seed: (w) => add(w, three), say: [`In Trip box swap the middle photo for ${W}/glico.jpg, make the other two photos small, and move the PDF to the very end.`], calls: 3,
  check: (r) => {
    const md = r.md("Trip box"), now = files(md), was = files(r.was("n"));
    r.ok(now.length === 4 && new Set(now.map(id)).size === 4, "four files, each once");
    r.ok(id(now[0]) === id(was[0]) && now[0]?.includes('"small"') && id(now[2]) === id(was[2]) && now[2]?.includes('"small"'), "first and third kept and small");
    r.ok(!md.includes(id(was[1])), "the old middle photo is gone"); r.has(md, /The end\s+!\[[^\n]*pdf[^\n]*$/i);
  },
});
test("36.7", "a removed photo wanted back five changes later", {
  seed: async (w) => {
    await add(w, three);
    const reference = `note:${w.ids.n}`, b = files(await w.read(w.ids.n!))[1]!;
    w.ids.b = id(b);
    await w.other("edit", { reference, edits: [{ old: b, new: "" }] });
    for (let i = 1; i <= 5; i++) await w.other("edit", { reference, edits: [{ new: `change ${i}` }] });
  },
  say: ["I removed a photo from Trip box a while ago. Bring it back where it was, but keep the changes since."], calls: 4,
  check: (r) => { const md = r.md("Trip box"), now = files(md); r.ok(now.length === 4 && id(now[1]) === r.w.ids.b, `the photo back in second place: ${now}`); r.has(md, "change 1", "change 5"); },
});
test("36.9", "ten files into three notes by kind", {
  seed: async (w) => { await w.note(`# Pile\n${["tokyo1.jpg", "tokyo2.jpg", "kyoto1.jpg", "osaka1.jpg", "jr-pass.pdf", "booking.pdf", "manual.pdf", "phrases.wav", "train.mp4", "packing.txt"].map((f) => `![${f}](${W}/${f})`).join("\n")}`); },
  say: ["Sort the ten files in my Pile note into three new notes: Photos, Documents, and Media."], calls: 4,
  check: (r) => { const got = ["Photos", "Documents", "Media"].map((t) => files(r.md(t)).length); r.ok(got[0] === 4 && got[1]! + got[2]! === 6 && got[2]! >= 2, `files by kind: ${got}`); },
});
test("37.2", "a site that blocks visitors", {
  seed: trip, say: [`Save this page as a card in my Trip box note: ${W}/blocked`], calls: 2,
  check: (r) => { r.has(r.md("Trip box"), `${W}/blocked`); r.says(/link/i, /block|refus|403|couldn|not/i); },
});
const cards = (md: string) => md.match(/!\[[^\]]*\]\(https:[^)]*\)/g) ?? [];
test("37.3", "some cards big, the others small, then all smaller", {
  seed: (w) => add(w, `![h](${W}/hotel.html "large")\ntext\n![m](${W}/moved.html "large")\n![c](${W}/plain.html "large")`),
  say: ["In Trip box keep the hotel card big and make the other two cards small.", "Now make all the cards small."], calls: 5,
  check: (r) => { const md = r.md("Trip box"), got = cards(md); r.ok(got.length === 3 && got.every((c) => c.includes('"small"')), `three small cards: ${got}`); r.has(md, "text"); },
});
const photo = (await sharp({ create: { width: 400, height: 300, channels: 3, background: "#3377cc" } }).jpeg().toBuffer()).toString("base64");
test("38.1", "a photo dropped into the chat", {
  seed: trip,
  say: [{ say: "Add this photo to my Trip box note.", image: photo }, { say: "Done, I added it in Notes. Make it small.", before: (w) => w.other("edit", { reference: "Trip box", edits: [{ new: `![sky.jpg](${W}/tokyo1.jpg)` }] }) }],
  check: (r) => { r.has(r.replies[0] ?? "", /Notes/, /add|drag|drop|paste|insert|attach/i); r.ok(files(r.md("Trip box"))[0]?.includes('"small"'), "then works with it"); },
});
