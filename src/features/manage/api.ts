import { useCallback, useRef } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type {
  AppActivityContributionPolicyOptionDto,
  AppActivityMetricSetOptionDto,
  AppActivityTemplateVersionOptionDto,
  AppActivityTimePolicyOptionDto,
  AppCollaboratorOptionDto,
} from '@/api/generated/app/types';
import { withSignal } from '@/api/transport';
import { useOperationKey } from '@/lib/operation-key';
import { useInfiniteList } from '@/lib/query';

/**
 * 管理端·活动本身的查询键与读 hook。
 * 写操作由页面用 `useAppMutation` 调生成客户端，成功后 `invalidateManaged`。
 * 键统一以 ['manage', ...] 开头。
 */
export const manageKeys = {
  all: ['manage'] as const,
  list: () => ['manage', 'activities'] as const,
  archived: () => ['manage', 'activities', 'archived'] as const,
  detail: (activityId: string) => ['manage', 'activity', activityId] as const,
  controlPlane: () => ['manage', 'control-plane'] as const,
  organizationOptions: () => ['manage', 'organization-options'] as const,
  templateOptions: (organizationId: string) =>
    ['manage', 'template-version-options', organizationId] as const,
  timePolicyOptions: (organizationId: string, plannedFrom: string, plannedUntil: string) =>
    ['manage', 'time-policy-options', organizationId, plannedFrom, plannedUntil] as const,
  contributionPolicyOptions: (organizationId: string, plannedFrom: string, plannedUntil: string) =>
    ['manage', 'contribution-policy-options', organizationId, plannedFrom, plannedUntil] as const,
  metricSetOptions: (organizationId: string) => ['manage', 'metric-set-options', organizationId] as const,
  responsibilities: (activityId: string) => ['manage', 'responsibilities', activityId] as const,
  collaboratorOptions: (activityId: string, keyword: string) =>
    ['manage', 'collaborator-options', activityId, keyword] as const,
  endingWorkbench: (activityId: string) => ['manage', 'ending-workbench', activityId] as const,
  registrationCount: (activityId: string, statusCode: string) =>
    ['manage', 'registration-count', activityId, statusCode] as const,
  sessionCount: (activityId: string) => ['manage', 'session-count', activityId] as const,
};

const PAGE_SIZE = 20;

/** 我管理的活动（不含已归档；后端按最近更新排序）。 */
export function useManagedActivities(enabled = true) {
  return useInfiniteList(
    manageKeys.list(),
    (page: number) =>
      api.app
        .AppManagedActivitiesControllerList({ page, pageSize: PAGE_SIZE })
        .then((response) => response.data),
    enabled,
  );
}

/** 已归档的活动。 */
export function useArchivedManagedActivities(enabled = true) {
  return useInfiniteList(
    manageKeys.archived(),
    (page: number) =>
      api.app
        .AppManagedActivitiesControllerList({ page, pageSize: PAGE_SIZE, statusCode: 'archived' })
        .then((response) => response.data),
    enabled,
  );
}

export function managedActivityQuery(activityId: string) {
  return queryOptions({
    queryKey: manageKeys.detail(activityId),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppManagedActivitiesControllerDetail(activityId)).then(
        (response) => response.data,
      ),
  });
}

export function useManagedActivity(activityId: string | undefined) {
  return useQuery({ ...managedActivityQuery(activityId ?? ''), enabled: !!activityId });
}

/** 新建控制面状态：mode / creationAvailability。 */
export function useControlPlane() {
  return useQuery({
    queryKey: manageKeys.controlPlane(),
    queryFn: async () => (await api.app.AppManagedActivityControlPlaneControllerStatus()).data,
    retry: false,
  });
}

/** 我可以发起活动的组织（正式队员才有）。 */
export function useOrganizationOptions(enabled = true) {
  return useQuery({
    queryKey: manageKeys.organizationOptions(),
    queryFn: async () => (await api.app.AppManagedActivitiesControllerOrganizationOptions()).data,
    enabled,
    retry: false,
  });
}

export function useTemplateVersionOptions(organizationId: string) {
  return useQuery({
    queryKey: manageKeys.templateOptions(organizationId),
    queryFn: async () =>
      (
        await api.app.AppManagedActivityMetricsControllerTemplateVersionOptions({
          organizationId,
          page: 1,
          pageSize: 100,
        })
      ).data.items as AppActivityTemplateVersionOptionDto[],
    enabled: !!organizationId,
    retry: false,
  });
}

