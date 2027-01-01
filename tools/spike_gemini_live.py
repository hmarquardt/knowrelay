"""Phase 3B — Gemini Live Interactions API technical spike.

Tests BOTH `gemini-live-1` and `gemini-live-duplex-1` through the Live Interactions
REST + WebSocket + Ephemeral Auth Token flow using a fail-closed budget ledger
(`reports/local/phase3/live-ledger.json`).

IMPORTANT:
- Uses an explicitly labeled replay frame (NOT a live human coaching session).
- Never prints, logs, or writes `GEMINI_API_KEY` or ephemeral `auth_token` values.
- Empirically probes server-side cancellation (`POST /v1beta/interactions/{id}/cancel`)
  while a client WebSocket session is active to verify enforceable termination.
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
from knowrelay_core.budget import (
    AuthorizationRequiredError,
    BudgetExceededError,
    BudgetGuard,
    BudgetLedger,
    estimate_live_session_cost_usd,
)
from knowrelay_core.providers import check_credential_readiness, load_local_env

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_LEDGER = ROOT / "reports" / "local" / "phase3" / "live-ledger.json"
DEFAULT_OUT = ROOT / "reports" / "local" / "phase3" / "live-spike.json"
API_BASE = "https://generativelanguage.googleapis.com/v1beta"
WS_BASE = "wss://generativelanguage.googleapis.com/v1beta/interactions/live"

REPORT_OBSERVATION_TOOL = {
    "type": "function",
    "name": "report_observation",
    "description": (
        "Report a structured visual observation of the learner's origami paper state "
        "using canonical action and evidence IDs only."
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
            "recommended_feedback": {"type": "string"},
            "evidence_ids": {"type": "array", "items": {"type": "string"}},
            "proposed_next_action_id": {"type": "string"},
            "uncertainty_note": {"type": "string"},
        },
        "required": ["category", "observation_summary", "recommended_feedback"],
    },
}


def _extract_test_frame_jpeg(video_path: Path, at_seconds: float, out_path: Path) -> bytes:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-ss",
            f"{at_seconds:.2f}",
            "-i",
            str(video_path),
            "-frames:v",
            "1",
            "-vf",
            "scale=640:-2",
            "-q:v",
            "4",
            str(out_path),
        ],
        check=True,
        capture_output=True,
    )
    return out_path.read_bytes()


def _create_interaction_and_token(
    client: httpx.Client,
    api_key: str,
    model_id: str,
) -> dict[str, object]:
    t0 = time.monotonic()
    headers = {"x-goog-api-key": api_key, "Content-Type": "application/json"}
    create_body = {
        "model": model_id,
        "store": False,
        "system_instruction": (
            "You are KnowRelay's concise origami coaching assistant (technical spike). "
            "Current action: act_fold_half_demo (evidence_id: ev_demo_01). "
            "When given a video frame and a question, call report_observation with your "
            "assessment and also answer briefly in text or speech. "
            "Never claim to see details that are not visible."
        ),
        "generation_config": {
            "thinking_level": "low",
        },
        "tools": [REPORT_OBSERVATION_TOOL],
    }
    resp = client.post(f"{API_BASE}/interactions", headers=headers, json=create_body, timeout=25.0)
    create_ms = int((time.monotonic() - t0) * 1000)
    create_data = resp.json() if resp.content else {}
    if resp.status_code >= 400:
        return {
            "ok": False,
            "stage": "create_interaction",
            "http_status": resp.status_code,
            "latency_ms": create_ms,
            "error_summary": str(create_data.get("error", {}).get("message", ""))[:300],
        }
    interaction_id = create_data.get("id")
    if not interaction_id:
        return {
            "ok": False,
            "stage": "create_interaction_missing_id",
            "http_status": resp.status_code,
            "latency_ms": create_ms,
            "keys": sorted(create_data.keys()),
        }

    t1 = time.monotonic()
    tok_resp = client.post(
        f"{API_BASE}/interactions/{interaction_id}/auth_tokens",
        headers=headers,
        json={},
        timeout=15.0,
    )
    tok_ms = int((time.monotonic() - t1) * 1000)
    tok_data = tok_resp.json() if tok_resp.content else {}
    if tok_resp.status_code >= 400:
        return {
            "ok": False,
            "stage": "create_auth_token",
            "interaction_id": interaction_id,
            "http_status": tok_resp.status_code,
            "create_ms": create_ms,
            "token_ms": tok_ms,
            "error_summary": str(tok_data.get("error", {}).get("message", ""))[:300],
        }
    raw_token = tok_data.get("auth_token") or tok_data.get("name") or tok_data.get("token") or ""
    # NEVER return or print raw_token outside in-memory caller!
    return {
        "ok": True,
        "interaction_id": interaction_id,
        "_ephemeral_token": raw_token,
        "token_field_names": sorted(tok_data.keys()),
        "token_prefix": str(raw_token)[:12] + "…" if raw_token else "",
        "expires_at": tok_data.get("expires_at"),
        "create_ms": create_ms,
        "token_ms": tok_ms,
    }


def _cancel_interaction(
    client: httpx.Client,
    api_key: str,
    interaction_id: str,
) -> dict[str, object]:
    headers = {"x-goog-api-key": api_key}
    t0 = time.monotonic()
    resp = client.post(
        f"{API_BASE}/interactions/{interaction_id}/cancel",
        headers=headers,
        timeout=15.0,
    )
    ms = int((time.monotonic() - t0) * 1000)
    body = {}
    try:
        body = resp.json()
    except Exception:
        pass
    return {
        "http_status": resp.status_code,
        "latency_ms": ms,
        "status": body.get("status") if isinstance(body, dict) else None,
        "error": (
            str(body.get("error", {}).get("message", ""))[:200]
            if resp.status_code >= 400 and isinstance(body, dict)
            else None
        ),
    }


def _delete_interaction(
    client: httpx.Client,
    api_key: str,
    interaction_id: str,
) -> dict[str, object]:
    headers = {"x-goog-api-key": api_key}
    t0 = time.monotonic()
    resp = client.delete(f"{API_BASE}/interactions/{interaction_id}", headers=headers, timeout=15.0)
    ms = int((time.monotonic() - t0) * 1000)
    body = {}
    try:
        body = resp.json()
    except Exception:
        pass
    return {
        "http_status": resp.status_code,
        "latency_ms": ms,
        "error": (
            str(body.get("error", {}).get("message", ""))[:200]
            if resp.status_code >= 400 and isinstance(body, dict)
            else None
        ),
    }


async def _run_ws_probe(
    *,
    interaction_id: str,
    auth_token: str,
    frame_jpeg: bytes,
    api_key: str,
    model_id: str,
) -> dict[str, object]:
    """Connect to Live Interactions WS using the ephemeral token, send 1 replay frame + question,
    wait for feedback + tool call, then trigger server-side cancel while open."""
    try:
        import websockets
    except ImportError:
        return {"ws_tested": False, "reason": "websockets package not installed"}

    ws_url = f"{WS_BASE}?id={interaction_id}&key={auth_token}"
    b64_frame = base64.b64encode(frame_jpeg).decode("ascii")
    t_start = time.monotonic()
    events_seen: list[str] = []
    first_feedback_ms: int | None = None
    tool_calls: list[dict[str, object]] = []
    text_snippets: list[str] = []
    audio_chunks = 0
    cancel_result: dict[str, object] = {}
    closed_after_cancel = False
    ws_close_code: int | None = None
    ws_error: str | None = None

    try:
        async with websockets.connect(
            ws_url,
            additional_headers={"x-goog-api-key": auth_token},
            open_timeout=15,
            close_timeout=5,
        ) as ws:
            connect_ms = int((time.monotonic() - t_start) * 1000)
            # First message MUST be interaction.connect
            await ws.send(
                json.dumps(
                    {
                        "event_type": "interaction.connect",
                        "id": interaction_id,
                    }
                )
            )
            # Brief handshake wait for server acknowledgement
            try:
                ack_raw = await asyncio.wait_for(ws.recv(), timeout=5.0)
                if isinstance(ack_raw, str):
                    ack_ev = json.loads(ack_raw)
                    ack_type = str(ack_ev.get("event_type") or ack_ev.get("type") or "unknown")
                    events_seen.append(ack_type)
            except asyncio.TimeoutError:
                pass
            # Send 1 replay JPEG frame (explicitly labeled synthetic/replay test frame)
            await ws.send(
                json.dumps(
                    {
                        "event_type": "input.video.append",
                        "mime_type": "image/jpeg",
                        "data": b64_frame,
                        "stream_id": "camera",
                    }
                )
            )
            t_prompt = time.monotonic()
            await ws.send(
                json.dumps(
                    {
                        "event_type": "input",
                        "mode": "immediate",
                        "content": [
                            {
                                "type": "text",
                                "text": (
                                    "Replay test frame check: Describe what you see in this "
                                    "origami reference frame and call report_observation for "
                                    "act_fold_half_demo."
                                ),
                            }
                        ],
                    }
                )
            )

            deadline = time.monotonic() + 20.0
            sent_cancel = False
            ws_cancel_ack = False
            delete_result: dict[str, object] = {}
            sample_events: list[dict[str, object]] = []
            while time.monotonic() < deadline:
                try:
                    raw = await asyncio.wait_for(ws.recv(), timeout=2.5)
                except asyncio.TimeoutError:
                    if (first_feedback_ms is not None or tool_calls) and not sent_cancel:
                        break
                    continue
                if isinstance(raw, bytes):
                    try:
                        raw = raw.decode("utf-8")
                    except UnicodeDecodeError:
                        audio_chunks += 1
                        continue
                ev = json.loads(raw)
                etype = str(ev.get("event_type") or ev.get("type") or "unknown")
                if etype not in events_seen:
                    events_seen.append(etype)
                if len(sample_events) < 8:
                    # Truncate large base64 payloads cleanly for diagnostics
                    san = {
                        k: (f"<str len={len(v)}>" if isinstance(v, str) and len(v) > 160 else v)
                        for k, v in ev.items()
                    }
                    sample_events.append(san)

                if (
                    "transcript" in etype
                    or etype.endswith(".text")
                    or etype == "output.text.append"
                ):
                    t = ev.get("text") or ev.get("delta", {}).get("text") or ""
                    if t and first_feedback_ms is None:
                        first_feedback_ms = int((time.monotonic() - t_prompt) * 1000)
                    if t and len("".join(text_snippets)) < 400:
                        text_snippets.append(str(t))
                elif "audio" in etype:
                    audio_chunks += 1
                    if first_feedback_ms is None:
                        first_feedback_ms = int((time.monotonic() - t_prompt) * 1000)
                elif etype == "content.delta" and isinstance(ev.get("delta"), dict):
                    d = ev["delta"]
                    if d.get("type") == "text" and d.get("text"):
                        if first_feedback_ms is None:
                            first_feedback_ms = int((time.monotonic() - t_prompt) * 1000)
                        if len("".join(text_snippets)) < 400:
                            text_snippets.append(str(d["text"]))
                    elif d.get("type") == "audio":
                        audio_chunks += 1
                        if first_feedback_ms is None:
                            first_feedback_ms = int((time.monotonic() - t_prompt) * 1000)
                elif "function_call" in etype or ev.get("functionCalls"):
                    calls = ev.get("functionCalls") or (
                        [ev] if (ev.get("name") or ev.get("call_id")) else []
                    )
                    for fc in calls:
                        fc_id = fc.get("call_id") or fc.get("id")
                        fc_name = fc.get("name")
                        fc_args = fc.get("arguments") or fc.get("args") or {}
                        tool_calls.append(
                            {
                                "name": fc_name,
                                "id": fc_id,
                                "args": fc_args if isinstance(fc_args, dict) else {},
                            }
                        )
                        if first_feedback_ms is None:
                            first_feedback_ms = int((time.monotonic() - t_prompt) * 1000)
                        if fc_id and fc_name:
                            await ws.send(
                                json.dumps(
                                    {
                                        "event_type": "function_result",
                                        "call_id": fc_id,
                                        "name": fc_name,
                                        "result": {"accepted": True},
                                    }
                                )
                            )

                # Once we observe feedback & tool call (or after 12s), probe cancellation
                elapsed = time.monotonic() - t_prompt
                if (
                    (tool_calls and first_feedback_ms is not None and elapsed > 6.0)
                    or (first_feedback_ms is not None and elapsed > 12.0)
                ) and not sent_cancel:
                    sent_cancel = True
                    with httpx.Client() as hc:
                        cancel_result = _cancel_interaction(hc, api_key, interaction_id)
                        delete_result = _delete_interaction(hc, api_key, interaction_id)
                    # Also test client-side WS interaction.cancel event
                    try:
                        await ws.send(json.dumps({"event_type": "interaction.cancel"}))
                    except Exception:
                        closed_after_cancel = True
                    cancel_deadline = time.monotonic() + 3.0
                    while time.monotonic() < cancel_deadline:
                        try:
                            post_raw = await asyncio.wait_for(ws.recv(), timeout=1.0)
                            if isinstance(post_raw, bytes):
                                try:
                                    post_raw = post_raw.decode("utf-8")
                                except UnicodeDecodeError:
                                    continue
                            if isinstance(post_raw, str):
                                pev = json.loads(post_raw)
                                pet = str(pev.get("event_type") or "")
                                if pet not in events_seen:
                                    events_seen.append(pet)
                                if "canceled" in pet or "completed" in pet or "terminated" in pet:
                                    ws_cancel_ack = True
                                    closed_after_cancel = True
                                    break
                        except asyncio.TimeoutError:
                            continue
                        except Exception:
                            closed_after_cancel = True
                            break
                    break

            if not sent_cancel:
                with httpx.Client() as hc:
                    cancel_result = _cancel_interaction(hc, api_key, interaction_id)
                    delete_result = _delete_interaction(hc, api_key, interaction_id)
                try:
                    await ws.send(json.dumps({"event_type": "interaction.cancel"}))
                except Exception:
                    pass
            ws_close_code = ws.close_code
            return {
                "ws_tested": True,
                "model_id": model_id,
                "connect_ms": connect_ms,
                "first_feedback_ms": first_feedback_ms,
                "total_session_s": round(time.monotonic() - t_start, 2),
                "events_seen": events_seen,
                "sample_events": sample_events,
                "tool_calls": tool_calls,
                "audio_chunks": audio_chunks,
                "text_excerpt": "".join(text_snippets)[:300],
                "server_cancel_probe": cancel_result,
                "server_delete_probe": delete_result,
                "ws_cancel_event_acked": ws_cancel_ack,
                "ws_observed_terminal_after_cancel": closed_after_cancel,
                "ws_close_code": ws_close_code,
            }
    except Exception as exc:
        ws_error = f"{type(exc).__name__}: {str(exc)[:260]}"
        with httpx.Client() as hc:
            cancel_result = _cancel_interaction(hc, api_key, interaction_id)
        return {
            "ws_tested": True,
            "model_id": model_id,
            "ws_error": ws_error,
            "total_session_s": round(time.monotonic() - t_start, 2),
            "events_seen": events_seen,
            "server_cancel_probe": cancel_result,
        }


def main() -> int:
    load_local_env(ROOT)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--models",
        nargs="+",
        default=["gemini-live-1", "gemini-live-duplex-1"],
    )
    parser.add_argument("--authorize-spend-usd", type=float, default=0.0)
    parser.add_argument("--max-requests", type=int, default=4)
    parser.add_argument("--ledger", type=Path, default=DEFAULT_LEDGER)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    est_total = round(
        sum(estimate_live_session_cost_usd(m, 30.0, video_enabled=True) for m in args.models),
        6,
    )
    if args.dry_run:
        print(
            json.dumps(
                {
                    "mode": "dry_run",
                    "models": args.models,
                    "est_30s_per_model_total_usd": est_total,
                    "gemini_key_available": check_credential_readiness().gemini_api_key_available,
                },
                indent=2,
            )
        )
        return 0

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

    # Extract 1 replay frame from existing Origami Part 1 derivative (at 00:45 — mid-fold)
    sample_video = (
        ROOT / "media" / "derivatives" / "hexagonal_origami_box_part_1" / "playable_000_135.webm"
    )
    if not sample_video.is_file():
        sample_video = ROOT / "media" / "raw" / "hexagonal_origami_box_part_1.ogv"
    frame_path = ROOT / "reports" / "local" / "phase3" / "spike_replay_frame_045s.jpg"
    frame_jpeg = _extract_test_frame_jpeg(sample_video, 45.0, frame_path)

    results = []
    with httpx.Client() as hc:
        for model_id in args.models:
            est_cost = estimate_live_session_cost_usd(model_id, 30.0, video_enabled=True)
            try:
                guard.check_preflight(est_cost)
            except (AuthorizationRequiredError, BudgetExceededError) as exc:
                results.append({"model_id": model_id, "blocked": str(exc)})
                continue

            run_id = f"live-spike-{uuid.uuid4().hex[:8]}"
            created = _create_interaction_and_token(hc, api_key, model_id)
            if not created.get("ok"):
                ledger.record(
                    run_id=run_id,
                    model_id=model_id,
                    input_tokens=0,
                    output_tokens=0,
                    thinking_tokens=0,
                    cost_usd=0.0,
                    note=f"failed at {created.get('stage')} HTTP {created.get('http_status')}",
                )
                results.append({"model_id": model_id, **created})
                continue

            interaction_id = str(created["interaction_id"])
            ephemeral_token = str(created.pop("_ephemeral_token"))
            probe = asyncio.run(
                _run_ws_probe(
                    interaction_id=interaction_id,
                    auth_token=ephemeral_token,
                    frame_jpeg=frame_jpeg,
                    api_key=api_key,
                    model_id=model_id,
                )
            )
            dur_s = max(1.0, float(probe.get("total_session_s", 10.0)))
            est_actual = estimate_live_session_cost_usd(model_id, dur_s, video_enabled=True)
            ledger.record(
                run_id=run_id,
                model_id=model_id,
                input_tokens=0,
                output_tokens=0,
                thinking_tokens=0,
                cost_usd=est_actual,
                note=f"spike_replay_frame dur={dur_s:.1f}s (conservative duration-based estimate)",
            )
            results.append(
                {
                    "model_id": model_id,
                    "run_id": run_id,
                    "conservative_cost_usd": est_actual,
                    "create_and_token": created,
                    "probe": probe,
                }
            )

    payload = {
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "label": "technical_replay_spike_not_human_session",
        "ledger_spend_usd": ledger.cumulative_spend_usd,
        "ledger_requests": ledger.request_count,
        "results": results,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(payload, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
