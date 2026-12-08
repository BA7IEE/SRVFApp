import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import type { AppManagedSessionRosterItemDto } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import * as hooks from '@/lib/hooks';
import { useOnsiteSessions } from '@/features/manage-people/onsite-api';
import OnsitePage from '@/features/manage-people/OnsitePage';
import { onsiteWriteScope, reserveOnsiteWrite } from '@/features/manage-people/onsite-write-guard';

const at = '2026-12-06T08:00:00Z';
const sessions = ['session-one', 'session-two'].map((sessionId) => ({
  sessionId,
  code: sessionId,
  name: sessionId,
  startAt: at,
  endAt: at,
  checkInOpenAt: at,
  checkInCloseAt: at,
  checkOutOpenAt: at,
  checkOutCloseAt: at,
  locationRequired: false,
}));
const eligible: AppManagedSessionRosterItemDto = {
  participationIdentityId: 'eligible',
  memberLabel: '测试成员甲',
  positionName: null,
  state: 'not_checked_in',
  allowedAction: 'check_in',
  locationRequired: false,
};
const ineligible: AppManagedSessionRosterItemDto = {
  ...eligible,
  participationIdentityId: 'ineligible',
  memberLabel: '测试成员乙',
  state: 'present',
  allowedAction: null,
};

function response<T>(data: T) {
  return { code: 0, message: 'ok', data };
}

async function mount() {
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: { userId: 'operator-one' } as never });
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(
    response({ activity: { title: '合成活动' } }) as never,
  );
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListOnsiteSessions').mockResolvedValue(
    response({ items: sessions, page: 1, pageSize: 100, total: sessions.length }) as never,
  );
  vi.spyOn(api.app, 'AppManagedActivityAttendanceQrControllerList').mockResolvedValue(response([]));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activity-one/onsite']}>
        <Routes>
          <Route path="/manage/:activityId/onsite" element={<OnsitePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByText('代签与批量'));
  return client;
}

it('名单第二页拒绝立即清除旧名单和草稿，恢复权限从第一页加载', async () => {
  let restored = false;
  const roster = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async (_activity, _session, query) => {
      if (query?.page === 2) throw new ApiError({ code: 30100, status: 403, message: '无权操作' });
      const items = restored ? [{ ...eligible, memberLabel: '测试成员丙' }] : [eligible];
      return response({ items, page: 1, pageSize: 50, total: 51 });
    });
  const client = await mount();
  fireEvent.change(await screen.findByLabelText(/^代签原因/), { target: { value: '旧草稿' } });
  const rosterKey = ['manage', 'onsite', 'activity-one', 'roster'];
  const currentKey = [...rosterKey, 'session-one', 'operator-one'];
  const previousKey = [...rosterKey, 'session-two', 'operator-one'];
  client.setQueryData(previousKey, client.getQueryData(currentKey));
  fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
  await screen.findByText('没有权限执行此操作');
  expect(screen.queryAllByText('测试成员甲', { exact: false })).toHaveLength(0);
  expect(screen.queryByLabelText(/^批量原因/)).not.toBeInTheDocument();
  expect(screen.queryByLabelText(/^代签原因/)).not.toBeInTheDocument();
  expect(client.getQueryData(currentKey)).toBeUndefined();
  expect(client.getQueryData(previousKey)).toBeUndefined();
  restored = true;
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  expect(await screen.findByLabelText(/^代签原因/)).toHaveValue('');
  expect(screen.getAllByText('测试成员丙', { exact: false }).length).toBeGreaterThan(0);
  expect(roster.mock.calls.map((call) => call[2]?.page)).toEqual([1, 2, 1]);
});

