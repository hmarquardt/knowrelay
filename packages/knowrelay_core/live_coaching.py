"""Deterministic coaching engine & structured Live observation contract (Phase 3C).

Gemini observes learner audio/video and proposes observations, questions, and candidate
transitions. This module keeps canonical procedure state, allowed transitions, recovery
paths, evidence validation, and learner confirmation strictly deterministic.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from knowrelay_core.app_contract import AppPackageView, ProcedureOutlineItem

LIVE_OBSERVATION_SCHEMA_VERSION = "1.0.0"

LiveObservationCategory = Literal[
    "consistent_with_expected_state",
    "possible_mismatch",
    "insufficient_visibility",
    "unable_to_determine",
    "learner_question",
    "recovery_suggested",
]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class LiveObservation(_StrictModel):
    """Structured real-time observation returned by the Live coaching model."""

    schema_version: Literal["1.0.0"] = LIVE_OBSERVATION_SCHEMA_VERSION
    session_id: str = Field(min_length=1, max_length=120)
    current_action_id: str = Field(min_length=1, max_length=120)
    observed_at_utc: str = Field(min_length=1, max_length=64)
    category: LiveObservationCategory
    observation_summary: str = Field(min_length=1, max_length=1200)
    expected_conditions_checked: list[str] = Field(default_factory=list, max_length=12)
    likely_mismatches: list[str] = Field(default_factory=list, max_length=12)
    evidence_ids: list[str] = Field(default_factory=list, max_length=16)
    uncertainty_note: str | None = Field(default=None, max_length=800)
    recommended_feedback: str = Field(min_length=1, max_length=1200)
    requested_camera_view: str | None = Field(default=None, max_length=400)
    proposed_next_action_id: str | None = Field(default=None, max_length=120)
    proposed_recovery_action_id: str | None = Field(default=None, max_length=120)
    source: Literal["live_model", "replay_eval", "synthetic_test"] = "live_model"


class ValidatedObservationResult(_StrictModel):
    """Deterministic validation outcome; AI proposals never mutate state automatically."""

    accepted: bool
    observation: LiveObservation
    valid_evidence_ids: list[str] = Field(default_factory=list)
    rejected_evidence_ids: list[str] = Field(default_factory=list)
    valid_proposed_next_action_id: str | None = None
    valid_proposed_recovery_action_id: str | None = None
    rejection_reasons: list[str] = Field(default_factory=list)
    requires_learner_confirmation: bool = True
    advisory_ai_consistent: bool = False


class NeighborActionBrief(_StrictModel):
    action_id: str
    title: str
    order_index: int
    depends_on_action_ids: list[str] = Field(default_factory=list)
    completed: bool = False


class StepCoachingContext(_StrictModel):
    """Bounded, approved procedural context supplied to the Live coach for one step."""

    package_id: str
    package_title: str
    current_action_id: str
    current_action_title: str
    stage_title: str
    instruction: str
    expected_completion_cues: list[str] = Field(default_factory=list)
    prerequisites: list[NeighborActionBrief] = Field(default_factory=list)
    missing_prerequisites: list[str] = Field(default_factory=list)
    next_actions: list[NeighborActionBrief] = Field(default_factory=list)
    recovery_targets: list[NeighborActionBrief] = Field(default_factory=list)
    allowed_evidence_ids: list[str] = Field(default_factory=list)
    evidence_summaries: list[dict[str, str]] = Field(default_factory=list)
    open_uncertainties: list[str] = Field(default_factory=list)
    safety_notes: list[str] = Field(default_factory=list)
    completed_action_ids: list[str] = Field(default_factory=list)


def _en_text(loc_title: str, translations: dict | None) -> str:
    if translations and "en" in translations:
        en = translations["en"]
        if hasattr(en, "technical_meaning") and en.technical_meaning:
            return str(en.technical_meaning)
        if hasattr(en, "literal_translation") and en.literal_translation:
            return str(en.literal_translation)
    return loc_title


def _action_title(act: ProcedureOutlineItem) -> str:
    return _en_text(act.action_title.source_text, act.action_title.translations)


def build_bounded_step_context(
    view: AppPackageView,
    current_action_id: str,
    completed_action_ids: list[str] | set[str],
) -> StepCoachingContext:
    """Build bounded, source-grounded context around the active canonical action."""
    actions = view.procedure_outline
    by_id = {a.action_id: a for a in actions}
    idx_map = {a.action_id: i for i, a in enumerate(actions)}
    if current_action_id not in by_id:
        raise ValueError(f"Unknown action_id '{current_action_id}' in package '{view.package_id}'.")

    completed = set(completed_action_ids)
    cur = by_id[current_action_id]
    cur_idx = idx_map[current_action_id]

    chk_by_action = {c.action_id: c for c in view.initial_coaching_state.checkpoints}
    ev_by_id = {e.evidence_id: e for e in view.evidence_explorer}
    unc_by_id = {u.uncertainty_id: u for u in view.uncertainties}

    prereqs: list[NeighborActionBrief] = []
    missing_prereqs: list[str] = []
    for dep_id in cur.depends_on_action_ids:
        dep = by_id.get(dep_id)
        if dep is None:
            continue
        is_done = dep_id in completed
        if not is_done:
            missing_prereqs.append(dep_id)
        prereqs.append(
            NeighborActionBrief(
                action_id=dep_id,
                title=_action_title(dep),
                order_index=idx_map[dep_id],
                depends_on_action_ids=list(dep.depends_on_action_ids),
                completed=is_done,
            )
        )

    next_actions: list[NeighborActionBrief] = []
    for n_act in actions[cur_idx + 1 : cur_idx + 3]:
        next_actions.append(
            NeighborActionBrief(
                action_id=n_act.action_id,
                title=_action_title(n_act),
                order_index=idx_map[n_act.action_id],
                depends_on_action_ids=list(n_act.depends_on_action_ids),
                completed=n_act.action_id in completed,
            )
        )

    recovery_targets: list[NeighborActionBrief] = []
    for rec_id in cur.recovery_target_action_ids:
        rec = by_id.get(rec_id)
        if rec is None:
            continue
        recovery_targets.append(
            NeighborActionBrief(
                action_id=rec_id,
                title=_action_title(rec),
                order_index=idx_map[rec_id],
                depends_on_action_ids=list(rec.depends_on_action_ids),
                completed=rec_id in completed,
            )
        )

    ev_summaries: list[dict[str, str]] = []
    for ev_id in cur.evidence_ids:
        ev = ev_by_id.get(ev_id)
        if ev is None:
            continue
        ev_summaries.append(
            {
                "evidence_id": ev.evidence_id,
                "timestamp_label": ev.timestamp_label,
                "media_id": ev.media_id,
                "visual_observation": ev.visual_observation[:300],
            }
        )

    open_uncs: list[str] = []
    for uid in cur.uncertainty_ids:
        u = unc_by_id.get(uid)
        if u is not None:
            open_uncs.append(f"{u.question} ({u.why_unresolved})")

    safety = [
        _en_text(s.description.source_text, s.description.translations)
        for s in view.safety_considerations
        if not s.evidence_ids or any(eid in cur.evidence_ids for eid in s.evidence_ids)
    ][:4]

    return StepCoachingContext(
        package_id=view.package_id,
        package_title=_en_text(view.title.source_text, view.title.translations),
        current_action_id=cur.action_id,
        current_action_title=_action_title(cur),
        stage_title=_en_text(cur.stage_title.source_text, cur.stage_title.translations),
        instruction=_en_text(cur.instruction.source_text, cur.instruction.translations),
        expected_completion_cues=list(
            chk_by_action[cur.action_id].completion_cues if cur.action_id in chk_by_action else []
        ),
        prerequisites=prereqs,
        missing_prerequisites=missing_prereqs,
        next_actions=next_actions,
        recovery_targets=recovery_targets,
        allowed_evidence_ids=[eid for eid in cur.evidence_ids if eid in ev_by_id],
        evidence_summaries=ev_summaries,
        open_uncertainties=open_uncs,
        safety_notes=safety,
        completed_action_ids=sorted(completed),
    )


def validate_live_observation(
    observation: LiveObservation,
    view: AppPackageView,
    current_action_id: str,
    completed_action_ids: list[str] | set[str],
) -> ValidatedObservationResult:
    """Validate a model-returned LiveObservation strictly against canonical package IDs.

    Never allows the model to invent actions, cite unknown evidence, or propose advancing
    past unmet prerequisites. Completion always requires explicit learner confirmation.
    """
    action_map = {a.action_id: a for a in view.procedure_outline}
    evidence_ids = {e.evidence_id for e in view.evidence_explorer}
    completed = set(completed_action_ids)
    reasons: list[str] = []

    if observation.current_action_id not in action_map:
        reasons.append(f"Unknown current_action_id '{observation.current_action_id}'.")
    elif observation.current_action_id != current_action_id:
        reasons.append(
            f"Observation action '{observation.current_action_id}' does not match active "
            f"action '{current_action_id}'."
        )

    valid_ev: list[str] = []
    rejected_ev: list[str] = []
    for eid in observation.evidence_ids:
        if eid in evidence_ids:
            valid_ev.append(eid)
        else:
            rejected_ev.append(eid)
    if rejected_ev:
        reasons.append(f"Rejected unknown evidence_ids: {', '.join(rejected_ev)}.")

    valid_next: str | None = None
    if observation.proposed_next_action_id is not None:
        nxt_id = observation.proposed_next_action_id
        nxt = action_map.get(nxt_id)
        if nxt is None:
            reasons.append(f"Rejected fabricated proposed_next_action_id '{nxt_id}'.")
        else:
            # Treat learner-in-progress current step as provisionally satisfiable only when
            # the model checks consistency for the current step; all *other* dependencies must
            # already be confirmed complete by the learner.
            unmet = [
                dep
                for dep in nxt.depends_on_action_ids
                if dep not in completed and dep != current_action_id
            ]
            if unmet:
                reasons.append(
                    f"Blocked prerequisite-skipping transition to '{nxt_id}'; "
                    f"unmet prerequisites: {', '.join(unmet)}."
                )
            elif current_action_id in nxt.depends_on_action_ids and (
                observation.category != "consistent_with_expected_state"
            ):
                reasons.append(
                    f"Blocked transition proposal to '{nxt_id}' while current action "
                    f"'{current_action_id}' is not observed consistent."
                )
            else:
                valid_next = nxt_id

    valid_rec: str | None = None
    if observation.proposed_recovery_action_id is not None:
        rec_id = observation.proposed_recovery_action_id
        if rec_id not in action_map:
            reasons.append(f"Rejected fabricated proposed_recovery_action_id '{rec_id}'.")
        else:
            valid_rec = rec_id

    accepted = observation.current_action_id == current_action_id and (
        observation.current_action_id in action_map
    )
    advisory_consistent = accepted and observation.category == "consistent_with_expected_state"

    return ValidatedObservationResult(
        accepted=accepted,
        observation=observation,
        valid_evidence_ids=valid_ev,
        rejected_evidence_ids=rejected_ev,
        valid_proposed_next_action_id=valid_next,
        valid_proposed_recovery_action_id=valid_rec,
        rejection_reasons=reasons,
        requires_learner_confirmation=True,
        advisory_ai_consistent=advisory_consistent,
    )
