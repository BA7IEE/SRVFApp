import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as onsiteApi from '@/features/manage-people/onsite-api';
import { api } from '@/api/client';
import OnsitePage from '@/features/manage-people/OnsitePage';

vi.mock('@/features/manage-people/onsite-api', async (original) => ({
  ...await original<typeof onsiteApi>(),
  useOnsiteActivity: () => ({ data: { activity: { title: '测试活动' } } }),
  useOnsiteSessions: () => ({ isPending: false, isError: false, data: [{
    sessionId: 's1', code: 's1', name: '上午场', startAt: '2026-12-06T01:00:00Z',
    endAt: '2026-12-06T02:00:00Z', locationRequired: false,
  }] }),
  useDemoSnapshot: () => ({ available: false, loading: false, snapshot: { segments: {} } }),
  useQrCredentials: () => ({ isPending: true }),
  useIssueQr: () => ({}), useRevokeQr: () => ({}),
  useIntentKey: () => ({ next: vi.fn(), reset: vi.fn() }),
}));

const row = (name: string) => ({
  id: name, member: { realName: name, label: '001' }, checkInAt: '2026-12-06T01:00:00Z',
  checkOutAt: null, checkInDistance: null, checkOutDistance: null, geoVerified: false, outOfRange: false,
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('现场打卡记录分页错误', () => {
  it('下一页失败不遮住已加载记录，重新加载只请求失败的页', async () => {
    let fail = true;
    const fetch = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListCheckIns').mockImplementation(async (_activity, query) => {
      if (query?.page === 1) return { code: 0, message: 'ok', data: { total: 51, page: 1, pageSize: 50, items: [row('队员甲')] } } as never;
      if (fail) throw new Error('网络中断');
      return { code: 0, message: 'ok', data: { total: 51, page: 2, pageSize: 50, items: [row('队员乙')] } } as never;
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/manage/activities/a/onsite']}><Routes>
      <Route path="/manage/activities/:activityId/onsite" element={<OnsitePage />} />
    </Routes></MemoryRouter></QueryClientProvider>);
    fireEvent.click(screen.getByRole('button', { name: '打卡记录' }));
    expect(await screen.findByText('队员甲')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(await screen.findByText('更多打卡记录加载失败')).toBeInTheDocument();
    expect(screen.getByText('队员甲')).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByText('队员乙')).toBeInTheDocument();
    expect(fetch.mock.calls.map((call) => call[1]?.page)).toEqual([1, 2, 2]);
  });
});
