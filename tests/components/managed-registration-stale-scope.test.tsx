import { useState } from 'react';
import { InfiniteQueryObserver, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { authBridge } from '@/api/auth-bridge';
import { toast } from '@/ui';
import ManagedRegistrationsPage from '@/features/manage-people/ManagedRegistrationsPage';

const fixture = vi.hoisted(() => ({
  states: { a: 'pending', b: 'pending' } as Record<string, string>, account: 'owner', extra: false,
  bulkReview: vi.fn(), list: vi.fn(), approve: vi.fn(), reject: vi.fn(), cancel: vi.fn(), reopen: vi.fn(),
}));
vi.mock('@/auth/session', () => ({ useSession: (select: (s: { me: { userId: string } }) => unknown) => select({ me: { userId: fixture.account } }) }));
vi.mock('@/api/settings', () => ({
  useSettings: (read: (data: { source: string }) => string) => read({ source: 'real' }),
}));
vi.mock('@/api/client', () => ({ api: { app: {
  AppManagedActivityRegistrationsControllerBulkApprove: fixture.bulkReview,
  AppManagedActivityRegistrationsControllerBulkReject: fixture.bulkReview,
  AppManagedActivityRegistrationsControllerList: fixture.list,
  AppManagedActivityRegistrationsControllerApprove: fixture.approve,
  AppManagedActivityRegistrationsControllerCancel: fixture.cancel,
  AppManagedActivityRegistrationsControllerReject: fixture.reject,
  AppManagedActivityRegistrationsControllerReopen: fixture.reopen,
} } }));
vi.mock('@/features/activities/RegistrationAttachments', () => ({ RegistrationAttachments: () => null }));

function Controls() {
  const navigate = useNavigate();
  const [, rerender] = useState(0);
  return <><button onClick={() => navigate('/manage/activities/a/registrations')}>切换活动 A</button><button onClick={() => navigate('/manage/activities/b/registrations')}>切换活动 B</button>
    <button onClick={() => { fixture.account = 'other'; authBridge.invalidateIdentity(); rerender((x) => x + 1); }}>切换账号</button>
    <Routes><Route path="/manage/activities/:activityId/registrations" element={<ManagedRegistrationsPage />} /></Routes></>;
}
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={['/manage/activities/a/registrations']}>
    <Controls />
  </MemoryRouter></QueryClientProvider>);
  return client;
}
function openApprove(name: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(name) }));
  fireEvent.click(screen.getByRole('button', { name: /^通过$/ }));
  const dialog = screen.getByRole('dialog', { name: '通过报名' });
  fireEvent.click(within(dialog).getByRole('button', { name: '通过报名' }));
}
const conflict = () => new ApiError({ status: 409, code: 21030, message: '报名记录当前状态不允许此操作', method: 'PATCH', path: '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', data: { code: 21030 } });
beforeEach(() => {
  localStorage.clear(); fixture.account = 'owner'; fixture.extra = false; fixture.states = { a: 'pending', b: 'pending' }; vi.clearAllMocks();
  fixture.list.mockImplementation(async (activity: string, query: { page: number; pageSize: number; statusCode?: string }) => {
    const status = fixture.states[activity];
    const included = !query.statusCode || query.statusCode === status;
    const item = { registrationId: `reg-${activity}`, statusCode: status, registeredAt: '2026-12-12T00:00:00Z',
      member: { realName: activity === 'a' ? '甲队员' : '乙队员', label: activity === 'a' ? '甲队员' : '乙队员' }, activityPosition: null };
    const items = included ? [item] : [];
    if (fixture.extra && activity === 'a' && (!query.statusCode || query.statusCode === 'pending')) {
      items.push({ ...item, registrationId: 'reg-extra', statusCode: 'pending', member: { realName: '第二队员', label: '第二队员' } });
    }
    return { code: 0, message: 'ok', data: { page: query.page, pageSize: query.pageSize, total: items.length, items } };
  });
});
afterEach(() => { cleanup(); authBridge.invalidateIdentity(); vi.restoreAllMocks(); });

test('冲突后失效同活动其他筛选的真实 QueryClient 缓存', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const client = setup();
  client.setQueryData(['manage', 'people', 'b', 'registrations', 'reject'], { pages: [], pageParams: [] });
  await screen.findByRole('button', { name: /甲队员/ });
  fireEvent.click(within(screen.getByRole('group', { name: '按报名状态筛选' })).getByRole('button', { name: '更多' }));
  fireEvent.click(within(screen.getByRole('group', { name: '按报名状态筛选' })).getByRole('button', { name: /未通过/ }));
  await waitFor(() => expect(client.getQueryData(['manage', 'people', 'a', 'registrations', 'reject'])).toBeDefined());
  fireEvent.click(screen.getByRole('button', { name: '全部' }));
  await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fixture.states.a = 'reject';
  await act(async () => fail(conflict()));
  await screen.findByText('报名状态已变化，名单和统计已更新，请核对。');
  expect(client.getQueryState(['manage', 'people', 'a', 'registrations', 'reject'])).toBeUndefined();
  expect(client.getQueryState(['manage', 'people', 'b', 'registrations', 'reject'])?.isInvalidated).toBe(false);
  fireEvent.click(within(screen.getByRole('group', { name: '按报名状态筛选' })).getByRole('button', { name: '更多' }));
  fireEvent.click(within(screen.getByRole('group', { name: '按报名状态筛选' })).getByRole('button', { name: /未通过/ }));
  expect(await screen.findByRole('button', { name: /甲队员/ })).toHaveTextContent('未通过');
});

