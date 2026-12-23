import { drawingSvg, newDrawing, redraw, type DrawJob, type DrawReply } from "./drawing";
import { EditRefused } from "./edit";
import { readPaper } from "../apple/codec/paperBundle";

// Runs as a worker of notes.ts, which ends it when a drawing takes too long.
declare const self: Worker;
self.onmessage = ({ data: job }: MessageEvent<DrawJob>) => {
  let reply: DrawReply;
  try {
    if (job.svg === undefined) { const read = readPaper(job.bytes); reply = { svg: read ? drawingSvg(job.id, read, job.kept).svg : null }; }
    else reply = { made: job.bytes ? redraw(job.bytes, job.id, job.svg, job.kept, job.replica) : newDrawing(job.svg, job.id) };
  } catch (e) {
    if (!(e instanceof EditRefused)) throw e;
    reply = { refused: e.message };
  }
  postMessage(reply);
};
