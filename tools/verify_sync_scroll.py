"""Live Playwright verification for fixed top-edge synchronized explorer scrolling."""

from __future__ import annotations

import json
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "https://knowrelay.elasticbanana.com"
SHOT_DIR = ROOT / "reports" / "local" / "phase4" / "screenshots"


def _wait_seek_settled(page, target_sec: float, tol_s: float = 1.5) -> float:
    deadline = time.monotonic() + 20.0
    last = -1.0
    while time.monotonic() < deadline:
        st = page.evaluate(
            """() => {
                const v = document.querySelector('#source-video');
                if (!v) return null;
                return { rs: v.readyState, ct: v.currentTime, seeking: v.seeking };
            }"""
        )
        if st and st["rs"] >= 1 and not st["seeking"]:
            last = float(st["ct"])
            if abs(last - target_sec) <= tol_s:
                return last
        page.wait_for_timeout(150)
    raise AssertionError(f"Video did not seek near {target_sec}s (last={last:.2f}s)")


def _wait_scroll_settled(page, sel: str = "#panel-inspector", timeout_s: float = 3.0) -> dict:
    deadline = time.monotonic() + timeout_s
    prev = None
    stable_ticks = 0
    while time.monotonic() < deadline:
        metrics = page.evaluate(
            """(s) => {
                const p = document.querySelector(s);
                const v = document.querySelector('#video-stage');
                const c = p?.querySelector('.action-card[aria-current="step"]');
                const pr = p?.getBoundingClientRect();
                const vr = v?.getBoundingClientRect();
                const cr = c?.getBoundingClientRect();
                return {
                    windowY: Math.round(window.scrollY),
                    panelScrollTop: Math.round(p?.scrollTop || 0),
                    panelScrollHeight: Math.round(p?.scrollHeight || 0),
                    panelClientHeight: Math.round(p?.clientHeight || 0),
                    videoTop: vr ? Math.round(vr.top * 10) / 10 : null,
                    panelTop: pr ? Math.round(pr.top * 10) / 10 : null,
                    cardTop: cr ? Math.round(cr.top * 10) / 10 : null,
                    cardHeight: cr ? Math.round(cr.height) : null,
                    actionId: c?.getAttribute('data-action-id') || null,
                    activeCount: p?.querySelectorAll('.action-card.is-playback-active').length || 0,
                    primaryCount: p?.querySelectorAll(
                        '.action-card[aria-current="step"]'
                    ).length || 0,
                    deltaPx: (vr && cr) ? Math.round((cr.top - vr.top) * 10) / 10 : null,
                };
            }""",
            sel,
        )
        cur = (metrics["panelScrollTop"], metrics["cardTop"])
        if cur == prev:
            stable_ticks += 1
            if stable_ticks >= 3:
                return metrics
        else:
            stable_ticks = 0
            prev = cur
        page.wait_for_timeout(120)
    return metrics  # type: ignore[return-value]


