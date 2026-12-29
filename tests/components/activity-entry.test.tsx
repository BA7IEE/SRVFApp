import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ActivityEntry, ManagementEntry } from '@/features/manage/ActivityEntry';

const state = vi.hoisted(() => ({ enabled: true, read: vi.fn(), retry: vi.fn() }));
vi.mock('@/auth/session', () => ({
  useCapabilities: () => ({ managed: { canViewManagedActivities: state.enabled } }),
  useMe: () => ({ memberId: 'self' }),
}));
vi.mock('@/features/manage/api', () => ({ useManagedActivity: state.read }));
const data = {
  activity: { id: 'one', statusCode: 'published' },
  initiator: { id: 'self' },
  counts: { pendingRegistrations: 9 },
  canReadRegistrations: false,
};
function entry(query: object) {
  state.read.mockReturnValue({ isFetchedAfterMount: true, data, ...query });
  render(
    <MemoryRouter>
      <ManagementEntry />
      <ActivityEntry activityId="one" />
    </MemoryRouter>,
  );
}
afterEach(() => {
  cleanup();
  state.enabled = true;
  vi.clearAllMocks();
});

it('普通队员不请求管理详情，也不显示入口', () => {
  state.enabled = false;
  entry({});
  expect(state.read).toHaveBeenCalledWith(undefined, true);
  expect(screen.queryByRole('link')).toBeNull();
});
it('发起人没有职责时提示联系负责人，隐藏待审数', () => {
  entry({});
  expect(screen.getByText(/联系活动负责人/)).toBeVisible();
  expect(screen.queryByText(/待审报名/)).toBeNull();
  expect(screen.getByRole('link', { name: '查看发起的活动' })).toHaveAttribute(
    'href',
    '/manage/activities/one?from=detail',
  );
});
it.each([
  { isFetching: true },
  { isFetchedAfterMount: false },
  { data: { ...data, activity: { id: 'another' } } },
])('加载中或活动不一致时不使用旧职责', (query) => {
  entry(query);
  expect(screen.queryByText(/查看发起|管理本活动/)).toBeNull();
});
it('网络失败可重试，不用缓存中的人数', () => {
  entry({ isError: true, error: new Error('offline'), refetch: state.retry });
  fireEvent.click(screen.getByRole('button', { name: /重新核对/ }));
  expect(state.retry).toHaveBeenCalledOnce();
  expect(screen.queryByText(/待审报名/)).toBeNull();
});

it.each([
  [60, 120, true, '待审报名 9 人'],
  [-60, 120, true, '现场签到'],
  [-120, -60, true, '核对考勤'],
  [-60, 120, false, '待审报名 9 人'],
] as const)('按阶段和职责选择主要任务 %s %s %s', (start, end, allowed, label) => {
  const date = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
  entry({ data: {
    ...data,
    activity: { ...data.activity, startAt: date(start), endAt: date(end) },
    canReadRegistrations: true,
    myResponsibility: { canManageAttendance: allowed },
  } });
  expect(screen.getByRole('link', { name: '管理本活动 · ' + label })).toBeVisible();
});
