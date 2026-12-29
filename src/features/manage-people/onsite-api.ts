import { managedDetailReader } from '@/features/manage/api';
import { useManagementScope } from '@/features/manage/managed-access';
import { PreparationUnverifiedError, immediateWrite, isUncertainSave, usePreparationReceipts, requireConnection } from './preparation-receipts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { useSession } from '@/auth/session';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { hasOnsitePendingWrite, onsiteWriteScope, withOnsiteWriteLock } from './onsite-write-guard';
import { isApiError, isResultUnknown } from '@/api/errors';
import type {
  AppActivityPunchReceiptDto,
  AppMyActivityBatchJobItemDto,
  AppManagedActivityCheckInDto,
  AppManagedOnsiteSessionDto,
  AppManagedActivitySessionPositionDto,
  AppManagedAttendanceQrCredentialDto,
  AppManagedImportExecuteDto,
  AppManagedOfflinePackageDto,
  AppManagedOfflinePackageIssueReceiptDto,
  AppManagedOfflinePackageListItemDto,
  AppManagedOfflineReviewItemDto,
  AppManagedOnsiteBatchJobReceiptDto,
  AppManagedOnsiteLocationDto,
  AppManagedSessionRosterItemDto,
  AppManagedSessionRosterPageDto,
  PostEndCheckoutsDto,
  ManualAttendanceDto,
  PostEndCheckoutsReceiptDto,
} from '@/api/generated/app/types';
import { getSettings } from '@/api/settings';
import { withSignal } from '@/api/transport';
import { useOperationKey } from '@/lib/operation-key';
import { useAppMutation, useInfiniteList } from '@/lib/query';
import { toast } from '@/ui/Toast';
import type { MockDb } from '@/mock/types';

/**
 * 管理端·现场作业的查询键、读 hook 与写命令。
 * 键统一以 ['manage', 'onsite', activityId, …] 开头，写成功后核对本活动的现场数据。
 */

const QR_IMAGE_KEY = 'qr-svg';

export const onsiteKeys = {
  all: ['manage', 'onsite'] as const,
  preparationWrite: (activityId: string) => ['manage', 'attendance-preparation', activityId] as const,
  activity: (activityId: string) => ['manage', 'onsite', activityId] as const,
  sessions: (activityId: string) => ['manage', 'onsite', activityId, 'sessions'] as const,
  positions: (activityId: string, sessionId: string) =>
    ['manage', 'onsite', activityId, 'positions', sessionId] as const,
  qr: (activityId: string, sessionId: string) => ['manage', 'onsite', activityId, 'qr', sessionId] as const,
  qrSvg: (activityId: string, credentialId: string) =>
    ['manage', 'onsite', activityId, QR_IMAGE_KEY, credentialId] as const,
  rosters: (activityId: string) => ['manage', 'onsite', activityId, 'roster'] as const,
  roster: (activityId: string, sessionId: string) =>
    [...onsiteKeys.rosters(activityId), sessionId] as const,
  checkIns: (activityId: string) => ['manage', 'onsite', activityId, 'check-ins'] as const,
  job: (activityId: string, jobId: string) => ['manage', 'onsite', activityId, 'job', jobId] as const,
  offlinePackages: (activityId: string, sessionId: string) =>
    ['manage', 'onsite', activityId, 'offline-packages', sessionId] as const,
  reviewItems: (activityId: string, sessionId: string, statusCode: string) =>
    ['manage', 'onsite', activityId, 'review-items', sessionId, statusCode] as const,
  preview: (activityId: string, previewId: string) =>
    ['manage', 'onsite', activityId, 'import-preview', previewId] as const,
};

const LOOKUP_PAGE_SIZE = 100;
const LIST_PAGE_SIZE = 50;
const POLL_INTERVAL_MS = 1000;

/** 写操作失败且没收到回执：结果未知，提示核对而不是重试。 */
export const RESULT_UNKNOWN_HINT = '没有收到处理结果，操作可能已经生效。请刷新核对后再操作。';

// ───────────────────────── 读 ─────────────────────────

export function useOnsiteActivity(activityId: string | undefined) {
  const viewer = useManagementScope();
  return useQuery({
    queryKey: [...onsiteKeys.activity(activityId ?? ''), viewer.key],
    queryFn: managedDetailReader(activityId ?? '', viewer),
    enabled: !!activityId,
    gcTime: 0,
  });
}

// 另一台设备可以作废、重签和终止。前台及时核对凭证状态，图片按自身短链期限更新。
function liveQrStatus(visible: boolean) {
  return {
    refetchInterval: visible ? 12_000 : (false as const),
    refetchOnWindowFocus: visible,
    refetchOnReconnect: true,
    staleTime: 0,
  };
}

async function readOnsiteSessions(activityId: string, accountId: string, signal: AbortSignal) {
  const identityVersion = authBridge.getIdentityVersion();
  const sessions = new Map<string, AppManagedOnsiteSessionDto>();
  let total: number | undefined;
  for (let page = 1; ; page++) {
    signal.throwIfAborted();
    const { data } = await withSignal(signal, () =>
      api.app.AppManagedActivityAttendancesControllerListOnsiteSessions(activityId, {
        page,
        pageSize: LOOKUP_PAGE_SIZE,
      }),
    );
    signal.throwIfAborted();
    if (identityVersion !== authBridge.getIdentityVersion() ||
        accountId !== (useSession.getState().me?.userId ?? '')) {
      throw new DOMException('登录身份已变化', 'AbortError');
    }
    const changed = '场次有变化，请重新加载后核对。';
    total ??= data.total;
    if (total !== data.total || data.page !== page) throw new Error(changed);
    for (const session of data.items) {
      if (sessions.has(session.sessionId)) throw new Error(changed);
      sessions.set(session.sessionId, session);
    }
    if (sessions.size === total) return Array.from(sessions.values());
    if (!data.items.length || sessions.size > total || page * data.pageSize >= total) throw new Error(changed);
  }
}

