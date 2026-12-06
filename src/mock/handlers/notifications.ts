import type {
  MarkNotificationReadResponseDto,
  NotificationReadDetailDto,
  NotificationReadListItemDto,
  NotificationUnreadCountDto,
  WechatQuotaItemDto,
  WechatSubscriptionAckResponseDto,
  WechatSubscriptionStatusResponseDto,
} from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import {
  fail,
  isFormalMember,
  pageOf,
  qList,
  requireMember,
  route,
  type RouteContext,
  type RouteDef,
} from '../kit';
import type { MockMember, MockNotification } from '../types';

/**
 * 会员通知（站内信）读取面。
 *
 * 可见性复用内容模块的 4 档（通知不写 public）：
 *   member（全部队员）/ formal_member（正式队员）/ department（任职部门）/ management（管理层）。
 * 定向通知（targetMemberId 非空）只有本人可见，与可见档无关——他人一律 31001，防枚举。
 * 内容模块的同一套判定在 handlers/contents.ts；两处刻意不共享代码，保持 handler 只导出路由。
 */

const TEMPLATE_IDS_MAX = 10;
const TEMPLATE_ID_MAX = 128;
const QUOTA_CAP = 5;

function isManagement(ctx: RouteContext): boolean {
  return ctx.user?.role === 'SUPER_ADMIN' || ctx.user?.role === 'ADMIN';
}

function canSee(ctx: RouteContext, member: MockMember, row: MockNotification): boolean {
  if (row.targetMemberId !== null) return row.targetMemberId === member.id;
  switch (row.visibilityCode) {
    case 'member':
      return true;
    case 'formal_member':
      return isFormalMember(member);
    case 'department':
      return (row.visibleOrganizationIds ?? []).some((id) => member.organizationIds.includes(id));
    case 'management':
      return isManagement(ctx);
    default:
      // 未知可见档：看不到不该看的。
      return false;
  }
}

function visibleFeed(ctx: RouteContext, member: MockMember): MockNotification[] {
  return ctx.db.notifications
    .filter((row) => canSee(ctx, member, row))
    .sort(
      (left, right) =>
        Number(right.pinned) - Number(left.pinned) ||
        Date.parse(right.publishedAt) - Date.parse(left.publishedAt) ||
        Date.parse(right.createdAt) - Date.parse(left.createdAt),
    );
}

function readIds(ctx: RouteContext): Set<string> {
  return new Set(ctx.db.notificationReads[ctx.user?.id ?? ''] ?? []);
}

function findVisible(ctx: RouteContext, member: MockMember, id: string): MockNotification {
  const row = ctx.db.notifications.find((candidate) => candidate.id === id);
  if (!row || !canSee(ctx, member, row)) throw fail.notFound('通知不存在', 31001);
  return row;
}

function uniqueTemplateIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw fail.badRequest('至少一个模板 ID');
  if (value.some((id) => typeof id !== 'string' || id.length === 0 || id.length > TEMPLATE_ID_MAX)) {
    throw fail.badRequest('模板 ID 不正确');
  }
  const unique = [...new Set(value as string[])];
  if (unique.length > TEMPLATE_IDS_MAX) throw fail.badRequest(`模板 ID 最多 ${TEMPLATE_IDS_MAX} 个`);
  return unique;
}

function quotasOf(ctx: RouteContext, member: MockMember): Record<string, number> {
  const store = (ctx.db.wechatSubscriptionQuotas ??= {});
  return (store[member.id] ??= {});
}

export const notificationRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/notifications', (ctx) => {
    const member = requireMember(ctx);
    const reads = readIds(ctx);
    const items = visibleFeed(ctx, member).map((row): NotificationReadListItemDto => ({
      id: row.id,
      title: row.title,
      notificationTypeCode: row.notificationTypeCode,
      pinned: row.pinned,
      read: reads.has(row.id),
      publishedAt: toNullable(row.publishedAt),
      createdAt: row.createdAt,
    }));
    return pageOf(items, ctx.query);
  }),

  route('GET', '/api/app/v1/notifications/unread-count', (ctx): NotificationUnreadCountDto => {
    const member = requireMember(ctx);
    const reads = readIds(ctx);
    return { unreadCount: visibleFeed(ctx, member).filter((row) => !reads.has(row.id)).length };
  }),

  route(
    'GET',
    '/api/app/v1/notifications/subscriptions/status',
    (ctx): WechatSubscriptionStatusResponseDto => {
      const member = requireMember(ctx);
      const templateIds = uniqueTemplateIds(qList(ctx.query, 'templateIds'));
      const quotas = ctx.db.wechatSubscriptionQuotas?.[member.id] ?? {};
      return {
        quotas: templateIds.map((templateId): WechatQuotaItemDto => ({
          templateId,
          availableCount: quotas[templateId] ?? 0,
        })),
      };
    },
  ),

  route('POST', '/api/app/v1/notifications/subscriptions/ack', (ctx): WechatSubscriptionAckResponseDto => {
    const member = requireMember(ctx);
    const templateIds = uniqueTemplateIds(ctx.body.templateIds);
    const quotas = quotasOf(ctx, member);
    // 每次真实授权 +1，封顶 QUOTA_CAP；同请求内的重复模板视为一次授权。
    for (const templateId of templateIds) {
      quotas[templateId] = Math.min(QUOTA_CAP, (quotas[templateId] ?? 0) + 1);
    }
    return {
      quotas: templateIds.map((templateId): WechatQuotaItemDto => ({
        templateId,
        availableCount: quotas[templateId] ?? 0,
      })),
    };
  }),

  route('GET', '/api/app/v1/notifications/:id', (ctx): NotificationReadDetailDto => {
    const member = requireMember(ctx);
    const row = findVisible(ctx, member, ctx.params.id);
    return {
      id: row.id,
      title: row.title,
      body: row.body,
      notificationTypeCode: row.notificationTypeCode,
      visibilityCode: row.visibilityCode,
      pinned: row.pinned,
      read: readIds(ctx).has(row.id),
      publishedAt: toNullable(row.publishedAt),
      createdAt: row.createdAt,
    };
  }),

  route('POST', '/api/app/v1/notifications/:id/read', (ctx): MarkNotificationReadResponseDto => {
    const member = requireMember(ctx);
    const row = findVisible(ctx, member, ctx.params.id);
    // 幂等：已读过就是空操作。
    const reads = (ctx.db.notificationReads[ctx.user?.id ?? ''] ??= []);
    if (!reads.includes(row.id)) reads.push(row.id);
    return { read: true };
  }),
];
