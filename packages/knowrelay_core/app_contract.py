"""Portable frontend & Cloudflare Worker output contract for KnowRelay (Phase 1H).

Provides stable, UI-ready projections of canonical KnowledgePackage v1.1.0 documents
covering: media player cues, procedure outline, evidence explorer, language switching,
terminology glossary, uncertainty/conflict inspection, review status, and interactive
coaching session state.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from knowrelay_core.models import (
    AtomicClaim,
    ConflictingObservation,
    DomainTerm,
    EpistemicStatus,
    EvidenceTranslation,
    ExcerptType,
    HumanReviewRecord,
    KnowledgePackage,
    LocalizedText,
    QuarantinedEvidenceRecord,
    ReviewStatus,
    SafetyNote,
    SourceMediaRecord,
    TranscriptArtifact,
    UncertaintyItem,
)
from knowrelay_core.timestamps import format_ms_to_mmss

APP_CONTRACT_VERSION = "1.0.0"


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class LanguageOption(_StrictModel):
    code: str
    is_source: bool
    display_label: str


class MediaPlayerCue(_StrictModel):
    cue_id: str
    media_id: str
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    start_label: str
    end_label: str
    label: str
    epistemic_status: EpistemicStatus
    linked_action_ids: list[str] = Field(default_factory=list)


class EvidenceExplorerEntry(_StrictModel):
    evidence_id: str
    media_id: str
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    timestamp_label: str
    modality: Literal["visual", "audio", "audiovisual"]
    epistemic_status: EpistemicStatus
    excerpt_type: ExcerptType
    speaker_label: str | None = None
    source_excerpt: str | None = None
    english_gloss: str | None = None
    translations: dict[str, EvidenceTranslation] = Field(default_factory=dict)
    visual_observation: str
    verification_source: str | None = None
    linked_action_ids: list[str] = Field(default_factory=list)
    linked_claim_ids: list[str] = Field(default_factory=list)


class ProcedureOutlineItem(_StrictModel):
    stage_id: str
    stage_order: int = Field(ge=1)
    stage_title: LocalizedText
    action_id: str
    action_order: int = Field(ge=1)
    action_title: LocalizedText
    instruction: LocalizedText
    epistemic_status: EpistemicStatus
    claims: list[AtomicClaim] = Field(default_factory=list)
    depends_on_action_ids: list[str] = Field(default_factory=list)
    recovery_target_action_ids: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    uncertainty_ids: list[str] = Field(default_factory=list)
    first_timestamp_ms: int | None = None
    first_media_id: str | None = None


class CoachingCheckpoint(_StrictModel):
    checkpoint_id: str
    action_id: str
    prompt_text: LocalizedText
    completion_cues: list[str] = Field(default_factory=list)
    status: Literal["pending", "in_progress", "completed", "needs_retry", "skipped"] = "pending"
    attempt_count: int = Field(default=0, ge=0)
    learner_note: str | None = None


class CoachingSessionState(_StrictModel):
    session_id: str
    package_id: str
    active_language: str
    current_action_id: str | None = None
    mode: Literal["guided_review", "live_coaching"] = "guided_review"
    checkpoints: list[CoachingCheckpoint] = Field(default_factory=list)
    open_uncertainty_ids: list[str] = Field(default_factory=list)


class ReviewStatusSummary(_StrictModel):
    overall_status: ReviewStatus
    review_record: HumanReviewRecord
    unresolved_uncertainty_count: int = Field(ge=0)
    unresolved_conflict_count: int = Field(ge=0)
    quarantined_evidence_count: int = Field(ge=0)
    claim_epistemic_counts: dict[str, int] = Field(default_factory=dict)


class AppPackageView(_StrictModel):
    """Portable UI/Worker read contract exported for Phase 2 TypeScript consumers."""

    contract_version: Literal["1.0.0"] = APP_CONTRACT_VERSION
    package_id: str
    schema_version: Literal["1.0.0", "1.1.0"]
    title: LocalizedText
    description: LocalizedText
    source_media: list[SourceMediaRecord]
    languages: list[LanguageOption]
    safety_considerations: list[SafetyNote] = Field(default_factory=list)
    procedure_outline: list[ProcedureOutlineItem]
    media_cues: list[MediaPlayerCue]
    evidence_explorer: list[EvidenceExplorerEntry]
    glossary: list[DomainTerm] = Field(default_factory=list)
    uncertainties: list[UncertaintyItem] = Field(default_factory=list)
    conflicts: list[ConflictingObservation] = Field(default_factory=list)
    quarantined_evidence: list[QuarantinedEvidenceRecord] = Field(default_factory=list)
    review_summary: ReviewStatusSummary
    initial_coaching_state: CoachingSessionState
    transcript: TranscriptArtifact | None = Field(
        default=None,
        description="Optional dedicated full transcript artifact (backwards compatible).",
    )


_LANG_LABELS = {
    "en": "English",
    "pt-BR": "Português (Brasil)",
    "pt": "Português",
    "und": "Undetermined / Non-verbal",
}


def build_app_package_view(pkg: KnowledgePackage) -> AppPackageView:
    """Deterministically project a canonical KnowledgePackage into AppPackageView."""
    ev_by_id = {ev.evidence_id: ev for ev in pkg.evidence}
    ev_to_actions: dict[str, list[str]] = {ev.evidence_id: [] for ev in pkg.evidence}
    ev_to_claims: dict[str, list[str]] = {ev.evidence_id: [] for ev in pkg.evidence}
    claim_ep_counts: dict[str, int] = {}

    for claim in pkg.task.material_claims:
        claim_ep_counts[claim.epistemic_status] = (
            claim_ep_counts.get(claim.epistemic_status, 0) + 1
        )
        for eid in claim.evidence_ids:
            if eid in ev_to_claims:
                ev_to_claims[eid].append(claim.claim_id)

    for action in pkg.actions:
        for eid in action.evidence_ids:
            if eid in ev_to_actions and action.action_id not in ev_to_actions[eid]:
                ev_to_actions[eid].append(action.action_id)
        for claim in action.claims:
            claim_ep_counts[claim.epistemic_status] = (
                claim_ep_counts.get(claim.epistemic_status, 0) + 1
            )
            for eid in claim.evidence_ids:
                if eid in ev_to_claims:
                    ev_to_claims[eid].append(claim.claim_id)

    stage_by_id = {s.stage_id: s for s in pkg.stages}
    ordered_actions = sorted(
        pkg.actions,
        key=lambda a: (stage_by_id[a.stage_id].order, a.order, a.action_id),
    )

    outline: list[ProcedureOutlineItem] = []
    checkpoints: list[CoachingCheckpoint] = []
    for action in ordered_actions:
        stage = stage_by_id[action.stage_id]
        linked_evs = [ev_by_id[eid] for eid in action.evidence_ids if eid in ev_by_id]
        first_ev = min(linked_evs, key=lambda e: e.start_ms) if linked_evs else None
        outline.append(
            ProcedureOutlineItem(
                stage_id=stage.stage_id,
                stage_order=stage.order,
                stage_title=stage.title,
                action_id=action.action_id,
                action_order=action.order,
                action_title=action.title,
                instruction=action.instruction,
                epistemic_status=action.epistemic_status,
                claims=action.claims,
                depends_on_action_ids=[d.depends_on_action_id for d in action.dependencies],
                recovery_target_action_ids=[
                    t.target_action_id for t in action.recovery_transitions
                ],
                evidence_ids=action.evidence_ids,
                uncertainty_ids=action.uncertainty_ids,
                first_timestamp_ms=first_ev.start_ms if first_ev else None,
                first_media_id=first_ev.media_id if first_ev else None,
            )
        )
        completion_cues = [
            cue for cond in action.completion_conditions for cue in cond.observable_cues
        ]
        checkpoints.append(
            CoachingCheckpoint(
                checkpoint_id=f"chk_{action.action_id}",
                action_id=action.action_id,
                prompt_text=action.instruction,
                completion_cues=completion_cues,
            )
        )

    cues: list[MediaPlayerCue] = []
    explorer: list[EvidenceExplorerEntry] = []
    for ev in sorted(pkg.evidence, key=lambda e: (e.media_id, e.start_ms, e.evidence_id)):
        s_lbl = format_ms_to_mmss(ev.start_ms)
        e_lbl = format_ms_to_mmss(ev.end_ms)
        cues.append(
            MediaPlayerCue(
                cue_id=f"cue_{ev.evidence_id}",
                media_id=ev.media_id,
                start_ms=ev.start_ms,
                end_ms=ev.end_ms,
                start_label=s_lbl,
                end_label=e_lbl,
                label=ev.english_gloss or ev.visual_observation[:80],
                epistemic_status=ev.epistemic_status,
                linked_action_ids=ev_to_actions[ev.evidence_id],
            )
        )
        explorer.append(
            EvidenceExplorerEntry(
                evidence_id=ev.evidence_id,
                media_id=ev.media_id,
                start_ms=ev.start_ms,
                end_ms=ev.end_ms,
                timestamp_label=f"{s_lbl}–{e_lbl}",
                modality=ev.modality,
                epistemic_status=ev.epistemic_status,
                excerpt_type=ev.excerpt_type,
                speaker_label=ev.speaker_label,
                source_excerpt=ev.source_excerpt,
                english_gloss=ev.english_gloss,
                translations=ev.translations,
                visual_observation=ev.visual_observation,
                verification_source=ev.verification_source,
                linked_action_ids=ev_to_actions[ev.evidence_id],
                linked_claim_ids=ev_to_claims[ev.evidence_id],
            )
        )

    languages = [
        LanguageOption(
            code=code,
            is_source=(code == pkg.source_language),
            display_label=_LANG_LABELS.get(code, code),
        )
        for code in pkg.available_languages
    ]

    unresolved_unc = [
        u.uncertainty_id for u in pkg.uncertainties if u.resolution_status == "unresolved"
    ]
    unresolved_conf = sum(1 for c in pkg.conflicts if c.resolution_status == "unresolved")

    review_summary = ReviewStatusSummary(
        overall_status=pkg.human_review.status,
        review_record=pkg.human_review,
        unresolved_uncertainty_count=len(unresolved_unc),
        unresolved_conflict_count=unresolved_conf,
        quarantined_evidence_count=len(pkg.quarantined_evidence),
        claim_epistemic_counts=claim_ep_counts,
    )

    coaching_state = CoachingSessionState(
        session_id=f"session_{pkg.package_id}",
        package_id=pkg.package_id,
        active_language=pkg.available_languages[0],
        current_action_id=outline[0].action_id if outline else None,
        mode="guided_review",
        checkpoints=checkpoints,
        open_uncertainty_ids=unresolved_unc,
    )

    return AppPackageView(
        package_id=pkg.package_id,
        schema_version=pkg.schema_version,
        title=pkg.task.title,
        description=pkg.task.description,
        source_media=pkg.source_media,
        languages=languages,
        safety_considerations=pkg.task.safety_considerations,
        procedure_outline=outline,
        media_cues=cues,
        evidence_explorer=explorer,
        glossary=pkg.terminology,
        uncertainties=pkg.uncertainties,
        conflicts=pkg.conflicts,
        quarantined_evidence=pkg.quarantined_evidence,
        review_summary=review_summary,
        initial_coaching_state=coaching_state,
        transcript=pkg.transcript,
    )
