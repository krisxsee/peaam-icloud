export const PORT = Number(process.env.PORT ?? 3000);
export const DATA_DIR = process.env.DATA_DIR ?? "data";
// Public origin of this service, used for OAuth issuer, resource identifier and connector links.
if (process.env.NODE_ENV === "production" && !process.env.BASE_URL) throw new Error("BASE_URL is required in production: the public https origin, like https://notes.example.com.");
export const BASE_URL = (process.env.BASE_URL ?? `http://localhost:${PORT}`).replace(/\/$/, "");
export const MCP_URL = `${BASE_URL}/mcp`;
// The deployed commit's page, set by the GitHub deploy; empty on a local run.
export const COMMIT_URL = process.env.COMMIT_URL ?? "";
export const COMMIT = COMMIT_URL.split("/").pop()!.slice(0, 7);
// The signed-in web page's cookie, shared by sign-in, consent and settings.
export const WEB_COOKIE = "web_session";
// A browser stays signed in 30 days from its last visit.
export const WEB_SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
export const WEB_COOKIE_OPTIONS = { path: "/", httpOnly: true, sameSite: "Lax", secure: BASE_URL.startsWith("https://"), maxAge: WEB_SESSION_TTL / 1000 } as const;
/** How long a file of this size may take to arrive or to reach Apple, in ms: 30 seconds, and 6 more for each MB. */
export const transferMs = (bytes: number) => 30_000 + Math.ceil(bytes / 1024 / 1024) * 6_000;
// The longest a card's picture may take to arrive, and to reach Apple.
export const CARD_PICTURE_MS = 15_000;
// How long a write's reply waits for the site of a card whose look the AI has already named.
export const CARD_PAGE_MS = 1_500;
// The same write resent within this window counts as a retry.
export const RETRY_MS = 10 * 60 * 1000;