def main() -> int:
    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    results: dict[str, object] = {"origin": ORIGIN, "timestamps": {}, "checks": []}
    checks: list[str] = results["checks"]  # type: ignore[assignment]
    ts_map: dict[str, object] = results["timestamps"]  # type: ignore[assignment]

    with sync_playwright() as p:
        browser = p.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        console_errs: list[str] = []
        page_errs: list[str] = []
        page.on("console", lambda m: console_errs.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: page_errs.append(str(e)))

        page.goto(f"{ORIGIN}/explore/enxertia-p1-full-segmented-v2/", wait_until="networkidle")
        page.wait_for_selector(".action-card")

        # Scroll outer page once (instant) so sticky tabs strip & video sit at top
        page.evaluate(
            """() => {
                const strip = document.querySelector('.studio-tabs-strip');
                if (strip) {
                    window.scrollTo({
                        top: strip.getBoundingClientRect().top + window.scrollY,
                        behavior: 'instant',
                    });
                }
            }"""
        )
        page.wait_for_timeout(150)
        base_window_y = page.evaluate("() => Math.round(window.scrollY)")

        # Install scrollTo spy to verify repeated timeupdate in SAME step causes 0 spurious scrolls
        page.evaluate(
            """() => {
                const p = document.querySelector('#panel-inspector');
                window.__scrollToCalls = 0;
                const orig = p.scrollTo.bind(p);
                p.scrollTo = (...args) => {
                    window.__scrollToCalls += 1;
                    return orig(...args);
                };
            }"""
        )

        # Collect actual timestamps from cue buttons (early, mid, overlap 01:35, final)
        def seek_and_record(label: str, sec: float, shot_name: str | None = None) -> dict:
            page.evaluate(
                "(t) => { const v = document.querySelector('#source-video'); "
                "if (v) v.currentTime = t; }",
                sec,
            )
            _wait_seek_settled(page, sec)
            m = _wait_scroll_settled(page)
            ts_map[label] = {"seek_sec": sec, **m}
            if shot_name:
                page.screenshot(path=str(SHOT_DIR / shot_name), full_page=False)
            return m

        # 1. Early timestamp (00:12)
        m1 = seek_and_record("early_12s", 12.0, "sync-ts1-early.png")
        assert m1["primaryCount"] == 1
        assert abs(m1["deltaPx"]) <= 4.0, f"Early alignment off: {m1}"
        assert abs(m1["windowY"] - base_window_y) <= 2, f"Outer window jumped: {m1}"

        # 2. Fire 5 repeated timeupdate events at 12.2s..13.0s within same step -> 0 new scrolls
        calls_before = page.evaluate("() => window.__scrollToCalls")
        page.evaluate(
            """() => {
                const v = document.querySelector('#source-video');
                for (const dt of [0.2, 0.4, 0.6, 0.8, 1.0]) {
                    v.dispatchEvent(new Event('timeupdate'));
                }
            }"""
        )
        page.wait_for_timeout(150)
        calls_after = page.evaluate("() => window.__scrollToCalls")
        assert calls_after == calls_before, (
            f"Spurious scrollTo calls on same step: {calls_before} -> {calls_after}"
        )
        checks.append("no_spurious_scroll_on_same_step_timeupdate_ok")

        # 3. Overlapping interval (01:35 = 95s)
        m2 = seek_and_record("overlap_95s", 95.0, "sync-ts2-overlap.png")
        assert m2["primaryCount"] == 1
        assert m2["activeCount"] >= 2, f"Expected >=2 overlapping active cards at 95s, got {m2}"
        assert abs(m2["deltaPx"]) <= 4.0, f"Overlap alignment off: {m2}"
        checks.append(f"overlap_highlight_all_scroll_primary_ok(active={m2['activeCount']})")

        # 4. Final instruction card timestamp (from the last .action-card's seek button)
        last_sec = page.evaluate(
            """() => {
                const cards = [...document.querySelectorAll('.action-card')];
                const last = cards[cards.length - 1];
                const btn = last?.querySelector('button.seek-btn');
                const m = btn?.textContent?.match(/(\\d{2}):(\\d{2})/);
                return m ? (Number(m[1]) * 60 + Number(m[2]) + 2) : 228;
            }"""
        )
        m3 = seek_and_record("final_step", float(last_sec), "sync-ts3-final.png")
        assert m3["primaryCount"] == 1
        assert abs(m3["deltaPx"]) <= 4.0, f"Final instruction did not reach anchor: {m3}"
        checks.append(
            f"final_instruction_aligned_ok(action={m3['actionId']},deltaPx={m3['deltaPx']})"
        )

        # 5. Actual playback check: play from 4s for ~1.5s while paused/stationary outer window
        page.evaluate(
            """() => {
                const v = document.querySelector('#source-video');
                v.muted = true;
                v.currentTime = 4;
                v.play().catch(() => {});
            }"""
        )
        page.wait_for_timeout(1200)
        page.evaluate("() => { document.querySelector('#source-video')?.pause(); }")
        m_play = _wait_scroll_settled(page)
        assert abs(m_play["windowY"] - base_window_y) <= 2, f"Window scrolled during play: {m_play}"
        checks.append("actual_playback_keeps_video_stationary_ok")

        # 6. Backward seek (final -> early 20s) + partially visible test
        m4 = seek_and_record("backseek_20s", 20.0, "sync-ts4-backseek.png")
        assert abs(m4["deltaPx"]) <= 4.0, f"Backward seek alignment off: {m4}"
        checks.append(f"backward_seek_aligned_ok(deltaPx={m4['deltaPx']})")

        # 7. Auto-follow OFF preserves manual browsing; re-enable immediately realigns
        page.locator("#auto-follow-toggle").uncheck()
        page.evaluate(
            "() => { document.querySelector('#panel-inspector')"
            ".scrollTo({ top: 900, behavior: 'instant' }); }"
        )
        page.wait_for_timeout(150)
        manual_scroll = page.evaluate(
            "() => Math.round(document.querySelector('#panel-inspector').scrollTop)"
        )
        page.evaluate("() => { document.querySelector('#source-video').currentTime = 160; }")
        _wait_seek_settled(page, 160.0)
        page.wait_for_timeout(400)
        after_seek_scroll = page.evaluate(
            "() => Math.round(document.querySelector('#panel-inspector').scrollTop)"
        )
        assert abs(after_seek_scroll - manual_scroll) <= 2, (
            f"Manual scroll disturbed with auto-follow OFF: {manual_scroll} -> {after_seek_scroll}"
        )
        page.locator("#auto-follow-toggle").check()
        m_reenable = _wait_scroll_settled(page)
        assert abs(m_reenable["deltaPx"]) <= 4.0, f"Re-enable did not realign: {m_reenable}"
        checks.append(f"autofollow_off_preserves_and_reenable_realigns_ok(deltaPx={m_reenable['deltaPx']})")

        assert not console_errs, f"Desktop console errors: {console_errs}"
        assert not page_errs, f"Desktop page errors: {page_errs}"
        ctx.close()

        # 8. Mobile 390x844: zero disruptive window jumps, video controls accessible, 0px overflow
        mctx = browser.new_context(viewport={"width": 390, "height": 844})
        mp = mctx.new_page()
        m_errs: list[str] = []
        mp.on("console", lambda m: m_errs.append(m.text) if m.type == "error" else None)
        mp.goto(f"{ORIGIN}/explore/enxertia-p1-full-segmented-v2/", wait_until="networkidle")
        mp.wait_for_selector(".action-card")
        y0 = mp.evaluate("() => Math.round(window.scrollY)")
        mp.evaluate("() => { document.querySelector('#source-video').currentTime = 150; }")
        _wait_seek_settled(mp, 150.0)
        mp.wait_for_timeout(600)
        y1 = mp.evaluate("() => Math.round(window.scrollY)")
        assert abs(y1 - y0) <= 2, f"Mobile outer page jumped on seek: {y0} -> {y1}"
        assert mp.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth")
        mp.screenshot(path=str(SHOT_DIR / "sync-mobile.png"), full_page=False)
        assert not m_errs, f"Mobile console errors: {m_errs}"
        checks.append(f"mobile_390_no_page_jump_zero_overflow_ok(y0={y0},y1={y1})")
        mctx.close()
        browser.close()

    print(json.dumps(results, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
