// Starts the real server on data of its own, with made-up accounts and no way out to Apple. Where a test needs Apple's storage, a store stands in for it. Run: bun test
import { dir, KEY } from "./data";
import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import * as mupdf from "mupdf";
import sharp from "sharp";
import type { Fault } from "../src/addon";
import { hearAlerts } from "../src/alert";
import { authRoutes } from "../src/apple/auth";
import { sha256, supportCode } from "../src/crypto";
import { handleMcp } from "../src/mcp";
import { issueCode, oauthRoutes } from "../src/oauth";
import { accounts, grants, kept, noteIndex, oauth, webSessions } from "../src/store";
import { packText } from "../src/core/text";
import { webRoutes } from "../src/web/routes";

import { callTool, NOWHERE, OFFLINE, post, root, rpc, start, visit, freePort, type Server } from "./serve";
const account = (apple_id: string) => {
  const { id } = accounts.upsert({ apple_id, dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
  accounts.markReconnect(id);
  return id;
};
const fid = (folder: string) => `F-${sha256(folder).slice(0, 12)}`, nid = (folder: string) => `N-${sha256(folder).slice(0, 12)}`;
/** An account signed in while Apple is down: Peaam answers from what it holds. Its folders and notes are shared unless left out of `shared`. */
const live = (apple_id: string, folders: Record<string, [title: string, text: string]>, shared = Object.keys(folders)) => {
  const { id } = accounts.upsert({ apple_id, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: NOWHERE, trustToken: null, sessionToken: null } }).account;
  grants.replace(id, shared.map((folder) => ({ folder_id: fid(folder), include_children: true })));
  for (const [folder, [title, text]] of Object.entries(folders)) {
    noteIndex.upsertFolder(id, { id: fid(folder), title: folder, parentId: null });
    noteIndex.upsertNote(id, { id: nid(folder), title, snippet: text, ...packText(`${title}\n${text}`, []), folderId: fid(folder), modified: 1, created: 1, tag: "1", textTag: "1" });
  }
  noteIndex.saveSyncToken(id, "s", true);
  return id;
};
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const register = async (s: Server, uri: string, client_name = "Claude") => (await (await visit(s, "/oauth/register", undefined, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name, redirect_uris: [uri] }) })).json() as { client_id: string }).client_id;
// What an app sends the user to the connect page with.
const asks = (client_id: string, redirect_uri: string) => ({ client_id, redirect_uri, response_type: "code", code_challenge: sha256("secret"), code_challenge_method: "S256", state: "xyz" });
const settingsOf = async (cookie: string) => (await visit(server, "/settings", cookie)).text();
const devices = (page: string) => [...page.matchAll(/name="device" value="([^"]+)"/g)].map((m) => m[1]!);
const ticked = (page: string) => [...page.matchAll(/name="folder" value="([^"]+)" checked/g)].map((m) => m[1]!);

let server: Server;
beforeAll(async () => { server = await start("src/server.ts", dir); });
afterAll(() => server.stop());

/** Connects an AI app as it does itself: registers, trades the code of a consent for tokens. */
async function connect(id: string, uri = CLAUDE, name = "Claude") {
  const client = await register(server, uri, name);
  const code = (account_id = id) => issueCode({ client_id: client, account_id, redirect_uri: uri, code_challenge: sha256("secret") });
  const token = async (form: Record<string, string>) => { const res = await post(server, "/oauth/token", { client_id: client, ...form }); return { status: res.status, ...(await res.json() as { access_token: string; refresh_token: string }) }; };
  const trade = (code: string, code_verifier = "secret") => token({ grant_type: "authorization_code", code, redirect_uri: uri, code_verifier });
  const refresh = (refresh_token: string) => token({ grant_type: "refresh_token", refresh_token });
  return { client, code, trade, refresh };
}

