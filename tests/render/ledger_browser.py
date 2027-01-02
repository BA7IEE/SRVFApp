"""Exercise the participation ledger with synthetic pagination recovery at two widths."""
import re
from datetime import datetime
from pathlib import Path

from playwright.sync_api import expect

from activity_browser import BASE, capture, filtered_result, local_assets

FIXTURE = (Path(__file__).with_name("ledger_fixture.js")).read_text(encoding="utf-8")
END = "已显示全部已入账的明细记录"
TITLE = "福田 u 站周末值守"
POSTED = "pb-ledger64-05:pi-r-05-002-s-05a:2026-12-24:service_credit"


def text(page, label):
    return page.get_by_text(label, exact=True).first


def button(page, label):
    return page.get_by_role("button", name=label, exact=True)


def shown(page, label, timeout=10000):
    expect(text(page, label)).to_be_visible(timeout=timeout)


def keys(page):
    labels = page.get_by_text(re.compile(r"^(?:记录-\d+|福田 u 站周末值守)$")).all_text_contents()
    return [POSTED if label == TITLE else label for label in labels]


def calls(page):
    return page.evaluate("ledger64.calls")


def pages(page):
    return [entry["page"] for entry in calls(page)]


def set_time(page, hm):
    page.clock.set_fixed_time(datetime.fromisoformat("2026-12-29T" + hm + ":00+08:00"))


def check_fonts(page, width, stage, title, session=None):
    """只在登录页设置一次。进入账本、换人及返回时只读实际文字，不能重新补样式。"""
    primary = page.get_by_text(title, exact=True)
    if session is None:
        secondary = page.get_by_text("演示账号", exact=True)
    else:
        row = page.locator("button").filter(has=primary)
        secondary = row.get_by_text(session, exact=True)
        row.evaluate("el => el.scrollIntoView({block: 'center', behavior: 'instant'})")
    for label in (primary, secondary):
        expect(label).to_be_visible()
        expect(label).to_be_in_viewport()

    large = width == 360 and stage != "baseline"
    expected_size = "20px" if large else "16px"
    body, small = ("18.75px", "16.25px") if large else ("15px", "13px")
    expected = [expected_size, body, body, small]
    # reduced-motion 下仍有非零过渡。保留同步读数作诊断，只用连续两帧的实值判定。
    report = page.evaluate("""({primary, secondary, scale, expected}) => {
        const root = document.documentElement;
        const sample = () => {
            const css = getComputedStyle(root);
            return {
                sizes: [css.fontSize, ...[document.body, primary, secondary].map(el => getComputedStyle(el).fontSize)],
                transition: [css.transitionProperty, css.transitionDuration, css.transitionDelay],
                active: root.getAnimations().map(a => a.transitionProperty).filter(Boolean),
            };
        };
        if (scale) root.style.setProperty('font-size', '125%', 'important');
        const immediate = sample();
        return new Promise(resolve => {
            let frame, first, last, previous, consecutive = 0, count = 0;
            const finish = () => {
                clearTimeout(timer);
                cancelAnimationFrame(frame);
                resolve({theme: root.dataset.theme, inline: root.style.fontSize,
                         immediate, first, previous, last, count, consecutive});
            };
            const timer = setTimeout(finish, 3000);
            const tick = () => {
                previous = last;
                last = sample();
                first ??= last;
                count++;
                const match = primary.isConnected && secondary.isConnected &&
                    expected.every((size, i) => last.sizes[i] === size) && !last.active.includes('font-size');
                consecutive = match ? consecutive + 1 : 0;
                if (consecutive === 2) finish();
                else frame = requestAnimationFrame(tick);
            };
            frame = requestAnimationFrame(tick);
        });
    }""", {"primary": primary.element_handle(), "secondary": secondary.element_handle(),
           "scale": width == 360 and stage == "login", "expected": expected})
    print(f"LEDGER FONT {width} {stage} (root/body/title/small): {report}", flush=True)
    assert report["theme"] == ("dark" if width == 360 else "light")
    assert report["consecutive"] == 2, (report, expected)
    actual_size = report["last"]["sizes"][0]
    assert actual_size == expected_size, (actual_size, expected_size)
    assert report["previous"]["sizes"] == report["last"]["sizes"] == expected
    for label in (primary, secondary):
        expect(label).to_be_visible()
        expect(label).to_be_in_viewport()


