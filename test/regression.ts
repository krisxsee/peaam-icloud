// Every expected result comes from docs/requirements.md and docs/specs/mcp.md, never from what the code does.
// The regression run of docs/specs/regression.md: every main use case through the connector on real Apple Notes, with four notes.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { version } from "../package.json";
import { loadIndex } from "../src/core/index";
import { allowedFolders, folderTree, grantsFromSelection } from "../src/core/scope";
import { sign } from "../src/crypto";
import { bearerAccountId } from "../src/oauth";
import { grants } from "../src/store";

const FOLDER = process.argv[2] ?? "Trip/Archive/Core";
const stamp = new Date().toISOString().slice(5, 19).replace(/\D/g, "");
const TRIP = `Core trip ${stamp}`, BAGS = `Core bags ${stamp}`, CHATS = `Core chats ${stamp}`, HUGE = `Core huge ${stamp}`;

const client = new Client({ name: "core", version });
await client.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${process.env.PORT ?? 3000}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${sign("dev-mcp")}` } } }));

type Reply = { text: string; pictures: number; error: boolean };
let calls = 0;
async function call(name: string, args: Record<string, unknown>): Promise<Reply> {
  calls++;
  const { content, isError } = await client.callTool({ name, arguments: args }) as { content: { type: string; text?: string }[]; isError?: boolean };
  return { text: content.map((c) => c.text ?? "").join("\n"), pictures: content.filter((c) => c.type === "image").length, error: !!isError };
}
// The note alone, from its title line to the first file.
const noteIn = (reply: string) => reply.slice(Math.max(0, reply.search(/^# /m))).split(/\n+File 1 of /)[0]!.trimEnd();
const idIn = (reply: Reply) => `note:${/\(note:([0-9A-F-]{36})\)/.exec(reply.text)?.[1]}`;
const read = async (reference: string) => noteIn((await call("read", { reference, attachments: false })).text);
const drawing = async (reference: string) => { const { text } = await call("read", { reference, svg: true }); return text.slice(Math.max(0, text.indexOf("<svg"))).trimEnd(); };
const undoTime = (reply: Reply) => /to undo: (\S+)\. /.exec(reply.text)?.[1];
// Ids differ each run. The docs leave open a new document's preview size and the ending of a page photo's name.
const masked = (note: string) => note.replace(/(attachment:|note:|id=")[0-9A-F-]{36}/g, "$1*").replace(/(!\[Paper\.pdf\]\(attachment:\*) "\w+"\)/, "$1)").replace(/!\[Himeji Castle\.\w+\]/, "![Himeji Castle]");

// Unticks one folder, as the user does in Settings, for the time of a check.
async function unshared(parent: string, name: string, check: () => Promise<void>) {
  const account = bearerAccountId(new Request("http://localhost", { headers: { Authorization: `Bearer ${sign("dev-mcp")}` } }))!, index = loadIndex(account), before = grants.list(account), ticked = allowedFolders(account, index);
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
  if (got === want) return;
  const without = (lines: string[], others: string[]) => { const left = [...others]; return lines.filter((l) => { const i = left.indexOf(l); if (i >= 0) left.splice(i, 1); return i < 0; }); };
  const a = got.split("\n"), b = want.split("\n"), missing = without(b, a), extra = without(a, b);
  failures.push(`${step}: ${what}${missing.length + extra.length ? "" : ", the lines are in another order"}${missing.map((l) => `\n    want ${JSON.stringify(l)}`).join("")}${extra.map((l) => `\n    got  ${JSON.stringify(l)}`).join("")}`);
}
const has = (reply: Reply, ...words: string[]) => { for (const w of words) expect(reply.text.includes(w), `the reply lacks "${w}": ${reply.text.slice(0, 300)}`); };

const SVG = `<svg viewBox="0 0 768 300" ink="pen">
<path id="rail" d="M60 220 L700 220" fill="none" stroke="#222222"/>
<circle id="sun" cx="600" cy="90" r="40" fill="none" stroke="#222222"/>
<text id="label" x="60" y="60" font-size="32">Tokyo</text>
</svg>`;
const NOTE = `# ${TRIP}
Route: Tokyo, then Kanazawa. Pack from [[${BAGS}]]. #coretrip
Ask [[No such note ${stamp}]].

${SVG}

