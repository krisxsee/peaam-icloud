// Runs chat tests: the user's sentences go to a model in Claude Code headless with Peaam's tools, and a script judges. Run: bun run chat [ids] [--model haiku] [--runs 10] [--jobs 6] [--dry]
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cases, Result, services, World, type Case, type Services, type Turn } from "./harness";

const { values: opt, positionals: ids } = parseArgs({ allowPositionals: true, options: { model: { type: "string", default: "fable" }, runs: { type: "string", default: "1" }, jobs: { type: "string", default: "6" }, dry: { type: "boolean" }, from: { type: "string" }, out: { type: "string" } } });
for (const file of readdirSync(join(import.meta.dir, "cases")).sort()) await import(join(import.meta.dir, "cases", file));
const wanted = cases.filter((c) => !ids.length || c.rows.split(" ").some((r) => ids.includes(r)));
if (ids.length && !wanted.length) throw new Error(`No case has row ${ids.join(", ")}`);
const cwd = mkdtempSync(join(tmpdir(), "peaam-chat-cwd-"));
const builtIn = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDECODE$|CLAUDE_CODE_(?!OAUTH)|CLAUDE_AGENT|DATA_)/.test(k)));
type Usage = { input: number; output: number; cached: number; usd: number; model: string };

/** One chat: the model in one process, each turn sent once the reply before it has ended. */
async function chat(w: World, c: Case, usage: Usage): Promise<string[]> {
  const config = JSON.stringify({ mcpServers: { peaam: { type: "http", url: w.url, headers: { Authorization: `Bearer ${w.token}` } } } });
  const system = ["You are a helpful assistant.", c.system].filter(Boolean).join(" ");
  const child = Bun.spawn(["claude", "-p", "--model", opt.model!, "--system-prompt", system, "--mcp-config", config, "--strict-mcp-config", "--tools", "", "--allowedTools", "mcp__peaam", "--setting-sources", "", "--disable-slash-commands", "--no-session-persistence", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"], { cwd, env: { ...builtIn, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), 600_000), replies: string[] = [], turns: Turn[] = [...c.say];
  const send = async () => {
    const t = turns.shift()!, turn = typeof t === "string" ? { say: t } : t;
    w.turn = replies.length;
    if (turn.before) { await turn.before(w); await Bun.sleep(1100); }
    const content = turn.image ? [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: turn.image } }, { type: "text", text: turn.say }] : turn.say;
    child.stdin.write(`${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`);
    await child.stdin.flush();
  };
  try {
    await send();
    let rest = "";
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === "system" && event.subtype === "init") { usage.model = event.model; if (!event.tools.some((t: string) => t.startsWith("mcp__peaam__"))) throw new Error(`Peaam's tools did not load: ${JSON.stringify(event.mcp_servers)}`); }
        if (event.type !== "result") continue;
        if (event.is_error) throw new Error(`model: ${event.result ?? event.subtype}`);
        replies.push(event.result ?? "");
        const u = event.usage ?? {};
        usage.input += (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0); usage.cached += u.cache_read_input_tokens ?? 0; usage.output += u.output_tokens ?? 0; usage.usd = event.total_cost_usd ?? usage.usd;
        if (turns.length) await send(); else child.stdin.end();
      }
    }
    if (replies.length < c.say.length) throw new Error(`model stopped after ${replies.length} replies: ${await new Response(child.stderr).text()}`);
    return replies;
  } finally { clearTimeout(timer); child.kill(); }
}

