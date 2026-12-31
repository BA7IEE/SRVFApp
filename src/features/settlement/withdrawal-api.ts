import { useMemo } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { api } from '@/api/client';
import { withRequestIdentity, withSignal } from '@/api/transport';
import { useSession } from '@/auth/session';
import { immediateWrite, isUncertainSave, requireConnection } from '@/features/manage-people/preparation-receipts';
import { useOperationKey } from '@/lib/operation-key';
import { useAppMutation } from '@/lib/query';
import { settlementKeys } from './api';
import { createFlow } from './withdrawal-flow';
import type { Command, Port, Target } from './withdrawal-guard';

// 同一登录会话内重进只读。仅记占用和回执状态，不把原号、请求或名单带到下一页。
const reserved = new WeakMap<QueryClient, Map<string, 'pending' | 'settled'>>();

function useScope(activityId: string, runId?: string, versionId?: string) {
  const identity = authBridge.getIdentityVersion();
  const member = useSession(s => s.me?.memberId);
  const user = useSession(s => s.me?.userId);
  return { identity, member, user, scope: JSON.stringify([identity, user, member, activityId, runId, versionId]) };
}

export function useUnconfirmedWithdrawal(activityId: string, runId: string, versionId: string) {
  const { scope } = useScope(activityId, runId, versionId);
  return reserved.get(useQueryClient())?.get(scope) === 'pending';
}

export function useWithdrawal(activityId: string, runId?: string, versionId?: string, versionNumber?: number) {
  const client = useQueryClient();
  const { identity, member, user, scope } = useScope(activityId, runId, versionId);
  const { rotate } = useOperationKey();
  const { mutateAsync } = useAppMutation({
    ...immediateWrite,
    showErrorToast: false,
    mutationFn: async ({ target, body, signal }: { target: Target; body: Command; signal: AbortSignal }) => {
      const live = () => !signal.aborted && target.identity === authBridge.getIdentityVersion() &&
        useSession.getState().me?.memberId === member && useSession.getState().me?.userId === user;
      requireConnection();
      if (!live()) throw new IdentityChangedError();
      // 传输层在异步身份检查后和续期重放前再次核对，信号覆盖实际 fetch。
      return (await withRequestIdentity(live, () => withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerWithdrawSettlement(target.activityId, target.versionId, body),
      ))).data;
    },
  });
  return useMemo(() => {
    if (!member || !user || !runId || !versionId || versionNumber == null) return null;
    const page = { activityId, runId, versionId, versionNumber };
    const current = () => authBridge.getIdentityVersion() === identity &&
      useSession.getState().me?.memberId === member && useSession.getState().me?.userId === user;
    const port: Port = {
      identity: () => current() ? identity : -1,
      key: rotate,
      pendingReceipt: reserved.get(client)?.get(scope) === 'pending',
      uncertain: isUncertainSave,
      reserve: () => {
        const records = reserved.get(client) ?? new Map<string, 'pending' | 'settled'>();
        if (!current() || records.has(scope)) return false;
        records.set(scope, 'pending');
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
      board: async (id, live) => {
        const work = (await api.app.AppManagedActivitiesControllerSettlementWorkbench(id)).data;
        if (live() && current() && work.activityId === id && (work.run?.statusCode !== 'pending_first_review' ||
            work.submitted?.id !== versionId || work.withdrawableVersionId !== versionId)) {
          void client.invalidateQueries({ queryKey: settlementKeys.workbench(id) });
        }
        return work;
      },
      detail: async (id, version) =>
        (await api.app.AppManagedActivitiesControllerSettlementVersionDetail(id, version)).data.version,
      post: (body, target, signal) => mutateAsync({ target, body, signal }),
      reconcile: unconfirmed => {
        if (!current()) return;
        if (!unconfirmed) reserved.get(client)?.set(scope, 'settled');
        void client.invalidateQueries({ queryKey: ['settlement', activityId] });
      },
    };
    return createFlow(port, activityId, reserved.get(client)?.has(scope) ?? false, page);
  }, [activityId, client, identity, member, user, scope, runId, versionId, versionNumber, rotate, mutateAsync]);
}