export function useOnsiteSessions(activityId: string | undefined, watchingQr = false) {
  const accountId = useSession((state) => state.me?.userId ?? '');
  return useQuery({
    queryKey: [...onsiteKeys.sessions(activityId ?? ''), accountId],
    queryFn: ({ signal }) => readOnsiteSessions(activityId ?? '', accountId, signal),
    gcTime: 0,
    ...liveQrStatus(watchingQr),
    enabled: !!activityId,
  });
}

export function useOnsitePositions(activityId: string | undefined, sessionId: string | undefined) {
  return useQuery({
    queryKey: onsiteKeys.positions(activityId ?? '', sessionId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerListSessionPositions(activityId ?? '', sessionId ?? '', {
          page: 1,
          pageSize: LOOKUP_PAGE_SIZE,
        }),
      ).then((r) => r.data.items as AppManagedActivitySessionPositionDto[]),
    enabled: !!activityId && !!sessionId,
  });
}

/** 场次签到码 / 签退码的版本与状态（不含可用 token）。 */
export function useQrCredentials(activityId: string | undefined, sessionId: string | undefined, visible = true) {
  return useQuery({
    ...liveQrStatus(visible),
    queryKey: onsiteKeys.qr(activityId ?? '', sessionId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityAttendanceQrControllerList(activityId ?? '', sessionId ?? ''),
      ).then((r) => r.data),
    enabled: visible && !!activityId && !!sessionId,
  });
}

// 现场凭证可覆盖整场，但服务端签出的图内链接最长仅 15 分钟。
// 提前取同一凭证的新图，留出网络耗时。取图不签发新版本。
const QR_IMAGE_REFRESH_MS = 12 * 60_000;
export const QR_IMAGE_MAX_AGE_MS = 14 * 60_000;

