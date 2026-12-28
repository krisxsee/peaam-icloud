import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { BASE_URL, DATA_DIR } from "./config";
import type { Account } from "./store";
import { page } from "./web/pages";
import { hearAlerts } from "./alert";

/** What a host adds to its own copy: a module outside this repo, at `addon.js` beside the database. */
export type Addon = {
  /** Sees every request before the product does: answers it, or leaves it with null. */
  visit(req: Request): Promise<Response | null>;
  /** Answers a signed-in user's address the product doesn't know. */
  handle(req: Request, user: AddonUser): Promise<Response>;
  access(user: AddonUser): Access | null;
  /** What signing in agrees to, as HTML, shown under the sign-in card. Optional. */
  agree?: string;
  /** Files a report the user agreed to send from their AI. Optional. */
  report?(user: AddonUser, report: Report): Promise<"sent" | "busy" | "off" | "error">;
  /** Hears about a fault in the service, as it happens. Optional, never waited on. */
  alert?(fault: Fault): void;
};
/** What a user's AI sends: the user's own words and the account's last calls as logged, never note text. */
export type Report = { kind: "feedback" | "idea" | "bug"; summary: string; code: string; calls: string[] };
/** A fault with quoted text and addresses removed: where it happened, its message and first frames, and who it reached: the user's support code, or a hash of the Apple ID when a sign-in was refused. */
export type Fault = { where: string; message: string; stack: string; code?: string };
export type AddonUser = { id: string; key: string; email: string };
/** A row in settings that can pause AI access: `open` allows it, `bad` asks the user to act. `waiting` and `refusal` are what settings and the AI say. `leaving` is what the sign out all devices step adds. */
export type Access = { open: boolean; bad: boolean; icon: string; title: string; sub: string; action: { label: string; path: string; post: boolean }; waiting: string; refusal: string; leaving?: string };
export type Host = { dir: string; origin: string; page: typeof page };

const path = resolve(DATA_DIR, "addon.js");
export const addon: Addon | null = existsSync(path)
  ? (await import(path)).default({ dir: DATA_DIR, origin: BASE_URL, page } satisfies Host)
  : null;

export const addonUser = (a: Account): AddonUser => ({ id: a.id, key: a.apple_key, email: a.apple_id });

if (addon?.alert) hearAlerts((fault) => addon.alert!(fault));
