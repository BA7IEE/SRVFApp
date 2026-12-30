import { useCallback, useRef } from 'react';
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryFunctionContext,
} from '@tanstack/react-query';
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
import {
  accessDenied,
  DraftMismatch,
  readManagedDetail,
  readManagedPage,
  useManagementScope,
  type ManagedListStatus,
} from './managed-access';

/**
 * 管理端·活动本身的查询键与读 hook。
 * 写操作由页面用 `useAppMutation` 调生成客户端，成功后 `invalidateManaged`。
 * 键统一以 ['manage', ...] 开头。
 */
export const manageKeys = {
  all: ['manage'] as const,
  list: () => ['manage', 'activities'] as const,
  listPosition: (account: string) => ['manage', 'list-position', account] as const,
  recheck: (account: string, id: string) => ['manage', 'recheck', account, id] as const,
  transferNotice: (account: string) => ['manage', 'transfer-notice', account] as const,
  archived: () => ['manage', 'activities', 'archived'] as const,
  detail: (activityId: string) => ['manage', 'activity', activityId] as const,
  controlPlane: () => ['manage', 'control-plane'] as const,
  organizationOptions: () => ['manage', 'organization-options'] as const,
  activityTypeOptions: () => ['manage', 'activity-type-options'] as const,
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
};

export type TransferNotice = 'left' | 'unverified' | 'unknown' | 'draft' | 'draft-unknown';

type ManagedPages = InfiniteData<Awaited<ReturnType<typeof readManagedPage>>>;

type ManagementScope = ReturnType<typeof useManagementScope>;

// 有些子页以用户编号分区，另一些沿用会话键。清除本场资料时保留其他账号的独立分区。
function cachedActivity(key: readonly unknown[], scope: ManagementScope, id: string) {
  const [area, kind, activity, section] = key;
  if (area === 'settlement') return kind === id;
  if (area === 'effective') return kind === scope.key && activity === id;
  if (area === 'outcomes') {
    return activity === id || (Array.isArray(activity) && activity.includes(id) && section === scope.key);
  }
  if (area !== 'manage' || activity !== id) return false;
  switch (kind) {
    case 'onsite':
      if (key.length === 4) return section === scope.key;
      return ['roster', 'sessions', 'preparation', 'seal-summary', 'offline-packages'].includes(String(section))
        ? key.at(-1) === scope.userId
        : true;
    case 'people':
      return section !== 'activity' || key.at(-1) === scope.key;
    case 'setup':
      return true;
    case 'responsibilities':
    case 'ending-workbench':
      return section === scope.key;
    case 'registration-count':
      return key[4] === scope.key;
    case 'collaborator-options':
      return key.length === 4 || key.at(-1) === scope.key;
    default:
      return false;
  }
}

function discardManagedRows(client: QueryClient, scope: ManagementScope, id?: string) {
  const account = scope.key;
  client.removeQueries({ queryKey: manageKeys.listPosition(account) });
  if (id) {
    client.setQueryData(manageKeys.recheck(account, id), true);
    client.removeQueries({
      type: 'inactive',
      predicate: ({ queryKey }) => cachedActivity(queryKey, scope, id),
    });
  }
  client.setQueriesData<ManagedPages>(
    { queryKey: manageKeys.list(), predicate: (query) => query.queryKey.at(-1) === account },
    (data) => {
      if (
        !data ||
        (id &&
          !data.pages.some((page) => page.items.some((row) => 'item' in row && row.item.activityId === id)))
      )
        return;
      return {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          items: id
            ? page.items.map((row) =>
                'item' in row && row.item.activityId === id ? { notice: 'lost-access' as const } : row,
              )
            : [],
        })),
      };
    },
  );
}

