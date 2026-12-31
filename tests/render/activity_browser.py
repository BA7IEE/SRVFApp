"""Exercise the bundled demo data at two touch viewport sizes."""
import os
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

BASE = os.environ["RP_BASE"]


def local_assets(route):
    request = route.request
    url = urlsplit(request.url)
    if (request.method == "GET" and url.scheme == "http"
            and url.netloc == "127.0.0.1:8848" and not url.path.startswith("/api/")):
        return route.continue_()
    route.abort()


def capture(page, name, width):
    page.evaluate("document.fonts.ready")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), name
    path = Path(os.environ["SCREEN_DIR"]) / f"{name}-{width}.png"
    page.screenshot(path=path, animations="disabled")


def filtered_result(page):
    def matches(url):
        parts = urlsplit(url)
        params = parse_qs(parts.query)
        return (parts.path == "/activities" and params.get("tab") == ["all"]
                and params.get("q") == ["马拉松"])

    page.wait_for_url(matches)
    expect(page.get_by_role("searchbox", name="搜索活动名称")).to_have_value("马拉松")
    cards = page.locator('a[href^="/activities/act-"]')
    expect(cards).to_have_count(1)
    expect(cards).to_have_attribute("href", "/activities/act-02")
    expect(cards).to_contain_text("2026 深圳马拉松赛事保障")
    expect(page.get_by_text("已显示全部活动", exact=True)).to_be_visible()
    expect(cards).to_be_in_viewport()
    return cards


def check(browser, width, height):
    context = browser.new_context(
        viewport={"width": width, "height": height},
        is_mobile=True,
        has_touch=True,
        locale="zh-CN",
        timezone_id="Asia/Shanghai",
        service_workers="block",
        reduced_motion="reduce",
    )
    context.route("**/*", local_assets)
    page = context.new_page()
    page.set_default_timeout(20000)
    try:
        page.clock.set_fixed_time(datetime.fromisoformat("2026-12-29T10:30:00+08:00"))
        page.goto(BASE)
        page.get_by_text("周沫", exact=True).first.tap()
        page.locator('a[href="/activities"]').first.tap()
        page.get_by_text("全部", exact=True).first.tap()
        search = page.get_by_role("searchbox", name="搜索活动名称")
        search.fill("马拉松")
        search.blur()
        row = filtered_result(page)
        capture(page, "search", width)
        row.tap()
        expect(page.get_by_text("活动详情", exact=True).first).to_be_visible()
        expect(page.get_by_text("2026 深圳马拉松赛事保障", exact=True).first).to_be_visible()
        expect(page.get_by_text("不符合报名资格", exact=True).first).to_be_visible()
        expect(page.locator('a[href*="/register"]')).to_have_count(0)
        capture(page, "detail", width)
        page.get_by_role("button", name="返回", exact=True).first.tap()
        filtered_result(page)
        capture(page, "return", width)
        assert not page.page_errors()
        print(f"PASS {width}x{height}: search, eligibility, return with query")
    finally:
        context.close()


if __name__ == "__main__":
    with sync_playwright() as engine:
        with engine.chromium.launch(channel="chromium") as browser:
            for size in [(360, 640), (390, 844)]:
                check(browser, *size)
