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
                  memberLabel: '已更正队员',
                  state: 'voided',
                  canCorrect: false,
                },
              ]
            : [
                {
                  ...active,
                  eventId: 'another-event',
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
    expect(await screen.findByText(/签退（提前离场）/)).toBeInTheDocument();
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
