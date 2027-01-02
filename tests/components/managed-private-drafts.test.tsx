import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import type { AppManagedActivityListItemDto as Item } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import { recruitmentNotice, registrationProblem, sameInitialPublication } from '@/features/manage/activity-recruitment';
import ManageHomePage from '@/features/manage/ManageHomePage';
import ManagedActivityPage from '@/features/manage/ManagedActivityPage';
import ActivitySetupPage from '@/features/manage/ActivitySetupPage';
import { uploadActivityImage } from '@/features/manage/activity-media';
import OutcomesPage from '@/features/outcomes/OutcomesPage';
import { toast, ToastViewport } from '@/ui';
import { getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

beforeEach(async () => {
  resetDb();
  // 这份历史草稿已有有效场次，明确配置过无需填报才是可送审正例。
  const db = getDb();
  db.outcomes['act-07'] = structuredClone(db.outcomes['act-01']);
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const secret = '别人的私人内容';
const id = 'act-07';
const path = '/manage/activities/' + id;
const denied = new ApiError({ code: 30100, status: 403, message: '无权访问' });

function mount(entry = '/manage') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/manage" element={<ManageHomePage />} />
          <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
          <Route path="/manage/activities/:activityId/setup" element={<ActivitySetupPage />} />
          <Route path="/manage/activities/:activityId/outcomes" element={<OutcomesPage />} />
        </Routes>
        <ToastViewport />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

// 活动详情可以显示审核进度，但只有本人查单数据能证明本次可撤。
function submitted(activityId: string, title: string, requestId: string, requestType: 'change' | 'initial' = 'initial') {
  const items = [{ id: requestId, activityId, title, requestType, requestVersion: 2, submittedAt: '2026-12-30T02:30:00Z' }];
  return vi.spyOn(api.app, 'AppMyActivityPublishReviewsControllerPending').mockResolvedValue({
    code: 0, message: 'ok', data: {items, page: 1, pageSize: 20, total: 1},
  } as Awaited<ReturnType<typeof api.app.AppMyActivityPublishReviewsControllerPending>>);
}

async function fixture() {
  const mine = await api.app.AppManagedActivitiesControllerDetail(id);
  const base = mine.data;
  function row(activityId: string, title: string, overrides: Partial<Item> = {}): Item {
    return {
      activityId,
      title,
      statusCode: 'draft',
      startAt: base.activity.startAt,
      endAt: base.activity.endAt,
      relationship: 'owner',
      staleDraft: false,
      pendingRegistrations: 0,
      nextAction: '提交发布审核',
      ...overrides,
    };
  }
  function record(item: Item, initiator: string | null) {
    return {
      ...mine,
      data: {
        ...base,
        activity: { ...base.activity, id: item.activityId, title: item.title, statusCode: item.statusCode },
        initiator: initiator ? { ...base.initiator!, id: initiator } : null,
        publishReview: { ...base.publishReview, canDirectPublish: true },
      },
    };
  }
  const broad = vi.spyOn(api.app, 'AppManagedActivitiesControllerListEffectiveDrafts').mockResolvedValue({
    code: 0,
    data: { items: [] },
    message: 'ok',
  });
  const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail');
  const list = vi.spyOn(api.app, 'AppManagedActivitiesControllerList');
  const page = (items: Item[], total = items.length, current = 1) =>
    ({
      code: 0,
      message: 'ok',
      data: { items, total, page: current, pageSize: 20 },
    }) as Awaited<ReturnType<typeof api.app.AppManagedActivitiesControllerList>>;
  return { mine, record, row, broad, list, detail, page };
}

function expectPrivate(client: QueryClient) {
  expect(document.body).not.toHaveTextContent(secret);
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain(secret);
}

it('只对职责遮住发起人身份的草稿核实归属，核实前后都不泄露标题、数量或搜索候选', async () => {
  const { record, row, list, detail, broad, page } = await fixture();
  const other = row('other', secret);
  const dual = row(id, '本人兼协办', { relationship: 'collaborator' });
  const solo = row('solo', '只有发起人', { relationship: 'initiator' });
  const formal = row('formal', '负责的正式活动', { statusCode: 'published' });
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  list.mockResolvedValue(page([formal, other, dual, solo]));
  detail.mockImplementation(async (key) => {
    if (key === other.activityId) {
      await gate;
      return record(other, 'another-member');
    }
    return record(dual, 'm-01');
  });
  const client = mount();
  await waitFor(() => expect(list).toHaveBeenCalledOnce());
  expectPrivate(client);
  await act(async () => finish());
  await screen.findByRole('article', { name: dual.title });
  expect(screen.getByRole('article', { name: formal.title })).toBeVisible();
  expect(screen.getByRole('article', { name: solo.title })).toBeVisible();
  expect(document.body).not.toHaveTextContent(/共\s*4\s*场/);
  expectPrivate(client);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: secret } });
  expect(screen.queryByRole('article')).toBeNull();
  expect(screen.getByText('没有匹配的活动')).toBeVisible();
  expect(broad).not.toHaveBeenCalled();
  expect(detail.mock.calls.map(([key]) => key).sort()).toEqual([id, 'other']);
});

it.each([path, path + '/setup', path + '/outcomes'])(
  '旧接口仍允许负责人读取时，深链 %s 不缓存或显示他人草稿',
  async (entry) => {
    const { row, record, detail, broad } = await fixture();
    detail.mockResolvedValue(record(row(id, secret), 'another-member'));
    const assignments = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerList');
    const target = vi.spyOn(api.app, 'AppManagedActivitiesControllerGetEffectiveTarget');
    const metric = vi.spyOn(api.app, 'AppManagedActivityMetricsControllerGet');
    const client = mount(entry);
    await waitFor(() => expect(detail).toHaveBeenCalled());
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expectPrivate(client);
    expect(screen.queryByRole('button', { name: '核对并发布' })).toBeNull();
    expect(broad).not.toHaveBeenCalled();
    expect(assignments).not.toHaveBeenCalled();
    expect(target).not.toHaveBeenCalled();
    expect(metric).not.toHaveBeenCalled();
  },
);

it('没有发起人成员号和错场详情都不能证明归属，正式活动仍可查', async () => {
  const { row, record, list, detail, page } = await fixture();
  const missing = row(id, secret);
  const mismatch = row('mismatch', secret + '2');
  list.mockResolvedValue(page([missing, mismatch, row('formal', '正式活动', { statusCode: 'completed' })]));
  detail.mockResolvedValueOnce(record(missing, null)).mockResolvedValueOnce(record(missing, 'm-01'));
  const client = mount();
  await screen.findByRole('article', { name: '正式活动' });
  expectPrivate(client);
  expect(detail).toHaveBeenCalledTimes(2);
});

it('仅有转审路径的本人稿可以明确申请，不能自审或自动发布', async () => {
  const { mine, detail, broad } = await fixture();
  detail.mockResolvedValue({
    ...mine,
    data: {
      ...mine.data,
      publishReview: {
        ...mine.data.publishReview,
        requestType: 'initial',
        status: 'returned',
        reviewNote: '补充集合位置',
      },
    },
  });
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetEffectiveTarget').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: { items: [] },
  });
  const submit = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreatePublishReview');
  const publish = vi.spyOn(api.app, 'AppManagedActivitiesControllerConfirmEffective');
  mount(path);
  await screen.findByText(/补充集合位置/);
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/确认提交|确认送审/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
  expect(broad).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /同意|通过审核|核对并发布/ })).toBeNull();
});

it('换号后不复用搜索和稿件，前一次核对晚到也不能写入新账号的展示或缓存', async () => {
  const { row, record, list, detail, page } = await fixture();
  const old = row(id, secret);
  const formal = row('formal', '新账号负责的活动', { statusCode: 'published' });
  let finish!: () => void;
  list.mockResolvedValueOnce(page([old])).mockResolvedValue(page([formal]));
  detail.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(record(old, 'm-01'));
      }),
  );
  const client = mount();
  await waitFor(() => expect(detail).toHaveBeenCalledOnce());
  expect(screen.getByRole('searchbox', { name: '搜索已加载的活动' })).toHaveAttribute(
    'placeholder',
    '搜索已加载的活动',
  );
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '只有老账号用过的词' } });
  const previous = useSession.getState().me!;
  try {
    act(() => useSession.setState({ me: { ...previous, userId: 'new-user', memberId: 'm-02' } }));
    await screen.findByRole('article', { name: formal.title });
    expect(screen.getByRole('searchbox')).toHaveValue('');
    await act(async () => finish());
    expectPrivate(client);
    expect(screen.getByRole('article', { name: formal.title })).toBeVisible();
  } finally {
    act(() => useSession.setState({ me: previous }));
  }
});

it('普通页不逐行读详情，更多草稿用已有服务端分页，遮蔽页也可继续加载', async () => {
  const { row, record, list, detail, page } = await fixture();
  const many = Array.from({ length: 12 }, (_, index) => row('other-' + index, secret + index));
  const mine = row(id, '本人第四份');
  list.mockImplementation(async (request) => {
    if (!request?.statusCode) return page(many);
    return request.page === 2 ? page([mine], 21, 2) : page(many.slice(0, 3), 21);
  });
  detail.mockImplementation(async (key) => {
    if (key === id) return record(mine, 'm-01');
    throw denied;
  });
  const client = mount();
  await screen.findByRole('button', { name: /去我的草稿继续查找/ });
  expect(detail).toHaveBeenCalledTimes(3);
  fireEvent.click(screen.getByRole('button', { name: '我的草稿' }));
  fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
  const card = within(await screen.findByRole('article', { name: mine.title }));
  expect(card.getByRole('link', { name: '继续编辑' })).toHaveAttribute('href', path + '?listStatus=draft');
  expect(list.mock.calls.map(([q]) => [q?.statusCode, q?.page])).toEqual([
    [undefined, 1],
    ['draft', 1],
    ['draft', 2],
  ]);
  expectPrivate(client);
});

it('核对被拒绝后立即移除草稿，已送审的本人稿独立保留', async () => {
  const { row, list, page, detail } = await fixture();
  const removed = row('removed', '已失去权限', { relationship: 'initiator', nextAction: null });
  const sent = row('sent-review', '本人已送审', { relationship: 'initiator', nextAction: '等待发布审核' });
  list.mockResolvedValue(page([removed, sent]));
  const pending = submitted(sent.activityId, sent.title, 'sent-application');
  detail.mockRejectedValue(denied);
  const client = mount();
  fireEvent.click(await screen.findByRole('button', { name: /核对进度 · 已失去权限/ }));
  await waitFor(() => expect(document.body).not.toHaveTextContent(removed.title));
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain(removed.title);
  const sentCard = within(screen.getByRole('article', { name: sent.title }));
  expect(sentCard.getByText('发布审核中')).toBeVisible();
  expect(sentCard.queryByRole('link', { name: '继续编辑' })).toBeNull();
  expect(sentCard.getByRole('link', { name: '查看申请' })).toHaveAttribute(
    'href',
    '/manage/activities/sent-review',
  );
  fireEvent.click(screen.getByRole('button', { name: '已送审' }));
  const application = within(await screen.findByRole('article', { name: sent.title }));
  expect(application.getByText('发布申请 · 第 2 版')).toBeVisible();
  expect(application.queryByRole('link')).toBeNull();
  expect(application.getByRole('button', {name:/查看/})).toBeEnabled();
  expect(pending).toHaveBeenCalledExactlyOnceWith({ page: 1, pageSize: 20 });
  expect(document.body).not.toHaveTextContent(removed.title);
});

it('待审草稿只报告一次审核状态，撤回确认只说明首次申请，取消后保持只读', async () => {
  const legacy = vi.spyOn(api.app, 'AppManagedActivitiesControllerWithdrawPublishReview');
  const withdraw = vi.spyOn(api.app, 'AppMyActivityPublishReviewsControllerWithdraw');
  mount('/manage/activities/act-08-uav');
  const withdrawButton = await screen.findByRole('button', { name: '撤回申请' });
  expect(screen.getAllByText('发布审核中')).toHaveLength(1);
  expect(screen.queryByText('草稿')).toBeNull();
  expect(screen.queryByText(/发布审核：待审核/)).toBeNull();
  expect(screen.getByText('如需修改，请先撤回申请。')).toBeVisible();
  expect(screen.getByRole('link', { name: '查看活动设置' })).toHaveAttribute(
    'href',
    '/manage/activities/act-08-uav/setup',
  );
  expect(screen.getByRole('button', { name: '刷新进度' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: /编辑活动|核对并发布|提交发布审核/ })).toBeNull();
  fireEvent.click(withdrawButton);
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/回到「我的草稿」/)).toBeVisible();
  expect(dialog.queryByText(/已发布的活动/)).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: '取消' }));
  expect(withdraw).not.toHaveBeenCalled();
  expect(legacy).not.toHaveBeenCalled();
  expect(withdrawButton).toBeVisible();
});

