// The user's changes and the AI's joined in one note, and an edit sent twice. Run: bun test
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { useClock } from "./data";
import { gunzipSync, gzipSync } from "node:zlib";
import { merge, readBy } from "../src/core/layout";
import { parseTableDocument } from "../src/apple/codec/decodeTableRecord";
import { applyTextEdit, buildInitialNoteDocument, encodeNoteDocument, parseNoteDocument, writtenTo, type NoteDocument } from "../src/apple/codec/noteDocument";
import { applyTableEdit, tableWrittenTo } from "../src/apple/codec/tableEdit";
import { buildTableDocument } from "../src/apple/codec/tableSeed";
import { handleMcp } from "../src/mcp";
import { accounts, grants } from "../src/store";
import { rule, type Random } from "./random";

const later = useClock();

// A list item's number is left out of comparisons, as no doc says which number it gets.
const plain = (l: string) => l.replace(/^( *)\d+\. /, "$1");
// Every text style Notes has, as markdown.
const STYLES: ((t: string) => string)[] = [
  (t) => t, (t) => t, (t) => `# ${t}`, (t) => `## ${t}`, (t) => `### ${t}`, (t) => `**${t}**`, (t) => `*${t}*`, (t) => `~~${t}~~`, (t) => `<u>${t}</u>`, (t) => `> ${t}`,
  (t) => `  ${t}`, (t) => `- ${t}`, (t) => `  - ${t}`, (t) => `+ ${t}`, (t) => `1. ${t}`, (t) => `- [ ] ${t}`, (t) => `- [x] ${t}`, (t) => `==${t}==`, (t) => `<mark color="blue">${t}</mark>`,
  (t) => `[${t}](https://example.com/a)`, (t) => `${t} #trip`, (t) => `${t} [[Bags]]`, (t) => `${t}: 12 + 30 = 42`,
];
const HEAD = ["| Item | Count |", "| - | - |"];

