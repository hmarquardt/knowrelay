"""Deterministic unit tests for Phase 3 Live coaching state & observation contract.

Uses explicitly labeled synthetic_test / replay_eval fixtures (never claims live human tests).
"""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
from knowrelay_core.app_contract import (
    AppPackageView,
    CoachingCheckpoint,
    CoachingSessionState,
    EvidenceExplorerEntry,
    ProcedureOutlineItem,
    ReviewStatusSummary,
)
from knowrelay_core.budget import (
    estimate_live_session_cost_usd,
    summarize_all_project_ledgers,
)
from knowrelay_core.live_coaching import (
    LiveObservation,
    build_bounded_step_context,
    validate_live_observation,
)
from knowrelay_core.models import HumanReviewRecord, LocalizedText

ROOT = Path(__file__).resolve().parents[1]


def _loc(text: str) -> LocalizedText:
    return LocalizedText(source_language="en", source_text=text, translations={})


def _sample_view() -> AppPackageView:
    actions = [
        ProcedureOutlineItem(
            stage_id="st1",
            stage_order=1,
            stage_title=_loc("Prep"),
            action_id="act_fold_half",
            action_order=1,
            action_title=_loc("Fold in half"),
            instruction=_loc("Fold paper in half sharply."),
            epistemic_status="observed_action",
            depends_on_action_ids=[],
            recovery_target_action_ids=[],
            evidence_ids=["ev_1"],
        ),
        ProcedureOutlineItem(
            stage_id="st1",
            stage_order=1,
            stage_title=_loc("Prep"),
            action_id="act_mark_quarter",
            action_order=2,
            action_title=_loc("Pinch quarter mark"),
            instruction=_loc("Pinch edge at quarter without creasing."),
            epistemic_status="observed_action",
            depends_on_action_ids=["act_fold_half"],
            recovery_target_action_ids=["act_fold_half"],
            evidence_ids=["ev_2"],
        ),
        ProcedureOutlineItem(
            stage_id="st2",
            stage_order=2,
            stage_title=_loc("Ring"),
            action_id="act_link_ring",
            action_order=1,
            action_title=_loc("Link ends into hexagon"),
            instruction=_loc("Tuck end into pocket."),
            epistemic_status="observed_action",
            depends_on_action_ids=["act_mark_quarter"],
            recovery_target_action_ids=["act_mark_quarter"],
            evidence_ids=["ev_3"],
        ),
    ]
    evidence = [
        EvidenceExplorerEntry(
            evidence_id="ev_1",
            media_id="m1",
            start_ms=0,
            end_ms=10000,
            timestamp_label="00:00–00:10",
            modality="visual",
            epistemic_status="observed_action",
            excerpt_type="none",
            visual_observation="Folded sheet in half.",
            linked_action_ids=["act_fold_half"],
        ),
        EvidenceExplorerEntry(
            evidence_id="ev_2",
            media_id="m1",
            start_ms=10000,
            end_ms=20000,
            timestamp_label="00:10–00:20",
            modality="visual",
            epistemic_status="observed_action",
            excerpt_type="none",
            visual_observation="Pinched quarter mark.",
            linked_action_ids=["act_mark_quarter"],
        ),
        EvidenceExplorerEntry(
            evidence_id="ev_3",
            media_id="m1",
            start_ms=20000,
            end_ms=30000,
            timestamp_label="00:20–00:30",
            modality="visual",
            epistemic_status="observed_action",
            excerpt_type="none",
            visual_observation="Linked ends.",
            linked_action_ids=["act_link_ring"],
        ),
    ]
    return AppPackageView(
        package_id="origami-unit-fixture",
        schema_version="1.1.0",
        title=_loc("Origami Unit Fixture"),
        description=_loc("Synthetic test fixture."),
        source_media=[],
        languages=[{"code": "en", "is_source": True, "display_label": "English"}],
        procedure_outline=actions,
        media_cues=[],
        evidence_explorer=evidence,
        review_summary=ReviewStatusSummary(
            overall_status="unreviewed",
            review_record=HumanReviewRecord(status="unreviewed"),
            unresolved_uncertainty_count=0,
            unresolved_conflict_count=0,
            quarantined_evidence_count=0,
        ),
        initial_coaching_state=CoachingSessionState(
            session_id="s_fix",
            package_id="origami-unit-fixture",
            active_language="en",
            current_action_id="act_fold_half",
            checkpoints=[
                CoachingCheckpoint(
                    checkpoint_id="c1",
                    action_id="act_fold_half",
                    prompt_text=_loc("Fold in half"),
                    completion_cues=["Opposite edges aligned"],
                )
            ],
        ),
    )


def _obs(**overrides) -> LiveObservation:
    base = {
        "session_id": "sess-eval-01",
        "current_action_id": "act_fold_half",
        "observed_at_utc": "2026-12-31T23:50:00Z",
        "category": "consistent_with_expected_state",
        "observation_summary": "Opposite edges appear aligned.",
        "evidence_ids": ["ev_1"],
        "recommended_feedback": "Looks aligned. Confirm when ready.",
        "source": "synthetic_test",
    }
    base.update(overrides)
    return LiveObservation(**base)