it('提前结束和已完结的负责人有明确去向，发起人不能据此进入考勤', async () => {
  const { row, list, page, detail } = await fixture();
  const ended = row('early', '提前结束的训练', { statusCode: 'terminated' });
  const closed = row('done', '已完结的训练', { statusCode: 'completed' });
  const issuer = row('issuer', '仅发起的训练', { statusCode: 'terminated', relationship: 'initiator' });
  list.mockResolvedValue(page([ended, closed, issuer]));
  mount();
  const early = within(await screen.findByRole('article', { name: ended.title }));
  expect(early.getByRole('button', { name: '查结算进度 · 提前结束的训练' })).toHaveTextContent('查结算进度');
  expect(early.getByRole('link', { name: '核对考勤' })).toHaveAttribute(
    'href',
    '/manage/activities/early/onsite?tab=proxy',
  );
  const done = within(screen.getByRole('article', { name: closed.title }));
  expect(done.getByRole('link', { name: '查看记录' })).toHaveAttribute(
    'href',
    '/manage/activities/done/onsite?tab=records',
  );
  expect(
    within(screen.getByRole('article', { name: issuer.title })).queryByRole('link', { name: '核对考勤' }),
  ).toBeNull();
  expect(screen.queryByText(/已显示.*场/)).toBeNull();
  expect(detail).not.toHaveBeenCalled();
});

it('活动变更撤回只停止本次变更，不把正式活动描述为回到草稿', async () => {
  const formal = await api.app.AppManagedActivitiesControllerDetail('act-01');
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue({
    ...formal,
    data: {
      ...formal.data,
      activity: { ...formal.data.activity, id: 'act-01-night' },
      publishReview: { ...formal.data.publishReview, latestRequestId: 'change-to-cancel', status: 'pending', requestType: 'change' },
    },
  });
  const legacy = vi.spyOn(api.app, 'AppManagedActivitiesControllerWithdrawPublishReview');
  const withdraw = vi.spyOn(api.app, 'AppMyActivityPublishReviewsControllerWithdraw');
  submitted('act-01-night', formal.data.activity.title, 'change-to-cancel', 'change');
  mount('/manage/activities/act-01-night');
  fireEvent.click(await screen.findByRole('button', { name: '撤回变更申请' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/已发布的活动保持原样/)).toBeVisible();
  expect(dialog.queryByText(/我的草稿/)).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: '取消' }));
  expect(withdraw).not.toHaveBeenCalled();
  expect(legacy).not.toHaveBeenCalled();
});

it('原列表重新读取被拒绝，页面和缓存都移除曾经可见的草稿', async () => {
  const { row, list, page } = await fixture();
  const old = row(id, secret, { relationship: 'initiator' });
  list.mockResolvedValueOnce(page([old])).mockRejectedValue(denied);
  const client = mount();
  await screen.findByRole('article', { name: secret });
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['manage', 'activities'] });
  });
  await screen.findByText('读不到你管理的活动');
  expectPrivate(client);
});

it('同一人兼任时必须区分草稿归属和负责人职责，两项取消均不命令移交', async () => {
  const origin = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferInitiator');
  const owner = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferOwner');
  mount(path);
  fireEvent.click(await screen.findByRole('button', { name: '移交发起人' }));
  const first = within(await screen.findByRole('dialog', { name: '移交发起人' }));
  expect(first.getByText(/你将无法查看这份草稿/)).toBeVisible();
  expect(first.getByText(/负责人不变/)).toBeVisible();
  expect(first.queryByRole('checkbox')).toBeNull();
  fireEvent.click(first.getByRole('button', { name: '取消' }));
  fireEvent.click(screen.getByRole('button', { name: '移交负责人' }));
  const second = within(await screen.findByRole('dialog', { name: '移交负责人' }));
  expect(second.getByText(/草稿仍归原发起人/)).toBeVisible();
  expect(second.getByText(/新负责人不能据此查看草稿/)).toBeVisible();
  expect(await second.findByRole('checkbox', { name: /保留原负责人为协办/ })).not.toBeChecked();
  fireEvent.click(second.getByRole('button', { name: '取消' }));
  expect(origin).not.toHaveBeenCalled();
  expect(owner).not.toHaveBeenCalled();
});

it('已有本人草稿的详情刷新失权，页面与查询缓存均清除原数据', async () => {
  const { detail, row, record } = await fixture();
  detail.mockResolvedValueOnce(record(row(id, secret), 'm-01')).mockRejectedValue(denied);
  const client = mount(path);
  await screen.findByRole('heading', { name: secret });
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['manage', 'activity', id] });
  });
  await screen.findByText('读不到这个活动');
  expectPrivate(client);
});

it('撤回回执不是这一场时只重读实际进度，不自动再次撤回', async () => {
  const original = await api.app.AppManagedActivitiesControllerDetail('act-08-uav');
  const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(original);
  const legacy = vi.spyOn(api.app, 'AppManagedActivitiesControllerWithdrawPublishReview');
  const withdraw = vi
    .spyOn(api.app, 'AppMyActivityPublishReviewsControllerWithdraw')
    .mockImplementation(async () => {
      return {
        code: 0,
        message: 'ok',
        data: {
          id: original.data.publishReview.latestRequestId,
          activityId: 'other',
          requestVersion: 1,
          requestType: 'initial',
          status: 'withdrawn',
        },
      } as Awaited<ReturnType<typeof api.app.AppMyActivityPublishReviewsControllerWithdraw>>;
    });
  mount('/manage/activities/act-08-uav');
  fireEvent.click(await screen.findByRole('button', { name: '撤回申请' }));
  const dialog = within(await screen.findByRole('dialog'));
  const confirm = dialog.getByRole('button', { name: '确认撤回' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(detail.mock.calls.length).toBeGreaterThan(1));
  expect(screen.getByText('发布审核中')).toBeVisible();
  expect(await screen.findByText(/未能确认撤回结果/)).toBeVisible();
  expect(withdraw).toHaveBeenCalledExactlyOnceWith(original.data.publishReview.latestRequestId, {activityId:'act-08-uav'});
  expect(legacy).not.toHaveBeenCalled();
});

it('普通本人草稿没有负责人，只能移交发起人；发布后移交负责人不改变发起人', async () => {
  const { mine, detail } = await fixture();
  const old = mine.data;
  detail.mockResolvedValue({
    ...mine,
    data: {
      ...old,
      owner: null,
      myResponsibility: null,
      canReadRegistrations: false,
      canReadEndingWorkbench: false,
    },
  });
  vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerList').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: {
      activityId: id,
      initiator: old.initiator,
      owner: null,
      collaborators: [],
      legacyUnassigned: false,
    },
  });
  mount(path);
  expect(await screen.findByRole('button', { name: '移交发起人' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: '移交负责人' })).toBeNull();
  expect(screen.queryByRole('button', { name: '添加协办' })).toBeNull();
  const options = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerCollaboratorOptions')
    .mockResolvedValue({ code: 0, message: 'ok', data: { items: [], page: 1, pageSize: 50, total: 0 } });
  const submit = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferInitiator');
  fireEvent.click(screen.getByRole('button', { name: '移交发起人' }));
  const picker = within(await screen.findByRole('dialog', { name: '移交发起人' }));
  expect(await picker.findByText('暂时没有可接手的队员')).toBeVisible();
  expect(picker.queryByText(/负责人不变/)).toBeNull();
  expect(picker.queryByPlaceholderText(/负责人调整分工/)).toBeNull();
  expect(picker.queryByRole('button', { name: '移交发起人' })).toBeNull();
  fireEvent.click(picker.getByRole('button', { name: '重新加载' }));
  await waitFor(() => expect(options).toHaveBeenCalledTimes(2));
  fireEvent.click(picker.getByRole('button', { name: '取消' }));
  expect(submit).not.toHaveBeenCalled();
  cleanup();
  vi.restoreAllMocks();
  mount('/manage/activities/act-01');
  fireEvent.click(await screen.findByRole('button', { name: '移交负责人' }));
  const dialog = within(await screen.findByRole('dialog', { name: '移交负责人' }));
  expect(dialog.getByText(/发起人不变/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '移交发起人' })).toBeNull();
});

it.each(['已确认', '另一场', '未知'] as const)(
  '移交后不等旧详情重读就收起草稿，回执为%s时不重发',
  async (result) => {
    const { row, record, detail, list, page } = await fixture();
    const draft = record(row(id, secret, { relationship: 'initiator' }), 'm-01');
    const next = { ...draft.data.initiator!, id: 'm-02', memberNo: 'B002', label: '合成接手队员' };
    draft.data.owner = null;
    draft.data.myResponsibility = null;
    draft.data.canReadRegistrations = false;
    draft.data.canReadEndingWorkbench = false;
    const initial = {
      activityId: id,
      initiator: draft.data.initiator,
      owner: null,
      collaborators: [],
      legacyUnassigned: false,
    };
    const ok = { code: 0, message: 'ok' };
    let release!: () => void;
    const delay = new Promise<void>((resolve) => {
      release = resolve;
    });
    detail.mockResolvedValueOnce(draft).mockImplementation(async () => {
      await delay;
      throw denied;
    });
    // 移交后列表仍回上一版本，详情响应另行延迟，不能直接复用原发起人关系。
    list.mockResolvedValue(page([row(id, secret, { relationship: 'initiator' })]));
    vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerList').mockResolvedValue({
      ...ok,
      data: initial,
    });
    vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerCollaboratorOptions').mockResolvedValue({
      ...ok,
      data: {
        items: [{ ...next, realName: next.label, nickname: null, eligibilitySource: 'organization-member' }],
        page: 1,
        pageSize: 50,
        total: 1,
      },
    });
    const transfer = vi
      .spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferInitiator')
      .mockImplementation(async () => {
        if (result === '未知')
          throw new ApiError({ method: 'POST', status: 0, code: -1, message: '合成断网' });
        return {
          ...ok,
          data: { ...initial, activityId: result === '另一场' ? 'other' : id, initiator: next },
        };
      });
    const client = mount();
    try {
      const card = await screen.findByRole('article', { name: secret });
      fireEvent.change(screen.getByRole('searchbox'), { target: { value: secret } });
      fireEvent.click(within(card).getByRole('heading'));
      fireEvent.click(await screen.findByRole('button', { name: '移交发起人' }));
      const dialog = within(await screen.findByRole('dialog', { name: '移交发起人' }));
      fireEvent.click(await dialog.findByRole('radio', { name: /合成接手队员/ }));
      fireEvent.change(dialog.getByLabelText(/移交原因/), { target: { value: '合成调岗' } });
      const confirm = dialog.getByRole('button', { name: '移交发起人' });
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      const notice = await screen.findByText(result === '已确认' ? '发起人已移交' : /未能确认移交结果/);
      expect(notice).toBeVisible();
      await waitFor(() => expect(notice.closest('[role="status"]')).toHaveFocus());
      expect(notice.closest('button')).toBeNull();
      expectPrivate(client);
      expect(await screen.findByRole('searchbox')).toHaveValue('');
      await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      expectPrivate(client);
      expect(transfer).toHaveBeenCalledExactlyOnceWith(id, {
        newInitiatorMemberId: next.id,
        reason: '合成调岗',
      });
      if (result !== '已确认') expect(screen.queryByText('发起人已移交')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: '已发布' }));
      expect(notice).not.toBeInTheDocument();
    } finally {
      await act(async () => release());
    }
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expectPrivate(client);
  },
);

