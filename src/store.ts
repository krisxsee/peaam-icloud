import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR, WEB_SESSION_TTL } from "./config";
import type { FolderMeta, NoteMeta } from "./core/index";
import { NO_TEXT } from "./core/text";
import { keyOf, lockKey, lookupHash, newAccountKey, openBytes, openFor, openKey, sealFor, sha256, unlock, unlockWith } from "./crypto";

mkdirSync(DATA_DIR, { recursive: true });
export const db = new Database(join(DATA_DIR, "app.db"), { create: true });
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;");
db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
const metaGet = (key: string): string | null => db.query<{ value: string }, [string]>("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? null;
const metaPut = (key: string, value: string) => db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [key, value]);
// An older index is dropped and rebuilt from Apple on the next call, with the lists read from the same feed. Kept values stay: they hold Undo, which Apple can't give back.
// Those written before layout 11 can't be read. A later change to their form converts them.
const CACHE_SCHEMA = "11";
const layout = metaGet("index_schema");
if (layout !== CACHE_SCHEMA) {
  db.exec("DROP TABLE IF EXISTS idx_folders; DROP TABLE IF EXISTS idx_notes; DROP TABLE IF EXISTS idx_sync; DROP TABLE IF EXISTS idx_search;");
  if (Number(layout) < 11) db.exec("DROP TABLE IF EXISTS kept");
  else db.exec("DELETE FROM kept WHERE key IN ('tags', 'tag_keys', 'paper', 'order')");
  metaPut("index_schema", CACHE_SCHEMA);
}