def test_live_observation_matches_exported_json_schema() -> None:
    schema = json.loads((ROOT / "schemas" / "live-observation.v1.schema.json").read_text())
    jsonschema.validate(instance=_obs().model_dump(mode="json"), schema=schema)


def test_all_scenario_categories_and_deterministic_guards() -> None:
    view = _sample_view()

    # 1. Correct intermediate state -> advisory consistent, still requires learner confirm
    ok = validate_live_observation(
        _obs(proposed_next_action_id="act_mark_quarter"),
        view,
        "act_fold_half",
        [],
    )
    assert ok.accepted and ok.advisory_ai_consistent
    assert ok.requires_learner_confirmation is True
    assert ok.valid_proposed_next_action_id == "act_mark_quarter"

    # 2. Incorrect fold / orientation -> possible_mismatch cannot propose advancing
    mismatch = validate_live_observation(
        _obs(
            category="possible_mismatch",
            likely_mismatches=["Diagonal instead of straight fold"],
            proposed_next_action_id="act_mark_quarter",
        ),
        view,
        "act_fold_half",
        [],
    )
    assert not mismatch.advisory_ai_consistent
    assert mismatch.valid_proposed_next_action_id is None

    # 3. Occluded paper -> insufficient_visibility
    occ = validate_live_observation(
        _obs(
            category="insufficient_visibility",
            requested_camera_view="Move hand off the bottom edge.",
            proposed_next_action_id="act_mark_quarter",
        ),
        view,
        "act_fold_half",
        [],
    )
    assert not occ.advisory_ai_consistent
    assert occ.valid_proposed_next_action_id is None

    # 4. Paper moved outside frame -> unable_to_determine
    oob = validate_live_observation(
        _obs(category="unable_to_determine", uncertainty_note="Paper left camera frame."),
        view,
        "act_fold_half",
        [],
    )
    assert not oob.advisory_ai_consistent

    # 5. Learner question
    q = validate_live_observation(
        _obs(category="learner_question", recommended_feedback="Pinch lightly, not full crease."),
        view,
        "act_fold_half",
        [],
    )
    assert q.accepted and not q.advisory_ai_consistent

    # 6. Skipping prerequisite blocked
    skip = validate_live_observation(
        _obs(proposed_next_action_id="act_link_ring"),
        view,
        "act_fold_half",
        [],
    )
    assert skip.valid_proposed_next_action_id is None
    assert any("prerequisite-skipping" in r for r in skip.rejection_reasons)

    # 7. Recovery suggested with valid target vs fabricated target
    rec_ok = validate_live_observation(
        _obs(
            current_action_id="act_mark_quarter",
            category="recovery_suggested",
            proposed_recovery_action_id="act_fold_half",
            evidence_ids=["ev_2", "ev_fake"],
        ),
        view,
        "act_mark_quarter",
        ["act_fold_half"],
    )
    assert rec_ok.valid_proposed_recovery_action_id == "act_fold_half"
    assert rec_ok.rejected_evidence_ids == ["ev_fake"]

    rec_bad = validate_live_observation(
        _obs(
            current_action_id="act_mark_quarter",
            category="recovery_suggested",
            proposed_recovery_action_id="act_invented",
        ),
        view,
        "act_mark_quarter",
        ["act_fold_half"],
    )
    assert rec_bad.valid_proposed_recovery_action_id is None

    # Wrong active action rejected
    stale = validate_live_observation(
        _obs(current_action_id="act_link_ring"),
        view,
        "act_fold_half",
        [],
    )
    assert not stale.accepted


def test_bounded_step_context_and_live_cost_estimation(tmp_path: Path) -> None:
    view = _sample_view()
    ctx = build_bounded_step_context(view, "act_mark_quarter", [])
    assert ctx.missing_prerequisites == ["act_fold_half"]
    assert ctx.recovery_targets[0].action_id == "act_fold_half"
    assert ctx.allowed_evidence_ids == ["ev_2"]

    c_live = estimate_live_session_cost_usd("gemini-live-1", 120.0)
    c_dup = estimate_live_session_cost_usd("gemini-live-duplex-1", 120.0)
    assert 0 < c_live < c_dup

    summary = summarize_all_project_ledgers(
        phase0_ledger_path=tmp_path / "p0.json",
        phase1_ledger_path=tmp_path / "p1.json",
        phase3_extraction_ledger_path=tmp_path / "p3_ext.json",
        phase3_live_ledger_path=tmp_path / "p3_live.json",
    )
    assert summary["phase3_total"]["cap_usd"] == 4.50
    assert summary["phase3_origami_extraction"]["cap_usd"] == 2.50
    assert summary["phase3_live"]["cap_usd"] == 2.00
