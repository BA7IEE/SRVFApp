import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError, errorMessage, isSelfCancelConflict } from '@/api/errors';
import { useSettings } from '@/api/settings';
import MyRegistrationDetailPage from '@/features/activities/MyRegistrationDetailPage';
import { toast } from '@/ui/Toast';

const closed = '活动已开始，不能自行取消报名。如需请假或安排替补，请联系活动负责人。';
const duplicate = '这位队员已在本场次的参加名单中，无需重复补录。';
const form = '这场活动有报名表，请让队员本人填写。已到场但未报名的队员，可在本场次结束后补录。';
const onsite = '/api/app/v1/my/managed-activities/a/onsite-participations';
const cancel = '/api/app/v1/my/registrations/r/cancel';
const postEnd = '/api/app/v1/my/managed-activities/a/sessions/s/post-end-checkouts';
const paper = '/api/app/v1/my/managed-activities/a/sessions/s/manual-attendance';
const sessionBounds = '请按纸质表填写实际到离时间。到场须在本场次开始至结束或提前终止之间。离开须晚于到场且不超过本场次签退截止时间。';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useSettings.setState({ source: 'mock' });
});

const staleStatus = '报名记录当前状态不允许此操作';
const statusChanged = '报名状态已变化，请核对报名结果';
it.each([
  ['明确开场拒绝', closed, 'pass', closed],
  ['候补过期', staleStatus, 'reject', '报名未通过。'],
  ['仍读到旧状态', staleStatus, 'waitlisted', statusChanged],
  ['回读失败', staleStatus, 'error', '加载失败'],
] as const)('设备时间偏慢时，退报冲突后关闭弹窗并重新核对报名，不能继续提交（%s）', async (_, message, after, feedback) => {
  let reads = 0;
  useSettings.setState({ source: 'real', baseUrl: '' });
  const request = vi.fn(async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    if (init.method === 'PATCH') {
      return Response.json({ code: 21030, message, data: null }, { status: 409 });
    }
    if (path.endsWith('/my/registrations/r')) {
      reads++;
      if (reads > 1 && after === 'error') throw new Error('offline');
    }
    const activity = { activityId: 'a', phase: 'upcoming', statusCode: 'published', title: '测试',
      startAt: '2099-12-23T05:00:00Z', endAt: '2099-12-23T08:00:00Z', sessions: [] };
    const data = path.endsWith('/my/activities') ? { total: 1, items: [activity], page: 1, pageSize: 20 }
      : path.endsWith('/activities/a') ? activity : path.endsWith('/attachments') ? []
      : { id: 'r', activityId: 'a', statusCode: reads > 1 ? after : message === closed ? 'pass' : 'waitlisted',
        registeredAt: '2026-12-01T08:00:00Z', sessionResults: [] };
    return Response.json({ code: 0, message: 'ok', data });
  });
  vi.stubGlobal('fetch', request);
  const errors = vi.spyOn(toast, 'error');
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/my/registrations/r']}>
        <Routes><Route path="/my/registrations/:registrationId" element={<MyRegistrationDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: '取消报名' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消报名' }));
  await waitFor(() => expect(errors).toHaveBeenCalledWith(message === closed ? closed : statusChanged, undefined));
  await waitFor(() => expect(reads).toBe(2));
  expect(await screen.findByText(feedback)).toBeVisible();
  if (message !== closed) expect(screen.queryByText(closed)).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: '取消报名' })).toBeNull();
  const writes = request.mock.calls.filter(([, init]) => init.method === 'PATCH');
  expect(writes).toHaveLength(1);
  expect(new URL(writes[0][0]).pathname).toBe(cancel);
});

it.each([
  ['PATCH', cancel, 0, -1],
  ['PATCH', cancel, 409, 21033],
  ['PATCH', cancel, 403, 21030],
  ['POST', onsite, 409, 21030],
  ['PATCH', '/api/app/v1/my/managed-activities/a/registrations/r/cancel', 409, 21030],
] as const)('结果未知、权限和其他业务不按本人退报状态冲突处理（%s %s %i %i）', (method, path, status, code) => {
  expect(isSelfCancelConflict(new ApiError({ method, path, status, code, message: closed }))).toBe(false);
});

it.each([
  [21030, duplicate],
  [21030, '考勤已锁定，不能再补录到场队员。请联系活动负责人核对。'],
  [21030, '结算已送审、入账或关账，不能再补录到场队员。'],
  [21030, '无法确认本场次在活动中止前已开始，不能补录。请核对场次和中止时间。'],
  [21039, form],
  [17030, '这位队员已停用，不能补录。请先核对队员状态。'],
  [20126, '活动已取消，不能再补录到场队员。'],
] as const)('实际补录请求保留具体原因 %i %s', async (code, message) => {
  useSettings.setState({ source: 'real', baseUrl: '' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code, message, data: null }, { status: 409 })));
  const error = await api.app.AppManagedActivityOnsiteParticipationsControllerCreate('a', {
    operationKey: 'op', memberId: 'm', sessionId: 's', reason: '到场支援',
  }).catch((e: unknown) => e);
  expect(error).toMatchObject({ method: 'POST', path: onsite, code, message });
  expect(errorMessage(error)).toBe(message);
});

it.each([
  [postEnd, 22089, '签退时间还没结束，请使用现场签到。'],
  [postEnd, 22089, '整批未保存。第2项：离开时间必须晚于签到，且不能超过签退截止时间。'],
  [paper, 22089, '整批未保存。第1项：' + sessionBounds + '；第3项：这段时间与该队员在本活动的其他到场记录重叠，请核对实际到离时间。'],
  [paper, 20030, '结算已送审、入账或关账，不能再补录考勤。'],
] as const)('按补录考勤操作及条目保留可核对的原因 %s %i', (path, code, message) => {
  expect(errorMessage(new ApiError({ method: 'POST', status: 409, path, code, message }))).toBe(message);
});

it.each([
  ['PATCH', cancel, 409, 21030, duplicate, '报名状态已变化'],
  ['POST', onsite, 409, 21030, closed, '报名状态已变化'],
  ['GET', onsite, 409, 21039, form, '暂时无法确认参加资格'],
  ['PATCH', '/api/app/v1/my/managed-activities/a/registrations/r/cancel', 409, 21030, closed, '报名状态已变化'],
  ['POST', onsite, 409, 21039, '报名资料包含测试队员的住址', '暂时无法确认参加资格'],
  ['POST', onsite, 409, 21030, duplicate + ' userId=123456', '报名状态已变化'],
  ['POST', paper, 409, 22089, '整批未保存。第2项：' + sessionBounds + '；第3项：错误者姓名', '还不能打卡'],
  ['POST', onsite, 403, 30100, form, '当前账号暂无此操作权限'],
  ['POST', onsite, 0, -1, form, '操作结果暂时无法确认'],
  ['GET', onsite, 0, -1, form, '网络连接失败'],
  ['POST', onsite, 204, -2, form, '操作结果暂时无法确认'],
] as const)('非目标或不安全的 %s %s %i %i 保持原有兜底', (method, path, status, code, message, fallback) => {
  const result = errorMessage(new ApiError({ method, path, status, code, message }));
  expect(result).toContain(fallback);
  expect(result).not.toContain(message);
});
