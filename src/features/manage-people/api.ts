import { managedDetailReader } from '@/features/manage/api';
import { useManagementScope } from '@/features/manage/managed-access';
import { immediateWrite, isUncertainSave, usePreparationReceipts } from './preparation-receipts';
import { onsiteKeys } from './onsite-api';
import { useCallback, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import type {
  AppActivityAllocationBatchDto,
  AppActivityInvitationDto,
  AppRegistrationMemberOptionDto,
  AppManagedActivitySessionDto,
  AppManagedActivitySessionPositionDto,
  AppManagedRegistrationDto,
  AppManagedRegistrationListItemDto,
  CommitAppManagedActivityAllocationBatchDto,
  CreateAppManagedActivityInvitationDto,
  CreateAppManagedActivityOnsiteParticipationDto,
  CreateAppManagedActivityVisitorDto,
  PrepareAppManagedActivityAllocationBatchDto,
  VoidAppManagedActivityAllocationBatchDto,
} from '@/api/generated/app/types';
import { isResultUnknown } from '@/api/errors';
import { withSignal } from '@/api/transport';
import { flattenPages, useAppMutation, useInfiniteList } from '@/lib/query';
import { asText } from '@/lib/nullable';
import { toast } from '@/ui/Toast';

/**
 * 管理端·人员与分配的查询键与 hooks：报名审核、邀请、访客、分配批次、现场补录。
 * 键统一以 ['manage', 'people', activityId, ...] 开头。
 */

const PAGE_SIZE = 20;
const LOOKUP_PAGE_SIZE = 100;

export const REGISTRATION_STATUS_CODES = ['pending', 'pass', 'reject', 'cancelled', 'waitlisted'] as const;
export type RegistrationStatusCode = (typeof REGISTRATION_STATUS_CODES)[number];

export const managePeopleKeys = {
  root: (activityId: string) => ['manage', 'people', activityId] as const,
  registrations: (activityId: string, statusCode?: string) =>
    ['manage', 'people', activityId, 'registrations', statusCode ?? 'all'] as const,
  registrationCounts: (activityId: string) =>
    ['manage', 'people', activityId, 'registration-counts'] as const,
  registrationDirectory: (activityId: string) =>
    ['manage', 'people', activityId, 'registration-directory'] as const,
  invitations: (activityId: string) => ['manage', 'people', activityId, 'invitations'] as const,
  visitors: (activityId: string) => ['manage', 'people', activityId, 'visitors'] as const,
  batch: (activityId: string, batchId: string) =>
    ['manage', 'people', activityId, 'allocation-batches', batchId] as const,
  sessions: (activityId: string) => ['manage', 'people', activityId, 'sessions'] as const,
  sessionPositions: (activityId: string, sessionId: string) =>
    ['manage', 'people', activityId, 'session-positions', sessionId] as const,
  activity: (activityId: string) => ['manage', 'people', activityId, 'activity'] as const,
  memberOptions: (activityId: string) =>
    ['manage', 'people', activityId, 'member-options'] as const,
};

/** 写操作失败且没收到回执：结果未知，提示核对而不是重试。 */
export const RESULT_UNKNOWN_HINT = '没有收到处理结果，操作可能已经生效。请刷新核对后再操作。';

function errorHint(error: unknown): string | undefined {
  return isResultUnknown(error) ? RESULT_UNKNOWN_HINT : undefined;
}

function useInvalidation(activityId: string, keepMemberOptions = false) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    // 邀请、访客和补录不会扩大候选范围，避免每次提交重拉所有已查过的页。
    void queryClient.invalidateQueries({
      queryKey: managePeopleKeys.root(activityId),
      predicate: (query) => !keepMemberOptions || query.queryKey[3] !== 'member-options',
    });
    // 报名与参与身份变了，队员视角的活动详情、名额与我的报名也要跟着刷新。
    void queryClient.invalidateQueries({ queryKey: ['activities'] });
  }, [activityId, keepMemberOptions, queryClient]);
}

// ───────────────────────── 活动结构 ─────────────────────────

/** 我管理的活动详情：录取方式、标题、状态。 */
export function useManagedActivity(activityId: string | undefined) {
  const viewer = useManagementScope();
  return useQuery({
    queryKey: [...managePeopleKeys.activity(activityId ?? ''), viewer.key],
    queryFn: managedDetailReader(activityId ?? '', viewer),
    enabled: !!activityId,
    gcTime: 0,
  });
}

