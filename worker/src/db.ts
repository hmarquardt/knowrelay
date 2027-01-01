/**
 * Cloudflare D1 atomic budget, concurrency, user, package, progress, and OAuth state store.
 *
 * Uses integer micro-USD (1 USD = 1_000_000 micros) for exact atomic arithmetic with zero
 * floating-point drift. Every mutating budget reservation and settlement uses conditional
 * SQL UPDATE guards (`WHERE ... >= ?` / `WHERE status = 'active'`) so concurrent Worker
 * isolates can never double-spend credits, exceed the global demo pool, or overshoot
 * concurrency limits.
 */

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success?: boolean; meta?: { changes?: number } }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<Array<{ meta?: { changes?: number } }>>;
}

export interface UserRow {
  google_sub: string;
  email: string;
  name: string;
  picture_url: string | null;
  is_owner: number;
  credit_limit_micros: number;
  spent_micros: number;
  reserved_micros: number;
  created_at_ms: number;
  last_login_at_ms: number;
}

export interface BudgetPoolRow {
  id: number;
  pool_limit_micros: number;
  spent_micros: number;
  reserved_micros: number;
  default_user_credit_micros: number;
  max_global_concurrent_live: number;
  max_user_concurrent_live: number;
  live_session_duration_s: number;
  inference_paused?: number;
  updated_at_ms: number;
}

export interface ReservationRow {
  reservation_id: string;
  google_sub: string;
  kind: "live" | "ingest";
  model_id: string;
  package_id: string | null;
  action_id: string | null;
  interaction_id: string | null;
  reserved_micros: number;
  actual_micros: number | null;
  status: "active" | "settled" | "released" | "expired";
  created_at_ms: number;
  expires_at_ms: number;
  settled_at_ms: number | null;
  note: string | null;
}

export interface UserPackageRow {
  package_id: string;
  owner_sub: string;
  media_id: string;
  file_ext: "webm" | "mp4";
  mime_type: string;
  visibility: "private" | "public";
  title: string;
  description: string;
  creator: string;
  license_id: string;
  license_url: string;
  attribution_confirmed: number;
  r2_view_key: string;
  r2_package_key: string;
  r2_media_key: string;
  entry_json: string;
  created_at_ms: number;
  updated_at_ms: number;
  published_at_ms: number | null;
}

export const MICROS_PER_USD = 1_000_000;
const LIVE_MICROS_PER_MIN: Record<string, number> = {
  "gemini-live-1": 45_000, // $0.045/min conservative
  "gemini-live-duplex-1": 120_000, // $0.120/min conservative
};

export function usdToMicros(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Math.round(usd * MICROS_PER_USD);
}

export function microsToUsd(micros: number): number {
  return Math.round(micros) / MICROS_PER_USD;
}

export function estimateLiveMicros(model: string, durationSeconds: number): number {
  const rate = LIVE_MICROS_PER_MIN[model] ?? 45_000;
  return Math.max(1_000, Math.round((Math.max(1, durationSeconds) / 60) * rate));
}

export async function ensurePoolRow(db: D1DatabaseLike, nowMs = Date.now()): Promise<BudgetPoolRow> {
  const existing = await db.prepare("SELECT * FROM budget_pool WHERE id = 1").first<BudgetPoolRow>();
  if (existing) return existing;
  await db
    .prepare(
      `INSERT OR IGNORE INTO budget_pool (
        id, pool_limit_micros, spent_micros, reserved_micros,
        default_user_credit_micros, max_global_concurrent_live,
        max_user_concurrent_live, live_session_duration_s, updated_at_ms
      ) VALUES (1, 20000000, 0, 0, 1000000, 10, 1, 300, ?)`,
    )
    .bind(nowMs)
    .run();
  const created = await db.prepare("SELECT * FROM budget_pool WHERE id = 1").first<BudgetPoolRow>();
  if (!created) throw new Error("Failed to initialize budget_pool row.");
  return created;
}