it('接手人只收到无本人申请的草稿，换号前的退回理由和申请号不出现在详情、续编或缓存', async () => {
  const { row, record, detail, list, page } = await fixture();
  const draft = row(id, '接手人的训练', { relationship: 'initiator' });
  const version = record(draft, 'm-01');
  const previous = useSession.getState().me!;
  let transferred = false;
  const oldId = 'former-request-343';
  detail.mockImplementation(async () => ({
    ...version,
    data: {
      ...version.data,
      owner: null,
      myResponsibility: null,
      canReadRegistrations: false,
      canReadEndingWorkbench: false,
      initiator: { ...version.data.initiator!, id: transferred ? 'm-02' : 'm-01' },
      publishReview: transferred
        ? {
            latestRequestId: null,
            requestType: null,
            status: null,
            reviewNote: null,
            canDirectPublish: false,
          }
        : {
            latestRequestId: oldId,
            requestType: 'initial',
            status: 'returned',
            reviewNote: secret,
            canDirectPublish: false,
          },
    },
  }));
  vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerList').mockImplementation(async () => ({
    code: 0,
    message: 'ok',
    data: {
      activityId: id,
      initiator: { ...version.data.initiator!, id: transferred ? 'm-02' : 'm-01' },
      owner: null,
      collaborators: [],
      legacyUnassigned: false,
    },
  }));
  list.mockResolvedValue(page([draft]));
  const client = mount(path);
  try {
    await screen.findByText(secret);
    transferred = true;
    act(() => useSession.setState({ me: { ...previous, userId: 'u-02', memberId: 'm-02' } }));
    const edit = await screen.findByRole('button', { name: '编辑活动' });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await waitFor(() => expectPrivate(client));
    expect(JSON.stringify(client.getQueriesData({}))).not.toContain(oldId);
    expect(screen.queryByRole('button', { name: '撤回申请' })).toBeNull();
    expect(screen.queryByText('已退回')).toBeNull();
    fireEvent.click(edit);
    expect(await screen.findByRole('dialog', { name: '编辑基本信息' })).toBeVisible();
    expect(screen.queryByText('退回意见')).toBeNull();
    expectPrivate(client);
  } finally {
    act(() => useSession.setState({ me: previous }));
  }
});

it('进入我的草稿只补读最近的一份普通初稿，露出退回意见，搜索不会逐条补读', async () => {
  const { row, record, list, page, detail } = await fixture();
  const examples = Array.from({ length: 12 }, (_, i) =>
    row('initial-' + i, '普通初稿' + i, { relationship: 'initiator' }),
  );
  list.mockResolvedValue(page(examples));
  const first = record(examples[0], 'm-01');
  detail.mockResolvedValue({
    ...first,
    data: {
      ...first.data,
      owner: null,
      myResponsibility: null,
      publishReview: {
        latestRequestId: 'returned-1',
        requestType: 'initial',
        status: 'returned',
        reviewNote: '请补齐集合点',
        canDirectPublish: false,
      },
    },
  });
  mount();
  await screen.findByRole('article', { name: examples[0].title });
  expect(detail).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '我的草稿' }));
  const latest = within(await screen.findByRole('article', { name: examples[0].title }));
  expect(await latest.findByText('请补齐集合点')).toBeVisible();
  expect(latest.getByRole('link', { name: '继续编辑' })).toBeEnabled();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: examples[8].title } });
  expect(screen.getByRole('article', { name: examples[8].title })).toBeVisible();
  expect(detail.mock.calls.map(([key]) => key)).toEqual([examples[0].activityId]);
});

async function directFixture(scenario: string) {
  const { mine, detail, broad } = await fixture();
  const current = useSession.getState().capabilities!;
  useSession.setState({
    capabilities: { ...current, activities: { ...current.activities, canDirectPublishOwnActivity: true } },
  });
  const a = mine.data.activity;
  const db = getDb();
  const member = db.members.find(({ id }) => id === 'm-01')!;
  const department = db.organizations.find(({ id }) => id === a.organizationId)!;
  if (scenario !== 'missing-organization') member.organizationIds.push(department.id);
  const target = {
    activityId: a.id,
    organizationId: scenario === 'target-id' ? 'other' : a.organizationId,
    organizationName: scenario === 'target-name' ? '合成演训队' : department.name,
    statusCode: 'draft',
    title: a.title,
    visibilityCode: scenario === 'target-visibility' ? 'department' : 'internal',
    registrationModeCode: 'admin_only',
    isOnline: false,
    requiresInsurance: true,
    isPublicRegistration: false,
    sessions: [],
    overview: {
      startAt: a.startAt,
      endAt: a.endAt,
      capacity: null,
      location: a.location,
      locationSupplement: '',
      locationLongitude: null,
      locationLatitude: null,
    },
  };
  const readTarget = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerGetEffectiveTarget')
    .mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { items: [target] },
    });
  const preview = vi.spyOn(api.app, 'AppManagedActivitiesControllerPreviewEffective').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: {
      ...target,
      organizationId: scenario === 'preview-id' ? 'other' : target.organizationId,
      organizationName: scenario === 'preview-name' ? '合成演训队' : target.organizationName,
      visibilityCode: scenario === 'preview-visibility' ? 'department' : target.visibilityCode,
      registrationModeCode: scenario === 'preview-registration' ? 'open_apply' : target.registrationModeCode,
      isPublicRegistration: scenario === 'preview-recruitment' ? true : target.isPublicRegistration,
      activityId: scenario === 'wrong-preview' ? 'other' : id,
      title: scenario === 'wrong-preview' ? secret : target.title,
      previousOverview: target.overview,
      before: [],
      snapshotHash: 'synthetic-version',
      recipientCount: 0,
    },
  });
  const confirm = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerConfirmEffective')
    .mockRejectedValue(new ApiError({ method: 'POST', status: 0, code: -1, message: '合成断网' }));
  const submit = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreatePublishReview');
  return { mine, detail, broad, current, a, target, readTarget, preview, confirm, submit };
}

it.each([
  'wrong-preview',
  'confirmation-lost',
  'missing-organization',
  'target-id',
  'target-name',
  'target-visibility',
  'preview-id',
  'preview-name',
  'preview-visibility',
  'preview-registration',
  'preview-recruitment',
])(
  '本人直发须先核对本场并明确确认，%s 不变成重复发布',
  async (scenario) => {
    const { mine, detail, broad, current, a, readTarget, preview, confirm, submit } = await directFixture(scenario);
    try {
      const client = mount(path);
      if (scenario.startsWith('target-') || scenario === 'missing-organization') {
        expect(await screen.findByText(/无法核对活动、承办部门或报名范围/)).toBeVisible();
        expect(screen.queryByRole('button', { name: /核对并发布|确认直接发布|提交发布审核/ })).toBeNull();
        expect(preview).not.toHaveBeenCalled();
        expect(confirm).not.toHaveBeenCalled();
        expect(submit).not.toHaveBeenCalled();
        return;
      }
      fireEvent.click(await screen.findByRole('button', { name: '核对并发布' }));
      expect(readTarget).toHaveBeenCalledWith(id);
      expect(broad).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: '提交发布审核' })).toBeNull();
      expect(preview).not.toHaveBeenCalled();
      const review = await screen.findByRole('button', { name: '核对发布范围' });
      review.focus();
      fireEvent.click(review);
      fireEvent.click(review);
      expect(confirm).not.toHaveBeenCalled();
      if (scenario.startsWith('preview-')) {
        expect(await screen.findByText(/承办部门或报名范围不一致/)).toBeVisible();
        expect(screen.getByRole('dialog', { name: '发布信息有变化' })).toHaveFocus();
        expect(screen.queryByRole('button', { name: '确认直接发布' })).toBeNull();
        expect(confirm).not.toHaveBeenCalled();
      } else if (scenario === 'wrong-preview') {
        expect(await screen.findByText(/活动已变化，本次未发布/)).toBeVisible();
        expect(screen.getByRole('button', { name: '重新核对活动' })).toBeEnabled();
        expect(screen.getByRole('dialog', { name: '发布信息有变化' })).toHaveFocus();
        expect(screen.queryByRole('button', { name: '确认直接发布' })).toBeNull();
        expectPrivate(client);
      } else {
        const publish = await screen.findByRole('button', { name: '确认直接发布' });
        expect(screen.getByRole('dialog', { name: '确认发布' })).toHaveFocus();
        expect(publish).not.toHaveFocus();
        expect(confirm).not.toHaveBeenCalled();
        fireEvent.click(publish);
        fireEvent.click(publish);
        const check = await screen.findByRole('button', { name: '核对发布结果' });
        expect(confirm).toHaveBeenCalledExactlyOnceWith(id, {
          intent: 'publish_now',
          confirmation: true,
          expectedSnapshotHash: 'synthetic-version',
          operationKey: expect.any(String),
        });
        detail.mockResolvedValue({
          ...mine,
          data: { ...mine.data, activity: { ...a, statusCode: 'published' } },
        });
        fireEvent.click(check);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(detail.mock.calls.length).toBeGreaterThan(1);
        expect(confirm).toHaveBeenCalledOnce();
      }
      expect(preview).toHaveBeenCalledExactlyOnceWith(id, { intent: 'publish_now' });
      expect(submit).not.toHaveBeenCalled();
    } finally {
      act(() => useSession.setState({ capabilities: current }));
    }
  },
);

it.each([
  'reconnect-idle',
  'reconnect-offline-check',
  'reconnect-detail',
  'reconnect-target',
  'reconnect-sessions',
  'reconnect-metric',
  'reconnect-again',
  'reconnect-cancel',
  'reconnect-changed',
  'reconnect-denied',
  'reconnect-revoked',
])('直发回执丢失后只读重查，%s 不能自动重发或换用新操作', async (scenario) => {
  const { mine, detail, current, a, target, readTarget, preview, confirm, submit } = await directFixture(scenario);
  try {
    const client = mount(path);
    fireEvent.click(await screen.findByRole('button', { name: '核对并发布' }));
    fireEvent.click(await screen.findByRole('button', { name: '核对发布范围' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认直接发布' }));
    const check = await screen.findByRole('button', { name: '核对发布结果' });
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => onlineManager.setOnline(false));
    if (scenario === 'reconnect-offline-check') fireEvent.click(check);
    expect(confirm).toHaveBeenCalledOnce();
    const previous = detail.mock.calls.length;
    let resume!: () => void;
    const wait = new Promise<void>((resolve) => { resume = resolve; });
    const lost = new ApiError({ method: 'GET', status: 0, code: -1, message: '读取中断' });
    detail.mockImplementationOnce(async () => {
      await wait;
      if (scenario === 'reconnect-detail') throw lost;
      if (scenario === 'reconnect-denied') throw denied;
      return mine;
    });
    if (scenario === 'reconnect-target') readTarget.mockRejectedValue(lost);
    const sessions = vi.spyOn(api.app, 'AppManagedActivitiesControllerListSessions');
    const metrics = vi.spyOn(api.app, 'AppManagedActivityMetricsControllerGet');
    if (scenario === 'reconnect-sessions') sessions.mockRejectedValue(lost);
    if (scenario === 'reconnect-metric') metrics.mockRejectedValue(lost);
    if (scenario === 'reconnect-changed') readTarget.mockResolvedValue({
      code: 0, message: 'ok', data: { items: [{ ...target, overview: { ...target.overview, capacity: 22 } }] },
    });
    if (scenario === 'reconnect-revoked') readTarget.mockResolvedValue({ code: 0, message: 'ok', data: { items: [] } });
    offline.mockReturnValue(true);
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(detail.mock.calls.length).toBeGreaterThan(previous));
    expect(screen.queryByRole('button', { name: '确认直接发布' })).toBeNull();
    await act(async () => resume());
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(confirm).toHaveBeenCalledOnce();
    expect(preview).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
    if (scenario === 'reconnect-denied' || scenario === 'reconnect-revoked') {
      if (scenario === 'reconnect-denied') {
        expect(await screen.findByText('读不到这个活动')).toBeVisible();
        expect(document.body).not.toHaveTextContent(a.title);
        expect(document.activeElement).toHaveTextContent('读不到这个活动');
        expect(document.body).not.toHaveFocus();
      } else {
        expect(await screen.findByRole('button', { name: '提交发布审核' })).toBeVisible();
        expect(document.activeElement?.id).toBe('managed-draft-title');
      }
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('button', { name: /确认直接发布|核对发布结果/ })).toBeNull();
      if (scenario === 'reconnect-revoked') {
        readTarget.mockResolvedValue({ code: 0, message: 'ok', data: { items: [target] } });
        await act(async () => { await client.invalidateQueries({ queryKey: ['effective'] }); });
        expect(await screen.findByRole('button', { name: '核对并发布' })).toBeVisible();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(confirm).toHaveBeenCalledOnce();
      }
      return;
    }

    if (scenario === 'reconnect-changed') {
      const refresh = await screen.findByRole('button', { name: '活动有变化，重新核对' });
      expect(screen.getByRole('dialog', { name: '核对发布结果' })).toHaveFocus();
      expect(screen.queryByRole('button', { name: '确认直接发布' })).toBeNull();
      fireEvent.click(refresh);
      expect(await screen.findByRole('button', { name: '核对并发布' })).toBeVisible();
      expect(preview).toHaveBeenCalledOnce();
      expect(confirm).toHaveBeenCalledOnce();
      return;
    }
    if (['reconnect-detail', 'reconnect-target', 'reconnect-sessions', 'reconnect-metric'].includes(scenario)) {
      const reload = await waitFor(() =>
        within(screen.getByRole('dialog', { name: '核对发布结果' })).getByRole('button', { name: /重新核对/ }),
      );
      expect(screen.getByRole('dialog')).toHaveTextContent('没有收到发布回执');
      readTarget.mockResolvedValue({ code: 0, message: 'ok', data: { items: [target] } });
      sessions.mockRestore();
      metrics.mockRestore();
      expect(screen.queryByRole('button', { name: '确认直接发布' })).toBeNull();
      fireEvent.click(reload);
    }
    const again = await screen.findByRole('button', { name: '核对发布结果' });
    const dialog = screen.getByRole('dialog', { name: '核对发布结果' });
    expect(dialog).toHaveFocus();
    expect(dialog).toHaveTextContent(/未收到.*回执|没有收到.*回执/);
    expect(screen.queryByRole('button', { name: '确认直接发布' })).toBeNull();
    if (scenario === 'reconnect-cancel') {
      fireEvent.keyDown(dialog, { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(document.activeElement?.id).toBe('managed-draft-title');
      expect(confirm).toHaveBeenCalledOnce();
      return;
    }
    fireEvent.click(again);
    let retry = await screen.findByRole('button', { name: '确认直接发布' });
    if (scenario === 'reconnect-again') {
      act(() => onlineManager.setOnline(false));
      act(() => onlineManager.setOnline(true));
      const second = await screen.findByRole('button', { name: '核对发布结果' });
      expect(screen.queryByRole('button', { name: '确认直接发布' })).toBeNull();
      expect(confirm).toHaveBeenCalledOnce();
      fireEvent.click(second);
      retry = await screen.findByRole('button', { name: '确认直接发布' });
    }
    expect(retry).not.toHaveFocus();
    expect(confirm).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await screen.findByRole('button', { name: '核对发布结果' });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1]).toEqual(confirm.mock.calls[0]);
    expect(preview).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
  } finally {
    act(() => onlineManager.setOnline(true));
    act(() => useSession.setState({ capabilities: current }));
  }
});

