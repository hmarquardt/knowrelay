"""Deterministic assembly of overlapping and multi-video knowledge packages (Phase 1B).

Reconciles ID collisions, deduplicates overlapping evidence and actions, merges shared
terminology, wires cross-window sequential dependencies, flags inter-window gaps, and
preserves conflicting observations without silently discarding disagreements.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime, timezone

from pydantic import BaseModel, ConfigDict, Field

from knowrelay_core.models import (
    ActionDependency,
    AssemblyMetadata,
    AtomicClaim,
    Condition,
    ConflictingObservation,
    DecisionBranch,
    DecisionPoint,
    DomainTerm,
    ErrorRecovery,
    EvidenceReference,
    HumanReviewRecord,
    InferenceRunProvenance,
    KnowledgePackage,
    ProceduralAction,
    ProceduralStage,
    QuarantinedEvidenceRecord,
    RecoveryTransition,
    SafetyNote,
    SourceMediaRecord,
    TaskOverview,
    UncertaintyItem,
)

_TOKEN_RE = re.compile(r"[a-z0-9à-ÿ]+")


@dataclass(frozen=True)
class WindowExtractionInput:
    window_id: str
    package: KnowledgePackage
    clip_offset_ms: int
    clip_duration_ms: int
    media_id: str
    derivative_clip_id: str | None = None
    extra_meta: dict[str, object] = field(default_factory=dict)


class AssemblyAudit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    package_id: str
    window_count: int
    media_count: int
    merged_duplicate_evidence: list[str] = Field(default_factory=list)
    merged_duplicate_actions: list[str] = Field(default_factory=list)
    merged_duplicate_terms: list[str] = Field(default_factory=list)
    conflicts_recorded: list[str] = Field(default_factory=list)
    gaps_detected: list[str] = Field(default_factory=list)
    quarantined_carried_forward: int = 0
    cross_window_dependencies_added: int = 0


def _tokenize(text: str) -> set[str]:
    return {t for t in _TOKEN_RE.findall(text.lower()) if len(t) > 2}


def _jaccard(a: str, b: str) -> float:
    ta = _tokenize(a)
    tb = _tokenize(b)
    if not ta and not tb:
        return 1.0
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / len(ta | tb)


def _temporal_iou(s1: int, e1: int, s2: int, e2: int) -> float:
    inter = max(0, min(e1, e2) - max(s1, s2))
    if inter == 0:
        return 0.0
    union = max(e1, e2) - min(s1, s2)
    return inter / union if union > 0 else 0.0


def _prefixed(prefix: str, raw_id: str) -> str:
    clean = f"{prefix}_{raw_id}"
    return clean[:60]


def _normalize_lang_if_bare_match(
    tag: str,
    canonical_source_language: str | None,
) -> str:
    """Normalize a bare primary subtag (e.g. 'pt') only when canonical matches its primary tag.

    Never collapses distinct regional variants (e.g. 'pt-PT' vs 'pt-BR').
    """
    if not canonical_source_language or "-" in tag or tag == "und":
        return tag
    primary = canonical_source_language.split("-", 1)[0].lower()
    if tag.lower() == primary:
        return canonical_source_language
    return tag


def _retag_localized(obj, target_src: str):
    if obj.source_language == target_src:
        return obj
    return obj.model_copy(update={"source_language": target_src})


def assemble_window_packages(
    windows: list[WindowExtractionInput],
    *,
    package_id: str,
    overlap_seconds: float = 10.0,
    gap_threshold_ms: int = 20000,
    canonical_source_language: str | None = None,
) -> tuple[KnowledgePackage, AssemblyAudit]:
    """Deterministically assemble 1+ window packages (single- or multi-video) into v1.1.0."""
    if not windows:
        raise ValueError("Cannot assemble an empty list of windows.")

    audit = AssemblyAudit(
        package_id=package_id,
        window_count=len(windows),
        media_count=len({w.media_id for w in windows}),
    )

    ordered_windows = sorted(windows, key=lambda w: (w.media_id, w.clip_offset_ms, w.window_id))

    # Deduplicate source_media across windows.
    media_by_id: dict[str, SourceMediaRecord] = {}
    for w in ordered_windows:
        for m in w.package.source_media:
            if m.media_id not in media_by_id:
                media_by_id[m.media_id] = m

    # Preserve raw detected source languages verbatim before any safe bare-subtag normalization.
    detected_src_langs: list[str] = []
    for w in ordered_windows:
        raw_src = w.package.source_language
        if raw_src not in detected_src_langs:
            detected_src_langs.append(raw_src)

    src_lang = canonical_source_language or ordered_windows[0].package.source_language
    available_langs: list[str] = []
    if src_lang not in available_langs:
        available_langs.append(src_lang)

    normalized_windows: list[WindowExtractionInput] = []
    regional_conflicts: list[ConflictingObservation] = []
    for w in ordered_windows:
        raw_src = w.package.source_language
        norm_src = _normalize_lang_if_bare_match(raw_src, canonical_source_language)
        if (
            canonical_source_language
            and norm_src != canonical_source_language
            and raw_src != "und"
            and raw_src.split("-", 1)[0].lower()
            == canonical_source_language.split("-", 1)[0].lower()
        ):
            # Distinct regional variant (e.g. pt-PT vs pt-BR): preserve both & flag conflict!
            if norm_src not in available_langs:
                available_langs.append(norm_src)
            regional_conflicts.append(
                ConflictingObservation(
                    conflict_id=f"conflict_lang_{len(regional_conflicts) + 1:02d}",
                    topic=(
                        f"Distinct regional source language variant detected: "
                        f"'{raw_src}' vs canonical '{canonical_source_language}'"
                    ),
                    window_a_id="canonical_metadata",
                    window_b_id=w.window_id,
                    observation_a=(
                        f"Canonical source language confirmed as '{canonical_source_language}'."
                    ),
                    observation_b=f"Window '{w.window_id}' detected regional variant '{raw_src}'.",
                    related_node_ids=[],
                    evidence_ids=[],
                    resolution_status="unresolved",
                )
            )
        for lang in w.package.available_languages:
            mapped_lang = _normalize_lang_if_bare_match(lang, canonical_source_language)
            if mapped_lang not in available_langs:
                available_langs.append(mapped_lang)

        if norm_src != raw_src:
            # Safely retag source_language on LocalizedText fields inside this window only.
            pkg = w.package
            new_stages = [
                s.model_copy(
                    update={
                        "title": _retag_localized(s.title, norm_src),
                        "summary": _retag_localized(s.summary, norm_src),
                    }
                )
                for s in pkg.stages
            ]
            new_actions = [
                a.model_copy(
                    update={
                        "title": _retag_localized(a.title, norm_src),
                        "instruction": _retag_localized(a.instruction, norm_src),
                        "claims": [
                            c.model_copy(
                                update={"statement": _retag_localized(c.statement, norm_src)}
                            )
                            for c in a.claims
                        ],
                    }
                )
                for a in pkg.actions
            ]
            new_terms = [
                t.model_copy(update={"source_language": norm_src}) for t in pkg.terminology
            ]
            new_task = pkg.task.model_copy(
                update={
                    "title": _retag_localized(pkg.task.title, norm_src),
                    "description": _retag_localized(pkg.task.description, norm_src),
                    "objectives": [_retag_localized(o, norm_src) for o in pkg.task.objectives],
                    "prerequisites": [
                        _retag_localized(p, norm_src) for p in pkg.task.prerequisites
                    ],
                    "required_materials": [
                        _retag_localized(m, norm_src) for m in pkg.task.required_materials
                    ],
                    "material_claims": [
                        c.model_copy(update={"statement": _retag_localized(c.statement, norm_src)})
                        for c in pkg.task.material_claims
                    ],
                    "safety_considerations": [
                        sn.model_copy(
                            update={"description": _retag_localized(sn.description, norm_src)}
                        )
                        for sn in pkg.task.safety_considerations
                    ],
                }
            )
            new_avail = list(dict.fromkeys(
                _normalize_lang_if_bare_match(lg, canonical_source_language)
                for lg in pkg.available_languages
            ))
            pkg = pkg.model_copy(
                update={
                    "source_language": norm_src,
                    "available_languages": new_avail,
                    "stages": new_stages,
                    "actions": new_actions,
                    "terminology": new_terms,
                    "task": new_task,
                }
            )
            w = WindowExtractionInput(
                window_id=w.window_id,
                package=pkg,
                clip_offset_ms=w.clip_offset_ms,
                clip_duration_ms=w.clip_duration_ms,
                media_id=w.media_id,
                derivative_clip_id=w.derivative_clip_id,
                extra_meta=w.extra_meta,
            )
        normalized_windows.append(w)

    ordered_windows = normalized_windows

    # Reconcile evidence across windows (dedup overlaps; preserve conflicts).
    evidence_list: list[EvidenceReference] = []
    ev_owner: dict[str, str] = {}
    ev_remap_by_window: dict[str, dict[str, str]] = {}
    conflicts: list[ConflictingObservation] = list(regional_conflicts)
    conflict_idx = len(regional_conflicts)
    for rc in regional_conflicts:
        audit.conflicts_recorded.append(rc.conflict_id)

    for w_idx, w in enumerate(ordered_windows, 1):
        prefix = f"w{w_idx:02d}"
        local_map: dict[str, str] = {}
        ev_remap_by_window[w.window_id] = local_map

        for ev in w.package.evidence:
            ev_text = f"{ev.source_excerpt or ''} {ev.visual_observation} {ev.english_gloss or ''}"
            merged_into: str | None = None
            for existing in evidence_list:
                if existing.media_id != ev.media_id:
                    continue
                iou = _temporal_iou(existing.start_ms, existing.end_ms, ev.start_ms, ev.end_ms)
                ex_text = (
                    f"{existing.source_excerpt or ''} {existing.visual_observation} "
                    f"{existing.english_gloss or ''}"
                )
                sim = _jaccard(ev_text, ex_text)
                if iou >= 0.60 and sim >= 0.45:
                    merged_into = existing.evidence_id
                    audit.merged_duplicate_evidence.append(
                        f"{w.window_id}:{ev.evidence_id}->{existing.evidence_id}"
                    )
                    break
                if iou >= 0.50 and sim < 0.25 and ev_owner[existing.evidence_id] != w.window_id:
                    # Keep BOTH observations and record explicit conflict.
                    conflict_idx += 1
                    cid = f"conflict_{conflict_idx:02d}"
                    new_ev_id = _prefixed(prefix, ev.evidence_id)
                    conflicts.append(
                        ConflictingObservation(
                            conflict_id=cid,
                            topic=(
                                f"Divergent observations in overlapping interval "
                                f"({ev.media_id} {ev.start_ms}–{ev.end_ms} ms)"
                            ),
                            window_a_id=ev_owner[existing.evidence_id],
                            window_b_id=w.window_id,
                            observation_a=existing.visual_observation,
                            observation_b=ev.visual_observation,
                            related_node_ids=[existing.evidence_id, new_ev_id],
                            evidence_ids=[existing.evidence_id, new_ev_id],
                            resolution_status="unresolved",
                        )
                    )
                    audit.conflicts_recorded.append(cid)
                    break

            if merged_into is not None:
                local_map[ev.evidence_id] = merged_into
                continue

            new_id = _prefixed(prefix, ev.evidence_id)
            while new_id in ev_owner:
                new_id = f"{new_id}_x"[:60]
            local_map[ev.evidence_id] = new_id
            ev_owner[new_id] = w.window_id
            evidence_list.append(ev.model_copy(update={"evidence_id": new_id}))

    valid_ev_ids = {e.evidence_id for e in evidence_list}

    def _remap_evs(raw_ids: list[str], w_id: str) -> list[str]:
        m = ev_remap_by_window[w_id]
        out: list[str] = []
        for r in raw_ids:
            nid = m.get(r)
            if nid and nid in valid_ev_ids and nid not in out:
                out.append(nid)
        return out

    # Assemble stages & actions, merging duplicate actions in overlapping windows.
    stages: list[ProceduralStage] = []
    actions: list[ProceduralAction] = []
    action_by_id: dict[str, ProceduralAction] = {}
    action_remap_by_window: dict[str, dict[str, str]] = {}
    prev_window_last_action: dict[str, str] = {}
    seen_stage_ids: set[str] = set()
    seen_claim_ids: set[str] = set()
    seen_trans_ids: set[str] = set()
    seen_sub_ids: set[str] = set()
    uncertainties: list[UncertaintyItem] = []
    seen_unc_ids: set[str] = set()
    unc_remap_by_window: dict[str, dict[str, str]] = {}

    def _unique_id(candidate: str, bucket: set[str]) -> str:
        cid = candidate[:60]
        n = 2
        while cid in bucket:
            cid = f"{candidate[:56]}_{n}"
            n += 1
        bucket.add(cid)
        return cid

    # Pre-register uncertainties so actions can reference remapped uncertainty_ids.
    for w_idx, w in enumerate(ordered_windows, 1):
        prefix = f"w{w_idx:02d}"
        u_map: dict[str, str] = {}
        unc_remap_by_window[w.window_id] = u_map
        for unc in w.package.uncertainties:
            new_uid = _unique_id(_prefixed(prefix, unc.uncertainty_id), seen_unc_ids)
            u_map[unc.uncertainty_id] = new_uid
            uncertainties.append(
                unc.model_copy(
                    update={
                        "uncertainty_id": new_uid,
                        "evidence_ids": _remap_evs(unc.evidence_ids, w.window_id),
                        "related_node_ids": [],
                    }
                )
            )

    global_stage_order = 0
    global_action_order = 0
    stage_action_lists: dict[str, list[str]] = {}
    ev_by_id = {e.evidence_id: e for e in evidence_list}

    for w_idx, w in enumerate(ordered_windows, 1):
        prefix = f"w{w_idx:02d}"
        act_map: dict[str, str] = {}
        action_remap_by_window[w.window_id] = act_map
        stage_local_map: dict[str, str] = {}
        w_stage_by_id = {s.stage_id: s for s in w.package.stages}

        for st in sorted(w.package.stages, key=lambda s: s.order):
            sid = _unique_id(_prefixed(prefix, st.stage_id), seen_stage_ids)
            stage_local_map[st.stage_id] = sid
            stage_action_lists[sid] = []

        first_new_action_in_window: str | None = None
        last_action_in_window: str | None = None

        w_actions_sorted = sorted(
            w.package.actions,
            key=lambda a: (w_stage_by_id[a.stage_id].order, a.order, a.action_id),
        )
        for act in w_actions_sorted:
            remapped_evs = _remap_evs(act.evidence_ids, w.window_id)
            remapped_uncs = [
                unc_remap_by_window[w.window_id][uid]
                for uid in act.uncertainty_ids
                if uid in unc_remap_by_window[w.window_id]
            ]

            # Check if action duplicates an already-added overlapping action on the same media.
            duplicate_target: ProceduralAction | None = None
            act_ev_set = set(remapped_evs)
            for existing in actions:
                existing_ev_set = set(existing.evidence_ids)
                if act_ev_set and existing_ev_set and (act_ev_set & existing_ev_set):
                    sim = _jaccard(
                        f"{act.title.source_text} {act.instruction.source_text}",
                        f"{existing.title.source_text} {existing.instruction.source_text}",
                    )
                    if sim >= 0.55:
                        duplicate_target = existing
                        break

            if duplicate_target is not None:
                merged_evs = list(dict.fromkeys([*duplicate_target.evidence_ids, *remapped_evs]))
                merged_uncs = list(
                    dict.fromkeys([*duplicate_target.uncertainty_ids, *remapped_uncs])
                )
                extra_claims = [
                    c.model_copy(
                        update={
                            "claim_id": _unique_id(_prefixed(prefix, c.claim_id), seen_claim_ids),
                            "evidence_ids": _remap_evs(c.evidence_ids, w.window_id),
                        }
                    )
                    for c in act.claims
                ]
                updated = duplicate_target.model_copy(
                    update={
                        "evidence_ids": merged_evs,
                        "uncertainty_ids": merged_uncs,
                        "claims": [*duplicate_target.claims, *extra_claims],
                    }
                )
                idx_pos = actions.index(duplicate_target)
                actions[idx_pos] = updated
                action_by_id[updated.action_id] = updated
                act_map[act.action_id] = updated.action_id
                last_action_in_window = updated.action_id
                audit.merged_duplicate_actions.append(
                    f"{w.window_id}:{act.action_id}->{updated.action_id}"
                )
                continue

            new_aid = _unique_id(_prefixed(prefix, act.action_id), set(action_by_id.keys()))
            act_map[act.action_id] = new_aid
            global_action_order += 1
            sid = stage_local_map[act.stage_id]
            stage_action_lists[sid].append(new_aid)

            remapped_claims = [
                c.model_copy(
                    update={
                        "claim_id": _unique_id(_prefixed(prefix, c.claim_id), seen_claim_ids),
                        "evidence_ids": _remap_evs(c.evidence_ids, w.window_id),
                    }
                )
                for c in act.claims
            ]
            remapped_start = [
                Condition(
                    condition_id=_unique_id(_prefixed(prefix, c.condition_id), seen_sub_ids),
                    description=c.description,
                    observable_cues=c.observable_cues,
                    evidence_ids=_remap_evs(c.evidence_ids, w.window_id),
                    epistemic_status=c.epistemic_status,
                )
                for c in act.starting_conditions
            ]
            remapped_done = [
                Condition(
                    condition_id=_unique_id(_prefixed(prefix, c.condition_id), seen_sub_ids),
                    description=c.description,
                    observable_cues=c.observable_cues,
                    evidence_ids=_remap_evs(c.evidence_ids, w.window_id),
                    epistemic_status=c.epistemic_status,
                )
                for c in act.completion_conditions
            ]
            remapped_errors = [
                ErrorRecovery(
                    error_id=_unique_id(_prefixed(prefix, e.error_id), seen_sub_ids),
                    description=e.description,
                    recovery_path=e.recovery_path,
                    evidence_ids=_remap_evs(e.evidence_ids, w.window_id),
                    epistemic_status=e.epistemic_status,
                )
                for e in act.common_errors
            ]

            new_act = ProceduralAction(
                action_id=new_aid,
                stage_id=sid,
                order=global_action_order,
                title=act.title,
                instruction=act.instruction,
                claims=remapped_claims,
                starting_conditions=remapped_start,
                completion_conditions=remapped_done,
                dependencies=[],
                recovery_transitions=[],
                decision_points=[],
                common_errors=remapped_errors,
                evidence_ids=remapped_evs,
                uncertainty_ids=remapped_uncs,
                epistemic_status=act.epistemic_status,
                verification_source=None,
            )
            actions.append(new_act)
            action_by_id[new_aid] = new_act
            if first_new_action_in_window is None:
                first_new_action_in_window = new_aid
            last_action_in_window = new_aid

        # Wire intra-window dependencies, recovery transitions, decision points, and
        # cross-window sequential boundary edge.
        for act in w_actions_sorted:
            mapped_aid = act_map[act.action_id]
            if mapped_aid not in action_by_id:
                continue
            target_obj = action_by_id[mapped_aid]
            # Only wire deps for newly added (non-merged) actions to keep DAG strictly acyclic.
            if mapped_aid.startswith(prefix + "_"):
                new_deps: list[ActionDependency] = []
                for dep in act.dependencies:
                    dep_target = act_map.get(dep.depends_on_action_id)
                    if dep_target and dep_target != mapped_aid and dep_target in action_by_id:
                        new_deps.append(
                            ActionDependency(
                                depends_on_action_id=dep_target,
                                dependency_type=dep.dependency_type,
                                rationale=dep.rationale,
                            )
                        )
                new_recs: list[RecoveryTransition] = []
                for tr in act.recovery_transitions:
                    tr_target = act_map.get(tr.target_action_id)
                    if tr_target and tr_target in action_by_id:
                        new_recs.append(
                            RecoveryTransition(
                                transition_id=_unique_id(
                                    _prefixed(prefix, tr.transition_id), seen_trans_ids
                                ),
                                trigger_condition=tr.trigger_condition,
                                target_action_id=tr_target,
                                transition_type=tr.transition_type,
                                max_recommended_retries=tr.max_recommended_retries,
                                evidence_ids=_remap_evs(tr.evidence_ids, w.window_id),
                                epistemic_status=tr.epistemic_status,
                            )
                        )
                new_dps: list[DecisionPoint] = []
                for dp in act.decision_points:
                    branches = [
                        DecisionBranch(
                            branch_id=_unique_id(_prefixed(prefix, br.branch_id), seen_sub_ids),
                            label=br.label,
                            condition_summary=br.condition_summary,
                            target_action_id=(
                                act_map.get(br.target_action_id) if br.target_action_id else None
                            ),
                            technique_name=br.technique_name,
                            evidence_ids=_remap_evs(br.evidence_ids, w.window_id),
                        )
                        for br in dp.branches
                    ]
                    if branches:
                        new_dps.append(
                            DecisionPoint(
                                decision_id=_unique_id(
                                    _prefixed(prefix, dp.decision_id), seen_sub_ids
                                ),
                                prompt=dp.prompt,
                                branches=branches,
                                evidence_ids=_remap_evs(dp.evidence_ids, w.window_id),
                                epistemic_status=dp.epistemic_status,
                            )
                        )
                idx_pos = actions.index(target_obj)
                actions[idx_pos] = target_obj.model_copy(
                    update={
                        "dependencies": new_deps,
                        "recovery_transitions": new_recs,
                        "decision_points": new_dps,
                    }
                )
                action_by_id[mapped_aid] = actions[idx_pos]

        # Wire cross-window sequential edge on same media_id if none present.
        prev_aid = prev_window_last_action.get(w.media_id)
        if prev_aid and first_new_action_in_window and prev_aid != first_new_action_in_window:
            cur_obj = action_by_id[first_new_action_in_window]
            if not any(d.depends_on_action_id == prev_aid for d in cur_obj.dependencies):
                updated_cur = cur_obj.model_copy(
                    update={
                        "dependencies": [
                            *cur_obj.dependencies,
                            ActionDependency(
                                depends_on_action_id=prev_aid,
                                dependency_type="sequential",
                                rationale="Cross-window boundary link from previous segment.",
                            ),
                        ]
                    }
                )
                actions[actions.index(cur_obj)] = updated_cur
                action_by_id[first_new_action_in_window] = updated_cur
                audit.cross_window_dependencies_added += 1

        if last_action_in_window:
            prev_window_last_action[w.media_id] = last_action_in_window

        for st in sorted(w.package.stages, key=lambda s: s.order):
            sid = stage_local_map[st.stage_id]
            owned = stage_action_lists.get(sid, [])
            if owned:
                global_stage_order += 1
                stages.append(
                    ProceduralStage(
                        stage_id=sid,
                        order=global_stage_order,
                        title=st.title,
                        summary=st.summary,
                        action_ids=owned,
                    )
                )

    # Deduplicate terminology by normalized source_term; record conflicting translations.
    terms_by_key: dict[str, DomainTerm] = {}
    seen_term_ids: set[str] = set()
    for w_idx, w in enumerate(ordered_windows, 1):
        prefix = f"w{w_idx:02d}"
        for term in w.package.terminology:
            key = term.source_term.lower().strip()
            remapped_evs = _remap_evs(term.evidence_ids, w.window_id)
            if key in terms_by_key:
                existing = terms_by_key[key]
                merged_evs = list(dict.fromkeys([*existing.evidence_ids, *remapped_evs]))
                note = existing.uncertainty_note
                if (
                    existing.technical_equivalent.lower().strip()
                    != term.technical_equivalent.lower().strip()
                ):
                    conflict_idx += 1
                    cid = f"conflict_{conflict_idx:02d}"
                    conflicts.append(
                        ConflictingObservation(
                            conflict_id=cid,
                            topic=(
                                f"Conflicting technical translation for term "
                                f"'{term.source_term}'"
                            ),
                            window_a_id="prior_window",
                            window_b_id=w.window_id,
                            observation_a=existing.technical_equivalent,
                            observation_b=term.technical_equivalent,
                            related_node_ids=[existing.term_id],
                            evidence_ids=merged_evs[:4],
                            resolution_status="unresolved",
                        )
                    )
                    audit.conflicts_recorded.append(cid)
                    extra = f"Alternate rendering ({w.window_id}): {term.technical_equivalent}"
                    note = f"{note}; {extra}" if note else extra
                terms_by_key[key] = existing.model_copy(
                    update={"evidence_ids": merged_evs, "uncertainty_note": note}
                )
                audit.merged_duplicate_terms.append(f"{w.window_id}:{term.source_term}")
            else:
                new_tid = _unique_id(_prefixed(prefix, term.term_id), seen_term_ids)
                terms_by_key[key] = term.model_copy(
                    update={"term_id": new_tid, "evidence_ids": remapped_evs}
                )

    # Detect inter-window coverage gaps (> gap_threshold_ms) on each media_id.
    gap_count = 0
    for mid in sorted(media_by_id.keys()):
        m_evs = sorted(
            (e for e in evidence_list if e.media_id == mid),
            key=lambda e: (e.start_ms, e.end_ms),
        )
        for prev_ev, next_ev in zip(m_evs, m_evs[1:], strict=False):
            gap_ms = next_ev.start_ms - prev_ev.end_ms
            if gap_ms > gap_threshold_ms:
                gap_count += 1
                uid = _unique_id(f"unc_gap_{gap_count:02d}", seen_unc_ids)
                msg = (
                    f"No evidence extracted on '{mid}' between {prev_ev.end_ms} ms and "
                    f"{next_ev.start_ms} ms (gap of {gap_ms} ms)."
                )
                uncertainties.append(
                    UncertaintyItem(
                        uncertainty_id=uid,
                        category="missing_intermediate_step",
                        question="What occurs during this uncovered interval?",
                        why_unresolved=msg,
                        related_node_ids=[prev_ev.evidence_id, next_ev.evidence_id],
                        evidence_ids=[prev_ev.evidence_id, next_ev.evidence_id],
                        resolution_status="unresolved",
                    )
                )
                audit.gaps_detected.append(msg)

    # Merge task-level material claims, safety notes, quarantined items, and provenance.
    material_claims: list[AtomicClaim] = []
    safety_notes: list[SafetyNote] = []
    seen_safety_ids: set[str] = set()
    quarantined: list[QuarantinedEvidenceRecord] = []
    provenance: list[InferenceRunProvenance] = []
    objectives = []
    prereqs = []
    materials = []

    for w_idx, w in enumerate(ordered_windows, 1):
        prefix = f"w{w_idx:02d}"
        objectives.extend(w.package.task.objectives)
        prereqs.extend(w.package.task.prerequisites)
        materials.extend(w.package.task.required_materials)
        for mc in w.package.task.material_claims:
            material_claims.append(
                mc.model_copy(
                    update={
                        "claim_id": _unique_id(_prefixed(prefix, mc.claim_id), seen_claim_ids),
                        "evidence_ids": _remap_evs(mc.evidence_ids, w.window_id),
                    }
                )
            )
        for sn in w.package.task.safety_considerations:
            safety_notes.append(
                sn.model_copy(
                    update={
                        "safety_id": _unique_id(_prefixed(prefix, sn.safety_id), seen_safety_ids),
                        "evidence_ids": _remap_evs(sn.evidence_ids, w.window_id),
                    }
                )
            )
        for q in w.package.quarantined_evidence:
            quarantined.append(q.model_copy(update={"window_id": q.window_id or w.window_id}))
        provenance.extend(w.package.inference_provenance)

    audit.quarantined_carried_forward = len(quarantined)

    mode = (
        "multi_video_assembled"
        if len(media_by_id) > 1
        else ("segmented_multi_window" if len(ordered_windows) > 1 else "single_clip")
    )
    assembly_meta = AssemblyMetadata(
        mode=mode,
        window_count=len(ordered_windows),
        overlap_seconds=overlap_seconds,
        quarantined_evidence_count=len(quarantined),
        merged_duplicate_evidence_count=len(audit.merged_duplicate_evidence),
        merged_duplicate_action_count=len(audit.merged_duplicate_actions),
        detected_gap_count=gap_count,
        detected_source_languages=detected_src_langs,
        segment_manifest_refs=[
            {
                "window_id": w.window_id,
                "media_id": w.media_id,
                "derivative_clip_id": w.derivative_clip_id,
                "clip_offset_ms": w.clip_offset_ms,
                "clip_duration_ms": w.clip_duration_ms,
            }
            for w in ordered_windows
        ],
    )

    first_task = ordered_windows[0].package.task
    domain_tags = list(
        dict.fromkeys(tag for w in ordered_windows for tag in w.package.task.domain_tags)
    )
    task = TaskOverview(
        title=first_task.title,
        description=first_task.description,
        objectives=objectives[:8] or first_task.objectives,
        prerequisites=prereqs[:10],
        required_materials=materials[:15],
        material_claims=material_claims,
        safety_considerations=safety_notes,
        domain_tags=domain_tags,
    )

    # Ensure ev_by_id references valid (already validated).
    _ = ev_by_id

    clean_pkg_id = re.sub(r"[^a-z0-9_-]+", "-", package_id.lower()).strip("-_")[:80]
    assembled = KnowledgePackage(
        package_id=clean_pkg_id,
        schema_version="1.1.0",
        revision=1,
        created_at=datetime.now(timezone.utc).isoformat(),
        source_media=list(media_by_id.values()),
        source_language=src_lang,
        available_languages=available_langs,
        task=task,
        stages=stages,
        actions=actions,
        terminology=list(terms_by_key.values()),
        evidence=evidence_list,
        uncertainties=uncertainties,
        conflicts=conflicts,
        quarantined_evidence=quarantined,
        assembly_metadata=assembly_meta,
        human_review=HumanReviewRecord(
            status="unreviewed",
            reviewers=[],
            notes=(
                f"Deterministically assembled from {len(ordered_windows)} window(s) across "
                f"{len(media_by_id)} source media file(s). Requires human/expert review."
            ),
        ),
        inference_provenance=provenance,
    )
    return assembled, audit
