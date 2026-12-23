import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import ManagedRegistrationsPage from '@/features/manage-people/ManagedRegistrationsPage';

const fixture = vi.hoisted(() => ({
  latest: false,
  approve: vi.fn(),
  listRefetch: vi.fn(),
  countsRefetch: vi.fn(),
}));
vi.mock('@/auth/session', () => ({ useSession: (select: (s: { me: { userId: string } }) => unknown) => select({ me: { userId: 'test-owner' } }) }));
vi.mock('@/api/settings', () => ({
  useSettings: (read: (data: { source: string }) => string) => read({ source: 'real' }),
}));
vi.mock('@/features/activities/RegistrationAttachments', () => ({ RegistrationAttachments: () => null }));
vi.mock('@/features/manage-people/api', () => ({
  REGISTRATION_STATUS_CODES: ['pending', 'pass', 'reject', 'cancelled', 'waitlisted'],
  managePeopleKeys: { root: (id: string) => ['manage', 'people', id], registrations: (id: string, status?: string) => ['manage', 'people', id, 'registrations', status ?? 'all'] },
  useManagedRegistrations: () => ({
    isPending: false,
    isError: false,
    isFetchingNextPage: false,
    hasNextPage: false,
    refetch: fixture.listRefetch,
    data: {
      pages: [
        {
          items: [
            {
              registrationId: 'reg-a',
              member: { realName: '甲队员', label: '甲队员' },
              statusCode: fixture.latest ? 'reject' : 'pending',
              registeredAt: '2026-12-12T00:00:00Z',
              activityPosition: null,
            },
          ],
        },
      ],
    },
  }),
  useRegistrationCounts: () => ({
    data: {
      pending: fixture.latest ? 0 : 1,
      pass: 0,
      reject: fixture.latest ? 1 : 0,
      cancelled: 0,
      waitlisted: 0,
    },
    refetch: fixture.countsRefetch,
  }),
  useApproveRegistration: () => ({ mutateAsync: fixture.approve, isPending: false }),
  useRejectRegistration: () => ({ isPending: false }),
  useCancelRegistration: () => ({ isPending: false }),
  useReopenRegistration: () => ({ isPending: false }),
  useBulkReviewRegistrations: () => ({ isPending: false }),
}));
function mount() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/manage/activities/a/registrations']}>
        <Routes>
          <Route path="/manage/activities/:activityId/registrations" element={<ManagedRegistrationsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
function approve() {
  fireEvent.click(screen.getByRole('button', { name: /甲队员/ }));
  fireEvent.click(screen.getByRole('button', { name: /^通过$/ }));
  fireEvent.click(
    within(screen.getByRole('dialog', { name: '通过报名' })).getByRole('button', { name: '通过报名' }),
  );
}
const conflict = () => new ApiError({ status: 409, code: 21030, message: '报名记录当前状态不允许此操作', method: 'PATCH', path: '/api/app/v1/my/managed-activities/a/registrations/reg-a/approve', data: { code: 21030 } });
beforeEach(() => {
  localStorage.clear(); fixture.latest = false;
  vi.clearAllMocks();
});
afterEach(cleanup);

test('已处理冲突关闭旧弹窗并在重新读取后展示真实名单和计数', async () => {
  let finish!: () => void;
  fixture.approve.mockRejectedValue(conflict());
  fixture.listRefetch.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => {
          fixture.latest = true;
          resolve({ isError: false });
        };
      }),
  );
  fixture.countsRefetch.mockResolvedValue({ isError: false });
  mount();
  approve();
  expect(await screen.findByText(/正在重新读取/)).toBeVisible();
  expect(screen.queryByRole('dialog', { name: '通过报名' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /甲队员/ })).not.toBeInTheDocument();
  await act(async () => finish());
  expect(await screen.findByText(/报名状态已变化/)).toBeVisible();
  expect(screen.getByRole('button', { name: /甲队员/ })).toHaveTextContent('未通过');
  expect(fixture.listRefetch).toHaveBeenCalledTimes(1);
  expect(fixture.countsRefetch).toHaveBeenCalledTimes(1);
});

test('冲突后读取失败不展示旧操作，重试成功才恢复名单', async () => {
  fixture.approve.mockRejectedValue(conflict());
  fixture.listRefetch.mockResolvedValueOnce({ isError: true }).mockImplementationOnce(async () => {
    fixture.latest = true;
    return { isError: false };
  });
  fixture.countsRefetch.mockResolvedValue({ isError: false });
  mount();
  approve();
  const retry = await screen.findByRole('button', { name: '重新读取' });
  expect(screen.queryByRole('button', { name: /甲队员/ })).not.toBeInTheDocument();
  fireEvent.click(retry);
  expect(await screen.findByRole('button', { name: /甲队员/ })).toHaveTextContent('未通过');
});

test('未核实的业务错误不假定请求已结束，读回并保持待核对', async () => {
  fixture.approve.mockRejectedValue(new ApiError({ status: 403, code: 30100, message: '没有权限' }));
  fixture.listRefetch.mockResolvedValue({ isError: false });
  fixture.countsRefetch.mockResolvedValue({ isError: false });
  mount();
  approve();
  await screen.findByText(/请联系管理员核实这次操作已结束/);
  expect(fixture.listRefetch).toHaveBeenCalled();
  expect(fixture.countsRefetch).toHaveBeenCalled();
});
