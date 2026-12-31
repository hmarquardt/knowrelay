"""Flat wire DTO for Gemini structured output and deterministic compiler to v1.0.0 schema.

Avoids dict[str, ...] (additionalProperties), HttpUrl, and strict regex patterns inside
Gemini's response_schema so structured decoding remains reliable. All IDs, URLs, hashes,
offsets, referential links, and schema validations are enforced deterministically on compile.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone

from pydantic import BaseModel, ConfigDict, Field

from knowrelay_core.manifest import MediaManifest
from knowrelay_core.models import (
    ActionDependency,
    Condition,
    DecisionBranch,
    DecisionPoint,
    DependencyType,
    DomainTerm,
    EpistemicStatus,
    ErrorRecovery,
    EvidenceModality,
    EvidenceReference,
    HumanReviewRecord,
    InferenceRunProvenance,
    KnowledgePackage,
    LocalizedText,
    ProceduralAction,
    ProceduralStage,
    SourceMediaRecord,
    TaskOverview,
    TranslationEntry,
    TranslationProvenance,
    UncertaintyCategory,
    UncertaintyItem,
)


class _WireModel(BaseModel):
    model_config = ConfigDict(extra="ignore", str_strip_whitespace=True)


class ExtractedLocalizedText(_WireModel):
    source_text: str = Field(
        description="Faithful text in the source language (e.g. Brazilian Portuguese)."
    )
    english_literal: str = Field(
        description="Close literal English rendering preserving source phrasing."
    )
    english_technical: str = Field(
        description="Domain-accurate technical English meaning for a learner."
    )
    visual_context_notes: str | None = Field(
        default=None,
        description="Context inferred from visible actions/materials, if any.",
    )
    ambiguities: list[str] = Field(
        default_factory=list,
        description="Translation, idiom, or audio-clarity ambiguities.",
    )


class ExtractedEvidence(_WireModel):
    evidence_id: str = Field(description="Short lowercase slug, e.g. ev_01_cut.")
    start_ms: int = Field(ge=0, description="Start time in ms relative to attached video.")
    end_ms: int = Field(ge=0, description="End time in ms relative to attached video.")
    modality: EvidenceModality
    epistemic_status: EpistemicStatus
    source_excerpt: str | None = Field(
        default=None,
        description="Verbatim source-language speech excerpt ONLY if clearly audible; else null.",
    )
    visual_observation: str = Field(description="Concrete visible action or on-screen text.")
    english_gloss: str | None = Field(
        default=None, description="Concise English gloss of source_excerpt, if present."
    )


class ExtractedCondition(_WireModel):
    condition_id: str
    description: ExtractedLocalizedText
    observable_cues: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "observed_action"


class ExtractedDependency(_WireModel):
    depends_on_action_id: str
    dependency_type: DependencyType = "sequential"
    rationale: str | None = None


class ExtractedDecisionBranch(_WireModel):
    branch_id: str
    label: ExtractedLocalizedText
    condition_summary: ExtractedLocalizedText
    target_action_id: str | None = None
    technique_name: str | None = None
    evidence_ids: list[str] = Field(default_factory=list)


class ExtractedDecisionPoint(_WireModel):
    decision_id: str
    prompt: ExtractedLocalizedText
    branches: list[ExtractedDecisionBranch] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"


class ExtractedErrorRecovery(_WireModel):
    error_id: str
    description: ExtractedLocalizedText
    recovery_path: ExtractedLocalizedText
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"


class ExtractedStage(_WireModel):
    stage_id: str = Field(description="Short lowercase slug shared across languages.")
    order: int = Field(ge=1)
    title: ExtractedLocalizedText
    summary: ExtractedLocalizedText
    action_ids: list[str] = Field(default_factory=list)


class ExtractedAction(_WireModel):
    action_id: str = Field(description="Short lowercase slug shared across languages.")
    stage_id: str
    order: int = Field(ge=1)
    title: ExtractedLocalizedText
    instruction: ExtractedLocalizedText
    starting_conditions: list[ExtractedCondition] = Field(default_factory=list)
    completion_conditions: list[ExtractedCondition] = Field(default_factory=list)
    dependencies: list[ExtractedDependency] = Field(default_factory=list)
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
    objectives: list[ExtractedLocalizedText] = Field(min_length=1)
    prerequisites: list[ExtractedLocalizedText] = Field(default_factory=list)
    required_materials: list[ExtractedLocalizedText] = Field(default_factory=list)
    domain_tags: list[str] = Field(default_factory=list)


class ExtractedDraftPackage(_WireModel):
    """Gemini-friendly structured extraction payload compiled deterministically to v1.0.0."""

    source_language: str = "pt-BR"
    target_language: str = "en"
    task: ExtractedTaskOverview
    stages: list[ExtractedStage] = Field(min_length=1)
    actions: list[ExtractedAction] = Field(min_length=1)
    terminology: list[ExtractedTerm] = Field(default_factory=list)
    evidence: list[ExtractedEvidence] = Field(default_factory=list)
    uncertainties: list[ExtractedUncertainty] = Field(default_factory=list)


class CompilationAudit(_WireModel):
    """Honest record of deterministic repairs/normalizations performed during compilation."""

    clip_offset_ms: int = 0
    derivative_clip_id: str | None = None
    id_renames: dict[str, str] = Field(default_factory=dict)
    clamped_timestamps: list[str] = Field(default_factory=list)
    dropped_references: list[str] = Field(default_factory=list)
    downgraded_verified_claims: list[str] = Field(default_factory=list)
    broken_dependency_cycles: list[str] = Field(default_factory=list)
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


def _compile_text(
    wire: ExtractedLocalizedText,
    *,
    source_language: str,
    target_language: str,
    tx_prov: TranslationProvenance,
) -> LocalizedText:
    src = wire.source_text.strip() or "(unspecified in source)"
    lit = wire.english_literal.strip() or "(no literal translation returned)"
    tech = wire.english_technical.strip() or lit
    entry = TranslationEntry(
        language=target_language,
        literal_translation=lit,
        technical_meaning=tech,
        visual_context_notes=wire.visual_context_notes,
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


def compile_draft_to_knowledge_package(
    draft: ExtractedDraftPackage,
    manifest: MediaManifest,
    run_provenance: InferenceRunProvenance,
    *,
    package_id: str,
    clip_offset_ms: int = 0,
    derivative_clip_id: str | None = None,
    source_language_override: str | None = None,
    target_language_override: str | None = None,
) -> tuple[KnowledgePackage, CompilationAudit]:
    """Deterministically compile an ExtractedDraftPackage into a schema-valid v1.0.0 package."""
    audit = CompilationAudit(
        clip_offset_ms=clip_offset_ms,
        derivative_clip_id=derivative_clip_id,
    )
    now_iso = datetime.now(timezone.utc).isoformat()
    src_lang = source_language_override or draft.source_language or "pt-BR"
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

    if not manifest.sha256_local or not manifest.duration_seconds:
        raise ValueError("Manifest must have sha256_local and duration_seconds for compilation.")
    media_duration_ms = int(manifest.duration_seconds * 1000)

    media_id_clean = re.sub(r"[^a-z0-9_-]+", "_", manifest.asset_id.lower()).strip("_-")[:60]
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
        audio_present=bool(
            manifest.inspection_findings.audio_present
            if manifest.inspection_findings
            else True
        ),
        audio_languages_observed=[src_lang],
        provenance_notes=(
            f"Compiled from model run {run_provenance.run_id} "
            f"(clip_offset_ms={clip_offset_ms}, derivative_clip_id={derivative_clip_id})."
        ),
        third_party_rights_notes=manifest.third_party_rights_notes,
    )

    # Assign normalized unique IDs and build lookup maps.
    used_ev: set[str] = set()
    ev_map: dict[str, str] = {}
    evidence_records: list[EvidenceReference] = []
    for idx, ev in enumerate(draft.evidence, 1):
        new_id = _slugify(ev.evidence_id, "ev", idx, used_ev, audit.id_renames)
        ev_map[ev.evidence_id] = new_id
        start_ms = max(0, ev.start_ms + clip_offset_ms)
        end_ms = max(start_ms, ev.end_ms + clip_offset_ms)
        if end_ms > media_duration_ms + 500:
            audit.clamped_timestamps.append(
                f"{new_id}: end_ms {end_ms} clamped to {media_duration_ms}"
            )
            end_ms = media_duration_ms
            if start_ms > end_ms:
                start_ms = end_ms
        ep: EpistemicStatus = ev.epistemic_status
        if ep == "independently_verified_fact":
            audit.downgraded_verified_claims.append(
                f"evidence:{new_id} downgraded independently_verified_fact -> model_inference"
            )
            ep = "model_inference"
        evidence_records.append(
            EvidenceReference(
                evidence_id=new_id,
                media_id=media_id_clean,
                start_ms=start_ms,
                end_ms=end_ms,
                modality=ev.modality,
                epistemic_status=ep,
                source_excerpt=ev.source_excerpt,
                visual_observation=ev.visual_observation or "(no visual observation provided)",
                english_gloss=ev.english_gloss,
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
    valid_actions = set(action_map.values())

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

    def _c_text(w: ExtractedLocalizedText) -> LocalizedText:
        return _compile_text(w, source_language=src_lang, target_language=tgt_lang, tx_prov=tx_prov)

    # Compile actions and enforce stage consistency.
    used_sub_ids: set[str] = set()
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

        ep_act: EpistemicStatus = act.epistemic_status
        if ep_act == "independently_verified_fact":
            audit.downgraded_verified_claims.append(
                f"action:{aid} downgraded independently_verified_fact -> model_inference"
            )
            ep_act = "model_inference"

        conditions_start = [
            Condition(
                condition_id=_slugify(c.condition_id, "cond", i, used_sub_ids, audit.id_renames),
                description=_c_text(c.description),
                observable_cues=c.observable_cues,
                evidence_ids=_filter_refs(c.evidence_ids, ev_map, valid_ev, aid, "ev", audit),
                epistemic_status=(
                    "model_inference"
                    if c.epistemic_status == "independently_verified_fact"
                    else c.epistemic_status
                ),
            )
            for i, c in enumerate(act.starting_conditions, 1)
        ]
        conditions_done = [
            Condition(
                condition_id=_slugify(c.condition_id, "done", i, used_sub_ids, audit.id_renames),
                description=_c_text(c.description),
                observable_cues=c.observable_cues,
                evidence_ids=_filter_refs(c.evidence_ids, ev_map, valid_ev, aid, "ev", audit),
                epistemic_status=(
                    "model_inference"
                    if c.epistemic_status == "independently_verified_fact"
                    else c.epistemic_status
                ),
            )
            for i, c in enumerate(act.completion_conditions, 1)
        ]

        decision_points: list[DecisionPoint] = []
        for i, dp in enumerate(act.decision_points, 1):
            if not dp.branches:
                continue
            dp_id = _slugify(dp.decision_id, "dp", i, used_sub_ids, audit.id_renames)
            branches: list[DecisionBranch] = []
            for j, br in enumerate(dp.branches, 1):
                target = action_map.get(br.target_action_id) if br.target_action_id else None
                if br.target_action_id and target is None:
                    audit.dropped_references.append(
                        f"{dp_id}->target_action_id:{br.target_action_id}"
                    )
                branches.append(
                    DecisionBranch(
                        branch_id=_slugify(br.branch_id, "br", j, used_sub_ids, audit.id_renames),
                        label=_c_text(br.label),
                        condition_summary=_c_text(br.condition_summary),
                        target_action_id=target,
                        technique_name=br.technique_name,
                        evidence_ids=_filter_refs(
                            br.evidence_ids, ev_map, valid_ev, dp_id, "ev", audit
                        ),
                    )
                )
            decision_points.append(
                DecisionPoint(
                    decision_id=dp_id,
                    prompt=_c_text(dp.prompt),
                    branches=branches,
                    evidence_ids=_filter_refs(
                        dp.evidence_ids, ev_map, valid_ev, dp_id, "ev", audit
                    ),
                    epistemic_status=(
                        "model_inference"
                        if dp.epistemic_status == "independently_verified_fact"
                        else dp.epistemic_status
                    ),
                )
            )

        errors = [
            ErrorRecovery(
                error_id=_slugify(e.error_id, "err", i, used_sub_ids, audit.id_renames),
                description=_c_text(e.description),
                recovery_path=_c_text(e.recovery_path),
                evidence_ids=_filter_refs(e.evidence_ids, ev_map, valid_ev, aid, "ev", audit),
                epistemic_status=(
                    "model_inference"
                    if e.epistemic_status == "independently_verified_fact"
                    else e.epistemic_status
                ),
            )
            for i, e in enumerate(act.common_errors, 1)
        ]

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
                title=_c_text(act.title),
                instruction=_c_text(act.instruction),
                starting_conditions=conditions_start,
                completion_conditions=conditions_done,
                dependencies=deps,
                decision_points=decision_points,
                common_errors=errors,
                evidence_ids=_filter_refs(act.evidence_ids, ev_map, valid_ev, aid, "ev", audit),
                uncertainty_ids=_filter_refs(
                    act.uncertainty_ids, unc_map, valid_unc, aid, "unc", audit
                ),
                epistemic_status=ep_act,
                verification_source=None,
            )
        )

    # Keep only stages that actually own >= 1 action (schema requires min_length=1).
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
                title=_c_text(st.title),
                summary=_c_text(st.summary),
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
            visual_context=t.visual_context,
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
        | valid_actions
        | valid_ev
        | set(term_map.values())
    )
    node_map = {**stage_map, **action_map, **ev_map, **term_map}
    compiled_unc = [
        UncertaintyItem(
            uncertainty_id=unc_map[u.uncertainty_id],
            category=u.category,
            question=u.question,
            why_unresolved=u.why_unresolved,
            related_node_ids=_filter_refs(
                u.related_node_ids, node_map, valid_nodes, unc_map[u.uncertainty_id], "node", audit
            ),
            evidence_ids=_filter_refs(
                u.evidence_ids, ev_map, valid_ev, unc_map[u.uncertainty_id], "ev", audit
            ),
            resolution_status="unresolved",
            resolution_note=None,
        )
        for u in draft.uncertainties
    ]

    task = TaskOverview(
        title=_c_text(draft.task.title),
        description=_c_text(draft.task.description),
        objectives=[_c_text(o) for o in draft.task.objectives],
        prerequisites=[_c_text(p) for p in draft.task.prerequisites],
        required_materials=[_c_text(m) for m in draft.task.required_materials],
        domain_tags=draft.task.domain_tags,
    )

    clean_pkg_id = re.sub(r"[^a-z0-9_-]+", "-", package_id.lower()).strip("-_")[:80]
    pkg = KnowledgePackage(
        package_id=clean_pkg_id,
        schema_version="1.0.0",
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
        human_review=HumanReviewRecord(
            status="unreviewed",
            reviewers=[],
            notes=(
                "Live Gemini extraction output compiled via deterministic wire DTO compiler. "
                "Requires independent bilingual and domain-expert review."
            ),
        ),
        inference_provenance=[run_provenance],
    )
    return pkg, audit


def _creates_cycle(adjacency: dict[str, list[str]], src: str, target: str) -> bool:
    """Return True if adding edge src -> target introduces a cycle."""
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
