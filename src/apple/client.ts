import { ICLOUD, absorbCookies, cookieHeader, type Jar } from "./session";
import { BASE_URL, transferMs } from "../config";
import { alert, calling } from "../alert";
import { supportCode } from "../crypto";
import { accounts, calls, webVersion, type Account, type AppleState } from "../store";
import { NOTES_ZONE, type CloudKitRecord, type RecordDelete, type RecordUpdate } from "./codec/cloudkit";

const SETUP = "https://setup.icloud.com/setup/ws/1";
const icloudJson = (jar: Jar) => ({ ...ICLOUD, Accept: "application/json", "Content-Type": "application/json", Cookie: cookieHeader(jar) });

// The numbers iCloud's own Notes web app sends, so every call matches today's iCloud.
type WebVersion = { build: string; ckjsBuild: string; ckjs: string };
let web: WebVersion = webVersion.get<WebVersion>() ?? { build: "2642Build23", ckjsBuild: "2310ProjectDev27", ckjs: "2.6.4" };

// Reads them from iCloud's public pages: the build from the home page, the CloudKit library's from the Notes app.
export async function refreshWebVersion(): Promise<void> {
  const page = (url: string) => fetch(url, { headers: ICLOUD, signal: AbortSignal.timeout(10_000) }).then((r) => r.text());
  const [home, notes] = await Promise.all([page("https://www.icloud.com/"), page("https://www.icloud.com/applications/notes3/current/en-us/index.html")]).catch(() => ["", ""]);
  const build = home.match(/data-cw-private-build-number="([^"]+)"/)?.[1];
  const ck = notes.match(/\]="(\d{4}[A-Za-z]\w*)"\}.{0,160}?\]="(\d+\.\d+\.\d+)"/s);
  if (home && notes && (!build || !ck)) alert("icloud version", new Error("Its page no longer shows the numbers"));
  if (!build || !ck) return console.error("[apple] iCloud's version numbers not found; keeping", web);
  web = { build, ckjsBuild: ck[1]!, ckjs: ck[2]! };
  webVersion.put(web);
}

// iCloud's web login: an Apple session token becomes web cookies and the Notes database address.
export function accountLogin(jar: Jar, clientId: string, sessionToken: string, trustToken: string | null, signal?: AbortSignal): Promise<Response> {
  return fetch(`${SETUP}/accountLogin?${new URLSearchParams({ clientBuildNumber: web.build, clientMasteringNumber: web.build, clientId })}`, {
    method: "POST",
    headers: icloudJson(jar),
    body: JSON.stringify({ dsWebAuthToken: sessionToken, extended_login: true, trustToken: trustToken ?? "" }),
    signal,
  });
}

// Why the user has to come back to the web app before Notes work again.
export type ReconnectReason = "signin" | "device" | "terms" | "web";

/** What a stored Apple status asks of the user: nothing when connected. */
export const reasonOf = (status: Account["apple_status"] | undefined): ReconnectReason | null => (status === "ok" ? null : status === "terms" ? "terms" : "signin");

/** What an AI tells the user for each reason. */
export const reasonText = (reason: ReconnectReason): string =>
  reason === "terms"
    ? `Apple needs updated iCloud terms accepted before Notes can work. Tell the user to open https://www.icloud.com/, accept the terms, then open ${BASE_URL}/settings and tap "I've accepted the terms".`
    : reason === "device"
    ? `Apple needs a fresh approval on a trusted device before Notes can be read. Ask the user to open ${BASE_URL}/settings and follow the step shown there.`
    : reason === "web"
    ? `Access iCloud Data on the Web is off, so Apple keeps the notes closed. Ask the user to turn it on in iPhone Settings > their name > iCloud, then open ${BASE_URL}/settings and tap "Try again".`
    : `Apple sign-in expired. Ask the user to reconnect at ${BASE_URL}/settings.`;

export class ReconnectError extends Error {
  constructor(public reason: ReconnectReason) {
    super(reasonText(reason));
  }
}

export class CloudKitError extends Error {
  constructor(public status: number, public code: string | undefined, message: string) {
    super(message);
  }
}

