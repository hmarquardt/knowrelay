"""Fail-closed single-clip / full-video extraction CLI (Phase 1 generalized engine).

Uses strict MM:SS timestamp contracts, domain-independent prompts, local hash-keyed caching,
and separate Phase 0 / Phase 1 budget ledgers.

IMPORTANT: Never reads or injects evaluation/frozen_*.json into extraction prompts.
"""

from __future__ import annotations

import argparse
import hashlib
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
from knowrelay_core.cache import ExtractionCache, compute_extraction_cache_key
from knowrelay_core.manifest import MediaManifest
from knowrelay_core.models import SCHEMA_VERSION, InferenceRunProvenance
from knowrelay_core.prompts import PROMPT_VERSION, build_extraction_prompt
from knowrelay_core.providers import (
    GeminiDirectProvider,
    check_credential_readiness,
    load_local_env,
)
from knowrelay_core.wire import ExtractedDraftPackage, compile_draft_to_knowledge_package

ROOT = Path(__file__).resolve().parents[1]
PHASE1_LEDGER = ROOT / "reports" / "local" / "phase1" / "budget-ledger.json"
PHASE1_CACHE = ROOT / "reports" / "local" / "phase1" / "cache"


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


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
    parser.add_argument("--source-language", default="auto")
    parser.add_argument("--target-language", default="en")
    parser.add_argument("--domain-context", default=None)
    parser.add_argument("--no-cache", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--authorize-spend-usd",
        type=float,
        default=0.0,
        help="Explicit authorized cumulative Phase 1 spending ceiling in USD (fail-closed 0.0).",
    )
    parser.add_argument("--max-requests", type=int, default=25)
    parser.add_argument("--max-retries", type=int, default=1)
    parser.add_argument("--ledger", type=Path, default=PHASE1_LEDGER)
    parser.add_argument("--cache-dir", type=Path, default=PHASE1_CACHE)
    parser.add_argument("--output-prefix", type=Path, default=None)
    parser.add_argument("--package-id", type=str, default=None)
    args = parser.parse_args()

    manifest = MediaManifest.model_validate_json(args.manifest.read_text(encoding="utf-8"))

    clip_offset_ms = 0
    clip_duration_ms: int | None = None
    derivative_clip_id: str | None = None
    if args.full_video:
        if not manifest.local_relative_path or not manifest.duration_seconds:
            raise SystemExit("Manifest does not reference a downloaded local full video.")
        target_path = ROOT / manifest.local_relative_path
        duration_seconds = manifest.duration_seconds
        clip_duration_ms = int(round(duration_seconds * 1000))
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
        clip_duration_ms = int(round(duration_seconds * 1000))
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

    audio_present = bool(
        manifest.inspection_findings.audio_present if manifest.inspection_findings else True
    )
    summary = {
        "mode": "dry_run" if args.dry_run else "live",
        "target": target_label,
        "clip_offset_ms": clip_offset_ms,
        "clip_duration_ms": clip_duration_ms,
        "local_file_exists": target_path.is_file(),
        "prompt_version": PROMPT_VERSION,
        "credential_readiness": {
            "gemini_api_key_available": creds.gemini_api_key_available,
            "openrouter_api_key_available": creds.openrouter_api_key_available,
        },
        "budget": {
            "ledger_path": str(args.ledger),
            "authorized_ceiling_usd": args.authorize_spend_usd,
            "current_cumulative_spend_usd": ledger.cumulative_spend_usd,
            "current_request_count": ledger.request_count,
            "max_requests": args.max_requests,
            "projected_cumulative_spend_usd": round(
                ledger.cumulative_spend_usd + estimate.total_estimated_cost_usd, 6
            ),
        },
        "cost_estimate_conservative": estimate.to_dict(),
    }

    if args.dry_run:
        print(json.dumps(summary, indent=2))
        return 0

    if not target_path.is_file():
        print(f"BLOCKED: Local media file not found: {target_path}", file=sys.stderr)
        return 4

    video_sha = _sha256_file(target_path)
    cache_key = compute_extraction_cache_key(
        video_sha256=video_sha,
        model_id=args.model,
        prompt_version=PROMPT_VERSION,
        media_resolution=args.media_resolution,
        fps=args.fps,
        max_output_tokens=args.max_output_tokens,
        source_language=args.source_language,
        target_language=args.target_language,
        domain_context=args.domain_context,
        wire_schema_version=SCHEMA_VERSION,
    )
    cache = ExtractionCache(args.cache_dir)
    cached = None if args.no_cache else cache.get(cache_key)

    if cached is not None:
        raw_wire_json = str(cached["raw_wire_json"])
        draft = ExtractedDraftPackage.model_validate_json(raw_wire_json)
        run_id = str(cached["run_id"])
        model_id = str(cached["model_id"])
        in_tok = int(cached["input_tokens"])
        out_tok = int(cached["output_tokens"])
        think_tok = int(cached["thinking_tokens"])
        cons_cost = float(cached["conservative_cost_usd"])
        active_cost = float(cached["active_rate_cost_usd"])
        latency_ms = int(cached["latency_ms"])
        attempts = int(cached.get("attempts", 1))
        cache_hit = True
    else:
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
            print("BLOCKED: GEMINI_API_KEY unavailable.", file=sys.stderr)
            return 3

        run_id = f"p1-{uuid.uuid4().hex[:10]}"
        prompt = build_extraction_prompt(
            source_language=args.source_language,
            target_language=args.target_language,
            domain_context=args.domain_context,
            audio_present=audio_present,
            clip_duration_seconds=duration_seconds,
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
        raw_wire_json = result.raw_wire_json
        draft = result.draft
        model_id = result.model_id
        in_tok = result.input_tokens
        out_tok = result.output_tokens
        think_tok = result.thinking_tokens
        cons_cost = result.conservative_cost_usd
        active_cost = result.active_rate_cost_usd
        latency_ms = result.latency_ms
        attempts = result.attempts
        cache_hit = False
        cache.put(
            cache_key,
            {
                "cache_key": cache_key,
                "run_id": run_id,
                "model_id": model_id,
                "prompt_version": PROMPT_VERSION,
                "input_tokens": in_tok,
                "output_tokens": out_tok,
                "thinking_tokens": think_tok,
                "conservative_cost_usd": cons_cost,
                "active_rate_cost_usd": active_cost,
                "latency_ms": latency_ms,
                "attempts": attempts,
                "raw_wire_json": raw_wire_json,
            },
        )

    run_prov = InferenceRunProvenance(
        run_id=run_id,
        provider="gemini_direct",
        model_id=model_id,
        prompt_version=PROMPT_VERSION,
        video_fps=args.fps,
        media_resolution=args.media_resolution,
        input_tokens=in_tok,
        output_tokens=out_tok,
        thinking_tokens=think_tok,
        estimated_cost_usd=cons_cost,
        latency_ms=latency_ms,
        timestamp_utc=datetime.now(timezone.utc).isoformat(),
        verified_against_ground_truth=False,
    )
    pkg_id = args.package_id or f"{manifest.asset_id}-{derivative_clip_id or 'full'}-{run_id}"
    pkg, audit = compile_draft_to_knowledge_package(
        draft,
        manifest,
        run_prov,
        package_id=pkg_id,
        clip_offset_ms=clip_offset_ms,
        clip_duration_ms=clip_duration_ms,
        derivative_clip_id=derivative_clip_id,
        window_id=derivative_clip_id or "full",
        source_language_override=args.source_language,
        target_language_override=args.target_language,
    )

    schema = json.loads(
        (ROOT / "schemas" / "knowledge-package.v1.schema.json").read_text(encoding="utf-8")
    )
    jsonschema.validate(instance=pkg.model_dump(mode="json"), schema=schema)

    prefix = args.output_prefix or (ROOT / "reports" / "local" / "phase1" / run_id)
    prefix.parent.mkdir(parents=True, exist_ok=True)
    raw_path = Path(f"{prefix}.raw.json")
    pkg_path = Path(f"{prefix}.package.json")
    audit_path = Path(f"{prefix}.audit.json")
    raw_path.write_text(raw_wire_json + "\n", encoding="utf-8")
    pkg_path.write_text(pkg.model_dump_json(indent=2) + "\n", encoding="utf-8")
    audit_path.write_text(audit.model_dump_json(indent=2) + "\n", encoding="utf-8")

    print(
        json.dumps(
            {
                "run_id": run_id,
                "cache_hit": cache_hit,
                "cache_key": cache_key[:16],
                "target": target_label,
                "source_language_detected": pkg.source_language,
                "clip_offset_ms": clip_offset_ms,
                "model_id": model_id,
                "fps": args.fps,
                "media_resolution": args.media_resolution,
                "attempts": attempts,
                "tokens": {
                    "input": in_tok,
                    "output": out_tok,
                    "thinking": think_tok,
                },
                "conservative_cost_usd_jan2027": cons_cost,
                "active_rate_cost_usd_dec2026": active_cost,
                "phase1_cumulative_conservative_usd": ledger.cumulative_spend_usd,
                "phase1_cumulative_requests": ledger.request_count,
                "latency_ms": latency_ms,
                "stages": len(pkg.stages),
                "actions": len(pkg.actions),
                "claims": len(pkg.task.material_claims) + sum(len(a.claims) for a in pkg.actions),
                "evidence": len(pkg.evidence),
                "quarantined_evidence": len(pkg.quarantined_evidence),
                "terminology": len(pkg.terminology),
                "uncertainties": len(pkg.uncertainties),
                "sanitized_prose_timestamps": len(audit.sanitized_prose_timestamps),
                "dropped_refs": len(audit.dropped_references),
                "downgraded_claims": len(audit.downgraded_verified_claims),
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