it('初发确认仍在等待回执时重连，不能另开一次发布或先重试', async () => {
  const { current, confirm, readTarget, preview, submit } = await directFixture('sending');
  let release!: () => void;
  const response = new Promise<void>((resolve) => { release = resolve; });
  confirm.mockImplementationOnce(async () => {
    await response;
    throw new ApiError({ method: 'POST', status: 0, code: -1, message: '回执中断' });
  });
  try {
    const client = mount(path);
    fireEvent.click(await screen.findByRole('button', { name: '核对并发布' }));
    fireEvent.click(await screen.findByRole('button', { name: '核对发布范围' }));
    fireEvent.click(await screen.findByRole('button', { name: '确认直接发布' }));
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    const before = readTarget.mock.calls.length;
    act(() => onlineManager.setOnline(false));
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(readTarget.mock.calls.length).toBeGreaterThan(before));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(await screen.findByText(/正在等待发布回执/)).toBeVisible();
    expect(screen.getByRole('dialog')).toHaveFocus();
    expect(screen.queryByRole('button', { name: /核对发布范围|确认直接发布|核对发布结果/ })).toBeNull();
    expect(confirm).toHaveBeenCalledOnce();
    await act(async () => release());
    const check = await screen.findByRole('button', { name: '核对发布结果' });
    expect(screen.getByRole('dialog')).toHaveFocus();
    fireEvent.click(check);
    const retry = await screen.findByRole('button', { name: '确认直接发布' });
    expect(confirm).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await screen.findByRole('button', { name: '核对发布结果' });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1]).toEqual(confirm.mock.calls[0]);
    expect(preview).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
  } finally {
    release();
    act(() => onlineManager.setOnline(true));
    act(() => useSession.setState({ capabilities: current }));
  }
});

it('一份初稿失权时不接着逐行读取其余初稿，仍能查看同页其余场次', async () => {
  const { row, detail, list, page } = await fixture();
  const others = Array.from({ length: 8 }, (_, i) =>
    row('other-' + i, '本人初稿' + i, { relationship: 'initiator' }),
  );
  list.mockResolvedValue(page([row(id, secret, { relationship: 'initiator' }), ...others]));
  detail.mockRejectedValue(denied);
  const client = mount('/manage?listStatus=draft');
  await waitFor(() => expect(detail).toHaveBeenCalled());
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(detail).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('article', { name: others[0].title })).toBeVisible();
  expectPrivate(client);
});

it('无法判定活动状态时不当作正式活动展示，列表和管理直达均隐藏旧内容', async () => {
  const { row, record, detail, list, page } = await fixture();
  const invalid = row(id, secret, { statusCode: '' });
  const formal = row('real', '已发布的活动', { statusCode: 'published' });
  list.mockResolvedValue(page([invalid, formal]));
  detail.mockResolvedValue(record(invalid, 'm-02'));
  const home = mount();
  await screen.findByRole('article', { name: formal.title });
  expectPrivate(home);
  cleanup();
  const direct = mount(path);
  await screen.findByText('读不到这个活动');
  expectPrivate(direct);
});

it('正式活动移交负责人时不把另一场的回执当作成功，也不改变发起人', async () => {
  const other = await api.app.AppManagedActivityResponsibilitiesControllerList('act-02');
  const transfer = vi
    .spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferOwner')
    .mockResolvedValue(other);
  const handover = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferInitiator');
  mount('/manage/activities/act-01');
  fireEvent.click(await screen.findByRole('button', { name: '移交负责人' }));
  const panel = within(await screen.findByRole('dialog', { name: '移交负责人' }));
  fireEvent.click((await panel.findAllByRole('radio'))[0]);
  fireEvent.change(panel.getByLabelText(/移交原因/), { target: { value: '合成交接' } });
  const confirm = panel.getByRole('button', { name: '移交负责人' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  expect(await screen.findByText(/未能确认负责人移交结果/)).toBeVisible();
  expect(transfer).toHaveBeenCalledTimes(1);
  expect(transfer.mock.calls[0][0]).toBe('act-01');
  expect(transfer.mock.calls[0][1].retainPreviousOwnerAsCollaborator).toBe(false);
  expect(handover).not.toHaveBeenCalled();
  expect(screen.queryByText('负责人已移交')).toBeNull();
});

it.each([false, true])(
  '正式活动移交后重新按当前职责读取，不再拉取原负责人的候选资料，保留协办 %s',
  async (retain) => {
    const initial = (await api.app.AppManagedActivitiesControllerDetail('act-01')).data;
    expect(initial.initiator?.id).not.toBe('m-01');
    const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail');
    const candidates = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerCollaboratorOptions');
    const responsibilities = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerList');
    const transfer = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferOwner');
    const client = mount('/manage/activities/act-01');
    fireEvent.click(await screen.findByRole('button', { name: '移交负责人' }));
    const panel = within(await screen.findByRole('dialog', { name: '移交负责人' }));
    fireEvent.click(await panel.findByRole('radio', { name: /林海/ }));
    if (retain) fireEvent.click(panel.getByRole('checkbox', { name: /保留原负责人为协办/ }));
    fireEvent.change(panel.getByLabelText(/移交原因/), { target: { value: '交接' } });
    const confirm = panel.getByRole('button', { name: '移交负责人' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    const toast = await screen.findByText('负责人已移交');
    fireEvent.click(toast);
    await waitFor(() => expect(detail.mock.calls.filter(([id]) => id === 'act-01')).toHaveLength(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(transfer).toHaveBeenCalledExactlyOnceWith('act-01', {
      newOwnerMemberId: 'm-02',
      reason: '交接',
      retainPreviousOwnerAsCollaborator: retain,
    });
    expect(screen.queryByRole('button', { name: '移交负责人' })).toBeNull();
    if (retain) {
      const fresh = await detail.mock.results[1].value;
      expect(fresh.data.myResponsibility?.responsibilityType).toBe('collaborator');
      expect(fresh.data.initiator?.id).toBe(initial.initiator?.id);
      expect(screen.getByRole('heading', { name: initial.activity.title })).toBeVisible();
    } else {
      expect(await screen.findByText(/你已退出本场管理/)).toBeVisible();
      expect(screen.getByRole('searchbox')).toBeVisible();
      expect(screen.queryByText('读不到这个活动')).toBeNull();
      expect(JSON.stringify(client.getQueriesData({}))).not.toContain(initial.activity.title);
    }
    expect(candidates).toHaveBeenCalledOnce();
    expect(responsibilities).toHaveBeenCalledOnce();
  },
);

it.each([
  ['我的草稿', 'act-07'],
  ['全部', 'act-08-uav'],
])('从%s查看详情再返回，键盘焦点留在原活动', async (tab, activityId) => {
  const original = await api.app.AppManagedActivitiesControllerDetail(activityId);
  const name = original.data.activity.title;
  mount();
  fireEvent.click(await screen.findByRole('button', { name: tab }));
  const title = within(await screen.findByRole('article', { name })).getByRole('heading');
  fireEvent.click(title);
  await screen.findByRole('heading', { name });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  const row = await screen.findByRole('article', { name });
  await waitFor(() => expect(within(row).getByRole('heading').closest('a')).toHaveFocus());
  expect(screen.getByRole('button', { name: tab })).toHaveAttribute('aria-pressed', 'true');
});

it('已送审只读本人申请，关闭核对后保留当前筛选，焦点归原单', async () => {
  const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail');
  mount('/manage?listStatus=review');
  const origin = await screen.findByRole('button',{name:/查看 无人机小组轮值/});
  fireEvent.click(origin);
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByRole('heading',{name:'无人机小组轮值'})).toBeVisible();
  fireEvent.click(dialog.getByRole('button',{name:'取消'}));
  expect(origin).toHaveFocus();
  expect(screen.getByRole('button',{name:'已送审'})).toHaveAttribute('aria-pressed','true');
  expect(detail).not.toHaveBeenCalledWith('act-08-uav');
  expect(detail).not.toHaveBeenCalled();
});

it('更改移交搜索词时先暂停提交，清空搜索后保留仍有效的接手人、原因和协办选择', async () => {
  const transfer = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferOwner');
  mount('/manage/activities/act-01');
  fireEvent.click(await screen.findByRole('button', { name: '移交负责人' }));
  const panel = within(await screen.findByRole('dialog', { name: '移交负责人' }));
  fireEvent.click(await panel.findByRole('radio', { name: /林海/ }));
  const why = panel.getByLabelText(/移交原因/);
  fireEvent.change(why, { target: { value: '交接' } });
  const confirm = () => panel.queryByRole('button', { name: '移交负责人' });
  expect(confirm()).toBeEnabled();
  expect(panel.getByText(/不保留协办身份/)).toBeVisible();
  fireEvent.click(panel.getByRole('checkbox', { name: /保留原负责人为协办/ }));
  expect(panel.getByText(/你将保留协办身份/)).toBeVisible();
  const keyword = panel.getByLabelText(/搜索队员/);
  fireEvent.change(keyword, { target: { value: '没有这个人' } });
  expect(confirm()?.matches(':enabled')).toBeFalsy();
  const resetSearch = await panel.findByRole('button', { name: '清空搜索' });
  expect(panel.getByText('没有匹配的队员')).toBeVisible();
  expect(confirm()?.matches(':enabled')).toBeFalsy();
  expect(why).toHaveValue('交接');
  fireEvent.click(resetSearch);
  expect(await panel.findByRole('radio', { name: /林海/ })).toBeChecked();
  expect(panel.getByRole('checkbox')).toBeChecked();
  expect(why).toHaveValue('交接');
  expect(confirm()).toBeEnabled();
  expect(transfer).not.toHaveBeenCalled();
});

it.each(['已确认', '丢失回执', '异单'] as const)(
  '从已发布移交后失权，保留原筛选、清空关联内容并拦截旧列表，回执为%s',
  async (result) => {
    const old = await api.app.AppManagedActivitiesControllerList({ page: 1, pageSize: 20 });
    const subject = (await api.app.AppManagedActivitiesControllerDetail('act-01')).data.activity;
    const list = vi.spyOn(api.app, 'AppManagedActivitiesControllerList').mockResolvedValue(old);
    const original = api.app.AppManagedActivityResponsibilitiesControllerTransferOwner.bind(api.app);
    const transfer = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferOwner')
      .mockImplementation(async (id, payload) => {
        const receipt = await original(id, payload);
        if (result === '丢失回执') throw new ApiError({ method: 'POST', code: -1, status: 0, message: '合成断网' });
        if (result === '异单') receipt.data.activityId = 'wrong-id';
        return receipt;
      });
    const client = mount('/manage?listStatus=published');
    const row = await screen.findByRole('article', { name: subject.title });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: subject.title } });
    fireEvent.click(within(row).getByRole('heading'));
    fireEvent.click(await screen.findByRole('button', { name: '移交负责人' }));
    const panel = within(await screen.findByRole('dialog', { name: '移交负责人' }));
    fireEvent.click(await panel.findByRole('radio', { name: /林海/ }));
    fireEvent.change(panel.getByLabelText(/移交原因/), { target: { value: '交接' } });
    client.setQueryData(['manage', 'people', 'act-01', 'registrations', 'all'], { name: secret });
    client.setQueryData(['manage', 'setup', 'act-01', 'sessions'], { name: secret });
    client.setQueryData(['manage', 'onsite', 'act-01', 'roster', 'session-one', 'u-01'], { name: secret });
    client.setQueryData(['manage', 'onsite', 'act-01', 'roster', 'session-one', 'u-02'], '其他账号保留');
    client.setQueryData(['manage', 'people', 'act-02', 'registrations', 'all'], '其他活动保留');
    fireEvent.click(panel.getByRole('button', { name: '移交负责人' }));
    expect(await screen.findByRole('searchbox')).toHaveValue('');
    expect(screen.getByRole('button', { name: '已发布' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByText('读不到这个活动')).toBeNull();
    expect(screen.queryByText(subject.title)).toBeNull();
    expect(JSON.stringify(client.getQueriesData({}))).not.toContain(subject.title);
    expectPrivate(client);
    expect(client.getQueryData(['manage', 'people', 'act-02', 'registrations', 'all'])).toBe('其他活动保留');
    expect(client.getQueryData(['manage', 'onsite', 'act-01', 'roster', 'session-one', 'u-02'])).toBe('其他账号保留');
    expect(transfer).toHaveBeenCalledOnce();
    if (result === '已确认') {
      expect(screen.getByText(/你已退出本场管理/)).toBeVisible();
    } else {
      expect(screen.getByText(/移交结果尚未确认/)).toBeVisible();
      expect(screen.queryByText(/负责人已移交|你已退出本场管理/)).toBeNull();
    }
  },
);

it.each(['协办', '发起人'] as const)('列表已经核实地点，移交后仍以%s身份查看新详情', async (remaining) => {
  const activity = getDb().activities.find((a) => a.id === 'act-01')!;
  if (remaining === '发起人') activity.initiatorMemberId = 'm-01';
  const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail');
  const transfer = vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerTransferOwner');
  const client = mount('/manage?listStatus=published');
  const row = await screen.findByRole('article', { name: activity.title });
  await within(row).findByText(/梧桐山北门/);
  fireEvent.click(within(row).getByRole('heading'));
  fireEvent.click(await screen.findByRole('button', { name: '移交负责人' }));
  const panel = within(await screen.findByRole('dialog', { name: '移交负责人' }));
  fireEvent.click(await panel.findByRole('radio', { name: /林海/ }));
  if (remaining === '协办') fireEvent.click(panel.getByRole('checkbox'));
  fireEvent.change(panel.getByLabelText(/移交原因/), { target: { value: '调班' } });
  fireEvent.click(panel.getByRole('button', { name: '移交负责人' }));
  fireEvent.click(await screen.findByText('负责人已移交'));
  expect(await screen.findByRole('heading', { name: activity.title })).toBeVisible();
  expect(screen.queryByRole('button', { name: '移交负责人' })).toBeNull();
  expect(screen.queryByText('读不到这个活动')).toBeNull();
  expect(screen.queryByText(/你已退出本场管理/)).toBeNull();
  if (remaining === '发起人') expect(screen.getByText(/你是发起人/)).toBeVisible();
  else expect(screen.getByText(/协办 · 报名管理/)).toBeVisible();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(detail.mock.calls.filter(([id]) => id === 'act-01')).toHaveLength(3);
  expect(transfer).toHaveBeenCalledOnce();
});

// 同场申请回执丢失后，后续只有明确的本人动作才能再次写入。
async function reviewFixture(previousId?: string, activityId = id) {
  // 上一用例的移交反馈也用 button 渲染。开始本轮操作前先关闭旧提示，不排除任何当前写入按钮。
  const oldMessages = render(<ToastViewport />);
  for (const notice of within(oldMessages.container).queryAllByRole('button')) fireEvent.click(notice);
  oldMessages.unmount();
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('srvfapp:initial-review:v1:')) localStorage.removeItem(key);
  }
  const { mine, detail } = await fixture();
  if (activityId !== id) {
    const db = getDb();
    db.activities.find((row) => row.id === id)!.id = activityId;
    db.outcomes[activityId] = db.outcomes[id];
    for (const row of [...db.sessions, ...db.positions, ...db.collaborators]) {
      if (row.activityId === id) row.activityId = activityId;
    }
  }
  // 合成一份没有岗位单独设置贡献分的初稿，保留原种子里的阻断样本。
  vi.spyOn(api.app, 'AppManagedActivityContributionPolicySelectionControllerGet').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: {
      activityId,
      selectionRevisionId: null,
      revision: 0,
      selectionHash: null,
      createdAt: null,
      items: [],
      resolved: [],
      total: 0,
      page: 1,
      pageSize: 20,
      resolutionSummary: {},
    },
  });
  const draft = structuredClone(mine);
  Object.assign(draft.data.activity, {
    id: activityId,
    title: '周末绳索训练（北门组）',
    startAt: '2030-01-05T01:00:00Z',
    endAt: '2030-01-05T09:00:00Z',
    location: '演练基地训练场',
    locationSupplement: '北门集合',
    capacity: 10,
    visibilityCode: 'department',
  });
  draft.data.owner = null;
  draft.data.myResponsibility = null;
  draft.data.canReadRegistrations = false;
  draft.data.canReadEndingWorkbench = false;
  draft.data.closure.status = 'draft';
  draft.data.publishReview = {
    latestRequestId: null,
    requestType: null,
    status: null,
    reviewNote: null,
    canDirectPublish: false,
  };
  if (previousId)
    Object.assign(draft.data.publishReview, {
      latestRequestId: previousId,
      requestType: 'initial',
      status: 'returned',
      reviewNote: '原意见只供本人查看',
    });
  draft.data.initialDraftConfirmation = {
    hash: 'a'.repeat(64),
    sessions: [],
    positions: [],
    templateResolution: { templateVersionId: null, activity: {}, sessions: [] },
    qualificationRules: { ruleSets: [] },
    registrationForm: { version: 7, fields: [] },
  };
  const pending = structuredClone(draft);
  pending.data.closure.status = 'publish-review-pending';
  Object.assign(pending.data.publishReview, {
    latestRequestId: 'pending-1',
    requestType: 'initial',
    status: 'pending',
    reviewNote: null,
  });
  detail.mockResolvedValue(draft);
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetEffectiveTarget').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: { items: [] },
  });
  const submit = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerCreatePublishReview')
    .mockRejectedValue(new ApiError({ method: 'POST', code: -1, status: 0, message: '连接中断' }));
  const update = vi.spyOn(api.app, 'AppManagedActivitiesControllerUpdate');
  const client = mount('/manage/activities/' + activityId);
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  const modal = within(await screen.findByRole('dialog'));
  const confirm = modal.getByRole('button', { name: '确认提交审核' });
  await waitFor(() => expect(confirm).toBeEnabled());
  const success = vi.spyOn(toast, 'success');
  const dismiss = async () => {
    // 确认时先读同稿，写后进度重读失败。
    detail.mockResolvedValueOnce(draft).mockRejectedValueOnce(new ApiError({ code: 50000, status: 503, message: '读取失败' }));
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByRole('button', { name: '核对审核状态' });
    const later = screen.getByRole('button', { name: /^(取消|稍后核对)$/ });
    await waitFor(() => expect(later).toBeEnabled());
    fireEvent.click(later);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(submit).toHaveBeenCalledOnce();
  };
  return { draft, pending, detail, client, modal, dismiss, submit, update, confirm, success };
}

