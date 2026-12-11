import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import {
  activityKeys,
  useAcceptInvitation,
  useMyActivity,
  useSubmitRegistration,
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
