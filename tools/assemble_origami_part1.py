"""Deterministically assemble the full Origami Part 1 package from cached windows.

Combines:
- Phase 3 cached 00:00–00:35 (`seg01_000000_035000`)
- Phase 3 cached 00:30–01:25 (`seg01_030000_085000`)
- Phase 1 cached 01:15–02:05 (`seg02_075000_125000` — reused at $0.00 to avoid safety retry)
- All Phase 3 tail windows (`115:715.4`) found in cache / `origami_part1_tail.package.json`

Validates against `schemas/knowledge-package.v1.schema.json`.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import jsonschema
from knowrelay_core.assembly import WindowExtractionInput, assemble_window_packages
from knowrelay_core.manifest import MediaManifest
from knowrelay_core.models import InferenceRunProvenance, KnowledgePackage
from knowrelay_core.prompts import PROMPT_VERSION
from knowrelay_core.segmentation import plan_segments
from knowrelay_core.wire import ExtractedDraftPackage, compile_draft_to_knowledge_package

ROOT = Path(__file__).resolve().parents[1]
MANIFEST_PATH = ROOT / "media" / "manifests" / "hexagonal_origami_box_part_1.manifest.json"
CACHE_DIR = ROOT / "reports" / "local" / "phase1" / "cache"
TAIL_PKG_PATH = ROOT / "reports" / "local" / "phase3" / "origami_part1_tail.package.json"
TAIL_AUDIT_PATH = ROOT / "reports" / "local" / "phase3" / "origami_part1_tail.audit.json"
OUT_PKG = ROOT / "reports" / "local" / "phase3" / "origami_part1_full.package.json"
OUT_AUDIT = ROOT / "reports" / "local" / "phase3" / "origami_part1_full.audit.json"

# Verified run_ids in reports/local/phase1/cache/
HEAD_RUN_SPECS = [
    ("p1seg-5fd5f41c", "hexagonal_origami_box_part_1_seg01_000000_035000", 0, 35000),
    ("p1seg-8497f329", "hexagonal_origami_box_part_1_seg01_030000_085000", 30000, 85000),
    ("p1seg-616e0662", "hexagonal_origami_box_part_1_seg02_075000_125000", 75000, 125000),
]


def _find_cache_by_run_id(run_id: str) -> dict[str, object]:
    for p in CACHE_DIR.glob("*.json"):
        data = json.loads(p.read_text(encoding="utf-8"))
        if data.get("run_id") == run_id:
            return data
    raise FileNotFoundError(f"Cached window for run_id={run_id} not found in {CACHE_DIR}")


def main() -> int:
    manifest = MediaManifest.model_validate_json(MANIFEST_PATH.read_text(encoding="utf-8"))
    windows: list[WindowExtractionInput] = []
    window_audits: list[dict[str, object]] = []
    skipped_windows: list[dict[str, object]] = []

    for idx, (run_id, clip_id, start_ms, end_ms) in enumerate(HEAD_RUN_SPECS, start=1):
        cached = _find_cache_by_run_id(run_id)
        draft = ExtractedDraftPackage.model_validate_json(str(cached["raw_wire_json"]))
        dur_ms = end_ms - start_ms
        prov = InferenceRunProvenance(
            run_id=str(cached["run_id"]),
            provider="gemini_direct",
            model_id=str(cached["model_id"]),
            prompt_version=str(cached.get("prompt_version", PROMPT_VERSION)),
            video_fps=1.0,
            media_resolution="high",
            input_tokens=int(cached["input_tokens"]),
            output_tokens=int(cached["output_tokens"]),
            thinking_tokens=int(cached["thinking_tokens"]),
            estimated_cost_usd=float(cached["conservative_cost_usd"]),
            latency_ms=int(cached["latency_ms"]),
            timestamp_utc=datetime.now(timezone.utc).isoformat(),
            verified_against_ground_truth=False,
        )
        w_pkg, c_audit = compile_draft_to_knowledge_package(
            draft,
            manifest,
            prov,
            package_id=f"origami-p3-head-{idx:02d}",
            clip_offset_ms=start_ms,
            clip_duration_ms=dur_ms,
            derivative_clip_id=clip_id,
            window_id=clip_id,
            source_language_override="en",
            target_language_override="en",
        )
        windows.append(
            WindowExtractionInput(
                window_id=clip_id,
                package=w_pkg,
                clip_offset_ms=start_ms,
                clip_duration_ms=dur_ms,
                media_id=w_pkg.source_media[0].media_id,
                derivative_clip_id=clip_id,
            )
        )
        window_audits.append(c_audit.model_dump())

    # Include assembled tail package (115s–715.4s)
    tail_pkg = KnowledgePackage.model_validate_json(TAIL_PKG_PATH.read_text(encoding="utf-8"))
    if TAIL_AUDIT_PATH.is_file():
        tail_audit = json.loads(TAIL_AUDIT_PATH.read_text(encoding="utf-8"))
        for ws in tail_audit.get("window_summaries", []):
            if ws.get("skipped_reason"):
                skipped_windows.append(ws)
    # Place windows in chronological order (head 0–125s first, then tail 115–715.4s)
    tail_input = WindowExtractionInput(
        window_id="origami_part1_tail_assembled",
        package=tail_pkg,
        clip_offset_ms=0,
        clip_duration_ms=int(round((manifest.duration_seconds or 715.4) * 1000)),
        media_id=manifest.asset_id,
        derivative_clip_id="origami_part1_tail_115_715",
    )
    windows.append(tail_input)

    assembled, a_audit = assemble_window_packages(
        windows,
        package_id="origami-p3-part1-full",
        overlap_seconds=10.0,
        canonical_source_language="en",
    )

    # Sort actions chronologically by earliest evidence timestamp so learner steps flow
    # strictly forward (00:20 → 11:54) even when merging pre-assembled head & tail packages.
    ev_start_map = {e.evidence_id: e.start_ms for e in assembled.evidence}

    def _action_sort_key(a) -> tuple[int, str]:
        starts = [ev_start_map[eid] for eid in a.evidence_ids if eid in ev_start_map]
        return (min(starts) if starts else 999_999_999, a.action_id)

    assembled.actions.sort(key=_action_sort_key)
    action_earliest = {a.action_id: _action_sort_key(a)[0] for a in assembled.actions}
    for st in assembled.stages:
        st.action_ids.sort(key=lambda aid: action_earliest.get(aid, 999_999_999))
    assembled.stages.sort(
        key=lambda st: min(
            (action_earliest.get(aid, 999_999_999) for aid in st.action_ids),
            default=999_999_999,
        )
    )
    for idx, st in enumerate(assembled.stages, start=1):
        st.order = idx

    # Validate against canonical exported schema
    schema = json.loads(
        (ROOT / "schemas" / "knowledge-package.v1.schema.json").read_text(encoding="utf-8")
    )
    jsonschema.validate(instance=assembled.model_dump(mode="json"), schema=schema)

    OUT_PKG.parent.mkdir(parents=True, exist_ok=True)
    OUT_PKG.write_text(assembled.model_dump_json(indent=2) + "\n", encoding="utf-8")
    OUT_AUDIT.write_text(
        json.dumps(
            {
                "assembly_audit": a_audit.model_dump(),
                "head_window_audits": window_audits,
                "skipped_windows": skipped_windows,
                "planned_tail_windows": len(
                    plan_segments(
                        manifest.asset_id,
                        manifest.duration_seconds or 715.4,
                        window_seconds=55.0,
                        overlap_seconds=10.0,
                        min_tail_seconds=15.0,
                        start_seconds=115.0,
                        end_seconds=manifest.duration_seconds or 715.4,
                    )
                ),
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "package_id": assembled.package_id,
                "stages": len(assembled.stages),
                "actions": len(assembled.actions),
                "evidence": len(assembled.evidence),
                "quarantined": len(assembled.quarantined_evidence),
                "conflicts": len(assembled.conflicts),
                "uncertainties": len(assembled.uncertainties),
                "terminology": len(assembled.terminology),
                "skipped_windows": len(skipped_windows),
                "recovery_transitions": sum(len(a.recovery_transitions) for a in assembled.actions),
                "output": str(OUT_PKG.relative_to(ROOT)),
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
