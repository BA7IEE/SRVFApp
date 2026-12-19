import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { withSignal } from '@/api/transport';
import { useSettings } from '@/api/settings';
import type { AppMyActivityBatchJobListItemDto } from '@/api/generated/app/types';
import { useSession } from '@/auth/session';
import {
  ONSITE_WRITE_CHANGED,
  onsiteWriteScope,
  onsiteWriteStorageKey,
  readOnsitePendingWrite,
  withOnsiteWriteLock,
  type OnsitePendingWrite,
} from './onsite-write-guard';

type ImportRecovery =
  | { previewId: string; jobId?: string; pendingPreviewKey?: never }
  | { pendingPreviewKey: string; previewId?: never; jobId?: never };

interface ImportScope {
  scope: string;
  latest: ImportRecovery | null;
  pending: OnsitePendingWrite | null;
  ready: boolean;
}

const unavailable: ImportScope = { scope: '', latest: null, pending: null, ready: false };
const readyForMock: ImportScope = { ...unavailable, ready: true };
const storageKey = (scope: string) => `srvf.onsite.import-receipt.v1.${scope}`;
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,128}$/.test(value);

export function readImportRecovery(scope: string): ImportRecovery | null {
  const raw = localStorage.getItem(storageKey(scope));
  if (raw === null) return null;
  const value = JSON.parse(raw) as { previewId?: unknown; jobId?: unknown; pendingPreviewKey?: unknown } | null;
  if (value && validId(value.pendingPreviewKey) && value.pendingPreviewKey.length <= 96 &&
      value.previewId === undefined && value.jobId === undefined) {
    return { pendingPreviewKey: value.pendingPreviewKey };
  }
  if (value && value.pendingPreviewKey === undefined && validId(value.previewId) &&
      (value.jobId === undefined || validId(value.jobId))) {
    return { previewId: value.previewId, jobId: value.jobId };
  }
  throw new Error('上次导入信息无法读取。');
}

function storeImportRecovery(scope: string, next: ImportRecovery | null) {
  if (next === null) localStorage.removeItem(storageKey(scope));
  else localStorage.setItem(storageKey(scope), JSON.stringify(next));
  const stored = readImportRecovery(scope);
  if (stored?.previewId !== next?.previewId || stored?.jobId !== next?.jobId ||
      stored?.pendingPreviewKey !== next?.pendingPreviewKey) {
    throw new Error('上次导入信息未能保存。');
  }
  window.dispatchEvent(new Event(ONSITE_WRITE_CHANGED));
}

export function reserveImportPreview(scope: string, operationKey: string) {
  return withOnsiteWriteLock(scope, () => {
    if (readOnsitePendingWrite(scope) || readImportRecovery(scope)?.pendingPreviewKey) return false;
    storeImportRecovery(scope, { pendingPreviewKey: operationKey });
    return true;
  });
}

export function finishImportPreview(scope: string, operationKey: string, previewId?: string) {
  return withOnsiteWriteLock(scope, () => {
    if (readImportRecovery(scope)?.pendingPreviewKey !== operationKey) return false;
    storeImportRecovery(scope, previewId === undefined ? null : { previewId });
    return true;
  });
}

export function discardImportPreview(scope: string, previewId: string) {
  return withOnsiteWriteLock(scope, () => {
    const latest = readImportRecovery(scope);
    if (latest?.previewId === previewId && !latest.jobId && !readOnsitePendingWrite(scope)) {
      storeImportRecovery(scope, null);
    }
  });
}

export function rememberImportJob(scope: string, previewId: string, jobId: string, operationKey: string) {
  return withOnsiteWriteLock(scope, () => {
    const pending = readOnsitePendingWrite(scope);
    if (pending?.kind !== 'import' || pending.importPreviewId !== previewId || pending.operationKey !== operationKey) {
      return false;
    }
    storeImportRecovery(scope, { previewId, jobId });
    return true;
  });
}

/** Keep only IDs and an opaque pending key, partitioned like other onsite writes. */
export function useImportScope(activityId: string, sessionId: string) {
  const source = useSettings((state) => state.source);
  const accountId = useSession((state) => state.me?.userId ?? '');
  const [state, setState] = useState(unavailable);
  useEffect(() => {
    if (source === 'mock') return;
    let active = true;
    let scope = '';
    const refresh = () => {
      if (!active || !scope) return;
      try {
        setState({ scope, latest: readImportRecovery(scope), pending: readOnsitePendingWrite(scope), ready: true });
      } catch {
        setState({ ...unavailable, scope });
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === storageKey(scope) || event.key === onsiteWriteStorageKey(scope)) refresh();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(ONSITE_WRITE_CHANGED, refresh);
    void onsiteWriteScope(source, accountId, activityId, sessionId).then((key) => {
      scope = key;
      refresh();
    }).catch(() => { if (active) setState(unavailable); });
    return () => {
      active = false;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(ONSITE_WRITE_CHANGED, refresh);
    };
  }, [source, accountId, activityId, sessionId]);
  return source === 'mock' ? readyForMock : state;
}

type ImportLookup = { kind: 'found'; job: AppMyActivityBatchJobListItemDto } | { kind: 'unknown' | 'ambiguous' };

/** The execute task commits with at least one row. Every item key identifies its frozen preview. */
export async function findImportJob(activityId: string, previewId: string): Promise<ImportLookup> {
  const pageSize = 50;
  let match: AppMyActivityBatchJobListItemDto | undefined;
  for (let page = 1; page <= 4; page++) {
    const { data } = await api.app.AppMyActivityBatchJobsControllerList({ activityId, page, pageSize });
    for (const job of data.items) {
      if (job.activity.id !== activityId || job.jobTypeCode !== 'import_execute') continue;
      const { data: items } = await api.app.AppMyActivityBatchJobsControllerListItems(job.jobId, { page: 1, pageSize: 1 });
      const first = items.items[0]?.itemKey;
      if (first?.match(/^preview:([^:]+):line:[1-9]\d*$/)?.[1] !== previewId) continue;
      if (match && match.jobId !== job.jobId) return { kind: 'ambiguous' };
      match = job;
    }
    if (page * pageSize >= data.total) return match ? { kind: 'found', job: match } : { kind: 'unknown' };
  }
  // Absence in a limited list is not proof that the request did not run.
  return { kind: 'unknown' };
}

export function useImportJob(activityId: string, scope: string, jobId: string | undefined) {
  return useQuery({
    queryKey: ['manage', 'onsite', activityId, 'import-receipt', scope, jobId],
    enabled: !!jobId,
    queryFn: async ({ signal }) => {
      const { data } = await withSignal(signal, () =>
        api.app.AppMyActivityBatchJobsControllerDetail(jobId ?? ''),
      );
      if (data.jobId !== jobId || data.activity.id !== activityId || data.jobTypeCode !== 'import_execute') {
        throw new Error('读到的任务与本次导入不一致。');
      }
      return data;
    },
    refetchInterval: (query) =>
      ['pending', 'processing'].includes(query.state.data?.statusCode ?? '') ? 1500 : false,
  });
}
