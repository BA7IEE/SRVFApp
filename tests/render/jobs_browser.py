"""Exercise owner batch-job progress, 51 failures and return flow at two widths."""
import os
import re
from datetime import datetime
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from activity_browser import BASE, capture, local_assets

ACTIVITY_ID = "paper"
TITLE = "夜间搜救演练"
API = f"/api/app/v1/my/managed-activities/{ACTIVITY_ID}"
START = "2026-12-29T00:00:00.000Z"
END = "2026-12-29T10:00:00.000Z"
STAMP = "2026-12-29T01:00:00.000Z"
BIG = "job-52f1"
DONE = "job-done"
RUN = "job-run"
FAILED = "job-failed"
OTHER = "job-other"


def listing(items, query, default_size=20):
    page = int(query.get("page", ["1"])[0])
    size = int(query.get("pageSize", [str(default_size)])[0])
    skipped = (page - 1) * size
    return dict(items=items[skipped:skipped + size], total=len(items), page=page, pageSize=size)


def member_item(number, status, message=None, error=None):
    return dict(itemId=f"big-{number:02d}", itemKey=f"identity:p-{number:02d}",
                memberLabel=f"T-{number:02d} · 合成{number:02d}", statusCode=status,
                attempts=0 if status == "pending" else 1 if status == "succeeded" else 3,
                lastErrorCode=error, safeMessage=message)


def failure(number):
    return member_item(number, "failed", f"合成第 {number - 1} 项失败：资料不完整",
                       f"INTERNAL_ONLY_{number - 1}")


def jobs_fixture():
    big_items = [member_item(1, "succeeded")] + [failure(i) for i in range(2, 53)]
    done_items = [
        dict(itemId=f"done-{i:02d}", itemKey=f"preview:done:line:{i}", statusCode="succeeded",
             attempts=1, lastErrorCode=None, safeMessage=None) for i in range(1, 13)
    ]
    failed_items = [
        dict(itemId=f"failed-{i}", itemKey=f"preview:failed:line:{i}", statusCode="failed",
             attempts=3, lastErrorCode="INTERNAL_ONLY_FAIL", safeMessage=f"合成导出失败原因 {i}")
        for i in range(1, 4)
    ]
    return [
        dict(jobId=BIG, jobTypeCode="bulk_proxy", activity=dict(id=ACTIVITY_ID, title=TITLE, statusCode="published"),
             createdBy=dict(memberId="owner", memberNo="P0", realName="合成负责人", nickname=None,
                            label="P0 · 合成负责人"),
             statusCode="partial_failed", total=52, succeeded=1, failed=51, skipped=0,
             leaseStateText="当前没有执行中的占用", retryStateText="有 51 项失败，可重试失败项",
             createdAt="2026-12-29T02:05:00.000Z", startedAt="2026-12-29T02:06:00.000Z",
             completedAt="2026-12-29T02:07:00.000Z", retryFailedAllowed=True, cancelAllowed=True,
             items=big_items),
        dict(jobId=DONE, jobTypeCode="import_execute", activity=dict(id=ACTIVITY_ID, title=TITLE, statusCode="published"),
             createdBy=None, statusCode="succeeded", total=12, succeeded=12, failed=0, skipped=0,
             leaseStateText="当前没有执行中的占用", retryStateText="已全部成功，无需重试",
             createdAt="2026-12-29T01:50:00.000Z", startedAt="2026-12-29T01:51:00.000Z",
             completedAt="2026-12-29T01:53:00.000Z", retryFailedAllowed=False, cancelAllowed=False,
             items=done_items),
        dict(jobId=FAILED, jobTypeCode="export", activity=dict(id=ACTIVITY_ID, title=TITLE, statusCode="published"),
             createdBy=None, statusCode="failed", total=3, succeeded=0, failed=3, skipped=0,
             leaseStateText="当前没有执行中的占用", retryStateText="有 3 项失败，可重试失败项",
             createdAt="2026-12-29T01:40:00.000Z", startedAt="2026-12-29T01:41:00.000Z",
             completedAt="2026-12-29T01:43:00.000Z", retryFailedAllowed=True, cancelAllowed=True,
             items=failed_items),
        dict(jobId=RUN, jobTypeCode="bulk_proxy", activity=dict(id=ACTIVITY_ID, title=TITLE, statusCode="published"),
             createdBy=None, statusCode="processing", total=12, succeeded=4, failed=0, skipped=0,
             leaseStateText="正在执行中", retryStateText="尚未发生重试",
             createdAt="2026-12-29T01:30:00.000Z", startedAt="2026-12-29T01:31:00.000Z",
             completedAt=None, retryFailedAllowed=False, cancelAllowed=True,
             items=[member_item(i, "succeeded" if i <= 4 else "pending") for i in range(1, 13)]),
        dict(jobId=OTHER, jobTypeCode="import_execute",
             activity=dict(id="other", title=TITLE, statusCode="published"),
             createdBy=None, statusCode="succeeded", total=1, succeeded=1, failed=0, skipped=0,
             leaseStateText="当前没有执行中的占用", retryStateText="已全部成功，无需重试",
             createdAt="2026-12-29T01:20:00.000Z", startedAt="2026-12-29T01:21:00.000Z",
             completedAt="2026-12-29T01:22:00.000Z", retryFailedAllowed=False, cancelAllowed=False,
             items=[dict(itemId="other-1", itemKey="preview:other:line:1", statusCode="succeeded",
                         attempts=1, lastErrorCode=None, safeMessage=None)]),
    ]