test('切换活动后旧活动的迟到冲突不关闭新活动弹窗或发出错误提示', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const errors = vi.spyOn(toast, 'error').mockImplementation(() => undefined);
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '切换活动 B' }));
  await screen.findByRole('button', { name: /乙队员/ });
  if (screen.queryByRole('dialog', { name: '通过报名' })) fireEvent.click(within(screen.getByRole('dialog', { name: '通过报名' })).getByRole('button', { name: '返回' }));
  fireEvent.click(screen.getByRole('button', { name: /乙队员/ }));
  fireEvent.click(screen.getByRole('button', { name: /^通过$/ }));
  const dialog = screen.getByRole('dialog', { name: '通过报名' });
  fireEvent.change(within(dialog).getByLabelText('审核备注'), { target: { value: '新活动的备注' } });
  await act(async () => fail(conflict()));
  expect(screen.getByRole('dialog', { name: '通过报名' })).toBeVisible();
  expect(within(screen.getByRole('dialog', { name: '通过报名' })).getByLabelText('审核备注')).toHaveValue('新活动的备注');
  expect(errors).not.toHaveBeenCalled();
});

test('切换账号后迟到冲突不影响新身份的同一活动弹窗', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const errors = vi.spyOn(toast, 'error').mockImplementation(() => undefined);
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '切换账号' }));
  if (screen.queryByRole('dialog', { name: '通过报名' })) fireEvent.click(within(screen.getByRole('dialog', { name: '通过报名' })).getByRole('button', { name: '返回' }));
  if (!screen.queryByRole('button', { name: /^通过$/ })) fireEvent.click(screen.getByRole('button', { name: /甲队员/ }));
  fireEvent.click(screen.getByRole('button', { name: /^通过$/ }));
  const dialog = screen.getByRole('dialog', { name: '通过报名' });
  fireEvent.change(within(dialog).getByLabelText('审核备注'), { target: { value: '新账号的备注' } });
  expect(within(dialog).getByRole('button', { name: '通过报名' })).toBeEnabled();
  await act(async () => fail(conflict()));
  expect(screen.getByRole('dialog', { name: '通过报名' })).toBeVisible();
  expect(within(screen.getByRole('dialog', { name: '通过报名' })).getByLabelText('审核备注')).toHaveValue('新账号的备注');
  expect(errors).not.toHaveBeenCalled();
});

async function startHeldRefresh() {
  let fail!: (error: unknown) => void;
  let finish!: () => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  await screen.findByRole('button', { name: /甲队员/ });
  openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  type Query = { page: number; pageSize: number; statusCode?: string };
  const original = fixture.list.getMockImplementation() as (activity: string, query: Query) => Promise<unknown>;
  fixture.list.mockImplementation((activity: string, query: Query) => {
    if (activity === 'a' && query.pageSize === 20) {
      return new Promise((resolve) => { finish = () => { void original(activity, query).then(resolve); }; });
    }
    return original(activity, query);
  });
  await act(async () => fail(conflict()));
  await waitFor(() => expect(finish).toBeDefined());
  return () => finish();
}

test('重读期间切活动，旧重读完成不能影响新活动弹窗', async () => {
  setup(); const finish = await startHeldRefresh();
  fireEvent.click(screen.getByRole('button', { name: '切换活动 B' }));
  await screen.findByRole('button', { name: /乙队员/ });
  fireEvent.click(screen.getByRole('button', { name: /乙队员/ }));
  fireEvent.click(screen.getByRole('button', { name: /^通过$/ }));
  const dialog = screen.getByRole('dialog', { name: '通过报名' });
  fireEvent.change(within(dialog).getByLabelText('审核备注'), { target: { value: '活动 B 正在编辑' } });
  await act(async () => finish());
  expect(within(screen.getByRole('dialog', { name: '通过报名' })).getByLabelText('审核备注')).toHaveValue('活动 B 正在编辑');
  expect(screen.queryByText('报名状态已变化，名单和统计已更新，请核对。')).not.toBeInTheDocument();
});

test('重读期间切账号，旧重读完成不能影响新身份弹窗', async () => {
  setup(); const finish = await startHeldRefresh();
  fireEvent.click(screen.getByRole('button', { name: '切换账号' }));
  await screen.findByRole('button', { name: /甲队员/ });
  fireEvent.click(screen.getByRole('button', { name: /甲队员/ }));
  fireEvent.click(screen.getByRole('button', { name: /^通过$/ }));
  const dialog = screen.getByRole('dialog', { name: '通过报名' });
  fireEvent.change(within(dialog).getByLabelText('审核备注'), { target: { value: '新身份正在编辑' } });
  await act(async () => finish());
  expect(within(screen.getByRole('dialog', { name: '通过报名' })).getByLabelText('审核备注')).toHaveValue('新身份正在编辑');
  expect(screen.queryByText('报名状态已变化，名单和统计已更新，请核对。')).not.toBeInTheDocument();
});


