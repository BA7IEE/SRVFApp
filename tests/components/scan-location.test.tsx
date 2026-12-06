import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ScanPunchPage from '@/features/activities/ScanPunchPage';
import type * as Ui from '@/ui';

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
  return { requestGeo, mutate, punch, probe, sessions, activity };
});

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock('@/api/settings', () => ({
  useSettings: (select: (value: { source: string }) => string) => select({ source: 'real' }),
}));
vi.mock('@/features/activities/api', () => ({
  activityKeys: { punchState: () => [] },
  useActivityDetail: () => ({
    isPending: false,
    isError: false,
    data: testState.activity,
  }),
  usePunchState: () => testState.probe,
  usePunch: () => ({ checkIn: testState.punch, checkOut: testState.punch }),
}));
vi.mock('@/lib/hooks', () => ({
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
  it('在场状态转为 false 后只显示当前未在场，不误报未签到', async () => {
    Object.assign(testState.probe.data, { isPresent: true, nextAllowedAction: 'check_out' });
    const page = () => <MemoryRouter initialEntries={['/activities/test/scan']}><Routes><Route path="/activities/:activityId/scan" element={<ScanPunchPage />} /></Routes></MemoryRouter>;
    const view = render(page());
    expect((await screen.findAllByText('已签到')).length).toBeGreaterThan(0);
    Object.assign(testState.probe.data, { isPresent: false, nextAllowedAction: 'check_in' });
    view.rerender(page());
    expect((await screen.findAllByText('当前未在场')).length).toBeGreaterThan(0);
    expect(screen.queryByText('未签到')).not.toBeInTheDocument();
    expect(screen.queryByText('已签退')).not.toBeInTheDocument();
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
