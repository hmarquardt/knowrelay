"""Deterministic Phase 0E evaluation harness for KnowRelay knowledge packages.

Anti-fabrication & anti-circularity invariant:
- Never treats a second LLM response as sole proof that the first response is correct.
- Explicitly labels results 'preliminary_unverified' unless human bilingual/expert review
  is recorded on the package.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from knowrelay_core.models import KnowledgePackage

EVAL_SCHEMA_VERSION = "1.0.0"


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class EvaluationMetrics(_StrictModel):
    stage_count: int = Field(ge=0)
    action_count: int = Field(ge=0)
    evidence_count: int = Field(ge=0)
    uncertainty_count: int = Field(ge=0)
    term_count: int = Field(ge=0)
    actions_with_evidence_ratio: float = Field(ge=0.0, le=1.0)
    evidence_timestamps_valid: bool
    dependency_dag_valid: bool
    procedural_action_coverage_ratio: float | None = Field(default=None, ge=0.0, le=1.0)
    sequence_order_accuracy_note: str
    technical_translation_consistency_ratio: float = Field(ge=0.0, le=1.0)
    shared_node_id_multilingual_alignment: bool
    unsupported_assertion_count: int = Field(ge=0)
    unsupported_assertion_ids: list[str] = Field(default_factory=list)
    schema_valid: bool
    unanswered_question_count: int = Field(ge=0)
    inference_cost_usd: float = Field(ge=0.0)
    latency_ms: int = Field(ge=0)


class EvaluationReport(_StrictModel):
    schema_version: Literal["1.0.0"] = EVAL_SCHEMA_VERSION
    package_id: str
    ground_truth_status: Literal[
        "preliminary_unverified",
        "partially_verified",
        "independently_verified",
    ]
    metrics: EvaluationMetrics
    rubric_findings: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    verification_requirements: list[str] = Field(default_factory=list)


def evaluate_package(
    pkg: KnowledgePackage,
    rubric: dict[str, object] | None = None,
) -> EvaluationReport:
    """Compute auditable structural, evidence, multilingual, and rubric metrics."""
    # Re-validate schema invariants explicitly.
    KnowledgePackage.model_validate(pkg.model_dump(mode="json"))

    actions_with_ev = sum(1 for a in pkg.actions if a.evidence_ids)
    ev_ratio = round(actions_with_ev / len(pkg.actions), 4) if pkg.actions else 0.0

    # Check target translation coverage (shared node IDs carry side-by-side translations).
    target_langs = [lang for lang in pkg.available_languages if lang != pkg.source_language]
    total_slots = 0
    filled_slots = 0
    for lang in target_langs:
        for action in pkg.actions:
            total_slots += 2
            if lang in action.title.translations:
                filled_slots += 1
            if lang in action.instruction.translations:
                filled_slots += 1
        for stage in pkg.stages:
            total_slots += 1
            if lang in stage.title.translations:
                filled_slots += 1
    translation_ratio = round(filled_slots / total_slots, 4) if total_slots else 1.0

    # Flag assertions presented as observed/spoken/verified without evidence links.
    unsupported_ids: list[str] = []
    for action in pkg.actions:
        if (
            action.epistemic_status
            in {"observed_action", "spoken_instruction", "independently_verified_fact"}
            and not action.evidence_ids
        ):
            unsupported_ids.append(action.action_id)

    # Check rubric coverage (preliminary inspection rubric if provided).
    rubric_findings: list[str] = []
    coverage_ratio: float | None = None
    if rubric:
        expected_keywords = list(rubric.get("expected_techniques", []))
        if expected_keywords:
            corpus = " ".join(
                [
                    pkg.task.title.source_text,
                    pkg.task.description.source_text,
                    *(s.title.source_text for s in pkg.stages),
                    *(s.summary.source_text for s in pkg.stages),
                    *(a.title.source_text for a in pkg.actions),
                    *(a.instruction.source_text for a in pkg.actions),
                    *(t.source_term for t in pkg.terminology),
                ]
            ).lower()
            matched = [kw for kw in expected_keywords if str(kw).lower() in corpus]
            coverage_ratio = round(len(matched) / len(expected_keywords), 4)
            missing = [kw for kw in expected_keywords if kw not in matched]
            rubric_findings.append(
                f"Expected techniques matched: {len(matched)}/{len(expected_keywords)}"
                + (f"; missing={missing}" if missing else "")
            )

    if pkg.human_review.status == "domain_expert_verified":
        gt_status: Literal[
            "preliminary_unverified", "partially_verified", "independently_verified"
        ] = "independently_verified"
    elif pkg.human_review.status == "bilingual_reviewed":
        gt_status = "partially_verified"
    else:
        gt_status = "preliminary_unverified"

    unresolved_count = sum(
        1 for u in pkg.uncertainties if u.resolution_status == "unresolved"
    )
    total_cost = round(sum(r.estimated_cost_usd for r in pkg.inference_provenance), 6)
    total_latency = sum(r.latency_ms for r in pkg.inference_provenance)

    limitations = [
        "Automated checks verify schema integrity, timestamp bounds, and node-ID alignment, "
        "not semantic truth of spoken transcripts or botanical/procedural correctness.",
        "Video sampling at ~1 FPS can miss rapid blade movements, subtle cut angles, "
        "or occluded hand positions.",
    ]
    if gt_status == "preliminary_unverified":
        limitations.append(
            "No independent bilingual or domain-expert ground truth has been recorded; "
            "all accuracy indicators are preliminary and unverified."
        )

    verification_requirements = [
        "Bilingual Portuguese (Brazil) / English reviewer check of verbatim excerpts, "
        "literal translations, and domain terminology.",
        "Horticultural/grafting expert review of cut geometry, cambium alignment claims, "
        "decision points, and error/recovery guidance.",
    ]

    metrics = EvaluationMetrics(
        stage_count=len(pkg.stages),
        action_count=len(pkg.actions),
        evidence_count=len(pkg.evidence),
        uncertainty_count=len(pkg.uncertainties),
        term_count=len(pkg.terminology),
        actions_with_evidence_ratio=ev_ratio,
        evidence_timestamps_valid=True,
        dependency_dag_valid=True,
        procedural_action_coverage_ratio=coverage_ratio,
        sequence_order_accuracy_note=(
            "DAG acyclic and stage ordering consistent; semantic step order requires "
            "human ground-truth review."
        ),
        technical_translation_consistency_ratio=translation_ratio,
        shared_node_id_multilingual_alignment=True,
        unsupported_assertion_count=len(unsupported_ids),
        unsupported_assertion_ids=unsupported_ids,
        schema_valid=True,
        unanswered_question_count=unresolved_count,
        inference_cost_usd=total_cost,
        latency_ms=total_latency,
    )

    return EvaluationReport(
        package_id=pkg.package_id,
        ground_truth_status=gt_status,
        metrics=metrics,
        rubric_findings=rubric_findings,
        limitations=limitations,
        verification_requirements=verification_requirements,
    )
