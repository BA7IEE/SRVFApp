import type * as ManagePeople from '@/features/manage-people/api';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import ManagedRegistrationsPage from '@/features/manage-people/ManagedRegistrationsPage';

const fixture = vi.hoisted(() => ({
  reject: vi.fn(),
  refreshed: false,
  rows: [
    { registrationId: 'registration-b', member: { realName: '乙队员', label: '乙队员' } },
    { registrationId: 'registration-a', member: { realName: '甲队员', label: '甲队员' } },
  ].map((item) => ({
    ...item,
    statusCode: 'pending',
    registeredAt: '2026-12-12T00:00:00.000Z',
    activityPosition: null,
  })),
}));

vi.mock('@/auth/session', () => ({ useSession: (select: (s: { me: { userId: string } }) => unknown) => select({ me: { userId: 'test-owner' } }) }));
vi.mock('@/api/settings', () => ({
  useSettings: (read: (data: { source: string }) => string) => read({ source: 'real' }),
}));
vi.mock('@/features/manage-people/api', async (importOriginal) => ({
  ...(await importOriginal<typeof ManagePeople>()),
  REGISTRATION_STATUS_CODES: ['pending', 'pass', 'reject', 'cancelled'],
  useManagedRegistrations: () => ({
    isPending: false,
    isError: false,
    data: { pages: [{ items: fixture.refreshed ? [] : fixture.rows }] },
  }),
  useRegistrationCounts: () => ({
    data: { pending: 2, pass: 0, waitlisted: 0, reject: 0, cancelled: 0 },
  }),
  useApproveRegistration: () => ({}),
  useRejectRegistration: () => ({}),
  useCancelRegistration: () => ({}),
  useReopenRegistration: () => ({}),
  useBulkReviewRegistrations: () => ({ mutateAsync: fixture.reject, isPending: false }),
}));
afterEach(() => { cleanup(); localStorage.clear(); });

test('short-lived list refresh does not lose the submitted people from the partial batch receipt', async () => {
  fixture.reject.mockImplementationOnce(async () => {
    fixture.refreshed = true;
    fixture.rows[0].member.label = '列表刷新后的另一个标签';
    return {
      succeeded: ['registration-b'],
      failed: [{ id: 'registration-a', code: 21030, message: '报名记录当前状态不允许此操作' }],
    };
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/manage/activities/sample/registrations']}>
        <Routes>
          <Route path="/manage/activities/:activityId/registrations" element={<ManagedRegistrationsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 甲队员 的报名' }));
  fireEvent.click(screen.getByRole('checkbox', { name: '选择 乙队员 的报名' }));
  fireEvent.click(screen.getByRole('button', { name: '批量拒绝' }));
  const confirm = await screen.findByRole('dialog', { name: '批量拒绝' });
  fireEvent.click(within(confirm).getByRole('button', { name: '批量拒绝' }));
  expect(fixture.reject.mock.calls[0][0].ids).toEqual(['registration-b', 'registration-a']);

  const receipt = await screen.findByRole('dialog', { name: '批量拒绝结果' });
  expect(within(receipt).getByText('乙队员')).toBeVisible();
  expect(within(receipt).getByText('甲队员')).toBeVisible();
  expect(within(receipt).getByText('报名记录当前状态不允许此操作')).toBeVisible();
  expect(within(receipt).queryByText('registration-a')).not.toBeInTheDocument();
});
