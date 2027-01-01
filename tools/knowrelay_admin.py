"""Owner-only CLI for inspecting KnowRelay budgets, users, pool limits, and concurrency."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import httpx

DEFAULT_ORIGIN = "https://knowrelay.elasticbanana.com"


def _read_owner_token() -> str:
    tok = (os.environ.get("KNOWRELAY_OWNER_TOKEN") or "").strip()
    if tok:
        return tok
    for path in (Path.home() / ".config" / "secrets" / "knowrelay.env", Path(".env")):
        if path.is_file():
            for line in path.read_text(encoding="utf-8").splitlines():
                s = line.strip()
                if s.startswith("KNOWRELAY_OWNER_TOKEN="):
                    val = s.split("=", 1)[1].strip().strip("'\"")
                    if val:
                        return val
    raise SystemExit(
        "KNOWRELAY_OWNER_TOKEN not found in env, ~/.config/secrets/knowrelay.env, or .env"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default=DEFAULT_ORIGIN)
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser(
        "summary",
        help="Show global pool, active reservations, users, and recent ledger.",
    )

    pool = sub.add_parser(
        "pool",
        help="Update global pool limit, default user credit, or concurrency.",
    )
    pool.add_argument("--pool-limit-usd", type=float)
    pool.add_argument("--default-user-credit-usd", type=float)
    pool.add_argument("--max-global-concurrent-live", type=int)
    pool.add_argument("--max-user-concurrent-live", type=int)
    pool.add_argument("--live-session-duration-s", type=int)
    pause_grp = pool.add_mutually_exclusive_group()
    pause_grp.add_argument("--pause-inference", action="store_true")
    pause_grp.add_argument("--resume-inference", action="store_true")

    term = sub.add_parser(
        "terminate",
        help="Terminate an active live coaching session by reservation/session ID.",
    )
    term.add_argument("session_id")

    credit = sub.add_parser(
        "credit",
        help="Adjust an individual user's credit balance by Google sub.",
    )
    credit.add_argument("google_sub")
    credit.add_argument("--set-usd", type=float)
    credit.add_argument("--add-usd", type=float)
    credit.add_argument("--note", default="owner_cli_adjustment")

    args = parser.parse_args()
    tok = _read_owner_token()
    headers = {"Authorization": f"Bearer {tok}", "Content-Type": "application/json"}

    with httpx.Client(timeout=20.0) as client:
        if args.cmd == "summary":
            r = client.get(f"{args.origin}/api/admin/summary", headers=headers)
        elif args.cmd == "pool":
            payload = {
                k: v
                for k, v in {
                    "pool_limit_usd": args.pool_limit_usd,
                    "default_user_credit_usd": args.default_user_credit_usd,
                    "max_global_concurrent_live": args.max_global_concurrent_live,
                    "max_user_concurrent_live": args.max_user_concurrent_live,
                    "live_session_duration_s": args.live_session_duration_s,
                }.items()
                if v is not None
            }
            if args.pause_inference:
                payload["inference_paused"] = True
            elif args.resume_inference:
                payload["inference_paused"] = False
            r = client.post(f"{args.origin}/api/admin/pool", headers=headers, json=payload)
        elif args.cmd == "terminate":
            r = client.post(
                f"{args.origin}/api/admin/sessions/{args.session_id}/terminate",
                headers=headers,
            )
        else:
            payload = {"note": args.note}
            if args.set_usd is not None:
                payload["set_credit_limit_usd"] = args.set_usd
            if args.add_usd is not None:
                payload["add_credit_usd"] = args.add_usd
            r = client.post(
                f"{args.origin}/api/admin/users/{args.google_sub}/credit",
                headers=headers,
                json=payload,
            )
        r.raise_for_status()
        print(json.dumps(r.json(), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
