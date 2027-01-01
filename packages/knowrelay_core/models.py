"""Versioned Pydantic v2 schema for KnowRelay procedural knowledge packages (v1.1.0).

Backwards compatible with Phase 0 v1.0.0 packages (`schema_version: Literal["1.0.0", "1.1.0"]`).

Phase 1D additions:
- Claim-level epistemic integrity (`AtomicClaim`) separating observed visual actions,
  audible instructions, model-inferred rationale, and independently verified facts.
- First-class `SafetyNote` records and non-linear `RecoveryTransition` retry/fallback edges
  (keeping forward `dependencies` strictly acyclic).
- `ConflictingObservation` records so overlapping analysis windows never silently discard
  disagreements.
- `QuarantinedEvidenceRecord` and `AssemblyMetadata` so invalid timestamps are quarantined
  (never silently clamped) and multi-window/multi-video provenance is explicit.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator, model_validator

SCHEMA_VERSION = "1.1.0"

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

ExcerptType = Literal["verbatim_quotation", "reconstructed_summary", "none"]

ClaimType = Literal[
    "action_step",
    "tool_or_material",
    "rationale",
    "causal_explanation",
    "terminology",
    "safety",
    "condition",
    "cultural_context",
]

SafetySeverity = Literal["caution", "warning", "critical"]

TransitionType = Literal[
    "retry_current",
    "return_to_earlier_step",
    "branch_alternative",
]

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
    "missing_intermediate_step",
    "cultural_context_unknown",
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
        min_length=2, description="Original BCP-47 language tag (e.g. 'pt-BR' or 'und')."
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


class EvidenceTranslation(_StrictModel):
    """Target-language rendering of one evidence interval's transcript and video notes.

    `literal_translation` is a faithful literal translation of `source_excerpt` that
    preserves ambiguity, incomplete speech, and visual references (e.g. "here",
    "like this"). It must never be replaced by a technical/domain interpretation.
    """

    language: str = Field(min_length=2, description="Target BCP-47 language tag.")
    literal_translation: str | None = Field(
        default=None,
        description="Faithful literal translation of the spoken excerpt; null when silent.",
    )
    procedural_interpretation: str | None = Field(
        default=None,
        description=(
            "Optional context-enhanced procedural interpretation kept separate from the "
            "faithful transcript translation and never presented as spoken words."
        ),
    )
    visual_observation: str | None = Field(
        default=None,
        description="Target-language rendering of the visible action observation.",
    )
    why_video_matters: str | None = Field(
        default=None,
        description="Target-language explanation of why the video moment matters.",
    )
    ambiguities: list[str] = Field(default_factory=list)
    provenance: TranslationProvenance | None = None


class TranscriptTranslation(_StrictModel):
    """Faithful translation of one transcript segment; never includes invented words."""

    language: str = Field(min_length=2, description="Target BCP-47 language tag.")
    text: str | None = Field(
        default=None,
        description="Faithfully translated speech; null when the source segment is unintelligible.",
    )
    provenance: TranslationProvenance


class TranscriptSegment(_StrictModel):
    """One timestamped transcript segment from the dedicated transcription pass."""

    segment_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    media_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    start_ms: int = Field(ge=0)
    end_ms: int = Field(ge=0)
    speaker_label: str | None = None
    intelligibility: Literal["clear", "partial", "unintelligible"] = "clear"
    source_text: str | None = Field(
        default=None,
        description="Verbatim source-language speech; null when marked unintelligible.",
    )
    note: str | None = None
    translations: dict[str, TranscriptTranslation] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_segment(self) -> TranscriptSegment:
        if self.end_ms < self.start_ms:
            raise ValueError(
                f"Transcript segment '{self.segment_id}': end_ms ({self.end_ms}) < start_ms "
                f"({self.start_ms})."
            )
        if self.intelligibility == "unintelligible":
            if self.source_text:
                raise ValueError(
                    f"Transcript segment '{self.segment_id}' is unintelligible and must not "
                    "contain invented words."
                )
        elif not (self.source_text and self.source_text.strip()):
            raise ValueError(
                f"Transcript segment '{self.segment_id}' requires source_text unless marked "
                "unintelligible."
            )
        for lang_key, entry in self.translations.items():
            if lang_key != entry.language:
                raise ValueError(
                    f"Transcript segment '{self.segment_id}' translation key '{lang_key}' does "
                    f"not match entry.language '{entry.language}'."
                )
        return self


class TranscriptInferenceRun(_StrictModel):
    """Metered provenance for the dedicated transcription or transcript translation call."""

    model_id: str = Field(min_length=1)
    prompt_version: str = Field(min_length=1)
    created_at: str = Field(min_length=1)
    input_tokens: int = Field(ge=0)
    output_tokens: int = Field(ge=0)
    thinking_tokens: int = Field(default=0, ge=0)
    estimated_cost_usd: float = Field(ge=0.0)
    latency_ms: int = Field(ge=0)


class TranscriptTranslationRun(_StrictModel):
    language: str = Field(min_length=2)
    inference: TranscriptInferenceRun


class TranscriptArtifact(_StrictModel):
    """Complete timestamped transcript stored separately from procedural extraction."""

    artifact_version: Literal["1.0.0"] = "1.0.0"
    media_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    source_language: str = Field(min_length=2)
    available_languages: list[str] = Field(min_length=1)
    speech_present: bool
    coverage_notes: str | None = None
    segments: list[TranscriptSegment] = Field(default_factory=list)
    transcription: TranscriptInferenceRun
    translation_runs: list[TranscriptTranslationRun] = Field(default_factory=list)

    @field_validator("available_languages")
    @classmethod
    def ensure_unique_transcript_languages(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("Transcript available_languages must not contain duplicates.")
        return value

    @model_validator(mode="after")
    def validate_transcript_artifact(self) -> TranscriptArtifact:
        if self.source_language not in self.available_languages:
            raise ValueError("Transcript source_language must be included in available_languages.")
        seen: set[str] = set()
        for segment in self.segments:
            if segment.segment_id in seen:
                raise ValueError(f"Duplicate transcript segment_id: '{segment.segment_id}'.")
            seen.add(segment.segment_id)
            for lang in segment.translations:
                if lang not in self.available_languages:
                    raise ValueError(
                        f"Transcript segment '{segment.segment_id}' language '{lang}' is not in "
                        "available_languages."
                    )
        seen_runs: set[str] = set()
        for run in self.translation_runs:
            if run.language in seen_runs:
                raise ValueError(f"Duplicate transcript translation run for '{run.language}'.")
            seen_runs.add(run.language)
            if run.language not in self.available_languages:
                raise ValueError(
                    f"Transcript translation run language '{run.language}' is not in "
                    "available_languages."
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
    excerpt_type: ExcerptType = Field(
        default="none",
        description="Distinguishes verbatim spoken quotations from reconstructed summaries.",
    )
    speaker_label: str | None = Field(
        default=None,
        description="Optional speaker role/index for multi-speaker footage (e.g. 'instructor').",
    )
    visual_observation: str = Field(min_length=1)
    english_gloss: str | None = None
    translations: dict[str, EvidenceTranslation] = Field(default_factory=dict)
    derivative_clip_id: str | None = None
    verification_source: str | None = None

    @model_validator(mode="after")
    def validate_translation_keys(self) -> EvidenceReference:
        for lang_key, entry in self.translations.items():
            if lang_key != entry.language:
                raise ValueError(
                    f"Evidence '{self.evidence_id}' translation key '{lang_key}' does not "
                    f"match entry.language '{entry.language}'."
                )
        return self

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


class AtomicClaim(_StrictModel):
    """Single verifiable assertion with its own evidence links and epistemic classification."""

    claim_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    claim_type: ClaimType
    statement: LocalizedText
    epistemic_status: EpistemicStatus
    evidence_ids: list[str] = Field(default_factory=list)
    verification_source: str | None = None
    uncertainty_note: str | None = None

    @model_validator(mode="after")
    def validate_verification_source(self) -> AtomicClaim:
        if (
            self.epistemic_status == "independently_verified_fact"
            and not (self.verification_source and self.verification_source.strip())
        ):
            raise ValueError(
                f"Claim '{self.claim_id}' marked independently_verified_fact requires "
                "a non-empty verification_source."
            )
        return self


class SafetyNote(_StrictModel):
    safety_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    description: LocalizedText
    severity: SafetySeverity = "caution"
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"
    verification_source: str | None = None

    @model_validator(mode="after")
    def validate_verification_source(self) -> SafetyNote:
        if (
            self.epistemic_status == "independently_verified_fact"
            and not (self.verification_source and self.verification_source.strip())
        ):
            raise ValueError(
                f"SafetyNote '{self.safety_id}' marked independently_verified_fact requires "
                "a non-empty verification_source."
            )
        return self


class RecoveryTransition(_StrictModel):
    """Non-linear retry/fallback edge separate from the acyclic forward dependency DAG."""

    transition_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    trigger_condition: LocalizedText
    target_action_id: str
    transition_type: TransitionType = "retry_current"
    max_recommended_retries: int | None = Field(default=None, ge=1)
    evidence_ids: list[str] = Field(default_factory=list)
    epistemic_status: EpistemicStatus = "model_inference"


class ConflictingObservation(_StrictModel):
    """Preserves disagreements across overlapping windows or runs without silent discarding."""

    conflict_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    topic: str = Field(min_length=1)
    window_a_id: str = Field(min_length=1)
    window_b_id: str = Field(min_length=1)
    observation_a: str = Field(min_length=1)
    observation_b: str = Field(min_length=1)
    related_node_ids: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    resolution_status: Literal["unresolved", "resolved_by_human_expert"] = "unresolved"
    resolution_note: str | None = None


class QuarantinedEvidenceRecord(_StrictModel):
    """Raw evidence item excluded from the valid graph due to invalid/out-of-bounds timestamps."""

    raw_evidence_id: str = Field(min_length=1)
    start_raw: str
    end_raw: str
    reason: str = Field(min_length=1)
    window_id: str | None = None
    visual_observation: str | None = None
    source_excerpt: str | None = None


class AssemblyMetadata(_StrictModel):
    mode: Literal[
        "single_clip",
        "full_video",
        "segmented_multi_window",
        "multi_video_assembled",
    ]
    window_count: int = Field(ge=1)
    overlap_seconds: float = Field(ge=0.0)
    quarantined_evidence_count: int = Field(default=0, ge=0)
    merged_duplicate_evidence_count: int = Field(default=0, ge=0)
    merged_duplicate_action_count: int = Field(default=0, ge=0)
    detected_gap_count: int = Field(default=0, ge=0)
    detected_source_languages: list[str] = Field(default_factory=list)
    segment_manifest_refs: list[dict[str, object]] = Field(default_factory=list)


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
    claims: list[AtomicClaim] = Field(default_factory=list)
    starting_conditions: list[Condition] = Field(default_factory=list)
    completion_conditions: list[Condition] = Field(default_factory=list)
    dependencies: list[ActionDependency] = Field(default_factory=list)
    recovery_transitions: list[RecoveryTransition] = Field(default_factory=list)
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
    material_claims: list[AtomicClaim] = Field(default_factory=list)
    safety_considerations: list[SafetyNote] = Field(default_factory=list)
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
    """Canonical versioned procedural knowledge package (v1.1.0, compatible with v1.0.0)."""

    package_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{2,80}$")
    schema_version: Literal["1.0.0", "1.1.0"] = SCHEMA_VERSION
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
    conflicts: list[ConflictingObservation] = Field(default_factory=list)
    quarantined_evidence: list[QuarantinedEvidenceRecord] = Field(default_factory=list)
    assembly_metadata: AssemblyMetadata | None = None
    human_review: HumanReviewRecord = Field(default_factory=HumanReviewRecord)
    inference_provenance: list[InferenceRunProvenance] = Field(default_factory=list)
    transcript: TranscriptArtifact | None = Field(
        default=None,
        description="Optional dedicated full transcript artifact (backwards compatible).",
    )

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

        media_by_id = _ensure_unique(
            {m.media_id: m for m in self.source_media},
            [m.media_id for m in self.source_media],
            "media_id",
        )
        stage_ids = _ensure_unique_ids([s.stage_id for s in self.stages], "stage_id")
        action_ids = _ensure_unique_ids([a.action_id for a in self.actions], "action_id")
        evidence_ids = _ensure_unique_ids([e.evidence_id for e in self.evidence], "evidence_id")
        uncertainty_ids = _ensure_unique_ids(
            [u.uncertainty_id for u in self.uncertainties], "uncertainty_id"
        )
        term_ids = _ensure_unique_ids([t.term_id for t in self.terminology], "term_id")
        if self.transcript is not None:
            if self.transcript.media_id not in media_by_id:
                raise ValueError(
                    f"Transcript references unknown media_id '{self.transcript.media_id}'."
                )
            if self.transcript.source_language not in self.available_languages:
                raise ValueError(
                    "Transcript source_language must be included in package available_languages."
                )
            for seg in self.transcript.segments:
                if seg.media_id not in media_by_id:
                    raise ValueError(
                        f"Transcript segment '{seg.segment_id}' references unknown media_id "
                        f"'{seg.media_id}'."
                    )
                max_ms = int(media_by_id[seg.media_id].duration_seconds * 1000) + 500
                if seg.end_ms > max_ms:
                    raise ValueError(
                        f"Transcript segment '{seg.segment_id}' end_ms ({seg.end_ms}) exceeds "
                        f"duration of media '{seg.media_id}' "
                        f"({max_ms} ms including 500ms tolerance)."
                    )
        _ensure_unique_ids([c.conflict_id for c in self.conflicts], "conflict_id")
        _ensure_unique_ids(
            [s.safety_id for s in self.task.safety_considerations], "safety_id"
        )

        # Validate unique claim IDs across task + actions.
        all_claim_ids: list[str] = [c.claim_id for c in self.task.material_claims]
        for action in self.actions:
            all_claim_ids.extend(c.claim_id for c in action.claims)
        _ensure_unique_ids(all_claim_ids, "claim_id")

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

        # Validate task-level material claims and safety considerations.
        for claim in self.task.material_claims:
            _check_refs(claim.evidence_ids, evidence_ids, "evidence_id", claim.claim_id)
        for safety in self.task.safety_considerations:
            _check_refs(safety.evidence_ids, evidence_ids, "evidence_id", safety.safety_id)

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

        # Validate action links, claims, recovery transitions, and acyclic forward DAG.
        adjacency: dict[str, list[str]] = {aid: [] for aid in action_ids}
        seen_transitions: set[str] = set()
        for action in self.actions:
            if action.stage_id not in stage_ids:
                raise ValueError(
                    f"Action '{action.action_id}' references unknown stage_id '{action.stage_id}'."
                )
            _check_refs(action.evidence_ids, evidence_ids, "evidence_id", action.action_id)
            _check_refs(action.uncertainty_ids, uncertainty_ids, "uncertainty_id", action.action_id)
            for claim in action.claims:
                _check_refs(claim.evidence_ids, evidence_ids, "evidence_id", claim.claim_id)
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
            for tr in action.recovery_transitions:
                if tr.transition_id in seen_transitions:
                    raise ValueError(f"Duplicate transition_id: '{tr.transition_id}'.")
                seen_transitions.add(tr.transition_id)
                if tr.target_action_id not in action_ids:
                    raise ValueError(
                        f"RecoveryTransition '{tr.transition_id}' references unknown "
                        f"target_action_id '{tr.target_action_id}'."
                    )
                _check_refs(tr.evidence_ids, evidence_ids, "evidence_id", tr.transition_id)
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

        known_nodes = stage_ids | action_ids | evidence_ids | term_ids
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
        for conflict in self.conflicts:
            _check_refs(conflict.evidence_ids, evidence_ids, "evidence_id", conflict.conflict_id)
            _check_refs(
                conflict.related_node_ids, known_nodes, "node_id", conflict.conflict_id
            )
            if conflict.resolution_status == "resolved_by_human_expert":
                if not (conflict.resolution_note and conflict.resolution_note.strip()):
                    raise ValueError(
                        f"Conflict '{conflict.conflict_id}' marked resolved_by_human_expert "
                        "requires a non-empty resolution_note."
                    )
                if self.human_review.status == "unreviewed":
                    raise ValueError(
                        f"Conflict '{conflict.conflict_id}' cannot be resolved_by_human_expert "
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