export async function ensureUserFromGoogle(
  db: D1DatabaseLike,
  params: {
    sub: string;
    email: string;
    name: string;
    pictureUrl: string | null;
    ownerEmail?: string | null;
    nowMs?: number;
  },
): Promise<UserRow> {
  const nowMs = params.nowMs ?? Date.now();
  const pool = await ensurePoolRow(db, nowMs);
  const isOwner =
    params.ownerEmail && params.email.toLowerCase() === params.ownerEmail.trim().toLowerCase()
      ? 1
      : 0;
  const existing = await db
    .prepare("SELECT * FROM users WHERE google_sub = ?")
    .bind(params.sub)
    .first<UserRow>();
  if (existing) {
    const nextIsOwner = params.ownerEmail ? isOwner : existing.is_owner;
    await db
      .prepare(
        `UPDATE users
         SET email = ?, name = ?, picture_url = ?, last_login_at_ms = ?,
             is_owner = ?
         WHERE google_sub = ?`,
      )
      .bind(params.email, params.name, params.pictureUrl, nowMs, nextIsOwner, params.sub)
      .run();
    return (await db
      .prepare("SELECT * FROM users WHERE google_sub = ?")
      .bind(params.sub)
      .first<UserRow>())!;
  }
  await db
    .prepare(
      `INSERT INTO users (
        google_sub, email, name, picture_url, is_owner,
        credit_limit_micros, spent_micros, reserved_micros,
        created_at_ms, last_login_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
    )
    .bind(
      params.sub,
      params.email,
      params.name,
      params.pictureUrl,
      isOwner,
      pool.default_user_credit_micros,
      nowMs,
      nowMs,
    )
    .run();
  return (await db
    .prepare("SELECT * FROM users WHERE google_sub = ?")
    .bind(params.sub)
    .first<UserRow>())!;
}

export async function ensureSystemOwnerUser(
  db: D1DatabaseLike,
  nowMs = Date.now(),
): Promise<UserRow> {
  const sub = "owner_cli_service";
  const existing = await db
    .prepare("SELECT * FROM users WHERE google_sub = ?")
    .bind(sub)
    .first<UserRow>();
  if (existing) return existing;
  await db
    .prepare(
      `INSERT OR IGNORE INTO users (
        google_sub, email, name, picture_url, is_owner,
        credit_limit_micros, spent_micros, reserved_micros,
        created_at_ms, last_login_at_ms
      ) VALUES (?, 'owner@knowrelay.local', 'Owner Maintenance', NULL, 1, 20000000, 0, 0, ?, ?)`,
    )
    .bind(sub, nowMs, nowMs)
    .run();
  return (await db
    .prepare("SELECT * FROM users WHERE google_sub = ?")
    .bind(sub)
    .first<UserRow>())!;
}

export async function getUserBySub(db: D1DatabaseLike, sub: string): Promise<UserRow | null> {
  return db.prepare("SELECT * FROM users WHERE google_sub = ?").bind(sub).first<UserRow>();
}

export interface CreditSummary {
  limit_usd: number;
  spent_usd: number;
  reserved_usd: number;
  remaining_usd: number;
}

export function formatUserCredits(u: UserRow): CreditSummary {
  const rem = Math.max(0, u.credit_limit_micros - u.spent_micros - u.reserved_micros);
  return {
    limit_usd: microsToUsd(u.credit_limit_micros),
    spent_usd: microsToUsd(u.spent_micros),
    reserved_usd: microsToUsd(u.reserved_micros),
    remaining_usd: microsToUsd(rem),
  };
}

export async function getGlobalPoolSummary(db: D1DatabaseLike, nowMs = Date.now()) {
  const pool = await ensurePoolRow(db, nowMs);
  const activeRes = await db
    .prepare("SELECT COUNT(*) AS cnt FROM reservations WHERE status = 'active' AND kind = 'live' AND expires_at_ms > ?")
    .bind(nowMs)
    .first<{ cnt: number }>();
  const rem = Math.max(0, pool.pool_limit_micros - pool.spent_micros - pool.reserved_micros);
  return {
    pool_limit_usd: microsToUsd(pool.pool_limit_micros),
    spent_usd: microsToUsd(pool.spent_micros),
    reserved_usd: microsToUsd(pool.reserved_micros),
    remaining_usd: microsToUsd(rem),
    default_user_credit_usd: microsToUsd(pool.default_user_credit_micros),
    active_global_live_sessions: Number(activeRes?.cnt || 0),
    max_global_concurrent_live: pool.max_global_concurrent_live,
    max_user_concurrent_live: pool.max_user_concurrent_live,
    live_session_duration_s: pool.live_session_duration_s,
    inference_paused: Boolean(pool.inference_paused),
  };
}

export type ReserveFailureCode =
  | "inference_paused"
  | "global_concurrency_limit_reached"
  | "user_concurrency_limit_reached"
  | "user_credit_exhausted"
  | "global_pool_exhausted";

export type ReserveResult =
  | { ok: true; reservation: ReservationRow; pool: BudgetPoolRow }
  | { ok: false; code: ReserveFailureCode; message: string; status: number };

export async function reapExpiredLiveSessions(
  db: D1DatabaseLike,
  options: {
    geminiApiKey?: string;
    geminiApiBase?: string;
    fetchImpl?: typeof fetch;
    nowMs?: number;
  } = {},
): Promise<{ reaped: number; deletedUpstream: number }> {
  const nowMs = options.nowMs ?? Date.now();
  const res = await db
    .prepare(
      `SELECT * FROM reservations
       WHERE status = 'active' AND expires_at_ms <= ?
       ORDER BY expires_at_ms ASC
       LIMIT 50`,
    )
    .bind(nowMs)
    .all<ReservationRow>();
  const rows = res.results || [];
  let reaped = 0;
  let deletedUpstream = 0;
  const fetcher = options.fetchImpl ?? fetch;
  const base = options.geminiApiBase || "https://generativelanguage.googleapis.com/v1beta";

  for (const row of rows) {
    if (row.kind === "live" && row.interaction_id && options.geminiApiKey) {
      const delRes = await fetcher(`${base}/interactions/${row.interaction_id}`, {
        method: "DELETE",
        headers: { "x-goog-api-key": options.geminiApiKey },
      }).catch(() => null);
      if (delRes && delRes.ok) deletedUpstream += 1;
    }
    const elapsedS = Math.max(1, (Math.min(nowMs, row.expires_at_ms) - row.created_at_ms) / 1000);
    const actualMicros =
      row.kind === "live"
        ? Math.min(row.reserved_micros, estimateLiveMicros(row.model_id, elapsedS))
        : row.reserved_micros;
    const settled = await settleReservationAtomic(db, {
      reservationId: row.reservation_id,
      actualMicros,
      newStatus: "expired",
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      note: `auto_reaped_expired dur=${elapsedS.toFixed(1)}s`,
      nowMs,
    });
    if (settled.ok) reaped += 1;
  }
  return { reaped, deletedUpstream };
}

export async function reserveBudgetAtomic(
  db: D1DatabaseLike,
  params: {
    reservationId: string;
    googleSub: string;
    kind: "live" | "ingest";
    modelId: string;
    reservedMicros: number;
    durationSeconds: number;
    packageId?: string | null;
    actionId?: string | null;
    note?: string | null;
    nowMs?: number;
  },
): Promise<ReserveResult> {
  const nowMs = params.nowMs ?? Date.now();
  const pool = await ensurePoolRow(db, nowMs);
  if (pool.inference_paused) {
    return {
      ok: false,
      code: "inference_paused",
      status: 503,
      message:
        "Paid AI inference is temporarily paused by the administrator. Public browsing and video-guided practice remain available.",
    };
  }
  const reserve = Math.max(1, Math.round(params.reservedMicros));

  if (params.kind === "live") {
    // Reap stale reservations first without blocking on upstream deletes.
    await reapExpiredLiveSessions(db, { nowMs });

    const userActive = await db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM reservations WHERE status = 'active' AND kind = 'live' AND google_sub = ? AND expires_at_ms > ?",
      )
      .bind(params.googleSub, nowMs)
      .first<{ cnt: number }>();
    if (Number(userActive?.cnt || 0) >= pool.max_user_concurrent_live) {
      return {
        ok: false,
        code: "user_concurrency_limit_reached",
        status: 429,
        message: "You already have an active coaching session. End it before starting a new one.",
      };
    }

    const globalActive = await db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM reservations WHERE status = 'active' AND kind = 'live' AND expires_at_ms > ?",
      )
      .bind(nowMs)
      .first<{ cnt: number }>();
    if (Number(globalActive?.cnt || 0) >= pool.max_global_concurrent_live) {
      return {
        ok: false,
        code: "global_concurrency_limit_reached",
        status: 429,
        message: `All ${pool.max_global_concurrent_live} simultaneous coaching slots are currently in use. Try again shortly.`,
      };
    }
  }

  const expiresAtMs = nowMs + Math.max(15, Math.round(params.durationSeconds)) * 1000;
  // D1 runs the batch in one transaction. Each changes() checks the previous write,
  // so a denied insert cannot increment either balance.
  const [inserted] = await db.batch([
    db.prepare(
      `INSERT INTO reservations (
        reservation_id, google_sub, kind, model_id, package_id, action_id,
        interaction_id, reserved_micros, actual_micros, status,
        created_at_ms, expires_at_ms, settled_at_ms, note
      )
      SELECT ?, u.google_sub, ?, ?, ?, ?, NULL, ?, NULL, 'active', ?, ?, NULL, ?
      FROM users u CROSS JOIN budget_pool p
      WHERE u.google_sub = ? AND p.id = 1 AND p.inference_paused = 0
        AND u.credit_limit_micros - u.spent_micros - u.reserved_micros >= ?
        AND p.pool_limit_micros - p.spent_micros - p.reserved_micros >= ?
        AND (? != 'live' OR (
          (SELECT COUNT(*) FROM reservations
           WHERE kind = 'live' AND status = 'active' AND expires_at_ms > ?) < p.max_global_concurrent_live
          AND (SELECT COUNT(*) FROM reservations
               WHERE kind = 'live' AND status = 'active' AND expires_at_ms > ?
                 AND google_sub = u.google_sub) < p.max_user_concurrent_live
        ))`,
    ).bind(
      params.reservationId, params.kind, params.modelId, params.packageId ?? null,
      params.actionId ?? null, reserve, nowMs, expiresAtMs, params.note ?? null,
      params.googleSub, reserve, reserve, params.kind, nowMs, nowMs,
    ),
    db.prepare(
      `UPDATE users SET reserved_micros = reserved_micros + ?
       WHERE google_sub = ? AND changes() = 1`,
    ).bind(reserve, params.googleSub),
    db.prepare(
      `UPDATE budget_pool SET reserved_micros = reserved_micros + ?, updated_at_ms = ?
       WHERE id = 1 AND changes() = 1`,
    ).bind(reserve, nowMs),
  ]);
  if (!inserted.meta?.changes) {
    const currentPool = await ensurePoolRow(db, nowMs);
    if (currentPool.inference_paused) {
      return { ok: false, code: "inference_paused", status: 503, message: "Paid AI inference is temporarily paused." };
    }
    const user = await getUserBySub(db, params.googleSub);
    if (!user || user.credit_limit_micros - user.spent_micros - user.reserved_micros < reserve) {
      return { ok: false, code: "user_credit_exhausted", status: 402, message: "Your remaining AI credits are insufficient for this request." };
    }
    if (
      params.kind === "live" &&
      currentPool.pool_limit_micros - currentPool.spent_micros - currentPool.reserved_micros >= reserve
    ) {
      return { ok: false, code: "global_concurrency_limit_reached", status: 429, message: "A concurrent coaching request took the available slot. Try again shortly." };
    }
    return { ok: false, code: "global_pool_exhausted", status: 402, message: "The public demonstration inference pool is currently exhausted." };
  }

  const row = (await db
    .prepare("SELECT * FROM reservations WHERE reservation_id = ?")
    .bind(params.reservationId)
    .first<ReservationRow>())!;
  return { ok: true, reservation: row, pool };
}

export async function attachInteractionToReservation(
  db: D1DatabaseLike,
  reservationId: string,
  interactionId: string,
): Promise<void> {
  await db
    .prepare("UPDATE reservations SET interaction_id = ? WHERE reservation_id = ?")
    .bind(interactionId, reservationId)
    .run();
}

export async function getReservation(
  db: D1DatabaseLike,
  reservationId: string,
): Promise<ReservationRow | null> {
  return db
    .prepare("SELECT * FROM reservations WHERE reservation_id = ?")
    .bind(reservationId)
    .first<ReservationRow>();
}

export async function settleReservationAtomic(
  db: D1DatabaseLike,
  params: {
    reservationId: string;
    actualMicros: number;
    newStatus?: "settled" | "released" | "expired";
    inputTokens?: number;
    outputTokens?: number;
    thinkingTokens?: number;
    note?: string;
    nowMs?: number;
  },
): Promise<{ ok: boolean; reservation?: ReservationRow; actualMicros?: number }> {
  const nowMs = params.nowMs ?? Date.now();
  const row = await getReservation(db, params.reservationId);
  if (!row || row.status !== "active") {
    return { ok: false };
  }
  const status = params.newStatus ?? "settled";
  const actual =
    status === "released" ? 0 : Math.max(0, Math.round(params.actualMicros));

  // Each statement sees the same active reservation until the final update.
  const active = "EXISTS (SELECT 1 FROM reservations WHERE reservation_id = ? AND status = 'active')";
  const statements = [
    db.prepare(
      `UPDATE users SET reserved_micros = MAX(0, reserved_micros - ?),
                        spent_micros = spent_micros + ?
       WHERE google_sub = ? AND ${active}`,
    ).bind(row.reserved_micros, actual, row.google_sub, row.reservation_id),
    db.prepare(
      `UPDATE budget_pool SET reserved_micros = MAX(0, reserved_micros - ?),
                              spent_micros = spent_micros + ?, updated_at_ms = ?
       WHERE id = 1 AND ${active}`,
    ).bind(row.reserved_micros, actual, nowMs, row.reservation_id),
  ];
  if (actual > 0 || status !== "released") {
    statements.push(db.prepare(
      `INSERT INTO usage_ledger (
        entry_id, reservation_id, google_sub, kind, model_id,
        input_tokens, output_tokens, thinking_tokens, cost_micros, created_at_ms, note
      ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${active}`,
    ).bind(
      `led_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      row.reservation_id, row.google_sub, row.kind, row.model_id,
      params.inputTokens ?? 0, params.outputTokens ?? 0, params.thinkingTokens ?? 0,
      actual, nowMs, params.note ?? null, row.reservation_id,
    ));
  }
  statements.push(db.prepare(
    `UPDATE reservations
     SET status = ?, actual_micros = ?, settled_at_ms = ?, note = COALESCE(?, note)
     WHERE reservation_id = ? AND status = 'active'`,
  ).bind(status, actual, nowMs, params.note ?? null, row.reservation_id));
  const result = await db.batch(statements);
  if (!result.at(-1)?.meta?.changes) return { ok: false };

  return { ok: true, reservation: { ...row, status, actual_micros: actual }, actualMicros: actual };
}

