import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { useSession } from '@/auth/session';
import { resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/demo';
import { useSettings } from '@/api/settings';
import HomePage from '@/features/home/HomePage';
import ActivitiesPage from '@/features/activities/ActivitiesPage';
import ActivityDetailPage from '@/features/activities/ActivityDetailPage';
import RegisterPage from '@/features/activities/RegisterPage';
import MyRegistrationsPage from '@/features/activities/MyRegistrationsPage';
import { registrationFilterQuery } from '@/features/activities/navigation';
import MyRegistrationDetailPage from '@/features/activities/MyRegistrationDetailPage';
import { ActivityCard } from '@/features/activities/components/ActivityCard';
import LedgerPage from '@/features/ledger/LedgerPage';
import MePage from '@/features/me/MePage';

let client: QueryClient | undefined;
afterEach(() => {
  cleanup();
  client?.clear();
  vi.restoreAllMocks();
});

async function show(path: string, user = 'zhoumo') {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword(user, DEMO_PASSWORD);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/activities" element={<ActivitiesPage />} />
          <Route path="/activities/:activityId" element={<ActivityDetailPage />} />
          <Route path="/activities/:activityId/register" element={<RegisterPage />} />
          <Route path="/my/registrations" element={<MyRegistrationsPage />} />
          <Route path="/my/registrations/:registrationId" element={<MyRegistrationDetailPage />} />
          <Route path="/ledger" element={<LedgerPage />} />
          <Route path="/me" element={<MePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('有值勤安排时先看场次，再看汇总。扫码和查看详情分开', async () => {
  await show('/', 'linhai');
  const scan = await screen.findByRole('link', { name: '扫码考勤' });
  const summary = await screen.findByText('累计服务时长');
  expect(scan.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(scan).toHaveAttribute('href', '/activities/act-01/scan');
  expect(screen.getByRole('link', { name: '活动详情' })).toHaveAttribute('href', '/activities/act-01');
});

it('活动卡片只报一次日期，保留星期和跨日结束时间', () => {
  render(
    <MemoryRouter>
      <ActivityCard
        id="cross"
        title="跨日巡查"
        activityTypeCode="other"
        location="集合地点很长"
        startAt="2026-12-29T23:00:00+08:00"
        endAt="2026-12-30T03:00:00+08:00"
      />
    </MemoryRouter>,
  );
  const card = screen.getByRole('link', { name: /跨日巡查/ });
  expect(card).toHaveTextContent('12月29日 23:00');
  expect(card).toHaveTextContent('12月30日 03:00');
  expect(card).toHaveTextContent('星期二');
  expect(within(card).queryByText('29')).toBeNull();
});

it('报名表未提交就返回，保留原来的活动关键词', async () => {
  await show('/activities?q=例会');
  fireEvent.click(await screen.findByRole('link', { name: /月度例会/ }));
  fireEvent.click(await screen.findByRole('link', { name: '报名' }));
  await screen.findByRole('button', { name: '提交报名' });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await screen.findByRole('heading', { name: '活动详情' });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(await screen.findByRole('searchbox')).toHaveValue('例会');
  expect(client?.getMutationCache().getAll()).toHaveLength(0);
});

it('找不到活动时能清除当前条件，重新看到可报名的活动', async () => {
  await show('/activities?q=没有这个活动');
  const reset = await screen.findByRole('button', { name: '清除查询条件' });
  fireEvent.click(reset);
  expect(await screen.findByRole('link', { name: /月度例会/ })).toBeVisible();
  expect(screen.getByRole('searchbox')).toHaveValue('');
});

it('无资格的志愿者不展示报名按钮和扫码操作', async () => {
  await show('/activities/act-02');
  expect((await screen.findAllByText('不符合报名资格')).length).toBeGreaterThan(0);
  expect(screen.queryByRole('link', { name: '报名' })).toBeNull();
  expect(screen.queryByRole('link', { name: '扫码考勤' })).toBeNull();
});

it('从我的能直接找到签到码，队员编号保持完整', async () => {
  await show('/me', 'linhai');
  const code = await screen.findByRole('link', { name: /我的签到二维码/ });
  expect(code).toHaveAttribute('href', '/my/credential');
  const proof = screen.getByRole('link', { name: /时长明细/ });
  expect(code.compareDocumentPosition(proof) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText('队员编号').nextElementSibling).not.toHaveClass('truncate');
});

it('时长页分别展示已入账和审核中，筛选与查看分类均可用', async () => {
  await show('/ledger', 'linhai');
  const summary = within(await screen.findByRole('region', { name: '服务时长与贡献分' }));
  expect(summary.getByText('已入账服务时长')).toBeVisible();
  expect(summary.getByText('审核中时长')).toBeVisible();
  expect(summary.getByText('审核中贡献分')).toBeVisible();
  expect(screen.getByRole('link', { name: /其他范围/ })).toHaveAttribute('href', '/ledger/proof');
  fireEvent.click(screen.getByRole('button', { name: '筛选' }));
  expect(await screen.findByRole('dialog', { name: '筛选明细记录' })).toBeVisible();
});

it('报名状态可直接切换，点开后返回仍保留已通过筛选', async () => {
  await show('/my/registrations', 'linhai');
  const group = within(await screen.findByRole('group', { name: '按报名状态筛选' }));
  expect(group.getAllByRole('button')).toHaveLength(6);
  fireEvent.click(group.getByRole('button', { name: '已通过' }));
  const links = await screen.findAllByRole('link', { name: /报名已通过/ });
  expect(links[0].getAttribute('href')).toMatch(/\?fromStatus=pass$/);
  const href = links[0].getAttribute('href');
  const title = within(links[0]).getByRole('heading').textContent ?? '';
  fireEvent.click(links[0]);
  await screen.findByRole('heading', { name: '报名详情' });
  await waitFor(() => expect(screen.getByRole('heading', { name: title })).toHaveFocus());
  fireEvent.click(await screen.findByRole('button', { name: '返回' }));
  expect(await screen.findByRole('button', { name: '已通过' })).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(document.activeElement).toHaveAttribute('href', href));
});

it('第二页失败保留前页，重试后定位新行，失权时隐藏已读报名', async () => {
  const page = (n: number) => ({
    code: 0, message: 'ok',
    data: { page: n, pageSize: 1, total: 3, items: [{
      id: 'reg-' + n, activityTitle: n === 1 ? '演练东门组' : '演练西门组', statusCode: 'pass',
      activityStartAt: '2027-01-03T01:00:00Z', activityEndAt: '2027-01-03T09:00:00Z', registeredAt: '2026-12-29T07:05:00Z',
    }] },
  } as unknown as Awaited<ReturnType<typeof api.app.AppMyRegistrationsControllerListMy>>);
  const read = vi.spyOn(api.app, 'AppMyRegistrationsControllerListMy')
    .mockResolvedValueOnce(page(1))
    .mockRejectedValueOnce(new ApiError({ status: 503, code: 50000, message: '暂不可用' }))
    .mockResolvedValueOnce(page(2))
    .mockRejectedValueOnce(new ApiError({ status: 403, code: 30100, message: '无权' }));
  await show('/my/registrations?status=pass', 'linhai');
  fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
  const retry = await screen.findByRole('button', { name: '重试加载更多' });
  expect(screen.getByText('演练东门组')).toBeVisible();
  fireEvent.click(retry);
  const next = await screen.findByRole('link', { name: /演练西门组/ });
  await waitFor(() => expect(next).toHaveFocus());
  expect(read.mock.calls.map(([query]) => query?.page)).toEqual([1, 2, 2]);
  fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
  await screen.findByRole('alert');
  expect(screen.queryByText('演练东门组')).toBeNull();
  expect(screen.queryByText('演练西门组')).toBeNull();
});

it('返回时报名已移出筛选，焦点回到原状态而非下一份报名', async () => {
  await show('/my/registrations?status=pass', 'linhai');
  const [selected] = await screen.findAllByRole('link', { name: /报名已通过/ });
  fireEvent.click(selected);
  await screen.findByRole('heading', { name: '报名详情' });
  vi.spyOn(api.app, 'AppMyRegistrationsControllerListMy').mockResolvedValue({
    code: 0, message: 'ok',
    data: { page: 1, pageSize: 20, total: 0, items: [] },
  });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await screen.findByText('没有已通过的报名');
  await waitFor(() => expect(screen.getByRole('button', { name: '已通过' })).toHaveFocus());
});

it('报名详情只向列表回传已知的报名状态', () => {
  for (const value of [null, 'unknown', 'pass&redirect=other', '//elsewhere', 'cancelled#fragment']) {
    expect(registrationFilterQuery(value, 'status')).toBe('');
  }
  expect(registrationFilterQuery('cancelled', 'status')).toBe('?status=cancelled');
});

it('普通队员首页只显示一次志愿者身份，不暴露管理入口', async () => {
  await show('/');
  await screen.findByText('城市搜救队月度例会');
  expect(screen.getAllByText('志愿者')).toHaveLength(1);
  expect(screen.queryByRole('link', { name: '我负责或协办的活动' })).toBeNull();
  expect(screen.queryByRole('link', { name: /管理活动/ })).toBeNull();
});
