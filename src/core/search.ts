import { Database } from "bun:sqlite";
import { descendants, folderPath, isFile, type AccountIndex, type Embed, type NoteMeta, tagKey } from "./index";
import { EditRefused } from "./edit";
import { OBJECT_REPLACEMENT_CHARACTER as FFFC } from "../apple/codec/noteAttachments";
import { kindOf } from "../apple/codec/uti";
import { HASHTAG_RE } from "../apple/codec/parseNoteMarkdown";
import { standardTag } from "./records";
import { noteIndex } from "../store";
import { unpackText } from "./text";
import { eachInTurn, SLICE_MS } from "./worker";
import { timeOf, zoneOf } from "./zone";

export const dateOf = (ms: number): string => (ms ? new Date(ms).toISOString().slice(0, 10) : "");

// A shared folder by reference, id, path, end of its path or title, ignoring case and spaces around slashes. Falls back
// to the parent: "Projects" finds "Projects/Business" when only Business is shared.
export function findFolder(index: AccountIndex, allowed: Set<string>, folder: string): string | null {
  const direct = folder.trim().replace(/^folder:/, "");
  if (allowed.has(direct)) return direct;
  const want = direct.toLowerCase().split("/").map((s) => s.trim()).filter(Boolean).join("/");
  if (!want) return null;
  // A shared folder is also the parent of its shared subfolders: count it once.
  const hits = new Set<string>();
  const match = (id: string) => {
    const path = folderPath(index, id).toLowerCase();
    if (path === want) return true;
    if (path.endsWith(`/${want}`)) hits.add(id);
    return false;
  };
  for (const id of allowed) if (match(id)) return id;
  const reachable = new Set<string>();
  for (const id of allowed) {
    let cur = index.folders.get(id)?.parentId;
    while (cur && !reachable.has(cur)) { reachable.add(cur); cur = index.folders.get(cur)?.parentId ?? null; }
  }
  for (const id of reachable) if (index.folders.has(id) && match(id)) return id;
  if (hits.size === 1) return [...hits][0]!;
  if (hits.size > 1) throw new EditRefused(`${hits.size} folders are named "${folder}". Pick one: ${[...hits].map((id) => `folder:${id} (${folderPath(index, id)})`).join(", ")}.`);
  return null;
}

// A folder filter covers its shared subfolders too.
export function scopeOf(index: AccountIndex, allowed: Set<string>, folderId: string): Set<string> {
  return new Set([...descendants(index, folderId)].filter((id) => allowed.has(id)));
}

// A word as search reads it, a tag with its sign.
const WORD = /#?[\p{L}\p{M}\p{N}\p{So}]+/gu;
// A word of a title the user names it by: an emoji in it is left out.
const SPOKEN = /#?[\p{L}\p{M}\p{N}]+/gu;
// Letters to add, drop, change or swap with a neighbour to turn one word into the other, counted up to `most` + 1.
function editsApart(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let before: number[] = [], last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const swap = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] ? before[j - 2]! + 1 : Infinity;
      row.push(Math.min(row[j - 1]! + 1, last[j]! + 1, last[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1), swap));
    }
    if (Math.min(...row) > most) return most + 1;
    before = last; last = row;
  }
  return last[b.length]!;
}
// Latin letters without their accents, as the table matches them.
const bare = (text: string) => text.toLowerCase().normalize("NFD").replace(/(\p{sc=Latin})\p{M}+/gu, "$1").normalize("NFC");

/** Whether a title holds every word of the query. */
export function titled(title: string, query: string): boolean {
  const words = bare(query).match(WORD) ?? [], held = bare(title);
  return words.length > 0 && words.every((w) => held.includes(w));
}