function expectReadOnlyReview() {
  expect(
    screen.queryByRole('button', { name: /编辑活动|移交|提交发布审核|撤回申请|核对并发布|保存|上传/ }),
  ).toBeNull();
  expect(document.querySelector('input[type=file]')).toBeNull();
}

it.each(['场次', '岗位'])('整稿确认后另一端只改%s，原确认不得送出新稿', async (field) => {
  const { confirm, submit, detail } = await reviewFixture();
  const current = { 场次: '上午', 岗位: '领队' };
  const accepted: string[] = [];
  submit.mockImplementation(async (_, body) => {
    current[field as keyof typeof current] += '已改';
    if (body.expectedInitialDraftHash === undefined) accepted.push(JSON.stringify(current));
    throw new ApiError({ status: 409, code: 20144, message: '请重新核对' });
  });
  fireEvent.click(confirm);
  await waitFor(() => expect(submit).toHaveBeenCalledOnce());
  expect(accepted).toEqual([]);
  expect(detail).toHaveBeenCalledWith(id, { includeInitialDraftConfirmation: true });
  expect(submit).toHaveBeenCalledWith(id, expect.objectContaining({
    expectedInitialDraftHash: 'a'.repeat(64), expectedRegistrationFormVersion: 7,
  }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it.each(['missing', 'hash', 'form', 'foreign'] as const)('整稿条件缺失或串场时不降级送审 %s', async (mode) => {
  const { draft, detail, submit, modal } = await reviewFixture();
  fireEvent.click(modal.getByRole('button', { name: '取消' }));
  const broken = structuredClone(draft);
  const proof = broken.data.initialDraftConfirmation!;
  if (mode === 'missing') delete broken.data.initialDraftConfirmation;
  if (mode === 'hash') proof.hash = ' ';
  if (mode === 'form') proof.registrationForm!.version = 0;
  if (mode === 'foreign') proof.sessions = [{ activityId: 'another' } as typeof proof.sessions[number]];
  detail.mockResolvedValue(broken);
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  await screen.findByText(/未能核对整份草稿/);
  expect(screen.getByRole('button', { name: '确认提交审核' })).toBeDisabled();
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(await screen.findByRole('heading', { name: draft.data.activity.title })).toBeVisible();
});

it('报名表单独变更后按本人新确认提交，无表单时显式传空', async () => {
  const { draft, detail, submit, confirm } = await reviewFixture();
  const next = structuredClone(draft);
  next.data.initialDraftConfirmation!.registrationForm = null;
  next.data.initialDraftConfirmation!.hash = 'b'.repeat(64);
  submit.mockImplementationOnce(async () => {
    detail.mockResolvedValue(next);
    throw new ApiError({ status: 409, code: 21036, message: '表单变更' });
  });
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(submit).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  await screen.findByText('未设置报名表');
  const send = screen.getByRole('button', { name: '确认提交审核' });
  await waitFor(() => expect(send).toBeEnabled());
  fireEvent.click(send);
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(submit.mock.calls[1][1]).toMatchObject({expectedInitialDraftHash: 'b'.repeat(64), expectedRegistrationFormVersion: null});
  expect(submit.mock.calls[1][1].operationKey).not.toBe(submit.mock.calls[0][1].operationKey);
});

it('原操作号冲突先只读核对，子项已改不复用旧意图', async () => {
  const { draft, detail, submit, confirm } = await reviewFixture();
  submit.mockRejectedValueOnce(new ApiError({ status: 409, code: 20143, message: '原号冲突' }));
  fireEvent.click(confirm);
  const check = await screen.findByRole('button', { name: '核对审核状态' });
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  await screen.findByText(/目前仍是草稿/);
  const next = structuredClone(draft);
  next.data.initialDraftConfirmation!.hash = 'c'.repeat(64);
  detail.mockResolvedValue(next);
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  const send = screen.getByRole('button', { name: '确认提交审核' });
  await waitFor(() => expect(send).toBeEnabled());
  fireEvent.click(send);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(submit).toHaveBeenCalledOnce();
});

it('完整草稿读取失权后关闭确认，不带回上次内容或发请求', async () => {
  const { detail, submit, modal } = await reviewFixture();
  fireEvent.click(modal.getByRole('button', { name: '取消' }));
  detail.mockRejectedValueOnce(denied);
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  await screen.findByRole('heading', { name: '本次送审被拒绝' });
  expectReadOnlyReview();
  expect(submit).not.toHaveBeenCalled();
});

it('同一草稿重开时忽略上个确认窗的迟回，保留新版本与原表单条件', async () => {
  const { draft, detail, submit, modal } = await reviewFixture();
  fireEvent.click(modal.getByRole('button', { name: '取消' }));
  let release!: () => void;
  const late = new Promise<typeof draft>(resolve => { release = () => resolve(draft); });
  const latest = structuredClone(draft);
  latest.data.initialDraftConfirmation!.hash = 'd'.repeat(64);
  latest.data.initialDraftConfirmation!.registrationForm!.version = 9;
  detail.mockReturnValueOnce(late).mockResolvedValue(latest);
  const open = () => fireEvent.click(screen.getByRole('button', { name: '提交发布审核' }));
  open();
  await screen.findByText('正在读取完整草稿…');
  fireEvent.click(screen.getByRole('button', {name: '取消'}));
  open();
  await screen.findByText(/报名表 · 第 9 版/);
  await act(async () => release());
  const confirm = screen.getByRole('button', {name:'确认提交审核'});
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.click(confirm);
  await waitFor(() => expect(submit).toHaveBeenCalledOnce());
  expect(submit.mock.calls[0][1]).toMatchObject({expectedInitialDraftHash: 'd'.repeat(64), expectedRegistrationFormVersion: 9});
});

it('送审确认只展示本场活动摘要，区分可见范围与通知并保留规则提示', async () => {
  const { draft, modal, submit } = await reviewFixture();
  for (const field of [
    draft.data.activity.title,
    '2030年1月5日',
    '09:00',
    '17:00',
    '演练基地训练场',
    '北门集合',
    '10 人',
    '仅本部门可见',
    '通知',
    '时长规则',
  ]) {
    expect(screen.getByRole('dialog')).toHaveTextContent(field);
  }
  fireEvent.click(modal.getByRole('button', { name: '取消' }));
  expect(submit).not.toHaveBeenCalled();
});

it('送审后稍后核对保持只读，双击核对只读本场新进度，禁止补写', async () => {
  const { pending, dismiss, submit, update, detail, success } = await reviewFixture();
  await dismiss();
  expectReadOnlyReview();
  expect(screen.getByText(/不会撤销/)).toBeVisible();
  detail.mockResolvedValue(pending);
  const check = screen.getByRole('button', { name: '核对审核状态' });
  fireEvent.click(check);
  fireEvent.click(check);
  expect(await screen.findByText('发布审核中')).toBeVisible();
  expect(success).not.toHaveBeenCalledWith('已提交发布审核');
  expect(success).toHaveBeenCalledWith('已核对发布审核状态');
  expect(screen.queryByRole('button', { name: '编辑活动' })).toBeNull();
  expect(submit).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
  expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(4);
});

it('送审后刷新与设置直达均不暴露编辑动作，核对仍为本人草稿后明确重试沿用操作号', async () => {
  const { dismiss, submit, detail, draft, pending } = await reviewFixture();
  await dismiss();
  cleanup();
  mount(path + '/setup');
  await screen.findByRole('link', { name: '核对审核状态' });
  expectReadOnlyReview();
  cleanup();
  mount(path);
  const check = await screen.findByRole('button', { name: '核对审核状态' });
  await waitFor(() => expect(check).toBeEnabled());
  expectReadOnlyReview();
  detail.mockResolvedValue(draft);
  fireEvent.click(check);
  await screen.findByText(/目前仍是草稿/);
  expect(screen.queryByText(/上次未送达/)).toBeNull();
  expect(submit).toHaveBeenCalledOnce();
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  const confirm = within(await screen.findByRole('dialog')).getByRole('button', { name: '确认提交审核' });
  await waitFor(() => expect(confirm).toBeEnabled());
  // 明确重试前再核对一次仍为同版草稿，第二次写入后才能读到待审。
  detail.mockResolvedValueOnce(draft).mockResolvedValue(pending);
  fireEvent.click(confirm);
  await screen.findByText('发布审核中');
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
});

it.each(['待审', '重读断网'] as const)(
  '送审后已经核回草稿，编辑时才转为待审，%s 时保留未保存的输入并阻止覆盖',
  async (result) => {
    const { dismiss, detail, pending, update, submit } = await reviewFixture();
    await dismiss();
    fireEvent.click(await screen.findByRole('button', { name: '核对审核状态' }));
    await screen.findByText(/目前仍是草稿/);
    fireEvent.click(await screen.findByRole('button', { name: '编辑活动' }));
    const editor = within(await screen.findByRole('dialog'));
    const title = document.getElementById('edit-title')!;
    fireEvent.change(title, { target: { value: '核对中的新修改' } });
    if (result === '待审') detail.mockResolvedValue(pending);
    else detail.mockRejectedValue(new ApiError({ method: 'GET', code: -1, status: 0, message: '断网' }));
    update.mockRejectedValue(new ApiError({ method: 'PATCH', code: 20032, status: 409, message: '审核中' }));
    fireEvent.click(editor.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(5));
    if (result === '待审') await screen.findByText('发布审核中');
    else await waitFor(() => expect(editor.getByRole('button', { name: '取消' })).toBeEnabled());
    expect(editor.getByRole('alert')).toHaveTextContent('没有保存');
    expect(title).toBeVisible();
    expect(title).toHaveValue('核对中的新修改');
    expect(editor.getByText('核对中的新修改')).toBeVisible();
    expect(editor.getByRole('button', { name: '保存' })).toBeDisabled();
    expect(update).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledOnce();
  },
);

it.each(['旧版本', '缺申请号', '矛盾状态', '不同类型'] as const)(
  '送审后核对碰到%s，不猜结果也不放开编辑',
  async (scenario) => {
    const { pending, dismiss, submit, update, detail, success, client } = await reviewFixture();
    await dismiss();
    const bad = structuredClone(pending);
    if (scenario === '旧版本') {
      bad.data.activity.updatedAt = '2001-01-01T00:00:00Z';
      bad.data.activity.title = secret;
    }
    if (scenario === '缺申请号') bad.data.publishReview.latestRequestId = null;
    if (scenario === '矛盾状态') bad.data.closure.status = 'draft';
    if (scenario === '不同类型') bad.data.publishReview.requestType = 'change';
    detail.mockResolvedValueOnce(bad).mockResolvedValue(pending);
    const check = screen.getByRole('button', { name: '核对审核状态' });
    fireEvent.click(check);
    await waitFor(() => expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(4));
    await waitFor(() => expect(check).toBeEnabled());
    expectReadOnlyReview();
    expect(success).not.toHaveBeenCalled();
    expectPrivate(client);
    fireEvent.click(check);
    await screen.findByText('发布审核中');
    expect(submit).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled();
  },
);

it('送审后核对被拒绝，马上清空本场详情和关联缓存', async () => {
  const { draft, dismiss, submit, client, detail } = await reviewFixture();
  await dismiss();
  detail.mockRejectedValue(denied);
  fireEvent.click(screen.getByRole('button', { name: '核对审核状态' }));
  await screen.findByText('读不到这个活动');
  expect(document.body).not.toHaveTextContent(draft.data.activity.title);
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain(draft.data.activity.title);
  expectReadOnlyReview();
  expect(submit).toHaveBeenCalledOnce();
});

it('送审后核对迟到，换号前的记录不影响新发起人，返回原账号仍需核对', async () => {
  const { pending, draft, dismiss, submit, detail, client, success } = await reviewFixture();
  await dismiss();
  const previous = useSession.getState().me!;
  let finish!: () => void;
  const other = structuredClone(draft);
  other.data.initiator!.id = 'm-02';
  other.data.activity.title = '接手后的训练';
  detail
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(pending);
        }),
    )
    .mockResolvedValue(other);
  fireEvent.click(screen.getByRole('button', { name: '核对审核状态' }));
  await waitFor(() => expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(4));
  try {
    act(() => useSession.setState({ me: { ...previous, userId: 'other-user', memberId: 'm-02' } }));
    await screen.findByRole('heading', { name: other.data.activity.title });
    await act(async () => finish());
    expect(screen.getByRole('button', { name: '编辑活动' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '核对审核状态' })).toBeNull();
    expect(document.body).not.toHaveTextContent(draft.data.activity.title);
    expect(JSON.stringify(client.getQueriesData({}))).not.toContain('pending-1');
    expect(success).not.toHaveBeenCalled();
  } finally {
    detail.mockResolvedValue(draft);
    act(() => useSession.setState({ me: previous }));
  }
  await screen.findByRole('button', { name: '核对审核状态' });
  expectReadOnlyReview();
  expect(submit).toHaveBeenCalledOnce();
});

it('送审后回执串到别场，首读仍是旧草稿，只有本人再次核对才可以继续', async () => {
  const { draft, confirm, submit, detail, success } = await reviewFixture();
  submit.mockResolvedValue({
    code: 0,
    message: 'ok',
    data: {
      id: 'wrong',
      activityId: 'not-my-activity',
      status: 'pending',
      requestType: 'initial',
      directPublish: false,
      baseRevision: draft.data.activity.workflowRevision,
      submittedByUserId: 'u-01',
    },
  } as Awaited<ReturnType<typeof api.app.AppManagedActivitiesControllerCreatePublishReview>>);
  fireEvent.click(confirm);
  const later = await screen.findByRole('button', { name: '稍后核对' });
  await waitFor(() => expect(later).toBeEnabled());
  expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(3);
  expect(success).not.toHaveBeenCalled();
  fireEvent.click(later);
  expectReadOnlyReview();
  fireEvent.click(screen.getByRole('button', { name: '核对审核状态' }));
  await screen.findByText(/目前仍是草稿/);
  expect(submit).toHaveBeenCalledOnce();
});

it('送审后直达成果和迟到的附件选择均不能开始上传', async () => {
  const { dismiss, submit } = await reviewFixture();
  await dismiss();
  const target = vi.spyOn(api.app, 'AppManagedActivityImagesControllerUploadUrl').mockRejectedValue(denied);
  const image = new File(['synthetic'], 'sample.png', { type: 'image/png' });
  await expect(uploadActivityImage(id, image)).rejects.toThrow(/核对审核状态/);
  expect(target).not.toHaveBeenCalled();
  expect(submit).toHaveBeenCalledOnce();
  cleanup();
  mount(path + '/outcomes');
  await screen.findByRole('link', { name: '核对审核状态' });
  expectReadOnlyReview();
});

it('送审后明确核回草稿，但再次确认前已转待审，只读进度而不重发旧请求', async () => {
  const { dismiss, detail, pending, submit } = await reviewFixture();
  await dismiss();
  fireEvent.click(screen.getByRole('button', { name: '核对审核状态' }));
  await screen.findByText(/目前仍是草稿/);
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  const confirm = screen.getByRole('button', { name: '确认提交审核' });
  await waitFor(() => expect(confirm).toBeEnabled());
  detail.mockResolvedValue(pending);
  fireEvent.click(confirm);
  await screen.findByText('发布审核中');
  expect(submit).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: '编辑活动' })).toBeNull();
});