## Plan
### Tokyo
Plain, **bold**, *italic*, ~~struck~~, <u>underlined</u>, ==orange==, <mark color="blue">blue</mark> and \`code\`.
> Soak before dinner.
- Senso-ji
  - Nakamise street
- Zefirka cafe 👩‍💻
+ Dashed item
1. Land
2. Sleep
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
\`\`\`

## Budget
hotels = 7 × 38,000 = 266,000
euro = 266,000 / 180 = 1,477.78

## Files
![Himeji Castle](https://en.wikipedia.org/wiki/Himeji_Castle "photo small")
![Paper.pdf](https://bitcoin.org/bitcoin.pdf)
![Phrases.ogg](https://upload.wikimedia.org/wikipedia/commons/c/c8/Example.ogg)
![Tōdai-ji](https://en.wikipedia.org/wiki/T%C5%8Ddai-ji "small")
[Tickets](https://www.japan-guide.com/)
![Gone.jpg](https://www.w3.org/this-file-is-not-there-4471.jpg)`;
// What the note reads as: files by name and id, everything else as sent.
const SHAPES = SVG.split("\n").slice(1, -1);
const READ = NOTE.replace(`[[No such note ${stamp}]]`, `No such note ${stamp}`).replace(`[[${BAGS}]]`, `[[${BAGS}|note:*]]`).replace(SVG, "![Drawing](attachment:*)")
  .replace('![Himeji Castle](https://en.wikipedia.org/wiki/Himeji_Castle "photo small")', '![Himeji Castle](attachment:* "small")')
  .replace("![Paper.pdf](https://bitcoin.org/bitcoin.pdf)", "![Paper.pdf](attachment:*)")
  .replace("![Gone.jpg]", "[Gone.jpg]")
  .replace("![Phrases.ogg](https://upload.wikimedia.org/wikipedia/commons/c/c8/Example.ogg)", "![Phrases.ogg](attachment:*)");
