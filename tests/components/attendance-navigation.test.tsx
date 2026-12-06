import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createHashRouter, Link, RouterProvider } from 'react-router-dom';
import ActivityDetailPage from '@/features/activities/ActivityDetailPage';
import ScanPunchPage from '@/features/activities/ScanPunchPage';
import { ApiError } from '@/api/errors';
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
    isPresent: true,
    nextAllowedAction: 'check_out',
    checkInAt: '2026-12-06T08:00:00Z',
    serverTime: '2026-12-06T08:30:00Z',
    checkOutAllowedAt: '2026-12-06T08:31:00Z',
  };
  return { activity, probe, noIdentity: false, mutate: vi.fn() };
});
const noIdentityError = new ApiError({ code: 22076, status: 404, message: '没有参与身份' });
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock('@/api/settings', () => ({
  useSettings: (fn: (v: { source: string }) => string) => fn({ source: 'real' }),
}));
vi.mock('@/features/activities/api', () => ({
  activityKeys: { punchState: () => [] },
  useActivityDetail: () => ({ isPending: false, isError: false, data: state.activity }),
  useTerminatedCheckout: () => ({ isSuccess: false, isFetching: false, isError: false }),
  useMyActivity: () => ({ data: { myRegistrationStatusCode: 'pass', myRegistrationId: 'registration-1' } }),
  useActivityPositions: () => ({ data: [] }),
  useRegistrationInsurance: () => ({ data: null }),
  useActivityFeedback: () => ({ data: null }),
  useAcceptInvitation: () => ({ mutate: vi.fn() }),
  useDeclineInvitation: () => ({ mutate: vi.fn() }),
  usePunchState: () =>
    state.noIdentity
      ? { isPending: false, error: noIdentityError, data: undefined }
      : { isPending: false, error: null, data: state.probe },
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
  state.mutate.mockReset();
});

function mount(start: string) {
  window.history.replaceState(null, '', '/#' + start);
  router = createHashRouter([
    { path: '/', element: <Link to="/activities/test">进入活动详情</Link> },
    { path: '/activities', element: <><h1>活动列表</h1><Link to="/activities/test" state={{ activityListReturnTo: '/activities?tab=mine&q=test' }}>筛选结果</Link></> },
    { path: '/activities/:activityId', element: <ActivityDetailPage /> },
    { path: '/activities/:activityId/scan', element: <ScanPunchPage /> },
  ]);
  render(<RouterProvider router={router} />);
}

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
    await screen.findByText('你没有这个活动的参与身份');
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
    await screen.findByText('你没有这个活动的参与身份');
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
    await router!.navigate('/activities/test'); // 模拟旧版本曾把详情压到扫码页之后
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
