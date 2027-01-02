"""Touch the manager workflow. All API reads and writes stay in this fixture."""
import argparse
import re
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from activity_browser import BASE, capture, local_assets

ENTRY = "/manage/activities/paper"
API = "/api/app/v1/my/managed-activities/paper"
WORK = API + "/settlement"
ITEMS = WORK + "/items"
NIGHT = API + "/sessions/night"
START, END = "2026-12-22T11:00:00.000Z", "2026-12-22T19:00:00.000Z"
ARRIVAL, DEPARTURE = "2026-12-22T12:00:00.000Z", "2026-12-22T18:00:00.000Z"
NAMES = ["合成甲", "合成乙", "合成丙", "合成丁"]


def listing(items):
    return dict(items=items, total=len(items), page=1, pageSize=50)


class Night:
    def __init__(self):
        self.writes = []
        self.errors = []
        self.reads = 0
        self.draft = self.revoked = False
        self.rows = [
            dict(identityId=f"id{i}", member=dict(id=f"m{i}", label=name, realName=name,
                 nickname=None, memberNo=f"P{i}"), session=dict(id="night", name="夜间搜救", code="A"),
                 decisionCode="pending", resultCode=None, evidenceHoursLimit=hours,
                 recognizedServiceHours=None, recognizedContributionPoints=None,
                 calculatedServiceHours=None, calculatedContributionPoints=None)
            for i, (name, hours) in enumerate(zip(NAMES, [6, None, None, 2]))
        ]
        self.rows[3].update(decisionCode="determined", resultCode="present",
                            recognizedServiceHours=2, recognizedContributionPoints=1)

    def read(self, path):
        if path == "/api/app/v1/me":
            return dict(userId="synthetic", memberId="owner", realName="合成负责人",
                        username="synthetic", memberNo="P0", memberLabel="合成负责人",
                        status="ACTIVE", memberStatus="ACTIVE", canUseApp=True, appAccessReason=None)
        if path == "/api/app/v1/me/capabilities":
            return dict(account=dict(canUseApp=True), activities=dict(canViewAvailableActivities=True),
                        attendance=dict(canViewOwnAttendance=True), certificates={}, tasks={},
                        managed=dict(canViewManagedActivities=True, canSubmitManagedAttendance=False))
        if path == "/api/app/v1/my/managed-activities/organization-options":
            return [dict(organizationId="org", name="合成中队")]
        if path == API:
            return dict(
                activity=dict(id="paper", title="夜间搜救", startAt=START, endAt=END,
                              statusCode="published", visibilityCode="public", organizationId="org",
                              workflowRevision=1, galleryImageUrls=[]),
                owner=dict(id="owner", label="合成负责人"),
                counts=dict(sessions=1, pendingRegistrations=0, waitlistedRegistrations=0),
                publishReview=dict(status="approved"), closure=dict(status="open"),
                canReadRegistrations=False, canReadEndingWorkbench=False,
                myResponsibility=dict(responsibilityType="owner", canManageRegistrations=False,
                                      canManageAttendance=not self.revoked))
        if not path.startswith(API + "/"):
            return None
        assert not self.revoked, "撤权后仍读取考勤"
        if path == API + "/responsibilities":
            return dict(activityId="paper", legacyUnassigned=False, collaborators=[],
                        owner=dict(id="assignment", activityId="paper", memberId="owner",
                                   responsibilityType="owner", canManageAttendance=True,
                                   canManageRegistrations=False, status="active", startedAt=START,
                                   member=dict(id="owner", label="合成负责人", memberNo="P0")))
        if path == WORK:
            if not self.draft:
                return dict(activityId="paper", activityStatusCode="published", gaps=[],
                            run=dict(statusCode="not_started"),
                            attendancePreparation=dict(canReadRoster=True, canAddOnsiteParticipation=False))
            pending = sum(row["decisionCode"] == "pending" for row in self.rows)
            return dict(activityId="paper", activityStatusCode="published", canEditDraftItems=True,
                        run=dict(id="run", statusCode="drafting", currentDraftVersion=3),
                        seal=dict(id="seal", sealRevision=1),
                        draft=dict(id="draft", version=3, statusCode="draft", evidenceSealId="seal"),
                        gaps=[dict(gapCode="pending_result", count=pending)])
        if path == API + "/onsite/sessions":
            return listing([dict(sessionId="night", code="A", name="夜间搜救", startAt=START,
                                 endAt=END, checkInOpenAt=START, checkInCloseAt=END,
                                 checkOutOpenAt=START, checkOutCloseAt=END, locationRequired=False,
                                 lateGraceMinutes=0, earlyLeaveThresholdMinutes=0)])
        if path == NIGHT + "/attendance-roster":
            roster = []
            for i, name in enumerate(NAMES):
                paper = i == 0 and "paper" in self.writes
                roster.append(dict(participationIdentityId=f"id{i}", memberLabel=name, openCheckInAt=None,
                                   positionName=None, allowedAction=None, locationRequired=False,
                                   state="checked_out" if paper or i == 3 else "not_checked_in",
                                   manualAttendance="paper" if paper else None))
            return dict(**listing(roster), attendanceStartAt=START, checkOutDeadline=END,
                        canPostEndCheckout=True)
        assert path == ITEMS and self.draft, path
        self.reads += 1
        return listing(self.rows)

    def write(self, request, path):
        assert not self.revoked
        body = request.post_data_json
        if not self.draft:
            assert request.method == "POST" and path == NIGHT + "/manual-attendance"
            assert not self.writes and body.pop("operationKey")
            assert body == dict(mode="paper", confirmed=True, reason="纸表第3页", items=[
                dict(participationIdentityId="id0", checkInAt=ARRIVAL, checkOutAt=DEPARTURE)])
            self.writes.append("paper")
            return dict(items=[dict(participationIdentityId="id0", eventId="paper0",
                                    occurredAt=DEPARTURE, receivedAt=END)])
        assert request.method == "PATCH"
        batch = path == ITEMS
        i, result, hours = (0, "present", 6) if batch else (1, "leave", 0)
        assert self.writes == (["paper"] if batch else ["paper", "present"])
        decision = dict(resultCode=result, recognizedServiceHours=hours)
        expected = dict(expectedDraftVersion=3, reason="已核纸表")
        if batch:
            expected["items"] = [dict(identityId="id0", **decision)]
        else:
            assert path == ITEMS + "/id1"
            expected.update(decision)
        assert body == expected, body
        self.writes.append(result)
        saved = dict(identityId=f"id{i}", **decision, adjustmentReason="已核纸表",
                     recognizedContributionPoints=0, calculatedServiceHours=0,
                     calculatedContributionPoints=0, lateFlag=False, earlyLeaveFlag=False)
        self.rows[i].update(saved, decisionCode="determined")
        receipt = dict(**saved, settlementVersion=3, settlementVersionId="draft")
        return dict(items=[receipt]) if batch else receipt

    def route(self, route):
        req = route.request
        path = urlsplit(req.url).path
        if not req.url.startswith(BASE + "/api/"):
            return local_assets(route)
        try:
            if req.method == "POST" and path == "/api/auth/v1/h5/refresh":
                data = dict(tokenType="Bearer", accessToken="synthetic-only", expiresIn=3600)
            elif req.method == "GET":
                data = self.read(path)
                if data is None:
                    return route.fulfill(status=404, json=dict(code=40400, message="未配置辅助读取"))
            else:
                data = self.write(req, path)
            route.fulfill(json=dict(code=0, message="ok", data=data))
        except Exception as exc:
            self.errors.append((req.method, path, repr(exc)))
            route.abort()


