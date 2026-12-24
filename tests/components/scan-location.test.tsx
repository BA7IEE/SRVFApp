import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ScanPunchPage from '@/features/activities/ScanPunchPage';
import DirectScanPage from '@/features/activities/DirectScanPage';
import type * as Ui from '@/ui';
import { setDirectScan, clearDirectScan } from '@/features/activities/direct-scan';
import { authBridge } from '@/api/auth-bridge';
import { advanceTokenScanGeneration } from '@/auth/scan-generation';
import { clearWecomScanReturn, rememberWecomScanReturn, resumeWecomScan } from '@/features/auth/wecom-flow';

const testState = vi.hoisted(() => {
  const requestGeo = vi.fn();
  const geo = {
    state: 'ready',
    position: { longitude: 114.123456789, latitude: 22.567891234, accuracy: 5.6789 } as {
      longitude: number;
      latitude: number;
      accuracy: number;
    } | null,
    error: null as string | null,
  };
  const mutate = vi.fn();
  let scanCallback: ((value: string) => void) | undefined;
  const read = vi.fn();
  const resolveReference = vi.fn();
  const queryClient = { invalidateQueries: vi.fn(), setQueryData: vi.fn(), removeQueries: vi.fn() };
  const punch = { mutateAsync: mutate, isPending: false };
  let suppliedAvailability: Record<string, unknown> | 'legacy' | undefined;
  const probe = {
    isPending: false,
    dataUpdatedAt: Date.parse('2026-12-06T08:00:00Z'),
    error: null,
    data: {
      lastCheckInAt: null as string | null,
      lastCheckOutAt: null as string | null,
      lastEndedAt: null as string | null,
      attendanceStatus: undefined as 'not_checked_in' | 'present' | 'checked_out' | 'early_departed' | undefined,
      locationRequired: undefined as boolean | undefined,
      isPresent: false,
      nextAllowedAction: 'check_in',
      get actionAvailability() { return suppliedAvailability === 'legacy' ? undefined : suppliedAvailability ?? { action: this.nextAllowedAction, status: 'open', opensAt: '2026-12-06T07:00:00Z', closesAt: '2026-12-06T10:00:00Z', reason: null }; },
      checkInAt: null,
      serverTime: '2026-12-06T08:00:00Z',
      checkOutAllowedAt: null,
    },
  };
  // 使用稳定的场次响应，服务端明确返回是否定位，与详情中的默认设置可以不同。
  let requiredSource: typeof probe.data | undefined;
  let requiredData: typeof probe.data;
  let optionalData: typeof probe.data;
  function forSession(id: string) {
    if (probe.data.locationRequired !== undefined) return probe;
    if (requiredSource !== probe.data) {
      requiredSource = probe.data;
      optionalData = Object.create(probe.data, { locationRequired: { value: false } });
      requiredData = Object.create(probe.data, { locationRequired: { value: true } });
    }
    return { ...probe, data: id === 'required' ? requiredData : optionalData };
  }
  const sessions = [
    {
      id: 'optional',
      name: '无需定位场',
      locationRequired: false,
      locationText: '现场',
      startAt: '2026-12-06T07:00:00Z',
      endAt: '2026-12-06T10:00:00Z',
    },
    {
      id: 'required',
      name: '需要定位场',
      locationRequired: true,
      locationText: '现场',
      startAt: '2026-12-06T07:00:00Z',
      endAt: '2026-12-06T10:00:00Z',
    },
  ];
  const activity = { title: '测试活动', phase: 'ongoing', sessions };
  return { requestGeo, mutate, read, resolveReference, queryClient, punch, probe, forSession, sessions, activity, geo, setAvailability: (value: Record<string, unknown> | 'legacy' | undefined) => { suppliedAvailability = value; }, setScanCallback: (callback: (value: string) => void) => { scanCallback = callback; }, getScanCallback: () => scanCallback, terminated: false, now: '2026-12-06T08:00:00Z' };
});

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => testState.queryClient,
}));
vi.mock('@/api/client', () => ({ api: { app: {
  AppActivityPunchesControllerState: testState.read,
  AppAttendanceQrReferenceControllerResolve: testState.resolveReference,
} } }));
vi.mock('@/auth/session', () => ({
  useSession: { getState: () => ({ me: { userId: 'test-user' } }) },
}));
vi.mock('@/api/settings', () => ({
  getSettings: () => ({ source: 'real', sessionMode: 'token' }),
  useSettings: (select: (value: { source: string }) => string) => select({ source: 'real' }),
}));
vi.mock('@/features/activities/api', () => ({
  activityKeys: { punchState: () => [] },
  useActivityDetail: () => testState.terminated ? ({ isPending: false, isError: true, error: new ApiError({ status: 404, code: 404, message: 'not found' }) }) : ({
    isPending: false,
    isError: false,
    data: testState.activity,
  }),
  usePunchState: (_: string, id: string) => testState.forSession(id),
  useTerminatedCheckout: () => testState.terminated ? ({ isSuccess: true, isPending: false, isFetching: false, isError: false, data: { title: '已终止活动', sessions: [{ ...testState.sessions[0], checkOutOpenAt: '2026-12-06T07:00:00Z', checkOutCloseAt: '2026-12-06T09:00:00Z' }] } }) : ({ isSuccess: false, isFetching: false, isError: false }),
  usePunch: () => ({ checkIn: testState.punch, checkOut: testState.punch }),
}));
vi.mock('@/lib/hooks', () => ({
  useNow: () => new Date(testState.now),
  useGeolocation: () => ({
    ...testState.geo,
    request: testState.requestGeo,
  }),
}));
vi.mock('@/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof Ui>()),
  QrScanner: ({ open, onClose, onResult }: { open: boolean; onClose: () => void; onResult: (value: string) => void }) => {
    if (open) testState.setScanCallback(onResult);
    return open ? (
      <>
        <button onClick={onClose}>关闭扫码</button>
        <button onClick={() => onResult('synthetic-qr')}>模拟扫码结果</button>
        <button
          onClick={() => {
            onResult('synthetic-qr');
            onResult('synthetic-qr');
          }}
        >
          重复回调
        </button>
      </>
    ) : null;
  },
}));

const availabilityDescriptor = Object.getOwnPropertyDescriptor(testState.probe.data, 'actionAvailability')!;

const externalScanHash = '#v2.cmx1234567890123456789012.abcdef.' + 'A'.repeat(22);

