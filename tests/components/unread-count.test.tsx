import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { qk } from '@/api/query';
import { AppLayout } from '@/app/AppLayout';
import HomePage from '@/features/home/HomePage';
import MePage from '@/features/me/MePage';
import NotificationsPage from '@/features/me/NotificationsPage';

const readUnreadCount = vi.hoisted(() => vi.fn());
vi.mock('@/api/client', () => ({
  api: { app: {
    NotificationAppControllerUnreadCount: readUnreadCount,
    AppMyParticipationSummaryControllerParticipationSummary: async () => ({ data: {} }),
  } },
}));
const reloadIdentity = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/auth/session', () => ({
  useSession: (selector: (s: { reloadIdentity: typeof reloadIdentity }) => unknown) =>
    selector({ reloadIdentity }),

  useCapabilities: () => ({ managed: { canViewManagedActivities: false } }),
  useMe: () => null,
  useSessionStatus: () => 'authenticated',
}));
vi.mock('@/features/activities/api', () => ({
  useMyActivities: () => ({}),
  useAvailableActivities: () => ({}),
}));
vi.mock('@/features/me/api', () => ({ useMyAvatar: () => ({}) }));
vi.mock('@/features/me/feed-api', () => ({
  useNotifications: () => ({ data: { pages: [{ items: [] }] } }),
  useSubscriptionStatus: () => ({}),
  useAckSubscriptions: () => ({}),
  canRequestWechatSubscribe: () => false,
  requestWechatSubscribe: vi.fn(),
  wechatTemplates: () => [],
}));

afterEach(() => {
  cleanup();
  readUnreadCount.mockReset();
  reloadIdentity.mockClear();
  vi.unstubAllGlobals();
});

const routes = [
  { path: '/me', Page: MePage },
  { path: '/notifications', Page: NotificationsPage },
  { path: '/', Page: HomePage },
];

function renderRoute(path: string, Page: typeof MePage) {
  vi.stubGlobal('scrollTo', vi.fn());
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<AppLayout />}>
            <Route path={path} element={<Page />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

it.each(routes)('$path does not announce all read while the count is pending', async ({ path, Page }) => {
  readUnreadCount.mockImplementation(() => new Promise(() => {}));
  renderRoute(path, Page);
  await waitFor(() => expect(readUnreadCount).toHaveBeenCalledTimes(1));
  expect(screen.queryByText('全部已读')).not.toBeInTheDocument();
});

it.each(routes)('$path distinguishes read failures from confirmed counts', async ({ path, Page }) => {
  readUnreadCount.mockRejectedValueOnce(new Error('synthetic network failure'));
  const client = renderRoute(path, Page);
  await waitFor(() => expect(client.getQueryState(qk.unreadCount)?.status).toBe('error'));
  expect(screen.queryByText('全部已读')).not.toBeInTheDocument();

  const refresh = () => act(() => client.refetchQueries({ queryKey: qk.unreadCount }));
  readUnreadCount.mockResolvedValueOnce({ data: { unreadCount: 0 } });
  await refresh();
  if (path === '/') expect(await screen.findByRole('button', { name: '通知' })).toBeInTheDocument();
  else expect(await screen.findByText('全部已读')).toBeInTheDocument();
  expect(screen.queryByLabelText('0 条未读通知')).not.toBeInTheDocument();

  readUnreadCount.mockResolvedValueOnce({ data: { unreadCount: 3 } });
  await refresh();
  if (path === '/') expect(await screen.findByRole('button', { name: '通知，3 条未读' })).toBeInTheDocument();
  else expect(await screen.findByText('3 条未读')).toBeInTheDocument();
  if (path !== '/notifications') expect(await screen.findByLabelText('3 条未读通知')).toBeInTheDocument();

  readUnreadCount.mockRejectedValueOnce(new Error('synthetic refresh failure'));
  await refresh();
  if (path === '/') expect(await screen.findByRole('button', { name: '通知' })).toBeInTheDocument();
  await waitFor(() => {
    expect(screen.queryByText('全部已读')).not.toBeInTheDocument();
    expect(screen.queryByText('3 条未读')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('3 条未读通知')).not.toBeInTheDocument();
  });
});

it('我的页面用活动提醒和通知说明通知入口', async () => {
  readUnreadCount.mockResolvedValue({ data: { unreadCount: 0 } });
  renderRoute('/me', MePage);
  expect(screen.getByRole('link', { name: /活动提醒和通知/ })).toHaveAttribute('href', '/notifications');
  expect(await screen.findByText('全部已读')).toBeVisible();
});

it.each(['/me', '/activities/example'])('普通队员在 %s 切回应用时只发起一次权限刷新', async (path) => {
  readUnreadCount.mockResolvedValue({ data: { unreadCount: 0 } });
  renderRoute(path, MePage);
  expect(screen.queryByRole('link', { name: '管理' })).toBeNull();
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(reloadIdentity).toHaveBeenCalledTimes(1);
});

it('首次被加为协办的队员不需要先看到管理栏就能刷新权限', async () => {
  readUnreadCount.mockResolvedValue({ data: { unreadCount: 0 } });
  renderRoute('/me', MePage);
  expect(screen.queryByRole('link', { name: '管理' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /刚被添加为协办/ }));
  expect(await screen.findByText('已更新，暂时没有需要你管理的活动。')).toBeVisible();
  expect(reloadIdentity).toHaveBeenCalledTimes(1);
});
