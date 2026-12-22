import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppActivityDetailDto, AppManagedActivityProjectionDto } from '@/api/generated/app/types';
import AllocationPage from '@/features/manage-people/AllocationPage';

const { state, mutate } = vi.hoisted(() => ({
  state: {
    canAddOnsiteParticipation: true,
    phase: 'upcoming' as AppActivityDetailDto['phase'],
    publishedEnd: '2026-12-12T10:00:00.000Z',
    managedEnd: '2026-12-12T10:00:00.000Z',
    canRead: true,
    allocationModeCode: 'first_come' as AppManagedActivityProjectionDto['allocationModeCode'],
    registrationDeadline: null as string | null,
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
      canAddOnsiteParticipation: state.canAddOnsiteParticipation,
      activity: {
        statusCode: 'published',
        title: '合成活动',
        allocationModeCode: state.allocationModeCode,
        registrationDeadline: state.registrationDeadline,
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
    canAddOnsiteParticipation: true,
    phase: 'upcoming',
    publishedEnd: '2026-12-12T10:00:00.000Z',
    managedEnd: '2026-12-12T10:00:00.000Z',
    canRead: true,
    allocationModeCode: 'first_come' as AppManagedActivityProjectionDto['allocationModeCode'],
    registrationDeadline: null as string | null,
  });
});

it('自然结束后、封场前仍能补录到场者，不需要访问队员端公开详情', () => {
  state.phase = 'ended';
  mount();
  fillForm();
  fireEvent.click(screen.getByRole('button', { name: '补录参与' }));
  expect(mutate).toHaveBeenCalledWith(expect.objectContaining({memberId:'member', sessionId:'session', positionId:'position',reason:'现场合成测试'}),expect.anything());
  expect(screen.queryByText(/最多 100 人/)).toBeNull();
});

it('后台返回已封场或无报名管理权限时不加载补录表单', () => {
  state.canAddOnsiteParticipation = false;
  mount();
  expect(screen.getByText(/当前不能补录/)).toBeVisible();
  expect(screen.queryByRole('button',{name:'补录参与'})).toBeNull();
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
  expect(screen.getByText(/补录会占用名额/)).toBeVisible();
  expect(screen.getByRole('button', { name: '补录参与' })).toBeEnabled();
});

it.each(['lottery', 'qualification_rank'] as const)('有场次但没有报名截止时，%s 说明原因并禁用冻结', (mode) => {
  state.allocationModeCode = mode;
  mount();
  expect(screen.getByText('请先设置报名截止时间。报名截止后才能冻结候选。')).toBeVisible();
  expect(screen.getByRole('button', { name: '冻结候选' })).toBeDisabled();
});

it('已有报名截止时保持服务端判定，页面不依赖设备时钟阻止冻结', () => {
  vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
  state.allocationModeCode = 'lottery';
  state.registrationDeadline = '2026-12-12T09:00:00.000Z';
  mount();
  expect(screen.queryByText('请先设置报名截止时间。报名截止后才能冻结候选。')).toBeNull();
  expect(screen.getByRole('button', { name: '冻结候选' })).toBeEnabled();
});
