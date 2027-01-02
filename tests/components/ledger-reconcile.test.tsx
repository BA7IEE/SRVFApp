import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import * as transport from '@/api/transport';
import { ApiError } from '@/api/errors';
import LedgerPage from '@/features/ledger/LedgerPage';
import type * as sessionApi from '@/auth/session';
import type * as ledgerApi from '@/features/ledger/api';

const owner = vi.hoisted(() => ({ userId: 'A', memberId: 'a' }));
vi.mock('@/auth/session', async (original) => ({
  ...(await original<typeof sessionApi>()),
  useMe: () => owner,
}));
vi.mock('@/features/ledger/api', async (original) => ({
  ...(await original<typeof ledgerApi>()),
  useParticipationSummary: () => ({ isPending: true }),
  useTimeProof: () => ({ isPending: true }),
  useActivityTitles: () => ({ data: [] }),
}));

const end = '已显示全部已入账的明细记录';
const row = (n: number) => ({
  entryKey: '记录-' + n, activityId: 'activity', sessionId: 'session', participationIdentityId: 'member',
  activityTitle: '记录-' + n, sessionName: '上午场', entryTypeCode: 'service_credit',
  ledgerDate: new Date(Date.UTC(2026, 0, n)).toISOString().slice(0, 10),
  serviceHoursDelta: 1, recognizedPointsDelta: 0, creditedPointsDelta: 0, cappedOutPointsDelta: 0,
});
type LedgerRow = ReturnType<typeof row>;
interface LedgerPageData { page: number; pageSize?: number; total: number; items: LedgerRow[] }
interface LedgerMockState {
  before: (page: number) => Promise<void>;
  rewrite?: (page: number, data: LedgerPageData, call: number) => LedgerPageData;
}
function setup(count = 201, reactStrictMode = false) {
  const rows: LedgerRow[] = Array.from({ length: count }, (_, index) => row(index + 1));
  const calls: number[] = [];
  const requests: Array<{ page: number; owner: string }> = [];
  const state: LedgerMockState = { before: (_page: number) => Promise.resolve() };
  vi.spyOn(api.app, 'AppMyParticipationLedgerControllerList').mockImplementation(async (query) => {
    const page = query?.page ?? 1;
    calls.push(page);
    requests.push({ page, owner: owner.memberId });
    let data: LedgerPageData = { page, pageSize: query?.pageSize, total: rows.length, items: rows.slice((page - 1) * 100, page * 100) };
    if (state.rewrite) data = state.rewrite(page, data, calls.length);
    await state.before(page);
    return { code: 0, message: 'ok', data } as never;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = () => <QueryClientProvider client={client}><MemoryRouter><LedgerPage /></MemoryRouter></QueryClientProvider>;
  const mount = () => render(view(), { reactStrictMode });
  const mounted = mount();
  return { rows, calls, requests, state, revisit: mount, change: () => mounted.rerender(view()), ...mounted };
}
afterEach(() => {
  cleanup();
  owner.memberId = 'a';
  vi.restoreAllMocks();
});
const more = () => fireEvent.click(screen.getByText('加载更多'));
function apply(type: string) {
  fireEvent.click(screen.getByRole('button', { name: '筛选' }));
  const panel = within(screen.getByRole('dialog', { name: '筛选明细记录' }));
  fireEvent.change(panel.getByLabelText('明细记录类型'), { target: { value: type } });
  fireEvent.click(panel.getByText('应用筛选'));
}
const keys = () => screen.getAllByText(/^记录-\d+$/).map((node) => node.textContent);
const ordered = (items: LedgerRow[]) => [...items].sort(
  (left, right) =>
    right.ledgerDate.localeCompare(left.ledgerDate) ||
    left.activityId.localeCompare(right.activityId) ||
    left.entryTypeCode.localeCompare(right.entryTypeCode) ||
    left.entryKey.localeCompare(right.entryKey),
).map((item) => item.entryKey);

it('严格模式下首次进入只请求第 1、3 页，返回仍按已读深度刷新', async () => {
  const { calls, rows, unmount, revisit } = setup(201, true);
  await screen.findByText('记录-201');
  expect(calls).toEqual([1, 3]);
  expect(keys()).toEqual(['记录-201']);
  more();
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2]);
  unmount();
  rows.push(row(202));
  revisit();
  await screen.findByText('记录-202', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  expect(keys()).toEqual(ordered(rows));
});

it('挂载后立即离开不发出首页请求，已发出的请求仍能取消', async () => {
  const send = vi.spyOn(transport, 'withSignal');
  const { calls, state, unmount, revisit } = setup(201, true);
  unmount();
  await act(async () => Promise.resolve());
  expect(calls).toEqual([]);

  let release!: () => void;
  state.before = () => new Promise<void>((resolve) => { release = resolve; });
  const next = revisit();
  await waitFor(() => expect(calls).toEqual([1]));
  const signal = send.mock.calls.at(-1)?.[0];
  expect(signal?.aborted).toBe(false);
  next.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => release());
  expect(calls).toEqual([1]);
});

