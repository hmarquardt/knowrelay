import assert from "node:assert/strict";
import test from "node:test";
import { resolvePlaybackSync } from "../src/lib/videoSync.ts";

const MOCK_VIEW = {
  evidence_explorer: [
    {
      evidence_id: "ev_broad",
      media_id: "vid_1",
      start_ms: 10_000,
      end_ms: 40_000,
      linked_action_ids: ["act_1"],
    },
    {
      evidence_id: "ev_nested",
      media_id: "vid_1",
      start_ms: 20_000,
      end_ms: 26_000,
      linked_action_ids: ["act_2"],
    },
    {
      evidence_id: "ev_later",
      media_id: "vid_1",
      start_ms: 50_000,
      end_ms: 60_000,
      linked_action_ids: ["act_3"],
    },
    {
      evidence_id: "ev_vid2",
      media_id: "vid_2",
      start_ms: 5_000,
      end_ms: 12_000,
      linked_action_ids: ["act_4"],
    },
  ],
};

test("exact interval hit returns primary evidence and action", () => {
  const m = resolvePlaybackSync(MOCK_VIEW, "vid_1", 12_000);
  assert.equal(m.inGap, false);
  assert.equal(m.primaryEvidenceId, "ev_broad");
  assert.deepEqual(m.activeActionIds, ["act_1"]);
});

test("overlapping nested intervals return all active items and prefer most specific latest start", () => {
  const m = resolvePlaybackSync(MOCK_VIEW, "vid_1", 22_000);
  assert.equal(m.inGap, false);
  assert.equal(m.primaryEvidenceId, "ev_nested");
  assert.deepEqual(m.activeEvidenceIds, ["ev_nested", "ev_broad"]);
  assert.equal(m.primaryActionId, "act_2");
  assert.deepEqual(m.activeActionIds, ["act_2", "act_1"]);
});

test("gap between intervals reports inGap with nearest prior anchor without jumping forward", () => {
  const m = resolvePlaybackSync(MOCK_VIEW, "vid_1", 45_000);
  assert.equal(m.inGap, true);
  assert.equal(m.primaryEvidenceId, null);
  assert.equal(m.nearestPriorEvidenceId, "ev_broad");
  assert.equal(m.nearestPriorActionId, "act_1");
});

test("multi-video switching scopes sync strictly to active media_id", () => {
  const m1 = resolvePlaybackSync(MOCK_VIEW, "vid_1", 8_000);
  assert.equal(m1.inGap, true);
  const m2 = resolvePlaybackSync(MOCK_VIEW, "vid_2", 8_000);
  assert.equal(m2.inGap, false);
  assert.equal(m2.primaryEvidenceId, "ev_vid2");
  assert.equal(m2.primaryActionId, "act_4");
});
