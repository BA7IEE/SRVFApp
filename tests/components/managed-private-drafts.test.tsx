import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import type { AppManagedActivityListItemDto as Item } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ManageHomePage from '@/features/manage/ManageHomePage';
import ManagedActivityPage from '@/features/manage/ManagedActivityPage';
import ActivitySetupPage from '@/features/manage/ActivitySetupPage';
import OutcomesPage from '@/features/outcomes/OutcomesPage';
import { ToastViewport } from '@/ui';
import { getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

beforeEach(async () => {
  resetDb();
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
  const sent = row('sent', '本人已送审', { relationship: 'initiator', nextAction: '等待发布审核' });
  list.mockResolvedValue(page([removed, sent]));
  detail.mockRejectedValue(denied);
  const client = mount();
  fireEvent.click(await screen.findByRole('button', { name: /核对进度 · 已失去权限/ }));
  await waitFor(() => expect(document.body).not.toHaveTextContent(removed.title));
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain(removed.title);
  fireEvent.click(screen.getByRole('button', { name: '已送审' }));
  const sentCard = within(screen.getByRole('article', { name: sent.title }));
  expect(sentCard.getByText('发布审核中')).toBeVisible();
  expect(sentCard.queryByRole('link', { name: '继续编辑' })).toBeNull();
  expect(sentCard.getByRole('link', { name: '查看申请' })).toHaveAttribute(
    'href',
    '/manage/activities/sent?listStatus=review',
  );
});

it('待审草稿只报告一次审核状态，撤回确认只说明首次申请，取消后保持只读', async () => {
  const withdraw = vi.spyOn(api.app, 'AppManagedActivitiesControllerWithdrawPublishReview');
  mount('/manage/activities/act-08');
  const withdrawButton = await screen.findByRole('button', { name: '撤回审核' });
  expect(screen.getAllByText('发布审核中')).toHaveLength(1);
  expect(screen.queryByText('草稿')).toBeNull();
  expect(screen.queryByText(/发布审核：待审核/)).toBeNull();
  expect(screen.getByText('如需修改，请先撤回审核。')).toBeVisible();
  expect(screen.getByRole('link', { name: '查看活动设置' })).toHaveAttribute(
    'href',
    '/manage/activities/act-08/setup',
  );
  expect(screen.getByRole('button', { name: '刷新进度' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: /编辑活动|核对并发布|提交发布审核/ })).toBeNull();
  fireEvent.click(withdrawButton);
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/回到「我的草稿」/)).toBeVisible();
  expect(dialog.queryByText(/已发布的活动/)).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: '取消' }));
  expect(withdraw).not.toHaveBeenCalled();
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
      publishReview: { ...formal.data.publishReview, status: 'pending', requestType: 'change' },
    },
  });
  const withdraw = vi.spyOn(api.app, 'AppManagedActivitiesControllerWithdrawPublishReview');
  mount('/manage/activities/act-01');
  fireEvent.click(await screen.findByRole('button', { name: '撤回变更审核' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/已发布的活动保持原样/)).toBeVisible();
  expect(dialog.queryByText(/我的草稿/)).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: '取消' }));
  expect(withdraw).not.toHaveBeenCalled();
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
  const original = await api.app.AppManagedActivitiesControllerDetail('act-08');
  const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(original);
  const withdraw = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerWithdrawPublishReview')
    .mockImplementation(async () => {
      return {
        code: 0,
        message: 'ok',
        data: {
          id: original.data.publishReview.latestRequestId,
          activityId: 'other',
          requestType: 'initial',
          status: 'withdrawn',
        },
      } as Awaited<ReturnType<typeof api.app.AppManagedActivitiesControllerWithdrawPublishReview>>;
    });
  mount('/manage/activities/act-08');
  fireEvent.click(await screen.findByRole('button', { name: '撤回审核' }));
  const dialog = within(await screen.findByRole('dialog'));
  const confirm = dialog.getByRole('button', { name: '确认撤回审核' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(detail.mock.calls.length).toBeGreaterThan(1));
  expect(screen.getByText('发布审核中')).toBeVisible();
  expect(await screen.findByText(/未能确认撤回结果/)).toBeVisible();
  expect(withdraw).toHaveBeenCalledOnce();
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
      const toast = await screen.findByText(result === '已确认' ? '发起人已移交' : /未能确认移交结果/);
      expect(toast).toBeVisible();
      expectPrivate(client);
      expect(await screen.findByRole('searchbox')).toHaveValue('');
      await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
      expectPrivate(client);
      expect(transfer).toHaveBeenCalledExactlyOnceWith(id, {
        newInitiatorMemberId: next.id,
        reason: '合成调岗',
      });
      if (result !== '已确认') expect(screen.queryByText('发起人已移交')).toBeNull();
      fireEvent.click(toast);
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
    expect(screen.queryByRole('button', { name: '撤回审核' })).toBeNull();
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

it.each(['wrong-preview', 'confirmation-lost'])(
  '本人直发须先核对本场并明确确认，%s 不变成重复发布',
  async (scenario) => {
    const { mine, detail, broad } = await fixture();
    const current = useSession.getState().capabilities!;
    useSession.setState({
      capabilities: { ...current, activities: { ...current.activities, canDirectPublishOwnActivity: true } },
    });
    const a = mine.data.activity;
    const target = {
      activityId: a.id,
      organizationId: a.organizationId,
      organizationName: '合成演训队',
      statusCode: 'draft',
      title: a.title,
      visibilityCode: 'internal',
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
    try {
      const client = mount(path);
      fireEvent.click(await screen.findByRole('button', { name: '核对并发布' }));
      expect(readTarget).toHaveBeenCalledWith(id);
      expect(broad).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: '提交发布审核' })).toBeNull();
      expect(preview).not.toHaveBeenCalled();
      const review = await screen.findByRole('button', { name: '核对发布范围' });
      fireEvent.click(review);
      fireEvent.click(review);
      expect(confirm).not.toHaveBeenCalled();
      if (scenario === 'wrong-preview') {
        expect(await screen.findByText(/活动已变化，请关闭后重新核对/)).toBeVisible();
        expect(screen.queryByRole('button', { name: '确认直接发布' })).toBeNull();
        expectPrivate(client);
      } else {
        const publish = await screen.findByRole('button', { name: '确认直接发布' });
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
  ['已送审', 'act-08'],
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
