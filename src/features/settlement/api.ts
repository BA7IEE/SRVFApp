import { useManagedActivity } from '@/features/manage/api';
import { immediateWrite, isUncertainSave, usePreparationReceipts, requireConnection } from '@/features/manage-people/preparation-receipts';
import { useCallback, useEffect, useRef } from 'react';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { onsiteKeys } from '@/features/manage-people/onsite-api';
import { useIsMutating, useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { api } from '@/api/client';
import { qk } from '@/api/query';
import { errorMessage, isApiError } from '@/api/errors';
import { batchJobKeys } from '@/features/outcomes/api';
import type {
  AppActivityCompleteResultDto,
  AppActivityTimeCorrectionCommitResultDto,
  AppActivityTimeCorrectionDetailDto,
  AppActivityTimeCorrectionJobDto,
  AppActivityTimeCorrectionJobLinkDto,
  AppActivityTimeCorrectionListItemDto,
  AppActivityTimeCorrectionSourceDto,
  AppActivityTimeCorrectionPrepareResultDto,
  AppActivityTimeCorrectionResubmitResultDto,
  AppActivityTimeCorrectionReviewResultDto,
  AppActivityTimeCorrectionSubmitResultDto,
  AppCommitActivityTimeCorrectionDto,
  AppEvidenceSealResultDto,
  AppUnlockAttendanceResultDto,
  AppRecognizeTimeSettlementDto,
  AppSettlementCloseResponseDto,
  AppSettlementGenerateResponseDto,
  AppSettlementBatchUpdateDto,
  AppSettlementBatchResponseDto,
  AppSettlementItemDto,
  AppSettlementSubmitResponseDto,
  AppSettlementUpdateDraftItemDto,
  AppSettlementUpdatedDraftItemResponseDto,
  AppSettlementVersionDetailResponseDto,
  AppSettlementWorkbenchResponseDto,
  AppSubmitActivityTimeCorrectionDto,
  AppTimeCorrectionEntryDto,
  AppTimeCorrectionReportDto,
  AppTimeLedgerEntryDto,
  AppTimeLedgerReportDto,
  AppTimeSettlementAllocationResultDto,
  AppTimeSettlementBucketDto,
  AppTimeSettlementBucketSourceDto,
  AppTimeSettlementResultDto,
  AppTimeSettlementSourceDto,
  AppTimeSettlementWorkbenchDto,
  AppTimeShadowItemDto,
  AppTimeShadowReportDto,
} from '@/api/generated/app/types';
import type { PageResult } from '@/api/generated/shared/types';
import { withSignal } from '@/api/transport';
import { useOperationKey } from '@/lib/operation-key';
import { useAppMutation, useInfiniteList } from '@/lib/query';
import { toast } from '@/ui/Toast';
import { matchesSavedRows, type DecisionScope } from './attendance-decision';

/**
 * 结算域（活动收尾 / 分类时长明细 / 时长更正）的查询键、读 hook 与写命令。
 * 键统一以 ['settlement', activityId, ...] 开头；活动详情复用管理端总览域的键，缓存互通。
 * 写命令成功后刷新本域；影响时长与贡献明细和活动闭环的命令再刷新对应域。
 */

export const settlementKeys = {
  all: ['settlement'] as const,
  workbench: (activityId: string) => ['settlement', activityId, 'workbench', authBridge.getIdentityVersion()] as const,
  items: (activityId: string, filters: SettlementItemFilters, selectedVersionId?: string) =>
    ['settlement', activityId, 'items', filters, selectedVersionId, authBridge.getIdentityVersion()] as const,
  version: (activityId: string, versionId: string) =>
    ['settlement', activityId, 'version', versionId] as const,
  timeWorkbench: (activityId: string) => ['settlement', activityId, 'time', 'workbench'] as const,
  timeSources: (activityId: string) => ['settlement', activityId, 'time', 'sources'] as const,
  timeAllocation: (activityId: string, allocationRevisionId: string) =>
    ['settlement', activityId, 'time', 'allocation', allocationRevisionId] as const,
  timeBuckets: (activityId: string, timeRevisionId: string) =>
    ['settlement', activityId, 'time', timeRevisionId, 'buckets'] as const,
  timeBucketSources: (activityId: string, timeRevisionId: string) =>
    ['settlement', activityId, 'time', timeRevisionId, 'bucket-sources'] as const,
  timeLedger: (activityId: string, timeRevisionId: string) =>
    ['settlement', activityId, 'time', timeRevisionId, 'ledger'] as const,
  timeShadow: (activityId: string, timeRevisionId: string) =>
    ['settlement', activityId, 'time', timeRevisionId, 'shadow'] as const,
  correctionLedger: (activityId: string, settlementVersionId: string) =>
    ['settlement', activityId, 'time', 'correction-ledger', settlementVersionId] as const,
  corrections: (activityId: string, baseSettlementVersionId: string) =>
    ['settlement', activityId, 'corrections', baseSettlementVersionId] as const,
  correction: (activityId: string, requestId: string) =>
    ['settlement', activityId, 'correction', requestId] as const,
  job: (activityId: string, requestId: string, jobId: string) =>
    ['settlement', activityId, 'correction', requestId, 'job', jobId] as const,
};

const LIST_PAGE_SIZE = 50;
const REPORT_PAGE_SIZE = 100;

/**
 * 报告型接口（账本 / 时长对照 / 更正账本）把分页放在 `resultPage` 里，报告头和分录同一次返回。
 * 读 hook 仍走 `useInfiniteList`（摊平用 flattenPages），这里只把 pages 的类型补回报告头。
 */
type ReportInfinite<T, R> = Omit<ReturnType<typeof useInfiniteList<T>>, 'data'> & {
  data?: InfiniteData<PageResult<T> & { report: R }>;
};

function withReport<T, R>(query: ReturnType<typeof useInfiniteList<T>>): ReportInfinite<T, R> {
  return query as ReportInfinite<T, R>;
}

/** 逐人结果列表的筛选；result 用后端的结果码闭集。 */
export type SettlementResultFilter = NonNullable<AppSettlementItemDto['resultCode']>;

export interface SettlementItemFilters {
  session?: string;
  result?: SettlementResultFilter;
  q?: string;
}

export type TimeSettlementWorkbench = AppTimeSettlementWorkbenchDto;

// ───────────────────────── 读 ─────────────────────────

/** 活动详情（负责人、闭环状态）；键与管理端总览域一致。 */
export function useSettlementActivity(activityId: string | undefined) {
  return useManagedActivity(activityId);
}

export function useSettlementWorkbench(activityId: string | undefined) {
  return useQuery({
    queryKey: settlementKeys.workbench(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerSettlementWorkbench(activityId ?? ''),
      ).then((response) => response.data as AppSettlementWorkbenchResponseDto),
    enabled: !!activityId,
    refetchOnWindowFocus: 'always',
    staleTime: 0,
    refetchInterval: ({ state: { data } }) => {
      // Preparing a draft and committing its posting batch finish independently.
      // Stay on the current activity until the worker posts or returns it for review.
      const status = data?.run?.statusCode;
      if (status === 'pending_first_review' || status === 'pending_final_review') return 10_000;
      if (status === 'posting') return 3000;
      if (status && !['not_started', 'drafting'].includes(status)) return false;
      const job = data?.draftGenerationJob;
      if (job?.statusCode === 'pending' || job?.statusCode === 'processing') return 1500;
      if (job?.statusCode === 'succeeded' && job.settlementVersionId &&
        data?.draft?.id !== job.settlementVersionId) return 1500;
      return false;
    },
  });
}

/** 整理阶段看草稿，入账后看当前生效的逐场次结果。 */
export function useSettlementItems(
  activityId: string | undefined,
  filters: SettlementItemFilters = {},
  enabled = true,
  selectedVersionId?: string,
  verifyDraft?: () => Promise<boolean>,
  freshOnEntry = false,
) {
  const key = settlementKeys.items(activityId ?? '', filters, selectedVersionId);
  return useInfiniteList<AppSettlementItemDto>(
    verifyDraft ? [...key, 'review'] : key,
    (page: number) =>
      api.app
        .AppManagedActivitiesControllerSettlementItems(activityId ?? '', {
          page,
          pageSize: LIST_PAGE_SIZE,
          session: filters.session || undefined,
          result: filters.result || undefined,
          q: filters.q || undefined,
        })
        .then(async ({ data }) => {
          // 名单接口不带版本。独立读取未筛选的全稿，末页读完再复核工作台。
          if (verifyDraft && data.page * data.pageSize >= data.total && !(await verifyDraft())) {
            throw new Error('草稿已变化，请刷新后重新核对。');
          }
          return data;
        }),
    !!activityId && enabled,
    verifyDraft ? { gcTime: 0 } : freshOnEntry ? { staleTime: 0 } : {},
  );
}

// 送审只认本次读取的整稿，不能与列表或历史版本共用缓存。
export async function readOrdinaryPaper(activityId: string, draftId: string, signal: AbortSignal) {
  return (await withSignal(signal, () =>
    api.app.AppManagedActivitiesControllerSettlementVersionDetail(activityId, draftId, {
      includeDraftConfirmation: true,
    }),
  )).data;
}

export function useSettlementVersion(
  activityId: string | undefined,
  versionId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: settlementKeys.version(activityId ?? '', versionId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerSettlementVersionDetail(activityId ?? '', versionId ?? ''),
      ).then((response) => response.data as AppSettlementVersionDetailResponseDto),
    enabled: !!activityId && !!versionId && enabled,
  });
}

