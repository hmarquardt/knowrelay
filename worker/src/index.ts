/**
 * KnowRelay Cloudflare Worker API & Static Asset Wrapper (Phase 4 Production).
 *
 * Security invariants (WPS-20, WPS-22, WPS-24, Phase 3E):
 * - Enforces HTTP -> HTTPS canonical 301 redirect.
 * - Strict security headers attached to every dynamic AND static asset response.
 * - Permissions-Policy camera/mic and Gemini Live connect-src scoped ONLY to /learn/* routes.
 * - Published knowledge packages & WebM media stream from dedicated private R2 (`knowrelay-media`).
 * - Zero long-lived Gemini credentials exposed to the browser; Live session broker requires
 *   owner bearer auth, same-origin check, X-KnowRelay-CSRF header, allowlists, rate limits,
 *   concurrency cap, and fail-closed configuration.
 * - No database or shared Elastic Banana bindings.
 */

export interface R2ObjectLike {
  key: string;
  size: number;
  httpEtag?: string;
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
  KNOWLEDGE_PACKAGES_JSON?: string;
  MEDIA_MANIFESTS_JSON?: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,80}$/;
const LIVE_MODEL_ALLOWLIST = new Set(["gemini-live-1", "gemini-live-duplex-1"]);
const LIVE_USD_PER_MIN: Record<string, number> = {
  "gemini-live-1": 0.045,
  "gemini-live-duplex-1": 0.12,
};
const MAX_SESSION_DURATION_S = 300;
const MAX_SESSIONS_PER_HOUR = 6;
const MAX_CONCURRENT_SESSIONS = 1;
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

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

function isLearnRoute(pathname: string): boolean {
  return pathname === "/learn" || pathname.startsWith("/learn/");
}

