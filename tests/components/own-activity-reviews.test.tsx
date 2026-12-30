import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import type { AppMyPendingActivityPublishReviewDto as Review } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import * as generations from '@/auth/generation';
import { useSession } from '@/auth/session';
import ManageHomePage from '@/features/manage/ManageHomePage';
import ManagedActivityPage from '@/features/manage/ManagedActivityPage';
import MePage from '@/features/me/MePage';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

const received = () => vi.spyOn(api.app, 'AppMyActivityPublishReviewsControllerPending');
const withdrawal = () => vi.spyOn(api.app, 'AppMyActivityPublishReviewsControllerWithdraw');
const unnumbered = () => vi.spyOn(api.app, 'AppManagedActivitiesControllerWithdrawPublishReview');
const entry = '/manage?listStatus=review';
const initial: Review = {
  id: 'application-01',
  activityId: 'training-01',
  requestType: 'initial',
  requestVersion: 2,
  title: '周末绳索训练',
  submittedAt: '2026-12-30T01:21:30.000Z',
};
const change: Review = {
  id: 'application-02',
  activityId: 'training-02',
  requestType: 'change',
  requestVersion: 3,
  title: '梧桐山夜巡备勤',
  submittedAt: '2026-12-30T01:22:30.000Z',
};

function page(items: Review[], number = 1, total = items.length) {
  return { code: 0, message: 'ok', data: { items, page: number, pageSize: 20, total } } as Awaited<
    ReturnType<typeof api.app.AppMyActivityPublishReviewsControllerPending>
  >;
}

function receipt(item: Review) {
  return {
    id: item.id,
    activityId: item.activityId,
    requestType: item.requestType,
    requestVersion: item.requestVersion,
    status: 'withdrawn' as const,
  };
}

function mount(path = entry) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30000 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/me" element={<MePage />} />
          <Route path="/manage" element={<ManageHomePage />} />
          <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}

function open(item: Review = initial) {
  return screen.findByRole('article', { name: item.title || '未提供活动标题' }).then((row) => {
    const show = within(row).getByRole('button', { name: /查看/ });
    show.focus();
    fireEvent.click(show);
    return show;
  });
}
function confirm() {
  return within(screen.getByRole('dialog')).getByRole('button', { name: /确认撤回/ });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});

afterEach(() => {
  cleanup();
  useSettings.setState({ source: 'mock' });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(['/me', entry])(
  '无管理、发起或审核资格的普通队员从 %s 找回本人变更，不查任何活动正文',
  async (path) => {
    await useSession.getState().loginWithPassword('zhoumo', DEMO_PASSWORD);
    expect(useSession.getState().capabilities?.managed.canViewManagedActivities).toBe(false);
    const get = received().mockResolvedValue(page([change]));
    const post = withdrawal();
    const old = unnumbered();
    const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail');
    const list = vi.spyOn(api.app, 'AppManagedActivitiesControllerList');
    mount(path);
    if (path === '/me') {
      const link = screen.getByRole('link', { name: /我送审的活动/ });
      expect(link).toHaveTextContent('仅显示还在审核的发布和变更申请');
      fireEvent.click(link);
    }
    const origin = await open(change);
    expect(get).toHaveBeenCalledExactlyOnceWith({ page: 1, pageSize: 20 });
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText(change.title!)).toBeVisible();
    expect(dialog.getByText('变更申请 · 第 3 版')).toBeVisible();
    expect(dialog.getByText(/09:22/)).toBeVisible();
    expect(dialog.getByText(/已发布的活动保持原样/)).toBeVisible();
    expect(screen.queryByText(/回到「我的草稿」/)).toBeNull();
    expect(document.body).not.toHaveTextContent(/application-|training-|操作号/);
    fireEvent.click(dialog.getByRole('button', { name: '取消' }));
    expect(origin).toHaveFocus();
    expect(detail).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(old).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(await screen.findByRole('link', { name: /我送审的活动/ })).toBeVisible();
  },
);

it('同场旧确认只撤回原号，R1 已退回时重读 R2，不替换、不误报', async () => {
  const first = { ...initial, requestVersion: 1, id: 'application-old' };
  const get = received()
    .mockResolvedValueOnce(page([first]))
    .mockResolvedValue(page([initial]));
  const post = withdrawal().mockRejectedValue(
    new ApiError({ status: 409, code: 20033, message: '旧申请已退回' }),
  );
  const old = unnumbered();
  mount();
  await open(first);
  expect(within(screen.getByRole('dialog')).getByText('发布申请 · 第 1 版')).toBeVisible();
  const send = confirm();
  fireEvent.click(send);
  fireEvent.click(send);
  expect(await screen.findByText('发布申请 · 第 2 版')).toBeVisible();
  expect(get).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledExactlyOnceWith(first.id, { activityId: first.activityId });
  expect(old).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.body).not.toHaveTextContent('已撤回');
  expect(document.body).toHaveTextContent(/已被处理|状态已变|不在审核/);
  expect(screen.getByRole('status')).toHaveFocus();
});

