// What the user does on a phone while the AI works, a service that stops mid-write, and notes that must stay closed. Real Apple Notes. Run: bun run check:devices
// Two services run on copies of data/, each with its own database: one serves the AI, the other writes as a phone would, with nothing in common but Apple. The copies hold the Apple sign-in, so they go when the run ends.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";

const root = join(import.meta.dir, ".."), from = process.env.DATA_DIR ?? join(root, "data"), base = mkdtempSync(join(tmpdir(), "peaam-devices-"));
const servers: Bun.Subprocess[] = [];
process.on("exit", () => { servers.forEach((s) => s.kill()); rmSync(base, { recursive: true, force: true }); });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(1));
function copy(name: string) {
  const dir = join(base, name), db = new Database(join(from, "app.db"));
  mkdirSync(dir, { mode: 0o700 });
  db.run("VACUUM INTO ?", [join(dir, "app.db")]);
  db.close();
  if (!process.env.DATA_KEY) copyFileSync(join(from, "dev.key"), join(dir, "dev.key"));
  return dir;
}
const [aiData, phoneData] = [copy("ai"), copy("phone")];
// A phone writes under an identity of its own, knows none of the AI's notes on versions, and sees Recently Deleted.
const phoneDb = new Database(join(phoneData, "app.db"));
phoneDb.run("DELETE FROM meta WHERE key = 'replica_id'");
phoneDb.run("DELETE FROM kept WHERE key LIKE '%:%'");
phoneDb.run("INSERT OR REPLACE INTO grants (account_id, folder_id, include_children) SELECT id, 'TrashFolder-CloudKit', 1 FROM accounts");
phoneDb.close();

process.env.DATA_DIR = aiData;
const { sign } = await import("../src/crypto"), { bearerAccountId } = await import("../src/oauth"), { grants } = await import("../src/store");
const { loadIndex } = await import("../src/core/index"), { allowedFolders, folderTree, grantsFromSelection } = await import("../src/core/scope");
const headers = { Authorization: `Bearer ${sign("dev-mcp")}` };

