// The local service as a project MCP server: Claude Code starts this bridge, which passes every call to the dev server
// on this Mac as the account signed in at localhost. The dev server reloads on each code change, so calls always run the latest code,
// while changed tool wording reaches the desktop app only in a new session.
import { appendFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { version } from "../package.json";
import { sign } from "../src/crypto";

const URL_MCP = new URL(`http://localhost:${process.env.PORT ?? 3000}/mcp`);

// A fresh connection per call: it survives dev server restarts.
async function upstream<T>(use: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: "dev-mcp", version });
  try {
    await client.connect(new StreamableHTTPClientTransport(URL_MCP, { requestInit: { headers: { Authorization: `Bearer ${sign("dev-mcp")}` } } }));
    return await use(client);
  } finally { await client.close(); }
}

// The service's own instructions pass through, so agents read the same rules a connector gives them.
const instructions = await Promise.race([upstream((c) => c.getInstructions()).catch(() => undefined), Bun.sleep(10_000).then(() => undefined)]);
const server = new Server({ name: "peaam-local", version }, { capabilities: { tools: {} }, instructions });
server.setRequestHandler(ListToolsRequestSchema, () => upstream((c) => c.listTools()));
// Every call lands in data/dev-mcp.log.jsonl: what the agent sent, what came back, how long it took, on which commit; -dirty marks uncommitted changes.
const commit = () => Bun.spawnSync(["git", "describe", "--always", "--dirty", "--exclude=*"], { cwd: import.meta.dir }).stdout.toString().trim();
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const t0 = performance.now();
  const log = (isError: boolean, text: string) => appendFileSync(`${import.meta.dir}/../data/dev-mcp.log.jsonl`, JSON.stringify({ at: new Date().toISOString(), tool: req.params.name, args: req.params.arguments, ms: Math.round(performance.now() - t0), commit: commit(), isError, text }) + "\n");
  // A call that never reached the service is logged too, so counts hold every failure.
  const result = await upstream((c) => c.callTool(req.params)).catch((e) => { log(true, `transport: ${e instanceof Error ? e.message : e}`); throw e; });
  log(!!result.isError, ((result.content ?? []) as { text?: string }[]).map((c) => c.text ?? "").join(""));
  return result;
});
await server.connect(new StdioServerTransport());
