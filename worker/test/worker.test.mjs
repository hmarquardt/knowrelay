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
          u.pathname === "/explore/index.html" ||
          u.pathname === "/learn/index.html" ||
          u.pathname.startsWith("/learn/")
        ) {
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