def public_job(job):
    return {key: value for key, value in job.items() if key != "items"}


def public_item(item):
    return {key: item[key] for key in ("itemId", "itemKey", "memberLabel", "statusCode",
                                       "attempts", "lastErrorCode", "safeMessage") if key in item}


class JobsApi:
    def __init__(self):
        self.jobs = {job["jobId"]: job for job in jobs_fixture()}
        self.order = [BIG, DONE, FAILED, RUN, OTHER]
        self.posts = []
        self.errors = []
        self.revoked = False

    def count(self, kind):
        return sum(name == kind for name, _ in self.posts)

    def read(self, path, query):
        if path == "/api/app/v1/me":
            return dict(userId="owner", memberId="owner", realName="合成负责人", username="synthetic",
                        memberNo="P0", memberLabel="合成负责人", status="ACTIVE",
                        memberStatus="ACTIVE", canUseApp=True, appAccessReason=None)
        if path == "/api/app/v1/me/capabilities":
            return dict(account=dict(canUseApp=True), activities=dict(canViewAvailableActivities=True),
                        attendance=dict(canViewOwnAttendance=True), certificates={}, tasks={},
                        managed=dict(canViewManagedActivities=True, canSubmitManagedAttendance=False))
        if path == "/api/app/v1/notifications/unread-count":
            return dict(unreadCount=0)
        if path == "/api/app/v1/my/managed-activities/organization-options":
            return [dict(organizationId="org", name="合成中队")]
        if path == API:
            return dict(
                activity=dict(id=ACTIVITY_ID, title=TITLE, startAt=START, endAt=END,
                              statusCode="published", visibilityCode="public", organizationId="org",
                              workflowRevision=1, galleryImageUrls=[]),
                owner=dict(id="owner", label="合成负责人"),
                counts=dict(sessions=1, pendingRegistrations=0, waitlistedRegistrations=0),
                publishReview=dict(status="approved"), closure=dict(status="open"),
                canReadRegistrations=False, canReadEndingWorkbench=False,
                myResponsibility=dict(responsibilityType="owner", canManageRegistrations=False,
                                      canManageAttendance=True))
        if path == API + "/onsite/sessions":
            session = dict(sessionId="night", code="A", name="夜间搜救", startAt=START, endAt=END,
                           checkInOpenAt=START, checkInCloseAt="2026-12-29T09:00:00.000Z",
                           checkOutOpenAt="2026-12-29T09:00:00.000Z", checkOutCloseAt=END,
                           activityStatusCode="published", locationRequired=False,
                           lateGraceMinutes=0, earlyLeaveThresholdMinutes=0)
            return listing([session], query, default_size=100)
        if path == API + "/onsite/sessions/night/attendance-roster":
            rows = [
                dict(participationIdentityId=f"p-{i:02d}", memberLabel=f"T-{i:02d} · 合成{i:02d}",
                     positionName="队员", openCheckInAt=None, openCheckInEventId=None,
                     allowedAction="check_in", locationRequired=False, state="not_checked_in",
                     manualAttendance=None) for i in range(1, 53)
            ]
            result = listing(rows, query, default_size=50)
            result.update(checkOutDeadline=END, attendanceStartAt=START, paperCheckInDeadline=END,
                          canPostEndCheckout=False)
            return result
        if path == API + "/onsite/bulk-punch-jobs/" + BIG:
            return self.receipt(self.jobs[BIG])
        if path == "/api/app/v1/my/activity-batch-jobs":
            if self.revoked:
                return None
            activity_id = query.get("activityId", [None])[0]
            rows = [public_job(self.jobs[job_id]) for job_id in self.order
                    if job_id in self.jobs
                    and (activity_id is None or self.jobs[job_id]["activity"]["id"] == activity_id)]
            return listing(rows, query)
        match = re.fullmatch(r"/api/app/v1/my/activity-batch-jobs/([^/]+)", path)
        if match:
            job = self.jobs.get(match.group(1))
            if self.revoked or job is None:
                return None
            return public_job(job)
        match = re.fullmatch(r"/api/app/v1/my/activity-batch-jobs/([^/]+)/items", path)
        if match:
            job = self.jobs.get(match.group(1))
            if self.revoked or job is None:
                return None
            status = query.get("status", [None])[0]
            items = [item for item in job["items"] if status is None or item["statusCode"] == status]
            return listing([public_item(item) for item in items], query)
        return None

    def receipt(self, job):
        return dict(jobId=job["jobId"], statusCode=job["statusCode"], total=job["total"],
                    succeeded=job["succeeded"], failed=job["failed"], skipped=job["skipped"],
                    replayed=False)

    def write(self, path, body):
        if path == API + "/onsite/sessions/night/bulk-punch-jobs":
            assert body["actionCode"] == "check_in" and body["selection"] == {"mode": "session-all"}, body
            assert body["reason"] == "现场网络中断，统一补记签到", body
            self.posts.append(("bulk", BIG))
            return self.receipt(self.jobs[BIG])
        match = re.fullmatch(r"/api/app/v1/my/activity-batch-jobs/([^/]+)/retry-failed", path)
        if match:
            job_id = match.group(1)
            assert not self.revoked and job_id == BIG, (job_id, self.revoked)
            job = self.jobs[job_id]
            failed = [item for item in job["items"] if item["statusCode"] == "failed"]
            for item in failed:
                item.update(statusCode="pending", lastErrorCode=None, safeMessage=None)
            job.update(statusCode="pending", failed=0, retryFailedAllowed=False, cancelAllowed=True,
                       leaseStateText="排队中，等待系统领取", retryStateText="尚未发生重试", completedAt=None)
            self.posts.append(("retry", job_id))
            return public_job(job)
        match = re.fullmatch(r"/api/app/v1/my/activity-batch-jobs/([^/]+)/cancel", path)
        if match:
            job_id = match.group(1)
            assert not self.revoked and job_id == RUN, (job_id, self.revoked)
            job = self.jobs[job_id]
            job.update(statusCode="cancelled", retryFailedAllowed=False, cancelAllowed=False,
                       leaseStateText="当前没有执行中的占用", retryStateText="已取消，不再自动重试",
                       completedAt="2026-12-29T02:20:00.000Z")
            self.posts.append(("cancel", job_id))
            return public_job(job)
        raise AssertionError(f"unexpected write {path}")

    def handle(self, route):
        request = route.request
        parts = urlsplit(request.url)
        path = parts.path
        query = parse_qs(parts.query)
        if not request.url.startswith(BASE + "/"):
            self.errors.append(("external", request.url))
            return route.abort()
        if not path.startswith("/api/"):
            return local_assets(route)
        try:
            if request.method == "POST" and path == "/api/auth/v1/h5/refresh":
                data = dict(tokenType="Bearer", accessToken="synthetic-only", expiresIn=3600)
            elif request.method == "GET":
                data = self.read(path, query)
                if data is None:
                    return route.fulfill(status=404, json=dict(code=40400, message="未找到"))
            elif request.method == "POST":
                data = self.write(path, request.post_data_json or {})
            else:
                self.errors.append((request.method, path))
                return route.fulfill(status=404, json=dict(code=40400, message="未配置"))
            route.fulfill(json=dict(code=0, message="ok", data=data))
        except Exception as exc:
            self.errors.append((request.method, path, repr(exc)))
            route.abort()


