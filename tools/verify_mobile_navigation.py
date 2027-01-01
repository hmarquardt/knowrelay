"""Exercise KnowRelay's navigation in Chromium with mocked authentication states.

Start Vite on port 5173 for local verification, then run:
    uv run --with playwright python tools/verify_mobile_navigation.py
Pass --origin https://knowrelay.elasticbanana.com to check the live assets and media.
"""

from __future__ import annotations

import argparse

from playwright.sync_api import Browser, Page, Route, expect, sync_playwright

PHONE_SIZES = ((320, 568), (375, 667), (390, 844), (430, 932))
ROLES = ("anonymous", "authenticated", "administrator")
DEMO = "/explore/enxertia-p1-full-segmented-v2/"


def mock_account(page: Page, origin: str, role: str) -> list[str]:
    signed_in = role != "anonymous"
    logout_requests: list[str] = []

    def auth(route: Route) -> None:
        user = {
            "sub": "nav-test-user",
            "email": "viewer-with-a-long-account-name@example.test",
            "name": "Alex Rivera",
            "picture_url": None,
            "is_owner": role == "administrator",
        }
        route.fulfill(json={
            "authenticated": signed_in and not logout_requests,
            "google_configured": True,
            "user": user if signed_in and not logout_requests else None,
            "credits": {"remaining_usd": 0.73} if signed_in and not logout_requests else None,
            "pool": None,
        })

    def logout(route: Route) -> None:
        assert route.request.method == "POST"
        assert route.request.headers.get("x-knowrelay-csrf") == "1"
        logout_requests.append(route.request.method)
        route.fulfill(json={"ok": True})

    page.route(f"{origin}/api/auth/me", auth)
    page.route(f"{origin}/api/auth/logout", logout)
    return logout_requests


def compact_layout(page: Page) -> dict:
    """Capture page geometry without scrolling a target into view."""
    return page.evaluate("""() => {
        const box = (selector) => {
            const rect = document.querySelector(selector).getBoundingClientRect();
            return [rect.left, rect.top, rect.width, rect.height];
        };
        return {
            header: box('.site-header'), brand: box('.header-inner .brand'),
            add: box('.compact-add-video'), menu: box('.compact-menu-toggle'),
            main: box('#main'), scroll: scrollY, viewport: innerWidth,
            content: document.documentElement.scrollWidth,
        };
    }""")


