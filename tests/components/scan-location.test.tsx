import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ScanPunchPage from '@/features/activities/ScanPunchPage';
import type * as Ui from '@/ui';
import { ApiError } from '@/api/errors';

const testState = vi.hoisted(() => {
  const requestGeo = vi.fn();
  const mutate = vi.fn();
  const punch = { mutate, isPending: false };
  const probe = {
    isPending: false,
    error: null,
    data: {
      isPresent: false,
      nextAllowedAction: 'check_in',
      checkInAt: null,
      serverTime: '2026-12-06T08:00:00Z',
      checkOutAllowedAt: null,
    },
  };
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
  return { requestGeo, mutate, punch, probe, sessions, activity, terminated: false };
});

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/api/settings', () => ({
  useSettings: (select: (value: { source: string }) => string) => select({ source: 'real' }),
}));
vi.mock('@/features/activities/api', () => ({
  activityKeys: { punchState: () => [] },
  useActivityDetail: () => testState.terminated ? ({
    isPending: false,
    isError: true,
    error: new ApiError({ status: 404, code: 404, message: 'not found' }),
  }) : ({
    isPending: false,
    isError: false,
    data: testState.activity,
  }),
  usePunchState: () => testState.probe,
  useTerminatedCheckout: () => testState.terminated ? ({
    isSuccess: true,
    isPending: false,
    isFetching: false,
    isError: false,
    data: { title: '已终止活动', sessions: [{ ...testState.sessions[0], checkOutOpenAt: '2026-12-06T07:00:00Z', checkOutCloseAt: '2026-12-06T09:00:00Z' }] },
  }) : ({ isSuccess: false, isFetching: false, isError: false }),
  usePunch: () => ({ checkIn: testState.punch, checkOut: testState.punch }),
}));
vi.mock('@/lib/hooks', () => ({
  useNow: () => new Date('2026-12-06T08:00:00Z'),
  useGeolocation: () => ({
    state: 'ready',
    position: { longitude: 114.123456789, latitude: 22.567891234, accuracy: 5.6789 },
    error: null,
    request: testState.requestGeo,
  }),
}));
vi.mock('@/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof Ui>()),
  QrScanner: ({ open, onResult }: { open: boolean; onResult: (value: string) => void }) =>
    open ? <button onClick={() => onResult('synthetic-qr')}>模拟扫码结果</button> : null,
}));

beforeEach(() => {
  testState.requestGeo.mockReset();
  testState.mutate.mockReset();
  testState.terminated = false;
  testState.activity.phase = 'ongoing';
  Object.assign(testState.probe.data, {
    isPresent: false,
    nextAllowedAction: 'check_in',
    checkInAt: null,
    checkOutAllowedAt: null,
  });
});
afterEach(cleanup);

describe('场次签到定位', () => {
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
    fireEvent.click(screen.getByRole('button', { name: '提交签到' }));

    expect(testState.mutate).toHaveBeenCalledOnce();
    expect(testState.mutate.mock.calls[0]?.[0]).toMatchObject({ qrToken: 'synthetic-qr' });
    expect(testState.mutate.mock.calls[0]?.[0]).not.toHaveProperty('latitude');
    expect(testState.mutate.mock.calls[0]?.[0]).not.toHaveProperty('longitude');
    expect(testState.mutate.mock.calls[0]?.[0]).not.toHaveProperty('accuracy');

    fireEvent.click(screen.getByRole('button', { name: /需要定位场/ }));
    await waitFor(() => expect(testState.requestGeo).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('button', { name: '扫码签到' }));
    fireEvent.click(screen.getByRole('button', { name: '模拟扫码结果' }));
    fireEvent.click(screen.getByRole('button', { name: '提交签到' }));
    expect(testState.mutate.mock.calls[1]?.[0]).toMatchObject({
      qrToken: 'synthetic-qr',
      longitude: 114.1234568,
      latitude: 22.5678912,
      accuracy: 5.68,
    });
  });
});

describe('场次考勤时间', () => {
  it('场次列表和详情一致显示提前离场', async () => {
    Object.assign(testState.probe.data, { isPresent: false, attendanceStatus: 'early_departed' });
    render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes>
      </MemoryRouter>,
    );
    const first = await screen.findByRole('button', { name: /无需定位场/ });
    expect(within(first).getByText('提前离场')).toBeInTheDocument();
    const second = screen.getByRole('button', { name: /需要定位场/ });
    expect(within(second).getByText('提前离场')).toBeInTheDocument();
    fireEvent.click(second);
    expect(screen.getAllByText('提前离场')).toHaveLength(3);
  });
  it('终止活动只让本人在时间满足后签退，签退后仍显示结果', async () => {
    testState.terminated = true;
    Object.assign(testState.probe.data, {
      isPresent: true,
      attendanceStatus: 'present',
      nextAllowedAction: 'check_out',
      checkInAt: '2026-12-06T07:45:00Z',
      checkOutAllowedAt: '2026-12-06T08:15:00Z',
    });
    const view = render(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('status')).toHaveTextContent('最早可于');
    expect(screen.getByRole('button', { name: '扫码签退' })).toBeDisabled();
    Object.assign(testState.probe.data, {
      isPresent: false,
      attendanceStatus: 'checked_out',
      lastCheckInAt: '2026-12-06T07:00:00Z',
      lastCheckOutAt: '2026-12-06T07:30:00Z',
      nextAllowedAction: 'check_in',
    });
    testState.probe.data = { ...testState.probe.data };
    view.rerender(
      <MemoryRouter initialEntries={['/activities/test/scan']}>
        <Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('已签退')).toBeInTheDocument();
    expect(screen.getByText(/签退时间/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '扫码签退' })).toBeDisabled();
  });
  it.each([
    ['upcoming', 'check_in', false, '签到'],
    ['ended', 'check_out', true, '签退'],
  ])('活动状态为 %s 时仍可进入场次%s', async (phase, action, present, label) => {
    testState.activity.phase = phase as string;
    Object.assign(testState.probe.data, {
      isPresent: present,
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
    fireEvent.click(screen.getByRole('button', { name: `提交${label}` }));
    expect(testState.mutate).toHaveBeenCalledOnce();
  });
});
