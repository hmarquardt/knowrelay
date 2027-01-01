import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { __clearJwksCacheForTests, mintUserSessionCookieValue, toBase64Url } from "../src/auth.ts";
import {
  acquireDistributedLock,
  insertUserPackage,
  reapExpiredLiveSessions,
  releaseDistributedLock,
  reserveBudgetAtomic,
  settleReservationAtomic,
} from "../src/db.ts";
import { handleFetch } from "../src/index.ts";
import { requestEvidenceTranslations } from "../src/evidenceTranslation.ts";

if (!crypto.DigestStream) {
  crypto.DigestStream = class DigestStream extends WritableStream {
    constructor(algorithm) {
      const hash = createHash(algorithm);
      let finish;
      const digest = new Promise((resolve) => { finish = resolve; });
      super({
        write(chunk) { hash.update(chunk); },
        close() { finish(Uint8Array.from(hash.digest()).buffer); },
      });
      this.digest = digest;
    }
  };
}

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
  raw.exec(fs.readFileSync(new URL("../migrations/0003_media_transfers.sql", import.meta.url), "utf-8"));
  return {
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const results = statements.map((stmt) => stmt.execute());
        raw.exec("COMMIT");
        return results;
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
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
          return this.execute();
        },
        execute() {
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
  const pendingUploads = new Map();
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
      return { key, size: entry.bytes.byteLength, httpMetadata: { contentType: entry.contentType },
        customMetadata: entry.customMetadata };
    },
    async get(key, opts) {
      const entry = store.get(key);
      if (!entry) return null;
      const offset = opts?.range?.offset ?? 0;
      const length = opts?.range?.length ?? entry.bytes.byteLength - offset;
      const slice = entry.bytes.slice(offset, offset + length);
      return {
        key,
        size: entry.bytes.byteLength,
        customMetadata: entry.customMetadata,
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
      customMetadata: options?.customMetadata,
      });
    },
    async createMultipartUpload(key, options) {
      const id = crypto.randomUUID();
      pendingUploads.set(id, { key, options, chunks: new Map() });
      return this.resumeMultipartUpload(key, id);
    },
    resumeMultipartUpload(key, uploadId) {
      const lookup = () => {
        const state = pendingUploads.get(uploadId);
        if (!state || state.key !== key) throw new Error("No such upload (10024)");
        return state;
      };
      return {
        uploadId,
        async uploadPart(partNumber, body) {
          const value = new Uint8Array(body);
          const etag = createHash("sha256").update(value).digest("hex");
          lookup().chunks.set(partNumber, { value, etag });
          return { partNumber, etag };
        },
        async complete(parts) {
          const state = lookup();
          const content = parts.map(({ partNumber, etag }) => {
            const chunk = state.chunks.get(partNumber);
            assert.equal(chunk.etag, etag);
            return chunk.value;
          });
          store.set(key, {
            bytes: Buffer.concat(content), contentType: state.options.httpMetadata.contentType,
            customMetadata: state.options.customMetadata,
          });
          pendingUploads.delete(uploadId);
        },
        async abort() {
          lookup();
          pendingUploads.delete(uploadId);
        },
      };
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
  const mockTranscript = {
    source_language: "en",
    speech_present: true,
    coverage_notes: "Complete coverage.",
    segments: [{
      segment_id: "tseg_001",
      start_time: "00:00",
      end_time: "00:04",
      speaker_label: "demonstrator",
      intelligibility: "clear",
      source_text: "Let's tie a simple loop.",
      uncertainty_note: "",
    }],
  };
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/upload/v1beta/files")) {
      return new Response("{}", { status: 200, headers: { "X-Goog-Upload-URL": "https://generativelanguage.googleapis.com/upload/s1" } });
    }
    if (u === "https://generativelanguage.googleapis.com/upload/s1") {
      return new Response(JSON.stringify({ file: { name: "files/f1", uri: "https://files.stub/f1", state: "ACTIVE" } }), { status: 200 });
    }
    if (u.includes(":generateContent")) {
      const body = JSON.parse(String(init?.body || "{}"));
      const prompt = (body.contents?.[0]?.parts || [])
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("\n");
      const payload = prompt.includes("dedicated full-transcript transcription pass")
        ? mockTranscript
        : mockDraft;
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] }, finishReason: "STOP" }],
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
  const aliceView = await (await handleFetch(new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/view`, { headers: { Cookie: cookieA } }), env)).json();
  assert.equal(aliceView.view.transcript.segments.length, 1);
  assert.equal(aliceView.view.transcript.segments[0].source_text, "Let's tie a simple loop.");
  assert.ok(await env.MEDIA_BUCKET.get(`drafts/${job.job_id}/transcript.json`));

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

const TRANSLATION_VIEW_BASE = {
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

const COMPLETE_TRANSLATION = {
  language: "en",
  literal_translation: "Simple English, you take here, look.",
  procedural_interpretation:
    "In this grafting lesson, the speaker names the simple-English (simple whip) graft.",
  visual_observation: "Demonstrator slices a diagonal bevel with a razor blade.",
  why_video_matters:
    "Speech points visually (“here / like this / ó”). Shows exact spatial geometry, angle, or alignment that words alone leave vague.",
  ambiguities: [],
  provenance: {
    generator_type: "model",
    model_id: "gemini-3.8-flash",
    prompt_version: "evidence-translation-v2",
    created_at: "2027-01-01T00:00:00Z",
    review_status: "unreviewed",
    reviewer_note: "Test fixture.",
  },
};

function mockTranslationFetch(counter, options = {}) {
  return async (url) => {
    counter.calls += 1;
    assert.match(String(url), /gemini-3\.8-flash:generateContent/);
    if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    if (options.httpStatus && options.httpStatus !== 200) {
      return new Response("upstream failure", { status: options.httpStatus });
    }
    const text = options.rawText !== undefined
      ? options.rawText
      : JSON.stringify({
          items: options.items || [
            {
              id: "ev_1",
              literal_translation: COMPLETE_TRANSLATION.literal_translation,
              procedural_interpretation: COMPLETE_TRANSLATION.procedural_interpretation,
              visual_observation: COMPLETE_TRANSLATION.visual_observation,
              why_video_matters: COMPLETE_TRANSLATION.why_video_matters,
              ambiguities: [],
            },
          ],
        });
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: { parts: [{ text }] },
            finishReason: options.finishReason || "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: options.inputTokens ?? 100,
          candidatesTokenCount: options.outputTokens ?? 80,
          thoughtsTokenCount: options.thinkingTokens ?? 0,
        },
      }),
      { status: 200 },
    );
  };
}

function ownerHeaders(cookie) {
  return {
    Origin: ORIGIN,
    "X-KnowRelay-CSRF": "1",
    Cookie: cookie,
    "Content-Type": "application/json",
  };
}

test("anonymous GET returns cached evidence translations without inference or R2 writes", async () => {
  const cachedView = {
    ...TRANSLATION_VIEW_BASE,
    evidence_explorer: [
      {
        ...TRANSLATION_VIEW_BASE.evidence_explorer[0],
        translations: { en: COMPLETE_TRANSLATION },
      },
    ],
  };
  const bucket = createInMemoryBucket({
    "packages/demo-grafting-01.view.json": JSON.stringify(cachedView),
  });
  let putCount = 0;
  const origPut = bucket.put.bind(bucket);
  bucket.put = async (...args) => {
    putCount += 1;
    return origPut(...args);
  };
  const env = makeEnv({ MEDIA_BUCKET: bucket });
  const counter = { calls: 0 };
  const fakeFetch = async () => {
    counter.calls += 1;
    throw new Error("inference must not be called on anonymous GET");
  };
  const res = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`),
    env,
    fakeFetch,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.complete, true);
  assert.equal(body.unavailable, false);
  assert.equal(body.translations.ev_1.literal_translation, "Simple English, you take here, look.");
  assert.equal(counter.calls, 0);
  assert.equal(putCount, 0);
  const stored = JSON.parse(await bucket.get("packages/demo-grafting-01.view.json").then((o) => o.text()));
  assert.deepEqual(stored, cachedView);
});

