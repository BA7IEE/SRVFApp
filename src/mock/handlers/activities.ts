import type { AppActivityFeedbackDto, AppActivityFeedbackResponseDto } from '@/api/generated/app/types';
import {
  fail,
  findActivity,
  isFormalMember,
  pageOf,
  qStr,
  requireMember,
  route,
  type RouteContext,
  type RouteDef,
} from '../kit';
import { insuranceEligibility } from '../domain/qualification';
import { toActivityDetail, toAvailableItem, toDirectoryItem, toPublicPositions } from '../domain/projection';
import type { MockActivity, MockDb, MockMember } from '../types';

/**
 * 队员可见性（与后端 memberActivityVisibilityWhere 同口径）：
 * - 仅 published、未软删。
 * - 邀请制活动：本人须有 accepted 邀请，或未过期的 pending 邀请。
 * - 活动可见范围不按等级区分。演示库中的部门范围按实际归属和发起人判断。
 */
export function visibleTo(db: MockDb, activity: MockActivity, member: MockMember, now: Date): boolean {
  if (member.status !== 'ACTIVE' || activity.deletedAt || activity.statusCode !== 'published') return false;
  if (activity.visibilityCode === 'department') {
    return (
      member.organizationIds.includes(activity.organizationId) || member.id === activity.initiatorMemberId
    );
  }
  if (activity.visibilityCode !== 'invitation')
    return activity.visibilityCode === 'internal' || activity.visibilityCode === null;
  return db.invitations.some(
    (invitation) =>
      invitation.activityId === activity.id &&
      invitation.memberId === member.id &&
      (invitation.status === 'accepted' ||
        (invitation.status === 'pending' && Date.parse(invitation.expiresAt) > now.getTime())),
  );
}

const FEEDBACK_WINDOW_MS = 30 * 24 * 3600_000;

/**
 * 评价门槛（后端 activity-feedbacks.service.ts）：
 * 活动必须已完结（completed）且存在生效的结算闭环，否则 35030；
 * 窗口 = 闭环时间 + 30 天；资格 = 闭环对应的结算版本里本人结果为 present 且有服务时长入账。
 */
function feedbackGate(ctx: RouteContext, activity: MockActivity, member: MockMember) {
  const settlement = ctx.db.settlement[activity.id];
  const closure = settlement?.closure ?? null;
  if (activity.statusCode !== 'completed' || !closure || !settlement) throw fail.conflict('活动尚未完结，暂不能评价', 35030);
  const windowClosesAt = new Date(Date.parse(closure.closedAt) + FEEDBACK_WINDOW_MS).toISOString();
  const eligible = (settlement.items[closure.settlementVersionId] ?? []).some(
    (item) =>
      item.memberId === member.id &&
      item.decisionCode === 'determined' &&
      item.resultCode === 'present' &&
      (item.recognizedServiceHours ?? 0) > 0,
  );
  return { windowClosesAt, eligible };
}

function feedbackResponse(ctx: RouteContext, activity: MockActivity, member: MockMember): AppActivityFeedbackResponseDto {
  const { windowClosesAt, eligible } = feedbackGate(ctx, activity, member);
  const existing = ctx.db.feedback.find((item) => item.activityId === activity.id && item.memberId === member.id);
  const feedback: AppActivityFeedbackDto | null = existing
    ? {
        rating: existing.rating,
        comment: existing.comment,
        createdAt: existing.createdAt,
        updatedAt: existing.updatedAt,
        eligibilityCorrected: !eligible,
      }
    : null;
  return {
    // 运行时允许 null（生成类型未标可空，读取处请按 `feedback ?? null` 处理）。
    feedback: feedback as AppActivityFeedbackDto,
    canSubmit: ctx.now.getTime() <= Date.parse(windowClosesAt) && eligible,
    windowClosesAt,
  };
}