def enter(page, width, scenario):
    set_time(page, "10:30")
    page.goto(BASE)
    expect(text(page, "林海")).to_be_visible(timeout=20000)
    check_fonts(page, width, "baseline", "林海")
    check_fonts(page, width, "login", "林海")
    text(page, "林海").tap()
    page.locator('a[href="/activities"]').first.tap()
    page.wait_for_url(BASE + "/activities")
    view = page.get_by_role("radiogroup", name="活动列表视图", exact=True)
    view.get_by_role("radio", name="全部", exact=True).tap()
    search = page.get_by_role("searchbox", name="搜索活动名称")
    search.fill("梧桐山夜巡")
    search.blur()
    filtered_result(page, "梧桐山夜巡", "act-01", "梧桐山夜巡备勤").tap()
    page.wait_for_url(BASE + "/activities/act-01")
    shown(page, "梧桐山夜巡备勤")
    page.locator('a[href="/activities/act-01/scan"]').first.tap()
    page.wait_for_url(BASE + "/activities/act-01/scan")
    session = page.get_by_role("button", name=re.compile("集结签到"))
    session.tap()
    expect(session).to_contain_text("未签到")
    for action, status in [("签到", "已签到"), ("签退", "已签退")]:
        scan = button(page, "扫码" + action)
        expect(scan).to_be_enabled()
        geo = button(page, "使用演示定位")
        if geo.is_visible():
            geo.tap()
        scan.tap()
        button(page, "使用演示" + action + "二维码").tap()
        expect(session).to_contain_text(status)
        if action == "签到":
            expect(button(page, "刷新考勤状态")).to_be_visible()
            set_time(page, "11:05")
    shown(page, "本次考勤已完成。")
    set_time(page, "14:35")
    link = page.get_by_role("link", name="查看参与与工时记录", exact=True)
    expect(link).to_have_attribute("href", "/ledger")
    expect(button(page, "扫码签到")).to_have_count(0)
    link.scroll_into_view_if_needed()
    capture(page, scenario + "-entry", width)
    page.evaluate(FIXTURE, scenario)
    assert page.evaluate("ledger64.key") == POSTED
    link.tap()
    page.wait_for_url(BASE + "/ledger")
    shown(page, "记录-201")
    check_fonts(page, width, scenario + "-ledger", "记录-201", "分页样本")
    assert pages(page) == [1, 3] and keys(page) == ["记录-201"]
    assert calls(page)[1]["keys"] == ["记录-201"]
    capture(page, scenario + "-tail", width)


def verify_all(page, count):
    shown(page, END)
    titles = keys(page)
    expected = {POSTED} | {"记录-" + str(i) for i in range(1, 202)} | ({"记录-203"} if count == 203 else set())
    assert len(titles) == count and set(titles) == expected
    assert titles == page.evaluate("ledger64.expectedKeys()"), (len(titles), titles[:5], titles[-5:])
    middle = [entry for entry in calls(page) if entry["page"] == 2 and entry["state"] == "returned"][-1]
    assert middle["keys"][49:51] == [POSTED, "记录-150"]
    assert titles.index("记录-150") < titles.index(POSTED)
    assert titles[:2] == ["记录-201", "记录-200"]
    tail = [entry for entry in calls(page) if entry["page"] == 3][-1]
    assert tail["total"] == count and tail["keys"][-2:] == ["记录-200", "记录-201"]


def apply_filter(page):
    button(page, "筛选").tap()
    panel = page.get_by_role("dialog", name="筛选明细记录")
    panel.get_by_label("明细记录类型").select_option("service_credit")
    panel.get_by_label("开始日期").fill("2026-11-05")
    panel.get_by_label("结束日期").fill("2026-12-26")
    button(panel, "应用筛选").tap()


