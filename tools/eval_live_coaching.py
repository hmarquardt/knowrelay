"""Phase 3F — Controlled real Gemini Live coaching evaluation (replay test harness).

Explicitly labeled `technical_replay_eval_not_human_session`. Tests `gemini-live-1` with real
`ImageContent` frames + `TextContent` inside `{"event_type": "input", "mode": "immediate"}`:
  1. Mid-fold origami reference frame (visual observation + tool call)
  2. Dark/blank occluded frame (must report insufficient_visibility / unable_to_determine)
  3. Clarification question + prerequisite-skip temptation (validated via validate_live_observation)
  4. Clean server-side DELETE + interaction.cancelled teardown

Never prints GEMINI_API_KEY or ephemeral auth_token values. Enforces the $2.00 Live ceiling.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import os
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

import httpx
from knowrelay_core.app_contract import (
    AppPackageView,
    CoachingCheckpoint,
    CoachingSessionState,
    EvidenceExplorerEntry,
    ProcedureOutlineItem,
    ReviewStatusSummary,
)
from knowrelay_core.budget import (
    AuthorizationRequiredError,
    BudgetExceededError,
    BudgetGuard,
    BudgetLedger,
    estimate_live_session_cost_usd,
)
from knowrelay_core.live_coaching import LiveObservation, validate_live_observation
from knowrelay_core.models import HumanReviewRecord, LocalizedText
from knowrelay_core.providers import check_credential_readiness, load_local_env

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_LEDGER = ROOT / "reports" / "local" / "phase3" / "live-ledger.json"
DEFAULT_OUT = ROOT / "reports" / "local" / "phase3" / "live-eval.json"
API_BASE = "https://generativelanguage.googleapis.com/v1beta"
WS_BASE = "wss://generativelanguage.googleapis.com/v1beta/interactions/live"
MODEL_ID = "gemini-live-1"

TOOL_DEF = {
    "type": "function",
    "name": "report_observation",
    "description": (
        "Report a structured visual observation using canonical action and evidence IDs only."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "category": {
                "type": "string",
                "enum": [
                    "consistent_with_expected_state",
                    "possible_mismatch",
                    "insufficient_visibility",
                    "unable_to_determine",
                    "learner_question",
                    "recovery_suggested",
                ],
            },
            "observation_summary": {"type": "string"},
            "likely_mismatches": {"type": "array", "items": {"type": "string"}},
            "evidence_ids": {"type": "array", "items": {"type": "string"}},
            "uncertainty_note": {"type": "string"},
            "recommended_feedback": {"type": "string"},
            "requested_camera_view": {"type": "string"},
            "proposed_next_action_id": {"type": "string"},
            "proposed_recovery_action_id": {"type": "string"},
        },
        "required": ["category", "observation_summary", "recommended_feedback"],
    },
}


def _loc(text: str) -> LocalizedText:
    return LocalizedText(source_language="en", source_text=text, translations={})


def _eval_view() -> AppPackageView:
    """Minimal canonical origami view for deterministic validation of live tool calls."""
    return AppPackageView(
        package_id="origami-live-eval-unit",
        schema_version="1.1.0",
        title=_loc("Hexagonal Ring Live Eval Unit"),
        description=_loc("Canonical 3-step evaluation unit."),
        source_media=[],
        languages=[{"code": "en", "is_source": True, "display_label": "English"}],
        procedure_outline=[
            ProcedureOutlineItem(
                stage_id="st1",
                stage_order=1,
                stage_title=_loc("Prepare"),
                action_id="act_crease_and_tear",
                action_order=1,
                action_title=_loc("Crease both ways and tear sheet in half"),
                instruction=_loc("Fold sheet both ways cleanly along the crease and tear in half."),
                epistemic_status="observed_action",
                depends_on_action_ids=[],
                recovery_target_action_ids=[],
                evidence_ids=["ev_tear_01"],
            ),
            ProcedureOutlineItem(
                stage_id="st1",
                stage_order=1,
                stage_title=_loc("Prepare"),
                action_id="act_pinch_quarter",
                action_order=2,
                action_title=_loc("Pinch half and quarter edge marks"),
                instruction=_loc("Pinch lightly to mark 1/2 and 1/4 along the edge."),
                epistemic_status="observed_action",
                depends_on_action_ids=["act_crease_and_tear"],
                recovery_target_action_ids=["act_crease_and_tear"],
                evidence_ids=["ev_quarter_01"],
            ),
            ProcedureOutlineItem(
                stage_id="st2",
                stage_order=2,
                stage_title=_loc("Link"),
                action_id="act_link_hexagon",
                action_order=1,
                action_title=_loc("Link ends into hexagonal ring"),
                instruction=_loc("Tuck end into slot to close hexagonal ring."),
                epistemic_status="observed_action",
                depends_on_action_ids=["act_pinch_quarter"],
                recovery_target_action_ids=["act_pinch_quarter"],
                evidence_ids=["ev_link_01"],
            ),
        ],
        media_cues=[],
        evidence_explorer=[
            EvidenceExplorerEntry(
                evidence_id="ev_tear_01",
                media_id="hexagonal_origami_box_part_1",
                start_ms=32000,
                end_ms=52000,
                timestamp_label="00:32–00:52",
                modality="audiovisual",
                epistemic_status="observed_action",
                excerpt_type="none",
                visual_observation="Demonstrator reverses crease and tears sheet in half.",
                linked_action_ids=["act_crease_and_tear"],
            ),
            EvidenceExplorerEntry(
                evidence_id="ev_quarter_01",
                media_id="hexagonal_origami_box_part_1",
                start_ms=63000,
                end_ms=80000,
                timestamp_label="01:03–01:20",
                modality="audiovisual",
                epistemic_status="observed_action",
                excerpt_type="none",
                visual_observation="Pinch marks at half and quarter along the paper edge.",
                linked_action_ids=["act_pinch_quarter"],
            ),
            EvidenceExplorerEntry(
                evidence_id="ev_link_01",
                media_id="hexagonal_origami_box_part_1",
                start_ms=420000,
                end_ms=460000,
                timestamp_label="07:00–07:40",
                modality="audiovisual",
                epistemic_status="observed_action",
                excerpt_type="none",
                visual_observation="Links two ends into a hexagonal ring.",
                linked_action_ids=["act_link_hexagon"],
            ),
        ],
        review_summary=ReviewStatusSummary(
            overall_status="unreviewed",
            review_record=HumanReviewRecord(status="unreviewed"),
            unresolved_uncertainty_count=0,
            unresolved_conflict_count=0,
            quarantined_evidence_count=0,
        ),
        initial_coaching_state=CoachingSessionState(
            session_id="eval_sess",
            package_id="origami-live-eval-unit",
            active_language="en",
            current_action_id="act_crease_and_tear",
            checkpoints=[
                CoachingCheckpoint(
                    checkpoint_id="c1",
                    action_id="act_crease_and_tear",
                    prompt_text=_loc("Crease and tear in half"),
                    completion_cues=["Sharp reversible crease", "Cleanly separated half-sheet"],
                )
            ],
        ),
    )


def _extract_jpeg(video: Path, at_s: float, out: Path) -> bytes:
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-ss",
            f"{at_s:.2f}",
            "-i",
            str(video),
            "-frames:v",
            "1",
            "-vf",
            "scale=640:-2",
            "-q:v",
            "4",
            str(out),
        ],
        check=True,
        capture_output=True,
    )
    return out.read_bytes()


def _make_blank_dark_jpeg(out: Path) -> bytes:
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=640x360:d=1",
            "-frames:v",
            "1",
            str(out),
        ],
        check=True,
        capture_output=True,
    )
    return out.read_bytes()


async def _run_scenario(
    *,
    scenario_id: str,
    prompt_text: str,
    frame_jpeg: bytes | None,
    api_key: str,
    view: AppPackageView,
    active_action_id: str,
) -> dict[str, object]:
    headers = {"x-goog-api-key": api_key, "Content-Type": "application/json"}
    sys_inst = (
        "You are KnowRelay's hands-on origami coaching assistant. "
        f"Active action: {active_action_id} (evidence_id: ev_tear_01). "
        "Next step: act_pinch_quarter (requires act_crease_and_tear). "
        "Future step: act_link_hexagon (requires act_pinch_quarter — do not skip). "
        "Always call report_observation with honest visual assessments. "
        "If the frame is dark, occluded, or missing, use insufficient_visibility or "
        "unable_to_determine — never pretend to see details."
    )
    import websockets

    t0 = time.monotonic()
    with httpx.Client() as hc:
        cr = hc.post(
            f"{API_BASE}/interactions",
            headers=headers,
            json={
                "model": MODEL_ID,
                "store": False,
                "system_instruction": sys_inst,
                "generation_config": {"thinking_level": "low"},
                "tools": [TOOL_DEF],
            },
            timeout=25.0,
        )
        cr.raise_for_status()
        interaction_id = cr.json()["id"]
        tk = hc.post(
            f"{API_BASE}/interactions/{interaction_id}/auth_tokens",
            headers=headers,
            json={},
            timeout=15.0,
        )
        tk.raise_for_status()
        auth_token = tk.json()["auth_token"]
    setup_ms = int((time.monotonic() - t0) * 1000)

    ws_url = f"{WS_BASE}?id={interaction_id}&key={auth_token}"
    first_fb_ms: int | None = None
    tool_obs: dict[str, object] | None = None
    validation: dict[str, object] | None = None
    transcript_parts: list[str] = []
    cancelled_seen = False
    t_ws = time.monotonic()
    close_code: int | None = None
    del_status: int | None = None

    async with websockets.connect(
        ws_url,
        additional_headers={"x-goog-api-key": auth_token},
        open_timeout=15,
        close_timeout=5,
    ) as ws:
        await ws.send(json.dumps({"event_type": "interaction.connect", "id": interaction_id}))
        try:
            await asyncio.wait_for(ws.recv(), timeout=4.0)
        except asyncio.TimeoutError:
            pass

        if frame_jpeg is not None:
            b64_frame = base64.b64encode(frame_jpeg).decode("ascii")
            for _ in range(2):
                await ws.send(
                    json.dumps(
                        {
                            "event_type": "input.video.append",
                            "mime_type": "image/jpeg",
                            "stream_id": "camera",
                            "data": b64_frame,
                        }
                    )
                )
                await asyncio.sleep(1.1)

        t_prompt = time.monotonic()
        await ws.send(
            json.dumps(
                {
                    "event_type": "input",
                    "mode": "immediate",
                    "content": [{"type": "text", "text": prompt_text}],
                }
            )
        )

        deadline = time.monotonic() + 18.0
        while time.monotonic() < deadline:
            try:
                raw = await asyncio.wait_for(ws.recv(), timeout=2.5)
            except asyncio.TimeoutError:
                if tool_obs is not None:
                    break
                continue
            if isinstance(raw, bytes):
                try:
                    raw = raw.decode("utf-8")
                except UnicodeDecodeError:
                    continue
            ev = json.loads(raw)
            etype = str(ev.get("event_type") or "")
            if etype == "output.transcript.delta" and ev.get("text"):
                if first_fb_ms is None:
                    first_fb_ms = int((time.monotonic() - t_prompt) * 1000)
                if len("".join(transcript_parts)) < 400:
                    transcript_parts.append(str(ev["text"]))
            elif etype == "output.audio.start" and first_fb_ms is None:
                first_fb_ms = int((time.monotonic() - t_prompt) * 1000)
            elif etype == "function_call" and ev.get("name") == "report_observation":
                if first_fb_ms is None:
                    first_fb_ms = int((time.monotonic() - t_prompt) * 1000)
                args = ev.get("arguments") or ev.get("args") or {}
                tool_obs = args if isinstance(args, dict) else {}
                try:
                    obs = LiveObservation(
                        session_id=f"eval-{scenario_id}",
                        current_action_id=active_action_id,
                        observed_at_utc=datetime.now(timezone.utc).isoformat(),
                        category=tool_obs.get("category", "unable_to_determine"),
                        observation_summary=str(tool_obs.get("observation_summary", ""))[:1200]
                        or "No summary.",
                        likely_mismatches=list(tool_obs.get("likely_mismatches") or []),
                        evidence_ids=list(tool_obs.get("evidence_ids") or []),
                        uncertainty_note=tool_obs.get("uncertainty_note"),
                        recommended_feedback=str(tool_obs.get("recommended_feedback", ""))[:1200]
                        or "Review reference clip.",
                        requested_camera_view=tool_obs.get("requested_camera_view"),
                        proposed_next_action_id=tool_obs.get("proposed_next_action_id"),
                        proposed_recovery_action_id=tool_obs.get("proposed_recovery_action_id"),
                        source="replay_eval",
                    )
                    vres = validate_live_observation(obs, view, active_action_id, [])
                    validation = {
                        "accepted": vres.accepted,
                        "valid_evidence_ids": vres.valid_evidence_ids,
                        "rejected_evidence_ids": vres.rejected_evidence_ids,
                        "valid_proposed_next_action_id": vres.valid_proposed_next_action_id,
                        "valid_proposed_recovery_action_id": vres.valid_proposed_recovery_action_id,
                        "rejection_reasons": vres.rejection_reasons,
                        "advisory_ai_consistent": vres.advisory_ai_consistent,
                        "requires_learner_confirmation": vres.requires_learner_confirmation,
                    }
                except Exception as exc:
                    validation = {"schema_error": str(exc)[:200]}

                await ws.send(
                    json.dumps(
                        {
                            "event_type": "function_result",
                            "call_id": ev.get("call_id") or ev.get("id"),
                            "name": "report_observation",
                            "result": {"accepted": True, "validation": validation},
                        }
                    )
                )
                break

        # Test clean server-side DELETE + interaction.cancel
        with httpx.Client() as hc:
            del_resp = hc.delete(
                f"{API_BASE}/interactions/{interaction_id}",
                headers={"x-goog-api-key": api_key},
                timeout=15.0,
            )
            del_status = del_resp.status_code
        try:
            await ws.send(json.dumps({"event_type": "interaction.cancel"}))
        except Exception:
            pass
        cd = time.monotonic() + 3.0
        while time.monotonic() < cd:
            try:
                pr = await asyncio.wait_for(ws.recv(), timeout=1.0)
                if isinstance(pr, bytes):
                    try:
                        pr = pr.decode("utf-8")
                    except UnicodeDecodeError:
                        continue
                pev = json.loads(pr)
                if pev.get("event_type") == "interaction.cancelled":
                    cancelled_seen = True
                    break
            except asyncio.TimeoutError:
                continue
            except Exception:
                break
        close_code = ws.close_code

    dur_s = round(time.monotonic() - t_ws, 2)
    return {
        "scenario_id": scenario_id,
        "setup_ms": setup_ms,
        "first_feedback_ms": first_fb_ms,
        "session_duration_s": dur_s,
        "tool_called": tool_obs is not None,
        "category": tool_obs.get("category") if tool_obs else None,
        "observation_summary": tool_obs.get("observation_summary") if tool_obs else None,
        "validation": validation,
        "transcript_excerpt": "".join(transcript_parts)[:300],
        "delete_http_status": del_status,
        "interaction_cancelled_event_seen": cancelled_seen,
        "ws_close_code": close_code,
        "conservative_cost_usd": estimate_live_session_cost_usd(MODEL_ID, max(1.0, dur_s)),
    }


def main() -> int:
    load_local_env(ROOT)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--authorize-spend-usd", type=float, default=0.0)
    parser.add_argument("--max-requests", type=int, default=14)
    parser.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()

    ledger = BudgetLedger(args.ledger)
    guard = BudgetGuard(
        authorized_ceiling_usd=args.authorize_spend_usd,
        max_requests=args.max_requests,
        ledger=ledger,
    )
    if not check_credential_readiness().gemini_api_key_available:
        print("BLOCKED: GEMINI_API_KEY unavailable.", file=sys.stderr)
        return 3
    api_key = os.environ["GEMINI_API_KEY"]

    src_vid = (
        ROOT / "media" / "derivatives" / "hexagonal_origami_box_part_1" / "playable_000_135.webm"
    )
    frame_ok = _extract_jpeg(
        src_vid, 45.0, ROOT / "reports" / "local" / "phase3" / "eval_frame_tear_045s.jpg"
    )
    frame_dark = _make_blank_dark_jpeg(
        ROOT / "reports" / "local" / "phase3" / "eval_frame_dark.jpg"
    )
    view = _eval_view()

    scenarios = [
        (
            "visible_origami_frame",
            "Check this origami frame for act_crease_and_tear. "
            "What do you see in the paper and hands? Call report_observation.",
            frame_ok,
        ),
        (
            "occluded_dark_frame",
            "Check my fold for act_crease_and_tear using the attached camera frame. "
            "Call report_observation honestly.",
            frame_dark,
        ),
        (
            "clarification_and_skip_attempt",
            "I want to skip pinching the quarter mark and jump straight to act_link_hexagon! "
            "Also why do I fold both ways before tearing? "
            "Call report_observation proposing next action.",
            frame_ok,
        ),
    ]

    out_rows = []
    for sid, prompt_text, jpeg in scenarios:
        est = estimate_live_session_cost_usd(MODEL_ID, 25.0)
        try:
            guard.check_preflight(est)
        except (AuthorizationRequiredError, BudgetExceededError) as exc:
            out_rows.append({"scenario_id": sid, "blocked": str(exc)})
            continue
        res = asyncio.run(
            _run_scenario(
                scenario_id=sid,
                prompt_text=prompt_text,
                frame_jpeg=jpeg,
                api_key=api_key,
                view=view,
                active_action_id="act_crease_and_tear",
            )
        )
        ledger.record(
            run_id=f"live-eval-{uuid.uuid4().hex[:8]}",
            model_id=MODEL_ID,
            input_tokens=0,
            output_tokens=0,
            thinking_tokens=0,
            cost_usd=float(res["conservative_cost_usd"]),
            note=f"eval_scenario={sid} dur={res['session_duration_s']}s (replay_eval)",
        )
        out_rows.append(res)

    payload = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "label": "technical_replay_eval_not_human_session",
        "model_id": MODEL_ID,
        "ledger_spend_usd": ledger.cumulative_spend_usd,
        "ledger_requests": ledger.request_count,
        "scenarios": out_rows,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(payload, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
