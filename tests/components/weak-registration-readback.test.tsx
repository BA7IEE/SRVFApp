import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { authBridge } from '@/api/auth-bridge';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import {
  activityKeys,
  useAcceptInvitation,
  useActivityDetail,
  useMyRegistration,
  useMyActivity,
  useSubmitRegistration,
  useTerminatedCheckout,
} from '@/features/activities/api';

const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.restoreAllMocks();
});

const activityId = 'synthetic-activity';
const command = { operationKey: 'synthetic-operation', formVersion: null, answers: [], preferences: [] };
const registration = { activityId, myRegistrationId: 'synthetic-registration', myRegistrationStatusCode: 'pass' };

function setup() {
  const client = new QueryClient({ defaultOptions: {
    queries: { staleTime: Infinity, retry: false },
    mutations: { retry: false },
  } });
  clients.push(client);
  client.setQueryData(activityKeys.myActivity(activityId), null);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const myActivities = vi.spyOn(api.app, 'AppMyRegistrationsControllerListMyActivities')
    .mockResolvedValue({ code: 0, message: 'ok', data: {
      items: [registration], page: 1, pageSize: 100, total: 1,
    } } as Awaited<ReturnType<typeof api.app.AppMyRegistrationsControllerListMyActivities>>);
  return { client, wrapper, myActivities };
}

test.each(['public', 'invitation'] as const)(
  'reopening %s registration reads back the result when its submission response is lost',
  async (method) => {
    const { client, wrapper, myActivities } = setup();
    const failure = new ApiError({ code: -1, status: 0, message: 'connection reset', method: 'POST' });
    const submit = vi.spyOn(api.app, 'AppActivityRegistrationsControllerSubmit').mockRejectedValue(failure);
    const accept = vi.spyOn(api.app, 'AppMyActivityInvitationsControllerAccept').mockRejectedValue(failure);
    const mutation = renderHook(() => ({
      submit: useSubmitRegistration(activityId),
      accept: useAcceptInvitation(),
    }), { wrapper });
    const selected = method === 'public' ? submit : accept;

    await act(async () => {
      const action = method === 'public'
        ? mutation.result.current.submit.mutateAsync(command)
        : mutation.result.current.accept.mutateAsync({ invitationId: 'synthetic-invitation', body: command });
      await expect(action).rejects.toBe(failure);
    });
    expect(client.getQueryState(activityKeys.myActivity(activityId))?.isInvalidated).toBe(true);
    mutation.unmount();

    const detail = renderHook(() => useMyActivity(activityId), { wrapper });
    await waitFor(() => expect(detail.result.current.data).toEqual(registration));
    expect(myActivities).toHaveBeenCalledTimes(1);
    expect(selected).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls.length + accept.mock.calls.length).toBe(1);
  },
);

test('keeps an explicit registration rejection and does not refetch or repeat the submission', async () => {
  const { client, wrapper, myActivities } = setup();
  const failure = new ApiError({ code: 40300, status: 403, message: '报名资格不足', method: 'POST' });
  const submit = vi.spyOn(api.app, 'AppActivityRegistrationsControllerSubmit').mockRejectedValue(failure);
  const mutation = renderHook(() => useSubmitRegistration(activityId), { wrapper });

  await act(async () => {
    await expect(mutation.result.current.mutateAsync(command)).rejects.toBe(failure);
  });
  expect(client.getQueryState(activityKeys.myActivity(activityId))?.isInvalidated).toBe(false);
  expect(myActivities).not.toHaveBeenCalled();
  expect(submit).toHaveBeenCalledExactlyOnceWith(activityId, command);
});

test('再次进入活动详情时，即便上次仍在进行也要重新读取公开状态', async () => {
  const { client, wrapper } = setup();
  client.setQueryData(activityKeys.detail(activityId), { id: activityId });
  const gone = new ApiError({ code: 40400, status: 404, message: '活动不可用', method: 'GET' });
  const request = vi.spyOn(api.app, 'AppActivitiesControllerFindOne').mockRejectedValue(gone);
  const detail = renderHook(() => useActivityDetail(activityId), { wrapper });
  await waitFor(() => expect(detail.result.current.error).toBe(gone));
  expect(request).toHaveBeenCalledExactlyOnceWith(activityId);
});

