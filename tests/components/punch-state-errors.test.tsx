import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { describePunchError } from '@/features/activities/components/punch-errors';
import ScanPunchPage from '@/features/activities/ScanPunchPage';

const state = vi.hoisted(() => ({
  invalidate: vi.fn(),
  probes: {} as Record<string, { isPending: boolean; error: unknown; data?: object; dataUpdatedAt?: number }>,
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: state.invalidate }),
}));
vi.mock('@/api/settings', () => ({
  useSettings: (select: (settings: { source: string }) => string) => select({ source: 'real' }),
}));
vi.mock('@/features/activities/api', () => ({
  useTerminatedCheckout: () => ({ isSuccess: false, isFetching: false, isError: false }),
  activityKeys: { punchState: (activity: string, session: string) => ['activities', 'punch-state', activity, session] },
  useActivityDetail: () => ({
    isPending: false, isError: false,
    data: {
      title: '测试活动',
      sessions: ['a', 'b'].map((id) => ({
        id, name: `场次 ${id}`, locationRequired: false, locationText: '现场',
        startAt: '2026-12-06T07:00:00Z', endAt: '2026-12-06T10:00:00Z',
      })),
    },
  }),
  usePunchState: (_activity: string, session: string) => state.probes[session],
  usePunch: () => ({ checkIn: { mutate: vi.fn() }, checkOut: { mutate: vi.fn() } }),
}));
vi.mock('@/lib/hooks', () => ({
  useNow: () => new Date('2026-12-06T08:00:00Z'),
  useGeolocation: () => ({ state: 'idle', position: null, error: null, request: vi.fn() }),
}));

const noIdentity = new ApiError({ code: 22076, status: 404, message: '没有参与身份' });
const unavailable = new ApiError({ code: -1, status: 503, message: '服务暂不可用' });
const empty = (error: unknown) => ({ isPending: false, error });
const ready = {
  isPending: false, error: null,
  dataUpdatedAt: Date.parse('2026-12-06T08:00:00Z'),
  data: { isPresent: false, attendanceStatus: 'not_checked_in', locationRequired: false, nextAllowedAction: 'check_in', serverTime: '2026-12-06T08:00:00Z',
    actionAvailability: { action:'check_in', status:'open', opensAt:'2026-12-06T07:00:00Z', closesAt:'2026-12-06T10:00:00Z', reason:null } },
};

beforeEach(() => { state.invalidate.mockReset(); });
afterEach(cleanup);

function mount() {
  render(
    <MemoryRouter initialEntries={['/activities/test/scan']}>
      <Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes>
    </MemoryRouter>,
  );
}

it('队员扫码时摄像头不可用仍可用相册，不提供手动输入或粘贴提示', async () => {
  state.probes = { a: ready, b: empty(noIdentity) };
  mount();
  fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
  expect(screen.getByText(/当前浏览器不支持摄像头，请从相册选择二维码图片/)).toBeVisible();
  expect(screen.getByLabelText('相册选图')).toHaveAttribute('accept', 'image/*');
  expect(screen.queryByText(/手动输入/)).not.toBeInTheDocument();
  expect(screen.queryByPlaceholderText('粘贴二维码内容')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '关闭扫码' }));
  expect(screen.queryByLabelText('相册选图')).not.toBeInTheDocument();
});

