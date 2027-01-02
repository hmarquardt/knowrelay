"""Fail-closed inference cost estimation and cumulative spending guard.

Rates are verified against official Gemini Developer API pricing docs
(https://ai.google.dev/gemini-api/docs/pricing) fetched 2026-12-31.
Conservative Jan 1, 2027 standard rates are used for cost estimation so Phase 0
estimates do not understate post-midnight spend.
"""

from __future__ import annotations

import json
import math
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal


class AuthorizationRequiredError(RuntimeError):
    """Raised when paid inference is attempted without an explicit positive spend ceiling."""


class BudgetExceededError(RuntimeError):
    """Raised when a projected request would exceed spend or request count limits."""


@dataclass(frozen=True)
class ModelRate:
    model_id: str
    input_usd_per_1m: float
    output_usd_per_1m: float
    free_tier_available: bool
    supports_agentic_video: bool
    pricing_note: str


MODEL_RATES_USD_PER_1M: dict[str, ModelRate] = {
    "gemini-3.8-flash": ModelRate(
        model_id="gemini-3.8-flash",
        input_usd_per_1m=1.50,
        output_usd_per_1m=7.50,
        free_tier_available=True,
        supports_agentic_video=True,
        pricing_note=(
            "$0.75/$3.75 intro through 2026-12-31; $1.50/$7.50 standard starting 2027-01-01. "
            "Standard rate used conservatively."
        ),
    ),
    "gemini-3.5-flash-lite": ModelRate(
        model_id="gemini-3.5-flash-lite",
        input_usd_per_1m=0.30,
        output_usd_per_1m=2.50,
        free_tier_available=True,
        supports_agentic_video=True,
        pricing_note="Verified 2026-12-31 standard Paid Tier rate.",
    ),
    "gemini-3.1-pro-preview": ModelRate(
        model_id="gemini-3.1-pro-preview",
        input_usd_per_1m=2.00,
        output_usd_per_1m=12.00,
        free_tier_available=False,
        supports_agentic_video=False,
        pricing_note="For prompts <= 200k tokens (higher bracket above 200k).",
    ),
    "gemini-4-neon": ModelRate(
        model_id="gemini-4-neon",
        input_usd_per_1m=3.00,
        output_usd_per_1m=15.00,
        free_tier_available=False,
        supports_agentic_video=True,
        pricing_note="Paid tier only; verified 2026-12-31.",
    ),
    "gemini-4-carbon": ModelRate(
        model_id="gemini-4-carbon",
        input_usd_per_1m=4.00,
        output_usd_per_1m=20.00,
        free_tier_available=False,
        supports_agentic_video=True,
        pricing_note="Paid tier only; verified 2026-12-31.",
    ),
    "gemini-live-1": ModelRate(
        model_id="gemini-live-1",
        input_usd_per_1m=3.00,
        output_usd_per_1m=12.00,
        free_tier_available=False,
        supports_agentic_video=False,
        pricing_note=(
            "Live API audio input ~$3.00/1M (~$0.005/min), audio output ~$12.00/1M "
            "(~$0.018/min); verify final billed USD in Google AI Studio."
        ),
    ),
    "gemini-live-duplex-1": ModelRate(
        model_id="gemini-live-duplex-1",
        input_usd_per_1m=1.50,
        output_usd_per_1m=7.50,
        free_tier_available=False,
        supports_agentic_video=False,
        pricing_note=(
            "Dual-meter: ~$0.09/min audio, ~$0.105/min audio+1FPS video, plus async "
            "thinking tokens at $1.50/$7.50 per 1M. Verify final billed USD in billing console."
        ),
    ),
}

LIVE_SESSION_USD_PER_MINUTE: dict[str, float] = {
    "gemini-live-1": 0.045,  # conservative ceiling incl. audio + 1 FPS frames + text/tools
    "gemini-live-duplex-1": 0.12,  # conservative ceiling above $0.105/min audio+video baseline
}


