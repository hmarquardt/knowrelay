"""Deterministic Phase 0E evaluation harness for KnowRelay knowledge packages.

Anti-fabrication & anti-circularity invariant:
- Never treats a second LLM response as sole proof that the first response is correct.
- Explicitly labels results 'preliminary_unverified' unless human bilingual/expert review
  is recorded on the package.
"""

from __future__ import annotations

import statistics
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from knowrelay_core.models import KnowledgePackage

EVAL_SCHEMA_VERSION = "1.0.0"


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ReferenceEventMatch(_StrictModel):
    event_id: str
    matched: bool
    best_evidence_id: str | None = None
    start_offset_error_ms: int | None = None
    matched_keywords: list[str] = Field(default_factory=list)


class ReferenceComparisonSummary(_StrictModel):
    reference_id: str
    reference_type: str
    events_evaluated: int = Field(ge=0)
    events_matched: int = Field(ge=0)
    event_recall_ratio: float = Field(ge=0.0, le=1.0)
    median_abs_start_error_ms: float | None = None
    max_abs_start_error_ms: int | None = None
    terms_evaluated: int = Field(ge=0)
    terms_matched: int = Field(ge=0)
    term_recall_ratio: float = Field(ge=0.0, le=1.0)
    missing_terms: list[str] = Field(default_factory=list)
    event_matches: list[ReferenceEventMatch] = Field(default_factory=list)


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
    epistemic_status_counts: dict[str, int] = Field(default_factory=dict)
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
    reference_comparison: ReferenceComparisonSummary | None = None
    rubric_findings: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    verification_requirements: list[str] = Field(default_factory=list)


def _package_corpus(pkg: KnowledgePackage) -> str:
    parts: list[str] = [
        pkg.task.title.source_text,
        pkg.task.description.source_text,
    ]
    for tx in pkg.task.description.translations.values():
        parts.extend([tx.literal_translation, tx.technical_meaning])
    for st in pkg.stages:
        parts.extend([st.title.source_text, st.summary.source_text])
        for tx in st.title.translations.values():
            parts.extend([tx.literal_translation, tx.technical_meaning])
    for act in pkg.actions:
        parts.extend([act.title.source_text, act.instruction.source_text])
        for tx in act.instruction.translations.values():
            parts.extend([tx.literal_translation, tx.technical_meaning])
    for term in pkg.terminology:
        parts.extend([term.source_term, term.literal_translation, term.technical_equivalent])
    for ev in pkg.evidence:
        if ev.source_excerpt:
            parts.append(ev.source_excerpt)
        parts.append(ev.visual_observation)
        if ev.english_gloss:
            parts.append(ev.english_gloss)
    return " ".join(parts).lower()