it('送审后旧申请号被错报为待审，仍须核对，重进读到同场新申请才显示进度', async () => {
  const activityId = 'training-07';
  const previous = 'old-returned-request-1';
  const { pending, dismiss, submit, detail, success } = await reviewFixture(previous, activityId);
  await dismiss();
  const bad = structuredClone(pending);
  bad.data.publishReview.latestRequestId = previous;
  detail.mockResolvedValueOnce(bad).mockResolvedValue(pending);
  const check = screen.getByRole('button', { name: '核对审核状态' });
  fireEvent.click(check);
  await waitFor(() => expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(4));
  await waitFor(() => expect(check).toBeEnabled());
  expectReadOnlyReview();
  const local = Object.keys(localStorage)
    .filter((key) => key.includes('initial-review'))
    .map((key) => localStorage.getItem(key));
  expect(local).toHaveLength(1);
  for (const hidden of ['原意见只供本人查看', previous, pending.data.activity.title]) {
    expect(JSON.stringify(local)).not.toContain(hidden);
  }
  cleanup();
  submitted(activityId, pending.data.activity.title, 'pending-1');
  mount('/manage/activities/' + activityId);
  await screen.findByText('发布审核中');
  expect(await screen.findByRole('button', { name: '撤回申请' })).toBeVisible();
  expect(success).not.toHaveBeenCalled();
  expect(submit).toHaveBeenCalledOnce();
});

it('送审后重试前发现草稿版本变了，先展示新内容，再次明确确认才新建请求', async () => {
  const { dismiss, detail, pending, draft, submit } = await reviewFixture();
  await dismiss();
  fireEvent.click(screen.getByRole('button', { name: '核对审核状态' }));
  await screen.findByText(/目前仍是草稿/);
  const confirm = async () => {
    fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
    const action = screen.getByRole('button', { name: '确认提交审核' });
    await waitFor(() => expect(action).toBeEnabled());
    fireEvent.click(action);
  };
  const changed = structuredClone(draft);
  changed.data.activity.title = '重新核对集合点';
  changed.data.activity.workflowRevision++;
  changed.data.activity.updatedAt = new Date(
    Date.parse(draft.data.activity.updatedAt) + 60_000,
  ).toISOString();
  detail.mockResolvedValue(changed);
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  await screen.findByRole('heading', { name: changed.data.activity.title });
  expect(submit).toHaveBeenCalledOnce();
  expect(screen.queryByRole('dialog')).toBeNull();
  pending.data.activity = changed.data.activity;
  detail.mockResolvedValueOnce(changed).mockResolvedValueOnce(changed).mockResolvedValue(pending);
  await confirm();
  await screen.findByText('发布审核中');
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1][1].operationKey).not.toBe(submit.mock.calls[0][1].operationKey);
});