def check_jobs(browser, width, height):
    api = JobsApi()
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

    def params():
        return parse_qs(urlsplit(page.url).query)

    try:
        page.clock.set_fixed_time(datetime.fromisoformat("2026-12-29T10:30:00+08:00"))
        page.goto(BASE + f"/manage/activities/{ACTIVITY_ID}/onsite?tab=proxy")
        expect(page.get_by_role("heading", name="现场签到", exact=True)).to_be_visible()
        expect(page.get_by_text("已加载 50 人", exact=True)).to_be_visible()
        page.get_by_role("radio", name="整场次", exact=True).tap()
        page.locator("#bulk-reason").fill("现场网络中断，统一补记签到")
        button("为整场次批量签到").tap()
        dialog = page.get_by_role("dialog")
        expect(dialog).to_contain_text("确认批量签到")
        dialog.get_by_role("button", name="确认发起", exact=True).tap()

        expect(page.get_by_role("heading", name="批量任务", exact=True)).to_be_visible()
        expect(page.get_by_text("/ 52 人", exact=True)).to_be_visible()
        expect(page.get_by_text("失败", exact=True)).to_be_visible()
        expect(page.get_by_text("51", exact=True)).to_be_visible()
        link = page.get_by_role("link", name=re.compile(r"查看任务明细（共 51 项失败）"))
        expect(link).to_have_count(1)
        assert api.count("bulk") == 1
        beyond = link.evaluate("""el => {
            const r = el.getBoundingClientRect();
            return r.top > innerHeight || r.bottom < 0;
        }""")
        assert beyond, "the 51st failure link must start outside the first screen"
        capture(page, "jobs-onsite", width)
        link.scroll_into_view_if_needed()
        expect(link).to_be_visible()
        capture(page, "jobs-onsite-link", width)
        link.tap()
        page.wait_for_url(BASE + f"/manage/jobs/{BIG}")

        expect(page.get_by_role("heading", name="任务详情", exact=True)).to_be_visible()
        expect(page.get_by_text(f"活动号 {ACTIVITY_ID}", exact=True)).to_be_visible()
        expect(page.get_by_text(f"任务号 {BIG}", exact=True)).to_be_visible()
        expect(page.get_by_text("部分失败", exact=True).first).to_be_visible()
        expect(page.get_by_text("失败 51", exact=True)).to_be_visible()
        expect(page.get_by_text("成功 1", exact=True)).to_be_visible()
        button("查看失败原因").tap()
        expect(page.get_by_text("共 51 项", exact=True)).to_be_visible()
        expect(page.get_by_text("合成第 1 项失败：资料不完整", exact=True)).to_be_visible()
        assert "INTERNAL_ONLY" not in page.locator("body").inner_text()
        capture(page, "jobs-failed-filter", width)

        button("加载更多").tap()
        expect(page.get_by_text("合成第 21 项失败：资料不完整", exact=True)).to_be_visible()
        button("加载更多").tap()
        last = page.get_by_text("合成第 51 项失败：资料不完整", exact=True)
        expect(last).to_be_visible()
        expect(page.get_by_text("没有更多了", exact=True)).to_be_visible()
        expect(page.get_by_text("T-52 · 合成52", exact=True)).to_be_visible()
        last.scroll_into_view_if_needed()
        capture(page, "jobs-51st-failure", width)

        button("重试失败项").tap()
        dialog = page.get_by_role("dialog")
        expect(dialog).to_contain_text(f"任务号 {BIG}")
        expect(dialog).to_contain_text("仅重新排队 51 个失败项")
        confirm = dialog.get_by_role("button", name="确认重试", exact=True)
        confirm.evaluate("el => { el.click(); el.click(); }")
        expect(page.get_by_text("排队中", exact=True).first).to_be_visible()
        expect(page.get_by_text("未完成 51", exact=True)).to_be_visible()
        expect(page.get_by_text("失败 0", exact=True)).to_be_visible()
        expect(page.get_by_text("没有这类明细。", exact=True)).to_be_visible()
        assert api.count("retry") == 1
        assert "合成第 1 项失败" not in page.locator("body").inner_text()
        capture(page, "jobs-retry-queued", width)

        button("返回").tap()
        page.wait_for_url(BASE + "/manage/jobs")
        expect(page.get_by_role("heading", name="批任务", exact=True)).to_be_visible()
        expect(page.get_by_text(f"任务号 {BIG}", exact=True)).to_be_visible()
        expect(page.get_by_text(f"任务号 {DONE}", exact=True)).to_be_visible()

        page.goto(BASE + "/manage/jobs?activityId=" + ACTIVITY_ID)
        expect(page.get_by_role("heading", name="批任务", exact=True)).to_be_visible()
        expect(page.get_by_text("当前活动号 paper", exact=True)).to_be_visible()
        expect(page.get_by_text(f"任务号 {OTHER}", exact=True)).to_have_count(0)
        expect(page.get_by_text("已完成", exact=True)).to_be_visible()
        expect(page.get_by_text("执行中", exact=True)).to_be_visible()
        expect(page.get_by_text("失败", exact=True)).to_be_visible()
        capture(page, "jobs-list", width)

        page.locator(f'a[href="/manage/jobs/{DONE}"]').tap()
        page.wait_for_url(BASE + f"/manage/jobs/{DONE}")
        expect(page.get_by_text(f"任务号 {DONE}", exact=True)).to_be_visible()
        expect(page.get_by_text("已完成", exact=True).first).to_be_visible()
        expect(page.get_by_text("成功 12", exact=True)).to_be_visible()
        expect(page.get_by_text("失败 0", exact=True)).to_be_visible()
        expect(button("重试失败项")).to_have_count(0)
        expect(button("取消任务")).to_have_count(0)
        capture(page, "jobs-done", width)
        button("返回").tap()
        expect(page.get_by_role("heading", name="批任务", exact=True)).to_be_visible()
        assert params().get("activityId") == [ACTIVITY_ID], params()
        expect(page.locator(f'a[href="/manage/jobs/{DONE}"]')).to_be_focused()

        page.locator(f'a[href="/manage/jobs/{RUN}"]').tap()
        page.wait_for_url(BASE + f"/manage/jobs/{RUN}")
        expect(page.get_by_text(f"任务号 {RUN}", exact=True)).to_be_visible()
        expect(page.get_by_text("执行中", exact=True).first).to_be_visible()
        expect(page.get_by_text("未完成 8", exact=True)).to_be_visible()
        expect(page.get_by_text("正在执行中", exact=True)).to_be_visible()
        expect(page.get_by_text("尚未发生重试", exact=True)).to_be_visible()
        expect(button("重试失败项")).to_have_count(0)
        expect(button("取消任务")).to_be_visible()
        capture(page, "jobs-processing", width)
        button("取消任务").tap()
        dialog = page.get_by_role("dialog")
        expect(dialog).to_contain_text(f"任务号 {RUN}")
        expect(dialog).to_contain_text("已成功的项目保留，未处理的项目将停止执行。")
        cancel_confirm = dialog.get_by_role("button", name="确认取消任务", exact=True)
        cancel_confirm.evaluate("el => { el.click(); el.click(); }")
        expect(page.get_by_text("已取消", exact=True).first).to_be_visible()
        expect(page.get_by_text("未执行 8", exact=True)).to_be_visible()
        expect(button("取消任务")).to_have_count(0)
        assert api.count("cancel") == 1
        capture(page, "jobs-cancelled", width)
        button("返回").tap()
        expect(page.get_by_role("heading", name="批任务", exact=True)).to_be_visible()
        assert params().get("activityId") == [ACTIVITY_ID], params()

        page.locator(f'a[href="/manage/jobs/{FAILED}"]').tap()
        page.wait_for_url(BASE + f"/manage/jobs/{FAILED}")
        expect(page.get_by_text(f"任务号 {FAILED}", exact=True)).to_be_visible()
        expect(page.get_by_text("失败", exact=True).first).to_be_visible()
        expect(page.get_by_text("失败 3", exact=True)).to_be_visible()
        expect(page.get_by_text("合成导出失败原因 1", exact=True)).to_be_visible()
        assert "INTERNAL_ONLY" not in page.locator("body").inner_text()
        capture(page, "jobs-failed", width)

        api.revoked = True
        button("刷新进度").tap()
        expect(page.get_by_text("当前无法查看任务", exact=True)).to_be_visible()
        body = page.locator("body").inner_text()
        for stale in (f"任务号 {FAILED}", f"活动号 {ACTIVITY_ID}", "合成导出失败原因", "重试失败项"):
            assert stale not in body, stale
        capture(page, "jobs-revoked", width)

        assert not api.errors, api.errors
        assert not page.page_errors(), page.page_errors()
        print(f"PASS jobs {width}x{height}: 52 people 1 success 51 failures, 51st entry, retry once, "
              "processing cancel once, statuses, return and revoked")
    except Exception:
        print("Synthetic API failures:", api.errors, "Page errors:", page.page_errors())
        capture(page, "jobs-failure", width)
        raise
    finally:
        context.close()


if __name__ == "__main__":
    with sync_playwright() as engine:
        with engine.chromium.launch(channel="chromium") as browser:
            for size in [(360, 640), (390, 844)]:
                check_jobs(browser, *size)
