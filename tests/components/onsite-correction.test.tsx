import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authBridge } from '@/api/auth-bridge';
import type * as settings from '@/api/settings';
import { PunchCorrectionPanel } from '@/features/manage-people/PunchCorrectionPanel';

const fake = vi.hoisted(() => ({
  accountId: 'operator-a',
  list: vi.fn(),
  receipt: vi.fn(),
  replace: vi.fn(),
  voidEvent: vi.fn(),
}));
vi.mock('@/api/client', () => ({
  api: {
    app: {
      AppManagedPunchReviewControllerList: fake.list,
      AppManagedPunchReviewControllerReceipt: fake.receipt,
      AppManagedActivityOnsitePunchesControllerReplaceEvent: fake.replace,
      AppManagedActivityOnsitePunchesControllerVoidEvent: fake.voidEvent,
    },
  },
}));
vi.mock('@/auth/session', () => ({ useSession: { getState: () => ({ me: { userId: fake.accountId } }) } }));
vi.mock('@/api/settings', async (original) => ({
  ...(await original<typeof settings>()),
  getSettings: () => ({ source: 'real' }),
}));

const occurredAt = '2026-12-06T01:15:00Z';
const active = {
  eventId: 'original-event',
  participationIdentityId: 'identity',
  memberLabel: '测试队员',
  eventType: 'check_in',
  occurredAt,
  state: 'active',
  canCorrect: true,
};
const committed = {
  status: 'committed',
  targetEventId: active.eventId,
  eventId: 'correction-event',
  participationIdentityId: active.participationIdentityId,
  actionCode: 'replace',
  occurredAt,
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('crypto', webcrypto);
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, _options: unknown, callback: () => unknown) => Promise.resolve(callback()),
    },
  });
  fake.accountId = 'operator-a';
  localStorage.clear();
  fake.list.mockImplementation((_activity, session, query) =>
    Promise.resolve({
      data: {
        ...query,
        total: 51,
        items:
          session === 'session-a' && query.page === 1
            ? [
                active,
                {
                  ...active,
                  eventId: 'closed-event',
                  occurredAt: '2026-12-06T01:14:20Z',
                  memberLabel: '已更正队员',
                  state: 'voided',
                  canCorrect: false,
                },
              ]
            : [
                {
                  ...active,
                  eventId: 'another-event',
                  occurredAt: '2026-12-06T01:14:10Z',
                  memberLabel: '另一条事件',
                  eventType: 'early_departure_close',
                  canCorrect: false,
                },
              ],
      },
    }),
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  Reflect.deleteProperty(navigator, 'locks');
  vi.unstubAllGlobals();
});

function mount(sessionId = 'session-a') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PunchCorrectionPanel activityId="activity" sessionId={sessionId} accountId={fake.accountId} />
    </QueryClientProvider>,
  );
}

async function confirmReplace() {
  const button = await screen.findByRole('button', { name: '更正' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(screen.getByText(/替代使用服务器当前时间/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '替代' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/更正原因/), { target: { value: '  合成更正原因  ' } });
  fireEvent.click(screen.getByRole('button', { name: '替代' }));
  expect(fake.replace).not.toHaveBeenCalled();
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '确认替代' }));
}

