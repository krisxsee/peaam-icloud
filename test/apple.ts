// What only real Apple Notes can prove, by docs/test/testing.md: one note with every kind of content, the user on a phone while the AI works, a service that stops mid-write, and notes that must stay closed. Run: bun run check
// Three services run on copies of data/, each with its own database: one serves the AI, one writes as a phone would, one is stopped mid-write, with nothing in common but Apple. A fourth on data/ itself first asks Apple for what changed since the last run, so the copies and the next run don't ask again. The copies hold the Apple sign-in, so they go when the run ends.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";

// Two runs on one account slow and break each other, so a run holds this port.
try { Bun.serve({ port: 47811, fetch: () => new Response() }); } catch { console.log("No verdict: another run is going."); process.exit(2); }
// Files come from other sites: with one down, a failure would say nothing about Peaam.
const PAGE = "https://peaam.com/", PDF = "https://bitcoin.org/bitcoin.pdf", SOUND = "https://upload.wikimedia.org/wikipedia/commons/c/c8/Example.ogg", WORDFILE = "https://calibre-ebook.com/downloads/demos/demo.docx", ICON = "https://peaam.com/apple-touch-icon.png";
const down = Promise.all([PAGE, PDF, SOUND, WORDFILE, ICON].map((url) => fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10_000) }).then((r) => (r.ok ? "" : `${url} answers ${r.status}`), () => `${url} does not answer`)));

const today = `${new Date().toISOString().slice(0, 10)}+00:00`;
const stamp = new Date().toISOString().slice(5, 19).replace(/\D/g, ""), HOME = `Projects/Peaam test/Devices ${stamp}`;
let calls = 0;
const failures: string[] = [], open = new Set<string>();
// A reply that lays the trouble on Apple: busy, slow, silent or late.
const APPLE = /\bApple\b[^.\n]*\b(busy|slow|down|(did not|didn't|does not|doesn't|has not|hasn't) (answer|confirm|take|sent))/i;
/** Reports and ends, once the services have sent and counted what was on its way, within the minute. A run where only Apple failed says nothing about Peaam. */
async function finish(cut = false) {
  clearTimeout(limit);
  if (cut) failures.push(`stopped at 1 minute, before the end of: ${[...open].join(", ") || "the first sync"}`);
  servers.forEach((s) => s.kill());
  await Promise.race([Promise.all(servers.map((s) => s.exited)), Bun.sleep(Math.max(0, 60_000 - performance.now()))]);
  const apples = failures.length > 0 && failures.every((f) => APPLE.test(f));
  for (const f of failures) console.log(`\n[${APPLE.test(f) ? "Apple's" : "Peaam's"}] ${f}`);
  console.log(`${apples ? "\nNo verdict: Apple did not take part." : failures.length ? `\n${failures.length} failed` : "Everything holds"} in ${calls} calls, ${logged()} requests to Apple and ${Math.round(performance.now() / 1000)} s. The notes stay in ${HOME} until the next run.`);
  process.exit(apples ? 2 : failures.length ? 1 : 0);
}
// The whole run takes 1 minute at most, its start included.
const limit = setTimeout(() => finish(true), 59_000 - performance.now());

const root = join(import.meta.dir, ".."), from = process.env.DATA_DIR ?? join(root, "data"), base = mkdtempSync(join(tmpdir(), "peaam-devices-"));
// Each save holds up the user's own devices, so a run starts only when tests were light in the last hour.
const MOST = 1_700, log = new Database(join(from, "app.db"), { readonly: true });
const lately = log.query("SELECT 1 FROM sqlite_master WHERE name = 'apple_requests'").get() ? log.query<{ n: number }, [number]>("SELECT coalesce(sum(count), 0) n FROM apple_requests WHERE at > ?").get(Date.now() - 3_600_000)!.n : 0;
log.close();
if (lately > MOST) { console.log(`No verdict: ${lately} requests went to Apple in the last hour, and a run starts below ${MOST}. Try again later.`); process.exit(2); }
const servers: Bun.Subprocess[] = [], copies: string[] = [];
let requests: number | undefined, caughtUp = () => 0;
/** Requests to Apple in the log of the local data. */
const sent = () => { const db = new Database(join(from, "app.db"), { readonly: true }); try { return db.query<{ n: number }, []>("SELECT coalesce(sum(count), 0) n FROM apple_requests").get()!.n; } finally { db.close(); } };
/** Adds the run's calls and requests to Apple to the log of the data it copied, once, and says how many requests there were. */
function logged(): number {
  if (requests !== undefined) return requests;
  requests = 0;
  try {
    requests = caughtUp();
    const log = new Database(join(from, "app.db"));
    log.run("PRAGMA busy_timeout = 5000");
    for (const dir of copies) {
      log.run("ATTACH ? AS run", [join(dir, "app.db")]);
      log.run("INSERT INTO main.calls (account_id, at, tool, ms, ok, why) SELECT account_id, at, tool, ms, ok, why FROM run.calls");
      log.run("INSERT INTO main.apple_requests SELECT * FROM run.apple_requests WHERE true ON CONFLICT DO UPDATE SET count = count + excluded.count");
      requests += log.query<{ n: number }, []>("SELECT coalesce(sum(count), 0) n FROM run.apple_requests").get()!.n;
      log.run("DETACH run");
    }
    log.close();
  } catch (e) { console.error("The run's calls did not reach the log:", e); }
  return requests;
}
process.on("exit", () => { servers.forEach((s) => s.kill()); logged(); rmSync(base, { recursive: true, force: true }); });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));
const [aiData, phoneData, cutData] = ["ai", "phone", "cut"].map((name) => join(base, name)) as [string, string, string];
for (const dir of [aiData, phoneData, cutData]) { mkdirSync(dir, { mode: 0o700 }); if (!process.env.DATA_KEY) copyFileSync(join(from, "dev.key"), join(dir, "dev.key")); }
function copy(dir: string) {
  const db = new Database(join(from, "app.db"));
  db.run("VACUUM INTO ?", [join(dir, "app.db")]);
  db.close();
  // The copy logs this run alone.
  const own = new Database(join(dir, "app.db"));
  own.run("DELETE FROM calls");
  own.run("DELETE FROM apple_requests");
  // The local service is fetching the text of notes that changed, so the copies leave them.
  own.run("UPDATE idx_notes SET text_tag = tag WHERE text_tag <> tag");
  if (dir === phoneData) {
    // A phone writes under an identity of its own, knows none of the AI's notes on versions, and sees Recently Deleted.
    own.run("DELETE FROM meta WHERE key = 'replica_id'");
    own.run("DELETE FROM kept WHERE key LIKE '%:%'");
    own.run("INSERT OR REPLACE INTO grants (account_id, folder_id, include_children) SELECT id, 'TrashFolder-CloudKit', 1 FROM accounts");
    // The notes already in there stay unread: fetching their text takes Apple a minute.
    own.run("UPDATE idx_notes SET text_tag = tag WHERE text_tag IS NULL");
  }
  own.close();
  copies.push(dir);
}
process.env.DATA_DIR = aiData;
const { sign } = await import("../src/crypto");
const headers = { Authorization: `Bearer ${sign("dev-mcp")}` };

