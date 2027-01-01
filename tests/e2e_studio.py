"""End-to-end Playwright browser verification for KnowRelay Phase 2 Evidence Explorer Studio.

Run with:
    uv run --with playwright python tests/e2e_studio.py

Starts the local Vite dev server (127.0.0.1:4173), runs all Phase 2 Section 11 assertions
across desktop (1440x900) and mobile (390x844), saves screenshots to git-ignored
reports/local/phase2/screenshots/, and shuts down the dev server cleanly.
"""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import Page, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
APP_DIR = ROOT / "app"
SCREENSHOT_DIR = ROOT / "reports" / "local" / "phase3" / "screenshots"
BASE_URL = "http://127.0.0.1:4173"


def wait_for_server(url: str, timeout_s: float = 25.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2.0) as resp:
                if resp.status == 200:
                    return
        except (urllib.error.URLError, TimeoutError):
            time.sleep(0.25)
    raise RuntimeError(f"Vite dev server did not become ready at {url} within {timeout_s}s")


def assert_no_horizontal_overflow(page: Page, label: str) -> None:
    metrics = page.evaluate(
        "() => ({ scrollWidth: document.documentElement.scrollWidth,"
        " innerWidth: window.innerWidth })"
    )
    if metrics["scrollWidth"] > metrics["innerWidth"]:
        raise AssertionError(
            f"Horizontal overflow on {label}: "
            f"scrollWidth={metrics['scrollWidth']} > innerWidth={metrics['innerWidth']}"
        )


def wait_for_video_seek(
    page: Page, selector: str, expected_sec: float, tol_s: float = 1.5
) -> float:
    deadline = time.monotonic() + 12.0
    last_time = -1.0
    while time.monotonic() < deadline:
        info = page.evaluate(
            """(sel) => {
                const v = document.querySelector(sel);
                if (!v) return null;
                return {
                    readyState: v.readyState,
                    currentTime: v.currentTime,
                    seeking: v.seeking,
                    src: v.getAttribute('src') || '',
                };
            }""",
            selector,
        )
        if info and info["readyState"] >= 1 and not info["seeking"]:
            last_time = float(info["currentTime"])
            if abs(last_time - expected_sec) <= tol_s:
                return last_time
        page.wait_for_timeout(150)
    raise AssertionError(
        f"Video {selector} did not seek near {expected_sec:.2f}s (last observed {last_time:.2f}s)"
    )


