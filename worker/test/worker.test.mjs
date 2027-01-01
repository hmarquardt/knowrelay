import assert from "node:assert/strict";
import test from "node:test";
import worker, { __resetLiveBrokerStateForTests, handleFetch } from "../src/index.ts";

const OWNER_TOKEN = ["owner", "mock", "value", "0123456789abcdef"].join("-");
const MOCK_UPSTREAM_AUTH = ["stub", "upstream", "placeholder"].join("-");

function makeEnv(overrides = {}) {
  const packages = {
    "sample-pkg-01": { package_id: "sample-pkg-01", title: "Sample" },
  };
  const manifests = {
    pottery_02: { asset_id: "pottery_02", license_id: "CC-BY-SA-4.0" },
  };
  return {
    PREVIEW_MODE: "false",
    APP_COMMIT_SHA: "abc1234",
    KNOWLEDGE_PACKAGES_JSON: JSON.stringify(packages),
    MEDIA_MANIFESTS_JSON: JSON.stringify(manifests),
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (
          u.pathname === "/" ||
          u.pathname === "/explore/" ||
          u.pathname === "/learn/"
        ) {
          return new Response("<!doctype html><h1>ok</h1>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        if (u.pathname === "/explore/index.html" || u.pathname === "/learn/index.html") {
          return new Response(null, { status: 307, headers: { Location: u.pathname.replace(/index\.html$/, "") } });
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

test("health and version endpoints emit no-store and strict security headers", async () => {
  const res = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/api/health"), makeEnv());
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("X-Frame-Options"), "DENY");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.match(res.headers.get("Content-Security-Policy") || "", /default-src 'self'/);
  assert.doesNotMatch(res.headers.get("Content-Security-Policy") || "", /unsafe-eval|unsafe-inline/);
  assert.match(res.headers.get("Permissions-Policy") || "", /camera=\(\)/);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.inference_enabled, false);
});

test("route-scoped Permissions-Policy and CSP allow camera/mic/Live only on /learn/*", async () => {
  const home = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/"), makeEnv());
  assert.match(home.headers.get("Permissions-Policy") || "", /camera=\(\), microphone=\(\)/);
  assert.doesNotMatch(home.headers.get("Content-Security-Policy") || "", /generativelanguage/);

  const learn = await worker.fetch(
    new Request("https://knowrelay.elasticbanana.com/learn/origami-p3-part1-full/"),
    makeEnv(),
  );
  assert.match(learn.headers.get("Permissions-Policy") || "", /camera=\(self\), microphone=\(self\)/);
  assert.match(learn.headers.get("Content-Security-Policy") || "", /wss:\/\/generativelanguage\.googleapis\.com/);
});

test("packages API validates slugs and returns 400/404 honestly", async () => {
  const ok = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/api/packages/sample-pkg-01"), makeEnv());
  assert.equal(ok.status, 200);
  const bad = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/api/packages/..%2Fsecret"), makeEnv());
  assert.equal(bad.status, 400);
  const miss = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/api/packages/does-not-exist"), makeEnv());
  assert.equal(miss.status, 404);
});

test("live session broker fails closed without config, auth, origin, CSRF, or allowlist", async () => {
  __resetLiveBrokerStateForTests();
  const origin = "https://knowrelay.elasticbanana.com";
  const baseBody = JSON.stringify({
    package_id: "origami-p3-part1-full",
    action_id: "act_fold_half",
    model: "gemini-live-1",
    max_duration_seconds: 60,
  });

  // 1. Disabled by default -> 503
  const disabled = await handleFetch(
    new Request(`${origin}/api/live/sessions`, { method: "POST", body: baseBody }),
    makeEnv(),
  );
  assert.equal(disabled.status, 503);

  const liveEnv = makeEnv({
    INFERENCE_ENABLED: "true",
    GEMINI_API_KEY: MOCK_UPSTREAM_AUTH,
    KNOWRELAY_OWNER_TOKEN: OWNER_TOKEN,
    KNOWRELAY_LIVE_MAX_SPEND_USD: "2.00",
  });

  // 2. Cross-origin rejected -> 403
  const xOrigin = await handleFetch(
    new Request(`${origin}/api/live/sessions`, {
      method: "POST",
      headers: {
        Origin: "https://evil.example",
        "X-KnowRelay-CSRF": "1",
        Authorization: `Bearer ${OWNER_TOKEN}`,
      },
      body: baseBody,
    }),
    liveEnv,
  );
  assert.equal(xOrigin.status, 403);

  // 3. Missing CSRF header -> 403
  const noCsrf = await handleFetch(
    new Request(`${origin}/api/live/sessions`, {
      method: "POST",
      headers: { Origin: origin, Authorization: `Bearer ${OWNER_TOKEN}` },
      body: baseBody,
    }),
    liveEnv,
  );
  assert.equal(noCsrf.status, 403);

  // 4. Wrong owner token -> 401
  const badAuth = await handleFetch(
    new Request(`${origin}/api/live/sessions`, {
      method: "POST",
      headers: { Origin: origin, "X-KnowRelay-CSRF": "1", Authorization: "Bearer nope" },
      body: baseBody,
    }),
    liveEnv,
  );
  assert.equal(badAuth.status, 401);

  // 5. Non-allowlisted model -> 400
  const badModel = await handleFetch(
    new Request(`${origin}/api/live/sessions`, {
      method: "POST",
      headers: {
        Origin: origin,
        "X-KnowRelay-CSRF": "1",
        Authorization: `Bearer ${OWNER_TOKEN}`,
      },
      body: JSON.stringify({
        package_id: "origami-p3-part1-full",
        action_id: "act_fold_half",
        model: "unapproved-model",
      }),
    }),
    liveEnv,
  );
  assert.equal(badModel.status, 400);
});

test("live session broker enforces concurrency=1 and terminates via DELETE upstream", async () => {
  __resetLiveBrokerStateForTests();
  const origin = "https://knowrelay.elasticbanana.com";
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method || "GET" });
    if (String(url).endsWith("/interactions")) {
      return new Response(JSON.stringify({ id: "int_mock_1" }), { status: 200 });
    }
    if (String(url).endsWith("/auth_tokens")) {
      return new Response(
        JSON.stringify({ auth_token: "auth_tokens/mock123", expires_at: "2027-01-01T00:30:00Z" }),
        { status: 200 },
      );
    }
    if (init?.method === "DELETE") {
      return new Response("{}", { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  const liveEnv = makeEnv({
    INFERENCE_ENABLED: "true",
    GEMINI_API_KEY: MOCK_UPSTREAM_AUTH,
    KNOWRELAY_OWNER_TOKEN: OWNER_TOKEN,
    KNOWRELAY_LIVE_MAX_SPEND_USD: "2.00",
  });
  const headers = {
    Origin: origin,
    "X-KnowRelay-CSRF": "1",
    Authorization: `Bearer ${OWNER_TOKEN}`,
    "Content-Type": "application/json",
  };
  const body = JSON.stringify({
    package_id: "origami-p3-part1-full",
    action_id: "act_fold_half",
    model: "gemini-live-1",
    max_duration_seconds: 60,
  });

  const first = await handleFetch(
    new Request(`${origin}/api/live/sessions`, { method: "POST", headers, body }),
    liveEnv,
    fakeFetch,
  );
  assert.equal(first.status, 201);
  assert.equal(first.headers.get("Cache-Control"), "no-store");
  const grant = await first.json();
  assert.equal(grant.interaction_id, "int_mock_1");
  assert.equal(grant.auth_token, "auth_tokens/mock123");

  // Second concurrent session blocked -> 429
  const second = await handleFetch(
    new Request(`${origin}/api/live/sessions`, { method: "POST", headers, body }),
    liveEnv,
    fakeFetch,
  );
  assert.equal(second.status, 429);

  // Terminate releases slot & calls DELETE upstream
  const term = await handleFetch(
    new Request(`${origin}/api/live/sessions/${grant.session_id}/terminate`, {
      method: "POST",
      headers,
    }),
    liveEnv,
    fakeFetch,
  );
  assert.equal(term.status, 200);
  const termBody = await term.json();
  assert.equal(termBody.upstream_delete_status, 200);
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/interactions/int_mock_1")));
});

test("inference routes fail closed with 503 and noindex", async () => {
  const res = await worker.fetch(
    new Request("https://knowrelay.elasticbanana.com/api/inference/live", { method: "POST" }),
    makeEnv(),
  );
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
});

test("preview mode adds X-Robots-Tag noindex to HTML assets", async () => {
  const res = await worker.fetch(
    new Request("https://knowrelay-preview.hmarquardt.workers.dev/"),
    makeEnv({ PREVIEW_MODE: "true" }),
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
});

test("unknown API route returns 404 JSON and unknown HTML returns 404 with noindex", async () => {
  const apiRes = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/api/nope"), makeEnv());
  assert.equal(apiRes.status, 404);
  const htmlRes = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/missing-page/"), makeEnv());
  assert.equal(htmlRes.status, 404);
  assert.equal(htmlRes.headers.get("X-Robots-Tag"), "noindex, nofollow");
});

test("http requests redirect 301 to https canonical origin", async () => {
  const res = await handleFetch(
    new Request("http://knowrelay.elasticbanana.com/library/?utm_source=test"),
    makeEnv(),
  );
  assert.equal(res.status, 301);
  assert.equal(
    res.headers.get("Location"),
    "https://knowrelay.elasticbanana.com/library/?utm_source=test",
  );
});

test("R2-backed packages and HTTP 206 byte-range video streaming work with strict headers", async () => {
  const videoBytes = new TextEncoder().encode("0123456789abcdef");
  const mockBucket = {
    async head(key) {
      if (key === "media/demo_video.webm") {
        return { key, size: videoBytes.byteLength, httpEtag: '"etag-demo"' };
      }
      return null;
    },
    async get(key, opts) {
      if (key === "packages/index.json") {
        const text = JSON.stringify({ packages: [{ package_id: "r2-pkg-1" }] });
        return { key, size: text.length, body: null, text: async () => text };
      }
      if (key === "packages/r2-pkg-1.view.json") {
        const text = JSON.stringify({ package_id: "r2-pkg-1", procedure_outline: [] });
        return { key, size: text.length, body: null, text: async () => text };
      }
      if (key === "media/demo_video.webm") {
        const offset = opts?.range?.offset ?? 0;
        const length = opts?.range?.length ?? videoBytes.byteLength - offset;
        const slice = videoBytes.slice(offset, offset + length);
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(slice);
            controller.close();
          },
        });
        return { key, size: slice.byteLength, body, text: async () => "" };
      }
      return null;
    },
  };
  const r2Env = makeEnv({ MEDIA_BUCKET: mockBucket });

  const idxRes = await handleFetch(new Request("https://knowrelay.elasticbanana.com/api/packages"), r2Env);
  assert.equal(idxRes.status, 200);
  const idxJson = await idxRes.json();
  assert.equal(idxJson.packages[0].package_id, "r2-pkg-1");

  const pkgRes = await handleFetch(new Request("https://knowrelay.elasticbanana.com/api/packages/r2-pkg-1"), r2Env);
  assert.equal(pkgRes.status, 200);

  const rangeRes = await handleFetch(
    new Request("https://knowrelay.elasticbanana.com/media/demo_video", {
      headers: { Range: "bytes=2-5" },
    }),
    r2Env,
  );
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get("Content-Type"), "video/webm");
  assert.equal(rangeRes.headers.get("Accept-Ranges"), "bytes");
  assert.equal(rangeRes.headers.get("Content-Range"), "bytes 2-5/16");
  assert.equal(await rangeRes.text(), "2345");

  const badRange = await handleFetch(
    new Request("https://knowrelay.elasticbanana.com/media/demo_video", {
      headers: { Range: "bytes=99-120" },
    }),
    r2Env,
  );
  assert.equal(badRange.status, 416);

  const badSlug = await handleFetch(
    new Request("https://knowrelay.elasticbanana.com/media/..%2Fsecret"),
    r2Env,
  );
  assert.equal(badSlug.status, 400);
});

