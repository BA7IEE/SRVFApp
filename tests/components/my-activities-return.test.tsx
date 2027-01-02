import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import { resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/demo';
import ActivityDetailPage from '@/features/activities/ActivityDetailPage';
import MyActivitiesPage from '@/features/activities/MyActivitiesPage';
import { activityListReturnPath, myActivitiesReturnPath } from '@/features/activities/navigation';

let client: QueryClient | undefined;
afterEach(() => {
  cleanup();
  client?.clear();
  vi.restoreAllMocks();
});

async function show(path: string) {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('linhai', DEMO_PASSWORD);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/my/activities" element={<MyActivitiesPage />} />
          <Route path="/activities/:activityId" element={<ActivityDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function activityLinks() {
  return await waitFor(() => {
    const links = screen
      .getAllByRole('link')
      .filter((link) => /^\/activities\/[^/]+$/.test(link.getAttribute('href') ?? ''));
    expect(links.length).toBeGreaterThan(0);
    return links;
  });
}

it('返回目标只接受我的活动和已知的报名状态筛选', () => {
  expect(myActivitiesReturnPath('pass')).toBe('/my/activities?status=pass');
  expect(myActivitiesReturnPath('unknown')).toBe('/my/activities');
  expect(activityListReturnPath({ activityListReturnTo: '/my/activities' })).toBe('/my/activities');
  expect(activityListReturnPath({ activityListReturnTo: '/my/activities?status=waitlisted' })).toBe(
    '/my/activities?status=waitlisted',
  );
  for (const value of [
    '/my/activities?status=unknown',
    '/my/activities?status=pass&tab=mine',
    '/my/activities/',
    '/my/activities#top',
    '/my/activities?status=pass#top',
    '/my/registrations',
    '//elsewhere',
    '/activities/../my/activities',
  ]) {
    expect(activityListReturnPath({ activityListReturnTo: value }), value).toBe('/activities');
  }
  expect(activityListReturnPath(undefined)).toBe('/activities');
  expect(activityListReturnPath({ activityListReturnTo: '/activities?q=例会' })).toBe('/activities?q=例会');
});

it('按状态筛选进入详情，返回后仍是我的活动的同一筛选', async () => {
  await show('/my/activities?status=pass');
  const filter = within(await screen.findByRole('group', { name: '按报名状态筛选' }));
  expect(filter.getByRole('button', { name: '已通过' })).toHaveAttribute('aria-pressed', 'true');
  const [first] = await activityLinks();
  const title = first.textContent ?? '';
  expect(title.length).toBeGreaterThan(0);
  fireEvent.click(first);

  await screen.findByRole('heading', { name: '活动详情' });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));

  expect(await screen.findByRole('heading', { name: '我的活动' })).toBeVisible();
  const back = within(screen.getByRole('group', { name: '按报名状态筛选' }));
  expect(back.getByRole('button', { name: '已通过' })).toHaveAttribute('aria-pressed', 'true');
  expect((await activityLinks()).length).toBeGreaterThan(0);
});

it('不筛选时进入详情，返回后仍回到我的活动', async () => {
  await show('/my/activities');
  const [first] = await activityLinks();
  fireEvent.click(first);
  await screen.findByRole('heading', { name: '活动详情' });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(await screen.findByRole('heading', { name: '我的活动' })).toBeVisible();
  const filter = within(screen.getByRole('group', { name: '按报名状态筛选' }));
  expect(filter.getByRole('button', { name: '全部' })).toHaveAttribute('aria-pressed', 'true');
});
