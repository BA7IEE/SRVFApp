import { useMemo } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { api } from '@/api/client';
import { useSession } from '@/auth/session';
import { immediateWrite, isUncertainSave, requireConnection } from '@/features/manage-people/preparation-receipts';
import { useOperationKey } from '@/lib/operation-key';
import { useAppMutation } from '@/lib/query';
import { settlementKeys } from './api';
import { createFlow } from './withdrawal-flow';
import type { Command, Port, Target } from './withdrawal-guard';

// 同一登录会话内重进只读。仅记占用，不把原号、请求或名单带到下一页。
const reserved = new WeakMap<QueryClient, Set<string>>();

export function useWithdrawal(activityId: string, runId?: string, versionId?: string, versionNumber?: number) {
  const client = useQueryClient();
  const identity = authBridge.getIdentityVersion();
  const member = useSession(s => s.me?.memberId);
  const user = useSession(s => s.me?.userId);
  const { rotate } = useOperationKey();
  const { mutateAsync } = useAppMutation({
    ...immediateWrite,
    showErrorToast: false,
    mutationFn: async ({ target, body }: { target: Target; body: Command }) => {
      requireConnection();
      if (target.identity !== authBridge.getIdentityVersion() ||
          useSession.getState().me?.memberId !== member || useSession.getState().me?.userId !== user)
        throw new IdentityChangedError();
      return (await api.app.AppManagedActivitiesControllerWithdrawSettlement(
        target.activityId, target.versionId, body,
      )).data;
    },
  });
  return useMemo(() => {
    if (!member || !user || !runId || !versionId || versionNumber == null) return null;
    const page = { activityId, runId, versionId, versionNumber };
    const scope = JSON.stringify([identity, user, member, activityId, runId, versionId]);
    const current = () => authBridge.getIdentityVersion() === identity &&
      useSession.getState().me?.memberId === member && useSession.getState().me?.userId === user;
    const port: Port = {
      identity: () => current() ? identity : -1,
      key: rotate,
      uncertain: isUncertainSave,
      reserve: () => {
        const records = reserved.get(client) ?? new Set<string>();
        if (!current() || records.has(scope)) return false;
        records.add(scope);
        reserved.set(client, records);
        return true;
      },
      rights: async id => {
        await authBridge.validateIdentity();
        if (!current()) throw new IdentityChangedError();
        const [caps, managed] = await Promise.all([
          api.app.AppMeControllerGetMeCapabilities(),
          api.app.AppManagedActivitiesControllerDetail(id),
        ]);
        return { capability: caps.data.managed, activity: managed.data };
      },
      board: async id => {
        const work = (await api.app.AppManagedActivitiesControllerSettlementWorkbench(id)).data;
        if (current() && work.activityId === id && (work.run?.statusCode !== 'pending_first_review' ||
            work.submitted?.id !== versionId || work.withdrawableVersionId !== versionId)) {
          void client.invalidateQueries({ queryKey: settlementKeys.workbench(id) });
        }
        return work;
      },
      detail: async (id, version) =>
        (await api.app.AppManagedActivitiesControllerSettlementVersionDetail(id, version)).data.version,
      post: async (body, target) => {
        try {
          return await mutateAsync({ target, body });
        } finally {
          if (current()) void client.invalidateQueries({ queryKey: ['settlement', activityId] });
        }
      },
    };
    return createFlow(port, activityId, reserved.get(client)?.has(scope) ?? false, page);
  }, [activityId, client, identity, member, user, runId, versionId, versionNumber, rotate, mutateAsync]);
}
