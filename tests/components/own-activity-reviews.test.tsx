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

function page(items: Review[], number = 1, total = items.length, pageSize = 20) {
  return { code: 0, message: 'ok', data: { items, page: number, pageSize, total } } as Awaited<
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
  const draft = getDb().activities.find((item) => item.id === 'act-08-uav')!;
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

it('撤回后原触点的第二下不打开下层编辑，主动移到编辑键仍可使用', async () => {
  const send = api.app.AppMyActivityPublishReviewsControllerWithdraw;
  const post = withdrawal().mockImplementation(async (id, body) => {
    await send(id, body);
    throw new ApiError({ status: 0, code: -1, message: '回执中断' });
  });
  mount('/manage/activities/act-08-uav');
  fireEvent.click(await screen.findByRole('button', { name: '撤回申请' }));
  const point = { clientX: 106, clientY: 416 };
  fireEvent.click(confirm(), { detail: 1, ...point });
  await screen.findByText('未能确认撤回结果');
  const edit = await screen.findByRole('button', { name: '编辑活动' });
  expect(edit).toBeEnabled();
  expect(fireEvent.touchEnd(edit, { cancelable: true, touches: [], changedTouches: [point] })).toBe(false);
  expect(fireEvent.mouseDown(edit, { detail: 1, ...point })).toBe(false);
  fireEvent.click(edit, { detail: 1, ...point });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByRole('status')).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Tab' });
  edit.focus();
  fireEvent.click(edit);
  await screen.findByRole('dialog', { name: '编辑基本信息' });
  expect(post).toHaveBeenCalledOnce();
});

it('原管理详情的撤回响应丢失，只有待核提示，不把刷新后的草稿当作本次撤回的回执', async () => {
  const send = api.app.AppMyActivityPublishReviewsControllerWithdraw;
  const post = withdrawal().mockImplementation(async (id, body) => {
    await send(id, body);
    throw new ApiError({ status: 0, code: -1, message: '回执中断' });
  });
  mount('/manage/activities/act-08-uav');
  fireEvent.click(await screen.findByRole('button', { name: '撤回申请' }));
  fireEvent.click(confirm());
  expect(await screen.findByText('未能确认撤回结果')).toBeVisible();
  await screen.findByRole('button', { name: '编辑活动' });
  expect(getDb().activities.find((a) => a.id === 'act-08-uav')?.publishReview?.status).toBe('withdrawn');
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
  const client = mount('/manage/activities/act-08-uav');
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

it.each([entry, '/me?tab=activity-reviews'])(
  '完整回执后 503，在 %s 重读能核对原版，不会再次撤回',
  async (path) => {
    const get = received()
      .mockResolvedValueOnce(page([change]))
      .mockRejectedValueOnce(new ApiError({ status: 503, code: 50300, message: '读取中断' }))
      .mockResolvedValue(page([]));
    const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(change) });
    mount(path);
    await open(change);
    fireEvent.click(confirm());
    await screen.findByText(/暂时读不到送审申请/);
    expect(screen.getByRole('status')).toHaveTextContent('已收到撤回回执');
    expect(document.body).not.toHaveTextContent(/已撤回|重新查看这一版/);
    fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
    expect(await screen.findByText('已撤回')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('已发布的活动保持不变');
    expect(get).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenCalledExactlyOnceWith(change.id, { activityId: change.activityId });
  },
);

it('完整回执后断网暂停查单，恢复只重读，不拿写前的缓存当作矛盾证据', async () => {
  const read = deferred<ReturnType<typeof page>>();
  const get = received()
    .mockResolvedValueOnce(page([initial]))
    .mockReturnValueOnce(read.promise)
    .mockResolvedValue(page([]));
  const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(initial) });
  mount();
  await open();
  fireEvent.click(confirm());
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  fireEvent.offline(window);
  try {
    await screen.findByText(/网络已断开/);
    expect(screen.getByRole('status')).toHaveTextContent('已收到撤回回执');
    expect(document.body).not.toHaveTextContent(/清单仍显示|已撤回|重新查看这一版/);
    expect(screen.queryByRole('button', { name: /查看 周末/ })).toBeNull();
  } finally {
    fireEvent.online(window);
  }
  expect(await screen.findByText('已撤回')).toBeVisible();
  await act(async () => read.resolve(page([initial])));
  expect(screen.getByText('已撤回')).toBeVisible();
  expect(screen.queryByRole('article')).toBeNull();
  expect(get).toHaveBeenCalledTimes(3);
  expect(post).toHaveBeenCalledOnce();
});

