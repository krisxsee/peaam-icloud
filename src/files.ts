import { draw, FAULT, type FileJob, holding, LATE, openFile, pack, pdfWords, pictureSize, placedPicture, unpack } from "./core/files";
import { Late } from "./core/worker";

// A server that only opens files for the main one, which sets FILES_URL to its address. It keeps nothing and checks no
// one, so only a private network may reach it. It gives up on Apple before the main one gives up on it.
export default {
  port: Number(process.env.PORT ?? 3000),
  idleTimeout: 255,
  fetch: async (req: Request) => {
    if (req.method !== "POST") return new Response("ok");
    const { pathname } = new URL(req.url);
    if (pathname === "/size") return holding(async () => Response.json(await pictureSize(new Uint8Array(await req.arrayBuffer()))));
    if (pathname === "/words") return new Response(await pdfWords(new Uint8Array(await req.arrayBuffer())));
    if (pathname === "/picture") return holding(async () => { const { paper, before } = unpack(await req.text()); return new Response(await placedPicture(paper, before) as Uint8Array<ArrayBuffer>); });
    if (pathname === "/draw") {
      return holding(async () => new Response(pack(await draw(unpack(await req.text()))))).catch((e) => {
        console.error("[draw]", e instanceof Error ? e.message : e);
        return new Response(null, { status: e instanceof Late ? LATE : 500 });
      });
    }
    const headers = new Headers();
    return Response.json(await openFile(await req.json() as FileJob, AbortSignal.timeout(35_000), (why) => headers.set(FAULT, encodeURIComponent(why))), { headers });
  },
};
