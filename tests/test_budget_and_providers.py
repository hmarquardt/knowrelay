"""Tests for fail-closed BudgetGuard, cost estimation, and provider credential redaction."""

from __future__ import annotations

from pathlib import Path

import pytest
from knowrelay_core.budget import (
    AuthorizationRequiredError,
    BudgetExceededError,
    BudgetGuard,
    BudgetLedger,
    estimate_video_extraction_cost,
)
from knowrelay_core.providers import (
    GeminiDirectProvider,
    OpenRouterProvider,
    check_credential_readiness,
)


def test_cost_estimate_deterministic_and_conservative() -> None:
    est = estimate_video_extraction_cost(
        duration_seconds=49.0,
        model_id="gemini-3.8-flash",
        media_resolution="high",
        fps=1.0,
        prompt_tokens=3000,
        expected_output_tokens=8000,
    )
    assert est.frame_tokens == 49 * 258
    assert est.audio_tokens == 49 * 32
    assert est.total_input_tokens == 49 * 258 + 49 * 32 + 3000
    assert 0.0 < est.total_estimated_cost_usd < 0.25


def test_budget_guard_fails_closed_at_zero_ceiling(tmp_path: Path) -> None:
    ledger = BudgetLedger(tmp_path / "ledger.json")
    guard = BudgetGuard(authorized_ceiling_usd=0.0, max_requests=3, ledger=ledger)
    with pytest.raises(AuthorizationRequiredError):
        guard.check_preflight(0.05)


def test_budget_guard_enforces_ceiling_and_request_cap(tmp_path: Path) -> None:
    ledger = BudgetLedger(tmp_path / "ledger.json")
    guard = BudgetGuard(authorized_ceiling_usd=0.20, max_requests=2, ledger=ledger)
    guard.check_preflight(0.10)
    ledger.record(
        run_id="r1",
        model_id="gemini-3.8-flash",
        input_tokens=1000,
        output_tokens=500,
        thinking_tokens=0,
        cost_usd=0.12,
    )
    with pytest.raises(BudgetExceededError, match="ceiling"):
        guard.check_preflight(0.10)

    ledger.record(
        run_id="r2",
        model_id="gemini-3.8-flash",
        input_tokens=1000,
        output_tokens=500,
        thinking_tokens=0,
        cost_usd=0.01,
    )
    with pytest.raises(BudgetExceededError, match="max_requests"):
        guard.check_preflight(0.01)


def test_credential_readiness_never_exposes_values(monkeypatch: pytest.MonkeyPatch) -> None:
    sentinel = "DUMMY" + "_TEST_SENTINEL_" + "VALUE"
    monkeypatch.setenv("GEMINI_API_KEY", sentinel)
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    readiness = check_credential_readiness()
    assert readiness.gemini_api_key_available is True
    assert readiness.openrouter_api_key_available is False
    assert sentinel not in repr(readiness)


def test_provider_live_capabilities() -> None:
    assert GeminiDirectProvider().supports_live_sessions().supported is True
    assert OpenRouterProvider().supports_live_sessions().supported is False


def test_budget_includes_dedicated_transcription_and_transcript_translation() -> None:
    without_transcript = estimate_video_extraction_cost(
        duration_seconds=99.013,
        model_id="gemini-3.8-flash",
        media_resolution="high",
        fps=1.0,
        include_transcript=False,
    )
    with_transcript = estimate_video_extraction_cost(
        duration_seconds=99.013,
        model_id="gemini-3.8-flash",
        media_resolution="high",
        fps=1.0,
        include_transcript=True,
        transcript_translation_languages_count=1,
    )
    assert with_transcript.transcription_cost_usd > 0
    assert with_transcript.transcript_translation_languages_count == 1
    assert with_transcript.transcript_translation_cost_usd > 0
    assert with_transcript.total_estimated_cost_usd > without_transcript.total_estimated_cost_usd