it('送审后正常回执与重读的同场申请号不同，只展示当前进度，不把新单归因给这次点击', async () => {
  const { draft, pending, confirm, submit, detail, success } = await reviewFixture();
  submit.mockImplementation(async (_, body) => ({
    code: 0,
    message: 'ok',
    data: {
      operationKey: body.operationKey, expectedRegistrationFormVersion: body.expectedRegistrationFormVersion,
      id: 'other-request',
      activityId: id,
      status: 'pending',
      requestType: 'initial',
      directPublish: false,
      baseRevision: draft.data.activity.workflowRevision,
      submittedByUserId: useSession.getState().me!.userId,
    },
  } as Awaited<ReturnType<typeof api.app.AppManagedActivitiesControllerCreatePublishReview>>));
  detail.mockResolvedValueOnce(draft).mockResolvedValue(pending);
  fireEvent.click(confirm);
  await screen.findByText('发布审核中');
  expect(success).toHaveBeenCalledWith('已核对发布审核状态');
  expect(success).not.toHaveBeenCalledWith('已提交发布审核');
  expect(submit).toHaveBeenCalledOnce();
});

it('本人草稿没有场次也没有成果设置时就地引导，不能跳过检查进入确认', async () => {
  const db = getDb();
  db.sessions = db.sessions.filter((session) => session.activityId !== id);
  delete db.outcomes[id];
  const submit = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreatePublishReview');
  const publish = vi.spyOn(api.app, 'AppManagedActivitiesControllerConfirmEffective');
  mount(path);
  expect(await screen.findByRole('link', { name: '补充场次' })).toHaveAttribute('href', path + '/setup?tab=structure');
  expect(screen.getByRole('link', { name: '设置成果要求' })).toHaveAttribute('href', path + '/setup?tab=policy');
  expect(screen.queryByRole('button', { name: /提交发布审核|核对并发布/ })).toBeNull();
  expect(screen.getByRole('button', { name: '编辑活动' })).toBeEnabled();
  expect(submit).not.toHaveBeenCalled();
  expect(publish).not.toHaveBeenCalled();
});

it.each([
  ['department', 'open_apply', false, true],
  ['internal', 'open_apply', false, true],
  ['invitation', 'open_apply', false, true],
  ['internal', 'invitation_only', true, true],
  ['department', 'open_apply', false, false],
  ['invitation', 'open_apply', true, false],
  ['invitation', null, false, false],
] as const)('报名设置冲突时不可直接发布或送审 %s %s %s %s', async (visibilityCode, registrationModeCode, isPublicRegistration, direct) => {
  const { mine, detail, current, target, preview, confirm, submit } = await directFixture('same');
  try {
    const flags = { visibilityCode, registrationModeCode, isPublicRegistration };
    Object.assign(mine.data.activity, flags);
    Object.assign(target, flags);
    detail.mockResolvedValue(mine);
    if (!direct) useSession.setState({ capabilities: { ...current, activities: { ...current.activities, canDirectPublishOwnActivity: false } } });
    mount(path);
    expect(await screen.findByText(/请在「编辑活动」中重新选择报名方式/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /核对并发布|确认直接发布|提交发布审核/ })).toBeNull();
    expect(preview).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '编辑活动' }));
    const mode = screen.getByLabelText('报名方式');
    expect(mode).toHaveValue('');
    expect(mode).toBeVisible();
  } finally {
    useSession.setState({ capabilities: current });
  }
});

it('改为仅受邀可见时联动报名方式，放宽可见范围不会自动开放申请', async () => {
  const { mine, detail } = await fixture();
  Object.assign(mine.data.activity, { visibilityCode: 'internal', registrationModeCode: 'open_apply', isPublicRegistration: true });
  detail.mockResolvedValue(mine);
  const update = vi.spyOn(api.app, 'AppManagedActivitiesControllerUpdate').mockResolvedValue(mine);
  mount(path);
  fireEvent.click(await screen.findByRole('button', { name: '编辑活动' }));
  const mode = screen.getByLabelText('报名方式');
  const visibility = screen.getByLabelText('活动可见范围');
  fireEvent.change(visibility, { target: { value: 'invitation' } });
  expect(mode).toHaveValue('invitation_only');
  expect(within(mode).getByRole('option', { name: '队员可申请', hidden: true })).toBeDisabled();
  fireEvent.change(visibility, { target: { value: 'department' } });
  expect(mode).toHaveValue('invitation_only');
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
  expect(update.mock.calls[0][1]).toMatchObject({ visibilityCode: 'department', registrationModeCode: 'invitation_only' });
});

it.each(['title', 'visibility', 'open', 'unset'] as const)('旧稿自主报名已关闭，只有明确选择才打开 %s', async (action) => {
  const { mine, detail } = await fixture();
  Object.assign(mine.data.activity, {
    visibilityCode: 'internal',
    registrationModeCode: action === 'unset' ? null : 'open_apply',
    isPublicRegistration: false,
  });
  detail.mockResolvedValue(mine);
  const update = vi.spyOn(api.app, 'AppManagedActivitiesControllerUpdate').mockResolvedValue(mine);
  mount(path);
  fireEvent.click(await screen.findByRole('button', { name: '编辑活动' }));
  const mode = screen.getByLabelText('报名方式');
  expect(mode).toHaveValue('');
  if (action !== 'unset') expect(mode).toHaveFocus();
  if (action === 'visibility') fireEvent.change(screen.getByLabelText('活动可见范围'), { target: { value: 'department' } });
  else if (action === 'open') fireEvent.change(mode, { target: { value: 'open_apply' } });
  else fireEvent.change(screen.getByLabelText(/活动标题/), { target: { value: '只改标题' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
  const patch = update.mock.calls[0][1];
  if (action === 'open') expect(patch).toMatchObject({ registrationModeCode: 'open_apply', isPublicRegistration: true });
  else {
    expect(patch).not.toHaveProperty('registrationModeCode');
    expect(patch).not.toHaveProperty('isPublicRegistration');
  }
});

it('首发候选与预览同值仍核自报开关，缺项不能当作已关闭', async () => {
  const { current, target } = await directFixture('same');
  try {
    const open = { ...target, registrationModeCode: 'open_apply', isPublicRegistration: true };
    expect(sameInitialPublication(open, open.organizationName, open)).toBe(true);
    for (const visibilityCode of ['internal', 'department', 'invitation']) {
      const closed = { ...open, visibilityCode, isPublicRegistration: false };
      expect(sameInitialPublication(closed, closed.organizationName, closed)).toBe(false);
      expect(recruitmentNotice(visibilityCode, false, 'open_apply')).toBe('发布后不发招募通知');
      expect(recruitmentNotice(visibilityCode, undefined, 'open_apply')).toBe('招募通知待核对');
    }
    expect(registrationProblem({ registrationModeCode: 'open_apply' })).toMatch(/无法核对/);
    expect(sameInitialPublication(open, open.organizationName, { ...open, registrationModeCode: '' })).toBe(false);
  } finally {
    useSession.setState({ capabilities: current });
  }
});

const forbiddenReview = () => new ApiError({ method: 'POST', status: 403, code: 30100, message: '拒绝送审' });

it('送审被拒后，同版草稿可读也不恢复旧确认，重新核对只读，明确确认才可送审', async () => {
  const { confirm, draft, pending, submit, detail, success } = await reviewFixture();
  submit.mockRejectedValueOnce(forbiddenReview());
  fireEvent.click(confirm);
  const check = await screen.findByRole('button', { name: '重新核对草稿' });
  await waitFor(() => expect(check).toBeEnabled());
  expect(screen.getByRole('heading', { name: '本次送审被拒绝' })).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  expectReadOnlyReview();
  expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(3);
  expect(submit).toHaveBeenCalledOnce();
  expect(success).not.toHaveBeenCalled();
  fireEvent.click(check);
  fireEvent.click(check);
  const open = await screen.findByRole('button', { name: '提交发布审核' });
  expect(screen.getByRole('heading', { name: draft.data.activity.title })).toHaveFocus();
  expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(4);
  expect(submit).toHaveBeenCalledOnce();
  fireEvent.click(open);
  const again = await screen.findByRole('button', { name: '确认提交审核' });
  await waitFor(() => expect(again).toBeEnabled());
  expect(submit).toHaveBeenCalledOnce();
  submit.mockResolvedValueOnce({
    code: 0, message: 'ok', data: {
      operationKey: submit.mock.calls[0][1].operationKey, expectedRegistrationFormVersion: 7,
      id: 'pending-1', activityId: id, status: 'pending', requestType: 'initial', directPublish: false,
      baseRevision: draft.data.activity.workflowRevision, submittedByUserId: useSession.getState().me!.userId,
    },
  } as Awaited<ReturnType<typeof api.app.AppManagedActivitiesControllerCreatePublishReview>>);
  detail.mockResolvedValueOnce(draft).mockResolvedValue(pending);
  fireEvent.click(again);
  await screen.findByText('发布审核中');
  expect(submit).toHaveBeenCalledTimes(2);
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
  expect(screen.queryByText('本次送审被拒绝')).toBeNull();
  expect(success).toHaveBeenCalledWith('已提交发布审核');
});

it('送审被拒后重读中断，不复活确认，也不把上一次回执未知说成未送达', async () => {
  const { dismiss, submit, detail, draft, pending } = await reviewFixture();
  await dismiss();
  fireEvent.click(screen.getByRole('button', { name: '核对审核状态' }));
  await screen.findByText(/目前仍是草稿/);
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  const confirm = await screen.findByRole('button', { name: '确认提交审核' });
  await waitFor(() => expect(confirm).toBeEnabled());
  submit.mockRejectedValueOnce(forbiddenReview());
  detail.mockResolvedValueOnce(draft).mockRejectedValueOnce(new ApiError({ status: 503, code: 50000, message: '中断' }));
  fireEvent.click(confirm);
  await screen.findByText(/上一次送审结果仍待核对/);
  expectReadOnlyReview();
  expect(submit.mock.calls[1]).toEqual(submit.mock.calls[0]);
  detail.mockResolvedValue(pending);
  fireEvent.click(screen.getByRole('button', { name: '核对审核状态' }));
  await screen.findByText('发布审核中');
  expect(submit).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('本次送审被拒绝')).toBeNull();
});

it('本次送审被拒后，重新核对失败也不能重交，另端待审只展示实际进度', async () => {
  const { confirm, pending, submit, detail, success } = await reviewFixture();
  submit.mockRejectedValueOnce(forbiddenReview());
  fireEvent.click(confirm);
  const check = await screen.findByRole('button', { name: '重新核对草稿' });
  await waitFor(() => expect(check).toBeEnabled());
  detail.mockRejectedValueOnce(new ApiError({ status: 503, code: 50000, message: '中断' }));
  fireEvent.click(check);
  await screen.findByText('暂时读不到最新进度，请稍后再试。');
  expectReadOnlyReview();
  detail.mockResolvedValue(pending);
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  await screen.findByText('发布审核中');
  expect(success).not.toHaveBeenCalled();
  expect(submit).toHaveBeenCalledOnce();
  expect(screen.queryByText('本次送审被拒绝')).toBeNull();
});

it('同一账号换绑后，旧队员迟到的送审拒绝不得关闭新队员的活动或显示旧结果', async () => {
  const { confirm, draft, submit, detail, success } = await reviewFixture();
  const previous = useSession.getState().me!;
  const other = structuredClone(draft);
  other.data.initiator!.id = 'm-02';
  other.data.activity.title = '接手后的训练';
  let deny!: () => void;
  submit.mockImplementationOnce(() => new Promise((_, reject) => {
    deny = () => reject(forbiddenReview());
  }));
  fireEvent.click(confirm);
  await waitFor(() => expect(submit).toHaveBeenCalledOnce());
  try {
    detail.mockResolvedValue(other);
    act(() => useSession.setState({ me: { ...previous, memberId: 'm-02' } }));
    await screen.findByRole('heading', { name: other.data.activity.title });
    await act(async () => deny());
    expect(screen.getByRole('button', { name: '编辑活动' })).toBeEnabled();
    expect(document.body).not.toHaveTextContent(draft.data.activity.title);
    expect(screen.queryByText('本次送审被拒绝')).toBeNull();
    expect(success).not.toHaveBeenCalled();
    expect(submit).toHaveBeenCalledOnce();
  } finally {
    detail.mockResolvedValue(draft);
    act(() => useSession.setState({ me: previous }));
  }
});

it.each(['活动号', '承办部门', '发起人', '可见范围', '报名截止', '版本', '断网'] as const)(
  '确认送审前核实原稿，%s 不符或未读到时不写入',
  async (reason) => {
    const { confirm, draft, detail, submit, success } = await reviewFixture();
    const fresh = structuredClone(draft);
    if (reason === '活动号') fresh.data.activity.id = 'another-draft';
    if (reason === '承办部门') fresh.data.activity.organizationId += '-other';
    if (reason === '发起人') fresh.data.initiator!.id = 'm-02';
    if (reason === '可见范围') fresh.data.activity.visibilityCode = 'internal';
    if (reason === '报名截止') fresh.data.activity.registrationDeadline = fresh.data.activity.endAt;
    if (reason === '版本') fresh.data.activity.workflowRevision++;
    if (reason === '断网') detail.mockRejectedValueOnce(new ApiError({ status: 503, code: 50000, message: '读取中断' }));
    else detail.mockResolvedValueOnce(fresh);
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(2));
    expect(submit).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expectReadOnlyReview();
    expect(Object.keys(localStorage).filter((key) => key.startsWith('srvfapp:initial-review:v1:'))).toEqual([]);
  },
);

it('确认送审前读到已改承办部门的新版本，本人重新核对并确认后才送审', async () => {
  const { draft, detail, confirm, submit, pending } = await reviewFixture();
  const fresh = structuredClone(draft);
  fresh.data.activity.organizationId = draft.data.activity.organizationId === 'org-city' ? 'org-training' : 'org-city';
  fresh.data.activity.workflowRevision++;
  fresh.data.activity.updatedAt = new Date(Date.parse(draft.data.activity.updatedAt) + 60000).toISOString();
  detail.mockResolvedValue(fresh);
  fireEvent.click(confirm);
  const reread = await screen.findByRole('button', { name: '重新核对草稿' });
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(reread);
  fireEvent.click(await screen.findByRole('button', { name: '提交发布审核' }));
  const again = await screen.findByRole('button', { name: '确认提交审核' });
  await waitFor(() => expect(again).toBeEnabled());
  expect(submit).not.toHaveBeenCalled();
  pending.data.activity = fresh.data.activity;
  detail.mockResolvedValueOnce(fresh).mockResolvedValue(pending);
  fireEvent.click(again);
  await screen.findByText('发布审核中');
  expect(submit).toHaveBeenCalledOnce();
});

it('送审确认开着时后台刷新出新版本，关闭旧确认，不能沿用新内容送审', async () => {
  const { draft, detail, client, submit } = await reviewFixture();
  const next = structuredClone(draft);
  next.data.activity.workflowRevision++;
  next.data.activity.title = '另端已更新的训练';
  detail.mockResolvedValue(next);
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['manage', 'activity', id] });
  });
  await screen.findByRole('heading', { name: next.data.activity.title });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(submit).not.toHaveBeenCalled();
});