/** For each of these notes, the other shared notes whose title holds every word of its title or the other way round, at most 3, with the lines only it has. */
export function namesakes(index: AccountIndex, ids: readonly string[], allowed: ReadonlySet<string>): Map<string, { note: NoteMeta; only: string[] }[]> {
  const words = (n: NoteMeta) => new Set(bare(n.title).match(SPOKEN)), going = new Set(ids);
  const others = [...index.notes.values()].flatMap((note) => { const its = going.has(note.id) || !allowed.has(note.folderId) ? null : words(note); return its?.size ? [{ note, its }] : []; });
  const lines = (n: NoteMeta) => textOf(n, index).body.replaceAll(FFFC, "").split("\n").map((l) => l.trim()).filter(Boolean);
  return new Map(ids.map((id) => {
    const of = index.notes.get(id), mine = of && allowed.has(of.folderId) ? words(of) : new Set<string>();
    const near = mine.size ? others.filter(({ its }) => mine.isSubsetOf(its) || its.isSubsetOf(mine)).slice(0, 3) : [];
    return [id, near.map(({ note }) => { const has = new Set(lines(note).map((l) => l.toLowerCase())); return { note, only: lines(of!).slice(1).filter((l) => !has.has(l.toLowerCase())) }; })];
  }));
}

/** Whether a query holds a note's whole title. A one-word title counts only alone: a longer query holds it by chance. */
export function namedBy(title: string, query: string): boolean {
  const words = bare(title).match(SPOKEN) ?? [], asked = bare(query).match(SPOKEN) ?? [];
  return words.length > (asked.length > 1 ? 1 : 0) && ` ${asked.join(" ")} `.includes(` ${words.join(" ")} `);
}

type Hit = { note: NoteMeta; /** How the note starts, or the passage that best matches the query. */ excerpt: string; /** Files the query matches, by kind, name and the words found. */ files: string[]; /** Worth its whole text: it holds enough of the query, a telling word no better match holds, or a title made of the query's words. */ apt: boolean };
const textOf = (n: NoteMeta, index: AccountIndex) => unpackText(noteIndex.text(index.accountId, n.id), n.embeds);
// Scripts written without spaces. The table holds each letter as a word, so a word is found anywhere inside a run of them.
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]\p{M}*/u, EACH_UNSPACED = new RegExp(UNSPACED, "gu");
const GAP = "\u0003";
const spaced = (text: string) => text.normalize("NFC").replace(EACH_UNSPACED, `${GAP}$&${GAP}`);
// Each file on a line of its own, its name apart from the text Apple read in it.
const fileLines = (embeds: Embed[]) => embeds.filter(isFile).map((e) => e.text.replace("\n", "\t").replace(/\n/g, " ")).join("\n");
// A note's words by where they stand.
function columns(n: NoteMeta, index: AccountIndex) {
  const { body: text, embeds } = textOf(n, index), body = text || n.snippet;
  return { title: n.title, body, files: fileLines(embeds), tags: (`${n.title}\n${body}`.match(HASHTAG_RE) ?? []).map((t) => t.slice(1)).join(" ") };
}
// Marks around the words found.
const FOUND = "\u0001", END = "\u0002";
const unmarked = (text: string) => text.replace(/[\u0001\u0002]/g, "");
function matchedFiles(n: NoteMeta, marked: string): string[] {
  const files = (n.embeds ?? []).filter(isFile);
  return marked.split("\n").flatMap((line, i) => {
    if (!line.includes(FOUND)) return [];
    const [name = "", read = ""] = line.split("\t"), at = name.includes(FOUND) ? -1 : read.indexOf(FOUND);
    return [`${kindOf(files[i]!.uti)} ${unmarked(name).slice(0, 80)}${at < 0 ? "" : `: …${unmarked(read.slice(Math.max(0, at - 30), at + 60)).trim()}…`}`];
  }).slice(0, 3);
}

// The 16 words of a note holding the most different words found, else its first. SQLite's own snippet() takes seconds once a word repeats thousands of times.
const PASSAGE = 16;
function passage(marked: string): string {
  const words = marked.match(/\S+/g) ?? [], last = new Map<string, number>();
  let start = 0, most = 0;
  words.forEach((word, i) => {
    if (!word.includes(FOUND)) return;
    const found = word.toLowerCase();
    last.delete(found);
    last.set(found, i);
    // Oldest first, so those out of reach drop off the front.
    for (const [w, at] of last) { if (at > i - PASSAGE) break; last.delete(w); }
    if (last.size > most) { most = last.size; start = last.values().next().value!; }
  });
  return `${start ? "…" : ""}${unmarked(words.slice(start, start + PASSAGE).join(" "))}${start + PASSAGE < words.length ? "…" : ""}`;
}