describe("connecting and leaving", () => {
  test("an app connects with a one-time code, and refreshes (4.1, 4.7)", async () => {
    const id = live("connect@example.test", { Ideas: ["Ferry times", "Board at nine"], Diary: ["Ferry diary", "Kept private"] }, []);
    const app = await connect(id), asked = asks(app.client, CLAUDE), request = `/oauth/authorize?${new URLSearchParams(asked)}`;
    // Signed out: the app's request leads to sign-in, which holds the way back to it.
    const away = await visit(server, request), signIn = new URL(away.headers.get("location")!, server.url), back = signIn.searchParams.get("next")!;
    expect(signIn.origin).toBe(server.url);
    expect((await visit(server, signIn.pathname + signIn.search)).status).toBe(200);
    const cookie = webSessions.create(id), consent = await (await visit(server, back, cookie)).text();
    expect(consent).toContain(`name="folder" value="${fid("Ideas")}"`);
    const allow = async () => new URL((await post(server, "/oauth/authorize", { ...asked, folder: fid("Ideas"), decision: "allow" }, cookie)).headers.get("location")!);
    const to = await allow(), code = to.searchParams.get("code")!;
    expect([`${to.origin}${to.pathname}`, to.searchParams.get("state")]).toEqual([CLAUDE, "xyz"]);
    expect((await app.trade((await allow()).searchParams.get("code")!, "wrong")).status).toBe(400);
    const tokens = await app.trade(code);
    expect(tokens.status).toBe(200);
    expect((await app.trade(code)).status).toBe(400);
    expect((await rpc(server, tokens.access_token, "tools/list")).status).toBe(200);
    const found = await callTool(server, tokens.access_token, "search", { query: "ferry" });
    expect(found).toContain("Board at nine");
    expect(found).not.toContain("Kept private");
    const next = await app.refresh(tokens.refresh_token);
    expect((await rpc(server, next.access_token, "tools/list")).status).toBe(200);
    // For a lost reply the used token works again within its minute.
    expect((await app.refresh(tokens.refresh_token)).status).toBe(200);
    // Played after its minute, it ends the whole chain. The clock moves here, so this process answers.
    try {
      setSystemTime(new Date(Date.now() + 2 * 60_000));
      expect((await oauthRoutes.request("/token", { method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", client_id: app.client, refresh_token: tokens.refresh_token }) })).status).toBe(400);
    } finally { setSystemTime(); }
    expect((await rpc(server, next.access_token, "tools/list")).status).toBe(401);
    expect((await app.refresh(next.refresh_token)).status).toBe(400);
  });
  test("a disconnected app loses access on its next call, the other stays (4.5, 56.1)", async () => {
    const id = account("apps@example.test"), cookie = webSessions.create(id), claude = await connect(id), chatgpt = await connect(id, "https://chatgpt.com/connector/oauth/abc-1", "ChatGPT");
    const one = await claude.trade(claude.code()), two = await chatgpt.trade(chatgpt.code());
    for (const { access_token } of [one, two]) expect((await rpc(server, access_token, "tools/list")).status).toBe(200);
    const listed = await settingsOf(cookie);
    for (const name of ["Claude", "ChatGPT"]) expect(listed).toContain(name);
    await post(server, "/disconnect", { client: claude.client }, cookie);
    expect((await rpc(server, one.access_token, "tools/list")).status).toBe(401);
    expect((await claude.refresh(one.refresh_token)).status).toBe(400);
    expect((await rpc(server, two.access_token, "tools/list")).status).toBe(200);
    expect((await chatgpt.refresh(two.refresh_token)).status).toBe(200);
    expect((await visit(server, "/settings", cookie)).status).toBe(200);
  });
  test("an app that connects again ends its earlier connection, the other stays (4.13)", async () => {
    const id = live("again@example.test", { Ideas: ["Ferry times", "Board at nine"] });
    const claude = await connect(id), chatgpt = await connect(id, "https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT");
    const other = await chatgpt.trade(chatgpt.code()), first = await claude.trade(claude.code()), second = await claude.trade(claude.code());
    expect((await rpc(server, first.access_token, "tools/list")).status).toBe(401);
    expect((await claude.refresh(first.refresh_token)).status).toBe(400);
    expect((await rpc(server, second.access_token, "tools/list")).status).toBe(200);
    expect((await claude.refresh(second.refresh_token)).status).toBe(200);
    expect((await rpc(server, other.access_token, "tools/list")).status).toBe(200);
    expect((await chatgpt.refresh(other.refresh_token)).status).toBe(200);
  });

  test("a signed-out browser is out, and the app stays", async () => {
    const id = live("browsers@example.test", { Ideas: ["Ferry times", "Board at nine"] }), here = webSessions.create(id), [own] = devices(await settingsOf(here));
    const there = webSessions.create(id), app = await connect(id), { access_token } = await app.trade(app.code());
    expect((await visit(server, "/settings", there)).status).toBe(200);
    const other = devices(await settingsOf(here)).filter((d) => d !== own);
    expect(other.length).toBe(1);
    await post(server, "/logout", { device: other[0]! }, here);
    const gone = await visit(server, "/settings", there);
    expect(gone.status).not.toBe(200);
    expect(await gone.text()).not.toContain("browsers@example.test");
    expect(await settingsOf(here)).toContain("browsers@example.test");
    expect((await rpc(server, access_token, "tools/list")).status).toBe(200);
  });
  test("signing out all devices leaves nothing, and only that account goes (57.1)", async () => {
    const id = live("erase@example.test", { Zanzibar: ["Ferry times", "Board at nine"] }), other = live("stays@example.test", { Lisbon: ["Tram times", "Leaves at six"] });
    const [cookie, second, theirs] = [webSessions.create(id), webSessions.create(id), webSessions.create(other)], app = await connect(id), tokens = await app.trade(app.code()), stays = await app.trade(app.code(other));
    // The screen says the notes stay, before the user confirms.
    const screen = await settingsOf(cookie);
    expect(screen).toMatch(/Apple notes stay/i);
    expect(screen).toContain('action="/disconnect"');
    await post(server, "/erase", {}, cookie);
    for (const browser of [cookie, second]) expect((await visit(server, "/settings", browser)).status).not.toBe(200);
    expect((await rpc(server, tokens.access_token, "tools/list")).status).toBe(401);
    expect((await app.refresh(tokens.refresh_token)).status).toBe(400);
    // The same Apple ID again is a newcomer: sent to pick folders, none of them picked.
    const back = webSessions.create(live("erase@example.test", {}));
    expect((await visit(server, "/settings", back)).headers.get("location")).toBe("/folders");
    expect(ticked(await (await visit(server, "/folders", back)).text())).toEqual([]);
    expect(ticked(await (await visit(server, "/folders", theirs)).text())).toEqual([fid("Lisbon")]);
    expect(await callTool(server, stays.access_token, "search", { query: "tram" })).toContain("Leaves at six");
  });
});

describe("two accounts", () => {
  test("one can't end, list or read what the other has (6.1, 6.2)", async () => {
    const a = live("a@example.test", { Zanzibar: ["Harbour tickets", "Boat at noon"] }), b = live("b@example.test", { Lisbon: ["Tram tickets", "Leaves at six"] }), [ca, cb] = [webSessions.create(a), webSessions.create(b)];
    // Both use one AI app.
    const app = await connect(a), one = await app.trade(app.code(a)), two = await app.trade(app.code(b));
    const mine = await callTool(server, one.access_token, "search", { query: "tickets" });
    expect(mine).toContain("Boat at noon");
    for (const hidden of ["Tram", "Lisbon", "Leaves at six"]) expect(mine).not.toContain(hidden);
    expect(await callTool(server, two.access_token, "search", { query: "tickets" })).toContain("Leaves at six");
    // The other's note answers exactly as one that doesn't exist.
    for (const [name, args] of [["read", {}], ["edit", { markdown: "Gone" }], ["move", { name: "Gone" }], ["delete", {}]] as const) {
      const at = async (id: string) => (await callTool(server, one.access_token, name, { reference: `note:${id}`, ...args })).replaceAll(id, "?");
      expect([name, await at(nid("Lisbon"))]).toEqual([name, await at(nid("Nowhere"))]);
    }
    expect(await callTool(server, two.access_token, "search", { query: "tickets" })).toContain("Leaves at six");
    // Each browser shows its own folder choices, and can't end the other's app or device.
    expect(ticked(await (await visit(server, "/folders", ca)).text())).toEqual([fid("Zanzibar")]);
    expect(ticked(await (await visit(server, "/folders", cb)).text())).toEqual([fid("Lisbon")]);
    await post(server, "/logout", { device: devices(await settingsOf(ca))[0]! }, cb);
    await post(server, "/disconnect", { client: app.client }, cb);
    expect((await visit(server, "/settings", ca)).status).toBe(200);
    expect((await rpc(server, one.access_token, "tools/list")).status).toBe(200);
    expect((await rpc(server, two.access_token, "tools/list")).status).toBe(401);
  });
  test("what they store and ask is unreadable on disk and absent from the log (53.5, 57.4)", async () => {
    const id = live("private@example.test", { quince: ["marmalade", "marmalade recipe"] }), cookie = webSessions.create(id), app = await connect(id), { access_token } = await app.trade(app.code());
    kept.put(id, `version:${nid("quince")}:1`, "marmalade");
    // The note's text goes through Peaam and out to the app.
    expect(await callTool(server, access_token, "search", { query: "marmalade" })).toContain("marmalade recipe");
    for (const [name, args] of [["read", { reference: "marmalade" }], ["edit", { reference: "marmalade", markdown: "marmalade" }], ["delete", { references: ["marmalade", "marmalade 2"] }], ["search", { query: ["marmalade"], nope: 1 }]] as const) await callTool(server, access_token, name, args);
    expect(server.log()).toContain(supportCode(id));
    const files = readdirSync(dir).filter((f) => /^app\.db|\.log$/.test(f)).map((f) => [f, readFileSync(join(dir, f))] as const);
    for (const word of ["marmalade", "quince", "private@example.test", access_token, cookie]) expect(files.filter(([, bytes]) => bytes.includes(word)).map(([f]) => f)).toEqual([]);
  });
});

test("forms and sign-in steps from other sites are refused and change nothing (4.10)", async () => {
  const id = live("forms@example.test", { Zanzibar: ["Ferry times", "Board at nine"] }), [here, there] = [webSessions.create(id), webSessions.create(id)], app = await connect(id), { access_token } = await app.trade(app.code());
  const [own] = devices(await settingsOf(here)), other = devices(await settingsOf(here)).find((d) => d !== own)!;
  const forms: [string, Record<string, string>][] = [["/folders", {}], ["/disconnect", { client: app.client }], ["/logout", { device: other }], ["/oauth/authorize", { ...asks(app.client, CLAUDE), folder: fid("Zanzibar"), decision: "allow" }], ["/erase", {}]];
  const step = (path: string, Origin: string) => visit(server, `/auth/${path}`, undefined, { method: "POST", body: "{}", headers: { Origin, "Content-Type": "application/json" } });
  for (const [path, form] of [...forms, ["/terms/check", {}], ["/pcs", {}]] as typeof forms) {
    const res = await post(server, path, form, here, "https://evil.test");
    expect([path, res.status >= 400, res.headers.get("location")]).toEqual([path, true, null]);
  }
  for (const path of ["start", "signin-init", "signin-complete", "discover-2fa", "send-code", "verify-code", "account-login"]) {
    const [theirs, ours] = [await step(path, "https://evil.test"), await step(path, server.url)];
    expect([path, theirs.status >= 400, theirs.status === ours.status]).toEqual([path, true, false]);
  }
  for (const browser of [here, there]) expect((await visit(server, "/settings", browser)).status).toBe(200);
  expect((await rpc(server, access_token, "tools/list")).status).toBe(200);
  expect(ticked(await (await visit(server, "/folders", here)).text())).toEqual([fid("Zanzibar")]);
  // The same from this site's pages works.
  const [untick, disconnect, logout, allow, erase] = forms.map(([path, form]) => () => post(server, path, form, here));
  expect((await allow!()).headers.get("location")).toContain("code=");
  await logout!();
  expect((await visit(server, "/settings", there)).status).not.toBe(200);
  await untick!();
  expect(ticked(await (await visit(server, "/folders", here)).text())).toEqual([]);
  await disconnect!();
  expect((await rpc(server, access_token, "tools/list")).status).toBe(401);
  expect((await visit(server, "/folders", here)).status).toBe(200);
  await erase!();
  expect((await visit(server, "/folders", here)).status).not.toBe(200);
});

/** A sign-in from the page up to the password Apple judges. Stops at the step that refused it. */
async function signsIn(accountName: string, password: "right" | "wrong", cookie?: string) {
  const send = async (path: string, body: object) => { const res = await authRoutes.request(path, { method: "POST", headers: { "Content-Type": "application/json", ...(cookie && { Cookie: `web_session=${cookie}` }) }, body: JSON.stringify(body) }); return { status: res.status, ...(await res.json() as { ok: boolean; sid?: string; error?: string }) }; };
  const started = await send("/start", { accountName });
  return started.ok ? send("/signin-complete", { sid: started.sid, m1: password }) : started;
}
const appleJudges = () => fakeApple((url, body) => url.includes("/signin/complete") && body.m1 === "wrong" ? Response.json({ serviceErrors: [{ code: "-20101" }] }, { status: 401 }) : Response.json({}));

test("wrong passwords and too many starts pause only that Apple ID, never others on the same Wi-Fi (1.2, 67.1, 67.2)", async () => {
  const restore = appleJudges();
  try {
    for (let i = 1; i <= 3; i++) expect([i, (await signsIn("paused@example.test", "wrong")).status]).toEqual([i, 200]);
    const paused = await signsIn("Paused@example.test", "right");
    expect([paused.status, paused.error]).toEqual([429, "Too many wrong attempts. Try again in 15 minutes."]);
    for (let i = 1; i <= 6; i++) expect([i, (await signsIn("restless@example.test", "right")).status]).toEqual([i, i > 5 ? 429 : 200]);
    // Fifty people on launch day, from the same address, each with an Apple ID of their own.
    for (let i = 0; i < 50; i++) expect([i, (await signsIn(`person${i}@example.test`, "right")).status]).toEqual([i, 200]);
  } finally { restore(); }
});

test("a code Apple answers with 409 counts by Apple's verdict on it, on a device or by text (1.15)", async () => {
  const said: Record<string, unknown> = { right: { securityCode: { valid: true } }, wrong: { securityCode: { valid: false } }, silent: { serviceErrors: [{ code: "-1" }] } };
  for (const hasTrustedDevices of [true, false]) {
    const trusted: string[] = [];
    const restore = fakeApple((url, body) => {
      if (url.endsWith("/appleauth/auth")) return new Response(`<script class="boot_args">${JSON.stringify({ direct: { hasTrustedDevices, twoSV: { phoneNumberVerification: { trustedPhoneNumber: { id: 1 } } } } })}</script>`);
      if (url.endsWith(hasTrustedDevices ? "/verify/trusteddevice/securitycode" : "/verify/phone/securitycode")) return Response.json(said[body.securityCode.code], { status: 409 });
      if (url.endsWith("/2sv/trust")) trusted.push(url);
      return Response.json({});
    });
    try {
      const send = async (path: string, body: object) => await (await authRoutes.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json() as { ok: boolean; sid: string; error?: string };
      const { sid } = await send("/start", { accountName: `code-${hasTrustedDevices}@example.test` });
      await send("/discover-2fa", { sid });
      expect((await send("/verify-code", { sid, code: "wrong" })).error).toContain("incorrect or expired");
      expect((await send("/verify-code", { sid, code: "silent" })).error).toContain("Apple could not check the code");
      expect(trusted).toHaveLength(0);
      expect((await send("/verify-code", { sid, code: "right" })).ok).toBe(true);
      expect(trusted).toHaveLength(1);
    } finally { restore(); }
  }
});

test("reports of refused sign-ins tell people apart without their Apple ID (1.16)", async () => {
  const heard: Fault[] = [];
  // Apple refuses the password step, then can't be reached at all.
  let away = false;
  const restore = fakeApple((url) => { if (away) throw new Error("away"); return url.includes("/signin/complete") ? Response.json({}, { status: 503 }) : Response.json({}); });
  hearAlerts((f) => heard.push(f));
  try {
    for (const who of ["twice@example.test", "Twice@example.test", "once@example.test"]) await signsIn(who, "right");
    away = true;
    await signsIn("once@example.test", "right");
  } finally { hearAlerts(undefined); restore(); }
  const [first, again, other, unreached] = heard.map((f) => f.code);
  expect(heard).toHaveLength(4);
  expect(first).toMatch(/^[0-9A-F]{8}$/);
  expect([again === first, other === first, unreached === other]).toEqual([true, false, true]);
  expect(JSON.stringify(heard)).not.toMatch(/twice|once|example/i);
});

test("per address the connect page takes 30 requests a minute, and a refusal says how long to wait (67.2)", async () => {
  const data = join(dir, "wifi");
  mkdirSync(data);
  const own = await start("src/server.ts", data);
  try {
    const app = await register(own, CLAUDE), path = `/oauth/authorize?${new URLSearchParams(asks(app, CLAUDE))}`;
    for (let i = 1; i <= 30; i++) expect([i, (await visit(own, path)).status === 429]).toEqual([i, false]);
    const refused = await visit(own, path);
    expect(refused.status).toBe(429);
    expect(await refused.text()).toMatch(/\d+ (second|minute)/);
  } finally { await own.stop(); }
});

describe("tools", () => {
  test("an update keeps each tool's name and inputs and requires nothing new, so nobody approves again (4.8)", async () => {
    oauth.saveToken({ token: "tools", kind: "access", client_id: "app", account_id: account("tools@example.test"), scope: "notes", family: "t", ttlMs: 60_000 });
    type Listed = { name: string; description?: string; inputSchema: { properties?: object; required?: string[] } };
    const { tools } = (await rpc(server, "tools", "tools/list")).body.result as { tools: Listed[] };
    // Written out from mcp.md. report_problem comes only when the host files reports.
    const inputs = {
      search: ["query", "folder", "after", "before", "type", "related", "cursor"],
      read: ["reference", "references", "section", "attachments", "svg", "history", "cursor"],
      create: ["markdown", "notes", "folder", "title", "body"],
      edit: ["reference", "references", "markdown", "edits", "restore", "old", "new", "all"],
      move: ["reference", "references", "folder", "name"],
      delete: ["reference", "references"],
    };
    const sorted = (all: Record<string, string[]>) => Object.fromEntries(Object.entries(all).map(([name, keys]) => [name, [...keys].sort()]));
    expect(sorted(Object.fromEntries(tools.map((t) => [t.name, Object.keys(t.inputSchema.properties ?? {})])))).toEqual(sorted(inputs));
    // In mcp.md every input is optional or one of several, so none is required.
    for (const t of tools) expect([t.name, t.inputSchema.required ?? []]).toEqual([t.name, []]);
    // Of the tool text, mcp.md fixes only this: delete says to read a described note first, and ask.
    const remove = tools.find((t) => t.name === "delete")!.description;
    expect(remove).toMatch(/\bread\b/i);
    expect(remove).toMatch(/\bask\b/i);
    // Claude apps cut a tool's text and the server's instructions past 2,048 characters.
    for (const t of tools) expect([t.name, (t.description ?? "").length <= 2048]).toEqual([t.name, true]);
    const hello = (await rpc(server, "tools", "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).body.result as { instructions: string };
    expect(hello.instructions.length).toBeGreaterThan(0);
    expect(hello.instructions.length).toBeLessThanOrEqual(2048);
  });
  test("each documented form of an input is accepted", async () => {
    oauth.saveToken({ token: "forms", kind: "access", client_id: "app", account_id: account("inputs@example.test"), scope: "notes", family: "i", ttlMs: 60_000 });
    const note = "note:N", pair = { old: "a", new: "b" }, day = "2026-09-01";
    const forms: [string, object][] = [
      ["search", {}], ["search", { query: "x".repeat(1000), folder: "Ideas", after: day, before: day, cursor: "c" }], ["search", { related: note }],
      ...["image", "drawing", "scan", "pdf", "audio", "video", "link", "file"].map((type): [string, object] => ["search", { type }]),
      ["read", { reference: note, section: "Day 1", attachments: false, svg: true, history: true, cursor: "c" }], ["read", { references: [note, "Ideas"], section: ["Day 1", "Day 2"], attachments: ["F"], history: day }], ["read", { references: note }],
      ["create", { markdown: "# A", folder: "Ideas" }], ["create", { notes: ["# A", "# B"] }], ["create", { notes: "# A" }], ["create", { folder: "Ideas" }],
      ["edit", { reference: note, markdown: "# A" }], ["edit", { reference: note, edits: [pair, { ...pair, all: true }, { new: "c" }] }], ["edit", { references: [note], edits: pair }], ["edit", { reference: note, restore: day }],
      ["move", { reference: note, folder: "Ideas", name: "A" }], ["move", { references: [note, "Ideas"], folder: "Ideas" }],
      ["delete", { reference: note }], ["delete", { references: [note, "Ideas"] }], ["delete", { references: note }],
    ];
    // An input taken goes on to the step that needs Apple. One refused stops before it.
    for (const [name, args] of forms) expect([name, args, (await callTool(server, "forms", name, args)).includes(`${server.url}/settings`)]).toEqual([name, args, true]);
    expect(await callTool(server, "forms", "search", { type: "zip" })).not.toContain("/settings");
  });
  test("AI apps ask to allow only what changes notes: reading is marked safe, deleting and rewriting are marked (4.6)", async () => {
    oauth.saveToken({ token: "hints", kind: "access", client_id: "app", account_id: account("hints@example.test"), scope: "notes", family: "h", ttlMs: 60_000 });
    type Listed = { name: string; title?: string; annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean } };
    const { tools } = (await rpc(server, "hints", "tools/list")).body.result as { tools: Listed[] };
    for (const t of tools) expect([t.name, !!(t.title ?? t.annotations?.title), typeof t.annotations?.readOnlyHint, typeof t.annotations?.destructiveHint]).toEqual([t.name, true, "boolean", "boolean"]);
    const hint = Object.fromEntries(tools.map(({ name, annotations: a }) => [name, [a?.readOnlyHint, a?.destructiveHint, a?.openWorldHint === true]]));
    expect(hint).toEqual({ search: [true, false, false], read: [true, false, false], create: [false, false, true], edit: [false, false, true], move: [false, false, false], delete: [false, false, false] });
  });
  test("a call without a session at Apple says where to sign in (69.1)", async () => {
    oauth.saveToken({ token: "ended", kind: "access", client_id: "app", account_id: account("ended@example.test"), scope: "notes", family: "e", ttlMs: 60_000 });
    expect(await callTool(server, "ended", "search", { query: "x" })).toContain(`${server.url}/settings`);
  });
});

test("only the real address of a known AI skips the warning (4.4)", async () => {
  const cookie = webSessions.create(live("unknown@example.test", { Ideas: ["Ferry times", "Board at nine"] }));
  const open = async (uri: string) => {
    const page = await (await visit(server, `/oauth/authorize?${new URLSearchParams(asks(await register(server, uri), uri))}`, cookie)).text();
    // A tick the browser requires before the form with Allow goes.
    return { title: /<h1>([^<]*)<\/h1>/.exec(page)?.[1] ?? "", tick: (page.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? []).filter((box) => / required\b/.test(box) && !/ checked\b/.test(box)).length };
  };
  // Each calls itself Claude.
  for (const uri of ["https://evil.test/cb", "https://claude.ai.evil.test/api/mcp/auth_callback", "https://claude.ai/other", `${CLAUDE}?x=1`]) {
    const { title, tick } = await open(uri);
    expect([uri, title.includes(new URL(uri).hostname), title.includes("Claude"), tick]).toEqual([uri, true, false, 1]);
  }
  expect((await open("http://localhost:51/cb")).tick).toBe(0);
});

// The file server runs as Fly runs it: in production, with none of the main server's settings.
test("damaged, locked and huge files get a clear answer, and the next file opens (16.1, 16.2, 16.3, 16.11, 58.3)", async () => {
  const files = join(dir, "files");
  mkdirSync(files);
  const pdf = (options: string, page = `BT /F 9 Tf 9 280 Td ${"(Garden ticket for the early market) Tj 0 -12 Td ".repeat(20)}ET`) => {
    const doc = new mupdf.PDFDocument();
    doc.insertPage(-1, doc.addPage([0, 0, 300, 300], 0, doc.addObject({ Font: { F: doc.addSimpleFont(new mupdf.Font("Helvetica")) } }), page));
    return doc.saveToBuffer(options).asUint8Array().slice();
  };
  // The page of words with a picture this many points wide and tall beside them.
  const shot = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#c33" } }).png().toBuffer();
  const pictured = (side: number) => {
    const doc = new mupdf.PDFDocument(), page = `BT /F 9 Tf 9 280 Td ${"(Garden ticket for the early market) Tj 0 -12 Td ".repeat(20)}ET q ${side} 0 0 ${side} 190 20 cm /P Do Q`;
    doc.insertPage(-1, doc.addPage([0, 0, 300, 300], 0, doc.addObject({ Font: { F: doc.addSimpleFont(new mupdf.Font("Helvetica")) }, XObject: { P: doc.addImage(new mupdf.Image(shot)) } }), page));
    return doc.saveToBuffer("").asUint8Array().slice();
  };
  writeFileSync(join(files, "photo.pdf"), pictured(100));
  writeFileSync(join(files, "logo.pdf"), pictured(20));
  const good = pdf("");
  // Both hold the same 100 words: a map among its slanting streets, a table in its straight cells.
  const places = Array.from({ length: 100 }, (_, i) => [(i % 10) * 29 + 5, Math.floor(i / 10) * 29 + 9] as const), words = places.map(([x, y], i) => `BT /F 5 Tf ${x} ${y} Td (Harbour${i}) Tj ET`).join(" ");
  writeFileSync(join(files, "map.pdf"), pdf("", places.flatMap(([x, y]) => [`${x} ${y} m ${x + 25} ${y + 12} l S`, `${x} ${y} m ${x + 9} ${y + 25} l S`]).join(" ") + words));
  writeFileSync(join(files, "table.pdf"), pdf("", places.flatMap(([x, y]) => [`${x} ${y} 27 27 re S`, `${x} ${y} m ${x + 27} ${y} l S`]).join(" ") + words));
  writeFileSync(join(files, "good.pdf"), good);
  writeFileSync(join(files, "cut.pdf"), good.slice(0, 60));
  writeFileSync(join(files, "locked.pdf"), pdf("encrypt=aes-256,user-password=secret,owner-password=secret"));
  writeFileSync(join(files, "noise.pdf"), crypto.getRandomValues(new Uint8Array(5000)));
  writeFileSync(join(files, "empty.pdf"), "");
  writeFileSync(join(files, "broken.png"), Buffer.from("89504e470d0a1a0a00000000", "hex"));
  await sharp({ create: { width: 16_000, height: 16_000, channels: 3, background: "#fff" } }).png().toFile(join(files, "huge.png"));
  const web = Bun.serve({ port: 0, fetch: (req) => new Response(Bun.file(join(files, new URL(req.url).pathname))) }), opener = await start("src/files.ts", dir, { NODE_ENV: "production" });
  const open = async (name: string) => {
    const res = await fetch(opener.url, { method: "POST", body: JSON.stringify({ url: `http://localhost:${web.port}/${name}`, id: "X", name, type: name.endsWith("pdf") ? "com.adobe.pdf" : "public.png", own: true, at: "File 1 of 1", room: 50_000, from: 1 }) });
    return (await res.json() as { type: string; text?: string }[]).map((b) => b.text ?? b.type).join(" ");
  };
  try {
    expect(await open("good.pdf")).toContain("Garden ticket");
    expect(await open("locked.pdf")).toMatch(/locked\.pdf[^]*password/);
    for (const name of ["cut.pdf", "noise.pdf", "empty.pdf", "broken.png"]) {
      const said = await open(name);
      expect([name, said.includes(name), /could not|couldn't|can't|cannot/i.test(said), said.endsWith("image")]).toEqual([name, true, true, false]);
    }
    expect(await open("huge.png")).toContain("huge.png");
    expect(await open("good.pdf")).toContain("Garden ticket");
    // A photo beside the words comes too, a logo doesn't.
    expect([/Garden ticket[^]*image$/.test(await open("photo.pdf")), (await open("logo.pdf")).endsWith("image")]).toEqual([true, false]);
    // Each draws more shapes than it has words, so it comes as words and as a picture.
    for (const name of ["map.pdf", "table.pdf"]) expect([name, /Harbour42[^]*image$/.test(await open(name))]).toEqual([name, true]);
  } finally { web.stop(true); await opener.stop(); }
}, 30_000);

// Releases are git tags, newest first. A checkout without them skips this.
const releases = Bun.spawnSync(["git", "tag", "--sort=-v:refname", "--list", "v*"], { cwd: root }).stdout.toString().split("\n").filter(Boolean);
/** The code of a released version, unpacked to run beside this one. */
function release(tag: string) {
  const at = join(dir, `release-${tag}`);
  if (existsSync(at)) return at;
  mkdirSync(at);
  expect(Bun.spawnSync(["sh", "-c", `git archive ${tag} src package.json bun.lock tsconfig.json | tar -x -C "${at}"`], { cwd: root }).exitCode).toBe(0);
  // Its own packages, from Bun's cache on this computer.
  const installed = Bun.spawnSync(["bun", "install", "--frozen-lockfile", "--production", "--ignore-scripts"], { cwd: at, env: { ...process.env, ...OFFLINE } });
  expect([tag, installed.exitCode, installed.stderr.toString().match(/error.*/)?.[0]]).toEqual([tag, 0, undefined]);
  return at;
}

test.skipIf(!releases.length)("a database from an older release opens: sign-ins, apps and folder choices stay (74.1)", async () => {
  const newest = release(releases[0]!), oldest = release(releases.at(-1)!);
  const run = (cwd: string, data: string, script: string) => {
    const done = Bun.spawnSync(["bun", "-e", script], { cwd, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY } });
    expect(done.stderr.toString()).toBe("");
    return done.stdout.toString().trim();
  };
  // Back to the release before, and on from the oldest one there is.
  for (const [writer, reader, data] of [[root, newest, join(dir, "back")], [oldest, root, join(dir, "older")]] as const) {
    mkdirSync(data);
    const [id, cookie, chosen] = run(writer, data, `
      const { accounts, oauth, grants, webSessions } = await import("./src/store");
      const { id } = accounts.upsert({ apple_id: "older@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
      accounts.markReconnect(id); grants.replace(id, [{ folder_id: "F", include_children: true }]);
      oauth.saveToken({ token: "older", kind: "access", client_id: "c", account_id: id, scope: "notes", family: "f", ttlMs: 3_600_000 });
      console.log(id); console.log(webSessions.create(id)); console.log(JSON.stringify(grants.list(id)));`).split("\n");
    const now = await start("src/server.ts", data, undefined, reader);
    try {
      expect((await visit(now, "/settings", cookie)).status).toBe(200);
      expect((await rpc(now, "older", "tools/list")).status).toBe(200);
      expect(run(reader, data, `const { grants } = await import("./src/store"); console.log(JSON.stringify(grants.list("${id}")));`)).toBe(chosen!);
    } finally { await now.stop(); }
  }
}, 60_000);

test("after a restart for a deploy, the connected AI and the browser go on without signing in again (60.1)", async () => {
  const data = join(dir, "restart");
  mkdirSync(data);
  const fill = Bun.spawnSync(["bun", "-e", `
    const { accounts, oauth, grants, webSessions } = await import("./src/store");
    const { id } = accounts.upsert({ apple_id: "restart@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
    accounts.markReconnect(id); grants.replace(id, [{ folder_id: "F", include_children: true }]);
    oauth.saveToken({ token: "restart", kind: "access", client_id: "c", account_id: id, scope: "notes", family: "f", ttlMs: 3_600_000 });
    console.log(webSessions.create(id));`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY } }), cookie = fill.stdout.toString().trim();
  expect(fill.stderr.toString()).toBe("");
  const before = await start("src/server.ts", data);
  expect((await rpc(before, "restart", "tools/list")).status).toBe(200);
  await before.stop();
  const after = await start("src/server.ts", data);
  try {
    expect((await rpc(after, "restart", "tools/list")).status).toBe(200);
    expect((await visit(after, "/settings", cookie)).status).toBe(200);
  } finally { await after.stop(); }
});

test("a fresh install set up as the README says takes an AI app, with no add-on (66.1)", async () => {
  const data = join(dir, "fresh"), BASE_URL = "https://notes.example.test";
  mkdirSync(data);
  const own = await start("src/server.ts", data, { NODE_ENV: "production", BASE_URL, DATA_KEY: KEY, DATA_DIR: data });
  try {
    expect(await (await visit(own, "/healthz")).text()).toBe("ok");
    const home = await visit(own, "/");
    expect(home.status).toBe(200);
    const refused = await visit(own, "/mcp", undefined, { method: "POST" });
    expect([refused.status, refused.headers.get("www-authenticate")]).toEqual([401, expect.stringContaining(BASE_URL)]);
    const client = await register(own, CLAUDE), asked = asks(client, CLAUDE);
    // Only the user's sign-in at Apple is stood in for.
    const fill = Bun.spawnSync(["bun", "-e", `
      const { accounts, noteIndex, webSessions } = await import("./src/store");
      const { id } = accounts.upsert({ apple_id: "fresh@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: "${NOWHERE}", trustToken: null, sessionToken: null } }).account;
      noteIndex.upsertFolder(id, { id: "F", title: "Ideas", parentId: null }); noteIndex.saveSyncToken(id, "s", true);
      console.log(webSessions.create(id));`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY } }), cookie = fill.stdout.toString().trim();
    expect(fill.stderr.toString()).toBe("");
    const form = async (path: string, body: Record<string, string>, headers = {}) => visit(own, path, undefined, { method: "POST", body: new URLSearchParams(body), headers });
    const consent = await (await visit(own, `/oauth/authorize?${new URLSearchParams(asked)}`, cookie)).text();
    const allowed = await form("/oauth/authorize", { ...asked, folder: "F", decision: "allow" }, { Origin: BASE_URL, Cookie: `web_session=${cookie}` });
    const code = new URL(allowed.headers.get("location")!).searchParams.get("code")!;
    const traded = await form("/oauth/token", { grant_type: "authorization_code", client_id: client, code, redirect_uri: CLAUDE, code_verifier: "secret" });
    expect(traded.status).toBe(200);
    const { access_token } = await traded.json() as { access_token: string }, listed = await rpc(own, access_token, "tools/list");
    expect((listed.body.result.tools as { name: string }[]).map((t) => t.name).sort()).toEqual(["create", "delete", "edit", "move", "read", "search"]);
    const settings = await (await visit(own, "/settings", cookie)).text(), reply = await callTool(own, access_token, "search", {});
    expect(reply).toContain("Ideas");
    // No page, tool or reply names a plan or asks for money.
    for (const shown of [await home.text(), consent, settings, reply]) expect(shown).not.toMatch(/pricing|per month|\/mo\b|subscri|payment|upgrade|free trial|choose plan|your plan/i);
  } finally { await own.stop(); }
});

// A store standing in for Apple's storage in this process: `answer` gets each request that leaves this computer.
function fakeApple(answer: (url: string, body: any) => Response) {
  const real = globalThis.fetch;
  globalThis.fetch = Object.assign(async (...[url, init]: Parameters<typeof fetch>) => (String(url).startsWith("http://localhost") ? real(url, init) : answer(String(url), typeof init?.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : undefined)), { preconnect: real.preconnect });
  return () => { globalThis.fetch = real; };
}
// An account with a live session at Apple and one shared folder, loaded.
const connected = (apple_id: string, ckUrl = "https://apple.test") => {
  const { id } = accounts.upsert({ apple_id, dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl, trustToken: "trust", sessionToken: "s" } }).account;
  grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
  noteIndex.upsertFolder(id, { id: "Ideas", title: "Ideas", parentId: null });
  noteIndex.saveSyncToken(id, "s", true);
  return id;
};
const noChanges = () => Response.json({ zones: [{ records: [], syncToken: "s", moreComing: false }] });
const tool = async (id: string, name: string, args: object) => ((await (await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), id)).json()) as any).result as { content: { text: string }[]; isError?: boolean };
test("Connect an AI app. Signed in already: only Allow is asked, and a known app at its exact address needs no tick (4.2, 4.11)", async () => {
  const id = connected("signed@example.test"), cookie = webSessions.create(id), app = await connect(id), uri = "https://claude.ai/api/mcp/auth_callback";
  const asked = { client_id: app.client, redirect_uri: uri, response_type: "code", code_challenge: sha256("secret"), code_challenge_method: "S256", state: "xyz" };
  const restore = fakeApple(() => noChanges());
  try {
    const res = await webRoutes.request(`/oauth/authorize?${new URLSearchParams(asked)}`, { headers: { Cookie: `web_session=${cookie}` } }), screen = await res.text();
    expect(res.status).toBe(200);
    expect(screen).toContain("Allow Claude?");
    // No sign-in, no tick to give, and the folders picked before stand ticked.
    for (const more of ['type="password"', 'type="email"', 'class="trust"', "Sign in to iCloud"]) expect(screen).not.toContain(more);
    expect(screen).toMatch(/name="folder" value="Ideas" checked/);
    const allowed = await webRoutes.request("/oauth/authorize", { method: "POST", headers: { Cookie: `web_session=${cookie}` }, body: new URLSearchParams({ ...asked, folder: "Ideas", decision: "allow" }) }), back = new URL(allowed.headers.get("location")!);
    expect(`${back.origin}${back.pathname}`).toBe(uri);
    expect(back.searchParams.get("state")).toBe("xyz");
    expect((await app.trade(back.searchParams.get("code")!)).status).toBe(200);
  } finally { restore(); }
});

