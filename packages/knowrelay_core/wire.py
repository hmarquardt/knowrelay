"""Flat wire DTO for Gemini structured output and deterministic compiler to v1.1.0 schema.

Phase 1 upgrades:
- Replaces integer millisecond fields with strict elapsed clock strings (`start_time`,
  `end_time`, e.g. `00:42` or `01:05.5`) parsed deterministically by `timestamps.py`.
- QUARANTINES invalid/reversed/out-of-window evidence instead of silently clamping it.
- Compiles atomic `claims`, `safety_considerations`, `material_claims`, and non-linear
  `recovery_transitions`.
- Distinguishes `verbatim_quotation`, `reconstructed_summary`, and `none`.
- Sanitizes raw clock timestamps inside prose fields into `[ev_id]` citation markers.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone

from pydantic import BaseModel, ConfigDict, Field

from knowrelay_core.manifest import MediaManifest
from knowrelay_core.models import (
    SCHEMA_VERSION,
    ActionDependency,
    AssemblyMetadata,
    AtomicClaim,
    ClaimType,
    Condition,
    DecisionBranch,
    DecisionPoint,
    DependencyType,
    DomainTerm,
    EpistemicStatus,
    ErrorRecovery,
    EvidenceModality,
    EvidenceReference,
    ExcerptType,
    HumanReviewRecord,
    InferenceRunProvenance,
    KnowledgePackage,
    LocalizedText,
    ProceduralAction,
    ProceduralStage,
    QuarantinedEvidenceRecord,
    RecoveryTransition,
    SafetyNote,
    SafetySeverity,
    SourceMediaRecord,
    TaskOverview,
    TransitionType,
    TranslationEntry,
    TranslationProvenance,
    UncertaintyCategory,
    UncertaintyItem,
)
from knowrelay_core.timestamps import (
    TimestampParseError,
    TimestampValidationError,
    detect_and_replace_prose_timestamps,
    parse_and_validate_range,
)


class _WireModel(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)


class ExtractedLocalizedText(_WireModel):
    source_text: str = Field(
        description="Faithful text in source language (or 'und' description if silent)."
    )
    english_literal: str = Field(
        description="Close literal English rendering preserving source phrasing."
    )
    english_technical: str = Field(
        description="Domain-accurate technical English meaning for a learner."
    )
    visual_context_notes: str | None = Field(
        default=None,
        description="Context inferred from visible actions/materials (no raw clock strings).",
    )
    ambiguities: list[str] = Field(
        default_factory=list,
        description="Translation, idiom, or audio-clarity ambiguities.",
    )


class ExtractedEvidence(_WireModel):
    evidence_id: str = Field(description="Short lowercase snake_case slug, e.g. ev_01_step.")
    start_time: str = Field(
        description="Clip-relative start elapsed time string MM:SS or MM:SS.f (e.g. '00:09')."
    )
    end_time: str = Field(
        description="Clip-relative end elapsed time string MM:SS or MM:SS.f (e.g. '00:18')."
    )
    modality: EvidenceModality
    epistemic_status: EpistemicStatus
    excerpt_type: ExcerptType = Field(
        default="none",
        description="verbatim_quotation, reconstructed_summary, or none (silent/visual-only).",
    )
    speaker_label: str | None = Field(
        default=None,
        description="Optional speaker role/label (e.g. 'demonstrator', 'participant_1').",
    )
    source_excerpt: str | None = Field(
        default=None,
        description="Source-language quotation/summary if audible; null if silent or indistinct.",
    )
    visual_observation: str = Field(
        description="Concrete visible action, tool state, or on-screen text (no raw clock strings)."
    )
    english_gloss: str | None = Field(
        default=None, description="Concise English gloss of source_excerpt, if present."
    )


class ExtractedClaim(_WireModel):
    claim_id: str
    claim_type: ClaimType
    statement_source: str
    statement_english: str
    epistemic_status: EpistemicStatus
    evidence_ids: list[str] = Field(default_factory=list)
    uncertainty_note: str | None = None


class ExtractedSafetyNote(_WireModel):
    safety_id: str
    description_source: str
    description_english: str
    severity: SafetySeverity = "caution"
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"


class ExtractedRecoveryTransition(_WireModel):
    transition_id: str
    trigger_source: str
    trigger_english: str
    target_action_id: str
    transition_type: TransitionType = "retry_current"
    max_recommended_retries: int | None = None
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"


class ExtractedCondition(_WireModel):
    condition_id: str
    description: str
    observable_cues: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "observed_action"


class ExtractedDependency(_WireModel):
    depends_on_action_id: str
    dependency_type: DependencyType = "sequential"
    rationale: str | None = None


class ExtractedDecisionBranch(_WireModel):
    branch_id: str
    label: str
    condition_summary: str
    target_action_id: str | None = None
    technique_name: str | None = None
    evidence_ids: list[str] = Field(default_factory=list)


class ExtractedDecisionPoint(_WireModel):
    decision_id: str
    prompt: str
    branches: list[ExtractedDecisionBranch] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"


class ExtractedErrorRecovery(_WireModel):
    error_id: str
    description: str
    recovery_path: str
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"


class ExtractedStage(_WireModel):
    stage_id: str
    order: int
    title: ExtractedLocalizedText
    summary: str
    action_ids: list[str] = Field(default_factory=list)


class ExtractedAction(_WireModel):
    action_id: str = Field(description="Short lowercase slug shared across languages.")
    stage_id: str
    order: int = Field(ge=1)
    title: ExtractedLocalizedText
    instruction: ExtractedLocalizedText
    claims: list[ExtractedClaim] = Field(default_factory=list)
    starting_conditions: list[ExtractedCondition] = Field(default_factory=list)
    completion_conditions: list[ExtractedCondition] = Field(default_factory=list)
    dependencies: list[ExtractedDependency] = Field(default_factory=list)
    recovery_transitions: list[ExtractedRecoveryTransition] = Field(default_factory=list)
    decision_points: list[ExtractedDecisionPoint] = Field(default_factory=list)
    common_errors: list[ExtractedErrorRecovery] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    uncertainty_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus


class ExtractedTerm(_WireModel):
    term_id: str
    source_term: str
    literal_translation: str
    technical_equivalent: str
    visual_context: str | None = None
    evidence_ids: list[str] = Field(default_factory=list)
    uncertainty_note: str | None = None


class ExtractedUncertainty(_WireModel):
    uncertainty_id: str
    category: UncertaintyCategory
    question: str
    why_unresolved: str
    related_node_ids: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)


class ExtractedTaskOverview(_WireModel):
    title: ExtractedLocalizedText
    description: ExtractedLocalizedText
    objectives: list[str]
    prerequisites: list[str] = Field(default_factory=list)
    required_materials: list[str] = Field(default_factory=list)
    material_claims: list[ExtractedClaim] = Field(default_factory=list)
    safety_considerations: list[ExtractedSafetyNote] = Field(default_factory=list)
    domain_tags: list[str] = Field(default_factory=list)


class ExtractedDraftPackage(_WireModel):
    """Domain-independent Gemini structured extraction payload compiled to v1.1.0."""

    source_language: str = Field(
        default="und",
        description="Detected BCP-47 tag (e.g. 'pt-BR', 'en'), or 'und' if silent/unknown.",
    )
    target_language: str = "en"
    task: ExtractedTaskOverview
    stages: list[ExtractedStage] = Field(min_length=1)
    actions: list[ExtractedAction] = Field(min_length=1)
    terminology: list[ExtractedTerm] = Field(default_factory=list)
    evidence: list[ExtractedEvidence] = Field(default_factory=list)
    uncertainties: list[ExtractedUncertainty] = Field(default_factory=list)


class CompilationAudit(_WireModel):
    """Honest record of deterministic checks, quarantines, and sanitizations."""

    clip_offset_ms: int = 0
    clip_duration_ms: int = 0
    derivative_clip_id: str | None = None
    id_renames: dict[str, str] = Field(default_factory=dict)
    quarantined_evidence: list[QuarantinedEvidenceRecord] = Field(default_factory=list)
    dropped_references: list[str] = Field(default_factory=list)
    downgraded_verified_claims: list[str] = Field(default_factory=list)
    broken_dependency_cycles: list[str] = Field(default_factory=list)
    sanitized_prose_timestamps: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


def _slugify(raw: str, prefix: str, index: int, used: set[str], renames: dict[str, str]) -> str:
    cleaned = re.sub(r"[^a-z0-9_-]+", "_", raw.lower()).strip("_-")
    if not cleaned or not cleaned[0].isalnum():
        cleaned = f"{prefix}_{index:02d}"
    cleaned = cleaned[:60]
    if len(cleaned) < 2:
        cleaned = f"{prefix}_{index:02d}"
    candidate = cleaned
    suffix = 2
    while candidate in used:
        trimmed = cleaned[: 60 - len(str(suffix)) - 1]
        candidate = f"{trimmed}_{suffix}"
        suffix += 1
    used.add(candidate)
    if candidate != raw:
        renames[raw] = candidate
    return candidate


def _sanitize_prose(
    text: str,
    evidence_ids: list[str],
    owner: str,
    audit: CompilationAudit,
) -> str:
    cleaned, tokens = detect_and_replace_prose_timestamps(text, evidence_ids)
    if tokens:
        audit.sanitized_prose_timestamps.append(f"{owner}:{tokens}")
    return cleaned


def _compile_text(
    wire: ExtractedLocalizedText,
    *,
    source_language: str,
    target_language: str,
    tx_prov: TranslationProvenance,
    owner: str,
    evidence_ids: list[str],
    audit: CompilationAudit,
) -> LocalizedText:
    src = _sanitize_prose(wire.source_text.strip() or "(unspecified)", evidence_ids, owner, audit)
    lit = _sanitize_prose(
        wire.english_literal.strip() or "(no literal translation returned)",
        evidence_ids,
        owner,
        audit,
    )
    tech = _sanitize_prose(wire.english_technical.strip() or lit, evidence_ids, owner, audit)
    vis = (
        _sanitize_prose(wire.visual_context_notes, evidence_ids, owner, audit)
        if wire.visual_context_notes
        else None
    )
    entry = TranslationEntry(
        language=target_language,
        literal_translation=lit,
        technical_meaning=tech,
        visual_context_notes=vis,
        ambiguities=wire.ambiguities,
        provenance=tx_prov,
    )
    return LocalizedText(
        source_language=source_language,
        source_text=src,
        translations={target_language: entry},
    )


def _filter_refs(
    refs: list[str],
    mapping: dict[str, str],
    valid: set[str],
    owner: str,
    label: str,
    audit: CompilationAudit,
) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for ref in refs:
        mapped = mapping.get(ref, ref)
        if mapped in valid and mapped not in seen:
            out.append(mapped)
            seen.add(mapped)
        elif mapped not in valid:
            audit.dropped_references.append(f"{owner}->{label}:{ref}")
    return out


def _safe_epistemic(ep: EpistemicStatus, owner: str, audit: CompilationAudit) -> EpistemicStatus:
    if ep == "independently_verified_fact":
        audit.downgraded_verified_claims.append(
            f"{owner} downgraded independently_verified_fact -> model_inference"
        )
        return "model_inference"
    return ep


def compile_draft_to_knowledge_package(
    draft: ExtractedDraftPackage,
    manifest: MediaManifest,
    run_provenance: InferenceRunProvenance,
    *,
    package_id: str,
    clip_offset_ms: int = 0,
    clip_duration_ms: int | None = None,
    derivative_clip_id: str | None = None,
    window_id: str | None = None,
    source_language_override: str | None = None,
    target_language_override: str | None = None,
) -> tuple[KnowledgePackage, CompilationAudit]:
    """Deterministically compile ExtractedDraftPackage into schema-valid v1.1.0 package.

    Invalid, malformed, reversed, or out-of-window evidence timestamps are QUARANTINED
    (never silently clamped).
    """
    if not manifest.sha256_local or not manifest.duration_seconds:
        raise ValueError("Manifest must have sha256_local and duration_seconds for compilation.")
    source_duration_ms = int(round(manifest.duration_seconds * 1000))
    effective_clip_dur_ms = (
        clip_duration_ms if clip_duration_ms is not None else source_duration_ms - clip_offset_ms
    )

    audit = CompilationAudit(
        clip_offset_ms=clip_offset_ms,
        clip_duration_ms=effective_clip_dur_ms,
        derivative_clip_id=derivative_clip_id,
    )
    now_iso = datetime.now(timezone.utc).isoformat()
    src_lang = (
        source_language_override
        if source_language_override and source_language_override != "auto"
        else (draft.source_language or "und")
    )
    tgt_lang = target_language_override or draft.target_language or "en"
    avail_langs = [src_lang] if tgt_lang == src_lang else [src_lang, tgt_lang]

    tx_prov = TranslationProvenance(
        generator_type="model",
        model_id=run_provenance.model_id,
        prompt_version=run_provenance.prompt_version,
        created_at=now_iso,
        review_status="unreviewed",
        reviewer_note="Automated model output; requires bilingual and domain-expert review.",
    )

    media_id_clean = re.sub(r"[^a-z0-9_-]+", "_", manifest.asset_id.lower()).strip("_-")[:60]
    audio_present = bool(
        manifest.inspection_findings.audio_present if manifest.inspection_findings else True
    )
    source_media = SourceMediaRecord(
        media_id=media_id_clean,
        title=manifest.title,
        creator=manifest.creator,
        attribution_text=manifest.attribution_required,
        source_url=manifest.source_page_url,
        download_url=manifest.download_url,
        sha256=manifest.sha256_local,
        sha1_upstream=manifest.sha1_upstream,
        license_id=manifest.license_id,
        license_url=manifest.license_url,
        media_format=manifest.mime_type,
        duration_seconds=manifest.duration_seconds,
        width=manifest.width,
        height=manifest.height,
        audio_present=audio_present,
        audio_languages_observed=[src_lang] if audio_present else [],
        provenance_notes=(
            f"Compiled from model run {run_provenance.run_id} "
            f"(clip_offset_ms={clip_offset_ms}, clip_duration_ms={effective_clip_dur_ms}, "
            f"derivative_clip_id={derivative_clip_id})."
        ),
        third_party_rights_notes=manifest.third_party_rights_notes,
    )

    # Parse timestamps strictly; QUARANTINE invalid items rather than silently clamping!
    used_ev: set[str] = set()
    ev_map: dict[str, str] = {}
    evidence_records: list[EvidenceReference] = []
    quarantined: list[QuarantinedEvidenceRecord] = []

    for idx, ev in enumerate(draft.evidence, 1):
        try:
            start_ms, end_ms = parse_and_validate_range(
                ev.start_time,
                ev.end_time,
                clip_offset_ms=clip_offset_ms,
                clip_duration_ms=effective_clip_dur_ms,
                source_duration_ms=source_duration_ms,
                tolerance_ms=500,
            )
        except (TimestampParseError, TimestampValidationError) as exc:
            q_rec = QuarantinedEvidenceRecord(
                raw_evidence_id=ev.evidence_id,
                start_raw=ev.start_time,
                end_raw=ev.end_time,
                reason=str(exc),
                window_id=window_id or derivative_clip_id,
                visual_observation=ev.visual_observation,
                source_excerpt=ev.source_excerpt,
            )
            quarantined.append(q_rec)
            audit.quarantined_evidence.append(q_rec)
            continue

        new_id = _slugify(ev.evidence_id, "ev", idx, used_ev, audit.id_renames)
        ev_map[ev.evidence_id] = new_id
        ep = _safe_epistemic(ev.epistemic_status, f"evidence:{new_id}", audit)
        vis_clean = _sanitize_prose(
            ev.visual_observation or "(no visual observation provided)",
            [new_id],
            f"evidence:{new_id}",
            audit,
        )
        gloss_clean = (
            _sanitize_prose(ev.english_gloss, [new_id], f"evidence:{new_id}", audit)
            if ev.english_gloss
            else None
        )
        evidence_records.append(
            EvidenceReference(
                evidence_id=new_id,
                media_id=media_id_clean,
                start_ms=start_ms,
                end_ms=end_ms,
                modality=ev.modality,
                epistemic_status=ep,
                source_excerpt=ev.source_excerpt,
                excerpt_type=ev.excerpt_type,
                speaker_label=ev.speaker_label,
                visual_observation=vis_clean,
                english_gloss=gloss_clean,
                derivative_clip_id=derivative_clip_id,
                verification_source=None,
            )
        )
    valid_ev = set(ev_map.values())

    used_stages: set[str] = set()
    stage_map: dict[str, str] = {}
    for idx, st in enumerate(draft.stages, 1):
        stage_map[st.stage_id] = _slugify(st.stage_id, "stage", idx, used_stages, audit.id_renames)
    default_stage_id = next(iter(stage_map.values()))

    used_actions: set[str] = set()
    action_map: dict[str, str] = {}
    for idx, act in enumerate(draft.actions, 1):
        action_map[act.action_id] = _slugify(
            act.action_id, "action", idx, used_actions, audit.id_renames
        )

    used_terms: set[str] = set()
    term_map: dict[str, str] = {}
    for idx, term in enumerate(draft.terminology, 1):
        term_map[term.term_id] = _slugify(term.term_id, "term", idx, used_terms, audit.id_renames)

    used_unc: set[str] = set()
    unc_map: dict[str, str] = {}
    for idx, unc in enumerate(draft.uncertainties, 1):
        unc_map[unc.uncertainty_id] = _slugify(
            unc.uncertainty_id, "unc", idx, used_unc, audit.id_renames
        )
    valid_unc = set(unc_map.values())

    used_claims: set[str] = set()
    used_safety: set[str] = set()
    used_trans: set[str] = set()
    used_sub_ids: set[str] = set()

    def _c_text(w: ExtractedLocalizedText, owner: str, ev_ids: list[str]) -> LocalizedText:
        return _compile_text(
            w,
            source_language=src_lang,
            target_language=tgt_lang,
            tx_prov=tx_prov,
            owner=owner,
            evidence_ids=ev_ids,
            audit=audit,
        )

    def _c_simple_text(
        src_raw: str, en_raw: str, owner: str, ev_ids: list[str]
    ) -> LocalizedText:
        src = _sanitize_prose(src_raw.strip() or "(unspecified)", ev_ids, owner, audit)
        eng = _sanitize_prose(en_raw.strip() or src, ev_ids, owner, audit)
        return LocalizedText(
            source_language=src_lang,
            source_text=src,
            translations={
                tgt_lang: TranslationEntry(
                    language=tgt_lang,
                    literal_translation=eng,
                    technical_meaning=eng,
                    visual_context_notes=None,
                    ambiguities=[],
                    provenance=tx_prov,
                )
            },
        )

    def _compile_claims(items: list[ExtractedClaim], prefix: str) -> list[AtomicClaim]:
        compiled: list[AtomicClaim] = []
        for idx, clm in enumerate(items, 1):
            cid = _slugify(clm.claim_id, prefix, idx, used_claims, audit.id_renames)
            c_evs = _filter_refs(clm.evidence_ids, ev_map, valid_ev, cid, "ev", audit)
            compiled.append(
                AtomicClaim(
                    claim_id=cid,
                    claim_type=clm.claim_type,
                    statement=_c_simple_text(
                        clm.statement_source, clm.statement_english, cid, c_evs
                    ),
                    epistemic_status=_safe_epistemic(clm.epistemic_status, f"claim:{cid}", audit),
                    evidence_ids=c_evs,
                    verification_source=None,
                    uncertainty_note=clm.uncertainty_note,
                )
            )
        return compiled

    # Compile actions and enforce stage consistency.
    stage_to_actions: dict[str, list[str]] = {sid: [] for sid in stage_map.values()}
    compiled_actions: list[ProceduralAction] = []
    adjacency: dict[str, list[str]] = {}

    for act in draft.actions:
        aid = action_map[act.action_id]
        sid = stage_map.get(act.stage_id)
        if sid is None:
            sid = default_stage_id
            audit.warnings.append(
                f"action:{aid} referenced unknown stage '{act.stage_id}'; mapped to '{sid}'."
            )
        stage_to_actions[sid].append(aid)

        act_evs = _filter_refs(act.evidence_ids, ev_map, valid_ev, aid, "ev", audit)
        act_uncs = _filter_refs(act.uncertainty_ids, unc_map, valid_unc, aid, "unc", audit)
        ep_act = _safe_epistemic(act.epistemic_status, f"action:{aid}", audit)
        act_claims = _compile_claims(act.claims, "clm")

        conditions_start = [
            Condition(
                condition_id=_slugify(c.condition_id, "cond", i, used_sub_ids, audit.id_renames),
                description=_c_simple_text(c.description, c.description, aid, act_evs),
                observable_cues=c.observable_cues,
                evidence_ids=_filter_refs(c.evidence_ids, ev_map, valid_ev, aid, "ev", audit),
                epistemic_status=_safe_epistemic(c.epistemic_status, f"cond:{aid}", audit),
            )
            for i, c in enumerate(act.starting_conditions, 1)
        ]
        conditions_done = [
            Condition(
                condition_id=_slugify(c.condition_id, "done", i, used_sub_ids, audit.id_renames),
                description=_c_simple_text(c.description, c.description, aid, act_evs),
                observable_cues=c.observable_cues,
                evidence_ids=_filter_refs(c.evidence_ids, ev_map, valid_ev, aid, "ev", audit),
                epistemic_status=_safe_epistemic(c.epistemic_status, f"done:{aid}", audit),
            )
            for i, c in enumerate(act.completion_conditions, 1)
        ]

        decision_points: list[DecisionPoint] = []
        for i, dp in enumerate(act.decision_points, 1):
            if not dp.branches:
                continue
            dp_id = _slugify(dp.decision_id, "dp", i, used_sub_ids, audit.id_renames)
            dp_evs = _filter_refs(dp.evidence_ids, ev_map, valid_ev, dp_id, "ev", audit)
            branches: list[DecisionBranch] = []
            for j, br in enumerate(dp.branches, 1):
                target = action_map.get(br.target_action_id) if br.target_action_id else None
                if br.target_action_id and target is None:
                    audit.dropped_references.append(
                        f"{dp_id}->target_action_id:{br.target_action_id}"
                    )
                br_evs = _filter_refs(br.evidence_ids, ev_map, valid_ev, dp_id, "ev", audit)
                branches.append(
                    DecisionBranch(
                        branch_id=_slugify(br.branch_id, "br", j, used_sub_ids, audit.id_renames),
                        label=_c_simple_text(br.label, br.label, dp_id, br_evs or dp_evs),
                        condition_summary=_c_simple_text(
                            br.condition_summary, br.condition_summary, dp_id, br_evs or dp_evs
                        ),
                        target_action_id=target,
                        technique_name=br.technique_name,
                        evidence_ids=br_evs,
                    )
                )
            decision_points.append(
                DecisionPoint(
                    decision_id=dp_id,
                    prompt=_c_simple_text(dp.prompt, dp.prompt, dp_id, dp_evs),
                    branches=branches,
                    evidence_ids=dp_evs,
                    epistemic_status=_safe_epistemic(dp.epistemic_status, f"dp:{dp_id}", audit),
                )
            )

        errors = [
            ErrorRecovery(
                error_id=_slugify(e.error_id, "err", i, used_sub_ids, audit.id_renames),
                description=_c_simple_text(e.description, e.description, aid, act_evs),
                recovery_path=_c_simple_text(e.recovery_path, e.recovery_path, aid, act_evs),
                evidence_ids=_filter_refs(e.evidence_ids, ev_map, valid_ev, aid, "ev", audit),
                epistemic_status=_safe_epistemic(e.epistemic_status, f"err:{aid}", audit),
            )
            for i, e in enumerate(act.common_errors, 1)
        ]

        rec_transitions: list[RecoveryTransition] = []
        for i, tr in enumerate(act.recovery_transitions, 1):
            target = action_map.get(tr.target_action_id)
            if not target:
                audit.dropped_references.append(
                    f"{aid}->recovery_target:{tr.target_action_id}"
                )
                continue
            tr_id = _slugify(tr.transition_id, "rec", i, used_trans, audit.id_renames)
            tr_evs = _filter_refs(tr.evidence_ids, ev_map, valid_ev, tr_id, "ev", audit)
            rec_transitions.append(
                RecoveryTransition(
                    transition_id=tr_id,
                    trigger_condition=_c_simple_text(
                        tr.trigger_source, tr.trigger_english, tr_id, tr_evs or act_evs
                    ),
                    target_action_id=target,
                    transition_type=tr.transition_type,
                    max_recommended_retries=tr.max_recommended_retries,
                    evidence_ids=tr_evs,
                    epistemic_status=_safe_epistemic(tr.epistemic_status, f"rec:{tr_id}", audit),
                )
            )

        deps: list[ActionDependency] = []
        dep_targets: list[str] = []
        for dep in act.dependencies:
            target = action_map.get(dep.depends_on_action_id)
            if not target or target == aid:
                audit.dropped_references.append(f"{aid}->depends_on:{dep.depends_on_action_id}")
                continue
            if _creates_cycle(adjacency, aid, target):
                audit.broken_dependency_cycles.append(f"{aid}->{target}")
                continue
            deps.append(
                ActionDependency(
                    depends_on_action_id=target,
                    dependency_type=dep.dependency_type,
                    rationale=dep.rationale,
                )
            )
            dep_targets.append(target)
        adjacency[aid] = dep_targets

        compiled_actions.append(
            ProceduralAction(
                action_id=aid,
                stage_id=sid,
                order=act.order,
                title=_c_text(act.title, aid, act_evs),
                instruction=_c_text(act.instruction, aid, act_evs),
                claims=act_claims,
                starting_conditions=conditions_start,
                completion_conditions=conditions_done,
                dependencies=deps,
                recovery_transitions=rec_transitions,
                decision_points=decision_points,
                common_errors=errors,
                evidence_ids=act_evs,
                uncertainty_ids=act_uncs,
                epistemic_status=ep_act,
                verification_source=None,
            )
        )

    compiled_stages: list[ProceduralStage] = []
    for st in draft.stages:
        sid = stage_map[st.stage_id]
        owned = stage_to_actions.get(sid, [])
        if not owned:
            audit.warnings.append(f"stage:{sid} had no actions attached and was omitted.")
            continue
        compiled_stages.append(
            ProceduralStage(
                stage_id=sid,
                order=st.order,
                title=_c_text(st.title, sid, []),
                summary=_c_simple_text(st.summary, st.summary, sid, []),
                action_ids=owned,
            )
        )

    compiled_terms = [
        DomainTerm(
            term_id=term_map[t.term_id],
            source_language=src_lang,
            source_term=t.source_term,
            literal_translation=t.literal_translation,
            technical_equivalent=t.technical_equivalent,
            visual_context=(
                _sanitize_prose(
                    t.visual_context,
                    _filter_refs(
                        t.evidence_ids, ev_map, valid_ev, term_map[t.term_id], "ev", audit
                    ),
                    term_map[t.term_id],
                    audit,
                )
                if t.visual_context
                else None
            ),
            evidence_ids=_filter_refs(
                t.evidence_ids, ev_map, valid_ev, term_map[t.term_id], "ev", audit
            ),
            uncertainty_note=t.uncertainty_note,
            review_status="unreviewed",
        )
        for t in draft.terminology
    ]

    valid_nodes = (
        {s.stage_id for s in compiled_stages}
        | set(action_map.values())
        | valid_ev
        | set(term_map.values())
    )
    node_map = {**stage_map, **action_map, **ev_map, **term_map}
    compiled_unc: list[UncertaintyItem] = []
    for u in draft.uncertainties:
        uid = unc_map[u.uncertainty_id]
        u_evs = _filter_refs(u.evidence_ids, ev_map, valid_ev, uid, "ev", audit)
        why_clean = _sanitize_prose(u.why_unresolved, u_evs, uid, audit)
        q_clean = _sanitize_prose(u.question, u_evs, uid, audit)
        compiled_unc.append(
            UncertaintyItem(
                uncertainty_id=uid,
                category=u.category,
                question=q_clean,
                why_unresolved=why_clean,
                related_node_ids=_filter_refs(
                    u.related_node_ids, node_map, valid_nodes, uid, "node", audit
                ),
                evidence_ids=u_evs,
                resolution_status="unresolved",
                resolution_note=None,
            )
        )

    material_claims = _compile_claims(draft.task.material_claims, "mclm")
    safety_notes = [
        SafetyNote(
            safety_id=_slugify(s.safety_id, "safe", i, used_safety, audit.id_renames),
            description=_c_simple_text(
                s.description_source,
                s.description_english,
                f"safe_{i}",
                _filter_refs(s.evidence_ids, ev_map, valid_ev, f"safe_{i}", "ev", audit),
            ),
            severity=s.severity,
            evidence_ids=_filter_refs(s.evidence_ids, ev_map, valid_ev, f"safe_{i}", "ev", audit),
            epistemic_status=_safe_epistemic(s.epistemic_status, f"safe_{i}", audit),
            verification_source=None,
        )
        for i, s in enumerate(draft.task.safety_considerations, 1)
    ]

    task = TaskOverview(
        title=_c_text(draft.task.title, "task_title", []),
        description=_c_text(draft.task.description, "task_desc", []),
        objectives=[_c_simple_text(o, o, "task_obj", []) for o in draft.task.objectives]
        or [_c_text(draft.task.title, "task_obj", [])],
        prerequisites=[_c_simple_text(p, p, "task_pre", []) for p in draft.task.prerequisites],
        required_materials=[
            _c_simple_text(m, m, "task_mat", []) for m in draft.task.required_materials
        ],
        material_claims=material_claims,
        safety_considerations=safety_notes,
        domain_tags=draft.task.domain_tags,
    )

    mode = "single_clip" if derivative_clip_id else "full_video"
    assembly_meta = AssemblyMetadata(
        mode=mode,
        window_count=1,
        overlap_seconds=0.0,
        quarantined_evidence_count=len(quarantined),
        segment_manifest_refs=[
            {
                "window_id": window_id or derivative_clip_id or "full",
                "media_id": media_id_clean,
                "derivative_clip_id": derivative_clip_id,
                "clip_offset_ms": clip_offset_ms,
                "clip_duration_ms": effective_clip_dur_ms,
            }
        ],
    )

    clean_pkg_id = re.sub(r"[^a-z0-9_-]+", "-", package_id.lower()).strip("-_")[:80]
    pkg = KnowledgePackage(
        package_id=clean_pkg_id,
        schema_version=SCHEMA_VERSION,
        revision=1,
        created_at=now_iso,
        source_media=[source_media],
        source_language=src_lang,
        available_languages=avail_langs,
        task=task,
        stages=compiled_stages,
        actions=compiled_actions,
        terminology=compiled_terms,
        evidence=evidence_records,
        uncertainties=compiled_unc,
        conflicts=[],
        quarantined_evidence=quarantined,
        assembly_metadata=assembly_meta,
        human_review=HumanReviewRecord(
            status="unreviewed",
            reviewers=[],
            notes=(
                "Live Gemini extraction output compiled via Phase 1 strict-timestamp wire DTO. "
                "Requires independent bilingual and domain-expert review."
            ),
        ),
        inference_provenance=[run_provenance],
    )
    return pkg, audit


def _creates_cycle(adjacency: dict[str, list[str]], src: str, target: str) -> bool:
    stack = [target]
    seen: set[str] = set()
    while stack:
        node = stack.pop()
        if node == src:
            return True
        if node in seen:
            continue
        seen.add(node)
        stack.extend(adjacency.get(node, ()))
    return False
