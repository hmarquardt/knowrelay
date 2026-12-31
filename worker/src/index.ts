/**
 * KnowRelay Cloudflare Worker API & Static Asset Wrapper (Phase 2).
 *
 * Security invariants (WPS-20, WPS-22, WPS-24):
 * - Strict security headers attached to every dynamic AND static asset response.
 * - Zero Gemini credentials exposed to the browser; paid inference routes fail closed.
 * - Preview mode enforces `X-Robots-Tag: noindex, nofollow`.
 * - No database or shared Elastic Banana bindings.
 */

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  PREVIEW_MODE?: string;
  APP_COMMIT_SHA?: string;
  INFERENCE_ENABLED?: string;
  KNOWLEDGE_PACKAGES_JSON?: string;
  MEDIA_MANIFESTS_JSON?: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,80}$/;

const CONTENT_SECURITY_POLICY = [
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

export function applySecurityHeaders(
  response: Response,
  options: { previewMode: boolean; noStore?: boolean; noIndex?: boolean },
): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  );
  headers.set("Strict-Transport-Security", "max-age=31536000");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (options.noStore) {
    headers.set("Cache-Control", "no-store");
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const previewMode = env.PREVIEW_MODE === "true";
    const commitSha = env.APP_COMMIT_SHA || "unknown";
    const path = url.pathname;

    // Canonical version & health endpoints.
    if (path === "/api/health") {
      return jsonResponse(
        {
          ok: true,
          service: "knowrelay",
          commit_sha: commitSha,
          preview_mode: previewMode,
          inference_enabled: false,
        },
        200,
        { previewMode, noIndex: true },
      );
    }

    if (path === "/version.json" || path === "/api/version") {
      return jsonResponse(
        {
          service: "knowrelay",
          commit_sha: commitSha,
          phase: "phase2-local",
          preview_mode: previewMode,
        },
        200,
        { previewMode, noIndex: true },
      );
    }

    // Fail-closed future inference routes (Phase 3+).
    if (path.startsWith("/api/inference")) {
      return jsonResponse(
        {
          error: "inference_unavailable",
          message:
            "Paid inference and live Gemini coaching endpoints are disabled in Phase 2 and fail closed until authenticated and authorized.",
        },
        503,
        { previewMode, noIndex: true },
      );
    }

    // Knowledge package API (strict input validation).
    if (path === "/api/packages" || path === "/api/packages/") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "method_not_allowed" }, 405, { previewMode, noIndex: true });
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

    // Dynamic SPA-style fallback for valid /explore/<slug>/ or /learn/<slug>/ when static
    // asset directory only ships the generic shell + curated routes.
    let assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status === 404 && (path.startsWith("/explore/") || path.startsWith("/learn/"))) {
      const shellPath = path.startsWith("/explore/") ? "/explore/index.html" : "/learn/index.html";
      const shellReq = new Request(new URL(shellPath, url.origin).toString(), request);
      const candidate = await env.ASSETS.fetch(shellReq);
      if (candidate.status === 200) {
        assetRes = candidate;
      }
    }

    return applySecurityHeaders(assetRes, {
      previewMode,
      noIndex: assetRes.status === 404,
    });
  },
};
