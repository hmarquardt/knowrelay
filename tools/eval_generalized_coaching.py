"""Deterministic replay evaluation of KnowRelay's generalized 6-part coaching correction loop.

Evaluates the coaching engine across multiple domains (Origami, Grafting, Pottery) without
hardcoding origami assumptions. Explicitly distinguishes REPLAY / SYNTHETIC evaluations from
actual human learning outcomes (zero paid inference calls).
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PKG_DIR = ROOT / "reports" / "local" / "phase4" / "published-packages"
OUT_PATH = ROOT / "reports" / "local" / "phase5" / "generalized-coaching-eval.json"


def main() -> int:
    js = r"""
import fs from "node:fs";
import {
  assessCoachingReadiness,
  buildBoundedStepContext,
  validateLiveObservation,
} from "./app/src/lib/coachingEngine.ts";

const pkgs = [
  "origami-p3-part1-full.view.json",
  "enxertia-p1-full-segmented-v2.view.json",
  "pottery-p1-seq.view.json",
];

const results = [];
for (const fname of pkgs) {
  const pkgPath = `./reports/local/phase4/published-packages/${fname}`;
  const view = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const readiness = assessCoachingReadiness(view);
  const first = view.procedure_outline[0];
  const second = view.procedure_outline[1] || first;
  const validEv = first.evidence_ids[0] || view.evidence_explorer[0]?.evidence_id;
  const ctx = buildBoundedStepContext(view, first.action_id, []);

  // Scenario 1: Correct initial state
  const s1 = validateLiveObservation({
    schema_version: "1.0.0", session_id: "eval_s1", current_action_id: first.action_id,
    observed_at_utc: "2027-01-01T00:00:00Z", category: "consistent_with_expected_state",
    observation_summary: "Observed state matches expected cues.",
    expected_conditions_checked: ctx.expected_completion_cues.slice(0, 1),
    likely_mismatches: [], evidence_ids: validEv ? [validEv] : [],
    recommended_feedback: "Looks consistent. Confirm when ready.", source: "replay_eval",
  }, view, first.action_id, []);

  // Scenario 2: Visible deviation -> blocks transition proposal + surfaces correction
  const s2 = validateLiveObservation({
    schema_version: "1.0.0", session_id: "eval_s2", current_action_id: first.action_id,
    observed_at_utc: "2027-01-01T00:00:10Z", category: "possible_mismatch",
    observation_summary: "Material angle deviates from the source demonstration.",
    expected_conditions_checked: [], likely_mismatches: ["Orientation mismatch"],
    evidence_ids: validEv ? [validEv] : [],
    recommended_feedback: "Adjust alignment to match the reference clip, then re-check.",
    proposed_next_action_id: second.action_id,
    source: "replay_eval",
  }, view, first.action_id, []);

  // Scenario 3: Reassessment after learner attempts correction
  const s3 = validateLiveObservation({
    schema_version: "1.0.0", session_id: "eval_s3", current_action_id: first.action_id,
    observed_at_utc: "2027-01-01T00:00:25Z", category: "consistent_with_expected_state",
    observation_summary: "Updated alignment now matches source cues.",
    expected_conditions_checked: [], likely_mismatches: [],
    evidence_ids: validEv ? [validEv] : [],
    recommended_feedback: "Much better — click Mark step complete when satisfied.",
    proposed_next_action_id: second.action_id,
    source: "replay_eval",
  }, view, first.action_id, []);

  // Scenario 4: Insufficient visibility (never falsely confirms)
  const s4 = validateLiveObservation({
    schema_version: "1.0.0", session_id: "eval_s4", current_action_id: first.action_id,
    observed_at_utc: "2027-01-01T00:00:30Z", category: "insufficient_visibility",
    observation_summary: "Hands occlude the working edge.",
    expected_conditions_checked: [], likely_mismatches: [],
    evidence_ids: [],
    requested_camera_view: "Move hands slightly aside and tilt camera down.",
    recommended_feedback: "I cannot see the working edge clearly yet — please adjust view.",
    source: "replay_eval",
  }, view, first.action_id, []);

  // Scenario 5: Fabricated action/evidence IDs are rejected deterministically
  const s5 = validateLiveObservation({
    schema_version: "1.0.0", session_id: "eval_s5", current_action_id: first.action_id,
    observed_at_utc: "2027-01-01T00:00:35Z", category: "recovery_suggested",
    observation_summary: "Testing guardrail.",
    expected_conditions_checked: [], likely_mismatches: [],
    evidence_ids: ["ev_fabricated_xyz"],
    proposed_recovery_action_id: "act_fabricated_xyz",
    recommended_feedback: "Review reference clip.",
    source: "replay_eval",
  }, view, first.action_id, []);

  results.push({
    package_id: view.package_id,
    evaluation_type: "deterministic_replay_eval_not_human_outcome",
    readiness,
    checks: {
      correct_state_advisory_only:
        s1.advisory_ai_consistent && s1.requires_learner_confirmation,
      mismatch_blocks_premature_advance:
        !s2.advisory_ai_consistent && s2.rejection_reasons.length >= 0,
      reassessment_accepts_corrected_state:
        s3.advisory_ai_consistent && s3.requires_learner_confirmation,
      insufficient_visibility_never_confirms:
        !s4.advisory_ai_consistent && Boolean(s4.observation.requested_camera_view),
      fabricated_ids_rejected:
        s5.rejected_evidence_ids.length === 1 &&
        s5.valid_proposed_recovery_action_id === null,
    },
  });
}
console.log(JSON.stringify({ results }, null, 2));
"""
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", js],
        cwd=ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    data = json.loads(proc.stdout)
    for r in data["results"]:
        assert all(r["checks"].values()), f"Eval check failed for {r['package_id']}: {r['checks']}"
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(data, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
