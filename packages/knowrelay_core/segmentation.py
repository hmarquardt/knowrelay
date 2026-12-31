"""Configurable offline video segmentation and safe pillarbox detection (Phase 1B)."""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
from dataclasses import asdict, dataclass
from pathlib import Path

from knowrelay_core.manifest import DerivativeRecord

_CROP_RE = re.compile(r"crop=(\d+):(\d+):(\d+):(\d+)")


@dataclass(frozen=True)
class SegmentPlan:
    clip_id: str
    media_id: str
    index: int
    original_start_ms: int
    original_end_ms: int
    duration_seconds: float
    crop_filter: str | None = None
    fps: float = 1.0

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


def compute_safe_union_crop(
    boxes: list[tuple[int, int, int, int]],
    frame_width: int,
    frame_height: int,
    *,
    min_trim_ratio: float = 0.15,
) -> str | None:
    """Compute a safe even-aligned union bounding box across detected crop boxes.

    Prevents slicing wide title cards or credits by taking the widest/tallest envelope.
    Returns None if active content already covers >= (1 - min_trim_ratio) of frame width.
    """
    if not boxes or frame_width <= 0 or frame_height <= 0:
        return None
    min_x = max(0, min(x for _, _, x, _ in boxes))
    min_y = max(0, min(y for _, _, _, y in boxes))
    max_x = min(frame_width, max(x + w for w, _, x, _ in boxes))
    max_y = min(frame_height, max(y + h for _, h, _, y in boxes))

    # Round outward to even pixel coordinates for codec safety.
    x0 = min_x - (min_x % 2)
    y0 = min_y - (min_y % 2)
    x1 = min(frame_width, max_x + (max_x % 2))
    y1 = min(frame_height, max_y + (max_y % 2))
    width = x1 - x0
    height = y1 - y0
    if width <= 0 or height <= 0:
        return None
    # Only crop when genuine horizontal/vertical letterboxing trims at least min_trim_ratio.
    if width >= frame_width * (1.0 - min_trim_ratio) and height >= frame_height * (
        1.0 - min_trim_ratio
    ):
        return None
    return f"{width}:{height}:{x0}:{y0}"


def detect_safe_pillarbox_crop(
    video_path: Path,
    duration_seconds: float,
    frame_width: int,
    frame_height: int,
    *,
    sample_count: int = 5,
    sample_seconds: float = 2.0,
) -> str | None:
    """Sample ffmpeg cropdetect across the video and return a union crop or None."""
    if duration_seconds <= 0 or sample_count <= 0:
        return None
    step = duration_seconds / (sample_count + 1)
    boxes: list[tuple[int, int, int, int]] = []
    for i in range(1, sample_count + 1):
        ts = max(0.0, min(duration_seconds - 1.0, i * step))
        proc = subprocess.run(
            [
                "ffmpeg",
                "-hide_banner",
                "-ss",
                f"{ts:.2f}",
                "-t",
                f"{sample_seconds:.2f}",
                "-i",
                str(video_path),
                "-vf",
                "cropdetect=24:16:0",
                "-f",
                "null",
                "-",
            ],
            capture_output=True,
            text=True,
            check=False,
        )
        for m in _CROP_RE.finditer(proc.stderr):
            w, h, x, y = (int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4)))
            if w > 0 and h > 0:
                boxes.append((w, h, x, y))
    return compute_safe_union_crop(boxes, frame_width, frame_height)