/** 场次和岗位需要完整列表；每页继续使用同一个取消信号。 */
async function loadLookupPages<T>(
  fetchPage: (page: number) => Promise<{ data: { items: T[]; total: number; pageSize: number } }>,
): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; ; page += 1) {
    const { data } = await fetchPage(page);
    items.push(...data.items);
    if (data.items.length === 0 || page * data.pageSize >= data.total) return items;
  }
}

/** 可选择的场次列表。 */
export function useManagedSessions(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: managePeopleKeys.sessions(activityId ?? ''),
    queryFn: async ({ signal }) =>
      loadLookupPages<AppManagedActivitySessionDto>((page) =>
        withSignal(signal, () =>
          api.app.AppManagedActivitiesControllerListSessions(activityId ?? '', {
            page,
            pageSize: LOOKUP_PAGE_SIZE,
          }),
        ),
      ),
    enabled: enabled && !!activityId,
  });
}

/** 某场次的岗位列表。 */
export function useManagedSessionPositions(
  activityId: string | undefined,
  sessionId: string | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: managePeopleKeys.sessionPositions(activityId ?? '', sessionId ?? ''),
    queryFn: async ({ signal }) =>
      loadLookupPages<AppManagedActivitySessionPositionDto>((page) =>
        withSignal(signal, () =>
          api.app.AppManagedActivitiesControllerListSessionPositions(activityId ?? '', sessionId ?? '', {
            page,
            pageSize: LOOKUP_PAGE_SIZE,
          }),
        ),
      ),
    enabled: enabled && !!activityId && !!sessionId,
  });
}

/** 候选接口仅支持分页。按需加载，用同一份姓名和编号供选人和邀请列表查询。 */
export function useMemberOptions(activityId: string | undefined) {
  const query = useInfiniteList<AppRegistrationMemberOptionDto>(
    managePeopleKeys.memberOptions(activityId ?? ''),
    (page) =>
      api.app.AppManagedActivityGuestsControllerListRegistrationMemberOptions(
        activityId ?? '', { page, pageSize: LOOKUP_PAGE_SIZE },
      ).then((response) => response.data),
    !!activityId,
    { gcTime: 0 },
  );
  const pages = query.data?.pages;
  const data = useMemo(() => {
    const byId = new Map(flattenPages(pages).map((member) => [member.id, member]));
    return Array.from(byId.values());
  }, [pages]);
  return { ...query, data, total: pages?.at(-1)?.total ?? 0 };
}

// ───────────────────────── 报名与审核 ─────────────────────────

/** 报名列表（可按状态过滤，无限加载）。 */
export function useManagedRegistrations(activityId: string | undefined, statusCode?: string) {
  return useInfiniteList(
    managePeopleKeys.registrations(activityId ?? '', statusCode),
    (page) =>
      api.app
        .AppManagedActivityRegistrationsControllerList(activityId ?? '', {
          page,
          pageSize: PAGE_SIZE,
          statusCode,
        })
        .then((r) => r.data),
    !!activityId,
  );
}

/** 各状态的报名条数（每个状态只取 total）。 */
export function useRegistrationCounts(activityId: string | undefined) {
  return useQuery({
    queryKey: managePeopleKeys.registrationCounts(activityId ?? ''),
    queryFn: async ({ signal }) => {
      const totals = await Promise.all(
        REGISTRATION_STATUS_CODES.map(async (statusCode) => {
          const result = await withSignal(signal, () =>
            api.app.AppManagedActivityRegistrationsControllerList(activityId ?? '', {
              page: 1,
              pageSize: 1,
              statusCode,
            }),
          );
          return [statusCode, result.data.total] as const;
        }),
      );
      return Object.fromEntries(totals) as Record<RegistrationStatusCode, number>;
    },
    enabled: !!activityId,
  });
}

const DIRECTORY_MAX_PAGES = 5;

export interface DirectoryEntry {
  label: string;
  statusCode: string;
}

/**
 * 报名 id → 队员标签的对照表。分配候选只带报名 id，展示姓名时用它查。
 * 逐页拉取（每页 100 条，最多 5 页）；超过范围时查不到的条目由调用方显示 id 片段。
 */
