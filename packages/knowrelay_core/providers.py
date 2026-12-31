"""Provider abstraction layer for KnowRelay multimodal extraction and future live coaching.

Never prints, logs, or serializes credential values.
"""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Protocol

import httpx

from knowrelay_core.budget import (
    MODEL_RATES_USD_PER_1M,
    BudgetGuard,
    CostEstimate,
    compute_actual_cost_usd,
    estimate_video_extraction_cost,
)
from knowrelay_core.models import KnowledgePackage

LIVE_MODEL_CANDIDATES = ("gemini-3.8-live", "gemini-4-live")


@dataclass(frozen=True)
class CredentialReadiness:
    gemini_api_key_available: bool
    openrouter_api_key_available: bool
    notes: tuple[str, ...] = ()


def check_credential_readiness() -> CredentialReadiness:
    """Report credential availability from environment variables ONLY (never values)."""
    gemini_ok = bool(os.environ.get("GEMINI_API_KEY", "").strip())
    openrouter_ok = bool(os.environ.get("OPENROUTER_API_KEY", "").strip())
    notes: list[str] = []
    if not gemini_ok:
        notes.append("GEMINI_API_KEY is unset in process environment.")
    if not openrouter_ok:
        notes.append("OPENROUTER_API_KEY is unset in process environment (optional).")
    return CredentialReadiness(
        gemini_api_key_available=gemini_ok,
        openrouter_api_key_available=openrouter_ok,
        notes=tuple(notes),
    )


@dataclass(frozen=True)
class LiveSessionCapability:
    supported: bool
    candidate_models: tuple[str, ...]
    notes: str


@dataclass(frozen=True)
class ExtractionResult:
    package: KnowledgePackage
    model_id: str
    input_tokens: int
    output_tokens: int
    thinking_tokens: int
    cost_usd: float
    latency_ms: int


class InferenceProvider(Protocol):
    name: str

    def discover_models(self) -> list[str]: ...

    def estimate_cost(
        self,
        *,
        duration_seconds: float,
        model_id: str,
        media_resolution: Literal["low", "high"] = "high",
        fps: float = 1.0,
    ) -> CostEstimate: ...

    def supports_live_sessions(self) -> LiveSessionCapability: ...

    def extract_knowledge_package(
        self,
        *,
        video_path: Path,
        mime_type: str,
        prompt: str,
        model_id: str,
        media_resolution: Literal["low", "high"],
        fps: float,
        duration_seconds: float,
        budget_guard: BudgetGuard,
        run_id: str,
        timeout_seconds: float = 180.0,
        max_retries: int = 2,
    ) -> ExtractionResult: ...


