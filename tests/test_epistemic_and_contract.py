"""Tests for Phase 1D claim-level epistemic integrity, Phase 1E eval guards, cache, & contract."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
import pytest
from knowrelay_core.app_contract import build_app_package_view
from knowrelay_core.budget import BudgetLedger, summarize_project_ledgers
from knowrelay_core.cache import ExtractionCache, compute_extraction_cache_key
from knowrelay_core.evaluation import evaluate_package
from knowrelay_core.manifest import MediaManifest
from knowrelay_core.models import InferenceRunProvenance, KnowledgePackage
from knowrelay_core.wire import (
    ExtractedAction,
    ExtractedClaim,
    ExtractedDraftPackage,
    ExtractedEvidence,
    ExtractedLocalizedText,
    ExtractedSafetyNote,
    ExtractedStage,
    ExtractedTaskOverview,
    compile_draft_to_knowledge_package,
)
from pydantic import ValidationError

from tests.test_knowledge_schema import make_synthetic_bilingual_package

ROOT = Path(__file__).resolve().parents[1]


def test_phase0_v1_0_package_remains_valid_and_projects_to_app_contract() -> None:
    pkg = KnowledgePackage.model_validate(make_synthetic_bilingual_package())
    assert pkg.schema_version == "1.0.0"

    view = build_app_package_view(pkg)
    assert view.contract_version == "1.0.0"
    assert len(view.procedure_outline) == 2
    assert len(view.media_cues) == 2
    assert view.review_summary.overall_status == "unreviewed"

    schema = json.loads((ROOT / "schemas" / "app-contract.v1.schema.json").read_text())
    jsonschema.validate(instance=view.model_dump(mode="json"), schema=schema)


def test_atomic_claims_preserve_separate_epistemic_statuses_and_quarantine_bad_ts() -> None:
    manifest = MediaManifest.model_validate_json(
        (ROOT / "media" / "manifests" / "enxertia_por_garfagem.manifest.json").read_text()
    )
    tx = ExtractedLocalizedText(
        source_text="Wrap joint to exclude water.",
        english_literal="Wrap joint to exclude water.",
        english_technical="Bind joint tightly to keep water out.",
    )
    draft = ExtractedDraftPackage(
        source_language="en",
        task=ExtractedTaskOverview(
            title=tx,
            description=tx,
            objectives=["Wrap joint to exclude water."],
            safety_considerations=[
                ExtractedSafetyNote(
                    safety_id="safe_blade",
                    description_source="Wrap carefully.",
                    description_english="Wrap carefully.",
                    severity="warning",
                    evidence_ids=["ev_valid"],
                    epistemic_status="model_inference",
                )
            ],
        ),
        stages=[
            ExtractedStage(
                stage_id="stg_1", order=1, title=tx, summary="Summary.", action_ids=["act_1"]
            )
        ],
        actions=[
            ExtractedAction(
                action_id="act_1",
                stage_id="stg_1",
                order=1,
                title=tx,
                instruction=tx,
                claims=[
                    ExtractedClaim(
                        claim_id="clm_obs",
                        claim_type="action_step",
                        statement_source="Wrap joint.",
                        statement_english="Wrap joint.",
                        epistemic_status="observed_action",
                        evidence_ids=["ev_valid"],
                    ),
                    ExtractedClaim(
                        claim_id="clm_spoken",
                        claim_type="rationale",
                        statement_source="Exclude water.",
                        statement_english="Exclude water.",
                        epistemic_status="spoken_instruction",
                        evidence_ids=["ev_valid"],
                    ),
                    ExtractedClaim(
                        claim_id="clm_inf",
                        claim_type="causal_explanation",
                        statement_source="Reduces fungal entry.",
                        statement_english="May reduce pathogen entry.",
                        epistemic_status="model_inference",
                        evidence_ids=[],
                    ),
                ],
                evidence_ids=["ev_valid", "ev_bad_base100"],
                epistemic_status="observed_action",
            )
        ],
        evidence=[
            ExtractedEvidence(
                evidence_id="ev_valid",
                start_time="00:17",
                end_time="00:26",
                modality="audiovisual",
                epistemic_status="observed_action",
                excerpt_type="verbatim_quotation",
                speaker_label="instructor",
                source_excerpt="Water must stay out.",
                visual_observation="Instructor wraps joint between 00:17 and 00:26.",
            ),
            ExtractedEvidence(
                evidence_id="ev_bad_base100",
                start_time="304000",  # Invalid base-100 integer! Must quarantine!
                end_time="317000",
                modality="visual",
                epistemic_status="observed_action",
                visual_observation="Should be quarantined, never silently clamped.",
            ),
        ],
    )
    prov = InferenceRunProvenance(
        run_id="t1",
        provider="manual_fixture",
        model_id="none",
        prompt_version="phase1-general-v1",
        input_tokens=0,
        output_tokens=0,
        estimated_cost_usd=0.0,
        latency_ms=0,
        timestamp_utc="2026-12-31T21:00:00Z",
    )
    pkg, audit = compile_draft_to_knowledge_package(
        draft,
        manifest,
        prov,
        package_id="epistemic-test",
        clip_offset_ms=187000,
        clip_duration_ms=49015,
        derivative_clip_id="representative_clip_01",
    )
    assert len(pkg.evidence) == 1
    assert pkg.evidence[0].start_ms == 204000
    assert pkg.evidence[0].end_ms == 213000
    # Prose timestamps sanitized cleanly!
    assert "00:17" not in pkg.evidence[0].visual_observation
    assert "[ev_valid]" in pkg.evidence[0].visual_observation
    # Malformed base-100 evidence quarantined honestly (never clamped)!
    assert len(pkg.quarantined_evidence) == 1
    assert pkg.quarantined_evidence[0].raw_evidence_id == "ev_bad_base100"
    assert len(audit.quarantined_evidence) == 1
    # Atomic claim statuses preserved independently!
    statuses = {c.claim_id: c.epistemic_status for c in pkg.actions[0].claims}
    assert statuses == {
        "clm_obs": "observed_action",
        "clm_spoken": "spoken_instruction",
        "clm_inf": "model_inference",
    }

    report = evaluate_package(pkg)
    assert report.metrics.claim_count == 3
    assert report.metrics.quarantined_evidence_count == 1
    assert report.metrics.verified_translation_accuracy is None
    assert report.metrics.epistemic_accuracy_verified is False


def test_overbroad_evidence_cannot_inflate_event_recall() -> None:
    payload = make_synthetic_bilingual_package()
    # Stretch ev_wrap_01 to cover 60 seconds (> 35s max width guard).
    payload["evidence"][0]["start_ms"] = 187000
    payload["evidence"][0]["end_ms"] = 247000
    pkg = KnowledgePackage.model_validate(payload)
    ref = json.loads(
        (ROOT / "evaluation" / "frozen_observational_reference.v1.json").read_text()
    )
    report = evaluate_package(pkg, reference=ref, is_full_video=False)
    assert report.reference_comparison is not None
    assert report.reference_comparison.skipped_overbroad_evidence_count == 1
    # Only the narrow ev_bag_01 remains matchable!
    assert report.reference_comparison.events_matched == 1


def test_extraction_cache_and_separate_ledgers(tmp_path: Path) -> None:
    cache = ExtractionCache(tmp_path / "cache")
    k1 = compute_extraction_cache_key(
        video_sha256="a" * 64,
        model_id="gemini-3.8-flash",
        prompt_version="phase1-general-v1",
        media_resolution="high",
        fps=1.0,
        max_output_tokens=16384,
        source_language="auto",
        target_language="en",
    )
    assert cache.get(k1) is None
    cache.put(k1, {"ok": True})
    assert cache.get(k1) == {"ok": True}

    p0_path = tmp_path / "p0.json"
    p1_path = tmp_path / "p1.json"
    BudgetLedger(p0_path).record(
        run_id="r0",
        model_id="gemini-3.8-flash",
        input_tokens=1000,
        output_tokens=1000,
        thinking_tokens=0,
        cost_usd=0.009,
    )
    BudgetLedger(p1_path).record(
        run_id="r1",
        model_id="gemini-3.8-flash",
        input_tokens=2000,
        output_tokens=2000,
        thinking_tokens=0,
        cost_usd=0.018,
    )
    summary = summarize_project_ledgers(p0_path, p1_path)
    assert summary["phase0"]["conservative_spend_usd"] == 0.009
    assert summary["phase1"]["conservative_spend_usd"] == 0.018
    assert summary["project_total"]["conservative_spend_usd"] == 0.027


def test_transcript_artifact_optional_schema_and_beyond_transcript_backcompat() -> None:
    payload = make_synthetic_bilingual_package()
    baseline = KnowledgePackage.model_validate(payload)
    assert baseline.transcript is None
    view_without = build_app_package_view(baseline)
    assert view_without.transcript is None
    assert len(view_without.evidence_explorer) == 2

    payload["transcript"] = {
        "artifact_version": "1.0.0",
        "media_id": "enxertia_01",
        "source_language": "pt-BR",
        "available_languages": ["pt-BR", "en"],
        "speech_present": True,
        "coverage_notes": "Complete transcript fixture.",
        "segments": [
            {
                "segment_id": "tseg_001",
                "media_id": "enxertia_01",
                "start_ms": 1000,
                "end_ms": 6000,
                "speaker_label": "demonstrator",
                "intelligibility": "clear",
                "source_text": "Olá, hoje vamos enxertar.",
                "translations": {
                    "en": {
                        "language": "en",
                        "text": "Hello, today we are going to graft.",
                        "provenance": {
                            "generator_type": "model",
                            "model_id": "gemini-3.8-flash",
                            "prompt_version": "transcript-translation-v1",
                            "created_at": "2027-01-01T00:00:00Z",
                            "review_status": "unreviewed",
                        },
                    }
                },
            },
            {
                "segment_id": "tseg_002",
                "media_id": "enxertia_01",
                "start_ms": 7000,
                "end_ms": 9000,
                "speaker_label": "demonstrator",
                "intelligibility": "unintelligible",
                "source_text": None,
                "note": "Wind obscures speech; no words were inferred.",
                "translations": {},
            },
        ],
        "transcription": {
            "model_id": "gemini-3.8-flash",
            "prompt_version": "transcript-v1",
            "created_at": "2027-01-01T00:00:00Z",
            "input_tokens": 1000,
            "output_tokens": 200,
            "thinking_tokens": 0,
            "estimated_cost_usd": 0.003,
            "latency_ms": 1234,
        },
        "translation_runs": [
            {
                "language": "en",
                "inference": {
                    "model_id": "gemini-3.8-flash",
                    "prompt_version": "transcript-translation-v1",
                    "created_at": "2027-01-01T00:00:00Z",
                    "input_tokens": 300,
                    "output_tokens": 80,
                    "thinking_tokens": 0,
                    "estimated_cost_usd": 0.001,
                    "latency_ms": 700,
                },
            }
        ],
    }
    pkg = KnowledgePackage.model_validate(payload)
    assert pkg.transcript is not None
    assert len(pkg.transcript.segments) == 2
    assert pkg.transcript.segments[1].source_text is None
    assert pkg.transcript.segments[1].intelligibility == "unintelligible"

    view = build_app_package_view(pkg)
    assert view.transcript is not None
    assert view.transcript.segments[0].translations["en"].text == (
        "Hello, today we are going to graft."
    )
    schema = json.loads((ROOT / "schemas" / "app-contract.v1.schema.json").read_text())
    jsonschema.validate(instance=view.model_dump(mode="json"), schema=schema)

    payload["transcript"]["segments"][1]["source_text"] = "Invented words"
    with pytest.raises(ValidationError):
        KnowledgePackage.model_validate(payload)