def check(browser, width, height, baseline):
    night = Night()
    context = browser.new_context(viewport=dict(width=width, height=height), is_mobile=True,
                                  has_touch=True, locale="zh-CN", timezone_id="Asia/Shanghai",
                                  service_workers="block", reduced_motion="reduce")
    context.route("**/*", night.route)
    # Exercise the generated client against intercepted same-origin responses only.
    context.add_init_script("""localStorage.setItem('srvfapp.settings', JSON.stringify({
        version: 1, state: {source: 'real', sessionMode: 'h5', baseUrl: ''}
    }))""")
    page = context.new_page()
    page.set_default_timeout(12000)
    dialog = page.get_by_role("dialog")

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def box(name):
        return dialog.get_by_role("checkbox", name=re.compile(name))

    def mark(name):
        box(name).locator("xpath=ancestor::label[1]").tap()

    def snapshot(name):
        assert not night.errors, night.errors
        assert not page.page_errors(), page.page_errors()
        capture(page, ("before-owner-" if baseline else "owner-") + name, width)

    try:
        page.goto(BASE + ENTRY)
        page.locator(f'a[href="{ENTRY}/settlement"]').first.tap()
        missing = button("查看未签到人员 · 待核实")
        expect(missing).to_be_visible()
        snapshot("entry")
        missing.tap()
        for name in NAMES[:3]:
            expect(page.get_by_text(name, exact=True).first).to_be_visible()
        advice = page.get_by_text(re.compile("未签到不等于" if baseline else "未签到不等于缺席.*请假.*待核实"))
        advice.scroll_into_view_if_needed()
        snapshot("missing")
        button("补录到场和离开（需纸质表）").tap()
        expect(box("合成丁")).to_have_count(0)
        mark("合成甲")
        dialog.get_by_text("使用统一时间 · 单独调整", exact=True).tap()
        for label, value in [("到场", "2026-12-22T20:00"), ("离开", "2026-12-23T02:00")]:
            field = dialog.get_by_label("合成甲的" + label + "时间")
            expect(field).to_have_value("")
            field.fill(value)
        dialog.get_by_label("录入依据").fill("纸表第3页")
        mark("我已按纸质表")
        snapshot("personal")
        button("确认录入 1 人").tap()
        expect(dialog).to_have_count(0)
        assert night.writes == ["paper"]
        page.reload()
        page.get_by_text("查看本场全部名单", exact=True).tap()
        expect(page.get_by_text("纸质表已录入", exact=True).first).to_be_visible()

        # Switch to a synthetic draft without pretending to seal the activity.
        night.draft = True
        page.reload()
        button("批量标记缺席").tap()
        if not baseline:
            expect(box("全选")).to_have_count(0)
        elif box("全选").count():
            # Observe the old selection without persisting an absence.
            mark("全选")
            expect(box("合成甲")).not_to_be_checked()
            for name in NAMES[1:3]:
                expect(box(name)).to_be_checked()
            snapshot("absence-all")
            mark("全选")
        expect(box("合成丁")).to_have_count(0)
        expect(box("合成甲")).to_be_disabled()
        expect(box("合成乙")).not_to_be_checked()
        mark("合成乙")
        expect(box("合成乙")).to_be_checked()
        expect(box("合成丙")).not_to_be_checked()
        snapshot("absence")
        dialog.get_by_role("button", name="取消", exact=True).tap()
        assert night.writes == ["paper"]

        button("批量认定到场").tap()
        mark("全选")
        expect(box("合成甲")).to_be_checked()
        expect(box("合成丁")).to_have_count(0)
        for name in NAMES[1:3]:
            expect(box(name)).to_be_disabled()
            expect(box(name)).not_to_be_checked()
        expect(dialog.get_by_text(re.compile("夜间搜救.*6 小时"))).to_be_visible()
        expect(dialog.locator("input[type=number]")).to_have_count(0)
        dialog.get_by_label("认定依据").fill("已核纸表")
        snapshot("batch")
        button("保存 1 人次").tap()
        expect(dialog).to_have_count(0)
        page.get_by_role("button", name=re.compile("合成乙")).tap()
        dialog.get_by_label("认定依据").fill("已核纸表")
        expect(button("保存认定")).to_be_disabled()
        dialog.get_by_label("结算结果").select_option("leave")
        button("保存认定").tap()
        expect(dialog).to_have_count(0)
        assert night.writes == ["paper", "present", "leave"]

        reads = night.reads
        page.goto(BASE + ENTRY)
        page.locator(f'a[href="{ENTRY}/settlement"]').first.tap()
        for label in ("合成甲.*认定 6 小时", "合成乙.*请假", "合成丙.*需核对到离记录", "合成丁.*认定 2 小时"):
            expect(page.get_by_role("button", name=re.compile(label))).to_be_visible()
        assert night.reads > reads
        expect(button("提交审核")).to_have_count(0)
        pending = page.get_by_role("button", name=re.compile("合成丙"))
        pending.scroll_into_view_if_needed()
        snapshot("readback")
        pending.tap()
        expect(dialog.get_by_role("link", name="查看打卡记录")).to_have_attribute(
            "href", ENTRY + "/onsite?tab=records")
        dialog.get_by_label("认定依据").fill("待查记录")
        expect(button("保存认定")).to_be_disabled()
        snapshot("pending")
        night.revoked = True
        page.reload()
        expect(page.get_by_text("暂不能办理", exact=True)).to_be_visible()
        for name in NAMES:
            expect(page.get_by_text(name, exact=True)).to_have_count(0)
        expect(button("批量标记缺席")).to_have_count(0)
        assert night.writes == ["paper", "present", "leave"]
        snapshot("denied")
        print(f"PASS owner {width}x{height} baseline={baseline}: 6h, leave, pending, preserved 2h, denied")
    except Exception:
        print("Synthetic API failures:", night.errors, "Page errors:", page.page_errors())
        capture(page, "owner-failure", width)
        raise
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", action="store_true")
    args = parser.parse_args()
    with sync_playwright() as engine:
        with engine.chromium.launch(channel="chromium") as browser:
            for size in [(360, 640), (390, 844)]:
                check(browser, *size, args.baseline)
