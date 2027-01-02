import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createHashRouter, Link, RouterProvider } from 'react-router-dom';
import ActivityDetailPage from '@/features/activities/ActivityDetailPage';
import ScanPunchPage from '@/features/activities/ScanPunchPage';
import MyRegistrationDetailPage from '@/features/activities/MyRegistrationDetailPage';
import { MyActivityItem } from '@/features/activities/components/MyActivityItem';
import { ApiError } from '@/api/errors';
import type { AppActivityPunchStateDto, AppMyRegistrationDetailDto } from '@/api/generated/app/types';
import type * as Hooks from '@/lib/hooks';

const state = vi.hoisted(() => {
  const qualification = { resultCode: 'pass', unmetRules: [] };
  const session = {
    id: 'session-1',
    name: '测试场次',
    locationRequired: false,
    positions: [],
    qualification,
    startAt: '2026-12-06T07:00:00Z',
    endAt: '2026-12-06T10:00:00Z',
    locationText: '测试地点',
  };
  const activity = {
    title: '测试活动',
    phase: 'ongoing',
    sessions: [session],
    myInvitations: [],
    qualification,
    requiresInsurance: false,
    publicRegistrationOpen: false,
    passCount: 1,
    startAt: session.startAt,
    endAt: session.endAt,
    activityTypeCode: 'training',
    allocationMode: 'direct',
  };
  const probe = {
    locationRequired: false,
    attendanceStatus: 'present' as const,
    isPresent: true,
    nextAllowedAction: 'check_out',
    checkInAt: '2026-12-06T08:00:00Z',
    serverTime: '2026-12-06T08:30:00Z',
    checkOutAllowedAt: '2026-12-06T08:31:00Z',
  };
  return {
    activity, probe, noIdentity: false, mutate: vi.fn(), probeUpdatedAt: 0,
    overrideProbe: null as Partial<AppActivityPunchStateDto> | null,
    registration: null as Partial<AppMyRegistrationDetailDto> | null,
    activityMissing: false,
    activityLoading: false,
    openSegment: false,
    listStatus: 'published',
    mineStartAt: undefined as string | undefined,
    cancel: vi.fn(),
    feedback: vi.fn(),
    secondProbe: null as Partial<AppActivityPunchStateDto> | null,
  };
});
const noIdentityError = new ApiError({ code: 22076, status: 404, message: '没有参与身份' });
vi.mock('@/auth/session', () => ({ useCapabilities: () => null, useMe: () => null }));
vi.mock('@/features/manage/api', () => ({ useManagedActivity: () => ({}) }));
vi.mock('@tanstack/react-query', () => ({ useQuery: ({enabled}:{enabled:boolean}) => {
  if (enabled) throw new Error('未登录不应读取发布权限');
  return { data: undefined };
}, useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/api/settings', () => ({
  useSettings: (fn: (v: { source: string }) => string) => fn({ source: 'real' }),
}));
vi.mock('@/features/activities/RegistrationAttachments', () => ({ RegistrationAttachments: () => null }));
vi.mock('@/features/activities/api', () => ({
  activityKeys: { punchState: () => [] },
  useActivityDetail: () => state.activityLoading ? { isPending: true, isError: false } : state.activityMissing
    ? { isPending: false, isError: true, error: noIdentityError }
    : { isPending: false, isError: false, data: state.activity },
  useMyRegistration: () => ({ isPending: false, data: state.registration }),
  useCancelMyRegistration: () => ({ mutate: state.cancel }),
  useTerminatedCheckout: () => ({ isSuccess: state.openSegment, isFetching: false, isError: false, data: { sessions: state.openSegment ? [{ id: 'a' }] : [] } }),
  useMyActivity: () => ({ data: { startAt: state.mineStartAt, statusCode: state.listStatus, title: state.registration?.activityTitle ?? '已排班活动', myRegistrationStatusCode: 'pass', myRegistrationId: 'registration-1' } }),
  useActivityPositions: () => ({ data: [] }),
  useRegistrationInsurance: () => ({ data: null }),
  useActivityFeedback: state.feedback,
  useAcceptInvitation: () => ({ mutate: vi.fn() }),
  useDeclineInvitation: () => ({ mutate: vi.fn() }),
  usePunchState: (_activityId: string, sessionId: string) =>
    state.noIdentity
      ? { isPending: false, error: noIdentityError, data: undefined }
      : { isPending: false, error: null, data: (sessionId === 'session-2' && state.secondProbe) || state.overrideProbe || state.probe, dataUpdatedAt: state.probeUpdatedAt },
  usePunch: () => ({ checkIn: { mutate: state.mutate }, checkOut: { mutate: state.mutate } }),
}));
vi.mock('@/lib/hooks', async (original) => ({
  ...(await original<typeof Hooks>()),
  useGeolocation: () => ({ state: 'idle', position: null, error: null, request: vi.fn() }),
}));