def _compare_to_reference(
    pkg: KnowledgePackage,
    reference: dict[str, object],
    *,
    is_full_video: bool,
    tolerance_ms: int = 5000,
) -> ReferenceComparisonSummary:
    events_raw = list(reference.get("observed_events", []))
    matches: list[ReferenceEventMatch] = []
    abs_errors: list[int] = []

    for ev_ref in events_raw:
        if not isinstance(ev_ref, dict):
            continue
        if ev_ref.get("applies_to_full_video_only") and not is_full_video:
            continue
        ref_id = str(ev_ref.get("event_id", "unknown"))
        ref_start = int(ev_ref.get("start_ms", 0))
        ref_end = int(ev_ref.get("end_ms", ref_start))
        keywords = [str(k).lower() for k in ev_ref.get("match_keywords", [])]

        best_ev_id: str | None = None
        best_err: int | None = None
        best_kw: list[str] = []

        for pkg_ev in pkg.evidence:
            overlaps = (pkg_ev.start_ms <= ref_end + tolerance_ms) and (
                pkg_ev.end_ms >= ref_start - tolerance_ms
            )
            if not overlaps:
                continue
            ev_text = " ".join(
                [
                    pkg_ev.source_excerpt or "",
                    pkg_ev.visual_observation,
                    pkg_ev.english_gloss or "",
                ]
            ).lower()
            hit_kw = [kw for kw in keywords if kw in ev_text]
            if not hit_kw:
                continue
            err = pkg_ev.start_ms - ref_start
            if best_err is None or len(hit_kw) > len(best_kw) or (
                len(hit_kw) == len(best_kw) and abs(err) < abs(best_err)
            ):
                best_ev_id = pkg_ev.evidence_id
                best_err = err
                best_kw = hit_kw

        matched = best_ev_id is not None
        if matched and best_err is not None:
            abs_errors.append(abs(best_err))
        matches.append(
            ReferenceEventMatch(
                event_id=ref_id,
                matched=matched,
                best_evidence_id=best_ev_id,
                start_offset_error_ms=best_err,
                matched_keywords=best_kw,
            )
        )

    corpus = _package_corpus(pkg)
    terms = [str(t) for t in reference.get("observed_terms_pt_br", [])]
    matched_terms = [t for t in terms if t.lower() in corpus]
    missing_terms = [t for t in terms if t.lower() not in corpus]

    ev_total = len(matches)
    ev_matched = sum(1 for m in matches if m.matched)
    return ReferenceComparisonSummary(
        reference_id=str(reference.get("reference_id", "unknown")),
        reference_type=str(reference.get("reference_type", "preliminary_observational_reference")),
        events_evaluated=ev_total,
        events_matched=ev_matched,
        event_recall_ratio=round(ev_matched / ev_total, 4) if ev_total else 0.0,
        median_abs_start_error_ms=(
            round(float(statistics.median(abs_errors)), 1) if abs_errors else None
        ),
        max_abs_start_error_ms=max(abs_errors) if abs_errors else None,
        terms_evaluated=len(terms),
        terms_matched=len(matched_terms),
        term_recall_ratio=round(len(matched_terms) / len(terms), 4) if terms else 0.0,
        missing_terms=missing_terms,
        event_matches=matches,
    )


def evaluate_package(
    pkg: KnowledgePackage,
    rubric: dict[str, object] | None = None,
    reference: dict[str, object] | None = None,
    *,
    is_full_video: bool = False,
) -> EvaluationReport:
    """Compute auditable structural, evidence, multilingual, rubric, and reference metrics."""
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

    unsupported_ids: list[str] = []
    epistemic_counts: dict[str, int] = {}
    for action in pkg.actions:
        epistemic_counts[action.epistemic_status] = (
            epistemic_counts.get(action.epistemic_status, 0) + 1
        )
        if (
            action.epistemic_status
            in {"observed_action", "spoken_instruction", "independently_verified_fact"}
            and not action.evidence_ids
        ):
            unsupported_ids.append(action.action_id)

    rubric_findings: list[str] = []
    coverage_ratio: float | None = None
    if rubric:
        expected_keywords = list(rubric.get("expected_techniques", []))
        if expected_keywords:
            corpus = _package_corpus(pkg)
            matched = [kw for kw in expected_keywords if str(kw).lower() in corpus]
            coverage_ratio = round(len(matched) / len(expected_keywords), 4)
            missing = [kw for kw in expected_keywords if kw not in matched]
            rubric_findings.append(
                f"Expected techniques matched: {len(matched)}/{len(expected_keywords)}"
                + (f"; missing={missing}" if missing else "")
            )

    ref_summary = (
        _compare_to_reference(pkg, reference, is_full_video=is_full_video)
        if reference
        else None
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
        "Video sampling at 1–2 FPS can miss rapid blade movements, subtle cut angles, "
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
        epistemic_status_counts=epistemic_counts,
        schema_valid=True,
        unanswered_question_count=unresolved_count,
        inference_cost_usd=total_cost,
        latency_ms=total_latency,
    )

    return EvaluationReport(
        package_id=pkg.package_id,
        ground_truth_status=gt_status,
        metrics=metrics,
        reference_comparison=ref_summary,
        rubric_findings=rubric_findings,
        limitations=limitations,
        verification_requirements=verification_requirements,
    )
