import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import type { AppManagedAttendanceQrCredentialDto } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import { toast } from '@/ui/Toast';
import { fmtDateTime } from '@/lib/format';
import type * as Hooks from '@/lib/hooks';
import OnsitePage from '@/features/manage-people/OnsitePage';

vi.mock('@/lib/hooks', async (original) => ({
  ...await original<typeof Hooks>(),
  useNow: () => new Date('2026-12-12T01:10:00+08:00'),
}));

const current = '2026-12-12T01:38:04+08:00';
const old = '2026-12-12T02:35:00+08:00';
const start = '2026-12-12T00:35:00+08:00';
const session = {
  sessionId: 'session-id',
  code: 'session',
  name: '合成场次',
  startAt: start,
  endAt: old,
  checkInOpenAt: start,
  checkInCloseAt: old,
  checkOutOpenAt: start,
  checkOutCloseAt: old,
  locationRequired: false,
  lateGraceMinutes: 0,
  earlyLeaveThresholdMinutes: 0,
};

function success<T>(data: T) {
  return { code: 0, message: 'ok', data };
}

function showQr({
  state,
  deadline,
  validUntil = old,
  existing = true,
  opens = start,
  closes = old,
}: {
  state: string;
  deadline?: string | null;
  validUntil?: string;
  existing?: boolean;
  opens?: string;
  closes?: string;
}) {
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: { userId: 'actor' } as never });
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail')
    .mockResolvedValue(success({ activity: { title: '合成活动', statusCode: state } }) as never);
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListOnsiteSessions')
    .mockResolvedValue(success({
      items: [{
        ...session, activityStatusCode: state, terminationCheckOutDeadline: deadline,
        checkInOpenAt: opens, checkOutOpenAt: opens, checkInCloseAt: closes, checkOutCloseAt: closes,
      }],
      total: 1,
      page: 1,
      pageSize: 100,
    }) as never);
  const codes = (['check_in', 'check_out'] as const).map((action): AppManagedAttendanceQrCredentialDto => ({
    credentialId: action,
    activityId: 'activity',
    sessionId: session.sessionId,
    actionCode: action,
    statusCode: 'active',
    credentialVersion: 1,
    validFrom: start,
    validUntil,
    issuedAt: start,
    revokedAt: null,
  }));
  vi.spyOn(api.app, 'AppManagedActivityAttendanceQrControllerList').mockResolvedValue(success(existing ? codes : []));
  const renderSvg = vi.spyOn(api, 'svg').mockResolvedValue('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } } })}>
      <MemoryRouter initialEntries={['/manage/activity/onsite']}>
        <Routes><Route path="/manage/:activityId/onsite" element={<OnsitePage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return renderSvg;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('提前终止时只重取已有签退码，显示实际终止截止并隐藏 QR 写操作', async () => {
  const apiSvg = showQr({ state: 'terminated', deadline: current });
  expect(await screen.findByRole('img', { name: '二维码' })).toBeInTheDocument();
  expect(apiSvg).toHaveBeenCalledTimes(1);
  expect(apiSvg).toHaveBeenCalledWith(expect.stringContaining('check_out/render'));
  expect(screen.getByText(new RegExp(`签退截止 ${fmtDateTime(current)}`))).toBeInTheDocument();
  expect(screen.getByText('活动已提前终止，签到码停止使用。')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '重新签发' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '作废' })).not.toBeInTheDocument();
});

it('如原凭证更早到期则使用服务端凭证有效期', async () => {
  const earlier = '2026-12-12T01:22:00+08:00';
  showQr({ state: 'terminated', deadline: current, validUntil: earlier });
  expect(await screen.findByText(new RegExp(`签退截止 ${fmtDateTime(earlier)}`))).toBeInTheDocument();
  expect(screen.queryByText(new RegExp(`签退截止 ${fmtDateTime(current)}`))).not.toBeInTheDocument();
});

it('场次缺实际终止截止时不冒用计划，不阻断服务端仍允许重取的旧签退码', async () => {
  showQr({ state: 'terminated', deadline: null });
  expect(await screen.findByRole('img', { name: '二维码' })).toBeInTheDocument();
  expect(screen.queryByText(/签退截止|第 1 版 · 有效/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '重新签发' })).not.toBeInTheDocument();
});

