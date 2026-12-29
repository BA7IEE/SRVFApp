import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { isApiError, isResultUnknown } from '@/api/errors';
import { getSettings, useSettings } from '@/api/settings';
import { IdentityChangedError } from '@/api/auth-bridge';
import { useSession } from '@/auth/session';
import { onsiteWriteScope } from './onsite-write-guard';

export class PreparationUnverifiedError extends Error {}

export function isUncertainSave(error: unknown) {
  return isResultUnknown(error) || (isApiError(error) && (error.status === 408 || error.status >= 500));
}

// Do not let TanStack queue an old roster for automatic submission on reconnect.
export const immediateWrite = { networkMode: 'always', retry: false } as const;
export function requireConnection() {
  if (!onlineManager.isOnline() || navigator.onLine === false) {
    throw new Error('网络已断开，尚未提交。请联网后重新核对名单。');
  }
}

// A negative marker reserves this operation until the request settles. Renew it
// while the writer lives; a crashed tab must still allow recovery from a fresh
// roster. Older positive markers are already waiting for a readback.
const leaseMs = 90_000;
type Pending = { sessionId: string; operationKey: string; since: number; marker: number };
// 只在当前客户端内存中区分同场不同人的操作。跨页缺少明细时先查名单。
const participants = new WeakMap<object, Map<string, Set<string>>>();
const eventName = 'srvf:preparation-changed';
function subscribe(notify: () => void) {
  window.addEventListener('storage', notify);
  window.addEventListener(eventName, notify);
  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener(eventName, notify);
  };
}

// One key per request so an acknowledgement cannot erase a different tab's
// submission. No names, member IDs, form contents or location are persisted.
const key = (scope: string, row: Pick<Pending, 'sessionId' | 'operationKey'>) =>
  scope + JSON.stringify([row.sessionId, row.operationKey]);

function read(scope: string): Pending[] {
  return Object.keys(localStorage)
    .filter((k) => k.startsWith(scope))
    .map((k) => {
      const [sessionId, operationKey] = JSON.parse(k.slice(scope.length)) as [string, string];
      const marker = Number(localStorage.getItem(k));
      return { sessionId, operationKey, since: Math.abs(marker), marker };
    });
}
function change(k: string, since: number | null) {
  if (since === null) localStorage.removeItem(k);
  else localStorage.setItem(k, String(since));
  window.dispatchEvent(new Event(eventName));
}

export function usePreparationReceipts(activityId: string) {
  const client = useQueryClient();
  const account = useSession((state) => state.me?.userId ?? '');
  const source = useSettings((state) => state.source);
  const scopeQuery = {
    queryKey: ['preparation-scope', source, account, activityId] as const,
    queryFn: async () => {
      const scope =
        source === 'mock'
          ? JSON.stringify(['mock', account, activityId])
          : await onsiteWriteScope(source, account, activityId, 'preparation');
      return `srvf.preparation.v1.${scope}:`;
    },
    staleTime: Infinity,
    ...immediateWrite,
  };
  const { data: scope } = useQuery({ ...scopeQuery, enabled: !!activityId });
  const snapshot = useSyncExternalStore(subscribe, () => {
    try {
      return scope ? JSON.stringify(read(scope)) : '[]';
    } catch {
      return 'unavailable';
    }
  });
  const pending: Pending[] = snapshot === 'unavailable' ? [] : JSON.parse(snapshot);
  const getScope = async () => {
    const prefix = await client.ensureQueryData(scopeQuery);
    if (getSettings().source !== source || (useSession.getState().me?.userId ?? '') !== account)
      throw new IdentityChangedError();
    return prefix;
  };
  return {
    pending,
    async hasPending() {
      const prefix = await getScope();
      try {
        return read(prefix).length > 0;
      } catch {
        throw new Error('无法读取本机的考勤处理结果。请检查浏览器存储设置再核对名单。');
      }
    },
    async track<T>(
      sessionId: string,
      operationKey: string,
      write: () => Promise<T>,
      guard?: (dispatch: () => Promise<T>) => Promise<T>,
      identities: string[] = [],
    ) {
      requireConnection();
      const prefix = await getScope();
      const k = key(prefix, { sessionId, operationKey });
      const known = participants.get(client) ?? new Map<string, Set<string>>();
      participants.set(client, known);
      let unresolved: Pending[];
      try {
        unresolved = read(prefix);
      } catch {
        throw new Error('无法读取核对标记，未提交。请检查浏览器存储设置。');
      }
      for (const row of unresolved) {
        if (row.sessionId !== sessionId || row.operationKey === operationKey) continue;
        const prior = known.get(key(prefix, row));
        if (!prior?.size || !identities.length || identities.some((id) => prior.has(id))) {
          throw new PreparationUnverifiedError('本场有操作尚未确认。请先核对最新名单，确认结果后再提交变更。');
        }
      }
      let reserved = -(Date.now() + leaseMs);
      let before: string | null;
      try {
        before = localStorage.getItem(k);
      } catch {
        throw new Error('无法读取核对标记，未提交。请检查浏览器存储设置。');
      }
      if (Number(before) < -Date.now()) throw new Error('这笔考勤还在保存，请等保存结束再核对。');
      try {
        change(k, reserved);
        known.set(k, new Set(identities));
      } catch {
        throw new Error('无法保存核对标记，未提交。请检查浏览器存储设置。');
      }
      const owns = () => localStorage.getItem(k) === String(reserved);
      const timer = window.setInterval(() => {
        if (owns()) {
          reserved = -(Date.now() + leaseMs);
          change(k, reserved);
        }
      }, leaseMs / 3);
      // Reserve before joining the session queue so a second tab cannot
      // seal while we wait. Only a dispatched request can lose its receipt.
      let dispatched = false;
      const dispatch = () => {
        requireConnection();
        if (!owns()) throw new Error('等待期间考勤状态已变化，未提交。请刷新名单。');
        dispatched = true;
        return write();
      };
      try {
        const result = await (guard ? guard(dispatch) : dispatch());
        if (owns()) { change(k, null); known.delete(k); }
        return result;
      } catch (error) {
        // The response can become inaccessible when another tab signs out
        // after dispatch. The original operator still needs a readback.
        if (dispatched && (isUncertainSave(error) || error instanceof IdentityChangedError)) {
          if (owns() || localStorage.getItem(k) === null) change(k, Date.now());
        } else if (owns()) {
          if (before === null) known.delete(k);
          change(k, before === null ? null : Math.abs(Number(before)));
        }
        throw error;
      } finally {
        window.clearInterval(timer);
      }
    },
    verified(sessionId: string, readAt: number) {
      if (!scope || !Number.isFinite(readAt) || readAt > Date.now()) return;
      for (const row of pending) {
        const k = key(scope, row);
        if (
          row.sessionId === sessionId &&
          row.since < readAt &&
          localStorage.getItem(k) === String(row.marker)
        ) {
          change(k, null);
          participants.get(client)?.delete(k);
        }
      }
    },
  };
}