test('单条审核在途时遮罩和 Escape 不关闭，筛选不能切换，迟到冲突后读取真实状态', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const client = setup();
  client.setQueryData(['manage', 'people', 'b', 'registrations', 'pending'], { pages: ['other'], pageParams: [1] });
  await screen.findByRole('button', { name: /甲队员/ });
  openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '关闭' }));
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.getByRole('dialog', { name: '通过报名' })).toBeVisible();
  const pending = within(screen.getByRole('group', { name: '按报名状态筛选' })).getByRole('button', { name: /待审核/ });
  expect(pending).toBeDisabled();
  fireEvent.click(pending);
  fixture.states.a = 'reject';
  await act(async () => fail(conflict()));
  await screen.findByText('报名状态已变化，名单和统计已更新，请核对。');
  expect(screen.queryByRole('dialog', { name: '通过报名' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /甲队员/ })).toHaveTextContent('未通过');
  fireEvent.click(pending);
  await screen.findByText(/没有待审核的报名/);
  expect(screen.queryByRole('button', { name: /甲队员/ })).not.toBeInTheDocument();
  expect(client.getQueryData(['manage', 'people', 'b', 'registrations', 'pending'])).toEqual({ pages: ['other'], pageParams: [1] });
});

test('冲突后切换旧待审筛选，延迟及失败期间不展示旧行，重试后显示真实结果', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const client = setup();
  await screen.findByRole('button', { name: /甲队员/ });
  const filters = screen.getByRole('group', { name: '按报名状态筛选' });
  fireEvent.click(within(filters).getByRole('button', { name: /待审核/ }));
  await screen.findByRole('button', { name: /甲队员/ });
  client.setQueryData(['manage', 'people', 'b', 'registrations', 'pending'], { pages: [], pageParams: [] });
  fireEvent.click(within(filters).getByRole('button', { name: '全部' }));
  await screen.findByRole('button', { name: /甲队员/ });
  openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fixture.states.a = 'reject';
  await act(async () => fail(conflict()));
  await screen.findByText('报名状态已变化，名单和统计已更新，请核对。');
  expect(client.getQueryData(['manage', 'people', 'b', 'registrations', 'pending'])).toBeDefined();
  type Query = { page: number; pageSize: number; statusCode?: string };
  const original = fixture.list.getMockImplementation() as (activity: string, query: Query) => Promise<unknown>;
  let rejectDelayed!: (error: Error) => void;
  fixture.list.mockImplementation((activity: string, query: Query) => {
    if (activity === 'a' && query.pageSize === 20 && query.statusCode === 'pending') {
      return new Promise((_resolve, reject) => { rejectDelayed = reject; });
    }
    return original(activity, query);
  });
  fireEvent.click(within(filters).getByRole('button', { name: /待审核/ }));
  await waitFor(() => expect(rejectDelayed).toBeDefined());
  expect(screen.queryByRole('button', { name: /甲队员/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^通过$/ })).not.toBeInTheDocument();
  await act(async () => rejectDelayed(new Error('读取失败')));
  await screen.findByText(/读取失败/);
  expect(screen.queryByRole('button', { name: /甲队员/ })).not.toBeInTheDocument();
  fixture.list.mockImplementation(original);
  fireEvent.click(screen.getByRole('button', { name: /重新加载/ }));
  await screen.findByText(/没有待审核的报名/);
  expect(screen.queryByRole('button', { name: /甲队员/ })).not.toBeInTheDocument();
});


test('真实 InfiniteQueryObserver 移除旧筛选后延迟读取不返回旧数据，失败可重试', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  const key = ['manage', 'people', 'a', 'registrations', 'pending'];
  client.setQueryData(key, { pages: [{ items: [{ registrationId: 'old' }] }], pageParams: [1] });
  client.setQueryData(['manage', 'people', 'b', 'registrations', 'pending'], { pages: ['other'], pageParams: [1] });
  client.removeQueries({ queryKey: ['manage', 'people', 'a', 'registrations'], predicate: (query) => query.queryKey[4] !== 'all' });
  let fail!: (e: Error) => void;
  let succeeds = false;
  const observer = new InfiniteQueryObserver(client, { queryKey: key, initialPageParam: 1,
    queryFn: () => succeeds ? Promise.resolve({ items: [] }) : new Promise((_resolve, reject) => { fail = reject; }),
    getNextPageParam: () => undefined });
  const unsubscribe = observer.subscribe(() => undefined);
  await waitFor(() => expect(fail).toBeDefined());
  expect(observer.getCurrentResult().isPending).toBe(true);
  expect(observer.getCurrentResult().data).toBeUndefined();
  fail(new Error('offline'));
  await waitFor(() => expect(observer.getCurrentResult().isError).toBe(true));
  expect(observer.getCurrentResult().data).toBeUndefined();
  succeeds = true;
  await observer.refetch();
  expect(observer.getCurrentResult().data?.pages[0]).toEqual({ items: [] });
  expect(client.getQueryData(['manage', 'people', 'b', 'registrations', 'pending'])).toBeDefined();
  unsubscribe(); client.clear();
});