it('实际截止已过时不再取码，显示已知截止', async () => {
  const elapsed = '2026-12-12T01:05:00+08:00';
  const apiSvg = showQr({ state: 'terminated', deadline: elapsed });
  expect(await screen.findByText('当前没有可用的签退码。')).toBeInTheDocument();
  expect(screen.getByText(new RegExp(`签退截止 ${fmtDateTime(elapsed)}`))).toBeInTheDocument();
  expect(screen.queryByRole('img', { name: '二维码' })).not.toBeInTheDocument();
  expect(apiSvg).not.toHaveBeenCalled();
});

it('发布活动保持可签发和作废二维码的现有操作', async () => {
  showQr({ state: 'published' });
  expect(await screen.findAllByRole('button', { name: '重新签发' })).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: '作废' })).toHaveLength(2);
});

it('发布态旧页活动时间到后不再展示过期码，也不能作废已过期的码', async () => {
  const apiSvg = showQr({ state: 'published', validUntil: '2026-12-12T01:09:59+08:00' });
  expect(await screen.findAllByText('已过期')).toHaveLength(2);
  expect(screen.queryByRole('img', { name: '二维码' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '作废' })).not.toBeInTheDocument();
  expect(apiSvg).not.toHaveBeenCalled();
});

it('旧页保持打开时同步其他窗口重签与提前终止，不沿用上版弹窗', async () => {
  const svg = showQr({ state: 'published' });
  await waitFor(() => expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(2));
  const getCodes = vi.mocked(api.app.AppManagedActivityAttendanceQrControllerList);
  const before = await getCodes.mock.results[0].value;
  const changed = before.data.map((c: AppManagedAttendanceQrCredentialDto) =>
    c.actionCode === 'check_out' ? { ...c, credentialId: 'new-out', credentialVersion: 2 } : c,
  );
  fireEvent.click(screen.getAllByRole('button', { name: '重新签发' })[1]);
  expect(await screen.findByRole('dialog', { name: '重新签发二维码' })).toBeVisible();
  getCodes.mockResolvedValue(success(changed));
  await act(async () => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
  expect(await screen.findByText(/第 2 版/)).toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: '重新签发二维码' })).not.toBeInTheDocument();
  expect(svg).toHaveBeenCalledWith(expect.stringContaining('/new-out/render'));
  const sessions = vi.mocked(api.app.AppManagedActivityAttendancesControllerListOnsiteSessions);
  sessions.mockResolvedValue(success({
    items: [{ ...session, activityStatusCode: 'terminated', terminationCheckOutDeadline: current }],
    total: 1, page: 1, pageSize: 100,
  }) as never);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
  expect(await screen.findByText(/活动已提前终止/)).toBeVisible();
  expect(screen.getByText(new RegExp('签退截止 ' + fmtDateTime(current)))).toBeVisible();
  expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: '重新签发' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '作废' })).not.toBeInTheDocument();
});

it('活动提前终止后，工作人员只能扫码签退，实际截止一刻仍可用', async () => {
  showQr({ state: 'terminated', deadline: '2026-12-12T01:10:00+08:00' });
  expect(await screen.findByRole('button', { name: '扫队员二维码' })).toBeEnabled();
  expect(screen.queryByRole('radiogroup', { name: '扫码动作' })).not.toBeInTheDocument();
  expect(screen.getByText(/仅可扫码签退/)).toBeVisible();
});

it('提前终止的实际签退截止后，工作人员不再能打开成员扫码器', async () => {
  showQr({ state: 'terminated', deadline: '2026-12-12T01:09:59+08:00' });
  expect(await screen.findByText('当前没有可用的签退码。')).toBeVisible();
  expect(screen.queryByRole('button', { name: '扫队员二维码' })).not.toBeInTheDocument();
  expect(screen.getByText(/工作人员扫码已结束/)).toBeVisible();
});

it('正常活动仍可在工作人员扫码中切换为签退', async () => {
  showQr({ state: 'published' });
  expect(await screen.findByRole('radio', { name: '签到' })).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(screen.getByRole('radio', { name: '签退' }));
  expect(screen.getByRole('radio', { name: '签退' })).toHaveAttribute('aria-checked', 'true');
});

