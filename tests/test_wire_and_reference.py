"""Unit tests for wire DTO compiler, .env blank-override loader, and frozen-reference eval."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from knowrelay_core.budget import compute_active_rate_cost_usd, compute_actual_cost_usd
from knowrelay_core.evaluation import evaluate_package
from knowrelay_core.manifest import MediaManifest
from knowrelay_core.models import InferenceRunProvenance
from knowrelay_core.providers import load_local_env
from knowrelay_core.wire import (
    ExtractedAction,
    ExtractedDraftPackage,
    ExtractedEvidence,
    ExtractedLocalizedText,
    ExtractedStage,
    ExtractedTaskOverview,
    ExtractedTerm,
    ExtractedUncertainty,
    compile_draft_to_knowledge_package,
)

ROOT = Path(__file__).resolve().parents[1]


def test_load_local_env_overrides_blank_var(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "")
    env_file = tmp_path / ".env"
    val = "SYNTH" + "_TEST_KEY_" + "VALUE"
    env_file.write_text(f"GEMINI_API_KEY={val}\n", encoding="utf-8")

    loaded = load_local_env(tmp_path)
    assert loaded == ["GEMINI_API_KEY"]
    import os

    assert os.environ["GEMINI_API_KEY"] == val


def test_active_vs_conservative_rate_helpers() -> None:
    cons = compute_actual_cost_usd("gemini-3.8-flash", 1_000_000, 1_000_000)
    active = compute_active_rate_cost_usd("gemini-3.8-flash", 1_000_000, 1_000_000)
    assert cons == 9.0
    assert active == 4.5


def test_wire_compiler_maps_offsets_and_repairs_dangling_refs() -> None:
    manifest = MediaManifest.model_validate_json(
        (ROOT / "media" / "manifests" / "enxertia_por_garfagem.manifest.json").read_text()
    )
    txt = ExtractedLocalizedText(
        source_text="Enrolar com fitilho e alinhar cascas para passar seiva.",
        english_literal="Wrap with ribbon and align barks to pass sap.",
        english_technical="Bind with grafting tape while aligning bark/cambium layers.",
    )
    draft = ExtractedDraftPackage(
        source_language="pt-BR",
        task=ExtractedTaskOverview(
            title=txt,
            description=txt,
            objectives=["Enrolar com fitilho e alinhar cascas."],
        ),
        stages=[
            ExtractedStage(
                stage_id="Stage 01 Wrap",
                order=1,
                title=txt,
                summary="Enrolar com fitilho.",
                action_ids=["act_wrap"],
            )
        ],
        actions=[
            ExtractedAction(
                action_id="act_wrap",
                stage_id="Stage 01 Wrap",
                order=1,
                title=txt,
                instruction=txt,
                evidence_ids=["ev_wrap", "ev_missing"],
                uncertainty_ids=["unc_1"],
                epistemic_status="independently_verified_fact",
            )
        ],
        terminology=[
            ExtractedTerm(
                term_id="term_fitilho",
                source_term="fitilho",
                literal_translation="ribbon",
                technical_equivalent="grafting tape",
                evidence_ids=["ev_wrap"],
            )
        ],
        evidence=[
            ExtractedEvidence(
                evidence_id="ev_wrap",
                start_time="00:17",
                end_time="00:26",
                modality="audiovisual",
                epistemic_status="spoken_instruction",
                excerpt_type="verbatim_quotation",
                source_excerpt="As cascas devem coincidir para haver transferência de seiva.",
                visual_observation="Instructor wraps stem with transparent fitilho.",
                english_gloss="Bark layers must align for sap transfer.",
            )
        ],
        uncertainties=[
            ExtractedUncertainty(
                uncertainty_id="unc_1",
                category="occlusion",
                question="Is cambium aligned on both sides or one side?",
                why_unresolved="Fingers cover seam during wrap.",
                related_node_ids=["act_wrap"],
                evidence_ids=["ev_wrap"],
            )
        ],
    )
    prov = InferenceRunProvenance(
        run_id="test-compile",
        provider="manual_fixture",
        model_id="none",
        prompt_version="test",
        input_tokens=0,
        output_tokens=0,
        thinking_tokens=0,
        estimated_cost_usd=0.0,
        latency_ms=0,
        timestamp_utc="2026-12-31T21:00:00Z",
        verified_against_ground_truth=False,
    )
    pkg, audit = compile_draft_to_knowledge_package(
        draft,
        manifest,
        prov,
        package_id="test-offset-compile",
        clip_offset_ms=187000,
        clip_duration_ms=49015,
        derivative_clip_id="representative_clip_01",
    )
    # Offset mapped cleanly from clip-relative (00:17–00:26) to original (204s–213s).
    assert pkg.evidence[0].start_ms == 204000
    assert pkg.evidence[0].end_ms == 213000
    assert pkg.evidence[0].derivative_clip_id == "representative_clip_01"
    # Dangling ref dropped & unverified claim downgraded honestly.
    assert "act_wrap->ev:ev_missing" in audit.dropped_references
    assert len(audit.downgraded_verified_claims) == 1
    assert pkg.actions[0].epistemic_status == "model_inference"

    # Frozen reference evaluation scores the matching event accurately.
    ref = json.loads(
        (ROOT / "evaluation" / "frozen_observational_reference.v1.json").read_text()
    )
    report = evaluate_package(pkg, reference=ref, is_full_video=False)
    assert report.ground_truth_status == "preliminary_unverified"
    assert report.reference_comparison is not None
    assert report.reference_comparison.events_evaluated == 6
    matched_ids = [m.event_id for m in report.reference_comparison.event_matches if m.matched]
    assert "obs_04_wrap_and_bark_alignment" in matched_ids