export const activityRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/activities', (ctx) => {
    // 内部活动目录：不要求公开报名、不按结束时刻收缩；按开始时间升序。
    const member = requireMember(ctx);
    const q = qStr(ctx.query, 'q')?.toLowerCase();
    const type = qStr(ctx.query, 'type');
    const date = qStr(ctx.query, 'date');
    const organization = qStr(ctx.query, 'organization');
    const dayStart = date ? Date.parse(`${date}T00:00:00.000Z`) : NaN;
    const items = ctx.db.activities
      .filter((activity) => visibleTo(ctx.db, activity, member, ctx.now))
      .filter((activity) => !type || activity.activityTypeCode === type)
      .filter((activity) => !organization || activity.organizationId === organization)
      .filter((activity) => Number.isNaN(dayStart) || (Date.parse(activity.startAt) < dayStart + 86_400_000 && Date.parse(activity.endAt) > dayStart))
      .filter((activity) => !q || activity.title.toLowerCase().includes(q))
      .sort(
        (a, b) =>
          Date.parse(a.startAt) - Date.parse(b.startAt) || Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id),
      );
    return pageOf(
      items.map((activity) => toDirectoryItem(activity, ctx.db, member)),
      ctx.query,
    );
  }),

  route('GET', '/api/app/v1/activities/available', (ctx) => {
    // 本人可见且公开报名、未过报名截止和活动结束时间的活动。报名资格另行核对。
    const member = requireMember(ctx);
    const items = ctx.db.activities
      .filter((activity) => visibleTo(ctx.db, activity, member, ctx.now))
      .filter((activity) => activity.isPublicRegistration && Date.parse(activity.endAt) >= ctx.now.getTime())
      .filter((activity) => !activity.registrationDeadline || Date.parse(activity.registrationDeadline) >= ctx.now.getTime())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return pageOf(
      items.map((activity) => toAvailableItem(activity, ctx.db, member)),
      ctx.query,
    );
  }),

  route('GET', '/api/app/v1/activities/:activityId/positions', (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    if (
      (activity.visibilityCode === 'invitation' && !isFormalMember(member)) ||
      !activity.isPublicRegistration ||
      !visibleTo(ctx.db, activity, member, ctx.now)
    )
      throw fail.notFound('活动不存在', 20001);
    return toPublicPositions(ctx.db, activity, member, ctx.now);
  }),

  route('GET', '/api/app/v1/activities/:id/registration-insurance', (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.id);
    if (!visibleTo(ctx.db, activity, member, ctx.now)) throw fail.notFound('活动不存在', 20001);
    return insuranceEligibility(ctx.db, member, activity);
  }),

  route('GET', '/api/app/v1/activities/:id', (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.id);
    if (!visibleTo(ctx.db, activity, member, ctx.now)) throw fail.notFound('活动不存在', 20001);
    return toActivityDetail(ctx.db, activity, member, ctx.now);
  }),

  route('GET', '/api/app/v1/my/activities/:activityId/feedback', (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    return feedbackResponse(ctx, activity, member);
  }),

  route('PUT', '/api/app/v1/my/activities/:activityId/feedback', (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    const { windowClosesAt, eligible } = feedbackGate(ctx, activity, member);
    if (ctx.now.getTime() > Date.parse(windowClosesAt)) throw fail.conflict('活动评价窗口已关闭', 35031);
    if (!eligible) throw fail.conflict('仅有审核通过到场记录的队员可以评价', 35032);
    const rating = Number(ctx.body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw fail.badRequest('评分需为 1–5 的整数');
    const comment = ctx.body.comment == null ? null : String(ctx.body.comment).trim().slice(0, 500);
    const existing = ctx.db.feedback.find((item) => item.activityId === activity.id && item.memberId === member.id);
    if (existing) {
      existing.rating = rating;
      existing.comment = comment;
      existing.updatedAt = ctx.now.toISOString();
    } else {
      ctx.db.feedback.push({
        activityId: activity.id,
        memberId: member.id,
        rating,
        comment,
        createdAt: ctx.now.toISOString(),
        updatedAt: ctx.now.toISOString(),
        eligibilityCorrected: false,
      });
    }
    return feedbackResponse(ctx, activity, member);
  }),
];