def estimate_live_session_cost_usd(
    model_id: str,
    duration_seconds: float,
    *,
    video_enabled: bool = True,
) -> float:
    """Conservative worst-case USD reservation for a bounded Live session."""
    if duration_seconds <= 0:
        raise ValueError("duration_seconds must be positive.")
    per_min = LIVE_SESSION_USD_PER_MINUTE.get(model_id)
    if per_min is None:
        raise ValueError(f"Unknown live model_id '{model_id}'.")
    if not video_enabled and model_id == "gemini-live-duplex-1":
        per_min = 0.095
    return round((duration_seconds / 60.0) * per_min, 6)

# Verified official video tokenization (static 1 FPS baseline):
# - low media_resolution: ~66 tokens/frame + ~32 audio tok/s (~100 tok/s)
# - default/high media_resolution: ~258 tokens/frame + ~32 audio tok/s (~300 tok/s)
TOKENS_PER_FRAME_LOW = 66
TOKENS_PER_FRAME_HIGH = 258
AUDIO_TOKENS_PER_SECOND = 32


# Dedicated full-transcript pass (audio-focused, low visual sampling).
TRANSCRIPTION_FPS = 0.5
TRANSCRIPTION_PROMPT_TOKENS = 3500
TRANSCRIPTION_MIN_OUTPUT_TOKENS = 4096
TRANSCRIPTION_OUTPUT_TOKENS_PER_SECOND = 48
TRANSCRIPTION_MAX_OUTPUT_TOKENS = 16384
TRANSCRIPT_TRANSLATION_BASE_INPUT_TOKENS = 800
TRANSCRIPT_TRANSLATION_INPUT_TOKENS_PER_SECOND = 12
TRANSCRIPT_TRANSLATION_BASE_OUTPUT_TOKENS = 4096
TRANSCRIPT_TRANSLATION_OUTPUT_TOKENS_PER_SECOND = 24
TRANSCRIPT_TRANSLATION_MAX_OUTPUT_TOKENS = 16384


def transcript_output_tokens(duration_seconds: float) -> int:
    return min(
        TRANSCRIPTION_MAX_OUTPUT_TOKENS,
        max(
            TRANSCRIPTION_MIN_OUTPUT_TOKENS,
            math.ceil(duration_seconds * TRANSCRIPTION_OUTPUT_TOKENS_PER_SECOND),
        ),
    )


def transcript_translation_input_tokens(duration_seconds: float) -> int:
    return TRANSCRIPT_TRANSLATION_BASE_INPUT_TOKENS + math.ceil(
        duration_seconds * TRANSCRIPT_TRANSLATION_INPUT_TOKENS_PER_SECOND
    )


def transcript_translation_output_tokens(duration_seconds: float) -> int:
    return min(
        TRANSCRIPT_TRANSLATION_MAX_OUTPUT_TOKENS,
        max(
            TRANSCRIPT_TRANSLATION_BASE_OUTPUT_TOKENS,
            math.ceil(duration_seconds * TRANSCRIPT_TRANSLATION_OUTPUT_TOKENS_PER_SECOND),
        ),
    )


def _text_call_cost_usd(model_id: str, input_tokens: int, output_tokens: int) -> float:
    rate = MODEL_RATES_USD_PER_1M[model_id]
    return round(
        (input_tokens / 1_000_000) * rate.input_usd_per_1m
        + (output_tokens / 1_000_000) * rate.output_usd_per_1m,
        6,
    )


def estimate_transcription_call_usd(
    model_id: str,
    duration_seconds: float,
    include_audio: bool = True,
) -> float:
    if not include_audio or duration_seconds <= 0:
        return 0.0
    frame_tokens = math.ceil(duration_seconds * TRANSCRIPTION_FPS) * TOKENS_PER_FRAME_LOW
    audio_tokens = math.ceil(duration_seconds * AUDIO_TOKENS_PER_SECOND)
    return _text_call_cost_usd(
        model_id,
        frame_tokens + audio_tokens + TRANSCRIPTION_PROMPT_TOKENS,
        transcript_output_tokens(duration_seconds),
    )


