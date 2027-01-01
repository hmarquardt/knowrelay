import assert from "node:assert/strict";
import test from "node:test";
import {
  assessCoachingReadiness,
  buildBoundedStepContext,
  validateLiveObservation,
} from "../src/lib/coachingEngine.ts";

const now = "2026-12-31T23:45:00Z";
const prov = {
  generator_type: "human",
  created_at: now,
  review_status: "preliminary_self_review",
};
const loc = (text) => ({
  source_language: "en",
  source_text: text,
  translations: {},
});

const MOCK_VIEW = {
  contract_version: "1.0.0",
  package_id: "origami-synthetic-test",
  schema_version: "1.1.0",
  title: loc("Hexagonal Ring Synthetic Test"),
  description: loc("Synthetic coaching test fixture."),
  source_media: [],
  languages: [{ code: "en", is_source: true, display_label: "English" }],
  safety_considerations: [],
  procedure_outline: [
    {
      stage_id: "st1",
      stage_order: 1,
      stage_title: loc("Prepare"),
      action_id: "act_1",
      action_order: 1,
      action_title: loc("Fold in half"),
      instruction: loc("Fold sheet in half."),
      epistemic_status: "observed_action",
      claims: [],
      depends_on_action_ids: [],
      recovery_target_action_ids: [],
      evidence_ids: ["ev_1"],
      uncertainty_ids: [],
    },
    {
      stage_id: "st1",
      stage_order: 1,
      stage_title: loc("Prepare"),
      action_id: "act_2",
      action_order: 2,
      action_title: loc("Pinch quarter mark"),
      instruction: loc("Pinch edge at quarter."),
      epistemic_status: "observed_action",
      claims: [],
      depends_on_action_ids: ["act_1"],
      recovery_target_action_ids: ["act_1"],
      evidence_ids: ["ev_2"],
      uncertainty_ids: ["unc_1"],
    },
    {
      stage_id: "st2",
      stage_order: 2,
      stage_title: loc("Form ring"),
      action_id: "act_3",
      action_order: 1,
      action_title: loc("Link ring ends"),
      instruction: loc("Tuck tab into slot."),
      epistemic_status: "observed_action",
      claims: [],
      depends_on_action_ids: ["act_2"],
      recovery_target_action_ids: ["act_2"],
      evidence_ids: ["ev_3"],
      uncertainty_ids: [],
    },
  ],
  media_cues: [],
  evidence_explorer: [
    {
      evidence_id: "ev_1",
      media_id: "m1",
      start_ms: 0,
      end_ms: 10000,
      timestamp_label: "00:00–00:10",
      modality: "visual",
      epistemic_status: "observed_action",
      excerpt_type: "none",
      visual_observation: "Folded sheet in half.",
      linked_action_ids: ["act_1"],
      linked_claim_ids: [],
    },
    {
      evidence_id: "ev_2",
      media_id: "m1",
      start_ms: 10000,
      end_ms: 20000,
      timestamp_label: "00:10–00:20",
      modality: "visual",
      epistemic_status: "observed_action",
      excerpt_type: "none",
      visual_observation: "Pinched edge.",
      linked_action_ids: ["act_2"],
      linked_claim_ids: [],
    },
    {
      evidence_id: "ev_3",
      media_id: "m1",
      start_ms: 20000,
      end_ms: 30000,
      timestamp_label: "00:20–00:30",
      modality: "visual",
      epistemic_status: "observed_action",
      excerpt_type: "none",
      visual_observation: "Linked ring.",
      linked_action_ids: ["act_3"],
      linked_claim_ids: [],
    },
  ],
  glossary: [],
  uncertainties: [
    {
      uncertainty_id: "unc_1",
      category: "occlusion",
      question: "Exact pinch pressure?",
      why_unresolved: "Not visible on camera.",
      related_node_ids: ["act_2"],
      evidence_ids: ["ev_2"],
      resolution_status: "unresolved",
    },
  ],
  conflicts: [],
  quarantined_evidence: [],
  review_summary: {
    overall_status: "unreviewed",
    review_record: { status: "unreviewed", reviewers: [] },
    unresolved_uncertainty_count: 1,
    unresolved_conflict_count: 0,
    quarantined_evidence_count: 0,
    claim_epistemic_counts: {},
  },
  initial_coaching_state: {
    session_id: "sess_test",
    package_id: "origami-synthetic-test",
    active_language: "en",
    current_action_id: "act_1",
    mode: "guided_review",
    checkpoints: [
      {
        checkpoint_id: "c1",
        action_id: "act_1",
        prompt_text: loc("Fold in half"),
        completion_cues: ["Opposite edges aligned"],
        status: "pending",
        attempt_count: 0,
        provenance: prov,
      },
    ],
    open_uncertainty_ids: ["unc_1"],
  },
};