it('送审前读回迟到，同账号已换绑则不提交、不回显前一人的草稿', async () => {
  const { confirm, draft, detail, submit } = await reviewFixture();
  const previous = useSession.getState().me!;
  const other = structuredClone(draft);
  other.data.initiator!.id = 'm-02';
  other.data.activity.title = '接手后的新稿';
  let resume!: () => void;
  detail.mockImplementationOnce(() => new Promise((resolve) => {
    resume = () => resolve(draft);
  })).mockResolvedValue(other);
  fireEvent.click(confirm);
  await waitFor(() => expect(detail.mock.calls.filter(([, query]) => !query?.includeInitialDraftConfirmation)).toHaveLength(2));
  try {
    act(() => useSession.setState({ me: { ...previous, memberId: 'm-02' } }));
    await screen.findByRole('heading', { name: other.data.activity.title });
    await act(async () => resume());
    expect(document.body).not.toHaveTextContent(draft.data.activity.title);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(submit).not.toHaveBeenCalled();
  } finally {
    act(() => useSession.setState({ me: previous }));
  }
});

it.each(['仅标题', '清空', '缩短', '毫秒越界', '等结束', '中途'] as const)('草稿报名截止按结束核对，保留原值精度：%s', async (action) => {
  const { mine, detail } = await fixture();
  Object.assign(mine.data.activity, {
    startAt: '2030-01-03T01:00:00.000Z',
    endAt: '2030-01-03T09:00:00.000Z',
    registrationDeadline: action === '毫秒越界' ? '2030-01-03T04:00:30.120Z' : '2030-01-03T04:00:30.000Z',
  });
  detail.mockResolvedValue(mine);
  const update = vi.spyOn(api.app, 'AppManagedActivitiesControllerUpdate').mockResolvedValue(mine);
  mount(path);
  fireEvent.click(await screen.findByRole('button', { name: '编辑活动' }));
  const deadline = screen.getByLabelText('报名截止');
  const change = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
  if (action === '仅标题') change(screen.getByLabelText(/活动标题/), '仅改标题');
  if (action === '缩短') change(document.getElementById('edit-end')!, '2030-01-03T12:00');
  if (action === '毫秒越界') change(document.getElementById('edit-end')!, '2030-01-03T12:00:30.099');
  if (action === '清空') change(deadline, '');
  if (action === '等结束') change(deadline, '2030-01-03T17:00');
  if (action === '中途') change(deadline, '2030-01-03T13:00');
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  if (action === '缩短' || action === '毫秒越界') {
    expect(await screen.findByText('报名截止时间不能晚于活动结束时间')).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
    return;
  }
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
  const patch = update.mock.calls[0][1];
  expect(patch.expectedUpdatedAt).toBe(mine.data.activity.updatedAt);
  if (action === '仅标题') expect(patch).not.toHaveProperty('registrationDeadline');
  else expect(patch.registrationDeadline).toBe(action === '清空' ? null :
    action === '中途' ? '2030-01-03T05:00:00.000Z' : mine.data.activity.endAt);
});

it.each([
  ['100', '099', false],
  ['120', '119', false],
  ['001', '000', false],
  ['099', '098', false],
  ['100', '100', true],
  ['120', '120', true],
  ['001', '001', true],
  ['099', '099', true],
] as const)('旧稿截止 .%s，活动结束改为 .%s，允许保存 %s', async (deadline, end, valid) => {
  const { mine, detail } = await fixture();
  Object.assign(mine.data.activity, {
    startAt: '2030-01-03T01:00:00.000Z',
    endAt: '2030-01-03T09:00:00.000Z',
    registrationDeadline: `2030-01-03T04:00:30.${deadline}Z`,
  });
  detail.mockResolvedValue(mine);
  const update = vi.spyOn(api.app, 'AppManagedActivitiesControllerUpdate').mockResolvedValue(mine);
  mount(path);
  fireEvent.click(await screen.findByRole('button', { name: '编辑活动' }));
  fireEvent.change(document.getElementById('edit-end')!, { target: { value: `2030-01-03T12:00:30.${end}` } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  if (!valid) {
    expect(await screen.findByText('报名截止时间不能晚于活动结束时间')).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
    return;
  }
  await waitFor(() => expect(update).toHaveBeenCalledOnce());
  expect(update.mock.calls[0][1]).toEqual({
    endAt: mine.data.activity.registrationDeadline,
    expectedUpdatedAt: mine.data.activity.updatedAt,
  });
});

it.each([20123, 20030, 20016])('送审时服务拒绝时间或状态 %s，先读回再由本人决定', async (code) => {
  const { confirm, submit, success } = await reviewFixture();
  submit.mockRejectedValueOnce(new ApiError({ method: 'POST', status: code === 20016 ? 400 : 409, code, message: '拒绝' }));
  fireEvent.click(confirm);
  const check = await screen.findByRole('button', { name: '重新核对草稿' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(success).not.toHaveBeenCalled();
  if (code === 20123) expect(screen.getByText(/报名已截止/)).toBeVisible();
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  expect(await screen.findByRole('button', { name: '提交发布审核' })).toBeEnabled();
  expect(submit).toHaveBeenCalledOnce();
});

it.each(['读到新截止', '确认已过期'] as const)('直发核对截止：%s', async (action) => {
  const { mine, detail, current, confirm } = await directFixture('deadline');
  try {
    mount(path);
    fireEvent.click(await screen.findByRole('button', { name: '核对并发布' }));
    const preview = await screen.findByRole('button', { name: '核对发布范围' });
    if (action === '读到新截止') {
      const fresh = structuredClone(mine);
      fresh.data.activity.registrationDeadline = fresh.data.activity.endAt;
      detail.mockResolvedValue(fresh);
    }
    fireEvent.click(preview);
    if (action === '确认已过期') {
      confirm.mockRejectedValueOnce(new ApiError({ method: 'POST', status: 409, code: 20123, message: '已截止' }));
      fireEvent.click(await screen.findByRole('button', { name: '确认直接发布' }));
      expect(await screen.findByText(/报名已截止/)).toBeVisible();
    }
    expect(await screen.findByRole('button', { name: '重新核对活动' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '确认直接发布' })).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(action === '读到新截止' ? 0 : 1);
  } finally {
    useSession.setState({ capabilities: current });
  }
});

it.each([
  [502, 108, 579, 31],
  [706, 108, 783, 31],
  [420, 108, 579, 0],
  [40, 605, 579, 24], // 超长行优先露出详情入口，40 + 2 + (605 - 48) + 4 - 579。
  [502, 108, 564, 46],
  [-18, 108, 579, -20], // 链接比行顶低 2px，焦点框向外延伸 4px。
])('草稿返回按整行与实际底栏边界微调（行顶 %i、高 %i、底栏 %i）', async (top, height, bar, delta) => {
  const name = (await api.app.AppManagedActivitiesControllerDetail(id)).data.activity.title;
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(window, 'scrollY', 'get').mockReturnValue(800);
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(844);
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('nav[aria-label="主导航"]')) return new DOMRect(0, bar, 360, 844 - bar);
    if (this.matches('article')) return new DOMRect(16, top, 328, height);
    if (this.id === 'managed-detail-' + id) return new DOMRect(30, top + 2, 300, height - 48);
    return rect.call(this);
  });
  render(
    <>
      <style>{`#managed-detail-${id} { outline-width: 2px; outline-offset: 2px; }`}</style>
      <nav aria-label="主导航" />
    </>,
  );
  mount('/manage?listStatus=draft');
  fireEvent.click(within(await screen.findByRole('article', { name })).getByRole('heading'));
  await screen.findByRole('heading', { name });
  scroll.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  const row = await screen.findByRole('article', { name });
  await waitFor(() => expect(within(row).getByRole('heading').closest('a')).toHaveFocus());
  if (delta) expect(scroll).toHaveBeenCalledWith(0, 800 + delta);
  else expect(scroll).not.toHaveBeenCalled();
});

it.each(['移焦', '滚动', '移除', '换绑'])('从原稿返回时%s，迟到的列表不能抢回位置或露出失效草稿', async (action) => {
  const { row, list, page, detail, record } = await fixture();
  const original = row(id, '原稿', { relationship: 'initiator' });
  const other = row('second', '另一稿', { relationship: 'initiator' });
  const previous = useSession.getState().me!;
  list.mockResolvedValue(page([original]));
  detail.mockImplementation(async (key) => record(key === id ? original : other, previous.memberId!));
  mount('/manage?listStatus=draft');
  fireEvent.click(within(await screen.findByRole('article', { name: '原稿' })).getByRole('heading'));
  await screen.findByRole('heading', { name: '原稿' });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  list.mockImplementationOnce(async () => {
    await pending;
    return page(action === '移除' ? [other] : [original, other]);
  }).mockResolvedValue(page([other]));
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  const search = await screen.findByLabelText('搜索已加载的活动');
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  try {
    if (action === '移焦') search.focus();
    if (action === '滚动') fireEvent.wheel(window);
    if (action === '换绑') act(() => useSession.setState({ me: { ...previous, memberId: 'm-02' } }));
    release();
    await screen.findByRole('article', { name: '另一稿' });
    await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    if (action === '移除' || action === '换绑') {
      expect(screen.queryByRole('article', { name: '原稿' })).toBeNull();
      if (action === '移除') expect(screen.getByRole('button', { name: '我的草稿' })).toHaveFocus();
    } else {
      if (action === '移焦') expect(search).toHaveFocus();
      expect(within(screen.getByRole('article', { name: '原稿' })).getByRole('heading').closest('a')).not.toHaveFocus();
      expect(scroll).not.toHaveBeenCalled();
    }
  } finally {
    if (action === '换绑') act(() => useSession.setState({ me: previous }));
  }
});