const CARD = '![Tōdai-ji](https://en.wikipedia.org/wiki/T%C5%8Ddai-ji "small")';
const SHARED = `# ${CHATS}
## Rows
| Dish | Price |
| - | - |
| Ramen | 900 |
| Udon | 700 |
## Past a table
Book early.
| Train | Time |
| - | -: |
| Nozomi | 2 h |
## Side by side
Wake at 6.
Walk to the river.
| Stop | Yen |
| - | - |
| Ueno | 210 |
## Same line moved
- Alps
- Bridge
- Castle
- Dunes
## Same line
Dinner at 19:00.
## Link
[Tickets](https://www.japan-guide.com/) for two.
## Numbers
1. Land
2. Sleep
3. Eat
## Two cards
Day one
${CARD}
Day two
${CARD}`;
/** What stands under one heading. */
const under = (note: string, heading: string) => (note.split(`## ${heading}\n`)[1] ?? "nothing").split(/\n+## /)[0]!.trimEnd();
const untitled = (note: string) => note.replace(/!\[[^\]]*\]\(https:\/\/www\.japan-guide\.com/, "![](https://www.japan-guide.com");
const create = { folder: FOLDER, notes: [NOTE, `# ${BAGS}\nFor [[${TRIP}]].\n- [ ] Rain jackets`] };

try {
  start("create a note with everything");
  const made = await call("create", create);
  has(made, "this-file-is-not-there-4471.jpg");
  expect(made.pictures === 1, `${made.pictures} drawing pictures, 1 expected`);
  const [trip, bags] = [...made.text.matchAll(/\(note:([0-9A-F-]{36})\)/g)].map((m) => `note:${m[1]}`);
  if (!trip || !bags) throw new Error(`No notes to go on with: ${made.text}`);
  done();

  start("send the same create again");
  const again = await call("create", create);
  expect(again.text.includes(trip) && again.text.includes(bags) && new Set(again.text.match(/note:[0-9A-F-]{36}/g)).size === 2, `made again: ${again.text.slice(0, 300)}`);
  done();

  start("read it back whole");
  const whole = await call("read", { reference: trip });
  const before = noteIn(whole.text), sketch = await drawing(trip);
  same(masked(before), READ, "the note differs from the one sent");
  expect(SHAPES.every((l) => sketch.includes(l)), `the drawing lost a shape: ${sketch}`);
  has(whole, "Peer-to-Peer Electronic Cash");
  expect(whole.pictures >= 2, `${whole.pictures} pictures came, the photo and the drawing expected`);
  const bagsBefore = await read(bags);
  same(masked(bagsBefore), `# ${BAGS}\nFor [[${TRIP}|note:*]].\n- [ ] Rain jackets`, "the second note differs");
  expect(before.includes(`|${bags}]]`) && bagsBefore.includes(`|${trip}]]`), "the notes link elsewhere");
  done();

  start("open one file by its id");
  const paper = /!\[Paper\.pdf\]\((attachment:[^)\s]+)/.exec(before)?.[1];
  has(await call("read", { reference: trip, attachments: paper }), "Peer-to-Peer Electronic Cash");
  done();

  start("edit every kind of content in one call");
  const photo = /!\[Himeji Castle[^\n]*"small"\)/.exec(before)?.[0] ?? "no photo";
  const changes: [string, string][] = [
    ["Tokyo, then Kanazawa", "Tokyo, then Hiroshima"],
    ["**bold**", "bold"],
    ['<mark color="blue">blue</mark>', '<mark color="pink">blue</mark>'],
    ["- [ ] Power bank", "- [x] Power bank\n- [ ] Sunscreen"],
    ["| 2 | Asakusa | 58,000 | ==busy== |", "| 2 | Asakusa, Skytree | 61,000 | ==busy== |\n| 2b | Ueno | 0 | slow |"],
    ["| 3 | Shibuya | 60,000 | loud |\n", ""],
    ["```ts\nconst days = 28;", "```js\nconst days = 14;"],
    ["hotels = 7 × 38,000 = 266,000", "hotels = 7 × 40,000 = 280,000"],
    [photo, photo.replace('"small"', '"large"')],
    ["[Tickets](https://www.japan-guide.com/)", '![Tickets](https://www.japan-guide.com/ "small")'],
  ];
  const edit = { reference: trip, edits: [...changes.map(([old, fresh]) => ({ old, new: fresh })), { old: '<circle id="sun" cx="600"', new: '<circle id="sun" cx="500"' }] };
  const edited = await call("edit", edit);
  expect(!edited.error, edited.text.slice(0, 400));
  const after = await read(trip), redrawn = await drawing(trip);
  // The card takes the page's own title.
  same(untitled(masked(after)), untitled(masked(changes.reduce((note, [old, fresh]) => note.replace(old, () => fresh), before))), "more or less than asked changed");
  same(masked(redrawn), masked(sketch.replace('cx="600"', 'cx="500"')), "the drawing changed elsewhere");
  done();

  start("send the same edit again");
  const twice = await call("edit", edit);
  expect(/already/i.test(twice.text), `it doesn't say the change is in: ${twice.text.slice(0, 200)}`);
  same(await read(trip), after, "the note changed");
  done();

  start("undo, exactly");
  const undone = await call("edit", { reference: trip, restore: undoTime(edited) });
  has(undone, "Tokyo, then Hiroshima", "Tokyo, then Kanazawa");
  const restored = await read(trip);
  same(restored, before, "undo left a difference");
  same(await drawing(trip), sketch, "undo left the drawing different");
  done();

  // The first write goes out alone, and the two behind it as one.
  start("three chats edit at the same moment");
  const three: [string, string][] = [["+ Dashed item", "+ Dashed item, first chat"], ["2. Sleep", "2. Sleep, second chat"], ["- [ ] Power bank", "- [x] Power bank"]];
  const answers = await Promise.all(three.map(([old, fresh]) => call("edit", { reference: trip, edits: [{ old, new: fresh }] })));
  expect(answers.every((r) => !r.error), answers.map((r) => r.text.slice(0, 200)).join(" | "));
  const joined = await read(trip);
  same(joined, three.reduce((note, [old, fresh]) => note.replace(old, fresh), restored), "a change was lost");
  done();

  start("rewrite the whole note, dropping things");
  const less = joined.replace(`${photo}\n`, "").replace("> Soak before dinner.\n", "")
    .replace(/^(\|.*\|)[^|\n]*\|$/gm, "$1");
  const rewritten = await call("edit", { reference: trip, markdown: less });
  has(rewritten, "Himeji Castle", "Soak before dinner", "Mood", "calm");
  same(await read(trip), less, "the note differs from the rewrite");
  done();

  // The second chat writes from what it read before the first chat's change. The first change stands, as a user's would.
  start("two chats change the same places");
  const planned = await call("create", { folder: FOLDER, markdown: SHARED }), shared = idIn(planned);
  expect(/align/i.test(planned.text), `the reply doesn't name the lost column alignment: ${planned.text.slice(0, 300)}`);
  await read(shared);
  const chat = async (...edits: [string, string][]) => { const r = await call("edit", { reference: shared, edits: edits.map(([old, fresh]) => ({ old, new: fresh })) }); expect(!r.error, r.text.slice(0, 300)); return r; };
  await chat(["| Udon | 700 |", "| Udon | 750 |\n| Soba | 800 |"], ["| Nozomi | 2 h |", "| Nozomi | 2 h 15 |"], ["- Alps\n- Bridge\n- Castle\n- Dunes", "- Bridge\n- Alps\n- Castle\n- Dunes at dawn"], ["19:00", "20:00"], ["[Tickets]", "[Passes]"], ["Walk to the river.", "Walk to the river and the shrine."]);
  const late = await chat(["| Udon | 700 |", "| Udon | 700 |\n| Tempura | 1,200 |"], ["Book early.\n| Train | Time |\n| - | - |\n| Nozomi | 2 h |", "| Train | Time |\n| - | - |\n| Nozomi | 2 h |\nBook early."], ["- Alps\n- Bridge\n- Castle\n- Dunes", "- Dunes\n- Bridge\n- Castle\n- Alps"], ["Dinner at 19:00.", "Dinner at 18:00."],
    ["Wake at 6.\nWalk to the river.\n| Stop | Yen |\n| - | - |\n| Ueno | 210 |", "Wake at 7.\nPack snacks.\nWalk to the river.\n| Stop | Yen |\n| - | - |\n| Ueno | 210 |\n| Ginza | 180 |"]);
  const link = await chat(["[Tickets](https://www.japan-guide.com/) for two.", "[Tickets](https://www.japan-guide.com/) for four."]);
  const both = await read(shared);
  const sorted = (part: string) => part.split("\n").sort().join("\n");
  same(sorted(under(both, "Rows")), sorted("| Dish | Price |\n| - | - |\n| Ramen | 900 |\n| Udon | 750 |\n| Soba | 800 |\n| Tempura | 1,200 |"), "a table row was lost");
  same(under(both, "Past a table"), "| Train | Time |\n| - | - |\n| Nozomi | 2 h 15 |\nBook early.", "a line moved past a changed table");
  same(sorted(under(both, "Same line moved")), "- Alps\n- Bridge\n- Castle\n- Dunes at dawn", "a line both moved");
  same(under(both, "Side by side"), "Wake at 7.\nPack snacks.\nWalk to the river and the shrine.\n| Stop | Yen |\n| - | - |\n| Ueno | 210 |\n| Ginza | 180 |", "a change beside another chat's change");
  same(under(both, "Same line"), "Dinner at 20:00.", "the first change to a line gave way");
  has(late, "20:00", "18:00", "Dunes at dawn");
  same(under(both, "Link"), "[Passes](https://www.japan-guide.com/) for two.", "a renamed link");
  has(link, "Passes", "for four");
  done();

  start("take out the first number and the second card");
  await chat(["1. Land\n", ""], [`Day two\n${CARD}`, "Day two"]);
  const fewer = await read(shared);
  same(under(fewer, "Numbers"), "1. Sleep\n2. Eat", "the list");
  same(under(fewer, "Two cards"), `Day one\n${CARD}\nDay two`, "the cards");
  done();

  start("send the same rewrite again after another chat's change");
  const rewrite = { reference: shared, markdown: fewer.replace("Dinner at 20:00.", "Dinner at 21:00.") };
  await call("edit", rewrite);
  await chat(["2. Eat", "2. Eat\n3. Swim"]);
    expect(/already/i.test((await call("edit", rewrite)).text), "it doesn't say the rewrite is in");
  has(await call("read", { reference: shared }), "21:00", "3. Swim");
  done();

  start("search a huge note at once");
  const huge = await call("create", { folder: FOLDER, markdown: `# ${HUGE}\n${Array.from({ length: 8000 }, (_, i) => `Plan line ${i} for the trip`).join("\n")}` });
  expect(!huge.error, huge.text.slice(0, 300));
  const timed = async (query: string) => { const t = performance.now(); return { reply: await call("search", { query, folder: FOLDER }), ms: performance.now() - t }; };
  // A search for a word no note repeats takes only Apple's part.
  const plain = await timed("zefrika"), heavy = await timed("Plan line 42");
  has(heavy.reply, HUGE);
  expect(heavy.ms - plain.ms < 1000, `it took ${((heavy.ms - plain.ms) / 1000).toFixed(1)} s more than a plain search`);
  done();

  start("find it");
  const finds = await Promise.all([{ query: "zefrika" }, { query: "asakusa", folder: FOLDER }, { query: "#coretrip" }, { type: "pdf", folder: FOLDER }, { query: "phrases", folder: FOLDER }].map((q) => call("search", q)));
  finds.forEach((r, i) => expect(/note:([0-9A-F-]{36})/.exec(r.text)?.[0] === trip, `search ${i + 1} put another note first: ${r.text.slice(0, 300)}`));
  done();

  start("rename and move into a new folder");
  const moved = await call("move", { reference: trip, name: `${TRIP} moved`, folder: `${FOLDER}/Sub ${stamp}` });
  expect(!moved.error, moved.text);
  const there = await call("read", { reference: `${TRIP} moved`, attachments: false });
  has(there, `folder: ${FOLDER}/Sub ${stamp}`);
  const renamed = less.replace(TRIP, `${TRIP} moved`);
  same(noteIn(there.text), renamed, "the note changed on the way");
  same(await read(bags), bagsBefore.replace(TRIP, `${TRIP} moved`), "the link lost the new name");
  done();

  start("rename the folder around the note");
  const folder = await call("move", { reference: `${FOLDER}/Sub ${stamp}`, name: `Sub ${stamp} done` });
  expect(!folder.error, folder.text);
  const inside = await call("read", { reference: trip, attachments: false });
  has(inside, `folder: ${FOLDER}/Sub ${stamp} done`);
  same(noteIn(inside.text), renamed, "the note changed with its folder");
  done();

  start("move a folder that holds an unshared one");
  const box = `${FOLDER}/Sub ${stamp} box`, bin = `${FOLDER}/Sub ${stamp} shelf`;
  const secret = idIn(await call("create", { folder: `${box}/Closed`, markdown: `# Core bags ${stamp} secret\nHidden` }));
  await call("create", { folder: bin });
  await unshared(`Sub ${stamp} box`, "Closed", async () => {
    expect((await call("read", { reference: secret })).error, "an unshared note opens");
    const put = await call("move", { reference: box, folder: bin });
    expect(!put.error, put.text);
    expect((await call("read", { reference: secret })).error, "the move opened the unshared folder");
  });
  done();

  start("refuse what isn't shared or isn't there");
  // Every account has the folder Notes, and the test account keeps it unshared.
  const [closed, unknown, missing, astray] = await Promise.all([
    call("search", { folder: "Notes" }), call("search", { folder: `Nowhere ${stamp}` }),
    call("edit", { reference: trip, edits: [{ old: "a line nobody wrote", new: "Senso-ji" }] }),
    // The new text already stands elsewhere in the note.
    call("edit", { reference: trip, edits: [{ old: "a line nobody wrote", new: "hotels = 7 × 38,000 = 266,000" }] }),
  ]);
  expect(closed.error && closed.text.replace("Notes", "") === unknown.text.replace(`Nowhere ${stamp}`, ""), `an unshared folder doesn't read as not found: ${closed.text.slice(0, 200)}`);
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
  const socks = { folder: FOLDER, markdown: `# Core bags ${stamp} socks\nWool` };
  await call("create", socks);
  await call("delete", { reference: `Core bags ${stamp} socks` });
  const remade = await call("create", socks);
  expect(!(await call("read", { reference: `Core bags ${stamp} socks` })).error, `no note after: ${remade.text.slice(0, 200)}`);
  done();
} catch (e) { failures.push(`${step}: stopped, ${e instanceof Error ? e.message : e}`); done(); }

start("clean up");
const left = [...((await call("read", { reference: FOLDER })).text).matchAll(/Core (?:trip|bags|chats|huge) \d+[^\n]*?\((note:[0-9A-F-]{36})\)/g)].map((m) => m[1]!);
if (left.length) has(await call("delete", { references: left }), "Recently Deleted");
for (const sub of [`Sub ${stamp}`, `Sub ${stamp} done`, `Sub ${stamp} box`, `Sub ${stamp} shelf`]) await call("delete", { reference: `${FOLDER}/${sub}` });
expect(!/\(note:/.test((await call("read", { reference: FOLDER })).text), "a note stayed");
done();
await client.close();
console.log(failures.length ? `\n${failures.join("\n")}\n\n${failures.length} failed.` : `\nEverything holds, in ${calls} calls.`);
process.exit(failures.length ? 1 : 0);
