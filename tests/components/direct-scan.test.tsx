import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { ApiError } from '@/api/errors';
import DirectScanPage from '@/features/activities/DirectScanPage';
import { clearDirectScan, consumeDirectScan, peekDirectScan } from '@/features/activities/direct-scan';
import { clearWecomScanReturn, rememberWecomScanReturn, resumeWecomScan } from '@/features/auth/wecom-flow';

const state = vi.hoisted(() => ({
  resolve: vi.fn(),
  userId: 'member-a',
  version: 1,
  queryClient: { removeQueries: vi.fn() },
}));
vi.mock('@/api/client', () => ({
  api: { app: { AppAttendanceQrReferenceControllerResolve: state.resolve } },
}));
vi.mock('@/api/auth-bridge', () => ({ authBridge: { getIdentityVersion: () => state.version } }));
vi.mock('@/auth/session', () => ({ useSession: { getState: () => ({ me: { userId: state.userId } }) } }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => state.queryClient }));
vi.mock('@/features/activities/api', () => ({
  activityKeys: { punchState: (activity: string, session: string) => ['punch', activity, session] },
}));

const reference = '#v2.cmx1234567890123456789012.abcdef.' + 'A'.repeat(22);
function Target() {
  const location = useLocation();
  return <div>到达 {location.pathname}</div>;
}
function page(hash = reference) {
  return (
    <MemoryRouter initialEntries={[`/attendance/scan${hash}`]}>
      <Routes>
        <Route path="/attendance/scan" element={<DirectScanPage />} />
        <Route path="/activities/:activityId/scan" element={<Target />} />
      </Routes>
    </MemoryRouter>
  );
}
beforeEach(() => {
  clearDirectScan();
  clearWecomScanReturn();
  state.resolve.mockReset();
  state.userId = 'member-a';
  state.version = 1;
});
afterEach(() => cleanup());

describe('微信扫码落地', () => {
  it('登录回到无片段路由时只解析一次，刷新不重放', async () => {
    const expiry = Math.floor((Date.now() + 60_000) / 1000).toString(36);
    const fragment = '#v2.cmx1234567890123456789012.' + expiry + '.' + 'A'.repeat(22);
    rememberWecomScanReturn('/attendance/scan' + fragment);
    resumeWecomScan('/attendance/scan');
    state.resolve.mockResolvedValue({
      data: { activityId: 'activity-1', sessionId: 'session-2', actionCode: 'check_in' },
    });
    const view = render(<StrictMode>{page('')}</StrictMode>);
    expect(await screen.findByText('到达 /activities/activity-1/scan')).toBeInTheDocument();
    expect(state.resolve).toHaveBeenCalledOnce();
    expect(state.resolve.mock.calls[0][0].qrToken).toContain(fragment);
    view.unmount();
    render(page(''));
    expect(await screen.findByRole('alert')).toHaveTextContent('未收到二维码');
    expect(state.resolve).toHaveBeenCalledOnce();
  });
  it('只读解析后进入指定场次，凭证不写进路由', async () => {
    state.resolve.mockResolvedValue({
      data: { activityId: 'activity-1', sessionId: 'session-2', actionCode: 'check_in' },
    });
    render(page());
    expect(await screen.findByText('到达 /activities/activity-1/scan')).toBeInTheDocument();
    const arg = state.resolve.mock.calls[0][0] as { qrToken: string };
    expect(arg.qrToken).toContain(`/attendance/scan${reference}`);
    const pending = peekDirectScan('activity-1');
    expect(pending).toMatchObject({ sessionId: 'session-2', actionCode: 'check_in', userId: 'member-a' });
    expect(pending && consumeDirectScan(pending)).toBe(true);
    expect(peekDirectScan('activity-1')).toBeUndefined();
  });
  it('格式不合法时不调用解析', async () => {
    render(page('#invalid'));
    expect(await screen.findByRole('alert')).toHaveTextContent('二维码格式无效');
    expect(state.resolve).not.toHaveBeenCalled();
  });
  it('缺码时提示重新扫码', async () => {
    render(page(''));
    expect(await screen.findByRole('alert')).toHaveTextContent('未收到二维码');
    expect(state.resolve).not.toHaveBeenCalled();
  });
  it('缺少会话时先提示重新登录', async () => {
    state.userId = '';
    render(page());
    expect(await screen.findByRole('alert')).toHaveTextContent('请重新登录');
    expect(state.resolve).not.toHaveBeenCalled();
  });
  it('解析期间切换身份不得转入考勤页', async () => {
    let finish!: (value: unknown) => void;
    state.resolve.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(page());
    await waitFor(() => expect(state.resolve).toHaveBeenCalled());
    state.version += 1;
    finish({ data: { activityId: 'activity-1', sessionId: 'session-2', actionCode: 'check_in' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('登录状态已变化');
    expect(peekDirectScan('activity-1')).toBeUndefined();
    expect(screen.queryByText('到达 /activities/activity-1/scan')).not.toBeInTheDocument();
  });
  it.each([
    [0, -1, '请检查网络'],
    [401, 40100, '请重新登录'],
    [429, 42900, '请稍等片刻'],
    [503, 50300, '暂时无法确认场次'],
    [404, 22084, '请核对报名账号，并扫描现场负责人展示的最新二维码'],
    [404, 40400, '暂时无法确认场次'],
  ])('解析失败 HTTP %i / %i 时只显示固定提示，不产生扫码意图', async (status, code, message) => {
    state.resolve.mockRejectedValue(new ApiError({ status, code, message: '不应显示的拒绝详情' }));
    render(page());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(message);
    expect(alert).not.toHaveTextContent('不应显示的拒绝详情');
    expect(state.queryClient.removeQueries).not.toHaveBeenCalled();
    expect(peekDirectScan('activity-1')).toBeUndefined();
    expect(screen.queryByText('到达 /activities/activity-1/scan')).not.toBeInTheDocument();
  });
  it('空解析回执不产生扫码意图', async () => {
    state.resolve.mockResolvedValue({ data: null });
    render(page());
    expect(await screen.findByRole('alert')).toHaveTextContent('暂时无法确认场次');
    expect(peekDirectScan('activity-1')).toBeUndefined();
  });
});
