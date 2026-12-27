// Loaded into the server under test: every web address it fetches is answered by the runner's test web on this computer.
import http from "node:http";
import https from "node:https";
import { Resolver } from "node:dns/promises";

const port = Number(process.env.CHAT_WEB_PORT), send = http.request;
Resolver.prototype.resolve4 = (async () => ["93.184.216.34"]) as unknown as typeof Resolver.prototype.resolve4;
const local = (url: URL, options: http.RequestOptions, then: (res: http.IncomingMessage) => void) =>
  send({ hostname: "127.0.0.1", port, path: url.pathname + url.search, headers: { ...options.headers, host: url.host }, signal: options.signal }, then);
https.request = local as typeof https.request;
http.request = ((...args: any[]) => (args[0] instanceof URL && !["localhost", "127.0.0.1"].includes(args[0].hostname) ? local(...(args as Parameters<typeof local>)) : (send as any)(...args))) as typeof http.request;