/** 受保护二维码的 SVG 文本：只在内存里，不进持久缓存。 */
export function useQrSvg(activityId: string | undefined, credentialId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: onsiteKeys.qrSvg(activityId ?? '', credentialId ?? ''),
    queryFn: () =>
      api.svg(
        `/api/app/v1/my/managed-activities/${activityId ?? ''}/qr-credentials/${credentialId ?? ''}/render`,
      ),
    enabled: enabled && !!activityId && !!credentialId,
    refetchInterval: QR_IMAGE_REFRESH_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

// One roster governs both the live buttons and the switch to post-event
// work. At/beyond the device cutoff the last eligible person may be on
// another page. Never infer that everyone finished from a partial list.
async function readRoster(
  activityId: string,
  sessionId: string,
  accountId: string,
  signal: AbortSignal | undefined,
  requestedPage = 1,
  preparation = false,
) {
  const readStartedAt = Date.now();
  const scope = authBridge.getIdentityVersion();
  const pageSize = preparation ? LOOKUP_PAGE_SIZE : LIST_PAGE_SIZE;
  let first: AppManagedSessionRosterPageDto | undefined;
  const people = new Map<string, AppManagedSessionRosterItemDto>();
  for (let page = requestedPage; ; page++) {
    signal?.throwIfAborted();
    const { data } = await withSignal(signal, () =>
      api.app.AppManagedActivityAttendancesControllerListSessionRoster(activityId, sessionId, { page, pageSize }),
    );
    signal?.throwIfAborted();
    if (scope !== authBridge.getIdentityVersion() || accountId !== useSession.getState().me?.userId) {
      throw new DOMException('登录身份已变化', 'AbortError');
    }
    if (!first && !preparation && (requestedPage !== 1 ||
        (!data.canPostEndCheckout && !(readStartedAt > Date.parse(data.checkOutDeadline ?? ''))))) {
      return { ...data, readStartedAt };
    }
    first ??= data;
    const changed = '名单或签退时间变了，请重新加载后核对。';
    if (data.total !== first.total || data.page !== page || data.pageSize !== first.pageSize ||
        data.canPostEndCheckout !== first.canPostEndCheckout || data.paperCheckInDeadline !== first.paperCheckInDeadline ||
        data.attendanceStartAt !== first.attendanceStartAt || data.checkOutDeadline !== first.checkOutDeadline) throw new Error(changed);
    for (const row of data.items) {
      if (people.has(row.participationIdentityId)) throw new Error(changed);
      people.set(row.participationIdentityId, row);
    }
    if (people.size === first.total) {
      // A complete snapshot is one logical page for the list's next-page check.
      return { ...first, pageSize: Math.max(first.pageSize, first.total), readStartedAt, items: Array.from(people.values()) };
    }
    if (!data.items.length || people.size > first.total || page * data.pageSize >= first.total) throw new Error(changed);
  }
}

/** 考勤责任人查看本场次可操作名单；返回按服务端权限裁剪。 */
export function useSessionRoster(activityId: string, sessionId: string, enabled: boolean) {
  const accountId = useSession((state) => state.me?.userId ?? '');
  const client = useQueryClient();
  const queryKey = [...onsiteKeys.roster(activityId, sessionId), accountId];
  return useInfiniteList<AppManagedSessionRosterItemDto>(
    queryKey,
    async (page, signal) => {
      try {
        return await readRoster(activityId, sessionId, accountId, signal, page);
      } catch (error) {
        if (!signal?.aborted && accountId === useSession.getState().me?.userId && isRosterAccessDenied(error)) {
          const cache = client.getQueryCache();
          // 保留当前请求的错误通知，但不让重试继续沿用之前成功的分页。
          cache.find({ queryKey, exact: true })?.setState({ data: undefined, dataUpdatedAt: 0 });
          client.removeQueries({
            queryKey: onsiteKeys.rosters(activityId),
            predicate: ({ queryKey: key }) => key[4] !== sessionId && key[5] === accountId,
          });
        }
        throw error;
      }
    },
    enabled && !!accountId,
  );
}

// Only expand the selected session. A partial roster must never be shown as
// “everyone has checked out”. Reject changed/duplicated pages and reload.
export function usePreparationRoster(activityId: string, sessionId: string) {
  const accountId = useSession((state) => state.me?.userId ?? '');
  return useQuery({
    queryKey: [...onsiteKeys.activity(activityId), 'preparation', sessionId, accountId],
    gcTime: 0,
    staleTime: 0,
    enabled: !!sessionId && !!accountId,
    queryFn: ({ signal }) => readRoster(activityId, sessionId, accountId, signal, 1, true),
  });
}

// 逐场读全名单，只保留核对所需的分场人数。
export function useSealAttendanceSummary(activityId: string, canReadRoster: boolean) {
  const accountId = useSession((state) => state.me?.userId ?? '');
  return useQuery({
    queryKey: [...onsiteKeys.activity(activityId), 'seal-summary', accountId],
    enabled: canReadRoster && !!accountId,
    gcTime: 0,
    refetchOnMount: 'always',
    retry: false,
    queryFn: async ({ signal }) => {
      const sessions = await readOnsiteSessions(activityId, accountId, signal);
      const missing: { sessionId: string; name: string; count: number }[] = [];
      let total = 0;
      let open = 0;
      for (const { sessionId, name } of sessions) {
        const { items } = await readRoster(activityId, sessionId, accountId, signal, 1, true);
        total += items.length;
        open += items.filter(row => row.state === 'present').length;
        const count = items.filter((row) => row.state === 'not_checked_in' && !row.manualAttendance).length;
        if (count) missing.push({ sessionId, name, count });
      }
      return { missing, open, total, sessions: sessions.length };
    },
  });
}

function useAfterAttendanceSave(activityId: string, sessionId: string) {
  const receipts = usePreparationReceipts(activityId);
  const source = getSettings().source;
  const account = useSession((state) => state.me?.userId ?? '');
  const version = authBridge.getIdentityVersion();
  // Both entry points share the field staff's per-session guard. Keep the
  // lock through dispatch, so a correction cannot reserve between check/save.
  const guarded = async (write: () => Promise<PostEndCheckoutsReceiptDto>) => {
    requireConnection();
    const current = () => getSettings().source === source && authBridge.getIdentityVersion() === version &&
      useSession.getState().me?.userId === account;
    if (!current()) throw new IdentityChangedError();
    if (source === 'mock') return write();
    const scope = await onsiteWriteScope(source, account, activityId, sessionId);
    return withOnsiteWriteLock(scope, () => {
      if (!current()) throw new IdentityChangedError();
      requireConnection();
      if (hasOnsitePendingWrite(scope)) {
        throw new Error('本场有一笔操作还没核实。请先到「现场签到」核对操作结果，再整理考勤。');
      }
      return write();
    });
  };
  const client = useQueryClient();
  const refreshOnsite = useOnsiteRefresh(activityId);
  const reload = () => {
    refreshOnsite();
    void client.invalidateQueries({ queryKey: ['settlement', activityId] });
    void client.invalidateQueries({ queryKey: ['manage', 'activity', activityId] });
  };
  return {
    ...immediateWrite,
    mutationKey: onsiteKeys.preparationWrite(activityId),
    guarded,
    receipts,
    reload,
    onError: (error: unknown) => {
      if (error instanceof PreparationUnverifiedError) return;
      if (!isUncertainSave(error)) return reload();
      // Lost receipt: keep the form and its operation key mounted. Refresh only
      // the affected rosters before letting the operator act on this selection.
      void client.invalidateQueries({ queryKey: onsiteKeys.roster(activityId, sessionId) });
      void client.invalidateQueries({ queryKey: [...onsiteKeys.activity(activityId), 'preparation', sessionId] });
    },
  };
}

export function usePostEndCheckouts(activityId: string,sessionId:string) {
  const { reload, guarded, receipts, ...options } = useAfterAttendanceSave(activityId, sessionId);
  const checkout = useAppMutation<PostEndCheckoutsReceiptDto, PostEndCheckoutsDto>({
    ...options, showErrorToast:false,
    mutationFn: (body) => receipts.track(
      sessionId,
      body.operationKey,
      () => api.app.AppManagedActivityAttendancesControllerPostEndCheckouts(activityId, sessionId, body).then(r => r.data),
      guarded,
      body.items?.map((item) => item.participationIdentityId),
    ),
    onSuccess: (receipt) => {
      toast.success(`已补签退 ${receipt.items.length} 人`);
      reload();
    },
  });
  return { ...checkout, receipts, refreshAfterCheck: reload };
}

export function useRecordManualAttendance(activityId:string,sessionId:string){
  const { reload, guarded, receipts, ...options } = useAfterAttendanceSave(activityId, sessionId);
  const manual = useAppMutation<PostEndCheckoutsReceiptDto,ManualAttendanceDto>({
    ...options,showErrorToast:false,
    mutationFn: (body) => receipts.track(
      sessionId,
      body.operationKey,
      () => api.app.AppManagedActivityAttendancesControllerRecordManualAttendance(activityId, sessionId, body).then(r => r.data),
      guarded,
      body.items?.map((item) => item.participationIdentityId),
    ),
    onSuccess: (receipt) => {
      toast.success(`已记录 ${receipt.items.length} 人。锁定考勤后请认定时长和贡献分。`);
      reload();
    },
  });
  return { ...manual, receipts };
}

export function isRosterAccessDenied(error: unknown): boolean {
  return isApiError(error) && (error.isUnauthorized || error.isForbidden || error.isNotFound ||
    error.code === 30100 || error.code === 40300);
}

/** 打卡证据（含未签退的开放服务段），活动级分页。 */
export function useCheckIns(activityId: string | undefined) {
  return useInfiniteList(
    onsiteKeys.checkIns(activityId ?? ''),
    (page: number) =>
      api.app
        .AppManagedActivityAttendancesControllerListCheckIns(activityId ?? '', {
          page,
          pageSize: LIST_PAGE_SIZE,
        })
        .then(
          (r) =>
            r.data as {
              items: AppManagedActivityCheckInDto[];
              total: number;
              page: number;
              pageSize: number;
            },
        ),
    !!activityId,
  );
}

/** 批量代签任务进度：未收束时每秒轮询。 */
export function useBulkJob(activityId: string | undefined, jobId: string | null) {
  return useQuery({
    queryKey: onsiteKeys.job(activityId ?? '', jobId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityOnsiteOperationsControllerGetBulkPunchJob(activityId ?? '', jobId ?? ''),
      ).then((r) => r.data),
    enabled: !!activityId && !!jobId,
    refetchInterval: (query) => {
      const status = query.state.data?.statusCode;
      return status === 'pending' || status === 'processing' ? POLL_INTERVAL_MS : false;
    },
  });
}

/** 批任务里失败的条目（导入执行、批量代签共用）。 */
export function useJobFailures(jobId: string | null) {
  const accountId = useSession((state) => state.me?.userId ?? '');
  return useQuery({
    queryKey: ['manage', 'onsite', 'job-failures', jobId ?? '', accountId] as const,
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppMyActivityBatchJobsControllerListItems(jobId ?? '', {
          page: 1,
          pageSize: LIST_PAGE_SIZE,
          status: 'failed',
        }),
      ).then((r): AppMyActivityBatchJobItemDto[] => r.data.items),
    enabled: !!jobId,
    retry: false,
  });
}

