"""Versioned Pydantic v2 schema for KnowRelay procedural knowledge packages (v1.0.0).

Design invariants:
- Stable node IDs (stage_id, action_id, term_id, evidence_id, uncertainty_id) are shared
  across all presentation languages. Translations live alongside source text on each node
  rather than duplicating the procedural graph per language.
- Every claim distinguishes observed actions, spoken instructions, model inferences, and
  independently verified facts.
- Unresolved questions remain explicitly unresolved until human/expert review.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator, model_validator

SCHEMA_VERSION = "1.0.0"

EpistemicStatus = Literal[
    "observed_action",
    "spoken_instruction",
    "model_inference",
    "independently_verified_fact",
]

ReviewStatus = Literal[
    "unreviewed",
    "preliminary_self_review",
    "bilingual_reviewed",
    "domain_expert_verified",
]

EvidenceModality = Literal["visual", "audio", "audiovisual"]

DependencyType = Literal[
    "prerequisite",
    "sequential",
    "conditional",
    "material_state",
]

UncertaintyCategory = Literal[
    "occlusion",
    "audio_clarity",
    "terminology_ambiguity",
    "unspoken_tacit_step",
    "sampling_limitation",
    "missing_prerequisite",
    "other",
]

ResolutionStatus = Literal[
    "unresolved",
    "partially_resolved",
    "resolved_by_human_expert",
]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class TranslationProvenance(_StrictModel):
    generator_type: Literal["model", "human"]
    model_id: str | None = None
    prompt_version: str | None = None
    created_at: str = Field(description="ISO-8601 UTC timestamp.")
    review_status: ReviewStatus = "unreviewed"
    reviewer_note: str | None = None


class TranslationEntry(_StrictModel):
    language: str = Field(min_length=2, description="Target BCP-47 language tag (e.g. 'en').")
    literal_translation: str = Field(min_length=1)
    technical_meaning: str = Field(min_length=1)
    visual_context_notes: str | None = None
    ambiguities: list[str] = Field(default_factory=list)
    provenance: TranslationProvenance


class LocalizedText(_StrictModel):
    """Side-by-side source-language text and target-language translations."""

    source_language: str = Field(
        min_length=2, description="Original BCP-47 language tag (e.g. 'pt-BR')."
    )
    source_text: str = Field(min_length=1)
    translations: dict[str, TranslationEntry] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_translation_keys(self) -> LocalizedText:
        for lang_key, entry in self.translations.items():
            if lang_key != entry.language:
                raise ValueError(
                    f"Translation dict key '{lang_key}' does not match entry.language "
                    f"'{entry.language}'."
                )
        return self


class SourceMediaRecord(_StrictModel):
    media_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    title: str = Field(min_length=1)
    creator: str = Field(min_length=1)
    attribution_text: str = Field(min_length=1)
    source_url: HttpUrl
    download_url: HttpUrl
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    sha1_upstream: str | None = Field(default=None, pattern=r"^[0-9a-f]{40}$")
    license_id: str = Field(min_length=1, description="SPDX or CC identifier, e.g. CC-BY-SA-3.0.")
    license_url: HttpUrl
    media_format: str = Field(min_length=1)
    duration_seconds: float = Field(gt=0)
    width: int | None = Field(default=None, gt=0)
    height: int | None = Field(default=None, gt=0)
    audio_present: bool
    audio_languages_observed: list[str] = Field(default_factory=list)
    provenance_notes: str = Field(min_length=1)
    third_party_rights_notes: str = Field(
        default="No additional third-party rights clearance verified beyond source declaration."
    )


class EvidenceReference(_StrictModel):
    evidence_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    media_id: str
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    modality: EvidenceModality
    epistemic_status: EpistemicStatus
    source_excerpt: str | None = Field(
        default=None,
        description="Verbatim source-language spoken excerpt if clearly audible; never fabricated.",
    )
    visual_observation: str = Field(min_length=1)
    english_gloss: str | None = None
    derivative_clip_id: str | None = None
    verification_source: str | None = None

    @model_validator(mode="after")
    def validate_range_and_verification(self) -> EvidenceReference:
        if self.end_ms < self.start_ms:
            raise ValueError(
                f"Evidence '{self.evidence_id}': end_ms ({self.end_ms}) < start_ms "
                f"({self.start_ms})."
            )
        if (
            self.epistemic_status == "independently_verified_fact"
            and not (self.verification_source and self.verification_source.strip())
        ):
            raise ValueError(
                f"Evidence '{self.evidence_id}' marked independently_verified_fact requires "
                "a non-empty verification_source."
            )
        return self


class Condition(_StrictModel):
    condition_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    description: LocalizedText
    observable_cues: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "observed_action"


class ActionDependency(_StrictModel):
    depends_on_action_id: str
    dependency_type: DependencyType
    rationale: str | None = None


class DecisionBranch(_StrictModel):
    branch_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    label: LocalizedText
    condition_summary: LocalizedText
    target_action_id: str | None = None
    technique_name: str | None = None
    evidence_ids: list[str] = Field(default_factory=list)


class DecisionPoint(_StrictModel):
    decision_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    prompt: LocalizedText
    branches: list[DecisionBranch] = Field(min_length=1)
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"


class ErrorRecovery(_StrictModel):
    error_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    description: LocalizedText
    recovery_path: LocalizedText
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"


class ProceduralStage(_StrictModel):
    stage_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    order: int = Field(ge=1)
    title: LocalizedText
    summary: LocalizedText
    action_ids: list[str] = Field(min_length=1)


class ProceduralAction(_StrictModel):
    action_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    stage_id: str
    order: int = Field(ge=1)
    title: LocalizedText
    instruction: LocalizedText
    starting_conditions: list[Condition] = Field(default_factory=list)
    completion_conditions: list[Condition] = Field(default_factory=list)
    dependencies: list[ActionDependency] = Field(default_factory=list)
    decision_points: list[DecisionPoint] = Field(default_factory=list)
    common_errors: list[ErrorRecovery] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    uncertainty_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus
    verification_source: str | None = None

    @model_validator(mode="after")
    def validate_verification_source(self) -> ProceduralAction:
        if (
            self.epistemic_status == "independently_verified_fact"
            and not (self.verification_source and self.verification_source.strip())
        ):
            raise ValueError(
                f"Action '{self.action_id}' marked independently_verified_fact requires "
                "a non-empty verification_source."
            )
        return self


class DomainTerm(_StrictModel):
    term_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    source_language: str = Field(min_length=2)
    source_term: str = Field(min_length=1)
    literal_translation: str = Field(min_length=1)
    technical_equivalent: str = Field(min_length=1)
    visual_context: str | None = None
    evidence_ids: list[str] = Field(default_factory=list)
    uncertainty_note: str | None = None
    review_status: ReviewStatus = "unreviewed"


class UncertaintyItem(_StrictModel):
    uncertainty_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    category: UncertaintyCategory
    question: str = Field(min_length=1)
    why_unresolved: str = Field(min_length=1)
    related_node_ids: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    resolution_status: ResolutionStatus = "unresolved"
    resolution_note: str | None = None


class TaskOverview(_StrictModel):
    title: LocalizedText
    description: LocalizedText
    objectives: list[LocalizedText] = Field(min_length=1)
    prerequisites: list[LocalizedText] = Field(default_factory=list)
    required_materials: list[LocalizedText] = Field(default_factory=list)
    domain_tags: list[str] = Field(default_factory=list)


class HumanReviewRecord(_StrictModel):
    status: ReviewStatus = "unreviewed"
    reviewers: list[str] = Field(default_factory=list)
    last_reviewed_at: str | None = None
    notes: str | None = None


class InferenceRunProvenance(_StrictModel):
    run_id: str = Field(min_length=1)
    provider: Literal["gemini_direct", "openrouter", "manual_fixture"]
    model_id: str = Field(min_length=1)
    prompt_version: str = Field(min_length=1)
    video_fps: float | None = Field(default=None, gt=0)
    media_resolution: Literal["low", "medium", "high"] | None = None
    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)
    thinking_tokens: int = Field(default=0, ge=0)
    estimated_cost_usd: float = Field(ge=0.0)
    latency_ms: int = Field(ge=0)
    timestamp_utc: str = Field(min_length=1)
    verified_against_ground_truth: bool = False


class KnowledgePackage(_StrictModel):
    """Canonical versioned procedural knowledge package."""

    package_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{2,80}$")
    schema_version: Literal["1.0.0"] = SCHEMA_VERSION
    revision: int = Field(ge=1)
    created_at: str = Field(description="ISO-8601 UTC creation timestamp.")
    source_media: list[SourceMediaRecord] = Field(min_length=1)
    source_language: str = Field(min_length=2)
    available_languages: list[str] = Field(min_length=1)
    task: TaskOverview
    stages: list[ProceduralStage] = Field(min_length=1)
    actions: list[ProceduralAction] = Field(min_length=1)
    terminology: list[DomainTerm] = Field(default_factory=list)
    evidence: list[EvidenceReference] = Field(default_factory=list)
    uncertainties: list[UncertaintyItem] = Field(default_factory=list)
    human_review: HumanReviewRecord = Field(default_factory=HumanReviewRecord)
    inference_provenance: list[InferenceRunProvenance] = Field(default_factory=list)

    @field_validator("available_languages")
    @classmethod
    def ensure_unique_languages(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("available_languages must not contain duplicates.")
        return value

    @model_validator(mode="after")
    def validate_graph_integrity(self) -> KnowledgePackage:
        if self.source_language not in self.available_languages:
            raise ValueError("source_language must be included in available_languages.")

        media_by_id = _ensure_unique({m.media_id: m for m in self.source_media},
                                     [m.media_id for m in self.source_media], "media_id")
        stage_ids = _ensure_unique_ids([s.stage_id for s in self.stages], "stage_id")
        action_ids = _ensure_unique_ids([a.action_id for a in self.actions], "action_id")
        evidence_ids = _ensure_unique_ids([e.evidence_id for e in self.evidence], "evidence_id")
        uncertainty_ids = _ensure_unique_ids(
            [u.uncertainty_id for u in self.uncertainties], "uncertainty_id"
        )
        _ensure_unique_ids([t.term_id for t in self.terminology], "term_id")

        # Validate evidence media links and timestamps (500ms rounding tolerance).
        for ev in self.evidence:
            if ev.media_id not in media_by_id:
                raise ValueError(
                    f"Evidence '{ev.evidence_id}' references unknown media_id '{ev.media_id}'."
                )
            max_ms = int(media_by_id[ev.media_id].duration_seconds * 1000) + 500
            if ev.end_ms > max_ms:
                raise ValueError(
                    f"Evidence '{ev.evidence_id}' end_ms ({ev.end_ms}) exceeds duration of "
                    f"media '{ev.media_id}' ({max_ms} ms including 500ms tolerance)."
                )

        # Validate stage <-> action references.
        action_by_id = {a.action_id: a for a in self.actions}
        for stage in self.stages:
            for aid in stage.action_ids:
                if aid not in action_ids:
                    raise ValueError(
                        f"Stage '{stage.stage_id}' references unknown action_id '{aid}'."
                    )
                if action_by_id[aid].stage_id != stage.stage_id:
                    raise ValueError(
                        f"Action '{aid}' stage_id '{action_by_id[aid].stage_id}' disagrees with "
                        f"stage '{stage.stage_id}'."
                    )

        # Validate action links, evidence, uncertainties, and DAG dependencies.
        adjacency: dict[str, list[str]] = {aid: [] for aid in action_ids}
        for action in self.actions:
            if action.stage_id not in stage_ids:
                raise ValueError(
                    f"Action '{action.action_id}' references unknown stage_id '{action.stage_id}'."
                )
            _check_refs(action.evidence_ids, evidence_ids, "evidence_id", action.action_id)
            _check_refs(action.uncertainty_ids, uncertainty_ids, "uncertainty_id", action.action_id)
            for cond in [*action.starting_conditions, *action.completion_conditions]:
                _check_refs(cond.evidence_ids, evidence_ids, "evidence_id", cond.condition_id)
            for dp in action.decision_points:
                _check_refs(dp.evidence_ids, evidence_ids, "evidence_id", dp.decision_id)
                for br in dp.branches:
                    _check_refs(br.evidence_ids, evidence_ids, "evidence_id", br.branch_id)
                    if br.target_action_id and br.target_action_id not in action_ids:
                        raise ValueError(
                            f"DecisionBranch '{br.branch_id}' references unknown target_action_id "
                            f"'{br.target_action_id}'."
                        )
            for err in action.common_errors:
                _check_refs(err.evidence_ids, evidence_ids, "evidence_id", err.error_id)
            for dep in action.dependencies:
                if dep.depends_on_action_id not in action_ids:
                    raise ValueError(
                        f"Action '{action.action_id}' depends on unknown action_id "
                        f"'{dep.depends_on_action_id}'."
                    )
                if dep.depends_on_action_id == action.action_id:
                    raise ValueError(
                        f"Action '{action.action_id}' cannot depend on itself."
                    )
                adjacency[action.action_id].append(dep.depends_on_action_id)

        _detect_cycle(adjacency)

        for term in self.terminology:
            _check_refs(term.evidence_ids, evidence_ids, "evidence_id", term.term_id)

        known_nodes = stage_ids | action_ids | evidence_ids | {t.term_id for t in self.terminology}
        for unc in self.uncertainties:
            _check_refs(unc.evidence_ids, evidence_ids, "evidence_id", unc.uncertainty_id)
            _check_refs(unc.related_node_ids, known_nodes, "node_id", unc.uncertainty_id)
            if unc.resolution_status == "resolved_by_human_expert":
                if not (unc.resolution_note and unc.resolution_note.strip()):
                    raise ValueError(
                        f"Uncertainty '{unc.uncertainty_id}' marked resolved_by_human_expert "
                        "requires a non-empty resolution_note."
                    )
                if self.human_review.status == "unreviewed":
                    raise ValueError(
                        f"Uncertainty '{unc.uncertainty_id}' cannot be resolved_by_human_expert "
                        "while package human_review.status is 'unreviewed'."
                    )
        return self


def _ensure_unique_ids(ids: list[str], label: str) -> set[str]:
    seen: set[str] = set()
    for item in ids:
        if item in seen:
            raise ValueError(f"Duplicate {label}: '{item}'.")
        seen.add(item)
    return seen


def _ensure_unique(mapping: dict[str, SourceMediaRecord], ids: list[str], label: str):
    _ensure_unique_ids(ids, label)
    return mapping


def _check_refs(refs: list[str], valid: set[str], label: str, owner: str) -> None:
    for ref in refs:
        if ref not in valid:
            raise ValueError(f"'{owner}' references unknown {label} '{ref}'.")


def _detect_cycle(adjacency: dict[str, list[str]]) -> None:
    visiting: set[str] = set()
    visited: set[str] = set()

    def dfs(node: str) -> None:
        if node in visiting:
            raise ValueError(f"Cyclic action dependency detected involving '{node}'.")
        if node in visited:
            return
        visiting.add(node)
        for nxt in adjacency[node]:
            dfs(nxt)
        visiting.remove(node)
        visited.add(node)

    for node in adjacency:
        dfs(node)
