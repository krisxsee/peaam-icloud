export const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15";
export const ICLOUD = { Origin: "https://www.icloud.com", Referer: "https://www.icloud.com/", "User-Agent": UA };

export type Jar = Record<string, string>;

export type Session = {
  frameId: string;
  accountName: string;
  jar: Jar;
  headers: Record<string, string>;
  mfaRoute: "device" | "sms";
  phoneId: number | null;
  trustToken: string | null;
  signinStarted: boolean;
  startRefused: boolean;
  expires: number;
};

const TTL = 30 * 60 * 1000;
const store = new Map<string, Session>();
const sweep = (now: number) => { for (const [id, s] of store) if (s.expires < now) store.delete(id); };

export function createSession(accountName: string): { sid: string; session: Session } {
  sweep(Date.now());
  const sid = crypto.randomUUID();
  const session: Session = {
    frameId: `auth-${crypto.randomUUID()}`,
    accountName: accountName.toLowerCase(),
    jar: {},
    headers: {},
    mfaRoute: "device",
    phoneId: null,
    trustToken: null,
    signinStarted: false,
    startRefused: false,
    expires: Date.now() + TTL,
  };
  store.set(sid, session);
  return { sid, session };
}

/** A finished sign-in leaves memory at once. */
export const endSession = (session: Session) => { for (const [id, s] of store) if (s === session) store.delete(id); };

export function getSession(sid: unknown): Session | null {
  if (typeof sid !== "string") return null;
  const now = Date.now();
  sweep(now);
  const s = store.get(sid);
  if (!s) return null;
  s.expires = now + TTL;
  return s;
}

export function absorbCookies(jar: Jar, res: Response) {
  for (const raw of res.headers.getSetCookie?.() ?? []) {
    const pair = raw.split(";")[0]?.trim();
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq < 1) continue;
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!value || /max-age=0|expires=thu, 01[- ]jan[- ]1970/i.test(raw)) delete jar[name];
    else jar[name] = value;
  }
}

export function cookieHeader(jar: Jar): string {
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
}