def estimate_transcript_translation_call_usd(model_id: str, duration_seconds: float) -> float:
    return _text_call_cost_usd(
        model_id,
        transcript_translation_input_tokens(duration_seconds),
        transcript_translation_output_tokens(duration_seconds),
    )


@dataclass(frozen=True)
class CostEstimate:
    model_id: str
    duration_seconds: float
    fps: float
    media_resolution: Literal["low", "high"]
    frame_tokens: int
    audio_tokens: int
    prompt_tokens: int
    total_input_tokens: int
    expected_output_tokens: int
    input_cost_usd: float
    output_cost_usd: float
    transcription_cost_usd: float
    transcript_translation_languages_count: int
    transcript_translation_cost_usd: float
    total_estimated_cost_usd: float
    pricing_note: str

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


def estimate_video_extraction_cost(
    duration_seconds: float,
    model_id: str = "gemini-3.8-flash",
    media_resolution: Literal["low", "high"] = "high",
    fps: float = 1.0,
    include_audio: bool = True,
    prompt_tokens: int = 3000,
    expected_output_tokens: int = 8000,
    include_transcript: bool = True,
    transcript_translation_languages_count: int = 0,
) -> CostEstimate:
    if duration_seconds <= 0:
        raise ValueError("duration_seconds must be positive.")
    if fps <= 0:
        raise ValueError("fps must be positive.")
    if model_id not in MODEL_RATES_USD_PER_1M:
        raise ValueError(
            f"Unknown model_id '{model_id}'. Known models: {sorted(MODEL_RATES_USD_PER_1M)}"
        )

    rate = MODEL_RATES_USD_PER_1M[model_id]
    frame_count = math.ceil(duration_seconds * fps)
    tokens_per_frame = (
        TOKENS_PER_FRAME_LOW if media_resolution == "low" else TOKENS_PER_FRAME_HIGH
    )
    frame_tokens = frame_count * tokens_per_frame
    audio_tokens = math.ceil(duration_seconds * AUDIO_TOKENS_PER_SECOND) if include_audio else 0
    total_input_tokens = frame_tokens + audio_tokens + prompt_tokens

    input_cost_usd = (total_input_tokens / 1_000_000) * rate.input_usd_per_1m
    output_cost_usd = (expected_output_tokens / 1_000_000) * rate.output_usd_per_1m
    transcription_cost_usd = (
        estimate_transcription_call_usd(model_id, duration_seconds, include_audio)
        if include_transcript
        else 0.0
    )
    transcript_translation_count = max(
        0, int(transcript_translation_languages_count)
    ) if include_transcript and include_audio else 0
    transcript_translation_cost_usd = round(
        transcript_translation_count
        * estimate_transcript_translation_call_usd(model_id, duration_seconds),
        6,
    )
    total_estimated_cost_usd = round(
        input_cost_usd
        + output_cost_usd
        + transcription_cost_usd
        + transcript_translation_cost_usd,
        6,
    )

    return CostEstimate(
        model_id=model_id,
        duration_seconds=round(duration_seconds, 3),
        fps=fps,
        media_resolution=media_resolution,
        frame_tokens=frame_tokens,
        audio_tokens=audio_tokens,
        prompt_tokens=prompt_tokens,
        total_input_tokens=total_input_tokens,
        expected_output_tokens=expected_output_tokens,
        input_cost_usd=round(input_cost_usd, 6),
        output_cost_usd=round(output_cost_usd, 6),
        transcription_cost_usd=transcription_cost_usd,
        transcript_translation_languages_count=transcript_translation_count,
        transcript_translation_cost_usd=transcript_translation_cost_usd,
        total_estimated_cost_usd=total_estimated_cost_usd,
        pricing_note=rate.pricing_note,
    )


