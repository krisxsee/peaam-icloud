let sid = null;
let vault = null;
const NO_ANSWER = "The service did not answer. Check the connection and try again.";
const $ = (id) => document.getElementById(id);
const go = (url) => location.assign(url);
// Safari on iPhone zooms on a double tap whatever touch-action says; pinching still zooms.
document.addEventListener("dblclick", (e) => e.preventDefault());
// Safari on iPhone shows pressed buttons only when the page listens for touches.
document.addEventListener("touchstart", () => {}, { passive: true });

// Plays a change within the page like one between pages. One that refreshes the page keeps its rows, and each slides to its new place.
function change(put, renews = false) {
  document.documentElement.classList.toggle("renewing", renews);
  const motion = document.startViewTransition?.(put);
  motion?.ready.catch(() => {}); // a newer change cuts this one short
  return motion ? motion.finished : put();
}
const show = (id) => change(() => {
  touched = true;
  scrollTo(0, 0);
  for (const m of document.querySelectorAll("main")) m.hidden = m.id !== id;
  $(id).querySelector("input")?.focus();
});

const folders = () => [...document.querySelectorAll(".item")].map((e) => ({ box: e.querySelector(".check"), fold: e.querySelector(".fold"), above: e.closest(".children")?.previousElementSibling.querySelector(".check") }));
// A refreshed page keeps the user's folds and ticks; a new folder takes its parent's.
function keepChoices() {
  const was = new Map(folders().map(({ box, fold }) => [box.value, { on: box.checked, open: fold?.ariaExpanded, focused: box === document.activeElement }]));
  const open = [...document.querySelectorAll("details")].map((d) => d.open), trusted = document.querySelector(".trust input")?.checked;
  return () => {
    document.querySelectorAll("details").forEach((d, i) => { d.open = open[i]; });
    if (trusted) document.querySelector(".trust input").checked = true;
    for (const { box, fold, above } of folders()) {
      const old = was.get(box.value);
      if (fold && old?.open) fold.ariaExpanded = old.open;
      if (old?.focused) box.focus({ preventScroll: true });
      if (ticked && old) box.checked = old.on;
      else if (ticked && was.has(above?.value)) box.checked = above.checked;
    }
  };
}
// The style and scripts a page runs on: a page from a newer release opens fresh.
const release = (d) => [...d.querySelectorAll("style, script")].map((e) => e.getAttribute("src") ?? e.textContent).join();
// Refreshes the page when folders changed at Apple, unless the user has started using it.
async function refresh() {
  live.close();
  const res = await fetch(location.href);
  const next = new DOMParser().parseFromString(await res.text(), "text/html");
  if (res.redirected || release(next) !== release(document)) return go(res.url);
  if (touched) return follow();
  await change(() => {
    const restore = keepChoices();
    Object.assign(page, next.body.dataset);
    next.querySelector(".logo").replaceWith(document.querySelector(".logo")); // it may be moving
    document.body.replaceChildren(...next.body.children);
    restore();
    if ($("share")) countShared();
  }, true);
  follow();
}

// A button at work spins, says so and takes no second press.
function working(btn, on) {
  btn.disabled = on;
  btn.classList.toggle("working", on);
  if (!btn.dataset.busy) return;
  btn.dataset.label ??= btn.textContent;
  btn.textContent = on ? btn.dataset.busy : btn.dataset.label;
}

function fail(form, message) {
  const line = form.querySelector(".error");
  form.classList.toggle("failed", !!message);
  line.hidden = !message;
  line.lastElementChild.textContent = message || "";
}

async function post(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sid, ...body }),
  });
  return res.json();
}

async function startSignIn(form) {
  const btn = form.querySelector("[type=submit]");
  if (btn.disabled) return;
  // Next on the keyboard leads to the field still missing.
  if (!form.checkValidity()) return form.querySelector(":invalid").focus();
  const email = $("email").value.trim();
  const password = $("password").value;
  working(btn, true);
  fail(form);
  const stop = (message) => { working(btn, false); fail(form, message); };
  try {
    const start = await post("/auth/start", { accountName: email });
    if (!start.ok) return stop(start.error || "Could not reach Apple.");
    sid = start.sid;

    let client, srpInit;
    do {
      client = await AppleSRP.generateClient();
      srpInit = await post("/auth/signin-init", { a: client.aBase64 });
    } while (srpInit.again);
    if (!srpInit.ok) return stop(srpInit.error || "Apple rejected the sign-in start.");

    const [proof, key] = await Promise.all([AppleSRP.computeProof(email, password, client, srpInit.body), AppleSRP.vaultKey(password, srpInit.body.salt)]);
    vault = key;
    const complete = await post("/auth/signin-complete", { m1: proof.m1, m2: proof.m2, cc: proof.c });

    if (complete.needsMfa) {
      const disc = await post("/auth/discover-2fa", {});
      if (!disc.ok) return stop(disc.error);
      const sent = await post("/auth/send-code", {});
      if (!sent.ok) return stop(sent.error);
      if (disc.route === "sms") $("code-sent").textContent = "Apple sent it to " + (disc.phoneLabel || "your phone") + ".";
      $("password").value = "";
      show("code");
      return stop();
    }
    if (!complete.ok) return stop(complete.error || "Sign-in failed.");
    await finishLogin();
  } catch {
    stop(NO_ANSWER);
  }
}