export function applySecurityHeaders(
  response: Response,
  options: { previewMode: boolean; noStore?: boolean; noIndex?: boolean; learnRoute?: boolean },
): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", options.learnRoute ? LEARN_CSP : DEFAULT_CSP);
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
  options: { previewMode: boolean; noIndex?: boolean },
): Response {
  const res = new Response(JSON.stringify(body, null, 2) + "\n", {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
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

function verifyOwnerRequest(
  request: Request,
  env: Env,
  origin: string,
  previewMode: boolean,
): Response | null {
  if (!env.KNOWRELAY_OWNER_TOKEN || env.KNOWRELAY_OWNER_TOKEN.length < 16) {
    return jsonResponse(
      {
        error: "live_auth_not_configured",
        message: "Live coaching broker is fail-closed: owner authorization token is unset.",
      },
      503,
      { previewMode, noIndex: true },
    );
  }
  const reqOrigin = request.headers.get("Origin");
  if (!reqOrigin || reqOrigin !== origin) {
    return jsonResponse({ error: "cross_origin_rejected" }, 403, { previewMode, noIndex: true });
  }
  if (request.headers.get("X-KnowRelay-CSRF") !== "1") {
    return jsonResponse({ error: "csrf_header_required" }, 403, { previewMode, noIndex: true });
  }
  const authHeader = request.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token || !timingSafeEqual(token, env.KNOWRELAY_OWNER_TOKEN)) {
    return jsonResponse({ error: "unauthorized" }, 401, { previewMode, noIndex: true });
  }
  return null;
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
  const key = `media/${mediaId}.webm`;
  const meta = await env.MEDIA_BUCKET.head(key);
  if (!meta) {
    return jsonResponse({ error: "media_not_found", media_id: mediaId }, 404, {
      previewMode,
      noIndex: true,
    });
  }
  const total = meta.size;
  const baseHeaders = new Headers({
    "Content-Type": "video/webm",
    "Accept-Ranges": "bytes",
    "Cache-Control": "public, max-age=86400",
  });
  if (meta.httpEtag) {
    baseHeaders.set("ETag", meta.httpEtag);
  }

  const rangeHeader = request.headers.get("Range");
  if (!rangeHeader) {
    baseHeaders.set("Content-Length", String(total));
    if (request.method === "HEAD") {
      return applySecurityHeaders(new Response(null, { status: 200, headers: baseHeaders }), {
        previewMode,
      });
    }
    const obj = await env.MEDIA_BUCKET.get(key);
    if (!obj) {
      return jsonResponse({ error: "media_not_found", media_id: mediaId }, 404, {
        previewMode,
        noIndex: true,
      });
    }
    return applySecurityHeaders(new Response(obj.body, { status: 200, headers: baseHeaders }), {
      previewMode,
    });
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match || (match[1] === "" && match[2] === "")) {
    baseHeaders.set("Content-Range", `bytes */${total}`);
    return applySecurityHeaders(new Response(null, { status: 416, headers: baseHeaders }), {
      previewMode,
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
    });
  }
  const length = end - start + 1;
  baseHeaders.set("Content-Range", `bytes ${start}-${end}/${total}`);
  baseHeaders.set("Content-Length", String(length));
  if (request.method === "HEAD") {
    return applySecurityHeaders(new Response(null, { status: 206, headers: baseHeaders }), {
      previewMode,
    });
  }
  const sliced = await env.MEDIA_BUCKET.get(key, { range: { offset: start, length } });
  if (!sliced) {
    return jsonResponse({ error: "media_not_found", media_id: mediaId }, 404, {
      previewMode,
      noIndex: true,
    });
  }
  return applySecurityHeaders(new Response(sliced.body, { status: 206, headers: baseHeaders }), {
    previewMode,
  });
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
        phase: "phase4-production",
        preview_mode: previewMode,
      },
      200,
      { previewMode, noIndex: true },
    );
  }

  // Same-origin R2 video streaming with full HTTP 206 byte-range seeking.
  if (path.startsWith("/media/")) {
    const mediaId = decodeURIComponent(path.slice("/media/".length))
      .replace(/\/$/, "")
      .replace(/\.webm$/, "");
    return handleR2Media(request, env, mediaId, previewMode);
  }

  // Legacy fail-closed inference stub preserved.
  if (path.startsWith("/api/inference")) {
    return jsonResponse(
      {
        error: "inference_unavailable",
        message: "Use authenticated /api/live/sessions when explicitly enabled.",
      },
      503,
      { previewMode, noIndex: true },
    );
  }

  // Phase 3E — Authenticated owner-only Live Interactions token broker.
  if (path === "/api/live/sessions") {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    if (env.INFERENCE_ENABLED !== "true" || !env.GEMINI_API_KEY) {
      return jsonResponse(
        {
          error: "live_inference_disabled",
          message: "Live coaching is disabled in this environment.",
        },
        503,
        { previewMode, noIndex: true },
      );
    }
    const authErr = verifyOwnerRequest(request, env, url.origin, previewMode);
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
      return jsonResponse({ error: "invalid_package_or_action_id" }, 400, {
        previewMode,
        noIndex: true,
      });
    }
    if (!LIVE_MODEL_ALLOWLIST.has(model)) {
      return jsonResponse({ error: "model_not_allowlisted" }, 400, {
        previewMode,
        noIndex: true,
      });
    }
    if (!Number.isFinite(maxDurationS) || maxDurationS < 15 || maxDurationS > MAX_SESSION_DURATION_S) {
      return jsonResponse({ error: "invalid_max_duration" }, 400, {
        previewMode,
        noIndex: true,
      });
    }

    const nowMs = Date.now();
    pruneExpiredSessions(nowMs);
    if (activeSessions.size >= MAX_CONCURRENT_SESSIONS) {
      return jsonResponse({ error: "concurrency_limit_reached" }, 429, {
        previewMode,
        noIndex: true,
      });
    }
    if (sessionTimestampsMs.length >= MAX_SESSIONS_PER_HOUR) {
      return jsonResponse({ error: "rate_limit_exceeded" }, 429, {
        previewMode,
        noIndex: true,
      });
    }
    const maxSpend = Number(env.KNOWRELAY_LIVE_MAX_SPEND_USD || "0");
    if (!Number.isFinite(maxSpend) || maxSpend <= 0) {
      return jsonResponse({ error: "live_budget_not_authorized" }, 503, {
        previewMode,
        noIndex: true,
      });
    }
    const reservedUsd = Number(((maxDurationS / 60) * LIVE_USD_PER_MIN[model]).toFixed(6));
    if (isolateSpendUsd + reservedUsd > maxSpend) {
      return jsonResponse({ error: "budget_ceiling_exceeded" }, 402, {
        previewMode,
        noIndex: true,
      });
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
      return jsonResponse({ error: "upstream_missing_interaction_id" }, 502, {
        previewMode,
        noIndex: true,
      });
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
      return jsonResponse({ error: "upstream_missing_token" }, 502, {
        previewMode,
        noIndex: true,
      });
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
    const authErr = verifyOwnerRequest(request, env, url.origin, previewMode);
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

  // Published knowledge package API (reads from dedicated R2 bucket when bound).
  if (path === "/api/packages" || path === "/api/packages/") {
    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    if (env.MEDIA_BUCKET) {
      const obj = await env.MEDIA_BUCKET.get("packages/index.json");
      if (obj) {
        const res = new Response(await obj.text(), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=300",
          },
        });
        return applySecurityHeaders(res, { previewMode, noIndex: true });
      }
    }
    const pkgs = parseJsonMap<Record<string, unknown>>(env.KNOWLEDGE_PACKAGES_JSON);
    return jsonResponse({ packages: Object.values(pkgs) }, 200, { previewMode, noIndex: true });
  }

  if (path.startsWith("/api/packages/")) {
    if (request.method !== "GET") {
      return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
    }
    const slug = decodeURIComponent(path.slice("/api/packages/".length)).replace(/\/$/, "");
    if (!SLUG_RE.test(slug)) {
      return jsonResponse({ error: "invalid_package_id" }, 400, { previewMode, noIndex: true });
    }
    if (env.MEDIA_BUCKET) {
      const obj = await env.MEDIA_BUCKET.get(`packages/${slug}.view.json`);
      if (obj) {
        const res = new Response(await obj.text(), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=300",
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
    // With html_handling: "auto-trailing-slash", fetching "/explore/" or "/learn/"
    // returns HTTP 200 directly (whereas "/explore/index.html" returns a 307 redirect).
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
  });
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleFetch(request, env);
  },
};
