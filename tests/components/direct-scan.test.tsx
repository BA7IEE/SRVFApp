import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import DirectScanPage from '@/features/activities/DirectScanPage';
import { clearDirectScan, consumeDirectScan, peekDirectScan } from '@/features/activities/direct-scan';

const state = vi.hoisted(() => ({ resolve: vi.fn(), userId: 'member-a', version: 1, queryClient: { removeQueries: vi.fn() } }));
vi.mock('@/api/client', () => ({ api: { app: { AppAttendanceQrReferenceControllerResolve: state.resolve } } }));
vi.mock('@/api/auth-bridge', () => ({ authBridge: { getIdentityVersion: () => state.version } }));
vi.mock('@/auth/session', () => ({ useSession: { getState: () => ({ me: { userId: state.userId } }) } }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => state.queryClient }));
vi.mock('@/features/activities/api', () => ({ activityKeys: { punchState: (activity: string, session: string) => ['punch', activity, session] } }));

const reference = '#v2.cmx1234567890123456789012.abcdef.' + 'A'.repeat(22);
function Target() { const location = useLocation(); return <div>到达 {location.pathname}</div>; }
function page(hash = reference) {
  return <MemoryRouter initialEntries={[`/attendance/scan${hash}`]}><Routes><Route path="/attendance/scan" element={<DirectScanPage />} /><Route path="/activities/:activityId/scan" element={<Target />} /></Routes></MemoryRouter>;
}
beforeEach(() => { clearDirectScan(); state.resolve.mockReset(); state.userId = 'member-a'; state.version = 1; });
afterEach(() => cleanup());

describe('微信扫码落地', () => {
  it('只读解析后进入指定场次，凭证不写进路由', async () => {
    state.resolve.mockResolvedValue({ data: { activityId: 'activity-1', sessionId: 'session-2', actionCode: 'check_in' } });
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
    expect(await screen.findByRole('alert')).toHaveTextContent('二维码无效');
    expect(state.resolve).not.toHaveBeenCalled();
  });
  it('解析期间切换身份不得转入考勤页', async () => {
    let finish!: (value: unknown) => void;
    state.resolve.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    render(page());
    await waitFor(() => expect(state.resolve).toHaveBeenCalled());
    state.version += 1;
    finish({ data: { activityId: 'activity-1', sessionId: 'session-2', actionCode: 'check_in' } });
    await waitFor(() => expect(peekDirectScan('activity-1')).toBeUndefined());
    expect(screen.queryByText('到达 /activities/activity-1/scan')).not.toBeInTheDocument();
  });
  it('失效或无权限不产生扫码意图', async () => {
    state.resolve.mockRejectedValue(new Error('denied'));
    render(page());
    expect(await screen.findByRole('alert')).toHaveTextContent('已过期或当前账号无法使用');
    expect(peekDirectScan('activity-1')).toBeUndefined();
  });
});