// Keeps the digits typed, pasted or filled in and shows them in the boxes. The sixth sends the code.
// A wrong code stays in view until the user types, pastes or deletes; then a new one starts.
function digits(field) {
  const typed = field.value.replace(/\D/g, "");
  field.value = field.form.matches(".failed") && typed.length !== 6 ? typed.slice(6) : typed.slice(0, 6);
  field.parentElement.querySelectorAll("i").forEach((box, i) => { box.textContent = field.value[i] ?? ""; });
  if (field.value.length === 6) field.form.requestSubmit();
}

async function submitCode(form) {
  const btn = form.querySelector("[type=submit]");
  const field = form.querySelector("input");
  if (btn.disabled || !form.checkValidity()) return;
  working(btn, true);
  fail(form);
  const stop = (message) => {
    working(btn, false);
    fail(form, message);
    field.focus();
  };
  try {
    const verify = await post("/auth/verify-code", { code: field.value });
    if (!verify.ok) return stop(verify.error || "Invalid code, try again.");
    await finishLogin();
  } catch {
    stop(NO_ANSWER);
  }
}

// What a step's screen adds when its check finds the step still open.
const STILL = { web: "Web access is still off. Turn it on, then try again." };

// The last step of signing in. Apple's new terms or web access turned off can stop it; their button runs it again.
async function finishLogin(btn) {
  if (btn) working(btn, true);
  const login = await post("/auth/account-login", { vault }).catch(() => ({ error: NO_ANSWER }));
  if (login.ok) return go(page.next);
  const step = ["terms", "web"].includes(login.reason) ? login.reason : null;
  if (step && btn?.closest("main").id === step) return hold(btn, STILL[step]);
  if (step) return show(step);
  if (btn && !/session expired/i.test(login.error || "")) return hold(btn, login.error);
  show("signin");
  for (const b of document.querySelectorAll(".working")) working(b, false);
  fail($("signin").querySelector("form"), login.error || "iCloud login failed.");
}

async function checkTerms(btn) {
  working(btn, true);
  const { outcome } = await fetch("/terms/check", { method: "POST" }).then((r) => r.json()).catch(() => ({ outcome: "silent" }));
  if (outcome === "ok") go(page.next);
  else if (outcome === "signin") go("/?next=" + encodeURIComponent(page.next));
  else if (outcome === "web") go(location.href);
  else hold(btn, outcome === "silent" ? "Apple did not answer. Try again." : undefined);
}

// Web access turned back on lets Apple hand over notes; an account with Advanced Data Protection then asks the device.
async function checkWeb(btn) {
  working(btn, true);
  const { outcome } = await fetch("/pcs", { method: "POST" }).then((r) => r.json()).catch(() => ({ outcome: "silent" }));
  if (outcome === "ok") go(page.next);
  else if (outcome === "web") hold(btn, STILL.web);
  else if (outcome === "silent") hold(btn, "Apple did not answer. Try again.");
  else go(location.href);
}

// The screen already says what it means when it stays; anything else that went wrong shows as a line.
// On the web access screen the line takes the notice's place, so the notice returns after 5 seconds.
let noticeBack;
function hold(btn, message) {
  const main = btn.closest("main");
  working(btn, false);
  fail(main, message);
  clearTimeout(noticeBack);
  if (main.id === "web") noticeBack = setTimeout(() => change(() => fail(main)), 5000);
}

const PCS_MESSAGES = {
  device: "Advanced Data Protection is on. Tap Approve, then allow web access on your iPhone, iPad or Mac.",
  timeout: "Your device did not answer in time. Unlock it, keep it online, and tap Approve again.",
  signin: "Apple sign-in expired. Sign in again.",
  terms: "Accept Apple's updated terms at iCloud.com, then return here.",
};
const pcsMessage = (outcome) => PCS_MESSAGES[outcome] || "Apple did not grant access. Try again.";