describe("merge", () => {
  // Lines in every style, code, tables, and lines reading the same. A line of one side's own carries a word no other line has, such as line3x.
  const note = (r: Random, size: number) => r.times(2 + r.n(size * 3), (i) => r.pick([
    () => [r.pick(STYLES)(`line${i}x call the bank soon`)], () => [r.pick(STYLES)(`line${i}x call the bank soon`)], () => [r.pick(STYLES)(`line${i}x call the bank soon`)],
    () => [r.pick(["", "- [ ] Gym", "Gym", "---"])],
    () => ["```ts", ...r.times(1 + r.n(3), (k) => `const line${i}c${k}x = "soon"; // # [[not]]`), "```"],
    () => [...HEAD, ...r.times(1 + r.n(4), (k) => `| line${i}r${k}x soon | ${k} |`), ""],
  ])()).flat();
  const token = (l: string) => /line\w+x/.exec(l)?.[0];
  function change(r: Random, base: string[], by: string, most: number) {
    const out = [...base], wrote: string[] = [], edited = new Map<string, string>(), touched = new Set<string>();
    let moves = false;
    const row = (l = "") => l.startsWith("| line"), code = (l = "") => l.startsWith("const ");
    for (let i = 0; i <= r.n(most); i++) {
      const spots = out.flatMap((l, k) => (token(l) ? [k] : []));
      if (!spots.length) break;
      const at = r.pick(spots), line = out[at]!, id = token(line)!, mine = `${by}${i}n${r.n(1e9)}`, how = r.n(5);
      const fresh = row(line) ? `| ${mine} new | ${i} |` : code(line) ? `${mine}()` : r.pick(STYLES)(`${mine} buy the tickets`);
      if (how === 0) { out.splice(at + 1, 0, fresh); wrote.push(fresh); continue; }
      touched.add(id);
      // A changed line keeps its style and all its words but one.
      if (how <= 2) { out[at] = line.replace("soon", mine); if (out[at] !== line) { wrote.push(out[at]!); edited.set(id, out[at]!); } }
      else {
        out.splice(at, 1);
        const to = out.flatMap((l, k) => (token(l) && !row(l) && !code(l) ? [k] : []));
        if (how === 4 && !row(line) && !code(line) && to.length) { out.splice(r.pick(to), 0, line); moves = true; }
      }
    }
    return { out, wrote: wrote.filter((l) => out.includes(l)), edited, touched, moves };
  }
  rule("lines the user and the AI change at once: the user's stand once, deleted ones stay deleted, the AI's are in or named (29.1, 29.2, 29.3)", 30000, (r, size) => {
    const base = note(r, size), user = change(r, base, "user", size), ai = change(r, base, "ai", size);
    const { markdown, kept } = merge(base, user.out, ai.out, []), got = markdown.split("\n"), fail = (what: string) => { throw new Error(`${what}\n${JSON.stringify({ base, user: user.out, ai: ai.out, got, kept }, null, 1)}`); };
    const count = (l: string) => got.filter((g) => plain(g) === plain(l)).length, lines = (of: string[], id: string) => of.filter((l) => token(l) === id);
    const named = (side: "user" | "ai", l: string) => kept.some((k) => k[side].some((x) => plain(x) === plain(l)));
    for (const l of user.wrote) if (count(l) !== 1) fail(`The user's "${l}" is there ${count(l)} times.`);
    for (const l of ai.wrote) if (count(l) !== 1 && !named("ai", l)) fail(`The AI's "${l}" left silently.`);
    const ids = base.flatMap((l) => token(l) ?? []);
    for (const id of ids) {
      const stayed = lines(user.out, id).length, wants = lines(ai.out, id).length, there = lines(got, id).length, mine = user.edited.get(id), theirs = ai.edited.get(id);
      if (!stayed && there) fail(`${id}, which the user deleted, is back.`);
      if (stayed && wants && there !== 1) fail(`${id}, which nobody removed, is there ${there} times.`);
      if (stayed && !wants && !user.moves && !user.touched.has(id) && there && !kept.some((k) => [...k.user, ...k.ai].some((l) => token(l) === id))) fail(`${id}, which the AI removed, stayed silently.`);
      if (mine && theirs && user.out.includes(mine) && ai.out.includes(theirs) && !(named("user", mine) && named("ai", theirs))) fail(`Both changed ${id}, and the reply doesn't show both.`);
    }
    // Which of two swapped lines moved is anyone's guess, so order counts where nobody moved any.
    const calm = ids.filter((id) => !user.touched.has(id) && !ai.touched.has(id));
    if (!user.moves && !ai.moves && got.map(token).filter((t) => t && calm.includes(t)).join() !== calm.join()) fail("Untouched lines changed place.");
    const same = (a: string, b: string[]) => a.split("\n").map(plain).join("\n") === b.map(plain).join("\n");
    if (!same(merge(base, base, ai.out, []).markdown, ai.out)) fail("With no change by the user, the AI's note isn't what it wrote.");
    if (!same(merge(base, user.out, base, []).markdown, user.out)) fail("With no change by the AI, the user's note changed.");
  });
  rule("a table whose cells, rows and columns both change keeps every word of the user's in its row and column, and the AI's are in or named (21.3)", 5000, (r, size) => {
    const base = [["h0x", "h1x"], ...r.times(1 + r.n(size), (i) => [`r${i}a0x`, `r${i}b0x`])];
    // The row and the column, by its header, each word was written in.
    const home = new Map<string, { row: string; col: string }>(base.flatMap((row, i) => row.map((w, j) => [w, { row: `base${i}`, col: base[0]![j]! }] as const)));
    const change = (by: string) => {
      const grid = base.map((row) => [...row]), ids = new Map(grid.map((row, i) => [row, `base${i}`])), wrote = new Set<string>(), gone: string[] = [];
      let n = 0;
      const word = () => { const w = `${by}${n++}w${r.n(1e9)}x`; wrote.add(w); return w; };
      for (let i = r.n(size); i >= 0; i--) {
        const how = r.n(5), at = 1 + r.n(grid.length - 1);
        if (how === 0) { const row = grid[0]!.map(word); ids.set(row, `${by}${n}`); grid.splice(at + r.n(2), 0, row); }
        else if (how === 1 && grid.length > 2) gone.push(...grid.splice(at, 1)[0]!);
        else if (how === 2 && grid[0]!.length < 4) grid.forEach((row) => row.push(word()));
        else if (how === 3) { const [moved] = grid.splice(at, 1); grid.splice(1 + r.n(grid.length), 0, moved!); }
        else grid[at]![r.n(grid[at]!.length)] = word();
      }
      for (const row of grid) row.forEach((w, j) => { if (wrote.has(w)) home.set(w, { row: ids.get(row)!, col: grid[0]![j]! }); });
      return { grid, wrote: [...wrote].filter((w) => grid.flat().includes(w)), gone };
    };
    const md = (g: string[][]) => [g[0]!, g[0]!.map(() => "-"), ...g.slice(1)].map((row) => `| ${row.join(" | ")} |`);
    const user = change("user"), ai = change("ai"), { markdown, kept } = merge(md(base), md(user.grid), md(ai.grid), []), rows = markdown.split("\n").filter(Boolean);
    const words: string[] = markdown.match(/\w+x\b/g) ?? [], count = (w: string) => words.filter((x) => x === w).length, fail = (what: string) => { throw new Error(`${what}\n${JSON.stringify({ base: md(base), user: md(user.grid), ai: md(ai.grid), got: rows, kept }, null, 1)}`); };
    for (const w of user.wrote) if (count(w) !== 1) fail(`The user's ${w} is there ${count(w)} times.`);
    for (const w of ai.wrote) if (count(w) !== 1 && !kept.some((k) => k.ai.join("\n").includes(w))) fail(`The AI's ${w} left silently.`);
    for (const w of user.gone) if (count(w)) fail(`${w}, in a row the user deleted, is back.`);
    const table = rows.map((l) => l.split("|").slice(1, -1).map((c) => c.trim()));
    for (const row of table) {
      row.forEach((w, j) => { if (home.has(w) && table[0]![j] !== home.get(w)!.col) fail(`${w} left the column of ${home.get(w)!.col}.`); });
      if (new Set(row.flatMap((w) => home.get(w)?.row ?? [])).size > 1) fail(`The row "${row.join(" | ")}" mixes rows.`);
    }
    // A short row reads as one with empty cells.
    const cells = rows.map((l) => l.split("|").length);
    if (cells.some((n) => n > cells[0]!) || rows.filter((l) => /^\|( - \|)+$/.test(l)).length !== 1) fail("It isn't one whole table.");
  });
  test("a line both moved, or one moved where the user deleted, stays once, and a move that didn't land is named (29.3)", () => {
    for (const [base, user, ai, want, moved] of [
      ["A B C D E", "B C A D E", "B C D E A", "B C A D E", "A"], ["A B C D", "A C D", "A C D B", "A C D", "B"], ["A B C", "B C", "C A", "C", "A"],
    ] as const) {
      const { markdown, kept } = merge(base.split(" "), user.split(" "), ai.split(" "), []), got = markdown.split("\n").join(" ");
      expect([base, user, ai, got, kept.some((k) => k.ai.includes(moved))]).toEqual([base, user, ai, want, true]);
    }
  });
  test("a table the user changed while the AI changed and moved it stays one table with both changes", () => {
    const [milk, eggs, tea] = ["| Milk | 1 |", "| Eggs | 6 |", "| Tea | 3 |"] as const;
    const { markdown } = merge(["Trip", ...HEAD, milk, eggs, "", "Hotel", "Food"], ["Trip", ...HEAD, milk, eggs, tea, "", "Hotel", "Food"], ["Trip", "Hotel", "Food", ...HEAD, "| Milk | 2 |", eggs, ""], []);
    expect(markdown.trimEnd().split("\n")).toEqual(["Trip", "Hotel", "Food", ...HEAD, "| Milk | 2 |", eggs, tea]);
  });
  test("a row the user edits while the AI moves it to another table stays as the user has it, and joined tables keep the edit (29.2)", () => {
    const [milk, mine, eggs, soap, rope] = ["| Milk | 1 |", "| Milk | 3 |", "| Eggs | 6 |", "| Soap | 2 |", "| Rope | 4 |"] as const;
    const base = [...HEAD, milk, eggs, "", ...HEAD, soap, rope], user = [...HEAD, mine, eggs, "", ...HEAD, soap, rope];
    const moved = merge(base, user, [...HEAD, eggs, "", ...HEAD, soap, rope, milk], []), got = moved.markdown.split("\n");
    expect([mine, milk, eggs, soap, rope].map((l) => got.filter((g) => g === l).length)).toEqual([1, 0, 1, 1, 1]);
    // In the first table still, the move didn't land, and the reply shows both texts.
    if (got.indexOf(mine) < got.indexOf("")) expect(moved.kept.some((k) => k.user.includes(mine) && k.ai.includes(milk))).toBe(true);
    const joined = merge(base, user, ["", ...HEAD, soap, rope, milk, eggs], []).markdown.split("\n").filter(Boolean);
    expect([...joined].sort()).toEqual([...HEAD, mine, eggs, soap, rope].sort());
    // With the row left alone by the user, the move lands.
    expect(merge(base, [...user.with(2, milk), "Note"], [...HEAD, eggs, "", ...HEAD, soap, rope, milk], []).markdown.split("\n")).toEqual([...HEAD, eggs, "", ...HEAD, soap, rope, milk, "Note"]);
  });
  test("a user's line the AI also wrote stands once", () => {
    const { markdown } = merge(["Trip", "Hotel", "Food"], ["Trip", "Hotel", "Food", "Call bank"], ["Trip", "Hotel", "Snacks", "Call bank"], []);
    expect(markdown.split("\n")).toEqual(["Trip", "Hotel", "Snacks", "Call bank"]);
  });
  test("both sides change one table: rows from both stay", () => {
    const base = ["| Item | Count |", "| - | - |", "| Milk | 1 |", "| Eggs | 6 |"];
    const { markdown } = merge(base, [...base.slice(0, 2), "| Milk | 2 |", base[3]!], [...base, "| Tea | 3 |"], []);
    expect(markdown.split("\n")).toEqual([...base.slice(0, 2), "| Milk | 2 |", "| Eggs | 6 |", "| Tea | 3 |"]);
  });
});