// ---------- OAuth PKCE / state / nonce helpers ----------

export async function createOAuthState(
  db: D1DatabaseLike,
  params: { state: string; nonce: string; codeVerifier: string; returnTo: string; nowMs?: number },
): Promise<void> {
  const nowMs = params.nowMs ?? Date.now();
  await db.prepare("DELETE FROM oauth_states WHERE expires_at_ms < ?").bind(nowMs).run();
  await db
    .prepare(
      `INSERT INTO oauth_states (state, nonce, code_verifier, return_to, created_at_ms, expires_at_ms)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(params.state, params.nonce, params.codeVerifier, params.returnTo, nowMs, nowMs + 600_000)
    .run();
}

export async function consumeOAuthState(
  db: D1DatabaseLike,
  state: string,
  nowMs = Date.now(),
): Promise<{ nonce: string; code_verifier: string; return_to: string } | null> {
  const row = await db
    .prepare("SELECT nonce, code_verifier, return_to, expires_at_ms FROM oauth_states WHERE state = ?")
    .bind(state)
    .first<{ nonce: string; code_verifier: string; return_to: string; expires_at_ms: number }>();
  if (!row) return null;
  const del = await db.prepare("DELETE FROM oauth_states WHERE state = ?").bind(state).run();
  if (!del.meta?.changes || row.expires_at_ms < nowMs) return null;
  return { nonce: row.nonce, code_verifier: row.code_verifier, return_to: row.return_to };
}

/**
 * Short-lived distributed lock built on the existing primary-key table, used to
 * serialize owner-authorized translation backfills across Worker isolates so
 * concurrent requests cannot duplicate paid calls or overwrite newer R2 data.
 */
export async function acquireDistributedLock(
  db: D1DatabaseLike,
  key: string,
  ttlMs: number,
  nowMs = Date.now(),
): Promise<string | null> {
  const token = crypto.randomUUID();
  const result = await db.prepare(
    `INSERT INTO oauth_states (state, nonce, code_verifier, return_to, created_at_ms, expires_at_ms)
     VALUES (?, ?, 'worker_lock', 'worker_lock', ?, ?)
     ON CONFLICT(state) DO UPDATE SET nonce = excluded.nonce,
       created_at_ms = excluded.created_at_ms, expires_at_ms = excluded.expires_at_ms
     WHERE oauth_states.expires_at_ms <= excluded.created_at_ms`,
  ).bind(key, token, nowMs, nowMs + ttlMs).run();
  return result.meta?.changes ? token : null;
}

export async function releaseDistributedLock(
  db: D1DatabaseLike,
  key: string,
  token: string,
): Promise<void> {
  await db.prepare("DELETE FROM oauth_states WHERE state = ? AND nonce = ?").bind(key, token).run();
}

// ---------- User package library helpers ----------

export async function insertUserPackage(db: D1DatabaseLike, row: UserPackageRow): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_packages (
        package_id, owner_sub, media_id, file_ext, mime_type, visibility,
        title, description, creator, license_id, license_url, attribution_confirmed,
        r2_view_key, r2_package_key, r2_media_key, entry_json,
        created_at_ms, updated_at_ms, published_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.package_id,
      row.owner_sub,
      row.media_id,
      row.file_ext,
      row.mime_type,
      row.visibility,
      row.title,
      row.description,
      row.creator,
      row.license_id,
      row.license_url,
      row.attribution_confirmed,
      row.r2_view_key,
      row.r2_package_key,
      row.r2_media_key,
      row.entry_json,
      row.created_at_ms,
      row.updated_at_ms,
      row.published_at_ms,
    )
    .run();
}

export async function getUserPackage(
  db: D1DatabaseLike,
  packageId: string,
): Promise<UserPackageRow | null> {
  return db
    .prepare("SELECT * FROM user_packages WHERE package_id = ?")
    .bind(packageId)
    .first<UserPackageRow>();
}

export async function getUserPackageByMediaId(
  db: D1DatabaseLike,
  mediaId: string,
): Promise<UserPackageRow | null> {
  return db
    .prepare("SELECT * FROM user_packages WHERE media_id = ?")
    .bind(mediaId)
    .first<UserPackageRow>();
}

export async function listPublicUserPackages(db: D1DatabaseLike): Promise<UserPackageRow[]> {
  const res = await db
    .prepare("SELECT * FROM user_packages WHERE visibility = 'public' ORDER BY updated_at_ms DESC")
    .all<UserPackageRow>();
  return res.results || [];
}

export async function listOwnerUserPackages(
  db: D1DatabaseLike,
  ownerSub: string,
): Promise<UserPackageRow[]> {
  const res = await db
    .prepare("SELECT * FROM user_packages WHERE owner_sub = ? ORDER BY updated_at_ms DESC")
    .bind(ownerSub)
    .all<UserPackageRow>();
  return res.results || [];
}

export async function updateUserPackageVisibility(
  db: D1DatabaseLike,
  params: {
    packageId: string;
    visibility: "private" | "public";
    attributionConfirmed: boolean;
    r2ViewKey: string;
    r2PackageKey: string;
    r2MediaKey: string;
    entryJson: string;
    nowMs?: number;
  },
): Promise<void> {
  const nowMs = params.nowMs ?? Date.now();
  await db
    .prepare(
      `UPDATE user_packages
       SET visibility = ?, attribution_confirmed = ?,
           r2_view_key = ?, r2_package_key = ?, r2_media_key = ?,
           entry_json = ?, updated_at_ms = ?,
           published_at_ms = CASE WHEN ? = 'public' THEN COALESCE(published_at_ms, ?) ELSE NULL END
       WHERE package_id = ?`,
    )
    .bind(
      params.visibility,
      params.attributionConfirmed ? 1 : 0,
      params.r2ViewKey,
      params.r2PackageKey,
      params.r2MediaKey,
      params.entryJson,
      nowMs,
      params.visibility,
      nowMs,
      params.packageId,
    )
    .run();
}

export async function deleteUserPackage(db: D1DatabaseLike, packageId: string): Promise<void> {
  await db.prepare("DELETE FROM user_packages WHERE package_id = ?").bind(packageId).run();
}

// ---------- User learning progress helpers ----------

export async function getUserProgress(
  db: D1DatabaseLike,
  googleSub: string,
  packageId: string,
): Promise<string | null> {
  const row = await db
    .prepare("SELECT progress_json FROM user_progress WHERE google_sub = ? AND package_id = ?")
    .bind(googleSub, packageId)
    .first<{ progress_json: string }>();
  return row?.progress_json ?? null;
}

export async function upsertUserProgress(
  db: D1DatabaseLike,
  googleSub: string,
  packageId: string,
  progressJson: string,
  nowMs = Date.now(),
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_progress (google_sub, package_id, progress_json, updated_at_ms)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(google_sub, package_id)
       DO UPDATE SET progress_json = excluded.progress_json, updated_at_ms = excluded.updated_at_ms`,
    )
    .bind(googleSub, packageId, progressJson, nowMs)
    .run();
}

