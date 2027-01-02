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


def filtered_result(page, query, activity, title):
    def matches(url):
        parts = urlsplit(url)
        params = parse_qs(parts.query)
        return (parts.path == "/activities" and params.get("tab") == ["all"]
                and params.get("q") == [query])

    page.wait_for_url(matches)
    expect(page.get_by_role("searchbox", name="搜索活动名称")).to_have_value(query)
    cards = page.locator('a[href^="/activities/act-"]')
    expect(cards).to_have_count(1)
    expect(cards).to_have_attribute("href", f"/activities/{activity}")
    expect(cards).to_contain_text(title)
    expect(page.get_by_text("已显示全部活动", exact=True)).to_be_visible()
    expect(cards).to_be_in_viewport()
    return cards


def check(browser, width, height, member, query, activity, title, scenario):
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
        page.get_by_text(member, exact=True).first.tap()
        page.locator('a[href="/activities"]').first.tap()
        # The previous home screen also has “全部” links for mine and available.
        page.wait_for_url(lambda url: urlsplit(url).path == "/activities")
        views = page.get_by_role("radiogroup", name="活动列表视图", exact=True)
        all_view = views.get_by_role("radio", name="全部", exact=True)
        all_view.tap()
        expect(all_view).to_have_attribute("aria-checked", "true")
        search = page.get_by_role("searchbox", name="搜索活动名称")
        search.fill(query)
        search.blur()
        row = filtered_result(page, query, activity, title)
        if scenario == "eligibility":
            capture(page, "search", width)
        row.tap()
        expect(page.get_by_text("活动详情", exact=True).first).to_be_visible()
        expect(page.get_by_text(title, exact=True).first).to_be_visible()
        back = page.get_by_role("button", name="返回", exact=True).first
        if scenario == "eligibility":
            expect(page.get_by_text("不符合报名资格", exact=True).first).to_be_visible()
            expect(page.locator('a[href*="/register"]')).to_have_count(0)
            capture(page, "detail", width)
        elif scenario == "invite":
            accept = page.get_by_role("button", name="接受邀请", exact=True)
            expect(accept).to_be_enabled()
            page.get_by_role("button", name="谢绝", exact=True).tap()
            page.get_by_role("button", name="保留邀请", exact=True).tap()
            expect(accept).to_be_enabled()
            accept.tap()
            page.wait_for_url(BASE + "/activities/act-03/register?invitation=inv-03-01")
            expect(page.get_by_role("button", name="接受邀请并提交报名")).to_be_visible()
            capture(page, "invite-form", width)
            back.tap()
            expect(accept).to_be_enabled()
        elif scenario == "attendance":
            scan = page.locator('a[href="/activities/act-01/scan"]').first
            expect(scan).to_contain_text("扫码考勤")
            scan.tap()
            page.wait_for_url(BASE + "/activities/act-01/scan")
            expect(page.get_by_text("未签到", exact=True).first).to_be_visible()
            capture(page, "attendance", width)
            back.tap()
            expect(scan).to_be_visible()
        else:
            raise ValueError(scenario)
        back.tap()
        filtered_result(page, query, activity, title)
        if scenario == "eligibility":
            capture(page, "return", width)
        assert not page.page_errors()
        print(f"PASS {width}x{height}: search, {scenario}, return with query")
    except Exception:
        # Log only the synthetic scenario and tab, never the whole query string.
        tab = parse_qs(urlsplit(page.url).query).get("tab", ["default"])[0]
        print(f"FAIL {width}x{height}: {scenario}, tab={tab}", flush=True)
        raise
    finally:
        context.close()


if __name__ == "__main__":
    from feedback_browser import check_feedback
    from ledger_browser import run_ledger
    with sync_playwright() as engine:
        with engine.chromium.launch(channel="chromium") as browser:
            for size in [(360, 640), (390, 844)]:
                check(browser, *size, "周沫", "马拉松", "act-02", "2026 深圳马拉松赛事保障", "eligibility")
                check(browser, *size, "林海", "山地救援", "act-03", "山地救援技术交流（邀请制）", "invite")
                check(browser, *size, "林海", "梧桐山夜巡", "act-01", "梧桐山夜巡备勤", "attendance")
                check_feedback(browser, *size)
            run_ledger(browser)