def verify_mobile(page: Page, origin: str, role: str) -> None:
    page.goto(f"{origin}/about/")
    header = page.locator(".site-header")
    toggle = header.get_by_role("button", name="Menu")
    nav = page.locator("#kr-primary-nav")
    expect(nav).to_be_hidden()
    row = compact_layout(page)
    assert row["header"][3] <= 60, row
    assert row["content"] <= row["viewport"], row
    assert row["brand"][1] == row["add"][1] == row["menu"][1], row
    assert row["brand"][0] + row["brand"][2] < row["add"][0], row
    assert row["add"][0] + row["add"][2] < row["menu"][0], row
    assert all(row[element][3] >= 44 for element in ("brand", "add", "menu")), row
    assert row["menu"][2] >= 44, row
    expect(header.get_by_role("link", name="Add Video")).to_have_attribute("href", "/create/")

    toggle.press("Enter")
    expect(toggle).to_have_attribute("aria-expanded", "true")
    expect(nav).to_be_visible()
    assert compact_layout(page) == row
    panel = nav.bounding_box()
    assert panel and panel["x"] >= 0
    assert panel["x"] + panel["width"] <= row["viewport"]
    assert panel["y"] + panel["height"] <= page.viewport_size["height"]
    for label in ("Home", "Library", "Studio", "Practice", "Methodology", "About"):
        link = nav.get_by_role("link", name=label, exact=True)
        expect(link).to_be_visible()
        assert link.bounding_box()["height"] >= 44
    expect(nav.get_by_role("link", name="About")).to_have_attribute("aria-current", "page")
    page.keyboard.press("Tab")
    expect(nav.get_by_role("link", name="Home")).to_be_focused()
    page.keyboard.press("Escape")
    expect(nav).to_be_hidden()
    expect(toggle).to_be_focused()

    toggle.tap()
    admin = nav.get_by_role("link", name="Admin", exact=True)
    if role == "administrator":
        expect(admin).to_have_attribute("href", "/admin/")
    else:
        expect(admin).to_have_count(0)
    if role == "anonymous":
        expect(nav.get_by_role("link", name="Sign in")).to_have_attribute(
            "href", "/api/auth/google/start?return_to=%2Fabout%2F",
        )
        expect(nav.get_by_role("button", name="Sign out")).to_have_count(0)
    else:
        expect(nav.get_by_text("Alex Rivera", exact=True)).to_be_visible()
        expect(nav.get_by_text("viewer-with-a-long-account-name@example.test")).to_be_visible()
        expect(nav.get_by_text("Inference balance")).to_be_visible()
        expect(nav.get_by_text("$0.73", exact=True)).to_be_visible()
        assert nav.get_by_role("button", name="Sign out").bounding_box()["height"] >= 44
    assert compact_layout(page) == row

    page.touchscreen.tap(row["viewport"] // 4, page.viewport_size["height"] - 15)
    expect(nav).to_be_hidden()
    toggle.tap()
    nav.get_by_role("button", name="Help").tap()
    expect(nav).to_be_hidden()
    expect(page.get_by_role("dialog", name="Help")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog", name="Help")).to_be_hidden()
    expect(toggle).to_be_focused()
    assert compact_layout(page) == row

    toggle.tap()
    nav.get_by_role("link", name="Library").tap()
    expect(page).to_have_url(f"{origin}/library/")
    expect(nav).to_be_hidden()
    toggle.tap()
    expect(nav.get_by_role("link", name="Library")).to_have_attribute("aria-current", "page")


def verify_account_actions(browser: Browser, origin: str) -> None:
    page = browser.new_page(viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    requests = mock_account(page, origin, "administrator")
    page.goto(f"{origin}/about/")
    nav = page.locator("#kr-primary-nav")
    toggle = page.get_by_role("button", name="Menu")
    toggle.tap()
    nav.get_by_role("link", name="Admin").tap()
    expect(page).to_have_url(f"{origin}/admin/")
    toggle.tap()
    expect(nav.get_by_role("link", name="Admin")).to_have_attribute("aria-current", "page")
    nav.get_by_role("button", name="Sign out").tap()
    expect(nav).to_be_hidden()
    assert requests == ["POST"]
    toggle.tap()
    expect(nav.get_by_role("link", name="Sign in")).to_be_visible()
    expect(nav.get_by_role("link", name="Admin")).to_have_count(0)
    page.get_by_role("link", name="Add Video", exact=True).tap()
    expect(page).to_have_url(f"{origin}/create/")
    expect(page.get_by_role("link", name="Add Video", exact=True)).to_have_attribute(
        "aria-current", "page",
    )
    page.close()


def verify_playback(browser: Browser, origin: str, width: int, height: int) -> None:
    page = browser.new_page(viewport={"width": width, "height": height})
    page.goto(f"{origin}{DEMO}")
    active = page.locator('.action-card[aria-current="step"]')
    video = page.locator("#source-video")
    video.evaluate("""(video) => {
        video.muted = true;
        video.currentTime = 12;
        return video.play();
    }""")
    page.wait_for_function("() => document.querySelector('#source-video').currentTime > 12.15")
    expect(active).to_have_count(1)
    panel = page.locator("#panel-inspector")
    toggle = page.get_by_role("button", name="Menu")
    nav = page.locator("#kr-primary-nav")
    geometry = (compact_layout(page), video.bounding_box(), panel.bounding_box())
    start_time = video.evaluate("(video) => video.currentTime")
    toggle.press("Enter")
    expect(nav).to_be_visible()
    assert (compact_layout(page), video.bounding_box(), panel.bounding_box()) == geometry
    page.keyboard.press("Escape")
    expect(nav).to_be_hidden()
    assert (compact_layout(page), video.bounding_box(), panel.bounding_box()) == geometry
    page.wait_for_function(
        "(before) => document.querySelector('#source-video').currentTime > before + 0.2",
        arg=start_time,
    )
    expect(active).to_have_count(1)
    page.wait_for_function("""() => {
        const active = document.querySelector('.action-card[aria-current="step"]');
        const panel = document.querySelector('#panel-inspector');
        return active &&
            Math.abs(active.getBoundingClientRect().top - panel.getBoundingClientRect().top) <= 4;
    }""")
    page.close()


def verify_desktop(browser: Browser, origin: str, role: str) -> None:
    page = browser.new_page(viewport={"width": 1200, "height": 850})
    mock_account(page, origin, role)
    page.goto(f"{origin}/about/")
    nav = page.locator("#kr-primary-nav")
    expect(nav).to_be_visible()
    expect(page.locator(".compact-menu-toggle")).to_be_hidden()
    expect(page.locator(".compact-add-video")).to_be_hidden()
    expect(nav.get_by_role("link", name="Add a Video")).to_be_visible()
    if role == "anonymous":
        expect(nav.get_by_role("link", name="Sign in")).to_be_visible()
    else:
        expect(nav.get_by_role("button", name="Sign out")).to_be_visible()
    if role == "administrator":
        expect(nav.get_by_role("link", name="Admin")).to_be_visible()
    assert page.locator(".site-header").bounding_box()["height"] <= 75
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://127.0.0.1:5173")
    origin = parser.parse_args().origin.rstrip("/")
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        for role in ROLES:
            page = browser.new_page(has_touch=True, is_mobile=True)
            mock_account(page, origin, role)
            for short, long in PHONE_SIZES:
                for width, height in ((short, long), (long, short)):
                    page.set_viewport_size({"width": width, "height": height})
                    verify_mobile(page, origin, role)
                    print(f"{role} {width}×{height}: navigation passed", flush=True)
            page.close()
            verify_desktop(browser, origin, role)
        verify_account_actions(browser, origin)
        print("Desktop header, Add Video, Admin and mocked sign-out passed.", flush=True)
        for width, height in ((320, 568), (932, 430)):
            verify_playback(browser, origin, width, height)
            print(f"{width}×{height}: video kept playing and active instruction stayed aligned.")


if __name__ == "__main__":
    main()
