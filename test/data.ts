import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// bunfig.toml loads this before every test: data goes to a folder of its own, locked by a key made for tests, and goes when they end.
export const dir = mkdtempSync(join(tmpdir(), "peaam-test-"));
export const KEY = Buffer.alloc(32, 7).toString("base64");
Object.assign(process.env, { DATA_DIR: dir, DATA_KEY: KEY });
afterAll(() => rmSync(dir, { recursive: true, force: true }));