// Apple's "try again": for the whole call, or for one record when records don't stand alone.
const TRY_AGAIN = /^(TRY_AGAIN_LATER|THROTTLED)$/;
/** Apple too busy to answer, after the client's own retries. */
export const busyAnswer = (e: unknown): e is CloudKitError => e instanceof CloudKitError && (e.status >= 500 || e.status === 429 || TRY_AGAIN.test(e.code ?? ""));

/** Apple refused a write because the user's iCloud storage is full. `file` names the file that did not fit, when one did. */
export class StorageFull extends Error {
  constructor(public file?: string) {
    super("iCloud storage is full");
  }
}
export const storageFull = (e: unknown): boolean => e instanceof StorageFull || (e instanceof CloudKitError && e.code === "QUOTA_EXCEEDED");

/** A write Apple may or may not have saved: it answered too late, or was too busy to say. */
export class Unsure extends Error {}

/** No answer from Apple: the connection failed. `sent` is false when it never opened, so nothing reached Apple. */
export class Unreachable extends Error {
  constructor(public sent: boolean, cause: unknown) {
    super("Apple can't be reached", { cause });
  }
}
const NEVER_OPENED = /^(ConnectionRefused|FailedToOpenSocket|ENOTFOUND|ECONNREFUSED|EAI_AGAIN)$/;
const unreachable = (e: unknown): unknown =>
  e instanceof Error && e.name !== "TimeoutError" && e.name !== "AbortError" && !(e instanceof CloudKitError)
    ? new Unreachable(!(NEVER_OPENED.test((e as { code?: string }).code ?? "") || e.message.startsWith("Unable to connect")), e)
    : e;

/** Logs work that failed with no one waiting for it, and alerts the host unless it passes by itself: Apple busy or slow, or the user signed out there. */
export function failed(accountId: string, where: string, e: unknown) {
  console.error(`[${where}]`, e instanceof Error ? e.message : e);
  if (e instanceof ReconnectError || e instanceof Unsure || busyAnswer(e) || (e instanceof Error && /^(Timeout|Abort)Error$/.test(e.name))) return;
  calling.run(supportCode(accountId), () => alert(where, e instanceof CloudKitError ? new Error(String(e.code ?? e.status)) : e));
}

// When Apple stopped answering anyone; 0 while it answers.
let silentSince = 0;
const SILENT_MS = 10 * 60_000;
function answered(accountId: string, ok: boolean) {
  silentSince = ok ? 0 : silentSince || Date.now();
  if (!ok && Date.now() - silentSince >= SILENT_MS) failed(accountId, "apple silent", new Error("Apple answered no call for 10 minutes or more"));
}

// CloudKit's own hierarchy link, set on every record as Apple's client does: note under folder, attachment under note.
export type RecordCreate = { recordName: string; recordType: string; fields: Record<string, unknown>; parentRecordName?: string };

type ZonePage = { records: CloudKitRecord[]; syncToken: string | undefined; moreComing: boolean };

// The longest wait Apple names that a call sits out; past it the AI is told to try later.
const MAX_WAIT = 10_000;
const PCS_DEADLINE_MS = 40_000;
type PcsOutcome = "ok" | "device" | "web-access-off" | "timeout";
// What the user does when Apple holds back the Notes keys.
const keysHeld = (outcome: PcsOutcome) => new ReconnectError(outcome === "web-access-off" ? "web" : "device");

// A write refused with every record blaming another one met someone else's write: Apple's "try again" without its name.
function blamed<T extends { data: any }>(answer: T): T {
  const refused = (answer.data?.records ?? []).filter((r: any) => r.serverErrorCode);
  if (refused.every((r: any) => r.serverErrorCode === "ATOMIC_ERROR")) for (const r of refused) r.serverErrorCode = "TRY_AGAIN_LATER";
  return answer;
}
const BUSY_REASON = /op-lock|concurrent write|rejecting update/i;
const busy = (res: Response, data: any, body: any): boolean =>
  res.status === 503 || TRY_AGAIN.test(data?.serverErrorCode) ||
  (body?.atomic !== false && [...(data?.records ?? []), ...(data?.zones ?? [])].some((r: any) => TRY_AGAIN.test(r.serverErrorCode) || BUSY_REASON.test(r.reason)));

