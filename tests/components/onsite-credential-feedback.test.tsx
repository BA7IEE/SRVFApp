import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import type * as OnsiteApi from '@/features/manage-people/onsite-api';
import OnsitePage from '@/features/manage-people/OnsitePage';

const scan = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock('@/features/manage-people/onsite-api', async (original) => ({
  ...await original<typeof OnsiteApi>(),
  useOnsiteActivity: () => ({ data: { activity: { title: '合成活动', statusCode: 'published' } } }),
  useOnsiteSessions: () => ({ data: [{
    sessionId: 's1', code: 'am', name: '上午场', locationRequired: false,
    startAt: '2026-12-13T04:00:00Z', endAt: '2026-12-13T08:00:00Z',
  }] }),
  useDemoSnapshot: () => ({ available: false, loading: false, snapshot: {} }),
  useDemoMemberCredential: () => ({}),
  useQrCredentials: () => ({ data: [] }),
  useQrSvg: () => ({}),
  useIssueQr: () => ({}),
  useRevokeQr: () => ({}),
  useStaffScan: () => scan,
}));

function view() {
  return <QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/manage/activities/a/onsite']}><Routes>
    <Route path="/manage/activities/:activityId/onsite" element={<OnsitePage />} />
  </Routes></MemoryRouter></QueryClientProvider>;
}

afterEach(() => { cleanup(); scan.error = null; });

it('成员码无效时给工作人员刷新路径，下一次正常操作不保留旧提示', () => {
  scan.error = new ApiError({ status: 404, code: 22084, message: '二维码凭证不存在或无效' });
  const { rerender } = render(view());
  expect(screen.getByRole('alert')).toHaveTextContent('请队员在「我的 → 我的签到二维码」点「立即刷新」，再扫新码');
  expect(screen.getByRole('button', { name: '扫队员二维码' })).toBeEnabled();
  scan.error = null;
  rerender(view());
  expect(screen.queryByText(/再扫新码/)).not.toBeInTheDocument();
});

it.each([[0, 0], [403, 40300], [404, 40400], [409, 22088], [503, 50000]])(
  '其他错误 %s/%s 不提示换码，避免结果未知时重复打卡', (status, code) => {
    scan.error = new ApiError({ status, code, message: '其他错误' });
    render(view());
    expect(screen.getByRole('heading', { name: '工作人员扫码' })).toBeInTheDocument();
    expect(screen.queryByText(/再扫新码/)).not.toBeInTheDocument();
  },
);