test("\"Do it to all my notes\". The call limit is reached: says how long to wait, then goes on (47.3)", async () => {
  const id = connected("limit@example.test");
  noteIndex.upsertNote(id, { id: "N", title: "Ferry times", snippet: "Board at nine", ...packText("Ferry times\nBoard at nine", []), folderId: "Ideas", modified: 1, created: 1, tag: "1", textTag: "1" });
  const restore = fakeApple(() => noChanges());
  try {
    let done = 0, reply = await tool(id, "search", { query: "ferry 0" });
    while (!reply.isError && done < 200) reply = await tool(id, "search", { query: `ferry ${++done}` });
    expect(done).toBeGreaterThanOrEqual(120);
    const wait = Number(/Try again in (\d+) seconds?/.exec(reply.content[0]!.text)?.[1]);
    expect(wait).toBeGreaterThan(0);
    // The wait it named passes.
    setSystemTime(new Date(Date.now() + wait * 1000));
    const next = await tool(id, "search", { query: "ferry" });
    expect(next.isError).toBeFalsy();
    expect(next.content[0]!.text).toContain("Ferry times");
  } finally { setSystemTime(); restore(); }
}, 30_000);

test("A bad release or a lost disk. Restore yesterday's copy of the disk: browsers stay signed in, AI apps sign in again once, notes made since are found (74.2)", async () => {
  const home = join(dir, "restore"), disk = join(home, "disk"), yesterday = join(home, "yesterday"), notes = join(home, "apple.json"), script = join(home, "server.ts"), uri = "https://claude.ai/api/mcp/auth_callback";
  mkdirSync(disk, { recursive: true });
  // The real server with Apple stood in for. Apple's notes live off the disk, so restoring it leaves them.
  writeFileSync(script, `
    import { existsSync, readFileSync, writeFileSync } from "node:fs";
    const real = globalThis.fetch, file = ${JSON.stringify(notes)}, all = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
    globalThis.fetch = Object.assign(async (url, init) => {
      if (!String(url).startsWith("https://apple.test")) return String(url).startsWith("http://localhost") ? real(url, init) : new Response(null, { status: 503 });
      const body = JSON.parse(init.body), now = all();
      if (String(url).includes("records/lookup")) return Response.json({ records: body.records.map(({ recordName }) => now.find((r) => r.recordName === recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) });
      if (String(url).includes("records/modify")) {
        const saved = body.operations.map(({ record }, i) => ({ ...record, recordChangeTag: String(now.length + i + 1) }));
        writeFileSync(file, JSON.stringify([...now.filter((r) => !saved.some((s) => s.recordName === r.recordName)), ...saved]));
        return Response.json({ records: saved });
      }
      const since = Number(body.zones[0].syncToken ?? 0);
      return Response.json({ zones: [{ records: now.filter((r) => Number(r.recordChangeTag) > since), syncToken: String(Math.max(since, ...now.map((r) => Number(r.recordChangeTag)))), moreComing: false }] });
    }, { preconnect: real.preconnect });
    await import(${JSON.stringify(join(root, "src/server.ts"))});`);
  const fill = Bun.spawnSync(["bun", "-e", `
    const { accounts, grants, noteIndex, webSessions } = await import("./src/store");
    const { id } = accounts.upsert({ apple_id: "restore@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: "https://apple.test", trustToken: null, sessionToken: null } }).account;
    grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
    noteIndex.upsertFolder(id, { id: "Ideas", title: "Ideas", parentId: null }); noteIndex.saveSyncToken(id, "0", true);
    console.log(webSessions.create(id));`], { cwd: root, env: { ...process.env, DATA_DIR: disk, DATA_KEY: KEY } }), cookie = fill.stdout.toString().trim();
  expect(fill.stderr.toString()).toBe("");
  const boot = () => start(script, disk);
  let now = await boot();
  try {
    const app = await (await visit(now, "/oauth/register", undefined, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [uri] }) })).json() as { client_id: string };
    const tokens = async (form: Record<string, string>) => { const res = await post(now, "/oauth/token", { client_id: app.client_id, ...form }); return { status: res.status, ...(await res.json() as { access_token: string; refresh_token: string }) }; };
    // The app sends the user to the browser, which is asked for Allow.
    const allow = async () => {
      const res = await post(now, "/oauth/authorize", { client_id: app.client_id, redirect_uri: uri, response_type: "code", code_challenge: sha256("secret"), code_challenge_method: "S256", folder: "Ideas", decision: "allow" }, cookie);
      return tokens({ grant_type: "authorization_code", code: new URL(res.headers.get("location")!).searchParams.get("code")!, redirect_uri: uri, code_verifier: "secret" });
    };
    const first = await allow();
    expect(first.status).toBe(200);
    await now.stop();
    cpSync(disk, yesterday, { recursive: true });
    now = await boot();
    const today = await tokens({ grant_type: "refresh_token", refresh_token: first.refresh_token });
    expect(await callTool(now, today.access_token, "create", { folder: "Ideas", markdown: "# Ferry times\nBoard at nine" })).not.toContain("Nothing was changed");
    for (let i = 0; i < 100 && !existsSync(notes); i++) await Bun.sleep(30);
    expect(existsSync(notes)).toBe(true);
    await now.stop();
    rmSync(disk, { recursive: true });
    cpSync(yesterday, disk, { recursive: true });
    now = await boot();
    expect((await visit(now, "/settings", cookie)).status).toBe(200);
    expect((await rpc(now, today.access_token, "tools/list")).status).toBe(401);
    expect((await tokens({ grant_type: "refresh_token", refresh_token: today.refresh_token })).status).toBe(400);
    const again = await allow();
    expect(again.status).toBe(200);
    expect(await callTool(now, again.access_token, "search", { query: "ferry" })).toContain("Board at nine");
    const later = await tokens({ grant_type: "refresh_token", refresh_token: again.refresh_token });
    expect((await rpc(now, later.access_token, "tools/list")).status).toBe(200);
  } finally { await now.stop(); }
}, 30_000);

