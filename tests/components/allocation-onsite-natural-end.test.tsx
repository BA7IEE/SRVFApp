import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppActivityDetailDto } from '@/api/generated/app/types';
import AllocationPage from '@/features/manage-people/AllocationPage';

const { state, mutate } = vi.hoisted(() => ({
  state: {
    phase: 'upcoming' as AppActivityDetailDto['phase'],
    publishedEnd: '2026-12-12T10:00:00.000Z',
    managedEnd: '2026-12-12T10:00:00.000Z',
    canRead: true,
  },
  mutate: vi.fn(),
}));

vi.mock('@/features/activities/api', () => ({
  useActivityDetail: () => state.canRead ? {
    isSuccess: true,
    data: { phase: state.phase, statusCode: 'published', endAt: state.publishedEnd },
  } : { isSuccess: false },
}));

vi.mock('@/features/manage-people/api', () => ({
  readRememberedBatches: () => [],
  rememberBatch: () => [],
  useAllocationBatch: () => ({}),
  useCommitAllocationBatch: () => ({}),
  useCreateOnsiteParticipation: () => ({ mutate }),
  useManagedActivity: () => ({
    data: {
      activity: {
        statusCode: 'published',
        title: '合成活动',
        allocationModeCode: 'first_come',
        endAt: state.managedEnd,
      },
    },
  }),
  useManagedSessions: () => ({ data: [{ sessionId: 'session', name: '合成场次' }] }),
  useManagedSessionPositions: () => ({ data: [{ positionId: 'position', name: '合成岗位' }] }),
  useMemberOptions: () => ({ data: [{ id: 'member', label: '合成队员' }] }),
  usePrepareAllocationBatch: () => ({}),
  useRegistrationDirectory: () => ({}),
  useVoidAllocationBatch: () => ({}),
}));

function mount() {
  render(
    <MemoryRouter initialEntries={['/manage/activities/one/allocation']}>
      <Routes>
        <Route path="/manage/activities/:activityId/allocation" element={<AllocationPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function fillForm() {
  fireEvent.change(screen.getByRole('combobox', { name: /队员/ }), { target: { value: 'member' } });
  fireEvent.change(screen.getByRole('combobox', { name: /场次/ }), { target: { value: 'session' } });
  fireEvent.change(screen.getByRole('combobox', { name: /岗位/ }), { target: { value: 'position' } });
  fireEvent.change(screen.getByRole('textbox', { name: /补录原因/ }), { target: { value: '现场合成测试' } });
}

afterEach(() => {
  cleanup();
  mutate.mockReset();
  vi.useRealTimers();
  Object.assign(state, {
    phase: 'upcoming',
    publishedEnd: '2026-12-12T10:00:00.000Z',
    managedEnd: '2026-12-12T10:00:00.000Z',
    canRead: true,
  });
});

it('只有当前结束时间的服务端结束状态挡住页面补录', () => {
  state.phase = 'ended';
  mount();
  expect(screen.getByText('活动已结束，不能再补录参与。')).toBeVisible();
  expect(screen.getByRole('combobox', { name: /队员/ })).toBeDisabled();
  expect(screen.getByRole('button', { name: '补录参与' })).toBeDisabled();
  expect(mutate).not.toHaveBeenCalled();
});

it.each(['upcoming', 'ongoing'] as const)('服务端 %s 时不由已超前的浏览器时间阻止', (phase) => {
  vi.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z') });
  state.phase = phase;
  mount();
  fillForm();
  expect(screen.getByRole('button', { name: '补录参与' })).toBeEnabled();
  expect(screen.queryByText('活动已结束，不能再补录参与。')).toBeNull();
});

it.each(['missing', 'different end'] as const)('活动详情不可见或改期不同步（%s）时保留服务端校验', (condition) => {
  state.phase = 'ended';
  if (condition === 'missing') state.canRead = false;
  else state.managedEnd = '2026-12-12T11:00:00.000Z';
  mount();
  fillForm();
  expect(screen.getByText('活动结束后不能补录。提交时会核对活动状态。')).toBeVisible();
  expect(screen.getByRole('button', { name: '补录参与' })).toBeEnabled();
});
