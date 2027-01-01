/**
 * KnowRelay Cloudflare Worker API & Static Asset Wrapper (Production).
 *
 * Security invariants:
 * - Enforces HTTP -> HTTPS canonical 301 redirect.
 * - Strict security headers attached to every dynamic AND static asset response.
 * - Permissions-Policy camera/mic and Gemini Live connect-src scoped ONLY to /learn/* routes.
 * - /create/* keeps camera/mic locked and adds blob: to media-src for local file inspection.
 * - Published knowledge packages & WebM/MP4 media stream from private R2 (`knowrelay-media`).
 * - Zero long-lived Gemini credentials exposed to the browser; owner access uses either
 *   an HMAC-SHA256 signed HttpOnly SameSite=Strict browser-session cookie (/api/auth/session)
 *   or Authorization: Bearer token, plus same-origin Origin & X-KnowRelay-CSRF: 1 on mutations.
 * - Durable ingestion spend ceiling tracked in R2 `ledgers/ingest-ledger.json` (fail-closed).
 */

import {
  buildExtractionPrompt,
  buildExtraTranslationPrompt,
  compileDraftToPackageAndView,
  computeActualExtractionCostUsd,
  estimateVideoExtractionCost,
  EXTRA_TRANSLATION_RESPONSE_SCHEMA,
  isAllowedExtractionModel,
  parseExtraTranslationPayload,
  slugifyPackageId,
  type ExtraTranslationBundle,
  type ExtractionModelId,
  type IngestMediaMetadata,
  type MediaResolution,
  type WireDraftPackage,
} from "./extraction.ts";
import { EXTRACTION_SPEC } from "./generated/extractionSpec.ts";

export interface R2ObjectLike {
  key: string;
  size: number;
  httpEtag?: string;
  httpMetadata?: { contentType?: string };
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream | null;
  text(): Promise<string>;
}