describe("numbered lists", () => {
  const list = (items: string[], from = 1) => items.map((t, i) => `${from + i}. ${t}`), lines = (r: { markdown: string }) => r.markdown.split("\n");
  const texts = (r: { markdown: string }) => lines(r).map(plain);
  test("an item the user deletes while AI adds one is gone, and the others stand once", () => {
    const base = ["Trip", ...list(["Pack bags", "Buy tickets", "Call Anna"])], now = ["Trip", ...list(["Buy tickets", "Call Anna"])];
    for (const at of [0, 1, 2, 3]) {
      const items = ["Pack bags", "Buy tickets", "Call Anna"].toSpliced(at, 0, "Book hotel"), got = merge(base, now, ["Trip", ...list(items)], []);
      expect(texts(got)).toEqual(["Trip", ...items.filter((t) => t !== "Pack bags")]);
      for (const l of lines(got).slice(1)) expect(l).toMatch(/^\d+\. /);
      expect(got.kept).toEqual([]);
    }
  });
  test("a list that starts at 5 reads back as it was when nobody changed it", () => {
    const base = list(["A", "B", "C"], 5);
    expect(lines(merge(base, base, base, []))).toEqual(base);
  });
  test("a list AI splits stays split, also when the user edits or deletes an item", () => {
    const base = list(["A", "B", "C", "D"]), split = [...list(["A", "B"]), "Then", ...list(["C", "D"], 3)];
    expect(texts(merge(base, base, split, []))).toEqual(["A", "B", "Then", "C", "D"]);
    expect(texts(merge(base, list(["A", "B", "C later", "D"]), split, []))).toEqual(["A", "B", "Then", "C later", "D"]);
    expect(texts(merge(base, list(["B", "C", "D"]), split, []))).toEqual(["B", "Then", "C", "D"]);
  });
  test("numbers in code stay as written", () => {
    const code = ["```", "7. seven", "9. nine", "```"];
    expect(lines(merge([...list(["A", "B"]), ...code], [...list(["B"]), ...code], [...list(["A", "B", "C"]), ...code], []))).toEqual([...list(["B", "C"]), ...code]);
  });
  test("a list AI puts in code keeps its numbers and what the user changed in it (20.11)", () => {
    const base = list(["A", "B"]), code = ["```", ...base, "```"];
    expect(lines(merge(base, base, code, []))).toEqual(code);
    expect(lines(merge(base, list(["A", "B", "C"]), code, []))).toEqual(["```", ...list(["A", "B", "C"]), "```"]);
    expect(lines(merge(base, list(["A", "Bee"]), code, []))).toEqual(["```", ...list(["A", "Bee"]), "```"]);
    // AI moves a line out of code that the user deleted: it stays deleted, and the line AI added lands or is named.
    const was = ["T", "```", "3. it0", "4. it1", "```"], got = merge(was, was.toSpliced(3, 1), ["T", "4. it1", "```", "3. it0", "```", "After"], []);
    expect(lines(got)).not.toContain("4. it1");
    expect(lines(got).filter((l) => l === "3. it0").length).toBe(1);
    expect(lines(got).includes("After") || got.kept.some((k) => k.ai.includes("After"))).toBe(true);
  });
  test("the user's line in a list stays when AI rewrites an item after it", () => {
    const base = list(["A one", "B two", "C three", "D four"]), now = [...list(["A one", "B two"]), "Pause here", ...list(["C three", "D four"])];
    expect(texts(merge(base, now, base.with(2, "3. C three, soon"), []))).toEqual(["A one", "B two", "Pause here", "C three, soon", "D four"]);
    expect(texts(merge(list(["A", "B"], 5), list(["A", "B"]), list(["A two", "B"], 5), []))).toEqual(["A two", "B"]);
  });
  rule("list items each side adds are in or named, removed ones are gone or named, and the rest stay once and in order", 20000, (r, size) => {
    const items = r.times(1 + r.n(size * 2), (i) => `${r.pick(["", "", "  "])}item${i}x call soon`), from = r.pick([1, 1, 1, 5]);
    const id = (l: string) => /item\d+x/.exec(l)?.[0];
    const change = (by: string) => {
      const out = [...items], wrote: string[] = [], gone: string[] = [], touched = new Set<string>(), edited = new Map<string, string>();
      let moves = false;
      for (let i = 0; i <= r.n(size); i++) {
        const how = r.n(4), at = r.n(out.length), mine = `${by}${i}n${r.n(1e9)}`;
        if (how === 0 && out.length > 1) { const [l] = out.splice(at, 1); if (id(l!)) { gone.push(id(l!)!); touched.add(id(l!)!); } }
        else if (how === 1) { const t = `${r.pick(["", "  "])}${mine}`; wrote.push(t); out.splice(r.n(out.length + 1), 0, t); }
        else if (how === 2 && out[at]!.includes("soon")) { out[at] = out[at]!.replace("soon", mine); wrote.push(out[at]!); edited.set(id(out[at]!)!, out[at]!); touched.add(id(out[at]!)!); }
        else if (how === 3) { const [l] = out.splice(at, 1); out.splice(r.n(out.length + 1), 0, l!); if (id(l!)) touched.add(id(l!)!); moves = true; }
      }
      return { out, wrote: wrote.filter((t) => out.includes(t)), gone, touched, edited, moves };
    };
    // A number follows each indent.
    const numbered = (of: string[]) => of.map((t, i) => t.replace(/^ */, (s) => `${s}${from + i}. `));
    const user = change("user"), ai = change("ai"), { markdown, kept } = merge(["Title", ...numbered(items)], ["Title", ...numbered(user.out)], ["Title", ...numbered(ai.out)], []);
    const got = markdown.split("\n").map(plain), fail = (what: string) => { throw new Error(`${what}\n${JSON.stringify({ items, user: user.out, ai: ai.out, got, kept }, null, 1)}`); };
    const count = (t: string) => got.filter((g) => g === t).length, has = (t: string) => got.filter((g) => id(g) === t).length;
    const named = (side: "user" | "ai", t: string) => kept.some((k) => k[side].some((l) => plain(l) === t));
    for (const t of user.wrote) if (count(t) !== 1) fail(`The user's "${t}" isn't there once.`);
    for (const t of ai.wrote) if (count(t) !== 1 && !named("ai", t)) fail(`The AI's "${t}" left silently.`);
    for (const t of user.gone) if (has(t)) fail(`${t}, which the user removed, is back.`);
    for (const t of ai.gone) if (!user.moves && !user.gone.includes(t) && !user.touched.has(t) && has(t) && !kept.some((k) => [...k.user, ...k.ai].some((l) => id(l) === t))) fail(`${t}, which the AI removed, stayed silently.`);
    for (const [t, mine] of user.edited) { const theirs = ai.edited.get(t); if (theirs && user.out.includes(mine) && ai.out.includes(theirs) && !(named("user", mine) && named("ai", theirs))) fail(`Both changed ${t}, and the reply doesn't show both.`); }
    const all = items.map((t) => id(t)!), calm = all.filter((t) => !user.touched.has(t) && !ai.touched.has(t));
    for (const t of calm) if (has(t) !== 1) fail(`${t}, which nobody touched, is there ${has(t)} times.`);
    if (!user.moves && !ai.moves && got.map(id).filter((t) => t && calm.includes(t)).join() !== calm.join()) fail("Untouched items changed place.");
  });
});