// ---------- Owner maintenance admin helpers ----------

export async function getAdminSummary(db: D1DatabaseLike, nowMs = Date.now()) {
  const pool = await getGlobalPoolSummary(db, nowMs);
  const utcDayStartMs = Date.UTC(
    new Date(nowMs).getUTCFullYear(),
    new Date(nowMs).getUTCMonth(),
    new Date(nowMs).getUTCDate(),
  );
  const dayAgoMs = nowMs - 86_400_000;

  const usersRes = await db
    .prepare(
      `SELECT u.google_sub, u.email, u.name, u.is_owner,
              u.credit_limit_micros, u.spent_micros, u.reserved_micros,
              u.created_at_ms, u.last_login_at_ms,
              (SELECT COUNT(*) FROM reservations r
                WHERE r.google_sub = u.google_sub AND r.kind = 'ingest' AND r.status = 'settled') AS videos_processed,
              (SELECT COUNT(*) FROM reservations r
                WHERE r.google_sub = u.google_sub AND r.kind = 'live' AND r.status != 'released') AS coaching_sessions,
              (SELECT COUNT(*) FROM user_packages p
                WHERE p.owner_sub = u.google_sub) AS packages_created,
              (SELECT MAX(r.created_at_ms) FROM reservations r
                WHERE r.google_sub = u.google_sub) AS last_resv_ms,
              (SELECT MAX(p.updated_at_ms) FROM user_packages p
                WHERE p.owner_sub = u.google_sub) AS last_pkg_ms,
              (SELECT MAX(pr.updated_at_ms) FROM user_progress pr
                WHERE pr.google_sub = u.google_sub) AS last_prog_ms
       FROM users u
       WHERE u.google_sub != 'owner_cli_service'
       ORDER BY u.last_login_at_ms DESC
       LIMIT 500`,
    )
    .all<
      UserRow & {
        videos_processed?: number;
        coaching_sessions?: number;
        packages_created?: number;
        last_resv_ms?: number | null;
        last_pkg_ms?: number | null;
        last_prog_ms?: number | null;
      }
    >();

  const users = (usersRes.results || []).map((u) => {
    const lastActivityMs = Math.max(
      Number(u.last_login_at_ms || 0),
      Number(u.last_resv_ms || 0),
      Number(u.last_pkg_ms || 0),
      Number(u.last_prog_ms || 0),
    );
    return {
      google_sub: u.google_sub,
      email: u.email,
      name: u.name,
      is_owner: Boolean(u.is_owner),
      created_at_ms: Number(u.created_at_ms || 0),
      last_login_at_ms: Number(u.last_login_at_ms || 0),
      last_activity_at_ms: lastActivityMs,
      credits: formatUserCredits(u),
      videos_processed: Number(u.videos_processed || 0),
      coaching_sessions: Number(u.coaching_sessions || 0),
      packages_created: Number(u.packages_created || 0),
    };
  });

  const pkgCounts = await db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN visibility = 'private' THEN 1 ELSE 0 END) AS private_cnt,
         SUM(CASE WHEN visibility = 'public' THEN 1 ELSE 0 END) AS public_cnt
       FROM user_packages`,
    )
    .first<{ total?: number; private_cnt?: number; public_cnt?: number }>();

  const completedRes = await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM reservations
       WHERE kind = 'live' AND status IN ('settled', 'expired')`,
    )
    .first<{ cnt?: number }>();

  const overview = {
    total_registered_users: users.length,
    new_registrations_today: users.filter((u) => u.created_at_ms >= utcDayStartMs).length,
    active_users_24h: users.filter((u) => u.last_activity_at_ms >= dayAgoMs).length,
    total_inference_spend_usd: pool.spent_usd,
    reserved_inference_usd: pool.reserved_usd,
    remaining_global_budget_usd: pool.remaining_usd,
    active_coaching_sessions: pool.active_global_live_sessions,
    user_packages_created: Number(pkgCounts?.total || 0),
    user_packages_private: Number(pkgCounts?.private_cnt || 0),
    user_packages_public: Number(pkgCounts?.public_cnt || 0),
    completed_coaching_sessions: Number(completedRes?.cnt || 0),
  };

  const opRows = await db
    .prepare(
      `SELECT kind, COUNT(*) AS cnt,
              SUM(input_tokens) AS in_tok,
              SUM(output_tokens) AS out_tok,
              SUM(thinking_tokens) AS think_tok,
              SUM(cost_micros) AS cost_m
       FROM usage_ledger
       WHERE kind IN ('ingest', 'live')
       GROUP BY kind`,
    )
    .all<{
      kind: string;
      cnt: number;
      in_tok: number;
      out_tok: number;
      think_tok: number;
      cost_m: number;
    }>();

  const emptyOp = () => ({
    count: 0,
    input_tokens: 0,
    output_tokens: 0,
    thinking_tokens: 0,
    estimated_cost_usd: 0,
  });
  const byOperation = {
    video_extraction: emptyOp(),
    live_coaching: emptyOp(),
  };
  for (const r of opRows.results || []) {
    const bucket = r.kind === "ingest" ? byOperation.video_extraction : byOperation.live_coaching;
    bucket.count = Number(r.cnt || 0);
    bucket.input_tokens = Number(r.in_tok || 0);
    bucket.output_tokens = Number(r.out_tok || 0);
    bucket.thinking_tokens = Number(r.think_tok || 0);
    bucket.estimated_cost_usd = microsToUsd(Number(r.cost_m || 0));
  }

  const byUserRows = await db
    .prepare(
      `SELECT l.google_sub,
              COALESCE(u.name, l.google_sub) AS user_name,
              COALESCE(u.email, '') AS user_email,
              COUNT(*) AS cnt,
              SUM(CASE WHEN l.kind = 'ingest' THEN l.cost_micros ELSE 0 END) AS ingest_m,
              SUM(CASE WHEN l.kind = 'live' THEN l.cost_micros ELSE 0 END) AS live_m,
              SUM(l.cost_micros) AS total_m,
              SUM(l.input_tokens + l.output_tokens + l.thinking_tokens) AS total_tok
       FROM usage_ledger l
       LEFT JOIN users u ON u.google_sub = l.google_sub
       WHERE l.kind IN ('ingest', 'live')
       GROUP BY l.google_sub
       ORDER BY total_m DESC
       LIMIT 100`,
    )
    .all<Record<string, unknown>>();

  const byModelRows = await db
    .prepare(
      `SELECT model_id,
              COUNT(*) AS cnt,
              SUM(input_tokens) AS in_tok,
              SUM(output_tokens) AS out_tok,
              SUM(thinking_tokens) AS think_tok,
              SUM(cost_micros) AS cost_m
       FROM usage_ledger
       WHERE kind IN ('ingest', 'live')
       GROUP BY model_id
       ORDER BY cost_m DESC`,
    )
    .all<Record<string, unknown>>();

  const byDateRows = await db
    .prepare(
      `SELECT strftime('%Y-%m-%d', created_at_ms / 1000, 'unixepoch') AS date_utc,
              COUNT(*) AS cnt,
              SUM(CASE WHEN kind = 'ingest' THEN cost_micros ELSE 0 END) AS ingest_m,
              SUM(CASE WHEN kind = 'live' THEN cost_micros ELSE 0 END) AS live_m,
              SUM(cost_micros) AS total_m
       FROM usage_ledger
       WHERE kind IN ('ingest', 'live')
       GROUP BY date_utc
       ORDER BY date_utc DESC
       LIMIT 60`,
    )
    .all<Record<string, unknown>>();

  const activeRes = await db
    .prepare(
      `SELECT r.reservation_id, r.google_sub,
              COALESCE(u.name, r.google_sub) AS user_name,
              COALESCE(u.email, '') AS user_email,
              r.kind, r.model_id, r.package_id,
              r.reserved_micros, r.created_at_ms, r.expires_at_ms
       FROM reservations r
       LEFT JOIN users u ON u.google_sub = r.google_sub
       WHERE r.status = 'active' AND r.expires_at_ms > ?
       ORDER BY r.created_at_ms DESC
       LIMIT 50`,
    )
    .bind(nowMs)
    .all<Record<string, unknown>>();

  const ledgerRes = await db
    .prepare(
      `SELECT l.entry_id, l.reservation_id, l.google_sub,
              COALESCE(u.name, l.google_sub) AS user_name,
              COALESCE(u.email, '') AS user_email,
              l.kind, l.model_id,
              l.input_tokens, l.output_tokens, l.thinking_tokens,
              l.cost_micros, l.created_at_ms, l.note,
              r.status AS resv_status
       FROM usage_ledger l
       LEFT JOIN users u ON u.google_sub = l.google_sub
       LEFT JOIN reservations r ON r.reservation_id = l.reservation_id
       ORDER BY l.created_at_ms DESC
       LIMIT 50`,
    )
    .all<Record<string, unknown>>();

  return {
    pool,
    overview,
    billing_basis: {
      estimated_total_usd: pool.spent_usd,
      confirmed_total_usd: null,
      basis: "conservative_local_estimate",
      note: "All platform figures are conservative local estimates from token and session-duration accounting. Confirmed Gemini billing is tracked separately in Google Cloud / AI Studio.",
    },
    users,
    breakdowns: {
      by_operation: byOperation,
      by_user: (byUserRows.results || []).map((r) => ({
        google_sub: String(r.google_sub),
        name: String(r.user_name),
        email: String(r.user_email),
        count: Number(r.cnt || 0),
        video_extraction_usd: microsToUsd(Number(r.ingest_m || 0)),
        live_coaching_usd: microsToUsd(Number(r.live_m || 0)),
        total_estimated_cost_usd: microsToUsd(Number(r.total_m || 0)),
        total_tokens: Number(r.total_tok || 0),
      })),
      by_model: (byModelRows.results || []).map((r) => ({
        model_id: String(r.model_id),
        count: Number(r.cnt || 0),
        input_tokens: Number(r.in_tok || 0),
        output_tokens: Number(r.out_tok || 0),
        thinking_tokens: Number(r.think_tok || 0),
        estimated_cost_usd: microsToUsd(Number(r.cost_m || 0)),
      })),
      by_date: (byDateRows.results || []).map((r) => ({
        date_utc: String(r.date_utc),
        count: Number(r.cnt || 0),
        video_extraction_usd: microsToUsd(Number(r.ingest_m || 0)),
        live_coaching_usd: microsToUsd(Number(r.live_m || 0)),
        total_estimated_cost_usd: microsToUsd(Number(r.total_m || 0)),
      })),
    },
    active_reservations: (activeRes.results || []).map((r) => ({
      reservation_id: String(r.reservation_id),
      google_sub: String(r.google_sub),
      user_name: String(r.user_name),
      user_email: String(r.user_email),
      kind: String(r.kind),
      model_id: String(r.model_id),
      package_id: r.package_id ? String(r.package_id) : null,
      reserved_micros: Number(r.reserved_micros || 0),
      reserved_usd: microsToUsd(Number(r.reserved_micros || 0)),
      created_at_ms: Number(r.created_at_ms || 0),
      expires_at_ms: Number(r.expires_at_ms || 0),
    })),
    recent_ledger: (ledgerRes.results || []).map((l) => ({
      entry_id: String(l.entry_id),
      reservation_id: l.reservation_id ? String(l.reservation_id) : null,
      google_sub: String(l.google_sub),
      user_name: String(l.user_name),
      user_email: String(l.user_email),
      kind: String(l.kind),
      model_id: String(l.model_id),
      input_tokens: Number(l.input_tokens || 0),
      output_tokens: Number(l.output_tokens || 0),
      thinking_tokens: Number(l.thinking_tokens || 0),
      cost_micros: Number(l.cost_micros || 0),
      cost_usd: microsToUsd(Number(l.cost_micros || 0)),
      outcome:
        l.kind === "admin_adjust"
          ? "adjusted"
          : l.resv_status
            ? String(l.resv_status)
            : "recorded",
      created_at_ms: Number(l.created_at_ms || 0),
      note: l.note ? String(l.note) : null,
    })),
  };
}