export function useTimeSettlementWorkbench(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: settlementKeys.timeWorkbench(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityTimeSettlementControllerWorkbench(activityId ?? ''),
      ).then((response) => response.data as TimeSettlementWorkbench),
    enabled: !!activityId && enabled,
    refetchOnMount: 'always',
    staleTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: ({ state: { data } }) => data?.run?.statusCode === 'posting' ? 3000 : false,
  });
}

/** 服务段与它们的时长认定（需要草稿与有效封场凭证）。 */
export function useTimeSources(activityId: string | undefined, enabled = true) {
  return useInfiniteList<AppTimeSettlementSourceDto>(
    settlementKeys.timeSources(activityId ?? ''),
    (page) => readTimeSourcesPage(activityId ?? '', page),
    !!activityId && enabled,
  );
}

function readTimeSourcesPage(activityId: string, page: number) {
  return api.app
    .AppManagedActivityTimeSettlementControllerSources(activityId, { page, pageSize: LIST_PAGE_SIZE })
    .then((response) => response.data);
}

export function useTimeAllocation(activityId: string, allocationRevisionId: string) {
  return useQuery({
    queryKey: settlementKeys.timeAllocation(activityId, allocationRevisionId),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityTimeSettlementControllerAllocation(activityId, allocationRevisionId),
      ).then((response) => response.data),
    gcTime: 0,
    retry: false,
  });
}

export function useTimeBuckets(
  activityId: string | undefined,
  timeRevisionId: string | undefined,
  enabled = true,
) {
  return useInfiniteList<AppTimeSettlementBucketDto>(
    settlementKeys.timeBuckets(activityId ?? '', timeRevisionId ?? ''),
    (page: number) =>
      api.app
        .AppManagedActivityTimeSettlementControllerBuckets(activityId ?? '', timeRevisionId ?? '', {
          page,
          pageSize: REPORT_PAGE_SIZE,
        })
        .then((response) => response.data),
    !!activityId && !!timeRevisionId && enabled,
  );
}

