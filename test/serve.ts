// The real server started on data of its own, with no way out to Apple, and calls to it as a browser or an AI app makes them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KEY } from "./data";

export const root = join(import.meta.dir, "..");
// Every request that would leave this computer finds nobody there, so Apple is down and never reached.
export const NOWHERE = "http://127.0.0.1:1", OFFLINE = { HTTP_PROXY: NOWHERE, HTTPS_PROXY: NOWHERE, NO_PROXY: "localhost,127.0.0.1" };
export const freePort = () => { const s = Bun.serve({ port: 0, fetch: () => new Response() }), { port } = s; s.stop(true); return port!; };
export async function start(script: string, data: string, settings: Record<string, string> = { DATA_DIR: data, DATA_KEY: KEY }, from = root) {
  const port = freePort(), log = join(data, `server-${port}.log`), { FILES_URL: _, BASE_URL: __, DATA_KEY: ___, ...env } = process.env;
  const child = Bun.spawn(["bun", script], { cwd: from, env: { ...env, ...OFFLINE, ...settings, PORT: String(port) }, stdout: Bun.file(log), stderr: Bun.file(log) }), url = `http://localhost:${port}`;
  process.on("exit", () => child.kill());
  while (!(await fetch(`${url}/healthz`).catch(() => null))?.ok) { if (child.exitCode !== null) throw new Error(`It did not start: ${readFileSync(log, "utf8")}`); await Bun.sleep(30); }
  return { url, child, log: () => readFileSync(log, "utf8"), stop: () => { child.kill(); return child.exited; } };
}
export type Server = Awaited<ReturnType<typeof start>>;
export const visit = (s: Server, path: string, cookie?: string, init: RequestInit = {}) => fetch(s.url + path, { redirect: "manual", ...init, headers: { ...(cookie && { Cookie: `web_session=${cookie}` }), ...init.headers } });
export const post = (s: Server, path: string, form: Record<string, string>, cookie?: string, Origin = s.url) => visit(s, path, cookie, { method: "POST", body: new URLSearchParams(form), headers: { Origin } });
export const rpc = async (s: Server, token: string, method: string, params = {}) => {
  const res = await fetch(`${s.url}/mcp`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  return { status: res.status, body: res.status === 200 ? await res.json() as any : null };
};
export const callTool = async (s: Server, token: string, name: string, args = {}) => { const { status, body } = await rpc(s, token, "tools/call", { name, arguments: args }); return `${status} ${body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""}`; };