export async function adminUpdatePool(
  db: D1DatabaseLike,
  updates: {
    poolLimitUsd?: number;
    defaultUserCreditUsd?: number;
    maxGlobalConcurrentLive?: number;
    maxUserConcurrentLive?: number;
    liveSessionDurationS?: number;
    inferencePaused?: boolean;
  },
  nowMs = Date.now(),
): Promise<BudgetPoolRow> {
  const cur = await ensurePoolRow(db, nowMs);
  const nextPool =
    typeof updates.poolLimitUsd === "number" && updates.poolLimitUsd >= 0
      ? usdToMicros(updates.poolLimitUsd)
      : cur.pool_limit_micros;
  const nextDefault =
    typeof updates.defaultUserCreditUsd === "number" && updates.defaultUserCreditUsd >= 0
      ? usdToMicros(updates.defaultUserCreditUsd)
      : cur.default_user_credit_micros;
  const nextGlobal =
    typeof updates.maxGlobalConcurrentLive === "number" && updates.maxGlobalConcurrentLive >= 1
      ? Math.round(updates.maxGlobalConcurrentLive)
      : cur.max_global_concurrent_live;
  const nextUser =
    typeof updates.maxUserConcurrentLive === "number" && updates.maxUserConcurrentLive >= 1
      ? Math.round(updates.maxUserConcurrentLive)
      : cur.max_user_concurrent_live;
  const nextDur =
    typeof updates.liveSessionDurationS === "number" && updates.liveSessionDurationS >= 30
      ? Math.min(900, Math.round(updates.liveSessionDurationS))
      : cur.live_session_duration_s;
  const nextPaused =
    typeof updates.inferencePaused === "boolean"
      ? updates.inferencePaused
        ? 1
        : 0
      : Number(cur.inference_paused || 0);

  await db
    .prepare(
      `UPDATE budget_pool
       SET pool_limit_micros = ?, default_user_credit_micros = ?,
           max_global_concurrent_live = ?, max_user_concurrent_live = ?,
           live_session_duration_s = ?, inference_paused = ?, updated_at_ms = ?
       WHERE id = 1`,
    )
    .bind(nextPool, nextDefault, nextGlobal, nextUser, nextDur, nextPaused, nowMs)
    .run();
  return (await db.prepare("SELECT * FROM budget_pool WHERE id = 1").first<BudgetPoolRow>())!;
}