/** 移交后即使回执不明也先收起原内容。取消旧读取，防止它把标题和审核意见写回。 */
export async function releaseManagedActivity(client: QueryClient, scope: ManagementScope, id: string, role: 'owner' | 'initiator') {
  const account = scope.key;
  const lists = {
    queryKey: manageKeys.list(),
    predicate: (query: { queryKey: readonly unknown[] }) => query.queryKey.at(-1) === account,
  };
  const detail = { queryKey: [...manageKeys.detail(id), account], exact: true };
  await Promise.all([client.cancelQueries(lists), client.cancelQueries(detail)]);
  discardManagedRows(client, scope, id);
  if (role === 'initiator') {
    client.removeQueries(detail);
    client.removeQueries({ queryKey: [...manageKeys.responsibilities(id), account] });
    client.removeQueries({ queryKey: ['manage', 'collaborator-options', id], predicate: lists.predicate });
    return;
  }
  // 丢弃旧数据，保留读取次数。列表可能先查过地点，重置次数会让本页误以为从未重读。
  client.getQueryCache().find(detail)?.setState({ data: undefined, status: 'pending' });
  await client.refetchQueries({ ...detail, type: 'active' });
  return client.getQueryState<Awaited<ReturnType<typeof readManagedDetail>>>(detail.queryKey);
}

export function useManagedActivities(status?: ManagedListStatus, enabled = true) {
  const client = useQueryClient();
  const scope = useManagementScope();
  return useInfiniteList(
    [...manageKeys.list(), status ?? 'active', scope.key],
    async (page, signal) => {
      try {
        return await readManagedPage(
          page,
          status,
          scope,
          (id) => client.getQueryData(manageKeys.recheck(scope.key, id)) === true,
          signal,
        );
      } catch (error) {
        if (!signal?.aborted && accessDenied(error)) discardManagedRows(client, scope);
        throw error;
      }
    },
    enabled,
  );
}

export function managedDetailReader(activityId: string, scope: ReturnType<typeof useManagementScope>) {
  return async ({ signal, client, queryKey }: QueryFunctionContext) => {
    try {
      const before = client.getQueryData<Awaited<ReturnType<typeof readManagedDetail>>>(queryKey);
      const next = await readManagedDetail(activityId, scope, signal);
      // 列表补读和详情可能读到同版本的不同承办部门。正常保存产生的新版本可重新核对。
      if (
        before?.activity.statusCode === 'draft' && next.activity.statusCode === 'draft' &&
        before.activity.workflowRevision === next.activity.workflowRevision &&
        before.activity.updatedAt === next.activity.updatedAt &&
        before.activity.organizationId !== next.activity.organizationId
      ) throw new DraftMismatch();
      return next;
    } catch (error) {
      if (!signal.aborted && accessDenied(error)) {
        // 重新判权失败时，查询库默认仍保留上一次成功的数据。清空数据，保留本次拒绝与错误处理。
        const current = client.getQueryCache().find({ queryKey, exact: true });
        if (current?.state.data) current.setState({ data: undefined, status: 'pending' });
        discardManagedRows(client, scope, activityId);
      }
      throw error;
    }
  };
}

export function managedActivityQuery(activityId: string, scope: ReturnType<typeof useManagementScope>) {
  return queryOptions({
    queryKey: [...manageKeys.detail(activityId), scope.key],
    queryFn: managedDetailReader(activityId, scope),
    gcTime: 0,
    retry: false,
  });
}

export function useManagedActivity(activityId: string | undefined, refreshOnEntry = false) {
  const scope = useManagementScope();
  return useQuery({
    ...managedActivityQuery(activityId ?? '', scope),
    enabled: !!activityId,
    ...(refreshOnEntry ? { staleTime: 0 } : {}),
  });
}

