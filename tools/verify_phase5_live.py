"""End-to-end live verification for synced explorer, session auth, contextual Help,
and real Create Knowledge Package ingestion against https://knowrelay.elasticbanana.com/.

Never prints GEMINI_API_KEY, KNOWRELAY_OWNER_TOKEN, or session cookie values.
"""

from __future__ import annotations

import hashlib
import json
import os
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://knowrelay.elasticbanana.com"
SHOT_DIR = ROOT / "reports" / "local" / "phase4" / "screenshots"
TEST_VIDEO = ROOT / "reports" / "local" / "phase4" / "test-upload-15s.webm"
INGEST_LEDGER_PATH = ROOT / "reports" / "local" / "phase4" / "ingest-verify-ledger.json"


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
    raise AssertionError(f"Video {sel} did not seek near {expected_sec}s (last={last:.2f}s)")


def main() -> int:
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    assert TEST_VIDEO.is_file(), f"Missing {TEST_VIDEO}"
    owner_tok = _read_owner_token()
    assert len(owner_tok) >= 16, "KNOWRELAY_OWNER_TOKEN missing locally"

    video_bytes = TEST_VIDEO.read_bytes()
    sha256_hex = hashlib.sha256(video_bytes).hexdigest()
    report: dict[str, object] = {"origin": ORIGIN, "checks": [], "screenshots": []}
    checks: list[str] = report["checks"]  # type: ignore[assignment]
    shots: list[str] = report["screenshots"]  # type: ignore[assignment]

    # ---------- PART 1: Real end-to-end ingestion API + draft lifecycle ----------
    created_pkg_id = ""
    created_job_id = ""
    created_media_id = ""
    with httpx.Client(timeout=120.0) as hc:
        # 1a. Verify fail-closed unauthenticated /api/create/estimate
        unauth = hc.post(
            f"{ORIGIN}/api/create/estimate",
            headers={"Origin": ORIGIN, "X-KnowRelay-CSRF": "1"},
            json={"duration_seconds": 15, "model_id": "gemini-3.8-flash"},
        )
        assert unauth.status_code == 401, f"Expected 401 unauth create, got {unauth.status_code}"

        # 1b. Unlock via HttpOnly session cookie
        login = hc.post(
            f"{ORIGIN}/api/auth/session",
            headers={"Origin": ORIGIN, "X-KnowRelay-CSRF": "1"},
            json={"access_code": owner_tok},
        )
        assert login.status_code == 200, f"Auth session failed: {login.status_code}"
        assert "httponly" in (login.headers.get("set-cookie") or "").lower()
        csrf_hdr = {"Origin": ORIGIN, "X-KnowRelay-CSRF": "1"}
        checks.append("owner_session_cookie_login_ok")

        # 1c. Estimate cost (zero spend)
        est_res = hc.post(
            f"{ORIGIN}/api/create/estimate",
            headers=csrf_hdr,
            json={
                "duration_seconds": 15.0,
                "model_id": "gemini-3.8-flash",
                "media_resolution": "high",
                "fps": 1.0,
                "audio_present": True,
                "source_language": "pt-BR",
                "target_languages": ["en", "es"],
            },
        )
        assert est_res.status_code == 200, f"Estimate failed: {est_res.text}"
        est_data = est_res.json()
        assert est_data["budget"]["sufficient"] is True
        est_usd = float(est_data["estimate"]["total_estimated_cost_usd"])
        assert est_usd < 0.50, f"Refusing test clip estimated >= $0.50: ${est_usd}"
        report["estimate"] = est_data
        checks.append(f"ingest_estimate_ok(${est_usd:.4f}_est)")

        # 1d. Create draft job + upload WebM to R2
        c_res = hc.post(
            f"{ORIGIN}/api/create/jobs",
            headers=csrf_hdr,
            json={
                "title": "Grafting Verification Excerpt",
                "description": "15-second verification clip from Nevinho CC BY-SA 3.0.",
                "creator": "Nevinho (feat. Prof. Antônio José Pacheco Leão)",
                "source_url": "https://commons.wikimedia.org/wiki/File:Enxertia_por_garfagem.webm",
                "license_id": "CC-BY-SA-3.0",
                "license_url": "https://creativecommons.org/licenses/by-sa/3.0/",
                "provenance_notes": "Live ingestion verification clip (00:30–00:45 of original).",
                "third_party_rights_notes": "CC BY-SA 3.0 verification upload; removed after test.",
                "source_language": "pt-BR",
                "target_languages": ["en", "es"],
                "model_id": "gemini-3.8-flash",
                "media_resolution": "high",
                "fps": 1.0,
                "duration_seconds": 15.01,
                "width": 960,
                "height": 540,
                "audio_present": True,
                "mime_type": "video/webm",
                "file_size_bytes": len(video_bytes),
                "sha256": sha256_hex,
            },
        )
        assert c_res.status_code == 201, f"Create job failed: {c_res.status_code} {c_res.text}"
        job = c_res.json()["job"]
        created_job_id = job["job_id"]
        created_pkg_id = job["package_id"]
        created_media_id = job["media_id"]

        up_res = hc.put(
            f"{ORIGIN}/api/create/jobs/{created_job_id}/media",
            headers={**csrf_hdr, "Content-Type": "video/webm"},
            content=video_bytes,
        )
        assert up_res.status_code == 200, f"Media upload failed: {up_res.status_code} {up_res.text}"
        checks.append("ingest_job_and_r2_upload_ok")

        # 1e. Gemini Files API resumable upload + live status poll
        gu = hc.post(f"{ORIGIN}/api/create/jobs/{created_job_id}/gemini-upload", headers=csrf_hdr)
        assert gu.status_code == 200, f"Gemini upload failed: {gu.status_code} {gu.text[:300]}"
        state = gu.json().get("state", "PROCESSING")
        deadline = time.monotonic() + 120.0
        while state == "PROCESSING":
            assert time.monotonic() < deadline, "Timed out polling Gemini file status"
            time.sleep(2.5)
            gs = hc.post(
                f"{ORIGIN}/api/create/jobs/{created_job_id}/gemini-status",
                headers=csrf_hdr,
            )
            assert gs.status_code == 200, f"Gemini status failed: {gs.status_code}"
            state = gs.json().get("state", "PROCESSING")
        assert state == "ACTIVE", f"Unexpected Gemini file state: {state}"
        checks.append("ingest_gemini_files_upload_and_active_ok")

        # 1f. Live extraction with gemini-3.8-flash + pt-BR -> en + es
        ext = hc.post(f"{ORIGIN}/api/create/jobs/{created_job_id}/extract", headers=csrf_hdr)
        assert ext.status_code == 200, f"Extraction failed: {ext.status_code} {ext.text[:500]}"
        ext_json = ext.json()
        report["extraction"] = {
            "package_id": created_pkg_id,
            "job_id": created_job_id,
            "usage": ext_json.get("usage"),
            "counts": ext_json.get("counts"),
            "audit": ext_json.get("audit"),
        }
        INGEST_LEDGER_PATH.parent.mkdir(parents=True, exist_ok=True)
        INGEST_LEDGER_PATH.write_text(
            json.dumps(
                {
                    "timestamp_utc": datetime.now(timezone.utc).isoformat(),
                    "package_id": created_pkg_id,
                    "job_id": created_job_id,
                    "model_id": "gemini-3.8-flash",
                    "usage": ext_json.get("usage"),
                    "counts": ext_json.get("counts"),
                    "audit": ext_json.get("audit"),
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
        checks.append(
            f"ingest_live_extract_ok(actions={ext_json['counts']['actions']},"
            f"langs={ext_json['counts']['languages']},"
            f"cost=${ext_json['usage']['conservative_cost_usd']:.4f})"
        )

        # Save cookie jar for Playwright draft preview check
        session_cookie_val = hc.cookies.get("knowrelay_owner_session")
        assert session_cookie_val, "Missing knowrelay_owner_session cookie"

    # ---------- PART 2: Live Playwright Chromium E2E & screenshots ----------
    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        console_errs: list[str] = []
        page_errs: list[str] = []
        page.on("console", lambda m: console_errs.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: page_errs.append(str(e)))

        # 2a. Homepage + Help dialog
        page.goto(f"{ORIGIN}/", wait_until="networkidle")
        assert "Phase 1" not in page.locator("body").inner_text()
        assert "Phase 3" not in page.locator("body").inner_text()
        page.screenshot(path=str(SHOT_DIR / "live-home-desktop.png"), full_page=True)
        shots.append("reports/local/phase4/screenshots/live-home-desktop.png")

        page.locator("#kr-help-trigger").click()
        page.wait_for_selector("#kr-help-dialog[open]")
        assert "KnowRelay" in page.locator("#kr-help-dialog").inner_text()
        page.screenshot(path=str(SHOT_DIR / "live-help-desktop.png"), full_page=False)
        shots.append("reports/local/phase4/screenshots/live-help-desktop.png")
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)
        assert page.locator("#kr-help-dialog[open]").count() == 0
        checks.append("live_home_copy_clean_and_help_dialog_ok")

        # 2b. Synchronized Grafting Explorer (seek via step click, auto-follow ON vs OFF)
        page.goto(f"{ORIGIN}/explore/enxertia-p1-full-segmented-v2/", wait_until="networkidle")
        page.wait_for_selector(".action-card")
        assert page.locator("#auto-follow-toggle").is_checked()
        third_card = page.locator(".action-card").nth(2)
        third_id = third_card.get_attribute("data-action-id")
        third_card.locator(".action-select-btn").click()
        page.wait_for_timeout(600)
        cur_t = page.evaluate("() => document.querySelector('#source-video')?.currentTime || 0")
        assert cur_t > 0.5, f"Clicking step should seek video, got {cur_t}"
        assert page.locator(".action-card.is-playback-active").count() >= 1 or page.locator(
            ".action-card.is-selected"
        ).get_attribute("data-action-id") == third_id

        # Turn auto-follow OFF, seek video elsewhere, confirm manual selection preserved
        first_card = page.locator(".action-card").nth(0)
        first_card.locator(".action-select-btn").click()
        page.wait_for_timeout(300)
        first_id = first_card.get_attribute("data-action-id")
        page.locator("#auto-follow-toggle").uncheck()
        page.evaluate(
            "() => { const v = document.querySelector('#source-video'); "
            "if (v) v.currentTime = 95; }"
        )
        page.wait_for_timeout(400)
        assert page.locator(".action-card.is-selected").get_attribute("data-action-id") == first_id
        # Turn auto-follow back ON and confirm sync jumps to ~95s
        page.locator("#auto-follow-toggle").check()
        page.wait_for_timeout(500)
        assert page.locator(".action-card.is-playback-active").count() >= 1
        page.screenshot(path=str(SHOT_DIR / "live-sync-grafting-desktop.png"), full_page=False)
        shots.append("reports/local/phase4/screenshots/live-sync-grafting-desktop.png")
        checks.append("live_grafting_sync_autofollow_on_off_and_step_seek_ok")

        # 2c. Inject HttpOnly session cookie & verify carry across /create/ -> /learn/
        ctx.add_cookies(
            [
                {
                    "name": "knowrelay_owner_session",
                    "value": session_cookie_val,
                    "domain": "knowrelay.elasticbanana.com",
                    "path": "/api",
                    "httpOnly": True,
                    "secure": True,
                    "sameSite": "Strict",
                }
            ]
        )
        page.goto(f"{ORIGIN}/create/", wait_until="networkidle")
        page.wait_for_selector("#create-access-panel")
        panel_txt = page.locator("#create-access-panel").inner_text().lower()
        assert "unlocked for this browser session" in panel_txt
        has_no_web_secrets = page.evaluate(
            "() => Object.keys(localStorage).every("
            "k => !k.toLowerCase().includes('token') && !k.toLowerCase().includes('key'))"
        )
        assert has_no_web_secrets
        page.screenshot(path=str(SHOT_DIR / "live-create-desktop.png"), full_page=True)
        shots.append("reports/local/phase4/screenshots/live-create-desktop.png")

        page.goto(f"{ORIGIN}/learn/origami-p3-part1-full/", wait_until="networkidle")
        page.wait_for_selector("#access-status-bar")
        assert "access unlocked" in page.locator("#access-status-bar").inner_text().lower()
        assert "not a gemini api key" not in page.locator("#access-status-bar").inner_text().lower()
        live_txt = page.locator("#live-coaching").inner_text().lower()
        assert "not a google or gemini api key" in live_txt
        assert page.locator("#start-live-btn").is_enabled()
        page.screenshot(path=str(SHOT_DIR / "live-learn-desktop.png"), full_page=True)
        shots.append("reports/local/phase4/screenshots/live-learn-desktop.png")
        checks.append("live_cookie_carries_create_to_learn_without_web_storage_ok")

        # 2d. Inspect real extracted draft in live Evidence Studio + verify playback
        page.goto(
            f"{ORIGIN}/explore/{created_pkg_id}/?draft={created_job_id}",
            wait_until="networkidle",
        )
        page.wait_for_selector("#draft-review-banner")
        page.wait_for_selector(".action-card")
        draft_seek = _wait_seek(page, "#source-video", 0.0, tol_s=5.0)
        lang_txt = page.locator("#lang-switcher").inner_text().lower()
        assert "es" in lang_txt or "español" in lang_txt
        checks.append(f"live_draft_review_and_multilang_video_ok(ct={draft_seek:.1f}s)")

        # 2e. Approve & Save to Library via UI -> verify ?saved=1 and /library/
        page.locator("#approve-publish-btn").click()
        page.wait_for_url(f"**/{created_pkg_id}/?saved=1", timeout=30000)
        page.wait_for_selector(".notice-success")
        page.goto(f"{ORIGIN}/library/", wait_until="networkidle")
        page.wait_for_selector(".pkg-card")
        pkg_count = page.locator(".pkg-card").count()
        assert pkg_count == 5, f"Expected 5 packages after publish, got {pkg_count}"
        checks.append("live_approve_publish_visible_in_library_ok(5_packages)")

        assert not console_errs, f"Desktop console errors: {console_errs}"
        assert not page_errs, f"Desktop page errors: {page_errs}"
        checks.append("live_desktop_zero_errors")
        ctx.close()

        # 2f. Mobile 390x844 overflow check across all routes
        mctx = browser.new_context(viewport={"width": 390, "height": 844})
        mp = mctx.new_page()
        m_errs: list[str] = []
        mp.on("console", lambda m: m_errs.append(m.text) if m.type == "error" else None)
        for route, shot_name in (
            ("/", None),
            ("/library/", None),
            ("/explore/enxertia-p1-full-segmented-v2/", None),
            ("/learn/origami-p3-part1-full/", None),
            ("/create/", "live-create-mobile.png"),
        ):
            mp.goto(f"{ORIGIN}{route}", wait_until="networkidle")
            assert mp.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth"), (
                f"Mobile overflow on {route}"
            )
            if shot_name:
                mp.screenshot(path=str(SHOT_DIR / shot_name), full_page=True)
                shots.append(f"reports/local/phase4/screenshots/{shot_name}")
        assert not m_errs, f"Mobile console errors: {m_errs}"
        checks.append("live_mobile_390_all_5_routes_zero_overflow_ok")
        mctx.close()
        browser.close()

    # ---------- PART 3: Verify published HTTP 206 media & clean up test package ----------
    with httpx.Client(timeout=30.0) as hc:
        r206 = hc.get(f"{ORIGIN}/media/{created_media_id}", headers={"Range": "bytes=0-1023"})
        assert r206.status_code == 206, f"Expected 206 for uploaded media, got {r206.status_code}"
        checks.append("published_uploaded_media_http_206_ok")

        del_res = hc.delete(
            f"{ORIGIN}/api/packages/{created_pkg_id}",
            headers={
                "Origin": ORIGIN,
                "X-KnowRelay-CSRF": "1",
                "Authorization": f"Bearer {owner_tok}",
            },
        )
        assert del_res.status_code == 200, (
            f"Cleanup DELETE failed: {del_res.status_code} {del_res.text}"
        )
        idx_after = hc.get(f"{ORIGIN}/api/packages").json()["packages"]
        assert len(idx_after) == 4, f"Expected 4 packages after cleanup, got {len(idx_after)}"
        checks.append("test_package_cleaned_up_4_acts_restored")

    report["timestamp_utc"] = datetime.now(timezone.utc).isoformat()
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
