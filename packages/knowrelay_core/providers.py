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
    compute_active_rate_cost_usd,
    compute_actual_cost_usd,
    estimate_video_extraction_cost,
)
from knowrelay_core.wire import ExtractedDraftPackage

LIVE_MODEL_CANDIDATES = (
    "gemini-live-1",
    "gemini-live-duplex-1",
    "gemini-3.8-live",
    "gemini-4-live",
)


def load_local_env(root: Path) -> list[str]:
    """Load key-value pairs from git-ignored `.env` strictly when unset or blank.

    Returns only loaded variable names — never values.
    """
    env_path = root / ".env"
    if not env_path.is_file():
        return []
    loaded: list[str] = []
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip().removeprefix("export ").strip()
        val = val.strip().strip('"').strip("'")
        if key and val and not os.environ.get(key, "").strip():
            os.environ[key] = val
            loaded.append(key)
    return loaded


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
class WireExtractionResult:
    draft: ExtractedDraftPackage
    raw_wire_json: str
    model_id: str
    input_tokens: int
    output_tokens: int
    thinking_tokens: int
    conservative_cost_usd: float
    active_rate_cost_usd: float
    latency_ms: int
    attempts: int
    usage_metadata_raw: dict[str, object]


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
        expected_output_tokens: int = 8000,
    ) -> CostEstimate: ...

    def supports_live_sessions(self) -> LiveSessionCapability: ...

    def extract_draft_package(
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
        max_output_tokens: int = 16384,
        timeout_seconds: float = 240.0,
        max_retries: int = 1,
    ) -> WireExtractionResult: ...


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
        expected_output_tokens: int = 8000,
    ) -> CostEstimate:
        return estimate_video_extraction_cost(
            duration_seconds=duration_seconds,
            model_id=model_id,
            media_resolution=media_resolution,
            fps=fps,
            expected_output_tokens=expected_output_tokens,
        )

    def supports_live_sessions(self) -> LiveSessionCapability:
        return LiveSessionCapability(
            supported=True,
            candidate_models=LIVE_MODEL_CANDIDATES,
            notes="Planned for Phase 3 (Act III interactive coaching via native Gemini Live API).",
        )

    def extract_draft_package(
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
        max_output_tokens: int = 16384,
        timeout_seconds: float = 240.0,
        max_retries: int = 1,
    ) -> WireExtractionResult:
        estimate = self.estimate_cost(
            duration_seconds=duration_seconds,
            model_id=model_id,
            media_resolution=media_resolution,
            fps=fps,
            expected_output_tokens=max_output_tokens,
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

            video_part = types.Part(
                file_data=types.FileData(
                    file_uri=uploaded_file.uri,
                    mime_type=uploaded_file.mime_type or mime_type,
                ),
                video_metadata=types.VideoMetadata(fps=fps),
            )
            res_enum = (
                types.MediaResolution.MEDIA_RESOLUTION_LOW
                if media_resolution == "low"
                else types.MediaResolution.MEDIA_RESOLUTION_HIGH
            )
            config = types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=ExtractedDraftPackage,
                media_resolution=res_enum,
                max_output_tokens=max_output_tokens,
            )

            last_exc: Exception | None = None
            response: Any = None
            attempts = 0
            total_in = 0
            total_out = 0
            total_think = 0
            total_cons_cost = 0.0
            total_active_cost = 0.0
            usage_raw: dict[str, object] = {}

            for attempt in range(max_retries + 1):
                budget_guard.check_preflight(estimate.total_estimated_cost_usd)
                attempts = attempt + 1
                try:
                    response = client.models.generate_content(
                        model=model_id,
                        contents=[video_part, prompt],
                        config=config,
                    )
                    usage = getattr(response, "usage_metadata", None)
                    in_tok = int(getattr(usage, "prompt_token_count", 0) or 0)
                    out_tok = int(getattr(usage, "candidates_token_count", 0) or 0)
                    think_tok = int(getattr(usage, "thoughts_token_count", 0) or 0)
                    cons_cost = compute_actual_cost_usd(model_id, in_tok, out_tok, think_tok)
                    active_cost = compute_active_rate_cost_usd(
                        model_id, in_tok, out_tok, think_tok
                    )
                    total_in += in_tok
                    total_out += out_tok
                    total_think += think_tok
                    total_cons_cost = round(total_cons_cost + cons_cost, 6)
                    total_active_cost = round(total_active_cost + active_cost, 6)
                    usage_raw = {
                        "prompt_token_count": in_tok,
                        "candidates_token_count": out_tok,
                        "thoughts_token_count": think_tok,
                        "total_token_count": int(getattr(usage, "total_token_count", 0) or 0),
                    }
                    budget_guard.ledger.record(
                        run_id=f"{run_id}-try{attempts}",
                        model_id=model_id,
                        input_tokens=in_tok,
                        output_tokens=out_tok,
                        thinking_tokens=think_tok,
                        cost_usd=cons_cost,
                        note=(
                            f"clip={video_path.name} fps={fps} res={media_resolution} "
                            f"active_rate_usd={active_cost:.6f}"
                        ),
                    )
                    break
                except Exception as exc:
                    last_exc = exc
                    # Do NOT bill or retry deterministic HTTP 400 schema/request errors
                    # (zero inference executed server-side).
                    status_code = getattr(exc, "code", None)
                    if status_code == 400:
                        budget_guard.ledger.record(
                            run_id=f"{run_id}-try{attempts}-rejected400",
                            model_id=model_id,
                            input_tokens=0,
                            output_tokens=0,
                            thinking_tokens=0,
                            cost_usd=0.0,
                            note=f"HTTP_400_REJECTED_NO_TOKENS error_type={type(exc).__name__}",
                        )
                        raise
                    # Record failed post-submission attempt conservatively so retries
                    # can never silently bypass the hard spending ceiling.
                    budget_guard.ledger.record(
                        run_id=f"{run_id}-try{attempts}-failed",
                        model_id=model_id,
                        input_tokens=0,
                        output_tokens=0,
                        thinking_tokens=0,
                        cost_usd=estimate.total_estimated_cost_usd,
                        note=f"FAILED_CONSERVATIVE_RESERVE error_type={type(exc).__name__}",
                    )
                    if attempt >= max_retries:
                        raise
                    time.sleep(2.0 * (2**attempt))

            if response is None:
                raise RuntimeError(f"Gemini extraction returned no response: {last_exc}")

            latency_ms = int((time.monotonic() - started) * 1000)
            raw_text = (response.text or "").strip()
            if not raw_text:
                fr = None
                try:
                    if response.candidates:
                        fr = str(response.candidates[0].finish_reason)
                except Exception:
                    pass
                raise RuntimeError(
                    f"Gemini returned empty text response (finish_reason={fr}) "
                    f"for {video_path.name}."
                )
            draft = ExtractedDraftPackage.model_validate_json(raw_text)
            return WireExtractionResult(
                draft=draft,
                raw_wire_json=raw_text,
                model_id=model_id,
                input_tokens=total_in,
                output_tokens=total_out,
                thinking_tokens=total_think,
                conservative_cost_usd=total_cons_cost,
                active_rate_cost_usd=total_active_cost,
                latency_ms=latency_ms,
                attempts=attempts,
                usage_metadata_raw=usage_raw,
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
        expected_output_tokens: int = 8000,
    ) -> CostEstimate:
        base_id = model_id.removeprefix("google/")
        return estimate_video_extraction_cost(
            duration_seconds=duration_seconds,
            model_id=base_id,
            media_resolution=media_resolution,
            fps=fps,
            expected_output_tokens=expected_output_tokens,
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

    def extract_draft_package(self, **kwargs: Any) -> WireExtractionResult:
        raise NotImplementedError(
            "OpenRouter video extraction is deferred and subject to hackathon eligibility review. "
            "Use GeminiDirectProvider for Phase 0."
        )
