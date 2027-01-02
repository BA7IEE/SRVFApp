import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '@/api/client';
import type { AppManagedRegistrationListItemDto } from '@/api/generated/app/types';
import ManagedRegistrationsPage from '@/features/manage-people/ManagedRegistrationsPage';

const fixture = vi.hoisted(() => ({ rows: [] as AppManagedRegistrationListItemDto[] }));

vi.mock('@/auth/session', () => ({
  useSession: (select: (s: { me: { userId: string } }) => unknown) => select({ me: { userId: 'test-owner' } }),
}));
vi.mock('@/api/settings', () => ({
  useSettings: (read: (data: { source: string; baseUrl?: string }) => unknown) =>
    read({ source: 'real', baseUrl: 'https://example.test' }),
}));
vi.mock('@/features/manage-people/api', () => ({
  REGISTRATION_STATUS_CODES: ['pending', 'pass', 'reject', 'cancelled', 'waitlisted'],
  managePeopleKeys: {
    root: (id: string) => ['manage', 'people', id],
    registrations: (id: string, status?: string) => ['manage', 'people', id, 'registrations', status ?? 'all'],
  },
  useManagedRegistrations: () => ({
    isPending: false,
    isError: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    refetch: vi.fn(),
    data: { pages: [{ items: fixture.rows }] },
  }),
  useRegistrationCounts: () => ({
    data: { pending: 1, pass: 0, waitlisted: 0, reject: 0, cancelled: 0 },
    refetch: vi.fn(),
  }),
  useApproveRegistration: () => ({ isPending: false }),
  useRejectRegistration: () => ({ isPending: false }),
  useCancelRegistration: () => ({ isPending: false }),
  useReopenRegistration: () => ({ isPending: false }),
  useBulkReviewRegistrations: () => ({ isPending: false }),
}));
vi.mock('@/features/manage-people/RegistrationAnswers', () => ({ RegistrationAnswers: () => null }));
vi.mock('@/features/activities/RegistrationAttachments', () => ({ RegistrationAttachments: () => null }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function renderPage() {
  fixture.rows = [
    {
      registrationId: 'r-1',
      activityId: 'activity',
      activityPosition: null,
      statusCode: 'pending',
      waitlistPosition: null,
      registeredAt: '2026-12-12T00:00:00.000Z',
      createdAt: '2026-12-12T00:00:00.000Z',
      reviewedAt: null,
      cancelledAt: null,
      member: { id: 'member-1', label: '甲队员', realName: '甲队员', nickname: null, memberNo: null },
      reviewTargets: [
        {
          sessionId: 's-1',
          sessionName: '起点保障',
          participationIdentityId: 'pi-r-1-s-1-1',
          identityRevision: 1,
          canApprove: true,
          canReject: true,
        },
        {
          sessionId: 's-2',
          sessionName: '终点保障',
          participationIdentityId: 'pi-r-1-s-2-1',
          identityRevision: 1,
          canApprove: true,
          canReject: true,
        },
      ],
    },
  ];
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/manage/activities/activity/registrations']}>
        <Routes>
          <Route path="/manage/activities/:activityId/registrations" element={<ManagedRegistrationsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

test('逐场审核展示待审场次，只提交指定场次的身份修订和操作键', async () => {
  const approve = vi
    .spyOn(api.app, 'AppManagedActivityRegistrationsControllerApproveSession')
    .mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        registrationId: 'r-1',
        sessionId: 's-1',
        participationIdentityId: 'pi-r-1-s-1-1',
        identityRevision: 2,
        statusCode: 'pass',
        reviewedAt: '2026-12-12T01:00:00.000Z',
      },
    });
  const reject = vi
    .spyOn(api.app, 'AppManagedActivityRegistrationsControllerRejectSession')
    .mockResolvedValue({
      code: 0,
      message: 'ok',
      data: {
        registrationId: 'r-1',
        sessionId: 's-2',
        participationIdentityId: 'pi-r-1-s-2-1',
        identityRevision: 2,
        statusCode: 'rejected',
        reviewedAt: '2026-12-12T01:00:00.000Z',
      },
    });
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: /甲队员/ }));
  expect(screen.getByText('待审场次')).toBeVisible();
  expect(screen.getByText('起点保障')).toBeVisible();
  expect(screen.getByText('终点保障')).toBeVisible();
  expect(screen.queryByRole('button', { name: '通过' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '拒绝' })).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: '通过 起点保障' }));
  const approveDialog = screen.getByRole('dialog', { name: '通过本场报名' });
  expect(approveDialog).toHaveTextContent('甲队员 · 起点保障');
  fireEvent.change(within(approveDialog).getByLabelText('审核备注'), { target: { value: '到场确认' } });
  fireEvent.click(within(approveDialog).getByRole('button', { name: '通过本场' }));
  await waitFor(() => expect(approve).toHaveBeenCalledTimes(1));
  expect(approve).toHaveBeenCalledWith('activity', 'r-1', 's-1', {
    participationIdentityId: 'pi-r-1-s-1-1',
    expectedIdentityRevision: 1,
    operationKey: expect.any(String),
    reviewNote: '到场确认',
  });

  fireEvent.click(await screen.findByRole('button', { name: '拒绝 终点保障' }));
  const rejectDialog = screen.getByRole('dialog', { name: '拒绝本场报名' });
  const rejectButton = within(rejectDialog).getByRole('button', { name: '拒绝本场' });
  expect(rejectButton).toBeDisabled();
  fireEvent.change(within(rejectDialog).getByLabelText(/拒绝理由/), { target: { value: '名额已满' } });
  fireEvent.click(rejectButton);
  await waitFor(() => expect(reject).toHaveBeenCalledTimes(1));
  expect(reject).toHaveBeenCalledWith('activity', 'r-1', 's-2', {
    participationIdentityId: 'pi-r-1-s-2-1',
    expectedIdentityRevision: 1,
    operationKey: expect.any(String),
    reviewNote: '名额已满',
  });
});