it('待审与已送审共用查单，撤回最后一条后状态可读，确实只写入了这份申请', async () => {
  const get = received();
  const post = withdrawal();
  const old = unnumbered();
  const draft = getDb().activities.find((item) => item.id === 'act-08')!;
  mount('/manage');
  fireEvent.click(screen.getByRole('button', { name: '已送审' }));
  const row = await screen.findByRole('article', { name: draft.title });
  expect(within(row).getByText('发布申请 · 第 1 版')).toBeVisible();
  expect(screen.queryByRole('searchbox')).toBeNull();
  fireEvent.click(within(row).getByRole('button', { name: /查看/ }));
  expect(screen.getByRole('dialog')).toHaveFocus();
  expect(screen.getByText(/回到「我的草稿」/)).toBeVisible();
  fireEvent.click(confirm());
  expect(await screen.findByText(/已撤回/)).toBeVisible();
  expect(await screen.findByText('没有审核中的申请')).toBeVisible();
  expect(document.body).not.toHaveTextContent('发布和变更送审后，可以在这里查看');
  expect(draft.publishReview?.status).toBe('withdrawn');
  expect(draft.statusCode).toBe('draft');
  expect(post).toHaveBeenCalledExactlyOnceWith(draft.publishReview!.requestId, { activityId: draft.id });
  expect(get).toHaveBeenCalledTimes(2);
  expect(old).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '我的草稿' }));
  expect(await screen.findByRole('article', { name: draft.title })).toBeVisible();
});

it('撤回变更的回执和空清单都核对后，仍说明已发布活动保持不变', async () => {
  received()
    .mockResolvedValueOnce(page([change]))
    .mockResolvedValue(page([]));
  const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(change) });
  mount();
  await open(change);
  fireEvent.click(confirm());
  expect(await screen.findByText('已撤回')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent('已发布的活动保持不变');
  expect(screen.getByText('没有审核中的申请')).toBeVisible();
  expect(document.body).not.toHaveTextContent('发布和变更送审后，可以在这里查看');
  expect(post).toHaveBeenCalledExactlyOnceWith(change.id, { activityId: change.activityId });
});

it('原管理详情的撤回响应丢失，只有待核提示，不把刷新后的草稿当作本次撤回的回执', async () => {
  const send = api.app.AppMyActivityPublishReviewsControllerWithdraw;
  const post = withdrawal().mockImplementation(async (id, body) => {
    await send(id, body);
    throw new ApiError({ status: 0, code: -1, message: '回执中断' });
  });
  mount('/manage/activities/act-08');
  fireEvent.click(await screen.findByRole('button', { name: '撤回申请' }));
  fireEvent.click(confirm());
  expect(await screen.findByText('未能确认撤回结果')).toBeVisible();
  await screen.findByRole('button', { name: '编辑活动' });
  expect(getDb().activities.find((a) => a.id === 'act-08')?.publishReview?.status).toBe('withdrawn');
  expect(post).toHaveBeenCalledOnce();
  expect(document.body).not.toHaveTextContent('已撤回');
  expect(document.body).toHaveTextContent('这版已不在审核中，需要时请向审核人核实');
});

