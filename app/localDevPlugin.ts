import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";

const REPO_ROOT = path.resolve(__dirname, "..");
const VIEWS_DIR = path.join(REPO_ROOT, "reports", "local", "phase2", "studio-views");
const MANIFESTS_DIR = path.join(REPO_ROOT, "media", "manifests");
const LIVE_LEDGER_PATH = path.join(REPO_ROOT, "reports", "local", "phase3", "live-ledger.json");
const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const LIVE_MODEL_ALLOWLIST = new Set(["gemini-live-1", "gemini-live-duplex-1"]);
const LIVE_USD_PER_MIN: Record<string, number> = {
  "gemini-live-1": 0.045,
  "gemini-live-duplex-1": 0.12,
};
const LIVE_BUDGET_CAP_USD = 2.0;
const MAX_SESSION_DURATION_S = 300;
const MAX_SESSIONS_PER_HOUR = 6;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]{2,80}$/;

function readEnvFile(): Record<string, string> {
  const out: Record<string, string> = {};
  const envPath = path.join(REPO_ROOT, ".env");
  if (!fs.existsSync(envPath)) return out;
  for (const rawLine of fs.readFileSync(envPath, "utf-8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (v) out[k] = v;
  }
  return out;
}

function getLocalSecret(name: string): string {
  const fromProc = (process.env[name] || "").trim();
  if (fromProc) return fromProc;
  return (readEnvFile()[name] || "").trim();
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf-8");
  const bb = Buffer.from(b, "utf-8");
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

interface LocalLiveSession {
  sessionId: string;
  interactionId: string;
  model: string;
  createdAtMs: number;
  maxDurationMs: number;
  reservedCostUsd: number;
}

const activeLiveSessions = new Map<string, LocalLiveSession>();
const sessionTimestampsMs: number[] = [];

function readLedgerSpend(): { spend: number; count: number; entries: unknown[] } {
  if (!fs.existsSync(LIVE_LEDGER_PATH)) {
    return { spend: 0, count: 0, entries: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(LIVE_LEDGER_PATH, "utf-8")) as {
      cumulative_spend_usd?: number;
      request_count?: number;
      entries?: unknown[];
    };
    return {
      spend: Number(raw.cumulative_spend_usd || 0),
      count: Number(raw.request_count || 0),
      entries: Array.isArray(raw.entries) ? raw.entries : [],
    };
  } catch {
    return { spend: 0, count: 0, entries: [] };
  }
}

function appendLedgerEntry(entry: Record<string, unknown>): void {
  const cur = readLedgerSpend();
  const entries = [...cur.entries, entry];
  const spend = Number(
    entries.reduce((acc, e) => acc + Number((e as { cost_usd?: number }).cost_usd || 0), 0).toFixed(6),
  );
  fs.mkdirSync(path.dirname(LIVE_LEDGER_PATH), { recursive: true });
  fs.writeFileSync(
    LIVE_LEDGER_PATH,
    JSON.stringify({ cumulative_spend_usd: spend, request_count: entries.length, entries }, null, 2) + "\n",
    "utf-8",
  );
}

function resolveLocalMedia(mediaId: string): { file: string; mime: string } | null {
  if (mediaId === "pottery_02") {
    return { file: path.join(REPO_ROOT, "media", "raw", "pottery_02.webm"), mime: "video/webm" };
  }
  if (mediaId === "enxertia_por_garfagem") {
    return {
      file: path.join(REPO_ROOT, "media", "raw", "enxertia_por_garfagem.webm"),
      mime: "video/webm",
    };
  }
  if (mediaId === "hexagonal_origami_box_part_1") {
    const fullPlayable = path.join(
      REPO_ROOT,
      "media",
      "derivatives",
      "hexagonal_origami_box_part_1",
      "playable_full.webm",
    );
    if (fs.existsSync(fullPlayable)) {
      return { file: fullPlayable, mime: "video/webm" };
    }
    return {
      file: path.join(
        REPO_ROOT,
        "media",
        "derivatives",
        "hexagonal_origami_box_part_1",
        "playable_000_135.webm",
      ),
      mime: "video/webm",
    };
  }
  if (mediaId === "hexagonal_origami_box_part_2") {
    return {
      file: path.join(
        REPO_ROOT,
        "media",
        "derivatives",
        "hexagonal_origami_box_part_2",
        "playable_000_065.webm",
      ),
      mime: "video/webm",
    };
  }
  return null;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65536) {
        reject(new Error("payload_too_large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

const OWNER_COOKIE_NAME = "knowrelay_owner_session";
const OWNER_SESSION_TTL_MS = 8 * 3600 * 1000;

function readCookie(req: IncomingMessage, name: string): string | null {
  const raw = req.headers.cookie || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return null;
}

function signSession(secret: string): { value: string; expiresAt: string } {
  const exp = Date.now() + OWNER_SESSION_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ v: 1, exp })).toString("base64url");
  const sig = crypto
    .createHmac("sha256", `${secret}:knowrelay-session-v1`)
    .update(payload)
    .digest("base64url");
  return { value: `${payload}.${sig}`, expiresAt: new Date(exp).toISOString() };
}

function verifySessionCookie(req: IncomingMessage, secret: string): { valid: boolean; expiresAt: string | null } {
  const raw = readCookie(req, OWNER_COOKIE_NAME);
  if (!raw) return { valid: false, expiresAt: null };
  const dot = raw.indexOf(".");
  if (dot <= 0) return { valid: false, expiresAt: null };
  const payload = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expectedSig = crypto
    .createHmac("sha256", `${secret}:knowrelay-session-v1`)
    .update(payload)
    .digest("base64url");
  if (!safeEqual(sig, expectedSig)) return { valid: false, expiresAt: null };
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf-8")) as {
      v?: number;
      exp?: number;
    };
    if (parsed.v !== 1 || typeof parsed.exp !== "number" || Date.now() >= parsed.exp) {
      return { valid: false, expiresAt: null };
    }
    return { valid: true, expiresAt: new Date(parsed.exp).toISOString() };
  } catch {
    return { valid: false, expiresAt: null };
  }
}