/** 本人签发包的可恢复状态。令牌仍只在签发回执的当前表单里。 */
export function useOwnOfflinePackages(activityId: string, sessionId: string, enabled: boolean) {
  const accountId = useSession((state) => state.me?.userId ?? '');
  return useInfiniteList<AppManagedOfflinePackageListItemDto>(
    [...onsiteKeys.offlinePackages(activityId, sessionId), accountId],
    async (page) => (await api.app.AppManagedActivityOnsiteOperationsControllerListOwnOfflinePackages(
      activityId, sessionId, { page, pageSize: LIST_PAGE_SIZE },
    )).data,
    enabled && !!accountId,
  );
}

export function useOfflineReviewItems(
  activityId: string | undefined,
  sessionId: string | undefined,
  statusCode: 'pending' | 'approved' | 'rejected',
) {
  return useInfiniteList(
    onsiteKeys.reviewItems(activityId ?? '', sessionId ?? '', statusCode),
    (page: number) =>
      api.app
        .AppManagedActivityOnsiteOperationsControllerListOfflineReviewItems(activityId ?? '', {
          page,
          pageSize: LIST_PAGE_SIZE,
          sessionId: sessionId || undefined,
          statusCode,
        })
        .then(
          (r) =>
            r.data as {
              items: AppManagedOfflineReviewItemDto[];
              total: number;
              page: number;
              pageSize: number;
            },
        ),
    !!activityId,
  );
}

export function useImportPreview(activityId: string | undefined, previewId: string | null) {
  return useQuery({
    queryKey: onsiteKeys.preview(activityId ?? '', previewId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityOnsiteOperationsControllerGetImportPreview(
          activityId ?? '',
          previewId ?? '',
          {
            page: 1,
            pageSize: LOOKUP_PAGE_SIZE,
          },
        ),
      ).then((r) => r.data),
    enabled: !!activityId && !!previewId,
  });
}

// ───────────────────────── 写 ─────────────────────────

/**
 * 幂等键：一次意图一个键。
 * 同一份表单内容重试沿用同一个键；内容改了、重新发起就换新键；成功后 reset，下次是新的意图。
 */