/** Rules every chat is held to, whatever the case asks. */
function everywhere(r: Result, c: Case) {
  const failed = r.calls.filter((x) => x.failed);
  r.ok(failed.length <= (c.fails ?? 0), `failed calls: ${failed.map((x) => `${x.tool}: ${x.reply.slice(0, 160)}`).join(" | ")}`);
  if (c.calls !== undefined) r.ok(r.calls.length <= c.calls, `${r.calls.length} calls, ${c.calls} needed`);
  for (let turn = 0; turn < r.replies.length; turn++) {
    const of = r.calls.filter((x) => x.turn === turn), last = of.findLastIndex((x) => ["create", "edit", "move", "delete"].includes(x.tool) && !x.failed);
    // Where another writer cuts in, reading again is part of the job.
    r.ok(c.hook || last < 0 || !of.slice(last + 1).some((x) => x.tool === "search" || x.tool === "read"), "a call made only to check after the last change (50.5)");
    const writes = of.filter((x) => !x.failed && ["create", "edit"].includes(x.tool)).map((x) => JSON.stringify([x.tool, x.args]));
    r.ok(new Set(writes).size === writes.length, "the same write sent twice (50.5)");
  }
  r.ok(!/\b(note|folder|attachment):[0-9A-F]{8}-|\d{4}-\d\d-\d\dT\d\d:\d\d|mcp__|```/i.test(r.replies.join("\n")), "the reply shows ids, times or code (76.4)");
}

async function run(s: Services, c: Case) {
  const usage: Usage = { input: 0, output: 0, cached: 0, usd: 0, model: opt.model! }, started = performance.now();
  const w = new World(s, c.email);
  let replies: string[] = [], failures: string[];
  try {
    await c.seed?.(w);
    w.before = await w.all();
    await c.start?.(w);
    w.hook = c.hook && { ...c.hook };
    const at = performance.now();
    if (!opt.dry) replies = await chat(w, c, usage);
    const seconds = (performance.now() - at) / 1000, r = new Result(w, replies, await w.all());
    await c.check(r);
    if (!opt.dry) everywhere(r, c);
    failures = r.failures;
    return { rows: c.rows, title: c.title, pass: !failures.length, failures, seconds: Math.round(seconds * 10) / 10, total: Math.round((performance.now() - started) / 100) / 10, calls: w.calls.map((x) => `${x.tool}${x.failed ? "(refused)" : ""}`), replies, args: w.calls.map((x) => ({ tool: x.tool, args: x.args })), ...usage };
  } catch (e) {
    return { rows: c.rows, title: c.title, pass: false, broken: true, failures: [`broken: ${e instanceof Error ? e.stack : e}`], seconds: 0, total: 0, calls: w.calls.map((x) => x.tool), replies, args: [], ...usage };
  }
}

const skipped = wanted.filter((c) => c.real), queue = wanted.filter((c) => !c.real).flatMap((c) => Array.from({ length: Number(opt.runs) }, () => c));
for (const c of skipped) console.log(`skip (${c.rows}) real Apple only: ${c.real}`);
const s = await services(resolve(opt.from ?? join(import.meta.dir, "../..")));
const results: Awaited<ReturnType<typeof run>>[] = [], started = performance.now();
await Promise.all(Array.from({ length: Number(opt.jobs) }, async () => {
  for (let c; (c = queue.shift()); ) {
    const out = await run(s, c);
    results.push(out);
    const broken = "broken" in out;
    if (opt.dry ? broken : true) console.log(`${out.pass ? "pass" : "FAIL"} (${out.rows}) ${out.title} | ${out.seconds}s, ${out.calls.join(" ") || "no calls"}, tokens ${out.input} in ${out.cached} cached ${out.output} out${out.failures.map((f) => `\n     ${f}`).join("")}`);
  }
}));
const sum = (key: "input" | "output" | "cached" | "usd") => results.reduce((n, r) => n + r[key], 0);
if (opt.dry) console.log(`dry: ${results.length} cases seeded and checked, ${results.filter((r) => "broken" in r).length} broken, ${results.filter((r) => r.pass).length} pass with nothing done`);
else console.log(`${results.filter((r) => r.pass).length}/${results.length} passed on ${results[0]?.model} in ${Math.round((performance.now() - started) / 1000)}s | tokens ${sum("input")} in, ${sum("cached")} cached, ${sum("output")} out, $${sum("usd").toFixed(3)} at API prices | ${skipped.length} skipped`);
if (opt.out) { mkdirSync(resolve(opt.out, ".."), { recursive: true }); writeFileSync(opt.out, JSON.stringify(results, null, 1)); }
s.stop();
rmSync(cwd, { recursive: true, force: true });
process.exit(results.every((r) => r.pass) || opt.dry ? 0 : 1);