it.each([initial, { ...initial, requestVersion: 3 }, { ...initial, activityId: change.activityId }])(
  '原号仍列在清单中，不能再次撤回或把回执带到别的版本或场次 %o',
  async (stale) => {
    const newer = { ...initial, id: 'application-new', requestVersion: 3 };
    const get = received()
      .mockResolvedValueOnce(page([initial]))
      .mockResolvedValueOnce(page([stale]))
      .mockResolvedValue(page([newer]));
    const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(initial) });
    mount();
    await open();
    fireEvent.click(confirm());
    expect(await screen.findByText('未能确认撤回结果')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('已收到撤回回执');
    expect(document.body).not.toHaveTextContent(/已撤回|请重新查看这一版/);
    expect(within(screen.getByRole('article')).queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
    await screen.findByText('已撤回');
    expect(screen.getByRole('status')).toHaveTextContent('第 2 版');
    await open(newer);
    expect(screen.getByRole('dialog')).toHaveTextContent('第 3 版');
    expect(confirm()).toBeEnabled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
    expect(get).toHaveBeenCalledTimes(3);
    expect(post).toHaveBeenCalledExactlyOnceWith(initial.id, { activityId: initial.activityId });
  },
);

it('新读取仅有第一页时不确认，第二页同号仍阻止重复撤回，完整重读一致后才确认', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    ...initial,
    id: 'request-' + i,
    activityId: 'activity-' + i,
    title: '演练组' + i,
  }));
  const get = received()
    .mockResolvedValueOnce(page([initial]))
    .mockResolvedValueOnce(page(rows, 1, 21))
    .mockResolvedValueOnce(page([initial], 2, 21))
    .mockResolvedValue(page(rows));
  const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(initial) });
  mount();
  await open();
  fireEvent.click(confirm());
  fireEvent.click(await screen.findByRole('button', { name: '继续加载' }));
  await screen.findByRole('article', { name: initial.title! });
  expect(document.body).not.toHaveTextContent(/请重新查看这一版|已撤回/);
  expect(screen.getByRole('status')).toHaveTextContent(/已收到撤回回执.*清单仍显示/);
  expect(screen.queryByRole('button', { name: /查看 周末/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
  await screen.findByText('已撤回');
  expect(get.mock.calls.map(([q]) => q?.page)).toEqual([1, 1, 2, 1]);
  expect(post).toHaveBeenCalledOnce();
});

it('原活动详情有完整回执但重查中断时，详情已回到草稿仍能读回核对', async () => {
  const pending = api.app.AppMyActivityPublishReviewsControllerPending;
  const get = received()
    .mockImplementationOnce(pending)
    .mockRejectedValueOnce(new ApiError({ status: 503, code: 50300, message: '读取中断' }));
  const post = withdrawal();
  mount('/manage/activities/act-08-uav');
  fireEvent.click(await screen.findByRole('button', { name: '撤回申请' }));
  fireEvent.click(confirm());
  expect(await screen.findByRole('button', { name: '编辑活动' })).toBeDisabled();
  expect(await screen.findByText('已收到撤回回执')).toBeVisible();
  expect(document.body).not.toHaveTextContent('已撤回');
  fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
  expect(await screen.findByText('已撤回')).toBeVisible();
  expect(get).toHaveBeenCalledTimes(3);
  expect(post).toHaveBeenCalledOnce();
});

it('旧详情的原单读回矛盾或连续中断，不可编辑或送审，重新核对后可主动编辑', async () => {
  const read = api.app.AppMyActivityPublishReviewsControllerPending;
  const prior = await read({ page: 1, pageSize: 20 });
  const get = received()
    .mockResolvedValueOnce(prior)
    .mockResolvedValueOnce(prior)
    .mockRejectedValueOnce(new ApiError({ status: 503, code: 50300, message: '读取失败' }))
    .mockRejectedValueOnce(new ApiError({ status: 503, code: 50300, message: '读取失败' }));
  const post = withdrawal();
  const edit = vi.spyOn(api.app, 'AppManagedActivitiesControllerUpdate');
  const submit = vi.spyOn(api.app, 'AppManagedActivitiesControllerCreatePublishReview');
  mount('/manage/activities/act-08-uav');
  fireEvent.click(await screen.findByRole('button', { name: '撤回申请' }));
  fireEvent.click(confirm());
  await screen.findByText(/清单仍显示/);
  for (let i = 0; i < 3; i++) {
    const button = await screen.findByRole('button', { name: '编辑活动' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: '提交发布审核' })).toBeNull();
    const recheck = screen.getByRole('button', { name: '重新核对' });
    await waitFor(() => expect(recheck).toBeEnabled());
    fireEvent.click(recheck);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(i + 3));
    if (i < 2) await screen.findByText(/暂时读不到最新清单/);
  }
  expect(await screen.findByText('已撤回')).toBeVisible();
  const active = screen.getByRole('button', { name: '编辑活动' });
  await waitFor(() => expect(active).toBeEnabled());
  fireEvent.click(active);
  await screen.findByRole('dialog', { name: '编辑基本信息' });
  expect(post).toHaveBeenCalledOnce();
  expect(edit).not.toHaveBeenCalled();
  expect(submit).not.toHaveBeenCalled();
});