export function useIntentKey(pending?: readonly { operationKey: string }[]) {
  // 改过输入再恢复时，未确认的原请求仍须用原键，不能随编辑丢失。
  const unresolved = useRef(new Map<string, string>());
  const { rotate } = useOperationKey();
  const last = useRef<{ intent: string; key: string } | null>(null);
  const next = useCallback(
    (intent: unknown) => {
      const fingerprint = JSON.stringify(intent ?? null);
      if (pending) {
        const active = new Set(pending.map((row) => row.operationKey));
        for (const [intent, key] of unresolved.current) {
          if (!active.has(key)) unresolved.current.delete(intent);
        }
        if (last.current && active.has(last.current.key)) unresolved.current.set(last.current.intent, last.current.key);
        const original = unresolved.current.get(fingerprint);
        if (original) return original;
      }
      if (last.current?.intent === fingerprint) return last.current.key;
      const value = rotate();
      last.current = { intent: fingerprint, key: value };
      return value;
    },
    [rotate, pending],
  );
  const reset = useCallback(() => {
    last.current = null;
  }, []);
  return { next, reset };
}

/** 演示数据源下，写操作成功后要重读演示库（名单、事件标识、离线包、预览）。 */
type DemoListener = () => void;
const demoListeners = new Set<DemoListener>();

/** 写成功后刷新本活动的现场缓存，并通知演示数据重读。 */
export function useOnsiteRefresh(activityId: string, changesQr = false) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    // 重签、作废后先读凭证列表。只有列表确认的新凭证才需要取图。
    void queryClient.invalidateQueries({
      queryKey: onsiteKeys.activity(activityId),
      predicate: ({ queryKey }) => !changesQr || queryKey[3] !== QR_IMAGE_KEY,
    });
    for (const listener of demoListeners) listener();
  }, [activityId, changesQr, queryClient]);
}

// This specific rejection happens before dispatch. Only this type may
// release a live punch reservation without a server receipt.
export class LivePunchNotSent extends Error {}

interface CommandOptions<TData> {
  livePunch?: boolean;
  changesQr?: boolean;
  successMessage?: string;
  onSuccess?: (data: TData) => void;
  onError?: (error: unknown) => void;
}

function useOnsiteCommand<TData, TVars>(
  activityId: string,
  run: (vars: TVars) => Promise<TData>,
  options: CommandOptions<TData> = {},
) {
  const refresh = useOnsiteRefresh(activityId, options.changesQr);
  return useAppMutation({
    ...(options.livePunch ? immediateWrite : {}),
    mutationFn: (vars: TVars) => {
      if (options.livePunch) {
        try { requireConnection(); }
        catch { throw new LivePunchNotSent('网络已断开，尚未提交。请联网后重新核对名单。'); }
      }
      return run(vars);
    },
    successMessage: options.successMessage,
    onSuccess: (data) => {
      refresh();
      options.onSuccess?.(data);
    },
    onError: (error) => {
      if (isResultUnknown(error)) toast.info('没有收到处理结果', RESULT_UNKNOWN_HINT);
      options.onError?.(error);
    },
  });
}

export function useIssueQr(activityId: string, sessionId: string) {
  return useOnsiteCommand(
    activityId,
    ({ action, operationKey }: { action: 'check-in' | 'check-out'; operationKey: string }) =>
      api.app
        .AppManagedActivityAttendanceQrControllerIssue(activityId, sessionId, action, { operationKey })
        .then((r) => r.data as AppManagedAttendanceQrCredentialDto),
    {
      changesQr: true,
      onSuccess: ({ actionCode, credentialVersion }) => {
        const label = actionCode === 'check_in' ? '签到码' : '签退码';
        toast.success(label + (credentialVersion > 1 ? '已重新签发' : '已签发'));
      },
    },
  );
}

export function useRevokeQr(activityId: string) {
  return useOnsiteCommand(
    activityId,
    ({
      credentialId,
      reason,
      operationKey,
    }: {
      credentialId: string;
      reason: string;
      operationKey: string;
    }) =>
      api.app
        .AppManagedActivityAttendanceQrControllerRevoke(activityId, credentialId, { operationKey, reason })
        .then((r) => r.data as AppManagedAttendanceQrCredentialDto),
    { changesQr: true, successMessage: '二维码已作废' },
  );
}

export interface StaffScanInput {
  actionCode: 'check_in' | 'check_out';
  eventKey: string;
  memberCredential: string;
  location?: AppManagedOnsiteLocationDto;
}

export function useStaffScan(activityId: string, sessionId: string) {
  return useOnsiteCommand(
    activityId,
    (input: StaffScanInput) =>
      api.app
        .AppManagedActivityOnsiteOperationsControllerStaffScan(activityId, sessionId, input)
        .then((r) => r.data),
    { successMessage: '已记录现场打卡' },
  );
}

export interface ProxyPunchInput {
  actionCode: 'check_in' | 'check_out';
  eventKey: string;
  participationIdentityId: string;
  reason: string;
  location?: AppManagedOnsiteLocationDto;
}

export function useProxyPunch(activityId: string, sessionId: string) {
  return useOnsiteCommand(
    activityId,
    (input: ProxyPunchInput) =>
      api.app
        .AppManagedActivityOnsiteOperationsControllerProxyPunch(activityId, sessionId, input)
        .then((r) => r.data),
    { livePunch: true, successMessage: '代签已记录' },
  );
}

export interface EarlyDepartureInput {
  participationIdentityId: string;
  reason: string;
  eventKey: string;
}

