import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { __clearJwksCacheForTests, mintUserSessionCookieValue, toBase64Url } from "../src/auth.ts";
import { reapExpiredLiveSessions } from "../src/db.ts";
import { handleFetch } from "../src/index.ts";

const OWNER_TOKEN = ["owner", "mock", "value", "0123456789abcdef"].join("-");
const SESSION_SECRET = ["session", "hmac", "secret", "9876543210fedcba"].join("-");
const MOCK_UPSTREAM_AUTH = ["stub", "upstream", "placeholder"].join("-");
const MOCK_CLIENT_ID = "1234567890-mock.apps.googleusercontent.com";
const MOCK_CLIENT_SECRET = ["mock", "oauth", "secret", "xyz123456"].join("-");
const ORIGIN = "https://knowrelay.elasticbanana.com";
const MIGRATION_SQL = fs.readFileSync(
  path.resolve(import.meta.dirname, "../migrations/0001_init.sql"),
  "utf-8",
);
const MIGRATION_0002_SQL = fs.readFileSync(
  path.resolve(import.meta.dirname, "../migrations/0002_admin_controls.sql"),
  "utf-8",
);

function createSqliteD1() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(MIGRATION_SQL);
  raw.exec(MIGRATION_0002_SQL);
  return {
    prepare(query) {
      return {
        args: [],
        bind(...values) {
          this.args = values;
          return this;
        },
        async first() {
          const stmt = raw.prepare(query);
          const row = stmt.get(...this.args);
          return row ? { ...row } : null;
        },
        async all() {
          const stmt = raw.prepare(query);
          return { results: stmt.all(...this.args).map((r) => ({ ...r })) };
        },
        async run() {
          const stmt = raw.prepare(query);
          const res = stmt.run(...this.args);
          return { success: true, meta: { changes: Number(res.changes || 0) } };
        },
      };
    },
  };
}