let router: ReturnType<typeof createHashRouter> | undefined;
afterEach(() => {
  cleanup();
  router?.dispose();
  router = undefined;
  state.noIdentity = false;
  state.overrideProbe = null;
  state.registration = null;
  state.activityMissing = false;
  state.activityLoading = false;
  state.openSegment = false;
  state.listStatus = 'published';
  state.mineStartAt = undefined;
  state.activity.phase = 'ongoing';
  state.activity.startAt = state.activity.sessions[0].startAt;
  state.cancel.mockReset();
  vi.useRealTimers();
  state.feedback.mockReset();
  state.secondProbe = null;
  state.activity.sessions.splice(1);
  state.probeUpdatedAt = 0;
  state.mutate.mockReset();
});

function mount(start: string) {
  window.history.replaceState(null, '', '/#' + start);
  router = createHashRouter([
    { path: '/', element: <Link to="/activities/test">进入活动详情</Link> },
    { path: '/activities', element: <><h1>活动列表</h1><Link to="/activities/test" state={{ activityListReturnTo: '/activities?tab=mine&q=test' }}>筛选结果</Link></> },
    { path: '/activities/:activityId', element: <ActivityDetailPage /> },
    { path: '/activities/:activityId/scan', element: <ScanPunchPage /> },
    { path: '/my/registrations/:registrationId', element: <MyRegistrationDetailPage /> },
    { path: '/my/activities', element: <MyActivityItem item={{
      activityId: 'test', title: '已排班活动', organizationName: '南山区救援队', statusCode: state.listStatus,
      startAt: state.activity.startAt, endAt: state.activity.endAt, location: '测试地点',
      myRegistrationStatusCode: 'pass', myRegistrationId: 'registration-1',
      activityTypeCode: 'training', coverImageUrl: null, myRegisteredAt: state.activity.startAt,
    }} /> },
  ]);
  render(<RouterProvider router={router} />);
}

