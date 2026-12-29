import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import DutyRoute from '@/features/manage/DutyRoute';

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
afterEach(cleanup);
it.each([
  ['attendance', false, true, true],
  ['attendance', true, false, false],
  ['registration', false, true, false],
  ['registration', true, false, true],
  ['settlement', false, false, false],
  ['attendance', false, false, false],
] as const)('旧链接 %s 按报名 %s 和考勤 %s 分开核对', (kind, registration, attendance, allowed) => {
  state.read.mockReturnValue({
    isFetchedAfterMount: true,
    data: {
      ...data,
      canReadRegistrations: registration,
      myResponsibility: {
        responsibilityType: 'collaborator',
        canManageAttendance: attendance,
        canManageRegistrations: registration,
      },
    },
  });
  render(
    <MemoryRouter initialEntries={['/one']}>
      <Routes>
        <Route path="/:activityId" element={<DutyRoute kind={kind} />}>
          <Route index element={<p>办理页</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  expect(Boolean(screen.queryByText('办理页'))).toBe(allowed);
  if (!allowed)
    expect(screen.getByRole('link', { name: '返回本活动' })).toHaveAttribute(
      'href',
      '/manage/activities/one',
    );
});
