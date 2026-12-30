import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { api } from '@/api/client';
import { ApiError, isApiError } from '@/api/errors';
import type {
  AppManagedActivityDetailDto as Detail,
  AppManagedActivityListItemDto as Item,
} from '@/api/generated/app/types';
import { withSignal } from '@/api/transport';
import { useMe } from '@/auth/session';
import { ACTIVITY_STATUS } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { assertReviewVersion, reviewKey } from './initial-review-record';

export function useManagementScope() {
  const me = useMe();
  const memberId = asText(me?.memberId)?.trim() ?? '';
  const version = authBridge.getIdentityVersion();
  return { userId: me?.userId, memberId, version, key: JSON.stringify([me?.userId, memberId, version]) };
}

type Scope = ReturnType<typeof useManagementScope>;

// 错单也要清除旧缓存，但和服务明确拒读不同，可以由本人重读原地址。
export class DraftMismatch extends ApiError {
  constructor() {
    super({ status: 404, code: 20001, message: '活动信息不一致，请重新核对。' });
  }
}

export function accessDenied(error: unknown) {
  return isApiError(error) && (error.isForbidden || error.isNotFound || error.isUnauthorized);
}

function assertCurrent(scope: Scope, signal?: AbortSignal) {
  signal?.throwIfAborted();
  if (scope.version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
}

export function ownDraft(data: Detail, memberId: string) {
  return data.activity.statusCode === 'draft' && !!memberId && data.initiator?.id === memberId;
}

export function awaitingReview(data: Detail) {
  return data.publishReview?.status === 'pending' || data.closure?.status === 'publish-review-pending';
}

/** 在返回给查询缓存前检查对象与发起人。负责人、协办和发布权限均不能证明稿件归属。 */
export async function readManagedDetail(id: string, scope: Scope, signal?: AbortSignal, confirm = false) {
  assertCurrent(scope, signal);
  const { data } = await withSignal(signal, () => confirm
    ? api.app.AppManagedActivitiesControllerDetail(id, { includeInitialDraftConfirmation: true })
    : api.app.AppManagedActivitiesControllerDetail(id));
  assertCurrent(scope, signal);
  if (!id || data?.activity?.id !== id) throw new DraftMismatch();
  if (
    !Object.hasOwn(ACTIVITY_STATUS, data.activity.statusCode) ||
    (data.activity.statusCode === 'draft' && !ownDraft(data, scope.memberId))
  ) {
    throw new ApiError({ status: 404, code: 20001, message: '找不到这场活动' });
  }
  assertReviewVersion(reviewKey(id, scope.userId, scope.memberId), data);
  return data;
}

export type ManagedItem = Item & {
  review?: Pick<Detail['publishReview'], 'status' | 'reviewNote' | 'emergencyDraft'>;
  closureStatus?: string;
};

type Row = { item: ManagedItem } | { notice: 'more' | 'retry' | 'lost-access' };
export type ManagedListStatus = 'draft' | 'archived' | undefined;
const DRAFT_CHECKS = 3;

/**
 * “我管理的活动”仅列发起人或在任人员，兼任时关系优先返回职责。
 * 仅对这部分草稿核对发起人。普通列表限制核对数，更多走服务端草稿分页。
 * 已取消、已归档的发布历史不在客户端契约中，由服务端在分页前按来源判权。
 */
export async function readManagedPage(
  page: number,
  statusCode: ManagedListStatus,
  scope: Scope,
  needsRecheck: (id: string) => boolean,
  signal?: AbortSignal,
) {
  assertCurrent(scope, signal);
  const pageSize = statusCode === 'draft' ? DRAFT_CHECKS : 20;
  const { data } = await withSignal(signal, () =>
    api.app.AppManagedActivitiesControllerList({
      page,
      pageSize,
      ...(statusCode ? { statusCode } : {}),
    }),
  );
  assertCurrent(scope, signal);
  const items: Row[] = [];
  let checks = 0;
  let formalChecks = 0;
  let incomplete = false;
  const seen = new Set<string>();
  for (const item of data.items) {
    if (
      !item.activityId ||
      !Object.hasOwn(ACTIVITY_STATUS, item.statusCode) ||
      seen.has(item.activityId) ||
      (statusCode && item.statusCode !== statusCode)
    )
      continue;
    seen.add(item.activityId);
    if (item.statusCode !== 'draft') {
      if (!needsRecheck(item.activityId)) {
        items.push({ item });
        continue;
      }
      // 已失权的正式活动不能仅凭旧列表重新出现。只核对仍然返回的冲突项。
      if (++formalChecks > DRAFT_CHECKS) {
        incomplete = true;
        continue;
      }
      try {
        const fresh = await readManagedDetail(item.activityId, scope, signal);
        const relationship = fresh.myResponsibility?.responsibilityType ??
          (scope.memberId && fresh.initiator?.id === scope.memberId ? 'initiator' : undefined);
        if (!relationship || fresh.activity.statusCode !== item.statusCode) continue;
        const { title, startAt, endAt } = fresh.activity;
        items.push({ item: { ...item, relationship, title, startAt, endAt,
          pendingRegistrations: fresh.counts.pendingRegistrations, closureStatus: fresh.closure.status } });
      } catch (error) {
        assertCurrent(scope, signal);
        if (isApiError(error) && error.isUnauthorized) throw error;
        if (!accessDenied(error)) incomplete = true;
      }
      continue;
    }
    if (!scope.memberId) continue;
    // 移交或失权后的列表可能暂时仍是旧关系，须以重新读到的本人详情为准。
    if (item.relationship === 'initiator' && !needsRecheck(item.activityId)) {
      items.push({ item });
      continue;
    }
    if (++checks > DRAFT_CHECKS) continue;
    try {
      const detail = await readManagedDetail(item.activityId, scope, signal);
      if (!ownDraft(detail, scope.memberId)) continue;
      const { title, startAt, endAt } = detail.activity;
      const { status, reviewNote, emergencyDraft } = detail.publishReview;
      items.push({
        item: {
          ...item,
          title,
          startAt,
          endAt,
          review: { status, reviewNote, emergencyDraft },
          closureStatus: awaitingReview(detail) ? 'publish-review-pending' : detail.closure.status,
        },
      });
    } catch (error) {
      assertCurrent(scope, signal);
      if (isApiError(error) && error.isUnauthorized) throw error;
      if (!accessDenied(error)) incomplete = true;
    }
  }
  if (checks > DRAFT_CHECKS) items.push({ notice: 'more' });
  if (incomplete) items.push({ notice: 'retry' });
  // 分页只需知道是否还有下一页，旧列表的原始总数可能包含不可见的稿件。
  const offset = data.page * data.pageSize;
  return { items, page: data.page, pageSize: data.pageSize, total: offset + Number(offset < data.total) };
}
