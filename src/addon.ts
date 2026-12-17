import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { BASE_URL, DATA_DIR } from "./config";
import { lockKey, lookupHash, openKey } from "./crypto";
import type { Account } from "./store";
import { page } from "./web/pages";

/** What a host adds to its own copy: a module outside this repo, at `addon.js` beside the database. */
export type Addon = {
  /** Answers a public address before the product does, or leaves it with null. */
  visit(req: Request): Promise<Response | null>;
  /** Answers a signed-in user's address the product doesn't know. */
  handle(req: Request, user: AddonUser): Promise<Response>;
  access(user: AddonUser): Access | null;
  /** A login that opens one account without Apple. */
  guest: { is(login: string): boolean; open(password: string): { id: string; key: Buffer } | "wrong" | "missing" };
  signedIn(user: AddonUser, key: Buffer): void;
  /** True for an account that outlives sign out and idle days. */
  keeps(accountId: string): boolean;
};
export type AddonUser = { id: string; key: string; email: string };
/** A row in settings that can pause AI access: `open` allows it, `bad` asks the user to act. `waiting`, `refusal` and `signOut` are what settings, the AI and the sign-out page say. */
export type Access = { open: boolean; bad: boolean; icon: string; title: string; sub: string; action: { label: string; path: string; post: boolean }; waiting: string; refusal: string; signOut: string };
export type Host = { dir: string; origin: string; page: typeof page; lookupHash: typeof lookupHash; lockKey: typeof lockKey; openKey: typeof openKey };

const path = resolve(DATA_DIR, "addon.js");
export const addon: Addon | null = existsSync(path)
  ? (await import(path)).default({ dir: DATA_DIR, origin: BASE_URL, page, lookupHash, lockKey, openKey } satisfies Host)
  : null;

export const addonUser = (a: Account): AddonUser => ({ id: a.id, key: a.apple_key, email: a.apple_id });