class GeminiDirectProvider:
    """Preferred production inference provider using the official google-genai SDK."""

    name = "gemini_direct"

    def discover_models(self) -> list[str]:
        return sorted(MODEL_RATES_USD_PER_1M.keys())

    def estimate_cost(
        self,
        *,
        duration_seconds: float,
        model_id: str,
        media_resolution: Literal["low", "high"] = "high",
        fps: float = 1.0,
    ) -> CostEstimate:
        return estimate_video_extraction_cost(
            duration_seconds=duration_seconds,
            model_id=model_id,
            media_resolution=media_resolution,
            fps=fps,
        )

    def supports_live_sessions(self) -> LiveSessionCapability:
        return LiveSessionCapability(
            supported=True,
            candidate_models=LIVE_MODEL_CANDIDATES,
            notes="Planned for Phase 3 (Act III interactive coaching via native Gemini Live API).",
        )

    def extract_knowledge_package(
        self,
        *,
        video_path: Path,
        mime_type: str,
        prompt: str,
        model_id: str,
        media_resolution: Literal["low", "high"],
        fps: float,
        duration_seconds: float,
        budget_guard: BudgetGuard,
        run_id: str,
        timeout_seconds: float = 180.0,
        max_retries: int = 2,
    ) -> ExtractionResult:
        estimate = self.estimate_cost(
            duration_seconds=duration_seconds,
            model_id=model_id,
            media_resolution=media_resolution,
            fps=fps,
        )
        budget_guard.check_preflight(estimate.total_estimated_cost_usd)

        api_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if not api_key:
            raise RuntimeError(
                "GEMINI_API_KEY is not available in environment. "
                "Provision credentials via git-ignored .env or ~/.config/secrets/*.env."
            )

        from google import genai
        from google.genai import types

        client = genai.Client(
            api_key=api_key,
            http_options={"timeout": int(timeout_seconds * 1000)},
        )
        uploaded_file: Any = None
        started = time.monotonic()

        try:
            uploaded_file = client.files.upload(
                file=str(video_path),
                config=types.UploadFileConfig(mime_type=mime_type),
            )
            # Poll until the video finishes processing.
            while (
                getattr(uploaded_file, "state", None)
                and uploaded_file.state.name == "PROCESSING"
            ):
                if time.monotonic() - started > timeout_seconds:
                    raise TimeoutError("Timed out waiting for Gemini Files API video processing.")
                time.sleep(2.0)
                uploaded_file = client.files.get(name=uploaded_file.name)

            if getattr(uploaded_file, "state", None) and uploaded_file.state.name == "FAILED":
                raise RuntimeError("Gemini Files API failed to process uploaded video.")

            res_enum = (
                types.MediaResolution.MEDIA_RESOLUTION_LOW
                if media_resolution == "low"
                else types.MediaResolution.MEDIA_RESOLUTION_HIGH
            )
            config = types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=KnowledgePackage,
                media_resolution=res_enum,
            )

            last_exc: Exception | None = None
            response: Any = None
            for attempt in range(max_retries + 1):
                try:
                    response = client.models.generate_content(
                        model=model_id,
                        contents=[uploaded_file, prompt],
                        config=config,
                    )
                    break
                except Exception as exc:  # bounded retry on transient API errors
                    last_exc = exc
                    if attempt >= max_retries:
                        raise
                    time.sleep(1.5 * (2**attempt))

            if response is None:
                raise RuntimeError(f"Gemini extraction returned no response: {last_exc}")

            latency_ms = int((time.monotonic() - started) * 1000)
            usage = getattr(response, "usage_metadata", None)
            input_tokens = int(getattr(usage, "prompt_token_count", 0) or 0)
            output_tokens = int(getattr(usage, "candidates_token_count", 0) or 0)
            thinking_tokens = int(getattr(usage, "thoughts_token_count", 0) or 0)
            cost_usd = compute_actual_cost_usd(
                model_id=model_id,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                thinking_tokens=thinking_tokens,
            )
            budget_guard.ledger.record(
                run_id=run_id,
                model_id=model_id,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                thinking_tokens=thinking_tokens,
                cost_usd=cost_usd,
                note=f"clip={video_path.name}",
            )

            package = KnowledgePackage.model_validate_json(response.text)
            return ExtractionResult(
                package=package,
                model_id=model_id,
                input_tokens=input_tokens,
                output_tokens=output_tokens,
                thinking_tokens=thinking_tokens,
                cost_usd=cost_usd,
                latency_ms=latency_ms,
            )
        finally:
            if uploaded_file is not None and getattr(uploaded_file, "name", None):
                try:
                    client.files.delete(name=uploaded_file.name)
                except Exception:
                    pass


class OpenRouterProvider:
    """Optional development/comparison provider (subject to competition eligibility rules)."""

    name = "openrouter"
    base_url = "https://openrouter.ai/api/v1"

    def discover_models(self) -> list[str]:
        api_key = os.environ.get("OPENROUTER_API_KEY", "").strip()
        if not api_key:
            return []
        with httpx.Client(timeout=20.0) as client:
            resp = client.get(
                f"{self.base_url}/models",
                headers={"Authorization": f"Bearer {api_key}"},
            )
            resp.raise_for_status()
            data = resp.json().get("data", [])
        return sorted(
            m["id"] for m in data if isinstance(m.get("id"), str) and "gemini" in m["id"].lower()
        )

    def estimate_cost(
        self,
        *,
        duration_seconds: float,
        model_id: str,
        media_resolution: Literal["low", "high"] = "high",
        fps: float = 1.0,
    ) -> CostEstimate:
        base_id = model_id.removeprefix("google/")
        return estimate_video_extraction_cost(
            duration_seconds=duration_seconds,
            model_id=base_id,
            media_resolution=media_resolution,
            fps=fps,
        )

    def supports_live_sessions(self) -> LiveSessionCapability:
        return LiveSessionCapability(
            supported=False,
            candidate_models=(),
            notes=(
                "OpenRouter does not expose native Gemini Live bidirectional "
                "audio/video sessions."
            ),
        )

    def extract_knowledge_package(self, **kwargs: Any) -> ExtractionResult:
        raise NotImplementedError(
            "OpenRouter video extraction is deferred and subject to hackathon eligibility review. "
            "Use GeminiDirectProvider for Phase 0."
        )