it.each([
  [403, 40300, '当前身份无权查看这些申请'],
  [404, 40400, '当前服务暂不支持按申请查找和撤回'],
] as const)('在原活动详情撤回被拒，焦点回到原因，拒绝码 %s', async (status, code, message) => {
  const read = received();
  const post = withdrawal().mockRejectedValue(new ApiError({ status, code, message: '拒绝' }));
  const client = mount('/manage/activities/act-08');
  fireEvent.click(await screen.findByRole('button', { name: '撤回申请' }));
  fireEvent.click(confirm());
  await screen.findByText(message);
  await waitFor(() => expect(document.activeElement).toContainElement(screen.getByText(message)));
  expect(document.activeElement).not.toBe(document.body);
  expect(screen.queryByRole('button', { name: '撤回申请' })).toBeNull();
  if (status === 403) {
    read.mockRejectedValue(new ApiError({ status, code, message: '读取也被拒绝' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新进度' })).toBeEnabled());
    await act(async () => {
      await client.refetchQueries({ queryKey: ['my', 'activity-publish-reviews'] });
    });
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent(message);
  }
  expect(post).toHaveBeenCalledOnce();
  expect(screen.getByRole('link', { name: '我送审的活动' })).toHaveAttribute(
    'href',
    '/me?tab=activity-reviews',
  );
});

it.each([
  ['只有 HTTP 成功', undefined],
  ['空数据', {}],
  ['错号', { ...receipt(initial), id: 'other-review' }],
  ['错场', { ...receipt(initial), activityId: 'other-activity' }],
  ['错类型', { ...receipt(initial), requestType: 'change' }],
  ['错版', { ...receipt(initial), requestVersion: 3 }],
  ['缺版', { ...receipt(initial), requestVersion: undefined }],
  ['错状态', { ...receipt(initial), status: 'approved' }],
  ['无回执', null],
] as const)('%s时列表已空也不能声称撤回成功', async (_reason, data) => {
  const get = received()
    .mockResolvedValueOnce(page([initial]))
    .mockResolvedValue(page([]));
  const post = withdrawal();
  if (data === null) post.mockRejectedValue(new ApiError({ status: 0, code: -1, message: '模拟中断' }));
  else
    post.mockResolvedValue({ code: 0, message: 'ok', data } as Awaited<
      ReturnType<typeof api.app.AppMyActivityPublishReviewsControllerWithdraw>
    >);
  mount();
  await open();
  fireEvent.click(confirm());
  expect(await screen.findByText(/未能确认撤回结果/)).toBeVisible();
  expect(document.body).not.toHaveTextContent('已撤回');
  expect(document.body).toHaveTextContent('这版已不在审核中，需要时请向审核人核实');
  expect(document.body).not.toHaveTextContent('无法确认处理结果');
  expect(get).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledExactlyOnceWith(initial.id, { activityId: initial.activityId });
  fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
  expect(post).toHaveBeenCalledOnce();
  expect(document.body).not.toHaveTextContent('已撤回');
});

it('回执看似相符但相同申请仍在，保留待核，不能靠重连重发', async () => {
  const get = received().mockResolvedValue(page([initial]));
  const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(initial) });
  mount();
  await open();
  fireEvent.click(confirm());
  expect(await screen.findByText(/未能确认撤回结果/)).toBeVisible();
  fireEvent.offline(window);
  expect(document.body).toHaveTextContent(/未能确认撤回结果/);
  fireEvent.online(window);
  await waitFor(() => expect(get.mock.calls.length).toBeGreaterThanOrEqual(2));
  expect(document.body).toHaveTextContent(/未能确认撤回结果/);
  expect(post).toHaveBeenCalledOnce();
});

it('旧服务、读取失败和空名单各有退路，不能退回无号撤回', async () => {
  const get = received()
    .mockRejectedValueOnce(new ApiError({ status: 404, code: 40400, message: '不存在' }))
    .mockRejectedValueOnce(new ApiError({ status: 503, code: 50300, message: '未完成' }))
    .mockResolvedValue(page([]));
  const old = unnumbered();
  mount(entry);
  expect(await screen.findByText(/暂不支持/)).toBeVisible();
  expect(screen.queryByText('没有审核中的申请')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
  expect(await screen.findByText(/未能读取|暂时读不到/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
  expect(await screen.findByText('没有审核中的申请')).toBeVisible();
  expect(get).toHaveBeenCalledTimes(3);
  expect(old).not.toHaveBeenCalled();
});

it('列表重读无权限时清空数据和焦点，不再显示旧标题', async () => {
  received()
    .mockResolvedValueOnce(page([initial]))
    .mockRejectedValue(new ApiError({ status: 403, code: 40300, message: '无权' }));
  const client = mount();
  await open();
  fireEvent.keyDown(window, { key: 'Escape' });
  fireEvent.click(screen.getByRole('button', { name: '刷新申请' }));
  expect(await screen.findByText(/无权|没有权限/)).toBeVisible();
  expect(screen.queryByRole('article')).toBeNull();
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain(initial.title);
  expect(document.activeElement).not.toBe(document.body);
});

it('换绑后原身份的回执和列表不能写入新队员页面', async () => {
  const get = received()
    .mockResolvedValueOnce(page([initial]))
    .mockResolvedValue(page([change]));
  type Response = Awaited<ReturnType<typeof api.app.AppMyActivityPublishReviewsControllerWithdraw>>;
  const done = deferred<Response>();
  const post = withdrawal().mockReturnValue(done.promise);
  mount();
  await open();
  fireEvent.click(confirm());
  await waitFor(() => expect(post).toHaveBeenCalledOnce());
  act(() => useSession.setState(({ me }) => ({ me: { ...me!, memberId: 'm-02' } })));
  await screen.findByRole('article', { name: change.title! });
  await act(async () => done.resolve({ code: 0, message: 'ok', data: receipt(initial) }));
  expect(document.body).not.toHaveTextContent(initial.title!);
  expect(document.body).not.toHaveTextContent(/已撤回|撤回结果/);
  expect(get).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledOnce();
});

it('两场同名活动能按版本与时间核对，末页刷新和新单不能令确认漂移', async () => {
  const items = Array.from({ length: 20 }, (_, i) => ({
    ...initial,
    id: 'old-review-' + i,
    activityId: 'event-00' + i,
    title: '训练第' + i + '组',
  }));
  items[0] = { ...initial, title: initial.title! };
  const last = { ...change, title: initial.title };
  const get = received()
    .mockResolvedValueOnce(page(items, 1, 21))
    .mockResolvedValueOnce(page([last], 2, 21))
    .mockResolvedValue(page(items));
  const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(last) });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /加载更多/ }));
  expect(await screen.findByText('变更申请 · 第 3 版')).toBeVisible();
  const same = screen.getAllByRole('article', { name: initial.title! });
  expect(same).toHaveLength(2);
  fireEvent.click(within(same[1]).getByRole('button', { name: /查看/ }));
  expect(within(screen.getByRole('dialog')).getByText('变更申请 · 第 3 版')).toBeVisible();
  fireEvent.click(confirm());
  await screen.findByText(/已撤回/);
  expect(get.mock.calls.map(([q]) => q)).toEqual([
    { page: 1, pageSize: 20 },
    { page: 2, pageSize: 20 },
    { page: 1, pageSize: 20 },
  ]);
  expect(post).toHaveBeenCalledExactlyOnceWith(change.id, { activityId: change.activityId });
  expect(screen.getByRole('status')).toHaveFocus();
  expect(screen.getAllByRole('article', { name: initial.title! })).toHaveLength(1);
});