// "#" stays part of a word, so a tag matches itself, and so do the marks many scripts write vowels with. Emoji are words too.
const TOKENS = `tokenize = "porter unicode61 remove_diacritics 2 categories 'L* M* N* Co So' tokenchars '#'"`;
// Each account's search table. It holds the words alone; the text stays in the database, and so does the table while nobody searches.
type Table = { db: Database; rows: Map<string, { row: number; mark: string }>; size: number; /** Searches using it. */ uses: number; /** Differs from the saved one. */ changed: boolean; /** The update under way. */ updating?: Promise<void>; /** Every word as written, gathered when a query's word is in no note. */ words?: Promise<string[]> };
// A tag's bare word has its own column. `words` are as the search cuts them, `spelled` as written, also ones whose note has changed since.
const LAYOUT = `CREATE VIRTUAL TABLE notes USING fts5(title, body, files, tags, place, content = '', contentless_delete = 1, ${TOKENS}); CREATE VIRTUAL TABLE words USING fts5vocab(notes, 'row'); CREATE TABLE rows (row INTEGER PRIMARY KEY, id TEXT NOT NULL, mark TEXT NOT NULL); CREATE TABLE spelled (word TEXT PRIMARY KEY) WITHOUT ROWID`;
// The open tables, the one searched last at the end, and the most memory they take together.
const tables = new Map<AccountIndex, Table>();
const MOST_TABLES = 150 * 1024 * 1024;
let freed = Promise.withResolvers<void>();