test("buildBoundedStepContext includes prerequisites, recovery, and uncertainties", () => {
  const ctx = buildBoundedStepContext(MOCK_VIEW, "act_2", []);
  assert.equal(ctx.current_action_id, "act_2");
  assert.deepEqual(ctx.missing_prerequisites, ["act_1"]);
  assert.equal(ctx.recovery_targets[0].action_id, "act_1");
  assert.equal(ctx.open_uncertainties.length, 1);
});

test("validateLiveObservation blocks fabricated IDs and prerequisite skips", () => {
  const res = validateLiveObservation(
    {
      schema_version: "1.0.0",
      session_id: "s1",
      current_action_id: "act_1",
      observed_at_utc: now,
      category: "consistent_with_expected_state",
      observation_summary: "Fold appears aligned.",
      expected_conditions_checked: ["Edges aligned"],
      likely_mismatches: [],
      evidence_ids: ["ev_1", "ev_fake"],
      recommended_feedback: "Looks aligned — confirm when ready.",
      proposed_next_action_id: "act_3", // skips act_2!
      proposed_recovery_action_id: "act_bogus",
      source: "synthetic_test",
    },
    MOCK_VIEW,
    "act_1",
    [],
  );
  assert.equal(res.accepted, true);
  assert.equal(res.requires_learner_confirmation, true);
  assert.equal(res.advisory_ai_consistent, true);
  assert.deepEqual(res.valid_evidence_ids, ["ev_1"]);
  assert.deepEqual(res.rejected_evidence_ids, ["ev_fake"]);
  assert.equal(res.valid_proposed_next_action_id, null);
  assert.equal(res.valid_proposed_recovery_action_id, null);
  assert.ok(res.rejection_reasons.some((r) => r.includes("prerequisite-skipping")));
});

test("validateLiveObservation accepts valid next step only when consistent and prereqs met", () => {
  const res = validateLiveObservation(
    {
      schema_version: "1.0.0",
      session_id: "s1",
      current_action_id: "act_1",
      observed_at_utc: now,
      category: "consistent_with_expected_state",
      observation_summary: "Edges match cleanly.",
      expected_conditions_checked: [],
      likely_mismatches: [],
      evidence_ids: ["ev_1"],
      recommended_feedback: "Ready for step 2 if you confirm.",
      proposed_next_action_id: "act_2",
      source: "synthetic_test",
    },
    MOCK_VIEW,
    "act_1",
    [],
  );
  assert.equal(res.valid_proposed_next_action_id, "act_2");
  assert.equal(res.requires_learner_confirmation, true);

  const occluded = validateLiveObservation(
    {
      schema_version: "1.0.0",
      session_id: "s1",
      current_action_id: "act_1",
      observed_at_utc: now,
      category: "insufficient_visibility",
      observation_summary: "Hand blocks fold edge.",
      expected_conditions_checked: [],
      likely_mismatches: [],
      evidence_ids: ["ev_1"],
      recommended_feedback: "Please move your hand slightly back.",
      requested_camera_view: "Overhead view showing both edges.",
      proposed_next_action_id: "act_2",
      source: "synthetic_test",
    },
    MOCK_VIEW,
    "act_1",
    [],
  );
  assert.equal(occluded.advisory_ai_consistent, false);
  assert.equal(occluded.valid_proposed_next_action_id, null);
});

test("assessCoachingReadiness distinguishes ready, limited, and insufficient packages", () => {
  const ready = assessCoachingReadiness(MOCK_VIEW);
  assert.equal(ready.level, "ready");
  assert.equal(ready.actionsWithEvidence, 3);
  assert.equal(ready.actionsWithCues, 1);

  const limited = assessCoachingReadiness({
    ...MOCK_VIEW,
    initial_coaching_state: { checkpoints: [] },
  });
  assert.equal(limited.level, "limited");
  assert.ok(limited.reasons.some((r) => /completion cues/i.test(r)));

  const empty = assessCoachingReadiness({
    ...MOCK_VIEW,
    procedure_outline: [],
  });
  assert.equal(empty.level, "insufficient");
});