it('缺标题且无法区分，不能显示编号、代猜活动或发出请求', async () => {
  const empty = { ...initial, title: null };
  received().mockResolvedValue(page([empty, { ...empty, id: change.id, activityId: change.activityId }]));
  const post = withdrawal();
  mount();
  expect(await screen.findAllByText('未提供活动标题')).toHaveLength(2);
  expect(document.body).toHaveTextContent(/无法区分/);
  expect(screen.queryByRole('button', { name: /确认撤回/ })).toBeNull();
  expect(within(screen.getAllByRole('article')[0]).queryByRole('button', { name: /查看/ })).toBeNull();
  expect(post).not.toHaveBeenCalled();
  expect(document.body).not.toHaveTextContent(/application-|training-/);
});

it.each([false, true])('末页撤回无回执，按已核实的范围说明，原申请移到前页 %s', async (moved) => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...initial,
    id: 'pending-request-' + i,
    activityId: 'training-day-' + i,
    title: '另一场训练' + i,
  }));
  const get = received()
    .mockResolvedValueOnce(page(rows, 1, 21))
    .mockResolvedValueOnce(page([initial], 2, 21))
    .mockResolvedValueOnce(moved ? page([...rows.slice(1), initial]) : page(rows, 1, 21))
    .mockResolvedValue(page([initial], 2, 21));
  const post = withdrawal().mockRejectedValue(new ApiError({ status: 0, code: -1, message: '中断' }));
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /加载更多/ }));
  await open();
  fireEvent.click(confirm());
  await screen.findByText('未能确认撤回结果');
  expect(get.mock.calls.map(([q]) => q?.page)).toEqual([1, 2, 1]);
  expect(document.body).not.toHaveTextContent(/已撤回|已不在待审清单|已不在审核中/);
  if (!moved) {
    expect(screen.getByText(/请继续加载/)).toBeVisible();
    expect(screen.queryByRole('article', { name: initial.title! })).toBeNull();
    expect(screen.getByRole('button', { name: /加载更多/ })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '继续加载' }));
  } else {
    fireEvent.click(screen.getByRole('button', { name: '定位这份申请' }));
  }
  await screen.findByText(/这份申请目前仍在审核中/);
  expect(screen.getByRole('heading', { name: initial.title! })).toHaveFocus();
  expect(get.mock.calls.map(([q]) => q?.page)).toEqual(moved ? [1, 2, 1] : [1, 2, 1, 2]);
  expect(screen.getByRole('article', { name: initial.title! })).toBeVisible();
  expect(post).toHaveBeenCalledExactlyOnceWith(initial.id, { activityId: initial.activityId });
  expect(document.body).not.toHaveTextContent(/已撤回|已不在待审清单|已不在审核中/);
});

