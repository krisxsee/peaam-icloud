import { AsyncLocalStorage } from "node:async_hooks";
import type { Fault } from "./addon";

/** The support code of the account being worked for now, or the hash of a sign-in, so every fault carries it. */
export const calling = new AsyncLocalStorage<string>();

let hear: ((fault: Fault) => void) | undefined;
/** Sends every alert to the host. Any part of the service can raise one, so this file loads nothing. */
export const hearAlerts = (to: typeof hear) => { hear = to; };

/** Removes quoted text and addresses, which can hold a note's words or a user's email. */
export const scrub = (s: string) => s.replace(/"[^"]*"|'[^']*'|\u201c[^\u201d]*\u201d/g, '"…"').replace(/[^\s@"']+@[^\s@"']+/g, "[email]");

/** Tells the host about a fault, scrubbed. Never throws. */
export function alert(where: string, e: unknown) {
  const err = e instanceof Error ? e : new Error(String(e));
  const stack = (err.stack ?? "").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("at ")).slice(0, 4).map(scrub).join("\n");
  try { hear?.({ where, message: scrub(`${err.name}: ${err.message}`).slice(0, 200), stack, code: calling.getStore() }); } catch {}
}
