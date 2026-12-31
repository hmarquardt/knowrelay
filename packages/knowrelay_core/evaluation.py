"""Phase 1E evaluation harness with separated, honestly named metrics.

Anti-fabrication & anti-circularity invariants:
- Structural evidence-reference coverage != zero hallucinations.
- Translation field coverage != verified translation accuracy.
- 1-to-1 greedy event matching with max-interval-width guard prevents broad or
  duplicated evidence spans from inflating observational event recall.
- Preliminary observational references always yield ground_truth_status='preliminary_unverified'.
"""

from __future__ import annotations

import statistics
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from knowrelay_core.models import KnowledgePackage

EVAL_SCHEMA_VERSION = "1.1.0"
MAX_MATCH_EVIDENCE_WIDTH_MS = 35000


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ReferenceEventMatch(_StrictModel):
    event_id: str
    matched: bool
    best_evidence_id: str | None = None
    start_offset_error_ms: int | None = None
    evidence_duration_ms: int | None = None
    matched_keywords: list[str] = Field(default_factory=list)


class ReferenceComparisonSummary(_StrictModel):
    reference_id: str
    reference_type: str
    matching_policy: str
    events_evaluated: int = Field(ge=0)
    events_matched: int = Field(ge=0)
    observational_event_recall_ratio: float = Field(ge=0.0, le=1.0)
    median_abs_start_error_ms: float | None = None
    max_abs_start_error_ms: int | None = None
    skipped_overbroad_evidence_count: int = Field(default=0, ge=0)
    terms_evaluated: int = Field(ge=0)
    terms_matched: int = Field(ge=0)
    term_recall_ratio: float = Field(ge=0.0, le=1.0)
    missing_terms: list[str] = Field(default_factory=list)
    event_matches: list[ReferenceEventMatch] = Field(default_factory=list)


class EvaluationMetrics(_StrictModel):
    # Counts
    stage_count: int = Field(ge=0)
    action_count: int = Field(ge=0)
    claim_count: int = Field(ge=0)
    evidence_count: int = Field(ge=0)
    quarantined_evidence_count: int = Field(ge=0)
    conflict_count: int = Field(ge=0)
    uncertainty_count: int = Field(ge=0)
    term_count: int = Field(ge=0)
    # 1. Structural evidence-reference coverage (NOT absence of hallucinations)
    structural_evidence_reference_coverage: float = Field(ge=0.0, le=1.0)
    # 2. Evidence timestamp validity/accuracy
    evidence_timestamps_valid: bool
    # 3. Observational event recall (populated in reference_comparison when provided)
    procedural_action_completeness_ratio: float | None = Field(default=None, ge=0.0, le=1.0)
    # 4. Translation field coverage (presence ONLY, NOT translation accuracy)
    translation_field_coverage: float = Field(ge=0.0, le=1.0)
    shared_node_id_multilingual_alignment: bool
    # 5. Actual translation accuracy (None unless independently reviewed)
    verified_translation_accuracy: float | None = None
    translation_accuracy_note: str
    # 6. Unsupported factual assertions (unlinked observed/spoken/verified nodes)
    unsupported_factual_assertion_count: int = Field(ge=0)
    unsupported_factual_assertion_ids: list[str] = Field(default_factory=list)
    # 7. Epistemic classification breakdown
    action_epistemic_counts: dict[str, int] = Field(default_factory=dict)
    claim_epistemic_counts: dict[str, int] = Field(default_factory=dict)
    evidence_epistemic_counts: dict[str, int] = Field(default_factory=dict)
    epistemic_accuracy_verified: bool = False
    # 8. Sequence & dependency correctness
    dependency_dag_valid: bool
    recovery_transitions_count: int = Field(default=0, ge=0)
    sequence_and_dependency_note: str
    # Schema & operational stats
    schema_valid: bool
    unanswered_question_count: int = Field(ge=0)
    inference_cost_usd: float = Field(ge=0.0)
    latency_ms: int = Field(ge=0)