describe('本场次真实考勤事件更正', () => {
  it('只对允许的原始事件出更正入口，并按场次读取后续页', async () => {
    mount();
    expect(await screen.findByText('测试队员')).toBeInTheDocument();
    expect(screen.getByText('已作废')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '更正' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /加载更多/ }));
    expect(await screen.findByText(/历史提前离场（本段零工时、零贡献）/)).toBeInTheDocument();
    expect(fake.list).toHaveBeenLastCalledWith('activity', 'session-a', { page: 2, pageSize: 50 });
  });

  it('确认作废后只提交一次，成功刷新原始事件；另一个场次重新读取', async () => {
    fake.voidEvent.mockResolvedValue({ data: { eventId: 'void-event', eventTypeCode: 'void', occurredAt } });
    const view = mount();
    const edit = await screen.findByRole('button', { name: '更正' });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    fireEvent.change(screen.getByLabelText(/更正原因/), { target: { value: '作废原因' } });
    fireEvent.click(screen.getByRole('button', { name: '作废' }));
    const confirm = screen.getByRole('button', { name: '确认作废' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await screen.findByText(/已确认作废操作/);
    expect(fake.voidEvent).toHaveBeenCalledExactlyOnceWith('activity', active.eventId, {
      reason: '作废原因',
      operationKey: expect.any(String),
    });
    expect(fake.receipt).not.toHaveBeenCalled();
    await waitFor(() => expect(fake.list).toHaveBeenCalledTimes(2));
    view.unmount();
    mount('session-b');
    expect(await screen.findByText('另一条事件')).toBeInTheDocument();
    expect(screen.queryByText('测试队员')).not.toBeInTheDocument();
    expect(fake.list).toHaveBeenLastCalledWith('activity', 'session-b', { page: 1, pageSize: 50 });
  });

  it('超时后按同一原始事件和操作键读回，unknown 和错配不会放行；重进仍可查', async () => {
    fake.replace.mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
    fake.receipt
      .mockResolvedValueOnce({ data: { status: 'unknown' } })
      .mockResolvedValueOnce({ data: { ...committed, targetEventId: 'other-event' } })
      .mockResolvedValueOnce({ data: committed });
    const page = mount();
    await confirmReplace();
    await screen.findByText(/暂未查到已提交的处理结果/);
    const [activity, targetEventId, body] = fake.replace.mock.calls[0]!;
    expect([activity, targetEventId, body.reason]).toEqual(['activity', active.eventId, '合成更正原因']);
    expect(fake.receipt).toHaveBeenCalledWith('activity', 'session-a', {
      targetEventId,
      actionCode: 'replace',
      operationKey: body.operationKey,
    });
    expect(JSON.stringify(localStorage)).not.toMatch(/合成更正原因|operator-a|测试队员/);
    page.unmount();
    mount();
    const lookup = await screen.findByRole('button', { name: '查询更正结果' });
    fireEvent.click(lookup);
    await screen.findByText(/暂未查到已提交的处理结果/);
    fireEvent.click(lookup);
    await screen.findByText(/已确认替代操作/);
    expect(fake.replace).toHaveBeenCalledTimes(1);
    expect(fake.voidEvent).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '查询更正结果' })).not.toBeInTheDocument();
  });

  it('账号切换后不为旧提交查回执，也不把待确认状态显示给新账号', async () => {
    let rejectWrite: (error: unknown) => void = () => {};
    fake.replace.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectWrite = reject;
        }),
    );
    const old = mount();
    await confirmReplace();
    await waitFor(() => expect(fake.replace).toHaveBeenCalledTimes(1));
    old.unmount();
    authBridge.invalidateIdentity();
    fake.accountId = 'operator-b';
    mount();
    rejectWrite(new DOMException('timeout', 'TimeoutError'));
    const edit = await screen.findByRole('button', { name: '更正' });
    await waitFor(() => expect(edit).toBeEnabled());
    expect(fake.receipt).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '查询更正结果' })).not.toBeInTheDocument();
  });
});

it.each(['南门', '北门', null])('同名同分钟按参与身份辨认岗位，第二岗为 %s', async (positionName) => {
  const north = { ...active, eventId: 'north-event', participationIdentityId: 'north-member' };
  const south = { ...active, eventId: 'south-event', participationIdentityId: 'south-member' };
  fake.list.mockResolvedValue({ data: { items: [south, north], total: 2, page: 1, pageSize: 50 } });
  const roster = [{ ...north, positionName: '北门' }, { ...south, positionName }];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>
    <PunchCorrectionPanel activityId="activity" sessionId="session-a" accountId={fake.accountId} roster={roster} />
  </QueryClientProvider>);
  const edits = await screen.findAllByRole('button', { name: '更正' });
  if (positionName !== '南门') {
    expect(screen.getByText(/同名同时间/)).toBeInTheDocument();
    for (const button of edits) expect(button).toBeDisabled();
    expect(fake.voidEvent).not.toHaveBeenCalled();
    return;
  }
  expect(screen.getByText('测试队员 · 北门')).toBeInTheDocument();
  expect(screen.getByText('测试队员 · 南门')).toBeInTheDocument();
  await waitFor(() => expect(edits[0]).toBeEnabled());
  fireEvent.click(edits[0]);
  fireEvent.change(screen.getByLabelText(/更正原因/), { target: { value: '南门误签到' } });
  fireEvent.click(screen.getByRole('button', { name: '作废' }));
  expect(within(screen.getByRole('dialog')).getByText(/测试队员 · 南门/)).toBeInTheDocument();
  fake.voidEvent.mockResolvedValue({ data: { eventId: 'void-event', eventTypeCode: 'void', occurredAt } });
  fireEvent.click(screen.getByRole('button', { name: '确认作废' }));
  await screen.findByText(/已确认作废操作/);
  expect(fake.voidEvent).toHaveBeenCalledExactlyOnceWith('activity', 'south-event', { reason: '南门误签到', operationKey: expect.any(String) });
});