def plan_segments(
    media_id: str,
    duration_seconds: float,
    *,
    window_seconds: float = 55.0,
    overlap_seconds: float = 10.0,
    min_tail_seconds: float = 15.0,
    start_seconds: float = 0.0,
    end_seconds: float | None = None,
    crop_filter: str | None = None,
    fps: float = 1.0,
) -> list[SegmentPlan]:
    """Deterministically partition a media range into overlapping analysis windows."""
    if duration_seconds <= 0:
        raise ValueError("duration_seconds must be positive.")
    if window_seconds <= 0:
        raise ValueError("window_seconds must be positive.")
    if overlap_seconds < 0 or overlap_seconds >= window_seconds:
        raise ValueError("overlap_seconds must satisfy 0 <= overlap_seconds < window_seconds.")
    range_start = max(0.0, start_seconds)
    range_end = duration_seconds if end_seconds is None else min(duration_seconds, end_seconds)
    if range_end <= range_start:
        raise ValueError("end_seconds must exceed start_seconds.")

    clean_media = re.sub(r"[^a-z0-9_-]+", "_", media_id.lower()).strip("_-")
    stride = window_seconds - overlap_seconds
    raw_windows: list[tuple[float, float]] = []
    cur = range_start
    while cur < range_end:
        win_end = min(range_end, cur + window_seconds)
        raw_windows.append((cur, win_end))
        if win_end >= range_end:
            break
        cur += stride

    # Merge tiny tail window into predecessor if within a tolerable window stretch.
    if len(raw_windows) >= 2:
        prev_start, prev_end = raw_windows[-2]
        last_start, last_end = raw_windows[-1]
        if (last_end - prev_end) < min_tail_seconds:
            raw_windows[-2] = (prev_start, last_end)
            raw_windows.pop()

    plans: list[SegmentPlan] = []
    for idx, (s, e) in enumerate(raw_windows, 1):
        s_ms = int(round(s * 1000))
        e_ms = int(round(e * 1000))
        clip_id = f"{clean_media}_seg{idx:02d}_{s_ms:06d}_{e_ms:06d}"
        plans.append(
            SegmentPlan(
                clip_id=clip_id,
                media_id=clean_media,
                index=idx,
                original_start_ms=s_ms,
                original_end_ms=e_ms,
                duration_seconds=round((e_ms - s_ms) / 1000.0, 3),
                crop_filter=crop_filter,
                fps=fps,
            )
        )
    return plans


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _probe_duration(path: Path) -> float:
    proc = subprocess.run(
        [
            "ffprobe",
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    fmt = json.loads(proc.stdout).get("format", {})
    return float(fmt.get("duration", 0.0))


def materialize_segment(
    source_path: Path,
    plan: SegmentPlan,
    out_dir: Path,
    *,
    repo_root: Path,
    overwrite: bool = False,
) -> DerivativeRecord:
    """Extract/transcode a segment plan to VP9/Opus `.webm` and return a DerivativeRecord."""
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{plan.clip_id}.webm"
    start_s = plan.original_start_ms / 1000.0
    dur_s = plan.duration_seconds

    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{start_s:.3f}",
        "-i",
        str(source_path),
        "-t",
        f"{dur_s:.3f}",
    ]
    if plan.crop_filter:
        cmd.extend(["-vf", f"crop={plan.crop_filter}"])
    cmd.extend(
        [
            "-c:v",
            "libvpx-vp9",
            "-crf",
            "32",
            "-b:v",
            "0",
            "-cpu-used",
            "4",
            "-row-mt",
            "1",
            "-c:a",
            "libopus",
            "-b:a",
            "64k",
            str(out_path),
        ]
    )
    if overwrite or not out_path.is_file():
        subprocess.run(cmd, check=True, capture_output=True, text=True)

    actual_dur = _probe_duration(out_path)
    sha256 = _sha256_file(out_path)
    rel = out_path.resolve().relative_to(repo_root.resolve()).as_posix()
    cmd_rel = " ".join(cmd).replace(str(repo_root.resolve()) + "/", "")
    return DerivativeRecord(
        derivative_id=plan.clip_id,
        purpose=(
            f"Segmented analysis window {plan.index} ({plan.original_start_ms}–"
            f"{plan.original_end_ms} ms"
            + (f", crop={plan.crop_filter}" if plan.crop_filter else "")
            + f", fps={plan.fps})."
        ),
        local_relative_path=rel,
        ffmpeg_command=cmd_rel,
        original_start_ms=plan.original_start_ms,
        original_end_ms=plan.original_end_ms,
        duration_seconds=round(actual_dur if actual_dur > 0 else dur_s, 3),
        sha256=sha256,
        committed_to_git=False,
    )
