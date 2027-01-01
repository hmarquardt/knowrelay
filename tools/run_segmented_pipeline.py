"""Segmented multi-window / multi-video extraction and deterministic assembly CLI (Phase 1B)."""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

import jsonschema
from knowrelay_core.assembly import WindowExtractionInput, assemble_window_packages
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
from knowrelay_core.segmentation import (
    detect_safe_pillarbox_crop,
    materialize_segment,
    plan_segments,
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
    parser.add_argument(
        "--spec",
        action="append",
        required=True,
        help="manifest_path[:start_s:end_s] (repeatable for multi-video assembly).",
    )
    parser.add_argument("--package-id", required=True)
    parser.add_argument("--window-seconds", type=float, default=55.0)
    parser.add_argument("--overlap-seconds", type=float, default=10.0)
    parser.add_argument("--min-tail-seconds", type=float, default=15.0)
    parser.add_argument("--fps", type=float, default=1.0)
    parser.add_argument("--media-resolution", default="high", choices=["low", "high"])
    parser.add_argument(
        "--model",
        default="gemini-3.8-flash",
        choices=sorted(MODEL_RATES_USD_PER_1M.keys()),
    )
    parser.add_argument("--max-output-tokens", type=int, default=16384)
    parser.add_argument("--source-language", default="auto")
    parser.add_argument(
        "--canonical-source-language",
        default=None,
        help=(
            "Confirmed canonical BCP-47 source tag for safe bare-subtag normalization "
            "on assembly."
        ),
    )
    parser.add_argument("--target-language", default="en")
    parser.add_argument("--domain-context", default=None)
    parser.add_argument("--auto-crop", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--authorize-spend-usd", type=float, default=0.0)
    parser.add_argument("--max-requests", type=int, default=25)
    parser.add_argument("--max-retries", type=int, default=1)
    parser.add_argument(
        "--skip-safety-blocked",
        action="store_true",
        help="Skip and record windows blocked by upstream FinishReason.SAFETY instead of aborting.",
    )
    parser.add_argument("--ledger", type=Path, default=PHASE1_LEDGER)
    parser.add_argument("--cache-dir", type=Path, default=PHASE1_CACHE)
    parser.add_argument("--output-prefix", type=Path, required=True)
    args = parser.parse_args()

    provider = GeminiDirectProvider()
    ledger = BudgetLedger(args.ledger)
    cache = ExtractionCache(args.cache_dir)

    jobs = []
    total_est = 0.0
    for spec_str in args.spec:
        parts = spec_str.split(":")
        m_path = Path(parts[0])
        s_sec = float(parts[1]) if len(parts) >= 2 and parts[1] else 0.0
        e_sec = float(parts[2]) if len(parts) >= 3 and parts[2] else None
        manifest = MediaManifest.model_validate_json(m_path.read_text(encoding="utf-8"))
        if not manifest.local_relative_path or not manifest.duration_seconds:
            raise SystemExit(f"Manifest {m_path} missing local_relative_path or duration_seconds.")
        src_path = ROOT / manifest.local_relative_path
        crop = None
        if args.auto_crop and manifest.width and manifest.height:
            crop = detect_safe_pillarbox_crop(
                src_path, manifest.duration_seconds, manifest.width, manifest.height
            )
        plans = plan_segments(
            manifest.asset_id,
            manifest.duration_seconds,
            window_seconds=args.window_seconds,
            overlap_seconds=args.overlap_seconds,
            min_tail_seconds=args.min_tail_seconds,
            start_seconds=s_sec,
            end_seconds=e_sec,
            crop_filter=crop,
            fps=args.fps,
        )
        for p in plans:
            est = provider.estimate_cost(
                duration_seconds=p.duration_seconds,
                model_id=args.model,
                media_resolution=args.media_resolution,
                fps=args.fps,
                expected_output_tokens=args.max_output_tokens,
            )
            total_est += est.total_estimated_cost_usd
            jobs.append((manifest, src_path, p, est))

    preview = {
        "mode": "dry_run" if args.dry_run else "live",
        "package_id": args.package_id,
        "window_count": len(jobs),
        "total_estimated_worst_case_usd": round(total_est, 6),
        "current_phase1_spend_usd": ledger.cumulative_spend_usd,
        "projected_phase1_spend_usd": round(ledger.cumulative_spend_usd + total_est, 6),
        "authorized_ceiling_usd": args.authorize_spend_usd,
        "credential_gemini_available": check_credential_readiness().gemini_api_key_available,
        "segments": [
            {
                **p.to_dict(),
                "est_usd": est.total_estimated_cost_usd,
            }
            for _, _, p, est in jobs
        ],
    }
    if args.dry_run:
        print(json.dumps(preview, indent=2))
        return 0

    guard = BudgetGuard(
        authorized_ceiling_usd=args.authorize_spend_usd,
        max_requests=args.max_requests,
        ledger=ledger,
    )
    if not check_credential_readiness().gemini_api_key_available:
        print("BLOCKED: GEMINI_API_KEY unavailable.", file=sys.stderr)
        return 3

    windows_out: list[WindowExtractionInput] = []
    window_summaries = []
    comp_audits = []

    for manifest, src_path, plan, est in jobs:
        seg_dir = ROOT / "media" / "derivatives" / manifest.asset_id / "segments"
        deriv = materialize_segment(src_path, plan, seg_dir, repo_root=ROOT)
        clip_path = ROOT / deriv.local_relative_path
        clip_dur_ms = int(round(deriv.duration_seconds * 1000))
        audio_present = bool(
            manifest.inspection_findings.audio_present if manifest.inspection_findings else True
        )
        cache_key = compute_extraction_cache_key(
            video_sha256=deriv.sha256,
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
        cached = cache.get(cache_key)
        if cached is not None:
            raw_json = str(cached["raw_wire_json"])
            draft = ExtractedDraftPackage.model_validate_json(raw_json)
            run_id = str(cached["run_id"])
            model_id = str(cached["model_id"])
            in_tok = int(cached["input_tokens"])
            out_tok = int(cached["output_tokens"])
            think_tok = int(cached["thinking_tokens"])
            cons_cost = float(cached["conservative_cost_usd"])
            latency_ms = int(cached["latency_ms"])
            cache_hit = True
        else:
            try:
                guard.check_preflight(est.total_estimated_cost_usd)
            except (AuthorizationRequiredError, BudgetExceededError) as exc:
                print(f"BLOCKED at {plan.clip_id}: {exc}", file=sys.stderr)
                return 2
            run_id = f"p1seg-{uuid.uuid4().hex[:8]}"
            prompt = build_extraction_prompt(
                source_language=args.source_language,
                target_language=args.target_language,
                domain_context=args.domain_context,
                audio_present=audio_present,
                clip_duration_seconds=deriv.duration_seconds,
            )
            try:
                res = provider.extract_draft_package(
                    video_path=clip_path,
                    mime_type="video/webm",
                    prompt=prompt,
                    model_id=args.model,
                    media_resolution=args.media_resolution,
                    fps=args.fps,
                    duration_seconds=deriv.duration_seconds,
                    budget_guard=guard,
                    run_id=run_id,
                    max_output_tokens=args.max_output_tokens,
                    max_retries=args.max_retries,
                )
            except RuntimeError as exc:
                if args.skip_safety_blocked and "FinishReason.SAFETY" in str(exc):
                    window_summaries.append(
                        {
                            "clip_id": plan.clip_id,
                            "offset_ms": plan.original_start_ms,
                            "duration_s": deriv.duration_seconds,
                            "crop": plan.crop_filter,
                            "cache_hit": False,
                            "skipped_reason": str(exc),
                        }
                    )
                    print(f"SKIPPED_SAFETY {plan.clip_id}: {exc}", file=sys.stderr)
                    continue
                raise
            raw_json = res.raw_wire_json
            draft = res.draft
            model_id = res.model_id
            in_tok = res.input_tokens
            out_tok = res.output_tokens
            think_tok = res.thinking_tokens
            cons_cost = res.conservative_cost_usd
            latency_ms = res.latency_ms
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
                    "active_rate_cost_usd": res.active_rate_cost_usd,
                    "latency_ms": latency_ms,
                    "attempts": res.attempts,
                    "raw_wire_json": raw_json,
                },
            )

        prov = InferenceRunProvenance(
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
        w_pkg, c_audit = compile_draft_to_knowledge_package(
            draft,
            manifest,
            prov,
            package_id=f"{args.package_id}-{plan.index:02d}",
            clip_offset_ms=plan.original_start_ms,
            clip_duration_ms=clip_dur_ms,
            derivative_clip_id=plan.clip_id,
            window_id=plan.clip_id,
            source_language_override=args.source_language,
            target_language_override=args.target_language,
        )
        comp_audits.append(c_audit.model_dump())
        windows_out.append(
            WindowExtractionInput(
                window_id=plan.clip_id,
                package=w_pkg,
                clip_offset_ms=plan.original_start_ms,
                clip_duration_ms=clip_dur_ms,
                media_id=w_pkg.source_media[0].media_id,
                derivative_clip_id=plan.clip_id,
            )
        )
        window_summaries.append(
            {
                "clip_id": plan.clip_id,
                "offset_ms": plan.original_start_ms,
                "duration_s": deriv.duration_seconds,
                "crop": plan.crop_filter,
                "cache_hit": cache_hit,
                "evidence_valid": len(w_pkg.evidence),
                "quarantined": len(w_pkg.quarantined_evidence),
                "actions": len(w_pkg.actions),
                "cost_usd": cons_cost,
                "latency_ms": latency_ms,
            }
        )

    canonical_src = args.canonical_source_language or (
        args.source_language if args.source_language and args.source_language != "auto" else None
    )
    assembled, a_audit = assemble_window_packages(
        windows_out,
        package_id=args.package_id,
        overlap_seconds=args.overlap_seconds,
        canonical_source_language=canonical_src,
    )
    schema = json.loads(
        (ROOT / "schemas" / "knowledge-package.v1.schema.json").read_text(encoding="utf-8")
    )
    jsonschema.validate(instance=assembled.model_dump(mode="json"), schema=schema)

    args.output_prefix.parent.mkdir(parents=True, exist_ok=True)
    pkg_path = Path(f"{args.output_prefix}.package.json")
    audit_path = Path(f"{args.output_prefix}.audit.json")
    pkg_path.write_text(assembled.model_dump_json(indent=2) + "\n", encoding="utf-8")
    audit_path.write_text(
        json.dumps(
            {
                "assembly_audit": a_audit.model_dump(),
                "window_audits": comp_audits,
                "window_summaries": window_summaries,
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
                "schema_version": assembled.schema_version,
                "source_media_count": len(assembled.source_media),
                "window_count": len(windows_out),
                "stages": len(assembled.stages),
                "actions": len(assembled.actions),
                "claims": len(assembled.task.material_claims)
                + sum(len(a.claims) for a in assembled.actions),
                "evidence": len(assembled.evidence),
                "quarantined_evidence": len(assembled.quarantined_evidence),
                "conflicts": len(assembled.conflicts),
                "uncertainties": len(assembled.uncertainties),
                "terminology": len(assembled.terminology),
                "merged_dup_evidence": len(a_audit.merged_duplicate_evidence),
                "merged_dup_actions": len(a_audit.merged_duplicate_actions),
                "gaps_detected": len(a_audit.gaps_detected),
                "phase1_cumulative_conservative_usd": ledger.cumulative_spend_usd,
                "phase1_cumulative_requests": ledger.request_count,
                "outputs": {"package": str(pkg_path), "audit": str(audit_path)},
            },
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
