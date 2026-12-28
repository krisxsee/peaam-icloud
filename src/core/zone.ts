import { kept } from "../store";

// Where the user is: the time zone their browser gave on a Peaam page or ChatGPT gave with a call, the last one known.
const KEY = "zone";
export const zoneOf = (accountId: string) => kept.get<string>(accountId, KEY);
export function keepZone(accountId: string, zone: unknown) {
  if (typeof zone !== "string" || !zone || zone.length > 64 || zone === zoneOf(accountId)) return;
  try { clockIn(zone); } catch { return; }
  kept.put(accountId, KEY, zone);
}

const clocks = new Map<string, Intl.DateTimeFormat>();
function clockIn(zone: string): Intl.DateTimeFormat {
  const clock = clocks.get(zone) ?? new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", timeZoneName: "longOffset" });
  clocks.set(zone, clock);
  return clock;
}
function read(ms: number, zone: string) {
  const part = Object.fromEntries(clockIn(zone).formatToParts(ms).map((p) => [p.type, p.value]));
  return { shown: `${part.year}-${part.month}-${part.day} ${part.hour}:${part.minute}`, offset: part.timeZoneName!.replace("GMT", "") || "+00:00" };
}
/** A time to the minute as the user's clock shows it, with its offset, or in UTC when their time zone isn't known. */
export function timeOf(ms: number, zone: string | null): string {
  if (!ms) return "";
  if (!zone) return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const { shown, offset } = read(ms, zone);
  return `${shown} ${offset}`;
}
/** When a day like 2026-09-01 begins for the user. NaN when there is no such day. */
export function startOf(day: string, zone: string | null): number {
  const utc = Date.parse(`${day}T00:00:00Z`);
  if (!zone || Number.isNaN(utc)) return utc;
  // The offset at midnight itself, which differs from the one at midnight UTC on a day the clocks change.
  const at = (ms: number) => Date.parse(`${day}T00:00:00${read(ms, zone).offset}`);
  return at(at(utc));
}
