import { Database } from "bun:sqlite";
import { descendants, folderPath, isFile, type AccountIndex, type NoteMeta } from "./index";
import { EditRefused } from "./edit";
import { OBJECT_REPLACEMENT_CHARACTER as FFFC } from "../apple/codec/noteAttachments";
import { kindOf } from "../apple/codec/uti";
import { HASHTAG_RE } from "../apple/codec/parseNoteMarkdown";
import { standardTag } from "./records";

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
const WORD = /#?[\p{L}\p{M}\p{N}]+/gu;
// One substitution, one swap of neighbours, or one letter more or less.
function oneEditApart(a: string, b: string): boolean {
  if (a.length === b.length) {
    let i = 0; while (i < a.length && a[i] === b[i]) i++;
    if (i === a.length) return true;
    return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  let i = 0; while (i < s.length && s[i] === l[i]) i++;
  return s.slice(i) === l.slice(i + 1);
}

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

// Each account's search table, in memory only, dropped with its index.
const tables = new WeakMap<AccountIndex, { db: Database; rows: Map<string, Row> }>();

// The account's table, brought up to date with the notes that changed since the last search.
function tableOf(index: AccountIndex): Database {
  let table = tables.get(index);
  if (!table) {
    const db = new Database(":memory:");
    // "#" stays part of a word, so a tag matches itself; its bare word has its own column.
    db.run(`CREATE VIRTUAL TABLE notes USING fts5(title, body, files, tags, place, id UNINDEXED, tokenize = "porter unicode61 remove_diacritics 2 tokenchars '#'")`);
    db.run("CREATE VIRTUAL TABLE words USING fts5vocab(notes, row)");
    tables.set(index, table = { db, rows: new Map() });
  }
  const { db, rows } = table, add = db.query("INSERT INTO notes (title, body, files, tags, place, id) VALUES (?, ?, ?, ?, ?, ?)"), drop = db.query("DELETE FROM notes WHERE rowid = ?");
  db.transaction(() => {
    for (const [id, was] of rows) if (!index.notes.has(id)) { drop.run(was.row); rows.delete(id); }
    for (const n of index.notes.values()) {
      const was = rows.get(n.id), title = n.title, body = n.body || n.snippet, files = fileLines(n);
      if (!title && !body && !files) { if (was) { drop.run(was.row); rows.delete(n.id); } continue; }
      const place = `${folderPath(index, n.folderId)} ${dateOf(n.modified)}`;
      if (was && was.title === title && was.body === body && was.files === files && was.place === place) continue;
      if (was) drop.run(was.row);
      const tags = (`${title}\n${body}`.match(HASHTAG_RE) ?? []).map((t) => t.slice(1)).join(" ");
      rows.set(n.id, { row: Number(add.run(title, body, files, tags, place, n.id).lastInsertRowid), title, body, files, place });
    }
  })();
  return db;
}

// Scripts written without spaces: a word sits anywhere inside a run of letters.
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u;
const quoted = (words: string) => `"${words.replaceAll('"', '""')}"`;

// Every note holding any word of the query, best first by BM25; newest first with no query.
export function rank(notes: NoteMeta[], index: AccountIndex, query: string): Hit[] {
  const terms = query.toLowerCase().match(WORD) ?? [];
  if (!query.trim()) return [...notes].sort((a, b) => b.modified - a.modified).map((note) => ({ note, excerpt: note.snippet.slice(0, 100), files: [] }));
  if (!terms.length) return [];
  const db = tableOf(index), has = db.query("SELECT 1 FROM notes WHERE notes MATCH ? LIMIT 1");
  // A whole word counts twice, as itself and as a word start; the whole phrase once more.
  const wanted = terms.length > 1 ? [quoted(terms.join(" "))] : [];
  for (const t of new Set(terms)) {
    const forms = [quoted(t), ...(t.length > 2 ? [`${quoted(t)}*`] : [])];
    wanted.push(...forms);
    if (t.startsWith("#") || (!UNSPACED.test(t) && has.get(forms.join(" OR ")))) continue;
    for (const { term } of db.query("SELECT term FROM words").all() as { term: string }[])
      if ((t.length > 2 || UNSPACED.test(t)) && term.includes(t) || (t.length > 4 && Math.abs(term.length - t.length) < 2 && oneEditApart(term, t))) wanted.push(quoted(term));
  }
  const among = new Map(notes.map((n) => [n.id, n]));
  const found = db.query("SELECT id, snippet(notes, 1, '', '', '…', 16) AS excerpt, highlight(notes, 2, ?, ?) AS files FROM notes WHERE notes MATCH ? ORDER BY bm25(notes, 10, 1, 1, 1, 1)").all(FOUND, END, wanted.join(" OR ")) as { id: string; excerpt: string; files: string }[];
  return found.flatMap(({ id, excerpt, files }) => { const note = among.get(id); return note ? [{ note, excerpt, files: matchedFiles(note, files) }] : []; });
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
  const head = [`- ${title || "Untitled"} (note:${n.id})`, folderPath(index, n.folderId), dateOf(n.modified), ...(tags.length ? [tags.join(" ")] : []), ...(files.length ? [files.join(", ")] : [])].join(" · ");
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
