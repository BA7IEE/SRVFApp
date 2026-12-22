import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';

type Pending = { sessionId: string; operationKey: string; since: number };

// The write may have committed even after a timeout. Keep the seal barrier
// across tabs of the activity in this app, without storing any names or form data.
export function usePreparationReceipts(activityId: string) {
  const client = useQueryClient();
  const account = useSession((state) => state.me?.userId ?? '');
  const source = useSettings((state) => state.source);
  const queryKey = ['unverified-attendance', source, account, activityId] as const;
  const { data = [] } = useQuery<Pending[]>({ queryKey, queryFn: skipToken, gcTime: Infinity });
  const matches = (item: Pending, sessionId: string, operationKey: string) =>
    item.sessionId === sessionId && item.operationKey === operationKey;
  return {
    pending: data,
    hasPending: () => !!client.getQueryData<Pending[]>(queryKey)?.length,
    remember(sessionId: string, operationKey: string) {
      client.setQueryData<Pending[]>(queryKey, (previous = []) => [
        ...previous.filter((item) => !matches(item, sessionId, operationKey)),
        { sessionId, operationKey, since: Date.now() },
      ]);
    },
    received(sessionId: string, operationKey: string) {
      client.setQueryData<Pending[]>(queryKey, (previous) =>
        previous?.filter((item) => !matches(item, sessionId, operationKey)),
      );
    },
    verified(sessionId: string, readAt: number) {
      // An earlier roster or another session cannot confirm a later request.
      client.setQueryData<Pending[]>(queryKey, (previous) =>
        previous?.filter((item) => item.sessionId !== sessionId || item.since >= readAt),
      );
    },
  };
}