/** Apple's answer in a word: ok, its first error code, or the HTTP status of a refusal without one. */
const answerOf = (res: Response, data: any): string =>
  String(data?.serverErrorCode ?? [data?.records, data?.zones, data?.assets].flatMap((l) => (Array.isArray(l) ? l : [])).find((r) => r?.serverErrorCode)?.serverErrorCode ?? (res.ok ? "ok" : res.status));

/** A file waiting for the address it uploads to. */
type Wanted = { token: { recordName: string; recordType: string; fieldName: string }; done: (url: string) => void; fail: (e: unknown) => void };

export type ModifyResult = { recordName: string; ok: true; record: CloudKitRecord } | { recordName: string; ok: false; code: string; reason: string };

export class AppleClient {
  private constructor(
    readonly accountId: string,
    readonly dsid: string,
    private state: AppleState,
  ) {}

  static async load(accountId: string): Promise<AppleClient> {
    const account = accounts.get(accountId);
    const reason = reasonOf(account?.apple_status);
    if (reason === "terms") throw new ReconnectError(reason);
    const state = reason ? null : accounts.state(accountId);
    if (!account || !state) throw new ReconnectError("signin");
    const client = new AppleClient(accountId, account.dsid, state);
    if (!state.jar["X-APPLE-WEBAUTH-TOKEN"] && !(await client.renew())) client.signedOut();
    return client;
  }

  static async retryTerms(accountId: string): Promise<"ok" | "terms" | "signin" | "web"> {
    const account = accounts.get(accountId);
    // Checking again after the terms were accepted leaves a working account as it is.
    if (account?.apple_status === "ok") return "ok";
    const state = account && account.apple_status === "terms" ? accounts.state(accountId) : null;
    if (!account || !state) {
      if (account) accounts.markReconnect(accountId);
      return "signin";
    }
    try {
      if (!(await new AppleClient(accountId, account.dsid, state).renew())) {
        accounts.markReconnect(accountId);
        return "signin";
      }
      accounts.markConnected(accountId);
      return "ok";
    } catch (e) {
      if (e instanceof ReconnectError && e.reason === "terms") return "terms";
      // The terms are accepted; web access is the next step, shown by settings.
      if (e instanceof ReconnectError && e.reason === "web") {
        accounts.markConnected(accountId);
        return "web";
      }
      throw e;
    }
  }

  private params(): URLSearchParams {
    return new URLSearchParams({
      clientBuildNumber: web.build,
      clientMasteringNumber: web.build,
      clientId: this.state.clientId,
      dsid: this.dsid,
    });
  }

  private post(url: string, body: unknown, wait = 6_000): Promise<{ res: Response; data: any }> {
    return this.exchange(url, () => fetch(url, { method: "POST", headers: icloudJson(this.state.jar), body: JSON.stringify(body), signal: AbortSignal.timeout(wait) }));
  }