const step = async (s: Server, accountName: string, cookie?: string) => {
  const res = await visit(s, "/auth/start", cookie, { method: "POST", body: JSON.stringify({ accountName }), headers: { Origin: s.url, "Content-Type": "application/json" } });
  return { status: res.status, error: (await res.json().catch(() => ({})) as { error?: string }).error ?? "" };
};

test("a sixth sign-in start within 10 minutes waits and says how long (1.14)", async () => {
  for (let i = 1; i <= 5; i++) expect([i, (await step(server, "eager@example.test")).status === 429]).toEqual([i, false]);
  const sixth = await step(server, "eager@example.test");
  expect(sixth.status).toBe(429);
  expect(sixth.error).toMatch(/(\d+|ten) (second|minute)/);
});

test("after six wrong the pause is 24 hours, and a browser already signed in skips it (1.8)", async () => {
  const id = live("locked-out@example.test", {}), restore = appleJudges();
  const three = async () => { for (let i = 1; i <= 3; i++) expect([i, (await signsIn("locked-out@example.test", "wrong")).status]).toEqual([i, 200]); };
  try {
    await three();
    // The first pause is over.
    setSystemTime(new Date(Date.now() + 16 * 60_000));
    await three();
    const out = await signsIn("locked-out@example.test", "right");
    expect(out.status).toBe(429);
    expect(out.error).toMatch(/24 hours|1440 minutes/);
    expect((await signsIn("locked-out@example.test", "right", webSessions.create(id))).ok).toBe(true);
  } finally { setSystemTime(); restore(); }
});