test("anonymous GET cache miss returns honest unavailable state with zero inference and zero writes", async () => {
  const initial = JSON.stringify(TRANSLATION_VIEW_BASE);
  const bucket = createInMemoryBucket({
    "packages/demo-grafting-01.view.json": initial,
  });
  let putCount = 0;
  const origPut = bucket.put.bind(bucket);
  bucket.put = async (...args) => {
    putCount += 1;
    return origPut(...args);
  };
  const env = makeEnv({ MEDIA_BUCKET: bucket });
  const counter = { calls: 0 };
  const fakeFetch = async () => {
    counter.calls += 1;
    throw new Error("inference must not be called on anonymous GET cache miss");
  };
  const res = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`),
    env,
    fakeFetch,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.complete, false);
  assert.equal(body.unavailable, true);
  assert.deepEqual(body.missing_ids, ["ev_1"]);
  assert.deepEqual(body.translations, {});
  assert.equal(counter.calls, 0);
  assert.equal(putCount, 0);
  const storedText = await bucket.get("packages/demo-grafting-01.view.json").then((o) => o.text());
  assert.equal(storedText, initial);
  const ledger = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM usage_ledger").first();
  assert.equal(Number(ledger.cnt), 0);
});

test("private translation GET with an owner bearer does not create a D1 account", async () => {
  const key = "private/demo-grafting-01.view.json";
  const env = makeEnv({
    MEDIA_BUCKET: createInMemoryBucket({ [key]: JSON.stringify(TRANSLATION_VIEW_BASE) }),
  });
  await createTestUserCookie(env, "private-author", "author@example.test");
  await insertUserPackage(env.DB, {
    package_id: "demo-grafting-01", owner_sub: "private-author", media_id: "private-media",
    file_ext: "webm", mime_type: "video/webm", visibility: "private",
    title: "Private grafting example", description: "", creator: "Test",
    license_id: "CC-BY-SA-4.0", license_url: "https://creativecommons.org/licenses/by-sa/4.0/",
    attribution_confirmed: 1, r2_view_key: key, r2_package_key: "private/package.json",
    r2_media_key: "private/media.webm", entry_json: "{}", created_at_ms: 1,
    updated_at_ms: 1, published_at_ms: null,
  });
  const url = `${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`;
  const noInference = () => assert.fail("GET must not call an external provider");
  assert.equal((await handleFetch(new Request(url), env, noInference)).status, 404);
  const bearer = new Request(url, { headers: { Authorization: `Bearer ${OWNER_TOKEN}` } });
  assert.equal((await handleFetch(bearer, env, noInference)).status, 200);
  const users = await env.DB.prepare("SELECT google_sub FROM users").all();
  assert.deepEqual(users.results, [{ google_sub: "private-author" }]);
});

test("concurrent reservations and failed settlements preserve D1 balances", async () => {
  const env = makeEnv();
  await createTestUserCookie(env, "budget-test", "budget@example.test");
  await env.DB.prepare("UPDATE users SET credit_limit_micros = 1000").run();
  const params = {
    googleSub: "budget-test", kind: "ingest", modelId: "mock-model",
    reservedMicros: 700, durationSeconds: 30,
  };
  const results = await Promise.all(["one", "two"].map((reservationId) =>
    reserveBudgetAtomic(env.DB, { ...params, reservationId })));
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(results.find((result) => !result.ok).code, "user_credit_exhausted");
  const reservationId = results.find((result) => result.ok).reservation.reservation_id;
  const account = () => env.DB.prepare("SELECT reserved_micros, spent_micros FROM users").first();
  const pool = () => env.DB.prepare("SELECT reserved_micros, spent_micros FROM budget_pool").first();
  assert.deepEqual(await account(), { reserved_micros: 700, spent_micros: 0 });
  assert.deepEqual(await pool(), await account());
  await env.DB.prepare(
    "CREATE TRIGGER fail_ledger BEFORE INSERT ON usage_ledger BEGIN SELECT RAISE(ABORT, 'test failure'); END",
  ).run();
  await assert.rejects(settleReservationAtomic(env.DB, { reservationId, actualMicros: 200 }), /test failure/);
  assert.deepEqual(await account(), { reserved_micros: 700, spent_micros: 0 });
  assert.deepEqual(await pool(), await account());
  const row = await env.DB.prepare("SELECT status FROM reservations WHERE reservation_id = ?")
    .bind(reservationId).first();
  assert.equal(row.status, "active");
  await env.DB.prepare("DROP TRIGGER fail_ledger").run();
  const settled = await Promise.all([1, 2].map(() =>
    settleReservationAtomic(env.DB, { reservationId, actualMicros: 200 })));
  assert.equal(settled.filter((result) => result.ok).length, 1);
  assert.deepEqual(await account(), { reserved_micros: 0, spent_micros: 200 });
  assert.deepEqual(await pool(), await account());
  assert.deepEqual((await env.DB.prepare("SELECT cost_micros FROM usage_ledger").all()).results,
    [{ cost_micros: 200 }]);
});

test("releasing an expired lock cannot remove a replacement lease", async () => {
  const db = createSqliteD1();
  const first = await acquireDistributedLock(db, "txlock:one", 1000, 0);
  assert.ok(first);
  assert.equal(await acquireDistributedLock(db, "txlock:one", 1000, 999), null);
  const replacement = await acquireDistributedLock(db, "txlock:one", 1000, 1000);
  assert.ok(replacement);
  await releaseDistributedLock(db, "txlock:one", first);
  assert.equal(await acquireDistributedLock(db, "txlock:one", 1000, 1500), null);
  await releaseDistributedLock(db, "txlock:one", replacement);
  assert.ok(await acquireDistributedLock(db, "txlock:one", 1000, 1500));
});

test("owner POST evidence translation enforces auth/CSRF, meters usage, persists once, and preserves source wording", async () => {
  const baseView = JSON.parse(JSON.stringify(TRANSLATION_VIEW_BASE));
  const bucket = createInMemoryBucket({
    "packages/demo-grafting-01.view.json": JSON.stringify(baseView),
  });
  const env = makeEnv({
    MEDIA_BUCKET: bucket,
    KNOWRELAY_OWNER_EMAIL: "boss@example.org",
  });
  const ownerCookie = await createTestUserCookie(env, "sub-boss", "boss@example.org", "Boss");
  const counter = { calls: 0 };
  const fakeFetch = mockTranslationFetch(counter, { inputTokens: 220, outputTokens: 130, thinkingTokens: 40 });

  // Unauthenticated rejected before any paid call.
  const unauth = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`, {
      method: "POST",
      headers: { Origin: ORIGIN, "X-KnowRelay-CSRF": "1", "Content-Type": "application/json" },
      body: "{}",
    }),
    env,
    fakeFetch,
  );
  assert.equal(unauth.status, 401);
  assert.equal(counter.calls, 0);

  // Authenticated session without CSRF rejected.
  const noCsrf = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`, {
      method: "POST",
      headers: { Cookie: ownerCookie, "Content-Type": "application/json" },
      body: "{}",
    }),
    env,
    fakeFetch,
  );
  assert.equal(noCsrf.status, 403);
  assert.equal(counter.calls, 0);

  const first = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`, {
      method: "POST",
      headers: ownerHeaders(ownerCookie),
      body: "{}",
    }),
    env,
    fakeFetch,
  );
  assert.equal(first.status, 200);
  const firstJson = await first.json();
  assert.equal(firstJson.complete, true);
  assert.equal(firstJson.generated, true);
  assert.equal(firstJson.translations.ev_1.literal_translation, "Simple English, you take here, look.");
  assert.equal(firstJson.translations.ev_1.procedural_interpretation, COMPLETE_TRANSLATION.procedural_interpretation);
  assert.equal(firstJson.translations.ev_1.provenance.prompt_version, "evidence-translation-v2");
  assert.equal(counter.calls, 1);

  const stored = JSON.parse(await bucket.get("packages/demo-grafting-01.view.json").then((o) => o.text()));
  assert.equal(stored.evidence_explorer[0].source_excerpt, baseView.evidence_explorer[0].source_excerpt);
  assert.equal(
    stored.evidence_explorer[0].translations.en.literal_translation,
    "Simple English, you take here, look.",
  );

  const ledgerRow = await env.DB.prepare(
    "SELECT l.kind AS kind, l.model_id AS model_id, l.input_tokens AS input_tokens, l.output_tokens AS output_tokens, l.thinking_tokens AS thinking_tokens, l.cost_micros AS cost_micros, r.status AS status FROM usage_ledger l JOIN reservations r ON r.reservation_id = l.reservation_id WHERE l.note LIKE 'evidence_translation=%'",
  ).first();
  assert.equal(ledgerRow.kind, "ingest");
  assert.equal(ledgerRow.model_id, "gemini-3.8-flash");
  assert.equal(ledgerRow.input_tokens, 220);
  assert.equal(ledgerRow.output_tokens, 130);
  assert.equal(ledgerRow.thinking_tokens, 40);
  assert.ok(ledgerRow.cost_micros > 0);
  assert.equal(ledgerRow.status, "settled");

  // Repeat call is served from cache with zero new inference.
  const second = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`, {
      method: "POST",
      headers: ownerHeaders(ownerCookie),
      body: "{}",
    }),
    env,
    fakeFetch,
  );
  assert.equal(second.status, 200);
  const secondJson = await second.json();
  assert.equal(secondJson.cached, true);
  assert.equal(counter.calls, 1);
});

test("owner POST translation respects inference pause and depleted personal/global budgets", async () => {
  const baseView = JSON.parse(JSON.stringify(TRANSLATION_VIEW_BASE));
  const bucket = createInMemoryBucket({
    "packages/demo-grafting-01.view.json": JSON.stringify(baseView),
  });
  const env = makeEnv({
    MEDIA_BUCKET: bucket,
    KNOWRELAY_OWNER_EMAIL: "boss@example.org",
  });
  const ownerCookie = await createTestUserCookie(env, "sub-boss", "boss@example.org", "Boss");
  const counter = { calls: 0 };
  const fakeFetch = mockTranslationFetch(counter);

  await env.DB.prepare("UPDATE budget_pool SET inference_paused = 1 WHERE id = 1").run();
  const paused = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`, {
      method: "POST",
      headers: ownerHeaders(ownerCookie),
      body: "{}",
    }),
    env,
    fakeFetch,
  );
  assert.equal(paused.status, 503);
  assert.equal((await paused.json()).error, "inference_paused");
  assert.equal(counter.calls, 0);

  await env.DB.prepare("UPDATE budget_pool SET inference_paused = 0 WHERE id = 1").run();
  await env.DB.prepare("UPDATE users SET credit_limit_micros = 0 WHERE google_sub = ?")
    .bind("sub-boss")
    .run();
  const depletedUser = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`, {
      method: "POST",
      headers: ownerHeaders(ownerCookie),
      body: "{}",
    }),
    env,
    fakeFetch,
  );
  assert.equal(depletedUser.status, 402);
  assert.equal((await depletedUser.json()).error, "user_credit_exhausted");
  assert.equal(counter.calls, 0);

  await env.DB.prepare("UPDATE users SET credit_limit_micros = 1000000 WHERE google_sub = ?")
    .bind("sub-boss")
    .run();
  await env.DB.prepare(
    "UPDATE budget_pool SET pool_limit_micros = spent_micros + reserved_micros WHERE id = 1",
  ).run();
  const depletedPool = await handleFetch(
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`, {
      method: "POST",
      headers: ownerHeaders(ownerCookie),
      body: "{}",
    }),
    env,
    fakeFetch,
  );
  assert.equal(depletedPool.status, 402);
  assert.equal((await depletedPool.json()).error, "global_pool_exhausted");
  assert.equal(counter.calls, 0);
  const stored = JSON.parse(await bucket.get("packages/demo-grafting-01.view.json").then((o) => o.text()));
  assert.deepEqual(stored, baseView);
});

