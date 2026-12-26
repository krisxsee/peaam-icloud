// Every expected result comes from docs/requirements.md and docs/specs/mcp.md, never from what the code does.
// The regression run of docs/test/regression.md: every main use case through the connector on real Apple Notes, on one long note as rich as a month in Japan.
// A number after the command builds the same note again. The notes stay in their folder until the next run.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { version } from "../package.json";
import { loadIndex } from "../src/core/index";
import { allowedFolders, folderTree, grantsFromSelection } from "../src/core/scope";
import { sign } from "../src/crypto";
import { bearerAccountId } from "../src/oauth";
import { grants } from "../src/store";

const seed = Number(process.argv[2]) || Math.floor(Math.random() * 1e6), stamp = new Date().toISOString().slice(5, 19).replace(/\D/g, "");
const HOME = "Projects/Peaam test", FOLDER = `${HOME}/Run ${stamp}`;
const TRIP = `Core trip ${stamp}`, BAGS = `Core bags ${stamp}`;

const connected = async (port: number) => {
  const to = new Client({ name: "core", version });
  await to.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${sign("dev-mcp")}` } } }));
  return to;
};
const port = Number(process.env.PORT ?? 3000), client = await connected(port);
// A second service, idle during the run: to it, every change of the run was made elsewhere, as on a device.
const idle = Bun.spawn(["bun", "src/server.ts"], { env: { ...process.env, PORT: String(port + 10) }, stdout: "ignore", stderr: "ignore" });
process.on("exit", () => idle.kill());
while (!(await fetch(`http://localhost:${port + 10}/healthz`).catch(() => null))?.ok) await Bun.sleep(100);
const elsewhere = await connected(port + 10);

const account = bearerAccountId(new Request("http://localhost", { headers: { Authorization: `Bearer ${sign("dev-mcp")}` } }))!;

type Reply = { text: string; pictures: number; error: boolean };
let calls = 0;
// What follows the answer: the newest edits elsewhere and the reminder to read again.
const ENDING = /(\n+---\n+Newest edits in other notes:\n(- .*\n)+)?\n?In your next turn, before you write [^\n]*$/;
async function call(name: string, args: Record<string, unknown>, to = client): Promise<Reply> {
  calls++;
  const { content, isError } = await to.callTool({ name, arguments: args }) as { content: { type: string; text?: string }[]; isError?: boolean };
  return { text: content.map((c) => c.text ?? "").join("\n").replace(ENDING, ""), pictures: content.filter((c) => c.type === "image").length, error: !!isError };
}
// The note alone, from its title line.
const noteIn = (reply: string) => reply.slice(Math.max(0, reply.search(/^# /m)));
const idIn = (reply: Reply) => `note:${/\(note:([0-9A-F-]{36})\)/.exec(reply.text)?.[1]}`;
/** A note whole, its parts joined. */
async function read(reference: string) {
  let note = "", cursor: string | undefined;
  do {
    const { text } = await call("read", { reference, attachments: false, ...(cursor && { cursor }) });
    const part = cursor ? text.slice(text.indexOf("\n\n", text.indexOf(`from character ${cursor}`)) + 2) : noteIn(text), more = /\n\nMore: read note:\S+ with [^\n]*cursor "(\d+)"\.$/.exec(part);
    note += (cursor ? "\n" : "") + (more ? part.slice(0, more.index) : part);
    cursor = more?.[1];
  } while (cursor);
  return note.trimEnd();
}
/** Several notes whole, by id, in as few calls as they fit. */
async function readAll(references: string[]) {
  const notes = new Map<string, string>();
  while (notes.size < references.length) {
    const { text } = await call("read", { references: references.filter((r) => !notes.has(r)), attachments: false }), had = notes.size;
    for (const block of text.split(/\n+---\n+(?=title: |This reply is full)/)) { const id = /^reference: (note:\S+)/m.exec(block)?.[1]; if (id) notes.set(id, noteIn(block).trimEnd()); }
    if (notes.size === had) throw new Error(`Notes don't read: ${text.slice(0, 300)}`);
  }
  return references.map((r) => notes.get(r)!);
}
const drawings = async (reference: string) => { const { text } = await call("read", { reference, svg: true }); return text.slice(Math.max(0, text.indexOf("<svg"))).trimEnd(); };
/** Opens every file of a note: its pictures, drawings and documents. */
async function opens(reference: string, note: string) {
  const files = await call("read", { reference, attachments: [...note.matchAll(/\(attachment:([0-9A-F-]{36})/g)].map((m) => m[1]!) });
  has(files, "Peer-to-Peer Electronic Cash");
  expect(files.pictures === PHOTOS + SVGS.length, `${files.pictures} pictures and drawings opened, ${PHOTOS + SVGS.length} expected`);
}
const undoTime = (reply: Reply) => /to undo: (\S+)\. /.exec(reply.text)?.[1];
// Ids differ each run. The docs leave open a new document's preview size and the ending of a page photo's name. A device names a card after its page.
const masked = (note: string) => note.replace(/(attachment:|note:|id=")[0-9A-F-]{36}/g, "$1*").replace(/(!\[Paper\.pdf\]\(attachment:\*) "\w+"\)/, "$1)").replace(/!\[Cover\.\w+\]/, "![Cover]");

// Unticks one folder, as the user does in Settings, for the time of a check.
async function unshared(parent: string, name: string, check: () => Promise<void>) {
  const index = loadIndex(account), before = grants.list(account), ticked = allowedFolders(account, index);
  const id = [...index.folders.values()].find((f) => f.title === name && index.folders.get(f.parentId ?? "")?.title === parent)?.id;
  if (!id) throw new Error(`No folder ${parent}/${name} to untick`);
  ticked.delete(id);
  grants.replace(account, grantsFromSelection(account, index, folderTree(index), ticked));
  try { await check(); } finally { grants.replace(account, before); }
}

const failures: string[] = [];
let step = "", began = 0;
const start = (name: string) => { step = name; began = performance.now(); };
const done = () => console.log(`${failures.some((f) => f.startsWith(step)) ? "FAIL" : "pass"}  ${step}  ${((performance.now() - began) / 1000).toFixed(1)} s`);
const expect = (ok: boolean, what: string) => { if (!ok) failures.push(`${step}: ${what}`); };
/** Two notes line by line, with every line that is missing or extra. */
function same(got: string, want: string, what: string) {
  // A device renames a card after its page.
  [got, want] = [got, want].map((note) => note.replace("![Privacy Policy]", "![Privacy]")) as [string, string];
  if (got === want) return;
  const without = (lines: string[], others: string[]) => { const left = [...others]; return lines.filter((l) => { const i = left.indexOf(l); if (i >= 0) left.splice(i, 1); return i < 0; }); };
  const a = got.split("\n"), b = want.split("\n"), missing = without(b, a), extra = without(a, b);
  failures.push(`${step}: ${what}${missing.length + extra.length ? "" : ", the lines are in another order"}${missing.map((l) => `\n    want ${JSON.stringify(l)}`).join("")}${extra.map((l) => `\n    got  ${JSON.stringify(l)}`).join("")}`);
}
const has = (reply: Reply, ...words: string[]) => { for (const w of words) expect(reply.text.includes(w), `the reply lacks "${w}": ${reply.text.slice(0, 300)}`); };

// The same number gives the same words, sizes and order.
let state = seed;
const random = () => { state = (state + 0x6d2b79f5) | 0; let t = Math.imul(state ^ (state >>> 15), 1 | state); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
const from = (least: number, most: number) => least + Math.floor(random() * (most - least + 1));
const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
const times = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const shuffled = <T>(list: T[]) => list.map((x) => [random(), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

const WORDS = "temple garden river market museum early quiet lantern bridge ferry noodles station umbrella stamps bakery view cedar harbor tickets вулиця храм ранок сніданок квиток море тихо 温泉 神社 朝ごはん 駅 桜 お茶 marché jardin café plage Straße Brücke früh señal playa mañana 👨‍👩‍👧 🍜 🚄 ⛩️".split(" ");
const STYLES = [(w: string) => `**${w}**`, (w: string) => `*${w}*`, (w: string) => `~~${w}~~`, (w: string) => `<u>${w}</u>`, (w: string) => `==${w}==`, (w: string) => `\`${w}\``, ...["purple", "pink", "mint", "blue"].map((c) => (w: string) => `<mark color="${c}">${w}</mark>`)];
const words = (n: number) => times(n, () => pick(WORDS)).join(" ");
const styled = (n: number) => times(n, () => (random() < 0.15 ? pick(STYLES)(pick(WORDS)) : pick(WORDS))).join(" ");
const day = (n: number) => [`## Day ${n}`, `Day ${n} opens with ${styled(6)}.`, ...shuffled([
  ...times(from(3, 6), (i) => `Walk ${n}.${i} ${styled(from(8, 45))}.`),
  `### Food ${n}\n${times(from(3, 6), (i) => `- Dish ${n}.${i} ${styled(3)}\n  - ${words(4)}\n    - ${words(2)}`).join("\n")}`,
  times(from(3, 7), (i) => `- [${random() < 0.5 ? "x" : " "}] Task ${n}.${i} ${styled(4)}`).join("\n"),
  times(from(2, 5), (i) => `${i + 1}. Step ${n}.${i} ${styled(5)}`).join("\n"),
  times(from(2, 4), (i) => `+ Tip ${n}.${i} ${words(5)}`).join("\n"),
  `> Quote ${n} ${styled(9)}.`,
  `| Hour ${n} | Where | Yen |\n| - | - | - |\n${times(from(3, 9), (i) => `| ${i + 8}:00 | ${styled(3)} | ${from(1, 90)}00 |`).join("\n")}`,
  `\`\`\`ts\nconst day${n} = "${words(3)}"; # not a title\n\`\`\``,
  `[Map ${n}](https://peaam.com/?day=${n}) and #coreday${n}`,
])].join("\n");

const svg = (id: string, word: string) => `<svg viewBox="0 0 768 300" ink="pen">
<path id="rail${id}" d="M60 220 L700 220" fill="none" stroke="#222222"/>
<circle id="sun${id}" cx="600" cy="90" r="40" fill="none" stroke="#222222"/>
<text id="label${id}" x="60" y="60" font-size="32">${word}</text>
</svg>`;
const SVGS = [svg("A", "Tokyo"), svg("B", "Kyoto"), svg("C", "Osaka")], PHOTOS = 2;
const CARD = '![Privacy](https://peaam.com/privacy.html "small")';
// What the checks change stands in sections of its own; the days around it must stay as they are.
const SECTIONS = [`## Plan
### Tokyo
Plain, **bold**, *italic*, ~~struck~~, <u>underlined</u>, ==orange==, <mark color="blue">blue</mark> and \`code\`.
> Soak before dinner.
  Towels are at the desk.
    Ask for **two**.
- Senso-ji
  - Nakamise street
- Zefirka cafe 👩‍💻
+ Dashed item
1. Unpack
2. Rest
- [x] Passports
- [ ] Power bank

---

| Day | Plan | ¥ | Mood |
| - | - | - | - |
| 1 | Arrive, **rest** | 62,000 | calm |
| 2 | Asakusa | 58,000 | ==busy== |
| 3 | Shibuya | 60,000 | loud |

\`\`\`ts
const days = 28; # not a title
\`\`\``, `## Budget
hotels = 7 × 38,000 = 266,000
euro = 266,000 / 180 = 1,477.78`, `## Files
![Cover](https://peaam.com/ "photo small")
![Notes.png](https://peaam.com/assets/notes.png "small")
![Paper.pdf](https://bitcoin.org/bitcoin.pdf)
![Phrases.ogg](https://upload.wikimedia.org/wikipedia/commons/c/c8/Example.ogg)
[Terms](https://peaam.com/terms.html)
[Tōdai-ji](https://en.wikipedia.org/wiki/T%C5%8Ddai-ji)
![Gone.jpg](https://peaam.com/this-file-is-not-there.jpg)`, `## Sketches
${SVGS[1]}
Between two drawings.
${SVGS[2]}`, `## Rows
| Dish | Price |
| - | - |
| Ramen | 900 |
| Udon | 700 |`, `## Past a table
Book early.
| Train | Time |
| - | -: |
| Nozomi | 2 h |`, `## Side by side
Wake at 6.
Walk to the river.
| Stop | Yen |
| - | - |
| Ueno | 210 |`, `## Same line moved
- Alps
- Bridge
- Castle
- Dunes`, `## Same line
Dinner at 19:00.`, `## Link
[Tickets](https://peaam.com/feedback.html) for two.`, `## Numbers
1. Land
2. Sleep
3. Eat`, `## Two cards
Day one
${CARD}
Day two
${CARD}`];
const NOTE = `# ${TRIP}
Route: Tokyo, then Kanazawa. Pack from [[${BAGS}]]. #coretrip
Ask [[No such note ${stamp}]].
${SVGS[0]}
${shuffled([...SECTIONS, ...times(28, (i) => day(i + 1))]).join("\n")}`;
// What the note reads as: files by name and id, everything else as sent.
const READ = SVGS.reduce((note, one) => note.replace(one, "![Drawing](attachment:*)"), NOTE).replace(`[[No such note ${stamp}]]`, `No such note ${stamp}`).replace(`[[${BAGS}]]`, `[[${BAGS}|note:*]]`).replace("| - | -: |", "| - | - |")
  .replace('(https://peaam.com/ "photo small")', '(attachment:* "small")').replace("(https://peaam.com/assets/notes.png", "(attachment:*").replace("(https://bitcoin.org/bitcoin.pdf)", "(attachment:*)")
  .replace("(https://upload.wikimedia.org/wikipedia/commons/c/c8/Example.ogg)", "(attachment:*)").replace("![Gone.jpg]", "[Gone.jpg]");
const sections = (note: string) => note.split(/\n(?=## )/);
/** What stands under one heading. */
const under = (note: string, heading: string) => sections(note).find((s) => s.startsWith(`## ${heading}\n`))?.slice(heading.length + 4) ?? "nothing";
const without = (note: string, ...headings: string[]) => sections(note).filter((s) => !headings.some((h) => s.startsWith(`## ${h}\n`))).join("\n");
const untitled = (note: string) => note.replace(/!\[[^\]]*\]\(https:\/\/peaam\.com\/terms/, "![](https://peaam.com/terms");
const swap = (note: string, changes: [string, string][]) => changes.reduce((all, [old, fresh]) => all.replace(old, () => fresh), note);
const create = { folder: FOLDER, notes: [NOTE, `# ${BAGS}\nFor [[${TRIP}]].\n- [ ] Rain jackets`] };

const started = performance.now();
console.log(`Note ${seed}: ${NOTE.split("\n").length} lines, ${NOTE.length} characters`);
try {
  start("create a note with everything, while the last run's notes go");
  // By the folder tree, so an empty one goes too.
  const [listed] = await Promise.all([call("search", {}), call("search", {}, elsewhere)]);
  const runs = [...listed.text.matchAll(/- Run \d+ \((folder:[0-9A-F-]{36})/g)].map((m) => m[1]!);
  const [made, cleared] = await Promise.all([call("create", create), runs.length ? call("delete", { references: runs }) : undefined]);
  expect(!cleared?.error, `the last run stayed: ${cleared?.text.slice(0, 300)}`);
  has(made, "this-file-is-not-there.jpg");
  expect(/align/i.test(made.text), `the reply doesn't name the lost column alignment: ${made.text.slice(0, 300)}`);
  expect(made.pictures === SVGS.length, `${made.pictures} drawing pictures, ${SVGS.length} expected`);
  const [trip, bags] = [...made.text.matchAll(/\(note:([0-9A-F-]{36})\)/g)].map((m) => `note:${m[1]}`);
  if (!trip || !bags) throw new Error(`No notes to go on with: ${made.text}`);
  done();

  start("send the same create again");
  const again = await call("create", create);
  expect(again.text.includes(trip) && again.text.includes(bags) && new Set(again.text.match(/note:[0-9A-F-]{36}/g)).size === 2, `made again: ${again.text.slice(0, 300)}`);
  done();

  start("read it back whole");
  const [before, sketches, bagsBefore] = await Promise.all([read(trip), drawings(trip), read(bags)]);
  same(masked(before), READ, "the note differs from the one sent");
  expect(SVGS.every((one) => one.split("\n").slice(1, -1).every((l) => sketches.includes(l))), `a drawing lost a shape: ${sketches}`);
  same(masked(bagsBefore), `# ${BAGS}\nFor [[${TRIP}|note:*]].\n- [ ] Rain jackets`, "the second note differs");
  expect(before.includes(`|${bags}]]`) && bagsBefore.includes(`|${trip}]]`), "the notes link elsewhere");
  done();

  start("open its files, all and one by its id");
  await opens(trip, before);
  has(await call("read", { reference: trip, attachments: /!\[Paper\.pdf\]\((attachment:[^)\s]+)/.exec(before)?.[1] }), "Peer-to-Peer Electronic Cash");
  done();

  start("edit every kind of content in one call");
  const photo = /!\[Cover[^\n]*"small"\)/.exec(before)?.[0] ?? "no photo";
  const changes: [string, string][] = [
    ["Tokyo, then Kanazawa", "Tokyo, then Hiroshima"],
    ["**bold**, *italic*", "bold, *italic*"],
    ['<mark color="blue">blue</mark>', '<mark color="pink">blue</mark>'],
    ["- [ ] Power bank", "- [x] Power bank\n- [ ] Sunscreen"],
    ["| 2 | Asakusa | 58,000 | ==busy== |", "| 2 | Asakusa, Skytree | 61,000 | ==busy== |\n| 2b | Ueno | 0 | slow |"],
    ["| 3 | Shibuya | 60,000 | loud |\n", ""],
    ["```ts\nconst days = 28;", "```js\nconst days = 14;"],
    ["hotels = 7 × 38,000 = 266,000", "hotels = 7 × 40,000 = 280,000"],
    [photo, photo.replace('"small"', '"large"')],
    ["[Terms](https://peaam.com/terms.html)", '![Terms](https://peaam.com/terms.html "small")'],
    ["Day 20 opens", "Day 20 now opens"],
  ];
  const edit = { reference: trip, edits: [...changes.map(([old, fresh]) => ({ old, new: fresh })), { old: '<circle id="sunA" cx="600"', new: '<circle id="sunA" cx="500"' }] };
  const edited = await call("edit", edit);
  expect(!edited.error, edited.text.slice(0, 400));
  const [after, redrawn] = await Promise.all([read(trip), drawings(trip)]);
  // The card takes the page's own title.
  same(untitled(masked(after)), untitled(masked(swap(before, changes))), "more or less than asked changed");
  same(masked(redrawn), masked(sketches.replace('id="sunA" cx="600"', 'id="sunA" cx="500"')), "a drawing changed elsewhere");
  done();

  start("send the same edit again");
  const twice = await call("edit", edit);
  expect(/already/i.test(twice.text), `it doesn't say the change is in: ${twice.text.slice(0, 200)}`);
  same(await read(trip), after, "the note changed");
  done();

  start("undo, exactly");
  const first = undoTime(edited), undone = await call("edit", { reference: trip, restore: first });
  has(undone, "Tokyo, then Hiroshima", "Tokyo, then Kanazawa");
  const [restored, resketched] = await Promise.all([read(trip), drawings(trip)]);
  same(restored, before, "undo left a difference");
  same(resketched, sketches, "undo left a drawing different");
  done();

  // The first write goes out alone, and the two behind it as one.
  start("three chats edit at the same moment");
  const three: [string, string][] = [["+ Dashed item", "+ Dashed item, first chat"], ["2. Rest", "2. Rest, second chat"], ["- [ ] Power bank", "- [x] Power bank"]];
  const answers = await Promise.all(three.map(([old, fresh]) => call("edit", { reference: trip, edits: [{ old, new: fresh }] })));
  expect(answers.every((r) => !r.error), answers.map((r) => r.text.slice(0, 200)).join(" | "));
  const joined = await read(trip);
  same(joined, swap(before, three), "a change was lost");
  done();

  // The second chat writes from what it read before the first chat's change. The first change stands, as a user's would.
  start("two chats change the same places");
  const chat = async (...edits: [string, string][]) => { const r = await call("edit", { reference: trip, edits: edits.map(([old, fresh]) => ({ old, new: fresh })) }); expect(!r.error, r.text.slice(0, 300)); return r; };
  await chat(["| Udon | 700 |", "| Udon | 750 |\n| Soba | 800 |"], ["| Nozomi | 2 h |", "| Nozomi | 2 h 15 |"], ["- Alps\n- Bridge\n- Castle\n- Dunes", "- Bridge\n- Alps\n- Castle\n- Dunes at dawn"], ["19:00", "20:00"], ["[Tickets]", "[Passes]"], ["Walk to the river.", "Walk to the river and the shrine."]);
  const late = await chat(["| Udon | 700 |", "| Udon | 700 |\n| Tempura | 1,200 |"], ["Book early.\n| Train | Time |\n| - | - |\n| Nozomi | 2 h |", "| Train | Time |\n| - | - |\n| Nozomi | 2 h |\nBook early."], ["- Alps\n- Bridge\n- Castle\n- Dunes", "- Dunes\n- Bridge\n- Castle\n- Alps"], ["Dinner at 19:00.", "Dinner at 18:00."],
    ["Wake at 6.\nWalk to the river.\n| Stop | Yen |\n| - | - |\n| Ueno | 210 |", "Wake at 7.\nPack snacks.\nWalk to the river.\n| Stop | Yen |\n| - | - |\n| Ueno | 210 |\n| Ginza | 180 |"]);
  const link = await chat(["[Tickets](https://peaam.com/feedback.html) for two.", "[Tickets](https://peaam.com/feedback.html) for four."]);
  const both = await read(trip);
  const sorted = (part: string) => part.split("\n").sort().join("\n");
  same(sorted(under(both, "Rows")), sorted("| Dish | Price |\n| - | - |\n| Ramen | 900 |\n| Udon | 750 |\n| Soba | 800 |\n| Tempura | 1,200 |"), "a table row was lost");
  same(under(both, "Past a table"), "| Train | Time |\n| - | - |\n| Nozomi | 2 h 15 |\nBook early.", "a line moved past a changed table");
  same(sorted(under(both, "Same line moved")), "- Alps\n- Bridge\n- Castle\n- Dunes at dawn", "a line both moved");
  same(under(both, "Side by side"), "Wake at 7.\nPack snacks.\nWalk to the river and the shrine.\n| Stop | Yen |\n| - | - |\n| Ueno | 210 |\n| Ginza | 180 |", "a change beside another chat's change");
  same(under(both, "Same line"), "Dinner at 20:00.", "the first change to a line gave way");
  has(late, "20:00", "18:00", "Dunes at dawn");
  same(under(both, "Link"), "[Passes](https://peaam.com/feedback.html) for two.", "a renamed link");
  has(link, "Passes", "for four");
  const places = ["Rows", "Past a table", "Same line moved", "Side by side", "Same line", "Link"];
  same(without(both, ...places), without(joined, ...places), "another part of the note changed");
  done();

  start("take out the first number and the second card");
  await chat(["1. Land\n", ""], [`Day two\n${CARD}`, "Day two"]);
  const fewer = await read(trip);
  same(under(fewer, "Numbers"), "1. Sleep\n2. Eat", "the list");
  same(under(fewer, "Two cards"), `Day one\n${CARD}\nDay two`, "the cards");
  done();

  start("rewrite the whole note, dropping things");
  const less = fewer.replace(`${photo}\n`, "").replace(under(fewer, "Plan"), (plan) => plan.replace("> Soak before dinner.\n", "").replace(/^(\|.*\|)[^|\n]*\|$/gm, "$1"));
  const rewrite = { reference: trip, markdown: less }, rewritten = await call("edit", rewrite);
  has(rewritten, "Cover", "Soak before dinner", "Mood", "calm");
  done();

  start("send the same rewrite again after another chat's change");
  await chat(["2. Eat", "2. Eat\n3. Swim"]);
  expect(/already/i.test((await call("edit", rewrite)).text), "it doesn't say the rewrite is in");
  const last = await read(trip);
  same(last, less.replace("2. Eat", "2. Eat\n3. Swim"), "the note differs from the rewrite and the other chat's line");
  done();

  start("find it, at once");
  const timed = async (query: string) => { const t = performance.now(); return { reply: await call("search", { query, folder: FOLDER }), ms: performance.now() - t }; };
  // A search for a word that stands once takes only Apple's part.
  const plain = await timed("zefrika"), heavy = await timed("Day 17 opens");
  expect(heavy.ms - plain.ms < 1000, `it took ${((heavy.ms - plain.ms) / 1000).toFixed(1)} s more than a plain search`);
  const finds = [plain.reply, heavy.reply, ...await Promise.all([{ query: "asakusa", folder: FOLDER }, { query: "#coretrip" }, { type: "pdf", folder: FOLDER }, { query: "phrases", folder: FOLDER }].map((q) => call("search", q)))];
  finds.forEach((r, i) => expect(/note:([0-9A-F-]{36})/.exec(r.text)?.[0] === trip, `search ${i + 1} put another note first: ${r.text.slice(0, 300)}`));
  done();

  start("change a number, and its totals follow");
  const sums = /note:[0-9A-F-]{36}/.exec((await call("create", { folder: FOLDER, markdown: `# Core sums ${stamp}\nfence = 1200€\nsoil = 300€\ntotal = fence + soil\n**total = 1500€**\nhalf = total / 4\nhalf = 375€\nrope = 4.50 + 2.25\nrope = 6.75` })).text)![0];
  const summed = await call("edit", { reference: sums, edits: [{ old: "1200", new: "1350" }] }), sumsNow = await read(sums);
  expect(sumsNow.includes("**total = 1650€**") && sumsNow.includes("half = 412.50€"), sumsNow);
  expect(/plain text[^.]*rope = 6\.75/.test(summed.text), `the plain total isn't named: ${summed.text.slice(0, 400)}`);
  await call("delete", { references: [sums] });
  done();

  start("go back past every step");
  const lastSketches = await drawings(trip), gone = await call("edit", { reference: trip, restore: first });
  expect(!gone.error, gone.text.slice(0, 300));
  const [oldest, oldestSketches] = await Promise.all([read(trip), drawings(trip), opens(trip, before)]);
  same(oldest, before, "the first version differs");
  same(oldestSketches, sketches, "a drawing of the first version differs");
  done();

  start("split it into 20 notes");
  const [title, ...lines] = before.split("\n"), all = sections(lines.join("\n"));
  const parts = times(20, (i) => all.slice(Math.round((i * all.length) / 20), Math.round(((i + 1) * all.length) / 20)).join("\n"));
  const names = times(20, (i) => `# Core part ${i + 1} ${stamp}`);
  const split = await call("create", { folder: `${FOLDER}/Parts`, notes: parts.map((part, i) => `${names[i]}\n${part}`) });
  const pieces = [...split.text.matchAll(/Note "Core part (\d+) \d+" \((note:[0-9A-F-]{36})\)/g)].sort((a, b) => Number(a[1]) - Number(b[1])).map((m) => m[2]!);
  if (pieces.length !== 20) throw new Error(`${pieces.length} notes of 20: ${split.text.split("\n").filter((l) => !l.startsWith("- Created")).join(" ")}`);
  const [seen, original] = await Promise.all([readAll(pieces), read(trip)]);
  seen.forEach((piece, i) => same(masked(piece), masked(`${names[i]}\n${parts[i]}`), `part ${i + 1} differs`));
  same(original, before, "the split changed the original");
  done();

  start("merge the 20 into one");
  const merged = await call("create", { folder: FOLDER, markdown: `# Core merged ${stamp}\n${seen.map((piece) => piece.slice(piece.indexOf("\n") + 1)).join("\n")}` }), one = idIn(merged);
  if (merged.error) throw new Error(merged.text.slice(0, 600));
  const whole = await read(one);
  same(masked(whole), masked(before).replace(title!, `# Core merged ${stamp}`), "the merged note differs from the first");
  const [copied, untouched] = await Promise.all([drawings(one), readAll(pieces), opens(one, whole)]);
  same(masked(copied), masked(sketches), "a drawing differs after the split and merge");
  untouched.forEach((piece, i) => same(piece, seen[i]!, `the merge changed part ${i + 1}`));
  done();

  start("make folders, empty and nested");
  const PLACES = `${FOLDER}/Places`, FOOD = `${PLACES}/Food`, folders = async () => (await call("search", {})).text;
  for (const path of [`${FOLDER}/Someday`, FOOD]) { const { error, text } = await call("create", { folder: path }); expect(!error, text); }
  const tree = await folders(), run = tree.slice(tree.indexOf(`- Run ${stamp} (`));
  expect(/- Someday \([^\n]*\b0 notes/.test(run), `the empty folder isn't listed: ${run.slice(0, 500)}`);
  expect(/- Places \([^\n]*\n +- Food \(/.test(run), `the folders aren't nested: ${run.slice(0, 500)}`);
  done();

  start("move several notes at once");
  const picked = pieces.slice(0, 3), titles = names.slice(0, 3).map((name) => name.slice(2));
  const inFolder = async (path: string, there: boolean) => { const { text } = await call("read", { reference: path }); titles.forEach((t) => expect(text.includes(t) === there, `${t} ${there ? "isn't" : "is still"} in ${path}`)); };
  const carried = await call("move", { references: picked, folder: FOOD });
  expect(!carried.error, carried.text);
  await Promise.all([inFolder(FOOD, true), inFolder(`${FOLDER}/Parts`, false)]);
  done();

  start("return to the last version");
  await call("edit", { reference: trip, restore: undoTime(gone) });
  const [newest, newestSketches] = await Promise.all([read(trip), drawings(trip)]);
  same(newest, last, "the last version differs");
  same(newestSketches, lastSketches, "a drawing of the last version differs");
  done();

  start("rename and move into a new folder");
  const moved = await call("move", { reference: trip, name: `${TRIP} moved`, folder: `${FOLDER}/Sub` });
  expect(!moved.error, moved.text);
  const renamed = last.replace(TRIP, `${TRIP} moved`);
  const [there, linked] = await Promise.all([read(`${TRIP} moved`), read(bags)]);
  same(there, renamed, "the note changed on the way");
  same(linked, bagsBefore.replace(TRIP, `${TRIP} moved`), "the link lost the new name");
  done();

  start("rename the folder around the note");
  const folder = await call("move", { reference: `${FOLDER}/Sub`, name: "Sub done" });
  expect(!folder.error, folder.text);
  has(await call("read", { reference: trip, section: "Numbers", attachments: false }), `folder: ${FOLDER}/Sub done`, "3. Swim");
  done();

  start("move a folder that holds an unshared one");
  const box = `Box ${stamp}`, secret = idIn(await call("create", { folder: `${HOME}/${box}/Closed`, markdown: `# Core secret ${stamp}\nHidden` }));
  await unshared(box, "Closed", async () => {
    expect((await call("read", { reference: secret })).error, "an unshared note opens");
    const put = await call("move", { reference: `${HOME}/${box}`, folder: FOLDER });
    expect(!put.error, put.text);
    expect((await call("read", { reference: secret })).error, "the move opened the unshared folder");
  });
  done();

  start("refuse what isn't shared or isn't there");
  // Every account has the folder Notes, and the test account keeps it unshared.
  const [closed, unknown, missing, astray] = await Promise.all([
    call("search", { folder: "Notes" }), call("search", { folder: `Nowhere ${stamp}` }),
    call("edit", { reference: bags, edits: [{ old: "a line nobody wrote", new: "Senso-ji" }] }),
    // The new text already stands elsewhere in the note.
    call("edit", { reference: bags, edits: [{ old: "a line nobody wrote", new: "- [ ] Rain jackets" }] }),
  ]);
  expect(closed.error && closed.text.replace("Notes", "") === unknown.text.replace(`Nowhere ${stamp}`, ""), `an unshared folder doesn't read as not found: ${closed.text.slice(0, 200)}`);
  // Notes shows five levels of folders.
  const deep = await call("create", { folder: `${FOLDER}/Deep/Deep 5/Deep 6` });
  expect(deep.error && !(await call("search", {})).text.includes("- Deep ("), `a sixth level of folders was made: ${deep.text.slice(0, 200)}`);
  for (const r of [missing, astray]) expect(r.error, `an edit of missing text answered: ${r.text.slice(0, 200)}`);
  done();

  start("delete and bring back");
  has(await call("delete", { reference: trip }), "Recently Deleted");
  expect((await call("read", { reference: trip })).error, "a deleted note still opens");
  const back = await call("move", { reference: trip, folder: FOLDER });
  expect(!back.error, back.text);
  same(await read(trip), renamed, "the note came back different");
  done();

  start("make a deleted note again");
  await call("delete", { reference: bags });
  const remade = await call("create", create);
  expect(!(await call("read", { reference: BAGS })).error && remade.text.includes(trip), `the note isn't back, or the other came twice: ${remade.text.slice(0, 300)}`);
  done();

  start("show what changed elsewhere, on the first search");
  await call("delete", { reference: one });
  // Elsewhere shows it once Apple has it, and a search waits for that.
  await call("search", { query: stamp });
  const { text: fresh } = await call("search", { query: stamp, folder: FOLDER }, elsewhere);
  expect(fresh.includes(BAGS) && fresh.includes(`${TRIP} moved`), `a note made elsewhere is missing: ${fresh.slice(0, 300)}`);
  expect(!fresh.includes(`Core merged ${stamp}`), `a note deleted elsewhere is listed: ${fresh.slice(0, 300)}`);
  done();
} catch (e) { failures.push(`${step}: stopped, ${e instanceof Error ? e.message : e}`); done(); }

await Promise.all([client.close(), elsewhere.close()]);
console.log(`${failures.length ? `\n${failures.join("\n")}\n\n${failures.length} failed` : "Everything holds"} in ${calls} calls and ${Math.round((performance.now() - started) / 1000)} s. Notes are in ${FOLDER}. Same note again: bun run check ${seed}`);
process.exit(failures.length ? 1 : 0);