function verifyOwnerAuth(req: IncomingMessage, res: ServerResponse): boolean {
  const expected = getLocalSecret("KNOWRELAY_OWNER_TOKEN");
  if (!expected || expected.length < 16) {
    sendJson(res, 503, {
      error: "live_auth_not_configured",
      message:
        "Set KNOWRELAY_OWNER_TOKEN (>=16 chars) in git-ignored .env to enable local Live coaching.",
    });
    return false;
  }
  const host = req.headers.host || "";
  const origin = req.headers.origin || "";
  if (!origin || !origin.endsWith(`//${host}`)) {
    sendJson(res, 403, { error: "cross_origin_rejected" });
    return false;
  }
  if (req.headers["x-knowrelay-csrf"] !== "1") {
    sendJson(res, 403, { error: "csrf_header_required" });
    return false;
  }
  const auth = req.headers.authorization || "";
  const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (provided && safeEqual(provided, expected)) {
    return true;
  }
  if (verifySessionCookie(req, expected).valid) {
    return true;
  }
  sendJson(res, 401, { error: "unauthorized", message: "Enter your KnowRelay access code." });
  return false;
}

function serveRangeFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  mime: string,
): void {
  if (!fs.existsSync(filePath)) {
    sendJson(res, 404, { error: "local_media_missing" });
    return;
  }
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const range = req.headers.range;
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "no-store");

  if (!range) {
    res.statusCode = 200;
    res.setHeader("Content-Length", String(total));
    fs.createReadStream(filePath).pipe(res);
    return;
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match) {
    res.statusCode = 416;
    res.setHeader("Content-Range", `bytes */${total}`);
    res.end();
    return;
  }
  const start = match[1] ? Number.parseInt(match[1], 10) : 0;
  const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
    res.statusCode = 416;
    res.setHeader("Content-Range", `bytes */${total}`);
    res.end();
    return;
  }
  res.statusCode = 206;
  res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
  res.setHeader("Content-Length", String(end - start + 1));
  fs.createReadStream(filePath, { start, end }).pipe(res);
}

/**
 * Dev-only middleware serving real git-ignored Phase 1–3 packages, HTTP 206 local media,
 * and an authenticated owner-only Gemini Live token broker. Never bundled into app/dist/.
 */