describe('活动详情的评价入口', () => {
  it('活动未完结时不读取评价，也不留空栏', () => {
    mount('/activities/test');
    expect(screen.getByRole('heading', { name: '签到与考勤' })).toBeVisible();
    expect(state.feedback).not.toHaveBeenCalled();
    expect(screen.queryByText(/收尾|活动评价/)).not.toBeInTheDocument();
  });

  it.each([
    [true, null, '评价这次活动'],
    [true, 4, '修改评价'],
    [false, 4, '查看评价'],
    [false, null, null],
  ] as const)('完结后按可提交 %s 和原评分 %s 展示操作', (canSubmit, rating, action) => {
    state.listStatus = 'completed';
    state.feedback.mockReturnValue({ data: {
      canSubmit, feedback: rating === null ? null : { rating }, windowClosesAt: '2026-12-20T10:00:00Z',
    } });
    mount('/activities/test');
    expect(state.feedback).toHaveBeenCalledWith('test');
    if (!action) {
      expect(screen.queryByText(/收尾|活动评价/)).not.toBeInTheDocument();
      return;
    }
    expect(screen.getByRole('heading', { name: '活动评价' })).toBeVisible();
    expect(screen.getByRole('link', { name: action })).toHaveAttribute('href', '#/my/activities/test/feedback');
  });

  it('公开详情已下线时仍能从本人记录查看已有评价', () => {
    state.listStatus = 'completed';
    state.activityMissing = true;
    state.feedback.mockReturnValue({ data: {
      canSubmit: false, feedback: { rating: 5 }, windowClosesAt: '2026-12-20T10:00:00Z',
    } });
    mount('/activities/test');
    expect(screen.getByRole('heading', { name: '活动评价' })).toBeVisible();
    expect(screen.getByRole('link', { name: '查看评价' })).toHaveAttribute('href', '#/my/activities/test/feedback');
  });

  it('完结后读取评价失败时可以重试', () => {
    state.listStatus = 'completed';
    const refetch = vi.fn();
    state.feedback.mockReturnValue({ isError: true, error: new Error('网络连接失败'), refetch });
    mount('/activities/test');
    expect(screen.getByText('暂时无法查看评价')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(refetch).toHaveBeenCalledOnce();
  });
});

describe('本人退报以活动开始时间为准', () => {
  const start = Date.parse('2026-12-06T06:00:00Z'); // 比第一场早一小时
  function open(offset: number, statusCode = 'pass', phase = 'upcoming') {
    vi.useFakeTimers();
    vi.setSystemTime(start + offset);
    state.activity.startAt = new Date(start).toISOString();
    state.activity.phase = phase;
    state.registration = { id: 'r', activityId: 'test', statusCode, sessionResults: [], waitlistPosition: 2 };
    mount('/my/registrations/r');
  }

  it.each(['pending', 'pass', 'waitlisted'])('开场前 %s 可退，确认框跨过开始时刻即关闭', (status) => {
    open(-100, status);
    fireEvent.click(screen.getByRole('button', { name: '取消报名' }));
    expect(screen.getByRole('dialog')).toBeVisible();
    act(() => vi.advanceTimersByTime(100));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: '取消报名' })).toBeNull();
    expect(screen.getByText(/不能自行取消报名.*联系活动负责人/)).toBeVisible();
    expect(screen.queryByText(/当前候补第|会按顺序递补/)).toBeNull();
    expect(state.cancel).not.toHaveBeenCalled();
  });

  it('后台挂起导致计时器未执行时，确认前重新核对当前时间', () => {
    open(-100);
    fireEvent.click(screen.getByRole('button', { name: '取消报名' }));
    vi.setSystemTime(start);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消报名' }));
    expect(state.cancel).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/联系活动负责人/)).toBeVisible();
  });

  it.each([[0, 'upcoming'], [1, 'upcoming'], [-100, 'ongoing'], [-100, 'ended']] as const)(
    '开始时差 %s，服务端阶段 %s 不再退报或承诺递补',
    (offset, phase) => {
      open(offset, 'waitlisted', phase);
      expect(screen.queryByRole('button', { name: '取消报名' })).toBeNull();
      expect(screen.getByText(/联系活动负责人/)).toBeVisible();
      expect(screen.queryByText(/当前候补第|会按顺序递补/)).toBeNull();
    },
  );

  it.each([undefined, '未知'])('公开详情缺失且本人记录开始时间为 %s，保留报名和核对提示', (time) => {
    state.activityMissing = true;
    state.mineStartAt = time;
    open(-100);
    expect(screen.queryByRole('button', { name: '取消报名' })).toBeNull();
    expect(screen.getByText(/暂时无法确认活动开始时间.*联系活动负责人/)).toBeVisible();
    expect(screen.getByText('报名记录')).toBeVisible();
  });

  it.each(['terminated', 'completed'])('活动已为 %s，设备时间偏慢也不允许退报', (status) => {
    state.listStatus = status;
    state.activityMissing = true;
    state.mineStartAt = new Date(start).toISOString();
    open(-100);
    expect(screen.queryByRole('button', { name: '取消报名' })).toBeNull();
    expect(screen.getByText(/联系活动负责人/)).toBeVisible();
  });
});