export function useTimeBucketSources(
  activityId: string | undefined,
  timeRevisionId: string | undefined,
  enabled = true,
) {
  return useInfiniteList<AppTimeSettlementBucketSourceDto>(
    settlementKeys.timeBucketSources(activityId ?? '', timeRevisionId ?? ''),
    (page: number) =>
      api.app
        .AppManagedActivityTimeSettlementControllerBucketSources(activityId ?? '', timeRevisionId ?? '', {
          page,
          pageSize: REPORT_PAGE_SIZE,
        })
        .then((response) => response.data),
    !!activityId && !!timeRevisionId && enabled,
  );
}

/** 时长账本报告：pages[0] 是报告头（批次、清单、分类合计），摊平后是分录。 */
export function useTimeLedger(
  activityId: string | undefined,
  timeRevisionId: string | undefined,
  enabled = true,
) {
  return withReport<AppTimeLedgerEntryDto, AppTimeLedgerReportDto>(
    useInfiniteList<AppTimeLedgerEntryDto>(
      settlementKeys.timeLedger(activityId ?? '', timeRevisionId ?? ''),
      async (page: number) => {
        const response = await api.app.AppManagedActivityTimeSettlementControllerLedger(
          activityId ?? '',
          timeRevisionId ?? '',
          { page, pageSize: REPORT_PAGE_SIZE },
        );
        const report = response.data as AppTimeLedgerReportDto;
        return { ...report.resultPage, report };
      },
      !!activityId && !!timeRevisionId && enabled,
    ),
  );
}

/** 时长对照：分类时长与原认定时长的逐人对照。 */
export function useTimeShadow(
  activityId: string | undefined,
  timeRevisionId: string | undefined,
  enabled = true,
) {
  return withReport<AppTimeShadowItemDto, AppTimeShadowReportDto>(
    useInfiniteList<AppTimeShadowItemDto>(
      settlementKeys.timeShadow(activityId ?? '', timeRevisionId ?? ''),
      async (page: number) => {
        const response = await api.app.AppManagedActivityTimeSettlementControllerShadow(
          activityId ?? '',
          timeRevisionId ?? '',
          { page, pageSize: REPORT_PAGE_SIZE },
        );
        const report = response.data as AppTimeShadowReportDto;
        return { ...report.resultPage, report };
      },
      !!activityId && !!timeRevisionId && enabled,
    ),
  );
}

/** 更正账本：某个已入账版本的冲销 / 补记累计链。 */
export function useCorrectionLedger(
  activityId: string | undefined,
  settlementVersionId: string | undefined,
  enabled = true,
) {
  return withReport<AppTimeCorrectionEntryDto, AppTimeCorrectionReportDto>(
    useInfiniteList<AppTimeCorrectionEntryDto>(
      settlementKeys.correctionLedger(activityId ?? '', settlementVersionId ?? ''),
      async (page: number) => {
        const response = await api.app.AppManagedActivityTimeSettlementControllerCorrectionLedger(
          activityId ?? '',
          settlementVersionId ?? '',
          { page, pageSize: REPORT_PAGE_SIZE },
        );
        const report = response.data as AppTimeCorrectionReportDto;
        return { ...report.resultPage, report };
      },
      !!activityId && !!settlementVersionId && enabled,
    ),
  );
}

/**
 * 更正申请列表。负责人可以看全部；审核人必须指定基础版本（后端 20219）。
 * baseSettlementVersionId 传空串表示不带筛选。
 */
export function useTimeCorrections(
  activityId: string | undefined,
  baseSettlementVersionId: string,
  enabled = true,
) {
  return useInfiniteList<AppActivityTimeCorrectionListItemDto>(
    settlementKeys.corrections(activityId ?? '', baseSettlementVersionId),
    (page: number) =>
      api.app
        .AppManagedActivityTimeCorrectionControllerList(activityId ?? '', {
          page,
          pageSize: LIST_PAGE_SIZE,
          baseSettlementVersionId: baseSettlementVersionId || undefined,
        })
        .then((response) => response.data),
    !!activityId && enabled,
  );
}

export function useCorrectionSources(activityId: string, baseSettlementVersionId: string, participationIdentityId: string) {
  return useInfiniteList<AppActivityTimeCorrectionSourceDto>(
    [...settlementKeys.all, 'correction-sources', activityId, baseSettlementVersionId, participationIdentityId],
    (page) => api.app.AppManagedActivityTimeCorrectionControllerSources(activityId, {
      page, pageSize: LIST_PAGE_SIZE, baseSettlementVersionId, participationIdentityId,
    }).then(response => response.data),
    !!activityId && !!baseSettlementVersionId && !!participationIdentityId,
  );
}

export function useTimeCorrection(
  activityId: string | undefined,
  requestId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: settlementKeys.correction(activityId ?? '', requestId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityTimeCorrectionControllerDetail(activityId ?? '', requestId ?? '', {
          page: 1,
          pageSize: REPORT_PAGE_SIZE,
        }),
      ).then((response) => response.data as AppActivityTimeCorrectionDetailDto),
    enabled: !!activityId && !!requestId && enabled,
  });
}

