"""Machine-readable media provenance and inspection manifests (v1.0.0)."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, model_validator

MANIFEST_SCHEMA_VERSION = "1.0.0"


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class DerivativeRecord(_StrictModel):
    derivative_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    purpose: str = Field(min_length=1)
    local_relative_path: str = Field(min_length=1)
    ffmpeg_command: str = Field(min_length=1)
    original_start_ms: int = Field(ge=0)
    original_end_ms: int = Field(ge=0)
    duration_seconds: float = Field(gt=0)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")
    committed_to_git: bool = False

    @model_validator(mode="after")
    def validate_times(self) -> DerivativeRecord:
        if self.original_end_ms <= self.original_start_ms:
            raise ValueError(
                f"Derivative '{self.derivative_id}': original_end_ms must exceed original_start_ms."
            )
        return self


class InspectionFindings(_StrictModel):
    inspected_at_utc: str = Field(min_length=1)
    inspection_method: str = Field(min_length=1)
    audio_present: bool
    spoken_language_observed: str = Field(min_length=1)
    audio_clarity_notes: str = Field(min_length=1)
    visual_clarity_notes: str = Field(min_length=1)
    observed_techniques: list[str] = Field(default_factory=list)
    observed_tools_and_materials: list[str] = Field(default_factory=list)
    timeline_segments: list[dict[str, str | int]] = Field(default_factory=list)
    occlusion_and_sampling_risks: list[str] = Field(default_factory=list)
    third_party_rights_observations: str = Field(min_length=1)
    suitable_for_procedural_analysis: bool


class MediaManifest(_StrictModel):
    schema_version: Literal["1.0.0"] = MANIFEST_SCHEMA_VERSION
    asset_id: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,63}$")
    act_assignment: str = Field(min_length=1)
    status: Literal["acquired_and_inspected", "metadata_only_planned"]
    title: str = Field(min_length=1)
    source_page_url: HttpUrl
    download_url: HttpUrl
    creator: str = Field(min_length=1)
    attribution_required: str = Field(min_length=1)
    license_id: str = Field(min_length=1)
    license_url: HttpUrl
    upload_timestamp_utc: str | None = None
    original_date: str | None = None
    declared_description: str | None = None
    mime_type: str = Field(min_length=1)
    size_bytes: int | None = Field(default=None, gt=0)
    duration_seconds: float | None = Field(default=None, gt=0)
    width: int | None = Field(default=None, gt=0)
    height: int | None = Field(default=None, gt=0)
    sha1_upstream: str | None = Field(default=None, pattern=r"^[0-9a-f]{40}$")
    sha1_local_verified: bool = False
    sha256_local: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    local_relative_path: str | None = None
    ffprobe_summary: dict[str, object] | None = None
    inspection_findings: InspectionFindings | None = None
    derivatives: list[DerivativeRecord] = Field(default_factory=list)
    third_party_rights_notes: str = Field(min_length=1)
    git_distribution_policy: str = Field(
        default="Do not commit source or derived media files until distribution review completes."
    )

    @model_validator(mode="after")
    def validate_acquired_fields(self) -> MediaManifest:
        if self.status == "acquired_and_inspected":
            if not self.sha256_local:
                raise ValueError("acquired_and_inspected manifest requires sha256_local.")
            if not self.inspection_findings:
                raise ValueError("acquired_and_inspected manifest requires inspection_findings.")
            if self.duration_seconds is None:
                raise ValueError("acquired_and_inspected manifest requires duration_seconds.")
        return self