describe('场次考勤状态读取失败', () => {
  it('一个场次无身份、另一个请求失败时允许重试，不误判没有身份', async () => {
    state.probes = { a: empty(noIdentity), b: empty(unavailable) };
    mount();
    expect(await screen.findByText('读取打卡状态失败')).toBeInTheDocument();
    expect(screen.queryByText('你还没有通过这个活动的报名')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(state.invalidate).toHaveBeenCalledWith({ queryKey: ['activities', 'punch-state', 'test'] });
  });

  it('已确认一个可用场次时保留操作，并提示另一个场次读取失败', async () => {
    state.probes = { a: ready, b: empty(unavailable) };
    mount();
    expect(await screen.findByText('有 1 个场次的状态没有读到。')).toBeInTheDocument();
    expect(screen.getByText('场次 a')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新读取' })).toBeInTheDocument();
  });

  it('实际签到窗口短于计划场次时，显示服务器给出的本场北京时间', async () => {
    const actionAvailability = {
      ...ready.data.actionAvailability,
      opensAt: '2026-12-06T07:15:00Z', closesAt: '2026-12-06T09:45:00Z',
    };
    state.probes = { a: { ...ready, data: { ...ready.data, actionAvailability } }, b: empty(noIdentity) };
    mount();
    expect(await screen.findByText('本场签到时间 12月6日 15:15–17:45')).toBeVisible();
    expect(screen.getByRole('button', { name: '扫码签到' })).toBeEnabled();
  });

  it('其他场次尚在加载时，已读到的场次仍可操作', async () => {
    state.probes = { a: ready, b: { isPending: true, error: null } };
    mount();
    expect(await screen.findByText('其他场次仍在加载，已显示的场次可以正常操作。')).toBeInTheDocument();
    expect(screen.getByText('场次 a')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '扫码签到' })).toBeInTheDocument();
  });

  it('后台刷新失败时，即使有缓存也不允许按过期考勤状态操作', async () => {
    state.probes = { a: { ...ready, error: unavailable }, b: empty(noIdentity) };
    mount();
    expect(await screen.findByText('读取打卡状态失败')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '扫码签到' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新加载' })).toBeInTheDocument();
  });

  it('过期场次不显示操作，但另一个读取成功的场次仍可使用', async () => {
    state.probes = { a: ready, b: { ...ready, error: unavailable } };
    mount();
    expect(await screen.findByText('有 1 个场次的状态没有读到。')).toBeInTheDocument();
    expect(screen.getByText('场次 a')).toBeInTheDocument();
    expect(screen.queryByText('场次 b')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '扫码签到' })).toBeInTheDocument();
  });

  it.each(['closed', 'unavailable'])('已完成考勤不显示 %s 的操作提示', async (status) => {
    const finished = {
      ...ready,
      dataUpdatedAt: Date.parse('2026-12-06T08:00:00Z'),
      data: {
        ...ready.data,
        attendanceStatus: 'checked_out',
        lastCheckInAt: '2026-12-06T07:00:00Z',
        lastCheckOutAt: '2026-12-06T07:45:00Z',
        actionAvailability: {
          action: 'check_in',
          status,
          opensAt: '2026-12-06T07:00:00Z',
          closesAt: '2026-12-06T07:45:00Z',
          reason: status === 'closed' ? 'window_closed' : 'activity_unavailable',
        },
      },
    };
    state.probes = { a: finished, b: empty(noIdentity) };
    mount();
    expect(await screen.findByText('已签退')).toBeInTheDocument();
    expect(screen.getByText('本次考勤已完成。')).toBeInTheDocument();
    expect(screen.getByText('签到时间：')).toBeInTheDocument();
    expect(screen.getByText('签退时间：')).toBeInTheDocument();
    expect(screen.queryByText('当前无法考勤，请联系负责人。')).not.toBeInTheDocument();
    expect(screen.queryByText(/时间已结束。如有疑问/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '刷新考勤状态' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '查看参与与工时记录' })).toBeInTheDocument();
  });

  it('所有场次均明确无身份时才显示无身份提示', async () => {
    state.probes = { a: empty(noIdentity), b: empty(noIdentity) };
    mount();
    expect(await screen.findByText('你还没有通过这个活动的报名')).toBeInTheDocument();
    expect(screen.queryByText('读取打卡状态失败')).not.toBeInTheDocument();
  });
});

describe('现场打卡错误指引', () => {
  function explain(code: number) {
    return describePunchError(new ApiError({ code, status: 409, message: '现场提示' }));
  }

  it.each([22040, 22041, 22042, 22043, 22044, 22045, 22046, 22047, 22050, 22061, 22062])(
    '不把 %i 当作当前打卡的专用错误码',
    (code) => {
      expect(explain(code)).toEqual(explain(29999));
    },
  );

  it('按现行接口区分报名、重新扫码、定位、状态刷新和可打卡时间', () => {
    expect(explain(22076).next).toContain('报名');
    for (const code of [22084, 22085, 22086, 22087, 22088, 22101]) {
      expect(explain(code).rescan).toBe(true);
    }
    expect(explain(22089).next).toMatch(/本场次的打卡时间.*二维码/);
    for (const code of [22090, 22091]) expect(explain(code).relocate).toBe(true);
    for (const code of [22092, 22093]) expect(explain(code).refresh).toBe(true);
    expect(explain(22094).next).toContain('稍后再签退');
  });
});