it('严格模式下打开账本详情只查一次本人分录', async () => {
  vi.spyOn(api.app, 'AppActivitiesControllerFindOne').mockResolvedValue({ data: { sessions: [] } } as never);
  setup(1, true);
  fireEvent.click(await screen.findByText('记录-1'));
  await screen.findByText('本笔时长变动');
  expect(vi.mocked(api.app.AppMyParticipationLedgerControllerList).mock.calls).toEqual([
    [{ page: 1, pageSize: 100 }],
    [{ activityId: 'activity', entryKey: '记录-1', page: 1, pageSize: 20 }],
  ]);
});

it('先看 1、3，补记到第 150 位后第 200 笔移到尾页，核全 202 个唯一键才结束', async () => {
  const { rows, calls } = setup();
  await screen.findByText('记录-201');
  expect(calls).toEqual([1, 3]);
  rows.splice(149, 0, { ...row(150), entryKey: '记录-0', activityTitle: '记录-0' });
  more();
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  expect(keys()).toHaveLength(202);
  expect(new Set(keys())).toEqual(new Set(rows.map((item) => item.entryKey)));
  expect(keys().slice(0, 2)).toEqual(['记录-201', '记录-200']);
});

it('未变化不追加请求，返回时重读已浏览页', async () => {
  const { calls, unmount, revisit, rows } = setup();
  await screen.findByText('记录-201');
  const next = screen.getByText('加载更多');
  fireEvent.click(next);
  fireEvent.click(next);
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2]);
  unmount();
  rows.push(row(202));
  revisit();
  await screen.findByText('记录-202', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
});

it('补记跨到新尾页，重读中断后仅手动恢复并能继续往前查', async () => {
  const { rows, calls, state } = setup(300);
  await screen.findByText('记录-300');
  rows.push(row(301));
  state.before = async (page) => { if (page === 4) throw new Error('断网'); };
  more();
  await screen.findByText('没有读取到完整结果，请重试。');
  expect(screen.queryByText(end)).toBeNull();
  expect(calls).toEqual([1, 3, 2, 1, 4]);
  state.before = async () => {};
  fireEvent.click(screen.getByText('重新加载'));
  await screen.findByText('记录-301');
  more();
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(new Set(keys()).size).toBe(301);
});

it('重复键持续存在时停下，不能误报全部或无限重读', async () => {
  const { rows, calls } = setup();
  await screen.findByText('记录-201');
  rows[199] = row(201);
  more();
  await screen.findByText('记录还没核全');
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  expect(screen.queryByText(end)).toBeNull();
  expect(screen.getAllByText('记录-201')).toHaveLength(1);
});