test('旧筛选在途请求被移除后迟到，不能写回新筛选数据', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  const key = ['manage', 'people', 'a', 'registrations', 'pending'];
  const other = ['manage', 'people', 'b', 'registrations', 'pending'];
  client.setQueryData(key, { pages: [{ items: [{ registrationId: 'old' }] }], pageParams: [1] });
  client.setQueryData(other, { pages: ['other'], pageParams: [1] });
  let oldFinish!: (result: { items: { registrationId: string }[] }) => void;
  const oldObserver = new InfiniteQueryObserver(client, { queryKey: key, initialPageParam: 1,
    queryFn: () => new Promise((resolve) => { oldFinish = resolve; }), getNextPageParam: () => undefined });
  const stopOld = oldObserver.subscribe(() => undefined);
  void oldObserver.refetch();
  await waitFor(() => expect(oldFinish).toBeDefined());
  stopOld();
  client.removeQueries({ queryKey: ['manage', 'people', 'a', 'registrations'], predicate: (query) => query.queryKey[4] !== 'all' });
  let freshFinish!: (result: { items: never[] }) => void;
  const freshObserver = new InfiniteQueryObserver(client, { queryKey: key, initialPageParam: 1,
    queryFn: () => new Promise((resolve) => { freshFinish = resolve; }), getNextPageParam: () => undefined });
  const stopFresh = freshObserver.subscribe(() => undefined);
  await waitFor(() => expect(freshFinish).toBeDefined());
  oldFinish({ items: [{ registrationId: 'old' }] });
  await Promise.resolve();
  expect(freshObserver.getCurrentResult().data).toBeUndefined();
  freshFinish({ items: [] });
  await waitFor(() => expect(freshObserver.getCurrentResult().isSuccess).toBe(true));
  expect(freshObserver.getCurrentResult().data?.pages[0]).toEqual({ items: [] });
  expect(client.getQueryData(other)).toEqual({ pages: ['other'], pageParams: [1] });
  stopFresh(); client.clear();
});

test('审核永不返回时可停止等待，读回当前状态并禁用重复写入', async () => {
  fixture.approve.mockImplementation(() => new Promise(() => undefined));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '停止等待并核对状态' }));
  await screen.findByText(/操作结果未知，可能仍在处理/);
  expect(screen.queryByRole('dialog', { name: '通过报名' })).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  expect(screen.queryByRole('button', { name: /^通过$/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^拒绝$/ })).not.toBeInTheDocument();
  expect(fixture.approve).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: '切换活动 B' })).toBeEnabled();
});

test('停止等待后迟到冲突更新旧活动真实状态，不误判成功', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const successes = vi.spyOn(toast, 'success').mockImplementation(() => undefined);
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '停止等待并核对状态' }));
  await screen.findByText(/操作结果未知，可能仍在处理/);
  fixture.states.a = 'reject';
  await act(async () => fail(conflict()));
  await screen.findByText(/请求已返回，名单和统计已更新/);
  expect(screen.getByRole('button', { name: /甲队员/ })).toHaveTextContent('未通过');
  expect(successes).not.toHaveBeenCalled();
});

test('停止等待后换账号，旧请求迟到不提示新账号或关闭其弹窗', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const errors = vi.spyOn(toast, 'error').mockImplementation(() => undefined);
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '停止等待并核对状态' }));
  await screen.findByText(/操作结果未知，可能仍在处理/);
  fireEvent.click(screen.getByRole('button', { name: '切换账号' }));
  fireEvent.click(screen.getByRole('button', { name: /甲队员/ }));
  fireEvent.click(screen.getByRole('button', { name: /^通过$/ }));
  const dialog = screen.getByRole('dialog', { name: '通过报名' });
  fireEvent.change(within(dialog).getByLabelText('审核备注'), { target: { value: '新身份' } });
  await act(async () => fail(conflict()));
  expect(within(screen.getByRole('dialog', { name: '通过报名' })).getByLabelText('审核备注')).toHaveValue('新身份');
  expect(errors).not.toHaveBeenCalled();
});


test('停止等待后离开再返回，仍提示结果未知并禁止重复写入', async () => {
  fixture.approve.mockImplementation(() => new Promise(() => undefined));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '停止等待并核对状态' }));
  await screen.findByText(/操作结果未知，可能仍在处理/);
  fireEvent.click(screen.getByRole('button', { name: '切换活动 B' }));
  await screen.findByRole('button', { name: /乙队员/ });
  fireEvent.click(screen.getByRole('button', { name: '切换活动 A' }));
  await screen.findByText(/操作结果未知，可能仍在处理/);
  await screen.findByRole('button', { name: /甲队员/ });
  fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  expect(screen.queryByRole('button', { name: /^通过$/ })).not.toBeInTheDocument();
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});

test('停止等待后旧成功回执迟到，不给新账号显示成功提示或关闭其弹窗', async () => {
  let finish!: (value: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const successes = vi.spyOn(toast, 'success').mockImplementation(() => undefined);
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '停止等待并核对状态' }));
  await screen.findByText(/操作结果未知，可能仍在处理/);
  fireEvent.click(screen.getByRole('button', { name: '切换账号' }));
  fireEvent.click(screen.getByRole('button', { name: /甲队员/ }));
  fireEvent.click(screen.getByRole('button', { name: /^通过$/ }));
  const dialog = screen.getByRole('dialog', { name: '通过报名' });
  fireEvent.change(within(dialog).getByLabelText('审核备注'), { target: { value: '新身份的操作' } });
  await act(async () => finish({ data: { activityId: 'a', registrationId: 'reg-a', reviewNote: null, cancelReason: null } }));
  expect(within(screen.getByRole('dialog', { name: '通过报名' })).getByLabelText('审核备注')).toHaveValue('新身份的操作');
  expect(successes).not.toHaveBeenCalled();
});