  // Makes every Apple call: counts it, logs failures and calls over two seconds, saves changed cookies, parses the answer.
  private async exchange(url: string, send: () => Promise<Response>): Promise<{ res: Response; data: any }> {
    const before = cookieHeader(this.state.jar);
    const t0 = performance.now();
    const label = url.replace(/^https?:\/\/[^/]+/, "").replace(/\?.*/, ""), kind = label.replace(/^.*\/(private|ws\/1)\//, "");
    const res = await send().catch((e) => { calls.apple(this.accountId, kind, "none"); answered(this.accountId, false); throw unreachable(e); });
    if (res.ok || res.status >= 500 || res.status === 429) answered(this.accountId, res.ok);
    const ms = Math.round(performance.now() - t0);
    if (!res.ok || ms > 2000) console.warn(`[apple] ${supportCode(this.accountId)} ${res.status} ${label} ${ms}ms`);
    absorbCookies(this.state.jar, res);
    if (cookieHeader(this.state.jar) !== before) accounts.saveState(this.accountId, this.state);
    const text = await res.text().catch((e) => { calls.apple(this.accountId, kind, "none"); throw e; });
    let data: any = null;
    try { data = JSON.parse(text); } catch { data = { reason: text.slice(0, 300) }; }
    calls.apple(this.accountId, kind, answerOf(res, data));
    return { res, data };
  }

  // Apple refused the session for good: the user signs in again.
  private signedOut(): never {
    accounts.markReconnect(this.accountId);
    throw new ReconnectError("signin");
  }

  // Session upkeep: accountLogin with the stored session token stands in for the browser's re-login. False only when Apple
  // refuses it, which the host hears of; an outage or an unclear answer throws, and the session stays.
  private async renew(): Promise<boolean> {
    const token = this.state.sessionToken;
    if (!token) return false;
    const { res, data } = await this.exchange(`${SETUP}/accountLogin`, () => accountLogin(this.state.jar, this.state.clientId, token, this.state.trustToken, AbortSignal.timeout(6_000)));
    if ((res.status >= 400 && res.status < 500 && res.status !== 429) || data?.hsaChallengeRequired) {
      failed(this.accountId, "signed out by apple", new Error(`Apple refused to renew a session: ${data?.hsaChallengeRequired ? "it wants a new code" : res.status}`));
      return false;
    }
    if (!res.ok || !data?.dsInfo?.dsid) throw new CloudKitError(res.ok ? 503 : res.status, undefined, "Apple did not renew the session");
    if (data.termsUpdateNeeded) {
      accounts.markTerms(this.accountId);
      throw new ReconnectError("terms");
    }
    if (data.dsInfo.isWebAccessAllowed === false) throw new ReconnectError("web");
    if (!this.state.jar["X-APPLE-WEBAUTH-TOKEN"]) return false;
    if (data.webservices?.ckdatabasews?.url) this.state.ckUrl = data.webservices.ckdatabasews.url;
    accounts.saveState(this.accountId, this.state);
    return true;
  }

  private async requestPcs(derivedFromUserAction: boolean, isFinalAttempt = false, retry = true): Promise<{ ready: boolean; data: any }> {
    const { res, data } = await this.post(`${SETUP}/requestPCS?${this.params()}`, { appName: "notes3", derivedFromUserAction, isFinalAttempt });
    if (res.status === 421 || res.status === 450 || /missing X-APPLE-WEBAUTH-TOKEN cookie/i.test(String(data?.error ?? data?.reason ?? ""))) {
      if (retry && (await this.renew())) return this.requestPcs(derivedFromUserAction, isFinalAttempt, false);
      this.signedOut();
    }
    return { ready: res.ok && data?.status === "success", data };
  }

  // Gets the Notes keys of an Advanced Data Protection account as icloud.com does. Apple's three states: no consent (a
  // device must tap Allow, asked only with `push`), consent without keys (ask the device to upload, then poll), keys
  // attached. Accounts without ADP are ready at once.
  async obtainPcs(push: boolean): Promise<PcsOutcome> {
    const until = Date.now() + PCS_DEADLINE_MS;
    let r = await this.requestPcs(false);
    let asked = false;
    while (!r.ready) {
      const d = r.data ?? {};
      if (d.isWebAccessAllowed === false) return "web-access-off";
      const consented = !!d.isDeviceConsentedForPCS;
      if (!consented && !push) return "device";
      // The first round asks at once: the consent push, or the key upload when consent stands. Later rounds wait 3 seconds
      // each until the deadline, asking again for keys "not available".
      if (asked) {
        if (Date.now() >= until) break;
        await Bun.sleep(3000);
      }
      r = await this.requestPcs(!asked || (consented && /not available/i.test(String(d.message ?? ""))), Date.now() + 3000 >= until);
      asked = true;
    }
    if (r.ready) return "ok";
    return r.data?.isDeviceConsentedForPCS ? "timeout" : "device";
  }

  private async ck(operation: string, body: unknown, retry = true): Promise<any> {
    const url = `${this.state.ckUrl}/database/1/com.apple.notes/production/private/${operation}?${this.params()}&ckjsBuildVersion=${web.ckjsBuild}&ckjsVersion=${web.ckjs}`;
    // A read that timed out or lost its connection is retried once. A write waits longer, since Apple saves large notes slowly, and is never resent:
    // its change tag makes the caller's retry safe.
    const writing = operation === "records/modify";
    const send = () => writing ? this.post(url, body, 30_000).then(blamed, () => { throw new Unsure(); }) : this.post(url, body).catch(() => this.post(url, body));
    let { res, data } = await send();
    // Apple answers "try again", with a wait in seconds, when a device saves the same records or many calls run at once.
    for (let attempt = 0; attempt < 3 && busy(res, data, body); attempt++) {
      const wait = data?.retryAfter * 1000 || 500 * 2 ** attempt;
      if (wait > MAX_WAIT) break;
      await Bun.sleep(wait);
      ({ res, data } = await send());
    }
    if (res.ok) return data;
    // The private database stays closed while web access is off, and with Advanced Data Protection until a device approves.
    if (res.status === 403 && /private db access disabled/i.test(String(data?.reason ?? ""))) {
      const outcome = retry ? await this.obtainPcs(false) : "device";
      if (outcome === "ok") return this.ck(operation, body, false);
      throw keysHeld(outcome);
    }
    if ((res.status === 401 || res.status === 421 || res.status === 450) && retry) {
      if (await this.renew()) {
        const outcome = await this.obtainPcs(false);
        if (outcome !== "ok") throw keysHeld(outcome);
        return this.ck(operation, body, false);
      }
      // A 401 renewal cannot fix stays Apple's error; 421 and 450 mean the session is gone.
      if (res.status !== 401) this.signedOut();
    }
    if (writing && (res.status >= 500 || TRY_AGAIN.test(data?.serverErrorCode))) throw new Unsure();
    throw new CloudKitError(res.status, data?.serverErrorCode, data?.reason ?? `CloudKit ${operation} failed with ${res.status}`);
  }

  async zoneChanges(input: { syncToken?: string; desiredKeys: string[]; desiredRecordTypes: string[] }): Promise<ZonePage> {
    const data = await this.ck("changes/zone", {
      zones: [{ zoneID: NOTES_ZONE, reverse: true, syncToken: input.syncToken, desiredKeys: input.desiredKeys, desiredRecordTypes: input.desiredRecordTypes }],
    });
    const zone = data?.zones?.[0];
    if (!zone) throw new CloudKitError(200, undefined, "No Notes zone in response");
    if (zone.serverErrorCode) throw new CloudKitError(200, zone.serverErrorCode, zone.reason ?? zone.serverErrorCode);
    return { records: zone.records ?? [], syncToken: zone.syncToken, moreComing: zone.moreComing === true };
  }

  // Apple takes 200 records per lookup; larger sets go as batches side by side.
  async lookup(recordNames: string[], desiredKeys?: string[]): Promise<CloudKitRecord[]> {
    const batches = Array.from({ length: Math.ceil(recordNames.length / 200) }, (_, i) => recordNames.slice(i * 200, i * 200 + 200));
    const pages = await Promise.all(batches.map((batch) => this.ck("records/lookup", { records: batch.map((recordName) => ({ recordName })), zoneID: NOTES_ZONE, ...(desiredKeys ? { desiredKeys } : {}) })));
    const records: any[] = pages.flatMap((data) => data?.records ?? []);
    // A record Apple holds back for now is never a missing one.
    const held = records.find((r) => TRY_AGAIN.test(r.serverErrorCode));
    if (held) throw new CloudKitError(503, held.serverErrorCode, held.reason);
    return records.filter((r) => r?.recordType && r.fields);
  }

  // All or nothing, unless `atomic` is off: then each record lands or fails alone. An entry without a change tag is a create.
  async modify(updates: (RecordUpdate | RecordCreate | RecordDelete)[], atomic = true): Promise<ModifyResult[]> {
    const data = await this.ck("records/modify", {
      operations: updates.map((u) =>
        "delete" in u
          ? { operationType: "forceDelete", record: { recordName: u.recordName, recordType: u.recordType, recordChangeTag: u.recordChangeTag } }
          : {
              operationType: !("recordChangeTag" in u) ? "create" : "force" in u && u.force ? "forceUpdate" : "update",
              record: {
                recordName: u.recordName,
                recordType: u.recordType,
                ...("recordChangeTag" in u ? { recordChangeTag: u.recordChangeTag } : {}),
                fields: u.fields,
                ...(u.parentRecordName ? { parent: { recordName: u.parentRecordName } } : {}),
              },
            },
      ),
      zoneID: NOTES_ZONE,
      atomic,
    });
    return (data?.records ?? []).map((r: any) =>
      r.serverErrorCode
        ? { recordName: r.recordName, ok: false as const, code: String(r.serverErrorCode), reason: String(r.reason ?? r.serverErrorCode) }
        : { recordName: r.recordName, ok: true as const, record: r },
    );
  }

  private wanted: Wanted[] = [];
  private asking = false;
  // Addresses to upload to, one request at a time: those wanted meanwhile go together in the next. When Apple refuses several, each asks alone.
  private async askUrls() {
    this.asking = true;
    await Bun.sleep(0);
    while (this.wanted.length) await this.urlsFor(this.wanted.splice(0, 50));
    this.asking = false;
  }
  private async urlsFor(all: Wanted[]): Promise<void> {
    const alone = () => Promise.all(all.map((w) => this.urlsFor([w])));
    try {
      const { tokens } = await this.ck("assets/upload", { tokens: all.map((w) => w.token), zoneID: NOTES_ZONE });
      const urls = all.map(({ token }) => (all.length === 1 ? tokens?.[0] : tokens?.find((t: any) => t.recordName === token.recordName && t.fieldName === token.fieldName))?.url);
      if (urls.every((u): u is string => typeof u === "string")) all.forEach((w, i) => w.done(urls[i]!));
      else if (all.length > 1) await alone();
      else throw new CloudKitError(200, undefined, "No upload URL returned");
    } catch (e) {
      if (all.length > 1 && e instanceof CloudKitError && !busyAnswer(e) && !storageFull(e)) await alone();
      else for (const w of all) w.fail(e);
    }
  }

  // Uploads an asset: get a signed URL for the record field, POST the bytes, put the receipt in the record.
  async uploadAsset(input: { recordName: string; recordType: string; fieldName: string; bytes: Uint8Array | Promise<Uint8Array>; /** How long Apple has to take it. */ wait?: number }): Promise<Record<string, unknown>> {
    const url = await new Promise<string>((done, fail) => {
      this.wanted.push({ token: { recordName: input.recordName, recordType: input.recordType, fieldName: input.fieldName }, done, fail });
      if (this.wanted.length === 1 && !this.asking) void this.askUrls();
    });
    const bytes = await input.bytes;
    const t0 = performance.now();
    const slow = (answer: string | number) => { const ms = Math.round(performance.now() - t0); if (answer !== 200 || ms > 2000) console.warn(`[apple] ${supportCode(this.accountId)} ${answer} upload ${Math.ceil(bytes.length / 1024)}KB ${ms}ms`); };
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: bytes, signal: AbortSignal.timeout(input.wait ?? transferMs(bytes.length)) }).catch((e) => { calls.apple(this.accountId, "upload", "none"); slow("no answer"); throw e; });
    const body: any = await res.json().catch(() => null);
    calls.apple(this.accountId, "upload", answerOf(res, body));
    slow(res.status);
    if (!res.ok || !body?.singleFile?.receipt) throw new CloudKitError(res.status, undefined, `Asset upload failed with ${res.status}`);
    return body.singleFile;
  }

  // Asks Apple for new references to stored assets, so a copy moves no bytes. One answer per asset, in order; a list field names each item by its index.
  async reuseAssets(assets: { recordName: string; fieldName: string; listIndex?: number }[]): Promise<unknown[]> {
    const data = await this.ck("assets/rereference", { assets, zoneID: NOTES_ZONE });
    const failed = data?.assets?.find((a: any) => !a.receipt);
    if (failed || data?.assets?.length !== assets.length) throw new CloudKitError(200, failed?.serverErrorCode, `Asset reuse failed: ${failed?.reason ?? "no answer"}`);
    return data.assets;
  }
}
