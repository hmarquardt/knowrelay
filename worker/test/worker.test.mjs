import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.ts";

function makeEnv(overrides = {}) {
  const packages = {
    "sample-pkg-01": { package_id: "sample-pkg-01", title: "Sample" },
  };
  const manifests = {
    "pottery_02": { asset_id: "pottery_02", license_id: "CC-BY-SA-4.0" },
  };
  return {
    PREVIEW_MODE: "false",
    APP_COMMIT_SHA: "abc1234",
    KNOWLEDGE_PACKAGES_JSON: JSON.stringify(packages),
    MEDIA_MANIFESTS_JSON: JSON.stringify(manifests),
    ASSETS: {
      async fetch(req) {
        const u = new URL(req.url);
        if (u.pathname === "/" || u.pathname === "/explore/index.html") {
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
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.inference_enabled, false);
});

test("packages API validates slugs and returns 400/404 honestly", async () => {
  const ok = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/api/packages/sample-pkg-01"), makeEnv());
  assert.equal(ok.status, 200);
  const bad = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/api/packages/..%2Fsecret"), makeEnv());
  assert.equal(bad.status, 400);
  const miss = await worker.fetch(new Request("https://knowrelay.elasticbanana.com/api/packages/does-not-exist"), makeEnv());
  assert.equal(miss.status, 404);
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
