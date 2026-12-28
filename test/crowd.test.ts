// Many large accounts on one real server at once, started on data of its own with no way out to Apple. Run: bun test
import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { dir, KEY } from "./data";
import { callTool, NOWHERE, root, start } from "./serve";

test("many large accounts at once: no call gets stuck (51.3, 67.3)", async () => {
  // Peaam counts 1 KB a note against 250 MB, so three of these fit at once and the others wait their turn.
  const data = join(dir, "many"), ACCOUNTS = 4, NOTES = 70_000, SHARED = 100;
  mkdirSync(data);
  // Filled by a process of its own, since the store opens one database per process.
  const fill = Bun.spawnSync(["bun", "-e", `
    const { accounts, oauth, grants, noteIndex, db } = await import("./src/store"), { packText } = await import("./src/core/text");
    const body = packText("lantern market", []);
    for (let a = 0; a < ${ACCOUNTS}; a++) {
      const { id } = accounts.upsert({ apple_id: a + "@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: "${NOWHERE}", trustToken: null, sessionToken: null } }).account;
      grants.replace(id, [{ folder_id: "F", include_children: true }]);
      oauth.saveToken({ token: "t" + a, kind: "access", client_id: "c", account_id: id, scope: "notes", family: "f" + a, ttlMs: 3_600_000 });
      db.transaction(() => { for (const f of ["F", "P"]) noteIndex.upsertFolder(id, { id: f, title: f, parentId: null }); for (let i = 0; i < ${NOTES}; i++) noteIndex.upsertNote(id, { id: "N" + i, title: "t" + i, snippet: "s", text: body.text, data: i < ${SHARED} ? body.data : null, folderId: i < ${SHARED} ? "F" : "P", modified: i, created: i, tag: "1", textTag: "1" }); noteIndex.saveSyncToken(id, "s", true); })();
    }`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY } });
  expect(fill.stderr.toString()).toBe("");
  const many = await start("src/server.ts", data);
  try {
    const answers = await Promise.all(Array.from({ length: ACCOUNTS * 3 }, (_, i) => callTool(many, `t${i % ACCOUNTS}`, "search", { query: "lantern" })));
    expect(answers.filter((a) => !a.includes("lantern market"))).toEqual([]);
    expect(many.child.exitCode).toBeNull();
  } finally { await many.stop(); }
}, 30_000);
