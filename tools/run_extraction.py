"""Fail-closed extraction CLI and dry-run cost estimator for KnowRelay."""

from __future__ import annotations

import argparse
import json
import sys
import uuid
from pathlib import Path

from knowrelay_core.budget import (
    MODEL_RATES_USD_PER_1M,
    AuthorizationRequiredError,
    BudgetExceededError,
    BudgetGuard,
    BudgetLedger,
)
from knowrelay_core.manifest import MediaManifest
from knowrelay_core.providers import GeminiDirectProvider, check_credential_readiness

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_LEDGER = ROOT / "reports" / "local" / "budget-ledger.json"

EXTRACTION_PROMPT_TEMPLATE = """You are KnowRelay's multimodal procedural knowledge extractor.

Analyze the attached demonstration video carefully. Output a strict JSON object conforming
to KnowRelay KnowledgePackage schema_version "1.0.0".

Mandatory rules:
1. Keep source-language ({source_language}) text verbatim/side-by-side with target
   ({target_language}) translations on the SAME stable node IDs (stage_id, action_id,
   term_id, evidence_id, uncertainty_id). Do NOT duplicate the procedural graph per language.
2. Separate literal translation, technical meaning, visual context notes, and ambiguities.
3. Label epistemic_status honestly on every action and evidence item:
   - "observed_action" (directly visible)
   - "spoken_instruction" (directly audible)
   - "model_inference" (inferred tacit knowledge or causal link)
   - "independently_verified_fact" (ONLY if supported by an external verification_source)
4. NEVER fabricate quotations, expert testimony, or unspoken details.
5. Leave unanswered or ambiguous questions explicitly in `uncertainties` with
   resolution_status = "unresolved".
6. Record exact millisecond timestamps relative to the clip/video provided.
"""


def main() -> int:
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
    parser.add_argument("--source-language", default="pt-BR")
    parser.add_argument("--target-language", default="en")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--authorize-spend-usd",
        type=float,
        default=0.0,
        help="Explicit authorized cumulative spending ceiling in USD (fail-closed default 0.0).",
    )
    parser.add_argument("--max-requests", type=int, default=3)
    parser.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER)
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    manifest = MediaManifest.model_validate_json(args.manifest.read_text(encoding="utf-8"))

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
        target_label = f"clip:{deriv.derivative_id}"
        mime_type = "video/webm" if target_path.suffix == ".webm" else "video/mp4"

    provider = GeminiDirectProvider()
    estimate = provider.estimate_cost(
        duration_seconds=duration_seconds,
        model_id=args.model,
        media_resolution=args.media_resolution,
        fps=args.fps,
    )
    creds = check_credential_readiness()
    ledger = BudgetLedger(args.ledger)

    summary = {
        "mode": "dry_run" if args.dry_run else "live",
        "target": target_label,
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
            "fits_under_recommended_2usd_ceiling": (
                ledger.cumulative_spend_usd + estimate.total_estimated_cost_usd <= 2.00
            ),
        },
        "cost_estimate": estimate.to_dict(),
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
    result = provider.extract_knowledge_package(
        video_path=target_path,
        mime_type=mime_type,
        prompt=prompt,
        model_id=args.model,
        media_resolution=args.media_resolution,
        fps=args.fps,
        duration_seconds=duration_seconds,
        budget_guard=guard,
        run_id=run_id,
    )

    out_path = args.output or (ROOT / "reports" / "local" / f"{run_id}.package.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(result.package.model_dump_json(indent=2) + "\n", encoding="utf-8")
    print(
        json.dumps(
            {
                "run_id": run_id,
                "output": str(out_path),
                "model_id": result.model_id,
                "input_tokens": result.input_tokens,
                "output_tokens": result.output_tokens,
                "thinking_tokens": result.thinking_tokens,
                "cost_usd": result.cost_usd,
                "latency_ms": result.latency_ms,
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
