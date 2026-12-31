"""Comprehensive regression tests for Phase 1A strict elapsed-time timestamp parser."""

from __future__ import annotations

import pytest
from knowrelay_core.timestamps import (
    TimestampParseError,
    TimestampValidationError,
    detect_and_replace_prose_timestamps,
    format_ms_to_mmss,
    parse_and_validate_range,
    parse_elapsed_timestamp_ms,
)


@pytest.mark.parametrize(
    ("raw", "expected_ms"),
    [
        ("00:00", 0),
        ("00:59", 59000),
        ("01:00", 60000),
        ("03:04", 184000),
        ("03:17", 197000),
        ("03:56", 236000),
        ("00:09.5", 9500),
        ("01:02.25", 62250),
        ("03:04.125", 184125),
        ("01:02:03", 3723000),
        ("01:02:03.4", 3723400),
        ("100:00", 6000000),
    ],
)
def test_valid_elapsed_timestamps(raw: str, expected_ms: int) -> None:
    assert parse_elapsed_timestamp_ms(raw) == expected_ms


@pytest.mark.parametrize(
    "bad_raw",
    [
        "",
        "   ",
        "304000",
        "184",
        "-00:05",
        "-01:00",
        "01:60",
        "00:99",
        "01:65:00",
        "01:5",
        "1:05",
        "01:02:03:04",
        "01:02.1234",
        "approx 01:02",
        "01:xx",
    ],
)
def test_invalid_timestamps_rejected_without_guessing(bad_raw: str) -> None:
    with pytest.raises(TimestampParseError):
        parse_elapsed_timestamp_ms(bad_raw)


def test_format_ms_to_mmss() -> None:
    assert format_ms_to_mmss(184000) == "03:04"
    assert format_ms_to_mmss(184125, include_ms=True) == "03:04.125"
    assert format_ms_to_mmss(3723000) == "01:02:03"


def test_range_validation_offsets_and_bounds() -> None:
    # Clip-relative -> source-relative offset mapping.
    s_ms, e_ms = parse_and_validate_range(
        "00:17",
        "00:26.5",
        clip_offset_ms=187000,
        clip_duration_ms=49015,
        source_duration_ms=248815,
    )
    assert (s_ms, e_ms) == (204000, 213500)

    # Reversed range rejected.
    with pytest.raises(TimestampValidationError, match="Reversed"):
        parse_and_validate_range(
            "00:30",
            "00:20",
            clip_offset_ms=0,
            clip_duration_ms=50000,
            source_duration_ms=50000,
        )

    # Out-of-window clip timestamp rejected (never clamped).
    with pytest.raises(TimestampValidationError, match="exceeds clip duration"):
        parse_and_validate_range(
            "00:10",
            "01:05",
            clip_offset_ms=187000,
            clip_duration_ms=49015,
            source_duration_ms=248815,
        )

    # Out-of-source timestamp rejected (even if within clip_duration_ms).
    with pytest.raises(TimestampValidationError, match="exceeds source duration"):
        parse_and_validate_range(
            "00:10",
            "00:45",
            clip_offset_ms=220000,
            clip_duration_ms=49000,
            source_duration_ms=248815,
        )


def test_prose_timestamp_detection_and_replacement() -> None:
    text = "Hands obscure the knot between 00:36 and 00:38.5."
    cleaned, tokens = detect_and_replace_prose_timestamps(text, ["ev_05_wrap"])
    assert tokens == ["00:36", "00:38.5"]
    assert "00:36" not in cleaned
    assert "[ev_05_wrap]" in cleaned

    # No evidence IDs -> text kept intact, tokens still reported.
    unchanged, tokens2 = detect_and_replace_prose_timestamps("At 01:12.", [])
    assert unchanged == "At 01:12."
    assert tokens2 == ["01:12"]
