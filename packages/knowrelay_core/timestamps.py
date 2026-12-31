"""Strict elapsed-time timestamp parsing, validation, and prose sanitization (Phase 1A).

Eliminates the Phase 0 base-100 millisecond encoding failure by requiring unambiguous
clock strings (`MM:SS`, `MM:SS.fff`, or `HH:MM:SS.fff`) from model outputs and
converting deterministically to canonical integer milliseconds.

Never guesses the encoding of malformed timestamps and never silently clamps invalid
out-of-window timestamps; callers must quarantine invalid evidence explicitly.
"""

from __future__ import annotations

import re

_MMSS_RE = re.compile(r"^(?P<minutes>\d{2,}):(?P<seconds>[0-5]\d)(?:\.(?P<frac>\d{1,3}))?$")
_HHMMSS_RE = re.compile(
    r"^(?P<hours>\d{1,2}):(?P<minutes>[0-5]\d):(?P<seconds>[0-5]\d)(?:\.(?P<frac>\d{1,3}))?$"
)
_PROSE_TS_RE = re.compile(r"\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\b")


class TimestampParseError(ValueError):
    """Raised when a timestamp string does not match strict elapsed clock syntax."""


class TimestampValidationError(ValueError):
    """Raised when a parsed timestamp range is reversed or outside allowed media bounds."""


def parse_elapsed_timestamp_ms(raw: str) -> int:
    """Parse strict `MM:SS[.f..fff]` or `HH:MM:SS[.f..fff]` into integer milliseconds.

    Rejects:
    - bare integers (e.g. "304000")
    - negative values (e.g. "-00:05")
    - seconds >= 60 (e.g. "01:60")
    - minutes >= 60 when hours are specified (e.g. "01:65:00")
    - single-digit seconds (e.g. "01:5")
    - whitespace/text wrappers or invalid characters
    """
    if not isinstance(raw, str):
        raise TimestampParseError(f"Expected string timestamp, got {type(raw).__name__}.")
    text = raw.strip()
    if not text:
        raise TimestampParseError("Timestamp string is empty.")
    if text.startswith("-"):
        raise TimestampParseError(f"Negative timestamp is invalid: '{raw}'.")

    # Prefer HH:MM:SS when two colons are present.
    if text.count(":") == 2:
        match = _HHMMSS_RE.match(text)
        if not match:
            raise TimestampParseError(
                f"Malformed HH:MM:SS timestamp (must have 00-59 minutes/seconds): '{raw}'."
            )
        hours = int(match.group("hours"))
        minutes = int(match.group("minutes"))
        seconds = int(match.group("seconds"))
        frac_str = match.group("frac") or ""
        frac_ms = int(frac_str.ljust(3, "0")) if frac_str else 0
        return ((hours * 3600) + (minutes * 60) + seconds) * 1000 + frac_ms

    if text.count(":") == 1:
        match = _MMSS_RE.match(text)
        if not match:
            raise TimestampParseError(
                f"Malformed MM:SS timestamp (>=2-digit min, 00-59 sec required): '{raw}'."
            )
        minutes = int(match.group("minutes"))
        seconds = int(match.group("seconds"))
        frac_str = match.group("frac") or ""
        frac_ms = int(frac_str.ljust(3, "0")) if frac_str else 0
        return ((minutes * 60) + seconds) * 1000 + frac_ms

    raise TimestampParseError(
        f"Unrecognized timestamp format (expected MM:SS or HH:MM:SS, never bare ms): '{raw}'."
    )


def format_ms_to_mmss(ms: int, *, include_ms: bool = False) -> str:
    """Format non-negative integer milliseconds as `MM:SS` (or `HH:MM:SS` if >= 1 hour)."""
    if ms < 0:
        raise ValueError(f"ms must be non-negative, got {ms}.")
    total_seconds, rem_ms = divmod(ms, 1000)
    hours, rem_sec = divmod(total_seconds, 3600)
    minutes, seconds = divmod(rem_sec, 60)
    if hours > 0:
        base = f"{hours:02d}:{minutes:02d}:{seconds:02d}"
    else:
        base = f"{minutes:02d}:{seconds:02d}"
    if include_ms:
        return f"{base}.{rem_ms:03d}"
    return base


def parse_and_validate_range(
    start_raw: str,
    end_raw: str,
    *,
    clip_offset_ms: int,
    clip_duration_ms: int,
    source_duration_ms: int,
    tolerance_ms: int = 500,
) -> tuple[int, int]:
    """Parse clip-relative start/end strings, validate bounds, and map to source ms.

    Does NOT silently clamp out-of-window values; raises TimestampValidationError so
    callers quarantine invalid evidence honestly.
    """
    if clip_offset_ms < 0:
        raise TimestampValidationError(f"clip_offset_ms must be >= 0, got {clip_offset_ms}.")
    if clip_duration_ms <= 0:
        raise TimestampValidationError(f"clip_duration_ms must be > 0, got {clip_duration_ms}.")
    if source_duration_ms <= 0:
        raise TimestampValidationError(f"source_duration_ms must be > 0, got {source_duration_ms}.")

    rel_start_ms = parse_elapsed_timestamp_ms(start_raw)
    rel_end_ms = parse_elapsed_timestamp_ms(end_raw)

    if rel_end_ms < rel_start_ms:
        raise TimestampValidationError(
            f"Reversed timestamp range: start '{start_raw}' ({rel_start_ms} ms) > "
            f"end '{end_raw}' ({rel_end_ms} ms)."
        )
    if rel_start_ms > clip_duration_ms + tolerance_ms:
        raise TimestampValidationError(
            f"start '{start_raw}' ({rel_start_ms} ms) exceeds clip duration "
            f"({clip_duration_ms} ms + {tolerance_ms} ms tolerance)."
        )
    if rel_end_ms > clip_duration_ms + tolerance_ms:
        raise TimestampValidationError(
            f"end '{end_raw}' ({rel_end_ms} ms) exceeds clip duration "
            f"({clip_duration_ms} ms + {tolerance_ms} ms tolerance)."
        )

    src_start_ms = clip_offset_ms + rel_start_ms
    src_end_ms = clip_offset_ms + rel_end_ms

    if src_end_ms > source_duration_ms + tolerance_ms:
        raise TimestampValidationError(
            f"Mapped source end ({src_end_ms} ms = offset {clip_offset_ms} + {rel_end_ms}) "
            f"exceeds source duration ({source_duration_ms} ms + {tolerance_ms} ms tolerance)."
        )
    return src_start_ms, src_end_ms


def detect_and_replace_prose_timestamps(
    text: str,
    evidence_ids: list[str],
) -> tuple[str, list[str]]:
    """Replace raw clock strings inside prose with structured `[ev_id]` citation markers.

    Returns `(sanitized_text, replaced_tokens)`.
    """
    if not text:
        return text, []
    found = _PROSE_TS_RE.findall(text)
    if not found:
        return text, []
    if not evidence_ids:
        return text, found
    marker = " ".join(f"[{eid}]" for eid in evidence_ids[:2])
    sanitized = _PROSE_TS_RE.sub(marker, text)
    return sanitized, found
