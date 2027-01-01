"""End-to-end live production verification against https://knowrelay.elasticbanana.com/.

Verifies:
- All 4 published packages via public GET /api/packages and /api/packages/:id (no auth).
- All 4 R2-hosted WebM videos return HTTP 206 Partial Content with Accept-Ranges: bytes.
- Real Playwright Chromium playback, evidence seeking, language switching preserving state,
  desktop (1440x900) & mobile (390x844) 0px overflow, 0 console/page errors, screenshots.
- CFLab Analytics beacon fires on UTM-tagged landing URL without polluting canonical URL.
- Live session broker rejects unauthenticated calls (401/403) and succeeds for ONE
  owner-authenticated create -> DELETE terminate round-trip, logging conservative spend
  into git-ignored reports/local/phase4/deploy-live-ledger.json (<= $2.00 cap).

Never prints GEMINI_API_KEY, KNOWRELAY_OWNER_TOKEN, or ephemeral auth_token values.
"""

from __future__ import annotations

import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx
from knowrelay_core.budget import BudgetLedger, estimate_live_session_cost_usd
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://knowrelay.elasticbanana.com"
SHOT_DIR = ROOT / "reports" / "local" / "phase4" / "screenshots"
LEDGER_PATH = ROOT / "reports" / "local" / "phase4" / "deploy-live-ledger.json"
EXPECTED_PACKAGES = (
    "pottery-p1-seq",
    "enxertia-p1-full-segmented-v2",
    "origami-p1-multivideo",
    "origami-p3-part1-full",
)
EXPECTED_MEDIA = (
    "pottery_02",
    "enxertia_por_garfagem",
    "hexagonal_origami_box_part_1",
    "hexagonal_origami_box_part_2",
)


def _read_owner_token() -> str:
    tok = (os.environ.get("KNOWRELAY_OWNER_TOKEN") or "").strip()
    if tok:
        return tok
    for path in (Path.home() / ".config" / "secrets" / "knowrelay.env", ROOT / ".env"):
        if path.is_file():
            for line in path.read_text(encoding="utf-8").splitlines():
                s = line.strip()
                if s.startswith("KNOWRELAY_OWNER_TOKEN="):
                    val = s.split("=", 1)[1].strip().strip("'\"")
                    if val:
                        return val
    return ""


def _wait_seek(page, sel: str, expected_sec: float, tol_s: float = 2.5) -> float:
    deadline = time.monotonic() + 20.0
    last = -1.0
    while time.monotonic() < deadline:
        info = page.evaluate(
            """(s) => {
                const v = document.querySelector(s);
                if (!v) return null;
                return { rs: v.readyState, ct: v.currentTime, seeking: v.seeking };
            }""",
            sel,
        )
        if info and info["rs"] >= 1 and not info["seeking"]:
            last = float(info["ct"])
            if abs(last - expected_sec) <= tol_s:
                return last
        page.wait_for_timeout(200)
    raise AssertionError(f"Live video {sel} did not seek near {expected_sec}s (last={last:.2f}s)")