it('筛选中迟回，清除后换类型沿用同一笔请求，返回仍按最后条件显示', async () => {
  const { rows, calls, state, unmount, revisit } = setup();
  await screen.findByText('记录-201');
  rows[149].entryTypeCode = 'contribution_credit';
  let release!: () => void;
  state.before = () => new Promise<void>((resolve) => { release = resolve; });
  apply('service_credit');
  fireEvent.click(screen.getByText('清除筛选'));
  apply('contribution_credit');
  await act(async () => release());
  await screen.findByText('共 1 条符合条件的明细记录');
  expect(keys()).toEqual(['记录-150']);
  expect(calls).toEqual([1, 3, 2]);
  state.before = async () => {};
  unmount();
  revisit();
  await screen.findByText('共 1 条符合条件的明细记录');
  expect(keys()).toEqual(['记录-150']);
});

it('换队员后旧页迟回不会覆盖当前记录，筛选也不沿用', async () => {
  const { rows, change, state } = setup();
  await screen.findByText('记录-201');
  let release!: () => void;
  state.before = () => new Promise<void>((resolve) => { release = resolve; });
  apply('service_credit');
  rows.splice(0, rows.length, row(333));
  state.before = async () => {};
  owner.memberId = 'b';
  change();
  await act(async () => release());
  await screen.findByText('记录-333');
  expect(keys()).toEqual(['记录-333']);
  expect(screen.queryByText('清除筛选')).toBeNull();
});

it('翻页时本人接口拒绝访问，不再显示已缓存的记录', async () => {
  const { state, calls } = setup();
  await screen.findByText('记录-201');
  state.before = async () => { throw new ApiError({ status: 403, code: 10101, message: '无权读取' }); };
  more();
  await screen.findByText('暂时无法查看本人记录');
  expect(screen.queryByText('记录-201')).toBeNull();
  expect(screen.queryByText(end)).toBeNull();
  expect(calls).toEqual([1, 3, 2]);
});

it('重读期间又有补记，停在不完整提示，手动重试才继续', async () => {
  const { rows, calls, state } = setup();
  await screen.findByText('记录-201');
  rows.push(row(202));
  state.before = async (page) => { if (page === 1) rows.push(row(203)); };
  more();
  await screen.findByText('记录还没核全', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  expect(screen.queryByText(end)).toBeNull();
  state.before = async () => {};
  fireEvent.click(screen.getByText('重新加载'));
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(new Set(keys()).size).toBe(203);
});

it('手动重试中又有补记时重新核对一次，不沿用上一轮的核对结果', async () => {
  const { rows, calls, state } = setup();
  await screen.findByText('记录-201');
  rows.push(row(202));
  let release!: () => void;
  state.before = async (page) => {
    if (page !== 1) return;
    // 第 1 页已经取了快照。首次自动核对和手动重试都在读尾页前再补一笔。
    if (rows.length < 204) rows.push(row(rows.length + 1));
    else await new Promise<void>((resolve) => { release = resolve; });
  };
  more();
  await screen.findByText('记录还没核全', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  expect(screen.queryByText(end)).toBeNull();

  fireEvent.click(screen.getByText('重新加载'));
  await waitFor(() => expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 3, 2, 1]), { timeout: 5000 });
  expect(screen.getByText('正在重新核对明细…')).toBeInTheDocument();
  expect(screen.queryByText('重新加载')).toBeNull();
  expect(screen.queryByText(end)).toBeNull();
  await act(async () => release());
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 3, 2, 1, 3, 2]);
  expect(keys()).toEqual(ordered(rows));
  expect(new Set(keys()).size).toBe(204);
});

it('记录未变化时翻完已读页即停止，不循环重取且保持原顺序', async () => {
  const { rows, calls } = setup();
  await screen.findByText('记录-201');
  expect(calls).toEqual([1, 3]);
  more();
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2]);
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(calls).toEqual([1, 3, 2]);
  expect(keys()).toEqual(ordered(rows));
  expect(keys()).toHaveLength(201);
  expect(new Set(keys()).size).toBe(201);
});

