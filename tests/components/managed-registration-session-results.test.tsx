import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import type { AppManagedRegistrationListItemDto } from '@/api/generated/app/types';
import ManagedRegistrationsPage from '@/features/manage-people/ManagedRegistrationsPage';

const fixture = vi.hoisted(() => ({ rows: [] as AppManagedRegistrationListItemDto[] }));

vi.mock('@/auth/session', () => ({ useSession: (select: (s: { me: { userId: string } }) => unknown) => select({ me: { userId: 'test-owner' } }) }));
vi.mock('@/api/settings', () => ({
  useSettings: (read: (data: { source: string }) => string) => read({ source: 'real' }),
}));
vi.mock('@/features/manage-people/api', () => ({
  REGISTRATION_STATUS_CODES: ['pending', 'pass', 'reject', 'cancelled', 'waitlisted'],
  useManagedRegistrations: () => ({ data: { pages: [{ items: fixture.rows }] } }),
  useRegistrationCounts: () => ({ data: { pending: 0, pass: 1, waitlisted: 0, reject: 0, cancelled: 0 } }),
  useApproveRegistration: () => ({}),
  useRejectRegistration: () => ({}),
  useCancelRegistration: () => ({}),
  useReopenRegistration: () => ({}),
  useBulkReviewRegistrations: () => ({}),
}));
afterEach(cleanup);

function renderRegistration(fields: Partial<AppManagedRegistrationListItemDto>) {
  fixture.rows = [{
    registrationId: 'r-1',
    activityId: 'activity',
    activityPosition: { activityPositionId: 'legacy', name: '旧岗位' },
    statusCode: 'pass',
    waitlistPosition: null,
    registeredAt: '2026-12-12T00:00:00.000Z',
    createdAt: '2026-12-12T00:00:00.000Z',
    reviewedAt: null,
    cancelledAt: null,
    member: { id: 'member-1', label: '甲队员', realName: '甲队员', nickname: null, memberNo: null },
    ...fields,
  }];
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/manage/activities/activity/registrations']}>
        <Routes>
          <Route path="/manage/activities/:activityId/registrations" element={<ManagedRegistrationsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return screen.getByRole('button', { name: /^甲队员/ });
}

test('shows the actual position for a single admitted session with an empty legacy position', () => {
  const row = renderRegistration({ activityPosition: null, sessionResults: [
    { sessionId: 'session-one', sessionName: '早场', statusCode: 'allocated', positionName: '引导岗' },
  ] });
  expect(row).toHaveTextContent('已录取 · 引导岗');
  fireEvent.click(row);
  expect(screen.getByText('早场 · 已录取')).toBeVisible();
  expect(screen.getByText('引导岗', { exact: true })).toBeVisible();
  expect(screen.queryByText('未落位', { exact: true })).not.toBeInTheDocument();
});

test('describes each actual session without substituting a legacy position or treating a waitlist as admitted', () => {
  const row = renderRegistration({ sessionResults: [
    { sessionId: 'session-one', sessionName: '早场', statusCode: 'allocated', positionName: '引导岗' },
    { sessionId: 'session-two', sessionName: '中场', statusCode: 'allocated', positionName: '秩序岗' },
    { sessionId: 'session-three', sessionName: '晚场', statusCode: 'waitlisted', positionName: null },
    { sessionId: 'session-four', sessionName: '加场', statusCode: 'unallocated', positionName: null },
  ] });
  expect(row).toHaveTextContent('已录取 2 场');
  fireEvent.click(row);
  const results = screen.getByText('场次录取结果').nextElementSibling as HTMLElement;
  expect(within(results).getByText('引导岗')).toBeVisible();
  expect(within(results).getByText('秩序岗')).toBeVisible();
  expect(within(results).getByText('晚场 · 候补')).toBeVisible();
  expect(within(results).getByText('加场 · 未录取')).toBeVisible();
  expect(screen.queryByText('旧岗位')).not.toBeInTheDocument();
});

test('keeps the legacy position when the API omits canonical information', () => {
  const row = renderRegistration({});
  expect(row).toHaveTextContent('旧岗位');
  fireEvent.click(row);
  expect(screen.getByText('落位岗位')).toBeVisible();
  expect(screen.getByText('旧岗位', { exact: true })).toBeVisible();
});

test('keeps an explicit empty canonical result unassigned even if the legacy position is present', () => {
  const row = renderRegistration({ sessionResults: [] });
  expect(row).toHaveTextContent('未落位');
  fireEvent.click(row);
  expect(screen.getByText('场次录取结果')).toBeVisible();
  expect(screen.getByText('未落位', { exact: true })).toBeVisible();
  expect(screen.queryByText('旧岗位')).not.toBeInTheDocument();
});
