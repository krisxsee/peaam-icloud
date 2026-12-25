import { getConnInfo } from "hono/bun";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { UA, absorbCookies, cookieHeader, createSession, endSession, getSession, type Session } from "./session";
import { accounts, signinFails, webSessions } from "../store";
import { keyOf, lookupHash, unlock } from "../crypto";
import { accountLogin, AppleClient, ReconnectError } from "./client";
import { dropIndex, resumeIndex } from "../core/index";
import { WEB_COOKIE, WEB_COOKIE_OPTIONS } from "../config";
import { addon, addonUser } from "../addon";
import { alert } from "../alert";

// Apple turned a sign-in step down for a reason other than a wrong password or code.
function refused(step: string, why: unknown) {
  console.error(`[signin] ${step}: ${why}`);
  alert("sign-in", new Error(`${step}: ${why}`));
}

const WRONG_PASSWORD = "That password doesn't match this Apple ID.";
const LOCKED = "-20209";
const DEVICE_LIMIT = 3;
// Why Apple turned a sign-in down, in one line for the user.
function reason(s: Session, code: unknown): string {
  if (String(code) === LOCKED) return "Your account is locked at Apple. Unlock it at iforgot.apple.com.";
  if (webSessions.count(s.accountName) >= DEVICE_LIMIT) return "Device limit reached. Sign out on another device.";
  return "Apple is busy and refused this sign-in. Try again in a minute.";
}

const APPLE_AUTH = "https://idmsa.apple.com/appleauth/auth";
const WIDGET_KEY = "d39ba9916b7251055b22c7f910e2ea796ee65e98b2ddecea8f5dde8d9d1a815d";
const IDMSA_COOKIES = ["aasp", "idp01", "acn01"];

const APPLE_HEADERS: Record<string, string> = {
  Origin: "https://idmsa.apple.com",
  Referer: "https://idmsa.apple.com/",
  "User-Agent": UA,
  "X-Apple-Widget-Key": WIDGET_KEY,
  "X-Apple-OAuth-Client-Id": WIDGET_KEY,
  "X-Apple-OAuth-Client-Type": "firstPartyAuth",
  "X-Apple-OAuth-Redirect-URI": "https://www.icloud.com",
  "X-Apple-OAuth-Require-Grant-Code": "true",
  "X-Apple-OAuth-Response-Mode": "web_message",
  "X-Apple-OAuth-Response-Type": "code",
  Accept: "application/json",
  "Content-Type": "application/json",
};

const SESSION_KEYS = [
  "X-Apple-ID-Session-Id",
  "scnt",
  "X-Apple-Session-Token",
  "X-Apple-Auth-Attributes",
] as const;

function absorbHeaders(s: Session, res: Response) {
  absorbCookies(s.jar, res);
  for (const key of SESSION_KEYS) {
    const val = res.headers.get(key);
    if (val) s.headers[key] = val;
  }
}

function appleHeaders(s: Session, extra?: Record<string, string>): Record<string, string> {
  return {
    ...APPLE_HEADERS,
    "X-Apple-Frame-Id": s.frameId,
    "X-Apple-OAuth-State": s.frameId,
    Cookie: cookieHeader(s.jar),
    ...s.headers,
    ...extra,
  };
}

