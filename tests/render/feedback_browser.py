"""Exercise member feedback with synthetic API data at 360 large text and 390."""
import os
import re
from datetime import datetime
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from activity_browser import BASE, capture, local_assets

A_TITLE = "合成夜巡 · 河东组"
B_TITLE = "合成夜巡 · 河西组"
STAMP = "2026-12-21T08:00:00.000Z"
WINDOW = "2099-01-01T00:00:00.000Z"
LONG_COMMENT = "合成评语" + "集合指引清晰" * 70
ROWS = [
    dict(activityId="a", title=A_TITLE, startAt=STAMP, endAt=STAMP, location="合成集合点",
         statusCode="completed", activityTypeCode="training", myRegistrationId="r-a",
         myRegistrationStatusCode="pass", myRegisteredAt=STAMP),
    dict(activityId="b", title=B_TITLE, startAt=STAMP, endAt=STAMP, location="合成集合点",
         statusCode="completed", activityTypeCode="training", myRegistrationId="r-b",
         myRegistrationStatusCode="pass", myRegisteredAt=STAMP),
]


class Lost(Exception):
    pass


class FeedbackApi:
    def __init__(self):
        self.actor = "one"
        self.records = {}
        self.flags = {}
        self.writes = []
        self.errors = []
        self.lose_next_put = False
        self.fail_next_get = False

    def key(self, activity):
        return f"{self.actor}-{activity}"

    def response(self, activity):
        key = self.key(activity)
        flag = self.flags.get(key, {})
        return dict(feedback=self.records.get(key), canSubmit=flag.get("canSubmit", True),
                    windowClosesAt=flag.get("windowClosesAt", WINDOW))

    def read(self, path):
        if path == "/api/app/v1/me":
            return dict(userId=self.actor, memberId="m-" + self.actor, username="synthetic",
                        realName="合成队员", memberLabel="合成队员", memberNo="P0",
                        status="ACTIVE", canUseApp=True, appAccessReason=None)
        if path == "/api/app/v1/me/capabilities":
            return dict(account=dict(canUseApp=True), activities=dict(canViewAvailableActivities=True),
                        attendance=dict(canViewOwnAttendance=True), certificates={}, tasks={},
                        managed=dict(canViewManagedActivities=False))
        if path == "/api/app/v1/notifications/unread-count":
            return dict(unreadCount=0)
        if path == "/api/app/v1/my/activities":
            return dict(items=ROWS, total=len(ROWS), page=1, pageSize=100)
        match = re.fullmatch(r"/api/app/v1/my/activities/([ab])/feedback", path)
        if not match:
            return None
        if self.fail_next_get:
            self.fail_next_get = False
            raise Lost()
        return self.response(match.group(1))

    def write(self, path, body):
        match = re.fullmatch(r"/api/app/v1/my/activities/([ab])/feedback", path)
        assert match, path
        activity = match.group(1)
        key = self.key(activity)
        saved = dict(rating=int(body["rating"]), comment=body.get("comment"),
                     createdAt=STAMP, updatedAt=STAMP, eligibilityCorrected=False)
        if self.fail_next_get:
            raise AssertionError("write while readback fails")
        self.records[key] = saved
        self.writes.append((key, dict(body)))
        if self.lose_next_put:
            self.lose_next_put = False
            self.fail_next_get = True
            raise Lost()
        return self.response(activity)

    def handle(self, route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        if not request.url.startswith(BASE + "/"):
            self.errors.append(("external", request.url))
            return route.abort()
        if not path.startswith("/api/"):
            return local_assets(route)
        try:
            if request.method == "POST" and path == "/api/auth/v1/h5/refresh":
                data = dict(tokenType="Bearer", accessToken="synthetic-only", expiresIn=3600)
            elif request.method == "GET":
                data = self.read(path)
                if data is None:
                    self.errors.append(("GET", path))
                    return route.fulfill(status=404, json=dict(code=40400, message="未配置合成接口"))
            elif request.method == "PUT":
                data = self.write(path, request.post_data_json or {})
            else:
                self.errors.append((request.method, path))
                return route.fulfill(status=404, json=dict(code=40400, message="未配置合成接口"))
            route.fulfill(json=dict(code=0, message="ok", data=data))
        except Lost:
            route.abort()
        except Exception as exc:
            self.errors.append((request.method, path, repr(exc)))
            route.abort()


def check_feedback(browser, width, height):
    api = FeedbackApi()
    context = browser.new_context(viewport=dict(width=width, height=height), is_mobile=True,
                                  has_touch=True, locale="zh-CN", timezone_id="Asia/Shanghai",
                                  service_workers="block", reduced_motion="reduce")
    context.add_init_script("""localStorage.setItem('srvfapp.settings', JSON.stringify({
        version: 1, state: {source: 'real', sessionMode: 'h5', baseUrl: ''}
    }))""")
    context.route("**/*", api.handle)
    page = context.new_page()
    page.set_default_timeout(20000)

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def scale():
        if width == 360:
            page.add_style_tag(content="html{font-size:125%!important}")

    def goto(path):
        page.goto(BASE + path)
        scale()

    def select_rating(score):
        radio = page.get_by_role("radio", name=re.compile(f"^{score} 分"))
        radio.locator("xpath=ancestor::label[1]").tap()
        expect(radio).to_be_checked()

    def ready(title):
        expect(page.get_by_role("heading", name="活动评价", exact=True)).to_be_visible()
        expect(page.get_by_role("heading", name=title, exact=True)).to_be_visible()
        expect(page.get_by_role("textbox")).to_be_visible()

    try:
        page.clock.set_fixed_time(datetime.fromisoformat("2026-12-29T10:30:00+08:00"))
        goto("/my/activities/a/feedback")
        ready(A_TITLE)
        capture(page, "feedback-entry", width)
        button("提交评价").tap()
        expect(page.get_by_role("radio").first).to_be_focused()
        capture(page, "feedback-missing", width)
        select_rating(5)
        box = page.get_by_role("textbox")
        box.fill(LONG_COMMENT)
        api.lose_next_put = True
        button("提交评价").tap()
        expect(button("重新核对")).to_be_visible()
        assert len(api.writes) == 1
        capture(page, "feedback-lost-read", width)
        button("重新核对").tap()
        expect(button("已保存")).to_be_disabled()
        expect(page.get_by_role("heading", name="已保存的评价 · 5 星", exact=True)).to_be_visible()
        expect(box).to_have_value(LONG_COMMENT)
        expect(page.get_by_role("radio", name=re.compile("^5 分"))).to_be_checked()
        assert len(api.writes) == 1
        capture(page, "feedback-saved-5", width)

        page.reload()
        scale()
        ready(A_TITLE)
        expect(page.get_by_role("textbox")).to_have_value(LONG_COMMENT)
        expect(page.get_by_role("radio", name=re.compile("^5 分"))).to_be_checked()
        expect(page.get_by_role("heading", name="已保存的评价 · 5 星", exact=True)).to_be_visible()
        assert len(api.writes) == 1
        capture(page, "feedback-reopen-5", width)

        select_rating(4)
        box = page.get_by_role("textbox")
        box.fill("")
        button("保存修改").tap()
        expect(button("已保存")).to_be_disabled()
        expect(page.get_by_role("heading", name="已保存的评价 · 4 星", exact=True)).to_be_visible()
        expect(page.get_by_text("没有填写评语。", exact=True)).to_be_visible()
        expect(box).to_have_value("")
        assert len(api.writes) == 2
        capture(page, "feedback-edit-4", width)

        saved = button("已保存")
        expect(saved).to_be_disabled()
        saved.evaluate("el => el.click()")
        page.wait_for_timeout(150)
        assert len(api.writes) == 2
        capture(page, "feedback-duplicate", width)

        goto("/my/activities/b/feedback")
        ready(B_TITLE)
        assert page.locator('input[name="rating"]:checked').count() == 0
        expect(page.get_by_role("textbox")).to_have_value("")
        expect(page.get_by_role("heading", name=re.compile("^已保存的评价 ·"))).to_have_count(0)
        assert len(api.writes) == 2
        capture(page, "feedback-other-activity", width)

        api.actor = "two"
        goto("/my/activities/a/feedback")
        ready(A_TITLE)
        assert page.locator('input[name="rating"]:checked').count() == 0
        expect(page.get_by_role("textbox")).to_have_value("")
        expect(page.get_by_role("heading", name=re.compile("^已保存的评价 ·"))).to_have_count(0)
        assert api.records["one-a"]["rating"] == 4
        assert len(api.writes) == 2
        capture(page, "feedback-other-member", width)

        api.actor = "one"
        api.flags["one-a"] = dict(canSubmit=False, windowClosesAt=WINDOW)
        page.reload()
        scale()
        expect(page.get_by_role("heading", name="活动评价", exact=True)).to_be_visible()
        expect(page.get_by_text("已评价 · 只读", exact=True)).to_be_visible()
        expect(page.get_by_role("textbox")).to_have_count(0)
        expect(page.get_by_role("heading", name="已保存的评价 · 4 星", exact=True)).to_be_visible()
        assert len(api.writes) == 2
        capture(page, "feedback-ineligible-readonly", width)

        api.flags["one-b"] = dict(canSubmit=True, windowClosesAt="2020-01-01T00:00:00Z")
        goto("/my/activities/b/feedback")
        expect(page.get_by_role("heading", name="活动评价", exact=True)).to_be_visible()
        expect(page.get_by_text(re.compile("评价窗口已于"))).to_be_visible()
        expect(page.get_by_text("本次活动的评价窗口已关闭，无法提交评价。", exact=True)).to_be_visible()
        expect(page.get_by_role("textbox")).to_have_count(0)
        assert len(api.writes) == 2
        capture(page, "feedback-expired", width)

        assert not api.errors, api.errors
        assert not page.page_errors(), page.page_errors()
        print(f"PASS feedback {width}x{height}: lost, recheck, reopen, edit, duplicate, isolation, eligibility")
    except Exception:
        print("Synthetic API failures:", api.errors, "Page errors:", page.page_errors())
        capture(page, "feedback-failure", width)
        raise
    finally:
        context.close()


if __name__ == "__main__":
    with sync_playwright() as engine:
        with engine.chromium.launch(channel="chromium") as browser:
            for size in [(360, 640), (390, 844)]:
                check_feedback(browser, *size)