describe('更正时事件分页和本场名单分别核对', () => {
  const north = { ...active, participationIdentityId: 'z-north', eventId: 'event-50', occurredAt: '2026-12-06T01:15:55Z' };
  const south = { ...active, participationIdentityId: 'a-south', eventId: 'event-51', occurredAt: '2026-12-06T01:15:02Z' };
  const first = Array.from({ length: 49 }, (_, i) => ({
    ...active, memberLabel: '普通队员' + i, participationIdentityId: 'other-' + i,
    eventId: 'earlier-page-' + (99 - i), occurredAt: '2026-12-06T01:16:00Z', canCorrect: i === 0,
  }));
  const northRow = { ...north, positionName: '北门' };
  const southRow = { ...south, positionName: '南门' };
  type Roster = { participationIdentityId: string; memberLabel: string; positionName: string | null }[];

  function setup(initial: Roster = []) {
    fake.list.mockImplementation((_activity, _session, query) =>
      Promise.resolve({ data: { ...query, total: 51, items: query.page === 1 ? [...first, north] : [south] } }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const panel = (roster: Roster) => (
      <QueryClientProvider client={client}>
        <PunchCorrectionPanel activityId="activity" sessionId="session-a" accountId={fake.accountId} roster={roster} />
      </QueryClientProvider>
    );
    const view = render(panel(initial));
    return (roster: Roster) => view.rerender(panel(roster));
  }

  const edits = () => screen.getAllByRole('button', { name: '更正' });

  it('第一页只见第 50 条，不得仅按当前页的姓名进入更正，上一分钟仍能办理', async () => {
    const setRoster = setup();
    await screen.findByText(north.memberLabel);
    await waitFor(() => expect(edits()[0]).toBeEnabled());
    expect(fake.list).toHaveBeenCalledExactlyOnceWith('activity', 'session-a', { page: 1, pageSize: 50 });
    expect(edits()[1]).toBeDisabled();
    expect(screen.getByText(/请.*加载更多/)).toBeInTheDocument();
    setRoster([southRow, northRow]);
    expect(edits()[1]).toBeDisabled();
    fireEvent.click(edits()[1]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(edits()[0]);
    expect(await screen.findByLabelText(/更正原因/)).toBeInTheDocument();
    expect(fake.voidEvent).not.toHaveBeenCalled();
    expect(fake.replace).not.toHaveBeenCalled();
  });

  it('事件读完后同岗、缺岗和错人均拦截，名单补齐只更正南门对应的事件', async () => {
    const setRoster = setup();
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }));
    await waitFor(() => expect(edits()).toHaveLength(3));
    await waitFor(() => expect(edits()[0]).toBeEnabled());
    expect(fake.list).toHaveBeenLastCalledWith('activity', 'session-a', { page: 2, pageSize: 50 });
    for (const roster of [
      [], [southRow], [southRow, { ...northRow, positionName: null }],
      [southRow, { ...northRow, participationIdentityId: 'not-north' }],
      [southRow, { ...northRow, positionName: '南门' }],
    ]) {
      setRoster(roster);
      expect(screen.getByText(/同名同时间/)).toBeInTheDocument();
      expect(edits()[1]).toBeDisabled();
      expect(edits()[2]).toBeDisabled();
    }
    expect(fake.voidEvent).not.toHaveBeenCalled();
    setRoster([southRow, northRow]);
    expect(fake.list).toHaveBeenCalledTimes(2);
    const label = screen.getByText('测试队员 · 南门');
    const button = within(label.parentElement!.parentElement!).getByRole('button', { name: '更正' });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    fireEvent.change(screen.getByLabelText(/更正原因/), { target: { value: '南门误签到' } });
    fireEvent.click(screen.getByRole('button', { name: '作废' }));
    expect(within(screen.getByRole('dialog')).getByText(/测试队员 · 南门/)).toBeInTheDocument();
    fake.voidEvent.mockResolvedValue({ data: { eventId: 'new-void', eventTypeCode: 'void', occurredAt } });
    fireEvent.click(screen.getByRole('button', { name: '确认作废' }));
    await screen.findByText(/已确认作废操作/);
    expect(fake.voidEvent).toHaveBeenCalledExactlyOnceWith('activity', south.eventId, {
      reason: '南门误签到', operationKey: expect.any(String),
    });
    expect(fake.replace).not.toHaveBeenCalled();
  });
});