def compute_actual_cost_usd(
    model_id: str,
    input_tokens: int,
    output_tokens: int,
    thinking_tokens: int = 0,
) -> float:
    """Compute conservative cost using Jan 1, 2027 standard Paid Tier rates."""
    rate = MODEL_RATES_USD_PER_1M.get(model_id)
    if rate is None:
        raise ValueError(f"Cannot compute cost for unknown model_id '{model_id}'.")
    billable_output = output_tokens + thinking_tokens
    cost = (input_tokens / 1_000_000) * rate.input_usd_per_1m + (
        billable_output / 1_000_000
    ) * rate.output_usd_per_1m
    return round(cost, 6)


def compute_active_rate_cost_usd(
    model_id: str,
    input_tokens: int,
    output_tokens: int,
    thinking_tokens: int = 0,
) -> float:
    """Compute Dec 31, 2026 active Paid Tier rate (intro pricing for gemini-3.8-flash)."""
    if model_id == "gemini-3.8-flash":
        billable_output = output_tokens + thinking_tokens
        cost = (input_tokens / 1_000_000) * 0.75 + (billable_output / 1_000_000) * 3.75
        return round(cost, 6)
    return compute_actual_cost_usd(
        model_id=model_id,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        thinking_tokens=thinking_tokens,
    )