describe('本人场次结果与考勤入口', () => {
  it('取消整场之后历史报名仍通过，但不显示按时钟推测的阶段', async () => {
    state.listStatus = 'cancelled';
    mount('/my/activities');
    expect(await screen.findByText('活动已取消')).toBeInTheDocument();
    expect(screen.getByText('原报名已通过')).toBeInTheDocument();
    expect(screen.queryByText('查看场次与考勤')).not.toBeInTheDocument();
  });

  it('下线详情用本人真实活动状态区分已取消与普通下架', async () => {
    state.listStatus = 'cancelled';
    state.activityMissing = true;
    mount('/activities/test');
    expect(await screen.findByText('活动已取消')).toBeInTheDocument();
    expect(screen.getByText('原报名已通过')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看报名' })).toBeInTheDocument();
    expect(screen.queryByText('查看签退')).not.toBeInTheDocument();
  });

  it('开场前整场已取消时仍可核历史分配，不能承诺可重新报名', async () => {
    state.mineStartAt = new Date(Date.now() + 60_000).toISOString();
    state.listStatus = 'cancelled';
    state.activityMissing = true;
    state.registration = {
      activityId: 'test', activityTitle: '已排班活动', statusCode: 'pass', registeredAt: state.activity.startAt,
      sessionResults: [{ sessionId: 'a', sessionName: '早场', statusCode: 'allocated', positionName: '引导岗' }],
    };
    mount('/my/registrations/registration-1');
    expect(await screen.findByText('活动已取消')).toBeInTheDocument();
    expect(screen.getByText('原报名已通过')).toBeInTheDocument();
    expect(screen.getByText('原场次录取结果')).toBeInTheDocument();
    expect(screen.getByText('岗位：引导岗')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '查看场次与考勤' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消报名' }));
    expect(await screen.findByText(/无法重新报名/)).toBeInTheDocument();
    expect(screen.queryByText(/需要重新报名/)).not.toBeInTheDocument();
  });

  it('已下架的活动仍显示本人真实多场结果和已分配岗位', async () => {
    state.activityMissing = true;
    state.registration = {
      activityId: 'test', activityTitle: '已下架活动', statusCode: 'pass', registeredAt: state.activity.startAt,
      sessionResults: [
        { sessionId: 'a', sessionName: '早场', statusCode: 'allocated', positionName: '引导岗' },
        { sessionId: 'b', sessionName: '午场', statusCode: 'waitlisted', positionName: null },
        { sessionId: 'c', sessionName: '晚场', statusCode: 'unallocated', positionName: null },
        { sessionId: 'd', sessionName: '加场', statusCode: 'allocated', positionName: null },
      ],
    };
    mount('/my/registrations/registration-1');
    await screen.findByRole('heading', { name: '已下架活动' });
    expect(screen.getAllByText('已录取')).toHaveLength(2);
    for (const label of ['早场', '午场', '晚场', '加场', '岗位：引导岗', '候补', '未录取']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.getAllByText(/^岗位：/)).toHaveLength(1);
    expect(screen.getByRole('link', { name: '查看参与与工时记录' })).toHaveAttribute('href', '#/ledger');
    expect(screen.queryByRole('link', { name: '查看活动' })).not.toBeInTheDocument();
    expect(screen.queryByText('扫码签到')).not.toBeInTheDocument();
  });

  it('仅活动报名头通过不推断场次结果', async () => {
    state.registration = { activityId: 'test', activityTitle: '测试活动', statusCode: 'pass', sessionResults: [] };
    mount('/my/registrations/registration-1');
    await screen.findByRole('heading', { name: '报名详情' });
    expect(screen.queryByText('场次录取结果')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '查看场次与考勤' })).not.toBeInTheDocument();
  });

  it('活动列表使用中性考勤入口', async () => {
    mount('/my/activities');
    expect(await screen.findByRole('link', { name: '查看场次与考勤' })).toHaveAttribute('href', '#/activities/test/scan');
    expect(screen.queryByText('扫码签到')).not.toBeInTheDocument();
  });

  it('标题缺失时也不把报名通过猜成场次录取', async () => {
    state.registration = { activityId: 'test', statusCode: 'pass', sessionResults: [] };
    mount('/my/registrations/registration-1');
    await screen.findByRole('heading', { name: '报名详情' });
    expect(screen.queryByRole('link', { name: '查看场次与考勤' })).not.toBeInTheDocument();
  });

  it('已完成活动的列表入口直接查看工时，保留评价', async () => {
    state.listStatus = 'completed';
    mount('/my/activities');
    expect(await screen.findByRole('link', { name: '查看参与与工时记录' })).toHaveAttribute('href', '#/ledger');
    expect(screen.getByRole('link', { name: '评价活动' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '查看场次与考勤' })).not.toBeInTheDocument();
  });

  it('切换场次时独立展示已结束记录和仍可签到的动作', async () => {
    state.activity.sessions.push({ ...state.activity.sessions[0], id: 'session-2', name: '下一场' });
    state.probeUpdatedAt = Date.now();
    const availability = {
      action: 'check_in', opensAt: '2026-12-06T08:00:00Z', closesAt: '2026-12-06T09:00:00Z',
      reason: null,
    } as const;
    state.overrideProbe = {
      ...state.probe, isPresent: false, attendanceStatus: 'checked_out', nextAllowedAction: 'check_in',
      actionAvailability: { ...availability, status: 'closed' },
    };
    state.secondProbe = {
      ...state.overrideProbe, attendanceStatus: 'not_checked_in',
      actionAvailability: { ...availability, status: 'open' },
    };
    mount('/activities/test/scan');
    expect(await screen.findByRole('link', { name: '查看参与与工时记录' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: /下一场/ }));
    expect(await screen.findByRole('button', { name: '扫码签到' })).toBeEnabled();
    expect(screen.queryByRole('link', { name: '查看参与与工时记录' })).not.toBeInTheDocument();
  });

  it.each([
    ['not_checked_in', 'open', 'check_in', '扫码签到'],
    ['present', 'open', 'check_out', '扫码签退'],
    ['checked_out', 'open', 'check_in', '扫码签到'],
    ['checked_out', 'closed', 'check_in', null],
  ] as const)('考勤 %s/%s 按服务端窗口显示动作', async (attendanceStatus, status, action, label) => {
    state.overrideProbe = {
      ...state.probe,
      isPresent: attendanceStatus === 'present',
      attendanceStatus,
      nextAllowedAction: action,
      actionAvailability: {
        action, status,
        opensAt: '2026-12-06T08:00:00Z', closesAt: '2026-12-06T09:00:00Z',
      } as AppActivityPunchStateDto['actionAvailability'],
    };
    state.probeUpdatedAt = Date.now();
    mount('/activities/test/scan');
    if (label) {
      expect(await screen.findByRole('button', { name: label })).toBeEnabled();
    } else {
      expect(await screen.findByRole('link', { name: '查看参与与工时记录' })).toHaveAttribute('href', '#/ledger');
      expect(screen.queryByRole('button', { name: '扫码签到' })).not.toBeInTheDocument();
    }
  });
});