/** Frees the table's memory. The next search opens it as saved here, or without `save` builds it anew. */
export function closeTable(index: AccountIndex, save = true) {
  const table = tables.get(index);
  if (!save) noteIndex.dropTable(index.accountId);
  if (!table) return;
  if (save && table.changed) noteIndex.saveTable(index.accountId, LAYOUT, table.db.serialize());
  tables.delete(index);
  if (!table.uses) table.db.close();
}
function openTable(index: AccountIndex): Table {
  const saved = noteIndex.table(index.accountId, LAYOUT), db = saved ? Database.deserialize(saved) : new Database(":memory:");
  if (!saved) db.run(LAYOUT);
  const rows = db.query<{ row: number; id: string; mark: string }, []>("SELECT row, id, mark FROM rows").all();
  return { db, rows: new Map(rows.map(({ row, id, mark }) => [id, { row, mark }])), size: saved?.length ?? index.size, uses: 0, changed: false };
}
// Closes the tables idle longest until one of `size` fits beside the others, or none is left.
function fits(size: number): boolean {
  let total = size;
  for (const t of tables.values()) total += t.size;
  for (const [index, t] of tables) {
    if (total <= MOST_TABLES) break;
    if (t.uses) continue;
    closeTable(index);
    total -= t.size;
  }
  return total <= MOST_TABLES || !tables.size;
}
// Runs a search on the account's table, brought up to date with the notes that changed since the last one. Waits while the open tables leave no room: a table takes less than the text it covers.
async function withTable<T>(index: AccountIndex, work: (table: Table) => T | Promise<T>): Promise<T> {
  while (!tables.has(index) && !fits(index.size)) await freed.promise;
  const table = tables.get(index) ?? openTable(index);
  tables.delete(index);
  tables.set(index, table);
  table.uses++;
  try {
    // One that waited for another search's update still adds what changed meanwhile.
    while (table.updating) await table.updating;
    await (table.updating = update(table, index).finally(() => { table.updating = undefined; }));
    return await work(table);
  } finally {
    table.uses--;
    if (!table.uses && tables.get(index) !== table) table.db.close();
    freed.resolve();
    freed = Promise.withResolvers();
  }
}
async function update(now: Table, index: AccountIndex) {
  const { db, rows } = now, add = db.query("INSERT INTO notes (rowid, title, body, files, tags, place) VALUES (?, ?, ?, ?, ?, ?)"), name = db.query("INSERT INTO rows (id, mark) VALUES (?, ?)"), spell = db.query("INSERT OR IGNORE INTO spelled VALUES (?)");
  const touch = () => { now.changed = true; now.words = undefined; };
  const drop = (id: string) => { const { row } = rows.get(id)!; db.run("DELETE FROM notes WHERE rowid = ?", [row]); db.run("DELETE FROM rows WHERE row = ?", [row]); rows.delete(id); touch(); };
  // Words met in this update, each written once.
  const left = [...index.notes.values()].reverse(), met = new Set<string>();
  const slice = db.transaction(() => {
    for (const until = performance.now() + SLICE_MS; left.length && performance.now() < until; ) {
      const n = left.pop()!, was = rows.get(n.id);
      if (!n.title && !n.snippet && !n.text.size) { if (was) drop(n.id); continue; }
      const place = `${folderPath(index, n.folderId)} ${dateOf(n.modified)}`, mark = Bun.hash([n.text.mark, n.title, n.snippet, place].join("\n")).toString(36);
      if (was?.mark === mark) continue;
      if (was) drop(n.id);
      const { title, body, files, tags } = columns(n, index), row = Number(name.run(n.id, mark).lastInsertRowid);
      const cells = [title, body, files, tags, place].map(spaced) as [string, string, string, string, string];
      add.run(row, ...cells);
      for (const cell of cells) for (const word of cell.match(WORD) ?? []) if (!met.has(word)) { met.add(word); spell.run(bare(word)); }
      rows.set(n.id, { row, mark });
      touch();
    }
  });
  for (slice(); left.length; slice()) await Bun.sleep(0);
  db.transaction(() => { for (const id of rows.keys()) if (!index.notes.has(id)) drop(id); })();
  now.size = db.query<{ size: number }, []>("SELECT page_count * page_size size FROM pragma_page_count(), pragma_page_size()").get()!.size;
}
// Words read from the table at once, a few milliseconds of work.
const WORDS_READ = 5_000;
function wordsIn(table: Table): Promise<string[]> {
  return table.words ??= (async () => {
    const words: string[] = [], more = table.db.query<{ word: string }, [string, number]>("SELECT word FROM spelled WHERE word > ? LIMIT ?");
    for (let page = more.all("", WORDS_READ); page.length; page = more.all(words.at(-1)!, WORDS_READ)) { for (const { word } of page) words.push(word); await Bun.sleep(0); }
    return words;
  })();
}
/** Each word as the table holds it, English endings cut. */
function rootsOf(words: readonly string[]): string[] {
  using db = new Database(":memory:");
  db.run(`CREATE VIRTUAL TABLE list USING fts5(word, ${TOKENS}); CREATE VIRTUAL TABLE roots USING fts5vocab(list, 'instance')`);
  const add = db.query("INSERT INTO list (rowid, word) VALUES (?, ?)"), roots: string[][] = words.map(() => []);
  db.transaction(() => words.forEach((w, i) => add.run(i, spaced(w))))();
  for (const { doc, term } of db.query<{ doc: number; term: string }, []>("SELECT doc, term FROM roots ORDER BY doc, offset").all()) roots[doc]!.push(term);
  return roots.map((r) => r.join(" "));
}

const quoted = (words: string) => `"${spaced(words).replaceAll('"', '""')}"`;