/** 独立于申请列表和当前入账版本，按活动找回本人任务。 */
export function useCorrectionJobs(activityId: string, requestId?: string, enabled = true) {
  return useInfiniteList<AppActivityTimeCorrectionJobLinkDto>(
    [...settlementKeys.all, 'correction-jobs', activityId, requestId ?? ''],
    (page, signal) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityTimeCorrectionJobsControllerList(activityId, {
          page,
          ...(requestId ? { requestId } : {}),
        }),
      ).then((response) => response.data),
    !!activityId && enabled,
  );
}

/** 后台生效任务：没生效前每 2 秒轮询一次。 */
export function useCommitJob(
  activityId: string | undefined,
  requestId: string | undefined,
  jobId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: settlementKeys.job(activityId ?? '', requestId ?? '', jobId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityTimeCorrectionJobsControllerDetail(
          activityId ?? '',
          requestId ?? '',
          jobId ?? '',
        ),
      ).then((response) => response.data as AppActivityTimeCorrectionJobDto),
    enabled: !!activityId && !!requestId && !!jobId && enabled,
    refetchInterval: (query) => {
      const stage = query.state.data?.stage;
      return stage === 'applied' || stage === 'failed' ? false : 2000;
    },
  });
}

// ───────────────────────── 刷新与幂等键 ─────────────────────────

/** 刷新本域全部缓存。 */
export function useInvalidateSettlement() {
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: settlementKeys.all }), [queryClient]);
}

/** 结算结论变了（送审、入账、更正生效）之后，队员端的时长与贡献明细和活动闭环也要跟着刷新。 */
export function useInvalidateFacts(activityId: string | undefined) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.participationSummary });
    void queryClient.invalidateQueries({ queryKey: ['ledger'] });
    void queryClient.invalidateQueries({ queryKey: ['manage', 'activity', activityId ?? ''] });
    void queryClient.invalidateQueries({ queryKey: ['manage', 'activities'] });
  }, [queryClient, activityId]);
}

/**
 * 幂等键：一次意图一个键。
 * - 同一份意图（同样的表单内容）重试沿用同一个键，后端据此重放首次结果；
 * - 意图变了（内容改了、换了操作）换新键，否则后端返回操作键冲突；
 * - 成功后 `reset(intent)`，下次发起是新的意图。
 */
export function useIntentKeys() {
  const { rotate } = useOperationKey();
  const keys = useRef(new Map<string, string>());
  const next = useCallback(
    (intent: string) => {
      const existing = keys.current.get(intent);
      if (existing) return existing;
      const value = rotate();
      keys.current.set(intent, value);
      return value;
    },
    [rotate],
  );
  const reset = useCallback((intent?: string) => {
    if (intent === undefined) keys.current.clear();
    else keys.current.delete(intent);
  }, []);
  return { next, reset };
}

// ───────────────────────── 活动结算 ─────────────────────────

/** 封场：冻结现场证据版本。 */
export function useUnlockAttendance(activityId: string) {
  const client = useQueryClient();
  const invalidate = useInvalidateSettlement();
  const refresh = () => {
    void invalidate();
    for (const key of ['people', 'onsite', 'activity']) {
      void client.invalidateQueries({ queryKey: ['manage', key, activityId] });
    }
  };
  return useAppMutation<AppUnlockAttendanceResultDto, string>({
    ...immediateWrite,
    mutationFn: async (expectedSealId) => {
      requireConnection();
      const { data } = await api.app.AppManagedActivitiesControllerUnlockAttendance(activityId, { expectedSealId });
      if (data?.activityId !== activityId || data.supersededSealId !== expectedSealId) {
        throw new Error('解锁结果还不确定，请刷新结算状态核对。');
      }
      return data;
    },
    successMessage: '已解锁考勤，核对后请重新锁定考勤',
    onSuccess: refresh,
    onError: refresh,
  });
}

export function useSealEvidence(activityId: string | undefined) {
  const client = useQueryClient();
  const invalidate = useInvalidateSettlement();
  const preparation = { mutationKey: onsiteKeys.preparationWrite(activityId ?? '') };
  const receipts = usePreparationReceipts(activityId ?? '');
  const preparing = useIsMutating(preparation) > 0;
  const command = useAppMutation<AppEvidenceSealResultDto, void>({
    ...immediateWrite,
    mutationFn: async () => {
      requireConnection();
      // Check again at dispatch, before the next render can disable the button.
      if (client.isMutating(preparation)) throw new Error('考勤还在保存，请稍后再锁定考勤。');
      if (await receipts.hasPending()) throw new Error('考勤保存结果还不确定，请先核对该场次名单。');
      requireConnection();
      if (client.isMutating(preparation)) throw new Error('考勤还在保存，请稍后再锁定考勤。');
      return (await api.app.AppManagedActivitiesControllerEvidenceSeal(activityId ?? '')).data;
    },
    showErrorToast: false,
    onSuccess: () => {
      void invalidate();
      void client.invalidateQueries({ queryKey: ['manage', 'people', activityId] });
      void client.invalidateQueries({ queryKey: ['manage', 'onsite', activityId] });
    },
    onError: (error) => {
      // 另一窗口已封场或本次响应丢失。只重读工作台，不重放封场命令。
      if (
        isApiError(error) &&
        (error.code === 20046 ||
          error.code === 20041 ||
          error.code === 20042 ||
          error.isNetwork ||
          isUncertainSave(error))
      ) {
        void client.invalidateQueries({ queryKey: ['manage', 'onsite', activityId] });
        void client.invalidateQueries({ queryKey: settlementKeys.workbench(activityId ?? ''), exact: true });
      }
    },
  });
  return {
    ...command, preparing, awaitingCheck: receipts.pending.length > 0,
    pendingSessions: Array.from(new Set(receipts.pending.map(row => row.sessionId))),
    refreshPreparation: () => {
      // 首次读取尚未返回时，直接 refetch 会复用旧请求，可能漏掉其他设备的补录。
      const id = activityId ?? '';
      for (const queryKey of [onsiteKeys.sessions(id), [...onsiteKeys.activity(id), 'preparation']]) {
        const active = { queryKey, type: 'active' as const };
        void client.cancelQueries(active).then(() => client.refetchQueries(active));
      }
    },
  };
}