it('现场页保持打开时，在短链接到期前重新读取两张图，不重新签发凭证', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    const svg = showQr({ state: 'published' });
    await waitFor(() => expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(2));
    expect(svg).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(svg).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(12 * 60_000); });
    await waitFor(() => expect(svg).toHaveBeenCalledTimes(4));
    for (const action of ['check_in', 'check_out']) {
      expect(svg.mock.calls.filter(([url]) => url.endsWith('/' + action + '/render'))).toHaveLength(2);
    }
    expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(2);
    expect(screen.getAllByText(/第 1 版/)).toHaveLength(2);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it('切回现场时只重取可用的签退码，刷新失败隐藏旧图，恢复后可继续', async () => {
  const svg = showQr({ state: 'terminated', deadline: current });
  expect(await screen.findByRole('img', { name: '二维码' })).toBeVisible();
  svg.mockRejectedValueOnce(new Error('读取中断'));
  await act(async () => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
  expect(await screen.findByText('二维码读取失败')).toBeVisible();
  expect(screen.queryByRole('img', { name: '二维码' })).not.toBeInTheDocument();
  expect(screen.queryByText('有效')).not.toBeInTheDocument();
  await act(async () => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
  expect(await screen.findByRole('img', { name: '二维码' })).toBeVisible();
  expect(svg.mock.calls.map(([url]) => url.split('/').at(-2))).toEqual(['check_out', 'check_out', 'check_out']);
});

it('现场图更新卡住时，已接近短链期限的旧图不能继续供扫描', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    // 本页时钟固定为 01:10，图片上一次成功取回时间为 00:55。
    vi.setSystemTime(new Date('2026-12-12T00:55:00+08:00'));
    const svg = showQr({ state: 'terminated', deadline: current });
    await waitFor(() => expect(svg).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/请刷新二维码/)).toBeVisible();
    expect(screen.queryByRole('img', { name: '二维码' })).not.toBeInTheDocument();
    expect(screen.queryByText('有效')).not.toBeInTheDocument();
    vi.setSystemTime(new Date('2026-12-12T01:10:00+08:00'));
    fireEvent.click(screen.getByRole('button', { name: '刷新二维码' }));
    expect(await screen.findByRole('img', { name: '二维码' })).toBeVisible();
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it('切离二维码页不继续取图，返回时取同一凭证的新图', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListCheckIns')
      .mockResolvedValue(success({ items: [], total: 0, page: 1, pageSize: 100 }) as never);
    const svg = showQr({ state: 'published' });
    await waitFor(() => expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: '打卡记录' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(16 * 60_000); });
    expect(svg).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: '签到码' }));
    await waitFor(() => expect(svg).toHaveBeenCalledTimes(4));
    expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(2);
  } finally {
    cleanup();
    vi.useRealTimers();
  }
});

it.each([
  ['check_in', '签到码', 1, '签到码已签发'],
  ['check_out', '签退码', 1, '签退码已签发'],
  ['check_in', '签到码', 2, '签到码已重新签发'],
  ['check_out', '签退码', 2, '签退码已重新签发'],
] as const)('现场签发提示匹配处理结果 %s %s 第 %i 版', async (actionCode, label, version, message) => {
  const notify = vi.spyOn(toast, 'success').mockImplementation(() => undefined);
  const issue = vi.spyOn(api.app, 'AppManagedActivityAttendanceQrControllerIssue').mockResolvedValue(success({
    credentialId: 'issued',
    activityId: 'activity',
    sessionId: session.sessionId,
    actionCode,
    credentialVersion: version,
    statusCode: 'active' as const,
    validFrom: start,
    validUntil: old,
    issuedAt: start,
  }));
  showQr({ state: 'published', existing: version > 1 });
  if (version === 1) {
    fireEvent.click(await screen.findByRole('button', { name: '签发' + label }));
  } else {
    const buttons = await screen.findAllByRole('button', { name: '重新签发' });
    fireEvent.click(buttons[actionCode === 'check_in' ? 0 : 1]);
    const dialog = await screen.findByRole('dialog', { name: '重新签发二维码' });
    expect(notify).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: '重新签发' }));
  }
  await waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
  expect(issue).toHaveBeenCalledTimes(1);
  expect(issue.mock.calls[0][2]).toBe(actionCode === 'check_in' ? 'check-in' : 'check-out');
  expect(notify).toHaveBeenCalledWith(message);
});