def main() -> int:
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    report: dict[str, object] = {"origin": ORIGIN, "checks": [], "screenshots": []}
    checks: list[str] = report["checks"]  # type: ignore[assignment]
    shots: list[str] = report["screenshots"]  # type: ignore[assignment]

    with httpx.Client(timeout=20.0) as hc:
        # 1. Public packages API (no auth)
        idx = hc.get(f"{ORIGIN}/api/packages")
        assert idx.status_code == 200, f"/api/packages HTTP {idx.status_code}"
        pkg_ids = {p["package_id"] for p in idx.json().get("packages", [])}
        for pid in EXPECTED_PACKAGES:
            assert pid in pkg_ids, f"Missing {pid} in /api/packages"
            pr = hc.get(f"{ORIGIN}/api/packages/{pid}")
            assert pr.status_code == 200, f"/api/packages/{pid} HTTP {pr.status_code}"
        checks.append(f"public_packages_api_ok({len(EXPECTED_PACKAGES)} packages)")

        # 2. R2 HTTP 206 byte-range check on all 4 videos
        media_results = {}
        for mid in EXPECTED_MEDIA:
            mr = hc.get(f"{ORIGIN}/media/{mid}", headers={"Range": "bytes=0-1023"})
            assert mr.status_code == 206, f"/media/{mid} expected 206, got {mr.status_code}"
            assert mr.headers.get("accept-ranges") == "bytes"
            assert mr.headers.get("content-type", "").startswith("video/webm")
            assert len(mr.content) == 1024
            media_results[mid] = {
                "status": mr.status_code,
                "content_range": mr.headers.get("content-range"),
            }
        report["media_range_checks"] = media_results
        checks.append("all_4_r2_videos_http_206_webm")

        # 3. Security headers check: non-learn vs learn
        home_hdr = hc.get(f"{ORIGIN}/").headers
        assert "camera=(), microphone=()" in (home_hdr.get("permissions-policy") or "")
        assert "generativelanguage" not in (home_hdr.get("content-security-policy") or "")
        learn_hdr = hc.get(f"{ORIGIN}/learn/origami-p3-part1-full/").headers
        assert "camera=(self), microphone=(self)" in (learn_hdr.get("permissions-policy") or "")
        assert "wss://generativelanguage.googleapis.com" in (
            learn_hdr.get("content-security-policy") or ""
        )
        checks.append("route_scoped_security_headers_live_ok")

        # 4. Unauthenticated Live session broker MUST fail closed (401/403)
        unauth = hc.post(
            f"{ORIGIN}/api/live/sessions",
            headers={"Origin": ORIGIN, "X-KnowRelay-CSRF": "1"},
            json={
                "package_id": "origami-p3-part1-full",
                "action_id": "w01_act_fold_in_half",
                "model": "gemini-live-1",
                "max_duration_seconds": 60,
            },
        )
        assert unauth.status_code == 401, f"Expected 401 unauth, got {unauth.status_code}"
        no_csrf = hc.post(
            f"{ORIGIN}/api/live/sessions",
            headers={"Origin": ORIGIN},
            json={"package_id": "origami-p3-part1-full", "action_id": "w01_act_fold_in_half"},
        )
        assert no_csrf.status_code == 403, f"Expected 403 no-CSRF, got {no_csrf.status_code}"
        checks.append("live_broker_fail_closed_401_403_ok")

        # 5. ONE owner-authenticated create -> terminate live broker round-trip
        owner_tok = _read_owner_token()
        assert len(owner_tok) >= 16, "KNOWRELAY_OWNER_TOKEN missing locally"
        t0 = time.monotonic()
        create_res = hc.post(
            f"{ORIGIN}/api/live/sessions",
            headers={
                "Origin": ORIGIN,
                "X-KnowRelay-CSRF": "1",
                "Authorization": f"Bearer {owner_tok}",
            },
            json={
                "package_id": "origami-p3-part1-full",
                "action_id": "w01_act_fold_in_half",
                "model": "gemini-live-1",
                "max_duration_seconds": 60,
                "system_instruction": "KnowRelay production deployment verification ping.",
            },
        )
        assert create_res.status_code == 201, (
            f"Owner live create failed: HTTP {create_res.status_code} {create_res.text[:200]}"
        )
        grant = create_res.json()
        assert grant.get("interaction_id") and str(grant.get("auth_token", "")).startswith(
            "auth_tokens/"
        )
        term_res = hc.post(
            f"{ORIGIN}/api/live/sessions/{grant['session_id']}/terminate",
            headers={
                "Origin": ORIGIN,
                "X-KnowRelay-CSRF": "1",
                "Authorization": f"Bearer {owner_tok}",
            },
        )
        assert term_res.status_code == 200, f"Terminate HTTP {term_res.status_code}"
        term_json = term_res.json()
        assert term_json.get("upstream_delete_status") == 200
        dur_s = max(1.0, time.monotonic() - t0)
        est_usd = estimate_live_session_cost_usd("gemini-live-1", dur_s)
        ledger = BudgetLedger(LEDGER_PATH)
        ledger.record(
            run_id=f"prod-verify-{grant['session_id']}",
            model_id="gemini-live-1",
            input_tokens=0,
            output_tokens=0,
            thinking_tokens=0,
            cost_usd=est_usd,
            note=(
                f"production_broker_roundtrip dur={dur_s:.1f}s "
                f"delete_http={term_json.get('upstream_delete_status')}"
            ),
        )
        report["live_broker_roundtrip"] = {
            "session_id": grant["session_id"],
            "model": grant["model"],
            "expires_at": grant.get("expires_at"),
            "upstream_delete_status": term_json.get("upstream_delete_status"),
            "duration_s": round(dur_s, 2),
            "conservative_cost_usd": est_usd,
            "deploy_live_ledger_spend_usd": ledger.cumulative_spend_usd,
        }
        checks.append("owner_live_broker_create_and_delete_200_ok")

    # 6. Real Playwright browser checks against live production
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        console_errs: list[str] = []
        page_errs: list[str] = []
        cflab_hits: list[dict[str, object]] = []
        page.on("console", lambda m: console_errs.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: page_errs.append(str(e)))

        def on_req(req) -> None:
            if "analytics.aismallbizguru.com/collect" in req.url:
                try:
                    cflab_hits.append(json.loads(req.post_data or "{}"))
                except Exception:
                    cflab_hits.append({"raw": True})

        page.on("request", on_req)

        # Homepage with UTM params (verify clean canonical + CFLab beacon)
        page.goto(
            f"{ORIGIN}/?utm_source=test&utm_medium=verify&utm_campaign=launch&utm_content=card&utm_term=demo",
            wait_until="networkidle",
        )
        canon = page.locator("link[rel='canonical']").get_attribute("href")
        assert canon == f"{ORIGIN}/", f"Canonical polluted: {canon}"
        assert page.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth")
        shot = SHOT_DIR / "live-home-desktop.png"
        page.screenshot(path=str(shot), full_page=True)
        shots.append(str(shot.relative_to(ROOT)))
        assert cflab_hits, "Expected CFLab Analytics /collect beacon on live homepage"
        assert cflab_hits[0].get("site") == "as_2AOokX2wx8pDf7Y1r06oEI"
        assert cflab_hits[0].get("utm", {}).get("source") == "test"
        checks.append("live_home_canonical_and_cflab_utm_beacon_ok")

        # Library shows all 4 published packages
        page.goto(f"{ORIGIN}/library/", wait_until="networkidle")
        page.wait_for_selector(".pkg-card")
        assert page.locator(".pkg-card").count() == 4
        checks.append("live_library_shows_all_4_packages")

        # Grafting Explorer: side-by-side pt-BR/en + live R2 seek + language switch state preserved
        page.goto(f"{ORIGIN}/explore/enxertia-p1-full-segmented-v2/", wait_until="networkidle")
        page.wait_for_selector(".action-card")
        target_card = page.locator(".action-card").nth(2)
        target_id = target_card.get_attribute("data-action-id")
        target_card.locator(".action-select-btn").click()
        seek_btn = target_card.locator("button.seek-btn").first
        mm_ss = seek_btn.inner_text().replace("Seek ", "").split("–")[0].strip()
        m, s = mm_ss.split(":")
        expected_sec = int(m) * 60 + int(s)
        seek_btn.click()
        actual_sec = _wait_seek(page, "#source-video", expected_sec)
        page.locator("#lang-switcher").select_option("pt-BR")
        assert page.locator(".action-card.is-selected").get_attribute("data-action-id") == target_id
        page.locator("#lang-switcher").select_option("side-by-side")
        shot = SHOT_DIR / "live-grafting-desktop.png"
        page.screenshot(path=str(shot), full_page=True)
        shots.append(str(shot.relative_to(ROOT)))
        checks.append(
            f"live_grafting_r2_seek({actual_sec:.1f}s~{expected_sec}s)_and_lang_switch_ok"
        )

        # Live Origami full Part 1 coaching page + video seek
        page.goto(f"{ORIGIN}/learn/origami-p3-part1-full/", wait_until="networkidle")
        page.wait_for_selector("#step-card")
        assert "44 steps" in page.locator("#progress-summary").inner_text()
        assert "Live Coach: Off" in page.locator("#live-status-badge").inner_text()
        actual_ori = _wait_seek(page, "#practice-video", 20.0, tol_s=5.0)
        shot = SHOT_DIR / "live-origami-desktop.png"
        page.screenshot(path=str(shot), full_page=True)
        shots.append(str(shot.relative_to(ROOT)))
        checks.append(f"live_origami_r2_playback({actual_ori:.1f}s)_and_ui_ok")

        assert not console_errs, f"Live desktop console errors: {console_errs}"
        assert not page_errs, f"Live desktop page errors: {page_errs}"
        checks.append("live_desktop_zero_errors")
        ctx.close()

        # Mobile 390x844
        mctx = browser.new_context(viewport={"width": 390, "height": 844})
        mp = mctx.new_page()
        m_errs: list[str] = []
        mp.on("console", lambda m: m_errs.append(m.text) if m.type == "error" else None)
        for route, shot_name in (
            ("/", None),
            ("/explore/enxertia-p1-full-segmented-v2/", None),
            ("/learn/origami-p3-part1-full/", "live-origami-mobile.png"),
        ):
            mp.goto(f"{ORIGIN}{route}", wait_until="networkidle")
            assert mp.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth"), (
                f"Mobile overflow on {route}"
            )
            if shot_name:
                shot = SHOT_DIR / shot_name
                mp.screenshot(path=str(shot), full_page=True)
                shots.append(str(shot.relative_to(ROOT)))
        assert not m_errs, f"Live mobile console errors: {m_errs}"
        checks.append("live_mobile_390_no_overflow_zero_errors")
        mctx.close()
        browser.close()

    report["timestamp_utc"] = datetime.now(timezone.utc).isoformat()
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
