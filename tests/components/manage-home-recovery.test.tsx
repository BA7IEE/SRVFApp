import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppManagedActivityListItemDto } from '@/api/generated/app/types';
import ManageHomePage from '@/features/manage/ManageHomePage';

const requests = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), control: vi.fn() }));
vi.mock('@/api/client', () => ({
  api: {
    app: {
      AppManagedActivitiesControllerList: requests.list,
      AppManagedActivitiesControllerDetail: requests.detail,
      AppManagedActivityControlPlaneControllerStatus: requests.control,
    },
  },
}));

const draft: AppManagedActivityListItemDto = {
  activityId: 'draft-1',
  title: '合成活动甲',
  statusCode: 'draft',
  startAt: '2099-01-01T00:00:00Z',
  endAt: '2099-01-01T01:00:00Z',
  relationship: 'initiator',
  pendingRegistrations: 0,
  staleDraft: false,
};
const archived = { ...draft, activityId: 'archive-1', title: '合成归档活动', statusCode: 'archived' };
const detail = (status: string) => ({
  data: { closure: { status }, counts: { waitlistedRegistrations: 2 } },
});

function renderPage(
  activeItems: AppManagedActivityListItemDto[],
  archivedItems: AppManagedActivityListItemDto[],
  firstActiveTotal = activeItems.length,
) {
  requests.list.mockImplementation(async ({ statusCode }) => {
    const items = statusCode === 'archived' ? archivedItems : activeItems;
    const total = statusCode === 'archived' ? items.length : firstActiveTotal;
    return { data: { items, page: 1, pageSize: 20, total } };
  });
  requests.control.mockResolvedValue({ data: { creationAvailability: 'enabled' } });
  requests.detail.mockResolvedValue(detail('draft'));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage']}>
        <ManageHomePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function selectTab(name: string) {
  fireEvent.click(within(screen.getByRole('group', { name: '按状态筛选' })).getByRole('button', { name }));
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('普通列表为空时仍可查看归档，再切回普通列表', async () => {
  renderPage([], [archived]);
  await screen.findByText('还没有管理的活动');
  selectTab('已归档');
  expect(await screen.findByRole('link', { name: /合成归档活动/ })).toHaveAttribute(
    'href',
    '/manage/activities/archive-1?listStatus=archived',
  );
  selectTab('全部');
  expect(screen.getByText('还没有管理的活动')).toBeInTheDocument();
});

it('归档为空时仍可切回原来的活动', async () => {
  renderPage([draft], []);
  await screen.findByRole('link', { name: /合成活动甲/ });
  selectTab('已归档');
  await screen.findByText('没有已归档的活动');
  selectTab('全部');
  expect(screen.getByRole('link', { name: /合成活动甲/ })).toBeInTheDocument();
});

it('归档列表请求失败时可切回普通列表', async () => {
  renderPage([draft], []);
  await screen.findByRole('link', { name: /合成活动甲/ });
  requests.list.mockRejectedValueOnce(new Error('synthetic list failure'));
  selectTab('已归档');
  await screen.findByText('读不到你管理的活动');
  selectTab('全部');
  expect(screen.getByRole('link', { name: /合成活动甲/ })).toBeInTheDocument();
});

it('详情失败不会误归草稿；仅重试失败的详情，成功后恢复正确分类', async () => {
  const confirmed = { ...draft, activityId: 'draft-2', title: '合成活动乙' };
  renderPage([draft, confirmed], []);
  requests.detail.mockImplementation(async (id) => {
    if (id === draft.activityId) throw new Error('synthetic detail failure');
    return detail('draft');
  });
  await screen.findByText('详情状态暂不可用');
  expect(screen.getByRole('link', { name: /合成活动甲/ })).toHaveAttribute(
    'href',
    '/manage/activities/draft-1',
  );
  selectTab('草稿');
  expect(screen.queryByRole('link', { name: /合成活动甲/ })).not.toBeInTheDocument();
  expect(await screen.findByRole('link', { name: /合成活动乙/ })).toBeInTheDocument();
  selectTab('待审核');
  expect(screen.queryByText('没有待审核的活动')).not.toBeInTheDocument();
  requests.detail.mockResolvedValueOnce(detail('publish-review-pending'));
  fireEvent.click(screen.getByRole('button', { name: '重试加载活动详情' }));
  const card = await screen.findByRole('link', { name: /合成活动甲/ });
  expect(within(card).getByText('发布审核中')).toBeInTheDocument();
  expect(within(card).getByText('2')).toBeInTheDocument();
  expect(requests.detail.mock.calls.filter(([id]) => id === confirmed.activityId)).toHaveLength(1);
  expect(requests.list).toHaveBeenCalledOnce();
  selectTab('草稿');
  expect(screen.queryByRole('link', { name: /合成活动甲/ })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: /合成活动乙/ })).toBeInTheDocument();
});

it('下一页失败仍显示已加载的活动，重试只请求失败页', async () => {
  const another = { ...draft, activityId: 'draft-2', title: '合成活动乙' };
  renderPage([draft], [], 21);
  const first = await screen.findByRole('link', { name: /合成活动甲/ });
  requests.list.mockRejectedValueOnce(new Error('synthetic next page failure'));
  fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
  expect(await screen.findByText('下一页活动暂未加载，已显示的活动可以继续查看。')).toBeVisible();
  expect(first).toBeVisible();
  expect(screen.queryByText('读不到你管理的活动')).not.toBeInTheDocument();
  requests.list.mockResolvedValueOnce({ data: { items: [another], page: 2, pageSize: 20, total: 21 } });
  fireEvent.click(screen.getByRole('button', { name: '重试加载更多' }));
  expect(await screen.findByRole('link', { name: /合成活动乙/ })).toBeVisible();
  expect(first).toBeVisible();
  expect(screen.queryByRole('button', { name: '重试加载更多' })).not.toBeInTheDocument();
  expect(requests.list.mock.calls.map(([input]) => input.page)).toEqual([1, 2, 2]);
});

it('整场取消后不再显示根据原时间推断的未开始', async () => {
  renderPage([{ ...draft, statusCode: 'cancelled' }], []);
  requests.detail.mockResolvedValue(detail('cancelled'));
  const item = await screen.findByRole('link', { name: /合成活动甲/ });
  expect(item).toHaveTextContent('已取消');
  expect(item).not.toHaveTextContent('未开始');
});

it('提前终止立即归入已结束，不需要等原结束时间', async () => {
  renderPage([{ ...draft, statusCode: 'terminated', startAt: '2000-01-01T00:00:00Z' }], []);
  requests.detail.mockResolvedValue(detail('terminated'));
  await screen.findByRole('link', { name: /合成活动甲/ });
  selectTab('已结束');
  const item = await screen.findByRole('link', { name: /合成活动甲/ });
  expect(item).toHaveTextContent('已终止');
  expect(item).not.toHaveTextContent('进行中');
});

it.each(['terminated', 'completed'])('已结束的 %s 不再把未闭环的结算标成已发布', async (statusCode) => {
  renderPage([{ ...draft, statusCode }], []);
  requests.detail.mockResolvedValue(detail('published'));
  const item = await screen.findByRole('link', { name: /合成活动甲/ });
  expect(await within(item).findByText('结算未闭环')).toBeVisible();
  expect(item).not.toHaveTextContent('已发布');
});
