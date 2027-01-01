/**
 * KnowRelay Cloudflare Worker API & Static Asset Wrapper (Production).
 *
 * Capabilities:
 * - Google OpenID Connect (Authorization Code + PKCE S256 + state + nonce + RS256 JWKS)
 *   requesting strictly `openid email profile`. Users are keyed by stable Google `sub`.
 * - Dedicated Cloudflare D1 (`knowrelay-db`) for atomic micro-USD budget reservations
 *   ($1.00/user default, $20.00 global pool), configurable concurrency limits (10 global /
 *   1 per account), 5-min Live session cleanup via Cron trigger, private/public user
 *   package libraries, and server-synced learning progress.
 * - Private user uploads stored under `user-media/{owner_sub}/` and strictly isolated
 *   (other users and anonymous visitors receive 404).
 * - Preserves public read-only access to the 4 core demonstrations and published uploads,
 *   full HTTP 206 byte-range video streaming, and route-scoped CSP / Permissions-Policy.
 * - Owner maintenance endpoints (/api/admin/*) guarded strictly by KNOWRELAY_OWNER_TOKEN
 *   Bearer or an `is_owner = 1` Google account (never exposed to ordinary visitors).
 */

import {
  buildGoogleAuthUrl,
  buildUserCookieHeader,
  mintUserSessionCookieValue,
  randomUrlToken,
  sanitizeReturnTo,
  sha256Base64Url,
  timingSafeEqual,
  verifyGoogleIdToken,
  verifyUserSessionCookie,
} from "./auth.ts";
import {
  acquireDistributedLock,
  adminAdjustUserCredit,
  adminUpdatePool,
  attachInteractionToReservation,
  consumeOAuthState,
  createOAuthState,
  deleteUserPackage,
  ensurePoolRow,
  ensureSystemOwnerUser,
  ensureUserFromGoogle,
  estimateLiveMicros,
  formatUserCredits,
  getAdminSummary,
  getGlobalPoolSummary,
  getReservation,
  getUserBySub,
  getUserPackage,
  getUserPackageByMediaId,
  getUserProgress,
  insertUserPackage,
  listOwnerUserPackages,
  listPublicUserPackages,
  reapExpiredLiveSessions,
  releaseDistributedLock,
  reserveBudgetAtomic,
  settleReservationAtomic,
  updateUserPackageVisibility,
  upsertUserProgress,
  usdToMicros,
  type D1DatabaseLike,
  type UserRow,
} from "./db.ts";
import {
  buildExtractionPrompt,
  buildExtraTranslationPrompt,
  compileDraftToPackageAndView,
  computeActualExtractionCostUsd,
  estimateEvidenceTranslationCallUsd,
  estimateStructuralTranslationCallUsd,
  estimateTranscriptTranslationCallUsd,
  estimateTranscriptionCallUsd,
  STRUCTURAL_TRANSLATION_OUTPUT_TOKENS,
  estimateVideoExtractionCost,
  EXTRA_TRANSLATION_RESPONSE_SCHEMA,
  isAllowedExtractionModel,
  parseExtraTranslationPayload,
  round6,
  slugifyPackageId,
  type ExtraTranslationBundle,
  type ExtractionModelId,
  type IngestMediaMetadata,
  type MediaResolution,
  type WireDraftPackage,
} from "./extraction.ts";
import { EXTRACTION_SPEC } from "./generated/extractionSpec.ts";
import {
  attachTranscriptToCompiled,
  buildEmptyTranscriptArtifact,
  buildTranscriptArtifact,
  mergeTranscriptTranslations,
  requestTranscriptTranslations,
  requestTranscription,
  TRANSCRIPTION_PROMPT_VERSION,
  TRANSCRIPT_TRANSLATION_PROMPT_VERSION,
  type TranscriptArtifactRecord,
} from "./transcript.ts";
import {
  collectEvidenceTranslationInput,
  collectEvidenceTranslations,
  evidenceHasSpokenTranscript,
  mergeEvidenceTranslationsIntoPackage,
  mergeEvidenceTranslationsIntoView,
  missingEvidenceTranslationIds,
  requestEvidenceTranslations,
  type EvidenceForTranslation,
  type EvidenceTranslationEntry,
} from "./evidenceTranslation.ts";

import {
  abortGeminiTransfer, abortMediaParts, forgetTransfer, MediaTransferError, sendVideoToGemini, uploadMediaParts,
  videoUploadLimit, type UploadedPart,
} from "./mediaTransfers.ts";

interface R2MultipartLike {
  uploadId: string;
  uploadPart(part: number, value: ArrayBuffer | ArrayBufferView): Promise<UploadedPart>;
  complete(parts: UploadedPart[]): Promise<unknown>;
  abort(): Promise<void>;
}

export interface R2ObjectLike {
  key: string;
  size: number;
  httpEtag?: string;
  customMetadata?: Record<string, string>;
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
    options?: { httpMetadata?: { contentType?: string }; sha256?: string },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  createMultipartUpload(
    key: string, options: { httpMetadata: { contentType: string }; customMetadata: Record<string, string> },
  ): Promise<R2MultipartLike>;
  resumeMultipartUpload(key: string, uploadId: string): R2MultipartLike;
}

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  MEDIA_BUCKET?: R2BucketLike;
  DB?: D1DatabaseLike;
  PREVIEW_MODE?: string;
  APP_COMMIT_SHA?: string;
  INFERENCE_ENABLED?: string;
  GEMINI_API_KEY?: string;
  KNOWRELAY_OWNER_TOKEN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  SESSION_SIGNING_SECRET?: string;
  KNOWRELAY_OWNER_EMAIL?: string;
  KNOWRELAY_LIVE_MAX_SPEND_USD?: string;
  KNOWRELAY_INGEST_MAX_SPEND_USD?: string;
  KNOWRELAY_MAX_UPLOAD_BYTES?: string;
  KNOWLEDGE_PACKAGES_JSON?: string;
  MEDIA_MANIFESTS_JSON?: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,80}$/;
const JOB_ID_RE = /^job_[a-f0-9]{16}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const LEGACY_MAX_UPLOAD_BYTES = 52_428_800; // Compatibility for older browser builds.
const MAX_VIDEO_DURATION_S = 300; // 5 min
const PACKAGES_INDEX_KEY = "packages/index.json";

const PROTECTED_CORE_PACKAGES = new Set([
  "pottery-p1-seq",
  "enxertia-p1-full-segmented-v2",
  "origami-p1-multivideo",
  "origami-p3-part1-full",
]);

const LIVE_MODEL_ALLOWLIST = new Set(["gemini-live-1", "gemini-live-duplex-1"]);

// Same-isolate single-flight guard for owner-authorized evidence translation
// backfills; D1 distributed locks cover cross-isolate concurrency.
const evidenceTranslationInFlight = new Map<
  string,
  Promise<{ status: number; body: Record<string, unknown> }>
>();
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_UPLOAD_BASE = "https://generativelanguage.googleapis.com/upload/v1beta";

const DEFAULT_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: https://lh3.googleusercontent.com",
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
  "img-src 'self' data: https://lh3.googleusercontent.com",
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
  "img-src 'self' data: https://lh3.googleusercontent.com",
  "media-src 'self' https://upload.wikimedia.org blob:",
  "font-src 'self'",
  "connect-src 'self' https://analytics.aismallbizguru.com https://generativelanguage.googleapis.com wss://generativelanguage.googleapis.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

interface CreateJobRecord {
  job_id: string;
  owner_sub: string;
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
  mime_type: "video/webm" | "video/mp4" | "video/quicktime";
  file_ext: "webm" | "mp4";
  file_size_bytes: number;
  sha256: string;
  verified_upload?: boolean;
  estimated_cost_usd: number;
  actual_cost_usd?: number;
  tokens?: { input_tokens: number; output_tokens: number; thinking_tokens: number };
  translation_warnings?: string[];
  gemini_file_name?: string | null;
  gemini_file_uri?: string | null;
  gemini_file_state?: string | null;
  error_message?: string | null;
}

export function __resetLiveBrokerStateForTests(): void {
  // Legacy test hook preserved; state now lives durably in D1.
}

function videoExtension(mimeType: string): "webm" | "mp4" | "mov" {
  return mimeType === "video/quicktime" ? "mov" : mimeType === "video/mp4" ? "mp4" : "webm";
}

function providerDurationSeconds(value: string | undefined): number {
  return typeof value === "string" && /^\d+(?:\.\d+)?s$/.test(value) ? Number(value.slice(0, -1)) : 0;
}

function describeLocalOptimization(
  provenance: string,
  raw: unknown,
  output: { width: number; height: number; bytes: number },
): string {
  if (!raw || typeof raw !== "object") return provenance;
  const { preset, sourceBytes, sourceWidth, sourceHeight, sourceMimeType } = raw as Record<string, unknown>;
  if ((preset !== "optimize" && preset !== "smaller") ||
      typeof sourceBytes !== "number" || !Number.isSafeInteger(sourceBytes) || sourceBytes <= 0 ||
      typeof sourceWidth !== "number" || !Number.isSafeInteger(sourceWidth) || sourceWidth <= 0 ||
      typeof sourceHeight !== "number" || !Number.isSafeInteger(sourceHeight) || sourceHeight <= 0 ||
      (sourceMimeType !== "video/mp4" && sourceMimeType !== "video/webm" && sourceMimeType !== "video/quicktime")) {
    return provenance;
  }
  return `${provenance} Uploader-reported local optimization using FFmpeg WebAssembly ` +
    `(${preset} preset): ${sourceMimeType}, ${sourceWidth}×${sourceHeight}, ${sourceBytes} bytes ` +
    `to H.264/AAC MP4, ${output.width}×${output.height}, ${output.bytes} bytes. ` +
    "The media digest identifies the uploaded rendition.";
}

function getSigningSecret(env: Env): string {
  return (env.SESSION_SIGNING_SECRET || env.KNOWRELAY_OWNER_TOKEN || "").trim();
}