db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  apple_key TEXT NOT NULL UNIQUE,
  profile BLOB NOT NULL,
  key_slot BLOB NOT NULL,
  apple_state BLOB,
  apple_status TEXT NOT NULL DEFAULT 'reconnect',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS grants (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL,
  include_children INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (account_id, folder_id)
);
CREATE TABLE IF NOT EXISTS web_sessions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key BLOB NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL,
  key BLOB NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  client_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  family TEXT NOT NULL,
  key BLOB NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  rotated_at INTEGER
);
CREATE INDEX IF NOT EXISTS oauth_tokens_family ON oauth_tokens(family);
CREATE TABLE IF NOT EXISTS idx_folders (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL,
  title BLOB NOT NULL,
  parent_id TEXT,
  PRIMARY KEY (account_id, folder_id)
);
CREATE TABLE IF NOT EXISTS idx_notes (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL,
  text BLOB,
  body BLOB,
  size INTEGER,
  text_tag TEXT,
  folder_id TEXT NOT NULL,
  modified INTEGER NOT NULL,
  created INTEGER NOT NULL,
  tag TEXT,
  PRIMARY KEY (account_id, note_id)
);
CREATE TABLE IF NOT EXISTS idx_sync (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  sync_token TEXT NOT NULL,
  complete INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS idx_search (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  layout TEXT NOT NULL,
  data BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS kept (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value BLOB NOT NULL,
  expires_at INTEGER,
  PRIMARY KEY (account_id, key)
);
CREATE TABLE IF NOT EXISTS signin_fails (key TEXT PRIMARY KEY, count INTEGER NOT NULL, strikes INTEGER NOT NULL, until INTEGER NOT NULL, last INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS calls (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  tool TEXT NOT NULL,
  ms INTEGER NOT NULL,
  ok INTEGER NOT NULL,
  why TEXT
);
CREATE INDEX IF NOT EXISTS calls_at ON calls (at);
CREATE TABLE IF NOT EXISTS apple_requests (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  answer TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (at, account_id, kind, answer)
) WITHOUT ROWID;
`);
// Calls saved before reasons were kept have none.
if (!db.query("SELECT 1 FROM pragma_table_info('calls') WHERE name = 'why'").get()) db.exec("ALTER TABLE calls ADD COLUMN why TEXT");
// Sign-ins saved before devices were listed have none; their next visit names them.
if (!db.query("SELECT 1 FROM pragma_table_info('web_sessions') WHERE name = 'device'").get()) db.exec("ALTER TABLE web_sessions ADD COLUMN device TEXT");
// The shape of each note's text; an older one is fetched again, while versions and everything else stay.
const TEXT_SCHEMA = "2";
if (metaGet("text_schema") !== TEXT_SCHEMA) {
  db.exec("UPDATE idx_notes SET text = NULL, text_tag = NULL");
  metaPut("text_schema", TEXT_SCHEMA);
}

export type AppleState = {
  jar: Record<string, string>;
  clientId: string;
  ckUrl: string;
  trustToken: string | null;
  sessionToken: string | null;
};

/** The account's identity, encrypted; the row is found by a keyed hash of the Apple ID. */
type Profile = { apple_id: string; dsid: string };

export type Account = Profile & {
  id: string;
  apple_key: string;
  apple_status: "ok" | "reconnect" | "terms";
  created_at: number;
  updated_at: number;
};

const now = () => Date.now();
const INACTIVE_MS = 30 * 24 * 60 * 60 * 1000;

type AccountRow = { id: string; apple_key: string; profile: Uint8Array; apple_status: Account["apple_status"]; created_at: number; updated_at: number };
function unpack(r: AccountRow | null): Account | null {
  if (!r) return null;
  const { full_name, ...profile } = JSON.parse(openFor(r.id, r.profile)) as Profile & { full_name?: string };
  // An older sign-in also stored the user's name: it goes on the account's next use.
  if (full_name !== undefined) db.run("UPDATE accounts SET profile = ? WHERE id = ?", [sealFor(r.id, JSON.stringify(profile)), r.id]);
  return { id: r.id, apple_key: r.apple_key, apple_status: r.apple_status, created_at: r.created_at, updated_at: r.updated_at, ...profile };
}

export const accounts = {
  get(id: string): Account | null {
    return unpack(db.query<AccountRow, [string]>("SELECT id, apple_key, profile, apple_status, created_at, updated_at FROM accounts WHERE id = ?").get(id));
  },
  /** Signs in with the key the browser derived from the password. After a password change old data can't be opened:
   * the account starts fresh with its folder choices kept, and `fresh` is true. */
  upsert(input: Profile & { state: AppleState; vault: string }): { account: Account; fresh: boolean } {
    const appleKey = lookupHash(input.apple_id);
    const existing = db.query<{ id: string; key_slot: Uint8Array }, [string]>("SELECT id, key_slot FROM accounts WHERE apple_key = ?").get(appleKey);
    const id = existing?.id ?? crypto.randomUUID();
    const opened = existing && openKey(input.vault, existing.key_slot);
    const fresh = !!existing && !opened;
    const revoked = fresh && kept.has(id, "revoked");
    if (fresh) db.transaction(() => ["web_sessions", "oauth_codes", "oauth_tokens", "idx_folders", "idx_notes", "idx_sync", "idx_search", "kept"].forEach((t) => db.run(`DELETE FROM ${t} WHERE account_id = ?`, [id])))();
    const key = opened || newAccountKey();
    unlock(id, key);
    const profile = sealFor(id, JSON.stringify({ apple_id: input.apple_id, dsid: input.dsid } satisfies Profile));
    db.run(
      `INSERT INTO accounts (id, apple_key, profile, key_slot, apple_state, apple_status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'ok', ?, ?)
       ON CONFLICT(apple_key) DO UPDATE SET profile = excluded.profile, key_slot = excluded.key_slot,
         apple_state = excluded.apple_state, apple_status = 'ok', updated_at = excluded.updated_at`,
      [id, appleKey, profile, lockKey(input.vault, key), sealFor(id, JSON.stringify(input.state)), now(), now()],
    );
    // Everything unticked is a folder choice too, so it stays.
    if (revoked) kept.put(id, "revoked", true);
    return { account: accounts.get(id)!, fresh };
  },
  // Everything the account owns goes with it: grants, sessions, tokens, index rows, kept values.
  delete(id: string) {
    db.run("DELETE FROM accounts WHERE id = ?", [id]);
  },
  /** Accounts nobody used for 30 days. */
  idle(): string[] {
    return db.query<{ id: string }, [number]>("SELECT id FROM accounts WHERE updated_at < ?").all(now() - INACTIVE_MS).map((r) => r.id);
  },
  state(id: string): AppleState | null {
    const row = db.query<{ apple_state: Uint8Array | null }, [string]>("SELECT apple_state FROM accounts WHERE id = ?").get(id);
    return row?.apple_state ? (JSON.parse(openFor(id, row.apple_state)) as AppleState) : null;
  },
  saveState(id: string, state: AppleState) {
    db.run("UPDATE accounts SET apple_state = ?, updated_at = ? WHERE id = ?", [sealFor(id, JSON.stringify(state)), now(), id]);
  },
  markReconnect(id: string) {
    db.run("UPDATE accounts SET apple_status = 'reconnect', apple_state = NULL, updated_at = ? WHERE id = ?", [now(), id]);
  },
  markTerms(id: string) {
    db.run("UPDATE accounts SET apple_status = 'terms', updated_at = ? WHERE id = ?", [now(), id]);
  },
  markConnected(id: string) {
    db.run("UPDATE accounts SET apple_status = 'ok', updated_at = ? WHERE id = ?", [now(), id]);
  },
  // A working call or a visit is activity: the 30-day idle purge counts from the last one.
  touch(id: string) {
    db.run("UPDATE accounts SET updated_at = ? WHERE id = ?", [now(), id]);
  },
};

export type Grant = { folder_id: string; include_children: boolean };

export const grants = {
  list(accountId: string): Grant[] {
    return db
      .query<{ folder_id: string; include_children: number }, [string]>("SELECT folder_id, include_children FROM grants WHERE account_id = ?")
      .all(accountId)
      .map((g) => ({ folder_id: g.folder_id, include_children: g.include_children === 1 }));
  },
  replace(accountId: string, list: Grant[]) {
    db.transaction(() => {
      db.run("DELETE FROM grants WHERE account_id = ?", [accountId]);
      const ins = db.prepare("INSERT INTO grants (account_id, folder_id, include_children) VALUES (?, ?, ?)");
      for (const g of list) ins.run(accountId, g.folder_id, g.include_children ? 1 : 0);
    })();
  },
};

// Holds the cookie's hash and the account key locked by the cookie.
export const webSessions = {
  create(accountId: string): string {
    const id = crypto.randomUUID();
    db.run("INSERT INTO web_sessions (id, account_id, key, expires_at) VALUES (?, ?, ?, ?)", [sha256(id), accountId, lockKey(id, keyOf(accountId)), now() + WEB_SESSION_TTL]);
    return id;
  },
  account(id: string | undefined): Account | null {
    if (!id) return null;
    const row = db.query<{ account_id: string; key: Uint8Array; expires_at: number }, [string]>("SELECT account_id, key, expires_at FROM web_sessions WHERE id = ?").get(sha256(id));
    if (!row || row.expires_at < now() || !unlockWith(row.account_id, id, row.key)) return null;
    return accounts.get(row.account_id);
  },
  /** How many browsers are signed in to this Apple ID. */
  count: (appleId: string): number =>
    db.query<{ n: number }, [string, number]>("SELECT count(*) n FROM web_sessions JOIN accounts ON accounts.id = account_id WHERE apple_key = ? AND expires_at > ?").get(lookupHash(appleId), now())!.n,
  /** The account's signed-in browsers, last used first. */
  list: (accountId: string): { id: string; device: string | null; visited: number }[] =>
    db.query<{ id: string; device: string | null; visited: number }, [number, string, number]>("SELECT id, device, expires_at - ? visited FROM web_sessions WHERE account_id = ? AND expires_at > ? ORDER BY expires_at DESC").all(WEB_SESSION_TTL, accountId, now()),
  name(cookie: string, device: string) {
    db.run("UPDATE web_sessions SET device = ? WHERE id = ? AND device IS NULL", [device, sha256(cookie)]);
  },
  // Each visit moves the end 30 days out.
  renew(id: string) {
    db.run("UPDATE web_sessions SET expires_at = ? WHERE id = ?", [now() + WEB_SESSION_TTL, sha256(id)]);
  },
  end(accountId: string, id: string) {
    db.run("DELETE FROM web_sessions WHERE id = ? AND account_id = ?", [id, accountId]);
  },
};

// Wrong sign-in attempts per keyed hash of an IP or Apple ID.
export type SigninFail = { count: number; strikes: number; until: number; last: number };
export const signinFails = {
  get(key: string): SigninFail | null {
    return db.query<SigninFail, [string]>("SELECT count, strikes, until, last FROM signin_fails WHERE key = ?").get(key);
  },
  put(key: string, e: SigninFail) {
    db.run("INSERT OR REPLACE INTO signin_fails (key, count, strikes, until, last) VALUES (?, ?, ?, ?, ?)", [key, e.count, e.strikes, e.until, e.last]);
  },
  delete(key: string) {
    db.run("DELETE FROM signin_fails WHERE key = ?", [key]);
  },
  // Entries with no failure for a day are forgotten.
  sweep() {
    db.run("DELETE FROM signin_fails WHERE last < ?", [now() - 24 * 60 * 60 * 1000]);
  },
};

// One row per tool call, with the reason when it failed and without its content, and the number of requests to Apple by minute, kept 90 days.
export const calls = {
  add(accountId: string, tool: string, ms: number, why: string | null) {
    db.run("INSERT INTO calls (account_id, at, tool, ms, ok, why) VALUES (?, ?, ?, ?, ?, ?)", [accountId, now(), tool, ms, why === null ? 1 : 0, why]);
  },
  /** Counts a request to Apple in its minute. An account erased meanwhile gets no row. */
  apple(accountId: string, kind: string, answer: string) {
    db.run("INSERT INTO apple_requests SELECT id, ?, ?, ?, 1 FROM accounts WHERE id = ? ON CONFLICT DO UPDATE SET count = count + 1", [Math.floor(now() / 60_000) * 60_000, kind, answer, accountId]);
  },
  sweep() {
    for (const table of ["calls", "apple_requests"]) db.run(`DELETE FROM ${table} WHERE at < ?`, [now() - 90 * 24 * 60 * 60 * 1000]);
  },
};

// A code or token is held as its hash, and the account key locked by it.
export const oauth = {
  saveCode(input: { code: string; client_id: string; account_id: string; redirect_uri: string; code_challenge: string; scope: string; ttlMs: number }) {
    db.run(
      "INSERT INTO oauth_codes (code, client_id, account_id, redirect_uri, code_challenge, scope, key, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [sha256(input.code), input.client_id, input.account_id, input.redirect_uri, input.code_challenge, input.scope, lockKey(input.code, keyOf(input.account_id)), now() + input.ttlMs],
    );
  },
  takeCode(code: string) {
    type Row = { code: string; client_id: string; account_id: string; redirect_uri: string; code_challenge: string; scope: string; key: Uint8Array; expires_at: number };
    const row = db.query<Row, [string]>("SELECT * FROM oauth_codes WHERE code = ?").get(sha256(code));
    db.run("DELETE FROM oauth_codes WHERE code = ?", [sha256(code)]);
    return row && row.expires_at > now() ? row : null;
  },
  saveToken(input: { token: string; kind: "access" | "refresh"; client_id: string; account_id: string; scope: string; family: string; ttlMs: number }) {
    db.run(
      "INSERT OR REPLACE INTO oauth_tokens (token_hash, kind, client_id, account_id, scope, family, key, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      [sha256(input.token), input.kind, input.client_id, input.account_id, input.scope, input.family, lockKey(input.token, keyOf(input.account_id)), now() + input.ttlMs],
    );
  },
  tokenRow(tokenHash: string) {
    type Row = { token_hash: string; kind: "access" | "refresh"; client_id: string; account_id: string; scope: string; family: string; key: Uint8Array; expires_at: number; revoked: number; rotated_at: number | null };
    return db.query<Row, [string]>("SELECT * FROM oauth_tokens WHERE token_hash = ?").get(tokenHash);
  },
  token(tokenHash: string) {
    const row = oauth.tokenRow(tokenHash);
    return row && row.expires_at > now() && row.revoked === 0 ? row : null;
  },
  alive(family: string): boolean {
    return !!db.query("SELECT 1 FROM oauth_tokens WHERE family = ? AND revoked = 0 AND expires_at > ?").get(family, now());
  },
  revokeFamily(family: string) {
    db.run("UPDATE oauth_tokens SET revoked = 1, rotated_at = NULL WHERE family = ?", [family]);
  },
  // Ends the client's other connections to the account, with no grace minute.
  revokeOthers(accountId: string, clientId: string, family: string) {
    db.run("UPDATE oauth_tokens SET revoked = 1, rotated_at = NULL WHERE account_id = ? AND client_id = ? AND family != ?", [accountId, clientId, family]);
  },
  // Ends the refresh token just used, stamped so a retry within the grace minute still works. Calls under way keep their access token.
  rotate(tokenHash: string) {
    db.run("UPDATE oauth_tokens SET revoked = 1, rotated_at = ? WHERE token_hash = ?", [now(), tokenHash]);
  },
  /** The clients holding a live refresh token for the account. */
  clients(accountId: string): string[] {
    return db.query<{ client_id: string }, [string, number]>("SELECT DISTINCT client_id FROM oauth_tokens WHERE account_id = ? AND kind = 'refresh' AND revoked = 0 AND expires_at > ?").all(accountId, now()).map((r) => r.client_id);
  },
  // Ends one client at once, with no grace minute.
  revokeClient(accountId: string, clientId: string) {
    db.run("UPDATE oauth_tokens SET revoked = 1, rotated_at = NULL WHERE account_id = ? AND client_id = ?", [accountId, clientId]);
  },
  sweep() {
    // Ended tokens stay as long as an app can come back with one: replaying a refresh token ends its whole chain, and an
    // expired access token is told to refresh rather than sign in.
    db.run("DELETE FROM oauth_tokens WHERE expires_at < ?", [now() - INACTIVE_MS]);
    db.run("DELETE FROM oauth_codes WHERE expires_at < ?", [now()]);
    db.run("DELETE FROM web_sessions WHERE expires_at < ?", [now()]);
  },
};

// One CRDT replica identity per installation; Apple merges our edits under it.
export function replicaId(): Uint8Array {
  const stored = metaGet("replica_id");
  if (stored !== null) return Buffer.from(stored, "base64");
  const id = crypto.getRandomValues(new Uint8Array(16));
  metaPut("replica_id", Buffer.from(id).toString("base64"));
  return id;
}

// The version numbers iCloud's web app last sent, for a start when Apple's pages can't be reached.
export const webVersion = {
  get: <T>(): T | null => JSON.parse(metaGet("web_version") ?? "null"),
  put: (value: unknown) => metaPut("web_version", JSON.stringify(value)),
};

export const noteIndex = {
  loadFolders(accountId: string): FolderMeta[] {
    return db.query<{ folder_id: string; title: Uint8Array; parent_id: string | null }, [string]>(
      "SELECT folder_id, title, parent_id FROM idx_folders WHERE account_id = ?",
    ).all(accountId).map((r) => ({ id: r.folder_id, title: openFor(accountId, r.title), parentId: r.parent_id }));
  },
  count: (accountId: string) => db.query<{ notes: number }, [string]>("SELECT count(*) notes FROM idx_notes WHERE account_id = ?").get(accountId)!.notes,
  /** A note's packed text. */
  text(accountId: string, noteId: string): Uint8Array | null {
    const body = db.query<{ body: Uint8Array | null }, [string, string]>("SELECT body FROM idx_notes WHERE account_id = ? AND note_id = ?").get(accountId, noteId)?.body;
    return body ? openBytes(accountId, body) : null;
  },
  /** The account's search table as last saved; null when it was built another way. */
  table(accountId: string, layout: string): Uint8Array | null {
    const row = db.query<{ data: Uint8Array }, [string, string]>("SELECT data FROM idx_search WHERE account_id = ? AND layout = ?").get(accountId, layout);
    return row ? Bun.zstdDecompressSync(openBytes(accountId, row.data)) : null;
  },
  saveTable: (accountId: string, layout: string, data: Uint8Array) => void db.run("INSERT OR REPLACE INTO idx_search (account_id, layout, data) VALUES (?, ?, ?)", [accountId, layout, sealFor(accountId, Bun.zstdCompressSync(data))]),
  dropTable: (accountId: string) => void db.run("DELETE FROM idx_search WHERE account_id = ?", [accountId]),
  loadNotes(accountId: string): NoteMeta[] {
    return Array.from(db.query<{ note_id: string; text: Uint8Array | null; size: number | null; text_tag: string | null; folder_id: string; modified: number; created: number; tag: string | null }, [string]>(
      "SELECT note_id, text, size, text_tag, folder_id, modified, created, tag FROM idx_notes WHERE account_id = ?",
    ).iterate(accountId), (r) => {
      const [title, snippet, embeds, mark] = r.text ? (JSON.parse(openFor(accountId, r.text)) as [string, string, NoteMeta["embeds"], string?]) : ["", ""];
      return { id: r.note_id, title, snippet, embeds, text: r.size ? { size: r.size, mark } : NO_TEXT, folderId: r.folder_id, modified: r.modified, created: r.created, tag: r.tag ?? undefined, textTag: r.text_tag ?? undefined };
    });
  },
  syncState(accountId: string): { token: string; complete: boolean } | null {
    const row = db.query<{ sync_token: string; complete: number }, [string]>("SELECT sync_token, complete FROM idx_sync WHERE account_id = ?").get(accountId);
    return row ? { token: row.sync_token, complete: row.complete === 1 } : null;
  },
  saveSyncToken(accountId: string, token: string, complete: boolean) {
    db.run("INSERT OR REPLACE INTO idx_sync (account_id, sync_token, complete, updated_at) VALUES (?, ?, ?, ?)", [accountId, token, complete ? 1 : 0, now()]);
  },
  upsertFolder(accountId: string, f: FolderMeta) {
    db.run("INSERT OR REPLACE INTO idx_folders (account_id, folder_id, title, parent_id) VALUES (?, ?, ?, ?)", [accountId, f.id, sealFor(accountId, f.title), f.parentId]);
  },
  deleteFolder(accountId: string, folderId: string) {
    db.run("DELETE FROM idx_folders WHERE account_id = ? AND folder_id = ?", [accountId, folderId]);
  },
  /** Without `data`, the packed text stays as saved. */
  upsertNote(accountId: string, n: NoteMeta & { data?: Uint8Array | null }) {
    db.run(`INSERT INTO idx_notes (account_id, note_id, text, body, size, text_tag, folder_id, modified, created, tag) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET text = excluded.text, body = iif(excluded.size, coalesce(excluded.body, body), NULL), size = excluded.size, text_tag = excluded.text_tag, folder_id = excluded.folder_id, modified = excluded.modified, created = excluded.created, tag = excluded.tag`,
      [accountId, n.id, n.textTag === undefined ? null : sealFor(accountId, JSON.stringify([n.title, n.snippet, n.embeds ?? [], n.text.mark])), n.data ? sealFor(accountId, n.data) : null, n.text.size, n.textTag ?? null, n.folderId, n.modified, n.created, n.tag ?? null]);
  },
  deleteNote(accountId: string, noteId: string) {
    db.run("DELETE FROM idx_notes WHERE account_id = ? AND note_id = ?", [accountId, noteId]);
  },
  clear(accountId: string) {
    db.transaction(() => {
      db.run("DELETE FROM idx_folders WHERE account_id = ?", [accountId]);
      db.run("DELETE FROM idx_notes WHERE account_id = ?", [accountId]);
      db.run("DELETE FROM idx_sync WHERE account_id = ?", [accountId]);
    })();
  },
};

const MOST_KEPT = 50 * 1024 * 1024;
// Encrypted values kept per account beside its index. For a week: each note's versions. For a day: markdown handed out, web sources, pending
// creates, a long folder's order. Until the account is deleted: its tag list, replica maps, last call.
export const kept = {
  get<T>(accountId: string, key: string): T | null {
    const row = db.query<{ value: Uint8Array }, [string, string, number]>("SELECT value FROM kept WHERE account_id = ? AND key = ? AND (expires_at IS NULL OR expires_at > ?)").get(accountId, key, now());
    return row ? (JSON.parse(Bun.zstdDecompressSync(openBytes(accountId, row.value)).toString()) as T) : null;
  },
  /** Whether a value stands, without opening it. */
  has: (accountId: string, key: string): boolean => !!db.query("SELECT 1 FROM kept WHERE account_id = ? AND key = ?").get(accountId, key),
  /** Live keys starting with the prefix, in order. */
  keys(accountId: string, prefix: string): string[] {
    return db.query<{ key: string }, [string, string, string, number]>("SELECT key FROM kept WHERE account_id = ? AND key > ? AND key < ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY key").all(accountId, prefix, `${prefix}~`, now()).map((r) => r.key);
  },
  put(accountId: string, key: string, value: unknown, ttlMs?: number) {
    db.run("INSERT OR REPLACE INTO kept (account_id, key, value, expires_at) VALUES (?, ?, ?, ?)", [accountId, key, sealFor(accountId, Bun.zstdCompressSync(JSON.stringify(value))), ttlMs === undefined ? null : now() + ttlMs]);
    // What is kept for single notes has a ":" in its key. Past the most, the oldest written goes, so no account fills the disk.
    db.run(`DELETE FROM kept WHERE rowid IN (SELECT id FROM (SELECT rowid AS id, sum(length(value)) OVER (ORDER BY rowid DESC) AS size FROM kept WHERE account_id = ? AND key LIKE '%:%') WHERE size > ?)`, [accountId, MOST_KEPT]);
  },
  delete(accountId: string, key: string) {
    db.run("DELETE FROM kept WHERE account_id = ? AND key = ?", [accountId, key]);
  },
  sweep() {
    db.run("DELETE FROM kept WHERE expires_at < ?", [now()]);
  },
};