function externalScanPage(hash = externalScanHash) {
  return (
    <MemoryRouter initialEntries={[`/attendance/scan${hash}`]}>
      <Routes>
        <Route path="/attendance/scan" element={<DirectScanPage />} />
        <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  Object.defineProperty(testState.probe.data, 'actionAvailability', availabilityDescriptor);
  testState.probe.dataUpdatedAt = Date.parse('2026-12-06T08:00:00Z');
  testState.terminated = false;
  testState.setAvailability(undefined);
  testState.now = '2026-12-06T08:00:00Z';
  clearDirectScan();
  clearWecomScanReturn();
  localStorage.clear();
  sessionStorage.clear();
  testState.requestGeo.mockReset();
  testState.mutate.mockReset();
  testState.resolveReference.mockReset();
  testState.read.mockReset();
  testState.read.mockRejectedValue(new Error('离线'));
  testState.mutate.mockImplementation(() => new Promise(() => {}));
  Object.assign(testState.geo, {
    state: 'ready',
    position: { longitude: 114.123456789, latitude: 22.567891234, accuracy: 5.6789 },
    error: null,
  });
  testState.activity.phase = 'ongoing';
  Object.assign(testState.probe.data, {
    lastCheckInAt: null,
    lastCheckOutAt: null,
    lastEndedAt: null,
    attendanceStatus: 'not_checked_in',
    locationRequired: undefined,
    serverTime: '2026-12-06T08:00:00Z',
    isPresent: false,
    nextAllowedAction: 'check_in',
    checkInAt: null,
    checkOutAllowedAt: null,
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('权威窗口与扫码', () => {
  const page = () => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
  const availability = (status: string, opensAt = '2026-12-06T07:00:00Z', closesAt = '2026-12-06T10:00:00Z') => ({ action: 'check_in', status, opensAt, closesAt, reason: status === 'open' ? null : 'window_closed' });
  it('页内扫码接收旧入口时只重建同源地址，仍按原场次提交一次', async () => {
    vi.stubEnv('BASE_URL', '/');
    vi.stubEnv('VITE_HASH_ROUTER', 'true');
    const fragment = 'v2.cmx1234567890123456789012.abcdef.' + 'A'.repeat(22);
    render(page());
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    act(() => testState.getScanCallback()?.(location.origin + '/h5/srvfapp/#/attendance/scan%23' + fragment));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    expect(testState.mutate.mock.calls[0]?.[0]).toMatchObject({
      qrToken: location.origin + '/#/attendance/scan#' + fragment,
    });
  });

  it('已签退且签到窗口关闭，改为查看记录，也不发打卡请求', async () => {
    Object.assign(testState.probe.data, { attendanceStatus: 'checked_out', isPresent: false, nextAllowedAction: 'check_in' });
    testState.setAvailability(availability('closed', undefined, '2026-12-06T07:59:00Z'));
    render(page());
    const completion = await screen.findByText('本次考勤已完成。', { exact: true });
    expect(completion).toBeInTheDocument();
    expect(completion.parentElement).toHaveTextContent('已签退');
    expect(screen.getByRole('link', { name: '查看参与与工时记录' })).toHaveAttribute('href', '/ledger');
    expect(screen.queryByRole('button', { name: /^扫码(?:签到|签退|考勤)$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '刷新考勤状态' })).not.toBeInTheDocument();
    expect(screen.queryByText(/签到时间已结束/)).not.toBeInTheDocument();
    expect(screen.queryByText('当前无法考勤，请联系负责人。')).not.toBeInTheDocument();
    expect(screen.queryByText('请扫描现场负责人展示的签到二维码。')).not.toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('签退后仍可再次到场时，说明仅回来才需要签到，读取状态不再打卡', async () => {
    Object.assign(testState.probe.data, { attendanceStatus: 'checked_out', isPresent: false, nextAllowedAction: 'check_in' });
    testState.setAvailability(availability('open'));
    render(page());
    const completion = await screen.findByText('本次考勤已完成。', { exact: true });
    expect(completion).toBeVisible();
    expect(completion.parentElement).toHaveTextContent('已签退');
    expect(screen.getByText('只有重新到场才需要再次签到。')).toBeVisible();
    expect(screen.queryByText('请扫描现场负责人展示的签到二维码。')).not.toBeInTheDocument();
    expect(screen.queryByText('扫码后自动签到，成功后显示处理结果。')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '扫码签到' })).toBeEnabled();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it.each(['checked_out', 'early_departed'] as const)('%s 在服务端确认开放时保留再次签到', async (status) => {
    Object.assign(testState.probe.data, { attendanceStatus: status, isPresent: false, nextAllowedAction: 'check_in' });
    testState.setAvailability(availability('open'));
    render(page());
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
  });
  it('扫码直达时缺少动作许可不定位、不提供操作、不提交', async () => {
    testState.setAvailability('legacy');
    testState.probe.data.locationRequired = true;
    setDirectScan({ activityId: 'test', sessionId: 'optional', actionCode: 'check_in', token: 'synthetic-reference', userId: 'test-user', identityVersion: authBridge.getIdentityVersion() });
    render(page());
    expect(await screen.findByText('考勤状态不一致，请刷新状态后再扫码。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^扫码/ })).not.toBeInTheDocument();
    expect(testState.requestGeo).not.toHaveBeenCalled();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('刚过截止的旧开放快照不能继续签到', async () => {
    testState.setAvailability(availability('open', undefined, '2026-12-06T08:00:01Z'));
    testState.now = '2026-12-06T08:00:02Z';
    render(page());
    expect(await screen.findByText(/签到时间已结束/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '扫码签到' })).not.toBeInTheDocument();
  });
  it('后台延长窗口后只在重新读取确认开放时恢复', async () => {
    testState.setAvailability(availability('not_started', '2026-12-06T08:30:00Z'));
    const view = render(page());
    expect(await screen.findByText(/签到尚未开始/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '扫码签到' })).toBeDisabled();
    testState.setAvailability(availability('open'));
    testState.probe.data = { ...testState.probe.data };
    view.rerender(page());
    await waitFor(() => expect(screen.getByRole('button', { name: '扫码签到' })).toBeEnabled());
  });
  it.each([
    { startedPresent: true, next: 'present', expected: '已签到', button: '扫码签退' },
    { startedPresent: false, next: 'checked_out', expected: '已签退', button: '扫码签到' },
    { startedPresent: false, next: 'early_departed', expected: '提前离场', button: '扫码签到' },
  ] as const)('同场后续事件 $next 应取代旧扫码处理结果，不能阻止再次打卡', async ({ startedPresent, next, expected, button }) => {
    const at = '2026-12-06T08:00:00Z';
    const later = '2026-12-06T08:31:00Z';
    const previous = '2026-12-06T07:15:00Z';
    const action = startedPresent ? 'check_out' : 'check_in';
    testState.setAvailability({ ...availability('open'), action });
    if (startedPresent) {
      Object.assign(testState.probe.data, { isPresent: true, attendanceStatus: 'present', lastCheckInAt: previous, checkInAt: previous, nextAllowedAction: action });
    }
    testState.mutate.mockResolvedValueOnce({ eventTypeCode: action, occurredAt: at, geoVerified: false, nextAllowedAction: startedPresent ? 'check_in' : 'check_out' });
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: button }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    const success = startedPresent ? '签退已记录' : '签到已记录';
    expect(await screen.findByText(success)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '正在核对考勤状态' })).toBeDisabled();

    const refresh = (when: string) => {
      const present = next === 'present';
      testState.now = '2026-12-06T09:02:00Z';
      testState.probe.dataUpdatedAt = Date.parse(testState.now);
      testState.setAvailability({ ...availability('open'), action });
      testState.probe.data = {
        ...testState.probe.data, serverTime: testState.now, isPresent: present, attendanceStatus: next,
        actionAvailability: { ...availability('open'), action }, lastCheckInAt: present ? when : when === later ? at : previous,
        lastCheckOutAt: next === 'checked_out' ? when : null, lastEndedAt: present ? null : when,
      };
      Object.assign(testState.probe.data, { checkInAt: present ? when : null });
      view.rerender(page());
    };
    // 收到更近的查询响应不代表有更新的动作。仍保留本次回执和防重保护。
    refresh('2026-12-06T07:55:00Z');
    expect(screen.getByText(success)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '正在核对考勤状态' })).toBeDisabled();
    refresh(later);
    await waitFor(() => expect(screen.getByRole('button', { name: /^无需定位场/ })).toHaveTextContent(expected));
    expect(screen.queryByText(success)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: button })).toBeEnabled();
    expect(testState.mutate).toHaveBeenCalledOnce();
  });

  it('成功后在本人状态读回前不能再用旧状态扫码', async () => {
    testState.setAvailability(availability('open'));
    testState.mutate.mockResolvedValueOnce({ eventTypeCode: 'check_in', occurredAt: '2026-12-06T08:00:00Z', geoVerified: false, nextAllowedAction: 'check_out' });
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    expect(await screen.findByText('签到已记录')).toBeInTheDocument();
    const session = screen.getByRole('button', { name: /^无需定位场/ });
    expect(session).toHaveTextContent('已签到');
    expect(session).not.toHaveTextContent(/未签到|当前未在场/);
    expect(screen.getByRole('button', { name: '正在核对考勤状态' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: '扫码签退' })).not.toBeInTheDocument();
    Object.assign(testState.probe.data, { attendanceStatus: 'present', isPresent: true, nextAllowedAction: 'check_out' });
    testState.setAvailability({ ...availability('open'), action: 'check_out' });
    testState.probe.data = { ...testState.probe.data };
    view.rerender(page());
    await waitFor(() => expect(screen.getByRole('button', { name: '扫码签退' })).toBeEnabled());
    expect(testState.mutate).toHaveBeenCalledOnce();
  });
  it('结果未知时即使窗口关闭仍提示先核对结果', async () => {
    sessionStorage.setItem('srvf-punch-pending:test:optional', 'synthetic-marker');
    testState.setAvailability(availability('closed', undefined, '2026-12-06T07:59:00Z'));
    render(page());
    expect(await screen.findByText(/结果尚未确认/)).toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('窗口已关闭时直扫不自动提交', async () => {
    testState.setAvailability(availability('closed', undefined, '2026-12-06T07:59:00Z'));
    setDirectScan({ activityId: 'test', sessionId: 'optional', actionCode: 'check_in', token: 'synthetic-reference', userId: 'test-user', identityVersion: authBridge.getIdentityVersion() });
    render(page());
    expect(await screen.findByText(/签到时间已结束/)).toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
});

describe('场次签到定位', () => {
  it('关闭后重新打开相机，旧相册回调不能代替新一次扫码', async () => {
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    const oldCallback = testState.getScanCallback();
    expect(oldCallback).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: '关闭扫码' }));
    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    act(() => oldCallback?.('old-synthetic-qr'));
    expect(testState.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
  });
  it('提前终止保留的签退时间结束时，退出扫码并忽略迟到的相册回调', async () => {
    testState.terminated = true;
    Object.assign(testState.probe.data, { isPresent: true, attendanceStatus: 'present', nextAllowedAction: 'check_out' });
    const interval = { action: 'check_out', opensAt: '2026-12-06T07:50:00Z', closesAt: '2026-12-06T08:20:00Z', reason: null };
    testState.setAvailability({ ...interval, status: 'open' });
    const renderSession = () => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    const view = render(renderSession());
    fireEvent.click(await screen.findByRole('button', { name: '扫码签退' }));
    expect(screen.getByRole('button', { name: '关闭扫码' })).toBeInTheDocument();
    const late = testState.getScanCallback();
    testState.now = '2026-12-06T08:21:00Z';
    testState.setAvailability({ ...interval, status: 'closed' });
    testState.probe.data = { ...testState.probe.data };
    view.rerender(renderSession());
    expect(await screen.findByText(/签退时间已结束/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '关闭扫码' })).not.toBeInTheDocument();
    act(() => late?.('late-synthetic-qr'));
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('打开相机后切换账号，旧相机的扫码结果不得提交', async () => {
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    authBridge.invalidateIdentity();
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    expect(await screen.findByText('登录状态已变化')).toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('短场次无法满足签退间隔，不向已签到队员承诺截止后的签退时间', async () => {
    testState.setAvailability({ action: 'check_out', status: 'unavailable', opensAt: '2026-12-06T08:30:00Z', closesAt: '2026-12-06T08:06:00Z', reason: 'no_valid_window' });
    Object.assign(testState.probe.data, { isPresent: true, attendanceStatus: 'present', nextAllowedAction: 'check_out', checkInAt: '2026-12-06T08:00:00Z', checkOutAllowedAt: '2026-12-06T08:30:00Z' });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByRole('button', { name: '扫码签退' })).toBeDisabled();
    expect(screen.getAllByText('已签到', { exact: true })[0]).toBeInTheDocument();
    expect(screen.queryByText(/最早可于/)).not.toBeInTheDocument();
    expect(screen.getByText(/签退截止前无法满足最短间隔，请联系负责人处理/)).toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
  });

  it('终止活动未到最早签退时不能扫码，到时可扫码且完成后保留回执', async () => {
    testState.terminated = true;
    testState.setAvailability({ action: 'check_out', status: 'not_started', opensAt: '2026-12-06T08:30:00Z', closesAt: '2026-12-06T09:00:00Z', reason: 'minimum_duration' });
    Object.assign(testState.probe.data, { isPresent: true, attendanceStatus: 'present', nextAllowedAction: 'check_out', checkOutAllowedAt: '2026-12-06T08:30:00Z' });
    testState.mutate.mockResolvedValueOnce({ eventTypeCode: 'check_out', occurredAt: '2026-12-06T08:31:00Z' });
    const page = () => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    const view = render(page());
    expect(await screen.findByRole('button', { name: '扫码签退' })).toBeDisabled();
    testState.now = '2026-12-06T08:31:00Z';
    view.rerender(page());
    expect(screen.getByRole('button', { name: '扫码签退' })).toBeDisabled();
    testState.setAvailability({ action: 'check_out', status: 'open', opensAt: '2026-12-06T08:30:00Z', closesAt: '2026-12-06T09:00:00Z', reason: null });
    testState.probe.data.serverTime = testState.now;
    testState.probe.dataUpdatedAt = Date.parse(testState.now);
    view.rerender(page());
    expect(screen.getByRole('button', { name: '扫码签退' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '扫码签退' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    expect(await screen.findByText('签退已记录')).toBeInTheDocument();
    expect(screen.getByText('已签退', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('已签到', { exact: true })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '正在核对考勤状态' })).toBeDisabled();
    testState.setAvailability({ action: 'check_in', status: 'unavailable', opensAt: '2026-12-06T07:00:00Z', closesAt: '2026-12-06T09:00:00Z', reason: 'activity_unavailable' });
    Object.assign(testState.probe.data, { isPresent: false, attendanceStatus: 'checked_out', nextAllowedAction: 'check_in' });
    testState.probe.data = { ...testState.probe.data };
    view.rerender(page());
    expect(screen.getByText('签退已记录')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: '正在核对考勤状态' })).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^扫码/ })).not.toBeInTheDocument();
    expect(screen.getByText('已签退', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/考勤状态不一致/)).not.toBeInTheDocument();
  });
  it('终止活动提前扫签退码，到时也不会擅自补交旧码', async () => {
    testState.terminated = true;
    testState.setAvailability({ action: 'check_out', status: 'not_started', opensAt: '2026-12-06T08:30:00Z', closesAt: '2026-12-06T09:00:00Z', reason: 'minimum_duration' });
    Object.assign(testState.probe.data, { isPresent: true, attendanceStatus: 'present', nextAllowedAction: 'check_out', checkOutAllowedAt: '2026-12-06T08:30:00Z' });
    setDirectScan({ activityId: 'test', sessionId: 'optional', actionCode: 'check_out', token: 'synthetic-reference', userId: 'test-user', identityVersion: authBridge.getIdentityVersion() });
    const page = () => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    const view = render(page());
    expect(await screen.findByText('考勤状态已变化')).toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
    testState.now = '2026-12-06T08:31:00Z';
    view.rerender(page());
    expect(screen.getByRole('button', { name: '扫码签退' })).toBeDisabled();
    testState.setAvailability({ action: 'check_out', status: 'open', opensAt: '2026-12-06T08:30:00Z', closesAt: '2026-12-06T09:00:00Z', reason: null });
    testState.probe.data.serverTime = testState.now;
    testState.probe.dataUpdatedAt = Date.parse(testState.now);
    view.rerender(page());
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it.each(['before-resume', 'before-resolve', 'during-resolve', 'during-location', 'unchanged'])(
    '企微回跳至签到期间保留原账号代次：%s',
    async (phase) => {
      const completedGeneration = advanceTokenScanGeneration(); // Tab A has completed OAuth.
      const expiry = Math.floor((Date.now() + 60_000) / 1000).toString(36);
      const fragment = '#v2.cmx1234567890123456789012.' + expiry + '.' + 'A'.repeat(22);
      rememberWecomScanReturn('/attendance/scan' + fragment);
      if (phase === 'before-resume') advanceTokenScanGeneration(); // Tab B switches account.
      resumeWecomScan('/attendance/scan', completedGeneration);
      let finish!: (value: unknown) => void;
      testState.resolveReference.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
      testState.geo.state = 'locating';
      testState.geo.position = null;
      if (phase === 'before-resolve') advanceTokenScanGeneration();
      const view = render(externalScanPage(''));
      if (phase === 'before-resume' || phase === 'before-resolve') {
        await screen.findByRole('alert');
        expect(testState.resolveReference).not.toHaveBeenCalled();
        expect(testState.mutate).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => expect(testState.resolveReference).toHaveBeenCalledOnce());
      if (phase === 'during-resolve') advanceTokenScanGeneration();
      finish({ data: { activityId: 'test', sessionId: 'required', actionCode: 'check_in' } });
      if (phase === 'during-resolve') {
        expect(await screen.findByRole('alert')).toHaveTextContent('登录状态已变化');
        expect(testState.mutate).not.toHaveBeenCalled();
        return;
      }
      await screen.findByRole('heading', { name: '需要定位场' });
      expect(testState.mutate).not.toHaveBeenCalled();
      if (phase === 'during-location') advanceTokenScanGeneration();
      testState.geo.state = 'ready';
      testState.geo.position = { longitude: 114, latitude: 22, accuracy: 10 };
      view.rerender(externalScanPage(''));
      if (phase === 'during-location') {
        expect(await screen.findByText('登录状态已变化')).toBeInTheDocument();
        expect(testState.mutate).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
        view.rerender(externalScanPage(''));
        expect(testState.mutate).toHaveBeenCalledOnce();
      }
      expect(testState.resolveReference).toHaveBeenCalledOnce();
    },
  );
  it('外部扫码解析后只提交一次至指定场次', async () => {
    testState.resolveReference.mockResolvedValue({
      data: { activityId: 'test', sessionId: 'required', actionCode: 'check_in' },
    });
    const view = render(externalScanPage());
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    expect(screen.getByRole('heading', { name: '需要定位场' })).toBeInTheDocument();
    expect(testState.mutate.mock.calls[0][0]).toMatchObject({
      qrToken: expect.stringContaining(externalScanHash),
    });
    view.rerender(externalScanPage());
    expect(testState.resolveReference).toHaveBeenCalledOnce();
    expect(testState.mutate).toHaveBeenCalledOnce();
  });
  it('外部场次码解析失败时不提交考勤', async () => {
    testState.resolveReference.mockRejectedValue(new ApiError({ status: 404, code: 22084, message: '拒绝详情' }));
    render(externalScanPage());
    expect(await screen.findByRole('alert')).toHaveTextContent('请核对报名账号');
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('扫码动作与现场状态不一致时不发起提交', async () => {
    setDirectScan({ activityId: 'test', sessionId: 'optional', actionCode: 'check_out', token: 'synthetic-reference', userId: 'test-user', identityVersion: authBridge.getIdentityVersion() });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByText('考勤状态已变化')).toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('定位期间切换身份不能提交旧扫码', async () => {
    testState.geo.state = 'locating'; testState.geo.position = null;
    setDirectScan({ activityId: 'test', sessionId: 'required', actionCode: 'check_in', token: 'synthetic-reference', userId: 'test-user', identityVersion: authBridge.getIdentityVersion() });
    const view = render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    await screen.findByRole('heading', { name: '需要定位场' });
    authBridge.invalidateIdentity();
    testState.geo.state = 'ready'; testState.geo.position = { longitude: 114, latitude: 22, accuracy: 10 };
    view.rerender(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByText('登录状态已变化')).toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('应用内扫码等待定位时切换身份也不能提交旧扫码', async () => {
    testState.geo.state = 'locating'; testState.geo.position = null;
    const page = () => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: /需要定位场/ }));
    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    authBridge.invalidateIdentity();
    testState.geo.state = 'ready'; testState.geo.position = { longitude: 114, latitude: 22, accuracy: 10 };
    view.rerender(page());
    expect(await screen.findByText('登录状态已变化')).toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('已有记录被作废或替代时保留防重锁并提示核对', async () => {
    testState.mutate.mockRejectedValueOnce(new ApiError({ code: 22096, status: 409, message: '该现场事件已被作废或替代', method: 'POST', path: '/api/app/v1/activities/test/sessions/optional/punches/check-in', data: { code: 22096 } }));
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    expect(await screen.findByText('这条考勤记录已被调整')).toBeInTheDocument();
    expect(await screen.findByText('暂时无法核对当前状态，请联系现场负责人。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新扫码' })).toBeDisabled();
    expect(testState.mutate).toHaveBeenCalledOnce();
  });
  it('22096 读回本人状态一致后解锁，只能重新扫码生成新意图', async () => {
    testState.mutate.mockRejectedValueOnce(new ApiError({ code: 22096, status: 409, message: '记录已调整', method: 'POST', path: '/api/app/v1/activities/test/sessions/optional/punches/check-in', data: { code: 22096 } }));
    testState.mutate.mockResolvedValueOnce({ eventTypeCode: 'check_in', occurredAt: '2026-12-06T08:00:00Z' });
    testState.read.mockResolvedValueOnce({ data: { ...testState.probe.data, locationRequired: false, isPresent: false, attendanceStatus: 'not_checked_in', nextAllowedAction: 'check_in' } });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    const retry = await screen.findByRole('button', { name: '重新扫码' });
    expect(retry).toBeEnabled();
    expect(testState.mutate).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledTimes(2));
    expect(testState.mutate.mock.calls[0][0].eventKey).not.toBe(testState.mutate.mock.calls[1][0].eventKey);
  });
  it('22096 读回过程中身份改变时保留锁并禁止重发', async () => {
    testState.mutate.mockRejectedValueOnce(new ApiError({ code: 22096, status: 409, message: '记录已调整', method: 'POST', path: '/api/app/v1/activities/test/sessions/optional/punches/check-in', data: { code: 22096 } }));
    let finish!: (value: unknown) => void;
    testState.read.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.read).toHaveBeenCalledOnce());
    authBridge.invalidateIdentity();
    finish({ data: { ...testState.probe.data, locationRequired: false, isPresent: false, attendanceStatus: 'not_checked_in', nextAllowedAction: 'check_in' } });
    expect(await screen.findByText('暂时无法核对当前状态，请联系现场负责人。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新扫码' })).toBeDisabled();
    expect(testState.mutate).toHaveBeenCalledOnce();
  });
  it('未签到时提示扫描签到码', async () => {
    Object.assign(testState.probe.data, { attendanceStatus: 'not_checked_in', isPresent: false, nextAllowedAction: 'check_in' });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByText('如需签到，请扫描负责人展示的签到二维码。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '扫码签到' })).toBeEnabled();
  });
  it('正常签退显示服务端提供的签到和签退时间', async () => {
    Object.assign(testState.probe.data, { attendanceStatus: 'checked_out', isPresent: false, nextAllowedAction: 'check_in', lastCheckInAt: '2026-12-06T11:12:21.835Z', lastCheckOutAt: '2026-12-06T11:56:11.860Z' });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect((await screen.findAllByText('已签退')).length).toBeGreaterThan(0);
    expect(screen.getByText('本次考勤已完成。')).toBeInTheDocument();
    expect(screen.queryByText('如需签到，请扫描负责人展示的签到二维码。')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '扫码签到' })).toBeEnabled();
    expect(screen.getByText('2026-12-06 19:12:21')).toBeInTheDocument();
    expect(screen.getByText('2026-12-06 19:56:11')).toBeInTheDocument();
    expect(screen.getByText('签退时间：')).toBeInTheDocument();
    expect(screen.queryByText('结束时间：')).not.toBeInTheDocument();
  });
  it('提前离场显示结束时间，按服务端动作允许重新签到，不误称签退', async () => {
    Object.assign(testState.probe.data, { attendanceStatus: 'early_departed', isPresent: false, nextAllowedAction: 'check_in', lastCheckInAt: '2026-12-06T11:12:21.835Z', lastCheckOutAt: null, lastEndedAt: '2026-12-06T11:20:11.860Z' });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect((await screen.findAllByText('提前离场')).length).toBeGreaterThan(0);
    expect(screen.getByText('已记录提前离场。')).toBeInTheDocument();
    expect(screen.queryByText('如需签到，请扫描负责人展示的签到二维码。')).not.toBeInTheDocument();
    expect(screen.getByText('2026-12-06 19:20:11')).toBeInTheDocument();
    expect(screen.getByText('结束时间：')).toBeInTheDocument();
    expect(screen.queryByText('签退时间：')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '扫码签到' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '扫码签退' })).not.toBeInTheDocument();
  });
  it('服务端无有效时间时不虚构时间', async () => {
    Object.assign(testState.probe.data, { attendanceStatus: 'checked_out', isPresent: false, nextAllowedAction: 'check_in', lastCheckInAt: null, lastCheckOutAt: null });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect((await screen.findAllByText('已签退')).length).toBeGreaterThan(0);
    expect(screen.queryByText('签到时间：')).not.toBeInTheDocument();
    expect(screen.queryByText('签退时间：')).not.toBeInTheDocument();
  });
  it.each([
    ['not_checked_in', false, 'check_in', '未签到', '签到', '签退'],
    ['present', true, 'check_out', '已签到', '签退', '签到'],
    ['checked_out', false, 'check_in', '已签退', '签到', '签退'],
  ] as const)('三态 %s 与服务端下一步保持一致', async (status, present, action, label, allowed, forbidden) => {
    Object.assign(testState.probe.data, { attendanceStatus: status, isPresent: present, nextAllowedAction: action });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect((await screen.findAllByText(label)).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: `扫码${allowed}` })).toBeEnabled();
    expect(screen.queryByRole('button', { name: `扫码${forbidden}` })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `扫码${allowed}` }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
  });
  it.each([
    ['checked_out', true, 'check_out'],
    ['early_departed', true, 'check_out'],
    ['present', false, 'check_in'],
    [undefined, false, 'check_out'],
    [undefined, true, 'check_in'],
  ] as const)('状态与动作不一致时禁止扫码 (%s, %s, %s)', async (status, present, action) => {
    Object.assign(testState.probe.data, { attendanceStatus: status, isPresent: present, nextAllowedAction: action });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByText('考勤状态不一致，请刷新状态后再扫码。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^扫码/ })).not.toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
  });
  it('等待定位期间状态变得矛盾时，不自动提交旧扫码', async () => {
    testState.geo.state = 'locating';
    testState.geo.position = null;
    const page = () => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: /需要定位场/ }));
    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    Object.assign(testState.probe.data, { isPresent: false, nextAllowedAction: 'check_out' });
    testState.geo.state = 'ready';
    testState.geo.position = { longitude: 114, latitude: 22, accuracy: 10 };
    view.rerender(page());
    expect(await screen.findByText('考勤状态不一致，请刷新状态后再扫码。')).toBeInTheDocument();
    expect(testState.mutate).not.toHaveBeenCalled();
    Object.assign(testState.probe.data, { isPresent: false, nextAllowedAction: 'check_in' });
    view.rerender(page());
    expect(testState.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重新扫码' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
  });
  it.each([
    ['not_checked_in', false, '未签到'],
    ['present', true, '已签到'],
    ['checked_out', false, '已签退'],
    ['checked_out', true, '状态待确认'],
  ] as const)('按本人接口三态 %s 显示 %s', async (status, present, label) => {
    Object.assign(testState.probe.data, { attendanceStatus: status, isPresent: present, nextAllowedAction: present ? 'check_out' : 'check_in' });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    expect((await screen.findAllByText(label)).length).toBeGreaterThan(0);
  });
  it('刷新时缺少考勤状态，不能靠在场标记推断签到或签退', async () => {
    Object.assign(testState.probe.data, { isPresent: true, attendanceStatus: 'present', nextAllowedAction: 'check_out' });
    const page = () => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    const view = render(page());
    expect((await screen.findAllByText('已签到')).length).toBeGreaterThan(0);
    Object.assign(testState.probe.data, { isPresent: false, attendanceStatus: undefined, nextAllowedAction: 'check_in' });
    view.rerender(page());
    expect((await screen.findAllByText('状态待确认')).length).toBeGreaterThan(0);
    expect(screen.queryByText('当前未在场')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^扫码/ })).not.toBeInTheDocument();
    expect(screen.queryByText('未签到')).not.toBeInTheDocument();
    expect(screen.queryByText('已签退')).not.toBeInTheDocument();
  });
  it('新接口显示岗位要求定位时，首次扫码前定位并只提交一次', async () => {
    testState.probe.data.locationRequired = true;
    testState.geo.state = 'locating';
    testState.geo.position = null;
    const page = () => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    expect(testState.requestGeo).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    expect(testState.mutate).not.toHaveBeenCalled();
    testState.geo.state = 'ready';
    testState.geo.position = { longitude: 114, latitude: 22, accuracy: 10 };
    view.rerender(page());
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    expect(testState.mutate.mock.calls[0]?.[0]).toMatchObject({ longitude: 114, latitude: 22 });
  });

  it('新接口显示岗位无需定位时，以当前有效策略为准', async () => {
    testState.probe.data.locationRequired = false;
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /需要定位场/ }));
    expect(testState.requestGeo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    expect(testState.mutate.mock.calls[0]?.[0]).not.toHaveProperty('latitude');
  });
  it('场次未要求但岗位要求定位时，按服务端要求获取定位并重新扫码提交', async () => {
    testState.mutate.mockRejectedValueOnce(
      new ApiError({
        code: 22090,
        status: 400,
        message: '该岗位需要定位',
        method: 'POST',
        path: '/api/app/v1/activities/test/sessions/optional/punches/check-in',
        data: { code: 22090 },
      }),
    );
    testState.mutate.mockResolvedValueOnce({
      eventTypeCode: 'check_in',
      occurredAt: '2026-12-06T11:50:00Z',
      geoVerified: true,
      nextAllowedAction: 'check_out',
    });
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await screen.findByText('请重新定位后再扫码。');
    expect(testState.mutate.mock.calls[0]?.[0]).not.toHaveProperty('latitude');
    await waitFor(() => expect(testState.requestGeo).toHaveBeenCalledOnce());
    expect(screen.getByText('需定位签到')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: '重新扫码' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledTimes(2));
    expect(testState.mutate.mock.calls[1]?.[0]).toMatchObject({
      longitude: 114.1234568,
      latitude: 22.5678912,
    });
    expect(await screen.findByText('签到已记录')).toBeInTheDocument();
  });

  it('无需定位时不自动请求、不发送坐标，切到要求定位的场次后才请求', async () => {
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByRole('button', { name: /无需定位场/ });
    expect(testState.requestGeo).not.toHaveBeenCalled();
    expect(screen.getByText('无需定位')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新定位' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    expect(testState.mutate.mock.calls[0]?.[0]).toMatchObject({ qrToken: 'synthetic-qr' });
    expect(testState.mutate.mock.calls[0]?.[0]).not.toHaveProperty('latitude');
    expect(testState.mutate.mock.calls[0]?.[0]).not.toHaveProperty('longitude');
    expect(testState.mutate.mock.calls[0]?.[0]).not.toHaveProperty('accuracy');

    fireEvent.click(screen.getByRole('button', { name: /需要定位场/ }));
    await waitFor(() => expect(testState.requestGeo).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledTimes(2));
    expect(testState.mutate.mock.calls[1]?.[0]).toMatchObject({
      qrToken: 'synthetic-qr',
      longitude: 114.1234568,
      latitude: 22.5678912,
      accuracy: 5.68,
    });
  });

  it('定位晚到时等待就绪才提交一次，重复扫码回调不重复提交', async () => {
    testState.geo.state = 'locating';
    testState.geo.position = null;
    const view = render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('button', { name: /需要定位场/ });
    fireEvent.click(screen.getByRole('button', { name: /需要定位场/ }));
    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '重复回调' }));
    expect(testState.mutate).not.toHaveBeenCalled();
    testState.geo.state = 'ready';
    testState.geo.position = { longitude: 114, latitude: 22, accuracy: 10 };
    view.rerender(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    expect(testState.mutate.mock.calls[0]?.[0]).toMatchObject({ longitude: 114, latitude: 22 });
  });

  it('写入结果未知时阻止重扫并提示先核对状态', async () => {
    testState.mutate.mockRejectedValue(
      new ApiError({ code: 0, status: 0, message: 'offline', method: 'POST' }),
    );
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await screen.findByText('未能确认打卡结果');
    expect(screen.getByRole('button', { name: '重新扫码' })).toBeDisabled();
    expect(testState.mutate).toHaveBeenCalledOnce();
  });

  it('未完成定位时切换场次，不得替原场次提交', async () => {
    testState.geo.state = 'denied';
    testState.geo.position = null;
    testState.geo.error = '定位权限被拒绝';
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /需要定位场/ }));
    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    expect(screen.getByText('定位权限被拒绝')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /无需定位场/ }));
    expect(testState.mutate).not.toHaveBeenCalled();
  });

  it('定位被服务端拒绝后，重新定位并重新扫码才能再次提交', async () => {
    testState.mutate.mockRejectedValueOnce(
      new ApiError({
        code: 22090,
        status: 400,
        message: '需要定位',
        method: 'POST',
        path: '/api/app/v1/activities/test/sessions/required/punches/check-in',
        data: { code: 22090 },
      }),
    );
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: /需要定位场/ }));
    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await screen.findByText('请重新定位后再扫码。');
    fireEvent.click(screen.getAllByRole('button', { name: '重新定位' })[0]!);
    expect(testState.mutate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getAllByRole('button', { name: '重新扫码' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledTimes(2));
  });

  it.each([
    [22094, 409, '时间未到', 'check_out', '签退'],
    [22084, 404, '二维码失效', 'check_in', '签到'],
  ])('明确业务拒绝 %s 后可按提示重新扫码', async (code, status, message, action, label) => {
    Object.assign(testState.probe.data, { nextAllowedAction: action, isPresent: action === 'check_out', attendanceStatus: action === 'check_out' ? 'present' : 'not_checked_in' });
    testState.mutate.mockRejectedValueOnce(
      new ApiError({
        code: code as number,
        status: status as number,
        message: message as string,
        method: 'POST',
        path: `/api/app/v1/activities/test/sessions/optional/punches/${action === 'check_out' ? 'check-out' : 'check-in'}`,
        data: { code },
      }),
    );
    testState.mutate.mockResolvedValueOnce({
      eventTypeCode: action,
      occurredAt: '2026-12-06T11:50:00Z',
      geoVerified: false,
      nextAllowedAction: 'check_in',
    });
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: `扫码${label}` }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await screen.findByText(code === 22094 ? '签到还不满 30 分钟' : '这张二维码无效');
    expect(screen.queryByText(message as string)).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: '重新扫码' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(`${label}已记录`)).toBeInTheDocument();
  });

  it('已结束的旧签到码被明确拒绝后提示换码，不自动重发', async () => {
    Object.assign(testState.probe.data, { attendanceStatus: 'checked_out', isPresent: false, nextAllowedAction: 'check_in' });
    testState.mutate.mockRejectedValueOnce(new ApiError({ code: 22101, status: 409, message: '这张签到码已用于本次已结束的考勤', method: 'POST', path: '/api/app/v1/activities/test/sessions/optional/punches/check-in', data: { code: 22101 } }));
    testState.mutate.mockResolvedValueOnce({ eventTypeCode: 'check_in', occurredAt: '2026-12-06T08:00:00Z' });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    expect(await screen.findByText('请联系现场负责人更新签到码，再重新扫码。')).toBeInTheDocument();
    expect(testState.mutate).toHaveBeenCalledOnce();
    expect(screen.queryByText('未能确认打卡结果')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: '重新扫码' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledTimes(2));
    expect(testState.mutate.mock.calls[0][0].eventKey).not.toBe(testState.mutate.mock.calls[1][0].eventKey);
  });
  it.each([
    ['GET', '/api/app/v1/activities/test/sessions/optional/punches/check-in', 409, { code: 22101 }],
    ['POST', '/api/app/v1/activities/test/sessions/other/punches/check-in', 409, { code: 22101 }],
    ['POST', '/api/app/v1/activities/test/sessions/optional/punches/check-in', 400, { code: 22101 }],
    ['POST', '/api/app/v1/activities/test/sessions/optional/punches/check-in', 409, { code: 99999 }],
  ])('不匹配的 22101 错误不得解除防重 (%s, %s, %s)', async (method, path, status, data) => {
    testState.mutate.mockRejectedValueOnce(new ApiError({ code: 22101, status, message: '冲突', method, path, data }));
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    expect(await screen.findByText('未能确认打卡结果')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新扫码' })).toBeDisabled();
    expect(testState.mutate).toHaveBeenCalledOnce();
  });

  it('报名资格变化的 400/22076 只清本场暂存，明确提示报名结果', async () => {
    const pendingKey = 'srvf-punch-pending:test:optional';
    const otherKey = 'srvf-punch-pending:test:required';
    sessionStorage.setItem(otherKey, 'another-session');
    testState.mutate.mockImplementationOnce(async () => {
      expect(sessionStorage.getItem(pendingKey)).toBeTruthy();
      throw new ApiError({
        code: 22076,
        status: 400,
        message: '关联报名必须属于该活动与该队员且已审核通过',
        method: 'POST',
        path: '/api/app/v1/activities/test/sessions/optional/punches/check-in',
        data: { code: 22076 },
      });
    });
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    expect(await screen.findByText('请核对本场次的报名结果，或联系活动负责人。')).toBeInTheDocument();
    expect(screen.queryByText('未能确认打卡结果')).not.toBeInTheDocument();
    expect(sessionStorage.getItem(pendingKey)).toBeNull();
    expect(sessionStorage.getItem(otherKey)).toBe('another-session');
    expect(testState.mutate).toHaveBeenCalledOnce();
  });

  it.each([[22101, 409], [22076, 400]])('签到专用 %s 出现在签退接口时不得解除防重', async (code, status) => {
    Object.assign(testState.probe.data, { attendanceStatus: 'present', isPresent: true, nextAllowedAction: 'check_out' });
    testState.mutate.mockRejectedValueOnce(new ApiError({ code, status, message: '冲突', method: 'POST', path: '/api/app/v1/activities/test/sessions/optional/punches/check-out', data: { code } }));
    render(<MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: '扫码签退' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    expect(await screen.findByText('未能确认打卡结果')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新扫码' })).toBeDisabled();
  });

  it.each([22088, 99999])('冲突或未知业务码 %s 不解除待核对', async (code) => {
    testState.mutate.mockRejectedValueOnce(
      new ApiError({
        code,
        status: 409,
        message: '冲突',
        method: 'POST',
        path: '/api/app/v1/activities/test/sessions/optional/punches/check-in',
        data: { code },
      }),
    );
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await screen.findByText('未能确认打卡结果');
    expect(screen.getByRole('button', { name: '重新扫码' })).toBeDisabled();
  });

  it.each(['identity-change', '401'])('请求期间 %s 后重新进入仍须先核对，不自动再次提交', async (kind) => {
    let fail: ((error: unknown) => void) | undefined;
    testState.mutate.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    const page = () => (
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>
    );
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    view.unmount();
    fail?.(
      kind === '401'
        ? new ApiError({ code: 40100, status: 401, message: '登录失效', method: 'POST' })
        : new Error('identity changed'),
    );
    render(page());
    expect(await screen.findByRole('button', { name: '扫码签到' })).toBeDisabled();
    expect(screen.getByText(/结果尚未确认/)).toBeInTheDocument();
    expect(testState.mutate).toHaveBeenCalledOnce();
  });

  it('离开页面后成功回执仍可解除对应待核对状态', async () => {
    let succeed: ((value: unknown) => void) | undefined;
    testState.mutate.mockImplementation(
      () =>
        new Promise((resolve) => {
          succeed = resolve;
        }),
    );
    const page = () => (
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>
    );
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    view.unmount();
    render(page());
    expect(await screen.findByRole('button', { name: '扫码签到' })).toBeDisabled();
    succeed?.({});
    await waitFor(() => expect(screen.getByRole('button', { name: '扫码签到' })).toBeEnabled());
    expect(testState.mutate).toHaveBeenCalledOnce();
  });

  it('旧回执不得解除另一笔待核对标记', async () => {
    let succeed: ((value: unknown) => void) | undefined;
    testState.mutate.mockImplementation(
      () =>
        new Promise((resolve) => {
          succeed = resolve;
        }),
    );
    const page = () => (
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>
    );
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    view.unmount();
    sessionStorage.setItem('srvf-punch-pending:test:optional', 'another-intent');
    render(page());
    succeed?.({});
    await waitFor(() =>
      expect(sessionStorage.getItem('srvf-punch-pending:test:optional')).toBe('another-intent'),
    );
    expect(await screen.findByRole('button', { name: '扫码签到' })).toBeDisabled();
  });

  it('离开页面后明确定位拒绝仍能解除对应待核对状态', async () => {
    let reject: ((error: unknown) => void) | undefined;
    testState.mutate.mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const page = () => (
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>
    );
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
    view.unmount();
    render(page());
    expect(await screen.findByRole('button', { name: '扫码签到' })).toBeDisabled();
    reject?.(
      new ApiError({
        code: 22090,
        status: 400,
        message: '需要定位',
        method: 'POST',
        path: '/api/app/v1/activities/test/sessions/optional/punches/check-in',
        data: { code: 22090 },
      }),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: '扫码签到' })).toBeEnabled());
    expect(testState.mutate).toHaveBeenCalledOnce();
  });

  it('浏览器无法保存待核对标记时不发请求', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage denied');
    });
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await screen.findByText(/浏览器无法安全保存状态/);
    expect(testState.mutate).not.toHaveBeenCalled();
  });
});