it.each([
  ['原单已换', { ...initial, id: 'new-review', requestVersion: 3 }],
  ['同号版本矛盾', { ...initial, requestVersion: 3 }],
  ['同号标题矛盾', { ...initial, title: '另一份申请' }],
] as const)('开窗后%s，禁用原确认。取消不能把焦点移给别的申请', async (_reason, replacement) => {
  received()
    .mockResolvedValueOnce(page([initial]))
    .mockResolvedValue(page([replacement]));
  const post = withdrawal();
  mount();
  const previous = await open();
  fireEvent(document, new Event('visibilitychange'));
  await screen.findByText(/这份申请有变化/);
  expect(confirm()).toBeDisabled();
  fireEvent.click(confirm());
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(previous).not.toHaveFocus();
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement).toHaveTextContent('仅显示还在审核的发布和变更申请');
  expect(post).not.toHaveBeenCalled();
});

it('开窗后仅顺序变化，取消仍回到同一份申请', async () => {
  received()
    .mockResolvedValueOnce(page([initial, change]))
    .mockResolvedValue(page([change, initial]));
  const post = withdrawal();
  mount();
  const previous = await open();
  fireEvent(document, new Event('visibilitychange'));
  await waitFor(() => expect(screen.getAllByRole('article')[0]).toHaveAccessibleName(change.title!));
  expect(confirm()).toBeEnabled();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
  expect(previous).toHaveFocus();
  expect(post).not.toHaveBeenCalled();
});

const lostAccess = new ApiError({ status: 403, code: 40300, message: '当前身份无权' });
it('开窗后读回失权必须丢弃选择，重新获取数据也不能重新弹出旧申请', async () => {
  const get = received()
    .mockResolvedValueOnce(page([initial]))
    .mockRejectedValueOnce(lostAccess)
    .mockResolvedValue(page([change]));
  const client = mount();
  await open();
  fireEvent(document, new Event('visibilitychange'));
  await screen.findByText(/当前身份无权/);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.body).not.toHaveTextContent(initial.title!);
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain(initial.title);
  fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
  await screen.findByRole('article', { name: change.title! });
  expect(get).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.body).not.toHaveTextContent(initial.title!);
});