def run_checks() -> dict[str, object]:
    SCREENSHOT_DIR.mkdir(parents=True, exist_ok=True)
    proc = subprocess.Popen(
        ["npm", "run", "dev"],
        cwd=str(APP_DIR),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=True,
    )
    results: dict[str, object] = {"checks": [], "screenshots": []}
    checks: list[str] = results["checks"]  # type: ignore[assignment]
    screenshots: list[str] = results["screenshots"]  # type: ignore[assignment]

    try:
        wait_for_server(f"{BASE_URL}/api/health")
        checks.append("dev_server_health_ok")

        with sync_playwright() as p:
            browser = p.chromium.launch()

            # --- Desktop primary journey ---
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            console_errors: list[str] = []
            page_errors: list[str] = []
            external_requests: list[str] = []

            page.on(
                "console",
                lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
            )
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            def track_request(req) -> None:
                parsed = urlparse(req.url)
                if parsed.scheme in ("http", "https") and parsed.netloc != "127.0.0.1:4173":
                    external_requests.append(req.url)

            page.on("request", track_request)

            # 1. Homepage & navigation
            page.goto(f"{BASE_URL}/", wait_until="networkidle")
            assert page.locator("h1").inner_text().strip() == "Human knowledge. Passed forward."
            assert_no_horizontal_overflow(page, "home@1440")
            shot = SCREENSHOT_DIR / "home-desktop.png"
            page.screenshot(path=str(shot), full_page=True)
            screenshots.append(str(shot.relative_to(ROOT)))
            checks.append("home_render_and_screenshot_desktop")

            # Keyboard-only Tab + Enter navigation from Home to Library
            page.keyboard.press("Tab")  # skip link
            focused_href = page.evaluate("() => document.activeElement?.getAttribute('href')")
            assert focused_href == "#main", f"Expected skip link focused first, got {focused_href}"
            lib_link = page.locator("header nav a[href='/library/']")
            lib_link.focus()
            page.keyboard.press("Enter")
            page.wait_for_url("**/library/")
            page.wait_for_selector(".pkg-card")
            checks.append("keyboard_navigation_home_to_library")

            # 2. Library: all 3 real Phase 1 packages visible
            assert_no_horizontal_overflow(page, "library@1440")
            lib_text = page.locator("#library-grid").inner_text()
            for expected_id in (
                "pottery-p1-seq",
                "enxertia-p1-full-segmented-v2",
                "origami-p1-multivideo",
            ):
                assert (
                    page.locator(f"#library-grid a[href='/explore/{expected_id}/']").count() >= 1
                ), f"Missing library link for {expected_id}"
            for expected_sub in ("ceramic pot", "cleft grafting", "hexagonal"):
                assert expected_sub in lib_text.lower(), f"Missing {expected_sub} in library"
            assert lib_text.count("Local Phase 1 Extraction") >= 3
            checks.append("library_lists_all_three_phase1_packages")

            # Also verify Methodology, About, and 404 routes
            for route, heading_sub in (
                ("/methodology/", "How KnowRelay extracts"),
                ("/about/", "Project vision, credits"),
                ("/404.html", "could not find that page"),
            ):
                page.goto(f"{BASE_URL}{route}", wait_until="networkidle")
                assert heading_sub.lower() in page.locator("h1").inner_text().lower()
                assert_no_horizontal_overflow(page, f"{route}@1440")
            checks.append("methodology_about_404_ok")

            # 3. Explore Act II — Grafting (bilingual, seek, lang switch, claims, conflicts)
            page.goto(
                f"{BASE_URL}/explore/enxertia-p1-full-segmented-v2/", wait_until="networkidle"
            )
            page.wait_for_selector(".action-card")
            assert_no_horizontal_overflow(page, "explore-grafting@1440")
            # Confirm side-by-side default
            assert page.locator("#lang-switcher").input_value() == "side-by-side"
            insp_lower = page.locator("#panel-inspector").inner_text().lower()
            assert "original (pt-br)" in insp_lower
            assert "english interpretation" in insp_lower

            # Select a later action & seek evidence
            action_cards = page.locator(".action-card")
            assert action_cards.count() >= 5
            target_card = action_cards.nth(2)
            target_action_id = target_card.get_attribute("data-action-id")
            target_card.locator(".action-select-btn").click()
            seek_btn = target_card.locator("button.seek-btn").first
            seek_ev_label = seek_btn.inner_text()
            # Parse MM:SS start from "Seek MM:SS–MM:SS"
            mm_ss = seek_ev_label.replace("Seek ", "").split("–")[0].strip()
            parts = mm_ss.split(":")
            expected_sec = int(parts[0]) * 60 + int(parts[1])
            seek_btn.click()
            actual_sec = wait_for_video_seek(page, "#source-video", expected_sec, tol_s=2.0)
            checks.append(f"grafting_video_seek_ok({actual_sec:.1f}s~{expected_sec}s)")

            # Language switching preserves selectedActionId and active tab
            page.locator("#lang-switcher").select_option("pt-BR")
            selected_after_pt = page.locator(".action-card.is-selected").get_attribute(
                "data-action-id"
            )
            assert selected_after_pt == target_action_id, "selectedActionId lost on pt-BR switch"
            insp_pt = page.locator("#panel-inspector").inner_text().lower()
            assert "original (pt-br)" in insp_pt
            assert "english interpretation" not in insp_pt

            page.locator("#lang-switcher").select_option("en")
            selected_after_en = page.locator(".action-card.is-selected").get_attribute(
                "data-action-id"
            )
            assert selected_after_en == target_action_id, "selectedActionId lost on en switch"
            page.locator("#lang-switcher").select_option("side-by-side")
            selected_after_sbs = page.locator(".action-card.is-selected").get_attribute(
                "data-action-id"
            )
            assert selected_after_sbs == target_action_id, (
                "selectedActionId lost on side-by-side switch"
            )
            checks.append("grafting_lang_switch_preserves_state")

            shot = SCREENSHOT_DIR / "explore-grafting-desktop.png"
            page.screenshot(path=str(shot), full_page=True)
            screenshots.append(str(shot.relative_to(ROOT)))

            # Claims tab epistemic badges
            page.locator("#tab-claims").click()
            claims_text = page.locator("#panel-inspector").inner_text()
            assert "Observed Action" in claims_text
            assert "Spoken Instruction" in claims_text
            assert "Evidence links are not proof" in claims_text
            checks.append("grafting_claims_epistemic_labels_ok")

            # Glossary tab
            page.locator("#tab-glossary").click()
            assert page.locator(".glossary-card").count() >= 5
            checks.append("grafting_glossary_ok")

            # Uncertainty & conflicts tab
            page.locator("#tab-uncertainty").click()
            unc_text = page.locator("#panel-inspector").inner_text().lower()
            assert "unanswered questions" in unc_text
            assert "conflicting observations" in unc_text
            assert "window a" in unc_text and "window b" in unc_text
            checks.append("grafting_uncertainty_and_conflicts_ok")

            # 4. Explore Act I — Pottery (honest und Visual Observation Mode)
            page.goto(f"{BASE_URL}/explore/pottery-p1-seq/", wait_until="networkidle")
            page.wait_for_selector(".action-card")
            assert_no_horizontal_overflow(page, "explore-pottery@1440")
            body_text = page.locator("#main").inner_text()
            assert "Visual observation mode" in body_text
            assert "No spoken language was confirmed" in body_text
            page.locator("#tab-evidence").click()
            ev_text = page.locator("#panel-inspector").inner_text()
            assert "No spoken excerpt recorded" in ev_text
            shot = SCREENSHOT_DIR / "explore-pottery-desktop.png"
            page.screenshot(path=str(shot), full_page=True)
            screenshots.append(str(shot.relative_to(ROOT)))
            checks.append("pottery_und_honest_mode_ok")

            # 5. Explore Act III — Origami (multi-video switcher + Part 2 seek)
            page.goto(f"{BASE_URL}/explore/origami-p1-multivideo/", wait_until="networkidle")
            page.wait_for_selector("#source-switcher button")
            assert page.locator("#source-switcher button").count() == 2
            page.locator("#tab-evidence").click()
            part2_card = page.locator(".evidence-card").filter(has_text="Part 2").first
            p2_btn = part2_card.locator("button.seek-btn")
            p2_mm_ss = p2_btn.inner_text().replace("Seek ", "").split("–")[0].strip()
            p2_parts = p2_mm_ss.split(":")
            p2_expected = int(p2_parts[0]) * 60 + int(p2_parts[1])
            p2_btn.click()
            p2_src = page.locator("#source-video").get_attribute("src") or ""
            assert "hexagonal_origami_box_part_2" in p2_src, f"Expected part 2 src, got {p2_src}"
            p2_actual = wait_for_video_seek(page, "#source-video", p2_expected, tol_s=2.0)
            checks.append(f"origami_multivideo_switch_and_seek_ok({p2_actual:.1f}s~{p2_expected}s)")

            # 6. Practice Mode — Phase 3 full Part 1 workspace & deterministic controls
            page.goto(f"{BASE_URL}/learn/origami-p3-part1-full/", wait_until="networkidle")
            page.wait_for_selector("#step-card")
            assert_no_horizontal_overflow(page, "learn-origami-p3@1440")
            learn_text = page.locator("#main").inner_text()
            assert "Hexagonal Ring Coaching Unit" in learn_text
            assert "Live Coach: Off" in learn_text
            assert "Learner Confirmed" in learn_text
            # Verify empty owner token fails closed without camera prompt or network call
            page.locator("#start-live-btn").click()
            assert (
                "Owner authorization token is required"
                in page.locator("#live-status-msg").inner_text()
            )
            assert "Live Coach: Fallback" in page.locator("#live-status-badge").inner_text()
            # Check a material, complete step 1, mark step 2 needs retry
            first_mat = page.locator("#materials-list input[type='checkbox']").first
            first_mat.check()
            page.locator("#complete-step-btn").click()
            assert "Step 2 of" in page.locator("#step-card").inner_text()
            page.locator("#retry-step-btn").click()
            assert "Recovery guidance" in page.locator("#step-card").inner_text()
            shot = SCREENSHOT_DIR / "learn-origami-p3-desktop.png"
            page.screenshot(path=str(shot), full_page=True)
            screenshots.append(str(shot.relative_to(ROOT)))

            # Reload and assert localStorage persistence
            page.reload(wait_until="networkidle")
            page.wait_for_selector("#step-card")
            assert page.locator("#materials-list input[type='checkbox']").first.is_checked()
            assert "Step 2 of" in page.locator("#step-card").inner_text()
            assert "1 of " in page.locator("#progress-summary").inner_text()
            # Backtrack to Step 1
            page.locator("#prev-step-btn").click()
            assert "Step 1 of" in page.locator("#step-card").inner_text()
            checks.append("origami_p3_practice_failclosed_persistence_retry_backtrack_ok")

            # Assert zero console errors, page errors, and unauthorized external requests
            assert not console_errors, f"Desktop console errors: {console_errors}"
            assert not page_errors, f"Desktop page errors: {page_errors}"
            assert not external_requests, f"Unauthorized external requests: {external_requests}"
            checks.append("desktop_zero_console_page_external_errors")
            ctx.close()

            # --- Edge cases: invalid ID, not-found, and unavailable media fallback ---
            err_ctx = browser.new_context(viewport={"width": 1280, "height": 800})
            err_page = err_ctx.new_page()
            err_page.goto(f"{BASE_URL}/explore/INVALID!!/", wait_until="domcontentloaded")
            err_page.wait_for_function(
                "() => document.querySelector('#studio-title')?.textContent?.includes('Invalid')"
            )
            err_page.goto(f"{BASE_URL}/explore/does-not-exist-pkg/", wait_until="domcontentloaded")
            err_page.wait_for_function(
                "() => document.querySelector('#studio-title')?.textContent?.includes('not found')"
            )
            checks.append("invalid_and_missing_package_states_ok")

            # Abort local-media to verify graceful fallback without breaking explorer
            err_page.route("**/local-media/**", lambda route: route.abort())
            err_page.goto(f"{BASE_URL}/explore/pottery-p1-seq/", wait_until="networkidle")
            err_page.wait_for_selector("#video-fallback:not([hidden])", timeout=8000)
            assert (
                "Source video unavailable locally"
                in err_page.locator("#video-fallback").inner_text()
            )
            assert err_page.locator(".action-card").count() >= 1
            checks.append("unavailable_media_fallback_ok")
            err_ctx.close()

            # --- Mobile viewport (390x844) checks & screenshots ---
            mob_ctx = browser.new_context(viewport={"width": 390, "height": 844})
            mob_page = mob_ctx.new_page()
            mob_console: list[str] = []
            mob_page_errs: list[str] = []
            mob_page.on(
                "console",
                lambda msg: mob_console.append(msg.text) if msg.type == "error" else None,
            )
            mob_page.on("pageerror", lambda err: mob_page_errs.append(str(err)))

            for route, shot_name, wait_sel in (
                ("/", "home-mobile.png", "h1"),
                ("/library/", None, ".pkg-card"),
                (
                    "/explore/enxertia-p1-full-segmented-v2/",
                    "explore-grafting-mobile.png",
                    ".action-card",
                ),
                ("/explore/pottery-p1-seq/", "explore-pottery-mobile.png", ".action-card"),
                ("/learn/origami-p3-part1-full/", "learn-origami-p3-mobile.png", "#step-card"),
            ):
                mob_page.goto(f"{BASE_URL}{route}", wait_until="networkidle")
                mob_page.wait_for_selector(wait_sel)
                assert_no_horizontal_overflow(mob_page, f"{route}@390")
                if shot_name:
                    shot = SCREENSHOT_DIR / shot_name
                    mob_page.screenshot(path=str(shot), full_page=True)
                    screenshots.append(str(shot.relative_to(ROOT)))

            assert not mob_console, f"Mobile console errors: {mob_console}"
            assert not mob_page_errs, f"Mobile page errors: {mob_page_errs}"
            checks.append("mobile_390_no_overflow_zero_errors")
            mob_ctx.close()

            browser.close()

        return results
    finally:
        try:
            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
            proc.wait(timeout=5)
        except Exception:
            try:
                os.killpg(os.getpgid(proc.pid), signal.SIGKILL)
            except Exception:
                pass


if __name__ == "__main__":
    summary = run_checks()
    print(json.dumps(summary, indent=2))
    sys.exit(0)