test('写请求断网结果未知，自动读回且禁止重复写', async () => {
  fixture.approve.mockRejectedValue(new ApiError({ status: 0, code: 0, message: 'network', method: 'PATCH', path: '/registrations' }));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await screen.findByText(/操作结果未知，可能仍在处理/);
  fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  expect(screen.queryByRole('button', { name: /^通过$/ })).not.toBeInTheDocument();
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});

test('未点停止直接离开并返回，旧请求最终返回 409 后跨卸载解除待核对并读回', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '切换活动 B' }));
  await screen.findByRole('button', { name: /乙队员/ });
  fireEvent.click(screen.getByRole('button', { name: '切换活动 A' }));
  await screen.findByText(/请联系管理员核实这次操作已结束/);
  fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  expect(screen.queryByRole('button', { name: /^通过$/ })).not.toBeInTheDocument();
  fixture.states.a = 'reject';
  await act(async () => fail(conflict()));
  await waitFor(() => expect(screen.queryByText(/请联系管理员核实这次操作已结束/)).not.toBeInTheDocument());
  expect(await screen.findByRole('button', { name: /甲队员/ })).toHaveTextContent('未通过');
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});

test('未决记录在组件重新挂载后仍保留，不能从旧列表自动解锁', async () => {
  fixture.approve.mockImplementation(() => new Promise(() => undefined));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  cleanup();
  setup();
  await screen.findByText(/请联系管理员核实这次操作已结束/);
  fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  expect(screen.queryByRole('button', { name: /^通过$/ })).not.toBeInTheDocument();
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});

test('网络断连后需要维护者确认原请求结束，才可手动解除未知状态', async () => {
  fixture.approve.mockRejectedValue(new ApiError({ status: 0, code: 0, message: 'network', method: 'PATCH' }));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  const acknowledge = await screen.findByRole('button', { name: '管理员已核实' });
  fireEvent.click(acknowledge);
  const confirm = screen.getByRole('dialog', { name: '确认解除待核对状态' });
  expect(confirm).toHaveTextContent('仅查看报名当前状态无法确认上次操作已经结束');
  fireEvent.click(within(confirm).getByRole('button', { name: '取消' }));
  expect(screen.getByText(/请联系管理员核实这次操作已结束/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '管理员已核实' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: '确认解除待核对状态' })).getByRole('button', { name: '已核实上次操作结束' }));
  await waitFor(() => expect(screen.queryByText(/请联系管理员核实这次操作已结束/)).not.toBeInTheDocument());
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});

test('保存待核对记录失败时不发起写请求', async () => {
  setup(); await screen.findByRole('button', { name: /甲队员/ });
  const setter = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
  openApprove('甲队员');
  expect(fixture.approve).not.toHaveBeenCalled();
  setter.mockRestore();
});

test('未点停止离开后原请求成功，回到原活动读回新状态并解除待核对', async () => {
  let finish!: (value: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '切换活动 B' }));
  await screen.findByRole('button', { name: /乙队员/ });
  fireEvent.click(screen.getByRole('button', { name: '切换活动 A' }));
  await screen.findByText(/请联系管理员核实这次操作已结束/);
  fixture.states.a = 'pass';
  await act(async () => finish({ data: { activityId: 'a', registrationId: 'reg-a', reviewNote: null, cancelReason: null } }));
  await waitFor(() => expect(screen.queryByText(/请联系管理员核实这次操作已结束/)).not.toBeInTheDocument());
  expect(await screen.findByRole('button', { name: /甲队员/ })).toHaveTextContent('已通过');
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});


test('服务端 500 无明确终态时保持待核对，不暗示可以重试', async () => {
  fixture.approve.mockRejectedValue(new ApiError({ status: 500, code: 50000, message: '服务器错误', method: 'PATCH' }));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await screen.findByText(/请联系管理员核实这次操作已结束/);
  fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  expect(screen.queryByRole('button', { name: /^通过$/ })).not.toBeInTheDocument();
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});