it('撤回时失权，只读回本人清单，清除选择与数据后焦点留在无权限说明', async () => {
  const get = received()
    .mockResolvedValueOnce(page([initial]))
    .mockRejectedValue(lostAccess);
  const post = withdrawal().mockRejectedValue(lostAccess);
  const client = mount();
  await open();
  fireEvent.click(confirm());
  const message = await screen.findByText(/当前身份无权/);
  expect(message).toBeVisible();
  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement).toContainElement(message);
  expect(document.body).not.toHaveTextContent(initial.title!);
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain(initial.title);
  expect(get).toHaveBeenCalledTimes(2);
  expect(post).toHaveBeenCalledOnce();
});

it('主动加载时焦点移到其它位置，下一页迟到不能抢回来', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...initial,
    id: 'pending-request-' + i,
    activityId: 'training-day-' + i,
    title: '另一场训练' + i,
  }));
  const next = deferred<ReturnType<typeof page>>();
  const get = received()
    .mockResolvedValueOnce(page(rows, 1, 21))
    .mockReturnValue(next.promise);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /加载更多/ }));
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  const first = screen.getByRole('heading', { name: '另一场训练0' });
  first.focus();
  await act(async () => next.resolve(page([initial], 2, 21)));
  await screen.findByRole('heading', { name: initial.title! });
  expect(first).toHaveFocus();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('刷新连按的原触点不能吸附到底栏，换位置和主动键盘操作仍可用', async () => {
  const get = received().mockResolvedValue(page([initial]));
  const post = withdrawal();
  mount('/me?tab=activity-reviews');
  const row = await screen.findByRole('article', { name: initial.title! });
  const refresh = screen.getByRole('button', { name: '刷新申请' });
  vi.spyOn(refresh, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 530, 328, 44));
  fireEvent.click(refresh, { detail: 1, clientX: 180, clientY: 573 });
  const touch = (clientY: number) =>
    fireEvent.touchEnd(row, { cancelable: true, touches: [], changedTouches: [{ clientX: 180, clientY }] });
  expect(touch(573)).toBe(false);
  expect(touch(590)).toBe(true);
  fireEvent.keyDown(row, { key: 'Tab' });
  expect(touch(573)).toBe(true);
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await open();
  expect(confirm()).toBeEnabled();
  expect(post).not.toHaveBeenCalled();
});