export function localDevStudioPlugin(): Plugin {
  return {
    name: "knowrelay-local-dev-studio",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url || "/";
        const qIdx = rawUrl.indexOf("?");
        const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;

        // Apply route-scoped security headers mirroring Worker (Phase 3E).
        if (pathname === "/learn" || pathname.startsWith("/learn/")) {
          res.setHeader(
            "Permissions-Policy",
            "camera=(self), microphone=(self), geolocation=(), payment=(), usb=()",
          );
        } else if (!pathname.startsWith("/local-media/")) {
          res.setHeader(
            "Permissions-Policy",
            "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
          );
        }

        if (pathname === "/api/health") {
          const hasGemini = Boolean(getLocalSecret("GEMINI_API_KEY"));
          const hasOwner = getLocalSecret("KNOWRELAY_OWNER_TOKEN").length >= 16;
          sendJson(res, 200, {
            ok: true,
            service: "knowrelay-local-dev",
            inference_enabled: hasGemini && hasOwner,
            live_broker_configured: hasGemini && hasOwner,
            data_mode: fs.existsSync(VIEWS_DIR) ? "local_phase1_views" : "synthetic_only",
          });
          return;
        }

        if (pathname === "/api/auth/session") {
          const expected = getLocalSecret("KNOWRELAY_OWNER_TOKEN");
          const configured = expected.length >= 16;
          if (req.method === "GET") {
            const st = configured ? verifySessionCookie(req, expected) : { valid: false, expiresAt: null };
            sendJson(res, 200, { authenticated: st.valid, configured, expires_at: st.expiresAt });
            return;
          }
          if (req.method === "POST") {
            if (!configured) {
              sendJson(res, 503, { error: "access_code_not_configured" });
              return;
            }
            const host = req.headers.host || "";
            const origin = req.headers.origin || "";
            if (!origin || !origin.endsWith(`//${host}`)) {
              sendJson(res, 403, { error: "cross_origin_rejected" });
              return;
            }
            if (req.headers["x-knowrelay-csrf"] !== "1") {
              sendJson(res, 403, { error: "csrf_header_required" });
              return;
            }
            let payload: Record<string, unknown> = {};
            try {
              payload = JSON.parse(await readRequestBody(req)) as Record<string, unknown>;
            } catch {
              sendJson(res, 400, { error: "invalid_json" });
              return;
            }
            const code = typeof payload.access_code === "string" ? payload.access_code.trim() : "";
            if (!code || !safeEqual(code, expected)) {
              sendJson(res, 401, { error: "invalid_access_code", message: "Incorrect KnowRelay access code." });
              return;
            }
            const minted = signSession(expected);
            res.setHeader("Set-Cookie", `${OWNER_COOKIE_NAME}=${minted.value}; HttpOnly; SameSite=Strict; Path=/api`);
            sendJson(res, 200, { authenticated: true, configured: true, expires_at: minted.expiresAt });
            return;
          }
          if (req.method === "DELETE") {
            res.setHeader("Set-Cookie", `${OWNER_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0`);
            sendJson(res, 200, { authenticated: false, configured, expires_at: null });
            return;
          }
          sendJson(res, 405, { error: "method_not_allowed" });
          return;
        }

        if (pathname.startsWith("/api/inference")) {
          sendJson(res, 503, {
            error: "inference_unavailable",
            message: "Use authenticated /api/live/sessions for owner-only Phase 3 Live coaching.",
          });
          return;
        }

        if (pathname === "/api/live/sessions") {
          if (req.method !== "POST") {
            sendJson(res, 405, { error: "method_not_allowed" });
            return;
          }
          if (!verifyOwnerAuth(req, res)) return;
          const geminiKey = getLocalSecret("GEMINI_API_KEY");
          if (!geminiKey) {
            sendJson(res, 503, { error: "gemini_key_missing" });
            return;
          }
          let payload: Record<string, unknown>;
          try {
            payload = JSON.parse(await readRequestBody(req)) as Record<string, unknown>;
          } catch {
            sendJson(res, 400, { error: "invalid_json" });
            return;
          }
          const packageId = typeof payload.package_id === "string" ? payload.package_id : "";
          const actionId = typeof payload.action_id === "string" ? payload.action_id : "";
          const model = typeof payload.model === "string" ? payload.model : "gemini-live-1";
          const maxDurS =
            typeof payload.max_duration_seconds === "number" ? payload.max_duration_seconds : 180;
          const sysInst =
            typeof payload.system_instruction === "string"
              ? payload.system_instruction.slice(0, 4000)
              : "";
          const tools = Array.isArray(payload.tools) ? payload.tools.slice(0, 6) : [];

          if (!SLUG_RE.test(packageId) || !SLUG_RE.test(actionId)) {
            sendJson(res, 400, { error: "invalid_package_or_action_id" });
            return;
          }
          if (!LIVE_MODEL_ALLOWLIST.has(model)) {
            sendJson(res, 400, { error: "model_not_allowlisted" });
            return;
          }
          if (!Number.isFinite(maxDurS) || maxDurS < 15 || maxDurS > MAX_SESSION_DURATION_S) {
            sendJson(res, 400, { error: "invalid_max_duration" });
            return;
          }

          const nowMs = Date.now();
          for (const [id, s] of activeLiveSessions.entries()) {
            if (nowMs - s.createdAtMs > s.maxDurationMs) activeLiveSessions.delete(id);
          }
          while (sessionTimestampsMs.length > 0 && sessionTimestampsMs[0] < nowMs - 3600 * 1000) {
            sessionTimestampsMs.shift();
          }
          if (activeLiveSessions.size >= 1) {
            sendJson(res, 429, { error: "concurrency_limit_reached" });
            return;
          }
          if (sessionTimestampsMs.length >= MAX_SESSIONS_PER_HOUR) {
            sendJson(res, 429, { error: "rate_limit_exceeded" });
            return;
          }
          const ledger = readLedgerSpend();
          const reservedUsd = Number(((maxDurS / 60) * LIVE_USD_PER_MIN[model]).toFixed(6));
          if (ledger.spend + reservedUsd > LIVE_BUDGET_CAP_USD) {
            sendJson(res, 402, {
              error: "budget_ceiling_exceeded",
              message: `Projected spend exceeds $${LIVE_BUDGET_CAP_USD.toFixed(2)} Live cap.`,
            });
            return;
          }

          try {
            const cr = await fetch(`${GEMINI_API_BASE}/interactions`, {
              method: "POST",
              headers: { "x-goog-api-key": geminiKey, "Content-Type": "application/json" },
              body: JSON.stringify({
                model,
                store: false,
                system_instruction: sysInst,
                generation_config: { thinking_level: "low" },
                ...(tools.length > 0 ? { tools } : {}),
              }),
            });
            if (!cr.ok) {
              sendJson(res, 502, { error: "upstream_create_failed", status: cr.status });
              return;
            }
            const created = (await cr.json()) as { id?: string };
            if (!created.id) {
              sendJson(res, 502, { error: "upstream_missing_interaction_id" });
              return;
            }
            const tr = await fetch(`${GEMINI_API_BASE}/interactions/${created.id}/auth_tokens`, {
              method: "POST",
              headers: { "x-goog-api-key": geminiKey, "Content-Type": "application/json" },
              body: "{}",
            });
            if (!tr.ok) {
              await fetch(`${GEMINI_API_BASE}/interactions/${created.id}`, {
                method: "DELETE",
                headers: { "x-goog-api-key": geminiKey },
              }).catch(() => {});
              sendJson(res, 502, { error: "upstream_token_failed", status: tr.status });
              return;
            }
            const tokData = (await tr.json()) as { auth_token?: string; expires_at?: string };
            if (!tokData.auth_token) {
              sendJson(res, 502, { error: "upstream_missing_token" });
              return;
            }
            const sessionId = `sess_${crypto.randomBytes(8).toString("hex")}`;
            activeLiveSessions.set(sessionId, {
              sessionId,
              interactionId: created.id,
              model,
              createdAtMs: nowMs,
              maxDurationMs: maxDurS * 1000,
              reservedCostUsd: reservedUsd,
            });
            sessionTimestampsMs.push(nowMs);
            sendJson(res, 201, {
              session_id: sessionId,
              interaction_id: created.id,
              auth_token: tokData.auth_token,
              model,
              expires_at: tokData.expires_at || null,
              max_duration_seconds: maxDurS,
              server_termination_supported: true,
              reserved_cost_usd: reservedUsd,
            });
          } catch {
            sendJson(res, 502, { error: "upstream_network_error" });
          }
          return;
        }

        const termMatch = /^\/api\/live\/sessions\/([a-z0-9_]+)\/terminate$/.exec(pathname);
        if (termMatch) {
          if (req.method !== "POST") {
            sendJson(res, 405, { error: "method_not_allowed" });
            return;
          }
          if (!verifyOwnerAuth(req, res)) return;
          const sess = activeLiveSessions.get(termMatch[1]);
          if (!sess) {
            sendJson(res, 404, { error: "session_not_found" });
            return;
          }
          const geminiKey = getLocalSecret("GEMINI_API_KEY");
          let deleteStatus: number | null = null;
          if (geminiKey) {
            const delRes = await fetch(`${GEMINI_API_BASE}/interactions/${sess.interactionId}`, {
              method: "DELETE",
              headers: { "x-goog-api-key": geminiKey },
            }).catch(() => null);
            deleteStatus = delRes ? delRes.status : null;
          }
          const durS = Math.max(1, (Date.now() - sess.createdAtMs) / 1000);
          const estUsd = Number(((durS / 60) * LIVE_USD_PER_MIN[sess.model]).toFixed(6));
          appendLedgerEntry({
            run_id: sess.sessionId,
            timestamp_utc: new Date().toISOString(),
            model_id: sess.model,
            input_tokens: 0,
            output_tokens: 0,
            thinking_tokens: 0,
            cost_usd: estUsd,
            note: `owner_live_session dur=${durS.toFixed(1)}s delete_http=${deleteStatus}`,
          });
          activeLiveSessions.delete(sess.sessionId);
          sendJson(res, 200, {
            ok: true,
            session_id: sess.sessionId,
            upstream_delete_status: deleteStatus,
            duration_seconds: Number(durS.toFixed(2)),
            estimated_cost_usd: estUsd,
          });
          return;
        }

        if (pathname === "/api/packages" || pathname === "/api/packages/") {
          const idxPath = path.join(VIEWS_DIR, "index.json");
          if (fs.existsSync(idxPath)) {
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(fs.readFileSync(idxPath, "utf-8"));
            return;
          }
          next();
          return;
        }

        if (pathname.startsWith("/api/packages/")) {
          const slug = decodeURIComponent(pathname.slice("/api/packages/".length)).replace(
            /\/$/,
            "",
          );
          if (!SLUG_RE.test(slug)) {
            sendJson(res, 400, { error: "invalid_package_id" });
            return;
          }
          const viewPath = path.join(VIEWS_DIR, `${slug}.view.json`);
          if (fs.existsSync(viewPath)) {
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(fs.readFileSync(viewPath, "utf-8"));
            return;
          }
          sendJson(res, 404, { error: "package_not_found", package_id: slug });
          return;
        }

        if (pathname === "/api/manifests" || pathname === "/api/manifests/") {
          const files = fs.existsSync(MANIFESTS_DIR)
            ? fs.readdirSync(MANIFESTS_DIR).filter((f) => f.endsWith(".json"))
            : [];
          sendJson(res, 200, {
            manifests: files.map((f) => ({ id: f.replace(/\.json$/, ""), file: f })),
          });
          return;
        }

        if (/^\/video-tools\/ffmpeg\/0\.12\.10\/ffmpeg-core\.(js|wasm)$/.test(pathname)) {
          const file = path.join(REPO_ROOT, "app/node_modules/@ffmpeg/core/dist/esm", path.basename(pathname));
          if (!fs.existsSync(file)) return next();
          res.setHeader("Content-Type", file.endsWith(".wasm") ? "application/wasm" : "text/javascript");
          fs.createReadStream(file).pipe(res);
          return;
        }

        if (pathname.startsWith("/local-media/")) {
          const mediaId = pathname.slice("/local-media/".length).replace(/\/$/, "");
          const entry = resolveLocalMedia(mediaId);
          if (!entry) {
            sendJson(res, 404, { error: "unknown_media_id" });
            return;
          }
          serveRangeFile(req, res, entry.file, entry.mime);
          return;
        }

        if (
          pathname.startsWith("/explore/") &&
          pathname !== "/explore/" &&
          !pathname.endsWith(".html") &&
          !path.extname(pathname)
        ) {
          req.url = "/explore/index.html";
        } else if (
          pathname.startsWith("/learn/") &&
          pathname !== "/learn/" &&
          !pathname.endsWith(".html") &&
          !path.extname(pathname)
        ) {
          req.url = "/learn/index.html";
        } else if (pathname === "/create") {
          req.url = "/create/index.html";
        }

        next();
      });
    },
  };
}