async function appleFetch(s: Session, path: string, init: { method?: string; body?: unknown; extra?: Record<string, string> } = {}): Promise<Response> {
  const res = await fetch(`${APPLE_AUTH}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: appleHeaders(s, init.extra),
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  absorbHeaders(s, res);
  return res;
}

type Env = { Variables: { s: Session; body: Record<string, any> } };

// Apple rate-limits by source IP, so one client can't start too many sign-ins.
const starts = new Map<string, number[]>();
const START_LIMIT = 5;
const START_WINDOW = 10 * 60 * 1000;
function tooManyStarts(ip: string): boolean {
  const now = Date.now();
  const recent = (starts.get(ip) ?? []).filter((t) => now - t < START_WINDOW);
  recent.push(now);
  starts.set(ip, recent);
  if (starts.size > 1_000) for (const [k, v] of starts) if (v.every((t) => now - t >= START_WINDOW)) starts.delete(k);
  return recent.length > START_LIMIT;
}

// Wrong passwords and codes count per IP and per Apple ID: 3 pause 15 minutes, 3 more 24 hours. Sign-in clears them, and
// a browser signed in to that Apple ID skips its count.
const FAIL_LIMIT = 3;
const SHORT_BLOCK = 15 * 60 * 1000;
const LONG_BLOCK = 24 * 60 * 60 * 1000;
export const clientIp = (c: Context) =>
  // Fly's proxy sets Fly-Client-IP and overwrites a client's own; elsewhere the socket's address counts.
  (process.env.FLY_APP_NAME && c.req.header("Fly-Client-IP")) || getConnInfo(c).remote.address || "local";
const failKeys = (c: Context, appleId: string) => {
  const ip = lookupHash(`ip:${clientIp(c)}`);
  return webSessions.account(getCookie(c, WEB_COOKIE))?.apple_id.toLowerCase() === appleId.toLowerCase() ? [ip] : [ip, lookupHash(`id:${appleId.toLowerCase()}`)];
};
function noteFail(keys: string[]) {
  const now = Date.now();
  for (const k of keys) {
    const old = signinFails.get(k);
    const e = old && now - old.last < LONG_BLOCK ? old : { count: 0, strikes: 0, until: 0, last: now };
    e.last = now;
    if (++e.count >= FAIL_LIMIT) {
      e.count = 0;
      e.until = now + (e.strikes++ ? LONG_BLOCK : SHORT_BLOCK);
    }
    signinFails.put(k, e);
  }
}
function blockedFor(keys: string[]): string | null {
  const now = Date.now();
  const ms = Math.max(0, ...keys.map((k) => (signinFails.get(k)?.until ?? 0) - now));
  if (!ms) return null;
  const [n, unit] = ms >= 3_600_000 ? [Math.ceil(ms / 3_600_000), "hour"] : [Math.ceil(ms / 60_000), "minute"];
  return `Too many wrong attempts. Try again in ${n} ${unit}${n === 1 ? "" : "s"}.`;
}

export const authRoutes = new Hono<Env>();

authRoutes.use("*", async (c, next) => {
  if (c.req.path.endsWith("/start")) return next();
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ ok: false, error: "Bad request." }, 400);
  const s = getSession(body.sid);
  if (!s) return c.json({ ok: false, error: "Session expired. Sign in again." }, 401);
  const wait = blockedFor(failKeys(c, s.accountName));
  if (wait) return c.json({ ok: false, error: wait }, 429);
  c.set("s", s);
  c.set("body", body);
  await next();
});

const ctx = (c: { get: <K extends keyof Env["Variables"]>(k: K) => Env["Variables"][K] }) => ({ s: c.get("s"), body: c.get("body") });

authRoutes.post("/start", async (c) => {
  if (tooManyStarts(clientIp(c))) return c.json({ ok: false, error: "Too many sign-in attempts. Try again in ten minutes." }, 429);
  const accountName = (await c.req.json().catch(() => null))?.accountName;
  if (typeof accountName !== "string" || !accountName) return c.json({ ok: false, error: "Missing Apple ID" }, 400);
  const wait = blockedFor(failKeys(c, accountName));
  if (wait) return c.json({ ok: false, error: wait }, 429);
  const { sid, session } = createSession(accountName);
  // A guest login never reaches Apple: its password goes to /guest.
  if (addon?.guest.is(accountName)) return c.json({ ok: true, sid, guest: true });

  const initRes = await fetch(`${APPLE_AUTH}/authorize/signin?widgetKey=${WIDGET_KEY}`, {
    headers: appleHeaders(session),
  });
  absorbHeaders(session, initRes);
  await appleFetch(session, "/federate", { body: { accountName: session.accountName } });

  return c.json({ ok: true, sid });
});

authRoutes.post("/signin-init", async (c) => {
  const { s, body } = ctx(c);
  // One session, one password try.
  if (s.signinStarted) return c.json({ ok: false, error: "Session expired. Sign in again." }, 401);
  s.signinStarted = true;
  const res = await appleFetch(s, "/signin/init", {
    body: { a: body.a, accountName: s.accountName, protocols: ["s2k", "s2k_fo"] },
  });
  const json: any = await res.json().catch(() => null);
  if (!res.ok) {
    const code = json?.serviceErrors?.[0]?.code;
    // Apple can refuse the first start and take a second one with a new key, as iCloud.com sends it.
    if (String(code) === "-900007" && !s.startRefused) {
      s.startRefused = true;
      s.signinStarted = false;
      return c.json({ ok: false, again: true });
    }
    refused("start", `${res.status} ${code ?? ""}`);
    return c.json({ ok: false, error: reason(s, code) });
  }
  return c.json({ ok: true, body: json });
});

authRoutes.post("/signin-complete", async (c) => {
  const { s, body } = ctx(c);
  const res = await appleFetch(s, "/signin/complete?isRememberMeEnabled=true", {
    body: { accountName: s.accountName, rememberMe: true, trustTokens: [], m1: body.m1, m2: body.m2, c: body.cc },
  });
  // Only Apple's clear "wrong" counts as a guess, never an outage or a throttle.
  const code = res.ok || res.status === 409 ? null : ((await res.json().catch(() => null)) as any)?.serviceErrors?.[0]?.code;
  const wrong = (res.status === 401 || res.status === 403) && String(code) !== LOCKED;
  if (wrong) noteFail(failKeys(c, s.accountName));
  if (!wrong && ![200, 409].includes(res.status)) refused("password", `${res.status} ${code ?? ""}`);
  return c.json({
    ok: res.status === 200,
    needsMfa: res.status === 409,
    error: res.ok || res.status === 409 ? null : wrong ? WRONG_PASSWORD : reason(s, code),
  });
});

authRoutes.post("/discover-2fa", async (c) => {
  const { s } = ctx(c);
  const res = await appleFetch(s, "", { extra: { Accept: "text/html" } });
  const html = await res.text();

  const bootMatch = html.match(/<script[^>]*class="boot_args"[^>]*>([\s\S]*?)<\/script>/);
  let phoneLabel = "";
  if (bootMatch?.[1]) {
    try {
      const boot = JSON.parse(bootMatch[1]);
      const direct = boot?.direct ?? {};
      const twoSV = direct.twoSV ?? {};
      if (direct.hasTrustedDevices === false) s.mfaRoute = "sms";
      const phone = twoSV.phoneNumberVerification?.trustedPhoneNumber
        ?? twoSV.phoneNumberVerification?.trustedPhoneNumbers?.[0]
        ?? twoSV.bridgeInitiateData?.phoneNumberVerification?.trustedPhoneNumber;
      if (phone) {
        s.phoneId = phone.id ?? null;
        phoneLabel = phone.numberWithDialCode ?? phone.obfuscatedNumber ?? "";
      }
    } catch (e) {
      refused("code page", e instanceof Error ? e.name : e);
    }
  } else if (html.length > 0) {
    refused("code page", "it no longer says how the code comes");
  }

  return c.json({ ok: true, route: s.mfaRoute, phoneLabel });
});

// Apple shows the code on the person's devices, or texts it when the account has none.
authRoutes.post("/send-code", async (c) => {
  const { s } = ctx(c);
  const sms = s.mfaRoute === "sms";
  const res = await appleFetch(s, sms ? "/verify/phone" : "/verify/trusteddevice/securitycode", {
    method: "PUT",
    body: sms ? { phoneNumber: { id: s.phoneId }, mode: "sms" } : undefined,
  });
  if (!res.ok) refused("send code", res.status);
  return c.json({ ok: res.ok, error: res.ok ? null : `Apple could not send the code (${res.status}). Try again.` });
});

authRoutes.post("/verify-code", async (c) => {
  const { s, body } = ctx(c);
  const sms = s.mfaRoute === "sms";
  const res = await appleFetch(s, sms ? "/verify/phone/securitycode" : "/verify/trusteddevice/securitycode", {
    body: sms
      ? { securityCode: { code: body.code }, phoneNumber: { id: s.phoneId }, mode: "sms" }
      : { securityCode: { code: body.code } },
  });
  if (!res.ok) {
    const wrong = res.status === 400 || res.status === 401;
    if (wrong) noteFail(failKeys(c, s.accountName));
    else refused("code", res.status);
    return c.json({ ok: false, error: wrong ? "That code is incorrect or expired. Enter the newest code Apple sent." : `Apple could not check the code (${res.status}). Try again.` });
  }

  const trustRes = await appleFetch(s, "/2sv/trust");
  s.trustToken = trustRes.headers.get("X-Apple-TwoSV-Trust-Token");
  return c.json({ ok: true });
});

authRoutes.post("/account-login", async (c) => {
  const { s, body } = ctx(c);
  // A page from before the account key existed sends none.
  if (typeof body.vault !== "string" || !body.vault) return c.json({ ok: false, error: "This page changed. Reload it and sign in again." });
  const clientId = crypto.randomUUID();
  const res = await accountLogin(s.jar, clientId, s.headers["X-Apple-Session-Token"] ?? "", s.trustToken);
  const data: any = await res.json().catch(() => null);
  if (!res.ok || !data?.dsInfo?.dsid || data.hsaChallengeRequired) {
    refused("iCloud", res.status);
    return c.json({ ok: false, error: "iCloud login failed." });
  }
  absorbCookies(s.jar, res);
  if (data.termsUpdateNeeded) {
    return c.json({ ok: false, reason: "terms", error: "Apple requires updated terms before Notes can connect." });
  }
  if (data.dsInfo.isWebAccessAllowed === false) {
    return c.json({ ok: false, reason: "web", error: "Access iCloud Data on the Web is off." });
  }
  if (!s.jar["X-APPLE-WEBAUTH-TOKEN"] || !data.webservices?.ckdatabasews?.url) {
    return c.json({ ok: false, error: "Apple accepted the sign-in but did not grant Notes access. Check iCloud.com, then sign in here again." });
  }
  for (const name of IDMSA_COOKIES) delete s.jar[name];
  // A signed-in browser reconnects its own account only; a different Apple ID never inherits its grants.
  const current = webSessions.account(getCookie(c, WEB_COOKIE));
  if (current && current.dsid !== String(data.dsInfo.dsid)) return c.json({ ok: false, error: `This browser is signed in as ${current.apple_id}. Log out first to use another Apple ID.` });
  const { account, fresh } = accounts.upsert({
    vault: body.vault,
    apple_id: String(data.dsInfo.appleId ?? s.accountName),
    dsid: String(data.dsInfo.dsid),
    state: {
      jar: s.jar,
      clientId,
      ckUrl: data.webservices.ckdatabasews.url,
      trustToken: s.trustToken,
      sessionToken: s.headers["X-Apple-Session-Token"] ?? null,
    },
  });
  if (fresh) dropIndex(account.id);
  addon?.signedIn(addonUser(account), keyOf(account.id));
  for (const k of failKeys(c, s.accountName)) signinFails.delete(k);
  resumeIndex(await AppleClient.load(account.id));
  setCookie(c, WEB_COOKIE, webSessions.create(account.id), WEB_COOKIE_OPTIONS);
  endSession(s);
  return c.json({ ok: true });
});

// A guest password opens the host's account in one step. A lapsed Apple session still signs in: settings shows it.
authRoutes.post("/guest", async (c) => {
  const { s, body } = ctx(c);
  if (!addon?.guest.is(s.accountName) || s.signinStarted) return c.json({ ok: false, error: "Session expired. Sign in again." }, 401);
  s.signinStarted = true;
  const opened = addon.guest.open(typeof body.password === "string" ? body.password : "");
  if (opened === "wrong") {
    noteFail(failKeys(c, s.accountName));
    return c.json({ ok: false, error: WRONG_PASSWORD });
  }
  if (opened === "missing" || !accounts.get(opened.id)) return c.json({ ok: false, error: "This account isn't ready yet. Try again later." });
  const { id, key } = opened;
  const current = webSessions.account(getCookie(c, WEB_COOKIE));
  if (current && current.id !== id) return c.json({ ok: false, error: `This browser is signed in as ${current.apple_id}. Log out first to use another Apple ID.` });
  unlock(id, key);
  for (const k of failKeys(c, s.accountName)) signinFails.delete(k);
  await AppleClient.load(id).then(resumeIndex, (e) => {
    if (!(e instanceof ReconnectError)) throw e;
  });
  setCookie(c, WEB_COOKIE, webSessions.create(id), WEB_COOKIE_OPTIONS);
  return c.json({ ok: true });
});