describe('考勤页面返回', () => {
  it('从首页经活动详情进入考勤后，两次返回活动列表，不重复打卡', async () => {
    mount('/');
    fireEvent.click(screen.getByRole('link', { name: '进入活动详情' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('link', { name: '扫码考勤' }));
    await screen.findByRole('heading', { name: '扫码考勤' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动列表' });
    expect(window.location.hash).toBe('#/activities');
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it('直接打开考勤时，返回活动详情而不把考勤页面压入返回历史', async () => {
    mount('/activities/test/scan');
    await screen.findByRole('heading', { name: '扫码考勤' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动详情' });
    expect(window.location.hash).toBe('#/activities/test');
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it('无参与身份时，从详情页进入后通过空态返回，不循环且不打卡', async () => {
    state.noIdentity = true;
    mount('/');
    fireEvent.click(screen.getByRole('link', { name: '进入活动详情' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('link', { name: '扫码考勤' }));
    await screen.findByText('你还没有通过这个活动的报名');
    fireEvent.click(screen.getByRole('button', { name: '返回活动详情' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动列表' });
    expect(window.location.hash).toBe('#/activities');
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it('无参与身份时直接打开扫码页，空态返回替换当前历史项', async () => {
    state.noIdentity = true;
    mount('/activities/test/scan');
    await screen.findByText('你还没有通过这个活动的报名');
    fireEvent.click(screen.getByRole('button', { name: '返回活动详情' }));
    await screen.findByRole('heading', { name: '活动详情' });
    expect(window.location.hash).toBe('#/activities/test');
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it('旧版留下扫码与详情交替历史时，页面返回仍到活动列表', async () => {
    mount('/');
    fireEvent.click(screen.getByRole('link', { name: '进入活动详情' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('link', { name: '扫码考勤' }));
    await screen.findByRole('heading', { name: '扫码考勤' });
    await act(async () => { await router!.navigate('/activities/test'); }); // 模拟旧版本曾把详情压到扫码页之后
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('link', { name: '扫码考勤' }));
    await screen.findByRole('heading', { name: '扫码考勤' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动列表' });
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it('浏览器原生后退从扫码回详情，页面返回仍到活动列表', async () => {
    mount('/');
    fireEvent.click(screen.getByRole('link', { name: '进入活动详情' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('link', { name: '扫码考勤' }));
    await screen.findByRole('heading', { name: '扫码考勤' });
    window.history.back();
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动列表' });
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it('从筛选结果经详情和扫码返回，保留筛选参数', async () => {
    mount('/activities?tab=mine&q=test');
    fireEvent.click(screen.getByRole('link', { name: '筛选结果' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('link', { name: '扫码考勤' }));
    await screen.findByRole('heading', { name: '扫码考勤' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动列表' });
    expect(window.location.hash).toBe('#/activities?tab=mine&q=test');
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it('返回列表后原生后退可能回到旧详情，页面返回依然有效', async () => {
    mount('/');
    fireEvent.click(screen.getByRole('link', { name: '进入活动详情' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('link', { name: '扫码考勤' }));
    await screen.findByRole('heading', { name: '扫码考勤' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动列表' });
    window.history.back();
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动列表' });
    expect(state.mutate).not.toHaveBeenCalled();
  });

  it('扫码页重新载入后仍能返回详情并去活动列表', async () => {
    mount('/activities/test/scan');
    await screen.findByRole('heading', { name: '扫码考勤' });
    cleanup();
    router?.dispose();
    mount('/activities/test/scan');
    await screen.findByRole('heading', { name: '扫码考勤' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动详情' });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await screen.findByRole('heading', { name: '活动列表' });
    expect(state.mutate).not.toHaveBeenCalled();
  });
});

it('提前终止的本人活动和未开始不是同一状态', async () => {
  state.listStatus = 'terminated';
  mount('/my/activities');
  expect(await screen.findByText('活动已提前终止')).toBeInTheDocument();
  expect(screen.queryByText('进行中')).not.toBeInTheDocument();
  expect(screen.queryByText('未开始')).not.toBeInTheDocument();
});

it('提前终止保留本人报名链接，不能把终止说成普通下线', async () => {
  state.listStatus = 'terminated';
  state.activityMissing = true;
  mount('/activities/test');
  expect(await screen.findByText('活动已提前终止')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '查看报名' })).toBeInTheDocument();
});

it('服务段尚未关闭时从终止详情仍能去签退', async () => {
  state.listStatus = 'terminated';
  state.activityMissing = true;
  state.openSegment = true;
  mount('/activities/test');
  expect(await screen.findByRole('link', { name: '查看签退' })).toHaveAttribute('href', '#/activities/test/scan');
  expect(screen.getByText('活动已提前终止')).toBeInTheDocument();
});

it('已知提前终止的报名在详情请求中不能短显普通考勤入口', async () => {
  state.listStatus = 'terminated';
  state.activityLoading = true;
  state.registration = {
    activityId: 'test', activityTitle: '已排班活动', statusCode: 'pass', registeredAt: state.activity.startAt,
    sessionResults: [{ sessionId: 'a', sessionName: '早场', statusCode: 'allocated', positionName: '引导岗' }],
  };
  mount('/my/registrations/registration-1');
  expect(await screen.findByText('活动已提前终止')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '查看场次与考勤' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '查看活动' })).not.toBeInTheDocument();
});

it('提前终止后只给有开放段的队员显示实际签退入口', async () => {
  state.listStatus = 'terminated';
  state.activityMissing = true;
  state.openSegment = true;
  state.registration = {
    activityId: 'test', activityTitle: '已排班活动', statusCode: 'pass', registeredAt: state.activity.startAt,
    sessionResults: [{ sessionId: 'a', sessionName: '早场', statusCode: 'allocated', positionName: '引导岗' }],
  };
  mount('/my/registrations/registration-1');
  expect(await screen.findByRole('link', { name: '查看签退' })).toHaveAttribute('href', '#/activities/test/scan');
  expect(screen.queryByRole('link', { name: '查看参与与工时记录' })).not.toBeInTheDocument();
});
