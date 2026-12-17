// Apple SRP-6a client. Password never leaves this browser.
// Group: RFC 5054 NG_2048, SHA-256, NoUserNameInX variant.

const N_HEX =
  "AC6BDB41324A9A9BF166DE5E1389582FAF72B6651987EE07FC319294" +
  "3DB56050A37329CBB4A099ED8193E0757767A13DD52312AB4B03310D" +
  "CD7F48A9DA04FD50E8083969EDB767B0CF6095179A163AB3661A05FB" +
  "D5FAAAE82918A9962F0B93B855F97993EC975EEAA80D740ADBF4FF74" +
  "7359D041D5C33EA71D281E446B14773BCA97B43A23FB801676BD207A" +
  "436C6481F1D2B9078717461A5B9D32E688F87748544523B524B0D57D" +
  "5EA77A2775D2ECFA032CFBDBF52FB3786160279004E57AE6AF874E73" +
  "03CE53299CCC041C7BC308D82A5698F3A8D0C38271AE35F8E9DBFBB" +
  "694B5C803D89F7AE435DE236D525F54759B65E372FCD68EF20FA7111" +
  "F9E4AFF73";
const g = 2n;
const N = BigInt("0x" + N_HEX);
const LEN = 256;
const COLON = new TextEncoder().encode(":");

async function sha256(data) {
  const buf = typeof data === "string" ? new TextEncoder().encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest("SHA-256", buf));
}

function bigToBytes(n, len) {
  let hex = n.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  while (hex.length < len * 2) hex = "00" + hex;
  return new Uint8Array(hex.match(/.{2}/g).map((b) => parseInt(b, 16)));
}

function bytesToBig(bytes) {
  if (!bytes.length) return 0n;
  return BigInt("0x" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(""));
}

function concat(...arrays) {
  const out = new Uint8Array(arrays.reduce((s, a) => s + a.length, 0));
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}

function toBase64(bytes) {
  return btoa(String.fromCharCode(...bytes));
}

function fromBase64(str) {
  return new Uint8Array([...atob(str)].map((c) => c.charCodeAt(0)));
}

function modPow(base, exp, mod) {
  let result = 1n;
  base = ((base % mod) + mod) % mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    exp >>= 1n;
    base = (base * base) % mod;
  }
  return result;
}

const N_BYTES = bigToBytes(N, LEN);
const g_BYTES = bigToBytes(g, LEN);
const k = sha256(concat(N_BYTES, g_BYTES)).then(bytesToBig);

async function generateClient() {
  const aBytes = crypto.getRandomValues(new Uint8Array(32));
  const a = bytesToBig(aBytes);
  const A = modPow(g, a, N);
  return { a, A, aBase64: toBase64(bigToBytes(A, LEN)) };
}

async function computeProof(accountName, password, { a, A }, serverResponse) {
  const { salt, b, iteration, protocol, c } = serverResponse;
  const saltBytes = fromBase64(salt);
  const B = bytesToBig(fromBase64(b));

  if (B % N === 0n) throw new Error("Invalid server value");

  const ABytes = bigToBytes(A, LEN);
  const BBytes = bigToBytes(B, LEN);

  const kVal = await k;
  const u = bytesToBig(await sha256(concat(ABytes, BBytes)));
  if (u === 0n) throw new Error("Invalid u");

  const pwHash = await sha256(password);
  const pwInput = protocol === "s2k_fo"
    ? new TextEncoder().encode([...pwHash].map((b) => b.toString(16).padStart(2, "0")).join(""))
    : pwHash;
  const key = await crypto.subtle.importKey("raw", pwInput, "PBKDF2", false, ["deriveBits"]);
  const P = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: saltBytes, iterations: iteration, hash: "SHA-256" },
      key,
      256
    )
  );
  const x = bytesToBig(await sha256(concat(saltBytes, await sha256(concat(COLON, P)))));

  const gx = modPow(g, x, N);
  const kgx = (kVal * gx) % N;
  const diff = ((B - kgx) % N + N) % N;
  const S = modPow(diff, a + u * x, N);
  const K = await sha256(bigToBytes(S, LEN));

  const hN = await sha256(N_BYTES);
  const hg = await sha256(g_BYTES);
  const hNxg = hN.map((v, i) => v ^ hg[i]);
  const hU = await sha256(accountName.toLowerCase());

  const m1 = await sha256(concat(hNxg, hU, saltBytes, ABytes, BBytes, K));
  const m2 = await sha256(concat(ABytes, m1, K));

  return { m1: toBase64(m1), m2: toBase64(m2), c };
}

// Derives the key that locks this account's data, from the password and Apple's per-account salt, separate from Apple's
// proof. The password stays in this browser; a new password makes a new key.
async function vaultKey(password, salt) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: concat(new TextEncoder().encode("peaam-vault:"), fromBase64(salt)), iterations: 600000, hash: "SHA-256" }, key, 256);
  return toBase64(new Uint8Array(bits));
}

window.AppleSRP = { generateClient, computeProof, vaultKey };
