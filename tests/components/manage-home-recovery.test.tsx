import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppManagedActivityListItemDto } from '@/api/generated/app/types';
import ManageHomePage from '@/features/manage/ManageHomePage';

const rights = vi.hoisted(() => ({
  managed: { canViewManagedActivities: true },
  activities: { canInitiateActivity: true },
}));
const reloadIdentity = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/auth/session', () => {
  const session = { status: 'authenticated', me: { userId: 'managed-test', memberId: 'self', canUseApp: true }, capabilities: rights, reloadIdentity };
  return {
    useSession: Object.assign((selector: (s: typeof session) => unknown) => selector(session), {
      getState: () => session,
      subscribe: () => () => undefined,
    }),
    useMe: () => session.me,
    useCapabilities: () => rights,
  };
});
const requests = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), control: vi.fn(), reviews: vi.fn() }));
vi.mock('@/api/client', () => ({
  api: {
    app: {
      AppManagedActivitiesControllerListEffectiveDrafts: async () => ({ data: { items: [] } }),
      AppManagedActivitiesControllerList: requests.list,
      AppManagedActivitiesControllerDetail: requests.detail,
      AppMyActivityPublishReviewsControllerPending: requests.reviews,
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
const detail = (status: string, id = draft.activityId) => ({
  data: {
    activity: { id, statusCode: status === 'published' ? 'completed' : 'draft' },
    initiator: { id: 'self' },
    canReadRegistrations: true,
    closure: { status },
    counts: { waitlistedRegistrations: 2 },
  },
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
  if (name === '已归档'||name==='已结束') fireEvent.click(within(screen.getByRole('group',{name:'按状态筛选'})).getByRole('button',{name:'更多'}));
  fireEvent.click(within(screen.getByRole('group', { name: '按状态筛选' })).getByRole('button', { name }));
}

afterEach(() => {
  rights.managed.canViewManagedActivities = true;
  rights.activities.canInitiateActivity = true;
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
    return detail('draft', id);
  });
  const first = await screen.findByRole('button', { name: '核对进度 · 合成活动甲' });
  expect(requests.detail).not.toHaveBeenCalled();
  fireEvent.click(first);
  fireEvent.click(screen.getByRole('button', { name: '核对进度 · 合成活动乙' }));
  await screen.findByText('部分活动详情暂不可用。');
  expect(screen.getByRole('link', { name: /合成活动甲/ })).toHaveAttribute(
    'href',
    '/manage/activities/draft-1',
  );
  selectTab('我的草稿');
  expect(screen.queryByRole('link', { name: /合成活动甲/ })).not.toBeInTheDocument();
  expect(await screen.findByRole('link', { name: /合成活动乙/ })).toBeInTheDocument();
  requests.detail.mockResolvedValueOnce(detail('publish-review-pending'));
  fireEvent.click(screen.getByRole('button', { name: '重试加载活动详情' }));
  selectTab('全部');
  // 重读完成后活动从待核对分到送审组，原节点已卸载。
  await screen.findByText('发布审核中');
  const card = screen.getByRole('link', { name: /合成活动甲/ });
  expect(within(card).getByText('发布审核中')).toBeInTheDocument();
  const activity = screen.getByRole('article', { name: '合成活动甲' });
  expect(activity).toContainElement(card);
  expect(within(activity).getByText(/待审报名/)).toHaveTextContent(/待审报名\s*0\s*·\s*候补\s*2/);
  expect(within(activity).getByText('2')).toBeVisible();
  expect(card.querySelector('a,button')).toBeNull();
  expect(requests.detail.mock.calls.filter(([id]) => id === confirmed.activityId)).toHaveLength(1);
  expect(requests.list).toHaveBeenCalledOnce();
  selectTab('我的草稿');
  expect(screen.queryByRole('link', { name: /合成活动甲/ })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: /合成活动乙/ })).toBeInTheDocument();

  // 本人待审来自单独的清单。上面的管理进度和报名数不能当作可撤依据或用来填补读取失败。
  requests.reviews.mockRejectedValueOnce(new Error('synthetic review failure'));
  selectTab('已送审');
  await screen.findByText('暂时读不到送审申请');
  expect(screen.queryByText('没有待审核的活动')).not.toBeInTheDocument();
  expect(screen.queryByText('还没有送审的活动')).not.toBeInTheDocument();
  expect(screen.queryByText('没有审核中的申请')).not.toBeInTheDocument();
  expect(screen.queryByText(draft.title)).toBeNull();
  expect(requests.reviews).toHaveBeenCalledExactlyOnceWith({ page: 1, pageSize: 20 });
  expect(requests.detail).toHaveBeenCalledTimes(3);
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
  expect(requests.detail).not.toHaveBeenCalled();
  const card = screen.getByRole('article', { name: '合成活动甲' });
  const verify = within(card).getByRole('button', { name: '核对进度 · 合成活动甲' });
  expect(verify).toHaveTextContent(/^核对进度$/);
  expect(verify.closest('a')).toBeNull();
  expect(within(card).queryByText('管理详情')).toBeNull();
  fireEvent.click(verify);
  expect(await within(item).findByText('结算未闭环')).toBeVisible();
  expect(item).not.toHaveTextContent('已发布');
});

it('没有管理权限时给出找活动的入口，不请求管理数据', () => {
  rights.managed.canViewManagedActivities = false;
  rights.activities.canInitiateActivity = false;
  renderPage([], []);
  expect(screen.getByRole('link', { name: '去看活动' })).toHaveAttribute('href', '/activities');
  expect(requests.list).not.toHaveBeenCalled();
  expect(requests.control).not.toHaveBeenCalled();
});
it('只能协办时能管理已有的活动，但不显示发起入口', async () => {
  rights.activities.canInitiateActivity = false;
  renderPage([draft], []);
  expect(await screen.findByRole('link', { name: /合成活动甲/ })).toBeVisible();
  expect(screen.queryByText('新建活动')).toBeNull();
  expect(requests.control).not.toHaveBeenCalled();
});

it('新加协办后可以在管理页主动更新权限，不提前请求无权查看的活动', async () => {
  rights.managed.canViewManagedActivities = false;
  rights.activities.canInitiateActivity = false;
  renderPage([], []);
  fireEvent.click(screen.getByRole('button', { name: /刷新看看/ }));
  expect(reloadIdentity).toHaveBeenCalledTimes(1);
  expect(requests.list).not.toHaveBeenCalled();
  await screen.findByRole('button', { name: /刷新看看/ });
});

it('已取消的活动即使过期也不显示核对进度，仍能去管理详情', async () => {
  renderPage([{ ...draft, statusCode: 'cancelled', startAt: '2020-01-01T00:00:00Z', endAt: '2020-01-01T01:00:00Z' }], []);
  const card = within(await screen.findByRole('article', { name: draft.title }));
  expect(card.queryByRole('button', { name: /核对进度/ })).toBeNull();
  expect(card.getByRole('link', { name: /管理详情/ })).toHaveAttribute('href', '/manage/activities/draft-1');
  expect(requests.detail).not.toHaveBeenCalled();
});
