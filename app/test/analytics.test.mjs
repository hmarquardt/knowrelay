import assert from "node:assert/strict";
import test from "node:test";
import { extractUtmParams, shouldSendAnalytics } from "../src/lib/analytics.ts";

test("extractUtmParams keeps only the 5 standard UTM keys", () => {
  const out = extractUtmParams(
    "?utm_source=hn&utm_medium=social&utm_campaign=launch&utm_content=card&utm_term=demo&email=secret@example.com",
  );
  assert.deepEqual(out, {
    utm_source: "hn",
    utm_medium: "social",
    utm_campaign: "launch",
    utm_content: "card",
    utm_term: "demo",
  });
});

test("shouldSendAnalytics stays inert without Site ID, on localhost/preview, 404, DNT, and GPC", () => {
  assert.equal(shouldSendAnalytics({ siteId: "", hostname: "knowrelay.elasticbanana.com" }), false);
  assert.equal(
    shouldSendAnalytics({ siteId: "invalid", hostname: "knowrelay.elasticbanana.com" }),
    false,
  );
  assert.equal(shouldSendAnalytics({ siteId: "as_validTestId123", hostname: "localhost" }), false);
  assert.equal(shouldSendAnalytics({ siteId: "as_validTestId123", hostname: "127.0.0.1" }), false);
  assert.equal(
    shouldSendAnalytics({
      siteId: "as_validTestId123",
      hostname: "knowrelay-preview.hmarquardt.workers.dev",
    }),
    false,
  );
  assert.equal(
    shouldSendAnalytics({
      siteId: "as_validTestId123",
      hostname: "knowrelay.elasticbanana.com",
      isErrorPage: true,
    }),
    false,
  );
  assert.equal(
    shouldSendAnalytics({
      siteId: "as_validTestId123",
      hostname: "knowrelay.elasticbanana.com",
      doNotTrack: "1",
    }),
    false,
  );
  assert.equal(
    shouldSendAnalytics({
      siteId: "as_validTestId123",
      hostname: "knowrelay.elasticbanana.com",
      globalPrivacyControl: true,
    }),
    false,
  );
  assert.equal(
    shouldSendAnalytics({
      siteId: "as_validTestId123",
      hostname: "knowrelay.elasticbanana.com",
    }),
    true,
  );
});