it('已收到完整回执，随后读回被拒即清除本人回执和申请，恢复读取不会复活提示', async () => {
  received()
    .mockResolvedValueOnce(page([initial]))
    .mockRejectedValueOnce(lostAccess)
    .mockResolvedValue(page([]));
  const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(initial) });
  const client = mount();
  await open();
  fireEvent.click(confirm());
  await screen.findByText(/当前身份无权/);
  expect(document.body).not.toHaveTextContent(/已撤回|撤回回执|周末绳索训练/);
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain(initial.id);
  fireEvent.click(screen.getByRole('button', { name: '重新读取' }));
  await screen.findByText('没有审核中的申请');
  expect(document.body).not.toHaveTextContent(/已撤回|撤回回执|周末绳索训练/);
  expect(post).toHaveBeenCalledOnce();
});

it('完整回执读回一致后又收到旧页，不让相同编号重新变成可撤，另办一笔也不清除第一笔', async () => {
  const other = { ...initial, id: 'application-new', requestVersion: 3 };
  received()
    .mockResolvedValueOnce(page([initial]))
    .mockResolvedValueOnce(page([]))
    .mockResolvedValueOnce(page([initial, other]))
    .mockResolvedValueOnce(page([initial]))
    .mockResolvedValue(page([]));
  const post = withdrawal()
    .mockResolvedValueOnce({ code: 0, message: 'ok', data: receipt(initial) })
    .mockResolvedValueOnce({ code: 0, message: 'ok', data: receipt(other) });
  mount();
  await open();
  fireEvent.click(confirm());
  await screen.findByText('已撤回');
  fireEvent.click(screen.getByRole('button', { name: '刷新申请' }));
  await screen.findByText('未能确认撤回结果');
  const [prior, newer] = screen.getAllByRole('article');
  expect(within(prior).queryByRole('button')).toBeNull();
  expect(prior).toHaveTextContent('回执待核');
  fireEvent.click(within(newer).getByRole('button', { name: /查看/ }));
  expect(screen.getByRole('dialog')).toHaveTextContent('第 3 版');
  fireEvent.click(confirm());
  await screen.findByText('已撤回');
  expect(screen.getByText('已撤回').parentElement).toHaveTextContent('第 3 版');
  expect(screen.getByRole('article')).toHaveTextContent('回执待核');
  expect(within(screen.getByRole('article')).queryByRole('button')).toBeNull();
  expect(document.body).toHaveTextContent(/清单仍显示/);
  fireEvent.click(screen.getByRole('button', { name: '刷新申请' }));
  await screen.findByText('没有审核中的申请');
  expect(document.body).not.toHaveTextContent('回执待核');
  expect(post.mock.calls).toEqual([
    [initial.id, { activityId: initial.activityId }],
    [other.id, { activityId: other.activityId }],
  ]);
});

it('同一登录从草稿重进已送审，持有回执的旧号仍不可撤，换绑立即隐藏', async () => {
  received().mockResolvedValue(page([initial]));
  const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(initial) });
  const client = mount();
  await open();
  fireEvent.click(confirm());
  await screen.findByText('未能确认撤回结果');
  fireEvent.click(screen.getByRole('button', { name: '我的草稿' }));
  fireEvent.click(screen.getByRole('button', { name: '已送审' }));
  const row = await screen.findByRole('article', { name: initial.title! });
  expect(within(row).queryByRole('button')).toBeNull();
  expect(row).toHaveTextContent('回执待核');
  received().mockResolvedValue(page([]));
  act(() => useSession.setState(({ me }) => ({ me: { ...me!, memberId: 'm-02' } })));
  await screen.findByText('没有审核中的申请');
  expect(document.body).not.toHaveTextContent(/回执待核|撤回回执|周末绳索训练/);
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain(initial.id);
  expect(post).toHaveBeenCalledOnce();
});

function remainingRows(count: number): Review[] {
  return Array.from({ length: count }, (_, i) => ({
    ...initial,
    title: '演练组' + i,
    id: 'page-review-' + i,
    activityId: 'page-activity-' + i,
    submittedAt: new Date(Date.parse(initial.submittedAt) - i * 1000).toISOString(),
  }));
}

