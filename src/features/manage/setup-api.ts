import { useCallback, useRef } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import type {
  ActivityTemplateResolutionResponseDto,
  AppActivityContributionPolicyOptionDto,
  AppActivityContributionPolicySelectionResponseDto,
  AppActivityQualificationRulesDto,
  AppActivityTimePolicyOptionDto,
  AppActivityTimePolicySelectionResponseDto,
  AppCollaboratorOptionDto,
  AppManagedActivityDetailDto,
  AppManagedActivityPositionDto,
  AppManagedActivitySessionDto,
  AppManagedActivitySessionPositionDto,
  AppManagedRegistrationFormDto,
} from '@/api/generated/app/types';
import { withSignal } from '@/api/transport';
import { useOperationKey } from '@/lib/operation-key';
import { manageKeys } from './api';

/**
 * 管理端·活动设置的查询键与读 hook（场次、岗位、报名表单、资格规则、策略选择、模板解析）。
 * 写操作由页面用 `useAppMutation` 调生成客户端，成功后 `invalidateSetup`。
 * 键统一以 ['manage', 'setup', activityId, ...] 开头；活动详情与选项复用活动总览域的键，缓存互通。
 */
export const setupKeys = {
  all: ['manage', 'setup'] as const,
  sessions: (activityId: string) => ['manage', 'setup', activityId, 'sessions'] as const,
  positions: (activityId: string) => ['manage', 'setup', activityId, 'positions'] as const,
  sessionPositions: (activityId: string, sessionId: string) =>
    ['manage', 'setup', activityId, 'sessions', sessionId, 'positions'] as const,
  form: (activityId: string) => ['manage', 'setup', activityId, 'registration-form'] as const,
  rules: (activityId: string) => ['manage', 'setup', activityId, 'qualification-rules'] as const,
  timePolicy: (activityId: string) => ['manage', 'setup', activityId, 'time-policy'] as const,
  contributionPolicy: (activityId: string) => ['manage', 'setup', activityId, 'contribution-policy'] as const,
  template: (activityId: string) => ['manage', 'setup', activityId, 'template-resolution'] as const,
};

const PAGE_SIZE = 100;

interface PageLike<T> {
  items: T[];
  total: number;
}

/** 分页接口一次读全：先取第一页，再按总数补齐。 */
async function fetchAll<T>(fetchPage: (page: number) => Promise<PageLike<T>>): Promise<T[]> {
  const first = await fetchPage(1);
  const items = [...first.items];
  const pages = Math.ceil(first.total / PAGE_SIZE);
  for (let page = 2; page <= pages; page += 1) {
    items.push(...(await fetchPage(page)).items);
  }
  return items;
}

export function useSetupActivity(activityId: string | undefined) {
  return useQuery({
    queryKey: manageKeys.detail(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppManagedActivitiesControllerDetail(activityId ?? '')).then(
        (response) => response.data as AppManagedActivityDetailDto,
      ),
    enabled: !!activityId,
  });
}

export function useSetupSessions(activityId: string | undefined) {
  return useQuery({
    queryKey: setupKeys.sessions(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, async () =>
        fetchAll<AppManagedActivitySessionDto>(
          async (page) =>
            (
              await api.app.AppManagedActivitiesControllerListSessions(activityId ?? '', {
                page,
                pageSize: PAGE_SIZE,
              })
            ).data,
        ),
      ),
    enabled: !!activityId,
  });
}

export function useSetupPositions(activityId: string | undefined) {
  return useQuery({
    queryKey: setupKeys.positions(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () => api.app.AppManagedActivityPositionsControllerList(activityId ?? '')).then(
        (response) => response.data as AppManagedActivityPositionDto[],
      ),
    enabled: !!activityId,
  });
}

/** 每个场次的岗位各读一次；场次列表变化时自动重取。 */
export function useSetupSessionPositions(activityId: string | undefined, sessionIds: string[]) {
  return useQueries({
    queries: sessionIds.map((sessionId) => ({
      queryKey: setupKeys.sessionPositions(activityId ?? '', sessionId),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        withSignal(signal, async () =>
          fetchAll<AppManagedActivitySessionPositionDto>(
            async (page) =>
              (
                await api.app.AppManagedActivitiesControllerListSessionPositions(
                  activityId ?? '',
                  sessionId,
                  { page, pageSize: PAGE_SIZE },
                )
              ).data,
          ),
        ),
      enabled: !!activityId,
    })),
  });
}

export function useRegistrationForm(activityId: string | undefined) {
  return useQuery({
    queryKey: setupKeys.form(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerGetRegistrationForm(activityId ?? ''),
      ).then((response) => response.data as AppManagedRegistrationFormDto | null),
    enabled: !!activityId,
  });
}

export function useQualificationRules(activityId: string | undefined) {
  return useQuery({
    queryKey: setupKeys.rules(activityId ?? ''),
    // 同一组规则也能在编辑活动中改动，每次进入须取回最新版本。
    refetchOnMount: 'always',
    staleTime: 0,
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerGetQualificationRules(activityId ?? ''),
      ).then((response) => response.data as AppActivityQualificationRulesDto),
    enabled: !!activityId,
  });
}