test('活动提前终止后，原录取保留，重新查本人活动状态', async () => {
  const { client, wrapper, myActivities } = setup();
  client.setQueryData(activityKeys.myActivity(activityId), { ...registration, statusCode: 'published' });
  const stopped = { ...registration, statusCode: 'terminated' };
  myActivities.mockResolvedValue({ code: 0, message: 'ok', data: {
    items: [stopped], page: 1, pageSize: 100, total: 1,
  } } as Awaited<ReturnType<typeof api.app.AppMyRegistrationsControllerListMyActivities>>);
  const mine = renderHook(() => useMyActivity(activityId), { wrapper });
  await waitFor(() => expect(mine.result.current.data).toEqual(stopped));
  expect(myActivities).toHaveBeenCalledTimes(1);
});

test('重进报名详情会读取其他人刚完成的审核', async () => {
  const { client, wrapper } = setup();
  const id = registration.myRegistrationId;
  client.setQueryData(activityKeys.myRegistration(id), { id, statusCode: 'pending' });
  const approved = { id, activityId, statusCode: 'pass' };
  const request = vi.spyOn(api.app, 'AppMyRegistrationsControllerFindMy').mockResolvedValue({
    code: 0, message: 'ok', data: approved,
  } as Awaited<ReturnType<typeof api.app.AppMyRegistrationsControllerFindMy>>);
  const mine = renderHook(() => useMyRegistration(id), { wrapper });
  await waitFor(() => expect(mine.result.current.data).toEqual(approved));
  expect(request).toHaveBeenCalledExactlyOnceWith(id);
});

test('先等待活动详情，再启用签退查询，不能把签退前的在场记录当成当前状态', async () => {
  const { client, wrapper } = setup();
  const key = activityKeys.terminatedCheckout(activityId, authBridge.getIdentityVersion());
  client.setQueryData(key, { sessions: [{ id: 'ended-segment' }] });
  const closed = new ApiError({ code: 20001, status: 404, message: '没有可签退场次', method: 'GET' });
  const request = vi.spyOn(api.app, 'AppTerminatedCheckoutControllerContext').mockRejectedValue(closed);
  const read = renderHook((enabled: boolean) => useTerminatedCheckout(activityId, enabled), {
    initialProps: false,
    wrapper,
  });
  expect(request).not.toHaveBeenCalled();
  read.rerender(true);
  await waitFor(() => expect(read.result.current.error).toBe(closed));
  expect(request).toHaveBeenCalledExactlyOnceWith(activityId);
  expect(read.result.current.isSuccess).toBe(false);
});

test('同次扫码保留签退回执所需上下文，退出重进时重新读取资格', async () => {
  const { wrapper } = setup();
  const open = {
    title: '已终止的场次',
    sessions: [{
      id: 'open',
      name: '训练',
      startAt: '2026-12-13T01:00:00Z',
      endAt: '2026-12-13T03:00:00Z',
      locationText: '训练场',
      locationRequired: false,
      checkOutOpenAt: '2026-12-13T01:00:00Z',
      checkOutCloseAt: '2026-12-13T02:00:00Z',
    }],
  };
  const closed = new ApiError({ code: 20001, status: 404, message: '已完成签退', method: 'GET' });
  const request = vi.spyOn(api.app, 'AppTerminatedCheckoutControllerContext')
    .mockResolvedValueOnce({ code: 0, message: 'ok', data: open })
    .mockRejectedValue(closed);
  const useScan = (enabled: boolean) => useTerminatedCheckout(activityId, enabled, 'scan');
  const view = renderHook(useScan, { wrapper, initialProps: true });
  await waitFor(() => expect(view.result.current.data).toEqual(open));
  view.rerender(false);
  view.rerender(true);
  expect(view.result.current.data).toEqual(open);
  expect(request).toHaveBeenCalledTimes(1);
  view.unmount();
  const next = renderHook(useScan, { wrapper, initialProps: true });
  await waitFor(() => expect(next.result.current.error).toBe(closed));
  expect(request).toHaveBeenCalledTimes(2);
});