// Setup for a call through the AI's own tools: notes stand in a store in memory, and the phone writes there.
type Stored = { recordName: string; recordType: string; recordChangeTag: string; fields: Record<string, any> };
const APPLE = "https://merge.test", stores = new Map<string, Map<string, Stored>>(), real = globalThis.fetch;
let tag = 0;
const put = (store: Map<string, Stored>, r: Omit<Stored, "recordChangeTag">) => { const now = { ...r, recordChangeTag: String(++tag) }; store.set(r.recordName, now); return now; };
beforeAll(() => {
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => {
    if (!String(url).startsWith(APPLE)) return real(url, init);
    const store = stores.get(new URL(String(url)).pathname.split("/")[1]!)!, operation = /private\/([^?]+)/.exec(String(url))![1]!, body = JSON.parse(String(init!.body));
    if (operation === "records/lookup") return Response.json({ records: body.records.map(({ recordName }: Stored) => store.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) });
    if (operation === "records/modify") return Response.json({ records: body.operations.map(({ record }: { record: Stored }) => put(store, record)) });
    const since = Number(body.zones[0].syncToken ?? 0);
    return Response.json({ zones: [{ records: [...store.values()].filter((r) => Number(r.recordChangeTag) > since), syncToken: String(tag), moreComing: false }] });
  }, { preconnect: real.preconnect });
});
afterAll(() => { globalThis.fetch = real; });

