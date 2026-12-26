import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync } from "node:crypto";
import { join } from "node:path";
import { DATA_DIR } from "./config";

// AES-256-GCM + HMAC-SHA-256 with HKDF-derived subkeys from a single master.
function loadKey(): Uint8Array {
  const env = process.env.DATA_KEY;
  if (env) {
    const key = Buffer.from(env, "base64");
    if (key.length !== 32) throw new Error("DATA_KEY must decode to 32 bytes");
    return key;
  }
  if (process.env.NODE_ENV === "production") throw new Error("DATA_KEY is required in production: 32 random bytes, base64. Keep it out of the data directory.");
  mkdirSync(DATA_DIR, { recursive: true });
  const path = join(DATA_DIR, "dev.key");
  if (!existsSync(path)) {
    writeFileSync(path, Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"), { mode: 0o600 });
    console.warn("[crypto] DATA_KEY unset, generated a dev key at", path);
  }
  return Buffer.from(readFileSync(path, "utf8").trim(), "base64");
}

const master = loadKey();
// One master, one HKDF subkey per purpose.
const subkey = (info: string) => Buffer.from(hkdfSync("sha256", master, new Uint8Array(32), info, 32));
const lookupKey = subkey("lookup");
const signKey = subkey("sign");

// Keyed hash that finds an Apple ID.
export const lookupHash = (value: string): string => createHmac("sha256", lookupKey).update(value.trim().toLowerCase()).digest("hex");

/** A short code the user reads out from Settings: it marks their log lines, so a report finds them. */
export const supportCode = (accountId: string): string => createHash("sha256").update(`support:${accountId}`).digest("hex").slice(0, 8).toUpperCase();
/** A keyed signature: a value the service handed out comes back only unchanged. */
export const sign = (value: string): string => createHmac("sha256", signKey).update(value).digest("base64url");

function sealWith(key: Uint8Array, value: string | Uint8Array): Uint8Array {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const box = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([iv, box, cipher.getAuthTag()]);
}

function openWith(key: Uint8Array, blob: Uint8Array): Buffer {
  const b = Buffer.from(blob);
  const decipher = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
  decipher.setAuthTag(b.subarray(b.length - 16));
  return Buffer.concat([decipher.update(b.subarray(12, b.length - 16)), decipher.final()]);
}

// Each account's random key seals all it owns. Disk holds it locked by the user's secret mixed with the master.
// Memory holds it until the account idles.
const unlocked = new Map<string, { key: Buffer; usedAt: number }>();
const slotKey = (secret: string) => Buffer.from(hkdfSync("sha256", secret, master, "slot", 32));

export const newAccountKey = (): Buffer => Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
export const lockKey = (secret: string, key: Buffer): Uint8Array => sealWith(slotKey(secret), key.toString("base64"));
export function openKey(secret: string, slot: Uint8Array): Buffer | null {
  try {
    return Buffer.from(openWith(slotKey(secret), slot).toString(), "base64");
  } catch {
    return null;
  }
}
export const unlock = (accountId: string, key: Buffer) => void unlocked.set(accountId, { key, usedAt: Date.now() });
/** Opens the account's key with a secret the user presented; false when it does not fit. */
export function unlockWith(accountId: string, secret: string, slot: Uint8Array): boolean {
  const key = openKey(secret, slot);
  if (key) unlock(accountId, key);
  return !!key;
}
export function keyOf(accountId: string): Buffer {
  const entry = unlocked.get(accountId);
  if (!entry) throw new Error("Account locked: no request of its user is open");
  entry.usedAt = Date.now();
  return entry.key;
}
export const lock = (accountId: string) => void unlocked.delete(accountId);
/** Keys idle past `ms` leave memory, unless the account still works in the background. */
export function lockIdle(ms: number, busy: (accountId: string) => boolean) {
  for (const [id, e] of unlocked) if (Date.now() - e.usedAt > ms && !busy(id)) unlocked.delete(id);
}

export const sealFor = (accountId: string, value: string | Uint8Array): Uint8Array => sealWith(keyOf(accountId), value);
export const openFor = (accountId: string, blob: Uint8Array): string => openBytes(accountId, blob).toString();
export const openBytes = (accountId: string, blob: Uint8Array): Buffer => openWith(keyOf(accountId), blob);

export function token(bytes = 32): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("base64url");
}

export const sha256 = (input: string): string => createHash("sha256").update(input).digest("base64url");