it.each(['离页', '切换账号'])('%s 后场次分页取消且忽略迟到响应', async (action) => {
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: { userId: 'operator-one' } as never });
  let finish!: () => void;
  const signals: Array<AbortSignal | null | undefined> = [];
  const fetchPage = vi.fn(async (url: string, init: RequestInit) => {
    const page = Number(new URL(url).searchParams.get('page'));
    signals.push(init.signal);
    if (page === 2) await new Promise<void>((resolve) => { finish = resolve; });
    const total = useSession.getState().me?.userId === 'operator-two' && page === 1 ? 1 : 300;
    return Response.json(response({ items: [sessions[0]], page, pageSize: 100, total }));
  });
  vi.stubGlobal('fetch', fetchPage);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = renderHook(() => useOnsiteSessions('activity-one'), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
  if (action === '离页') view.unmount();
  else {
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await waitFor(() => expect(view.result.current.isSuccess).toBe(true));
  }
  await act(async () => finish());
  expect(signals[0]).toBeDefined();
  expect(signals[1]).toBe(signals[0]);
  expect(signals[0]?.aborted).toBe(true);
  expect(fetchPage.mock.calls.map(([url]) => new URL(url).searchParams.get('page')))
    .toEqual(action === '离页' ? ['1', '2'] : ['1', '2', '1']);
});

it('切换账号后隔离名单，旧账号的迟到分页不更新缓存', async () => {
  let finish!: () => void;
  const roster = vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async (_activity, _session, query) => {
      const page = query?.page ?? 1;
      const items = useSession.getState().me?.userId === 'operator-two' ? [ineligible] : [eligible];
      if (page === 2) await new Promise<void>((resolve) => { finish = resolve; });
      return response({ items, page, pageSize: 50, total: 51 });
    });
  const client = await mount();
  fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
  await waitFor(() => expect(roster).toHaveBeenCalledTimes(2));
  act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
  await screen.findAllByText('测试成员乙');
  await act(async () => finish());
  expect(screen.queryAllByText('测试成员甲', { exact: false })).toHaveLength(0);
  expect(client.getQueryData(['manage', 'onsite', 'activity-one', 'roster', 'session-one', 'operator-one']))
    .toMatchObject({ pageParams: [1] });
});

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: async (_name: string, _options: unknown, callback: () => unknown) => callback(),
  } });
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  Reflect.deleteProperty(navigator, 'locks');
  vi.unstubAllGlobals();
  useSettings.setState({ source: 'mock' });
  vi.restoreAllMocks();
});

