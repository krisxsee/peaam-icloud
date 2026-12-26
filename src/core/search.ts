import { Database } from "bun:sqlite";
import { descendants, folderPath, isFile, type AccountIndex, type Embed, type NoteMeta } from "./index";
import { EditRefused } from "./edit";
import { OBJECT_REPLACEMENT_CHARACTER as FFFC } from "../apple/codec/noteAttachments";
import { kindOf } from "../apple/codec/uti";
import { HASHTAG_RE } from "../apple/codec/parseNoteMarkdown";
import { standardTag } from "./records";
import { unpackText } from "./text";

export const dateOf = (ms: number): string => (ms ? new Date(ms).toISOString().slice(0, 10) : "");
/** A note's date with its time, which tells the newer of two notes from one day. */
export const timeOf = (ms: number): string => (ms ? `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC` : "");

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
const WORD = /#?[\p{L}\p{M}\p{N}]+/gu;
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

type Hit = { note: NoteMeta; /** How the note starts, or the passage that best matches the query. */ excerpt: string; /** Files the query matches, by kind, name and the words found. */ files: string[] };
type Row = Pick<NoteMeta, "title" | "snippet" | "text" | "embeds"> & { row: number; place: string };
// Each file on a line of its own, its name apart from the text Apple read in it.
const fileLines = (embeds: Embed[]) => embeds.filter(isFile).map((e) => e.text.replace("\n", "\t").replace(/\n/g, " ")).join("\n");
// A note's text as the table takes it.
function columns(n: Pick<Row, "title" | "snippet" | "text" | "embeds">) {
  const { body: text, embeds } = unpackText(n), body = text || n.snippet;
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

// "#" stays part of a word, so a tag matches itself.
const TOKENS = `tokenize = "porter unicode61 remove_diacritics 2 tokenchars '#'"`;
// Each account's search table, in memory only, dropped with its index. It holds the words alone; the text stays with the notes.
type Table = { db: Database; rows: Map<string, Row>; /** The update under way. */ updating?: Promise<void>; /** Every word in the notes, gathered when a query's word is in none. */ words?: string };
const tables = new WeakMap<AccountIndex, Table>();
/** Frees the table's memory at once; the next search builds it again. */
export function closeTable(index: AccountIndex) {
  tables.get(index)?.db.close();
  tables.delete(index);
}

// The account's table, brought up to date with the notes that changed since the last search.
async function tableOf(index: AccountIndex): Promise<Table> {
  let table = tables.get(index);
  if (!table) {
    const db = new Database(":memory:");
    // A tag's bare word has its own column.
    db.run(`CREATE VIRTUAL TABLE notes USING fts5(title, body, files, tags, place, content = '', ${TOKENS})`);
    tables.set(index, table = { db, rows: new Map() });
  }
  const now = table;
  // One that waited for another search's update still adds what changed meanwhile.
  while (now.updating) await now.updating;
  await (now.updating = update(now, index).finally(() => { now.updating = undefined; }));
  return now;
}
// Longest the table's update holds up other accounts at a time.
const SLICE_MS = 20;
async function update(now: Table, index: AccountIndex) {
  const { db, rows } = now, add = db.query("INSERT INTO notes (title, body, files, tags, place) VALUES (?, ?, ?, ?, ?)"), remove = db.query("INSERT INTO notes (notes, rowid, title, body, files, tags, place) VALUES ('delete', ?, ?, ?, ?, ?, ?)");
  // The table finds a note's words by its text as it was added.
  const drop = (was: Row) => { const { title, body, files, tags } = columns(was); remove.run(was.row, title, body, files, tags, was.place); };
  const left = [...index.notes.values()].reverse();
  const slice = db.transaction(() => {
    for (const until = performance.now() + SLICE_MS; left.length && performance.now() < until; ) {
      const n = left.pop()!;
      const was = rows.get(n.id);
      if (!n.title && !n.snippet && !n.text.size) { if (was) { drop(was); rows.delete(n.id); } continue; }
      const place = `${folderPath(index, n.folderId)} ${dateOf(n.modified)}`;
      if (was && was.title === n.title && was.snippet === n.snippet && was.text === n.text && was.place === place) continue;
      if (was) drop(was);
      now.words = undefined;
      const { title, body, files, tags } = columns(n);
      rows.set(n.id, { row: Number(add.run(title, body, files, tags, place).lastInsertRowid), title, snippet: n.snippet, text: n.text, embeds: n.embeds, place });
    }
  });
  for (slice(); left.length; slice()) await Bun.sleep(0);
  db.transaction(() => { for (const [id, was] of rows) if (!index.notes.has(id)) { drop(was); rows.delete(id); now.words = undefined; } })();
}
// Kept as one text: a word cut from a note holds the whole note in memory.
function wordsIn(table: Table): string[] {
  if (table.words === undefined) {
    const words = new Set<string>();
    for (const r of table.rows.values()) {
      const { title, body, files } = columns(r);
      for (const word of bare(`${title}\n${body}\n${files}\n${r.place}`).match(WORD) ?? []) words.add(word);
    }
    table.words = [...words].join(" ");
  }
  return table.words.split(" ");
}

// Scripts written without spaces: a word sits anywhere inside a run of letters.
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u;
const quoted = (words: string) => `"${words.replaceAll('"', '""')}"`;

// Every note holding any word of the query, best first by BM25; newest first with no query. Counts them all; those from `start` to `end` come with excerpts.
type Page = { count: number; hits: Hit[] };
export async function rank(notes: NoteMeta[], index: AccountIndex, query: string, start = 0, end = 1): Promise<Page> {
  const terms = bare(query).match(WORD) ?? [];
  if (!query.trim()) return { count: notes.length, hits: [...notes].sort((a, b) => b.modified - a.modified).slice(start, end).map((note) => ({ note, excerpt: note.snippet.slice(0, 100), files: [] })) };
  if (!terms.length) return { count: 0, hits: [] };
  return matches(notes, await tableOf(index), terms, start, end);
}
function matches(notes: NoteMeta[], table: Table, terms: string[], start: number, end: number): Page {
  const { db } = table, has = db.query("SELECT 1 FROM notes WHERE notes MATCH ? LIMIT 1");
  // A whole word counts twice, as itself and as a word start; the whole phrase once more.
  // Two words may be one in the note, as "note book".
  const wanted = terms.length > 1 ? [quoted(terms.join(" ")), ...terms.slice(1).map((t, i) => quoted(terms[i]! + t))] : [];
  for (const t of new Set(terms)) {
    // The table knows English endings; in other scripts a long word also matches without its last letters.
    const root = t.length > 4 && !/\p{sc=Latin}/u.test(t) && !UNSPACED.test(t) ? t.slice(0, t.length > 6 ? -2 : -1) : t;
    const forms = [quoted(t), ...(t.length > 2 ? [`${quoted(root)}*`] : [])];
    wanted.push(...forms);
    if (t.startsWith("#") || (!UNSPACED.test(t) && has.get(forms.join(" OR ")))) continue;
    // Words that hold this one, and those spelled closest to it.
    let most = t.length > 7 ? 2 : t.length > 3 ? 1 : 0, near: string[] = [];
    for (const word of wordsIn(table)) {
      if ((t.length > 2 || UNSPACED.test(t)) && word.includes(t)) { wanted.push(quoted(word)); continue; }
      const apart = most ? editsApart(word, t, most) : 1;
      if (apart > most) continue;
      if (apart < most) near = [];
      most = apart;
      near.push(quoted(word));
    }
    wanted.push(...near);
  }
  const match = wanted.join(" OR "), among = new Map(notes.map((n) => [table.rows.get(n.id)?.row, n]));
  const found = (db.query("SELECT rowid FROM notes WHERE notes MATCH ? ORDER BY bm25(notes, 10, 1, 1, 1, 1)").all(match) as { rowid: number }[]).flatMap(({ rowid }) => among.get(rowid) ?? []);
  return { count: found.length, hits: excerpts(found.slice(start, end), table, match) };
}
// The notes of one page with the words found marked, in a table of their own that lasts only for this.
function excerpts(notes: NoteMeta[], table: Table, match: string): Hit[] {
  using db = new Database(":memory:");
  db.run(`CREATE VIRTUAL TABLE page USING fts5(body, files, ${TOKENS})`);
  const add = db.query("INSERT INTO page (rowid, body, files) VALUES (?, ?, ?)"), rows = notes.map((n) => columns(table.rows.get(n.id)!));
  db.transaction(() => rows.forEach((r, i) => add.run(i, r.body, r.files)))();
  const marked = new Map((db.query("SELECT rowid, highlight(page, 0, ?1, ?2) AS body, highlight(page, 1, ?1, ?2) AS files FROM page WHERE page MATCH ?3").all(FOUND, END, match) as { rowid: number; body: string; files: string }[]).map((m) => [m.rowid, m]));
  // One found by its title, tag or folder alone has no words marked.
  return notes.map((note, i) => { const { body, files } = marked.get(i) ?? rows[i]!; return { note, excerpt: passage(body), files: matchedFiles(note, files) }; });
}

/** Tags used on shared notes, title included, most used first, so a new note reuses them. */
export function sharedTags(index: AccountIndex, allowed: Set<string>): string[] {
  const count = new Map<string, { tag: string; uses: number }>();
  for (const n of index.notes.values()) {
    if (!allowed.has(n.folderId)) continue;
    for (const t of new Set(`${n.title}\n${unpackText(n).body}`.match(HASHTAG_RE) ?? [])) {
      const key = standardTag(t.slice(1));
      if (!index.tags.has(key)) continue;
      const seen = count.get(key) ?? { tag: t, uses: 0 };
      seen.uses += 1;
      count.set(key, seen);
    }
  }
  return [...count.values()].sort((a, b) => b.uses - a.uses).map((s) => s.tag).slice(0, 40);
}

// One note in two lines: title, folder, date, tags and files, then how it starts.
export function skimNote(n: NoteMeta, index: AccountIndex): string {
  // A note of files alone opens with the words in them.
  const { body: text, embeds } = unpackText(n), body = text.trim() || embeds.filter(isFile).map((e) => e.text.split("\n").slice(1).join(" ")).join(" ").trim() || n.snippet;
  const tags = [...new Set(body.match(HASHTAG_RE) ?? [])].slice(0, 6);
  const kinds = new Map<string, number>();
  for (const e of embeds.filter(isFile)) { const k = kindOf(e.uti); kinds.set(k, (kinds.get(k) ?? 0) + 1); }
  const files = [...kinds].map(([k, c]) => `${c} ${k === "link" ? "card" : k}${c > 1 ? "s" : ""}`);
  const title = n.title.trim();
  const opening = body.split("\n").map((l) => l.trim()).filter((l) => l && l !== title && l !== FFFC).slice(0, 2).join(" · ").replaceAll(FFFC, "").replace(/\s+/g, " ");
  const head = [`- ${title || "Untitled"} (note:${n.id})`, folderPath(index, n.folderId), timeOf(n.modified), ...(tags.length ? [tags.join(" ")] : []), ...(files.length ? [files.join(", ")] : [])].join(" · ");
  return opening ? `${head}\n  ${opening.length > 160 ? `${opening.slice(0, 159)}…` : opening}` : head;
}

// A note's key words: three letters or more, tags included, counted per request.
const WORDS = /#?[\p{L}\p{N}][\p{L}\p{M}\p{N}_\-]{2,}/gu;
// Short words and bare numbers are skipped; words common across the notes weigh less, in any language.
const telling = (w: string) => w.startsWith("#") || (w.length >= 4 && !/^\d+$/.test(w));
function wordsOf(n: NoteMeta): Map<string, number> {
  const words = new Map<string, number>();
  const { title, body, files } = columns(n);
  for (const w of `${title}\n${body}\n${files}`.toLowerCase().match(WORDS) ?? []) if (telling(w)) words.set(w, (words.get(w) ?? 0) + 1);
  return words;
}

type Related = { note: NoteMeta; shared: string[] };

// Notes sharing the target's key words: frequent in it, rare across the others. Tags count double.
export function relatedNotes(target: NoteMeta, notes: NoteMeta[], limit = 10): Related[] {
  const others = notes.filter((n) => n.id !== target.id);
  if (!others.length) return [];
  const df = new Map<string, number>();
  const counts = new Map(others.map((n) => [n, wordsOf(n)]));
  for (const words of counts.values()) for (const w of words.keys()) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = (w: string) => Math.log((others.length + 1) / ((df.get(w) ?? 0) + 1)) * (w.startsWith("#") ? 2 : 1);
  const threads = [...wordsOf(target)]
    .filter(([w]) => (df.get(w) ?? 0) > 0 && (df.get(w) ?? 0) <= Math.max(2, others.length * 0.25))
    .map(([w, tf]) => ({ w, weight: Math.log(1 + tf) * idf(w) }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 20);
  return others
    .map((n) => {
      const words = counts.get(n)!;
      const shared = threads.filter((t) => words.has(t.w));
      // One shared word can be chance: a match takes two, or a shared tag.
      const real = shared.length >= 2 || shared.some((t) => t.w.startsWith("#"));
      return { note: n, score: real ? shared.reduce((sum, t) => sum + t.weight, 0) : 0, shared: shared.slice(0, 5).map((t) => t.w) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.note.modified - a.note.modified)
    .slice(0, limit)
    .map(({ note, shared }) => ({ note, shared }));
}