async function serve(dir: string, port: number) {
  const child = Bun.spawn(["bun", "src/server.ts"], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: String(port), BASE_URL: `http://localhost:${port}` }, stdout: "pipe", stderr: "pipe" });
  servers.push(child);
  const said: string[] = [];
  for (const stream of [child.stdout, child.stderr]) void (async () => { for await (const part of stream) said.push(Buffer.from(part).toString()); })().catch(() => {});
  while (!(await fetch(`http://localhost:${port}/healthz`, { signal: AbortSignal.timeout(1000) }).catch(() => null))?.ok) { if (child.exitCode !== null) throw new Error(said.join("")); await Bun.sleep(30); }
  return { said, stop: async () => { child.kill("SIGKILL"); await child.exited; } };
}
const connected = async (port: number) => { const to = new Client({ name: "check", version }); await to.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), { requestInit: { headers } })); return to; };
const free = () => { const s = Bun.serve({ port: 0, fetch: () => new Response() }), { port } = s; s.stop(true); return port!; };
const [aiPort, phonePort, cutPort] = [free(), free(), free()];
const logs: string[][] = [], localPort = free();
let ai!: Client, phone!: Client, stopping!: Client;

// Stands in every title and text here, and in no log line.
const WORD = `Quokka${stamp}`;
type Reply = { text: string; pictures: number; error: boolean };
async function ask(to: Client, name: string, args: Record<string, unknown>): Promise<Reply> {
  calls++;
  const { content, isError } = await to.callTool({ name, arguments: args }) as { content: { type: string; text?: string }[]; isError?: boolean };
  const text = content.map((c) => c.text ?? "").join("\n");
  return { text, pictures: content.filter((c) => c.type === "image").length, error: !!isError };
}
const notesIn = (text: string) => [...new Set(text.match(/note:[0-9A-F-]{36}/g))];
/** Waits until Apple has what a service answered about a note. A plain read would count as the AI seeing the note. */
const saved = (by: Client, note: string) => ask(by, "read", { reference: note, history: true });
// The AI and the phone see each other's changes once Apple has them: a call that names a note waits for the other's change to it, any other call for all.
const unsaved = new Set<{ by: Client; note: string; done?: Promise<unknown> }>();
async function call(to: Client, name: string, args: Record<string, unknown>): Promise<Reply> {
  const named = notesIn(JSON.stringify([args.reference, args.references]));
  await Promise.all([...unsaved].filter((u) => u.by !== to && (!named.length || named.includes(u.note))).map((u) => (u.done ??= saved(u.by, u.note).finally(() => unsaved.delete(u)))));
  const reply = await ask(to, name, args);
  // A write is answered before Apple has it.
  if (to !== stopping && !reply.error && ["create", "edit", "move", "delete"].includes(name)) for (const note of named.length ? named : notesIn(reply.text)) unsaved.add({ by: to, note });
  return reply;
}
async function must(to: Client, name: string, args: Record<string, unknown>) {
  let reply = await call(to, name, args);
  // A call Apple kept from working is sent once more.
  if (reply.error && APPLE.test(reply.text)) reply = await call(to, name, args);
  if (reply.error) throw new Error(`${name} was refused: ${reply.text.slice(0, 300)}`);
  return reply.text;
}
/** The note alone: from its title to what the reply adds after it. A service trusts its last sync for a second, so the other's change is given that long. */
const read = async (to: Client, reference: string) => { await Bun.sleep(1000); const ask = () => must(to, "read", { reference, attachments: false }); let text = await ask(); if (APPLE.test(text)) text = await ask(); return text.slice(Math.max(0, text.search(/^# /m))).split(/\n+---\n+Newest edits|\n+Notes given in full are as they stand/)[0]!.trimEnd(); };
// Words after the command pick the notes: bun run check rich, linked or cut.
const wanted = process.argv.slice(2);
/** One check with its note. The three run side by side. */
async function check(name: string, run: (expect: (ok: boolean, what: string) => void) => Promise<void>) {
  if (wanted.length && !wanted.some((w) => name.includes(w))) return;
  const began = performance.now(), wrong: string[] = [];
  open.add(name);
  await run((ok, what) => { if (!ok) wrong.push(what); }).catch((e) => wrong.push(`stopped, ${e instanceof Error ? e.message : e}`));
  console.log(`${wrong.length ? "FAIL" : "pass"}  ${name}  ${((performance.now() - began) / 1000).toFixed(1)} s`);
  failures.push(...wrong.map((w) => `${name}: ${w}`));
  open.delete(name);
}
/** Sends the AI's calls at a closed note: no reply shows it, and each call that names it reads as not found. A link to it in a shared note is that note's text. */
async function closedTo(expect: (ok: boolean, what: string) => void, note: string, asks: [string, Record<string, unknown>][]) {
  for (const [name, args, { text }] of await Promise.all(asks.map(async ([name, args]) => [name, args, await call(ai, name, args)] as const))) {
    const what = JSON.stringify([name, args]), named = [args.reference, args.references, args.related].flat();
    let shown = text.replace(/\[\[[^\]]*\]\]/g, "");
    for (const echo of [args.query, named.includes(BAGS) ? BAGS : undefined]) if (typeof echo === "string") shown = shown.replaceAll(echo, "");
    const leaks = [`hidden${stamp}`, "Warm coat", ...(name === "search" ? [] : [BAGS]), ...(named.includes(note) ? [] : [note])];
    expect(!leaks.some((l) => shown.includes(l)), `${what} shows the closed note: ${text.slice(0, 300)}`);
    if (named.includes(note) || named.includes(BAGS)) expect(/not found/i.test(text), `${what} doesn't read as not found: ${text.slice(0, 300)}`);
  }
}

const wrongSites = (await down).filter(Boolean);
if (wrongSites.length) { console.log(`No verdict: ${wrongSites.join(", ")}`); process.exit(2); }

// The note with everything, and what stays the same in it whatever the ids and the page's own titles.
const TRIP = `${WORD} trip`, BAGS = `${WORD} bags`;
// A checklist four levels deep, partly ticked, and the same as a numbered list.
const PACKING = "- [ ] Suitcase\n  - [x] Clothes\n    - [ ] Socks\n      - [x] Wool pair", NUMBERED = "1. Suitcase\n  1. Clothes\n    1. Socks\n      1. Wool pair";
// Ukrainian text in the drawing, below its lines.
const LONG = "Купити квитки на потяг до Кіото в суботу вранці";
// One line for each ink and weight, each in a color of its own.
const INKS = ["pencil", "pen", "fountain", "marker", "monoline", "crayon", "watercolor"], WEIGHTS = ["thin", "medium", "thick"];
const lines = INKS.flatMap((ink, i) => WEIGHTS.map((weight, j) => ({ ink, weight, color: `#${(48 + i * 24).toString(16)}${(64 + j * 64).toString(16)}20`, x: 60 + j * 150, y: 90 + i * 17 })));
const drawing = ['<path id="rail" d="M60 220 L700 220" fill="none" stroke="#ff0000"/>', '<circle id="sun" cx="600" cy="90" r="40" fill="none" stroke="#0000ff"/>', '<text id="label" x="60" y="60" font-size="32">Tokyo</text>',
  ...lines.map((l) => `<path d="M${l.x} ${l.y} L${l.x + 120} ${l.y}" fill="none" stroke="${l.color}" ink="${l.ink}" weight="${l.weight}"/>`),
  `<text id="long" x="60" y="292" font-size="16">${LONG}</text>`].join("\n");
/** The strokes of a drawing as read, those of one color, and the box their points span. A path's points are absolute pairs. */
const strokes = (svg: string) => svg.match(/<path\b[^>]*>/g) ?? [];
const inked = (svg: string, color: string) => strokes(svg).filter((p) => p.toLowerCase().includes(color));
const spans = (svg: string, color: string, want: number[]) => {
  const at = inked(svg, color).flatMap((p) => /\sd="([^"]*)"/.exec(p)?.[1]?.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
  const [x, y] = [0, 1].map((odd) => at.filter((_, i) => i % 2 === odd)) as [number[], number[]];
  return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)].every((v, i) => Math.abs(v - want[i]!) <= 15);
};
const EVERYTHING = `# ${TRIP}
Route: Tokyo, then Kanazawa. Pack from [[${BAGS}]]. #coretrip #café #cafe
## Text
### Words
Plain, **bold**, *italic*, ~~struck~~, <u>underlined</u>, ==orange==, <mark color="blue">blue</mark>, <mark color="purple">purple</mark>, <mark color="pink">pink</mark>, <mark color="mint">mint</mark> and \`code\`.
> Soak before dinner.
  Towels are at the desk.
    Ask for **two**.
Сніданок біля храму 温泉 👩‍👩‍👧 <mark color="blue">sea</mark>

---

## Lists
- Senso-ji
  - Nakamise street
- Cafe
+ Dashed item
1. Unpack
2. Rest
- [x] Passports
- [ ] Power bank
## Packing
${PACKING}
## Table
| Day | Plan | Yen | Mood |
| - | - | - | - |
| 1 | Arrive, **rest** | 62,000 | calm |
| 2 | Asakusa | 58,000 | ==busy== |
| 3 | Shibuya | 60,000 | loud |

| Stop | City | Nights | Yen | Euro | Transport | Booked | Notes |
| - | - | - | - | - | - | - | - |
| A | Nara | 2 | 30,000 | 185 | *train* | ~~bus~~ | <u>early</u> |
| B | Kobe | 1 | 12,000 | 74 | #coretrip | [Policy](https://peaam.com/privacy.html) | ==late== |

\`\`\`ts
const days = 28; # not a title
\`\`\`
## Budget
hotels = 7 × 38,000 = 266,000
## Files
![Cover](${PAGE} "photo small")
![Paper.pdf](${PDF})
![Phrases.ogg](${SOUND})
![Demo.docx](${WORDFILE})
![Privacy](https://peaam.com/privacy.html "small")
[Terms](https://peaam.com/terms.html)
![Gone.jpg](https://peaam.com/this-file-is-not-there.jpg)
## Sketch
<svg viewBox="0 0 768 300" ink="pen">
${drawing}
</svg>`;
const READ = EVERYTHING.replace(/<svg[^]*<\/svg>/, "![Drawing](attachment:*)").replace(`[[${BAGS}]]`, `[[${BAGS}|note:*]]`).replace(`(${PAGE} "photo small")`, '(attachment:* "small")').replace(`(${PDF})`, "(attachment:*)").replace(`(${SOUND})`, "(attachment:*)").replace(`(${WORDFILE})`, "(attachment:*)").replace("![Gone.jpg]", "[Gone.jpg]").replace("`code`", "code");
// The docs leave open a document's or picture file's preview size, the ending of a page photo's name and the title of a card.
const masked = (note: string) => note.replace(/(attachment:|note:)[0-9A-F-]{36}/g, "$1*").replace(/(!\[(?:Paper\.pdf|Demo\.docx|Icon\.png)\]\(attachment:\*) "\w+"\)/g, "$1)").replace(/!\[Cover\.\w+\]/, "![Cover]").replace(/!\[[^\]]*\]\(https:\/\/peaam\.com\/(\w+)/g, "![$1](https://peaam.com/$1");
/** The lines two notes don't share. */
const differs = (got: string, want: string) => { const [a, b] = [got.split("\n"), want.split("\n")]; return [...b.filter((l) => !a.includes(l)).map((l) => `\n  want ${l}`), ...a.filter((l) => !b.includes(l)).map((l) => `\n  got  ${l}`)].slice(0, 12).join("") || " the order of lines"; };
const undoOf = (text: string) => /to undo: (\S+)\. /.exec(text)?.[1];