function createInMemoryBucket(initial = {}) {
  const store = new Map();
  for (const [k, v] of Object.entries(initial)) {
    const bytes = typeof v === "string" ? new TextEncoder().encode(v) : v;
    store.set(k, { bytes, contentType: k.endsWith(".json") ? "application/json; charset=utf-8" : "video/mp4" });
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
      store.set(key, { bytes, contentType: options?.httpMetadata?.contentType || "application/octet-stream" });
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
  };
}

test("owner access code session cookie carries auth across endpoints without Bearer token", async () => {
  const origin = "https://knowrelay.elasticbanana.com";
  const env = makeEnv({
    KNOWRELAY_OWNER_TOKEN: OWNER_TOKEN,
    KNOWRELAY_INGEST_MAX_SPEND_USD: "2.00",
    MEDIA_BUCKET: createInMemoryBucket(),
  });

  // Unauthenticated check
  const s0 = await handleFetch(new Request(`${origin}/api/auth/session`), env);
  assert.equal((await s0.json()).authenticated, false);

  // Wrong code rejected
  const bad = await handleFetch(
    new Request(`${origin}/api/auth/session`, {
      method: "POST",
      headers: { Origin: origin, "X-KnowRelay-CSRF": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ access_code: "wrong-code" }),
    }),
    env,
  );
  assert.equal(bad.status, 401);

  // Correct code mints HttpOnly SameSite=Strict Secure cookie
  const ok = await handleFetch(
    new Request(`${origin}/api/auth/session`, {
      method: "POST",
      headers: { Origin: origin, "X-KnowRelay-CSRF": "1", "Content-Type": "application/json" },
      body: JSON.stringify({ access_code: OWNER_TOKEN }),
    }),
    env,
  );
  assert.equal(ok.status, 200);
  const setCookie = ok.headers.get("Set-Cookie") || "";
  assert.match(setCookie, /knowrelay_owner_session=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.match(setCookie, /Secure/);
  const cookiePair = setCookie.split(";")[0];

  // Cookie alone authorizes /api/create/estimate
  const est = await handleFetch(
    new Request(`${origin}/api/create/estimate`, {
      method: "POST",
      headers: {
        Origin: origin,
        "X-KnowRelay-CSRF": "1",
        Cookie: cookiePair,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ duration_seconds: 20, model_id: "gemini-3.8-flash", target_languages: ["en"] }),
    }),
    env,
  );
  assert.equal(est.status, 200);
  const estJson = await est.json();
  assert.equal(estJson.budget.sufficient, true);
  assert.equal(estJson.budget.remaining_usd, 2);

  // DELETE clears cookie
  const out = await handleFetch(
    new Request(`${origin}/api/auth/session`, {
      method: "DELETE",
      headers: { Origin: origin, "X-KnowRelay-CSRF": "1", Cookie: cookiePair },
    }),
    env,
  );
  assert.equal(out.status, 200);
  assert.match(out.headers.get("Set-Cookie") || "", /Max-Age=0/);
});