function isGoogleAuthConfigured(env: Env): boolean {
  return Boolean(
    env.GOOGLE_CLIENT_ID?.trim() &&
      env.GOOGLE_CLIENT_SECRET?.trim() &&
      env.DB &&
      getSigningSecret(env).length >= 16,
  );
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
    wasmWorker?: boolean;
  },
): Response {
  const headers = new Headers(response.headers);
  headers.set(
    "Content-Security-Policy",
    options.wasmWorker ? DEFAULT_CSP.replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'") :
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

function checkSameOriginCsrf(
  request: Request,
  origin: string,
  previewMode: boolean,
): Response | null {
  const reqOrigin = request.headers.get("Origin");
  if (!reqOrigin || reqOrigin !== origin) {
    return jsonResponse({ error: "cross_origin_rejected" }, 403, { previewMode, noIndex: true });
  }
  if (request.headers.get("X-KnowRelay-CSRF") !== "1") {
    return jsonResponse({ error: "csrf_header_required" }, 403, { previewMode, noIndex: true });
  }
  return null;
}

function isOwnerBearerValid(request: Request, env: Env): boolean {
  if (!env.KNOWRELAY_OWNER_TOKEN || env.KNOWRELAY_OWNER_TOKEN.length < 16) return false;
  const auth = request.headers.get("Authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  return Boolean(bearer && timingSafeEqual(bearer, env.KNOWRELAY_OWNER_TOKEN));
}

async function terminateLiveSessionRecord(
  env: Env,
  sessionId: string,
  fetchImpl: typeof fetch,
  notePrefix: "terminated" | "admin_terminated",
): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false }> {
  const row = await getReservation(env.DB!, sessionId);
  if (!row || row.kind !== "live") {
    return { ok: false };
  }
  let deleteStatus: number | null = null;
  if (row.interaction_id && env.GEMINI_API_KEY) {
    const delRes = await fetchImpl(`${GEMINI_API_BASE}/interactions/${row.interaction_id}`, {
      method: "DELETE",
      headers: { "x-goog-api-key": env.GEMINI_API_KEY },
    }).catch(() => null);
    deleteStatus = delRes ? delRes.status : null;
  }
  const durS = Math.max(1, (Date.now() - row.created_at_ms) / 1000);
  const actualMicros = Math.min(row.reserved_micros, estimateLiveMicros(row.model_id, durS));
  await settleReservationAtomic(env.DB!, {
    reservationId: sessionId,
    actualMicros,
    newStatus: "settled",
    note: `${notePrefix} dur=${durS.toFixed(1)}s delete_http=${deleteStatus}`,
  });
  const refreshed = await getUserBySub(env.DB!, row.google_sub);
  return {
    ok: true,
    payload: {
      ok: true,
      session_id: sessionId,
      upstream_delete_status: deleteStatus,
      duration_seconds: Number(durS.toFixed(2)),
      charged_cost_usd: Number((actualMicros / 1_000_000).toFixed(6)),
      credits: refreshed ? formatUserCredits(refreshed) : null,
    },
  };
}

function isConfiguredAdmin(
  user: UserRow,
  env: Env,
  via?: "session" | "owner_bearer",
): boolean {
  if (via === "owner_bearer") return true;
  const configured = env.KNOWRELAY_OWNER_EMAIL?.trim().toLowerCase();
  if (configured) {
    return user.email.toLowerCase() === configured;
  }
  return Boolean(user.is_owner);
}

async function resolveAuthenticatedUser(
  request: Request,
  env: Env,
): Promise<{ user: UserRow; via: "session" | "owner_bearer" } | null> {
  if (!env.DB) return null;
  if (isOwnerBearerValid(request, env)) {
    const sys = await ensureSystemOwnerUser(env.DB);
    return { user: sys, via: "owner_bearer" };
  }
  const secret = getSigningSecret(env);
  if (secret.length < 16) return null;
  const sess = await verifyUserSessionCookie(request, secret);
  if (!sess.valid || !sess.sub) return null;
  const user = await getUserBySub(env.DB, sess.sub);
  if (!user) return null;
  return { user, via: "session" };
}

async function requireAuthenticatedUser(
  request: Request,
  env: Env,
  origin: string,
  previewMode: boolean,
  options: { allowGetWithoutCsrf?: boolean; requireAdmin?: boolean } = {},
): Promise<{ ok: true; user: UserRow; via: "session" | "owner_bearer" } | { ok: false; res: Response }> {
  const isRead = (request.method === "GET" || request.method === "HEAD") && options.allowGetWithoutCsrf;
  const bearerOk = isOwnerBearerValid(request, env);
  if (!isRead && !bearerOk) {
    const csrfErr = checkSameOriginCsrf(request, origin, previewMode);
    if (csrfErr) return { ok: false, res: csrfErr };
  }
  if (!env.DB) {
    return {
      ok: false,
      res: jsonResponse({ error: "database_unavailable", message: "Account database is unavailable." }, 503, {
        previewMode,
        noIndex: true,
      }),
    };
  }
  const resolved = await resolveAuthenticatedUser(request, env);
  if (!resolved) {
    return {
      ok: false,
      res: jsonResponse(
        {
          error: "sign_in_required",
          message: "Sign in with Google to use AI coaching, upload videos, and save personal packages.",
        },
        401,
        { previewMode, noIndex: true },
      ),
    };
  }
  if (options.requireAdmin && !isConfiguredAdmin(resolved.user, env, resolved.via)) {
    return {
      ok: false,
      res: jsonResponse({ error: "admin_required", message: "Administrator permission required." }, 403, {
        previewMode,
        noIndex: true,
      }),
    };
  }
  return { ok: true, user: resolved.user, via: resolved.via };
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
    return jsonResponse({ error: "media_bucket_unavailable" }, 503, { previewMode, noIndex: true });
  }

  // Enforce strict ownership isolation for user-uploaded private media.
  if (env.DB) {
    const userPkg = await getUserPackageByMediaId(env.DB, mediaId);
    if (userPkg) {
      if (userPkg.visibility === "private") {
        const auth = await resolveAuthenticatedUser(request, env);
        if (!auth || (auth.user.google_sub !== userPkg.owner_sub && !auth.user.is_owner)) {
          return jsonResponse({ error: "media_not_found", media_id: mediaId }, 404, {
            previewMode,
            noIndex: true,
          });
        }
      }
      const res = await streamR2KeyWithRange(
        request,
        env.MEDIA_BUCKET,
        userPkg.r2_media_key,
        userPkg.mime_type,
        userPkg.visibility === "private" ? "no-store" : "public, max-age=86400",
        previewMode,
        userPkg.visibility === "private",
      );
      if (res) return res;
      return jsonResponse({ error: "media_not_found", media_id: mediaId }, 404, {
        previewMode,
        noIndex: true,
      });
    }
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

function parseJsonMap<T>(raw: string | undefined): Record<string, T> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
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
    // Reject non-http(s) URLs.
  }
  return fallback;
}

function parseTargetLanguages(raw: unknown): string[] {
  const ALLOWED = new Set(["en", "pt-BR", "es", "fr", "de", "ja", "it"]);
  if (!Array.isArray(raw)) return ["en"];
  const unique = [...new Set(raw.map((x) => String(x || "").trim()).filter((x) => ALLOWED.has(x)))];
  return unique.length > 0 ? unique.slice(0, 4) : ["en"];
}

function countExtraStructuralTranslationLanguages(
  sourceLanguage: string,
  targetLanguages: string[],
): number {
  const primary = targetLanguages[0];
  return targetLanguages.filter(
    (lang) => lang !== primary && (sourceLanguage === "auto" || lang !== sourceLanguage),
  ).length;
}

function countEvidenceTranslationLanguages(
  sourceLanguage: string,
  targetLanguages: string[],
): number {
  if (sourceLanguage === "auto") return targetLanguages.length;
  return targetLanguages.filter((lang) => lang !== sourceLanguage).length;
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

function buildPromptForJob(job: CreateJobRecord, targetLanguage: string): string {
  return buildExtractionPrompt({
    sourceLanguage: job.source_language,
    targetLanguage,
    domainContext: job.domain_context || null,
    audioPresent: job.audio_present,
    clipDurationSeconds: job.duration_seconds,
  });
}

async function copyR2Object(
  bucket: R2BucketLike,
  srcKey: string,
  destKey: string,
  contentType: string,
): Promise<void> {
  const obj = await bucket.get(srcKey);
  if (!obj) throw new Error(`Missing source object: ${srcKey}`);
  if (obj.body) {
    await bucket.put(destKey, obj.body, { httpMetadata: { contentType } });
  } else {
    await bucket.put(destKey, await obj.text(), { httpMetadata: { contentType } });
  }
  if (srcKey !== destKey) {
    await bucket.delete(srcKey);
  }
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
  const maxUploadBytes = videoUploadLimit(env.KNOWRELAY_MAX_UPLOAD_BYTES);

  const toolAsset = /^\/video-tools\/ffmpeg\/0\.12\.10\/(ffmpeg-core\.js|ffmpeg-core\.wasm|source\.tar\.gz)$/.exec(path);
  if (toolAsset) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    const key = path.slice(1);
    const filename = toolAsset[1];
    const mime = filename.endsWith(".wasm") ? "application/wasm" :
      filename.endsWith(".js") ? "text/javascript; charset=utf-8" : "application/gzip";
    const object = request.method === "HEAD" ? await env.MEDIA_BUCKET?.head(key) : await env.MEDIA_BUCKET?.get(key);
    if (!object) return jsonResponse({ error: "video_tool_unavailable" }, 404, { previewMode, noIndex: true });
    const headers = new Headers({
      "Content-Type": mime, "Content-Length": String(object.size),
      "Cache-Control": "public, max-age=31536000, immutable",
    });
    if (object.httpEtag) headers.set("ETag", object.httpEtag);
    if (filename === "source.tar.gz") headers.set("Content-Disposition", 'attachment; filename="ffmpeg-wasm-0.12.10-source.tar.gz"');
    return applySecurityHeaders(new Response("body" in object ? object.body as ReadableStream : null, { headers }),
      { previewMode, noIndex: true });
  }

  if (path === "/api/health") {
    const pool = env.DB ? await getGlobalPoolSummary(env.DB).catch(() => null) : null;
    return jsonResponse(
      {
        ok: true,
        service: "knowrelay",
        commit_sha: commitSha,
        preview_mode: previewMode,
        media_bucket_bound: Boolean(env.MEDIA_BUCKET),
        db_bound: Boolean(env.DB),
        inference_enabled: env.INFERENCE_ENABLED === "true",
        inference_paused: Boolean(pool?.inference_paused),
        google_auth_configured: isGoogleAuthConfigured(env),
        live_broker_configured: Boolean(env.INFERENCE_ENABLED === "true" && env.GEMINI_API_KEY && env.DB),
        ingest_configured: Boolean(
          env.INFERENCE_ENABLED === "true" && env.GEMINI_API_KEY && env.MEDIA_BUCKET && env.DB,
        ),
        pool,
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

  // ---------- Google OpenID Connect Authentication ----------
  if (path === "/api/auth/me" && request.method === "GET") {
    const googleConfigured = isGoogleAuthConfigured(env);
    const pool = env.DB ? await getGlobalPoolSummary(env.DB).catch(() => null) : null;
    const resolved = await resolveAuthenticatedUser(request, env);
    if (!resolved) {
      return jsonResponse(
        {
          authenticated: false,
          google_configured: googleConfigured,
          user: null,
          credits: null,
          pool,
        },
        200,
        { previewMode, noIndex: true },
      );
    }
    return jsonResponse(
      {
        authenticated: true,
        google_configured: googleConfigured,
        user: {
          sub: resolved.user.google_sub,
          email: resolved.user.email,
          name: resolved.user.name,
          picture_url: resolved.user.picture_url,
          is_owner: isConfiguredAdmin(resolved.user, env, resolved.via),
        },
        credits: formatUserCredits(resolved.user),
        pool,
      },
      200,
      { previewMode, noIndex: true },
    );
  }

  if (path === "/api/auth/google/start" && request.method === "GET") {
    const returnTo = sanitizeReturnTo(url.searchParams.get("return_to"));
    if (!isGoogleAuthConfigured(env) || !env.DB) {
      const sep = returnTo.includes("?") ? "&" : "?";
      return Response.redirect(`${url.origin}${returnTo}${sep}auth_notice=google_pending`, 302);
    }
    const state = randomUrlToken(24);
    const nonce = randomUrlToken(24);
    const codeVerifier = randomUrlToken(48);
    const codeChallenge = await sha256Base64Url(codeVerifier);
    await createOAuthState(env.DB, { state, nonce, codeVerifier, returnTo });
    const redirectUri = `${url.origin}/api/auth/google/callback`;
    const authUrl = buildGoogleAuthUrl({
      clientId: env.GOOGLE_CLIENT_ID!.trim(),
      redirectUri,
      state,
      nonce,
      codeChallenge,
    });
    return Response.redirect(authUrl, 302);
  }

  if (path === "/api/auth/google/callback" && request.method === "GET") {
    if (!isGoogleAuthConfigured(env) || !env.DB) {
      return jsonResponse({ error: "google_auth_not_configured" }, 503, { previewMode, noIndex: true });
    }
    const oauthErr = url.searchParams.get("error");
    if (oauthErr) {
      return Response.redirect(`${url.origin}/?auth_error=${encodeURIComponent(oauthErr)}`, 302);
    }
    const state = url.searchParams.get("state") || "";
    const code = url.searchParams.get("code") || "";
    if (!state || !code) {
      return Response.redirect(`${url.origin}/?auth_error=missing_oauth_params`, 302);
    }
    const stored = await consumeOAuthState(env.DB, state);
    if (!stored) {
      return Response.redirect(`${url.origin}/?auth_error=invalid_or_expired_state`, 302);
    }

    const tokenRes = await fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID!.trim(),
        client_secret: env.GOOGLE_CLIENT_SECRET!.trim(),
        redirect_uri: `${url.origin}/api/auth/google/callback`,
        grant_type: "authorization_code",
        code_verifier: stored.code_verifier,
      }).toString(),
    });
    if (!tokenRes.ok) {
      return Response.redirect(`${url.origin}/?auth_error=token_exchange_failed`, 302);
    }
    const tokenData = (await tokenRes.json()) as { id_token?: string };
    if (!tokenData.id_token) {
      return Response.redirect(`${url.origin}/?auth_error=missing_id_token`, 302);
    }

    let claims;
    try {
      claims = await verifyGoogleIdToken(tokenData.id_token, {
        expectedAud: env.GOOGLE_CLIENT_ID!.trim(),
        expectedNonce: stored.nonce,
        fetchImpl,
      });
    } catch {
      return Response.redirect(`${url.origin}/?auth_error=invalid_id_token`, 302);
    }

    const user = await ensureUserFromGoogle(env.DB, {
      sub: claims.sub,
      email: claims.email,
      name: claims.name,
      pictureUrl: claims.picture,
      ownerEmail: env.KNOWRELAY_OWNER_EMAIL || null,
    });
    const minted = await mintUserSessionCookieValue(getSigningSecret(env), user.google_sub);
    const dest = `${url.origin}${sanitizeReturnTo(stored.return_to)}`;
    const redirectRes = new Response(null, {
      status: 302,
      headers: {
        Location: dest,
        "Set-Cookie": buildUserCookieHeader(minted.value, url, false),
        "Cache-Control": "no-store",
      },
    });
    return applySecurityHeaders(redirectRes, { previewMode, noStore: true, noIndex: true });
  }

  if (path === "/api/auth/logout" && request.method === "POST") {
    const csrfErr = checkSameOriginCsrf(request, url.origin, previewMode);
    if (csrfErr) return csrfErr;
    return jsonResponse(
      { ok: true, authenticated: false },
      200,
      {
        previewMode,
        noIndex: true,
        extraHeaders: { "Set-Cookie": buildUserCookieHeader("", url, true) },
      },
    );
  }

  // ---------- Same-origin R2 video streaming (public + private owner-isolated) ----------
  if (path.startsWith("/media/")) {
    const mediaId = decodeURIComponent(path.slice("/media/".length))
      .replace(/\/$/, "")
      .replace(/\.(webm|mp4|mov)$/, "");
    return handleR2Media(request, env, mediaId, previewMode);
  }

  if (path.startsWith("/api/inference")) {
    return jsonResponse(
      { error: "inference_unavailable", message: "Sign in with Google to use /api/live/sessions or /api/create/*." },
      503,
      { previewMode, noIndex: true },
    );
  }

  // ---------- Owner Maintenance Admin API (Bearer token or is_owner=1 Google account) ----------
  if (path === "/api/admin/summary" && request.method === "GET") {
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode, {
      allowGetWithoutCsrf: true,
      requireAdmin: true,
    });
    if (!auth.ok) return auth.res;
    return jsonResponse(await getAdminSummary(env.DB!), 200, { previewMode, noIndex: true });
  }

  if (path === "/api/admin/pool" && request.method === "POST") {
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode, {
      requireAdmin: true,
    });
    if (!auth.ok) return auth.res;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    await adminUpdatePool(env.DB!, {
      poolLimitUsd: typeof body.pool_limit_usd === "number" ? body.pool_limit_usd : undefined,
      defaultUserCreditUsd:
        typeof body.default_user_credit_usd === "number" ? body.default_user_credit_usd : undefined,
      maxGlobalConcurrentLive:
        typeof body.max_global_concurrent_live === "number"
          ? body.max_global_concurrent_live
          : undefined,
      maxUserConcurrentLive:
        typeof body.max_user_concurrent_live === "number" ? body.max_user_concurrent_live : undefined,
      liveSessionDurationS:
        typeof body.live_session_duration_s === "number" ? body.live_session_duration_s : undefined,
      inferencePaused:
        typeof body.inference_paused === "boolean" ? body.inference_paused : undefined,
    });
    return jsonResponse({ ok: true, pool: await getGlobalPoolSummary(env.DB!) }, 200, {
      previewMode,
      noIndex: true,
    });
  }

  const adminSessionTermMatch = /^\/api\/admin\/sessions\/([a-z0-9_]+)\/terminate$/.exec(path);
  if (adminSessionTermMatch && request.method === "POST") {
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode, {
      requireAdmin: true,
    });
    if (!auth.ok) return auth.res;
    const sessionId = adminSessionTermMatch[1];
    const terminated = await terminateLiveSessionRecord(env, sessionId, fetchImpl, "admin_terminated");
    if (!terminated.ok) {
      return jsonResponse({ error: "session_not_found" }, 404, { previewMode, noIndex: true });
    }
    return jsonResponse(terminated.payload, 200, { previewMode, noIndex: true });
  }

  const adminUserMatch = /^\/api\/admin\/users\/([^/]+)\/credit$/.exec(path);
  if (adminUserMatch && request.method === "POST") {
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode, {
      requireAdmin: true,
    });
    if (!auth.ok) return auth.res;
    const targetSub = decodeURIComponent(adminUserMatch[1]);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const updated = await adminAdjustUserCredit(env.DB!, targetSub, {
      setCreditLimitUsd:
        typeof body.set_credit_limit_usd === "number" ? body.set_credit_limit_usd : undefined,
      addCreditUsd: typeof body.add_credit_usd === "number" ? body.add_credit_usd : undefined,
      note: typeof body.note === "string" ? body.note : undefined,
    });
    if (!updated) {
      return jsonResponse({ error: "user_not_found" }, 404, { previewMode, noIndex: true });
    }
    return jsonResponse(
      { ok: true, google_sub: updated.google_sub, credits: formatUserCredits(updated) },
      200,
      { previewMode, noIndex: true },
    );
  }

  // ---------- Server-Synced Learning Progress ----------
  const progMatch = /^\/api\/progress\/([a-z0-9][a-z0-9_-]{2,80})$/.exec(path);
  if (progMatch) {
    const pkgId = progMatch[1];
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode, {
      allowGetWithoutCsrf: request.method === "GET",
    });
    if (!auth.ok) return auth.res;
    if (request.method === "GET") {
      const raw = await getUserProgress(env.DB!, auth.user.google_sub, pkgId);
      return jsonResponse(
        { package_id: pkgId, progress: raw ? JSON.parse(raw) : null },
        200,
        { previewMode, noIndex: true },
      );
    }
    if (request.method === "PUT") {
      const rawBody = await request.text();
      if (rawBody.length > 65_536) {
        return jsonResponse({ error: "payload_too_large" }, 413, { previewMode, noIndex: true });
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        return jsonResponse({ error: "invalid_json" }, 400, { previewMode, noIndex: true });
      }
      await upsertUserProgress(env.DB!, auth.user.google_sub, pkgId, JSON.stringify(parsed));
      return jsonResponse({ ok: true, package_id: pkgId }, 200, { previewMode, noIndex: true });
    }
    return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
  }

  // ---------- Self-Service Create Knowledge Package API ----------
  if (path === "/api/create/limits" && request.method === "GET") {
    return jsonResponse({ max_upload_bytes: maxUploadBytes, max_duration_seconds: MAX_VIDEO_DURATION_S },
      200, { previewMode, noIndex: true });
  }
  if (path === "/api/create/estimate") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode);
    if (!auth.ok) return auth.res;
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
    const extraLangs = countExtraStructuralTranslationLanguages(sourceLang, targetLangs);
    const evidenceTranslationLangs = countEvidenceTranslationLanguages(sourceLang, targetLangs);
    const estimate = estimateVideoExtractionCost({
      durationSeconds: durationS,
      modelId,
      mediaResolution,
      fps: safeFps,
      includeAudio,
      extraTargetLanguagesCount: extraLangs,
      evidenceTranslationLanguagesCount: evidenceTranslationLangs,
      includeTranscript: includeAudio,
      transcriptTranslationLanguagesCount: evidenceTranslationLangs,
    });
    const userCredits = formatUserCredits(auth.user);
    const pool = await getGlobalPoolSummary(env.DB!);
    const paused = Boolean(pool.inference_paused);
    const sufficientUser = estimate.total_estimated_cost_usd <= userCredits.remaining_usd;
    const sufficientPool = estimate.total_estimated_cost_usd <= pool.remaining_usd;
    return jsonResponse(
      {
        estimate,
        user_credits: userCredits,
        budget: {
          ceiling_usd: userCredits.limit_usd,
          remaining_usd: Math.min(userCredits.remaining_usd, pool.remaining_usd),
          user_remaining_usd: userCredits.remaining_usd,
          pool_remaining_usd: pool.remaining_usd,
          pool_limit_usd: pool.pool_limit_usd,
          inference_paused: paused,
          sufficient: !paused && sufficientUser && sufficientPool,
          reason: paused
            ? "inference_paused"
            : !sufficientUser
              ? "user_credit_exhausted"
              : !sufficientPool
                ? "global_pool_exhausted"
                : null,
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
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode);
    if (!auth.ok) return auth.res;
    if (env.INFERENCE_ENABLED !== "true" || !env.GEMINI_API_KEY || !env.MEDIA_BUCKET) {
      return jsonResponse(
        { error: "ingest_not_configured", message: "Video ingestion service is unavailable." },
        503,
        { previewMode, noIndex: true },
      );
    }
    const ingestPool = await ensurePoolRow(env.DB!);
    if (ingestPool.inference_paused) {
      return jsonResponse(
        {
          error: "inference_paused",
          message:
            "Paid AI inference is temporarily paused by the administrator. Public browsing and video-guided practice remain available.",
        },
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
        : "Uploaded by a signed-in KnowRelay user.";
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
    const mimeType = payload.mime_type === "video/mp4" || payload.mime_type === "video/webm" ||
      payload.mime_type === "video/quicktime" ? payload.mime_type : "";
    const sha256 = typeof payload.sha256 === "string" ? payload.sha256.trim().toLowerCase() : "";

    if (!title || !creator) {
      return jsonResponse({ error: "missing_metadata", message: "Title and creator are required." }, 400, {
        previewMode,
        noIndex: true,
      });
    }
    if (!mimeType) {
      return jsonResponse(
        { error: "unsupported_mime_type", message: "Choose a WebM, MP4, or QuickTime MOV video." },
        400,
        { previewMode, noIndex: true },
      );
    }
    if (!Number.isSafeInteger(fileSizeBytes) || fileSizeBytes <= 0 || fileSizeBytes > maxUploadBytes) {
      return jsonResponse(
        { error: "invalid_file_size", message: `The upload limit is ${Math.floor(maxUploadBytes / 1024 ** 2)} MiB.` },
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

    const extraLangs = countExtraStructuralTranslationLanguages(sourceLanguage, targetLanguages);
    const evidenceTranslationLangs = countEvidenceTranslationLanguages(
      sourceLanguage,
      targetLanguages,
    );
    const estimate = estimateVideoExtractionCost({
      durationSeconds: durationS,
      modelId: modelRaw,
      mediaResolution,
      fps: safeFps,
      includeAudio: payload.audio_present !== false,
      extraTargetLanguagesCount: extraLangs,
      evidenceTranslationLanguagesCount: evidenceTranslationLangs,
      includeTranscript: payload.audio_present !== false,
      transcriptTranslationLanguagesCount: evidenceTranslationLangs,
    });
    const userCredits = formatUserCredits(auth.user);
    const pool = await getGlobalPoolSummary(env.DB!);
    if (estimate.total_estimated_cost_usd > userCredits.remaining_usd) {
      return jsonResponse(
        { error: "user_credit_exhausted", message: "Your remaining AI credits are insufficient for this video." },
        402,
        { previewMode, noIndex: true },
      );
    }
    if (estimate.total_estimated_cost_usd > pool.remaining_usd) {
      return jsonResponse(
        { error: "global_pool_exhausted", message: "The public demo inference pool is currently exhausted." },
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
      owner_sub: auth.user.google_sub,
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
      provenance_notes: describeLocalOptimization(provenanceNotes, payload.video_optimization,
        { width: Number(payload.width), height: Number(payload.height), bytes: fileSizeBytes }),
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
      file_ext: mimeType === "video/webm" ? "webm" : "mp4",
      file_size_bytes: Math.round(fileSizeBytes),
      sha256,
      estimated_cost_usd: estimate.total_estimated_cost_usd,
    };
    await writeJob(env.MEDIA_BUCKET, job);
    return jsonResponse({ job, estimate }, 201, { previewMode, noIndex: true });
  }

  const jobMatch = /^\/api\/create\/jobs\/(job_[a-f0-9]{16})(?:\/(upload|media|gemini-upload|gemini-status|extract|view|publish))?$/.exec(path);
  if (jobMatch) {
    const jobId = jobMatch[1];
    const sub = jobMatch[2] || "";
    const isReadSub = (request.method === "GET" || request.method === "HEAD") &&
      (sub === "media" || sub === "view");
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode, {
      allowGetWithoutCsrf: isReadSub,
    });
    if (!auth.ok) return auth.res;
    if (!env.MEDIA_BUCKET) {
      return jsonResponse({ error: "media_bucket_unavailable" }, 503, { previewMode, noIndex: true });
    }
    const job = await readJob(env.MEDIA_BUCKET, jobId);
    if (!job) {
      return jsonResponse({ error: "job_not_found" }, 404, { previewMode, noIndex: true });
    }
    // Strict owner isolation on drafts and uploads.
    if (job.owner_sub && job.owner_sub !== auth.user.google_sub && !auth.user.is_owner) {
      return jsonResponse({ error: "job_not_found" }, 404, { previewMode, noIndex: true });
    }

    const mediaKey = `drafts/${job.job_id}/media.${videoExtension(job.mime_type)}`;
    if (sub === "upload") {
      const key = `media-upload:${jobId}`;
      const lock = await acquireDistributedLock(env.DB!, key, 180_000);
      if (!lock) return jsonResponse({ error: "transfer_in_progress" }, 409, { previewMode, noIndex: true });
      try {
        const latest = await readJob(env.MEDIA_BUCKET, jobId);
        if (!latest) return jsonResponse({ error: "job_not_found" }, 404, { previewMode, noIndex: true });
        const result = await uploadMediaParts(request, env.DB!, env.MEDIA_BUCKET, latest, mediaKey);
        if (result.complete && latest.status === "created") {
          latest.status = "media_uploaded";
          latest.verified_upload = true;
          await writeJob(env.MEDIA_BUCKET, latest);
          await forgetTransfer(env.DB!, jobId, "r2");
        }
        return jsonResponse(result, 200, { previewMode, noIndex: true });
      } catch (error) {
        const failure = error instanceof MediaTransferError ? error : null;
        return jsonResponse({
          error: failure?.code || "upload_interrupted",
          message: failure?.message || "Storage interrupted the upload. Retry to resume.",
        }, failure?.status || 503, { previewMode, noIndex: true });
      } finally {
        await releaseDistributedLock(env.DB!, key, lock).catch(() => {});
      }
    }

    if (sub === "media" && request.method === "PUT") {
      const contentLength = request.headers.get("Content-Length");
      if (job.file_size_bytes > Math.min(LEGACY_MAX_UPLOAD_BYTES, maxUploadBytes)) {
        return jsonResponse({ error: "multipart_required" }, 413, { previewMode, noIndex: true });
      }
      if (!request.body || (contentLength !== null && Number(contentLength) !== job.file_size_bytes)) {
        return jsonResponse({ error: "invalid_body_length" }, 400, { previewMode, noIndex: true });
      }
      const key = `media-upload:${jobId}`;
      const lock = await acquireDistributedLock(env.DB!, key, 180_000);
      if (!lock) return jsonResponse({ error: "transfer_in_progress" }, 409, { previewMode, noIndex: true });
      try {
        const latest = await readJob(env.MEDIA_BUCKET, jobId);
        if (!latest || latest.status !== "created") {
          return jsonResponse({ error: "upload_closed" }, 409, { previewMode, noIndex: true });
        }
        try {
          await env.MEDIA_BUCKET.put(mediaKey, request.body, {
            httpMetadata: { contentType: job.mime_type }, sha256: job.sha256,
          });
        } catch {
          return jsonResponse({ error: "upload_checksum_or_storage_failure" }, 422, { previewMode, noIndex: true });
        }
        const head = await env.MEDIA_BUCKET.head(mediaKey);
        if (head?.size !== latest.file_size_bytes) {
          await env.MEDIA_BUCKET.delete(mediaKey);
          return jsonResponse({ error: "invalid_body_length" }, 422, { previewMode, noIndex: true });
        }
        latest.status = "media_uploaded";
        latest.verified_upload = true;
        await writeJob(env.MEDIA_BUCKET, latest);
        return jsonResponse({ ok: true, job: latest }, 200, { previewMode, noIndex: true });
      } finally {
        await releaseDistributedLock(env.DB!, key, lock).catch(() => {});
      }
    }

    if (sub === "media" && (request.method === "GET" || request.method === "HEAD")) {
      const streamed = await streamR2KeyWithRange(
        request,
        env.MEDIA_BUCKET,
        mediaKey,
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
      const key = `gemini-upload:${jobId}`;
      const lock = await acquireDistributedLock(env.DB!, key, 180_000);
      if (!lock) return jsonResponse({ error: "transfer_in_progress" }, 409, { previewMode, noIndex: true });
      try {
        const latest = await readJob(env.MEDIA_BUCKET, jobId);
        if (!latest) return jsonResponse({ error: "job_not_found" }, 404, { previewMode, noIndex: true });
        if (latest.gemini_file_name && latest.gemini_file_state) {
          return jsonResponse({ state: latest.gemini_file_state, uploadedBytes: latest.file_size_bytes },
            200, { previewMode, noIndex: true });
        }
        if (latest.status !== "media_uploaded") {
          return jsonResponse({ error: "draft_media_missing" }, 409, { previewMode, noIndex: true });
        }
        const result = await sendVideoToGemini({
          db: env.DB!, bucket: env.MEDIA_BUCKET, job: latest, key: mediaKey,
          apiKey: env.GEMINI_API_KEY, uploadBase: GEMINI_UPLOAD_BASE, fetchImpl,
        });
        if (!result.file) {
          return jsonResponse({ state: "UPLOADING", uploadedBytes: result.uploadedBytes },
            200, { previewMode, noIndex: true });
        }
        latest.gemini_file_name = result.file.name;
        latest.gemini_file_uri = result.file.uri;
        latest.gemini_file_state = result.file.state || "PROCESSING";
        if (providerDurationSeconds(result.file.videoMetadata?.videoDuration) > MAX_VIDEO_DURATION_S) {
          latest.gemini_file_state = "FAILED";
        }
        latest.status = latest.gemini_file_state === "ACTIVE" ? "gemini_active" :
          latest.gemini_file_state === "FAILED" ? "failed" : "gemini_processing";
        await writeJob(env.MEDIA_BUCKET, latest);
        await forgetTransfer(env.DB!, jobId, "gemini");
        return jsonResponse({
          ok: true, state: latest.gemini_file_state, uploadedBytes: result.uploadedBytes,
          job_status: latest.status, gemini_file_name: latest.gemini_file_name,
        }, 200, { previewMode, noIndex: true });
      } catch (error) {
        const failure = error instanceof MediaTransferError ? error : null;
        return jsonResponse({
          error: failure?.code || "gemini_transfer_interrupted",
          message: failure?.message || "The Gemini file transfer was interrupted. Retry to resume.",
        }, failure?.status || 503, { previewMode, noIndex: true });
      } finally {
        await releaseDistributedLock(env.DB!, key, lock).catch(() => {});
      }
    }

    if (sub === "gemini-status") {
      if (request.method !== "POST") {
        return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
      }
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
      const meta = (await stRes.json()) as { state?: string; uri?: string; videoMetadata?: { videoDuration?: string } };
      if (providerDurationSeconds(meta.videoMetadata?.videoDuration) > MAX_VIDEO_DURATION_S) meta.state = "FAILED";
      job.gemini_file_state = meta.state || "PROCESSING";
      if (meta.uri) job.gemini_file_uri = meta.uri;
      if (job.gemini_file_state === "ACTIVE") job.status = "gemini_active";
      else if (job.gemini_file_state === "FAILED") {
        job.status = "failed";
        job.error_message = "Gemini Files API failed to process this video.";
      }
      await writeJob(env.MEDIA_BUCKET, job);
      return jsonResponse({ state: job.gemini_file_state, job_status: job.status }, 200, {
        previewMode,
        noIndex: true,
      });
    }

    if (sub === "extract" && request.method === "POST") {
      const lockKey = `extract:${jobId}`;
      const lockToken = await acquireDistributedLock(env.DB!, lockKey, 900_000);
      if (!lockToken) {
        return jsonResponse({ error: "extraction_in_progress" }, 409, { previewMode, noIndex: true });
      }
      try {
        if (env.INFERENCE_ENABLED !== "true" || !env.GEMINI_API_KEY) {
          return jsonResponse({ error: "ingest_not_configured" }, 503, { previewMode, noIndex: true });
        }
        const extPool = await ensurePoolRow(env.DB!);
        if (extPool.inference_paused) {
          return jsonResponse(
            {
              error: "inference_paused",
              message:
                "Paid AI inference is temporarily paused by the administrator. Public browsing and video-guided practice remain available.",
            },
            503,
            { previewMode, noIndex: true },
          );
        }
        const latestJob = await readJob(env.MEDIA_BUCKET, jobId);
        if (!latestJob || !latestJob.gemini_file_uri || !latestJob.gemini_file_name ||
          latestJob.gemini_file_state !== "ACTIVE") {
          return jsonResponse({ error: "gemini_file_not_ready" }, 400, { previewMode, noIndex: true });
        }
        Object.assign(job, latestJob);
        const currentExtraLangs = countExtraStructuralTranslationLanguages(
          job.source_language,
          job.target_languages,
        );
        const currentEvidenceLangs = countEvidenceTranslationLanguages(
          job.source_language,
          job.target_languages,
        );
        const currentEstimate = estimateVideoExtractionCost({
          durationSeconds: job.duration_seconds,
          modelId: job.model_id,
          mediaResolution: job.media_resolution,
          fps: job.fps,
          includeAudio: job.audio_present,
          extraTargetLanguagesCount: currentExtraLangs,
          evidenceTranslationLanguagesCount: currentEvidenceLangs,
          includeTranscript: job.audio_present,
          transcriptTranslationLanguagesCount: currentEvidenceLangs,
        });
        const reservedUsd = Math.max(job.estimated_cost_usd, currentEstimate.total_estimated_cost_usd);
        job.estimated_cost_usd = reservedUsd;
        const reserveId = `res_ing_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
        const reservedMicros = usdToMicros(reservedUsd);
        const resv = await reserveBudgetAtomic(env.DB!, {
          reservationId: reserveId,
          googleSub: auth.user.google_sub,
          kind: "ingest",
          modelId: job.model_id,
          reservedMicros,
          durationSeconds: 300,
          packageId: job.package_id,
          note: `extract=${job.package_id}`,
        });
        if (!resv.ok) {
          return jsonResponse({ error: resv.code, message: resv.message }, resv.status, {
            previewMode,
            noIndex: true,
          });
        }

        const startedMs = Date.now();
        const primaryTarget = job.target_languages[0] || "en";
        const extraTargets = job.target_languages.slice(1).filter((l) => l !== primaryTarget);

        let totalIn = 0;
        let totalOut = 0;
        let totalThink = 0;
        let totalCostUsd = 0;
        let settled = false;
        const translationWarnings: string[] = [];
        const canReserveNextCall = (estimatedCallUsd: number): boolean =>
          usdToMicros(totalCostUsd + estimatedCallUsd) <= reservedMicros;

        try {
          job.status = "extracting";
          await writeJob(env.MEDIA_BUCKET, job);
          const mainCallEstimate = estimateVideoExtractionCost({
            durationSeconds: job.duration_seconds,
            modelId: job.model_id,
            mediaResolution: job.media_resolution,
            fps: job.fps,
            includeAudio: job.audio_present,
            extraTargetLanguagesCount: 0,
            evidenceTranslationLanguagesCount: 0,
            includeTranscript: false,
          });
          const transcriptionEstimate = job.audio_present
            ? estimateTranscriptionCallUsd(job.model_id, job.duration_seconds, true)
            : 0;
          let transcriptSourceLang = job.source_language !== "auto" ? job.source_language : "und";
          let transcriptArtifact: TranscriptArtifactRecord | null = null;
          if (job.audio_present) {
            if (!canReserveNextCall(transcriptionEstimate)) {
              await settleReservationAtomic(env.DB!, {
                reservationId: reserveId,
                actualMicros: 0,
                newStatus: "released",
                note: "extract_insufficient_reserved_budget_transcription",
              });
              settled = true;
              job.status = "failed";
              job.error_message = "Reserved budget does not cover the dedicated transcription call.";
              await writeJob(env.MEDIA_BUCKET, job);
              return jsonResponse(
                { error: "insufficient_reserved_budget", message: job.error_message },
                402,
                { previewMode, noIndex: true },
              );
            }
            totalCostUsd = round6(totalCostUsd + transcriptionEstimate);
            const transcription = await requestTranscription({
              fileUri: job.gemini_file_uri!,
              mimeType: job.mime_type === "video/quicktime" ? "video/mov" : job.mime_type,
              durationSeconds: job.duration_seconds,
              mediaId: job.media_id,
              sourceLanguageHint: job.source_language,
              domainContext: job.domain_context,
              modelId: job.model_id,
              apiKey: env.GEMINI_API_KEY,
              fetchImpl,
              apiBase: GEMINI_API_BASE,
              nowIso: new Date().toISOString(),
            });
            const transcriptionCostUsd = transcription.usageKnown
              ? computeActualExtractionCostUsd(
                  job.model_id,
                  transcription.usage.inputTokens,
                  transcription.usage.outputTokens,
                  transcription.usage.thinkingTokens,
                )
              : transcriptionEstimate;
            totalCostUsd = round6(totalCostUsd - transcriptionEstimate + transcriptionCostUsd);
            totalIn += transcription.usage.inputTokens;
            totalOut += transcription.usage.outputTokens;
            totalThink += transcription.usage.thinkingTokens;
            if (!transcription.ok || !transcription.compiled) {
              throw new Error(
                `Dedicated transcription failed: ${transcription.error || "unknown_error"}`,
              );
            }
            transcriptSourceLang = transcription.compiled.source_language || transcriptSourceLang;
            transcriptArtifact = buildTranscriptArtifact({
              mediaId: job.media_id,
              sourceLanguage: transcriptSourceLang,
              compiled: transcription.compiled,
              transcription: {
                model_id: job.model_id,
                prompt_version: TRANSCRIPTION_PROMPT_VERSION,
                created_at: transcription.createdAt,
                input_tokens: transcription.usage.inputTokens,
                output_tokens: transcription.usage.outputTokens,
                thinking_tokens: transcription.usage.thinkingTokens,
                estimated_cost_usd: transcriptionCostUsd,
                latency_ms: transcription.latencyMs,
              },
            });
          } else {
            transcriptArtifact = buildEmptyTranscriptArtifact({
              mediaId: job.media_id,
              sourceLanguage: job.source_language,
              modelId: job.model_id,
              createdAt: new Date().toISOString(),
              note: "No audio stream was declared for this recording; dedicated transcription was not run.",
            });
          }
          if (!canReserveNextCall(mainCallEstimate.total_estimated_cost_usd)) {
            await settleReservationAtomic(env.DB!, {
              reservationId: reserveId,
              actualMicros: usdToMicros(totalCostUsd),
              newStatus: totalCostUsd > 0 ? "settled" : "released",
              ...(totalCostUsd > 0
                ? { inputTokens: totalIn, outputTokens: totalOut, thinkingTokens: totalThink }
                : {}),
              note: "extract_insufficient_reserved_budget",
            });
            settled = true;
            job.status = "failed";
            job.error_message = "Reserved budget does not cover the extraction call.";
            await writeJob(env.MEDIA_BUCKET, job);
            return jsonResponse(
              { error: "insufficient_reserved_budget", message: job.error_message },
              402,
              { previewMode, noIndex: true },
            );
          }
          totalCostUsd = round6(totalCostUsd + mainCallEstimate.total_estimated_cost_usd);
          const prompt = buildPromptForJob(job, primaryTarget);
          const genRes = await fetchImpl(`${GEMINI_API_BASE}/models/${job.model_id}:generateContent`, {
            method: "POST",
            headers: { "x-goog-api-key": env.GEMINI_API_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      fileData: { fileUri: job.gemini_file_uri,
                      mimeType: job.mime_type === "video/quicktime" ? "video/mov" : job.mime_type },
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
                maxOutputTokens: mainCallEstimate.expected_output_tokens,
              },
            }),
          });
          if (!genRes.ok) {
            const errSnippet = (await genRes.text().catch(() => "")).slice(0, 320);
            job.status = "failed";
            job.error_message = `Gemini extraction failed (HTTP ${genRes.status}).`;
            await writeJob(env.MEDIA_BUCKET, job);
            const failedCostUsd = genRes.status === 400
              ? round6(totalCostUsd - mainCallEstimate.total_estimated_cost_usd)
              : totalCostUsd;
            await settleReservationAtomic(env.DB!, {
              reservationId: reserveId,
              actualMicros: failedCostUsd > 0 ? usdToMicros(failedCostUsd) : 0,
              newStatus: failedCostUsd > 0 ? "settled" : "released",
              ...(failedCostUsd > 0
                ? { inputTokens: totalIn, outputTokens: totalOut, thinkingTokens: totalThink }
                : {}),
              note: `extract_http_${genRes.status}`,
            });
            settled = true;
            return jsonResponse(
              { error: "gemini_extract_failed", status: genRes.status, detail: errSnippet },
              502,
              { previewMode, noIndex: true },
            );
          }

          const genData = (await genRes.json()) as Record<string, unknown>;
          const usage = extractUsageTokens(genData);
          const mainCost = genData.usageMetadata
            ? computeActualExtractionCostUsd(
                job.model_id,
                usage.inputTokens,
                usage.outputTokens,
                usage.thinkingTokens,
              )
            : mainCallEstimate.total_estimated_cost_usd;
          totalIn += usage.inputTokens;
          totalOut += usage.outputTokens;
          totalThink += usage.thinkingTokens;
          totalCostUsd = round6(totalCostUsd - mainCallEstimate.total_estimated_cost_usd + mainCost);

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

          const compiledSourceOverride = job.source_language !== "auto"
            ? job.source_language
            : (transcriptSourceLang && transcriptSourceLang !== "und"
                ? transcriptSourceLang
                : job.source_language);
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
              sourceLanguageOverride: compiledSourceOverride,
              targetLanguageOverride: primaryTarget,
            },
          );

          const detectedSrc = String(baseCompiled.knowledgePackage.source_language || "und");
          const extraBundles: ExtraTranslationBundle[] = [];
          const structuralCallEstimate = estimateStructuralTranslationCallUsd(job.model_id);
          for (const lang of extraTargets) {
            if (lang === detectedSrc) continue;
            if (!canReserveNextCall(structuralCallEstimate)) {
              translationWarnings.push(`insufficient_reserved_budget:structural:${lang}`);
              continue;
            }
            const txPrompt = buildExtraTranslationPrompt(baseCompiled.knowledgePackage, lang);
            let txRes: Response;
            try {
              txRes = await fetchImpl(`${GEMINI_API_BASE}/models/${job.model_id}:generateContent`, {
                method: "POST",
                headers: { "x-goog-api-key": env.GEMINI_API_KEY, "Content-Type": "application/json" },
                body: JSON.stringify({
                  contents: [{ role: "user", parts: [{ text: txPrompt }] }],
                  generationConfig: {
                    responseMimeType: "application/json",
                    responseSchema: EXTRA_TRANSLATION_RESPONSE_SCHEMA,
                    maxOutputTokens: STRUCTURAL_TRANSLATION_OUTPUT_TOKENS,
                  },
                }),
              });
            } catch {
              totalCostUsd += structuralCallEstimate;
              translationWarnings.push(`structural_translation_network_error:${lang}`);
              continue;
            }
            if (!txRes.ok) {
              if (txRes.status >= 500) totalCostUsd += structuralCallEstimate;
              translationWarnings.push(`structural_translation_http_${txRes.status}:${lang}`);
              continue;
            }
            let txData: Record<string, unknown>;
            try {
              txData = (await txRes.json()) as Record<string, unknown>;
            } catch {
              totalCostUsd += structuralCallEstimate;
              translationWarnings.push(`structural_translation_invalid_response:${lang}`);
              continue;
            }
            const txUsage = extractUsageTokens(txData);
            const txCost = txData.usageMetadata ? computeActualExtractionCostUsd(
              job.model_id,
              txUsage.inputTokens,
              txUsage.outputTokens,
              txUsage.thinkingTokens,
            ) : structuralCallEstimate;
            totalIn += txUsage.inputTokens;
            totalOut += txUsage.outputTokens;
            totalThink += txUsage.thinkingTokens;
            totalCostUsd = Number((totalCostUsd + txCost).toFixed(6));
            const txText = extractJsonText(txData).text;
            if (!txText) {
              translationWarnings.push(`structural_translation_empty_output:${lang}`);
              continue;
            }
            try {
              const parsedTx = JSON.parse(txText) as {
                task_title?: string;
                task_description?: string;
                items?: Array<{ kind?: string; id?: string; translated?: string }>;
              };
              extraBundles.push(parseExtraTranslationPayload(parsedTx, lang, job.model_id, nowIso));
            } catch {
              translationWarnings.push(`structural_translation_invalid_json:${lang}`);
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
                    estimated_cost_usd: totalCostUsd,
                    latency_ms: Date.now() - startedMs,
                    timestamp_utc: nowIso,
                  },
                  {
                    packageId: job.package_id,
                    sourceLanguageOverride: compiledSourceOverride,
                    targetLanguageOverride: primaryTarget,
                    extraTranslations: extraBundles,
                  },
                )
              : baseCompiled;

          // One-time persisted literal evidence/transcript translations for every
          // distinct target language selected at upload time (no per-visit cost).
          if (env.GEMINI_API_KEY && detectedSrc !== "und") {
            const viewEvidence = ((finalCompiled.appPackageView as Record<string, unknown>)
              .evidence_explorer || []) as Array<Record<string, unknown>>;
            const allTargets = [...new Set([primaryTarget, ...extraTargets])].filter(
              (lang) => lang && lang !== detectedSrc,
            );
            for (const lang of allTargets) {
              if (
                missingEvidenceTranslationIds(
                  viewEvidence as unknown as EvidenceForTranslation[],
                  lang,
                ).length === 0
              ) {
                continue;
              }
              const translationEvidence = viewEvidence as unknown as EvidenceForTranslation[];
              const translationItems = collectEvidenceTranslationInput(translationEvidence);
              if (translationItems.length === 0) continue;
              const evidenceCallEstimate = estimateEvidenceTranslationCallUsd(
                job.model_id,
                translationItems.length,
              );
              if (!canReserveNextCall(evidenceCallEstimate)) {
                translationWarnings.push(`insufficient_reserved_budget:evidence:${lang}`);
                continue;
              }
              const generated = await requestEvidenceTranslations({
                evidence: translationEvidence,
                targetLanguage: lang,
                modelId: job.model_id,
                apiKey: env.GEMINI_API_KEY,
                fetchImpl,
                apiBase: GEMINI_API_BASE,
                nowIso,
              });
              const txCost = generated.usageKnown ? computeActualExtractionCostUsd(
                job.model_id,
                generated.usage.inputTokens,
                generated.usage.outputTokens,
                generated.usage.thinkingTokens,
              ) : evidenceCallEstimate;
              totalIn += generated.usage.inputTokens;
              totalOut += generated.usage.outputTokens;
              totalThink += generated.usage.thinkingTokens;
              totalCostUsd = Number((totalCostUsd + txCost).toFixed(6));
              if (Object.keys(generated.entries).length > 0) {
                mergeEvidenceTranslationsIntoView(
                  finalCompiled.appPackageView as Record<string, unknown>,
                  generated.entries,
                  lang,
                );
                mergeEvidenceTranslationsIntoPackage(
                  finalCompiled.knowledgePackage as Record<string, unknown>,
                  generated.entries,
                  lang,
                );
              }
              if (!generated.ok || !generated.complete) {
                translationWarnings.push(
                  `evidence_translation_${generated.ok ? "incomplete" : "failed"}:${lang}${
                    generated.error ? `:${generated.error}` : ""
                  }`,
                );
              }
            }
          }

          // Dedicated transcript translations are metered separately from procedural evidence
          // translations and stored inside the transcript artifact.
          if (
            env.GEMINI_API_KEY &&
            transcriptArtifact &&
            transcriptArtifact.source_language !== "und" &&
            transcriptArtifact.segments.some((segment) => Boolean(segment.source_text?.trim()))
          ) {
            const transcriptTargets = [
              ...new Set([primaryTarget, ...extraTargets]),
            ].filter((lang) => lang && lang !== transcriptArtifact!.source_language);
            for (const lang of transcriptTargets) {
              if (transcriptArtifact.translation_runs.some((run) => run.language === lang)) continue;
              const transcriptCallEstimate = estimateTranscriptTranslationCallUsd(
                job.model_id,
                job.duration_seconds,
              );
              if (!canReserveNextCall(transcriptCallEstimate)) {
                translationWarnings.push(`insufficient_reserved_budget:transcript_translation:${lang}`);
                continue;
              }
              totalCostUsd = round6(totalCostUsd + transcriptCallEstimate);
              const generatedTranscript = await requestTranscriptTranslations({
                segments: transcriptArtifact.segments,
                targetLanguage: lang,
                modelId: job.model_id,
                apiKey: env.GEMINI_API_KEY,
                fetchImpl,
                apiBase: GEMINI_API_BASE,
                nowIso,
              });
              const transcriptTxCost = generatedTranscript.usageKnown
                ? computeActualExtractionCostUsd(
                    job.model_id,
                    generatedTranscript.usage.inputTokens,
                    generatedTranscript.usage.outputTokens,
                    generatedTranscript.usage.thinkingTokens,
                  )
                : transcriptCallEstimate;
              totalCostUsd = round6(totalCostUsd - transcriptCallEstimate + transcriptTxCost);
              totalIn += generatedTranscript.usage.inputTokens;
              totalOut += generatedTranscript.usage.outputTokens;
              totalThink += generatedTranscript.usage.thinkingTokens;
              if (Object.keys(generatedTranscript.entries).length > 0) {
                mergeTranscriptTranslations(transcriptArtifact, generatedTranscript.entries, lang);
              }
              transcriptArtifact.translation_runs.push({
                language: lang,
                inference: {
                  model_id: job.model_id,
                  prompt_version: TRANSCRIPT_TRANSLATION_PROMPT_VERSION,
                  created_at: generatedTranscript.createdAt,
                  input_tokens: generatedTranscript.usage.inputTokens,
                  output_tokens: generatedTranscript.usage.outputTokens,
                  thinking_tokens: generatedTranscript.usage.thinkingTokens,
                  estimated_cost_usd: transcriptTxCost,
                  latency_ms: generatedTranscript.latencyMs,
                },
              });
              if (!generatedTranscript.ok || !generatedTranscript.complete) {
                translationWarnings.push(
                  `transcript_translation_${generatedTranscript.ok ? "incomplete" : "failed"}:${lang}${
                    generatedTranscript.error ? `:${generatedTranscript.error}` : ""
                  }`,
                );
              }
            }
          }
          if (transcriptArtifact) {
            attachTranscriptToCompiled(
              finalCompiled.knowledgePackage as Record<string, unknown>,
              finalCompiled.appPackageView as Record<string, unknown>,
              finalCompiled.libraryEntry as Record<string, unknown>,
              transcriptArtifact,
            );
          }

          await settleReservationAtomic(env.DB!, {
            reservationId: reserveId,
            actualMicros: usdToMicros(totalCostUsd),
            newStatus: "settled",
            inputTokens: totalIn,
            outputTokens: totalOut,
            thinkingTokens: totalThink,
            note: `extract=${job.package_id} langs=${extraTargets.length + 1}`,
          });
          settled = true;
          job.translation_warnings =
            translationWarnings.length > 0 ? translationWarnings : undefined;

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
          if (transcriptArtifact) {
            await env.MEDIA_BUCKET.put(
              `drafts/${job.job_id}/transcript.json`,
              JSON.stringify(transcriptArtifact, null, 2) + "\n",
              { httpMetadata: { contentType: "application/json; charset=utf-8" } },
            );
          }

          job.status = "ready_for_review";
          job.actual_cost_usd = totalCostUsd;
          job.tokens = { input_tokens: totalIn, output_tokens: totalOut, thinking_tokens: totalThink };
          job.error_message = null;
          await writeJob(env.MEDIA_BUCKET, job);

          const refreshedUser = await getUserBySub(env.DB!, auth.user.google_sub);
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
                conservative_cost_usd: totalCostUsd,
                latency_ms: Date.now() - startedMs,
              },
              credits: refreshedUser ? formatUserCredits(refreshedUser) : null,
              counts: {
                actions: ((finalCompiled.appPackageView.procedure_outline as unknown[]) || []).length,
                evidence: ((finalCompiled.appPackageView.evidence_explorer as unknown[]) || []).length,
                uncertainties: ((finalCompiled.appPackageView.uncertainties as unknown[]) || []).length,
                languages: ((finalCompiled.appPackageView.languages as unknown[]) || []).length,
                transcript_segments: transcriptArtifact ? transcriptArtifact.segments.length : 0,
              },
            },
            200,
            { previewMode, noIndex: true },
          );
        } catch (err) {
          if (!settled) {
            await settleReservationAtomic(env.DB!, {
              reservationId: reserveId,
              actualMicros: usdToMicros(totalCostUsd),
              newStatus: totalCostUsd > 0 ? "settled" : "released",
              inputTokens: totalIn,
              outputTokens: totalOut,
              thinkingTokens: totalThink,
              note: "extract_exception",
            });
          }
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
      } finally {
        await releaseDistributedLock(env.DB!, lockKey, lockToken).catch(() => {});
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
      const body = (await request.json().catch(() => ({}))) as {
        visibility?: string;
        attribution_confirmed?: boolean;
      };
      const visibility: "private" | "public" = body.visibility === "public" ? "public" : "private";
      if (visibility === "public" && !body.attribution_confirmed) {
        return jsonResponse(
          {
            error: "attribution_confirmation_required",
            message: "Confirm creator attribution and licensing before publishing publicly.",
          },
          400,
          { previewMode, noIndex: true },
        );
      }

      const [mediaObj, pkgObj, viewObj, entryObj, transcriptObj] = await Promise.all([
        env.MEDIA_BUCKET.get(mediaKey),
        env.MEDIA_BUCKET.get(`drafts/${job.job_id}/package.json`),
        env.MEDIA_BUCKET.get(`drafts/${job.job_id}/view.json`),
        env.MEDIA_BUCKET.get(`drafts/${job.job_id}/entry.json`),
        env.MEDIA_BUCKET.get(`drafts/${job.job_id}/transcript.json`),
      ]);
      if (!mediaObj?.body || !pkgObj || !viewObj || !entryObj) {
        return jsonResponse({ error: "draft_artifacts_incomplete" }, 409, { previewMode, noIndex: true });
      }

      const r2MediaKey =
        visibility === "public"
          ? `media/${job.media_id}.${videoExtension(job.mime_type)}`
          : `user-media/${job.owner_sub}/${job.media_id}.${videoExtension(job.mime_type)}`;
      const r2PkgKey =
        visibility === "public"
          ? `packages/${job.package_id}.package.json`
          : `user-packages/${job.owner_sub}/${job.package_id}.package.json`;
      const r2ViewKey =
        visibility === "public"
          ? `packages/${job.package_id}.view.json`
          : `user-packages/${job.owner_sub}/${job.package_id}.view.json`;

      const entryObjParsed = JSON.parse(await entryObj.text()) as Record<string, unknown>;
      entryObjParsed.visibility = visibility;
      entryObjParsed.owner_sub = job.owner_sub;
      entryObjParsed.source_kind =
        visibility === "public" ? "published_extraction" : "user_private_extraction";

      await env.MEDIA_BUCKET.put(r2MediaKey, mediaObj.body, {
        httpMetadata: { contentType: job.mime_type },
      });
      await env.MEDIA_BUCKET.put(r2PkgKey, await pkgObj.text(), {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
      await env.MEDIA_BUCKET.put(r2ViewKey, await viewObj.text(), {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
      if (transcriptObj && visibility === "public") {
        await env.MEDIA_BUCKET.put(
          `packages/${job.package_id}.transcript.json`,
          await transcriptObj.text(),
          { httpMetadata: { contentType: "application/json; charset=utf-8" } },
        );
      }

      const nowMs = Date.now();
      await insertUserPackage(env.DB!, {
        package_id: job.package_id,
        owner_sub: job.owner_sub,
        media_id: job.media_id,
        file_ext: job.file_ext,
        mime_type: job.mime_type,
        visibility,
        title: job.title,
        description: job.description,
        creator: job.creator,
        license_id: job.license_id,
        license_url: job.license_url,
        attribution_confirmed: body.attribution_confirmed ? 1 : 0,
        r2_view_key: r2ViewKey,
        r2_package_key: r2PkgKey,
        r2_media_key: r2MediaKey,
        entry_json: JSON.stringify(entryObjParsed),
        created_at_ms: nowMs,
        updated_at_ms: nowMs,
        published_at_ms: visibility === "public" ? nowMs : null,
      });

      await env.MEDIA_BUCKET.delete([
        mediaKey,
        `drafts/${job.job_id}/package.json`,
        `drafts/${job.job_id}/view.json`,
        `drafts/${job.job_id}/entry.json`,
        `drafts/${job.job_id}/audit.json`,
        `drafts/${job.job_id}/transcript.json`,
        `drafts/${job.job_id}/job.json`,
      ]);

      return jsonResponse(
        {
          ok: true,
          package_id: job.package_id,
          media_id: job.media_id,
          visibility,
          explore_url: `/explore/${encodeURIComponent(job.package_id)}/?saved=1&vis=${visibility}`,
          practice_url: `/learn/${encodeURIComponent(job.package_id)}/`,
        },
        200,
        { previewMode, noIndex: true },
      );
    }

    if (sub === "" && request.method === "DELETE") {
      const uploadKey = `media-upload:${jobId}`;
      const geminiKey = `gemini-upload:${jobId}`;
      const uploadLock = await acquireDistributedLock(env.DB!, uploadKey, 180_000);
      if (!uploadLock) return jsonResponse({ error: "transfer_in_progress" }, 409, { previewMode, noIndex: true });
      let geminiLock: string | null = null;
      try {
        geminiLock = await acquireDistributedLock(env.DB!, geminiKey, 180_000);
        if (!geminiLock) return jsonResponse({ error: "transfer_in_progress" }, 409, { previewMode, noIndex: true });
        const latest = await readJob(env.MEDIA_BUCKET, jobId);
        if (latest?.status === "extracting") {
          return jsonResponse({ error: "extraction_in_progress" }, 409, { previewMode, noIndex: true });
        }
        await abortMediaParts(env.DB!, env.MEDIA_BUCKET, jobId, mediaKey);
        await abortGeminiTransfer(env.DB!, jobId, GEMINI_UPLOAD_BASE, fetchImpl);
        if (latest?.gemini_file_name && env.GEMINI_API_KEY) {
          await fetchImpl(`${GEMINI_API_BASE}/${latest?.gemini_file_name}`, {
            method: "DELETE",
            headers: { "x-goog-api-key": env.GEMINI_API_KEY },
          }).catch(() => {});
        }
        await env.MEDIA_BUCKET.delete([
          mediaKey,
          `drafts/${job.job_id}/package.json`,
          `drafts/${job.job_id}/view.json`,
          `drafts/${job.job_id}/entry.json`,
          `drafts/${job.job_id}/audit.json`,
          `drafts/${job.job_id}/transcript.json`,
          `drafts/${job.job_id}/job.json`,
        ]);
        return jsonResponse({ ok: true, deleted_job_id: job.job_id }, 200, {
          previewMode,
          noIndex: true,
        });
      } finally {
        if (geminiLock) await releaseDistributedLock(env.DB!, geminiKey, geminiLock).catch(() => {});
        await releaseDistributedLock(env.DB!, uploadKey, uploadLock).catch(() => {});
      }
    }

    return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
  }

  // ---------- Gemini Live Sessions (Google-authenticated, D1 atomic budgets & concurrency) ----------
  if (path === "/api/live/sessions") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    if (env.INFERENCE_ENABLED !== "true" || !env.GEMINI_API_KEY) {
      return jsonResponse(
        { error: "live_inference_disabled", message: "Live coaching is currently disabled." },
        503,
        { previewMode, noIndex: true },
      );
    }
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode);
    if (!auth.ok) return auth.res;

    let payload: Record<string, unknown>;
    try {
      payload = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: "invalid_json" }, 400, { previewMode, noIndex: true });
    }
    const packageId = typeof payload.package_id === "string" ? payload.package_id : "";
    const actionId = typeof payload.action_id === "string" ? payload.action_id : "";
    const model = typeof payload.model === "string" ? payload.model : "gemini-live-1";
    const pool = await ensurePoolRow(env.DB!);
    if (pool.inference_paused) {
      return jsonResponse(
        {
          error: "inference_paused",
          message:
            "Paid AI inference is temporarily paused by the administrator. Public browsing and video-guided practice remain available.",
        },
        503,
        { previewMode, noIndex: true },
      );
    }
    const reqDur =
      typeof payload.max_duration_seconds === "number"
        ? payload.max_duration_seconds
        : pool.live_session_duration_s;
    const maxDurationS = Math.min(Math.max(15, Math.round(reqDur)), pool.live_session_duration_s);
    const systemInstruction =
      typeof payload.system_instruction === "string" ? payload.system_instruction.slice(0, 4500) : "";
    const tools = Array.isArray(payload.tools) ? payload.tools.slice(0, 6) : [];

    if (!SLUG_RE.test(packageId) || !SLUG_RE.test(actionId)) {
      return jsonResponse({ error: "invalid_package_or_action_id" }, 400, {
        previewMode,
        noIndex: true,
      });
    }
    if (!LIVE_MODEL_ALLOWLIST.has(model)) {
      return jsonResponse({ error: "model_not_allowlisted" }, 400, { previewMode, noIndex: true });
    }

    const sessionId = `sess_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const reservedMicros = estimateLiveMicros(model, maxDurationS);
    const resv = await reserveBudgetAtomic(env.DB!, {
      reservationId: sessionId,
      googleSub: auth.user.google_sub,
      kind: "live",
      modelId: model,
      reservedMicros,
      durationSeconds: maxDurationS,
      packageId,
      actionId,
      note: `live_session pkg=${packageId}`,
    });
    if (!resv.ok) {
      return jsonResponse({ error: resv.code, message: resv.message }, resv.status, {
        previewMode,
        noIndex: true,
      });
    }

    const createRes = await fetchImpl(`${GEMINI_API_BASE}/interactions`, {
      method: "POST",
      headers: { "x-goog-api-key": env.GEMINI_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        store: false,
        system_instruction: systemInstruction,
        generation_config: { thinking_level: "low" },
        ...(tools.length > 0 ? { tools } : {}),
      }),
    }).catch(() => null);

    if (!createRes || !createRes.ok) {
      await settleReservationAtomic(env.DB!, {
        reservationId: sessionId,
        actualMicros: 0,
        newStatus: "released",
        note: `upstream_create_failed_${createRes?.status ?? "net"}`,
      });
      return jsonResponse(
        { error: "upstream_create_failed", status: createRes?.status ?? 0 },
        502,
        { previewMode, noIndex: true },
      );
    }

    const created = (await createRes.json()) as { id?: string };
    if (!created.id) {
      await settleReservationAtomic(env.DB!, {
        reservationId: sessionId,
        actualMicros: 0,
        newStatus: "released",
        note: "upstream_missing_id",
      });
      return jsonResponse({ error: "upstream_missing_interaction_id" }, 502, {
        previewMode,
        noIndex: true,
      });
    }
    await attachInteractionToReservation(env.DB!, sessionId, created.id);

    const tokRes = await fetchImpl(`${GEMINI_API_BASE}/interactions/${created.id}/auth_tokens`, {
      method: "POST",
      headers: { "x-goog-api-key": env.GEMINI_API_KEY, "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => null);

    if (!tokRes || !tokRes.ok) {
      await fetchImpl(`${GEMINI_API_BASE}/interactions/${created.id}`, {
        method: "DELETE",
        headers: { "x-goog-api-key": env.GEMINI_API_KEY },
      }).catch(() => {});
      await settleReservationAtomic(env.DB!, {
        reservationId: sessionId,
        actualMicros: 0,
        newStatus: "released",
        note: `upstream_token_failed_${tokRes?.status ?? "net"}`,
      });
      return jsonResponse(
        { error: "upstream_token_failed", status: tokRes?.status ?? 0 },
        502,
        { previewMode, noIndex: true },
      );
    }
    const tokData = (await tokRes.json()) as { auth_token?: string; expires_at?: string };
    if (!tokData.auth_token) {
      await settleReservationAtomic(env.DB!, {
        reservationId: sessionId,
        actualMicros: 0,
        newStatus: "released",
        note: "upstream_missing_token",
      });
      return jsonResponse({ error: "upstream_missing_token" }, 502, { previewMode, noIndex: true });
    }

    const refreshed = await getUserBySub(env.DB!, auth.user.google_sub);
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
        reserved_cost_usd: Number((reservedMicros / 1_000_000).toFixed(6)),
        credits: refreshed ? formatUserCredits(refreshed) : null,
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
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode);
    if (!auth.ok) return auth.res;
    const sessionId = terminateMatch[1];
    const row = await getReservation(env.DB!, sessionId);
    if (
      !row ||
      (row.google_sub !== auth.user.google_sub && !isConfiguredAdmin(auth.user, env, auth.via))
    ) {
      return jsonResponse({ error: "session_not_found" }, 404, { previewMode, noIndex: true });
    }
    const terminated = await terminateLiveSessionRecord(env, sessionId, fetchImpl, "terminated");
    if (!terminated.ok) {
      return jsonResponse({ error: "session_not_found" }, 404, { previewMode, noIndex: true });
    }
    return jsonResponse(terminated.payload, 200, { previewMode, noIndex: true });
  }

  // ---------- Public & Personal Knowledge Packages API ----------
  if (path === "/api/packages" || path === "/api/packages/") {
    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    const publicList: Array<Record<string, unknown>> = [];
    if (env.MEDIA_BUCKET) {
      const obj = await env.MEDIA_BUCKET.get(PACKAGES_INDEX_KEY);
      if (obj) {
        const parsed = JSON.parse(await obj.text()) as { packages?: Array<Record<string, unknown>> };
        publicList.push(...(parsed.packages || []));
      }
    } else {
      const pkgs = parseJsonMap<Record<string, unknown>>(env.KNOWLEDGE_PACKAGES_JSON);
      publicList.push(...Object.values(pkgs));
    }

    const myPackages: Array<Record<string, unknown>> = [];
    if (env.DB) {
      const seenPublic = new Set(publicList.map((p) => String(p.package_id || "")));
      for (const row of await listPublicUserPackages(env.DB)) {
        if (!seenPublic.has(row.package_id)) {
          try {
            const parsed = JSON.parse(row.entry_json) as Record<string, unknown>;
            publicList.push({ ...parsed, visibility: "public", is_user_package: true });
            seenPublic.add(row.package_id);
          } catch {
            // Skip malformed entry.
          }
        }
      }
      const auth = await resolveAuthenticatedUser(request, env);
      if (auth) {
        for (const row of await listOwnerUserPackages(env.DB, auth.user.google_sub)) {
          try {
            const parsed = JSON.parse(row.entry_json) as Record<string, unknown>;
            myPackages.push({
              ...parsed,
              visibility: row.visibility,
              is_owner: true,
              is_user_package: true,
            });
          } catch {
            // Skip malformed entry.
          }
        }
      }
    }

    return jsonResponse(
      { packages: publicList, my_packages: myPackages },
      200,
      { previewMode, noIndex: true },
    );
  }

  const visMatch = /^\/api\/packages\/([a-z0-9][a-z0-9_-]{2,80})\/visibility$/.exec(path);
  if (visMatch && request.method === "PATCH") {
    const slug = visMatch[1];
    const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode);
    if (!auth.ok) return auth.res;
    if (PROTECTED_CORE_PACKAGES.has(slug)) {
      return jsonResponse({ error: "core_package_protected" }, 403, { previewMode, noIndex: true });
    }
    if (!env.MEDIA_BUCKET || !env.DB) {
      return jsonResponse({ error: "storage_unavailable" }, 503, { previewMode, noIndex: true });
    }
    const row = await getUserPackage(env.DB, slug);
    if (!row || (row.owner_sub !== auth.user.google_sub && !auth.user.is_owner)) {
      return jsonResponse({ error: "package_not_found" }, 404, { previewMode, noIndex: true });
    }
    const body = (await request.json().catch(() => ({}))) as {
      visibility?: string;
      attribution_confirmed?: boolean;
    };
    const nextVis: "private" | "public" = body.visibility === "public" ? "public" : "private";
    if (nextVis === "public" && !body.attribution_confirmed && !row.attribution_confirmed) {
      return jsonResponse(
        { error: "attribution_confirmation_required", message: "Confirm attribution & license to publish." },
        400,
        { previewMode, noIndex: true },
      );
    }
    if (nextVis !== row.visibility) {
      const nextMediaKey =
        nextVis === "public"
          ? `media/${row.media_id}.${videoExtension(row.mime_type)}`
          : `user-media/${row.owner_sub}/${row.media_id}.${videoExtension(row.mime_type)}`;
      const nextPkgKey =
        nextVis === "public"
          ? `packages/${row.package_id}.package.json`
          : `user-packages/${row.owner_sub}/${row.package_id}.package.json`;
      const nextViewKey =
        nextVis === "public"
          ? `packages/${row.package_id}.view.json`
          : `user-packages/${row.owner_sub}/${row.package_id}.view.json`;

      await copyR2Object(env.MEDIA_BUCKET, row.r2_media_key, nextMediaKey, row.mime_type);
      await copyR2Object(env.MEDIA_BUCKET, row.r2_package_key, nextPkgKey, "application/json; charset=utf-8");
      await copyR2Object(env.MEDIA_BUCKET, row.r2_view_key, nextViewKey, "application/json; charset=utf-8");

      const entry = JSON.parse(row.entry_json) as Record<string, unknown>;
      entry.visibility = nextVis;
      entry.source_kind =
        nextVis === "public" ? "published_extraction" : "user_private_extraction";
      await updateUserPackageVisibility(env.DB, {
        packageId: row.package_id,
        visibility: nextVis,
        attributionConfirmed: Boolean(body.attribution_confirmed || row.attribution_confirmed),
        r2ViewKey: nextViewKey,
        r2PackageKey: nextPkgKey,
        r2MediaKey: nextMediaKey,
        entryJson: JSON.stringify(entry),
      });
    }
    return jsonResponse({ ok: true, package_id: slug, visibility: nextVis }, 200, {
      previewMode,
      noIndex: true,
    });
  }

  // Persisted literal evidence/transcript translations.
  // GET is strictly read-only: it returns cached translations or an honest
  // unavailable response and never calls Gemini or mutates R2/D1.
  // POST is owner-authenticated + CSRF-protected, reserves D1 budget, accounts
  // actual usage, settles atomically, and is single-flight/lock-protected.
  const evidenceTxMatch =
    /^\/api\/packages\/([a-z0-9][a-z0-9_-]{2,80})\/evidence-translations\/([A-Za-z0-9-]{2,16})$/.exec(path);
  if (evidenceTxMatch) {
    const slug = evidenceTxMatch[1];
    const lang = evidenceTxMatch[2];

    if (request.method === "GET") {
      if (!env.MEDIA_BUCKET) {
        return jsonResponse({ error: "media_bucket_unavailable" }, 503, { previewMode, noIndex: true });
      }
      const userPkg = env.DB && env.MEDIA_BUCKET ? await getUserPackage(env.DB, slug) : null;
      if (userPkg?.visibility === "private" && !isOwnerBearerValid(request, env)) {
        const auth = await resolveAuthenticatedUser(request, env);
        if (!auth || (auth.user.google_sub !== userPkg.owner_sub && !auth.user.is_owner)) {
          return jsonResponse({ error: "package_not_found", package_id: slug }, 404, {
            previewMode,
            noIndex: true,
          });
        }
      }
      const viewKey = userPkg ? userPkg.r2_view_key : `packages/${slug}.view.json`;
      const viewObj = await env.MEDIA_BUCKET.get(viewKey);
      if (!viewObj) {
        return jsonResponse({ error: "package_not_found", package_id: slug }, 404, {
          previewMode,
          noIndex: true,
        });
      }
      const view = JSON.parse(await viewObj.text()) as Record<string, unknown>;
      const languages = (view.languages || []) as Array<{ code?: string; is_source?: boolean }>;
      const title = (view.title || {}) as { source_language?: string };
      const sourceLang =
        languages.find((l) => l.is_source)?.code || title.source_language || "und";
      if (!languages.some((l) => l.code === lang)) {
        return jsonResponse(
          { error: "unsupported_language", message: `Language '${lang}' is not listed on this package.` },
          400,
          { previewMode, noIndex: true },
        );
      }
      if (lang === sourceLang) {
        return jsonResponse(
          { error: "source_language_not_translatable", language: lang },
          400,
          { previewMode, noIndex: true },
        );
      }
      const evidenceForTx = ((view.evidence_explorer || []) as Array<Record<string, unknown>>) as unknown as Array<
        EvidenceForTranslation & { translations?: Record<string, EvidenceTranslationEntry> }
      >;
      const translations = collectEvidenceTranslations(evidenceForTx, lang);
      if (!evidenceForTx.some((ev) => evidenceHasSpokenTranscript(ev))) {
        return jsonResponse(
          { language: lang, translations, complete: true, skipped: "no_spoken_transcript" },
          200,
          { previewMode, noIndex: true },
        );
      }
      const missing = missingEvidenceTranslationIds(evidenceForTx, lang);
      const complete = missing.length === 0;
      return jsonResponse(
        {
          language: lang,
          translations,
          complete,
          unavailable: !complete,
          ...(complete ? {} : { missing_ids: missing }),
        },
        200,
        { previewMode, noIndex: true },
      );
    }

    if (request.method === "POST") {
      const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode, {
        requireAdmin: true,
      });
      if (!auth.ok) return auth.res;
      if (!env.MEDIA_BUCKET || !env.DB) {
        return jsonResponse({ error: "storage_unavailable" }, 503, { previewMode, noIndex: true });
      }
      const flightKey = `${slug}:${lang}`;
      let flight = evidenceTranslationInFlight.get(flightKey);
      let joined = false;
      if (flight) {
        joined = true;
      } else {
        flight = (async (): Promise<{ status: number; body: Record<string, unknown> }> => {
          const lockKey = `txlock:${slug}`;
          const lockToken = await acquireDistributedLock(env.DB!, lockKey, 180_000);
          if (!lockToken) {
            return {
              status: 409,
              body: {
                error: "translation_in_progress",
                message: "Another translation generation is already running for this package.",
                language: lang,
              },
            };
          }
          let reservationId: string | null = null;
          let actualMicros = 0;
          let translationUsage = { inputTokens: 0, outputTokens: 0, thinkingTokens: 0 };
          try {
            const userPkgNow = await getUserPackage(env.DB!, slug);
            const viewKey = userPkgNow ? userPkgNow.r2_view_key : `packages/${slug}.view.json`;
            const packageKey = userPkgNow
              ? userPkgNow.r2_package_key
              : `packages/${slug}.package.json`;
            const viewObj = await env.MEDIA_BUCKET!.get(viewKey);
            if (!viewObj) {
              return {
                status: 404,
                body: { error: "package_not_found", package_id: slug },
              };
            }
            const view = JSON.parse(await viewObj.text()) as Record<string, unknown>;
            const languages = (view.languages || []) as Array<{ code?: string; is_source?: boolean }>;
            const title = (view.title || {}) as { source_language?: string };
            const sourceLang =
              languages.find((l) => l.is_source)?.code || title.source_language || "und";
            if (!languages.some((l) => l.code === lang)) {
              return {
                status: 400,
                body: {
                  error: "unsupported_language",
                  message: `Language '${lang}' is not listed on this package.`,
                },
              };
            }
            if (lang === sourceLang) {
              return {
                status: 400,
                body: { error: "source_language_not_translatable", language: lang },
              };
            }
            const evidence = (view.evidence_explorer || []) as Array<Record<string, unknown>>;
            const evidenceForTx = evidence as unknown as Array<
              EvidenceForTranslation & { translations?: Record<string, EvidenceTranslationEntry> }
            >;
            let translations = collectEvidenceTranslations(evidenceForTx, lang);
            if (!evidenceForTx.some((ev) => evidenceHasSpokenTranscript(ev))) {
              return {
                status: 200,
                body: {
                  language: lang,
                  translations,
                  complete: true,
                  skipped: "no_spoken_transcript",
                },
              };
            }
            const missing = missingEvidenceTranslationIds(evidenceForTx, lang);
            if (missing.length === 0) {
              return {
                status: 200,
                body: { language: lang, translations, complete: true, cached: true },
              };
            }
            if (env.INFERENCE_ENABLED !== "true" || !env.GEMINI_API_KEY) {
              return {
                status: 503,
                body: {
                  error: "evidence_translation_unavailable",
                  message: "Translation generation requires enabled Gemini inference.",
                  missing_ids: missing,
                },
              };
            }
            const missingSet = new Set(missing);
            const subset = evidence.filter((ev) => missingSet.has(String(ev.evidence_id)));
            const onlySpokenOrVisual = subset.filter(
              (ev) =>
                evidenceHasSpokenTranscript(ev as unknown as EvidenceForTranslation) ||
                Boolean(String(ev.visual_observation || "").trim()),
            );
            const items = collectEvidenceTranslationInput(
              onlySpokenOrVisual as unknown as EvidenceForTranslation[],
            );
            if (items.length === 0) {
              return {
                status: 200,
                body: {
                  language: lang,
                  translations,
                  complete: false,
                  unavailable: true,
                  missing_ids: missing,
                },
              };
            }
            const modelId = "gemini-3.8-flash" as ExtractionModelId;
            const estimatedCallUsd = estimateEvidenceTranslationCallUsd(modelId, items.length);
            const candidateId = `res_tx_${crypto.randomUUID().replaceAll("-", "").slice(0, 14)}`;
            const resv = await reserveBudgetAtomic(env.DB!, {
              reservationId: candidateId,
              googleSub: auth.user.google_sub,
              kind: "ingest",
              modelId,
              reservedMicros: usdToMicros(estimatedCallUsd),
              durationSeconds: 180,
              packageId: slug,
              note: `evidence_translation=${slug}:${lang}`,
            });
            if (!resv.ok) {
              return {
                status: resv.status,
                body: { error: resv.code, message: resv.message, language: lang },
              };
            }
            reservationId = candidateId;
            actualMicros = usdToMicros(estimatedCallUsd);
            const generated = await requestEvidenceTranslations({
              evidence: onlySpokenOrVisual as unknown as EvidenceForTranslation[],
              targetLanguage: lang,
              modelId,
              apiKey: env.GEMINI_API_KEY,
              fetchImpl,
              apiBase: GEMINI_API_BASE,
              nowIso: new Date().toISOString(),
            });
            translationUsage = generated.usage;
            const actualCostUsd = generated.usageKnown ? computeActualExtractionCostUsd(
              modelId,
              generated.usage.inputTokens,
              generated.usage.outputTokens,
              generated.usage.thinkingTokens,
            ) : estimatedCallUsd;
            actualMicros = usdToMicros(actualCostUsd);
            await settleReservationAtomic(env.DB!, {
              reservationId,
              actualMicros,
              newStatus: actualMicros > 0 ? "settled" : "released",
              inputTokens: generated.usage.inputTokens,
              outputTokens: generated.usage.outputTokens,
              thinkingTokens: generated.usage.thinkingTokens,
              note: `evidence_translation=${slug}:${lang} ok=${generated.ok} complete=${generated.complete}${
                generated.error ? ` error=${generated.error}` : ""
              }`,
            });
            reservationId = null;
            if (Object.keys(generated.entries).length > 0) {
              // Re-read the latest objects before merging so concurrent package
              // edits are never overwritten by a stale snapshot.
              const latestViewObj = await env.MEDIA_BUCKET!.get(viewKey);
              if (latestViewObj) {
                const latestView = JSON.parse(await latestViewObj.text()) as Record<string, unknown>;
                mergeEvidenceTranslationsIntoView(latestView, generated.entries, lang);
                await env.MEDIA_BUCKET!.put(
                  viewKey,
                  JSON.stringify(latestView, null, 2) + "\n",
                  { httpMetadata: { contentType: "application/json; charset=utf-8" } },
                );
              }
              const latestPkgObj = await env.MEDIA_BUCKET!.get(packageKey);
              if (latestPkgObj) {
                const latestPkg = JSON.parse(await latestPkgObj.text()) as Record<string, unknown>;
                mergeEvidenceTranslationsIntoPackage(latestPkg, generated.entries, lang);
                await env.MEDIA_BUCKET!.put(
                  packageKey,
                  JSON.stringify(latestPkg, null, 2) + "\n",
                  { httpMetadata: { contentType: "application/json; charset=utf-8" } },
                );
              }
              const refreshViewObj = await env.MEDIA_BUCKET!.get(viewKey);
              if (refreshViewObj) {
                const refreshView = JSON.parse(await refreshViewObj.text()) as Record<string, unknown>;
                const refreshEvidence = ((refreshView.evidence_explorer || []) as Array<
                  Record<string, unknown>
                >) as unknown as Array<
                  EvidenceForTranslation & {
                    translations?: Record<string, EvidenceTranslationEntry>;
                  }
                >;
                translations = collectEvidenceTranslations(refreshEvidence, lang);
                const remaining = missingEvidenceTranslationIds(refreshEvidence, lang);
                const complete = remaining.length === 0;
                if (!generated.ok) {
                  return {
                    status: 502,
                    body: {
                      error: "evidence_translation_failed",
                      detail: generated.error || "unknown_error",
                      language: lang,
                      translations,
                      complete,
                      unavailable: !complete,
                      usage: generated.usage,
                      cost_usd: actualCostUsd,
                    },
                  };
                }
                return {
                  status: 200,
                  body: {
                    language: lang,
                    translations,
                    complete,
                    unavailable: !complete,
                    ...(complete ? {} : { missing_ids: remaining }),
                    generated: true,
                    usage: generated.usage,
                    cost_usd: actualCostUsd,
                  },
                };
              }
            }
            if (!generated.ok) {
              return {
                status: 502,
                body: {
                  error: "evidence_translation_failed",
                  detail: generated.error || "unknown_error",
                  language: lang,
                  translations,
                  complete: false,
                  unavailable: true,
                  missing_ids: missing,
                  usage: generated.usage,
                  cost_usd: actualCostUsd,
                },
              };
            }
            return {
              status: 200,
              body: {
                language: lang,
                translations,
                complete: generated.complete,
                unavailable: !generated.complete,
                ...(generated.complete ? {} : { missing_ids: missing }),
                generated: true,
                usage: generated.usage,
                cost_usd: actualCostUsd,
              },
            };
          } catch (err) {
            if (reservationId) {
              await settleReservationAtomic(env.DB!, {
                reservationId,
                actualMicros,
                newStatus: actualMicros > 0 ? "settled" : "released",
                inputTokens: translationUsage.inputTokens,
                outputTokens: translationUsage.outputTokens,
                thinkingTokens: translationUsage.thinkingTokens,
                note: "evidence_translation_exception",
              }).catch(() => {});
            }
            return {
              status: 502,
              body: {
                error: "evidence_translation_failed",
                detail: err instanceof Error ? err.message : "Translation request failed.",
              },
            };
          } finally {
            await releaseDistributedLock(env.DB!, lockKey, lockToken).catch(() => {});
          }
        })();
        evidenceTranslationInFlight.set(flightKey, flight);
        void flight.then(
          () => {
            if (evidenceTranslationInFlight.get(flightKey) === flight) {
              evidenceTranslationInFlight.delete(flightKey);
            }
          },
          () => {
            if (evidenceTranslationInFlight.get(flightKey) === flight) {
              evidenceTranslationInFlight.delete(flightKey);
            }
          },
        );
      }
      const result = await flight;
      return jsonResponse(
        joined ? { ...result.body, deduplicated: true } : result.body,
        result.status,
        { previewMode, noIndex: true },
      );
    }

    return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
  }

  if (path.startsWith("/api/packages/")) {
    const slug = decodeURIComponent(path.slice("/api/packages/".length)).replace(/\/$/, "");
    if (!SLUG_RE.test(slug)) {
      return jsonResponse({ error: "invalid_package_id" }, 400, { previewMode, noIndex: true });
    }
    if (request.method === "DELETE") {
      const auth = await requireAuthenticatedUser(request, env, url.origin, previewMode);
      if (!auth.ok) return auth.res;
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
      const userPkg = env.DB ? await getUserPackage(env.DB, slug) : null;
      if (userPkg) {
        if (userPkg.owner_sub !== auth.user.google_sub && !auth.user.is_owner) {
          return jsonResponse({ error: "package_not_found" }, 404, { previewMode, noIndex: true });
        }
        await env.MEDIA_BUCKET.delete([userPkg.r2_view_key, userPkg.r2_package_key, userPkg.r2_media_key]);
        await deleteUserPackage(env.DB!, slug);
        return jsonResponse({ ok: true, deleted_package_id: slug }, 200, { previewMode, noIndex: true });
      }
      if (!auth.user.is_owner) {
        return jsonResponse({ error: "package_not_found" }, 404, { previewMode, noIndex: true });
      }
      const viewObj = await env.MEDIA_BUCKET.get(`packages/${slug}.view.json`);
      if (!viewObj) {
        return jsonResponse({ error: "package_not_found", package_id: slug }, 404, {
          previewMode,
          noIndex: true,
        });
      }
      const viewJson = JSON.parse(await viewObj.text()) as { source_media?: Array<{ media_id?: string }> };
      const keysToDelete = [
        `packages/${slug}.view.json`,
        `packages/${slug}.package.json`,
        `packages/${slug}.transcript.json`,
      ];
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
        await env.MEDIA_BUCKET.put(PACKAGES_INDEX_KEY, JSON.stringify({ packages: filtered }, null, 2) + "\n", {
          httpMetadata: { contentType: "application/json; charset=utf-8" },
        });
      }
      return jsonResponse({ ok: true, deleted_package_id: slug }, 200, { previewMode, noIndex: true });
    }

    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    if (env.DB && env.MEDIA_BUCKET) {
      const userPkg = await getUserPackage(env.DB, slug);
      if (userPkg) {
        if (userPkg.visibility === "private") {
          const auth = await resolveAuthenticatedUser(request, env);
          if (!auth || (auth.user.google_sub !== userPkg.owner_sub && !auth.user.is_owner)) {
            return jsonResponse({ error: "package_not_found", package_id: slug }, 404, {
              previewMode,
              noIndex: true,
            });
          }
        }
        const obj = await env.MEDIA_BUCKET.get(userPkg.r2_view_key);
        if (obj) {
          const viewData = JSON.parse(await obj.text()) as Record<string, unknown>;
          return jsonResponse(
            { ...viewData, visibility: userPkg.visibility },
            200,
            { previewMode, noIndex: userPkg.visibility === "private" },
          );
        }
      }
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
    return jsonResponse({ manifests: Object.values(manifests) }, 200, { previewMode, noIndex: true });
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

  const isAdminPage = path === "/admin" || path.startsWith("/admin/");
  return applySecurityHeaders(assetRes, {
    previewMode,
    noIndex: assetRes.status === 404 || isAdminPage,
    noStore: isAdminPage,
    learnRoute: learn,
    createRoute: create,
    wasmWorker: /^\/assets\/videoPreparation\.worker-[\w-]+\.js$/.test(path),
  });
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleFetch(request, env);
  },
  async scheduled(_event: unknown, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }) {
    if (!env.DB) return;
    const job = reapExpiredLiveSessions(env.DB, {
      geminiApiKey: env.GEMINI_API_KEY,
      geminiApiBase: GEMINI_API_BASE,
    });
    if (ctx) ctx.waitUntil(job);
    else await job;
  },
};