test("concurrent owner POST translation requests perform a single paid generation", async () => {
  const baseView = JSON.parse(JSON.stringify(TRANSLATION_VIEW_BASE));
  const bucket = createInMemoryBucket({
    "packages/demo-grafting-01.view.json": JSON.stringify(baseView),
  });
  const env = makeEnv({
    MEDIA_BUCKET: bucket,
    KNOWRELAY_OWNER_EMAIL: "boss@example.org",
  });
  const ownerCookie = await createTestUserCookie(env, "sub-boss", "boss@example.org", "Boss");
  const counter = { calls: 0 };
  const fakeFetch = mockTranslationFetch(counter, { delayMs: 25 });
  const makeReq = () =>
    new Request(`${ORIGIN}/api/packages/demo-grafting-01/evidence-translations/en`, {
      method: "POST",
      headers: ownerHeaders(ownerCookie),
      body: "{}",
    });
  const [r1, r2] = await Promise.all([
    handleFetch(makeReq(), env, fakeFetch),
    handleFetch(makeReq(), env, fakeFetch),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const [j1, j2] = [await r1.json(), await r2.json()];
  assert.equal(j1.complete, true);
  assert.equal(j2.complete, true);
  assert.equal(counter.calls, 1);
  assert.equal(Boolean(j1.deduplicated) || Boolean(j2.deduplicated), true);
  const stored = JSON.parse(await bucket.get("packages/demo-grafting-01.view.json").then((o) => o.text()));
  assert.equal(stored.evidence_explorer[0].source_excerpt, baseView.evidence_explorer[0].source_excerpt);
  assert.equal(
    stored.evidence_explorer[0].translations.en.literal_translation,
    "Simple English, you take here, look.",
  );
  const reservations = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM reservations WHERE note LIKE 'evidence_translation=%'",
  ).first();
  assert.equal(Number(reservations.cnt), 1);
});

test("upfront ingestion estimate includes literal evidence translation calls and reservation metadata", async () => {
  const env = makeEnv();
  const cookie = await createTestUserCookie(env, "sub-est", "est@example.org", "Estimator");
  const hdr = {
    Origin: ORIGIN,
    "X-KnowRelay-CSRF": "1",
    Cookie: cookie,
    "Content-Type": "application/json",
  };
  const res = await handleFetch(
    new Request(`${ORIGIN}/api/create/estimate`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        duration_seconds: 60,
        model_id: "gemini-3.8-flash",
        media_resolution: "low",
        fps: 1,
        audio_present: true,
        source_language: "pt-BR",
        target_languages: ["en", "es"],
      }),
    }),
    env,
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.estimate.extra_languages_count, 1);
  assert.equal(data.estimate.evidence_translation_languages_count, 2);
  assert.ok(data.estimate.structural_translation_cost_usd > 0);
  assert.ok(data.estimate.evidence_translation_cost_usd > 0);
  assert.ok(data.estimate.extra_translation_cost_usd >= data.estimate.evidence_translation_cost_usd);
  assert.ok(data.estimate.evidence_translation_expected_items >= 20);
  assert.ok(
    data.estimate.total_estimated_cost_usd >
      data.estimate.input_cost_usd + data.estimate.output_cost_usd,
  );

  const sameLang = await handleFetch(
    new Request(`${ORIGIN}/api/create/estimate`, {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        duration_seconds: 60,
        model_id: "gemini-3.8-flash",
        media_resolution: "low",
        fps: 1,
        audio_present: true,
        source_language: "en",
        target_languages: ["en"],
      }),
    }),
    env,
  );
  const sameData = await sameLang.json();
  assert.equal(sameData.estimate.evidence_translation_languages_count, 0);
  assert.equal(sameData.estimate.extra_translation_cost_usd, 0);
});