/** 新建活动是否可用：mode / creationAvailability。 */
export function useControlPlane(enabled = true) {
  return useQuery({
    queryKey: manageKeys.controlPlane(),
    enabled,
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

export function useActivityTypeOptions(enabled = true) {
  return useQuery({
    queryKey: manageKeys.activityTypeOptions(),
    queryFn: ({ signal }) =>
      withSignal(signal, () => api.app.AppActivityAuthoringOptionsControllerListActivityTypes()).then(
        ({ data }) => data,
      ),
    enabled,
    retry: false,
  });
}

export function useTemplateVersionOptions(organizationId: string) {
  return useQuery({
    queryKey: manageKeys.templateOptions(organizationId),
    queryFn: async ({ signal }) => {
      const items: AppActivityTemplateVersionOptionDto[] = [];
      let page = 1;
      const seen = new Set<string>();
      while (!signal.aborted) {
        const { data } = await api.app.AppManagedActivityMetricsControllerTemplateVersionOptions({
          organizationId,
          page,
          pageSize: 100,
        });
        const rows: AppActivityTemplateVersionOptionDto[] = data.items;
        const previous = items.length;
        for (const item of rows) {
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          items.push(item);
        }
        if (items.length === previous || page * data.pageSize >= data.total) break;
        page++;
      }
      return items;
    },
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
  const { enabled, revision, account } = useOverviewRead(activityId, !!activityId);
  return useQuery({
    queryKey: [...manageKeys.responsibilities(activityId ?? ''), account, revision],
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const { data } = await withSignal(signal, () =>
        api.app.AppManagedActivityResponsibilitiesControllerList(activityId ?? ''),
      );
      if (data.activityId !== activityId) throw new Error('未能核对本场活动的责任关系，请刷新重试。');
      return data;
    },
    enabled,
  });
}

/** 可选协办人：到场者或活动组织成员；keyword 模糊匹配姓名 / 队员编号。 */
export function useCollaboratorOptions(activityId: string | undefined, keyword: string, allowed = true) {
  const { enabled, revision, account } = useOverviewRead(activityId, allowed);
  return useQuery({
    queryKey: [...manageKeys.collaboratorOptions(activityId ?? '', keyword), revision, account],
    gcTime: 0,
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityResponsibilitiesControllerCollaboratorOptions(activityId ?? '', {
          q: keyword || undefined,
          page: 1,
          pageSize: 50,
        }),
      ).then(({ data }) => data.items as AppCollaboratorOptionDto[]),
    enabled,
    retry: false,
  });
}

// 整组刷新会在 React 再次渲染前同时触发子查询。先等本次详情确认读取范围。
function useOverviewRead(activityId: string | undefined, allowed: boolean) {
  const client = useQueryClient();
  const account = useManagementScope().key;
  const detailKey = [...manageKeys.detail(activityId ?? ''), account];
  // 即使两次详情内容相同、刷新快到没有渲染 loading，读数也要跟随新一次判权。
  const revision = client.getQueryState(detailKey)?.dataUpdateCount;
  const enabled = () => {
    if (!activityId || !allowed) return false;
    const current = client.getQueryState(detailKey);
    return (
      current?.status === 'success' &&
      !current.isInvalidated &&
      current.fetchStatus === 'idle' &&
      current.dataUpdateCount === revision
    );
  };
  return { enabled, revision, account };
}

export function useEndingWorkbench(activityId: string | undefined, allowed: boolean) {
  const { enabled, revision, account } = useOverviewRead(activityId, allowed);
  return useQuery({
    queryKey: [...manageKeys.endingWorkbench(activityId ?? ''), account, revision],
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerGetEndingWorkbench(activityId ?? ''),
      ).then((response) => response.data),
    enabled,
    gcTime: 0,
    retry: false,
  });
}

/** 报名数（只取分页总数）；statusCode 省略为全部。读报名列表接口，不属于本域写操作。 */
export function useRegistrationCount(activityId: string | undefined, allowed: boolean, statusCode?: string) {
  const { enabled, revision, account } = useOverviewRead(activityId, allowed);
  return useQuery({
    queryKey: [...manageKeys.registrationCount(activityId ?? '', statusCode ?? 'all'), account, revision],
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityRegistrationsControllerList(activityId ?? '', {
          page: 1,
          pageSize: 1,
          statusCode,
        }),
      ).then((response) => response.data.total),
    enabled,
    gcTime: 0,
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