export function useEarlyDepartureClose(activityId: string, sessionId: string) {
  return useOnsiteCommand(
    activityId,
    (input: EarlyDepartureInput) =>
      api.app
        .AppManagedActivityOnsitePunchesControllerEarlyClose(activityId, sessionId, input)
        .then((r) => r.data),
    { livePunch: true, successMessage: '已按提前离场闭合' },
  );
}

export interface BulkPunchInput {
  operationKey: string;
  actionCode: 'check_in' | 'check_out';
  reason: string;
  participationIdentityIds?: string[];
  selection?: { mode: 'session-all'; statusCodes?: string[]; positionId?: string };
  location?: AppManagedOnsiteLocationDto;
}

export function useBulkPunchJob(activityId: string, sessionId: string) {
  return useOnsiteCommand(
    activityId,
    (input: BulkPunchInput) =>
      api.app
        .AppManagedActivityOnsiteOperationsControllerCreateBulkPunchJob(activityId, sessionId, input)
        .then((r) => r.data),
    { livePunch: true, successMessage: '批量任务已创建' },
  );
}

export function useIssueOfflinePackage(activityId: string, sessionId: string) {
  return useOnsiteCommand(
    activityId,
    ({ deviceId, operationKey }: { deviceId: string; operationKey: string }) =>
      api.app
        .AppManagedActivityOnsiteOperationsControllerIssueOfflinePackage(activityId, sessionId, {
          operationKey,
          deviceId,
        })
        .then((r) => r.data as AppManagedOfflinePackageIssueReceiptDto),
    { successMessage: '离线包已签发' },
  );
}

export function useRevokeOfflinePackage(activityId: string) {
  return useOnsiteCommand(
    activityId,
    ({ packageId, reason, operationKey }: { packageId: string; reason: string; operationKey: string }) =>
      api.app
        .AppManagedActivityOnsiteOperationsControllerRevokeOfflinePackage(activityId, packageId, {
          operationKey,
          reason,
        })
        .then((r) => r.data as AppManagedOfflinePackageDto),
    { successMessage: '离线包已作废' },
  );
}

export interface OfflineUploadInput {
  packageId: string;
  packageToken: string;
  sequence: number;
  priorHash: string;
  eventKey: string;
  actionCode: 'check_in' | 'check_out';
  deviceTime: string;
  memberCredential: string;
  signature: string;
  location?: AppManagedOnsiteLocationDto;
}

export function useUploadOfflineEvent(activityId: string, onError?: (error: unknown) => void) {
  return useOnsiteCommand(
    activityId,
    ({ packageId, ...body }: OfflineUploadInput) =>
      api.app
        .AppManagedActivityOnsiteOperationsControllerUploadOfflineEvent(activityId, packageId, body)
        .then((r) => r.data),
    { successMessage: '离线事件已上传', onError },
  );
}

export function useResolveOfflineReview(activityId: string) {
  return useOnsiteCommand(
    activityId,
    ({
      reviewItemId,
      action,
      reason,
      operationKey,
    }: {
      reviewItemId: string;
      action: 'approve' | 'reject';
      reason: string;
      operationKey: string;
    }) =>
      action === 'approve'
        ? api.app
            .AppManagedActivityOnsiteOperationsControllerApproveOfflineReviewItem(activityId, reviewItemId, {
              operationKey,
              reason,
            })
            .then((r) => r.data as AppManagedOfflineReviewItemDto)
        : api.app
            .AppManagedActivityOnsiteOperationsControllerRejectOfflineReviewItem(activityId, reviewItemId, {
              operationKey,
              reason,
            })
            .then((r) => r.data as AppManagedOfflineReviewItemDto),
    { successMessage: '复核已处理' },
  );
}

export function useVoidPunchEvent(activityId: string) {
  return useOnsiteCommand(
    activityId,
    ({ eventId, reason, operationKey }: { eventId: string; reason: string; operationKey: string }) =>
      api.app
        .AppManagedActivityOnsitePunchesControllerVoidEvent(activityId, eventId, { operationKey, reason })
        .then((r) => r.data as AppActivityPunchReceiptDto),
    { successMessage: '事件已作废' },
  );
}

export function useReplacePunchEvent(activityId: string) {
  return useOnsiteCommand(
    activityId,
    ({ eventId, reason, operationKey }: { eventId: string; reason: string; operationKey: string }) =>
      api.app
        .AppManagedActivityOnsitePunchesControllerReplaceEvent(activityId, eventId, { operationKey, reason })
        .then((r) => r.data as AppActivityPunchReceiptDto),
    { successMessage: '事件已替换' },
  );
}

export function useCreateImportPreview(activityId: string, sessionId: string) {
  return useOnsiteCommand(
    activityId,
    async ({ reason, file, operationKey }: { reason: string; file: File; operationKey: string }) => {
      const form = new FormData();
      form.set('operationKey', operationKey);
      form.set('reason', reason);
      // 浏览器给 .csv 的类型不一定是 text/csv，按文件名归一，后端仍会解析内容。
      const upload =
        file.name.toLowerCase().endsWith('.csv') && file.type !== 'text/csv'
          ? new File([file], file.name, { type: 'text/csv' })
          : file;
      form.set('file', upload);
      const response = await api.form<AppManagedOnsiteBatchJobReceiptDto>(
        `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${sessionId}/import-previews`,
        form,
      );
      return response.data;
    },
  );
}