def quiet(page, expected=None):
    page.wait_for_function("ledger64.inflight === 0", timeout=10000)
    page.wait_for_timeout(120)
    assert page.evaluate("ledger64.inflight") == 0
    log = calls(page)
    assert len(log) <= 16, len(log)
    assert all(entry["state"] not in ("pending", "held", "held-tail") for entry in log), [entry["state"] for entry in log]
    first = pages(page)
    page.wait_for_timeout(120)
    assert pages(page) == first, "短静默后请求序列变化"
    if expected is not None:
        assert first == expected, (first, expected)
    return first


def check(page, width, case):
    enter(page, width, case)
    page.evaluate("ledger64.add()")
    button(page, "加载更多").tap()
    if case == "switch":
        page.wait_for_function("ledger64.calls.at(-1).state === 'held'", timeout=10000)
        assert page.evaluate("ledger64.inflight") == 1
        assert not text(page, END).is_visible()
        apply_filter(page)
        page.locator('nav a[href="/me"]').first.tap()
        page.wait_for_url(BASE + "/me")
        page.locator('a[href="/me/settings"]').first.tap()
        page.wait_for_url(BASE + "/me/settings")
        button(page, "退出登录").tap()
        button(page.get_by_role("dialog", name="退出登录"), "退出登录").tap()
        text(page, "周沫").tap()
        page.wait_for_function("location.pathname !== '/login'", timeout=10000)
        if page.evaluate("location.pathname") == "/me/settings":
            page.get_by_role("button", name="返回", exact=True).first.tap()
            page.wait_for_url(BASE + "/me")
        page.locator('nav a[href="/ledger"]').first.tap()
        page.wait_for_url(BASE + "/ledger")
        shown(page, "记录-333")
        assert page.evaluate("ledger64.inflight") == 1
        assert page.evaluate("ledger64.detailRequests") == []
        page.get_by_text("记录-333", exact=True).tap()
        panel = page.get_by_role("dialog", name="参与记录详情")
        expect(panel).to_be_visible()
        page.wait_for_function("ledger64.detailRequests.length === 1")
        req = page.evaluate("ledger64.detailRequests[0]")
        assert req == {"owner": "m-03", "activityId": "act-05", "entryKey": POSTED,
                       "page": 1, "pageSize": 20, "code": 0, "total": 0, "items": 0}, req
        shown(page, "参与记录加载失败")
        shown(page, "这条参与记录暂时无法读取，请刷新后重试")
        expect(panel.get_by_role("alert")).to_be_visible()
        for label in [TITLE, "u 站值守", "2026-12-24", "本笔时长变动"]:
            expect(panel.get_by_text(label, exact=True)).to_have_count(0)
        expect(panel.get_by_role("link", name="查看活动详情", exact=True)).to_have_count(0)
        assert page.evaluate("ledger64.details") == []
        assert page.evaluate("ledger64.inflight") == 1
        capture(page, "foreign-detail-rejected", width)
        assert page.evaluate("ledger64.detailRequests.length") == 1
        assert page.evaluate("ledger64.inflight") == 1
        assert pages(page) == [1, 3, 2, 1]
        button(panel, "关闭").tap()
        expect(panel).to_have_count(0)
        assert page.evaluate("ledger64.detailRequests.length") == 1
        assert page.evaluate("ledger64.inflight") == 1
        page.evaluate("ledger64.release()")
        page.wait_for_function("ledger64.calls[2].state === 'returned'", timeout=10000)
        page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        shown(page, END)
        assert keys(page) == ["记录-333"] and quiet(page, [1, 3, 2, 1]) == [1, 3, 2, 1]
        assert page.evaluate("ledger64.otherExcluded") is True
        assert page.evaluate("ledger64.details") == []
        assert page.evaluate("ledger64.detailRequests.length") == 1
        expect(page.get_by_text(TITLE, exact=True)).to_have_count(0)
        expect(page.get_by_text("清除筛选", exact=True)).to_have_count(0)
        check_fonts(page, width, "switch-return", "记录-333", "分页样本")
        capture(page, "switch-return", width)
        return
    if case == "offline":
        shown(page, "更多明细记录加载失败")
        assert pages(page) == [1, 3, 2] and calls(page)[2]["state"] == "offline"
        assert not text(page, END).is_visible() and keys(page) == ["记录-201"]
        capture(page, "offline-error", width)
        button(page, "重新加载").tap()
    prefix = [1, 3, 2, 2] if case == "offline" else [1, 3, 2]
    if case == "tail-late":
        page.wait_for_function("ledger64.calls.at(-1).state === 'held-tail'", timeout=10000)
        assert pages(page) == prefix + [1, 3] and page.evaluate("ledger64.inflight") == 1
        assert page.evaluate("ledger64.detailRequests") == []
        assert not text(page, END).is_visible()
        apply_filter(page)
        expect(page.get_by_text("清除筛选", exact=True)).to_be_visible()
        expected = {POSTED} | {"记录-" + str(n) for n in range(101, 181)}
        page.wait_for_timeout(150)
        stable = keys(page)
        assert len(stable) == 81 and set(stable) == expected
        page.wait_for_timeout(150)
        assert keys(page) == stable and page.evaluate("ledger64.inflight") == 1
        assert calls(page)[-1]["state"] == "held-tail"
        capture(page, "tail-late-filter-stable", width)
        assert pages(page) == prefix + [1, 3]
        assert page.evaluate("ledger64.detailRequests") == []
        assert page.evaluate("ledger64.inflight") == 1
        page.evaluate("ledger64.releaseTail()")
        shown(page, "记录还没核全")
        shown(page, "没有读取到完整结果，请重试。")
        assert not text(page, END).is_visible()
        late = [entry for entry in calls(page) if entry["page"] == 3 and entry["state"] == "stale-late-returned"]
        assert len(late) == 1 and late[0]["total"] == 201 and late[0]["keys"] == ["记录-201"]
        prefix += [1, 3, 2]
        quiet(page, prefix)
        assert page.evaluate("ledger64.detailRequests") == []
        expect(page.get_by_text("清除筛选", exact=True)).to_be_visible()
        assert len(keys(page)) == 81 and set(keys(page)) == expected
        text(page, "记录还没核全").scroll_into_view_if_needed()
        capture(page, "tail-late-stop", width)
        button(page, "重新加载").tap()
        shown(page, "共 81 条符合条件的明细记录")
        prefix += [1, 3, 2]
        quiet(page, prefix)
        assert len(keys(page)) == 81 and set(keys(page)) == expected
        button(page, "清除筛选").tap()
        verify_all(page, 202)
        quiet(page, prefix)
        assert page.evaluate("ledger64.detailRequests") == []
        text(page, "记录-200").scroll_into_view_if_needed()
        capture(page, "tail-late-200", width)
        text(page, END).scroll_into_view_if_needed()
        capture(page, "tail-late-end", width)
    else:
        prefix += [1, 3, 2]
        if case in ("again", "middle"):
            shown(page, "记录还没核全")
            assert not text(page, END).is_visible() and pages(page) == prefix
            expect(button(page, "重新加载")).to_be_visible()
            if case == "middle":
                failed = [entry for entry in calls(page) if entry["page"] == 2 and entry["state"] == "middle-failed"]
                assert len(failed) == 1 and calls(page)[-1]["state"] == "middle-failed"
            quiet(page, prefix)
            text(page, "记录还没核全").scroll_into_view_if_needed()
            capture(page, case + "-stop", width)
            button(page, "重新加载").tap()
            prefix += [1, 3, 2]
        if case == "revisit":
            verify_all(page, 202)
            quiet(page, prefix)
            page.locator('nav a[href="/me"]').first.tap()
            page.wait_for_url(BASE + "/me")
            page.evaluate("ledger64.add203()")
            page.locator('nav a[href="/ledger"]').first.tap()
            page.wait_for_url(BASE + "/ledger")
            page.wait_for_function("ledger64.calls.length >= 9 && ledger64.calls.at(-1).state === 'returned' && document.body.innerText.includes('记录-203')", timeout=10000)
            prefix += [1, 3, 2]
            verify_all(page, 203)
            quiet(page, prefix)
            check_fonts(page, width, "revisit", "记录-203", "分页样本")
            text(page, "记录-203").scroll_into_view_if_needed()
            capture(page, "revisit-203", width)
            text(page, END).scroll_into_view_if_needed()
            capture(page, "revisit-end", width)
        else:
            verify_all(page, 203 if case == "again" else 202)
            quiet(page, prefix)
            text(page, "记录-200").scroll_into_view_if_needed()
            capture(page, case + "-200", width)
            text(page, END).scroll_into_view_if_needed()
            capture(page, case + "-end", width)
    if case == "main":
        apply_filter(page)
        shown(page, "共 81 条符合条件的明细记录")
        expected = {POSTED} | {"记录-" + str(n) for n in range(101, 181)}
        assert len(keys(page)) == 81 and set(keys(page)) == expected
        assert keys(page).index("记录-150") < keys(page).index(POSTED)
        target = page.get_by_text(TITLE, exact=True)
        expect(target).to_have_count(1)
        target.scroll_into_view_if_needed()
        target.tap()
        panel = page.get_by_role("dialog", name="参与记录详情")
        expect(panel).to_be_visible()
        link = panel.get_by_role("link", name="查看活动详情", exact=True)
        expect(link).to_have_attribute("href", "/activities/act-05")
        for label in [TITLE, "u 站值守", "2026-12-24"]:
            expect(panel.get_by_text(label, exact=True)).to_be_visible()
        assert page.evaluate("ledger64.details") == [POSTED]
        capture(page, "main-posted", width)
        button(panel, "关闭").tap()
        expect(panel).to_have_count(0)
        expect(target).to_be_in_viewport()
        top = page.evaluate("scrollY")
        assert top > 0
        target.tap()
        expect(link).to_have_attribute("href", "/activities/act-05")
        page.wait_for_function("ledger64.details.length === 2")
        assert page.evaluate("ledger64.details") == [POSTED, POSTED]
        detail_reqs = page.evaluate("ledger64.detailRequests")
        assert len(detail_reqs) == 2
        for req in detail_reqs:
            assert req == {"owner": "m-02", "activityId": "act-05", "entryKey": POSTED,
                           "page": 1, "pageSize": 20, "code": 0, "total": 1, "items": 1}, req
        link.tap()
        page.wait_for_url(BASE + "/activities/act-05")
        shown(page, TITLE)
        shown(page, "活动详情")
        before_back = len(calls(page))
        page.go_back()
        page.wait_for_url(BASE + "/ledger")
        page.wait_for_function(
            "n => ledger64.calls.length >= n + 3 && ledger64.calls.at(-1).state === 'returned' "
            "&& document.body.innerText.includes('记录-150') && document.body.innerText.includes('福田 u 站周末值守')",
            arg=before_back, timeout=10000,
        )
        assert pages(page)[before_back:] == [1, 3, 2]
        shown(page, "共 81 条符合条件的明细记录")
        assert len(keys(page)) == 81 and set(keys(page)) == expected
        expect(target).to_be_in_viewport()
        assert abs(page.evaluate("scrollY") - top) < 48
        check_fonts(page, width, "main-back", TITLE, "u 站值守")
        button(page, "清除筛选").tap()
        verify_all(page, 202)
        quiet(page, prefix + [1, 3, 2])
        capture(page, "main-back", width)