it('补记重取已读页尾页首败时不报全部，重试后 202 条有序唯一且不漏原第 200 笔', async () => {
  const { rows, calls, state } = setup();
  await screen.findByText('记录-201');
  rows.splice(149, 0, { ...row(150), entryKey: '记录-0', activityTitle: '记录-0' });
  let failTail = true;
  let rejectTail!: (reason?: unknown) => void;
  state.before = (page) => {
    if (page === 3 && failTail) {
      failTail = false;
      return new Promise<void>((_resolve, reject) => { rejectTail = reject; });
    }
    return Promise.resolve();
  };
  more();
  await screen.findByText('正在重新核对明细…', {}, { timeout: 5000 });
  await waitFor(() => expect(calls).toEqual([1, 3, 2, 1, 3]));
  expect(screen.queryByText(end)).toBeNull();
  await act(async () => rejectTail(new Error('断网')));
  await screen.findByText('记录还没核全', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3]);
  expect(screen.queryByText(end)).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(calls).toEqual([1, 3, 2, 1, 3]);
  state.before = async () => {};
  fireEvent.click(screen.getByText('重新加载'));
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(screen.queryByText('记录还没核全')).toBeNull();
  expect(calls).toEqual([1, 3, 2, 1, 3, 1, 3, 2]);
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(calls).toEqual([1, 3, 2, 1, 3, 1, 3, 2]);
  const shown = keys();
  expect(shown).toEqual(ordered(rows));
  expect(shown).toHaveLength(202);
  expect(new Set(shown).size).toBe(202);
  expect(shown).toContain('记录-200');
  expect(shown.indexOf('记录-200')).toBe(1);
});

it('补记重取时旧尾页迟回不得报全部，手动重试后补齐 202 条', async () => {
  const { rows, calls, state } = setup();
  await screen.findByText('记录-201');
  const staleTail = { ...rows[200] };
  rows.splice(149, 0, { ...row(150), entryKey: '记录-0', activityTitle: '记录-0' });
  let releaseLate!: () => void;
  let holdTail = true;
  state.before = (page) => {
    if (page === 3 && holdTail) {
      holdTail = false;
      return new Promise<void>((resolve) => { releaseLate = resolve; });
    }
    return Promise.resolve();
  };
  state.rewrite = (page, data, call) => (page === 3 && call === 5 ? { ...data, total: 201, items: [staleTail] } : data);
  more();
  await screen.findByText('正在重新核对明细…', {}, { timeout: 5000 });
  await waitFor(() => expect(calls).toEqual([1, 3, 2, 1, 3]));
  expect(screen.queryByText(end)).toBeNull();
  await act(async () => releaseLate());
  await screen.findByText('记录还没核全', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  expect(screen.queryByText(end)).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  state.rewrite = undefined;
  state.before = async () => {};
  fireEvent.click(screen.getByText('重新加载'));
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(screen.queryByText('记录还没核全')).toBeNull();
  expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 3, 2]);
  const shown = keys();
  expect(shown).toEqual(ordered(rows));
  expect(shown).toHaveLength(202);
  expect(new Set(shown).size).toBe(202);
  expect(shown).toContain('记录-200');
  expect(shown.indexOf('记录-200')).toBe(1);
});