export function useTimePolicyReadiness(activityId: string | undefined) {
  return useQuery({
    queryKey: [...setupKeys.all, activityId, 'time-policy-readiness'],
    queryFn: ({ signal }) => withSignal(signal, async () =>
      (await api.app.AppManagedActivityTimePolicySelectionControllerReadinessOf(activityId ?? '')).data,
    ),
    enabled: !!activityId,
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

export function useTimePolicySelection(activityId: string | undefined) {
  return useQuery({
    queryKey: setupKeys.timePolicy(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, async (): Promise<AppActivityTimePolicySelectionResponseDto> => {
        const first = (await api.app.AppManagedActivityTimePolicySelectionControllerGet(activityId ?? '', {
          page: 1,
          pageSize: PAGE_SIZE,
        })).data;
        if (first.items.length >= first.total) return first;
        // The template item can follow all position items. Read the rest from the same revision.
        const items = [...first.items];
        const lastPage = Math.ceil(first.total / PAGE_SIZE);
        for (let page = 2; page <= lastPage; page += 1) {
          const { data } = await api.app.AppManagedActivityTimePolicySelectionControllerGet(activityId ?? '', {
            page,
            pageSize: PAGE_SIZE,
            revision: first.revision,
          });
          items.push(...data.items);
        }
        return { ...first, items };
      }),
    enabled: !!activityId,
  });
}

export function useContributionPolicySelection(activityId: string | undefined, fresh = false) {
  return useQuery({
    queryKey: setupKeys.contributionPolicy(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityContributionPolicySelectionControllerGet(activityId ?? '', {
          page: 1,
          pageSize: PAGE_SIZE,
        }),
      ).then((response) => response.data as AppActivityContributionPolicySelectionResponseDto),
    enabled: !!activityId,
    ...(fresh ? { staleTime: 0, retry: false } : {}),
  });
}

export function useTemplateResolution(activityId: string | undefined) {
  return useQuery({
    queryKey: setupKeys.template(activityId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerTemplateResolution(activityId ?? ''),
      ).then((response) => response.data as ActivityTemplateResolutionResponseDto),
    enabled: !!activityId,
  });
}

/** 可新选的时长政策版本（活动总览域的路由；键与其一致）。 */
export function useTimePolicyOptions(
  organizationId: string | undefined,
  plannedFrom: string | undefined,
  plannedUntil: string | undefined,
) {
  return useQuery({
    queryKey: [
      'manage',
      'time-policy-options',
      organizationId ?? '',
      plannedFrom ?? '',
      plannedUntil ?? '',
    ] as const,
    queryFn: async () =>
      (
        await api.app.AppManagedActivityTimePolicySelectionControllerOptions({
          organizationId: organizationId ?? '',
          plannedFrom: plannedFrom ?? '',
          plannedUntil: plannedUntil ?? '',
          page: 1,
          pageSize: PAGE_SIZE,
        })
      ).data.items as AppActivityTimePolicyOptionDto[],
    enabled: !!organizationId && !!plannedFrom && !!plannedUntil,
    retry: false,
  });
}

/** 可新选的贡献政策版本（活动总览域的路由；键与其一致）。 */
export function useContributionPolicyOptions(
  organizationId: string | undefined,
  plannedFrom: string | undefined,
  plannedUntil: string | undefined,
) {
  return useQuery({
    queryKey: [
      'manage',
      'contribution-policy-options',
      organizationId ?? '',
      plannedFrom ?? '',
      plannedUntil ?? '',
    ] as const,
    queryFn: async () =>
      (
        await api.app.AppManagedActivityContributionPolicySelectionControllerOptions({
          organizationId: organizationId ?? '',
          plannedFrom: plannedFrom ?? '',
          plannedUntil: plannedUntil ?? '',
          page: 1,
          pageSize: PAGE_SIZE,
        })
      ).data.items as AppActivityContributionPolicyOptionDto[],
    enabled: !!organizationId && !!plannedFrom && !!plannedUntil,
    retry: false,
  });
}

/** 岗位负责人候选：到场者或活动组织成员（活动总览域的路由；键与其一致）。 */
export function useLeaderOptions(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['manage', 'collaborator-options', activityId ?? '', ''] as const,
    queryFn: async () =>
      (
        await api.app.AppManagedActivityResponsibilitiesControllerCollaboratorOptions(activityId ?? '', {
          page: 1,
          pageSize: 50,
        })
      ).data.items as AppCollaboratorOptionDto[],
    enabled: !!activityId && enabled,
    retry: false,
  });
}

/** 可选组织（用于资格规则的组织条件）。 */
export function useOrganizationOptions(enabled = true) {
  return useQuery({
    queryKey: ['manage', 'organization-options'] as const,
    queryFn: async () => (await api.app.AppManagedActivitiesControllerOrganizationOptions()).data,
    enabled,
    retry: false,
  });
}

/** 写操作成功后刷新活动设置的缓存（活动详情与选项由活动总览域自行刷新）。 */
export function useInvalidateSetup(activityId: string) {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    // 报名表、资格条件等子项的保存也可能改变详情和列表上的归档资格。
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: setupKeys.all }),
      queryClient.invalidateQueries({ queryKey: manageKeys.detail(activityId), exact: true }),
      queryClient.invalidateQueries({ queryKey: manageKeys.list() }),
    ]);
  }, [activityId, queryClient]);
}

/**
 * 带 operationKey 的命令取键（策略选择的增量保存）：
 * - 同一份意图重试沿用同一个键，后端据此重放首次回执；
 * - 意图变了（换了范围、政策或修订号）换新键，否则后端返回操作键冲突；
 * - 成功后 `reset()`，下次发起是新的意图。
 */
export function useSetupCommandKey() {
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