test("create workflow runs create -> upload -> gemini -> extract -> review -> publish -> MP4 206 -> delete", async () => {
  const origin = "https://knowrelay.elasticbanana.com";
  const bucket = createInMemoryBucket({
    "packages/index.json": JSON.stringify({ packages: [{ package_id: "pottery-p1-seq" }] }),
  });
  const env = makeEnv({
    INFERENCE_ENABLED: "true",
    GEMINI_API_KEY: MOCK_UPSTREAM_AUTH,
    KNOWRELAY_OWNER_TOKEN: OWNER_TOKEN,
    KNOWRELAY_INGEST_MAX_SPEND_USD: "2.00",
    MEDIA_BUCKET: bucket,
  });
  const headers = {
    Origin: origin,
    "X-KnowRelay-CSRF": "1",
    Authorization: `Bearer ${OWNER_TOKEN}`,
    "Content-Type": "application/json",
  };

  // Core package delete protection
  const protect = await handleFetch(
    new Request(`${origin}/api/packages/pottery-p1-seq`, { method: "DELETE", headers }),
    env,
  );
  assert.equal(protect.status, 403);

  const mockDraft = {
    source_language: "pt-BR",
    target_language: "en",
    task: {
      title: { source_text: "Corte", english_literal: "Cut", english_technical: "Stem Cut" },
      description: { source_text: "Desc", english_literal: "Desc", english_technical: "Desc" },
      objectives: ["Cut stem"],
    },
    stages: [{ stage_id: "stg_1", order: 1, title: { source_text: "S1", english_literal: "S1", english_technical: "S1" }, summary: "Prep" }],
    actions: [{
      action_id: "act_1",
      stage_id: "stg_1",
      order: 1,
      title: { source_text: "Cortar", english_literal: "Cut", english_technical: "Cut" },
      instruction: { source_text: "Corte em 00:04.", english_literal: "Cut at 00:04.", english_technical: "Cut cleanly." },
      evidence_ids: ["ev_1"],
      epistemic_status: "observed_action",
    }],
    evidence: [{
      evidence_id: "ev_1",
      start_time: "00:02",
      end_time: "00:08",
      modality: "visual",
      epistemic_status: "observed_action",
      visual_observation: "Hand cuts stem.",
    }],
  };
  let deletedGeminiFile = false;
  const fakeFetch = async (url, init) => {
    const u = String(url);
    if (u.includes("/upload/v1beta/files")) {
      return new Response("{}", { status: 200, headers: { "X-Goog-Upload-URL": "https://upload.stub/session1" } });
    }
    if (u === "https://upload.stub/session1") {
      return new Response(JSON.stringify({ file: { name: "files/abc123", uri: "https://files.stub/abc123", state: "PROCESSING" } }), { status: 200 });
    }
    if (u.endsWith("/files/abc123") && init?.method === "GET") {
      return new Response(JSON.stringify({ state: "ACTIVE", uri: "https://files.stub/abc123" }), { status: 200 });
    }
    if (u.endsWith("/files/abc123") && init?.method === "DELETE") {
      deletedGeminiFile = true;
      return new Response("{}", { status: 200 });
    }
    if (u.includes(":generateContent")) {
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(mockDraft) }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 5000, candidatesTokenCount: 1000, thoughtsTokenCount: 0 },
      }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  // 1. Create job
  const createdRes = await handleFetch(
    new Request(`${origin}/api/create/jobs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: "Test MP4 Cut",
        creator: "Hank",
        license_id: "CC-BY-SA-4.0",
        source_language: "pt-BR",
        target_languages: ["en"],
        model_id: "gemini-3.8-flash",
        duration_seconds: 15,
        file_size_bytes: 16,
        mime_type: "video/mp4",
        sha256: "b".repeat(64),
      }),
    }),
    env,
    fakeFetch,
  );
  assert.equal(createdRes.status, 201);
  const { job } = await createdRes.json();

  // 2. Upload media bytes
  const upRes = await handleFetch(
    new Request(`${origin}/api/create/jobs/${job.job_id}/media`, {
      method: "PUT",
      headers: {
        Origin: origin,
        "X-KnowRelay-CSRF": "1",
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "Content-Type": "video/mp4",
        "Content-Length": "16",
      },
      body: new TextEncoder().encode("0123456789abcdef"),
    }),
    env,
    fakeFetch,
  );
  assert.equal(upRes.status, 200);

  // 3. Gemini upload & poll
  const gu = await handleFetch(
    new Request(`${origin}/api/create/jobs/${job.job_id}/gemini-upload`, { method: "POST", headers }),
    env,
    fakeFetch,
  );
  assert.equal(gu.status, 200);
  const gs = await handleFetch(
    new Request(`${origin}/api/create/jobs/${job.job_id}/gemini-status`, { method: "GET", headers }),
    env,
    fakeFetch,
  );
  assert.equal((await gs.json()).state, "ACTIVE");

  // 4. Extract
  const extRes = await handleFetch(
    new Request(`${origin}/api/create/jobs/${job.job_id}/extract`, { method: "POST", headers }),
    env,
    fakeFetch,
  );
  assert.equal(extRes.status, 200);
  assert.equal(deletedGeminiFile, true);
  assert.ok(bucket.store.has("ledgers/ingest-ledger.json"));

  // 5. Draft view read-only via Bearer without Origin/CSRF
  const viewRes = await handleFetch(
    new Request(`${origin}/api/create/jobs/${job.job_id}/view`, {
      method: "GET",
      headers: { Authorization: `Bearer ${OWNER_TOKEN}` },
    }),
    env,
    fakeFetch,
  );
  assert.equal(viewRes.status, 200);

  // 6. Publish to library
  const pubRes = await handleFetch(
    new Request(`${origin}/api/create/jobs/${job.job_id}/publish`, { method: "POST", headers }),
    env,
    fakeFetch,
  );
  assert.equal(pubRes.status, 200);
  const pubJson = await pubRes.json();
  assert.equal(pubJson.package_id, job.package_id);

  // 7. Published MP4 streams HTTP 206
  const mp4Res = await handleFetch(
    new Request(`${origin}/media/${job.media_id}`, { headers: { Range: "bytes=4-7" } }),
    env,
  );
  assert.equal(mp4Res.status, 206);
  assert.equal(mp4Res.headers.get("Content-Type"), "video/mp4");
  assert.equal(await mp4Res.text(), "4567");

  // 8. Non-core package can be deleted cleanly
  const delPkg = await handleFetch(
    new Request(`${origin}/api/packages/${job.package_id}`, { method: "DELETE", headers }),
    env,
  );
  assert.equal(delPkg.status, 200);
  const idxAfter = JSON.parse(new TextDecoder().decode(bucket.store.get("packages/index.json").bytes));
  assert.deepEqual(idxAfter.packages.map((p) => p.package_id), ["pottery-p1-seq"]);
});

test("durable R2 ingestion budget ceiling blocks over-budget jobs with 402", async () => {
  const origin = "https://knowrelay.elasticbanana.com";
  const bucket = createInMemoryBucket({
    "ledgers/ingest-ledger.json": JSON.stringify({
      cumulative_spend_usd: 1.98,
      request_count: 1,
      entries: [{ run_id: "r1", cost_usd: 1.98 }],
    }),
  });
  const env = makeEnv({
    INFERENCE_ENABLED: "true",
    GEMINI_API_KEY: MOCK_UPSTREAM_AUTH,
    KNOWRELAY_OWNER_TOKEN: OWNER_TOKEN,
    KNOWRELAY_INGEST_MAX_SPEND_USD: "2.00",
    MEDIA_BUCKET: bucket,
  });
  const res = await handleFetch(
    new Request(`${origin}/api/create/jobs`, {
      method: "POST",
      headers: {
        Origin: origin,
        "X-KnowRelay-CSRF": "1",
        Authorization: `Bearer ${OWNER_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "Over Budget Test",
        creator: "Hank",
        duration_seconds: 120,
        file_size_bytes: 1000,
        mime_type: "video/webm",
        sha256: "c".repeat(64),
      }),
    }),
    env,
  );
  assert.equal(res.status, 402);
});