test("when Apple doesn't answer a sign-in, Peaam asks it once and never again by itself (1.9)", async () => {
  let asked = 0;
  const restore = fakeApple(() => { asked++; throw new TypeError("Unable to connect. Is the computer able to access the url?"); });
  try {
    const res = await authRoutes.request("/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accountName: "once@example.test" }) });
    expect(res.status).toBeGreaterThanOrEqual(400);
    // The page names the reason.
    expect(((await res.json()) as { error: string }).error).toMatch(/Apple can't be reached/);
    await Bun.sleep(700);
    expect(asked).toBe(1);
  } finally { restore(); }
});

test("a page closed halfway: opening again goes on at the folders, and at Allow (1.4, 71.2)", async () => {
  const id = live("halfway@example.test", { Ideas: ["Ferry times", "Board at nine"] }, []), cookie = webSessions.create(id);
  // Closed after sign-in, before folders were picked.
  for (let i = 0; i < 2; i++) expect((await visit(server, "/settings", cookie)).headers.get("location")).toBe("/folders");
  const app = await register(server, CLAUDE), link = `/oauth/authorize?${new URLSearchParams(asks(app, CLAUDE))}`;
  for (let i = 0; i < 2; i++) {
    const consent = await (await visit(server, link, cookie)).text();
    expect(consent).toContain(`name="folder" value="${fid("Ideas")}"`);
    expect(consent).toContain('value="xyz"');
  }
});

test("an app that removes Peaam on its own side is refused on its next call, the other stays (56.4)", async () => {
  const id = account("revoke@example.test"), claude = await connect(id), chatgpt = await connect(id, "https://chatgpt.com/connector/oauth/abc-1", "ChatGPT");
  const one = await claude.trade(claude.code()), two = await chatgpt.trade(chatgpt.code());
  const { revocation_endpoint } = await (await visit(server, "/.well-known/oauth-authorization-server")).json() as { revocation_endpoint: string };
  expect((await post(server, new URL(revocation_endpoint).pathname, { token: one.refresh_token, client_id: claude.client })).status).toBe(200);
  expect((await rpc(server, one.access_token, "tools/list")).status).toBe(401);
  expect((await claude.refresh(one.refresh_token)).status).toBe(400);
  expect((await rpc(server, two.access_token, "tools/list")).status).toBe(200);
});

test("ChatGPT, whose shared client ignores a 401, finds the sign-in challenge in the tool's reply (70.3)", async () => {
  const id = account("challenge@example.test"), app = await connect(id, "https://chatgpt.com/connector/oauth/abc-2", "ChatGPT"), tokens = await app.trade(app.code());
  await post(server, "/disconnect", { client: app.client }, webSessions.create(id));
  const res = await fetch(`${server.url}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${tokens.access_token}`, "User-Agent": "openai-mcp/1.0.0", "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: {} } }) });
  expect(res.status).toBe(200);
  const { result } = await res.json() as { result: { isError: boolean; _meta: Record<string, unknown> } };
  expect(result.isError).toBe(true);
  expect(JSON.stringify(result._meta["mcp/www_authenticate"])).toContain("Bearer");
});

test("started again with another key, old data stays closed and sign-in starts fresh (66.2)", async () => {
  const data = join(dir, "rekeyed"), OTHER = Buffer.alloc(32, 9).toString("base64");
  mkdirSync(data);
  const run = (key: string) => {
    const done = Bun.spawnSync(["bun", "-e", `
      const { accounts, oauth, grants, webSessions } = await import("./src/store");
      const { id } = accounts.upsert({ apple_id: "rekey@example.test", dsid: "1", vault: "v", state: { jar: {}, clientId: "", ckUrl: "", trustToken: null, sessionToken: null } }).account;
      const before = grants.list(id).length;
      accounts.markReconnect(id); grants.replace(id, [{ folder_id: "F", include_children: true }]);
      oauth.saveToken({ token: "rekey-" + id, kind: "access", client_id: "c", account_id: id, scope: "notes", family: id, ttlMs: 3_600_000 });
      console.log(JSON.stringify([webSessions.create(id), "rekey-" + id, before]));`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: key } });
    expect(done.stderr.toString()).toBe("");
    return JSON.parse(done.stdout.toString()) as [cookie: string, token: string, grantsBefore: number];
  };
  const [cookie, token] = run(KEY);
  const same = await start("src/server.ts", data);
  try { expect([(await visit(same, "/settings", cookie)).status, (await rpc(same, token, "tools/list")).status]).toEqual([200, 200]); }
  finally { await same.stop(); }
  const other = await start("src/server.ts", data, { DATA_DIR: data, DATA_KEY: OTHER });
  try {
    const page = await visit(other, "/settings", cookie);
    expect([page.status, (await rpc(other, token, "tools/list")).status]).toEqual([302, 401]);
    expect((await visit(other, "/")).status).toBe(200);
    // The same Apple ID signs in again as a newcomer.
    const [again, fresh, before] = run(OTHER);
    expect([before, (await visit(other, "/settings", again)).status, (await rpc(other, fresh, "tools/list")).status]).toEqual([0, 200, 200]);
  } finally { await other.stop(); }
});

test("a production start without BASE_URL or DATA_KEY doesn't start and names what's missing (66.3)", async () => {
  const data = join(dir, "bare");
  mkdirSync(data);
  for (const missing of ["BASE_URL", "DATA_KEY"]) {
    const { FILES_URL: _, BASE_URL: __, DATA_KEY: ___, ...env } = process.env, set = { NODE_ENV: "production", DATA_DIR: data, PORT: String(freePort()), BASE_URL: "https://notes.example.test", DATA_KEY: KEY };
    delete (set as Record<string, string>)[missing];
    // Run from the empty folder, so no .env file of this checkout fills the gap.
    const child = Bun.spawn(["bun", join(root, "src/server.ts")], { cwd: data, env: { ...env, ...set }, stdout: "pipe", stderr: "pipe" }), ends = setTimeout(() => child.kill(), 3000);
    const code = await child.exited, said = `${await new Response(child.stdout).text()}${await new Response(child.stderr).text()}`;
    clearTimeout(ends);
    expect([missing, code !== 0, child.signalCode, said.includes(missing)]).toEqual([missing, true, null, true]);
  }
});

/** The real server with Apple's storage kept in a file, so it outlives a restart. A save takes `SAVE_MS`. */
function standIn(name: string) {
  const data = join(dir, name), notes = join(data, "apple.json"), script = join(data, "server.ts");
  mkdirSync(data);
  writeFileSync(script, `
    import { existsSync, readFileSync, writeFileSync } from "node:fs";
    const real = globalThis.fetch, file = ${JSON.stringify(notes)}, all = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
    globalThis.fetch = Object.assign(async (url, init) => {
      if (!String(url).startsWith("https://apple.test")) return String(url).startsWith("http://localhost") ? real(url, init) : new Response(null, { status: 503 });
      const body = JSON.parse(init.body);
      if (String(url).includes("records/lookup")) return Response.json({ records: body.records.map(({ recordName }) => all().find((r) => r.recordName === recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) });
      if (String(url).includes("records/modify")) {
        await Bun.sleep(Number(process.env.SAVE_MS ?? 0));
        const now = all(), saved = body.operations.map(({ record }, i) => ({ ...now.find((r) => r.recordName === record.recordName), ...record, fields: { ...now.find((r) => r.recordName === record.recordName)?.fields, ...record.fields }, recordChangeTag: String(now.length + i + 1) }));
        writeFileSync(file, JSON.stringify([...now.filter((r) => !saved.some((s) => s.recordName === r.recordName)), ...saved]));
        return Response.json({ records: saved });
      }
      const now = all(), since = Number(body.zones[0].syncToken ?? 0);
      return Response.json({ zones: [{ records: now.filter((r) => Number(r.recordChangeTag) > since), syncToken: String(Math.max(since, ...now.map((r) => Number(r.recordChangeTag)))), moreComing: false }] });
    }, { preconnect: real.preconnect });
    await import(${JSON.stringify(join(root, "src/server.ts"))});`);
  /** A signed-in user with one shared folder, Ideas. */
  const user = (shared = true) => {
    const done = Bun.spawnSync(["bun", "-e", `
      const { accounts, oauth, grants, noteIndex, webSessions } = await import("./src/store");
      const { id } = accounts.upsert({ apple_id: "${name}@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: "https://apple.test", trustToken: null, sessionToken: null } }).account;
      if (${shared}) grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
      noteIndex.upsertFolder(id, { id: "Ideas", title: "Ideas", parentId: null }); noteIndex.saveSyncToken(id, "0", true);
      oauth.saveToken({ token: "${name}", kind: "access", client_id: "c", account_id: id, scope: "notes", family: "f", ttlMs: 3_600_000 });
      console.log(webSessions.create(id));`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY } });
    expect(done.stderr.toString()).toBe("");
    return done.stdout.toString().trim();
  };
  const boot = (saveMs = 0) => start(script, data, { DATA_DIR: data, DATA_KEY: KEY, SAVE_MS: String(saveMs) });
  const saved = () => (existsSync(notes) ? (JSON.parse(readFileSync(notes, "utf8")) as { recordType: string }[]).filter((r) => r.recordType === "Note").length : 0);
  return { data, user, boot, saved };
}

test("a deploy while a note is on its way to Apple: the chat goes on and the note lands once (60.1)", async () => {
  const apple = standIn("deploy");
  apple.user();
  let now = await apple.boot(1000);
  try {
    const made = await callTool(now, "deploy", "create", { folder: "Ideas", markdown: "# Ferry times\nBoard at nine" });
    expect(made).toMatch(/on its way|saving/i);
    expect(apple.saved()).toBe(0);
    // A deploy asks the running server to stop, then starts the new one.
    await now.stop();
    now = await apple.boot();
    expect(await callTool(now, "deploy", "search", { query: "ferry" })).toContain("Board at nine");
    await Bun.sleep(200);
    expect(apple.saved()).toBe(1);
  } finally { await now.stop(); }
}, 30_000);

test("while the host pauses an account, every call says why and the notes stay (62.4)", async () => {
  const apple = standIn("paused-by-host");
  apple.user();
  let now = await apple.boot();
  const WHY = "Your access is paused by the host until Friday.";
  try {
    const made = await callTool(now, "paused-by-host", "create", { folder: "Ideas", markdown: "# Ferry times\nBoard at nine" }), note = `note:${/note:([0-9A-Fa-f-]{36})/.exec(made)![1]}`;
    await callTool(now, "paused-by-host", "search", { query: "ferry" });
    await now.stop();
    const before = readFileSync(join(apple.data, "apple.json"), "utf8");
    writeFileSync(join(apple.data, "addon.js"), `export default () => ({ visit: async () => null, handle: async () => new Response(null, { status: 404 }), access: () => ({ open: false, bad: true, icon: "", title: "Paused", sub: "", action: { label: "", path: "/", post: false }, waiting: "", refusal: ${JSON.stringify(WHY)} }) });`);
    now = await apple.boot();
    for (const [name, args] of [["search", { query: "ferry" }], ["read", { reference: note }], ["create", { folder: "Ideas", markdown: "# Boat" }], ["edit", { reference: note, edits: [{ new: "Added" }] }], ["move", { reference: note, name: "Renamed" }], ["delete", { reference: note }]] as const) {
      const reply = await callTool(now, "paused-by-host", name, args);
      expect([name, reply.includes(WHY), reply.includes("Board at nine")]).toEqual([name, true, false]);
    }
    expect(readFileSync(join(apple.data, "apple.json"), "utf8")).toBe(before);
  } finally { await now.stop(); }
}, 30_000);

test("any other MCP app, here the official SDK's client, finds the sign-in, connects, writes and reads (70.4)", async () => {
  const apple = standIn("sdk");
  const cookie = apple.user(false), now = await apple.boot(), uri = "http://localhost:7/callback";
  let info: any, tokens: any, verifier = "", to: URL | undefined;
  const authProvider = {
    redirectUrl: uri, clientMetadata: { client_name: "Some app", redirect_uris: [uri] },
    clientInformation: () => info, saveClientInformation: (i: any) => void (info = i), tokens: () => tokens, saveTokens: (t: any) => void (tokens = t),
    saveCodeVerifier: (v: string) => void (verifier = v), codeVerifier: () => verifier, redirectToAuthorization: (u: URL) => void (to = u),
  };
  const transport = () => new StreamableHTTPClientTransport(new URL(`${now.url}/mcp`), { authProvider });
  try {
    const first = transport();
    await expect(new Client({ name: "other", version: "1" }).connect(first)).rejects.toThrow();
    // The user's side: the consent page, one folder ticked, Allow.
    expect((await visit(now, to!.pathname + to!.search, cookie)).status).toBe(200);
    const allowed = await post(now, "/oauth/authorize", { ...Object.fromEntries(to!.searchParams), folder: "Ideas", decision: "allow" }, cookie);
    await first.finishAuth(new URL(allowed.headers.get("location")!).searchParams.get("code")!);
    const client = new Client({ name: "other", version: "1" });
    await client.connect(transport());
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(expect.arrayContaining(["search", "read", "create", "edit", "move", "delete"]));
    const call = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })).content as { text: string }[])[0]!.text;
    const made = await call("create", { folder: "Ideas", markdown: "# Ferry times\nBoard at nine" });
    expect(await call("read", { reference: `note:${/note:([0-9A-Fa-f-]{36})/.exec(made)![1]}` })).toContain("Board at nine");
    await client.close();
  } finally { await now.stop(); }
}, 30_000);