function createInMemoryBucket(initial = {}) {
  const store = new Map();
  for (const [k, v] of Object.entries(initial)) {
    const bytes = typeof v === "string" ? new TextEncoder().encode(v) : v;
    store.set(k, {
      bytes,
      contentType: k.endsWith(".json") ? "application/json; charset=utf-8" : "video/mp4",
    });
  }
  return {
    store,
    async head(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return { key, size: entry.bytes.byteLength, httpMetadata: { contentType: entry.contentType } };
    },
    async get(key, opts) {
      const entry = store.get(key);
      if (!entry) return null;
      const offset = opts?.range?.offset ?? 0;
      const length = opts?.range?.length ?? entry.bytes.byteLength - offset;
      const slice = entry.bytes.slice(offset, offset + length);
      return {
        key,
        size: slice.byteLength,
        httpMetadata: { contentType: entry.contentType },
        body: new ReadableStream({
          start(controller) {
            controller.enqueue(slice);
            controller.close();
          },
        }),
        text: async () => new TextDecoder().decode(entry.bytes),
      };
    },
    async put(key, value, options) {
      let bytes;
      if (typeof value === "string") bytes = new TextEncoder().encode(value);
      else if (value instanceof ReadableStream) {
        const reader = value.getReader();
        const chunks = [];
        let len = 0;
        while (true) {
          const { done, value: chunk } = await reader.read();
          if (done) break;
          chunks.push(chunk);
          len += chunk.byteLength;
        }
        bytes = new Uint8Array(len);
        let pos = 0;
        for (const c of chunks) {
          bytes.set(c, pos);
          pos += c.byteLength;
        }
      } else {
        bytes = new Uint8Array(value);
      }
      store.set(key, {
        bytes,
        contentType: options?.httpMetadata?.contentType || "application/octet-stream",
      });
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
  };
}

function makeEnv(overrides = {}) {
  return {
    PREVIEW_MODE: "false",
    APP_COMMIT_SHA: "abc1234",
    INFERENCE_ENABLED: "true",
    GEMINI_API_KEY: MOCK_UPSTREAM_AUTH,
    KNOWRELAY_OWNER_TOKEN: OWNER_TOKEN,
    SESSION_SIGNING_SECRET: SESSION_SECRET,
    GOOGLE_CLIENT_ID: MOCK_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: MOCK_CLIENT_SECRET,
    DB: createSqliteD1(),
    MEDIA_BUCKET: createInMemoryBucket({
      "packages/index.json": JSON.stringify({ packages: [{ package_id: "pottery-p1-seq" }] }),
    }),
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (["/", "/explore/", "/learn/", "/create/", "/privacy/"].includes(u.pathname)) {
          return new Response("<!doctype html><h1>ok</h1>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        return new Response("<h1>404</h1>", {
          status: 404,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    },
    ...overrides,
  };
}

async function createTestUserCookie(env, sub, email, name = "Test User") {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO users (
      google_sub, email, name, picture_url, is_owner,
      credit_limit_micros, spent_micros, reserved_micros, created_at_ms, last_login_at_ms
    ) VALUES (?, ?, ?, NULL, 0, 1000000, 0, 0, ?, ?)`,
  )
    .bind(sub, email, name, Date.now(), Date.now())
    .run();
  const minted = await mintUserSessionCookieValue(SESSION_SECRET, sub);
  return `knowrelay_session=${minted.value}`;
}

async function generateRsaTestKeyPair() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pubJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  pubJwk.kid = "test-kid-1";
  pubJwk.alg = "RS256";
  pubJwk.use = "sig";
  return { privateKey: pair.privateKey, pubJwk };
}

async function signJwt(privateKey, payload) {
  const headerB64 = toBase64Url(new TextEncoder().encode(JSON.stringify({ alg: "RS256", kid: "test-kid-1", typ: "JWT" })));
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(`${headerB64}.${payloadB64}`),
  );
  return `${headerB64}.${payloadB64}.${toBase64Url(new Uint8Array(sig))}`;
}

test("security headers, route-scoped Permissions-Policy, avatar CSP, and HTTPS redirect", async () => {
  const home = await handleFetch(new Request(`${ORIGIN}/`), makeEnv());
  assert.match(home.headers.get("Content-Security-Policy") || "", /lh3\.googleusercontent\.com/);
  assert.match(home.headers.get("Permissions-Policy") || "", /camera=\(\), microphone=\(\)/);

  const learn = await handleFetch(new Request(`${ORIGIN}/learn/origami-p3-part1-full/`), makeEnv());
  assert.match(learn.headers.get("Permissions-Policy") || "", /camera=\(self\), microphone=\(self\)/);
  assert.match(learn.headers.get("Content-Security-Policy") || "", /wss:\/\/generativelanguage\.googleapis\.com/);

  const redir = await handleFetch(new Request("http://knowrelay.elasticbanana.com/library/"), makeEnv());
  assert.equal(redir.status, 301);
  assert.equal(redir.headers.get("Location"), `${ORIGIN}/library/`);
});

test("Google OIDC PKCE flow verifies RS256 JWKS, rejects replay/bad nonce, and keeps sub identity across email change", async () => {
  __clearJwksCacheForTests();
  const env = makeEnv();
  const { privateKey, pubJwk } = await generateRsaTestKeyPair();

  let currentEmail = "judge1@example.org";
  let badNonce = false;
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u === "https://www.googleapis.com/oauth2/v3/certs") {
      return new Response(JSON.stringify({ keys: [pubJwk] }), { status: 200 });
    }
    if (u === "https://oauth2.googleapis.com/token") {
      const form = new URLSearchParams(String(init?.body || ""));
      assert.ok(form.get("code_verifier"), "PKCE code_verifier must be forwarded");
      const now = Math.floor(Date.now() / 1000);
      const idToken = await signJwt(privateKey, {
        iss: "https://accounts.google.com",
        aud: MOCK_CLIENT_ID,
        sub: "google-sub-stable-001",
        email: currentEmail,
        email_verified: true,
        name: "External Judge",
        picture: "https://lh3.googleusercontent.com/a/mock",
        nonce: badNonce ? "wrong-nonce" : fakeFetch.lastNonce,
        iat: now,
        exp: now + 3600,
      });
      return new Response(JSON.stringify({ id_token: idToken }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  fakeFetch.lastNonce = "";

  // 1. Start OAuth flow
  const startRes = await handleFetch(
    new Request(`${ORIGIN}/api/auth/google/start?return_to=/create/`),
    env,
    fakeFetch,
  );
  assert.equal(startRes.status, 302);
  const authUrl = new URL(startRes.headers.get("Location") || "");
  assert.equal(authUrl.searchParams.get("scope"), "openid email profile");
  const state = authUrl.searchParams.get("state");
  fakeFetch.lastNonce = authUrl.searchParams.get("nonce") || "";

  // 2. Callback succeeds, creates user keyed by stable Google sub with $1.00 credit
  const cbRes = await handleFetch(
    new Request(`${ORIGIN}/api/auth/google/callback?state=${state}&code=mock-code-1`),
    env,
    fakeFetch,
  );
  assert.equal(cbRes.status, 302);
  assert.equal(cbRes.headers.get("Location"), `${ORIGIN}/create/`);
  const setCookie = cbRes.headers.get("Set-Cookie") || "";
  assert.match(setCookie, /knowrelay_session=/);
  assert.match(setCookie, /HttpOnly/);
  const cookiePair = setCookie.split(";")[0];

  const meRes = await handleFetch(
    new Request(`${ORIGIN}/api/auth/me`, { headers: { Cookie: cookiePair } }),
    env,
  );
  const me = await meRes.json();
  assert.equal(me.authenticated, true);
  assert.equal(me.user.sub, "google-sub-stable-001");
  assert.equal(me.credits.remaining_usd, 1);

  // 3. Replaying the same one-time OAuth state is rejected
  const replay = await handleFetch(
    new Request(`${ORIGIN}/api/auth/google/callback?state=${state}&code=mock-code-1`),
    env,
    fakeFetch,
  );
  assert.match(replay.headers.get("Location") || "", /invalid_or_expired_state/);

  // 4. Wrong nonce fails verification
  const start2 = await handleFetch(new Request(`${ORIGIN}/api/auth/google/start`), env, fakeFetch);
  const authUrl2 = new URL(start2.headers.get("Location") || "");
  badNonce = true;
  const badCb = await handleFetch(
    new Request(`${ORIGIN}/api/auth/google/callback?state=${authUrl2.searchParams.get("state")}&code=c2`),
    env,
    fakeFetch,
  );
  assert.match(badCb.headers.get("Location") || "", /invalid_id_token/);

  // 5. Email change on same Google `sub` preserves spent/limit balance
  badNonce = false;
  currentEmail = "judge1-new-domain@example.org";
  await env.DB.prepare("UPDATE users SET spent_micros = 250000 WHERE google_sub = ?")
    .bind("google-sub-stable-001")
    .run();
  const start3 = await handleFetch(new Request(`${ORIGIN}/api/auth/google/start`), env, fakeFetch);
  const authUrl3 = new URL(start3.headers.get("Location") || "");
  fakeFetch.lastNonce = authUrl3.searchParams.get("nonce") || "";
  const cb3 = await handleFetch(
    new Request(`${ORIGIN}/api/auth/google/callback?state=${authUrl3.searchParams.get("state")}&code=c3`),
    env,
    fakeFetch,
  );
  const me3 = await (
    await handleFetch(new Request(`${ORIGIN}/api/auth/me`, { headers: { Cookie: (cb3.headers.get("Set-Cookie") || "").split(";")[0] } }), env)
  ).json();
  assert.equal(me3.user.sub, "google-sub-stable-001");
  assert.equal(me3.user.email, "judge1-new-domain@example.org");
  assert.equal(me3.credits.spent_usd, 0.25);
  assert.equal(me3.credits.remaining_usd, 0.75);
});

test("10 global / 1 per-user Live concurrency, atomic credits, termination, and cron expiration", async () => {
  const env = makeEnv();
  let intSeq = 0;
  const deletedIds = [];
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith("/interactions")) {
      intSeq += 1;
      return new Response(JSON.stringify({ id: `int_${intSeq}` }), { status: 200 });
    }
    if (u.endsWith("/auth_tokens")) {
      return new Response(JSON.stringify({ auth_token: "auth_tokens/tok", expires_at: "2027-01-01T10:00:00Z" }), {
        status: 200,
      });
    }
    if (init?.method === "DELETE") {
      deletedIds.push(u.split("/").pop());
      return new Response("{}", { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const cookies = [];
  for (let i = 1; i <= 11; i += 1) {
    cookies.push(await createTestUserCookie(env, `sub-user-${i}`, `u${i}@example.org`));
  }

  const startSession = (cookie) =>
    handleFetch(
      new Request(`${ORIGIN}/api/live/sessions`, {
        method: "POST",
        headers: {
          Origin: ORIGIN,
          "X-KnowRelay-CSRF": "1",
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          package_id: "origami-p3-part1-full",
          action_id: "act_fold_half",
          model: "gemini-live-1",
          max_duration_seconds: 300,
        }),
      }),
      env,
      fakeFetch,
    );

  // 10 distinct users succeed simultaneously
  const grants = [];
  for (let i = 0; i < 10; i += 1) {
    const r = await startSession(cookies[i]);
    assert.equal(r.status, 201, `User ${i + 1} should succeed`);
    grants.push(await r.json());
  }

  // 11th distinct user blocked by global cap (10)
  const eleventh = await startSession(cookies[10]);
  assert.equal(eleventh.status, 429);
  assert.equal((await eleventh.json()).error, "global_concurrency_limit_reached");

  // User 1 terminates -> releases slot & unused reserve; User 11 can now start
  const term1 = await handleFetch(
    new Request(`${ORIGIN}/api/live/sessions/${grants[0].session_id}/terminate`, {
      method: "POST",
      headers: { Origin: ORIGIN, "X-KnowRelay-CSRF": "1", Cookie: cookies[0] },
    }),
    env,
    fakeFetch,
  );
  assert.equal(term1.status, 200);
  const termJson = await term1.json();
  assert.ok(termJson.charged_cost_usd < 0.01);
  assert.ok(termJson.credits.remaining_usd > 0.99);

  // Now User 11 starts cleanly
  const eleventhOk = await startSession(cookies[10]);
  assert.equal(eleventhOk.status, 201);

  // 2nd concurrent session for User 11 blocked by per-user limit (1)
  const dupUser11 = await startSession(cookies[10]);
  assert.equal(dupUser11.status, 429);
  assert.equal((await dupUser11.json()).error, "user_concurrency_limit_reached");

  // Expire User 2's session artificially & verify reaper calls DELETE + releases reserve
  await env.DB.prepare("UPDATE reservations SET expires_at_ms = ? WHERE reservation_id = ?")
    .bind(Date.now() - 10_000, grants[1].session_id)
    .run();
  const reaped = await reapExpiredLiveSessions(env.DB, {
    geminiApiKey: MOCK_UPSTREAM_AUTH,
    fetchImpl: fakeFetch,
  });
  assert.equal(reaped.reaped, 1);
  assert.equal(reaped.deletedUpstream, 1);
  assert.ok(deletedIds.includes(grants[1].interaction_id));
  const u2Row = await env.DB.prepare("SELECT reserved_micros, spent_micros FROM users WHERE google_sub = ?")
    .bind("sub-user-2")
    .first();
  assert.equal(u2Row.reserved_micros, 0);
  assert.ok(u2Row.spent_micros > 0);

  // User credit exhaustion -> 402
  const brokeCookie = await createTestUserCookie(env, "sub-broke", "broke@example.org");
  await env.DB.prepare("UPDATE users SET spent_micros = 999000 WHERE google_sub = ?")
    .bind("sub-broke")
    .run();
  const brokeRes = await startSession(brokeCookie);
  assert.equal(brokeRes.status, 402);
  assert.equal((await brokeRes.json()).error, "user_credit_exhausted");

  // Global demo pool exhaustion -> 402 (and rolls back user reservation atomically!)
  const richCookie = await createTestUserCookie(env, "sub-rich", "rich@example.org");
  await env.DB.prepare("UPDATE budget_pool SET pool_limit_micros = spent_micros + reserved_micros + 100 WHERE id = 1").run();
  const poolRes = await startSession(richCookie);
  assert.equal(poolRes.status, 402);
  assert.equal((await poolRes.json()).error, "global_pool_exhausted");
  const richAfter = await env.DB.prepare("SELECT reserved_micros FROM users WHERE google_sub = ?")
    .bind("sub-rich")
    .first();
  assert.equal(richAfter.reserved_micros, 0);
});

test("private user package isolation, explicit publish, progress sync, and owner admin controls", async () => {
  const env = makeEnv();
  const cookieA = await createTestUserCookie(env, "sub-alice", "alice@example.org", "Alice");
  const cookieB = await createTestUserCookie(env, "sub-bob", "bob@example.org", "Bob");

  const mockDraft = {
    source_language: "en",
    target_language: "en",
    task: {
      title: { source_text: "Alice Private Knot", english_literal: "Alice Private Knot", english_technical: "Alice Private Knot" },
      description: { source_text: "Desc", english_literal: "Desc", english_technical: "Desc" },
      objectives: ["Tie knot"],
    },
    stages: [{ stage_id: "stg_1", order: 1, title: { source_text: "S1", english_literal: "S1", english_technical: "S1" }, summary: "Prep" }],
    actions: [{
      action_id: "act_1",
      stage_id: "stg_1",
      order: 1,
      title: { source_text: "Loop", english_literal: "Loop", english_technical: "Loop" },
      instruction: { source_text: "Make a loop.", english_literal: "Make a loop.", english_technical: "Make a loop." },
      evidence_ids: ["ev_1"],
      epistemic_status: "observed_action",
    }],
    evidence: [{
      evidence_id: "ev_1",
      start_time: "00:01",
      end_time: "00:05",
      modality: "visual",
      epistemic_status: "observed_action",
      visual_observation: "Hand forms a simple loop.",
    }],
  };
  const fakeFetch = async (url) => {
    const u = String(url);
    if (u.includes("/upload/v1beta/files")) {
      return new Response("{}", { status: 200, headers: { "X-Goog-Upload-URL": "https://upload.stub/s1" } });
    }
    if (u === "https://upload.stub/s1") {
      return new Response(JSON.stringify({ file: { name: "files/f1", uri: "https://files.stub/f1", state: "ACTIVE" } }), { status: 200 });
    }
    if (u.includes(":generateContent")) {
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(mockDraft) }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 500, thoughtsTokenCount: 0 },
      }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  };

  const aHdr = { Origin: ORIGIN, "X-KnowRelay-CSRF": "1", Cookie: cookieA, "Content-Type": "application/json" };
  const bHdr = { Origin: ORIGIN, "X-KnowRelay-CSRF": "1", Cookie: cookieB, "Content-Type": "application/json" };

  // Alice creates & uploads
  const cRes = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs`, {
      method: "POST",
      headers: aHdr,
      body: JSON.stringify({
        title: "Alice Private Knot",
        creator: "Alice",
        license_id: "CC-BY-SA-4.0",
        duration_seconds: 10,
        file_size_bytes: 16,
        mime_type: "video/mp4",
        sha256: "a".repeat(64),
      }),
    }),
    env,
    fakeFetch,
  );
  assert.equal(cRes.status, 201);
  const { job } = await cRes.json();

  await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/media`, {
      method: "PUT",
      headers: { Origin: ORIGIN, "X-KnowRelay-CSRF": "1", Cookie: cookieA, "Content-Type": "video/mp4", "Content-Length": "16" },
      body: new TextEncoder().encode("0123456789abcdef"),
    }),
    env,
    fakeFetch,
  );
  await handleFetch(new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/gemini-upload`, { method: "POST", headers: aHdr }), env, fakeFetch);
  const extRes = await handleFetch(new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/extract`, { method: "POST", headers: aHdr }), env, fakeFetch);
  assert.equal(extRes.status, 200);

  // Bob cannot view Alice's draft (404)
  const bobDraft = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/view`, { headers: { Cookie: cookieB } }),
    env,
  );
  assert.equal(bobDraft.status, 404);

  // Alice saves privately (default)
  const savePriv = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/publish`, {
      method: "POST",
      headers: aHdr,
      body: JSON.stringify({ visibility: "private" }),
    }),
    env,
  );
  assert.equal(savePriv.status, 200);
  assert.equal((await savePriv.json()).visibility, "private");

  // Alice sees it in my_packages and can stream HTTP 206; Bob & anonymous get 404
  const aliceList = await (await handleFetch(new Request(`${ORIGIN}/api/packages`, { headers: { Cookie: cookieA } }), env)).json();
  assert.equal(aliceList.my_packages.length, 1);
  assert.equal(aliceList.packages.some((p) => p.package_id === job.package_id), false);

  const bobList = await (await handleFetch(new Request(`${ORIGIN}/api/packages`, { headers: { Cookie: cookieB } }), env)).json();
  assert.equal(bobList.my_packages.length, 0);
  assert.equal(bobList.packages.some((p) => p.package_id === job.package_id), false);

  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/packages/${job.package_id}`, { headers: { Cookie: cookieA } }), env)).status, 200);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/packages/${job.package_id}`, { headers: { Cookie: cookieB } }), env)).status, 404);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/packages/${job.package_id}`), env)).status, 404);

  assert.equal((await handleFetch(new Request(`${ORIGIN}/media/${job.media_id}`, { headers: { Cookie: cookieA, Range: "bytes=0-3" } }), env)).status, 206);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/media/${job.media_id}`, { headers: { Cookie: cookieB, Range: "bytes=0-3" } }), env)).status, 404);

  // Alice explicitly publishes -> Bob & anonymous can now access it
  const pubBad = await handleFetch(
    new Request(`${ORIGIN}/api/packages/${job.package_id}/visibility`, {
      method: "PATCH",
      headers: aHdr,
      body: JSON.stringify({ visibility: "public", attribution_confirmed: false }),
    }),
    env,
  );
  assert.equal(pubBad.status, 400);

  const pubOk = await handleFetch(
    new Request(`${ORIGIN}/api/packages/${job.package_id}/visibility`, {
      method: "PATCH",
      headers: aHdr,
      body: JSON.stringify({ visibility: "public", attribution_confirmed: true }),
    }),
    env,
  );
  assert.equal(pubOk.status, 200);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/packages/${job.package_id}`), env)).status, 200);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/media/${job.media_id}`, { headers: { Range: "bytes=2-5" } }), env)).status, 206);

  // Server-synced progress
  const putProg = await handleFetch(
    new Request(`${ORIGIN}/api/progress/${job.package_id}`, {
      method: "PUT",
      headers: aHdr,
      body: JSON.stringify({ currentIndex: 1, statuses: { act_1: "completed" } }),
    }),
    env,
  );
  assert.equal(putProg.status, 200);
  const getProg = await (await handleFetch(new Request(`${ORIGIN}/api/progress/${job.package_id}`, { headers: { Cookie: cookieA } }), env)).json();
  assert.equal(getProg.progress.statuses.act_1, "completed");

  // Core package delete protection
  assert.equal(
    (await handleFetch(new Request(`${ORIGIN}/api/packages/pottery-p1-seq`, { method: "DELETE", headers: aHdr }), env)).status,
    403,
  );
  // Bob cannot delete Alice's package
  assert.equal(
    (await handleFetch(new Request(`${ORIGIN}/api/packages/${job.package_id}`, { method: "DELETE", headers: bHdr }), env)).status,
    404,
  );

  // Owner maintenance API works via Bearer token and rejects normal user
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/admin/summary`, { headers: { Cookie: cookieA } }), env)).status, 403);
  const adminSum = await handleFetch(
    new Request(`${ORIGIN}/api/admin/summary`, { headers: { Authorization: `Bearer ${OWNER_TOKEN}` } }),
    env,
  );
  assert.equal(adminSum.status, 200);
  const sumJson = await adminSum.json();
  assert.equal(sumJson.pool.pool_limit_usd, 20);
  assert.equal(sumJson.overview.total_registered_users, 2);
  assert.equal(sumJson.overview.user_packages_created, 1);
  assert.equal(sumJson.users.every((u) => u.google_sub !== "owner_cli_service"), true);
});