export interface R2BucketLike {
  head(key: string): Promise<R2ObjectLike | null>;
  get(
    key: string,
    options?: { range?: { offset?: number; length?: number; suffix?: number } },
  ): Promise<R2ObjectBodyLike | null>;
  put(
    key: string,
    value: ReadableStream | ArrayBuffer | ArrayBufferView | string | Blob | null,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  MEDIA_BUCKET?: R2BucketLike;
  PREVIEW_MODE?: string;
  APP_COMMIT_SHA?: string;
  INFERENCE_ENABLED?: string;
  GEMINI_API_KEY?: string;
  KNOWRELAY_OWNER_TOKEN?: string;
  KNOWRELAY_LIVE_MAX_SPEND_USD?: string;
  KNOWRELAY_INGEST_MAX_SPEND_USD?: string;
  KNOWLEDGE_PACKAGES_JSON?: string;
  MEDIA_MANIFESTS_JSON?: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,80}$/;
const JOB_ID_RE = /^job_[a-f0-9]{16}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const OWNER_COOKIE_NAME = "knowrelay_owner_session";
const OWNER_SESSION_TTL_MS = 8 * 3600 * 1000;
const MAX_UPLOAD_BYTES = 52_428_800; // 50 MiB
const MAX_VIDEO_DURATION_S = 300; // 5 min
const INGEST_LEDGER_KEY = "ledgers/ingest-ledger.json";
const PACKAGES_INDEX_KEY = "packages/index.json";

const PROTECTED_CORE_PACKAGES = new Set([
  "pottery-p1-seq",
  "enxertia-p1-full-segmented-v2",
  "origami-p1-multivideo",
  "origami-p3-part1-full",
]);

const LIVE_MODEL_ALLOWLIST = new Set(["gemini-live-1", "gemini-live-duplex-1"]);
const LIVE_USD_PER_MIN: Record<string, number> = {
  "gemini-live-1": 0.045,
  "gemini-live-duplex-1": 0.12,
};
const MAX_SESSION_DURATION_S = 300;
const MAX_SESSIONS_PER_HOUR = 6;
const MAX_CONCURRENT_SESSIONS = 1;
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_UPLOAD_BASE = "https://generativelanguage.googleapis.com/upload/v1beta";

const DEFAULT_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self' https://upload.wikimedia.org",
  "font-src 'self'",
  "connect-src 'self' https://analytics.aismallbizguru.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const CREATE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self' https://upload.wikimedia.org blob:",
  "font-src 'self'",
  "connect-src 'self' https://analytics.aismallbizguru.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const LEARN_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "media-src 'self' https://upload.wikimedia.org blob:",
  "font-src 'self'",
  "connect-src 'self' https://analytics.aismallbizguru.com https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

interface ActiveLiveSession {
  sessionId: string;
  interactionId: string;
  model: string;
  createdAtMs: number;
  maxDurationMs: number;
  reservedCostUsd: number;
}

interface IngestLedgerEntry {
  run_id: string;
  timestamp_utc: string;
  model_id: string;
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  cost_usd: number;
  note: string;
}

interface IngestLedger {
  cumulative_spend_usd: number;
  request_count: number;
  entries: IngestLedgerEntry[];
}

interface CreateJobRecord {
  job_id: string;
  package_id: string;
  media_id: string;
  status:
    | "created"
    | "media_uploaded"
    | "gemini_processing"
    | "gemini_active"
    | "extracting"
    | "ready_for_review"
    | "published"
    | "failed";
  created_at: string;
  updated_at: string;
  title: string;
  description: string;
  creator: string;
  attribution_text: string;
  source_url: string;
  license_id: string;
  license_url: string;
  provenance_notes: string;
  third_party_rights_notes: string;
  domain_context: string;
  source_language: string;
  target_languages: string[];
  model_id: ExtractionModelId;
  media_resolution: MediaResolution;
  fps: number;
  duration_seconds: number;
  width: number | null;
  height: number | null;
  audio_present: boolean;
  mime_type: "video/webm" | "video/mp4";
  file_ext: "webm" | "mp4";
  file_size_bytes: number;
  sha256: string;
  estimated_cost_usd: number;
  actual_cost_usd?: number;
  tokens?: { input_tokens: number; output_tokens: number; thinking_tokens: number };
  gemini_file_name?: string | null;
  gemini_file_uri?: string | null;
  gemini_file_state?: string | null;
  error_message?: string | null;
}

const activeSessions = new Map<string, ActiveLiveSession>();
const sessionTimestampsMs: number[] = [];
let isolateSpendUsd = 0;

export function __resetLiveBrokerStateForTests(): void {
  activeSessions.clear();
  sessionTimestampsMs.length = 0;
  isolateSpendUsd = 0;
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i += 1) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

function fromBase64Url(str: string): Uint8Array<ArrayBuffer> | null {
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

async function deriveSessionKey(ownerToken: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    "raw",
    enc.encode(`${ownerToken}:knowrelay-session-v1`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function mintOwnerSessionCookieValue(ownerToken: string, nowMs = Date.now()): Promise<{
  value: string;
  expiresAtIso: string;
}> {
  const exp = nowMs + OWNER_SESSION_TTL_MS;
  const payloadBytes = new TextEncoder().encode(JSON.stringify({ v: 1, exp }));
  const payloadB64 = toBase64Url(payloadBytes);
  const key = await deriveSessionKey(ownerToken);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64));
  return {
    value: `${payloadB64}.${toBase64Url(new Uint8Array(sig))}`,
    expiresAtIso: new Date(exp).toISOString(),
  };
}

function readCookie(request: Request, name: string): string | null {
  const raw = request.headers.get("Cookie") || "";
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return part.slice(idx + 1).trim();
  }
  return null;
}

async function verifyOwnerSessionCookie(
  request: Request,
  ownerToken: string,
): Promise<{ valid: boolean; expiresAtIso: string | null }> {
  const cookieVal = readCookie(request, OWNER_COOKIE_NAME);
  if (!cookieVal) return { valid: false, expiresAtIso: null };
  const dot = cookieVal.indexOf(".");
  if (dot <= 0 || dot >= cookieVal.length - 1) return { valid: false, expiresAtIso: null };
  const payloadB64 = cookieVal.slice(0, dot);
  const sigB64 = cookieVal.slice(dot + 1);
  const sigBytes = fromBase64Url(sigB64);
  if (!sigBytes) return { valid: false, expiresAtIso: null };
  const key = await deriveSessionKey(ownerToken);
  const ok = await crypto.subtle.verify(
    "HMAC",
    key,
    sigBytes,
    new TextEncoder().encode(payloadB64),
  );
  if (!ok) return { valid: false, expiresAtIso: null };
  const payloadBytes = fromBase64Url(payloadB64);
  if (!payloadBytes) return { valid: false, expiresAtIso: null };
  try {
    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as { v?: number; exp?: number };
    if (parsed.v !== 1 || typeof parsed.exp !== "number" || Date.now() >= parsed.exp) {
      return { valid: false, expiresAtIso: null };
    }
    return { valid: true, expiresAtIso: new Date(parsed.exp).toISOString() };
  } catch {
    return { valid: false, expiresAtIso: null };
  }
}

function buildOwnerCookieHeader(value: string, url: URL, clear = false): string {
  const isSecure = url.protocol === "https:";
  const attrs = [
    `${OWNER_COOKIE_NAME}=${clear ? "" : value}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/api",
  ];
  if (isSecure) attrs.push("Secure");
  if (clear) attrs.push("Max-Age=0");
  return attrs.join("; ");
}

function isLearnRoute(pathname: string): boolean {
  return pathname === "/learn" || pathname.startsWith("/learn/");
}

function isCreateRoute(pathname: string): boolean {
  return pathname === "/create" || pathname.startsWith("/create/");
}

export function applySecurityHeaders(
  response: Response,
  options: {
    previewMode: boolean;
    noStore?: boolean;
    noIndex?: boolean;
    learnRoute?: boolean;
    createRoute?: boolean;
  },
): Response {
  const headers = new Headers(response.headers);
  headers.set(
    "Content-Security-Policy",
    options.learnRoute ? LEARN_CSP : options.createRoute ? CREATE_CSP : DEFAULT_CSP,
  );
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set(
    "Permissions-Policy",
    options.learnRoute
      ? "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()"
      : "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  headers.set("Strict-Transport-Security", "max-age=31536000");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (options.noStore) {
    headers.set("Cache-Control", "no-store");
  } else if ((headers.get("Content-Type") || "").includes("text/html")) {
    headers.set("Cache-Control", "public, max-age=0, must-revalidate, no-transform");
  }
  if (options.previewMode || options.noIndex) {
    headers.set("X-Robots-Tag", "noindex, nofollow");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonResponse(
  body: unknown,
  status: number,
  options: { previewMode: boolean; noIndex?: boolean; extraHeaders?: Record<string, string> },
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (options.extraHeaders) {
    for (const [k, v] of Object.entries(options.extraHeaders)) headers.set(k, v);
  }
  const res = new Response(JSON.stringify(body, null, 2) + "\n", { status, headers });
  return applySecurityHeaders(res, {
    previewMode: options.previewMode,
    noStore: true,
    noIndex: options.noIndex,
  });
}

function parseJsonMap<T>(raw: string | undefined): Record<string, T> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function pruneExpiredSessions(nowMs: number): void {
  for (const [id, sess] of activeSessions.entries()) {
    if (nowMs - sess.createdAtMs > sess.maxDurationMs) {
      activeSessions.delete(id);
    }
  }
  const cutoff = nowMs - 3600 * 1000;
  while (sessionTimestampsMs.length > 0 && sessionTimestampsMs[0] < cutoff) {
    sessionTimestampsMs.shift();
  }
}

async function verifyOwnerRequest(
  request: Request,
  env: Env,
  origin: string,
  previewMode: boolean,
  options: { allowGetWithoutCsrf?: boolean } = {},
): Promise<Response | null> {
  if (!env.KNOWRELAY_OWNER_TOKEN || env.KNOWRELAY_OWNER_TOKEN.length < 16) {
    return jsonResponse(
      {
        error: "live_auth_not_configured",
        message: "Owner access code is not configured on the server.",
      },
      503,
      { previewMode, noIndex: true },
    );
  }
  const isReadGet = (request.method === "GET" || request.method === "HEAD") && options.allowGetWithoutCsrf;
  if (!isReadGet) {
    const reqOrigin = request.headers.get("Origin");
    if (!reqOrigin || reqOrigin !== origin) {
      return jsonResponse({ error: "cross_origin_rejected" }, 403, { previewMode, noIndex: true });
    }
    if (request.headers.get("X-KnowRelay-CSRF") !== "1") {
      return jsonResponse({ error: "csrf_header_required" }, 403, { previewMode, noIndex: true });
    }
  }
  const authHeader = request.headers.get("Authorization") || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (bearer && timingSafeEqual(bearer, env.KNOWRELAY_OWNER_TOKEN)) {
    return null;
  }
  const cookieRes = await verifyOwnerSessionCookie(request, env.KNOWRELAY_OWNER_TOKEN);
  if (cookieRes.valid) {
    return null;
  }
  return jsonResponse(
    {
      error: "unauthorized",
      message: "Enter your KnowRelay access code to unlock this feature.",
    },
    401,
    { previewMode, noIndex: true },
  );
}

async function streamR2KeyWithRange(
  request: Request,
  bucket: R2BucketLike,
  key: string,
  fallbackMime: string,
  cacheControl: string,
  previewMode: boolean,
  noIndex = false,
): Promise<Response | null> {
  const meta = await bucket.head(key);
  if (!meta) return null;
  const total = meta.size;
  const contentType = meta.httpMetadata?.contentType || fallbackMime;
  const baseHeaders = new Headers({
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheControl,
  });
  if (meta.httpEtag) baseHeaders.set("ETag", meta.httpEtag);

  const rangeHeader = request.headers.get("Range");
  if (!rangeHeader) {
    baseHeaders.set("Content-Length", String(total));
    if (request.method === "HEAD") {
      return applySecurityHeaders(new Response(null, { status: 200, headers: baseHeaders }), {
        previewMode,
        noIndex,
      });
    }
    const obj = await bucket.get(key);
    if (!obj) return null;
    return applySecurityHeaders(new Response(obj.body, { status: 200, headers: baseHeaders }), {
      previewMode,
      noIndex,
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match || (match[1] === "" && match[2] === "")) {
    baseHeaders.set("Content-Range", `bytes */${total}`);
    return applySecurityHeaders(new Response(null, { status: 416, headers: baseHeaders }), {
      previewMode,
      noIndex,
    });
  }
  let start: number;
  let end: number;
  if (match[1] === "") {
    const suffix = Number.parseInt(match[2], 10);
    if (!Number.isFinite(suffix) || suffix <= 0) {
      baseHeaders.set("Content-Range", `bytes */${total}`);
      return applySecurityHeaders(new Response(null, { status: 416, headers: baseHeaders }), {
        previewMode,
        noIndex,
      });
    }
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number.parseInt(match[1], 10);
    end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
    baseHeaders.set("Content-Range", `bytes */${total}`);
    return applySecurityHeaders(new Response(null, { status: 416, headers: baseHeaders }), {
      previewMode,
      noIndex,
    });
  }
  const length = end - start + 1;
  baseHeaders.set("Content-Range", `bytes ${start}-${end}/${total}`);
  baseHeaders.set("Content-Length", String(length));
  if (request.method === "HEAD") {
    return applySecurityHeaders(new Response(null, { status: 206, headers: baseHeaders }), {
      previewMode,
      noIndex,
    });
  }
  const sliced = await bucket.get(key, { range: { offset: start, length } });
  if (!sliced) return null;
  return applySecurityHeaders(new Response(sliced.body, { status: 206, headers: baseHeaders }), {
    previewMode,
    noIndex,
  });
}

async function handleR2Media(
  request: Request,
  env: Env,
  mediaId: string,
  previewMode: boolean,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
  }
  if (!SLUG_RE.test(mediaId)) {
    return jsonResponse({ error: "invalid_media_id" }, 400, { previewMode, noIndex: true });
  }
  if (!env.MEDIA_BUCKET) {
    return jsonResponse({ error: "media_bucket_unavailable" }, 503, {
      previewMode,
      noIndex: true,
    });
  }
  const webmRes = await streamR2KeyWithRange(
    request,
    env.MEDIA_BUCKET,
    `media/${mediaId}.webm`,
    "video/webm",
    "public, max-age=86400",
    previewMode,
  );
  if (webmRes) return webmRes;
  const mp4Res = await streamR2KeyWithRange(
    request,
    env.MEDIA_BUCKET,
    `media/${mediaId}.mp4`,
    "video/mp4",
    "public, max-age=86400",
    previewMode,
  );
  if (mp4Res) return mp4Res;
  return jsonResponse({ error: "media_not_found", media_id: mediaId }, 404, {
    previewMode,
    noIndex: true,
  });
}

async function readIngestLedger(bucket: R2BucketLike): Promise<IngestLedger> {
  const obj = await bucket.get(INGEST_LEDGER_KEY);
  if (!obj) {
    return { cumulative_spend_usd: 0, request_count: 0, entries: [] };
  }
  try {
    const parsed = JSON.parse(await obj.text()) as Partial<IngestLedger>;
    const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
    const spend = Number(
      entries.reduce((acc, e) => acc + Number(e.cost_usd || 0), 0).toFixed(6),
    );
    return { cumulative_spend_usd: spend, request_count: entries.length, entries };
  } catch {
    return { cumulative_spend_usd: 0, request_count: 0, entries: [] };
  }
}

async function appendIngestLedger(
  bucket: R2BucketLike,
  entry: IngestLedgerEntry,
): Promise<IngestLedger> {
  const current = await readIngestLedger(bucket);
  const entries = [...current.entries, entry];
  const spend = Number(entries.reduce((acc, e) => acc + Number(e.cost_usd || 0), 0).toFixed(6));
  const next: IngestLedger = {
    cumulative_spend_usd: spend,
    request_count: entries.length,
    entries,
  };
  await bucket.put(INGEST_LEDGER_KEY, JSON.stringify(next, null, 2) + "\n", {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
  return next;
}

function getIngestCeilingUsd(env: Env): number {
  const raw = Number(env.KNOWRELAY_INGEST_MAX_SPEND_USD || "0");
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

async function readJob(bucket: R2BucketLike, jobId: string): Promise<CreateJobRecord | null> {
  const obj = await bucket.get(`drafts/${jobId}/job.json`);
  if (!obj) return null;
  try {
    return JSON.parse(await obj.text()) as CreateJobRecord;
  } catch {
    return null;
  }
}

async function writeJob(bucket: R2BucketLike, job: CreateJobRecord): Promise<void> {
  job.updated_at = new Date().toISOString();
  await bucket.put(`drafts/${job.job_id}/job.json`, JSON.stringify(job, null, 2) + "\n", {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
  });
}

function sanitizeHttpUrl(raw: string, fallback: string): string {
  const s = raw.trim();
  if (!s) return fallback;
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    // Reject non-http(s) URLs cleanly.
  }
  return fallback;
}

function parseTargetLanguages(raw: unknown): string[] {
  const ALLOWED = new Set(["en", "pt-BR", "es", "fr", "de", "ja", "it"]);
  if (!Array.isArray(raw)) return ["en"];
  const unique = [...new Set(raw.map((x) => String(x || "").trim()).filter((x) => ALLOWED.has(x)))];
  return unique.length > 0 ? unique.slice(0, 4) : ["en"];
}

function extractJsonText(candidateData: Record<string, unknown>): {
  text: string;
  finishReason: string | null;
} {
  const candidates = (candidateData.candidates || []) as Array<{
    content?: { parts?: Array<{ text?: string }> };
    finishReason?: string;
  }>;
  const first = candidates[0];
  const parts = first?.content?.parts || [];
  const text = parts
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
  return { text, finishReason: first?.finishReason || null };
}

function extractUsageTokens(data: Record<string, unknown>): {
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number;
} {
  const u = (data.usageMetadata || {}) as Record<string, unknown>;
  return {
    inputTokens: Number(u.promptTokenCount || 0) || 0,
    outputTokens: Number(u.candidatesTokenCount || 0) || 0,
    thinkingTokens: Number(u.thoughtsTokenCount || 0) || 0,
  };
}

export async function handleFetch(
  request: Request,
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.protocol === "http:" && url.hostname === "knowrelay.elasticbanana.com") {
    url.protocol = "https:";
    return Response.redirect(url.toString(), 301);
  }

  const previewMode = env.PREVIEW_MODE === "true";
  const commitSha = env.APP_COMMIT_SHA || "unknown";
  const path = url.pathname;
  const learn = isLearnRoute(path);
  const create = isCreateRoute(path);

  if (path === "/api/health") {
    return jsonResponse(
      {
        ok: true,
        service: "knowrelay",
        commit_sha: commitSha,
        preview_mode: previewMode,
        media_bucket_bound: Boolean(env.MEDIA_BUCKET),
        inference_enabled: env.INFERENCE_ENABLED === "true",
        live_broker_configured: Boolean(
          env.INFERENCE_ENABLED === "true" && env.KNOWRELAY_OWNER_TOKEN && env.GEMINI_API_KEY,
        ),
        ingest_configured: Boolean(
          env.INFERENCE_ENABLED === "true" &&
            env.KNOWRELAY_OWNER_TOKEN &&
            env.GEMINI_API_KEY &&
            env.MEDIA_BUCKET &&
            getIngestCeilingUsd(env) > 0,
        ),
      },
      200,
      { previewMode, noIndex: true },
    );
  }

  if (path === "/version.json" || path === "/api/version") {
    return jsonResponse(
      {
        service: "knowrelay",
        commit: commitSha,
        revision: commitSha,
        commit_sha: commitSha,
        preview_mode: previewMode,
      },
      200,
      { previewMode, noIndex: true },
    );
  }

  // ---------- Owner session cookie auth (HttpOnly, SameSite=Strict, Path=/api) ----------
  if (path === "/api/auth/session") {
    const configured = Boolean(env.KNOWRELAY_OWNER_TOKEN && env.KNOWRELAY_OWNER_TOKEN.length >= 16);
    if (request.method === "GET") {
      if (!configured) {
        return jsonResponse(
          { authenticated: false, configured: false, expires_at: null },
          200,
          { previewMode, noIndex: true },
        );
      }
      const cookieRes = await verifyOwnerSessionCookie(request, env.KNOWRELAY_OWNER_TOKEN!);
      return jsonResponse(
        {
          authenticated: cookieRes.valid,
          configured: true,
          expires_at: cookieRes.expiresAtIso,
        },
        200,
        { previewMode, noIndex: true },
      );
    }
    if (request.method === "POST") {
      if (!configured) {
        return jsonResponse(
          { error: "access_code_not_configured", message: "Server access code is not configured." },
          503,
          { previewMode, noIndex: true },
        );
      }
      const reqOrigin = request.headers.get("Origin");
      if (!reqOrigin || reqOrigin !== url.origin) {
        return jsonResponse({ error: "cross_origin_rejected" }, 403, { previewMode, noIndex: true });
      }
      if (request.headers.get("X-KnowRelay-CSRF") !== "1") {
        return jsonResponse({ error: "csrf_header_required" }, 403, { previewMode, noIndex: true });
      }
      let payload: Record<string, unknown>;
      try {
        payload = (await request.json()) as Record<string, unknown>;
      } catch {
        return jsonResponse({ error: "invalid_json" }, 400, { previewMode, noIndex: true });
      }
      const code =
        typeof payload.access_code === "string"
          ? payload.access_code.trim()
          : typeof payload.owner_token === "string"
            ? payload.owner_token.trim()
            : "";
      if (!code || !timingSafeEqual(code, env.KNOWRELAY_OWNER_TOKEN!)) {
        return jsonResponse(
          { error: "invalid_access_code", message: "Incorrect KnowRelay access code." },
          401,
          { previewMode, noIndex: true },
        );
      }
      const minted = await mintOwnerSessionCookieValue(env.KNOWRELAY_OWNER_TOKEN!);
      return jsonResponse(
        { authenticated: true, configured: true, expires_at: minted.expiresAtIso },
        200,
        {
          previewMode,
          noIndex: true,
          extraHeaders: { "Set-Cookie": buildOwnerCookieHeader(minted.value, url, false) },
        },
      );
    }
    if (request.method === "DELETE") {
      const reqOrigin = request.headers.get("Origin");
      if (!reqOrigin || reqOrigin !== url.origin) {
        return jsonResponse({ error: "cross_origin_rejected" }, 403, { previewMode, noIndex: true });
      }
      if (request.headers.get("X-KnowRelay-CSRF") !== "1") {
        return jsonResponse({ error: "csrf_header_required" }, 403, { previewMode, noIndex: true });
      }
      return jsonResponse(
        { authenticated: false, configured, expires_at: null },
        200,
        {
          previewMode,
          noIndex: true,
          extraHeaders: { "Set-Cookie": buildOwnerCookieHeader("", url, true) },
        },
      );
    }
    return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
  }

  // Same-origin R2 video streaming (.webm and .mp4) with HTTP 206 byte-range seeking.
  if (path.startsWith("/media/")) {
    const mediaId = decodeURIComponent(path.slice("/media/".length))
      .replace(/\/$/, "")
      .replace(/\.(webm|mp4)$/, "");
    return handleR2Media(request, env, mediaId, previewMode);
  }

  // Legacy fail-closed inference stub preserved.
  if (path.startsWith("/api/inference")) {
    return jsonResponse(
      {
        error: "inference_unavailable",
        message: "Use authenticated /api/live/sessions or /api/create/* endpoints.",
      },
      503,
      { previewMode, noIndex: true },
    );
  }

  // ---------- Create Knowledge Package API (Owner-authorized, durable R2 budget) ----------
  if (path === "/api/create/estimate") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    const authErr = await verifyOwnerRequest(request, env, url.origin, previewMode);
    if (authErr) return authErr;
    let payload: Record<string, unknown>;
    try {
      payload = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400, { previewMode, noIndex: true });
    }
    const durationS = Number(payload.duration_seconds || 0);
    const modelRaw = typeof payload.model_id === "string" ? payload.model_id : "gemini-3.8-flash";
    const modelId: ExtractionModelId = isAllowedExtractionModel(modelRaw)
      ? modelRaw
      : "gemini-3.8-flash";
    const mediaResolution: MediaResolution = payload.media_resolution === "low" ? "low" : "high";
    const fps = Number(payload.fps || 1.0);
    const includeAudio = payload.audio_present !== false;
    const targetLangs = parseTargetLanguages(payload.target_languages);
    const sourceLang = typeof payload.source_language === "string" ? payload.source_language : "auto";
    if (!Number.isFinite(durationS) || durationS <= 0 || durationS > MAX_VIDEO_DURATION_S) {
      return jsonResponse(
        { error: "invalid_duration", message: `Duration must be between 1 and ${MAX_VIDEO_DURATION_S} seconds.` },
        400,
        { previewMode, noIndex: true },
      );
    }
    const safeFps = Number.isFinite(fps) && fps >= 0.2 && fps <= 2.0 ? fps : 1.0;
    const extraLangs = targetLangs.filter((l) => l !== sourceLang && l !== targetLangs[0]).length;
    const estimate = estimateVideoExtractionCost({
      durationSeconds: durationS,
      modelId,
      mediaResolution,
      fps: safeFps,
      includeAudio,
      extraTargetLanguagesCount: extraLangs,
    });
    const ceilingUsd = getIngestCeilingUsd(env);
    const ledger = env.MEDIA_BUCKET
      ? await readIngestLedger(env.MEDIA_BUCKET)
      : { cumulative_spend_usd: 0, request_count: 0, entries: [] };
    const remainingUsd = Number(Math.max(0, ceilingUsd - ledger.cumulative_spend_usd).toFixed(6));
    return jsonResponse(
      {
        estimate,
        budget: {
          ceiling_usd: ceilingUsd,
          cumulative_spend_usd: ledger.cumulative_spend_usd,
          remaining_usd: remainingUsd,
          request_count: ledger.request_count,
          sufficient: ceilingUsd > 0 && estimate.total_estimated_cost_usd <= remainingUsd,
        },
      },
      200,
      { previewMode, noIndex: true },
    );
  }

  if (path === "/api/create/jobs") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    const authErr = await verifyOwnerRequest(request, env, url.origin, previewMode);
    if (authErr) return authErr;
    if (env.INFERENCE_ENABLED !== "true" || !env.GEMINI_API_KEY || !env.MEDIA_BUCKET) {
      return jsonResponse(
        { error: "ingest_not_configured", message: "Video ingestion service is unavailable." },
        503,
        { previewMode, noIndex: true },
      );
    }
    let payload: Record<string, unknown>;
    try {
      payload = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400, { previewMode, noIndex: true });
    }
    const title = typeof payload.title === "string" ? payload.title.trim() : "";
    const creator = typeof payload.creator === "string" ? payload.creator.trim() : "";
    const description =
      typeof payload.description === "string" && payload.description.trim()
        ? payload.description.trim()
        : title;
    const licenseId =
      typeof payload.license_id === "string" && payload.license_id.trim()
        ? payload.license_id.trim()
        : "CC-BY-SA-4.0";
    const licenseUrl = sanitizeHttpUrl(
      typeof payload.license_url === "string" ? payload.license_url : "",
      "https://creativecommons.org/licenses/by-sa/4.0/",
    );
    const sourceUrl = sanitizeHttpUrl(
      typeof payload.source_url === "string" ? payload.source_url : "",
      `${url.origin}/library/`,
    );
    const provenanceNotes =
      typeof payload.provenance_notes === "string" && payload.provenance_notes.trim()
        ? payload.provenance_notes.trim()
        : "Uploaded through the owner-authorized KnowRelay ingestion workflow.";
    const thirdPartyNotes =
      typeof payload.third_party_rights_notes === "string" && payload.third_party_rights_notes.trim()
        ? payload.third_party_rights_notes.trim()
        : "No additional third-party rights clearance verified beyond uploader declaration.";
    const domainContext =
      typeof payload.domain_context === "string" ? payload.domain_context.trim().slice(0, 1200) : "";
    const sourceLanguage =
      typeof payload.source_language === "string" && payload.source_language.trim()
        ? payload.source_language.trim()
        : "auto";
    const targetLanguages = parseTargetLanguages(payload.target_languages);
    const modelRaw = typeof payload.model_id === "string" ? payload.model_id : "gemini-3.8-flash";
    if (!isAllowedExtractionModel(modelRaw)) {
      return jsonResponse({ error: "model_not_allowlisted" }, 400, { previewMode, noIndex: true });
    }
    const mediaResolution: MediaResolution = payload.media_resolution === "low" ? "low" : "high";
    const fps = Number(payload.fps || 1.0);
    const safeFps = Number.isFinite(fps) && fps >= 0.2 && fps <= 2.0 ? fps : 1.0;
    const durationS = Number(payload.duration_seconds || 0);
    const fileSizeBytes = Number(payload.file_size_bytes || 0);
    const mimeType = payload.mime_type === "video/mp4" ? "video/mp4" : payload.mime_type === "video/webm" ? "video/webm" : "";
    const sha256 = typeof payload.sha256 === "string" ? payload.sha256.trim().toLowerCase() : "";

    if (!title || !creator) {
      return jsonResponse(
        { error: "missing_metadata", message: "Title and creator are required." },
        400,
        { previewMode, noIndex: true },
      );
    }
    if (!mimeType) {
      return jsonResponse(
        { error: "unsupported_mime_type", message: "Only video/webm and video/mp4 are supported." },
        400,
        { previewMode, noIndex: true },
      );
    }
    if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > MAX_UPLOAD_BYTES) {
      return jsonResponse(
        { error: "invalid_file_size", message: "Video must be between 1 byte and 50 MiB." },
        400,
        { previewMode, noIndex: true },
      );
    }
    if (!Number.isFinite(durationS) || durationS <= 0 || durationS > MAX_VIDEO_DURATION_S) {
      return jsonResponse(
        { error: "invalid_duration", message: `Video duration must be <= ${MAX_VIDEO_DURATION_S} seconds.` },
        400,
        { previewMode, noIndex: true },
      );
    }
    if (!SHA256_RE.test(sha256)) {
      return jsonResponse(
        { error: "invalid_sha256", message: "Valid 64-character lowercase SHA-256 hex digest is required." },
        400,
        { previewMode, noIndex: true },
      );
    }

    const extraLangs = targetLanguages.filter((l) => l !== sourceLanguage && l !== targetLanguages[0]).length;
    const estimate = estimateVideoExtractionCost({
      durationSeconds: durationS,
      modelId: modelRaw,
      mediaResolution,
      fps: safeFps,
      includeAudio: payload.audio_present !== false,
      extraTargetLanguagesCount: extraLangs,
    });
    const ceilingUsd = getIngestCeilingUsd(env);
    const ledger = await readIngestLedger(env.MEDIA_BUCKET);
    if (ceilingUsd <= 0 || ledger.cumulative_spend_usd + estimate.total_estimated_cost_usd > ceilingUsd) {
      return jsonResponse(
        {
          error: "budget_ceiling_exceeded",
          message: `Estimated cost ($${estimate.total_estimated_cost_usd.toFixed(4)}) exceeds remaining ingestion budget ($${Math.max(0, ceilingUsd - ledger.cumulative_spend_usd).toFixed(4)}).`,
        },
        402,
        { previewMode, noIndex: true },
      );
    }

    const randHex = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    const jobId = `job_${randHex}`;
    const shortSuf = randHex.slice(0, 6);
    const packageId = slugifyPackageId(title, shortSuf);
    const mediaId = packageId.replaceAll("-", "_").slice(0, 60);
    const nowIso = new Date().toISOString();

    const job: CreateJobRecord = {
      job_id: jobId,
      package_id: packageId,
      media_id: mediaId,
      status: "created",
      created_at: nowIso,
      updated_at: nowIso,
      title,
      description,
      creator,
      attribution_text: `${creator} — ${licenseId}`,
      source_url: sourceUrl,
      license_id: licenseId,
      license_url: licenseUrl,
      provenance_notes: provenanceNotes,
      third_party_rights_notes: thirdPartyNotes,
      domain_context: domainContext,
      source_language: sourceLanguage,
      target_languages: targetLanguages,
      model_id: modelRaw,
      media_resolution: mediaResolution,
      fps: safeFps,
      duration_seconds: durationS,
      width: Number.isFinite(Number(payload.width)) && Number(payload.width) > 0 ? Math.round(Number(payload.width)) : null,
      height: Number.isFinite(Number(payload.height)) && Number(payload.height) > 0 ? Math.round(Number(payload.height)) : null,
      audio_present: payload.audio_present !== false,
      mime_type: mimeType,
      file_ext: mimeType === "video/mp4" ? "mp4" : "webm",
      file_size_bytes: Math.round(fileSizeBytes),
      sha256,
      estimated_cost_usd: estimate.total_estimated_cost_usd,
    };
    await writeJob(env.MEDIA_BUCKET, job);
    return jsonResponse({ job, estimate }, 201, { previewMode, noIndex: true });
  }

  const jobMatch = /^\/api\/create\/jobs\/(job_[a-f0-9]{16})(?:\/(media|gemini-upload|gemini-status|extract|view|publish))?$/.exec(path);
  if (jobMatch) {
    const jobId = jobMatch[1];
    const sub = jobMatch[2] || "";
    const isReadSub = request.method === "GET" && (sub === "media" || sub === "view");
    const authErr = await verifyOwnerRequest(request, env, url.origin, previewMode, {
      allowGetWithoutCsrf: isReadSub,
    });
    if (authErr) return authErr;
    if (!env.MEDIA_BUCKET) {
      return jsonResponse({ error: "media_bucket_unavailable" }, 503, { previewMode, noIndex: true });
    }
    const job = await readJob(env.MEDIA_BUCKET, jobId);
    if (!job) {
      return jsonResponse({ error: "job_not_found" }, 404, { previewMode, noIndex: true });
    }

    if (sub === "media" && request.method === "PUT") {
      const contentLen = Number(request.headers.get("Content-Length") || "0");
      if (contentLen > MAX_UPLOAD_BYTES) {
        return jsonResponse({ error: "payload_too_large" }, 413, { previewMode, noIndex: true });
      }
      if (!request.body) {
        return jsonResponse({ error: "empty_body" }, 400, { previewMode, noIndex: true });
      }
      const key = `drafts/${job.job_id}/media.${job.file_ext}`;
      await env.MEDIA_BUCKET.put(key, request.body, {
        httpMetadata: { contentType: job.mime_type },
      });
      const head = await env.MEDIA_BUCKET.head(key);
      if (head && head.size > MAX_UPLOAD_BYTES) {
        await env.MEDIA_BUCKET.delete(key);
        return jsonResponse({ error: "payload_too_large" }, 413, { previewMode, noIndex: true });
      }
      if (head && head.size > 0) job.file_size_bytes = head.size;
      job.status = "media_uploaded";
      await writeJob(env.MEDIA_BUCKET, job);
      return jsonResponse({ ok: true, job }, 200, { previewMode, noIndex: true });
    }

    if (sub === "media" && (request.method === "GET" || request.method === "HEAD")) {
      const streamed = await streamR2KeyWithRange(
        request,
        env.MEDIA_BUCKET,
        `drafts/${job.job_id}/media.${job.file_ext}`,
        job.mime_type,
        "no-store",
        previewMode,
        true,
      );
      if (!streamed) return jsonResponse({ error: "draft_media_missing" }, 404, { previewMode, noIndex: true });
      return streamed;
    }

    if (sub === "gemini-upload" && request.method === "POST") {
      if (env.INFERENCE_ENABLED !== "true" || !env.GEMINI_API_KEY) {
        return jsonResponse({ error: "ingest_not_configured" }, 503, { previewMode, noIndex: true });
      }
      const mediaObj = await env.MEDIA_BUCKET.get(`drafts/${job.job_id}/media.${job.file_ext}`);
      if (!mediaObj || !mediaObj.body) {
        return jsonResponse({ error: "draft_media_missing" }, 400, { previewMode, noIndex: true });
      }
      const initRes = await fetchImpl(`${GEMINI_UPLOAD_BASE}/files`, {
        method: "POST",
        headers: {
          "x-goog-api-key": env.GEMINI_API_KEY,
          "X-Goog-Upload-Protocol": "resumable",
          "X-Goog-Upload-Command": "start",
          "X-Goog-Upload-Header-Content-Length": String(mediaObj.size),
          "X-Goog-Upload-Header-Content-Type": job.mime_type,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ file: { display_name: `${job.package_id}.${job.file_ext}` } }),
      });
      if (!initRes.ok) {
        job.status = "failed";
        job.error_message = `Gemini upload start failed (HTTP ${initRes.status}).`;
        await writeJob(env.MEDIA_BUCKET, job);
        return jsonResponse({ error: "gemini_upload_start_failed", status: initRes.status }, 502, {
          previewMode,
          noIndex: true,
        });
      }
      const uploadUrl = initRes.headers.get("X-Goog-Upload-URL") || initRes.headers.get("x-goog-upload-url");
      if (!uploadUrl) {
        return jsonResponse({ error: "gemini_upload_url_missing" }, 502, { previewMode, noIndex: true });
      }
      const finRes = await fetchImpl(uploadUrl, {
        method: "POST",
        headers: {
          "Content-Length": String(mediaObj.size),
          "X-Goog-Upload-Offset": "0",
          "X-Goog-Upload-Command": "upload, finalize",
        },
        body: mediaObj.body,
      });
      if (!finRes.ok) {
        job.status = "failed";
        job.error_message = `Gemini upload finalize failed (HTTP ${finRes.status}).`;
        await writeJob(env.MEDIA_BUCKET, job);
        return jsonResponse({ error: "gemini_upload_finalize_failed", status: finRes.status }, 502, {
          previewMode,
          noIndex: true,
        });
      }
      const uploaded = (await finRes.json()) as {
        file?: { name?: string; uri?: string; state?: string };
      };
      job.gemini_file_name = uploaded.file?.name || null;
      job.gemini_file_uri = uploaded.file?.uri || null;
      job.gemini_file_state = uploaded.file?.state || "PROCESSING";
      job.status = job.gemini_file_state === "ACTIVE" ? "gemini_active" : "gemini_processing";
      await writeJob(env.MEDIA_BUCKET, job);
      return jsonResponse(
        {
          ok: true,
          state: job.gemini_file_state,
          job_status: job.status,
          gemini_file_name: job.gemini_file_name,
        },
        200,
        { previewMode, noIndex: true },
      );
    }

    if (sub === "gemini-status" && request.method === "GET") {
      if (!env.GEMINI_API_KEY || !job.gemini_file_name) {
        return jsonResponse({ error: "gemini_file_missing" }, 400, { previewMode, noIndex: true });
      }
      const stRes = await fetchImpl(`${GEMINI_API_BASE}/${job.gemini_file_name}`, {
        method: "GET",
        headers: { "x-goog-api-key": env.GEMINI_API_KEY },
      });
      if (!stRes.ok) {
        return jsonResponse({ error: "gemini_status_failed", status: stRes.status }, 502, {
          previewMode,
          noIndex: true,
        });
      }
      const meta = (await stRes.json()) as { state?: string; uri?: string };
      job.gemini_file_state = meta.state || "PROCESSING";
      if (meta.uri) job.gemini_file_uri = meta.uri;
      if (job.gemini_file_state === "ACTIVE") job.status = "gemini_active";
      else if (job.gemini_file_state === "FAILED") {
        job.status = "failed";
        job.error_message = "Gemini Files API failed to process this video.";
      }
      await writeJob(env.MEDIA_BUCKET, job);
      return jsonResponse(
        { state: job.gemini_file_state, job_status: job.status },
        200,
        { previewMode, noIndex: true },
      );
    }

    if (sub === "extract" && request.method === "POST") {
      if (env.INFERENCE_ENABLED !== "true" || !env.GEMINI_API_KEY) {
        return jsonResponse({ error: "ingest_not_configured" }, 503, { previewMode, noIndex: true });
      }
      if (!job.gemini_file_uri || !job.gemini_file_name) {
        return jsonResponse({ error: "gemini_file_not_ready" }, 400, { previewMode, noIndex: true });
      }
      const ceilingUsd = getIngestCeilingUsd(env);
      const ledger = await readIngestLedger(env.MEDIA_BUCKET);
      if (ceilingUsd <= 0 || ledger.cumulative_spend_usd + job.estimated_cost_usd > ceilingUsd) {
        return jsonResponse(
          { error: "budget_ceiling_exceeded", message: "Ingestion spending ceiling reached." },
          402,
          { previewMode, noIndex: true },
        );
      }

      job.status = "extracting";
      await writeJob(env.MEDIA_BUCKET, job);
      const startedMs = Date.now();
      const primaryTarget = job.target_languages[0] || "en";
      const extraTargets = job.target_languages.slice(1).filter((l) => l !== primaryTarget);

      let totalIn = 0;
      let totalOut = 0;
      let totalThink = 0;
      let totalCost = 0;

      try {
        const prompt = buildPromptForJob(job, primaryTarget);
        const genRes = await fetchImpl(`${GEMINI_API_BASE}/models/${job.model_id}:generateContent`, {
          method: "POST",
          headers: {
            "x-goog-api-key": env.GEMINI_API_KEY,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [
                  {
                    fileData: { fileUri: job.gemini_file_uri, mimeType: job.mime_type },
                    videoMetadata: { fps: job.fps },
                  },
                  { text: prompt },
                ],
              },
            ],
            generationConfig: {
              responseMimeType: "application/json",
              responseSchema: EXTRACTION_SPEC.wire_response_schema,
              mediaResolution:
                job.media_resolution === "low" ? "MEDIA_RESOLUTION_LOW" : "MEDIA_RESOLUTION_HIGH",
              maxOutputTokens: 16384,
            },
          }),
        });
        if (!genRes.ok) {
          const errSnippet = (await genRes.text().catch(() => "")).slice(0, 320);
          job.status = "failed";
          job.error_message = `Gemini extraction failed (HTTP ${genRes.status}).`;
          await writeJob(env.MEDIA_BUCKET, job);
          if (genRes.status !== 400) {
            await appendIngestLedger(env.MEDIA_BUCKET, {
              run_id: `${job.job_id}-failed`,
              timestamp_utc: new Date().toISOString(),
              model_id: job.model_id,
              input_tokens: 0,
              output_tokens: 0,
              thinking_tokens: 0,
              cost_usd: job.estimated_cost_usd,
              note: `FAILED_CONSERVATIVE_RESERVE http=${genRes.status}`,
            });
          }
          return jsonResponse(
            { error: "gemini_extract_failed", status: genRes.status, detail: errSnippet },
            502,
            { previewMode, noIndex: true },
          );
        }

        const genData = (await genRes.json()) as Record<string, unknown>;
        const usage = extractUsageTokens(genData);
        const mainCost = computeActualExtractionCostUsd(
          job.model_id,
          usage.inputTokens,
          usage.outputTokens,
          usage.thinkingTokens,
        );
        totalIn += usage.inputTokens;
        totalOut += usage.outputTokens;
        totalThink += usage.thinkingTokens;
        totalCost = Number((totalCost + mainCost).toFixed(6));

        await appendIngestLedger(env.MEDIA_BUCKET, {
          run_id: `${job.job_id}-extract`,
          timestamp_utc: new Date().toISOString(),
          model_id: job.model_id,
          input_tokens: usage.inputTokens,
          output_tokens: usage.outputTokens,
          thinking_tokens: usage.thinkingTokens,
          cost_usd: mainCost,
          note: `create_job=${job.package_id} dur=${job.duration_seconds}s res=${job.media_resolution}`,
        });

        const extracted = extractJsonText(genData);
        if (!extracted.text) {
          throw new Error(`Gemini returned empty output (finishReason=${extracted.finishReason}).`);
        }
        const draft = JSON.parse(extracted.text) as WireDraftPackage;
        const nowIso = new Date().toISOString();
        const mediaMeta: IngestMediaMetadata = {
          media_id: job.media_id,
          title: job.title,
          creator: job.creator,
          attribution_text: job.attribution_text,
          source_url: job.source_url,
          download_url: `${url.origin}/media/${job.media_id}`,
          sha256: job.sha256,
          license_id: job.license_id,
          license_url: job.license_url,
          mime_type: job.mime_type,
          duration_seconds: job.duration_seconds,
          width: job.width,
          height: job.height,
          audio_present: job.audio_present,
          provenance_notes: job.provenance_notes,
          third_party_rights_notes: job.third_party_rights_notes,
        };

        const baseCompiled = compileDraftToPackageAndView(
          draft,
          mediaMeta,
          {
            run_id: `${job.job_id}-extract`,
            model_id: job.model_id,
            prompt_version: EXTRACTION_SPEC.prompt_version,
            video_fps: job.fps,
            media_resolution: job.media_resolution,
            input_tokens: usage.inputTokens,
            output_tokens: usage.outputTokens,
            thinking_tokens: usage.thinkingTokens,
            estimated_cost_usd: mainCost,
            latency_ms: Date.now() - startedMs,
            timestamp_utc: nowIso,
          },
          {
            packageId: job.package_id,
            sourceLanguageOverride: job.source_language,
            targetLanguageOverride: primaryTarget,
          },
        );

        const detectedSrc = String(baseCompiled.knowledgePackage.source_language || "und");
        const extraBundles: ExtraTranslationBundle[] = [];
        for (const lang of extraTargets) {
          if (lang === detectedSrc) continue;
          const curLedger = await readIngestLedger(env.MEDIA_BUCKET);
          if (curLedger.cumulative_spend_usd + 0.01 > ceilingUsd) break;
          const txPrompt = buildExtraTranslationPrompt(baseCompiled.knowledgePackage, lang);
          const txRes = await fetchImpl(`${GEMINI_API_BASE}/models/${job.model_id}:generateContent`, {
            method: "POST",
            headers: {
              "x-goog-api-key": env.GEMINI_API_KEY,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: txPrompt }] }],
              generationConfig: {
                responseMimeType: "application/json",
                responseSchema: EXTRA_TRANSLATION_RESPONSE_SCHEMA,
                maxOutputTokens: 8192,
              },
            }),
          });
          if (!txRes.ok) continue;
          const txData = (await txRes.json()) as Record<string, unknown>;
          const txUsage = extractUsageTokens(txData);
          const txCost = computeActualExtractionCostUsd(
            job.model_id,
            txUsage.inputTokens,
            txUsage.outputTokens,
            txUsage.thinkingTokens,
          );
          totalIn += txUsage.inputTokens;
          totalOut += txUsage.outputTokens;
          totalThink += txUsage.thinkingTokens;
          totalCost = Number((totalCost + txCost).toFixed(6));
          await appendIngestLedger(env.MEDIA_BUCKET, {
            run_id: `${job.job_id}-tx-${lang}`,
            timestamp_utc: new Date().toISOString(),
            model_id: job.model_id,
            input_tokens: txUsage.inputTokens,
            output_tokens: txUsage.outputTokens,
            thinking_tokens: txUsage.thinkingTokens,
            cost_usd: txCost,
            note: `extra_translation=${lang} pkg=${job.package_id}`,
          });
          const txText = extractJsonText(txData).text;
          if (txText) {
            const parsedTx = JSON.parse(txText) as {
              task_title?: string;
              task_description?: string;
              items?: Array<{ kind?: string; id?: string; translated?: string }>;
            };
            extraBundles.push(parseExtraTranslationPayload(parsedTx, lang, job.model_id, nowIso));
          }
        }

        const finalCompiled =
          extraBundles.length > 0
            ? compileDraftToPackageAndView(
                draft,
                mediaMeta,
                {
                  run_id: `${job.job_id}-extract`,
                  model_id: job.model_id,
                  prompt_version: EXTRACTION_SPEC.prompt_version,
                  video_fps: job.fps,
                  media_resolution: job.media_resolution,
                  input_tokens: totalIn,
                  output_tokens: totalOut,
                  thinking_tokens: totalThink,
                  estimated_cost_usd: totalCost,
                  latency_ms: Date.now() - startedMs,
                  timestamp_utc: nowIso,
                },
                {
                  packageId: job.package_id,
                  sourceLanguageOverride: job.source_language,
                  targetLanguageOverride: primaryTarget,
                  extraTranslations: extraBundles,
                },
              )
            : baseCompiled;

        await env.MEDIA_BUCKET.put(
          `drafts/${job.job_id}/package.json`,
          JSON.stringify(finalCompiled.knowledgePackage, null, 2) + "\n",
          { httpMetadata: { contentType: "application/json; charset=utf-8" } },
        );
        await env.MEDIA_BUCKET.put(
          `drafts/${job.job_id}/view.json`,
          JSON.stringify(finalCompiled.appPackageView, null, 2) + "\n",
          { httpMetadata: { contentType: "application/json; charset=utf-8" } },
        );
        await env.MEDIA_BUCKET.put(
          `drafts/${job.job_id}/entry.json`,
          JSON.stringify(finalCompiled.libraryEntry, null, 2) + "\n",
          { httpMetadata: { contentType: "application/json; charset=utf-8" } },
        );
        await env.MEDIA_BUCKET.put(
          `drafts/${job.job_id}/audit.json`,
          JSON.stringify(finalCompiled.audit, null, 2) + "\n",
          { httpMetadata: { contentType: "application/json; charset=utf-8" } },
        );

        job.status = "ready_for_review";
        job.actual_cost_usd = totalCost;
        job.tokens = {
          input_tokens: totalIn,
          output_tokens: totalOut,
          thinking_tokens: totalThink,
        };
        job.error_message = null;
        await writeJob(env.MEDIA_BUCKET, job);

        return jsonResponse(
          {
            ok: true,
            job,
            review_url: `/explore/${encodeURIComponent(job.package_id)}/?draft=${encodeURIComponent(job.job_id)}`,
            audit: {
              quarantined_count: finalCompiled.audit.quarantined_evidence.length,
              downgraded_verified_count: finalCompiled.audit.downgraded_verified_claims.length,
              dropped_references_count: finalCompiled.audit.dropped_references.length,
              sanitized_timestamps_count: finalCompiled.audit.sanitized_prose_timestamps.length,
            },
            usage: {
              input_tokens: totalIn,
              output_tokens: totalOut,
              thinking_tokens: totalThink,
              conservative_cost_usd: totalCost,
              latency_ms: Date.now() - startedMs,
            },
            counts: {
              actions: ((finalCompiled.appPackageView.procedure_outline as unknown[]) || []).length,
              evidence: ((finalCompiled.appPackageView.evidence_explorer as unknown[]) || []).length,
              uncertainties: ((finalCompiled.appPackageView.uncertainties as unknown[]) || []).length,
              languages: ((finalCompiled.appPackageView.languages as unknown[]) || []).length,
            },
          },
          200,
          { previewMode, noIndex: true },
        );
      } catch (err) {
        job.status = "failed";
        job.error_message = err instanceof Error ? err.message : "Extraction failed.";
        await writeJob(env.MEDIA_BUCKET, job);
        return jsonResponse({ error: "extraction_error", message: job.error_message }, 502, {
          previewMode,
          noIndex: true,
        });
      } finally {
        if (job.gemini_file_name && env.GEMINI_API_KEY) {
          await fetchImpl(`${GEMINI_API_BASE}/${job.gemini_file_name}`, {
            method: "DELETE",
            headers: { "x-goog-api-key": env.GEMINI_API_KEY },
          }).catch(() => {});
          job.gemini_file_name = null;
          job.gemini_file_uri = null;
          job.gemini_file_state = "DELETED";
          await writeJob(env.MEDIA_BUCKET, job).catch(() => {});
        }
      }
    }

    if (sub === "view" && request.method === "GET") {
      const viewObj = await env.MEDIA_BUCKET.get(`drafts/${job.job_id}/view.json`);
      if (!viewObj) {
        return jsonResponse({ error: "draft_view_missing" }, 404, { previewMode, noIndex: true });
      }
      const auditObj = await env.MEDIA_BUCKET.get(`drafts/${job.job_id}/audit.json`);
      return jsonResponse(
        {
          job,
          view: JSON.parse(await viewObj.text()),
          audit: auditObj ? JSON.parse(await auditObj.text()) : null,
        },
        200,
        { previewMode, noIndex: true },
      );
    }

    if (sub === "publish" && request.method === "POST") {
      if (job.status !== "ready_for_review") {
        return jsonResponse(
          { error: "job_not_ready", message: `Draft is in status '${job.status}'.` },
          409,
          { previewMode, noIndex: true },
        );
      }
      const [mediaObj, pkgObj, viewObj, entryObj] = await Promise.all([
        env.MEDIA_BUCKET.get(`drafts/${job.job_id}/media.${job.file_ext}`),
        env.MEDIA_BUCKET.get(`drafts/${job.job_id}/package.json`),
        env.MEDIA_BUCKET.get(`drafts/${job.job_id}/view.json`),
        env.MEDIA_BUCKET.get(`drafts/${job.job_id}/entry.json`),
      ]);
      if (!mediaObj?.body || !pkgObj || !viewObj || !entryObj) {
        return jsonResponse({ error: "draft_artifacts_incomplete" }, 409, {
          previewMode,
          noIndex: true,
        });
      }
      const mediaKey = `media/${job.media_id}.${job.file_ext}`;
      await env.MEDIA_BUCKET.put(mediaKey, mediaObj.body, {
        httpMetadata: { contentType: job.mime_type },
      });
      await env.MEDIA_BUCKET.put(`packages/${job.package_id}.package.json`, await pkgObj.text(), {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
      await env.MEDIA_BUCKET.put(`packages/${job.package_id}.view.json`, await viewObj.text(), {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });

      const entry = JSON.parse(await entryObj.text()) as { package_id: string };
      const idxObj = await env.MEDIA_BUCKET.get(PACKAGES_INDEX_KEY);
      const idxData = idxObj
        ? (JSON.parse(await idxObj.text()) as { packages?: Array<{ package_id: string }> })
        : { packages: [] };
      const others = (idxData.packages || []).filter((p) => p.package_id !== entry.package_id);
      const nextIndex = { packages: [...others, entry] };
      await env.MEDIA_BUCKET.put(PACKAGES_INDEX_KEY, JSON.stringify(nextIndex, null, 2) + "\n", {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });

      job.status = "published";
      await env.MEDIA_BUCKET.delete([
        `drafts/${job.job_id}/media.${job.file_ext}`,
        `drafts/${job.job_id}/package.json`,
        `drafts/${job.job_id}/view.json`,
        `drafts/${job.job_id}/entry.json`,
        `drafts/${job.job_id}/audit.json`,
        `drafts/${job.job_id}/job.json`,
      ]);

      return jsonResponse(
        {
          ok: true,
          package_id: job.package_id,
          media_id: job.media_id,
          explore_url: `/explore/${encodeURIComponent(job.package_id)}/?saved=1`,
        },
        200,
        { previewMode, noIndex: true },
      );
    }

    if (sub === "" && request.method === "DELETE") {
      if (job.gemini_file_name && env.GEMINI_API_KEY) {
        await fetchImpl(`${GEMINI_API_BASE}/${job.gemini_file_name}`, {
          method: "DELETE",
          headers: { "x-goog-api-key": env.GEMINI_API_KEY },
        }).catch(() => {});
      }
      await env.MEDIA_BUCKET.delete([
        `drafts/${job.job_id}/media.${job.file_ext}`,
        `drafts/${job.job_id}/package.json`,
        `drafts/${job.job_id}/view.json`,
        `drafts/${job.job_id}/entry.json`,
        `drafts/${job.job_id}/audit.json`,
        `drafts/${job.job_id}/job.json`,
      ]);
      return jsonResponse({ ok: true, deleted_job_id: job.job_id }, 200, {
        previewMode,
        noIndex: true,
      });
    }

    return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
  }

  // ---------- Authenticated owner-only Live Interactions token broker ----------
  if (path === "/api/live/sessions") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    if (env.INFERENCE_ENABLED !== "true" || !env.GEMINI_API_KEY) {
      return jsonResponse(
        { error: "live_inference_disabled", message: "Live coaching is disabled in this environment." },
        503,
        { previewMode, noIndex: true },
      );
    }
    const authErr = await verifyOwnerRequest(request, env, url.origin, previewMode);
    if (authErr) return authErr;

    let payload: Record<string, unknown>;
    try {
      payload = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400, { previewMode, noIndex: true });
    }
    const packageId = typeof payload.package_id === "string" ? payload.package_id : "";
    const actionId = typeof payload.action_id === "string" ? payload.action_id : "";
    const model = typeof payload.model === "string" ? payload.model : "gemini-live-1";
    const maxDurationS =
      typeof payload.max_duration_seconds === "number" ? payload.max_duration_seconds : 180;
    const systemInstruction =
      typeof payload.system_instruction === "string" ? payload.system_instruction.slice(0, 4000) : "";
    const tools = Array.isArray(payload.tools) ? payload.tools.slice(0, 6) : [];

    if (!SLUG_RE.test(packageId) || !SLUG_RE.test(actionId)) {
      return jsonResponse({ error: "invalid_package_or_action_id" }, 400, { previewMode, noIndex: true });
    }
    if (!LIVE_MODEL_ALLOWLIST.has(model)) {
      return jsonResponse({ error: "model_not_allowlisted" }, 400, { previewMode, noIndex: true });
    }
    if (!Number.isFinite(maxDurationS) || maxDurationS < 15 || maxDurationS > MAX_SESSION_DURATION_S) {
      return jsonResponse({ error: "invalid_max_duration" }, 400, { previewMode, noIndex: true });
    }

    const nowMs = Date.now();
    pruneExpiredSessions(nowMs);
    if (activeSessions.size >= MAX_CONCURRENT_SESSIONS) {
      return jsonResponse({ error: "concurrency_limit_reached" }, 429, { previewMode, noIndex: true });
    }
    if (sessionTimestampsMs.length >= MAX_SESSIONS_PER_HOUR) {
      return jsonResponse({ error: "rate_limit_exceeded" }, 429, { previewMode, noIndex: true });
    }
    const maxSpend = Number(env.KNOWRELAY_LIVE_MAX_SPEND_USD || "0");
    if (!Number.isFinite(maxSpend) || maxSpend <= 0) {
      return jsonResponse({ error: "live_budget_not_authorized" }, 503, { previewMode, noIndex: true });
    }
    const reservedUsd = Number(((maxDurationS / 60) * LIVE_USD_PER_MIN[model]).toFixed(6));
    if (isolateSpendUsd + reservedUsd > maxSpend) {
      return jsonResponse({ error: "budget_ceiling_exceeded" }, 402, { previewMode, noIndex: true });
    }

    const createRes = await fetchImpl(`${GEMINI_API_BASE}/interactions`, {
      method: "POST",
      headers: {
        "x-goog-api-key": env.GEMINI_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        store: false,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: "low" },
        ...(tools.length > 0 ? { tools } : {}),
      }),
    });
    if (!createRes.ok) {
      return jsonResponse({ error: "upstream_create_failed", status: createRes.status }, 502, {
        previewMode,
        noIndex: true,
      });
    }
    const created = (await createRes.json()) as { id?: string };
    if (!created.id) {
      return jsonResponse({ error: "upstream_missing_interaction_id" }, 502, { previewMode, noIndex: true });
    }

    const tokRes = await fetchImpl(`${GEMINI_API_BASE}/interactions/${created.id}/auth_tokens`, {
      method: "POST",
      headers: {
        "x-goog-api-key": env.GEMINI_API_KEY,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    if (!tokRes.ok) {
      await fetchImpl(`${GEMINI_API_BASE}/interactions/${created.id}`, {
        method: "DELETE",
        headers: { "x-goog-api-key": env.GEMINI_API_KEY },
      }).catch(() => {});
      return jsonResponse({ error: "upstream_token_failed", status: tokRes.status }, 502, {
        previewMode,
        noIndex: true,
      });
    }
    const tokData = (await tokRes.json()) as { auth_token?: string; expires_at?: string };
    if (!tokData.auth_token) {
      return jsonResponse({ error: "upstream_missing_token" }, 502, { previewMode, noIndex: true });
    }

    const sessionId = `sess_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    activeSessions.set(sessionId, {
      sessionId,
      interactionId: created.id,
      model,
      createdAtMs: nowMs,
      maxDurationMs: maxDurationS * 1000,
      reservedCostUsd: reservedUsd,
    });
    sessionTimestampsMs.push(nowMs);
    isolateSpendUsd = Number((isolateSpendUsd + reservedUsd).toFixed(6));

    return jsonResponse(
      {
        session_id: sessionId,
        interaction_id: created.id,
        auth_token: tokData.auth_token,
        model,
        expires_at: tokData.expires_at || null,
        max_duration_seconds: maxDurationS,
        server_termination_supported: true,
        termination_method: "DELETE /v1beta/interactions/{id}",
        reserved_cost_usd: reservedUsd,
      },
      201,
      { previewMode, noIndex: true },
    );
  }

  const terminateMatch = /^\/api\/live\/sessions\/([a-z0-9_]+)\/terminate$/.exec(path);
  if (terminateMatch) {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    const authErr = await verifyOwnerRequest(request, env, url.origin, previewMode);
    if (authErr) return authErr;
    const sessionId = terminateMatch[1];
    const sess = activeSessions.get(sessionId);
    if (!sess) {
      return jsonResponse({ error: "session_not_found" }, 404, { previewMode, noIndex: true });
    }
    let deleteStatus: number | null = null;
    if (env.GEMINI_API_KEY) {
      const delRes = await fetchImpl(`${GEMINI_API_BASE}/interactions/${sess.interactionId}`, {
        method: "DELETE",
        headers: { "x-goog-api-key": env.GEMINI_API_KEY },
      }).catch(() => null);
      deleteStatus = delRes ? delRes.status : null;
    }
    activeSessions.delete(sessionId);
    return jsonResponse(
      {
        ok: true,
        session_id: sessionId,
        upstream_delete_status: deleteStatus,
        duration_seconds: Number(((Date.now() - sess.createdAtMs) / 1000).toFixed(2)),
      },
      200,
      { previewMode, noIndex: true },
    );
  }

  // Published knowledge package API (must-revalidate so newly published packages appear immediately).
  if (path === "/api/packages" || path === "/api/packages/") {
    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    if (env.MEDIA_BUCKET) {
      const obj = await env.MEDIA_BUCKET.get(PACKAGES_INDEX_KEY);
      if (obj) {
        const res = new Response(await obj.text(), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=0, must-revalidate",
          },
        });
        return applySecurityHeaders(res, { previewMode, noIndex: true });
      }
    }
    const pkgs = parseJsonMap<Record<string, unknown>>(env.KNOWLEDGE_PACKAGES_JSON);
    return jsonResponse({ packages: Object.values(pkgs) }, 200, { previewMode, noIndex: true });
  }

  if (path.startsWith("/api/packages/")) {
    const slug = decodeURIComponent(path.slice("/api/packages/".length)).replace(/\/$/, "");
    if (!SLUG_RE.test(slug)) {
      return jsonResponse({ error: "invalid_package_id" }, 400, { previewMode, noIndex: true });
    }
    if (request.method === "DELETE") {
      const authErr = await verifyOwnerRequest(request, env, url.origin, previewMode);
      if (authErr) return authErr;
      if (PROTECTED_CORE_PACKAGES.has(slug)) {
        return jsonResponse(
          { error: "core_package_protected", message: "Core demonstration packages cannot be deleted." },
          403,
          { previewMode, noIndex: true },
        );
      }
      if (!env.MEDIA_BUCKET) {
        return jsonResponse({ error: "media_bucket_unavailable" }, 503, { previewMode, noIndex: true });
      }
      const viewObj = await env.MEDIA_BUCKET.get(`packages/${slug}.view.json`);
      if (!viewObj) {
        return jsonResponse({ error: "package_not_found", package_id: slug }, 404, {
          previewMode,
          noIndex: true,
        });
      }
      const viewJson = JSON.parse(await viewObj.text()) as {
        source_media?: Array<{ media_id?: string; media_format?: string }>;
      };
      const keysToDelete = [`packages/${slug}.view.json`, `packages/${slug}.package.json`];
      for (const m of viewJson.source_media || []) {
        if (m.media_id && SLUG_RE.test(m.media_id)) {
          keysToDelete.push(`media/${m.media_id}.webm`, `media/${m.media_id}.mp4`);
        }
      }
      await env.MEDIA_BUCKET.delete(keysToDelete);
      const idxObj = await env.MEDIA_BUCKET.get(PACKAGES_INDEX_KEY);
      if (idxObj) {
        const idx = JSON.parse(await idxObj.text()) as { packages?: Array<{ package_id: string }> };
        const filtered = (idx.packages || []).filter((p) => p.package_id !== slug);
        await env.MEDIA_BUCKET.put(
          PACKAGES_INDEX_KEY,
          JSON.stringify({ packages: filtered }, null, 2) + "\n",
          { httpMetadata: { contentType: "application/json; charset=utf-8" } },
        );
      }
      return jsonResponse({ ok: true, deleted_package_id: slug }, 200, { previewMode, noIndex: true });
    }

    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    if (env.MEDIA_BUCKET) {
      const obj = await env.MEDIA_BUCKET.get(`packages/${slug}.view.json`);
      if (obj) {
        const res = new Response(await obj.text(), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=0, must-revalidate",
          },
        });
        return applySecurityHeaders(res, { previewMode, noIndex: true });
      }
    }
    const pkgs = parseJsonMap<Record<string, unknown>>(env.KNOWLEDGE_PACKAGES_JSON);
    const found = pkgs[slug];
    if (!found) {
      return jsonResponse({ error: "package_not_found", package_id: slug }, 404, {
        previewMode,
        noIndex: true,
      });
    }
    return jsonResponse(found, 200, { previewMode, noIndex: true });
  }

  // Media manifests API.
  if (path === "/api/manifests" || path === "/api/manifests/") {
    const manifests = parseJsonMap<Record<string, unknown>>(env.MEDIA_MANIFESTS_JSON);
    return jsonResponse({ manifests: Object.values(manifests) }, 200, {
      previewMode,
      noIndex: true,
    });
  }

  if (path.startsWith("/api/manifests/")) {
    const slug = decodeURIComponent(path.slice("/api/manifests/".length)).replace(/\/$/, "");
    if (!SLUG_RE.test(slug)) {
      return jsonResponse({ error: "invalid_manifest_id" }, 400, { previewMode, noIndex: true });
    }
    const manifests = parseJsonMap<Record<string, unknown>>(env.MEDIA_MANIFESTS_JSON);
    const found = manifests[slug];
    if (!found) {
      return jsonResponse({ error: "manifest_not_found", manifest_id: slug }, 404, {
        previewMode,
        noIndex: true,
      });
    }
    return jsonResponse(found, 200, { previewMode, noIndex: true });
  }

  if (path.startsWith("/api/")) {
    return jsonResponse({ error: "not_found" }, 404, { previewMode, noIndex: true });
  }

  let assetRes = await env.ASSETS.fetch(request);
  if (
    assetRes.status === 404 &&
    (path.startsWith("/explore/") || path.startsWith("/learn/")) &&
    !path.endsWith(".html")
  ) {
    const shellPath = path.startsWith("/explore/") ? "/explore/" : "/learn/";
    const shellReq = new Request(new URL(shellPath, url.origin).toString(), { method: "GET" });
    const candidate = await env.ASSETS.fetch(shellReq);
    if (candidate.status === 200) {
      assetRes = candidate;
    }
  }

  return applySecurityHeaders(assetRes, {
    previewMode,
    noIndex: assetRes.status === 404,
    learnRoute: learn,
    createRoute: create,
  });
}

function buildPromptForJob(job: CreateJobRecord, targetLanguage: string): string {
  return buildExtractionPrompt({
    sourceLanguage: job.source_language,
    targetLanguage,
    domainContext: job.domain_context || null,
    audioPresent: job.audio_present,
    clipDurationSeconds: job.duration_seconds,
  });
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleFetch(request, env);
  },
};