// Every note holding any word of the query, best first by BM25; newest first with no query. Counts them all; those from `start` to `end` come with excerpts.
/** `near`: words of the query no note holds, with the closest spellings that matched in their place. */
type Page = { count: number; hits: Hit[]; near?: { asked: string; matched: string[] }[] };
export async function rank(notes: NoteMeta[], index: AccountIndex, query: string, start = 0, end = 1): Promise<Page> {
  const terms = bare(query).match(WORD) ?? [];
  if (!query.trim()) return { count: notes.length, hits: [...notes].sort((a, b) => b.modified - a.modified).slice(start, end).map((note) => ({ note, excerpt: note.snippet.slice(0, 100), files: [], apt: true })) };
  if (!terms.length) return { count: 0, hits: [] };
  return withTable(index, (table) => matches(notes, table, index, terms, start, end));
}
async function matches(notes: NoteMeta[], table: Table, index: AccountIndex, terms: string[], start: number, end: number): Promise<Page> {
  const { db } = table, has = db.query("SELECT 1 FROM notes WHERE notes MATCH ? LIMIT 1"), near: { asked: string; matched: string[] }[] = [];
  const begun = db.query<{ word: string }, [string]>("SELECT word FROM spelled WHERE word >= ?1 AND word < ?1 || char(1114111)");
  // A whole word counts twice, as itself and as a word start; the whole phrase once more.
  // Two words may be one in the note, as "note book".
  const wanted = terms.length > 1 ? [quoted(terms.join(" ")), ...terms.slice(1).map((t, i) => quoted(terms[i]! + t))] : [];
  // What finds each word of the query.
  const asked: string[][] = [];
  for (const t of new Set(terms)) {
    const ways: string[] = [];
    asked.push(ways);
    // The table knows English endings; in other scripts a long word also matches without its last letters.
    const root = t.length > 4 && !/\p{sc=Latin}/u.test(t) && !UNSPACED.test(t) ? t.slice(0, t.length > 6 ? -2 : -1) : t;
    // Korean adds endings to words of any length.
    const forms = [quoted(t), ...(t.length > 2 || /\p{sc=Hangul}/u.test(t) ? [`${quoted(root)}*`] : [])];
    ways.push(...forms);
    // English endings are cut from a half word too ("kahs*" reads as "kah*"), so in Latin letters a written word has to begin with it.
    if (t.startsWith("#") || (has.get(forms.join(" OR ")) && (has.get(quoted(t)) || !/\p{sc=Latin}/u.test(t) || begun.all(t).some(({ word }) => has.get(quoted(word)))))) continue;
    // A run of unspaced words found nowhere whole is looked for by its pairs of letters.
    if (UNSPACED.test(t)) { const letters = t.match(/\P{M}\p{M}*/gu)!; ways.push(...letters.slice(1).map((l, i) => quoted(letters[i]! + l))); continue; }
    // Words that hold this one, and those spelled closest to it that a note still has.
    const most = t.length > 7 ? 2 : t.length > 3 ? 1 : 0, close: string[][] = [[], [], []];
    let holding = false;
    await eachInTurn(await wordsIn(table), (word) => {
      if (t.length > 2 && word.includes(t)) { ways.push(quoted(word)); holding = true; }
      else if (most) close[editsApart(word, t, most)]?.push(word);
    });
    const closest = close.slice(0, most + 1).map((words) => words.filter((word) => has.get(quoted(word)))).find((words) => words.length) ?? [];
    ways.push(...closest.map(quoted));
    if (closest.length && !holding) near.push({ asked: t, matched: closest });
  }
  const match = [...wanted, ...asked.flat()].join(" OR "), among = new Map(notes.map((n) => [table.rows.get(n.id)?.row, n]));
  const found = (db.query("SELECT rowid FROM notes WHERE notes MATCH ? ORDER BY bm25(notes, 10, 1, 1, 1, 1)").all(match) as { rowid: number }[]).flatMap(({ rowid }) => among.get(rowid) ?? []);
  const page = found.slice(start, end), apt = aptOf(table, page.map((n) => table.rows.get(n.id)!.row), asked), said = terms.join(" ");
  return { count: found.length, hits: excerpts(page, index, match).map((hit, i) => ({ ...hit, apt: apt[i]! || titled(said, hit.note.title) })), ...(near.length && { near }) };
}
// Which matches, best first, are worth their whole text. A word weighs more the fewer notes hold it. A match needs half
// the weight of the fullest one, or a word of at least average weight that no better match holds.
function aptOf({ db, rows }: Table, page: number[], asked: string[][]): boolean[] {
  if (page.length < 2 || asked.length < 2) return page.map(() => true);
  const holders = db.query<{ notes: number; held: string | null }, [string]>(`SELECT count(*) notes, group_concat(rowid) FILTER (WHERE rowid IN (${page.join()})) held FROM notes WHERE notes MATCH ?`);
  const words = asked.map((ways) => holders.get(ways.join(" OR "))!).filter((w) => w.notes).map((w) => ({ weight: Math.log(rows.size / w.notes), held: new Set(w.held?.split(",").map(Number)) }));
  const weigh = (of: typeof words) => of.reduce((sum, w) => sum + w.weight, 0);
  const holds = page.map((row) => words.filter((w) => w.held.has(row))), most = Math.max(...holds.map(weigh)), average = weigh(words) / words.length, met = new Set<(typeof words)[number]>();
  return holds.map((has, i) => {
    const added = has.some((w) => !met.has(w) && w.weight >= average);
    for (const w of has) met.add(w);
    return !i || added || weigh(has) * 2 >= most;
  });
}
// The notes of one page with the words found marked, in a table of their own that lasts only for this.
function excerpts(notes: NoteMeta[], index: AccountIndex, match: string): Omit<Hit, "apt">[] {
  using db = new Database(":memory:");
  db.run(`CREATE VIRTUAL TABLE page USING fts5(body, files, ${TOKENS})`);
  const add = db.query("INSERT INTO page (rowid, body, files) VALUES (?, ?, ?)"), rows = notes.map((n) => columns(n, index));
  db.transaction(() => rows.forEach((r, i) => add.run(i, spaced(r.body), spaced(r.files))))();
  const marked = new Map((db.query("SELECT rowid, highlight(page, 0, ?1, ?2) AS body, highlight(page, 1, ?1, ?2) AS files FROM page WHERE page MATCH ?3").all(FOUND, END, match) as { rowid: number; body: string; files: string }[]).map((m) => [m.rowid, { body: m.body.replaceAll(GAP, ""), files: m.files.replaceAll(GAP, "") }]));
  // One found by its title, tag or folder alone has no words marked.
  return notes.map((note, i) => { const { body, files } = marked.get(i) ?? rows[i]!; return { note, excerpt: passage(body), files: matchedFiles(note, files) }; });
}