it('尾页失败恢复重试中换队员，旧查询迟回不污染新队员结果', async () => {
  const { rows, calls, requests, state, change } = setup();
  await screen.findByText('记录-201');
  rows.splice(149, 0, { ...row(150), entryKey: '记录-0', activityTitle: '记录-0' });
  let failTail = true;
  state.before = async (page) => {
    if (page === 3 && failTail) { failTail = false; throw new Error('断网'); }
  };
  more();
  await screen.findByText('记录还没核全', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3]);
  let releaseRetry!: () => void;
  let holdRetry = true;
  state.before = (page) => {
    if (page === 1 && holdRetry) {
      holdRetry = false;
      return new Promise<void>((resolve) => { releaseRetry = resolve; });
    }
    return Promise.resolve();
  };
  fireEvent.click(screen.getByText('重新加载'));
  await screen.findByText('正在重新核对明细…', {}, { timeout: 5000 });
  await waitFor(() => expect(calls).toEqual([1, 3, 2, 1, 3, 1]));
  state.before = async () => {};
  rows.splice(0, rows.length, row(333));
  owner.memberId = 'b';
  change();
  await screen.findByText('记录-333', {}, { timeout: 5000 });
  expect(keys()).toEqual(['记录-333']);
  expect(screen.queryByText('记录还没核全')).toBeNull();
  expect(screen.queryByText('记录-201')).toBeNull();
  await act(async () => releaseRetry());
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(keys()).toEqual(['记录-333']);
  expect(requests.filter((request) => request.owner === 'b')).toEqual([{ page: 1, owner: 'b' }]);
  expect(calls).toEqual([1, 3, 2, 1, 3, 1, 1]);
});

it('尾页失败恢复重试中换筛选，旧查询迟回按新筛选显示', async () => {
  const { rows, calls, state } = setup();
  await screen.findByText('记录-201');
  rows.splice(149, 0, { ...row(150), entryKey: '记录-0', activityTitle: '记录-0', entryTypeCode: 'contribution_credit' });
  let failTail = true;
  state.before = async (page) => {
    if (page === 3 && failTail) { failTail = false; throw new Error('断网'); }
  };
  more();
  await screen.findByText('记录还没核全', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3]);
  let releaseRetry!: () => void;
  let holdRetry = true;
  state.before = (page) => {
    if (page === 1 && holdRetry) {
      holdRetry = false;
      return new Promise<void>((resolve) => { releaseRetry = resolve; });
    }
    return Promise.resolve();
  };
  fireEvent.click(screen.getByText('重新加载'));
  await screen.findByText('正在重新核对明细…', {}, { timeout: 5000 });
  await waitFor(() => expect(calls).toEqual([1, 3, 2, 1, 3, 1]));
  state.before = async () => {};
  apply('contribution_credit');
  await act(async () => releaseRetry());
  await screen.findByText('共 1 条符合条件的明细记录', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 1, 3, 2]);
  expect(keys()).toEqual(['记录-0']);
  expect(screen.queryByText(end)).toBeNull();
  expect(screen.queryByText('记录还没核全')).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(calls).toEqual([1, 3, 2, 1, 3, 1, 3, 2]);
});

it('补记重取中间第 2 页首败不报全部，手动重试后 202 条有序唯一且返回续查', async () => {
  const { rows, calls, state, unmount, revisit } = setup();
  await screen.findByText('记录-201');
  rows.splice(149, 0, { ...row(150), entryKey: '记录-0', activityTitle: '记录-0' });
  let page2Attempts = 0;
  let rejectMid!: (reason?: unknown) => void;
  state.before = (page) => {
    if (page === 2) {
      page2Attempts += 1;
      if (page2Attempts === 2) {
        return new Promise<void>((_resolve, reject) => { rejectMid = reject; });
      }
    }
    return Promise.resolve();
  };
  more();
  await screen.findByText('正在重新核对明细…', {}, { timeout: 5000 });
  await waitFor(() => expect(calls).toEqual([1, 3, 2, 1, 3, 2]));
  expect(screen.queryByText(end)).toBeNull();
  await act(async () => rejectMid(new Error('断网')));
  await screen.findByText('记录还没核全', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  expect(screen.queryByText(end)).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  state.before = async () => {};
  fireEvent.click(screen.getByText('重新加载'));
  await screen.findByText(end, {}, { timeout: 5000 });
  expect(screen.queryByText('记录还没核全')).toBeNull();
  expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 3, 2]);
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 3, 2]);
  const shown = keys();
  expect(shown).toEqual(ordered(rows));
  expect(shown).toHaveLength(202);
  expect(new Set(shown).size).toBe(202);
  expect(shown).toContain('记录-200');
  expect(shown.indexOf('记录-200')).toBe(1);
  unmount();
  rows.push(row(202));
  revisit();
  await screen.findByText('记录-202', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 3, 2, 1, 3, 2]);
  const continued = keys();
  expect(continued).toEqual(ordered(rows));
  expect(continued).toHaveLength(203);
  expect(new Set(continued).size).toBe(203);
});