// The file server is a second server, so the service runs in a process of its own that knows where to look for it.
test("with the file server down, the note still opens and its file is named (58.3)", () => {
  const data = join(dir, "no-files");
  mkdirSync(data);
  const done = Bun.spawnSync(["bun", "-e", `
    import https from "node:https";
    import { Readable } from "node:stream";
    const { accounts, grants } = await import("./src/store"), { handleMcp } = await import("./src/mcp");
    const zone = new Map(), real = globalThis.fetch;
    let seq = 0;
    const put = (r) => { for (const f of Object.values(r.fields)) if (f?.value?.receipt) f.type = "ASSETID"; const now = { ...zone.get(r.recordName), ...r, fields: { ...zone.get(r.recordName)?.fields, ...r.fields }, recordChangeTag: String(++seq) }; zone.set(r.recordName, now); return now; };
    put({ recordName: "Ideas", recordType: "Folder", fields: { TitleEncrypted: { value: btoa("Ideas") } } });
    globalThis.fetch = Object.assign(async (url, init) => {
      const at = String(url);
      if (!at.startsWith("https://apple.test")) return real(url, init);
      if (at.endsWith("/upload")) return Response.json({ singleFile: { receipt: "r", fileChecksum: "c", size: 1, downloadURL: "https://apple.test/file" } });
      const body = JSON.parse(init.body);
      if (at.includes("assets/upload")) return Response.json({ tokens: body.tokens.map((t) => ({ ...t, url: "https://apple.test/upload" })) });
      if (at.includes("records/lookup")) return Response.json({ records: body.records.map(({ recordName }) => zone.get(recordName) ?? { recordName, serverErrorCode: "NOT_FOUND" }) });
      if (at.includes("records/modify")) return Response.json({ records: body.operations.map(({ record }) => put(record)) });
      const since = Number(body.zones[0].syncToken ?? 0);
      return Response.json({ zones: [{ records: [...zone.values()].filter((r) => Number(r.recordChangeTag) > since), syncToken: String(seq), moreComing: false }] });
    }, { preconnect: real.preconnect });
    // The web site the PDF comes from, at a public address, answers inside the test.
    const pdf = Buffer.from("%PDF-1.4\\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\\ntrailer<</Root 1 0 R>>\\n%%EOF");
    https.request = (url, options, answered) => ({ on() {}, end: () => answered(Object.assign(Readable.from([pdf]), { statusCode: 200, headers: { "content-type": "application/pdf" } })) });
    const { id } = accounts.upsert({ apple_id: "nofiles@example.test", dsid: "1", vault: "v", state: { jar: { "X-APPLE-WEBAUTH-TOKEN": "t" }, clientId: "c", ckUrl: "https://apple.test", trustToken: null, sessionToken: null } }).account;
    grants.replace(id, [{ folder_id: "Ideas", include_children: true }]);
    const call = async (name, args) => (await (await handleMcp(new Request("http://localhost/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }), id)).json()).result;
    const made = (await call("create", { folder: "Ideas", markdown: "# Ferry\\nBoard at nine\\n![Tickets.pdf](https://93.184.215.14/Tickets.pdf)" })).content[0].text;
    const read = await call("read", { reference: "note:" + /note:([0-9A-F-]{36})/.exec(made)[1] });
    process.stdout.write("\\nREPLY" + JSON.stringify({ made, error: !!read.isError, text: read.content.map((c) => c.text ?? "").join(" ") }));
    process.exit(0);`], { cwd: root, env: { ...process.env, DATA_DIR: data, DATA_KEY: KEY, FILES_URL: NOWHERE, NO_PROXY: "localhost,127.0.0.1" } });
  const out = done.stdout.toString(), reply = JSON.parse(out.slice(out.lastIndexOf("\nREPLY") + 6)) as { made: string; error: boolean; text: string };
  expect(reply.error).toBe(false);
  expect(reply.text).toContain("Board at nine");
  expect(reply.text).toMatch(/Tickets\.pdf[^]*(did not load|didn't load|could not|couldn't|unavailable)/i);
});