/** Tags used on shared notes, title included, most used first, so a new note reuses them. */
export async function sharedTags(index: AccountIndex, allowed: Set<string>): Promise<string[]> {
  const count = new Map<string, { tag: string; uses: number }>();
  await eachInTurn([...index.notes.values()], (n) => {
    if (!allowed.has(n.folderId)) return;
    for (const t of new Set(`${n.title}\n${textOf(n, index).body}`.match(HASHTAG_RE) ?? [])) {
      const key = standardTag(t.slice(1));
      if (!index.tags.has(tagKey(key))) continue;
      const seen = count.get(key) ?? { tag: t, uses: 0 };
      seen.uses += 1;
      count.set(key, seen);
    }
  });
  return [...count.values()].sort((a, b) => b.uses - a.uses).map((s) => s.tag).slice(0, 40);
}

// One note in two lines: title, folder, date, tags and files, then how it starts.
/** A note in two lines; its folder is left out when it is the folder listed. */
export function skimNote(n: NoteMeta, index: AccountIndex, listing?: string): string {
  // A note of files alone opens with the words in them.
  const { body: text, embeds } = textOf(n, index), body = text.trim() || embeds.filter(isFile).map((e) => e.text.split("\n").slice(1).join(" ")).join(" ").trim() || n.snippet;
  const tags = [...new Set(body.match(HASHTAG_RE) ?? [])].slice(0, 6);
  const kinds = new Map<string, number>();
  for (const e of embeds.filter(isFile)) { const k = kindOf(e.uti); kinds.set(k, (kinds.get(k) ?? 0) + 1); }
  const files = [...kinds].map(([k, c]) => `${c} ${k === "link" ? "card" : k}${c > 1 ? "s" : ""}`);
  const title = n.title.trim();
  const opening = body.split("\n").map((l) => l.trim()).filter((l) => l && l !== title && l !== FFFC).slice(0, 2).join(" · ").replaceAll(FFFC, "").replace(/\s+/g, " ");
  const head = [`- ${title || "Untitled"} (note:${n.id})`, ...(n.folderId === listing ? [] : [folderPath(index, n.folderId)]), timeOf(n.modified, zoneOf(index.accountId)), ...(tags.length ? [tags.join(" ")] : []), ...(files.length ? [files.join(", ")] : [])].join(" · ");
  return opening ? `${head}\n  ${opening.length > 160 ? `${opening.slice(0, 159)}…` : opening}` : head;
}