export function useExecuteImportPreview(activityId: string) {
  return useOnsiteCommand(
    activityId,
    ({
      previewId,
      fileDigest,
      parserVersion,
      previewHash,
      operationKey,
    }: {
      previewId: string;
      fileDigest: string;
      parserVersion: AppManagedImportExecuteDto['parserVersion'];
      previewHash: string;
      operationKey: string;
    }) =>
      api.app
        .AppManagedActivityOnsiteOperationsControllerExecuteImportPreview(activityId, previewId, {
          operationKey,
          fileDigest,
          parserVersion,
          previewHash,
        })
        .then((r) => r.data),
    { successMessage: '导入已提交' },
  );
}

// ───────────────────────── 演示数据（仅内置 Mock） ─────────────────────────
//
// 打卡记录只回服务段，真实更正另走场次事件投影，不从服务段推导事件 ID。
// 演示模式由内置数据提供名单、离线包和导入预览；真实模式使用已授权的场次读面。

export interface DemoParticipant {
  participationIdentityId: string;
  memberId: string;
  name: string;
  organization: string;
  positionName: string | null;
  state: 'not_checked_in' | 'present' | 'checked_out';
}

export interface DemoSegmentEvents {
  frozen: boolean;
  sessionId: string;
  checkInEventId: string;
  checkOutEventId: string | null;
  checkInSource: string;
  checkOutSource: string | null;
  checkInCorrected: boolean;
  checkOutCorrected: boolean;
}

export interface DemoPackage {
  id: string;
  sessionId: string;
  deviceId: string;
  packageVersion: number;
  statusCode: string;
  validUntil: string;
  uploadUntil: string;
  nextExpectedSequence: number;
  packageToken: string;
}

export interface DemoPreview {
  jobId: string;
  sessionId: string;
  statusCode: string;
  total: number;
  succeeded: number;
  failed: number;
  executed: boolean;
}

export interface DemoSnapshot {
  participants: DemoParticipant[];
  segments: Record<string, DemoSegmentEvents>;
  packages: DemoPackage[];
  previews: DemoPreview[];
  memberNames: Record<string, string>;
}

const EMPTY_SNAPSHOT: DemoSnapshot = {
  participants: [],
  segments: {},
  packages: [],
  previews: [],
  memberNames: {},
};

async function loadDemoSnapshot(activityId: string, sessionId: string): Promise<DemoSnapshot> {
  const [{ getDb }, { buildSegments }, { attendanceFrozen }] = await Promise.all([
    import('@/mock/engine'),
    import('@/mock/domain/segments'),
    import('@/mock/domain/attendance-preparation'),
  ]);
  const db: MockDb = getDb();
  const memberNames: Record<string, string> = {};
  for (const member of db.members) memberNames[member.id] = member.realName;
  const organizationName = (id: string | null) =>
    db.organizations.find((item) => item.id === id)?.name ?? '—';

  const frozen = attendanceFrozen(db, activityId);
  const allSegments = buildSegments(db, activityId);
  const segments: Record<string, DemoSegmentEvents> = {};
  for (const segment of allSegments) {
    if (segment.status !== 'closed_valid' && segment.status !== 'closed_zero') continue;
    const checkIn = db.punchEvents.find((event) => event.id === segment.checkInEventId);
    const replacement = segment.checkOutEventId
      ? db.punchEvents.find(
          (event) => event.eventTypeCode === 'replace' && event.targetEventId === segment.checkOutEventId,
        )
      : undefined;
    const close = replacement ?? db.punchEvents.find((event) => event.id === segment.checkOutEventId);
    const corrected = (eventId: string | null) =>
      !!eventId && db.punchEvents.some((event) => event.targetEventId === eventId);
    segments[segment.id] = {
      frozen,
      sessionId: segment.sessionId,
      checkInEventId: segment.checkInEventId,
      checkOutEventId: segment.checkOutEventId,
      checkInSource: checkIn?.sourceCode ?? 'self',
      checkOutSource: close?.sourceCode ?? null,
      checkInCorrected: corrected(segment.checkInEventId),
      checkOutCorrected: corrected(segment.checkOutEventId),
    };
  }

  const participants: DemoParticipant[] = db.participations
    .filter(
      (item) =>
        item.activityId === activityId && item.sessionId === sessionId && item.statusCode === 'active',
    )
    .map((item) => {
      const member = db.members.find((candidate) => candidate.id === item.memberId);
      const mine = allSegments.filter(
        (segment) => segment.participationIdentityId === item.id && segment.sessionId === sessionId,
      );
      const open = mine.find((segment) => segment.status === 'open');
      const position = db.positions.find((candidate) => candidate.id === item.positionId);
      return {
        participationIdentityId: item.id,
        memberId: item.memberId,
        name: member?.realName ?? '未知成员',
        organization: organizationName(member?.primaryOrganizationId ?? null),
        positionName: position?.name ?? null,
        state: open ? 'present' : mine.length > 0 ? 'checked_out' : 'not_checked_in',
      };
    });

  const state = db.onsite[activityId];
  const packages: DemoPackage[] = (state?.offlinePackages ?? []).map((item) => ({
    id: item.id,
    sessionId: item.sessionId,
    deviceId: item.deviceId,
    packageVersion: item.packageVersion,
    statusCode: item.statusCode,
    validUntil: item.validUntil,
    uploadUntil: item.uploadUntil,
    nextExpectedSequence: item.nextExpectedSequence,
    packageToken: item.packageToken,
  }));
  const previews: DemoPreview[] = (state?.importPreviews ?? []).map((item) => ({
    jobId: item.jobId,
    sessionId: item.sessionId,
    statusCode: item.statusCode,
    total: item.total,
    succeeded: item.succeeded,
    failed: item.failed,
    executed: item.executed,
  }));
  return { participants, segments, packages, previews, memberNames };
}

