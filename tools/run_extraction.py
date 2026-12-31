"""Fail-closed extraction CLI and dry-run cost estimator for KnowRelay.

IMPORTANT: Never reads or injects evaluation/frozen_observational_reference.v1.json
into extraction prompts.
"""

from __future__ import annotations

import argparse
import json
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

import jsonschema
from knowrelay_core.budget import (
    MODEL_RATES_USD_PER_1M,
    AuthorizationRequiredError,
    BudgetExceededError,
    BudgetGuard,
    BudgetLedger,
)
from knowrelay_core.manifest import MediaManifest
from knowrelay_core.models import InferenceRunProvenance
from knowrelay_core.providers import (
    GeminiDirectProvider,
    check_credential_readiness,
    load_local_env,
)
from knowrelay_core.wire import compile_draft_to_knowledge_package

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_LEDGER = ROOT / "reports" / "local" / "budget-ledger.json"
PROMPT_VERSION = "phase0-extract-v2"

EXTRACTION_PROMPT_TEMPLATE = """You are KnowRelay's multimodal procedural knowledge extractor.

Analyze the attached demonstration video (both visual frames and audio speech) carefully.
Output a strict JSON object matching the provided schema.

Mandatory fidelity rules:
1. Shared multilingual node IDs: Keep source-language ({source_language}) text side by side
   with English ({target_language}) literal AND technical interpretations on EVERY stage,
   action, condition, decision branch, and error recovery node.
   - Use short lowercase snake_case IDs (e.g., stage_01_ingles_simples, act_01_cut, ev_01_cut).
   - Ensure every action's `stage_id` matches a stage's `stage_id`, and every `evidence_ids`,
     `uncertainty_ids`, `depends_on_action_id`, and `related_node_ids` reference actually exists.
2. Source-language preservation: Record verbatim {source_language} spoken excerpts in
   `source_excerpt` ONLY when clearly audible. If audio is indistinct or overlapped, set
   `source_excerpt` to null or note ambiguity explicitly in `uncertainties`. NEVER fabricate
   quotations or put words in the instructor's mouth.
3. Literal vs technical translation: Explicitly separate `english_literal` (close phrasing),
   `english_technical` (accurate horticultural/domain meaning), `visual_context_notes` (what the
   camera actually shows), and `ambiguities`.
4. Epistemic honesty: Classify every action and evidence item accurately:
   - "observed_action": directly visible on screen
   - "spoken_instruction": directly stated in audio
   - "model_inference": inferred tacit detail, rationale, or causal link not explicitly stated
   - Do NOT use "independently_verified_fact" (no external verification source is attached).
5. Capture procedural structure thoroughly:
   - Identify every distinct grafting technique shown in the attached clip/video, its
     distinguishing cut geometry, tool use, decision rationale, alternatives, and Q&A.
   - Capture observable starting/completion conditions, dependencies, and common errors or
     recovery/prevention advice when actually supported by the footage.
   - Record key {source_language} domain terms in `terminology` with literal and technical
     English equivalents and visual context.
6. Explicit uncertainty: Record fast/occluded cuts, low visual detail, overlapping student speech,
   unspoken tacit angles/pressure/dimensions, and unanswered questions in `uncertainties`.
7. Timestamps: Record exact `start_ms` and `end_ms` in milliseconds relative to the START of the
   attached video file (0 = beginning of the attached video).
"""