it.each([entry, '/me?tab=activity-reviews'])(
  '从 %s 首读不超过 20 条，确认前识别下一页同秒不相邻的同名活动',
  async (path) => {
    const rows = remainingRows(42);
    rows[17] = initial;
    rows[41] = {
      ...initial,
      id: 'same-name-other',
      activityId: 'training-other',
      submittedAt: '2026-12-30T01:21:30.999Z',
    };
    const get = received()
      .mockResolvedValueOnce(page(rows.slice(0, 20), 1, rows.length))
      .mockResolvedValue(page(rows, 1, rows.length, 100));
    const post = withdrawal();
    mount(path);
    await screen.findByRole('article', { name: initial.title! });
    expect(get).toHaveBeenCalledExactlyOnceWith({ page: 1, pageSize: 20 });
    await open();
    expect(await within(screen.getByRole('dialog')).findByText(/无法区分/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '确认撤回' })).toBeNull();
    expect(get.mock.calls.map(([q]) => q)).toEqual([
      { page: 1, pageSize: 20 },
      { page: 1, pageSize: 100 },
    ]);
    expect(document.body).not.toHaveTextContent(/same-name-other|training-other/);
    expect(post).not.toHaveBeenCalled();
  },
);

it.each([true, false])('核对超过 100 条时仅按需继续，可退出。同一时间和版本 %s', async (same) => {
  const rows = remainingRows(101);
  rows[19] = initial;
  rows[100] = {
    ...initial,
    id: 'other-last',
    activityId: 'activity-last',
    submittedAt: same ? initial.submittedAt : '2026-12-30T01:21:29.000Z',
  };
  const get = received()
    .mockResolvedValueOnce(page(rows.slice(0, 20), 1, rows.length))
    .mockResolvedValueOnce(page(rows.slice(0, 100), 1, rows.length, 100))
    .mockResolvedValueOnce(page(rows.slice(100), 2, rows.length, 100))
    .mockResolvedValue(page(rows.slice(0, 19)));
  const post = withdrawal().mockResolvedValue({ code: 0, message: 'ok', data: receipt(initial) });
  mount();
  await open();
  const next = await screen.findByRole('button', { name: /继续核对/ });
  expect(screen.getByRole('dialog')).toHaveTextContent(/100.*101/);
  expect(get).toHaveBeenCalledTimes(2);
  expect(post).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: '确认撤回' })).toBeNull();
  fireEvent.click(next);
  if (same) {
    expect(await within(screen.getByRole('dialog')).findByText(/无法区分/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '确认撤回' })).toBeNull();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
    expect(post).not.toHaveBeenCalled();
  } else {
    fireEvent.click(await screen.findByRole('button', { name: '确认撤回' }));
    expect(await screen.findByText('已撤回')).toBeVisible();
    expect(post).toHaveBeenCalledExactlyOnceWith(initial.id, { activityId: initial.activityId });
  }
  expect(get.mock.calls[2][0]).toEqual({ page: 2, pageSize: 100 });
});

it('另读时原页顺序改变，不把确认转给另一行', async () => {
  const rows = [initial, ...remainingRows(20)];
  const changed = [rows[1], initial, ...rows.slice(2)];
  received()
    .mockResolvedValueOnce(page(rows.slice(0, 20), 1, 21))
    .mockResolvedValue(page(changed, 1, 21, 100));
  const post = withdrawal();
  mount();
  await open();
  await within(screen.getByRole('dialog')).findByText(/清单有变化/);
  expect(screen.queryByRole('button', { name: '确认撤回' })).toBeNull();
  expect(post).not.toHaveBeenCalled();
});

