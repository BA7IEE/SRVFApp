import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as onsiteApi from '@/features/manage-people/onsite-api';
import OnsitePage from '@/features/manage-people/OnsitePage';

const state = vi.hoisted(() => ({ empty: false, close: 'open' }));
vi.mock('@/features/manage-people/onsite-api', async (original) => ({
  ...await original<typeof onsiteApi>(),
  useOnsiteActivity: () => ({ data: { activity: { title: '测试活动' } } }),
  useOnsiteSessions: () => ({ isPending: false, isError: false, data: ['a', 'b'].map((id) => ({
    sessionId: id, code: id, name: `场次 ${id}`, startAt: '2026-12-06T01:00:00Z', endAt: '2026-12-06T02:00:00Z',
    checkInOpenAt:'2026-12-06T01:00:00Z', checkInCloseAt:'2026-12-06T01:20:00Z',
    checkOutOpenAt:'2026-12-06T01:30:00Z', checkOutCloseAt:'2026-12-06T02:00:00Z',
    terminationCheckOutDeadline:id==='b'?'2026-12-06T01:40:00Z':null,
    locationRequired: false,
  })) }),
  useDemoSnapshot: () => ({ available: false, loading: false, snapshot: { segments: {}, participants: [], packages: [] } }),
  useQrCredentials: () => ({ isPending: true }),
  useOfflineReviewItems: () => ({isPending:false,data:{pages:[{items:[],total:0}]}}),
  useOwnOfflinePackages: () => ({isPending:false,data:{pages:[{items:[],total:0}]}}),
  useIssueQr: () => ({}),
  useRevokeQr: () => ({}),
  useIntentKey: () => ({ next: vi.fn(), reset: vi.fn() }),
  useCheckIns: () => ({
    isPending: false, error: null,
    data: { pages: [{ total: state.empty ? 0 : 1, page: 1, pageSize: 50, items: state.empty ? [] : [{
      id: 'open-segment', member: { realName: '队员甲', label: '编号 001' },
      checkInAt: '2026-12-06T01:00:00Z',
      checkOutAt: state.close === 'open' ? null : '2026-12-06T01:05:00Z',
      ...(state.close === 'early' ? { earlyDeparture: true } : {}),
      checkInDistance: null, checkOutDistance: null, geoVerified: false, outOfRange: false,
    }] }] },
    hasNextPage: false, isFetchingNextPage: false, refetch: vi.fn(), fetchNextPage: vi.fn(),
  }),
}));

function mount() {
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={['/manage/activities/a/onsite']}><Routes>
    <Route path="/manage/activities/:activityId/onsite" element={<OnsitePage />} />
  </Routes></MemoryRouter></QueryClientProvider>);
  fireEvent.click(screen.getByRole('button', { name: '打卡记录' }));
}
afterEach(() => { cleanup(); state.empty = false; state.close = 'open'; });

describe('现场签到记录范围', () => {
  it('从收尾页进入时直接定位到离线复核', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/manage/activities/a/onsite?tab=review']}>
          <Routes>
            <Route path="/manage/activities/:activityId/onsite" element={<OnsitePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const review = document.getElementById('offline-review');
    expect(review).toBeVisible();
    expect(review).toHaveFocus();
    expect(review).toHaveTextContent('离线复核');
  });
  it('按场次查看签到和签退安排，提前终止以实际签退码为准', () => {
    mount();
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'a' } });
    expect(screen.getByText('签到时间：12月6日 09:00–09:20')).toBeVisible();
    expect(screen.getByText('签退时间：12月6日 09:30–10:00')).toBeVisible();
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'b' } });
    expect(screen.getByText('本场提前结束。请在「签到码」里查看签退码是否仍有效。')).toBeVisible();
    expect(screen.queryByText(/签退截止|09:40/)).toBeNull();
    expect(screen.queryByText(/09:30–10:00/)).toBeNull();
  });

  it('明确显示活动级范围，开放段显示未签退，切换场次不会冒充筛选', () => {
    mount();
    expect(screen.getByText('这里显示本活动所有场次的签到记录，包括未签退的记录，暂不能按场次筛选。')).toBeInTheDocument();
    expect(screen.getByText('包括已签到、未签退的记录')).toBeInTheDocument();
    expect(screen.getByText('未签退')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'b' } });
    expect(screen.getByText('队员甲')).toBeInTheDocument();
    expect(screen.getByText('这里显示本活动所有场次的签到记录，包括未签退的记录，暂不能按场次筛选。')).toBeInTheDocument();
  });

  it('提前离场仅按后端标记显示，明确本段工时和贡献均为零', () => {
    state.close = 'early';
    mount();
    expect(screen.getByText('提前离场', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('0 工时，0 贡献')).toBeInTheDocument();
    expect(screen.queryByText('签退', { exact: true })).not.toBeInTheDocument();
  });

  it('旧响应没有提前离场标记时保留签退显示，不按时长猜测', () => {
    state.close = 'ordinary';
    mount();
    expect(screen.getByText('签退', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('提前离场', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText('0 工时，0 贡献')).not.toBeInTheDocument();
  });

  it('空列表说明签到后即可显示，不要求先签退', () => {
    state.empty = true;
    mount();
    expect(screen.getByText('队员签到后，记录会出现在这里。')).toBeInTheDocument();
    expect(screen.queryByText(/签到并签退后/)).not.toBeInTheDocument();
  });
});