describe('真实模式提前离场', () => {
  it('只展示本场在场队员，明确零工时零分、原因必填并二次确认', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [eligible, ineligible], total: 2, page: 1, pageSize: 50 }));
    const close = vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyClose').mockResolvedValue(response({ eventId: 'evt', eventTypeCode: 'early_departure_close', occurredAt: at, segmentStatusCode: 'closed_zero', serverTime: at, geoVerified: false, lowAccuracy: false, nextAllowedAction: 'check_in' }));
    await mount();
    expect(await screen.findByText(/该段工时和贡献均记为 0/)).toBeInTheDocument();
    const select = await screen.findByLabelText(/^提前离场队员/);
    expect(within(select).getByRole('option', { name: '测试成员乙' })).toBeInTheDocument();
    expect(within(select).queryByRole('option', { name: '测试成员甲' })).not.toBeInTheDocument();
    const button = screen.getByRole('button', { name: '按提前离场闭合' });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^提前离场原因/), { target: { value: '身体不适' } });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByText(/本段工时和贡献均记为 0，原因会记入记录/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '确认提前离场' }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(close.mock.calls[0]?.[2]).toMatchObject({ participationIdentityId: 'ineligible', reason: '身体不适' });
  });
  it('名单权限被拒绝时不提供提前离场提交', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockRejectedValue(new ApiError({ code: 30100, status: 403, message: '无权操作' }));
    const close = vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyClose');
    await mount();
    expect(await screen.findByText('没有权限执行此操作')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '按提前离场闭合' })).not.toBeInTheDocument();
    expect(close).not.toHaveBeenCalled();
  });
  it('确认后等待浏览器锁时切换账号，不得以新账号执行旧意图', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [ineligible], total: 1, page: 1, pageSize: 50 }));
    const close = vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyClose');
    await mount();
    fireEvent.change(await screen.findByLabelText(/^提前离场原因/), { target: { value: '身体不适' } });
    const button = screen.getByRole('button', { name: '按提前离场闭合' });
    await waitFor(() => expect(button).toBeEnabled());
    let release!: () => void;
    let locked = false;
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_name: string, _options: unknown, callback: () => unknown) => new Promise((resolve) => { locked = true; release = () => resolve(callback()); }) } });
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: '确认提前离场' }));
    await waitFor(() => expect(locked).toBe(true));
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await act(async () => release());
    expect(close).not.toHaveBeenCalled();
  });
  it('响应缺少可信回执时保留锁，不当作已完成', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [ineligible], total: 1, page: 1, pageSize: 50 }));
    const close = vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyClose').mockResolvedValue(response({ eventTypeCode: 'early_departure_close' }) as never);
    await mount();
    fireEvent.change(await screen.findByLabelText(/^提前离场原因/), { target: { value: '身体不适' } });
    const button = screen.getByRole('button', { name: '按提前离场闭合' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: '确认提前离场' }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(close).toHaveBeenCalledOnce();
    expect(button).toBeDisabled();
  });
  it.each([true, false])('只在提前离场回执与原目标匹配=%s 时解除待确认', async (matches) => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'early', 'saved-early-key', { participationIdentityId: 'ineligible', reason: 'private reason' });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [ineligible], total: 1, page: 1, pageSize: 50 }));
    vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt').mockResolvedValue(response({ status: 'committed', eventId: 'synthetic-event', occurredAt: at, participationIdentityId: matches ? 'ineligible' : 'wrong-target', actionCode: 'early_departure_close' }));
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    if (matches) {
      expect(await screen.findByText(/已确认提前离场操作于.*提交，当前状态请以名单为准/)).toBeInTheDocument();
      expect(screen.queryByText(/已确认提前离场：.*该服务段工时和贡献均记为 0/)).not.toBeInTheDocument();
      expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).toBeNull();
    } else {
      expect(await screen.findByText(/暂时无法核对结果/)).toBeInTheDocument();
      expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).not.toBeNull();
    }
  });
  it('回执请求期间切换账号，不释放原账号待确认记录', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'early', 'saved-early-key', { participationIdentityId: 'ineligible', reason: 'private reason' });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [ineligible], total: 1, page: 1, pageSize: 50 }));
    let resolveReceipt!: (value: ReturnType<typeof response>) => void;
    vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt').mockReturnValue(new Promise((resolve) => { resolveReceipt = resolve as typeof resolveReceipt; }));
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await waitFor(() => expect(resolveReceipt).toBeDefined());
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await act(async () => resolveReceipt(response({ status: 'committed', eventId: 'evt', occurredAt: at, participationIdentityId: 'ineligible', actionCode: 'early_departure_close' })));
    expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).not.toBeNull();
    expect(screen.queryByText(/已确认提前离场/)).not.toBeInTheDocument();
  });
  it('请求结果未知后，刷新页面仍阻止再次提交且不丢失待核对记录', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(response({ items: [ineligible], total: 1, page: 1, pageSize: 50 }));
    const close = vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyClose').mockRejectedValue(new Error('synthetic network failure'));
    await mount();
    fireEvent.change(await screen.findByLabelText(/^提前离场原因/), { target: { value: '身体不适' } });
    const button = screen.getByRole('button', { name: '按提前离场闭合' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: '确认提前离场' }));
    await screen.findByText(/没有收到操作结果/);
    expect(close).toHaveBeenCalledOnce();
    cleanup();
    await mount();
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '按提前离场闭合' })).toBeDisabled();
    vi.spyOn(api.app, 'AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt').mockResolvedValue(response({ status: 'unknown' }));
    fireEvent.click(screen.getByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(/暂时查不到结果/)).toBeInTheDocument();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe('真实数据源现场作业', () => {
  it.each(['proxy', 'bulk'] as const)('核查 %s 回执等待锁时切场次，返回后仍可核查原操作', async (kind) => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, kind, 'saved-pending-key', {});
    let resume!: () => void;
    let locked = false;
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_name: string, _options: unknown, callback: () => unknown) => {
        locked = true;
        return new Promise((resolve) => { resume = () => resolve(callback()); });
      },
    } });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    if (kind === 'proxy') {
      vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupProxyPunch').mockResolvedValue(
        response({ status: 'committed', eventId: 'event-one', occurredAt: at, participationIdentityId: 'eligible', actionCode: 'check_in' }),
      );
    } else {
      vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupBulkPunch').mockResolvedValue(
        response({ status: 'committed', jobId: 'job-one', jobStatus: 'pending', actionCode: 'check_in' }),
      );
    }
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await waitFor(() => expect(locked).toBe(true));
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    await act(async () => resume());
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-one' } });
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).not.toBeNull();
  });

  it('批量回执等待锁时换账号，不释放原账号的操作记录', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'bulk', 'saved-account-key', {});
    let resume!: () => void;
    let locked = false;
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_name: string, _options: unknown, callback: () => unknown) => {
        locked = true;
        return new Promise((resolve) => { resume = () => resolve(callback()); });
      },
    } });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupBulkPunch').mockResolvedValue(
      response({ status: 'committed', jobId: 'job-one', jobStatus: 'pending', actionCode: 'check_in' }),
    );
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await waitFor(() => expect(locked).toBe(true));
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await act(async () => resume());
    expect(screen.queryByText('批量任务')).not.toBeInTheDocument();
    act(() => useSession.setState({ me: { userId: 'operator-one' } as never }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(localStorage.getItem(`srvf.onsite.pending.v1.${scope}`)).not.toBeNull();
  });

  it('刷新后仅用保存的 key 查单次回执，unknown 不解锁，committed 才显示事件', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'proxy', 'saved-event-key', { secret: 'not sent again' });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const write = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch');
    const lookup = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupProxyPunch')
      .mockResolvedValueOnce(response({ status: 'unknown' }))
      .mockResolvedValueOnce(response({ status: 'committed', eventId: 'event-one', occurredAt: at, participationIdentityId: 'eligible', actionCode: 'check_in' }));
    await mount();
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(/暂时查不到结果/)).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith('activity-one', 'session-one', { eventKey: 'saved-event-key' });
    expect(screen.getByRole('button', { name: '提交代签' })).toBeDisabled();
    expect(localStorage.length).toBeGreaterThan(0);
    cleanup();
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(/已确认代签到/)).toBeInTheDocument();
    expect(screen.queryByText(/没有收到操作结果/)).not.toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    expect(screen.queryByText(/已确认代签到/)).not.toBeInTheDocument();
  });

  it('批量回执仅确认任务已创建，并读取任务进度', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'bulk', 'saved-bulk-key', {});
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const lookup = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupBulkPunch')
      .mockResolvedValue(response({ status: 'committed', jobId: 'job-one', jobStatus: 'pending', actionCode: 'check_in' }));
    const job = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerGetBulkPunchJob')
      .mockResolvedValue(response({ jobId: 'job-one', statusCode: 'pending', total: 1, succeeded: 0, failed: 0, skipped: 0 }) as never);
    const write = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob');
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(/已确认批量任务创建/)).toBeInTheDocument();
    expect(lookup).toHaveBeenCalledWith('activity-one', 'session-one', { operationKey: 'saved-bulk-key' });
    await waitFor(() => expect(job).toHaveBeenCalledWith('activity-one', 'job-one'));
    expect(write).not.toHaveBeenCalled();
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    expect(screen.queryByText('批量任务')).not.toBeInTheDocument();
  });

  it('回执缺少必要字段时保持锁定', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'proxy', 'saved-broken-key', {});
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupProxyPunch')
      .mockResolvedValue(response({ status: 'committed' }));
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    expect(await screen.findByText(/暂时无法核对结果/)).toBeInTheDocument();
    expect(screen.getByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '提交代签' })).toBeDisabled();
  });

  it('核查途中换账号，旧回执不能解除原账号锁或显示给新账号', async () => {
    const scope = await onsiteWriteScope('real', 'operator-one', 'activity-one', 'session-one');
    await reserveOnsiteWrite(scope, 'proxy', 'saved-switch-key', {});
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    let finish!: (value: unknown) => void;
    const lookup = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerLookupProxyPunch')
      .mockImplementation(() => new Promise((resolve) => { finish = resolve; }) as never);
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '核查操作结果' }));
    await waitFor(() => expect(lookup).toHaveBeenCalledOnce());
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await act(async () => finish(response({ status: 'committed', eventId: 'event-one', occurredAt: at, participationIdentityId: 'eligible', actionCode: 'check_in' })));
    expect(screen.queryByText(/已确认代签到/)).not.toBeInTheDocument();
    act(() => useSession.setState({ me: { userId: 'operator-one' } as never }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
  });
  it('整场次名单中已知岗位要求定位时，获取定位前不能提交', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [{ ...eligible, locationRequired: true }], total: 1, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob');
    await mount();
    const all = await screen.findByRole('radio', { name: '整场次' });
    await waitFor(() => expect(all).toBeEnabled());
    fireEvent.click(all);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '批量核对' } });
    expect(screen.getByRole('button', { name: '为整场次批量签到' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '获取定位' })).toBeInTheDocument();
    expect(bulk).not.toHaveBeenCalled();
  });

  it('整场次未加载完整名单时可主动提供定位，并随批量请求发送', async () => {
    let position: { longitude: number; latitude: number; accuracy: number } | null = null;
    vi.spyOn(hooks, 'useGeolocation').mockImplementation(() => ({
      state: position ? 'ready' : 'idle', position, error: null,
      request: () => { position = { longitude: 114.1, latitude: 22.5, accuracy: 20 }; },
    }));
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 51, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    await mount();
    const all = await screen.findByRole('radio', { name: '整场次' });
    await waitFor(() => expect(all).toBeEnabled());
    fireEvent.click(all);
    expect(screen.getByText(/部分岗位可能要求定位/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '获取定位' }));
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '批量核对' } });
    fireEvent.click(screen.getByRole('button', { name: '为整场次批量签到' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    await waitFor(() => expect(bulk).toHaveBeenCalledWith('activity-one', 'session-one', expect.objectContaining({
      location: { longitude: 114.1, latitude: 22.5, accuracy: 20 },
    })));
  });

  it('可确认未提交的代签业务拒绝解除锁定并允许修正', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const path = '/api/app/v1/my/managed-activities/activity-one/onsite/sessions/session-one/proxy-punch';
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockRejectedValue(new ApiError({ code: 22090, status: 400, message: '需要定位', method: 'POST', path, data: { code: 22090 } }));
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '核对身份' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    await waitFor(() => expect(proxy).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('button', { name: '提交代签' })).toBeEnabled());
    expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(0);
  });

  it('批量提交后切换场次，成功回执仍可释放旧场次锁', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    let finish!: (value: unknown) => void;
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockImplementation(() => new Promise((resolve) => { finish = resolve; }) as never);
    await mount();
    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).toBeEnabled());
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '批量核对' } });
    fireEvent.click(screen.getByRole('button', { name: '为所选 1 人批量签到' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    await waitFor(() => expect(bulk).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-one' } });
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    await act(async () => finish(response({ jobId: 'test-job' })));
    await waitFor(() => expect(screen.queryByText(/没有收到操作结果/)).not.toBeInTheDocument());
    expect(bulk).toHaveBeenCalledOnce();
  });
  it.each(['success', 'unknown'] as const)('切换场次后原请求 %s 仍正确处理，回切无需重复发送', async (outcome) => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    let finish!: (value: unknown) => void;
    let fail!: (error: unknown) => void;
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockImplementation(() => new Promise((resolve, reject) => { finish = resolve; fail = reject; }) as never);
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '核对身份' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    await waitFor(() => expect(proxy).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-one' } });
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    await act(async () => {
      if (outcome === 'success') finish(response({ occurredAt: at, eventTypeCode: 'check_in' }));
      else fail(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    });
    if (outcome === 'success') {
      await waitFor(() => expect(screen.queryByText(/没有收到操作结果/)).not.toBeInTheDocument());
      expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(0);
    } else {
      expect(screen.getByText(/没有收到操作结果/)).toBeInTheDocument();
      expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(1);
    }
    expect(proxy).toHaveBeenCalledOnce();
  });

  it('预留操作期间切场次，旧页面不再发送请求并释放预留', async () => {
    let resume!: () => void;
    let calls = 0;
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
      request: (_name: string, _options: unknown, callback: () => unknown) => {
        calls += 1;
        if (calls > 1) return Promise.resolve(callback());
        return new Promise((resolve) => { resume = () => resolve(callback()); });
      },
    } });
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch');
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '核对身份' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    await waitFor(() => expect(calls).toBe(1));
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    await act(async () => resume());
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(0));
    expect(proxy).not.toHaveBeenCalled();
  });
  it('只允许服务端指定目标，确认前不发写请求，写后刷新并隔离场次空态', async () => {
    let punched = false;
    const roster = vi
      .spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
      .mockImplementation(async (_activityId, sessionId) => {
        const items =
          sessionId === 'session-two'
            ? []
            : [
                punched ? { ...eligible, state: 'present' as const, allowedAction: null } : eligible,
                ineligible,
              ];
        return response({ items, total: items.length, page: 1, pageSize: 50 });
      });
    const proxy = vi
      .spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockImplementation(async () => {
        punched = true;
        return response({ occurredAt: at, eventTypeCode: 'check_in' }) as never;
      });
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    expect(within(member).queryByText('测试成员乙', { exact: false })).not.toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(1);
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '合成身份核对' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    expect(proxy).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    await waitFor(() =>
      expect(proxy).toHaveBeenCalledWith(
        'activity-one',
        'session-one',
        expect.objectContaining({
          participationIdentityId: 'eligible',
          actionCode: 'check_in',
          eventKey: expect.any(String),
        }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole('checkbox')).not.toBeInTheDocument());
    await waitFor(() => expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(0));
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    expect(await screen.findByText('本场次没有考勤名单')).toBeInTheDocument();
    expect(roster).toHaveBeenLastCalledWith('activity-one', 'session-two', { page: 1, pageSize: 50 });
  });

  it('后续页故障不回退到整场次写入，并可重试', async () => {
    let failed = true;
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockImplementation(
      async (_activityId, _sessionId, query) => {
        const page = query?.page ?? 1;
        if (page === 2 && failed) throw new ApiError({ code: -1, status: 0, message: "网络中断" });
        return response({ items: [page === 1 ? eligible : ineligible], total: 51, page, pageSize: 50 });
      },
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob');
    await mount();
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
    await screen.findByText("更多队员加载失败");
    expect(screen.getAllByText("测试成员甲", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /为所选.*批量签到/ })).toBeDisabled();
    expect(bulk).not.toHaveBeenCalled();
    failed = false;
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect((await screen.findAllByText('测试成员乙')).length).toBeGreaterThan(0);
  });

  it('批量确认只提交已选且服务端允许的身份，HTTP 错误后保持锁定', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible, ineligible], total: 2, page: 1, pageSize: 50 }),
    );
    const bulk = vi
      .spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: 40000, status: 400, message: '合成业务失败', method: 'POST' }));
    await mount();
    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).toBeEnabled());
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '合成批量核对' } });
    const submit = screen.getByRole('button', { name: '为所选 1 人批量签到' });
    const confirm = () => {
      fireEvent.click(submit);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    };
    expect(bulk).not.toHaveBeenCalled();
    confirm();
    await waitFor(() => expect(bulk).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(submit).toBeDisabled());
    expect(bulk.mock.calls[0]).toEqual([
      'activity-one',
      'session-one',
      {
        actionCode: 'check_in',
        reason: '合成批量核对',
        participationIdentityIds: ['eligible'],
        operationKey: expect.any(String),
      },
    ]);
    expect(bulk).toHaveBeenCalledTimes(1);
    expect(Object.keys(localStorage).filter((key) => key.startsWith('srvf.onsite.pending.v1.'))).toHaveLength(1);
  });

  it('保留真实环境整场次批量，明确确认并使用原有 selection 契约', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: 40000, status: 400, message: '合成业务失败', method: 'POST' }));
    await mount();
    const all = await screen.findByRole('radio', { name: '整场次' });
    await waitFor(() => expect(all).toBeEnabled());
    fireEvent.click(all);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '合成整场次核对' } });
    fireEvent.click(screen.getByRole('button', { name: '为整场次批量签到' }));
    expect(bulk).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    await waitFor(() => expect(bulk).toHaveBeenCalledWith('activity-one', 'session-one', expect.objectContaining({
      actionCode: 'check_in', reason: '合成整场次核对', selection: { mode: 'session-all' }, operationKey: expect.any(String),
    })));
    expect(bulk.mock.calls[0][2]).not.toHaveProperty('participationIdentityIds');
  });

  it('写入结果未知后，即使表单改变也不能再次发起或生成新操作键', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    await mount();
    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).toBeEnabled());
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '合成批量核对' } });
    fireEvent.click(screen.getByRole('button', { name: '为所选 1 人批量签到' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '变更后的原因' } });
    expect(screen.getByRole('button', { name: '为所选 1 人批量签到' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-two' } });
    fireEvent.change(screen.getByLabelText('场次'), { target: { value: 'session-one' } });
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(bulk).toHaveBeenCalledOnce();
  });

  it('代签结果未知后，定位更新也不能发起另一笔代签', async () => {
    let position = { longitude: 114.1, latitude: 22.5, accuracy: 20 };
    vi.spyOn(hooks, 'useGeolocation').mockImplementation(() => ({
      state: 'ready', position, error: null, request: vi.fn(),
    }));
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [{ ...eligible, locationRequired: true }], total: 1, page: 1, pageSize: 50 }),
    );
    const proxy = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerProxyPunch')
      .mockRejectedValue(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    await mount();
    const member = await screen.findByRole('combobox', { name: /^队员/ });
    await waitFor(() => expect(member).toBeEnabled());
    fireEvent.change(member, { target: { value: 'eligible' } });
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '合成身份核对' } });
    fireEvent.click(screen.getByRole('button', { name: '提交代签' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认代签' }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    position = { longitude: 114.2, latitude: 22.6, accuracy: 15 };
    fireEvent.change(screen.getByLabelText(/^代签原因/), { target: { value: '核对后位置更新' } });
    expect(screen.getByRole('button', { name: '提交代签' })).toBeDisabled();
    expect(proxy).toHaveBeenCalledOnce();
  });

  it('未知结果在刷新后仍被锁定，换账号隔离且不保存表单、成员或坐标明文', async () => {
    vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
      response({ items: [eligible], total: 1, page: 1, pageSize: 50 }),
    );
    const bulk = vi.spyOn(api.app, 'AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob')
      .mockRejectedValue(new ApiError({ code: -1, status: 0, message: '网络中断', method: 'POST' }));
    await mount();
    const checkbox = await screen.findByRole('checkbox');
    await waitFor(() => expect(checkbox).toBeEnabled());
    fireEvent.click(checkbox);
    fireEvent.change(screen.getByLabelText(/^批量原因/), { target: { value: '隐私测试原因' } });
    fireEvent.click(screen.getByRole('button', { name: '为所选 1 人批量签到' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认发起' }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    const guardKey = Object.keys(localStorage).find((key) => key.startsWith('srvf.onsite.pending.v1.'));
    expect(guardKey).toBeDefined();
    const stored = localStorage.getItem(guardKey!)!;
    expect(guardKey + stored).not.toMatch(/operator-one|session-one|activity-one|eligible|隐私测试原因/);
    expect(JSON.parse(stored)).toEqual(expect.objectContaining({ operationKey: expect.any(String), payloadDigest: expect.stringMatching(/^[0-9a-f]{64}$/) }));
    cleanup();
    await mount();
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    act(() => useSession.setState({ me: { userId: 'operator-two' } as never }));
    await waitFor(() => expect(screen.queryByText(/没有收到操作结果/)).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeEnabled());
    act(() => useSession.setState({ me: { userId: 'operator-one' } as never }));
    expect(await screen.findByText(/没有收到操作结果/)).toBeInTheDocument();
    expect(bulk).toHaveBeenCalledOnce();
  });
});
