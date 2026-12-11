import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import type {
  AppActivityMetricSetPointerDto,
  AppActivityOutcomeDetailDto,
  AppActivityOutcomeSummaryDto,
  AppMyActivityBatchJobDetailDto,
  AppMyActivityBatchJobItemDto,
  AppMyActivityBatchJobListItemDto,
} from '@/api/generated/app/types';
import { withSignal } from '@/api/transport';
import { useInfiniteList } from '@/lib/query';

/**
 * 成果与批任务的查询键与读 hook。
 * 写操作由页面用 `useAppMutation` 调生成客户端，成功后按域失效：
 * 成果命令失效 outcomeKeys.all，批任务命令失效 batchJobKeys.all。
 */
export const outcomeKeys = {
  all: ['outcomes'] as const,
  report: (activityId: string) => ['outcomes', 'report', activityId] as const,
  confirmed: (activityId: string) => ['outcomes', 'confirmed', activityId] as const,
  selection: (activityId: string) => ['outcomes', 'metric-selection', activityId] as const,
  entryContext: (activityId: string) => ['outcomes', 'entry-context', activityId] as const,
  history: (activityId: string) => ['outcomes', 'history', activityId] as const,
  detail: (activityId: string, outcomeRevisionId: string) =>
    ['outcomes', 'detail', activityId, outcomeRevisionId] as const,
};

export const batchJobKeys = {
  all: ['batch-jobs'] as const,
  list: (activityId?: string) => ['batch-jobs', 'list', activityId ?? null] as const,
  detail: (jobId: string) => ['batch-jobs', 'detail', jobId] as const,
  items: (jobId: string, status?: string) => ['batch-jobs', 'items', jobId, status ?? null] as const,
};

const PAGE_SIZE = 20;

/** 成果报告：正式成果 + 指标要求。无权（20188）与「不存在」同码。 */
export function useOutcomeReport(activityId: string | undefined) {
  return useQuery({
    queryKey: outcomeKeys.report(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppManagedActivitiesControllerGetOutcomeReport(activityId ?? '')).then(
        (response) => response.data,
      ),
    enabled: !!activityId,
  });
}

/** 当前唯一正式成果；没有时后端返回 null。 */
export function useConfirmedOutcome(activityId: string | undefined) {
  return useQuery({
    queryKey: outcomeKeys.confirmed(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityOutcomeFinalizationsControllerGet(activityId ?? ''),
      ).then((response) => response.data),
    enabled: !!activityId,
  });
}

/** 指标要求与指标集选择（管理范围内的成员可读）。 */
export function useMetricSelection(activityId: string | undefined) {
  return useQuery({
    queryKey: outcomeKeys.selection(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppManagedActivityMetricsControllerGet(activityId ?? '')).then(
        (response) => response.data,
      ),
    enabled: !!activityId,
  });
}

export function useOutcomeEntryContext(activityId: string | undefined) {
  return useQuery({
    queryKey: outcomeKeys.entryContext(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppManagedActivityOutcomesControllerEntryContext(activityId ?? '')).then(
        (response) => response.data,
      ),
    enabled: !!activityId,
  });
}

/** 成果修订历史，按修订号倒序。 */
export function useOutcomeHistory(activityId: string | undefined) {
  return useInfiniteList<AppActivityOutcomeSummaryDto>(
    outcomeKeys.history(activityId ?? ''),
    (page: number) =>
      api.app
        .AppManagedActivityOutcomesControllerList(activityId ?? '', { page, pageSize: PAGE_SIZE })
        .then((response) => response.data),
    !!activityId,
  );
}

/** 某一版成果的明细（按该版自己的指标集解释）。 */
export function useOutcomeDetail(activityId: string | undefined, outcomeRevisionId: string | null) {
  return useQuery({
    queryKey: outcomeKeys.detail(activityId ?? '', outcomeRevisionId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityOutcomesControllerGet(activityId ?? '', outcomeRevisionId ?? ''),
      ).then((response) => response.data as AppActivityOutcomeDetailDto),
    enabled: !!activityId && !!outcomeRevisionId,
  });
}

/** 契约把 metricSetPointer 生成成非空类型，后端在未配置 / 无需填报时实际返回 null。 */
export function pointerOfSelection(
  selection: { metricSetPointer: AppActivityMetricSetPointerDto } | undefined,
): AppActivityMetricSetPointerDto | null {
  return (selection?.metricSetPointer ?? null) as AppActivityMetricSetPointerDto | null;
}

/** 我责任范围内的后台批任务，按创建时间倒序。 */
export function useBatchJobs(activityId?: string) {
  return useInfiniteList<AppMyActivityBatchJobListItemDto>(batchJobKeys.list(activityId), (page: number) =>
    api.app
      .AppMyActivityBatchJobsControllerList({ page, pageSize: PAGE_SIZE, activityId })
      .then((response) => response.data),
  );
}

export function useBatchJob(jobId: string | undefined) {
  return useQuery({
    queryKey: batchJobKeys.detail(jobId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppMyActivityBatchJobsControllerDetail(jobId ?? '')).then(
        (response) => response.data as AppMyActivityBatchJobDetailDto,
      ),
    enabled: !!jobId,
  });
}

/** 任务逐项明细；status 取 pending / succeeded / failed / skipped。 */
export function useBatchJobItems(jobId: string | undefined, status?: string) {
  return useInfiniteList<AppMyActivityBatchJobItemDto>(
    batchJobKeys.items(jobId ?? '', status),
    (page: number) =>
      api.app
        .AppMyActivityBatchJobsControllerListItems(jobId ?? '', {
          page,
          pageSize: PAGE_SIZE,
          status: status as 'pending' | 'succeeded' | 'failed' | 'skipped' | undefined,
        })
        .then((response) => response.data),
    !!jobId,
  );
}
