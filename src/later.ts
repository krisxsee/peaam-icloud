import { hold } from "./core/index";
import { kept } from "./store";

// A change is answered once it is checked and about to go to Apple. Its call stays on disk until it is in, and what went
// wrong after the answer waits for the account's next call.
export type Call = { tool: string; input: unknown };
/** What a call rests on: the notes it names by id, whether it names a folder or a title, and whether it also looks at any other note or at the folders. */
export type Needs = { named: string[]; folder: boolean; others: "all" | "folders" | null };
// `notes` are the ones it changes, or null when it may change any, like a folder.
type Job = { what: string; notes: string[] | null; now: Promise<unknown> | null };
const jobs = new Map<string, Set<Job>>();
const CALL = "later-", NEWS = "news";
// The longest a call waits for changes to the notes and folders it names, past Apple's 30 seconds for a write, and for any other change.
const NAMED_MS = 40_000, WAIT_MS = 2_000;
// Within this time a call sent twice makes its change once.
const RESEND_MS = 9 * 60_000;
const DAY = 86_400_000;

let last = 0;
/** Keeps a call before its change goes out; returns the key that lets it go. */
export function keep(accountId: string, call: Call): string {
  last = Math.max(Date.now(), last + 1);
  kept.put(accountId, CALL + last, call, 7 * DAY);
  return CALL + last;
}
export const letGo = (accountId: string, key: string) => kept.delete(accountId, key);
// News about one note's change waits for a call that names or shows that note, so another chat never hears of it.
type News = string | { text: string; notes: string[] };
export const tellNext = (accountId: string, text: string, notes?: string[]) => kept.put(accountId, NEWS, [...(kept.get<News[]>(accountId, NEWS) ?? []), notes?.length ? { text, notes } : text], 7 * DAY);

/** Runs work past its answer, with the account kept in memory. */
export function follow(accountId: string, what: string, notes: string[] | null, work: (job: Job) => Promise<void>): void {
  const job: Job = { what, notes, now: null }, all = jobs.get(accountId) ?? jobs.set(accountId, new Set()).get(accountId)!;
  all.add(job);
  hold(accountId, work(job).finally(() => { all.delete(job); if (!all.size) jobs.delete(accountId); }));
}
const within = (ms: number, work: Promise<unknown>[]) => {
  let timer: Timer;
  return Promise.race([Promise.allSettled(work), new Promise((done) => { timer = setTimeout(done, ms); })]).finally(() => clearTimeout(timer));
};
// Each job until it is done or rests before a later try. A try right after a refused one is waited for too.
const sending = (accountId: string, set: Iterable<Job>, ms: number) => {
  const until = performance.now() + ms;
  return [...set].map(async (j) => { while (j.now && jobs.get(accountId)?.has(j) && performance.now() < until) { await j.now.catch(() => {}); await Bun.sleep(0); } });
};

const resumed = new Map<string, Promise<void>>();
/** Waits until earlier changes to the named notes are in, for a shorter while the others it looks at too, and names those that are not. The first call after a restart sends again those the restart cut off. */
export async function earlier(accountId: string, { named, folder, others }: Needs, send: (call: Call) => Promise<string>): Promise<string[]> {
  if (!resumed.has(accountId)) resumed.set(accountId, (async () => {
    for (const key of kept.keys(accountId, CALL)) {
      const call = kept.get<Call>(accountId, key)!, what = `${call.tool} ${JSON.stringify(call.input).slice(0, 300)}`;
      tellNext(accountId, Date.now() - Number(key.slice(CALL.length)) < RESEND_MS
        ? `A restart cut off this earlier call, so it was sent again: ${what}\n${await send(call)}`
        : `A restart cut off this earlier call, so its change may be missing. Read the notes and send it again if it is: ${what}`);
      letGo(accountId, key);
    }
  })());
  await resumed.get(accountId)!.catch((e) => { resumed.delete(accountId); throw e; });
  const own = [...(jobs.get(accountId) ?? [])].filter((j) => (j.notes ? j.notes.some((id) => named.includes(id)) : folder || named.length > 0));
  const before = [...new Set([...own, ...[...(jobs.get(accountId) ?? [])].filter((j) => others === "all" || (others && !j.notes))])];
  if (before.length) await Promise.all([within(NAMED_MS, sending(accountId, own, NAMED_MS)), within(WAIT_MS, sending(accountId, before, WAIT_MS))]);
  return before.filter((j) => jobs.get(accountId)?.has(j)).map((j) => `Apple is slow to take this earlier change, so it may not show yet. It goes in by itself: ${j.what}`);
}
/** What went wrong with earlier changes, told once: all of it but news of notes this call doesn't touch. */
export function news(accountId: string, touched: string): string[] {
  const all = kept.get<News[]>(accountId, NEWS) ?? [], ours = (n: News) => typeof n === "string" || n.notes.some((id) => touched.toUpperCase().includes(id.toUpperCase()));
  if (!all.some(ours)) return [];
  const left = all.filter((n) => !ours(n));
  if (left.length) kept.put(accountId, NEWS, left, 7 * DAY);
  else kept.delete(accountId, NEWS);
  return all.filter(ours).map((n) => (typeof n === "string" ? n : n.text));
}
/** Lets changes on their way reach Apple before the service stops. */
export const drain = (ms: number) => within(ms, [...jobs].flatMap(([accountId, all]) => sending(accountId, all, ms)));