it('核对未读页时取消，原申请的迟到结果不能确认另一场', async () => {
  const rows = [initial, change, ...remainingRows(20)];
  const pending = deferred<ReturnType<typeof page>>();
  const get = received()
    .mockResolvedValueOnce(page(rows.slice(0, 20), 1, 22))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(page(rows, 1, 22, 100));
  const post = withdrawal();
  mount();
  const button = await open();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button', { name: '确认撤回' })).toBeNull();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
  expect(button).toHaveFocus();
  await open(change);
  await screen.findByRole('button', { name: '确认撤回' });
  await act(async () => pending.resolve(page([], 1, 0, 100)));
  expect(screen.getByRole('dialog')).toHaveTextContent(change.title!);
  expect(confirm()).toBeEnabled();
  expect(post).not.toHaveBeenCalled();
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

it.each([
  ['救援行动', '救援\u200B行动'],
  ['Caf\u00e9', 'Cafe\u0301'],
  ['Caf\u00e9', 'Cafe\u200B\u0301'],
])('第 20、21 份申请显示等价时不撤回，仍按原文展示 %s 和 %s', async (title, other) => {
  const rows = remainingRows(21);
  const selected = { ...initial, title };
  rows[19] = selected;
  rows[20] = {
    ...change,
    requestType: initial.requestType,
    requestVersion: 2,
    submittedAt: initial.submittedAt,
    title: other,
  };
  received()
    .mockResolvedValueOnce(page(rows.slice(0, 20), 1, 21))
    .mockResolvedValue(page(rows, 1, 21, 100));
  const post = withdrawal();
  mount();
  await open(selected);
  const modal = within(screen.getByRole('dialog'));
  expect(await modal.findByText(/无法区分/)).toBeVisible();
  expect(modal.getByRole('heading', { name: title }).textContent).toBe(title);
  expect(modal.queryByRole('button', { name: '确认撤回' })).toBeNull();
  expect(post).not.toHaveBeenCalled();
});

it.each(['id', 'activityId'])('撤回双号 %s 有短号、超长或非法字符时不允许提交', async (key) => {
  const get = received();
  const post = withdrawal();
  for (const value of ['a'.repeat(7), 'b'.repeat(65), 'invalid!']) {
    get.mockResolvedValue(page([{ ...initial, [key]: value }]));
    mount();
    await screen.findByText('暂时读不到送审申请');
    expect(screen.queryByRole('button', { name: /查看/ })).toBeNull();
    cleanup();
  }
  expect(post).not.toHaveBeenCalled();
});

it.each([
  [401, 99999, '这次撤回请求被拒绝'],
  [200, 40100, '这次撤回请求被拒绝'],
  [409, 20033, '申请状态已变化，请重新核对'],
] as const)('原单待核又收到 %s / %s，只读核实两次结果，其他申请独立办理', async (status, code, message) => {
  const get = received().mockResolvedValue(page([initial, change]));
  const me = vi.spyOn(api.app, 'AppMeControllerGetMe');
  const post = withdrawal()
    .mockRejectedValueOnce(new ApiError({ status: 0, code: 0, message: '回执中断' }))
    .mockRejectedValueOnce(new ApiError({ status, code, message: '拒绝' }));
  mount();
  await open();
  fireEvent.click(confirm());
  await screen.findByText('未能确认撤回结果');
  await open();
  expect(within(screen.getByRole('dialog')).getByText(/上次撤回结果仍未确认/)).toBeVisible();
  fireEvent.click(confirm());
  await screen.findByText(message);
  expect(screen.getByText(/上次撤回结果仍未确认/)).toBeVisible();
  expect(screen.getByText(/这份申请目前仍在审核中/)).toBeVisible();
  expect(me).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenCalledTimes(3);
  await open();
  const modal = within(screen.getByRole('dialog'));
  expect(modal.getByText(/上次撤回结果仍未确认/)).toBeVisible();
  expect(modal.getByText(new RegExp(message))).toBeVisible();
  fireEvent.click(modal.getByRole('button', { name: '取消' }));
  await open(change);
  expect(within(screen.getByRole('dialog')).queryByText(/上次撤回/)).toBeNull();
  expect(confirm()).toBeEnabled();
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls).toEqual(Array(2).fill([initial.id, { activityId: initial.activityId }]));
});

it('撤回返回 401 后重读身份未完成不展示旧单，真实读取拒绝后不复活', async () => {
  const denied = new ApiError({ status: 403, code: 40300, message: '失权' });
  const get = received()
    .mockResolvedValueOnce(page([initial]))
    .mockResolvedValueOnce(page([initial]))
    .mockRejectedValue(denied);
  const waitMe = deferred<Awaited<ReturnType<typeof api.app.AppMeControllerGetMe>>>();
  const me = vi.spyOn(api.app, 'AppMeControllerGetMe').mockReturnValueOnce(waitMe.promise);
  const post = withdrawal().mockRejectedValue(new ApiError({ status: 401, code: 99999, message: '拒绝' }));
  mount();
  await open();
  fireEvent.click(confirm());
  await waitFor(() => expect(me).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(initial.title!)).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  waitMe.resolve({ code: 0, message: 'ok', data: useSession.getState().me! });
  await screen.findByText('这次撤回请求被拒绝');
  fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
  await screen.findByText('当前身份无权查看这些申请');
  expect(screen.queryByText(initial.title!)).toBeNull();
  expect(get).toHaveBeenCalledTimes(3);
  expect(post).toHaveBeenCalledTimes(1);
});