it.each(['重新签发', '作废'] as const)('%s后等待凭证列表更新时不重取已失效的图，另一张仍然可用', async (action) => {
  const svg = showQr({ state: 'published' });
  await waitFor(() => expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(2));
  const list = vi.mocked(api.app.AppManagedActivityAttendanceQrControllerList);
  const [keep, prior] = (await list.mock.results[0].value).data as AppManagedAttendanceQrCredentialDto[];
  const next: AppManagedAttendanceQrCredentialDto = action === '作废'
    ? { ...prior, statusCode: 'revoked', revokedAt: current }
    : { ...prior, credentialId: 'next-out', credentialVersion: 2 };
  const issue = vi.spyOn(api.app, 'AppManagedActivityAttendanceQrControllerIssue').mockResolvedValue(success(next));
  const revoke = vi.spyOn(api.app, 'AppManagedActivityAttendanceQrControllerRevoke').mockResolvedValue(success(next));
  const latest = success([keep, next]);
  let finish!: (response: typeof latest) => void;
  list.mockReturnValueOnce(new Promise<typeof latest>((resolve) => { finish = resolve; }));
  svg.mockClear();
  fireEvent.click(screen.getAllByRole('button', { name: action })[1]);
  if (action === '作废') {
    const sheet = await screen.findByRole('dialog', { name: '作废二维码' });
    fireEvent.change(within(sheet).getByRole('textbox'), { target: { value: '更换' } });
    fireEvent.click(within(sheet).getByRole('button', { name: '作废二维码' }));
    const dialog = await screen.findByRole('dialog', { name: '确认作废二维码' });
    fireEvent.click(within(dialog).getByRole('button', { name: '确认作废' }));
  } else {
    const dialog = await screen.findByRole('dialog', { name: '重新签发二维码' });
    fireEvent.click(within(dialog).getByRole('button', { name: action }));
  }
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(issue).toHaveBeenCalledTimes(action === '重新签发' ? 1 : 0);
  expect(revoke).toHaveBeenCalledTimes(action === '作废' ? 1 : 0);
  expect(svg).not.toHaveBeenCalledWith(expect.stringContaining('/check_out/render'));
  await waitFor(() => expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(1));
  expect(screen.getAllByText('有效')).toHaveLength(1);
  await act(async () => { finish(latest); });
  if (action === '重新签发') {
    expect(await screen.findByText(/第 2 版/)).toBeVisible();
    await waitFor(() => expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(2));
    expect(svg).toHaveBeenCalledWith(expect.stringContaining('/next-out/render'));
  } else {
    expect(await screen.findByText('已作废')).toBeVisible();
    expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(1);
  }
  expect(svg).not.toHaveBeenCalledWith(expect.stringContaining('/check_out/render'));
});