export function useTimePolicyOptions(organizationId: string, plannedFrom: string, plannedUntil: string) {
  return useQuery({
    queryKey: manageKeys.timePolicyOptions(organizationId, plannedFrom, plannedUntil),
    queryFn: async () =>
      (
        await api.app.AppManagedActivityTimePolicySelectionControllerOptions({
          organizationId,
          plannedFrom,
          plannedUntil,
          page: 1,
          pageSize: 100,
        })
      ).data.items as AppActivityTimePolicyOptionDto[],
    enabled: !!organizationId && !!plannedFrom && !!plannedUntil,
    retry: false,
  });
}

export function useContributionPolicyOptions(
  organizationId: string,
  plannedFrom: string,
  plannedUntil: string,
) {
  return useQuery({
    queryKey: manageKeys.contributionPolicyOptions(organizationId, plannedFrom, plannedUntil),
    queryFn: async () =>
      (
        await api.app.AppManagedActivityContributionPolicySelectionControllerOptions({
          organizationId,
          plannedFrom,
          plannedUntil,
          page: 1,
          pageSize: 100,
        })
      ).data.items as AppActivityContributionPolicyOptionDto[],
    enabled: !!organizationId && !!plannedFrom && !!plannedUntil,
    retry: false,
  });
}

export function useMetricSetOptions(organizationId: string) {
  return useQuery({
    queryKey: manageKeys.metricSetOptions(organizationId),
    queryFn: async () =>
      (
        await api.app.AppManagedActivityMetricsControllerMetricSetOptions({
          organizationId,
          page: 1,
          pageSize: 100,
        })
      ).data.items as AppActivityMetricSetOptionDto[],
    enabled: !!organizationId,
    retry: false,
  });
}

export function useResponsibilities(activityId: string | undefined) {
  return useQuery({
    queryKey: manageKeys.responsibilities(activityId ?? ''),
    queryFn: async () =>
      (await api.app.AppManagedActivityResponsibilitiesControllerList(activityId ?? '')).data,
    enabled: !!activityId,
  });
}

/** 可选协办人：到场者或活动组织成员；keyword 模糊匹配姓名 / 队员编号。 */
export function useCollaboratorOptions(activityId: string | undefined, keyword: string, enabled = true) {
  return useQuery({
    queryKey: manageKeys.collaboratorOptions(activityId ?? '', keyword),
    queryFn: async () =>
      (
        await api.app.AppManagedActivityResponsibilitiesControllerCollaboratorOptions(activityId ?? '', {
          q: keyword || undefined,
          page: 1,
          pageSize: 50,
        })
      ).data.items as AppCollaboratorOptionDto[],
    enabled: !!activityId && enabled,
    retry: false,
  });
}

/** 收尾工作台：成果指标与正式成果的事实（仅负责人 / 草稿发起人可读）。 */
export function useEndingWorkbench(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: manageKeys.endingWorkbench(activityId ?? ''),
    queryFn: async () =>
      (await api.app.AppManagedActivitiesControllerGetEndingWorkbench(activityId ?? '')).data,
    enabled: !!activityId && enabled,
    retry: false,
  });
}

/** 报名数（只取分页总数）；statusCode 省略为全部。读报名列表接口，不属于本域写操作。 */
export function useRegistrationCount(activityId: string | undefined, statusCode?: string, enabled = true) {
  return useQuery({
    queryKey: manageKeys.registrationCount(activityId ?? '', statusCode ?? 'all'),
    queryFn: async () =>
      (
        await api.app.AppManagedActivityRegistrationsControllerList(activityId ?? '', {
          page: 1,
          pageSize: 1,
          statusCode,
        })
      ).data.total,
    enabled: !!activityId && enabled,
    retry: false,
  });
}

/** 场次数（只取分页总数）。 */
export function useSessionCount(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: manageKeys.sessionCount(activityId ?? ''),
    queryFn: async () =>
      (await api.app.AppManagedActivitiesControllerListSessions(activityId ?? '', { page: 1, pageSize: 1 }))
        .data.total,
    enabled: !!activityId && enabled,
    retry: false,
  });
}

/** 写操作成功后刷新本域全部缓存。 */
export function useInvalidateManaged() {
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: manageKeys.all }), [queryClient]);
}

/**
 * 带 operationKey 的命令取键：
 * - 同一份意图（同样的表单内容）重试沿用同一个键，后端据此重放首次结果；
 * - 意图变了（内容改了、撤回后重新发起、换了操作）换新键，否则后端返回操作键冲突；
 * - 成功后 `reset()`，下次发起是新的意图。
 */
export function useCommandKey() {
  const { rotate } = useOperationKey();
  const last = useRef<{ intent: string; key: string } | null>(null);
  const next = useCallback(
    (intent: string) => {
      if (last.current?.intent === intent) return last.current.key;
      const value = rotate();
      last.current = { intent, key: value };
      return value;
    },
    [rotate],
  );
  const reset = useCallback(() => {
    last.current = null;
  }, []);
  return { next, reset };
}