/** A new account with one note, the AI's tools on it, and the user's phone. */
async function chat(name: string, markdown: string) {
  const store = new Map<string, Stored>();
  stores.set(name, store);
  put(store, { recordName: "Ideas", recordType: "Folder", fields: { TitleEncrypted: { value: Buffer.from("Ideas").toString("base64") } } });
  const id = accounts.upsert({ apple_id: `${name}@example.test`, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: `${APPLE}/${name}`, trustToken: null, sessionToken: null } }).account.id;
  grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
  const call = async (tool: string, args: object): Promise<string> => {
    const res = await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }) }), id);
    const { result } = (await res.json()) as any;
    if (result.isError) throw new Error(result.content[0].text);
    return result.content[0].text;
  };
  const made = await call("create", { folder: "Ideas", markdown }), reference = `note:${/note:([0-9A-F-]{36})/.exec(made)![1]}`;
  /** The note as the AI reads it, without what the reply puts around it. */
  const read = async () => { const text = await call("read", { reference }); return text.slice(text.search(/^# /m)).split(/\n+---\n+Newest edits|\n+Notes given in full/)[0]!.trimEnd(); };
  /** The user changes the note's words on a phone, and Peaam sees it on its next look, a second later. */
  async function phone(change: (lines: string[]) => string[]) {
    await read();
    const record = store.get(reference.slice(5))!, doc = parseNoteDocument(gunzipSync(Buffer.from(record.fields.TextDataEncrypted.value, "base64")));
    applyTextEdit(doc, change(doc.text.split("\n")).join("\n"), { replicaId: new Uint8Array(16).fill(4) });
    put(store, { ...record, fields: { ...record.fields, TextDataEncrypted: { value: gzipSync(encodeNoteDocument(doc)).toString("base64") }, ModificationDate: { value: Date.now() } } });
    later(1100);
  }
  return { call, reference, read, phone };
}
const times = (text: string, line: string) => text.split("\n").map(plain).filter((l) => l.replace(/^- (\[.\] )?/, "") === line).length;

describe("two chats on one note", () => {
  test("a rewrite from an older read keeps every line the user typed since", async () => {
    // How often the user typed since the read the AI writes from, how many lines each time, and whether another chat has read the note since the last.
    for (const [reads, typed, seen] of [[1, 1, false], [2, 1, false], [3, 1, false], [2, 5, false], [1, 1, true], [2, 5, true]] as const) {
      const { call, reference, read, phone } = await chat(`older${reads}-${typed}-${seen}`, "# Trip\nHotel by the river\nTrain at nine\nLunch in Asakusa");
      const first = await read(), lines = Array.from({ length: reads * typed }, (_, i) => `Call number ${i}`);
      for (let i = 0; i < reads; i++) { await phone((l) => [...l, ...lines.slice(i * typed, (i + 1) * typed)]); if (seen || i < reads - 1) await read(); }
      await call("edit", { reference, markdown: first.replace("river", "park") });
      const got = await read();
      for (const line of ["Hotel by the park", "Train at nine", "Lunch in Asakusa", ...lines]) expect([reads, typed, seen, got, line, times(got, line)]).toEqual([reads, typed, seen, got, line, 1]);
      expect(got).not.toContain("river");
    }
  }, 30_000);
  const now = "# Trip\nHotel by the river\nTrain at nine\nLunch in Asakusa\nCall the bank about the card", old = now.split("\n").slice(0, -1).join("\n");
  // The base is the read the rewrite was made from, then the three are merged.
  const rewritten = (shown: string[], note: string, ai: string) => merge(shown[readBy(shown, ai)]!.split("\n"), note.split("\n"), ai.split("\n"), []);
  test("a rewrite that read the line is free to keep, move, translate or shorten it (27.6)", () => {
    for (const ai of [now.replace("river", "park"), "# Trip\n- [ ] Bank: call about card\nHotel by the river\nTrain at nine\nLunch in Asakusa", "# Поїздка\nГотель біля річки\nПотяг о дев'ятій\nОбід в Асакусі\nПодзвонити в банк", "# Trip\nHotel, train, lunch"]) expect(rewritten([now, old], now, ai).markdown).toBe(ai);
  });
  rule("a rewrite from any of the last 4 reads keeps every line it never saw and lands its own change", 10000, (r, size) => {
    const line = (by: string) => r.pick(STYLES)(`${by} ${r.n(1e9)} ${r.n(1e9)}`);
    let note = r.times(6 + r.n(size * 3), () => line("note"));
    const reads = [[...note]];
    for (let i = r.n(3); i >= 0; i--) {
      for (let k = r.n(4); k >= 0; k--) note = note.toSpliced(r.n(note.length + 1), 0, line("user"));
      reads.unshift([...note]);
    }
    // The note now has lines typed after the newest read too.
    for (let k = r.n(3); k > 0; k--) note = note.toSpliced(r.n(note.length + 1), 0, line("user"));
    const from = r.pick(reads), at = r.pick(from.flatMap((l, i) => (l.includes("note ") ? [i] : []))), was = from[at]!, fresh = r.n(2) ? line("ai") : null;
    const ai = fresh ? from.with(at, fresh) : from.toSpliced(at, 1);
    const got = rewritten(reads.map((x) => x.join("\n")), note.join("\n"), ai.join("\n")).markdown.split("\n").map(plain);
    const want = (fresh ? note.map((l) => (l === was ? fresh : l)) : note.filter((l) => l !== was)).map(plain);
    if ([...got].sort().join("\n") !== [...want].sort().join("\n")) throw new Error(`Wrong lines\n${JSON.stringify({ reads, note, ai, got }, null, 1)}`);
  });
});

describe("the same edit sent again (58.4)", () => {
  const trip = "# Trip\n- [ ] Passports";
  test("adds nothing twice after the user adds, rewrites, moves or removes some of what it added", async () => {
    const ways: [string, (l: string[]) => string[]][] = [
      ["left", (l) => l], ["adds", (l) => [...l, "Call bank"]], ["rewrites", (l) => l.map((x) => x.replace("Call Ann", "Call Ann at 5"))],
      ["moves", ([title, a, b, c, ...rest]) => [title!, b!, a!, c!, ...rest]], ["removes", (l) => l.filter((x) => x !== "Visa")],
    ];
    for (const [way, change] of ways) {
      const { call, reference, read, phone } = await chat(`sent-${way}`, trip), edit = { reference, edits: [{ new: "- [ ] Call Ann\n- [ ] Visa" }] };
      await call("edit", edit);
      await phone(change);
      const before = await read();
      await call("edit", edit);
      expect([way, await read()]).toEqual([way, before]);
    }
  }, 30_000);
  test("adds nothing twice when the user's item above shifts a list's numbers", async () => {
    const { call, reference, read, phone } = await chat("sent-numbers", "# Trip\n1. Pack\n2. Call"), edit = { reference, edits: [{ new: "3. Book" }] };
    await call("edit", edit);
    await phone(([title, ...rest]) => [title!, "Visa", ...rest]);
    await call("edit", edit);
    const got = await read();
    for (const item of ["Visa", "Pack", "Call", "Book"]) expect([got, item, times(got, item)]).toEqual([got, item, 1]);
  }, 30_000);
  test("runs again when the user took it back", async () => {
    const { call, reference, read, phone } = await chat("taken-back", trip), edit = { reference, edits: [{ new: "- [ ] Call Ann" }] };
    await call("edit", edit);
    await phone((l) => l.filter((x) => x !== "Call Ann"));
    expect(await read()).not.toContain("Call Ann");
    await call("edit", edit);
    expect(times(await read(), "Call Ann")).toBe(1);
  }, 30_000);
  const PEAAM = new Uint8Array(16).fill(3), PHONE = new Uint8Array(16).fill(4);
  rule("a write is known by Peaam's own clock: one Apple refused is never taken for in, whatever the user typed since", 1000, (r, size) => {
    const doc = buildInitialNoteDocument(["# Trip", ...r.times(size, (i) => `Item ${i}`)].join("\n"), r.pick([PEAAM, PHONE]));
    const copy = (d: NoteDocument) => parseNoteDocument(encodeNoteDocument(d));
    const type = (d: NoteDocument, by: Uint8Array) => {
      const lines = d.text.split("\n"), at = 1 + r.n(lines.length);
      lines.splice(at, at < lines.length && lines.length > 2 ? r.n(2) : 0, ...(r.n(3) || at >= lines.length || lines.length < 3 ? [`Line ${r.n(1e9)}`] : []));
      if (!applyTextEdit(d, lines.join("\n"), { replicaId: by })) applyTextEdit(d, `${d.text}\nMore`, { replicaId: by });
    };
    for (let i = r.n(4); i > 0; i--) type(doc, r.pick([PEAAM, PHONE]));
    const refused = copy(doc);
    type(refused, PEAAM);
    const clock = writtenTo(refused, PEAAM);
    const [without, after] = [copy(doc), copy(refused)];
    for (let i = r.n(4); i > 0; i--) { type(without, PHONE); type(after, PHONE); }
    if (writtenTo(without, PEAAM) >= clock) throw new Error("A write that never got in counts as in.");
    if (writtenTo(after, PEAAM) < clock) throw new Error("A write that is in counts as missing.");
  });
  test("a change inside a table is known by the table's clock", () => {
    const grid = (text: string) => [[{ text: "Day", spans: [] }], [{ text, spans: [] }]], doc = parseTableDocument(buildTableDocument(grid("Mon"), PEAAM)), before = tableWrittenTo(doc, PEAAM);
    applyTableEdit(doc, grid("Tue"), PHONE);
    expect(tableWrittenTo(doc, PEAAM)).toBe(before);
    applyTableEdit(doc, grid("Wed"), PEAAM);
    expect(tableWrittenTo(doc, PEAAM)).toBeGreaterThan(before);
  });
});