describe('场次考勤时间', () => {
  it.each([
    ['upcoming', 'check_in', false, '签到'],
    ['ended', 'check_out', true, '签退'],
  ])('活动状态为 %s 时仍可进入场次%s', async (phase, action, present, label) => {
    testState.activity.phase = phase as string;
    Object.assign(testState.probe.data, {
      isPresent: present,
      attendanceStatus: present ? 'present' : 'not_checked_in',
      nextAllowedAction: action,
      checkInAt: present ? '2026-12-06T07:00:00Z' : null,
      checkOutAllowedAt: present ? '2026-12-06T07:30:00Z' : null,
    });
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes>
          <Route path="/activities/:activityId/scan" element={<ScanPunchPage />} />
        </Routes>
      </MemoryRouter>,
    );
    const scan = await screen.findByRole('button', { name: `扫码${label}` });
    expect(scan).toBeEnabled();
    fireEvent.click(scan);
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await waitFor(() => expect(testState.mutate).toHaveBeenCalledOnce());
  });
});

describe('independent boundary review', () => {
  it('refreshes after the open window boundary even if the next clock tick crosses first', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T08:00:00Z'));
    testState.queryClient.invalidateQueries.mockClear();
    testState.setAvailability({ action:'check_in',status:'open',opensAt:'2026-12-06T07:00:00Z',closesAt:'2026-12-06T08:00:00.900Z',reason:null });
    const element=() => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    let view: ReturnType<typeof render>;
    await act(async()=>{ view=render(element()); });
    await act(async()=>{ vi.advanceTimersByTime(1000); testState.now='2026-12-06T08:00:01Z'; view.rerender(element()); });
    await act(async()=>{ vi.advanceTimersByTime(500); });
    expect(testState.queryClient.invalidateQueries).toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('independent slow refresh review', () => {
  it('新读回的窗口具有独立边界，可再次自动刷新', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T08:00:00Z'));
    testState.queryClient.invalidateQueries.mockClear();
    testState.setAvailability({action:'check_in',status:'open',opensAt:'2026-12-06T07:00:00Z',closesAt:'2026-12-06T08:00:00.900Z',reason:null});
    const element=() => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    let view:ReturnType<typeof render>;
    await act(async()=>{view=render(element())});
    await act(async()=>{vi.advanceTimersByTime(1000);testState.now='2026-12-06T08:00:01Z';view.rerender(element())});
    await act(async()=>{vi.advanceTimersByTime(500)});
    expect(testState.queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
    testState.setAvailability({action:'check_in',status:'open',opensAt:'2026-12-06T07:00:00Z',closesAt:'2026-12-06T08:00:02.900Z',reason:null});
    testState.probe.data.serverTime='2026-12-06T08:00:01.500Z';
    testState.probe.dataUpdatedAt=Date.parse('2026-12-06T08:00:01.500Z');
    testState.probe.data={...testState.probe.data};
    await act(async()=>{testState.now='2026-12-06T08:00:01.500Z';view.rerender(element())});
    await act(async()=>{vi.advanceTimersByTime(1500);testState.now='2026-12-06T08:00:03Z';view.rerender(element())});
    await act(async()=>{vi.advanceTimersByTime(500)});
    expect(testState.queryClient.invalidateQueries).toHaveBeenCalledTimes(2);
    testState.probe.dataUpdatedAt=Date.parse('2026-12-06T08:00:00Z');
    testState.probe.data.serverTime='2026-12-06T08:00:00Z';
    vi.useRealTimers();
  });
  it('does not restart boundary refresh every second while its result is unavailable', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T08:00:00Z'));
    testState.queryClient.invalidateQueries.mockClear();
    testState.setAvailability({action:'check_in',status:'open',opensAt:'2026-12-06T07:00:00Z',closesAt:'2026-12-06T08:00:00.900Z',reason:null});
    const element=() => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    let view:ReturnType<typeof render>;
    await act(async()=>{view=render(element())});
    for(let i=1;i<=4;i++) {
      await act(async()=>{vi.advanceTimersByTime(1000);testState.now=`2026-12-06T08:00:0${i}Z`;view.rerender(element())});
      await act(async()=>{vi.advanceTimersByTime(5)});
    }
    expect(testState.queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe('弱网打卡后的本人状态核对', () => {
  const storageKey = 'srvf-punch-pending:test:optional';
  const page = () => (
    <MemoryRouter initialEntries={['/activities/test/scan']}>
      <Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes>
    </MemoryRouter>
  );
  const entered = {
    isPresent: true, attendanceStatus: 'present', nextAllowedAction: 'check_out',
    lastCheckInAt: '2026-12-06T08:00:03Z', checkInAt: '2026-12-06T08:00:03Z',
    serverTime: '2026-12-06T08:00:04Z',
  };
  const checkedInAt = '2026-12-06T07:20:00Z';
  const exited = {
    isPresent: false, attendanceStatus: 'checked_out', nextAllowedAction: 'check_in',
    lastCheckInAt: checkedInAt, checkInAt: null, lastCheckOutAt: '2026-12-06T08:00:03Z',
    lastEndedAt: '2026-12-06T08:00:03Z', serverTime: '2026-12-06T08:00:04Z',
  };
  function reply(change: Record<string, unknown>) {
    testState.probe.data = Object.defineProperty(
      Object.assign({ ...testState.probe.data }, change), 'actionAvailability', availabilityDescriptor,
    );
    testState.probe.dataUpdatedAt = Date.parse(testState.probe.data.serverTime);
    testState.now = testState.probe.data.serverTime;
  }
  async function interrupt(direction: '签到' | '签退', status = 0, code = -1) {
    advanceTokenScanGeneration();
    if (direction === '签退') {
      reply({ ...entered, serverTime: '2026-12-06T08:00:00Z', lastCheckInAt: checkedInAt, checkInAt: checkedInAt });
    }
    testState.mutate.mockRejectedValueOnce(new ApiError({
      code, status, method: 'POST', message: '打卡响应中断',
      path: '/api/app/v1/activities/test/sessions/optional/punches/' + (direction === '签到' ? 'check-in' : 'check-out'),
    }));
    const view = render(page());
    fireEvent.click(await screen.findByRole('button', { name: '扫码' + direction }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    await screen.findByText('未能确认打卡结果');
    expect(screen.getByRole('button', { name: '重新扫码' })).toBeDisabled();
    expect(sessionStorage.getItem(storageKey)).toBeTruthy();
    expect(sessionStorage.getItem(storageKey)).not.toContain('synthetic-qr');
    expect(sessionStorage.getItem(storageKey)).not.toContain('test-user');
    return view;
  }

  it.each(['签到', '签退'] as const)('%s已实际发生，核对新状态后清除旧提示，仅允许下一动作', async (direction) => {
    const view = await interrupt(direction);
    fireEvent.click(screen.getByRole('button', { name: '刷新状态' }));
    reply(direction === '签到' ? entered : exited);
    view.rerender(page());
    await waitFor(() => expect(sessionStorage.getItem(storageKey)).toBeNull());
    expect(screen.queryByText(/未能确认打卡结果|结果尚未确认/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: direction === '签到' ? '扫码签退' : '扫码签到' })).toBeEnabled();
    expect(screen.queryByText(direction + '已记录')).not.toBeInTheDocument();
    expect(testState.mutate).toHaveBeenCalledOnce();
  });

  it('断网重进后核对同一登录和场次，其他场次的暂存不受影响', async () => {
    const other = 'srvf-punch-pending:test:required';
    sessionStorage.setItem(other, 'different-intent');
    const view = await interrupt('签到');
    view.unmount();
    reply(entered);
    render(page());
    await waitFor(() => expect(sessionStorage.getItem(storageKey)).toBeNull());
    expect(screen.getByRole('button', { name: '扫码签退' })).toBeEnabled();
    expect(sessionStorage.getItem(other)).toBe('different-intent');
    expect(testState.mutate).toHaveBeenCalledOnce();
  });

  it.each(['尚未入账', '旧签到时间', '场次状态矛盾', '新登录', '新请求', '其他业务冲突', '不同签到段'])(
    '%s不能判作本次已有新记录，不自动重发', async (scenario) => {
      const conflict = scenario === '其他业务冲突';
      const previous = scenario === '不同签到段';
      const view = await interrupt(previous ? '签退' : '签到', conflict ? 409 : 0, conflict ? 22088 : -1);
      if (scenario === '新登录') advanceTokenScanGeneration();
      if (scenario === '新请求') sessionStorage.setItem(storageKey, 'other-intent');
      const marker = sessionStorage.getItem(storageKey);
      if (scenario === '尚未入账') reply({ serverTime: entered.serverTime });
      else if (scenario === '旧签到时间') reply({ ...entered, checkInAt: checkedInAt, lastCheckInAt: checkedInAt });
      else if (scenario === '场次状态矛盾') reply({ ...entered, isPresent: false });
      else if (previous) reply({ ...exited, lastCheckInAt: '2026-12-06T07:25:00Z' });
      else reply(entered);
      await act(async () => { view.rerender(page()); });
      expect(sessionStorage.getItem(storageKey)).toBe(marker);
      expect(screen.getByText('未能确认打卡结果')).toBeInTheDocument();
      expect(testState.mutate).toHaveBeenCalledOnce();
    },
  );
});