async function serve(dir: string, port: number) {
  const child = Bun.spawn(["bun", "src/server.ts"], { cwd: root, env: { ...process.env, DATA_DIR: dir, PORT: String(port), BASE_URL: `http://localhost:${port}` }, stdout: "pipe", stderr: "pipe" });
  servers.push(child);
  const said: string[] = [];
  for (const stream of [child.stdout, child.stderr]) void (async () => { for await (const part of stream) said.push(Buffer.from(part).toString()); })().catch(() => {});
  while (!(await fetch(`http://localhost:${port}/healthz`).catch(() => null))?.ok) { if (child.exitCode !== null) throw new Error(said.join("")); await Bun.sleep(30); }
  return { said, stop: async () => { child.kill("SIGKILL"); await child.exited; } };
}
const connected = async (port: number) => { const to = new Client({ name: "devices", version }); await to.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${port}/mcp`), { requestInit: { headers } })); return to; };
const free = () => { const s = Bun.serve({ port: 0, fetch: () => new Response() }), { port } = s; s.stop(true); return port!; };
const aiPort = free(), phonePort = free();
let service = await serve(aiData, aiPort);
await serve(phoneData, phonePort);
const logs = [service.said];
const [ai, phone] = await Promise.all([connected(aiPort), connected(phonePort)]);

const stamp = new Date().toISOString().slice(5, 19).replace(/\D/g, ""), HOME = `Projects/Peaam test/Devices ${stamp}`;
// Stands in every title and text here, and in no log line.
const WORD = `Quokka${stamp}`;
let calls = 0;
type Reply = { text: string; error: boolean };
async function call(to: Client, name: string, args: Record<string, unknown>): Promise<Reply> {
  calls++;
  const { content, isError } = await to.callTool({ name, arguments: args }) as { content: { text?: string }[]; isError?: boolean };
  const text = content.map((c) => c.text ?? "").join("\n");
  // A phone shows a change once Apple has it, and a search waits for that. A read would count as the AI seeing the note.
  if (text.includes("Apple is saving this now")) await to.callTool({ name: "search", arguments: { query: "saved" } });
  return { text, error: !!isError };
}
async function must(to: Client, name: string, args: Record<string, unknown>) {
  let reply = await call(to, name, args);
  // As the reply asks when Apple stays silent.
  if (reply.text.includes("Send the same call again")) reply = await call(to, name, args);
  if (reply.error) throw new Error(`${name} was refused: ${reply.text.slice(0, 300)}`);
  return reply.text;
}
const idIn = (text: string) => /note:[0-9A-F-]{36}/.exec(text)![0];
/** The note alone: from its title to what the reply adds after it. A service trusts its last sync for a second, so the other's change is given that long. */
const read = async (to: Client, reference: string) => { await Bun.sleep(1000); const ask = () => must(to, "read", { reference, attachments: false }); let text = await ask(); if (text.includes("Apple hasn't sent the latest changes yet")) text = await ask(); return text.slice(Math.max(0, text.search(/^# /m))).split(/\n+---\n|\n+In your next turn, /)[0]!.trimEnd(); };
const times = (note: string, line: string) => note.split("\n").filter((l) => l.includes(line)).length;
const make = async (name: string, lines: string, folder = HOME) => idIn(await must(ai, "create", { folder, markdown: `# ${WORD} ${name}\n${lines}` }));

const failures: string[] = [];
/** One check with its notes. Checks run side by side, since each has its own. */
async function check(name: string, run: (expect: (ok: boolean, what: string) => void) => Promise<void>) {
  const began = performance.now(), wrong: string[] = [];
  await run((ok, what) => { if (!ok) wrong.push(what); }).catch((e) => wrong.push(`stopped, ${e instanceof Error ? e.message : e}`));
  console.log(`${wrong.length ? "FAIL" : "pass"}  ${name}  ${((performance.now() - began) / 1000).toFixed(1)} s`);
  failures.push(...wrong.map((w) => `${name}: ${w}`));
}

// After a release that stores things in a new way, both first read every note from Apple again.
const whole = (dir: string) => { const db = new Database(join(dir, "app.db"), { readonly: true }); try { return !!db.query<{ complete: number }, []>("SELECT complete FROM idx_sync").get()?.complete; } finally { db.close(); } };
await Promise.all(([[ai, aiData], [phone, phoneData]] as const).map(async ([to, dir]) => { for (let i = 0; !whole(dir); i++) { if (i === 300) throw new Error("Apple took over 5 minutes to give all notes."); await call(to, "search", {}); await Bun.sleep(1000); } }));

const started = performance.now();
try {
  // Closed and Private are unticked for the AI, as the user does in Settings. The phone sees both.
  const HIDDEN = `hidden${stamp}`, secret = await make("secret", HIDDEN, `${HOME}/Closed`);
  await must(ai, "create", { folder: `${HOME}/Private` });
  const account = bearerAccountId(new Request("http://localhost", { headers }))!, index = loadIndex(account), ticked = allowedFolders(account, index);
  const closed = [...index.folders.values()].filter((f) => ["Closed", "Private"].includes(f.title) && index.folders.get(f.parentId ?? "")?.title === `Devices ${stamp}`);
  if (closed.length !== 2) throw new Error("The folders to untick aren't there.");
  closed.forEach((f) => ticked.delete(f.id));
  grants.replace(account, grantsFromSelection(account, index, folderTree(index), ticked));

  await Promise.all([
    check("a line typed on the phone survives an AI's rewrite", async (expect) => {
      const note = await make("typed", "- [ ] Passports\n- [ ] Tickets\nWarm coat"), first = await read(ai, note);
      await must(phone, "edit", { reference: note, edits: [{ new: "Call bank" }] });
      await must(ai, "edit", { reference: note, edits: [{ old: "- [ ] Passports", new: "- [x] Passports" }] });
      await must(ai, "edit", { reference: note, markdown: first.replace("Warm coat", "Light coat") });
      const now = await read(phone, note);
      expect(times(now, "Call bank") === 1, `the typed line is gone: ${now}`);
      expect(times(now, "Light coat") === 1 && !now.includes("Warm coat"), `the rewrite is missing: ${now}`);
    }),
    check("a rewrite that carries the typed line keeps it once", async (expect) => {
      const note = await make("carried", "Alpha\nBeta");
      await must(phone, "edit", { reference: note, edits: [{ new: "Call school" }] });
      await must(ai, "edit", { reference: note, edits: [{ old: "Alpha", new: "Alpha 2" }] });
      await must(ai, "edit", { reference: note, markdown: `# ${WORD} carried\nAlpha 2\nBeta 2\nCall school` });
      const now = await read(phone, note);
      expect(now === `# ${WORD} carried\nAlpha 2\nBeta 2\nCall school`, `it reads: ${now}`);
    }),
    check("a line typed on the phone survives an undo sent twice", async (expect) => {
      const note = await make("undone", "Lunch at noon"), edited = await must(ai, "edit", { reference: note, edits: [{ old: "noon", new: "one" }] });
      const undo = { reference: note, restore: /to undo: (\S+)\. /.exec(edited)![1] };
      await must(ai, "edit", undo);
      await must(phone, "edit", { reference: note, edits: [{ new: "Call hotel" }] });
      await call(ai, "edit", undo);
      const now = await read(phone, note);
      expect(times(now, "Lunch at noon") === 1, `the undo is missing: ${now}`);
      expect(times(now, "Call hotel") === 1, `the typed line is gone: ${now}`);
    }),
    check("two services write one note at once, each change lands once", async (expect) => {
      const note = await make("shared", "Alpha\nBeta\nGamma"), want: string[] = [], again: string[] = [];
      for (let round = 0; round < 3; round++) {
        const [mine, theirs] = [`Ai ${round}`, `Phone ${round}`];
        want.push(mine, theirs);
        // Both answer that it landed, or one says it didn't and is sent again.
        await Promise.all(([[ai, "Alpha", mine], [phone, "Gamma", theirs]] as const).map(async ([to, line, added]) => { const edit = { reference: note, edits: [{ old: line, new: `${line}\n${added}` }] }; const first = await call(to, "edit", edit); if (first.error) { again.push(`${added}: ${first.text.slice(0, 200)}`); await must(to, "edit", edit); } }));
      }
      const [a, b] = await Promise.all([read(ai, note), read(phone, note)]);
      expect(a === b, `the two read different notes:\n${a}\n---\n${b}`);
      for (const line of ["Alpha", "Beta", "Gamma", ...want]) expect(times(a, line) === 1, `"${line}" is there ${times(a, line)} times: ${a}\nSent again after: ${again.join("; ") || "nothing"}`);
    }),
    check("an unshared note stays closed to every tool", async (expect) => {
      const own = await make("own", "Open line"), title = `${WORD} secret`, before = await read(phone, secret);
      const asks: [string, Record<string, unknown>][] = [
        ["search", { query: title }], ["search", { query: HIDDEN }], ["search", { related: secret }], ["search", { folder: `${HOME}/Closed` }],
        ["read", { reference: secret }], ["read", { reference: title }], ["read", { reference: secret, history: true }], ["read", { references: [own, secret] }],
        ["edit", { reference: secret, edits: [{ new: "Written" }] }], ["edit", { reference: own, edits: [{ new: `[[${title}|${secret}]]` }] }],
        ["move", { reference: secret, folder: HOME }], ["delete", { reference: secret }], ["delete", { reference: HOME }],
      ];
      const replies = await Promise.all(asks.map(async ([name, args]) => [JSON.stringify([name, args]), await call(ai, name, args)] as const));
      for (const [ask, { text }] of replies) expect(!text.replaceAll(`"${HIDDEN}"`, "").includes(HIDDEN), `${ask} shows it: ${text.slice(0, 300)}`);
      for (const [ask, { error }] of replies.slice(4).filter(([ask]) => ask.includes(`"reference":"${secret}`))) expect(error, `${ask} is not refused`);
      expect(await read(phone, secret) === before, "it changed");
      expect((await read(ai, own)).includes("Open line"), "the note beside it is gone");
    }),
    check("a note the AI deleted comes back to where the AI puts it", async (expect) => {
      const note = await make("back", "Plain line");
      await must(ai, "delete", { reference: note });
      await must(ai, "delete", { reference: note }).catch(() => {});
      await must(ai, "move", { reference: note, folder: HOME });
      expect((await read(ai, note)).includes("Plain line"), "it reads differently");
    }),
    check("a note the user took back into a private folder stays private", async (expect) => {
      const note = await make("taken", "Plain line"), private_ = `private${stamp}`;
      await must(ai, "delete", { reference: note });
      await must(phone, "move", { reference: note, folder: `${HOME}/Private` });
      await must(phone, "edit", { reference: note, edits: [{ new: private_ }] });
      expect((await call(ai, "read", { reference: note })).error, "it opens in the private folder");
      await must(phone, "delete", { reference: note });
      const moved = await call(ai, "move", { reference: note, folder: HOME }), now = await call(ai, "read", { reference: note });
      expect(moved.error && now.error && !now.text.includes(private_), `the AI brought it back and reads it: ${now.text.slice(0, 200)}`);
    }),
    check("a deleted folder's notes all come back", async (expect) => {
      const gone = `${HOME} gone`; // beside it, since Notes nests 5 deep
      const notes = [await make("one", "First", gone), await make("two", "Second", `${gone}/Inner`), await make("three", "Third", `${gone}/Inner`)], before = await Promise.all(notes.map((n) => read(ai, n)));
      await must(ai, "delete", { reference: gone });
      expect((await call(ai, "search", { folder: gone })).error, "the folder is still there");
      await must(ai, "move", { references: notes, folder: `${HOME}/Back` });
      const after = await Promise.all(notes.map((n) => read(phone, n)));
      after.forEach((n, i) => expect(n === before[i], `a note came back changed: ${n}`));
    }),
    check("no title or text reaches the log, also when one note of several fails", async (expect) => {
      const note = await make("logged", "Line");
      await call(ai, "move", { references: [note, `${WORD} nowhere`], folder: `${HOME}/Logged` });
      await call(ai, "edit", { reference: note, edits: [{ old: `${WORD} nothing`, new: WORD }] });
      await Bun.sleep(50);
      const lines = logs.flat().join("").split("\n").filter((l) => l.includes(WORD));
      expect(!lines.length, `the log holds: ${lines.slice(0, 3).join("\n")}`);
    }),
  ]);

  // Alone and last: it stops the AI's service at different moments of a write, starts it again and sends the same call.
  await check("a write cut off by a stop, sent again, is there once and whole", async (expect) => {
    const note = await make("cut", "Start"), made: string[] = [];
    for (const [i, ms] of [60, 250, 450, 700].entries()) {
      const edit = { reference: note, edits: [{ new: `Edit ${i} ends` }] }, title = `${WORD} made ${i}`, create = { folder: HOME, markdown: `# ${title}\nBody ${i} ends` };
      const cut = [call(ai, "edit", edit), call(ai, "create", create)].map((c) => c.catch(() => null));
      await Bun.sleep(ms);
      await service.stop();
      await Promise.all(cut);
      service = await serve(aiData, aiPort);
      logs.push(service.said);
      const [, again] = await Promise.all([must(ai, "edit", edit), must(ai, "create", create)]);
      made.push(title);
      const [now, copy] = await Promise.all([read(phone, note), read(phone, idIn(again))]);
      for (let k = 0; k <= i; k++) expect(times(now, `Edit ${k} ends`) === 1, `stopped after ${ms} ms, edit ${k} is there ${times(now, `Edit ${k} ends`)} times`);
      expect(copy === `# ${title}\nBody ${i} ends`, `stopped after ${ms} ms, the new note reads: ${copy}`);
    }
    const listed = await must(phone, "search", { folder: HOME, type: "note" }).catch(() => must(phone, "search", { folder: HOME }));
    for (const title of made) expect(listed.split(`${title} (note:`).length === 2, `"${title}" is there ${listed.split(`${title} (note:`).length - 1} times`);
  });
} catch (e) {
  failures.push(`stopped, ${e instanceof Error ? e.message : e}`);
} finally {
  for (const folder of [HOME, `${HOME} gone`]) await call(phone, "delete", { reference: folder }).then((r) => { if (r.error && !r.text.includes("called")) console.log(`${folder} stays: ${r.text.slice(0, 200)}`); }, () => {});
}
await Promise.all([ai.close(), phone.close()]);
console.log(`${failures.length ? `\n${failures.join("\n")}\n\n${failures.length} failed` : "Everything holds"} in ${calls} calls and ${Math.round((performance.now() - started) / 1000)} s.`);
process.exit(failures.length ? 1 : 0);