interface GenerateVars {
  evidenceSealId?: string;
  previousJobId?: string;
}

/** 生成结算草稿，异步响应仅确认任务已提交。 */
export function useGenerateSettlement(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  const queryClient = useQueryClient();
  const refreshGeneration = async () => {
    await Promise.all([invalidate(), queryClient.invalidateQueries({ queryKey: batchJobKeys.all })]);
  };
  const intentOf = (vars: GenerateVars) => JSON.stringify(['generate', activityId, vars.evidenceSealId, vars.previousJobId]);
  const confirmDraft = (vars: GenerateVars) => {
    reset(intentOf(vars));
    void refreshGeneration();
  };
  const mutation = useMutation<AppSettlementGenerateResponseDto, unknown, GenerateVars>({
    ...immediateWrite,
    mutationFn: async (vars) => {
      requireConnection();
      return (await api.app.AppManagedActivitiesControllerGenerateSettlement(activityId ?? '', {
        operationKey: next(intentOf(vars)),
      })).data;
    },
    onSuccess: (result, vars) => {
      if (result.outcome === 'job') return refreshGeneration();
      confirmDraft(vars);
    },
  });
  return { ...mutation, confirmDraft };
}

/** 认定 / 调整某一个人的结算结果。 */
// 普通稿保存回执和名单是两次读取。只在同一活动、草稿、封场和身份下核对。
function useDecisionReadback(activityId: string, scope: DecisionScope, before: AppSettlementItemDto[]) {
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: ['settlement', activityId] });
  const current = () => scope.identity === authBridge.getIdentityVersion();
  const verify = async (
    version: number,
    ids: string[],
    saved: AppSettlementUpdatedDraftItemResponseDto[],
    message: string,
    invalidate = refresh,
  ) => {
    if (!current()) return;
    if (!scope.ordinary) {
      toast.success(message);
      void invalidate();
      return;
    }
    const workKey = settlementKeys.workbench(activityId);
    const rowsKey = settlementKeys.items(activityId, { q: scope.search || undefined }, scope.draftId);
    const workCount = client.getQueryState(workKey)?.dataUpdateCount ?? 0;
    const listCount = client.getQueryState(rowsKey)?.dataUpdateCount ?? 0;
    // 不将回读失败当作写失败，不重发 PATCH。
    await invalidate().catch(() => undefined);
    if (!current()) return;
    const work = client.getQueryState<AppSettlementWorkbenchResponseDto>(workKey);
    const list = client.getQueryState<InfiniteData<PageResult<AppSettlementItemDto>>>(rowsKey);
    const value = work?.data;
    if (work?.status === 'success' && work.dataUpdateCount > workCount &&
        list?.status === 'success' && list.dataUpdateCount > listCount &&
        value?.activityId === activityId && value.run?.statusCode === 'drafting' &&
        value.canEditDraftItems !== false && value.contributionProof === undefined &&
        value.seal?.id === scope.sealId && value.draft?.id === scope.draftId &&
        value.draft.version === version && value.draft.evidenceSealId === scope.sealId &&
        matchesSavedRows(scope.draftId, version, before,
          list.data?.pages.flatMap((page) => page.items) ?? [], ids, saved)) {
      toast.success(message);
    } else {
      toast.error('已收到保存回执，未能核对最新名单。请刷新核对，不要重复提交。');
    }
  };
  return { refresh, verify };
}