it('现场取图断网提示重新加载，不能当成签发结果不明', async () => {
  const svg = showQr({ state: 'terminated', deadline: current });
  expect(await screen.findByRole('img', { name: '二维码' })).toBeVisible();
  svg.mockRejectedValueOnce(new ApiError({ code: -1, status: 0, method: 'POST', message: '断网' }));
  await act(async () => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
  expect(await screen.findByText('二维码读取失败')).toBeVisible();
  expect(screen.queryByText(/操作结果暂时无法确认/)).not.toBeInTheDocument();
  expect(screen.getByText('请检查网络后重新加载，无需重新签发。')).toBeVisible();
  expect(screen.queryByRole('img', { name: '二维码' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  expect(await screen.findByRole('img', { name: '二维码' })).toBeVisible();
  expect(svg).toHaveBeenCalledTimes(3);
});

it('重签后列表迟到，重新加载只更新状态，不再次签发', async () => {
  const svg = showQr({ state: 'published' });
  await waitFor(() => expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(2));
  const list = vi.mocked(api.app.AppManagedActivityAttendanceQrControllerList);
  const [prior, keep] = (await list.mock.results[0].value).data as AppManagedAttendanceQrCredentialDto[];
  const next = { ...prior, credentialId: 'next-in', credentialVersion: 2 };
  const issue = vi.spyOn(api.app, 'AppManagedActivityAttendanceQrControllerIssue').mockResolvedValue(success(next));
  svg.mockClear();
  fireEvent.click(screen.getAllByRole('button', { name: '重新签发' })[0]);
  const dialog = await screen.findByRole('dialog', { name: '重新签发二维码' });
  fireEvent.click(within(dialog).getByRole('button', { name: '重新签发' }));
  expect(await screen.findByText('二维码状态尚未更新')).toBeVisible();
  expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(1);
  expect(svg).not.toHaveBeenCalled();
  list.mockResolvedValue(success([next, keep]));
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  expect(await screen.findByText(/第 2 版/)).toBeVisible();
  await waitFor(() => expect(screen.getAllByRole('img', { name: '二维码' })).toHaveLength(2));
  expect(svg).toHaveBeenCalledTimes(1);
  expect(svg).toHaveBeenCalledWith(expect.stringContaining('/next-in/render'));
  expect(issue).toHaveBeenCalledTimes(1);
});

it('取图收到明确拒绝时保留服务端说明', async () => {
  const svg = showQr({ state: 'terminated', deadline: current });
  expect(await screen.findByRole('img', { name: '二维码' })).toBeVisible();
  svg.mockRejectedValueOnce(new ApiError({ code: 40300, status: 403, method: 'POST', message: '当前无法查看现场凭证' }));
  await act(async () => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
  expect(await screen.findByText('当前无法查看现场凭证')).toBeVisible();
  expect(screen.queryByRole('img', { name: '二维码' })).not.toBeInTheDocument();
});

it('真正的签发回执丢失仍提示先核实，不自动重发', async () => {
  const notify = vi.spyOn(toast, 'info').mockImplementation(() => undefined);
  const issue = vi.spyOn(api.app, 'AppManagedActivityAttendanceQrControllerIssue')
    .mockRejectedValueOnce(new ApiError({ code: -1, status: 0, method: 'POST', message: '断网' }));
  showQr({ state: 'published', existing: false });
  fireEvent.click(await screen.findByRole('button', { name: '签发签到码' }));
  await waitFor(() => expect(notify).toHaveBeenCalledWith('没有收到处理结果', expect.stringContaining('请刷新核对')));
  expect(issue).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('img', { name: '二维码' })).not.toBeInTheDocument();
});

it('同一活动的前场已结束时，旧码即使有效期更长也不再展示或提供工作人员扫码', async () => {
  const svg = showQr({ state: 'published', closes: '2026-12-12T01:09:59+08:00' });
  expect(await screen.findByText(/工作人员扫码已结束/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '扫队员二维码' })).toBeNull();
  expect(screen.queryByRole('img', { name: '二维码' })).toBeNull();
  expect(screen.queryByText(/第 1 版 · 有效.*02:35/)).toBeNull();
  expect(svg).not.toHaveBeenCalled();
});

it('后场开始前可以预先签发，旧码显示时间收窄至本场，工作人员还不能扫码', async () => {
  showQr({ state: 'published', opens: '2026-12-12T01:20:00+08:00', closes: current });
  expect(await screen.findAllByText(/第 1 版 · 有效 12月12日 01:20–01:38/)).toHaveLength(2);
  expect(screen.getByText(/本场次尚未开始/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '扫队员二维码' })).toBeNull();
  expect(screen.getAllByRole('button', { name: '重新签发' })).toHaveLength(2);
});

it.each([{ opens: '2026-12-12T01:10:00+08:00' }, { closes: '2026-12-12T01:10:00+08:00' }])(
  '本场次起止时刻工作人员仍可扫码 %o', async (boundary) => {
    showQr({ state: 'published', ...boundary });
    expect(await screen.findByRole('button', { name: '扫队员二维码' })).toBeEnabled();
  },
);