// A note's key words: three letters or more, tags included, counted per request.
const WORDS = /#?[\p{L}\p{N}][\p{L}\p{M}\p{N}_\-]{2,}/gu;
// Short words and bare numbers are skipped; words common across the notes weigh less, in any language.
const telling = (w: string) => w.startsWith("#") || (w.length >= 4 && !/^\d+$/.test(w));
function wordsOf(n: NoteMeta, index: AccountIndex): Map<string, number> {
  const words = new Map<string, number>();
  const { title, body, files } = columns(n, index);
  for (const w of `${title}\n${body}\n${files}`.toLowerCase().match(WORDS) ?? []) if (telling(w)) words.set(w, (words.get(w) ?? 0) + 1);
  return words;
}

type Related = { note: NoteMeta; shared: string[] };

// Notes sharing the target's key words: frequent in it, rare across the others. Tags count double.
export function relatedNotes(target: NoteMeta, notes: NoteMeta[], index: AccountIndex, limit = 10): Promise<Related[]> {
  return withTable(index, ({ db, rows }) => {
    const uses = wordsOf(target, index), words = [...uses.keys()], roots = rootsOf(words), known = new Map<string, { word: string; uses: number }>();
    // Forms of one word count together.
    words.forEach((word, i) => { const was = known.get(roots[i]!); if (was) was.uses += uses.get(word)!; else if (roots[i]) known.set(roots[i]!, { word, uses: uses.get(word)! }); });
    const others = rows.size - 1, holding = db.query<{ n: number }, [string]>("SELECT count(*) n FROM notes WHERE notes MATCH ?"), rowsWith = db.query<{ rowid: number }, [string]>("SELECT rowid FROM notes WHERE notes MATCH ?");
    const threads = [...known.values()]
      .map(({ word, uses }) => ({ word, uses, others: holding.get(quoted(word))!.n - 1 }))
      .filter((w) => w.others > 0 && w.others <= Math.max(2, others * 0.25))
      .map(({ word, uses, others: held }) => ({ word, weight: Math.log(1 + uses) * Math.log((others + 1) / (held + 1)) * (word.startsWith("#") ? 2 : 1) }))
      .sort((a, b) => b.weight - a.weight);
    const among = new Map(notes.flatMap((n) => (n.id === target.id || !rows.has(n.id) ? [] : [[rows.get(n.id)!.row, n] as const]))), found = new Map<NoteMeta, { score: number; shared: string[] }>();
    // The 20 heaviest words that these notes hold.
    let left = 20;
    for (const { word, weight } of threads) {
      const held = rowsWith.all(quoted(word)).flatMap(({ rowid }) => among.get(rowid) ?? []);
      for (const n of held) { const f = found.get(n) ?? { score: 0, shared: [] }; f.score += weight; f.shared.push(word); found.set(n, f); }
      if (held.length && !--left) break;
    }
    return [...found].map(([note, f]) => ({ note, ...f }))
      // One shared word can be chance: a match takes two, or a shared tag.
      .filter(({ score, shared }) => score > 0 && (shared.length >= 2 || shared.some((w) => w.startsWith("#"))))
      .sort((a, b) => b.score - a.score || b.note.modified - a.note.modified)
      .slice(0, limit)
      .map(({ note, shared }) => ({ note, shared: shared.slice(0, 5) }));
  });
}