export function useUpdateDraftItems(activityId: string, scope: DecisionScope, rows: AppSettlementItemDto[]) {
  const { refresh, verify } = useDecisionReadback(activityId, scope, rows);
  return useAppMutation<AppSettlementBatchResponseDto, AppSettlementBatchUpdateDto>({
    ...immediateWrite,
    mutationFn: async (body) => {
      requireConnection();
      if (scope.identity !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
      const result = (await api.app.AppManagedActivitiesControllerUpdateSettlementDraftItems(activityId, body)).data;
      await verify(body.expectedDraftVersion, body.items.map((row) => row.identityId), result.items,
        '已保存 ' + result.items.length + ' 项认定');
      return result;
    },
    showErrorToast: false,
    onError: () => { void refresh(); },
  });
}

export function useUpdateDraftItem(activityId: string, scope: DecisionScope, row: AppSettlementItemDto | null) {
  const { verify } = useDecisionReadback(activityId, scope, row ? [row] : []);
  const invalidate = useInvalidateSettlement();
  return useAppMutation<
    AppSettlementUpdatedDraftItemResponseDto,
    { identityId: string; body: AppSettlementUpdateDraftItemDto }
  >({
    ...immediateWrite,
    showErrorToast: false,
    onError: () => { void invalidate(); },
    mutationFn: async ({ identityId, body }) => {
      requireConnection();
      if (scope.identity !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
      const result = (await api.app.AppManagedActivitiesControllerUpdateSettlementDraftItem(activityId, identityId, body)).data;
      await verify(body.expectedDraftVersion, [identityId], [result], '已保存认定结果', invalidate);
      return result;
    },
  });
}

export interface TimeSubmission {
  timeRevisionId: string;
  expectedBucketContentHash: string;
}

interface SubmitVars {
  identity: number;
  expectedDraftHash?: string;
  time?: TimeSubmission;
  expectedDraftVersion: number;
  evidenceSealId: string;
  returnedVersionId?: string;
}

/** 初次送审和退回后重提共用请求键和工作台读回。 */
export function useSubmitSettlement(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const client = useQueryClient();
  const invalidateFacts = useInvalidateFacts(activityId);
  const intentOf = (vars: SubmitVars) =>
    JSON.stringify(['submit', activityId, vars.returnedVersionId, vars.expectedDraftVersion,
      vars.evidenceSealId, vars.time, vars.identity, vars.expectedDraftHash]);
  const confirmSubmission = (vars: SubmitVars) => {
    reset(intentOf(vars));
    // 送审后草稿来源立即失效，不重读已无权访问的接口。
    const sources = settlementKeys.timeSources(activityId ?? '');
    void client.invalidateQueries({ queryKey: sources, refetchType: 'none' });
    void client.invalidateQueries({
      queryKey: ['settlement', activityId],
      predicate: ({ queryKey }) => !sources.every((part, i) => queryKey[i] === part),
    });
    invalidateFacts();
  };
  const mutation = useMutation<AppSettlementSubmitResponseDto | AppTimeSettlementResultDto, unknown, SubmitVars>({
    ...immediateWrite,
    mutationFn: async (vars) => {
      requireConnection();
      if (authBridge.getIdentityVersion() !== vars.identity) throw new IdentityChangedError();
      if (vars.time) {
        return (await api.app.AppManagedActivityTimeSettlementControllerSubmit(activityId ?? '', {
          operationKey: next(intentOf(vars)),
          expectedDraftVersion: vars.expectedDraftVersion,
          expectedEvidenceSealId: vars.evidenceSealId,
          ...vars.time,
        })).data;
      }
      if (!vars.expectedDraftHash || !/^[a-f0-9]{64}$/.test(vars.expectedDraftHash))
        throw new Error('请重新核对整份名单');
      const command = {
        expectedDraftHash: vars.expectedDraftHash,
        operationKey: next(intentOf(vars)),
        expectedDraftVersion: vars.expectedDraftVersion,
        evidenceSealId: vars.evidenceSealId,
        confirmation: true,
      };
      const response = vars.returnedVersionId
        ? await api.app.AppManagedActivitiesControllerResubmitSettlement(activityId ?? '', vars.returnedVersionId, command)
        : await api.app.AppManagedActivitiesControllerSubmitSettlement(activityId ?? '', command);
      return response.data;
    },
    onSuccess: (_data, vars) => {
      if (vars.identity === authBridge.getIdentityVersion()) confirmSubmission(vars);
    },
  });
  return { ...mutation, confirmSubmission };
}

/** 关账：八类闸门全过才落关账记录。 */
export function useCloseSettlement(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  const invalidateFacts = useInvalidateFacts(activityId);
  const intentOf = (vars: { expectedSettlementVersionId: string; expectedPostingBatchId: string }) =>
    `close:${vars.expectedSettlementVersionId}:${vars.expectedPostingBatchId}`;
  return useAppMutation<
    AppSettlementCloseResponseDto,
    { expectedSettlementVersionId: string; expectedPostingBatchId: string }
  >({
    ...immediateWrite,
    mutationFn: async (vars) => {
      requireConnection();
      return (await api.app.AppManagedActivitiesControllerCloseSettlement(activityId ?? '', {
        operationKey: next(intentOf(vars)),
        ...vars,
      })).data;
    },
    onError: () => void invalidate(),
    onSuccess: (_data, vars) => {
      reset(intentOf(vars));
      invalidate();
      invalidateFacts();
    },
  });
}

/** 手动完结。回执异常只重读，不重放不可逆命令。 */
export function useCompleteActivity(activityId: string) {
  const client = useQueryClient();
  const invalidateFacts = useInvalidateFacts(activityId);
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ['settlement', activityId] });
    void client.invalidateQueries({ queryKey: ['activities'] });
    invalidateFacts();
  };
  return useAppMutation<AppActivityCompleteResultDto, void>({
    ...immediateWrite,
    mutationFn: async () => {
      requireConnection();
      const { data } = await api.app.AppManagedActivitiesControllerComplete(activityId);
      if (data?.activityId !== activityId || data.statusCode !== 'completed')
        throw new Error('完结结果还不确定，请重新核对活动状态。');
      return data;
    },
    onSuccess: () => {
      client.setQueryData<AppSettlementWorkbenchResponseDto>(settlementKeys.workbench(activityId), current =>
        current?.activityId === activityId ? { ...current, activityStatusCode: 'completed' } : current,
      );
      refresh();
    },
    onError: refresh,
  });
}

// ───────────────────────── 分类时长结算 ─────────────────────────

type AllocateVars = Omit<AppRecognizeTimeSettlementDto, 'operationKey'>;

const allocateIntent = (vars: AllocateVars) =>
  `allocate:${vars.sourceSegmentId}:${vars.expectedRevision}:${vars.recognitionModeCode}:${vars.expectedEvidenceSealId}:${JSON.stringify([vars.slices ?? [], vars.manualReason ?? '', [...vars.evidenceAttachmentIds].sort()])}`;

/** 单条服务段的时长认定（自动或手工）。 */
export function useAllocateTime(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  return useAppMutation<AppTimeSettlementAllocationResultDto, AllocateVars>({
    showErrorToast: false, // 认定页就地呈现错误，补正成功后不残留上一次失败提示。
    ...immediateWrite,
    mutationFn: async (vars) => {
      requireConnection();
      return (await api.app.AppManagedActivityTimeSettlementControllerAllocate(activityId ?? '', {
        ...vars,
        operationKey: next(allocateIntent(vars)),
      })).data;
    },
    successMessage: '时长认定已保存',
    onSuccess: (_data, vars) => {
      reset(allocateIntent(vars));
      invalidate();
    },
  });
}