// 真实传输层、H5 登录与续期。浏览器存储、Web Lock 和网络边界只用本用例的合成数据。
it.each([
  '读取',
  '撤回',
  '续期时换绑',
  '重新核实失败',
  '回执后读取',
  '先重读本人',
  '写入时重读本人',
  '其他读取续期后已核实',
  '确认前续期后重新核实',
  '确认前续期后原单已变',
  '其他读取续期尚未核实',
  '写入中并行续期',
] as const)('本人申请与登录状态 · %s。读取可以续办，撤回须由本人明确确认', async (stage) => {
  let generation = '';
  vi.spyOn(generations, 'readGeneration').mockImplementation(async () => generation);
  vi.spyOn(generations, 'writeGeneration').mockImplementation(async (value) => {
    generation = value;
  });
  vi.stubGlobal('navigator', {
    ...navigator,
    onLine: true,
    locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
  });
  const db = getDb();
  const renew = '/api/auth/v1/h5/refresh';
  const mine = '/api/app/v1/my/activity-publish-reviews';
  let renewed = 0;
  let checked = 0;
  let applied = false;
  let reads = 0;
  let background = false;
  const inFlight = deferred<void>();
  const shouldApply = [
    '先重读本人',
    '写入时重读本人',
    '其他读取续期后已核实',
    '确认前续期后重新核实',
    '回执后读取',
  ].includes(stage);
  const unchanged = stage === '先重读本人' || stage === '写入时重读本人';
  const posts: { path: string; body: unknown }[] = [];
  const expired = () => Response.json({ code: 40100 }, { status: 401 });
  const success = (data: unknown) => Response.json({ code: 0, message: 'ok', data });
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const { pathname: path, searchParams } = new URL(input);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    if (path === renew) {
      renewed++;
      if (stage === '续期时换绑') {
        db.users.find((u) => u.id === 'u-02')!.memberId = null;
        db.users.find((u) => u.id === 'u-01')!.memberId = 'm-02';
      }
    }
    if (background && path === '/api/app/v1/me' && !renewed && !unchanged) return expired();
    if (path === '/api/app/v1/me' && (renewed || background)) {
      checked++;
      if (stage === '重新核实失败' && checked === 1) return Response.json({ code: 50300 }, { status: 503 });
    }
    if (path === mine + '/pending') {
      reads++;
      if ((stage === '读取' && reads === 1) || (stage === '回执后读取' && reads === 2)) return expired();
      if (renewed && stage === '确认前续期后原单已变') {
        return success(page([{ ...initial, id: 'replaced', requestVersion: 3 }]).data);
      }
      return success(page(applied || (renewed && stage === '续期时换绑') ? [] : [initial]).data);
    }
    if (path.endsWith('/withdraw')) {
      posts.push({ path, body });
      if (stage === '写入时重读本人' || stage === '写入中并行续期') await inFlight.promise;
      if (!shouldApply && posts.length === 1) return expired();
      applied = true;
      return success(receipt(initial));
    }
    return success(
      (await dispatch({ method: init.method!, path, body, query: Object.fromEntries(searchParams) })).data,
    );
  });
  useSettings.setState({ source: 'real', baseUrl: '', sessionMode: 'h5' });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
  mount('/me?tab=activity-reviews');
  await open();
  if (stage === '读取') {
    expect(reads).toBe(2);
    expect(posts).toHaveLength(0);
  } else {
    if (stage === '确认前续期后重新核实' || stage === '确认前续期后原单已变') {
      await act(async () => useSession.getState().reloadIdentity());
      background = true;
      await act(async () => api.app.AppMeControllerGetMe());
      await waitFor(() => expect(reads).toBe(2));
      expect(renewed).toBe(1);
      await waitFor(() => expect(checked).toBeGreaterThanOrEqual(2));
      expect(posts).toEqual([]);
      if (stage === '确认前续期后原单已变') {
        await screen.findByText(/这份申请有变化/);
        expect(confirm()).toBeDisabled();
        fireEvent.click(confirm());
        expect(posts).toEqual([]);
        return;
      }
      await waitFor(() => expect(confirm()).toBeEnabled());
    }
    if (stage === '先重读本人' || stage === '其他读取续期后已核实' || stage === '其他读取续期尚未核实') {
      background = true;
      // 先让并行的普通读取完成续期。由旧会话启动的资料读取不算新的身份核实。
      if (!unchanged) await api.app.AppMeControllerGetMe();
      if (stage !== '其他读取续期尚未核实') await act(async () => useSession.getState().reloadIdentity());
    }
    fireEvent.click(confirm());
    if (stage === '写入时重读本人' || stage === '写入中并行续期') {
      await waitFor(() => expect(posts).toHaveLength(1));
      background = true;
      if (!unchanged) await api.app.AppMeControllerGetMe();
      await act(async () => useSession.getState().reloadIdentity());
      inFlight.resolve();
    }
    if (stage === '其他读取续期尚未核实') {
      expect(await screen.findByText('本次撤回未发送')).toBeVisible();
      expect(document.body).not.toHaveTextContent(/已撤回|未能确认撤回结果/);
      expect(posts).toEqual([]);
      expect(renewed).toBe(1);
      return;
    }
    if (shouldApply) {
      expect(await screen.findByText('已撤回')).toBeVisible();
    } else if (stage === '续期时换绑') {
      await screen.findByText('没有审核中的申请');
      expect(useSession.getState().me?.memberId).toBe('m-02');
      expect(document.body).not.toHaveTextContent(initial.title!);
      expect(document.body).not.toHaveTextContent(/已撤回|未能确认撤回结果/);
    } else {
      if (stage === '重新核实失败') {
        expect(await screen.findByText(/暂时无法核实当前身份/)).toBeVisible();
        expect(document.body).not.toHaveTextContent(initial.title!);
        fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
      }
      await screen.findByText(/这份申请目前仍在审核中/);
      expect(screen.getByText('未能确认撤回结果')).toBeVisible();
      expect(document.body).not.toHaveTextContent('已撤回');
    }
    expect(checked).toBeGreaterThanOrEqual(1);
    expect(posts).toEqual([
      { path: mine + '/' + initial.id + '/withdraw', body: { activityId: initial.activityId } },
    ]);
    expect(applied).toBe(shouldApply);
  }
  expect(renewed).toBe(unchanged ? 0 : 1);
});
