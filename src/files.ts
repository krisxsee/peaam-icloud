import { type FileJob, openFile } from "./core/files";

// A server that only opens files for the main one, which sets FILES_URL to its address. It keeps nothing and checks no
// one, so only a private network may reach it. It gives up on Apple before the main one gives up on it.
export default {
  port: Number(process.env.PORT ?? 3000),
  idleTimeout: 255,
  fetch: async (req: Request) => (req.method === "POST" ? Response.json(await openFile(await req.json() as FileJob, AbortSignal.timeout(35_000))) : new Response("ok")),
};