it('重取中间第 2 页失败恢复中换筛选，旧查询迟回不串且清筛后请求有界', async () => {
  const { rows, calls, state } = setup();
  await screen.findByText('记录-201');
  rows.splice(149, 0, { ...row(150), entryKey: '记录-0', activityTitle: '记录-0', entryTypeCode: 'contribution_credit' });
  let page2Attempts = 0;
  state.before = async (page) => {
    if (page === 2) {
      page2Attempts += 1;
      if (page2Attempts === 2) throw new Error('断网');
    }
  };
  more();
  await screen.findByText('记录还没核全', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  let releaseRetry!: () => void;
  let holdRetry = true;
  state.before = (page) => {
    if (page === 1 && holdRetry) {
      holdRetry = false;
      return new Promise<void>((resolve) => { releaseRetry = resolve; });
    }
    return Promise.resolve();
  };
  fireEvent.click(screen.getByText('重新加载'));
  await screen.findByText('正在重新核对明细…', {}, { timeout: 5000 });
  await waitFor(() => expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1]));
  state.before = async () => {};
  apply('contribution_credit');
  await act(async () => releaseRetry());
  await screen.findByText('共 1 条符合条件的明细记录', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 3, 2]);
  expect(keys()).toEqual(['记录-0']);
  expect(screen.queryByText(end)).toBeNull();
  expect(screen.queryByText('记录还没核全')).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 3, 2]);
  fireEvent.click(screen.getByText('清除筛选'));
  await screen.findByText(end, {}, { timeout: 5000 });
  const shown = keys();
  expect(shown).toEqual(ordered(rows));
  expect(shown).toHaveLength(202);
  expect(new Set(shown).size).toBe(202);
  expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 3, 2]);
});

it('重取中间第 2 页失败恢复重试中换队员，旧查询迟回不串且请求有界', async () => {
  const { rows, calls, requests, state, change } = setup();
  await screen.findByText('记录-201');
  rows.splice(149, 0, { ...row(150), entryKey: '记录-0', activityTitle: '记录-0' });
  let page2Attempts = 0;
  state.before = async (page) => {
    if (page === 2) {
      page2Attempts += 1;
      if (page2Attempts === 2) throw new Error('断网');
    }
  };
  more();
  await screen.findByText('记录还没核全', {}, { timeout: 5000 });
  expect(calls).toEqual([1, 3, 2, 1, 3, 2]);
  let releaseRetry!: () => void;
  let holdRetry = true;
  state.before = (page) => {
    if (page === 1 && holdRetry) {
      holdRetry = false;
      return new Promise<void>((resolve) => { releaseRetry = resolve; });
    }
    return Promise.resolve();
  };
  fireEvent.click(screen.getByText('重新加载'));
  await screen.findByText('正在重新核对明细…', {}, { timeout: 5000 });
  await waitFor(() => expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1]));
  state.before = async () => {};
  rows.splice(0, rows.length, row(333));
  owner.memberId = 'b';
  change();
  await screen.findByText('记录-333', {}, { timeout: 5000 });
  expect(keys()).toEqual(['记录-333']);
  expect(screen.queryByText('记录还没核全')).toBeNull();
  expect(screen.queryByText('记录-201')).toBeNull();
  await act(async () => releaseRetry());
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(keys()).toEqual(['记录-333']);
  expect(requests.filter((request) => request.owner === 'b')).toEqual([{ page: 1, owner: 'b' }]);
  expect(calls).toEqual([1, 3, 2, 1, 3, 2, 1, 1]);
});