export function useRegistrationDirectory(activityId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: managePeopleKeys.registrationDirectory(activityId ?? ''),
    queryFn: async ({ signal }) => {
      const directory = new Map<string, DirectoryEntry>();
      let done = false;
      for (let page = 1; !done && page <= DIRECTORY_MAX_PAGES; page += 1) {
        const result = await withSignal(signal, () =>
          api.app.AppManagedActivityRegistrationsControllerList(activityId ?? '', {
            page,
            pageSize: LOOKUP_PAGE_SIZE,
          }),
        );
        for (const item of result.data.items as AppManagedRegistrationListItemDto[]) {
          directory.set(item.registrationId, {
            label: item.member.label ?? item.member.realName ?? item.member.memberNo ?? '队员信息暂不可用',
            statusCode: item.statusCode,
          });
        }
        done = page * LOOKUP_PAGE_SIZE >= result.data.total;
      }
      return directory;
    },
    enabled: enabled && !!activityId,
  });
}

type ReviewedHandler = (registration: AppManagedRegistrationDto) => void;

/** 通过报名。 */
export function useApproveRegistration(activityId: string, onReviewed?: ReviewedHandler, showErrorToast = true, showSuccessToast = true) {
  const invalidate = useInvalidation(activityId);
  return useAppMutation({
    showErrorToast,
    mutationFn: ({ registrationId, reviewNote }: { registrationId: string; reviewNote?: string }) =>
      api.app
        .AppManagedActivityRegistrationsControllerApprove(activityId, registrationId, { reviewNote })
        .then((r) => r.data),
    successMessage: showSuccessToast ? '报名已通过' : undefined,
    onSuccess: (registration) => {
      onReviewed?.(registration);
      invalidate();
    },
  });
}

/** 拒绝报名（必须给理由）。 */
export function useRejectRegistration(activityId: string, onReviewed?: ReviewedHandler, showErrorToast = true, showSuccessToast = true) {
  const invalidate = useInvalidation(activityId);
  return useAppMutation({
    showErrorToast,
    mutationFn: ({ registrationId, reviewNote }: { registrationId: string; reviewNote: string }) =>
      api.app
        .AppManagedActivityRegistrationsControllerReject(activityId, registrationId, { reviewNote })
        .then((r) => r.data),
    successMessage: showSuccessToast ? '报名已拒绝' : undefined,
    onSuccess: (registration) => {
      onReviewed?.(registration);
      invalidate();
    },
  });
}

/** 代取消报名。 */
export function useCancelRegistration(activityId: string, onReviewed?: ReviewedHandler, showErrorToast = true, showSuccessToast = true) {
  const invalidate = useInvalidation(activityId);
  return useAppMutation({
    showErrorToast,
    mutationFn: ({ registrationId, cancelReason }: { registrationId: string; cancelReason?: string }) =>
      api.app
        .AppManagedActivityRegistrationsControllerCancel(activityId, registrationId, { cancelReason })
        .then((r) => r.data),
    successMessage: showSuccessToast ? '报名已取消' : undefined,
    onSuccess: (registration) => {
      onReviewed?.(registration);
      invalidate();
    },
  });
}

/** 把已拒绝的报名重开为待审。 */
export function useReopenRegistration(activityId: string, onReviewed?: ReviewedHandler, showErrorToast = true, showSuccessToast = true) {
  const invalidate = useInvalidation(activityId);
  return useAppMutation({
    showErrorToast,
    mutationFn: (registrationId: string) =>
      api.app.AppManagedActivityRegistrationsControllerReopen(activityId, registrationId).then((r) => r.data),
    successMessage: showSuccessToast ? '已重开为待审' : undefined,
    onSuccess: (registration) => {
      onReviewed?.(registration);
      invalidate();
    },
  });
}

/** 批量通过 / 拒绝：逐条独立处理，结果里带成功与失败清单。 */
export function useBulkReviewRegistrations(activityId: string, action: 'approve' | 'reject') {
  const invalidate = useInvalidation(activityId);
  return useAppMutation({
    mutationFn: ({ ids, reviewNote }: { ids: string[]; reviewNote?: string }) =>
      (action === 'approve'
        ? api.app.AppManagedActivityRegistrationsControllerBulkApprove(activityId, { ids, reviewNote })
        : api.app.AppManagedActivityRegistrationsControllerBulkReject(activityId, { ids, reviewNote })
      ).then((r) => r.data),
    onSuccess: () => invalidate(),
  });
}

// ───────────────────────── 邀请 / 访客 ─────────────────────────

/** 邀请列表。 */
export function useInvitations(activityId: string | undefined, enabled = true) {
  return useInfiniteList(
    managePeopleKeys.invitations(activityId ?? ''),
    (page) =>
      api.app
        .AppManagedActivityGuestsControllerListInvitations(activityId ?? '', { page, pageSize: PAGE_SIZE })
        .then((r) => r.data),
    enabled && !!activityId,
  );
}

