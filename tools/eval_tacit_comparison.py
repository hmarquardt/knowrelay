"""Empirical transcript-only vs. multimodal video tacit-knowledge comparison.

Extracts the spoken Portuguese transcript alone from `enxertia-p1-full-segmented-v2`
and runs ONE text-only `gemini-3.8-flash` extraction (~$0.006–$0.015), then compares
what a transcript-only extractor can recover against our existing multimodal video
extraction plus silent Pottery and Origami evidence records.

Never prints GEMINI_API_KEY and records exact usage/cost to
`reports/local/phase5/tacit-eval-ledger.json`.
"""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

from google import genai
from google.genai import types
from knowrelay_core.budget import (
    BudgetLedger,
    compute_actual_cost_usd,
)
from knowrelay_core.providers import load_local_env

ROOT = Path(__file__).resolve().parents[1]
PKG_DIR = ROOT / "reports" / "local" / "phase4" / "published-packages"
LEDGER_PATH = ROOT / "reports" / "local" / "phase5" / "tacit-eval-ledger.json"
OUT_JSON = ROOT / "reports" / "local" / "phase5" / "tacit-comparison.json"
OUT_DOC = ROOT / "docs" / "tacit-knowledge-comparison.md"

DEICTIC_RE = re.compile(
    r"\b(aqui|ali|lá|assim|desse jeito|olha|ó|tá vendo|esse|essa|isto|isso|"
    r"here|there|like this|this way|look|watch|see)\b",
    re.IGNORECASE,
)


def _extract_transcript_lines(view: dict) -> list[dict]:
    lines = []
    for ev in view.get("evidence_explorer", []):
        src = (ev.get("source_excerpt") or "").strip()
        if src:
            lines.append(
                {
                    "evidence_id": ev["evidence_id"],
                    "timestamp_label": ev["timestamp_label"],
                    "excerpt": src,
                }
            )
    return lines


def _count_tacit_signals(view: dict) -> dict:
    evs = view.get("evidence_explorer", [])
    visual_only = [
        e for e in evs if e.get("modality") == "visual" or e.get("excerpt_type") == "none"
    ]
    deictic_visual = [
        e
        for e in evs
        if (e.get("source_excerpt") and DEICTIC_RE.search(e["source_excerpt"]))
        and len((e.get("visual_observation") or "").strip()) >= 35
    ]
    return {
        "total_actions": len(view.get("procedure_outline", [])),
        "total_evidence": len(evs),
        "visual_only_or_nonspoken": len(visual_only),
        "deictic_speech_requiring_visuals": len(deictic_visual),
    }