const rejectionHints: Record<number, string> = {
  15001: '找不到这名队员，请刷新后核对',
  17030: '队员当前未启用，请联系管理员核对',
  20001: '找不到这场活动，请刷新活动列表',
  20124: '活动已取消或完结，不能再通过报名',
  20126: '活动尚未发布，暂时不能办理报名或考勤',
  21001: '没有找到这条报名，请刷新后核对',
  21032: '名额已满',
  21033: '已有考勤记录，不能取消报名',
  21034: '不符合本次活动的性别要求',
  21035: '请先选好场次和岗位',
  21038: '请从活动详情页报名',
  21040: '尚未满足报名条件',
  21041: '暂时无法确认参加资格，请联系活动负责人核对',
  26030: '现有保险未覆盖活动日期',
};
test.each([[21032, '活动名额已满'], [21041, '资格规则配置无法安全判定'], [21034, '本活动有性别要求，请先补充性别资料。'], [21040, '本活动有年龄要求，请先补充出生日期。']] as const)('明确的通过报名拒绝 %s 提示原因后可继续处理另一人', async (code, message) => {
  fixture.extra = true;
  fixture.approve.mockRejectedValue(new ApiError({ status: 409, code, message, method: 'PATCH',
    path: '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', data: { code, message } }));
  const errors = vi.spyOn(toast, 'error').mockImplementation(() => undefined);
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(errors).toHaveBeenCalledWith(code === 21034 || code === 21040 ? message : rejectionHints[code]));
  fireEvent.click(within(screen.getByRole('dialog', { name: '通过报名' })).getByRole('button', { name: '返回' }));
  expect(screen.queryByText(/请联系管理员核实这次操作已结束/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /第二队员/ }));
  fireEvent.click(screen.getByRole('button', { name: /^通过$/ }));
  expect(screen.getByRole('dialog', { name: '通过报名' })).toBeVisible();
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});

test('明确 21033 考勤阻止取消后显示原因并允许继续', async () => {
  fixture.states.a = 'pass';
  fixture.cancel.mockRejectedValue(new ApiError({ status: 409, code: 21033, message: '报名已有考勤记录,不可取消', method: 'PATCH',
    path: '/api/app/v1/my/managed-activities/a/registrations/reg-a/cancel', data: { code: 21033 } }));
  const errors = vi.spyOn(toast, 'error').mockImplementation(() => undefined);
  setup(); fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  fireEvent.click(screen.getByRole('button', { name: /^取消报名$/ }));
  fireEvent.click(within(screen.getByRole('dialog', { name: '取消报名' })).getByRole('button', { name: '取消报名' }));
  await waitFor(() => expect(errors).toHaveBeenCalledWith('已有考勤记录，不能取消报名'));
  fireEvent.click(within(screen.getByRole('dialog', { name: '取消报名' })).getByRole('button', { name: '返回' }));
  expect(screen.queryByText(/请联系管理员核实这次操作已结束/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /^取消报名$/ })).toBeVisible();
});

test.each([
  [409, 21032, 'PATCH', '/api/app/v1/my/managed-activities/a/registrations/other/approve', 21032],
  [409, 21032, 'POST', '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', 21032],
  [409, 21032, 'PATCH', '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', 21041],
  [502, 21032, 'PATCH', '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', 21032],
  [409, 21042, 'PATCH', '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', 21042],
  [409, 21033, 'PATCH', '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', 21033],
  [404, 21040, 'PATCH', '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', 21040],
  [409, 15001, 'PATCH', '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', 15001],
  [404, 20001, 'PATCH', '/api/app/v1/my/managed-activities/a/registrations/other/approve', 20001],
])('未核实的拒绝 (status=%s code=%s method=%s path=%s body=%s) 保持未知', async (status, code, method, path, bodyCode) => {
  fixture.approve.mockRejectedValue(new ApiError({ status, code, message: '无法确认', method, path, data: { code: bodyCode } }));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await screen.findByText(/请联系管理员核实这次操作已结束/);
  fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  expect(screen.queryByRole('button', { name: /^通过$/ })).not.toBeInTheDocument();
});


test.each([
  ['reject', 'pending', '拒绝', '拒绝报名', 'PATCH'],
  ['cancel', 'pass', '取消报名', '取消报名', 'PATCH'],
  ['reopen', 'reject', '重开为待审', '重开为待审', 'POST'],
] as const)('明确 21030 与 %s 操作路径对应时读回并解除', async (action, status, label, title, method) => {
  fixture.states.a = status;
  fixture[action].mockRejectedValue(new ApiError({ status: 409, code: 21030, message: '状态不允许', method,
    path: `/api/app/v1/my/managed-activities/a/registrations/reg-a/${action}`, data: { code: 21030 } }));
  setup(); fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  fireEvent.click(screen.getByRole('button', { name: label }));
  const dialog = screen.getByRole('dialog', { name: title });
  if (action === 'reject') fireEvent.change(within(dialog).getByLabelText(/拒绝理由/), { target: { value: '理由' } });
  fireEvent.click(within(dialog).getByRole('button', { name: title }));
  await screen.findByText('报名状态已变化，名单和统计已更新，请核对。');
  expect(screen.queryByText(/请联系管理员核实这次操作已结束/)).not.toBeInTheDocument();
});


test('停止等待后收到明确名额拒绝，显示真实原因并解除待核对', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const errors = vi.spyOn(toast, 'error').mockImplementation(() => undefined);
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '停止等待并核对状态' }));
  await screen.findByText(/请联系管理员核实这次操作已结束/);
  await act(async () => fail(new ApiError({ status: 409, code: 21032, message: '活动名额已满', method: 'PATCH',
    path: '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', data: { code: 21032 } })));
  await waitFor(() => expect(errors).toHaveBeenCalledWith('名额已满'));
  await screen.findByText('请求已返回，名单和统计已更新，请核对。');
  expect(screen.queryByText(/请联系管理员核实这次操作已结束/)).not.toBeInTheDocument();
});


