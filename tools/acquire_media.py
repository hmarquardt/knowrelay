"""Acquire authorized Wikimedia Commons source media and compute hashes/ffprobe metadata.

Downloaded binaries and derivatives remain strictly inside git-ignored media/raw/ and
media/derivatives/. Never commits media files.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "media" / "raw"
DERIVATIVES_DIR = ROOT / "media" / "derivatives"
USER_AGENT = "KnowRelay-Phase0-Research/0.1 (https://github.com/hmarquardt/knowrelay)"

DEFAULT_URL = "https://upload.wikimedia.org/wikipedia/commons/f/fa/Enxertia_por_garfagem.webm"
DEFAULT_OUTPUT = RAW_DIR / "enxertia_por_garfagem.webm"
DEFAULT_EXPECTED_SHA1 = "763f9391afe66e50dfa4bde62adc56fa4e0490c4"


def compute_hashes(path: Path) -> tuple[str, str]:
    sha1 = hashlib.sha1()
    sha256 = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            sha1.update(chunk)
            sha256.update(chunk)
    return sha1.hexdigest(), sha256.hexdigest()


def run_ffprobe(path: Path) -> dict[str, object]:
    proc = subprocess.run(
        [
            "ffprobe",
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            str(path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(proc.stdout)


def summarize_ffprobe(probe: dict[str, object]) -> dict[str, object]:
    fmt = probe.get("format", {})
    streams = probe.get("streams", [])
    summary_streams = []
    for s in streams:
        if not isinstance(s, dict):
            continue
        summary_streams.append(
            {
                "index": s.get("index"),
                "codec_type": s.get("codec_type"),
                "codec_name": s.get("codec_name"),
                "width": s.get("width"),
                "height": s.get("height"),
                "r_frame_rate": s.get("r_frame_rate"),
                "avg_frame_rate": s.get("avg_frame_rate"),
                "sample_rate": s.get("sample_rate"),
                "channels": s.get("channels"),
                "channel_layout": s.get("channel_layout"),
                "duration": s.get("duration"),
            }
        )
    return {
        "format_name": fmt.get("format_name"),
        "format_long_name": fmt.get("format_long_name"),
        "duration": fmt.get("duration"),
        "size": fmt.get("size"),
        "bit_rate": fmt.get("bit_rate"),
        "tags": fmt.get("tags", {}),
        "streams": summary_streams,
    }


def download_file(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=120) as resp, dest.open("wb") as out:
        for chunk in iter(lambda: resp.read(256 * 1024), b""):
            out.write(chunk)


def rel_to_root(path: Path) -> str:
    return path.resolve().relative_to(ROOT).as_posix()


def extract_contact_sheet(video_path: Path, out_path: Path) -> str:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(video_path),
        "-vf",
        "fps=1/10,scale=320:-1,tile=5x5",
        "-frames:v",
        "1",
        str(out_path),
    ]
    subprocess.run(cmd, check=True, capture_output=True, text=True)
    return " ".join(cmd).replace(str(ROOT) + "/", "")


def extract_clip(
    video_path: Path,
    out_path: Path,
    start_seconds: float,
    end_seconds: float,
    crop: str | None = None,
) -> tuple[str, str]:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    duration = round(end_seconds - start_seconds, 3)
    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{start_seconds:.3f}",
        "-i",
        str(video_path),
        "-t",
        f"{duration:.3f}",
    ]
    if crop:
        cmd.extend(["-vf", f"crop={crop}"])
    cmd.extend(
        [
            "-c:v",
            "libvpx-vp9",
            "-crf",
            "32",
            "-b:v",
            "0",
            "-c:a",
            "libopus",
            "-b:a",
            "64k",
            str(out_path),
        ]
    )
    subprocess.run(cmd, check=True, capture_output=True, text=True)
    _, sha256 = compute_hashes(out_path)
    return " ".join(cmd).replace(str(ROOT) + "/", ""), sha256


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default=DEFAULT_URL)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--expected-sha1", default=DEFAULT_EXPECTED_SHA1)
    parser.add_argument("--contact-sheet", type=Path, default=None)
    parser.add_argument("--clip-start", type=float, default=None)
    parser.add_argument("--clip-end", type=float, default=None)
    parser.add_argument("--clip-output", type=Path, default=None)
    parser.add_argument(
        "--crop",
        type=str,
        default=None,
        help="Optional ffmpeg crop geometry w:h:x:y (e.g. 480:540:240:0).",
    )
    parser.add_argument("--skip-download", action="store_true")
    args = parser.parse_args()

    dest: Path = args.output.resolve()
    if not args.skip_download and not dest.is_file():
        print(f"Downloading {args.url} -> {rel_to_root(dest)} ...")
        download_file(args.url, dest)
    elif dest.is_file():
        print(f"Using existing local file: {rel_to_root(dest)}")

    sha1, sha256 = compute_hashes(dest)
    size_bytes = dest.stat().st_size
    sha1_ok = (sha1 == args.expected_sha1) if args.expected_sha1 else False
    if args.expected_sha1 and not sha1_ok:
        raise SystemExit(
            f"SHA-1 mismatch! Expected {args.expected_sha1}, got {sha1}."
        )

    probe = run_ffprobe(dest)
    summary = summarize_ffprobe(probe)

    result: dict[str, object] = {
        "local_relative_path": rel_to_root(dest),
        "size_bytes": size_bytes,
        "sha1": sha1,
        "sha1_expected": args.expected_sha1,
        "sha1_verified": sha1_ok,
        "sha256": sha256,
        "ffprobe_summary": summary,
    }

    if args.contact_sheet:
        cs_path = args.contact_sheet.resolve()
        cmd_str = extract_contact_sheet(dest, cs_path)
        _, cs_sha256 = compute_hashes(cs_path)
        result["contact_sheet"] = {
            "local_relative_path": rel_to_root(cs_path),
            "ffmpeg_command": cmd_str,
            "sha256": cs_sha256,
        }

    if args.clip_start is not None and args.clip_end is not None and args.clip_output:
        clip_path = args.clip_output.resolve()
        cmd_str, clip_sha256 = extract_clip(
            dest,
            clip_path,
            args.clip_start,
            args.clip_end,
            crop=args.crop,
        )
        clip_probe = summarize_ffprobe(run_ffprobe(clip_path))
        result["clip"] = {
            "local_relative_path": rel_to_root(clip_path),
            "original_start_ms": int(round(args.clip_start * 1000)),
            "original_end_ms": int(round(args.clip_end * 1000)),
            "duration_seconds": float(clip_probe["duration"] or (args.clip_end - args.clip_start)),
            "size_bytes": clip_path.stat().st_size,
            "ffmpeg_command": cmd_str,
            "sha256": clip_sha256,
        }

    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