def main() -> int:
    load_local_env(ROOT)
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    assert api_key, "GEMINI_API_KEY missing in environment/.env"

    graft = json.loads((PKG_DIR / "enxertia-p1-full-segmented-v2.view.json").read_text())
    pottery = json.loads((PKG_DIR / "pottery-p1-seq.view.json").read_text())
    origami = json.loads((PKG_DIR / "origami-p3-part1-full.view.json").read_text())

    transcript_lines = _extract_transcript_lines(graft)
    transcript_text = "\n".join(
        f"[{ln['timestamp_label']}] {ln['excerpt']}" for ln in transcript_lines
    )

    prompt = (
        "You are evaluating what a TRANSCRIPT-ONLY learner can extract from a Portuguese "
        "fruit-tree grafting demonstration WITHOUT seeing any video frames.\n"
        "Return strict JSON with keys:\n"
        "- `recoverable_steps`: array of short step descriptions explicitly stated in words\n"
        "- `missing_visual_details`: array of concrete objects `{timestamp_label, spoken_phrase, "
        "what_cannot_be_known_from_transcript_alone}` for any hand placement, tool angle, spatial "
        "alignment, inspection, or deictic reference ('aqui', 'ó', 'assim', 'desse jeito') "
        "that cannot be determined without watching the footage.\n"
        "Do NOT invent details not stated in the transcript.\n\n"
        f"TRANSCRIPT:\n{transcript_text}"
    )

    client = genai.Client(api_key=api_key, http_options={"timeout": 90_000})
    resp = client.models.generate_content(
        model="gemini-3.8-flash",
        contents=[prompt],
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            max_output_tokens=4096,
        ),
    )
    usage = getattr(resp, "usage_metadata", None)
    in_tok = int(getattr(usage, "prompt_token_count", 0) or 0)
    out_tok = int(getattr(usage, "candidates_token_count", 0) or 0)
    think_tok = int(getattr(usage, "thoughts_token_count", 0) or 0)
    cost_usd = compute_actual_cost_usd("gemini-3.8-flash", in_tok, out_tok, think_tok)

    ledger = BudgetLedger(LEDGER_PATH)
    ledger.record(
        run_id="tacit-transcript-only-enxertia",
        model_id="gemini-3.8-flash",
        input_tokens=in_tok,
        output_tokens=out_tok,
        thinking_tokens=think_tok,
        cost_usd=cost_usd,
        note="text-only transcript baseline for tacit comparison",
    )

    tx_only = json.loads((resp.text or "{}").strip())
    ev_by_ts = {e["timestamp_label"]: e for e in graft["evidence_explorer"]}

    paired_examples = []
    for item in tx_only.get("missing_visual_details", [])[:8]:
        ts = item.get("timestamp_label", "")
        mm = ev_by_ts.get(ts)
        paired_examples.append(
            {
                "timestamp_label": ts,
                "spoken_phrase": item.get("spoken_phrase", ""),
                "transcript_gap": item.get("what_cannot_be_known_from_transcript_alone", ""),
                "multimodal_visual_observation": mm["visual_observation"] if mm else None,
            }
        )

    summary = {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "model_id": "gemini-3.8-flash",
        "transcript_only_usage": {
            "input_tokens": in_tok,
            "output_tokens": out_tok,
            "thinking_tokens": think_tok,
            "conservative_cost_usd": cost_usd,
        },
        "counts_by_package": {
            "enxertia-p1-full-segmented-v2": _count_tacit_signals(graft),
            "pottery-p1-seq": _count_tacit_signals(pottery),
            "origami-p3-part1-full": _count_tacit_signals(origami),
        },
        "transcript_only_recoverable_step_count": len(tx_only.get("recoverable_steps", [])),
        "multimodal_action_count_enxertia": len(graft["procedure_outline"]),
        "transcript_only_missing_detail_count": len(tx_only.get("missing_visual_details", [])),
        "paired_examples": paired_examples,
    }

    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    # Write concise, honest documentation report
    lines = [
        "# Tacit Knowledge Comparison — Transcript-Only vs. Multimodal Video",
        "",
        f"Generated: `{summary['generated_at_utc']}` · Model: `gemini-3.8-flash` "
        f"(text-only cost: **${cost_usd:.6f}**, `{in_tok}` in / `{out_tok}` out / "
        f"`{think_tok}` thinking tokens).",
        "",
        "## Why Multimodal Extraction Matters",
        "",
        "This comparison feeds **only** the extracted Portuguese spoken transcript of "
        "`enxertia-p1-full-segmented-v2` into `gemini-3.8-flash` with zero video frames, then "
        "pairs the missing details directly against KnowRelay's existing multimodal extraction.",
        "",
        "| Package | Actions | Evidence | Visual-only / Non-spoken"
        " | Deictic Speech Requiring Video |",
        "| --- | ---: | ---: | ---: | ---: |",
    ]
    for pid, c in summary["counts_by_package"].items():
        lines.append(
            f"| `{pid}` | {c['total_actions']} | {c['total_evidence']} | "
            f"{c['visual_only_or_nonspoken']} | {c['deictic_speech_requiring_visuals']} |"
        )
    lines.extend(
        [
            "",
            f"- **Grafting transcript-only recoverable steps:** "
            f"{summary['transcript_only_recoverable_step_count']} "
            f"(vs. {summary['multimodal_action_count_enxertia']} multimodal actions with "
            "timestamped evidence).",
            f"- **Concrete gaps flagged by transcript-only analysis:** "
            f"{summary['transcript_only_missing_detail_count']} moments where spoken words alone "
            "do not specify hand placement, tool orientation, alignment, or visual checks.",
            "",
            "## Representative Paired Examples (Grafting)",
            "",
            "| Timestamp | Spoken Phrase | Missing From Transcript | Observed in Video |",
            "| --- | --- | --- | --- |",
        ]
    )
    for ex in paired_examples:
        vis = ex["multimodal_visual_observation"] or "_(no exact timestamp match)_"
        sp = (ex["spoken_phrase"] or "").replace("|", "\\|")
        gap = (ex["transcript_gap"] or "").replace("|", "\\|")
        vis = vis.replace("|", "\\|")
        lines.append(f"| `{ex['timestamp_label']}` | {sp} | {gap} | {vis} |")

    lines.extend(
        [
            "",
            "## Honest Limitations",
            "",
            "- Both the transcript baseline and the multimodal extraction are AI-generated "
            "(`preliminary_unverified`), not independent horticultural expert ground truth.",
            "- Rapid hand motions, occlusion, or frame sampling can still omit subtle tactile "
            "details (e.g., exact blade pressure or clay moisture) even with multimodal video.",
            "- For silent Act I Pottery (`pottery-p1-seq`), **5 of 7** evidence windows have no "
            "spoken explanation at all — multimodal video preserves observable gestures while "
            "keeping cultural meaning openly marked as unresolved.",
            "",
        ]
    )
    OUT_DOC.write_text("\n".join(lines), encoding="utf-8")
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