/** 演示库快照：只在 Mock 数据源下加载；写操作成功后自动重读。 */
export function useDemoSnapshot(
  activityId: string | undefined,
  sessionId: string | undefined,
): {
  snapshot: DemoSnapshot;
  available: boolean;
  loading: boolean;
} {
  const available = getSettings().source === 'mock';
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; snapshot: DemoSnapshot } | null>(null);
  const key = `${activityId ?? ''}:${sessionId ?? ''}:${version}`;

  useEffect(() => {
    const listener = () => setVersion((current) => current + 1);
    demoListeners.add(listener);
    return () => {
      demoListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    if (!available || !activityId || !sessionId) return;
    let alive = true;
    loadDemoSnapshot(activityId, sessionId).then(
      (next) => {
        if (alive) setLoaded({ key, snapshot: next });
      },
      () => {
        if (alive) setLoaded({ key, snapshot: EMPTY_SNAPSHOT });
      },
    );
    return () => {
      alive = false;
    };
  }, [available, activityId, sessionId, key]);

  const ready = loaded?.key === key;
  return {
    snapshot: available && ready ? loaded.snapshot : EMPTY_SNAPSHOT,
    available,
    loading: available && !!activityId && !!sessionId && !ready,
  };
}

async function demoMemberCredential(memberId: string): Promise<string> {
  const [{ getDb }, { hash, mockToken }] = await Promise.all([import('@/mock/engine'), import('@/mock/kit')]);
  const now = new Date();
  const userId = getDb().users.find((user) => user.memberId === memberId)?.id ?? '';
  return mockToken({
    v: 1,
    purpose: 'attendance-member-credential',
    userId,
    memberId,
    credentialVersion: 0,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    nonce: hash(memberId, now.getTime(), Math.random()).slice(0, 16),
  });
}

/** 模拟队员出示成员凭证（工作人员扫码的演示入口）。 */
export function useDemoMemberCredential() {
  const [pending, setPending] = useState(false);
  const issue = useCallback(async (memberId: string) => {
    setPending(true);
    try {
      return await demoMemberCredential(memberId);
    } finally {
      setPending(false);
    }
  }, []);
  return { issue, pending };
}

export interface DemoOfflineDraft {
  sequence: number;
  priorHash: string;
  eventKey: string;
  deviceTime: string;
  memberCredential: string;
  signature: string;
  location: AppManagedOnsiteLocationDto;
}

/** 按演示库的链规则给一条离线事件填好序号、前序哈希与签名。 */
export async function buildDemoOfflineDraft(
  pkg: Pick<DemoPackage, 'id' | 'nextExpectedSequence' | 'packageToken'>,
  memberId: string,
  actionCode: 'check_in' | 'check_out',
): Promise<DemoOfflineDraft> {
  const [{ hash }, { DEMO_VENUE }] = await Promise.all([import('@/mock/kit'), import('@/mock/domain/punch')]);
  const sequence = pkg.nextExpectedSequence;
  const priorHash = hash('offline-chain', pkg.id, sequence - 1);
  const eventKey = `demo-${pkg.id}-${sequence}-${Date.now().toString(36)}`;
  const deviceTime = new Date().toISOString();
  const memberCredential = await demoMemberCredential(memberId);
  const location = {
    longitude: DEMO_VENUE.longitude + 0.0002,
    latitude: DEMO_VENUE.latitude + 0.0002,
    accuracy: 12,
  };
  const eventPayloadHash = hash(
    'offline-event',
    pkg.id,
    sequence,
    priorHash,
    eventKey,
    actionCode,
    deviceTime,
    memberCredential,
    location.longitude,
    location.latitude,
    location.accuracy,
  );
  return {
    sequence,
    priorHash,
    eventKey,
    deviceTime,
    memberCredential,
    signature: hash('offline-signature', pkg.packageToken, eventPayloadHash),
    location,
  };
}

/** 演示定位：内置 Mock 的签到点固定在别处，测试机不在现场时用签到点附近的坐标。 */
export function useDemoLocation(): AppManagedOnsiteLocationDto | null {
  const available = getSettings().source === 'mock';
  const [location, setLocation] = useState<AppManagedOnsiteLocationDto | null>(null);

  useEffect(() => {
    if (!available) return;
    let alive = true;
    void import('@/mock/domain/punch').then(({ DEMO_VENUE }) => {
      if (alive) {
        setLocation({
          longitude: DEMO_VENUE.longitude + 0.0002,
          latitude: DEMO_VENUE.latitude + 0.0002,
          accuracy: 12,
        });
      }
    });
    return () => {
      alive = false;
    };
  }, [available]);

  return location;
}

/** 给本场次还没签到的人生成一份示例 CSV。 */
export function buildDemoImportCsv(participants: DemoParticipant[]): string {
  const rows = participants
    .filter((item) => item.state === 'not_checked_in')
    .map(
      (item) => `${item.participationIdentityId},check_in,${new Date().toISOString()},114.0581,22.5433,14`,
    );
  return ['participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy', ...rows].join('\n');
}