test('离开活动后收到明确名额拒绝，返回原活动可看到真实原因，新身份不显示', async () => {
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '切换活动 B' }));
  await screen.findByRole('button', { name: /乙队员/ });
  await act(async () => fail(new ApiError({ status: 409, code: 21032, message: '活动名额已满', method: 'PATCH',
    path: '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', data: { code: 21032 } })));
  expect(screen.queryByText(/上次报名操作未通过/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '切换活动 A' }));
  expect(await screen.findByText('上次报名操作未通过：名额已满')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '切换账号' }));
  expect(screen.queryByText(/上次报名操作未通过/)).not.toBeInTheDocument();
});


const confirmedRejections = [
  ...(['approve', 'reject', 'cancel', 'reopen'] as const).flatMap((action) => [[action, 404, 20001], [action, 404, 21001]] as const),
  ...([20124, 20126, 17030, 26030, 21034, 21035, 21038, 21040, 21041, 21032] as const).map((code) => ['approve', 409, code] as const),
  ['approve', 404, 15001] as const,
  ['cancel', 409, 21033] as const,
];
test.each(confirmedRejections)('明确业务拒绝 %s HTTP %s 代码 %s 保留原因并解除待核对', async (action, status, code) => {
  const state = action === 'cancel' ? 'pass' : action === 'reopen' ? 'reject' : 'pending';
  const label = { approve: '通过', reject: '拒绝', cancel: '取消报名', reopen: '重开为待审' }[action];
  const title = { approve: '通过报名', reject: '拒绝报名', cancel: '取消报名', reopen: '重开为待审' }[action];
  const method = action === 'reopen' ? 'POST' : 'PATCH';
  const message = `业务拒绝 ${code}`;
  fixture.states.a = state;
  fixture[action].mockRejectedValue(new ApiError({ status, code, message, method,
    path: `/api/app/v1/my/managed-activities/a/registrations/reg-a/${action}`, data: { code, message } }));
  const errors = vi.spyOn(toast, 'error').mockImplementation(() => undefined);
  setup(); fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  fireEvent.click(screen.getByRole('button', { name: label }));
  const dialog = screen.getByRole('dialog', { name: title });
  if (action === 'reject') fireEvent.change(within(dialog).getByLabelText(/拒绝理由/), { target: { value: '理由' } });
  fireEvent.click(within(dialog).getByRole('button', { name: title }));
  await waitFor(() => expect(errors).toHaveBeenCalledWith(rejectionHints[code]));
  expect(screen.queryByText(/请联系管理员核实这次操作已结束/)).not.toBeInTheDocument();
});

test.each([
  ['success', 'list'], ['success', 'counts'], ['rejected', 'list'], ['rejected', 'counts'],
] as const)('已确认 %s，%s 读回失败后仅重试名单和统计，均成功才解除', async (outcome, failedPart) => {
  let succeed!: (value: unknown) => void;
  let fail!: (error: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((resolve, reject) => { succeed = resolve; fail = reject; }));
  const errors = vi.spyOn(toast, 'error').mockImplementation(() => undefined);
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  type Query = { page: number; pageSize: number; statusCode?: string };
  const original = fixture.list.getMockImplementation() as (activity: string, query: Query) => Promise<unknown>;
  let offline = true;
  fixture.list.mockImplementation((activity: string, query: Query) => {
    if (offline && activity === 'a' && ((failedPart === 'list' && query.pageSize === 20) || (failedPart === 'counts' && query.pageSize === 1))) {
      return Promise.reject(new Error('临时读取故障'));
    }
    return original(activity, query);
  });
  if (outcome === 'success') {
    fixture.states.a = 'pass';
    await act(async () => succeed({ data: { activityId: 'a', registrationId: 'reg-a', reviewNote: null, cancelReason: null } }));
  } else {
    await act(async () => fail(new ApiError({ status: 409, code: 21040, message: '报名者未满足活动资格条件', method: 'PATCH',
      path: '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', data: { code: 21040 } })));
    await waitFor(() => expect(errors).toHaveBeenCalledWith('尚未满足报名条件'));
    const dialog = screen.queryByRole('dialog', { name: '通过报名' });
    if (dialog) fireEvent.click(within(dialog).getByRole('button', { name: '返回' }));
  }
  const receiptText = outcome === 'success' ? /操作已成功/ : /操作未通过：尚未满足报名条件/;
  await screen.findByText(receiptText);
  expect(screen.queryByText(/操作结果未知，可能仍在处理/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重新读取名单和统计' }));
  await screen.findByText('名单或统计暂时无法读取，请重试。');
  expect(screen.getByText(receiptText)).toBeVisible();
  expect(fixture.approve).toHaveBeenCalledTimes(1);
  offline = false;
  fireEvent.click(screen.getByRole('button', { name: '重新读取名单和统计' }));
  await waitFor(() => expect(screen.queryByText(receiptText)).not.toBeInTheDocument());
  expect(fixture.approve).toHaveBeenCalledTimes(1);
  expect(await screen.findByRole('button', { name: /甲队员/ })).toHaveTextContent(outcome === 'success' ? '已通过' : '待审核');
});

test('已确认回执在读取失败和组件重挂后仍保留，可只读重试恢复', async () => {
  let succeed!: (value: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((resolve) => { succeed = resolve; }));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  type Query = { page: number; pageSize: number; statusCode?: string };
  const original = fixture.list.getMockImplementation() as (activity: string, query: Query) => Promise<unknown>;
  let offline = true;
  fixture.list.mockImplementation((activity: string, query: Query) => offline ? Promise.reject(new Error('offline')) : original(activity, query));
  fixture.states.a = 'pass';
  await act(async () => succeed({ data: { activityId: 'a', registrationId: 'reg-a', reviewNote: null, cancelReason: null } }));
  await screen.findByText(/操作已成功/);
  cleanup();
  setup();
  await screen.findByText(/操作已成功/);
  offline = false;
  fireEvent.click(screen.getByRole('button', { name: '重新读取名单和统计' }));
  await waitFor(() => expect(screen.queryByText(/操作已成功/)).not.toBeInTheDocument());
  expect(await screen.findByRole('button', { name: /甲队员/ })).toHaveTextContent('已通过');
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});

test('确定回执到达时页面已离开，回原活动重新读回两项才解除', async () => {
  let succeed!: (value: unknown) => void;
  fixture.approve.mockImplementation(() => new Promise((resolve) => { succeed = resolve; }));
  setup(); await screen.findByRole('button', { name: /甲队员/ }); openApprove('甲队员');
  await waitFor(() => expect(fixture.approve).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '切换活动 B' }));
  await screen.findByRole('button', { name: /乙队员/ });
  fixture.states.a = 'pass';
  await act(async () => succeed({ data: { activityId: 'a', registrationId: 'reg-a', reviewNote: null, cancelReason: null } }));
  fireEvent.click(screen.getByRole('button', { name: '切换活动 A' }));
  await screen.findByText(/操作已成功/);
  fireEvent.click(screen.getByRole('button', { name: '重新读取名单和统计' }));
  await waitFor(() => expect(screen.queryByText(/操作已成功/)).not.toBeInTheDocument());
  expect(await screen.findByRole('button', { name: /甲队员/ })).toHaveTextContent('已通过');
  expect(fixture.approve).toHaveBeenCalledTimes(1);
});