def main() -> int:
    load_local_env(ROOT)

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--clip-id", type=str, help="Derivative clip ID from the manifest.")
    group.add_argument("--full-video", action="store_true", help="Analyze the full source video.")
    parser.add_argument(
        "--model",
        default="gemini-3.8-flash",
        choices=sorted(MODEL_RATES_USD_PER_1M.keys()),
    )
    parser.add_argument("--media-resolution", default="high", choices=["low", "high"])
    parser.add_argument("--fps", type=float, default=1.0)
    parser.add_argument("--max-output-tokens", type=int, default=16384)
    parser.add_argument("--source-language", default="pt-BR")
    parser.add_argument("--target-language", default="en")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--authorize-spend-usd",
        type=float,
        default=0.0,
        help="Explicit authorized cumulative spending ceiling in USD (fail-closed default 0.0).",
    )
    parser.add_argument("--max-requests", type=int, default=6)
    parser.add_argument("--max-retries", type=int, default=1)
    parser.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER)
    parser.add_argument("--output-prefix", type=Path, default=None)
    parser.add_argument("--package-id", type=str, default=None)
    args = parser.parse_args()

    manifest = MediaManifest.model_validate_json(args.manifest.read_text(encoding="utf-8"))

    clip_offset_ms = 0
    derivative_clip_id: str | None = None
    if args.full_video:
        if not manifest.local_relative_path or not manifest.duration_seconds:
            raise SystemExit("Manifest does not reference a downloaded local full video.")
        target_path = ROOT / manifest.local_relative_path
        duration_seconds = manifest.duration_seconds
        target_label = f"full:{manifest.asset_id}"
        mime_type = manifest.mime_type
    else:
        matches = [d for d in manifest.derivatives if d.derivative_id == args.clip_id]
        if not matches:
            available = [d.derivative_id for d in manifest.derivatives]
            raise SystemExit(
                f"Clip '{args.clip_id}' not found in manifest. Available: {available}"
            )
        deriv = matches[0]
        target_path = ROOT / deriv.local_relative_path
        duration_seconds = deriv.duration_seconds
        clip_offset_ms = deriv.original_start_ms
        derivative_clip_id = deriv.derivative_id
        target_label = f"clip:{deriv.derivative_id}"
        mime_type = "video/webm" if target_path.suffix == ".webm" else "video/mp4"

    provider = GeminiDirectProvider()
    estimate = provider.estimate_cost(
        duration_seconds=duration_seconds,
        model_id=args.model,
        media_resolution=args.media_resolution,
        fps=args.fps,
        expected_output_tokens=args.max_output_tokens,
    )
    creds = check_credential_readiness()
    ledger = BudgetLedger(args.ledger)

    summary = {
        "mode": "dry_run" if args.dry_run else "live",
        "target": target_label,
        "clip_offset_ms": clip_offset_ms,
        "local_file_exists": target_path.is_file(),
        "credential_readiness": {
            "gemini_api_key_available": creds.gemini_api_key_available,
            "openrouter_api_key_available": creds.openrouter_api_key_available,
        },
        "budget": {
            "authorized_ceiling_usd": args.authorize_spend_usd,
            "recommended_phase0_ceiling_usd": 2.00,
            "current_cumulative_spend_usd": ledger.cumulative_spend_usd,
            "current_request_count": ledger.request_count,
            "max_requests": args.max_requests,
            "projected_cumulative_spend_usd": round(
                ledger.cumulative_spend_usd + estimate.total_estimated_cost_usd, 6
            ),
        },
        "cost_estimate_conservative_worst_case_output": estimate.to_dict(),
    }

    if args.dry_run:
        print(json.dumps(summary, indent=2))
        return 0

    guard = BudgetGuard(
        authorized_ceiling_usd=args.authorize_spend_usd,
        max_requests=args.max_requests,
        ledger=ledger,
    )
    try:
        guard.check_preflight(estimate.total_estimated_cost_usd)
    except (AuthorizationRequiredError, BudgetExceededError) as exc:
        print(f"BLOCKED: {exc}", file=sys.stderr)
        return 2

    if not creds.gemini_api_key_available:
        print(
            "BLOCKED: GEMINI_API_KEY is not available in environment. "
            "No inference request was sent.",
            file=sys.stderr,
        )
        return 3

    if not target_path.is_file():
        print(f"BLOCKED: Local media file not found: {target_path}", file=sys.stderr)
        return 4

    run_id = f"extract-{uuid.uuid4().hex[:12]}"
    prompt = EXTRACTION_PROMPT_TEMPLATE.format(
        source_language=args.source_language,
        target_language=args.target_language,
    )
    result = provider.extract_draft_package(
        video_path=target_path,
        mime_type=mime_type,
        prompt=prompt,
        model_id=args.model,
        media_resolution=args.media_resolution,
        fps=args.fps,
        duration_seconds=duration_seconds,
        budget_guard=guard,
        run_id=run_id,
        max_output_tokens=args.max_output_tokens,
        max_retries=args.max_retries,
    )

    run_prov = InferenceRunProvenance(
        run_id=run_id,
        provider="gemini_direct",
        model_id=result.model_id,
        prompt_version=PROMPT_VERSION,
        video_fps=args.fps,
        media_resolution=args.media_resolution,
        input_tokens=result.input_tokens,
        output_tokens=result.output_tokens,
        thinking_tokens=result.thinking_tokens,
        estimated_cost_usd=result.conservative_cost_usd,
        latency_ms=result.latency_ms,
        timestamp_utc=datetime.now(timezone.utc).isoformat(),
        verified_against_ground_truth=False,
    )
    pkg_id = args.package_id or f"{manifest.asset_id}-{derivative_clip_id or 'full'}-{run_id}"
    pkg, audit = compile_draft_to_knowledge_package(
        result.draft,
        manifest,
        run_prov,
        package_id=pkg_id,
        clip_offset_ms=clip_offset_ms,
        derivative_clip_id=derivative_clip_id,
        source_language_override=args.source_language,
        target_language_override=args.target_language,
    )

    # Validate compiled output against exported Draft 2020-12 JSON Schema.
    schema = json.loads(
        (ROOT / "schemas" / "knowledge-package.v1.schema.json").read_text(encoding="utf-8")
    )
    jsonschema.validate(instance=pkg.model_dump(mode="json"), schema=schema)

    prefix = args.output_prefix or (ROOT / "reports" / "local" / run_id)
    prefix.parent.mkdir(parents=True, exist_ok=True)
    raw_path = Path(f"{prefix}.raw.json")
    pkg_path = Path(f"{prefix}.package.json")
    audit_path = Path(f"{prefix}.audit.json")
    raw_path.write_text(result.raw_wire_json + "\n", encoding="utf-8")
    pkg_path.write_text(pkg.model_dump_json(indent=2) + "\n", encoding="utf-8")
    audit_path.write_text(audit.model_dump_json(indent=2) + "\n", encoding="utf-8")

    print(
        json.dumps(
            {
                "run_id": run_id,
                "target": target_label,
                "clip_offset_ms": clip_offset_ms,
                "model_id": result.model_id,
                "fps": args.fps,
                "media_resolution": args.media_resolution,
                "attempts": result.attempts,
                "usage_metadata": result.usage_metadata_raw,
                "conservative_cost_usd_jan2027_rate": result.conservative_cost_usd,
                "active_rate_cost_usd_dec2026_rate": result.active_rate_cost_usd,
                "cumulative_conservative_spend_usd": ledger.cumulative_spend_usd,
                "cumulative_requests": ledger.request_count,
                "latency_ms": result.latency_ms,
                "stages": len(pkg.stages),
                "actions": len(pkg.actions),
                "evidence": len(pkg.evidence),
                "terminology": len(pkg.terminology),
                "uncertainties": len(pkg.uncertainties),
                "audit_dropped_refs": len(audit.dropped_references),
                "audit_clamped_timestamps": len(audit.clamped_timestamps),
                "audit_downgraded_claims": len(audit.downgraded_verified_claims),
                "audit_broken_cycles": len(audit.broken_dependency_cycles),
                "outputs": {
                    "raw": str(raw_path),
                    "package": str(pkg_path),
                    "audit": str(audit_path),
                },
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