class EvaluationReport(_StrictModel):
    schema_version: Literal["1.1.0"] = EVAL_SCHEMA_VERSION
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
        for clm in act.claims:
            parts.append(clm.statement.source_text)
            for tx in clm.statement.translations.values():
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
    max_evidence_width_ms: int = MAX_MATCH_EVIDENCE_WIDTH_MS,
) -> ReferenceComparisonSummary:
    """1-to-1 greedy event matching with max-width guard preventing recall inflation."""
    events_raw = [
        e
        for e in reference.get("observed_events", [])
        if isinstance(e, dict) and (is_full_video or not e.get("applies_to_full_video_only"))
    ]

    # Count and filter out overly broad intervals (> max_evidence_width_ms).
    eligible_evs = []
    skipped_broad = 0
    for ev in pkg.evidence:
        width = ev.end_ms - ev.start_ms
        if width > max_evidence_width_ms:
            skipped_broad += 1
            continue
        eligible_evs.append(ev)

    # Build candidate (score, -abs_err, event_idx, ev_id, err, hit_kw) pairs.
    candidates: list[tuple[int, int, int, str, int, list[str]]] = []
    for e_idx, ev_ref in enumerate(events_raw):
        ref_start = int(ev_ref.get("start_ms", 0))
        ref_end = int(ev_ref.get("end_ms", ref_start))
        ref_media = ev_ref.get("media_id")
        keywords = [str(k).lower() for k in ev_ref.get("match_keywords", [])]
        for pkg_ev in eligible_evs:
            if ref_media and pkg_ev.media_id != ref_media:
                continue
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
            candidates.append((len(hit_kw), -abs(err), e_idx, pkg_ev.evidence_id, err, hit_kw))

    candidates.sort(reverse=True)
    assigned_events: dict[int, tuple[str, int, list[str]]] = {}
    used_ev_ids: set[str] = set()
    for _, _, e_idx, ev_id, err, hit_kw in candidates:
        if e_idx in assigned_events or ev_id in used_ev_ids:
            continue
        assigned_events[e_idx] = (ev_id, err, hit_kw)
        used_ev_ids.add(ev_id)

    ev_by_id = {e.evidence_id: e for e in pkg.evidence}
    matches: list[ReferenceEventMatch] = []
    abs_errors: list[int] = []
    for e_idx, ev_ref in enumerate(events_raw):
        ref_id = str(ev_ref.get("event_id", f"event_{e_idx}"))
        if e_idx in assigned_events:
            ev_id, err, hit_kw = assigned_events[e_idx]
            ev_obj = ev_by_id[ev_id]
            abs_errors.append(abs(err))
            matches.append(
                ReferenceEventMatch(
                    event_id=ref_id,
                    matched=True,
                    best_evidence_id=ev_id,
                    start_offset_error_ms=err,
                    evidence_duration_ms=ev_obj.end_ms - ev_obj.start_ms,
                    matched_keywords=hit_kw,
                )
            )
        else:
            matches.append(ReferenceEventMatch(event_id=ref_id, matched=False))

    corpus = _package_corpus(pkg)
    terms = [
        str(t) for t in reference.get("observed_terms", reference.get("observed_terms_pt_br", []))
    ]
    matched_terms = [t for t in terms if t.lower() in corpus]
    missing_terms = [t for t in terms if t.lower() not in corpus]

    ev_total = len(matches)
    ev_matched = sum(1 for m in matches if m.matched)
    return ReferenceComparisonSummary(
        reference_id=str(reference.get("reference_id", "unknown")),
        reference_type=str(reference.get("reference_type", "preliminary_observational_reference")),
        matching_policy=(
            f"1-to-1 greedy, tolerance=±{tolerance_ms}ms, max_width={max_evidence_width_ms}ms"
        ),
        events_evaluated=ev_total,
        events_matched=ev_matched,
        observational_event_recall_ratio=round(ev_matched / ev_total, 4) if ev_total else 0.0,
        median_abs_start_error_ms=(
            round(float(statistics.median(abs_errors)), 1) if abs_errors else None
        ),
        max_abs_start_error_ms=max(abs_errors) if abs_errors else None,
        skipped_overbroad_evidence_count=skipped_broad,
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
    """Compute auditable, strictly separated evaluation metrics for a KnowledgePackage."""
    KnowledgePackage.model_validate(pkg.model_dump(mode="json"))

    actions_with_ev = sum(1 for a in pkg.actions if a.evidence_ids)
    ev_ref_cov = round(actions_with_ev / len(pkg.actions), 4) if pkg.actions else 0.0

    # Presence-only translation field coverage (NOT verified translation accuracy).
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
    tx_field_cov = round(filled_slots / total_slots, 4) if total_slots else 1.0

    unsupported_ids: list[str] = []
    act_ep: dict[str, int] = {}
    claim_ep: dict[str, int] = {}
    ev_ep: dict[str, int] = {}
    total_claims = len(pkg.task.material_claims)
    recovery_count = 0

    for ev in pkg.evidence:
        ev_ep[ev.epistemic_status] = ev_ep.get(ev.epistemic_status, 0) + 1

    for mc in pkg.task.material_claims:
        claim_ep[mc.epistemic_status] = claim_ep.get(mc.epistemic_status, 0) + 1
        if (
            mc.epistemic_status
            in {"observed_action", "spoken_instruction", "independently_verified_fact"}
            and not mc.evidence_ids
        ):
            unsupported_ids.append(f"claim:{mc.claim_id}")

    for action in pkg.actions:
        act_ep[action.epistemic_status] = act_ep.get(action.epistemic_status, 0) + 1
        total_claims += len(action.claims)
        recovery_count += len(action.recovery_transitions)
        if (
            action.epistemic_status
            in {"observed_action", "spoken_instruction", "independently_verified_fact"}
            and not action.evidence_ids
        ):
            unsupported_ids.append(f"action:{action.action_id}")
        for clm in action.claims:
            claim_ep[clm.epistemic_status] = claim_ep.get(clm.epistemic_status, 0) + 1
            if (
                clm.epistemic_status
                in {"observed_action", "spoken_instruction", "independently_verified_fact"}
                and not clm.evidence_ids
            ):
                unsupported_ids.append(f"claim:{clm.claim_id}")

    rubric_findings: list[str] = []
    completeness_ratio: float | None = None
    if rubric:
        expected_keywords = list(rubric.get("expected_techniques", []))
        if expected_keywords:
            corpus = _package_corpus(pkg)
            matched = [kw for kw in expected_keywords if str(kw).lower() in corpus]
            completeness_ratio = round(len(matched) / len(expected_keywords), 4)
            missing = [kw for kw in expected_keywords if kw not in matched]
            rubric_findings.append(
                f"Expected rubric items matched: {len(matched)}/{len(expected_keywords)}"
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

    unresolved_count = sum(1 for u in pkg.uncertainties if u.resolution_status == "unresolved")
    total_cost = round(sum(r.estimated_cost_usd for r in pkg.inference_provenance), 6)
    total_latency = sum(r.latency_ms for r in pkg.inference_provenance)

    limitations = [
        "Structural evidence-reference coverage confirms links exist, NOT zero hallucinations.",
        "Translation field coverage measures presence of target fields, NOT semantic accuracy.",
        "Video sampling at 1–2 FPS can miss rapid movements, subtle angles, or occluded hands.",
    ]
    if pkg.quarantined_evidence:
        limitations.append(
            f"{len(pkg.quarantined_evidence)} evidence item(s) were quarantined due to invalid "
            "or out-of-window timestamps (never silently clamped)."
        )
    if gt_status == "preliminary_unverified":
        limitations.append(
            "No independent bilingual or domain-expert ground truth has been recorded; "
            "all accuracy indicators are preliminary and unverified."
        )

    verification_requirements = [
        "Bilingual reviewer check (when non-English audio is present) for quotations and terms.",
        "Domain-expert review of procedural sequence, epistemic labels, rationale, and errors.",
    ]

    metrics = EvaluationMetrics(
        stage_count=len(pkg.stages),
        action_count=len(pkg.actions),
        claim_count=total_claims,
        evidence_count=len(pkg.evidence),
        quarantined_evidence_count=len(pkg.quarantined_evidence),
        conflict_count=len(pkg.conflicts),
        uncertainty_count=len(pkg.uncertainties),
        term_count=len(pkg.terminology),
        structural_evidence_reference_coverage=ev_ref_cov,
        evidence_timestamps_valid=True,
        procedural_action_completeness_ratio=completeness_ratio,
        translation_field_coverage=tx_field_cov,
        shared_node_id_multilingual_alignment=True,
        verified_translation_accuracy=None,
        translation_accuracy_note=(
            "Not independently measured (requires bilingual human review)."
            if gt_status == "preliminary_unverified"
            else "Reviewed status recorded; quantitative BLEU/human accuracy score not attached."
        ),
        unsupported_factual_assertion_count=len(unsupported_ids),
        unsupported_factual_assertion_ids=unsupported_ids,
        action_epistemic_counts=act_ep,
        claim_epistemic_counts=claim_ep,
        evidence_epistemic_counts=ev_ep,
        epistemic_accuracy_verified=False,
        dependency_dag_valid=True,
        recovery_transitions_count=recovery_count,
        sequence_and_dependency_note=(
            "Forward dependency DAG acyclic and recovery transitions target valid actions; "
            "semantic step order requires human ground-truth review."
        ),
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