export async function adminAdjustUserCredit(
  db: D1DatabaseLike,
  googleSub: string,
  params: { setCreditLimitUsd?: number; addCreditUsd?: number; note?: string },
  nowMs = Date.now(),
): Promise<UserRow | null> {
  const existing = await getUserBySub(db, googleSub);
  if (!existing) return null;
  let nextLimit = existing.credit_limit_micros;
  let deltaMicros = 0;
  if (typeof params.setCreditLimitUsd === "number" && params.setCreditLimitUsd >= 0) {
    nextLimit = usdToMicros(params.setCreditLimitUsd);
    deltaMicros = nextLimit - existing.credit_limit_micros;
  } else if (typeof params.addCreditUsd === "number") {
    deltaMicros = Math.round(params.addCreditUsd * MICROS_PER_USD);
    nextLimit = Math.max(0, existing.credit_limit_micros + deltaMicros);
  }
  await db
    .prepare("UPDATE users SET credit_limit_micros = ? WHERE google_sub = ?")
    .bind(nextLimit, googleSub)
    .run();
  await db
    .prepare(
      `INSERT INTO usage_ledger (
        entry_id, reservation_id, google_sub, kind, model_id,
        input_tokens, output_tokens, thinking_tokens, cost_micros, created_at_ms, note
      ) VALUES (?, NULL, ?, 'admin_adjust', 'admin', 0, 0, 0, ?, ?, ?)`,
    )
    .bind(
      `adj_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      googleSub,
      0,
      nowMs,
      params.note || `credit_limit_delta_micros=${deltaMicros}`,
    )
    .run();
  return getUserBySub(db, googleSub);
}
