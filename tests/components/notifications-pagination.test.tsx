import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import NotificationsPage from '@/features/me/NotificationsPage';

const state = vi.hoisted(() => ({ fetchNextPage: vi.fn(), error: false, hasNextPage: true, items: [] as unknown[] }));
vi.mock('@/app/AppLayout', () => ({ useUnreadCount: () => 0 }));
vi.mock('@/features/me/feed-api', () => ({
  useNotifications: () => ({
    data: { pages: [{ items: state.items }] },
    isPending: false,
    isError: state.error,
    hasNextPage: state.hasNextPage,
    isFetchingNextPage: false,
    isFetchNextPageError: state.error,
    fetchNextPage: state.fetchNextPage,
  }),
  useSubscriptionStatus: () => ({}),
  useAckSubscriptions: () => ({}),
  canRequestWechatSubscribe: () => false,
  requestWechatSubscribe: vi.fn(),
  wechatTemplates: () => [],
}));

afterEach(() => {
  cleanup();
  state.fetchNextPage.mockReset();
  state.error = false;
  state.hasNextPage = true;
  state.items = [];
});

it('未读筛选未加载完时不宣告为空，失败后停止自动请求并可手动重试', () => {
  const page = render(<MemoryRouter><NotificationsPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('radio', { name: '只看未读' }));
  expect(state.fetchNextPage).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('status')).toHaveTextContent('正在加载通知');
  expect(screen.queryByText('没有未读通知')).not.toBeInTheDocument();
  state.error = true;
  page.rerender(<MemoryRouter><NotificationsPage /></MemoryRouter>);
  expect(screen.getByRole('alert')).toHaveTextContent('当前结果可能不完整');
  expect(state.fetchNextPage).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '重试加载' }));
  expect(state.fetchNextPage).toHaveBeenCalledTimes(2);
});

it('所有页加载完成且无未读时才显示空态', () => {
  state.hasNextPage = false;
  render(<MemoryRouter><NotificationsPage /></MemoryRouter>);
  fireEvent.click(screen.getByRole('radio', { name: '只看未读' }));
  expect(screen.getByText('没有未读通知')).toBeInTheDocument();
  expect(state.fetchNextPage).not.toHaveBeenCalled();
});
