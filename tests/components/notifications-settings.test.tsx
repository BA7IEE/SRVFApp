import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import NotificationsPage from '@/features/me/NotificationsPage';

const state = vi.hoisted(() => ({
  items: [] as unknown[],
  ack: vi.fn(),
  request: vi.fn(async () => ['tmpl-1']),
  fetchNextPage: vi.fn(),
}));

vi.mock('@/app/AppLayout', () => ({ useUnreadCount: () => 2 }));
vi.mock('@/features/me/feed-api', () => ({
  useNotifications: () => ({
    data: { pages: [{ items: state.items }] },
    isPending: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    isFetchNextPageError: false,
    fetchNextPage: state.fetchNextPage,
  }),
  useSubscriptionStatus: () => ({
    isPending: false,
    isError: false,
    data: { quotas: [{ templateId: 'tmpl-1', availableCount: 0 }] },
  }),
  useAckSubscriptions: () => ({ isPending: false, mutate: state.ack }),
  canRequestWechatSubscribe: () => true,
  requestWechatSubscribe: state.request,
  wechatTemplates: () => [{ templateId: 'tmpl-1', label: '活动提醒' }],
}));

afterEach(() => {
  cleanup();
  state.items = [];
  vi.clearAllMocks();
});

it('通知列表首屏先展示通知，微信订阅提醒从顶部抽屉补充授权', async () => {
  state.items = [
    {
      id: 'notice-1',
      title: '台风预警',
      notificationTypeCode: 'emergency',
      pinned: true,
      read: false,
      publishedAt: '2026-12-05T05:00:00Z',
      createdAt: '2026-12-05T05:00:00Z',
    },
  ];
  render(
    <MemoryRouter>
      <NotificationsPage />
    </MemoryRouter>,
  );

  expect(screen.getByText('台风预警')).toBeVisible();
  expect(screen.getByRole('link', { name: /未读：台风预警/ })).toHaveAttribute(
    'href',
    '/notifications/notice-1',
  );
  expect(screen.getByText('置顶')).toBeVisible();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.queryByText('活动提醒')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '提醒设置' }));
  const dialog = screen.getByRole('dialog', { name: '提醒设置' });
  expect(within(dialog).getByText('活动提醒')).toBeVisible();
  expect(within(dialog).getByText('次数已用完')).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: '补充授权' }));

  expect(state.request).toHaveBeenCalledWith(['tmpl-1']);
  await waitFor(() => expect(state.ack).toHaveBeenCalledWith(['tmpl-1']));
  expect(screen.getByText('台风预警')).toBeVisible();
});

it('只看未读与全部共用顶部状态分段', () => {
  render(
    <MemoryRouter>
      <NotificationsPage />
    </MemoryRouter>,
  );
  expect(screen.getByRole('radio', { name: '全部' })).toHaveAttribute('aria-checked', 'true');
  fireEvent.click(screen.getByRole('radio', { name: '只看未读' }));
  expect(screen.getByRole('radio', { name: '只看未读' })).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByText('没有未读通知')).toBeVisible();
});
