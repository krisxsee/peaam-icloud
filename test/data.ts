import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// bunfig.toml loads this before every test: data goes to a folder of its own, locked by a key made for tests, and goes when they end.
export const dir = mkdtempSync(join(tmpdir(), "peaam-test-"));
export const KEY = Buffer.alloc(32, 7).toString("base64");
Object.assign(process.env, { DATA_DIR: dir, DATA_KEY: KEY });
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Date.now runs ahead by every `later`, so a test passes Peaam's waits at once; the clock keeps ticking.
const now = Date.now;
let ahead = 0;
Date.now = () => now() + ahead;
/** A file that moves the clock calls this once at its top for its `later`; the next file starts on the real time. */
export function useClock() {
  afterAll(() => { ahead = 0; });
  return (ms: number) => { ahead += ms; };
}
