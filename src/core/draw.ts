import { drawingSvg, newDrawing, redraw, type DrawJob, type DrawReply } from "./drawing";
import { EditRefused } from "./edit";
import { readPaper } from "../apple/codec/paperBundle";

// Runs as a worker of note.ts, which ends it when a drawing takes too long.
declare const self: Worker;
self.onmessage = ({ data: job }: MessageEvent<DrawJob>) => {
  // A fault ends the worker, as one outside a promise does.
  void reply(job).then((r) => postMessage(r), reportError);
};
async function reply(job: DrawJob): Promise<DrawReply> {
  try {
    if (job.svg !== undefined) return { made: await (job.bytes ? redraw(job.bytes, job.id, job.svg, job.replica, job) : newDrawing(job.svg, job.id)) };
    const read = readPaper(job.bytes);
    return { svg: read ? drawingSvg(job.id, read) : null };
  } catch (e) {
    if (!(e instanceof EditRefused)) throw e;
    return { refused: e.message };
  }
}