export interface InvitationAttempt {
  activityId: string;
  body: CreateAppManagedActivityInvitationDto;
  knownInvitationIds: readonly string[];
  identityVersion: number;
}

/** 创建定向邀请；响应丢失时核对邀请列表，不重新发送。 */
export function useCreateInvitation(activityId: string) {
  const invalidate = useInvalidation(activityId, true);
  const queryClient = useQueryClient();
  return useAppMutation({
    mutationFn: async ({ attempt, checkOnly }: { attempt: InvitationAttempt; checkOnly: boolean }) => {
      if (attempt.activityId !== activityId || attempt.identityVersion !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
      const { body, knownInvitationIds } = attempt;
      if (!checkOnly) {
        try {
          await api.app.AppManagedActivityGuestsControllerCreateInvitation(activityId, body);
          return 'submitted';
        } catch (error) {
          if (!isResultUnknown(error)) throw error;
        }
      }
      if (attempt.identityVersion !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
      try {
        const { data } = await api.app.AppManagedActivityGuestsControllerListInvitations(activityId, {
          page: 1,
          pageSize: PAGE_SIZE,
        });
        if (attempt.identityVersion !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
        const sessionId = asText(body.sessionId);
        const positionId = asText(body.positionId);
        const scope = positionId ? 'position' : sessionId ? 'session' : 'activity';
        const items: AppActivityInvitationDto[] = data.items;
        const found = items.filter((item) =>
          item.activityId === activityId && item.memberId === body.memberId && item.scope === scope &&
          asText(item.sessionId) === sessionId && asText(item.positionId) === positionId &&
          item.expiresAt === body.expiresAt && !knownInvitationIds.includes(item.invitationId),
        );
        queryClient.setQueryData(managePeopleKeys.invitations(activityId), { pages: [data], pageParams: [1] });
        if (found.length === 1) return 'observed';
      } catch (error) {
        if (error instanceof IdentityChangedError) throw error;
      }
      return 'unknown';
    },
    onSuccess: (result) => {
      if (result === 'submitted') {
        toast.success('邀请已发出');
        invalidate();
      } else if (result === 'observed') {
        toast.success('已在邀请列表找到对应记录');
      }
    },
  });
}

/** 撤回未过期的邀请。 */
export function useRevokeInvitation(activityId: string) {
  const invalidate = useInvalidation(activityId, true);
  return useAppMutation({
    mutationFn: ({ invitationId, reason }: { invitationId: string; reason: string }) =>
      api.app
        .AppManagedActivityGuestsControllerRevokeInvitation(activityId, invitationId, { reason })
        .then((r) => r.data),
    successMessage: '邀请已撤回',
    onSuccess: () => invalidate(),
  });
}

/** 访客列表。 */
export function useVisitors(activityId: string | undefined, enabled = true) {
  return useInfiniteList(
    managePeopleKeys.visitors(activityId ?? ''),
    (page) =>
      api.app
        .AppManagedActivityGuestsControllerListVisitors(activityId ?? '', { page, pageSize: PAGE_SIZE })
        .then((r) => r.data),
    enabled && !!activityId,
  );
}

/** 登记外部访客。 */
export function useCreateVisitor(activityId: string) {
  const invalidate = useInvalidation(activityId, true);
  return useAppMutation({
    mutationFn: (body: CreateAppManagedActivityVisitorDto) =>
      api.app.AppManagedActivityGuestsControllerCreateVisitor(activityId, body).then((r) => r.data),
    networkMode: 'always',
    retry: false,
    showErrorToast: false,
    onSuccess: () => invalidate(),
  });
}

// ───────────────────────── 分配批次 ─────────────────────────

/** 分配批次详情（候选与结果）。 */
export function useAllocationBatch(activityId: string | undefined, batchId: string | null) {
  return useQuery({
    queryKey: managePeopleKeys.batch(activityId ?? '', batchId ?? ''),
    queryFn: async ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityAllocationBatchesControllerGet(activityId ?? '', batchId ?? ''),
      ).then((r) => r.data),
    enabled: !!activityId && !!batchId,
  });
}

function useBatchReceipt(activityId: string, onReceipt: (batch: AppActivityAllocationBatchDto) => void) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidation(activityId);
  return useCallback(
    (batch: AppActivityAllocationBatchDto) => {
      queryClient.setQueryData(managePeopleKeys.batch(activityId, batch.batchId), batch);
      onReceipt(batch);
      invalidate();
    },
    [activityId, invalidate, onReceipt, queryClient],
  );
}

/** 冻结候选批次（prepare）。 */
export function usePrepareAllocationBatch(
  activityId: string,
  onReceipt: (batch: AppActivityAllocationBatchDto) => void,
) {
  const handle = useBatchReceipt(activityId, onReceipt);
  return useAppMutation({
    mutationFn: (body: PrepareAppManagedActivityAllocationBatchDto) =>
      api.app.AppManagedActivityAllocationBatchesControllerPrepare(activityId, body).then((r) => r.data),
    successMessage: '名单已锁定',
    onSuccess: (receipt) => handle(receipt.batch),
    onError: (error) => {
      const hint = errorHint(error);
      if (hint) toast.error('暂时无法确认名单是否锁定', hint);
    },
  });
}

/** 提交已冻结的批次（commit）。 */
export function useCommitAllocationBatch(
  activityId: string,
  onReceipt: (batch: AppActivityAllocationBatchDto) => void,
) {
  const handle = useBatchReceipt(activityId, onReceipt);
  return useAppMutation({
    mutationFn: ({ batchId, ...body }: CommitAppManagedActivityAllocationBatchDto & { batchId: string }) =>
      api.app
        .AppManagedActivityAllocationBatchesControllerCommit(activityId, batchId, body)
        .then((r) => r.data),
    successMessage: '分配结果已提交',
    onSuccess: (receipt) => handle(receipt.batch),
    onError: (error) => {
      const hint = errorHint(error);
      if (hint) toast.error('提交结果未知', hint);
    },
  });
}

/** 作废批次（void）。 */
export function useVoidAllocationBatch(
  activityId: string,
  onReceipt: (batch: AppActivityAllocationBatchDto) => void,
) {
  const handle = useBatchReceipt(activityId, onReceipt);
  return useAppMutation({
    mutationFn: ({ batchId, ...body }: VoidAppManagedActivityAllocationBatchDto & { batchId: string }) =>
      api.app
        .AppManagedActivityAllocationBatchesControllerVoid(activityId, batchId, body)
        .then((r) => r.data),
    successMessage: '批次已作废',
    onSuccess: (receipt) => handle(receipt.batch),
    onError: (error) => {
      const hint = errorHint(error);
      if (hint) toast.error('作废结果未知', hint);
    },
  });
}

/** 现场补录参与（直接落位并占用名额）。 */
export function useCreateOnsiteParticipation(activityId: string) {
  const receipts = usePreparationReceipts(activityId);
  const queryClient = useQueryClient();
  const invalidate = useInvalidation(activityId, true);
  return useAppMutation({
    ...immediateWrite,
    mutationKey: onsiteKeys.preparationWrite(activityId),
    mutationFn: (body: CreateAppManagedActivityOnsiteParticipationDto) =>
      receipts.track(body.sessionId, body.operationKey, () =>
        api.app.AppManagedActivityOnsiteParticipationsControllerCreate(activityId, body).then((r) => r.data),
      ),
    successMessage: '已补录并占用名额',
    onSuccess: () => {
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ['manage', 'onsite', activityId] });
      void queryClient.invalidateQueries({ queryKey: ['settlement', activityId] });
    },
    onError: (error) => {
      if (isUncertainSave(error)) {
        void queryClient.invalidateQueries({ queryKey: ['manage', 'onsite', activityId] });
        toast.error('补录结果未知', RESULT_UNKNOWN_HINT);
      }
    },
  });
}

// ───────────────────────── 本机记住的批次 ─────────────────────────
// 契约里没有「批次列表」接口，历史批次只能靠本机记住 id 再逐个读取。只存 id，不存任何凭证。

const REMEMBERED_LIMIT = 8;
const rememberKey = (activityId: string) => `srvf.manage.allocation-batches.${activityId}`;

export function readRememberedBatches(activityId: string): string[] {
  try {
    const raw = localStorage.getItem(rememberKey(activityId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function rememberBatch(activityId: string, batchId: string): string[] {
  const next = [batchId, ...readRememberedBatches(activityId).filter((item) => item !== batchId)].slice(
    0,
    REMEMBERED_LIMIT,
  );
  try {
    localStorage.setItem(rememberKey(activityId), JSON.stringify(next));
  } catch {
    /* 存储不可用时只在本次会话内保留 */
  }
  return next;
}

export type { AppManagedRegistrationListItemDto };