async function openBatch(label: string) {
  fireEvent.click(await screen.findByRole('checkbox', { name: '选择 甲队员 的报名' }));
  fireEvent.click(screen.getByRole('button', { name: label }));
  return screen.findByRole('dialog', { name: label });
}

test('单条与批量审核都不承诺抽签活动已占用名额', async () => {
  setup();
  fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  fireEvent.click(screen.getByRole('button', { name: '通过' }));
  const single = screen.getByRole('dialog', { name: '通过报名' });
  expect(single).toHaveTextContent('录取结果以场次分配为准');
  fireEvent.click(within(single).getByRole('button', { name: '返回' }));
  expect(await openBatch('批量通过')).toHaveTextContent('录取结果以场次分配为准');
});

test.each(['批量通过', '批量拒绝'])('%s回包断流后清空旧动作，同一活动重开仍待核对，另一活动不受影响', async (label) => {
  fixture.bulkReview.mockImplementationOnce(async () => {
    fixture.states.a = label === '批量通过' ? 'pass' : 'reject';
    throw new ApiError({ status: 0, code: -1, message: '连接中断', method: 'PATCH', path: '/api/app/v1/my/managed-activities/a/registrations/' + (label === '批量通过' ? 'bulk-approve' : 'bulk-reject') });
  });
  setup();
  const dialog = await openBatch(label);
  fireEvent.click(within(dialog).getByRole('button', { name: label }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText(/不要重复审核/)).toBeVisible();
  expect(await screen.findByRole('button', { name: /甲队员/ })).toHaveTextContent(label === '批量通过' ? '已通过' : '未通过');
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByText('已选 1 条')).toBeNull();
  fireEvent.click(screen.getByText('切换活动 B'));
  expect(await screen.findByRole('checkbox', { name: '选择 乙队员 的报名' })).toBeEnabled();
  fireEvent.click(screen.getByText('切换活动 A'));
  expect(await screen.findByText(/不要重复审核/)).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(fixture.bulkReview).toHaveBeenCalledTimes(1);
});

test('批量的回执缺项时，即使 HTTP 成功也不显示审批成功', async () => {
  fixture.bulkReview.mockResolvedValueOnce({ data: { succeeded: [], failed: [] } });
  setup();
  const dialog = await openBatch('批量拒绝');
  fireEvent.click(within(dialog).getByRole('button', { name: '批量拒绝' }));
  expect(await screen.findByText(/不要重复审核/)).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(fixture.bulkReview).toHaveBeenCalledTimes(1);
});

test('已提交的批量在另一个账号下返回，不能把结果覆到新账号上', async () => {
  let finish!: () => void;
  fixture.bulkReview.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ data: { succeeded: ['reg-a'], failed: [] } });
  }));
  setup();
  const dialog = await openBatch('批量通过');
  fireEvent.click(within(dialog).getByRole('button', { name: '批量通过' }));
  await waitFor(() => expect(fixture.bulkReview).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByText('切换账号'));
  await act(async () => { finish(); });
  expect(await screen.findByRole('checkbox', { name: '选择 甲队员 的报名' })).toBeEnabled();
  expect(screen.queryByText(/批量通过结果|待核对报名/)).toBeNull();
});