// The server runs the whole handshake and answers once, up to 40 seconds later.
async function armPcs(btn) {
  touched = true;
  working(btn, true);
  $("pcs").textContent = "Tap Allow on your Apple device";
  const { outcome } = await fetch("/pcs", { method: "POST" }).then((r) => r.json()).catch(() => ({}));
  if (outcome === "ok") return go(page.next);
  if (outcome === "web") return go(location.href);
  working(btn, false);
  $("pcs").textContent = pcsMessage(outcome);
}

const fold = (b) => { b.ariaExpanded = b.ariaExpanded !== "true"; };

function tick(i) {
  ticked = true;
  const node = i.closest(".node");
  for (const d of node.querySelectorAll(".children input")) d.checked = i.checked;
  const b = node.querySelector(":scope > .item .fold");
  if (i.checked && b?.ariaExpanded === "false") fold(b);
  countShared();
}

function countShared() {
  for (const node of document.querySelectorAll(".node")) {
    const me = node.querySelector(":scope > .item input");
    const kids = [...node.querySelectorAll(".children input")];
    const on = kids.filter((k) => k.checked).length;
    me.indeterminate = me.checked ? on < kids.length : on > 0;
  }
  // Read from each box: a partly shared folder counts, and `:checked` leaves it out.
  const n = [...document.querySelectorAll(".node .check")].filter((c) => c.checked).length;
  const share = $("share");
  const revoke = !n && ticked && "revoke" in share.dataset;
  share.disabled = !n && !revoke;
  share.classList.toggle("revoke", revoke);
  share.textContent = revoke ? "Revoke access" : share.dataset.verb + (n ? " " + n + " folder" + (n === 1 ? "" : "s") : "");
}

const copy = (btn) => navigator.clipboard.writeText(btn.previousElementSibling.textContent).then(() => { btn.textContent = "Copied"; });

// Elements name their handler: data-click, data-submit, data-input or data-change.
const ACTIONS = { startSignIn, submitCode, digits, armPcs, finishLogin, checkTerms, checkWeb, fold, tick, copy, show: (b) => show(b.dataset.show) };
for (const type of ["click", "submit", "input", "change"]) {
  document.addEventListener(type, (e) => {
    const el = e.target.closest(`[data-${type}]`);
    if (!el) return;
    e.preventDefault();
    ACTIONS[el.dataset[type]](el);
  });
}

// A form the browser sends itself spins too. Safari stops drawing once a form is on its way, so the spinner shows first.
// It stops when another app opens, since the page then stays.
document.addEventListener("submit", (e) => {
  const { target: form, submitter: btn } = e;
  if (form.dataset.submit || btn.matches(".working")) return;
  e.preventDefault();
  working(btn, true);
  // A turned off button leaves its own answer out, so it is on while the form goes.
  requestAnimationFrame(() => requestAnimationFrame(() => { btn.disabled = false; form.requestSubmit(btn); btn.disabled = true; }));
  for (const [on, left] of [[document, "visibilitychange"], [window, "blur"]]) on.addEventListener(left, () => working(btn, false), { once: true });
});

// The pink rings leave once the user corrects the field; the message stays until the next try.
document.addEventListener("input", (e) => e.target.form?.classList.remove("failed"));

// Back to a page the browser kept as it was: renew it.
addEventListener("pageshow", (e) => { if (e.persisted) location.reload(); });

// Follows what the server pushes. A step only the user can take opens settings, keeping where to return. A page with old
// folders refreshes until the user starts using it. An AI connecting, or asking for the first time, refreshes settings.
let live = null;
let touched = false;
let ticked = false;
const page = { next: "/settings", ...document.body.dataset };
function follow() {
  live = new EventSource("/events?touch=" + navigator.maxTouchPoints + "&zone=" + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone));
  live.onmessage = (e) => {
    const r = JSON.parse(e.data);
    if (page.apps && (r.apps > Number(page.apps) || (page.unused === "true" && r.lastCall))) return go("/settings");
    if (!page.mark) return;
    if (r.reconnect) {
      if (location.pathname !== "/settings") go("/settings?next=" + encodeURIComponent(location.pathname + location.search));
      else if (page.apps) go(location.href);
    } else if (r.mark !== page.mark && !touched) refresh().catch(() => go(location.href));
    else if (r.ready && $("folders-wait")?.hidden === false) change(() => { $("folders-wait").hidden = true; }, true);
  };
}
if ($("share")) countShared();
if (page.mark || page.apps) follow();
