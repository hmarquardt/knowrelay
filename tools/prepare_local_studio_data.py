"""Project real local Phase 1/2 KnowledgePackages into git-ignored studio views (Phase 2).

Never calls any paid API and never writes real Phase 1 outputs into app/dist/ or Git.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from knowrelay_core.app_contract import build_app_package_view
from knowrelay_core.models import KnowledgePackage

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "reports" / "local" / "phase2" / "studio-views"

LOCAL_PACKAGES: list[tuple[str, Path]] = [
    ("pottery-p1-seq", ROOT / "reports" / "local" / "phase1" / "pottery_seq.package.json"),
    (
        "enxertia-p1-full-segmented-v2",
        ROOT / "reports" / "local" / "phase2" / "graft_full_seg_v2.package.json",
    ),
    ("origami-p1-multivideo", ROOT / "reports" / "local" / "phase1" / "origami_mv.package.json"),
    (
        "origami-p3-part1-full",
        ROOT / "reports" / "local" / "phase3" / "origami_part1_full.package.json",
    ),
]


def _ensure_playable_webm(
    src: Path,
    dest: Path,
    duration_seconds: float,
) -> None:
    if dest.is_file():
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        "0",
        "-i",
        str(src),
        "-t",
        f"{duration_seconds:.3f}",
        "-vf",
        "scale=960:-2",
        "-c:v",
        "libvpx-vp9",
        "-crf",
        "34",
        "-b:v",
        "0",
        "-cpu-used",
        "5",
        "-row-mt",
        "1",
        "-c:a",
        "libopus",
        "-b:a",
        "64k",
        str(dest),
    ]
    subprocess.run(cmd, check=True, capture_output=True, text=True)


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    index_entries: list[dict[str, object]] = []

    for expected_id, pkg_path in LOCAL_PACKAGES:
        if not pkg_path.is_file():
            raise SystemExit(f"Missing local package: {pkg_path}")
        pkg = KnowledgePackage.model_validate_json(pkg_path.read_text(encoding="utf-8"))
        view = build_app_package_view(pkg)
        out_path = OUT_DIR / f"{view.package_id}.view.json"
        out_path.write_text(view.model_dump_json(indent=2) + "\n", encoding="utf-8")
        index_entries.append(
            {
                "package_id": view.package_id,
                "expected_id": expected_id,
                "schema_version": view.schema_version,
                "source_kind": "local_phase1_evaluation",
                "title": view.title.model_dump(mode="json"),
                "description": view.description.model_dump(mode="json"),
                "languages": [lg.model_dump(mode="json") for lg in view.languages],
                "source_media_count": len(view.source_media),
                "action_count": len(view.procedure_outline),
                "evidence_count": len(view.evidence_explorer),
                "uncertainty_count": len(view.uncertainties),
                "conflict_count": len(view.conflicts),
                "review_status": view.review_summary.overall_status,
                "claim_epistemic_counts": view.review_summary.claim_epistemic_counts,
            }
        )
        print(f"Wrote {out_path.relative_to(ROOT)}")

    (OUT_DIR / "index.json").write_text(
        json.dumps({"packages": index_entries}, indent=2) + "\n",
        encoding="utf-8",
    )

    # Transcode Chromium-playable source-aligned Origami previews locally (offset=0!).
    _ensure_playable_webm(
        ROOT / "media" / "raw" / "hexagonal_origami_box_part_1.ogv",
        ROOT / "media" / "derivatives" / "hexagonal_origami_box_part_1" / "playable_000_135.webm",
        135.0,
    )
    _ensure_playable_webm(
        ROOT / "media" / "raw" / "hexagonal_origami_box_part_2.ogv",
        ROOT / "media" / "derivatives" / "hexagonal_origami_box_part_2" / "playable_000_065.webm",
        65.0,
    )
    print("Prepared local studio views and Chromium-playable Origami .webm previews.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