test("translation request helper accounts usage and missing items on incomplete and failed responses", async () => {
  const evidence = [
    {
      evidence_id: "ev_1",
      modality: "audiovisual",
      excerpt_type: "verbatim_quotation",
      source_excerpt: "Inglês simples, você pega aqui, ó.",
      visual_observation: "Demonstrator slices a diagonal bevel with a razor blade.",
      linked_action_ids: ["act_1"],
    },
    {
      evidence_id: "ev_2",
      modality: "audiovisual",
      excerpt_type: "verbatim_quotation",
      source_excerpt: "Encosta, ó.",
      visual_observation: "Demonstrator aligns scion to rootstock.",
      linked_action_ids: ["act_1"],
    },
  ];
  let calls = 0;
  const incomplete = await requestEvidenceTranslations({
    evidence,
    targetLanguage: "en",
    modelId: "gemini-3.8-flash",
    apiKey: "test-key",
    fetchImpl: mockTranslationFetch({ calls: 0 }, {
      inputTokens: 321,
      outputTokens: 111,
      thinkingTokens: 77,
    }),
  });
  assert.equal(incomplete.ok, true);
  assert.equal(incomplete.complete, false);
  assert.deepEqual(incomplete.missingIds, ["ev_2"]);
  assert.equal(incomplete.usage.inputTokens, 321);
  assert.equal(incomplete.usage.outputTokens, 111);
  assert.equal(incomplete.usage.thinkingTokens, 77);
  assert.equal(incomplete.entries.ev_1.provenance.prompt_version, "evidence-translation-v2");

  const failed = await requestEvidenceTranslations({
    evidence,
    targetLanguage: "en",
    modelId: "gemini-3.8-flash",
    apiKey: "test-key",
    fetchImpl: mockTranslationFetch({ calls: 0 }, { httpStatus: 500 }),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.complete, false);
  assert.deepEqual(failed.missingIds, ["ev_1", "ev_2"]);
  assert.match(failed.error || "", /http_500/);

  const invalidJson = await requestEvidenceTranslations({
    evidence,
    targetLanguage: "en",
    modelId: "gemini-3.8-flash",
    apiKey: "test-key",
    fetchImpl: mockTranslationFetch({ calls: 0 }, {
      rawText: "{not valid json",
      inputTokens: 50,
      outputTokens: 20,
    }),
  });
  assert.equal(invalidJson.ok, false);
  assert.equal(invalidJson.usage.inputTokens, 50);
  assert.equal(invalidJson.usage.outputTokens, 20);
  assert.match(invalidJson.error || "", /invalid_json_output/);
});

test("extraction reserves upfront budget and accounts paid literal evidence translation calls", async () => {
  const env = makeEnv();
  const cookie = await createTestUserCookie(env, "sub-ingest-tx", "ingest-tx@example.org", "Ingest");
  const authHdr = {
    Origin: ORIGIN,
    "X-KnowRelay-CSRF": "1",
    Cookie: cookie,
    "Content-Type": "application/json",
  };
  const jobPayload = {
    title: "Grafting Translation Budget",
    creator: "Test Creator",
    license_id: "CC-BY-SA-4.0",
    duration_seconds: 20,
    file_size_bytes: 16,
    mime_type: "video/mp4",
    sha256: "c".repeat(64),
    source_language: "pt-BR",
    target_languages: ["en"],
    audio_present: true,
    model_id: "gemini-3.8-flash",
    media_resolution: "low",
    fps: 1,
  };
  const estRes = await handleFetch(
    new Request(`${ORIGIN}/api/create/estimate`, {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify(jobPayload),
    }),
    env,
  );
  assert.equal(estRes.status, 200);
  const estJson = await estRes.json();
  assert.equal(estJson.estimate.evidence_translation_languages_count, 1);
  assert.ok(estJson.estimate.evidence_translation_cost_usd > 0);
  assert.ok(estJson.estimate.transcription_cost_usd > 0);
  assert.equal(estJson.estimate.transcript_translation_languages_count, 1);
  assert.ok(estJson.estimate.transcript_translation_cost_usd > 0);

  const createRes = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs`, {
      method: "POST",
      headers: authHdr,
      body: JSON.stringify(jobPayload),
    }),
    env,
  );
  assert.equal(createRes.status, 201);
  const createJson = await createRes.json();
  const { job } = createJson;
  assert.equal(job.estimated_cost_usd, estJson.estimate.total_estimated_cost_usd);
  assert.ok(job.estimated_cost_usd > estJson.estimate.input_cost_usd + estJson.estimate.output_cost_usd);

  const mockDraft = {
    source_language: "pt-BR",
    target_language: "en",
    task: {
      title: { source_text: "Enxertia", english_literal: "Grafting", english_technical: "Grafting" },
      description: { source_text: "Demo", english_literal: "Demo", english_technical: "Demo" },
      objectives: ["Cut stem"],
      prerequisites: [],
      required_materials: ["Knife"],
      material_claims: [],
      safety_considerations: [],
      domain_tags: [],
    },
    stages: [
      {
        stage_id: "stg_1",
        order: 1,
        title: { source_text: "Preparo", english_literal: "Preparation", english_technical: "Preparation" },
        summary: "Prep",
      },
    ],
    actions: [
      {
        action_id: "act_1",
        stage_id: "stg_1",
        order: 1,
        title: { source_text: "Cortar", english_literal: "Cut", english_technical: "Cut stem" },
        instruction: { source_text: "Corte aqui.", english_literal: "Cut here.", english_technical: "Cut here." },
        evidence_ids: ["ev_1"],
        epistemic_status: "spoken_instruction",
      },
    ],
    evidence: [
      {
        evidence_id: "ev_1",
        start_time: "00:01",
        end_time: "00:05",
        modality: "audiovisual",
        epistemic_status: "spoken_instruction",
        excerpt_type: "verbatim_quotation",
        source_excerpt: "Inglês simples, você pega aqui, ó.",
        visual_observation: "Demonstrator shows a diagonal cut on the stem.",
        english_gloss: "Simple whip graft, you take it here, look.",
      },
    ],
    terminology: [],
    uncertainties: [],
  };
  const mockTranscript = {
    source_language: "pt-BR",
    speech_present: true,
    coverage_notes: "Complete coverage.",
    segments: [
      {
        segment_id: "tseg_001",
        start_time: "00:00",
        end_time: "00:06",
        speaker_label: "demonstrator",
        intelligibility: "clear",
        source_text: "Olá, hoje vou mostrar a enxertia.",
        uncertainty_note: "",
      },
      {
        segment_id: "tseg_002",
        start_time: "00:10",
        end_time: "00:15",
        speaker_label: "demonstrator",
        intelligibility: "unintelligible",
        source_text: "",
        uncertainty_note: "Audio obscured by wind.",
      },
    ],
  };
  let translationCalls = 0;
  let transcriptTranslationCalls = 0;
  let transcriptionCalls = 0;
  let mainCalls = 0;
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/upload/v1beta/files")) {
      return new Response("{}", {
        status: 200,
        headers: { "X-Goog-Upload-URL": "https://generativelanguage.googleapis.com/upload/tx-s1" },
      });
    }
    if (u === "https://generativelanguage.googleapis.com/upload/tx-s1") {
      return new Response(
        JSON.stringify({
          file: { name: "files/tx1", uri: "https://files.stub/tx1", state: "ACTIVE" },
        }),
        { status: 200 },
      );
    }
    if (u.includes(":generateContent")) {
      const body = JSON.parse(String(init?.body || "{}"));
      const prompt = (body.contents?.[0]?.parts || [])
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("\n");
      if (prompt.includes("dedicated full-transcript transcription pass")) {
        transcriptionCalls += 1;
        return new Response(JSON.stringify({
          candidates: [{ content: { parts: [{ text: JSON.stringify(mockTranscript) }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 100, thoughtsTokenCount: 0 },
        }), { status: 200 });
      }
      if (prompt.includes("complete timestamped transcript segment by segment")) {
        transcriptTranslationCalls += 1;
        return new Response(JSON.stringify({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  items: [{ id: "tseg_001", translated_text: "Hello, today I will show grafting." }],
                }),
              }],
            },
            finishReason: "STOP",
          }],
          usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 50, thoughtsTokenCount: 0 },
        }), { status: 200 });
      }
      const isTranslation = prompt.includes("procedural_interpretation");
      if (isTranslation) {
        translationCalls += 1;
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
                            procedural_interpretation:
                              "The speaker names the simple-English graft while pointing on screen.",
                            visual_observation:
                              "Demonstrator shows a diagonal cut on the stem.",
                            why_video_matters:
                              "Speech points visually (“here / like this / ó”). Shows exact spatial geometry.",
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
            usageMetadata: {
              promptTokenCount: 300,
              candidatesTokenCount: 100,
              thoughtsTokenCount: 50,
            },
          }),
          { status: 200 },
        );
      }
      mainCalls += 1;
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: JSON.stringify(mockDraft) }] },
              finishReason: "STOP",
            },
          ],
          usageMetadata: {
            promptTokenCount: 1000,
            candidatesTokenCount: 500,
            thoughtsTokenCount: 0,
          },
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  };

  const mediaRes = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/media`, {
      method: "PUT",
      headers: {
        Origin: ORIGIN,
        "X-KnowRelay-CSRF": "1",
        Cookie: cookie,
        "Content-Type": "video/mp4",
        "Content-Length": "16",
      },
      body: new TextEncoder().encode("0123456789abcdef"),
    }),
    env,
    fakeFetch,
  );
  assert.equal(mediaRes.status, 200);
  const gu = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/gemini-upload`, {
      method: "POST",
      headers: authHdr,
    }),
    env,
    fakeFetch,
  );
  assert.equal(gu.status, 200);
  const ext = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/extract`, {
      method: "POST",
      headers: authHdr,
    }),
    env,
    fakeFetch,
  );
  const extText = await ext.text();
  assert.equal(ext.status, 200, extText);
  const extJson = JSON.parse(extText);
  assert.equal(mainCalls, 1);
  assert.equal(translationCalls, 1);
  assert.equal(transcriptionCalls, 1);
  assert.equal(mainCalls, 1);
  assert.equal(translationCalls, 1);
  assert.equal(transcriptTranslationCalls, 1);
  assert.equal(extJson.usage.input_tokens, 1950);
  assert.equal(extJson.usage.output_tokens, 750);
  assert.equal(extJson.usage.thinking_tokens, 50);
  assert.ok(extJson.usage.conservative_cost_usd > 0.008);
  assert.equal(extJson.job.actual_cost_usd, extJson.usage.conservative_cost_usd);
  assert.equal(extJson.job.translation_warnings, undefined);
  assert.equal(extJson.counts.transcript_segments, 2);

  const draftViewRes = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/view`, { headers: { Cookie: cookie } }),
    env,
  );
  assert.equal(draftViewRes.status, 200);
  const draftView = await draftViewRes.json();
  const transcript = draftView.view.transcript;
  assert.equal(transcript.source_language, "pt-BR");
  assert.equal(transcript.segments.length, 2);
  assert.equal(transcript.segments[0].translations.en.text, "Hello, today I will show grafting.");
  assert.equal(transcript.segments[1].intelligibility, "unintelligible");
  assert.equal(transcript.segments[1].source_text, null);
  assert.equal(transcript.segments[1].translations.en, undefined);
  const draftPackage = JSON.parse(await (await env.MEDIA_BUCKET.get(`drafts/${job.job_id}/package.json`)).text());
  assert.equal(draftPackage.transcript.source_language, "pt-BR");
  assert.ok(draftPackage.available_languages.includes("pt-BR"));
  assert.ok(draftPackage.available_languages.includes("en"));
  const transcriptArtifact = JSON.parse(await (await env.MEDIA_BUCKET.get(`drafts/${job.job_id}/transcript.json`)).text());
  assert.equal(transcriptArtifact.translation_runs[0].language, "en");
  assert.ok(transcriptArtifact.translation_runs[0].inference.estimated_cost_usd > 0);

  const reservation = await env.DB.prepare(
    "SELECT reserved_micros, actual_micros, status FROM reservations WHERE package_id = ?",
  )
    .bind(job.package_id)
    .first();
  assert.equal(reservation.status, "settled");
  assert.equal(reservation.reserved_micros, Math.round(job.estimated_cost_usd * 1_000_000));
  assert.equal(reservation.actual_micros, Math.round(extJson.usage.conservative_cost_usd * 1_000_000));
  const ledger = await env.DB.prepare(
    "SELECT input_tokens, output_tokens, thinking_tokens, cost_micros FROM usage_ledger WHERE reservation_id = (SELECT reservation_id FROM reservations WHERE package_id = ?)",
  )
    .bind(job.package_id)
    .first();
  assert.equal(ledger.input_tokens, 1950);
  assert.equal(ledger.output_tokens, 750);
  assert.equal(ledger.thinking_tokens, 50);
  assert.equal(ledger.cost_micros, reservation.actual_micros);

  const viewRes = await handleFetch(
    new Request(`${ORIGIN}/api/create/jobs/${job.job_id}/view`, {
      headers: { Cookie: cookie },
    }),
    env,
  );
  assert.equal(viewRes.status, 200);
  const viewData = await viewRes.json();
  const ev = viewData.view.evidence_explorer[0];
  assert.equal(ev.source_excerpt, "Inglês simples, você pega aqui, ó.");
  assert.equal(ev.translations.en.literal_translation, "Simple English, you take here, look.");
  assert.match(ev.translations.en.procedural_interpretation, /simple-English graft/);
  assert.equal(ev.translations.en.provenance.prompt_version, "evidence-translation-v2");
});

test("multipart video upload resumes per part, checks assembled bytes, and retries Gemini offsets", async () => {
  const env = makeEnv();
  const cookie = await createTestUserCookie(env, "multipart-owner", "multipart@example.test");
  const other = await createTestUserCookie(env, "another-owner", "another@example.test");
  const csrf = ownerHeaders(cookie);
  const makeRequest = (path, method, headers = csrf, body) =>
    new Request(`${ORIGIN}${path}`, { method, headers, body });
  const first = new Uint8Array(8 * 1024 ** 2);
  first[0] = 48;
  const second = new Uint8Array([11, 22, 33]);
  const hash = (value) => createHash("sha256").update(value).digest("hex");
  const created = await handleFetch(makeRequest("/api/create/jobs", "POST", csrf, JSON.stringify({
    title: "Test portrait recording", creator: "Test owner", mime_type: "video/quicktime",
    duration_seconds: 99, file_size_bytes: first.byteLength + second.byteLength,
    sha256: hash(Buffer.concat([first, second])),
  })), env);
  assert.equal(created.status, 201);
  const path = `/api/create/jobs/${(await created.json()).job.job_id}`;
  const start = () => handleFetch(makeRequest(`${path}/upload?action=start`, "POST"), env);
  const abort = () => handleFetch(makeRequest(`${path}/upload`, "DELETE"), env);
  const part = (number, bytes, sha = hash(bytes)) =>
    handleFetch(makeRequest(`${path}/upload?part=${number}`, "PUT", {
      ...csrf, "X-KnowRelay-Part-SHA256": sha,
    }, bytes), env);
  assert.equal((await handleFetch(makeRequest(`${path}/upload?action=start`, "POST", ownerHeaders(other)), env)).status, 404);
  assert.equal((await start()).status, 200);
  assert.equal((await abort()).status, 200);
  assert.equal((await start()).status, 200);
  assert.equal((await part(1, second)).status, 400);
  assert.equal((await part(1, first, hash(second))).status, 422);
  assert.equal((await part(1, first)).status, 200);
  assert.deepEqual((await (await start()).json()).received, [1]);
  const finish = () => handleFetch(makeRequest(`${path}/upload?action=complete`, "POST"), env);
  assert.equal((await finish()).status, 409);
  assert.equal((await part(2, second)).status, 200);
  assert.equal((await finish()).status, 200);
  assert.equal((await (await finish()).json()).complete, true);
  const r2Media = await handleFetch(makeRequest(`${path}/media`, "GET", { Cookie: cookie, Range: "bytes=0-1" }), env);
  assert.equal(r2Media.status, 206);
  assert.equal(r2Media.headers.get("content-type"), "video/quicktime");
  assert.deepEqual([...new Uint8Array(await r2Media.arrayBuffer())], [48, 0]);

  const upstream = "https://generativelanguage.googleapis.com/upload/mock-multipart";
  let attempts = 0;
  const uploads = [];
  const fakeGemini = async (url, init) => {
    assert.equal(init.redirect, "manual");
    const headers = new Headers(init.headers);
    const cmd = headers.get("X-Goog-Upload-Command");
    if (cmd === "start") {
      assert.equal(headers.get("X-Goog-Upload-Header-Content-Type"), "video/mov");
      return new Response(null, { headers: { "X-Goog-Upload-URL": upstream } });
    }
    assert.equal(url, upstream);
    if (cmd === "query") {
      return new Response(null, { headers: { "X-Goog-Upload-Size-Received": first.byteLength.toString() } });
    }
    const body = new Uint8Array(await new Response(init.body).arrayBuffer());
    uploads.push([cmd, headers.get("X-Goog-Upload-Offset"), body.byteLength, hash(body)]);
    attempts += 1;
    if (attempts === 1) return new Response(null, { status: 503 });
    return Response.json({ file: { name: "files/test", uri: upstream, state: "ACTIVE" } });
  };
  const transfer = () => handleFetch(makeRequest(`${path}/gemini-upload`, "POST"), env, fakeGemini);
  assert.equal((await transfer()).status, 502);
  assert.equal((await (await transfer()).json()).state, "ACTIVE");
  assert.deepEqual(uploads, [
    ["upload", "0", first.byteLength, hash(first)],
    ["upload, finalize", String(first.byteLength), second.byteLength, hash(second)],
  ]);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_ledger").first()).n, 0);
});

test("gemini-status is POST-only and preserves auth, ownership, CSRF, and persisted state", async () => {
  const env = makeEnv();
  const cookie = await createTestUserCookie(env, "status-owner", "status-owner@example.test");
  const other = await createTestUserCookie(env, "status-other", "status-other@example.test");
  const csrf = ownerHeaders(cookie);
  const created = await handleFetch(new Request(`${ORIGIN}/api/create/jobs`, {
    method: "POST",
    headers: csrf,
    body: JSON.stringify({
      title: "Gemini status test", creator: "Test owner", mime_type: "video/mp4",
      duration_seconds: 10, file_size_bytes: 16, sha256: "b".repeat(64),
    }),
  }), env);
  assert.equal(created.status, 201);
  const job = (await created.json()).job;
  const jobPath = `/api/create/jobs/${job.job_id}`;
  const media = await handleFetch(new Request(`${ORIGIN}${jobPath}/media`, {
    method: "PUT",
    headers: { ...csrf, "Content-Type": "video/mp4", "Content-Length": "16" },
    body: new TextEncoder().encode("0123456789abcdef"),
  }), env);
  assert.equal(media.status, 200);

  let statusCalls = 0;
  const fakeGemini = async (url, init) => {
    const u = String(url);
    if (u.includes("/upload/v1beta/files")) {
      return new Response("{}", {
        status: 200,
        headers: { "X-Goog-Upload-URL": "https://generativelanguage.googleapis.com/upload/status-s1" },
      });
    }
    if (u === "https://generativelanguage.googleapis.com/upload/status-s1") {
      return Response.json({
        file: { name: "files/status1", uri: "https://files.stub/status1", state: "PROCESSING" },
      });
    }
    if (u === "https://generativelanguage.googleapis.com/v1beta/files/status1") {
      statusCalls += 1;
      assert.equal(init.method, "GET");
      assert.equal(new Headers(init.headers).get("x-goog-api-key"), MOCK_UPSTREAM_AUTH);
      return Response.json({
        name: "files/status1",
        uri: "https://files.stub/status1",
        state: "ACTIVE",
        videoMetadata: { videoDuration: "10s" },
      });
    }
    throw new Error(`Unexpected Gemini URL: ${u}`);
  };

  const uploaded = await handleFetch(new Request(`${ORIGIN}${jobPath}/gemini-upload`, {
    method: "POST",
    headers: csrf,
  }), env, fakeGemini);
  assert.equal(uploaded.status, 200);
  assert.equal((await uploaded.json()).state, "PROCESSING");

  const statusUrl = `${ORIGIN}${jobPath}/gemini-status`;
  const getStatus = await handleFetch(new Request(statusUrl, { method: "GET", headers: csrf }), env, fakeGemini);
  assert.equal(getStatus.status, 405);
  assert.equal((await getStatus.json()).error, "method_not_allowed");

  const noOrigin = await handleFetch(new Request(statusUrl, {
    method: "POST",
    headers: { "X-KnowRelay-CSRF": "1", Cookie: cookie },
  }), env, fakeGemini);
  assert.equal(noOrigin.status, 403);
  assert.equal((await noOrigin.json()).error, "cross_origin_rejected");

  const noCsrf = await handleFetch(new Request(statusUrl, {
    method: "POST",
    headers: { Origin: ORIGIN, Cookie: cookie },
  }), env, fakeGemini);
  assert.equal(noCsrf.status, 403);
  assert.equal((await noCsrf.json()).error, "csrf_header_required");

  const unauthenticated = await handleFetch(new Request(statusUrl, {
    method: "POST",
    headers: { Origin: ORIGIN, "X-KnowRelay-CSRF": "1" },
  }), env, fakeGemini);
  assert.equal(unauthenticated.status, 401);
  assert.equal((await unauthenticated.json()).error, "sign_in_required");

  const wrongOwner = await handleFetch(new Request(statusUrl, {
    method: "POST",
    headers: ownerHeaders(other),
  }), env, fakeGemini);
  assert.equal(wrongOwner.status, 404);
  assert.equal((await wrongOwner.json()).error, "job_not_found");
  assert.equal(statusCalls, 0);

  const polled = await handleFetch(new Request(statusUrl, { method: "POST", headers: csrf }), env, fakeGemini);
  assert.equal(polled.status, 200);
  assert.deepEqual(await polled.json(), { state: "ACTIVE", job_status: "gemini_active" });
  assert.equal(statusCalls, 1);
  const stored = JSON.parse(await (await env.MEDIA_BUCKET.get(`drafts/${job.job_id}/job.json`)).text());
  assert.equal(stored.gemini_file_state, "ACTIVE");
  assert.equal(stored.status, "gemini_active");
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM reservations").first()).n, 0);
});