def run_ledger(browser):
    for width, height in [(360, 640), (390, 844)]:
        for case in ["main", "again", "offline", "switch", "middle", "tail-late", "revisit"]:
            context = browser.new_context(
                viewport={"width": width, "height": height}, is_mobile=True, has_touch=True,
                locale="zh-CN", timezone_id="Asia/Shanghai", service_workers="block",
                reduced_motion="reduce", color_scheme="dark" if width == 360 else "light",
            )
            context.route("**/*", local_assets)
            page = context.new_page()
            page.set_default_timeout(20000)
            try:
                check(page, width, case)
                assert not page.page_errors(), page.page_errors()
                assert page.evaluate("ledger64.premature") == []
                print(f"PASS ledger {width}x{height}: {case}", flush=True)
            except Exception:
                if page.evaluate("!!window.ledger64"):
                    state = page.evaluate(
                        "({pages: ledger64.calls.map(c => [c.page, c.state]), inflight: ledger64.inflight, "
                        "details: ledger64.details, detailRequests: ledger64.detailRequests, "
                        "premature: ledger64.premature})"
                    )
                    print(f"LEDGER STATE {width}x{height} {case}: {state}", flush=True)
                print(f"FAIL ledger {width}x{height}: {case}", flush=True)
                raise
            finally:
                context.close()