type AllocateAllVars = Pick<
  AllocateVars,
  | 'expectedDraftVersion'
  | 'expectedEvidenceSealId'
  | 'expectedEvidenceRevision'
  | 'expectedPopulationRevision'
  | 'expectedWorkflowRevision'
> & { expectedPendingCount: number };

/** 读齐服务段后逐条认定。首次写入前核对目标数量，每条沿用自己的幂等键。 */
export function useAllocateAllTime(
  activityId: string | undefined,
  onProgress?: (done: number, total: number, current?: AppTimeSettlementSourceDto) => void,
) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, [activityId]);
  return useAppMutation<number, AllocateAllVars>({
    ...immediateWrite,
    showErrorToast: false, // 认定页就地呈现错误，补正成功后不残留上一次失败提示。
    mutationFn: async ({ expectedPendingCount, ...proof }) => {
      const id = activityId ?? '';
      const identity = authBridge.getIdentityVersion();
      const check = () => {
        if (!active.current || authBridge.getIdentityVersion() !== identity) throw new IdentityChangedError();
        requireConnection();
      };
      check();
      const first = await readTimeSourcesPage(id, 1);
      const changedMessage = '出勤时段已有变化，请核对最新列表后再试。';
      if (first.page !== 1 || !Number.isSafeInteger(first.pageSize) || first.pageSize <= 0 ||
          !Number.isSafeInteger(first.total) || first.total < expectedPendingCount ||
          first.items.length !== Math.min(first.pageSize, first.total)) throw new Error(changedMessage);

      const rows = [...first.items];
      const pageCount = Math.ceil(first.total / first.pageSize);
      for (let page = 2; page <= pageCount; page += 1) {
        check();
        const result = await readTimeSourcesPage(id, page);
        if (result.page !== page || result.pageSize !== first.pageSize || result.total !== first.total ||
            result.items.length !== Math.min(first.pageSize, first.total - (page - 1) * first.pageSize)) {
          throw new Error(changedMessage);
        }
        rows.push(...result.items);
      }
      const targets = rows.filter((row) => row.blockerCode === 'allocation_required');
      if (rows.length !== first.total ||
          new Set(rows.map((row) => row.sourceSegmentId)).size !== first.total ||
          targets.length !== expectedPendingCount ||
          targets.some(row => row.resultCode !== 'valid' || !row.checkOutAt || !row.sourceSegmentId)) {
        throw new Error(changedMessage);
      }

      let done = 0;
      for (const source of targets) {
        check();
        onProgress?.(done, targets.length, source);
        const vars: AllocateVars = {
          ...proof,
          sourceSegmentId: source.sourceSegmentId,
          expectedRevision: source.allocationRevision,
          recognitionModeCode: 'automatic',
          evidenceAttachmentIds: [],
        };
        const intent = allocateIntent(vars);
        await api.app.AppManagedActivityTimeSettlementControllerAllocate(id, {
          ...vars,
          operationKey: next(intent),
        });
        reset(intent);
        done += 1;
        onProgress?.(done, targets.length);
      }
      return done;
    },

    onSettled: () => invalidate(),
  });
}

/** 准备分类时长：把当前认定整理成一份草稿修订。 */
export function usePrepareTimeSettlement(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  const intentOf = (vars: {
    expectedDraftVersion: number;
    expectedEvidenceSealId: string;
    expectedTimeRevision: number;
  }) =>
    `time-prepare:${vars.expectedDraftVersion}:${vars.expectedEvidenceSealId}:${vars.expectedTimeRevision}`;
  return useAppMutation<
    AppTimeSettlementResultDto,
    { expectedDraftVersion: number; expectedEvidenceSealId: string; expectedTimeRevision: number }
  >({
    ...immediateWrite,
    showErrorToast: false,
    mutationFn: async (vars) => {
      requireConnection();
      return (await api.app.AppManagedActivityTimeSettlementControllerPrepare(activityId ?? '', {
        operationKey: next(intentOf(vars)),
        ...vars,
      })).data;
    },
    onSuccess: (_data, vars) => {
      reset(intentOf(vars));
      invalidate();
    },
  });
}

// ───────────────────────── 时长更正 ─────────────────────────

/** 写入生成客户端时，把可空标量包成它声明的形状（运行时就是身份 id 或 null）。 */
const nullableId = (value: string | null) => value as unknown as Record<string, unknown> | null;

export type CorrectionSubmitVars = Omit<
  AppSubmitActivityTimeCorrectionDto,
  'operationKey' | 'participationIdentityId'
> & {
  /** 更正目标：身份 id，或 null 表示整场活动。 */
  participationIdentityId: string | null;
};

const correctionSubmitIntent = (vars: CorrectionSubmitVars) =>
  `correction-submit:${vars.participationIdentityId === null ? 'activity' : String(vars.participationIdentityId)}:${vars.requestTypeCode}:${vars.reason}:${JSON.stringify(vars.requestedChangeJson)}`;

/** 发起更正申请。 */
export function useSubmitCorrection(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  return useAppMutation<AppActivityTimeCorrectionSubmitResultDto, CorrectionSubmitVars>({
    mutationFn: (vars) =>
      api.app
        .AppManagedActivityTimeCorrectionControllerSubmit(activityId ?? '', {
          ...vars,
          participationIdentityId: nullableId(vars.participationIdentityId),
          operationKey: next(correctionSubmitIntent(vars)),
        })
        .then((response) => response.data),
    successMessage: '更正申请已提交',
    onSuccess: (_data, vars) => {
      reset(correctionSubmitIntent(vars));
      invalidate();
    },
  });
}