test("admin dashboard authorization, enriched metrics, inference pause, and session termination", async () => {
  const env = makeEnv({ KNOWRELAY_OWNER_EMAIL: "boss@example.org" });
  const adminCookie = await createTestUserCookie(env, "sub-boss", "boss@example.org", "Boss Admin");
  const userCookie = await createTestUserCookie(env, "sub-learner", "learner@example.org", "Learner");

  const adminHdr = { Origin: ORIGIN, "X-KnowRelay-CSRF": "1", Cookie: adminCookie, "Content-Type": "application/json" };
  const userHdr = { Origin: ORIGIN, "X-KnowRelay-CSRF": "1", Cookie: userCookie, "Content-Type": "application/json" };

  // /api/auth/me exposes is_owner strictly for configured admin email
  const meAdmin = await (await handleFetch(new Request(`${ORIGIN}/api/auth/me`, { headers: { Cookie: adminCookie } }), env)).json();
  const meUser = await (await handleFetch(new Request(`${ORIGIN}/api/auth/me`, { headers: { Cookie: userCookie } }), env)).json();
  assert.equal(meAdmin.user.is_owner, true);
  assert.equal(meUser.user.is_owner, false);

  // /admin/ page headers enforce noindex + no-store
  const adminPage = await handleFetch(new Request(`${ORIGIN}/admin/`), env);
  assert.equal(adminPage.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(adminPage.headers.get("Cache-Control"), "no-store");

  // Anonymous (401) and ordinary user (403) blocked from every admin endpoint
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/admin/summary`), env)).status, 401);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/admin/pool`, { method: "POST", headers: { Origin: ORIGIN, "X-KnowRelay-CSRF": "1", "Content-Type": "application/json" }, body: JSON.stringify({ inference_paused: true }) }), env)).status, 401);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/admin/summary`, { headers: { Cookie: userCookie } }), env)).status, 403);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/admin/pool`, { method: "POST", headers: userHdr, body: JSON.stringify({ inference_paused: true }) }), env)).status, 403);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/admin/users/sub-learner/credit`, { method: "POST", headers: userHdr, body: JSON.stringify({ add_credit_usd: 5 }) }), env)).status, 403);
  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/admin/sessions/sess_fake/terminate`, { method: "POST", headers: userHdr }), env)).status, 403);

  // Learner starts a live session
  let deletedIds = [];
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith("/interactions") && init?.method === "POST") {
      return new Response(JSON.stringify({ id: "int_adm_1" }), { status: 200 });
    }
    if (u.includes("/auth_tokens")) {
      return new Response(JSON.stringify({ auth_token: MOCK_UPSTREAM_AUTH, expires_at: "2027-01-01T00:00:00Z" }), { status: 200 });
    }
    if (init?.method === "DELETE") {
      deletedIds.push(u.split("/").pop());
      return new Response("{}", { status: 200 });
    }
    return new Response("{}", { status: 200 });
  };

  const liveRes = await handleFetch(
    new Request(`${ORIGIN}/api/live/sessions`, {
      method: "POST",
      headers: userHdr,
      body: JSON.stringify({ package_id: "pottery-p1-seq", action_id: "act_1", model: "gemini-live-1" }),
    }),
    env,
    fakeFetch,
  );
  assert.equal(liveRes.status, 201);
  const { session_id: sessionId } = await liveRes.json();

  // Admin summary contains active session WITHOUT interaction_id and rich breakdown/overview
  const sumRes = await handleFetch(new Request(`${ORIGIN}/api/admin/summary`, { headers: { Cookie: adminCookie } }), env);
  assert.equal(sumRes.status, 200);
  const sum = await sumRes.json();
  assert.equal(sum.overview.total_registered_users, 2);
  assert.equal(sum.overview.active_coaching_sessions, 1);
  assert.equal(sum.active_reservations.length, 1);
  assert.equal("interaction_id" in sum.active_reservations[0], false);
  assert.equal(sum.billing_basis.basis, "conservative_local_estimate");
  assert.equal(sum.billing_basis.confirmed_total_usd, null);

  // Admin terminates learner's active session cleanly
  const termRes = await handleFetch(
    new Request(`${ORIGIN}/api/admin/sessions/${sessionId}/terminate`, { method: "POST", headers: adminHdr }),
    env,
    fakeFetch,
  );
  assert.equal(termRes.status, 200);
  assert.deepEqual(deletedIds, ["int_adm_1"]);

  // Verify completed session and breakdowns update
  const sumAfter = await (await handleFetch(new Request(`${ORIGIN}/api/admin/summary`, { headers: { Cookie: adminCookie } }), env)).json();
  assert.equal(sumAfter.overview.active_coaching_sessions, 0);
  assert.equal(sumAfter.overview.completed_coaching_sessions, 1);
  assert.equal(sumAfter.breakdowns.by_operation.live_coaching.count, 1);
  assert.equal(sumAfter.breakdowns.by_model[0].model_id, "gemini-live-1");
  assert.equal(sumAfter.breakdowns.by_user[0].email, "learner@example.org");
  assert.equal(sumAfter.breakdowns.by_date.length, 1);
  assert.equal(sumAfter.recent_ledger[0].outcome, "settled");

  // Admin pauses paid inference -> blocks live/create/estimate while public /api/packages stays 200
  const pauseRes = await handleFetch(
    new Request(`${ORIGIN}/api/admin/pool`, {
      method: "POST",
      headers: adminHdr,
      body: JSON.stringify({ inference_paused: true }),
    }),
    env,
  );
  assert.equal(pauseRes.status, 200);
  assert.equal((await pauseRes.json()).pool.inference_paused, true);

  assert.equal((await handleFetch(new Request(`${ORIGIN}/api/packages`), env)).status, 200);
  const pausedLive = await handleFetch(
    new Request(`${ORIGIN}/api/live/sessions`, {
      method: "POST",
      headers: userHdr,
      body: JSON.stringify({ package_id: "pottery-p1-seq", action_id: "act_1", model: "gemini-live-1" }),
    }),
    env,
    fakeFetch,
  );
  assert.equal(pausedLive.status, 503);
  assert.equal((await pausedLive.json()).error, "inference_paused");

  const pausedJob = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs`, {
      method: "POST",
      headers: userHdr,
      body: JSON.stringify({ title: "Blocked", creator: "L", duration_seconds: 10, file_size_bytes: 16, mime_type: "video/mp4", sha256: "b".repeat(64) }),
    }),
    env,
    fakeFetch,
  );
  assert.equal(pausedJob.status, 503);
  assert.equal((await pausedJob.json()).error, "inference_paused");

  const pausedEst = await (await handleFetch(
    new Request(`${ORIGIN}/api/create/estimate`, {
      method: "POST",
      headers: userHdr,
      body: JSON.stringify({ duration_seconds: 10, model_id: "gemini-3.8-flash" }),
    }),
    env,
  )).json();
  assert.equal(pausedEst.budget.sufficient, false);
  assert.equal(pausedEst.budget.reason, "inference_paused");

  // Resume paid inference restores live coaching
  await handleFetch(
    new Request(`${ORIGIN}/api/admin/pool`, {
      method: "POST",
      headers: adminHdr,
      body: JSON.stringify({ inference_paused: false }),
    }),
    env,
  );
  const resumedLive = await handleFetch(
    new Request(`${ORIGIN}/api/live/sessions`, {
      method: "POST",
      headers: userHdr,
      body: JSON.stringify({ package_id: "pottery-p1-seq", action_id: "act_1", model: "gemini-live-1" }),
    }),
    env,
    fakeFetch,
  );
  assert.equal(resumedLive.status, 201);
});

test("evidence translation endpoint generates once, persists literal translations, and reuses cache", async () => {
  const baseView = {
    package_id: "demo-grafting-01",
    title: { source_language: "pt-BR", source_text: "Enxertia", translations: {} },
    languages: [
      { code: "pt-BR", is_source: true, display_label: "Português (Brasil)" },
      { code: "en", is_source: false, display_label: "English" },
    ],
    evidence_explorer: [
      {
        evidence_id: "ev_1",
        media_id: "m1",
        start_ms: 1000,
        end_ms: 5000,
        timestamp_label: "00:01–00:05",
        modality: "audiovisual",
        epistemic_status: "spoken_instruction",
        excerpt_type: "verbatim_quotation",
        source_excerpt: "Inglês simples, você pega aqui, ó.",
        english_gloss: "Simple whip graft, you take it here, look.",
        visual_observation: "Demonstrator slices a diagonal bevel with a razor blade.",
        linked_action_ids: ["act_1"],
        linked_claim_ids: [],
      },
    ],
  };
  const bucket = createInMemoryBucket({
    "packages/demo-grafting-01.view.json": JSON.stringify(baseView),
  });
  const env = makeEnv({ MEDIA_BUCKET: bucket });
  let calls = 0;
  const fakeFetch = async (url) => {
    calls += 1;
    assert.match(String(url), /gemini-3\.8-flash:generateContent/);
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    items: [
                      {
                        id: "ev_1",
                        literal_translation: "Simple English, you take here, look.",
                        visual_observation:
                          "Demonstrator slices a diagonal bevel with a razor blade.",
                        why_video_matters:
                          "Speech points visually (“here / like this / ó”). Shows exact spatial geometry, angle, or alignment that words alone leave vague.",
                        ambiguities: [],
                      },
                    ],
                  }),
                },
              ],
            },
            finishReason: "STOP",
          },
        ],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 80, thoughtsTokenCount: 0 },
      }),
      { status: 200 },
    );
  };

  const first = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`),
    env,
    fakeFetch,
  );
  assert.equal(first.status, 200);
  const firstJson = await first.json();
  assert.equal(firstJson.language, "en");
  assert.equal(
    firstJson.translations.ev_1.literal_translation,
    "Simple English, you take here, look.",
  );
  assert.equal(calls, 1);

  // Persisted into R2 package view
  const persisted = JSON.parse(await bucket.get("packages/demo-grafting-01.view.json").then((o) => o.text()));
  assert.equal(
    persisted.evidence_explorer[0].translations.en.literal_translation,
    "Simple English, you take here, look.",
  );

  // Second request reuses persisted translation and makes zero inference calls
  const second = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`),
    env,
    fakeFetch,
  );
  assert.equal(second.status, 200);
  assert.equal(calls, 1);

  // Source language is not a translatable target
  const sourceReq = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/pt-BR`),
    env,
    fakeFetch,
  );
  assert.equal(sourceReq.status, 400);
  assert.equal(calls, 1);
});
