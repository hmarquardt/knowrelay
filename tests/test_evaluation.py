"""Tests for the Phase 1E evaluation harness."""

from __future__ import annotations

import json
from pathlib import Path

import jsonschema
from knowrelay_core.evaluation import evaluate_package
from knowrelay_core.models import KnowledgePackage

from tests.test_knowledge_schema import make_synthetic_bilingual_package

ROOT = Path(__file__).resolve().parents[1]


def test_evaluation_marks_unreviewed_package_preliminary_unverified() -> None:
    pkg = KnowledgePackage.model_validate(make_synthetic_bilingual_package())
    report = evaluate_package(
        pkg,
        rubric={"expected_techniques": ["inglês simples", "fenda cheia"]},
    )

    assert report.ground_truth_status == "preliminary_unverified"
    assert report.metrics.schema_valid is True
    assert report.metrics.shared_node_id_multilingual_alignment is True
    assert report.metrics.structural_evidence_reference_coverage == 1.0
    assert report.metrics.translation_field_coverage == 1.0
    assert report.metrics.verified_translation_accuracy is None
    assert report.metrics.unanswered_question_count == 1
    assert report.metrics.procedural_action_completeness_ratio == 0.5

    schema = json.loads((ROOT / "schemas" / "evaluation-report.v1.schema.json").read_text())
    jsonschema.validate(instance=report.model_dump(mode="json"), schema=schema)


def test_evaluation_flags_unsupported_observed_assertion() -> None:
    payload = make_synthetic_bilingual_package()
    payload["actions"][0]["evidence_ids"] = []
    pkg = KnowledgePackage.model_validate(payload)
    report = evaluate_package(pkg)

    assert report.metrics.unsupported_factual_assertion_count == 1
    assert report.metrics.unsupported_factual_assertion_ids == ["action:act_align_bark"]