/** 退回后重新提交：旧申请作废，生成一张新的待审申请。 */
export function useResubmitCorrection(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  const intentOf = (vars: CorrectionSubmitVars & { requestId: string }) =>
    `correction-resubmit:${vars.requestId}:${correctionSubmitIntent(vars)}`;
  return useAppMutation<
    AppActivityTimeCorrectionResubmitResultDto,
    CorrectionSubmitVars & { requestId: string }
  >({
    mutationFn: ({ requestId, ...vars }) =>
      api.app
        .AppManagedActivityTimeCorrectionControllerResubmit(activityId ?? '', requestId, {
          ...vars,
          participationIdentityId: nullableId(vars.participationIdentityId),
          operationKey: next(intentOf({ requestId, ...vars })),
        })
        .then((response) => response.data),
    onSuccess: (_data, vars) => {
      reset(intentOf(vars));
      invalidate();
    },
  });
}

/** 审核更正申请：通过 / 退回 / 拒绝。 */
export function useReviewCorrection(activityId: string | undefined) {
  const invalidate = useInvalidateSettlement();
  return useAppMutation<
    AppActivityTimeCorrectionReviewResultDto,
    {
      requestId: string;
      actionCode: 'approve' | 'return' | 'reject';
      expectedRequestVersion: number;
      note?: string;
    }
  >({
    mutationFn: ({ requestId, actionCode, expectedRequestVersion, note }) =>
      api.app
        .AppManagedActivityTimeCorrectionControllerReview(activityId ?? '', requestId, {
          actionCode,
          expectedRequestVersion,
          note: note?.trim() ? note.trim() : undefined,
        })
        .then((response) => response.data),
    onSuccess: () => invalidate(),
  });
}

/** 准备生效：生成新的结算版本与入账批次（不入账）。 */
export function usePrepareCorrection(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  const intentOf = (vars: { requestId: string; expectedBaseSettlementVersionId: string }) =>
    `correction-prepare:${vars.requestId}:${vars.expectedBaseSettlementVersionId}`;
  return useAppMutation<
    AppActivityTimeCorrectionPrepareResultDto,
    { requestId: string; expectedBaseSettlementVersionId: string }
  >({
    mutationFn: (vars) =>
      api.app
        .AppManagedActivityTimeCorrectionControllerPrepare(activityId ?? '', vars.requestId, {
          expectedBaseSettlementVersionId: vars.expectedBaseSettlementVersionId,
          operationKey: next(intentOf(vars)),
        })
        .then((response) => response.data),
    onSuccess: (_data, vars) => {
      reset(intentOf(vars));
      invalidate();
    },
  });
}

type CorrectionCommitVars = { requestId: string } & Omit<AppCommitActivityTimeCorrectionDto, 'operationKey'>;

export function isCorrectionCommitBaselineChanged(error: unknown): boolean {
  return isApiError(error) && error.status === 409 && error.code === 20084;
}

/** 立即生效：冲销旧分录、补记新分录，旧关账失效。 */
export function useCommitCorrection(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  const invalidateFacts = useInvalidateFacts(activityId);
  const intentOf = (vars: CorrectionCommitVars) =>
    `correction-commit:${vars.requestId}:${vars.correctionApplicationId}:${vars.postingBatchId}`;
  return useAppMutation<AppActivityTimeCorrectionCommitResultDto, CorrectionCommitVars>({
    mutationFn: ({ requestId, ...vars }) =>
      api.app
        .AppManagedActivityTimeCorrectionControllerCommit(activityId ?? '', requestId, {
          ...vars,
          operationKey: next(intentOf({ requestId, ...vars })),
        })
        .then((response) => response.data),
    successMessage: '更正已生效',
    // 基线变化由本张申请显示恢复提示，避免重备成功后仍留下旧错误。
    showErrorToast: false,
    onError: (error, vars) => {
      if (!isCorrectionCommitBaselineChanged(error)) {
        toast.error(errorMessage(error));
        return;
      }
      reset(intentOf(vars));
      void invalidate();
    },
    onSuccess: (_data, vars) => {
      reset(intentOf(vars));
      invalidate();
      invalidateFacts();
    },
  });
}

/** 后台生效：入队一个任务，由轮询推进。 */
export function useEnqueueCommitJob(activityId: string | undefined) {
  const { next, reset } = useIntentKeys();
  const invalidate = useInvalidateSettlement();
  const intentOf = (vars: CorrectionCommitVars) =>
    `correction-job:${vars.requestId}:${vars.correctionApplicationId}:${vars.postingBatchId}`;
  return useAppMutation<AppActivityTimeCorrectionJobDto, CorrectionCommitVars>({
    mutationFn: ({ requestId, ...vars }) =>
      api.app
        .AppManagedActivityTimeCorrectionJobsControllerEnqueue(activityId ?? '', requestId, {
          ...vars,
          operationKey: next(intentOf({ requestId, ...vars })),
        })
        .then((response) => response.data),
    successMessage: '后台生效任务已入队',
    onSuccess: (_data, vars) => {
      reset(intentOf(vars));
      invalidate();
    },
  });
}

/** 重试失败的后台生效任务。 */
export function useRetryCommitJob(activityId: string | undefined) {
  const invalidate = useInvalidateSettlement();
  return useAppMutation<AppActivityTimeCorrectionJobDto, { requestId: string; jobId: string }>({
    mutationFn: ({ requestId, jobId }) =>
      api.app
        .AppManagedActivityTimeCorrectionJobsControllerRetry(activityId ?? '', requestId, jobId)
        .then((response) => response.data),
    successMessage: '任务已重新入队',
    onSuccess: () => invalidate(),
  });
}