try {
  logs.push((await serve(from, localPort)).said);
  const local = await connected(localPort), before = sent();
  // After a release that stores things in a new way, it reads every note from Apple again.
  const whole = () => { const db = new Database(join(from, "app.db"), { readonly: true }); try { return !!db.query<{ complete: number }, []>("SELECT complete FROM idx_sync").get()?.complete; } finally { db.close(); } };
  for (let i = 0; !whole(); i++) { if (i === 300) throw new Error("Apple took over 5 minutes to give all notes."); await call(local, "search", {}); await Bun.sleep(1000); }
  // A new folder waits for everything that changed, so the copies made after it have all of it.
  await must(local, "create", { folder: `${HOME}/Private` });
  caughtUp = () => sent() - before;
  for (const dir of [aiData, phoneData, cutData]) copy(dir);
  const { AppleClient } = await import("../src/apple/client"), { decodeNoteString, decompressNoteDocument } = await import("../src/apple/codec/noteText"), { decodeNoteEmbedSlots } = await import("../src/apple/codec/noteAttachments");
  const { parseNoteDocument } = await import("../src/apple/codec/noteDocument");
  const { bearerAccountId } = await import("../src/oauth"), { grants } = await import("../src/store"), { loadIndex } = await import("../src/core/index"), { allowedFolders, folderTree, grantsFromSelection } = await import("../src/core/scope");
  const [service, device, first] = await Promise.all([serve(aiData, aiPort), serve(phoneData, phonePort), serve(cutData, cutPort)]);
  logs.push(service.said, device.said, first.said);
  [ai, phone, stopping] = await Promise.all([aiPort, phonePort, cutPort].map(connected)) as [Client, Client, Client];
  // What earlier runs left goes while the rest begins.
  void ask(phone, "search", {}).then(({ text }) => {
    const left = [...text.matchAll(/- (?:Devices (\d+)(?: gone)?|Last run) \((folder:[0-9A-F-]{36})/g)].filter((m) => m[1] !== stamp).map((m) => m[2]!);
    if (left.length) return ask(phone, "delete", { references: left });
  }).catch(() => {});
  // Private is unticked for the AI, as the user does in Settings. The phone sees it.
  const account = bearerAccountId(new Request("http://localhost", { headers }))!, index = loadIndex(account), ticked = allowedFolders(account, index);
  const closed = [...index.folders.values()].find((f) => f.title === "Private" && index.folders.get(f.parentId ?? "")?.title === `Devices ${stamp}`);
  if (!closed) throw new Error("The folder to untick isn't there.");
  ticked.delete(closed.id);
  grants.replace(account, grantsFromSelection(account, index, folderTree(index), ticked));

  // The rich and the linked note come from one call, and link to each other.
  let pair: Promise<[string, string]> | undefined;
  const both = () => pair ??= must(ai, "create", { folder: HOME, notes: [EVERYTHING, `# ${BAGS}\nFor [[${TRIP}]].\nWarm coat`] }).then((made) => {
    if (!made.split("\n").some((l) => /Gone\.jpg|this-file-is-not-there/.test(l) && /\blink/i.test(l))) failures.push(`the reply doesn't say the lost file stayed a link: ${made.slice(0, 600)}`);
    return [TRIP, BAGS].map((t) => { const id = new RegExp(`"${t}" \\(note:([0-9A-F-]{36})`).exec(made)?.[1]; if (!id) throw new Error(`"${t}" was not made: ${made.slice(0, 300)}`); return `note:${id}`; }) as [string, string];
  });
  const HIDDEN = `hidden${stamp}`;

  await Promise.all([
    check("rich: every kind of content, edited, undone, redone and rewritten while the phone types (9.2, 11.1, 19.4, 20.1, 20.2, 20.3, 20.5, 20.9, 21.1, 29.1, 29.2, 29.3, 31.3, 35.2, 36.4, 39.8, 42.1, 76.3)", async (expect) => {
      const same = (got: string, want: string, what: string) => expect(got === want, `${what}:${differs(got, want)}`);
      const [trip] = await both();
      // The phone never wrote the note, so it reads what Apple holds, the drawing as strokes.
      const whole = async () => { const [note, svg] = await Promise.all([read(phone, trip), must(phone, "read", { reference: trip, svg: true })]); return { note, svg: /<svg[^]*<\/svg>/.exec(svg)?.[0] ?? "no drawing" }; };
      const before = await whole(), opening = call(phone, "read", { reference: trip, attachments: [...before.note.matchAll(/\(attachment:([0-9A-F-]{36})/g)].map((m) => m[1]!) });
      same(masked(before.note), masked(READ), "it reads differently from the one sent");
      expect(/<text\b[^]*?Tokyo[^]*?<\/text>/.test(before.svg), `the drawing lost its label: ${before.svg.slice(0, 900)}`);
      expect(LONG.split(" ").every((w) => before.svg.includes(w)), `the drawing lost words of its long text: ${before.svg.slice(-900)}`);
      expect(spans(before.svg, "#ff0000", [60, 220, 700, 220]), `the drawing lost the line, its place or color: ${inked(before.svg, "#ff0000").join("").slice(0, 600)}`);
      expect(spans(before.svg, "#0000ff", [560, 50, 640, 130]), `the drawing lost the circle, its place or color: ${inked(before.svg, "#0000ff").join("").slice(0, 600)}`);
      const root = /<svg[^>]*\sink="(\w+)"/.exec(before.svg)?.[1];
      for (const ink of INKS) {
        const own = lines.filter((l) => l.ink === ink).map((l) => inked(before.svg, l.color)[0] ?? "");
        expect(own.every((p) => p && (/\sink="(\w+)"/.exec(p)?.[1] ?? root) === ink), `${ink} lines lost their ink or color: ${own.join("").slice(0, 600)}`);
        expect(new Set(own.map((p) => p.replace(/\s(d|id|stroke|transform)="[^"]*"/g, ""))).size === WEIGHTS.length, `${ink} lines lost their weights: ${own.join("").slice(0, 600)}`);
      }

      const cover = /!\[Cover[^\n]*"small"\)/.exec(before.note)?.[0] ?? "no photo";
      const paper = /!\[Paper\.pdf\]\(attachment:[^)]*\)/.exec(before.note)?.[0] ?? "no PDF";
      const docx = /!\[Demo\.docx\]\(attachment:[^)]*\)/.exec(before.note)?.[0] ?? "no document";
      const paperId = /attachment:([0-9A-F-]{36})/.exec(paper)?.[1];
      const changes: [string, string][] = [
        // The checklist becomes a numbered list, a new file takes an old one's place, and one file stands twice.
        [PACKING, NUMBERED], [docx, `![Icon.png](${ICON})`], ["## Sketch", `![Paper.pdf](attachment:${paperId} "medium")\n## Sketch`],
        ["Tokyo, then Kanazawa", "Tokyo, then Hiroshima"], ["**bold**, *italic*", "bold, *italic*"], ['<mark color="blue">blue', '<mark color="pink">blue'],
        ["- [ ] Power bank", "- [x] Power bank\n- [ ] Sunscreen"], ["| 2 | Asakusa | 58,000 | ==busy== |", "| 2 | Asakusa, Skytree | 61,000 | ==busy== |\n| 2b | Ueno | 0 | slow |"], ["| 3 | Shibuya | 60,000 | loud |\n", ""],
        ["```ts\nconst days = 28;", "```js\nconst days = 14;"], ["hotels = 7 × 38,000 = 266,000", "hotels = 7 × 40,000 = 280,000"], [cover, cover.replace('"small"', '"large"')], [paper, paper.replace(/( "\w+")?\)$/, ' "medium")')], ["[Terms](https://peaam.com/terms.html)", '![Terms](https://peaam.com/terms.html "large")'],
      ];
      const edit = { reference: trip, edits: [...changes.map(([old, fresh]) => ({ old, new: fresh })), { old: '<circle id="sun" cx="600"', new: '<circle id="sun" cx="500"' }] };
      const edited = await must(ai, "edit", edit);
      await must(ai, "edit", edit);
      const after = await whole();
      same(masked(after.note), masked(changes.reduce((note, [old, fresh]) => note.replace(old, () => fresh), before.note)).replace(`(${ICON})`, "(attachment:*)"), "sent twice, more or less than asked changed");
      expect(/!\[Paper\.pdf\]\(attachment:[^)]* "medium"\)/.test(after.note), "the PDF didn't take the medium size");
      // Only the circle's strokes differ, and they moved.
      const others = (svg: string) => strokes(svg).filter((p) => !p.toLowerCase().includes("#0000ff")).map((p) => p.replace(/\sid="[^"]*"/, "")).sort().join("\n");
      expect(others(after.svg) === others(before.svg), `more than the circle changed in the drawing: ${after.svg.slice(-900)}`);
      expect(spans(after.svg, "#0000ff", [460, 50, 540, 130]), `the drawing didn't follow: ${inked(after.svg, "#0000ff").join("").slice(0, 600)}`);
      const files = await opening;
      expect(files.text.includes("Peer-to-Peer Electronic Cash") && /calibre/i.test(files.text) && files.pictures === 2, `its files don't open: ${files.pictures} pictures of 2, ${files.text.slice(0, 200)}`);

      // The user types after an undo, and the undo comes a second time.
      const undo = { reference: trip, restore: undoOf(edited) }, undone = await must(ai, "edit", undo);
      await must(phone, "edit", { reference: trip, edits: [{ old: "+ Dashed item", new: "+ Dashed item\n+ Call hotel" }] });
      await call(ai, "edit", undo);
      const back = await whole();
      same(back.note, before.note.replace("+ Dashed item", "+ Dashed item\n+ Call hotel"), "undo left a difference, or took the typed line");
      expect(back.svg === before.svg, `undo left the drawing different: ${back.svg}`);
      await must(ai, "edit", { reference: trip, restore: undoOf(undone) });
      const [redone, first] = await Promise.all([whole(), read(ai, trip)]);
      same(redone.note, after.note, "redo left a difference");
      expect(redone.svg === after.svg, `redo left the drawing different: ${redone.svg}`);
      same(first, redone.note, "the AI and the phone read different notes");

      // Both write at once, and both land the first time.
      await Promise.all(([[ai, "- Cafe", "- Ai line"], [phone, "+ Dashed item", "+ Phone line"]] as const).map(async ([to, line, added]) => {
        const one = await call(to, "edit", { reference: trip, edits: [{ old: line, new: `${line}\n${added}` }] });
        expect(!one.error, `${added} did not land at once: ${one.text.slice(0, 200)}`);
      }));
      // After one more small edit the AI rewrites from its own old read, without the phone's line.
      await must(ai, "edit", { reference: trip, edits: [{ old: "Towels are at the desk.", new: "Towels are in the room." }] });
      const mine = first.replace("- Cafe", "- Cafe\n- Ai line").replace("Towels are at the desk.", "Towels are in the room.").replace("2. Rest", "2. Sleep");
      // Another chat reads the note in between, the phone's line included.
      const chat = await read(ai, trip);
      expect(chat.includes("+ Phone line"), `what the user typed doesn't reach the AI's next read: ${chat.slice(0, 600)}`);
      await must(ai, "edit", { reference: trip, markdown: mine });
      const typed = mine.replace("+ Dashed item", "+ Dashed item\n+ Phone line");
      same(await read(phone, trip), typed, "after both wrote at once and a rewrite");
      // And once more with a line it carries itself, while the user changes and deletes lines the AI's text still has.
      const ROW = "| 2b | Ueno | 0 | slow |";
      await must(phone, "edit", { reference: trip, edits: [
        { old: "2. Sleep", new: "2. Sleep\n3. Call school" }, { old: "Towels are in the room.", new: "Towels are by the door." },
        { old: "- [x] Power bank\n- [ ] Sunscreen", new: "- [x] Power bank" }, { old: ROW, new: ROW.replace("slow", "brisk") },
      ] });
      // The AI changes the same line and the same cell, and removes the file that stands twice.
      const carried = typed.replace("2. Sleep", "2. Sleep\n3. Call school").replace("Nakamise street", "Nakamise").replace("Towels are in the room.", "Towels are on the bed.")
        .replace(ROW, ROW.replace("slow", "sleepy")).replace(/!\[Paper\.pdf\]\(attachment:[^)]*\)\n/, "");
      const told = await must(ai, "edit", { reference: trip, markdown: carried });
      const merged = carried.replace("Towels are on the bed.", "Towels are by the door.").replace("\n- [ ] Sunscreen", "").replace(ROW.replace("slow", "sleepy"), ROW.replace("slow", "brisk"));
      same(await read(phone, trip), merged, "a rewrite over what the user just changed and deleted");
      for (const text of ["by the door", "on the bed", "brisk", "sleepy"]) expect(told.includes(text), `the reply doesn't show both texts, "${text}" is missing: ${told.slice(0, 600)}`);

      // The user changes a word in the drawing, and the AI finds the note and the file by it.
      await must(phone, "edit", { reference: trip, edits: [{ old: ">Tokyo</text>", new: ">Zanzibar</text>" }] });
      const { text: found } = await call(ai, "search", { query: "zanzibar", folder: HOME, after: today });
      // The query is lower case, so the capital comes from the file's words.
      expect(found.includes(trip) && found.includes("Zanzibar") && /drawing/i.test(found), `the word changed in the drawing is not found, or the file not named: ${found.slice(0, 600)}`);
    }),
    check("linked: deleted with its folder, brought back, then closed in a private folder (11.2, 43.7, 46.2, 47.2)", async (expect) => {
      const [, bags] = await both(), gone = `${HOME} gone`; // beside it, since Notes nests 5 deep
      const before = await read(ai, bags);
      // One of the two isn't there: the other still goes, and the log names neither.
      const part = await call(ai, "move", { references: [bags, `${WORD} nowhere`], folder: `${gone}/Inner` });
      expect(part.text.split("\n").some((l) => l.includes(`${WORD} nowhere`) && /\b(not|no|nothing)\b|n't/i.test(l)), `the reply doesn't say which note wasn't moved: ${part.text.slice(0, 300)}`);
      expect((await must(ai, "search", { folder: `${gone}/Inner` })).includes(bags), "the other note didn't move");
      // The one that failed is finished.
      await must(ai, "create", { folder: HOME, markdown: `# ${WORD} nowhere` });
      await must(ai, "move", { reference: `${WORD} nowhere`, folder: `${gone}/Inner` });
      await must(ai, "delete", { reference: gone });
      expect((await call(ai, "search", { folder: gone })).error, "the deleted folder is still there");
      await must(ai, "move", { reference: bags, folder: `${HOME}/Back` });
      const back = await read(phone, bags);
      expect(back === before, `it came back changed:${differs(back, before)}`);

      // Deleted by the user, it is theirs to bring back.
      await must(phone, "delete", { reference: bags });
      const undeleted = await call(ai, "move", { reference: bags, folder: `${HOME}/Back` });
      expect(undeleted.error && /Recently Deleted/i.test(undeleted.text), `the reply to bringing back the user's deletion doesn't refuse and say where: ${undeleted.text.slice(0, 300)}`);
      expect(!(await must(ai, "search", { folder: `${HOME}/Back` })).includes(bags), "the AI brought back what the user deleted");
      await must(phone, "move", { reference: bags, folder: `${HOME}/Back` });

      await must(ai, "delete", { reference: bags });
      await call(ai, "delete", { reference: bags });
      await must(phone, "move", { reference: bags, folder: `${HOME}/Private` });
      await must(phone, "edit", { reference: bags, edits: [{ new: HIDDEN }] });
      await closedTo(expect, bags, [
        ["search", { query: BAGS }], ["search", { query: HIDDEN }], ["search", { related: bags }], ["search", { folder: `${HOME}/Private` }],
        ["read", { reference: bags }], ["read", { reference: BAGS }], ["read", { reference: bags, history: true }],
        ["edit", { reference: bags, edits: [{ new: "Written" }] }], ["move", { reference: bags, folder: HOME }], ["delete", { reference: bags }],
      ]);
      expect(await read(phone, bags) === `${before}\n${HIDDEN}`, "it changed while closed");
    }),
    // Its own service is stopped right after it answered the new note, and again while it edits.
    check("cut: a service that stops mid-write, then takes a file from the rich note (36.2, 58.2, 58.6)", async (expect) => {
      const title = `${WORD} cut`, create = { folder: HOME, markdown: `# ${title}\nStart` };
      let running = first;
      const restart = async () => { running = await serve(cutData, cutPort); logs.push(running.said); };
      const made = await must(stopping, "create", create), note = notesIn(made)[0]!;
      await running.stop();
      await restart();
      // The next call sends what the stop cut off.
      await saved(stopping, note);
      let want = `# ${title}\nStart`, edit = {}, early = true;
      // A stop that came after Apple had the change proves nothing, so it is tried again.
      for (let i = 1; i <= 3 && early; i++) {
        const added = `Edit ${i} ends`;
        edit = { reference: note, edits: [{ new: added }] };
        await must(stopping, "edit", edit);
        await running.stop();
        early = (await read(phone, note)).includes(added);
        await restart();
        await saved(stopping, note);
        want += `\n${added}`;
        const now = await read(phone, note);
        expect(now === want, `after the restart it reads: ${now}`);
      }
      expect(!early, "every stop came after Apple had the change, so the restart proved nothing");
      // Sent again by the AI, each is still there once.
      await must(stopping, "create", create);
      await must(stopping, "edit", edit);
      await saved(stopping, note);
      const [now, listed] = await Promise.all([read(phone, note), must(phone, "search", { folder: HOME })]);
      expect(now === want, `sent again, it reads: ${now}`);
      const copies = notesIn(listed.split("\n").filter((l) => l.includes(title)).join("\n")).length;
      expect(copies === 1, `it is there ${copies} times`);
      // The rich note's PDF goes into this note too.
      const [trip] = await both(), paper = /!\[Paper\.pdf\]\(attachment:([0-9A-F-]{36})/;
      const source = paper.exec(await read(phone, trip))?.[1];
      await must(ai, "edit", { reference: note, edits: [{ new: `![Paper.pdf](attachment:${source})` }] });
      const [copied, holds] = await Promise.all([read(phone, note), read(phone, trip)]), id = paper.exec(copied)?.[1];
      expect(copied.startsWith(want) && !!id && paper.test(holds), `the two notes don't both hold the file: ${copied}`);
      const opened = id ? (await call(phone, "read", { reference: note, attachments: [id] })).text : "";
      expect(opened.includes("Peer-to-Peer Electronic Cash"), `the copy doesn't open: ${opened.slice(0, 300)}`);
    }),
  ]);
  await check("together: renamed, moved and found, stored as a device stores it, and the private one still closed (8.2, 20.13, 20.14, 20.15, 25.1, 25.4, 34.8)", async (expect) => {
    const [trip, bags] = await both();
    const was = await read(phone, bags);
    await must(ai, "move", { reference: trip, name: `${TRIP} moved`, folder: `${HOME}/Moved` });
    const unedited = await read(phone, trip), refused = await call(ai, "edit", { reference: trip, edits: [{ old: `${WORD} nothing`, new: "Cafe" }] });
    expect(refused.text.includes(`${WORD} nothing`), `the reply to an edit of missing text doesn't name it: ${refused.text.slice(0, 300)}`);
    expect(await read(phone, trip) === unedited, "an edit of missing text changed the note");
    // The AI tries the closed note while the phone looks at what it moved.
    await Promise.all([
      closedTo(expect, bags, [["read", { references: [trip, bags], attachments: false }], ["edit", { reference: trip, edits: [{ new: `[[${BAGS}|${bags}]]` }] }], ["delete", { reference: HOME }]]),
      ...[{ query: "skytree" }, { query: "hiroshma" }, { query: "#coretrip" }, { type: "pdf" }, { query: "phrases" }].map(async (q) => { const { text } = await call(phone, "search", { ...q, folder: `${HOME}/Moved` }); expect(text.includes(trip), `a search on the phone for ${JSON.stringify(q)} misses it: ${text.slice(0, 200)}`); }),
    ]);
    // The folder that holds the private one stays, and so does the closed note, but for the name in its link.
    expect((await must(phone, "search", { folder: `${HOME}/Private` })).includes(bags), "the private note left its folder");
    const link = await read(phone, bags), wanted = was.replace(`[[${TRIP}|${trip}]]`, `[[${TRIP} moved|${trip}]]`);
    expect(link === wanted, `the closed note reads differently:${differs(link, wanted)}`);
    // Both notes as Apple stores them, past what Peaam shows from its own index.
    const apple = await AppleClient.load(account), records = await apple.lookup([bags.slice(5), trip.slice(5)]);
    const body = (note: string) => Buffer.from(String(records.find((r) => r.recordName === note.slice(5))?.fields.TextDataEncrypted?.value), "base64");
    const embeds = async (note: string) => apple.lookup((decodeNoteEmbedSlots(decodeNoteString(body(note))) ?? []).flatMap((s) => (s.kind === "attachment" ? [s.ref.attachmentIdentifier] : [])));
    const [linked, held] = await Promise.all([embeds(bags), embeds(trip)]);
    const tokens = (of: typeof held) => of.map((r) => ["TokenContentIdentifierEncrypted", "AltTextEncrypted"].map((f) => Buffer.from(String(r.fields[f]?.value ?? ""), "base64").toString()) as [string, string]);
    const stored = tokens(linked), alt = stored.find(([token]) => token.startsWith(`applenotes:note/${trip.slice(5).toLowerCase()}`))?.[1];
    expect(!!alt?.includes(`${TRIP} moved`), `the link Apple stores doesn't point at the note under its new name: ${JSON.stringify(stored)}`);
    // Real tags, upper case and without accents, so #café and #cafe are one.
    const tags = tokens(held);
    for (const [tag, token] of [["#coretrip", "CORETRIP"], ["#café", "CAFE"], ["#cafe", "CAFE"]]) expect(tags.some(([t, a]) => a === tag && t === token), `Apple holds no tag ${tag} as ${token}: ${JSON.stringify(tags)}`);
    // Full size: what Apple holds is the file at its address, byte for byte.
    const media = await apple.lookup(held.flatMap((r) => { const ref = r.fields.Media?.value as { recordName?: string } | undefined; return ref?.recordName ? [ref.recordName] : []; }));
    const bytes = async (url: string) => Buffer.from(await (await fetch(url, { signal: AbortSignal.timeout(10_000) })).arrayBuffer());
    const kept = await Promise.all(media.flatMap((r) => Object.values(r.fields).flatMap((f) => { const url = (f.value as { downloadURL?: string } | undefined)?.downloadURL; return url ? [bytes(url.replace("${f}", "file"))] : []; })));
    for (const url of [SOUND, PDF]) { const sent = await bytes(url); expect(kept.some((k) => k.equals(sent)), `Apple doesn't hold ${url} whole: ${kept.map((k) => k.length).join(", ")} bytes for ${sent.length}`); }
    // Deleted by the user from the private folder, it stays theirs.
    await must(phone, "delete", { reference: bags });
    const moved = await call(ai, "move", { reference: bags, folder: HOME }), now = await call(ai, "read", { reference: bags });
    expect(moved.error && now.error && !now.text.includes(HIDDEN), `the AI brought it back and reads it: ${now.text.slice(0, 200)}`);
    // Each line and style of the rich note is one the note made by hand on a device has.
    const device = join(from, "device-note.json");
    if (!existsSync(device)) return console.log("skip  the comparison with a device's note: data/device-note.json is not there");
    const looks = (note: Buffer) => {
      const doc = parseNoteDocument(new Uint8Array(decompressNoteDocument(note))), lines = new Map<string, string>(), letters = new Set<string>();
      let at = 0, start = true;
      for (const run of doc.attributeRuns) {
        const p = run.paragraphStyle;
        for (let i = 0; i < run.length; i++, at++) {
          const c = doc.text[at]!;
          // A device styles a line by its first character.
          // The device's note has no plain line indented other than by tabs, so a plain line's indent isn't compared.
          // A plain line stores no style, and reads as 0 like a title.
          const style = p && Object.hasOwn(p, "style") ? p.style : "body";
          if (start && c !== "\n") lines.set(JSON.stringify([style, style === "body" ? 0 : p?.indent || 0, p?.blockQuoteLevel || 0, !!p?.todo]), doc.text.slice(at).split("\n")[0]!);
          start = c === "\n";
        }
        for (const [key, value] of Object.entries({ fontHints: run.fontHints, underline: run.underline, strikethrough: run.strikethrough, emphasis: run.emphasis })) if (value) letters.add(`${key} ${value}`);
      }
      return { lines, letters };
    };
    const hand = looks(Buffer.from(JSON.parse(readFileSync(device, "utf8")).record.fields.TextDataEncrypted.value, "base64")), own = looks(body(trip));
    const strange = [...[...own.lines].filter(([kind]) => !hand.lines.has(kind)).map(([kind, line]) => `${kind} on "${line}"`), ...[...own.letters].filter((l) => !hand.letters.has(l))];
    expect(!strange.length, `Apple holds styles a device's note doesn't have: ${strange.join(", ")}`);
    for (const color of [1, 2, 3, 4, 5]) expect(own.letters.has(`emphasis ${color}`), `highlight color ${color} is not stored`);
  });
  // After the others, as it changes the rich note's drawing. The phone's service stands in for the user's pencil.
  await Promise.all([check("rich: the user draws while the AI edits that drawing (41.3)", async (expect) => {
    const [trip] = await both(), line = '<path id="mine" d="M80 260 L420 260" fill="none" stroke="#222222"/>';
    const svgOf = async (to: Client) => /<svg[^]*<\/svg>/.exec(await must(to, "read", { reference: trip, svg: true }))?.[0] ?? "no drawing";
    const seen = await svgOf(ai);
    await must(phone, "edit", { reference: trip, edits: [{ old: "</svg>", new: `${line}\n</svg>` }] });
    // The AI changes the drawing as it read it, without the user's line.
    const reply = await call(ai, "edit", { reference: trip, edits: [{ old: seen, new: seen.replace(/(<circle id="sun" cx=")\d+/, "$1300") }] });
    expect(reply.error, `the AI's edit is not refused: ${reply.text.slice(0, 300)}`);
    expect(/draw|svg/i.test(reply.text), `the reply doesn't tell the AI about the drawing: ${reply.text.slice(0, 300)}`);
    const now = await svgOf(phone);
    expect(now.includes('d="M80 260 L420 260"'), `the user's line is gone: ${now.slice(-900)}`);
    expect(!now.includes('cx="300"'), `the refused edit landed: ${now.slice(-900)}`);
  }), check("together: its folder renamed and moved, and the note found under both new names (7.8, 43.1)", async (expect) => {
    const [trip] = await both(), folder = `${HOME}/Back/Renamed`;
    await must(ai, "move", { reference: `${HOME}/Moved`, folder: `${HOME}/Back`, name: "Renamed" });
    await Bun.sleep(1000);
    const inside = await must(phone, "search", { folder });
    expect(inside.includes(trip), `the note didn't stay in its folder: ${inside.slice(0, 300)}`);
    const found = await must(ai, "search", { query: `${TRIP} moved` });
    expect(found.includes(trip) && found.includes(`${TRIP} moved`) && found.includes("Renamed"), `the note renamed and moved is not found under its new name and place: ${found.slice(0, 600)}`);
  })]);
  await Bun.sleep(50);
  // Titles, body text, cells, labels and file names.
  const written = [WORD, `hidden${stamp}`, "Kanazawa", "Soak before", "Towels are", "Сніданок", "Nakamise", "Passports", "Asakusa", "coretrip", "Tokyo", "Zanzibar", "Paper.pdf", "Phrases.ogg", "Demo.docx", "this-file-is-not-there", "Warm coat", "Call hotel", "Call school", "Ai line", "Phone line", "Edit 1 ends", "Wool pair", "Nara", "by the door", "on the bed", "Купити"];
  const told = logs.flat().join("").split("\n").filter((l) => written.some((w) => l.includes(w)));
  if (told.length) failures.push(`the log holds a title or text: ${told.slice(0, 3).join("\n")}`);
} catch (e) { failures.push(`stopped, ${e instanceof Error ? e.message : e}`); }
finish();
