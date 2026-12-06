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
  unresolvedAttendanceSheets: 0,
  staleDraft: false,
};
const archived = { ...draft, activityId: 'archive-1', title: '合成归档活动', statusCode: 'archived' };
const detail = (status: string) => ({
  data: { closure: { status }, counts: { waitlistedRegistrations: 2 } },
});

function renderPage(
  activeItems: AppManagedActivityListItemDto[],
  archivedItems: AppManagedActivityListItemDto[],
) {
  requests.list.mockImplementation(async ({ statusCode }) => {
    const items = statusCode === 'archived' ? archivedItems : activeItems;
    return { data: { items, page: 1, pageSize: 20, total: items.length } };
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
    '/manage/activities/archive-1',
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