class BudgetLedger:
    """Persistent local spending ledger (intended for git-ignored reports/local/)."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self.entries: list[dict[str, object]] = []
        if path.is_file():
            raw = json.loads(path.read_text(encoding="utf-8"))
            self.entries = list(raw.get("entries", []))

    @property
    def cumulative_spend_usd(self) -> float:
        return round(sum(float(e.get("cost_usd", 0.0)) for e in self.entries), 6)

    @property
    def request_count(self) -> int:
        return len(self.entries)

    def record(
        self,
        *,
        run_id: str,
        model_id: str,
        input_tokens: int,
        output_tokens: int,
        thinking_tokens: int,
        cost_usd: float,
        note: str = "",
    ) -> None:
        self.entries.append(
            {
                "run_id": run_id,
                "timestamp_utc": datetime.now(timezone.utc).isoformat(),
                "model_id": model_id,
                "input_tokens": input_tokens,
                "output_tokens": output_tokens,
                "thinking_tokens": thinking_tokens,
                "cost_usd": round(cost_usd, 6),
                "note": note,
            }
        )
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "cumulative_spend_usd": self.cumulative_spend_usd,
            "request_count": self.request_count,
            "entries": self.entries,
        }
        self.path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


class BudgetGuard:
    """Fail-closed spending and request-count guard for paid inference."""

    def __init__(
        self,
        *,
        authorized_ceiling_usd: float,
        max_requests: int,
        ledger: BudgetLedger,
    ) -> None:
        self.authorized_ceiling_usd = authorized_ceiling_usd
        self.max_requests = max_requests
        self.ledger = ledger

    def check_preflight(self, estimated_cost_usd: float) -> None:
        if self.authorized_ceiling_usd <= 0.0:
            raise AuthorizationRequiredError(
                "Paid inference blocked: authorized_ceiling_usd is <= 0.00. "
                "Obtain explicit owner budget authorization."
            )
        if self.ledger.request_count + 1 > self.max_requests:
            raise BudgetExceededError(
                f"Paid inference blocked: request {self.ledger.request_count + 1} exceeds "
                f"max_requests ({self.max_requests})."
            )
        projected = round(self.ledger.cumulative_spend_usd + estimated_cost_usd, 6)
        if projected > self.authorized_ceiling_usd:
            raise BudgetExceededError(
                f"Paid inference blocked: projected cumulative spend ${projected:.4f} exceeds "
                f"authorized ceiling ${self.authorized_ceiling_usd:.4f} "
                f"(current spend: ${self.ledger.cumulative_spend_usd:.4f}, "
                f"estimated request: ${estimated_cost_usd:.4f})."
            )


def summarize_project_ledgers(
    phase0_ledger_path: Path,
    phase1_ledger_path: Path,
) -> dict[str, object]:
    """Read-only combined summary preserving separate Phase 0 and Phase 1 ledgers."""
    p0 = BudgetLedger(phase0_ledger_path)
    p1 = BudgetLedger(phase1_ledger_path)

    def _active_sum(ledger: BudgetLedger) -> float:
        total = 0.0
        for e in ledger.entries:
            total += compute_active_rate_cost_usd(
                str(e.get("model_id", "gemini-3.8-flash")),
                int(e.get("input_tokens", 0) or 0),
                int(e.get("output_tokens", 0) or 0),
                int(e.get("thinking_tokens", 0) or 0),
            )
        return round(total, 6)

    p0_active = _active_sum(p0)
    p1_active = _active_sum(p1)
    return {
        "phase0": {
            "ledger_path": str(phase0_ledger_path),
            "requests": p0.request_count,
            "conservative_spend_usd": p0.cumulative_spend_usd,
            "active_rate_spend_usd": p0_active,
        },
        "phase1": {
            "ledger_path": str(phase1_ledger_path),
            "requests": p1.request_count,
            "conservative_spend_usd": p1.cumulative_spend_usd,
            "active_rate_spend_usd": p1_active,
        },
        "project_total": {
            "requests": p0.request_count + p1.request_count,
            "conservative_spend_usd": round(p0.cumulative_spend_usd + p1.cumulative_spend_usd, 6),
            "active_rate_spend_usd": round(p0_active + p1_active, 6),
            "billing_note": (
                "Token counts confirmed via Gemini API usage_metadata. "
                "Actual billed USD must be confirmed in Google AI Studio / Cloud Billing console."
            ),
        },
    }


def summarize_all_project_ledgers(
    *,
    phase0_ledger_path: Path,
    phase1_ledger_path: Path,
    phase3_extraction_ledger_path: Path,
    phase3_live_ledger_path: Path,
) -> dict[str, object]:
    """Read-only combined summary preserving separate Phase 0, 1, and dual Phase 3 ledgers."""
    base = summarize_project_ledgers(phase0_ledger_path, phase1_ledger_path)
    p3_ext = BudgetLedger(phase3_extraction_ledger_path)
    p3_live = BudgetLedger(phase3_live_ledger_path)
    p3_ext_active = round(
        sum(
            compute_active_rate_cost_usd(
                str(e.get("model_id", "gemini-3.8-flash")),
                int(e.get("input_tokens", 0) or 0),
                int(e.get("output_tokens", 0) or 0),
                int(e.get("thinking_tokens", 0) or 0),
            )
            for e in p3_ext.entries
        ),
        6,
    )
    p3_total_cons = round(p3_ext.cumulative_spend_usd + p3_live.cumulative_spend_usd, 6)
    base_total = base["project_total"]  # type: ignore[index]
    return {
        **base,
        "phase3_origami_extraction": {
            "ledger_path": str(phase3_extraction_ledger_path),
            "requests": p3_ext.request_count,
            "conservative_spend_usd": p3_ext.cumulative_spend_usd,
            "active_rate_spend_usd": p3_ext_active,
            "cap_usd": 2.50,
        },
        "phase3_live": {
            "ledger_path": str(phase3_live_ledger_path),
            "sessions_or_requests": p3_live.request_count,
            "conservative_spend_usd": p3_live.cumulative_spend_usd,
            "cap_usd": 2.00,
        },
        "phase3_total": {
            "conservative_spend_usd": p3_total_cons,
            "cap_usd": 4.50,
        },
        "project_total": {
            "requests": int(base_total["requests"]) + p3_ext.request_count + p3_live.request_count,  # type: ignore[index]
            "conservative_spend_usd": round(
                float(base_total["conservative_spend_usd"]) + p3_total_cons,  # type: ignore[index]
                6,
            ),
            "billing_note": (
                "Estimated conservatively from official rates and API metadata. "
                "Actual USD invoices must be confirmed in Google AI Studio / Cloud Billing."
            ),
        },
    }
