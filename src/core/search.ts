import { Database } from "bun:sqlite";
import { descendants, folderPath, isFile, type AccountIndex, type NoteMeta } from "./index";
import { EditRefused } from "./edit";
import { OBJECT_REPLACEMENT_CHARACTER as FFFC } from "../apple/codec/noteAttachments";
import { kindOf } from "../apple/codec/uti";
import { HASHTAG_RE } from "../apple/codec/parseNoteMarkdown";
import { standardTag } from "./records";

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
type Row = { row: number; title: string; body: string; files: string; place: string };
// Each file on a line of its own, its name apart from the text Apple read in it.
const fileLines = (n: NoteMeta) => (n.embeds ?? []).filter(isFile).map((e) => e.text.replace("\n", "\t").replace(/\n/g, " ")).join("\n");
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

// Each account's search table, in memory only, dropped with its index.
type Table = { db: Database; rows: Map<string, Row>; /** Every word in the notes, gathered when a query's word is in none. */ words?: Set<string> };
const tables = new WeakMap<AccountIndex, Table>();

// The account's table, brought up to date with the notes that changed since the last search.
function tableOf(index: AccountIndex): Table {
  let table = tables.get(index);
  if (!table) {
    const db = new Database(":memory:");
    // "#" stays part of a word, so a tag matches itself; its bare word has its own column.
    db.run(`CREATE VIRTUAL TABLE notes USING fts5(title, body, files, tags, place, id UNINDEXED, tokenize = "porter unicode61 remove_diacritics 2 tokenchars '#'")`);
    tables.set(index, table = { db, rows: new Map() });
  }
  const now = table, { db, rows } = now, add = db.query("INSERT INTO notes (title, body, files, tags, place, id) VALUES (?, ?, ?, ?, ?, ?)"), drop = db.query("DELETE FROM notes WHERE rowid = ?");
  db.transaction(() => {
    for (const [id, was] of rows) if (!index.notes.has(id)) { drop.run(was.row); rows.delete(id); now.words = undefined; }
    for (const n of index.notes.values()) {
      const was = rows.get(n.id), title = n.title, body = n.body || n.snippet, files = fileLines(n);
      if (!title && !body && !files) { if (was) { drop.run(was.row); rows.delete(n.id); } continue; }
      const place = `${folderPath(index, n.folderId)} ${dateOf(n.modified)}`;
      if (was && was.title === title && was.body === body && was.files === files && was.place === place) continue;
      if (was) drop.run(was.row);
      now.words = undefined;
      const tags = (`${title}\n${body}`.match(HASHTAG_RE) ?? []).map((t) => t.slice(1)).join(" ");
      rows.set(n.id, { row: Number(add.run(title, body, files, tags, place, n.id).lastInsertRowid), title, body, files, place });
    }
  })();
  return now;
}
const wordsIn = (table: Table) => (table.words ??= new Set([...table.rows.values()].flatMap((r) => bare(`${r.title}\n${r.body}\n${r.files}\n${r.place}`).match(WORD) ?? [])));

// Scripts written without spaces: a word sits anywhere inside a run of letters.
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u;
const quoted = (words: string) => `"${words.replaceAll('"', '""')}"`;

// Every note holding any word of the query, best first by BM25; newest first with no query.
export function rank(notes: NoteMeta[], index: AccountIndex, query: string): Hit[] {
  const terms = bare(query).match(WORD) ?? [];
  if (!query.trim()) return [...notes].sort((a, b) => b.modified - a.modified).map((note) => ({ note, excerpt: note.snippet.slice(0, 100), files: [] }));
  if (!terms.length) return [];
  const table = tableOf(index), { db } = table, has = db.query("SELECT 1 FROM notes WHERE notes MATCH ? LIMIT 1");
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
  const among = new Map(notes.map((n) => [n.id, n]));
  const found = db.query("SELECT id, highlight(notes, 1, ?1, ?2) AS body, highlight(notes, 2, ?1, ?2) AS files FROM notes WHERE notes MATCH ?3 ORDER BY bm25(notes, 10, 1, 1, 1, 1)").all(FOUND, END, wanted.join(" OR ")) as { id: string; body: string; files: string }[];
  return found.flatMap(({ id, body, files }) => { const note = among.get(id); return note ? [{ note, excerpt: passage(body), files: matchedFiles(note, files) }] : []; });
}

/** Tags used on shared notes, title included, most used first, so a new note reuses them. */
export function sharedTags(index: AccountIndex, allowed: Set<string>): string[] {
  const count = new Map<string, { tag: string; uses: number }>();
  for (const n of index.notes.values()) {
    if (!allowed.has(n.folderId)) continue;
    for (const t of new Set(`${n.title}\n${n.body}`.match(HASHTAG_RE) ?? [])) {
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
  const body = n.body.trim() || (n.embeds ?? []).filter(isFile).map((e) => e.text.split("\n").slice(1).join(" ")).join(" ").trim() || n.snippet;
  const tags = [...new Set(body.match(HASHTAG_RE) ?? [])].slice(0, 6);
  const kinds = new Map<string, number>();
  for (const e of (n.embeds ?? []).filter(isFile)) { const k = kindOf(e.uti); kinds.set(k, (kinds.get(k) ?? 0) + 1); }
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
  for (const w of `${n.title}\n${n.body || n.snippet}\n${fileLines(n)}`.toLowerCase().match(WORDS) ?? []) if (telling(w)) words.set(w, (words.get(w) ?? 0) + 1);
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
