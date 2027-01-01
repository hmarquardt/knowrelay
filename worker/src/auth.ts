/**
 * Google OpenID Connect (Authorization Code + PKCE + state + nonce + RS256 JWKS verification)
 * and HMAC-SHA256 signed HttpOnly session cookies for KnowRelay.
 *
 * Scopes requested: strictly `openid email profile` (never Gmail, Drive, Calendar, etc.).
 */

export const USER_SESSION_COOKIE_NAME = "knowrelay_session";
export const USER_SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

export interface GoogleIdClaims {
  sub: string;
  email: string;
  email_verified?: boolean;
  name: string;
  picture: string | null;
}

interface JwkKey {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

let cachedJwks: { keys: JwkKey[]; expiresAtMs: number } | null = null;

export function __clearJwksCacheForTests(): void {
  cachedJwks = null;
}

export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

export function fromBase64Url(str: string): Uint8Array<ArrayBuffer> | null {
  try {
    const padLen = (4 - (str.length % 4)) % 4;
    const b64 = str.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat(padLen);
    const bin = atob(b64);
    const buf = new ArrayBuffer(bin.length);
    const out = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function randomUrlToken(numBytes = 32): string {
  const buf = new Uint8Array(numBytes);
  crypto.getRandomValues(buf);
  return toBase64Url(buf);
}

export async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return toBase64Url(new Uint8Array(digest));
}

export function sanitizeReturnTo(raw: string | null | undefined): string {
  if (!raw) return "/";
  const s = raw.trim();
  if (!s.startsWith("/") || s.startsWith("//") || s.includes("\\")) return "/";
  return s.slice(0, 240);
}

export function buildGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}): string {
  const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  u.searchParams.set("client_id", params.clientId);
  u.searchParams.set("redirect_uri", params.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", "openid email profile");
  u.searchParams.set("state", params.state);
  u.searchParams.set("nonce", params.nonce);
  u.searchParams.set("code_challenge", params.codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("prompt", "select_account");
  return u.toString();
}

async function fetchGoogleJwks(fetchImpl: typeof fetch, force = false): Promise<JwkKey[]> {
  const nowMs = Date.now();
  if (!force && cachedJwks && cachedJwks.expiresAtMs > nowMs) {
    return cachedJwks.keys;
  }
  const res = await fetchImpl(GOOGLE_JWKS_URL, { method: "GET" });
  if (!res.ok) {
    throw new Error(`Failed to fetch Google JWKS (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as { keys?: JwkKey[] };
  const keys = Array.isArray(data.keys) ? data.keys : [];
  cachedJwks = { keys, expiresAtMs: nowMs + 3600 * 1000 };
  return keys;
}

export async function verifyGoogleIdToken(
  idToken: string,
  options: {
    expectedAud: string;
    expectedNonce: string;
    fetchImpl?: typeof fetch;
    nowSec?: number;
  },
): Promise<GoogleIdClaims> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("Malformed Google ID token.");
  const [headerB64, payloadB64, sigB64] = parts;
  const headerBytes = fromBase64Url(headerB64);
  const payloadBytes = fromBase64Url(payloadB64);
  const sigBytes = fromBase64Url(sigB64);
  if (!headerBytes || !payloadBytes || !sigBytes) throw new Error("Invalid base64url in ID token.");

  const header = JSON.parse(new TextDecoder().decode(headerBytes)) as { alg?: string; kid?: string };
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported ID token algorithm or missing kid.");
  }

  const fetcher = options.fetchImpl ?? fetch;
  let keys = await fetchGoogleJwks(fetcher, false);
  let jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
  if (!jwk) {
    keys = await fetchGoogleJwks(fetcher, true);
    jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
  }
  if (!jwk || !jwk.n || !jwk.e) {
    throw new Error("Matching Google signing key not found.");
  }

  const cryptoKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signedData = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sigOk = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, sigBytes, signedData);
  if (!sigOk) {
    throw new Error("Google ID token signature verification failed.");
  }

  const claims = JSON.parse(new TextDecoder().decode(payloadBytes)) as Record<string, unknown>;
  const iss = String(claims.iss || "");
  if (!GOOGLE_ISSUERS.has(iss)) {
    throw new Error(`Invalid token issuer: ${iss}`);
  }
  const aud = claims.aud;
  const audOk =
    aud === options.expectedAud || (Array.isArray(aud) && aud.includes(options.expectedAud));
  if (!audOk) {
    throw new Error("Google ID token audience mismatch.");
  }
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = Number(claims.exp || 0);
  const iat = Number(claims.iat || 0);
  if (!Number.isFinite(exp) || exp < nowSec - 30) {
    throw new Error("Google ID token is expired.");
  }
  if (!Number.isFinite(iat) || iat > nowSec + 120) {
    throw new Error("Google ID token iat is in the future.");
  }
  const nonce = typeof claims.nonce === "string" ? claims.nonce : "";
  if (!nonce || !timingSafeEqual(nonce, options.expectedNonce)) {
    throw new Error("Google ID token nonce mismatch.");
  }
  const sub = typeof claims.sub === "string" ? claims.sub.trim() : "";
  const email = typeof claims.email === "string" ? claims.email.trim() : "";
  if (!sub || !email) {
    throw new Error("Google ID token missing sub or email claim.");
  }
  return {
    sub,
    email,
    email_verified: claims.email_verified === true,
    name: typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : email,
    picture: typeof claims.picture === "string" ? claims.picture : null,
  };
}

// ---------- HMAC-SHA256 User Session Cookie ----------

async function deriveKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(`${secret}:knowrelay-user-session-v2`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function mintUserSessionCookieValue(
  secret: string,
  sub: string,
  nowMs = Date.now(),
): Promise<{ value: string; expiresAtIso: string }> {
  const exp = nowMs + USER_SESSION_TTL_MS;
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify({ v: 2, sub, exp })));
  const key = await deriveKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  return {
    value: `${payloadB64}.${toBase64Url(new Uint8Array(sig))}`,
    expiresAtIso: new Date(exp).toISOString(),
  };
}

export function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("Cookie") || "";
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

export async function verifyUserSessionCookie(
  request: Request,
  secret: string,
  nowMs = Date.now(),
): Promise<{ valid: boolean; sub: string | null; expiresAtIso: string | null }> {
  const cookieVal = readCookie(request, USER_SESSION_COOKIE_NAME);
  if (!cookieVal) return { valid: false, sub: null, expiresAtIso: null };
  const dot = cookieVal.indexOf(".");
  if (dot <= 0 || dot >= cookieVal.length - 1) return { valid: false, sub: null, expiresAtIso: null };
  const payloadB64 = cookieVal.slice(0, dot);
  const sigBytes = fromBase64Url(cookieVal.slice(dot + 1));
  if (!sigBytes) return { valid: false, sub: null, expiresAtIso: null };
  const key = await deriveKey(secret);
  const ok = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(payloadB64));
  if (!ok) return { valid: false, sub: null, expiresAtIso: null };
  const payloadBytes = fromBase64Url(payloadB64);
  if (!payloadBytes) return { valid: false, sub: null, expiresAtIso: null };
  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      v?: number;
      sub?: string;
      exp?: number;
    };
    if (parsed.v !== 2 || !parsed.sub || typeof parsed.exp !== "number" || nowMs >= parsed.exp) {
      return { valid: false, sub: null, expiresAtIso: null };
    }
    return { valid: true, sub: parsed.sub, expiresAtIso: new Date(parsed.exp).toISOString() };
  } catch {
    return { valid: false, sub: null, expiresAtIso: null };
  }
}

export function buildUserCookieHeader(value: string, url: URL, clear = false): string {
  const attrs = [
    `${USER_SESSION_COOKIE_NAME}=${clear ? "" : value}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
  ];
  if (url.protocol === "https:") attrs.push("Secure");
  attrs.push(clear ? "Max-Age=0" : `Max-Age=${Math.floor(USER_SESSION_TTL_MS / 1000)}`);
  return attrs.join("; ");
}
