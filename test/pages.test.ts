// Peaam's own pages in a real browser, clicked as a user does. Each page is made from made-up folders, and what a form sends is caught here. Run: bun test
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import type { AccountIndex, FolderMeta } from "../src/core/index";
import { folderTree } from "../src/core/scope";
import { connectPage, consentPage, foldersPage, settingsPage } from "../src/web/pages";

// Safari's engine on the Mac, Chrome on GitHub.
const backend: Bun.WebView.Backend = process.platform === "darwin" ? "webkit" : { type: "chrome", url: false, argv: ["--no-sandbox"] };
const parents: Record<string, string | null> = { Work: null, Plans: "Work", Bills: "Work", Home: null };
const index = { folders: new Map(Object.entries(parents).map(([id, parentId]): [string, FolderMeta] => [id, { id, title: id, parentId }])), notes: new Map(), order: new Map(), ready: true } as unknown as AccountIndex;
const picker = { index, tree: folderTree(index), grants: [{ folder_id: "Home", include_children: true }], revoked: false, building: false };
const consent = (uri: string) => consentPage({ ...picker, query: { state: "s1" }, client: { client_id: "x", client_name: "Claude", redirect_uris: [uri] }, redirect: new URL(uri) });
const pages: Record<string, () => string> = {
  "/folders": () => foldersPage(picker),
  "/known": () => consent("https://claude.ai/api/mcp/auth_callback"),
  "/unknown": () => consent("https://unknown.test/cb"),
  "/connect": () => connectPage("chatgpt", 0),
  "/settings": () => settingsPage({ account: { id: "a", apple_id: "me@example.test" } as any, grants: picker.grants, shared: new Set(["Home"]), tree: picker.tree, lastCall: null, apps: [{ id: "app1", name: "Claude", host: "claude.ai" }], devices: [{ id: "phone", device: "iPhone", visited: Date.now(), here: false }], building: false, needs: null, revoked: false, access: null, next: null, mark: "m", open: "devices" } as any),
};

let site: Bun.Server<undefined>, view: Bun.WebView, sent: { path: string; form: Record<string, string[]> } | null = null;
const wrong: string[] = [];
beforeAll(async () => {
  site = Bun.serve({ port: 0, async fetch(req) {
    const { pathname } = new URL(req.url);
    if (req.method === "POST") {
      const form = new URLSearchParams(await req.text());
      sent = { path: pathname, form: Object.fromEntries([...new Set(form.keys())].map((k) => [k, form.getAll(k)])) };
      return new Response("<title>Sent</title>", { headers: { "Content-Type": "text/html" } });
    }
    if (pathname.startsWith("/static/")) return new Response(Bun.file(join(import.meta.dir, "../src/web", pathname)));
    if (pathname === "/events") return new Response(":\n\n", { headers: { "Content-Type": "text/event-stream" } });
    return pages[pathname] ? new Response(pages[pathname](), { headers: { "Content-Type": "text/html; charset=utf-8" } }) : new Response(null, { status: 404 });
  } });
  view = new Bun.WebView({ backend, width: 390, height: 844, console: (type: string, ...said: unknown[]) => { if (type === "error") wrong.push(said.join(" ")); } });
  // The browser's first start can take longer than a test may.
  await view.navigate(`${site.url.origin}/connect`);
}, 30_000);
afterAll(() => { view.close(); site.stop(true); });
beforeEach(() => { sent = null; });

const see = <T>(js: string) => view.evaluate<T>(js);
const until = async (js: string) => { for (let i = 0; i < 100; i++) { if (await see<boolean>(js).catch(() => false)) return; await Bun.sleep(20); } throw new Error(`It never came: ${js}`); };
const go = (path: string) => view.navigate(site.url.origin + path);
const box = (folder: string) => `label:has([value="${folder}"])`;
const share = () => see<[string, boolean]>(`[share.textContent, share.disabled]`);
// Waits for the page after the form too: opening the next one while it loads cancels that.
const post = async () => { await until(`document.title === "Sent" && document.readyState === "complete"`); return sent; };

test("ticking a folder ticks what is inside, the button counts, and exactly those are sent (3.2)", async () => {
  await go("/folders");
  expect(await share()).toEqual(["Share 1 folder", false]);
  await view.click(box("Work"));
  expect(await share()).toEqual(["Share 4 folders", false]);
  await view.click(box("Bills"));
  expect(await see<boolean>(`document.querySelector('[value="Work"]').indeterminate`)).toBe(true);
  expect(await share()).toEqual(["Share 3 folders", false]);
  await view.click("#share");
  const got = await post();
  expect([got?.path, got?.form.folder?.sort()]).toEqual(["/folders", ["Home", "Plans", "Work"]]);
});
test("unticking everything offers to revoke access (3.1)", async () => {
  await go("/folders");
  await view.click(box("Home"));
  expect(await share()).toEqual(["Revoke access", false]);
  await view.click("#share");
  expect(await post()).toEqual({ path: "/folders", form: {} });
});
test("Allow and Deny send the user's answer, and an unknown app needs a tick first (4.3, 4.4)", async () => {
  for (const decision of ["allow", "deny"]) {
    sent = null;
    await go("/known");
    await view.click(`[value=${decision}]`);
    expect(await post()).toEqual({ path: "/oauth/authorize", form: { folder: ["Home"], decision: [decision], state: ["s1"] } });
  }
  sent = null;
  await go("/unknown");
  // Pressed by script: the browser's own "tick this box" bubble holds up a mouse press.
  await see(`document.querySelector("[value=allow]").click()`);
  await Bun.sleep(150);
  expect(sent).toBeNull();
  await view.click(".trust");
  await view.click("[value=allow]");
  expect((await post())?.form.decision).toEqual(["allow"]);
});
test("Copy takes the address, and each AI shows its own steps (61.2)", async () => {
  await go("/connect");
  await see(`(navigator.clipboard ?? Object.defineProperty(navigator, "clipboard", { value: {} }).clipboard).writeText = (text) => { window.copied = text; return Promise.resolve(); }, 0`);
  const steps = () => see<string>(`[...document.querySelectorAll(".panels .panel")].filter((p) => getComputedStyle(p).visibility !== "hidden" && p.offsetParent).map((p) => p.dataset.ai).join()`);
  expect(await steps()).toBe("chatgpt");
  await view.click('[data-ai=chatgpt] [data-click="copy"]');
  await until(`document.querySelector('[data-ai=chatgpt] [data-click="copy"]').textContent === "Copied"`);
  expect(await see<string>("window.copied")).toEndWith("/mcp");
  await view.click("label:has([value=claude])");
  expect(await steps()).toBe("claude");
});
test("settings disconnects the device pressed, and erases only after a second yes (56.1, 57.1)", async () => {
  await go("/settings");
  await view.click('form:has([value="phone"]) button');
  expect(await post()).toEqual({ path: "/logout", form: { device: ["phone"] } });
  sent = null;
  await go("/settings");
  await view.click('[data-show="erase"]');
  await until(`!erase.hidden && settings.hidden`);
  expect(sent).toBeNull();
  await view.click('#erase [data-show="settings"]');
  await until(`erase.hidden && !settings.hidden`);
  await view.click('[data-show="erase"]');
  await until(`!erase.hidden`);
  await view.click('#erase [type="submit"]');
  expect((await post())?.path).toBe("/erase");
});
test("no page broke on the way", () => expect(wrong).toEqual([]));

test.todo("Settings. Several devices: each listed by kind and last visit (61.1)", () => {});
