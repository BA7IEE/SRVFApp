import { checkoutDeadline } from '../domain/attendance-preparation';
import QRCode from 'qrcode';
import type { AppActivityPunchReceiptDto, AppActivityPunchStateDto } from '@/api/generated/app/types';
import { decodeTokenPayload, fail, findActivity, hash, mockToken, rawRoute, requireMember, requiredString, route, type RawRouteDef, type RouteContext, type RouteDef } from '../kit';
import {
  assertCheckOutDelay,
  assertPunchWindow,
  checkOutAllowedAt,
  evaluateGeo,
  isSamePunchRequest,
  nextActionOf,
  receiptOf,
  recordPunch,
  type PunchAction,
} from '../domain/punch';
import { buildSegments } from '../domain/segments';

/**
 * 本人可打卡的活动状态：published 或 terminated（终止的活动只允许签退）。
 * 错误码照后端：活动状态不对 20030，场次不存在 40000，没有参与身份 22076。
 */
function punchableActivity(ctx: RouteContext) {
  const activity = findActivity(ctx.db, ctx.params.activityId);
  if (activity.statusCode !== 'published' && activity.statusCode !== 'terminated') {
    throw fail.conflict('活动当前状态不允许此操作', 20030);
  }
  const session = ctx.db.sessions.find(
    (candidate) => candidate.id === ctx.params.sessionId && candidate.activityId === activity.id && !candidate.deletedAt,
  );
  if (!session) throw fail.badRequest('场次不存在');
  const participation = ctx.db.participations.find(
    (candidate) =>
      candidate.activityId === activity.id &&
      candidate.sessionId === session.id &&
      candidate.memberId === requireMember(ctx).id &&
      candidate.statusCode === 'active',
  );
  if (!participation) throw fail.badRequest('关联报名必须属于该活动与该队员且已审核通过', 22076);
  return { activity, session, participation };
}

function validateQrToken(ctx: RouteContext, activityId: string, sessionId: string, action: PunchAction, token: string): void {
  // 顺序与错误码照后端 selfPunch：令牌 → 动作 → 归属 → 凭证状态 → 版本 → 动作 → 摘要 → 有效期。
  const payload = decodeTokenPayload(token);
  if (!payload || payload.v !== 1) throw fail.notFound('二维码凭证不存在或无效', 22084);
  if (payload.actionCode !== action) throw fail.conflict('二维码动作与当前打卡动作不匹配', 22086);
  if (payload.activityId !== activityId || payload.sessionId !== sessionId) throw fail.notFound('二维码凭证不存在或无效', 22084);
  const credential = ctx.db.qrCredentials.find(
    (candidate) => candidate.credentialId === payload.credentialId && candidate.activityId === activityId && candidate.sessionId === sessionId,
  );
  if (!credential || credential.token !== token) throw fail.notFound('二维码凭证不存在或无效', 22084);
  if (credential.statusCode === 'revoked') throw fail.conflict('二维码凭证已作废', 22085);
  if (credential.statusCode !== 'active') throw fail.conflict('二维码不在有效期内，请联系现场负责人刷新', 22089);
  if (credential.credentialVersion !== payload.credentialVersion) throw fail.conflict('二维码版本或操作键与当前请求冲突', 22087);
  if (credential.actionCode !== action) throw fail.conflict('二维码动作与当前打卡动作不匹配', 22086);
  const t = ctx.now.getTime();
  if (t < Date.parse(credential.validFrom) || t > Date.parse(credential.validUntil)) {
    throw fail.conflict('二维码不在有效期内，请联系现场负责人刷新', 22089);
  }
}

function punch(ctx: RouteContext, action: PunchAction): AppActivityPunchReceiptDto {
  const { activity, session, participation } = punchableActivity(ctx);
  const qrToken = requiredString(ctx.body, 'qrToken', '请扫描现场签到二维码');
  const eventKey = requiredString(ctx.body, 'eventKey', '缺少 eventKey');

  // eventKey 全局防重：同 key 同请求重放原回执，异内容稳定冲突。
  const replay = ctx.db.punchEvents.find((event) => event.eventKey === eventKey);
  if (replay) {
    if (!isSamePunchRequest(replay, participation.memberId, action, ctx.body)) {
      throw fail.conflict('eventKey 已被其他请求使用', 22088);
    }
    return receiptOf(replay, nextActionOf(ctx.db, participation.id, activity.id, session.id), ctx.now);
  }

  if (activity.statusCode === 'terminated' && action !== 'check_out') {
    throw fail.conflict('活动当前状态不允许此操作', 20030);
  }
  validateQrToken(ctx, activity.id, session.id, action, qrToken);
  assertPunchWindow(activity, action, ctx.now, session);

  const segments = buildSegments(ctx.db, activity.id, session.id).filter(
    (segment) => segment.participationIdentityId === participation.id,
  );
  const open = segments.find((segment) => segment.status === 'open');
  if (action === 'check_in' && open) throw fail.conflict('当前已有未闭合服务段，不能重复签到', 22092);
  if (action === 'check_out') {
    if (!open) throw fail.conflict('请先完成签到再签退', 22093);
    assertCheckOutDelay(open.checkInAt, ctx.now);
  }

  const geo = evaluateGeo(activity, session, ctx.body);
  const event = recordPunch(ctx.db, {
    activity,
    session,
    participation,
    action,
    eventKey,
    sourceCode: 'self',
    now: ctx.now,
    id: ctx.id('pe'),
    geo,
    longitude: typeof ctx.body.longitude === 'number' ? ctx.body.longitude : null,
    latitude: typeof ctx.body.latitude === 'number' ? ctx.body.latitude : null,
    accuracy: typeof ctx.body.accuracy === 'number' ? ctx.body.accuracy : null,
  });
  return receiptOf(event, action === 'check_in' ? 'check_out' : 'check_in', ctx.now);
}

export const punchRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/activities/:activityId/sessions/:sessionId/my-punch-state', (ctx): AppActivityPunchStateDto => {
    const { activity, session, participation } = punchableActivity(ctx);
    const segments = buildSegments(ctx.db, activity.id, session.id).filter(
      (segment) => segment.participationIdentityId === participation.id && segment.status !== 'voided',
    );
    const open = segments.find((segment) => segment.status === 'open');
    const last = segments.at(-1);
    const lastEvent = ctx.db.punchEvents
      .filter(
        (event) =>
          event.participationIdentityId === participation.id &&
          event.sessionId === session.id &&
          (event.eventTypeCode === 'check_in' || event.eventTypeCode === 'check_out'),
      )
      .sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt))
      .at(-1);
    const action = open ? 'check_out' : 'check_in';
    const opens = action === 'check_in' ? session.checkInOpenAt : new Date(Math.max(Date.parse(session.checkOutOpenAt), Date.parse(checkOutAllowedAt(open!.checkInAt)))).toISOString();
    const closes = action === 'check_in' ? session.checkInCloseAt :
      (session.terminationCheckOutDeadline ? checkoutDeadline(activity, session) : session.checkOutCloseAt);
    const now = ctx.now.getTime();
    const unavailable = activity.statusCode === 'terminated' && action === 'check_in' ? 'activity_unavailable' : session.statusCode !== 'scheduled' ? 'session_unavailable' : Date.parse(opens) > Date.parse(closes) ? 'no_valid_window' : null;
    const before = now < Date.parse(opens);
    const after = now > Date.parse(closes);
    return {
      actionAvailability: { action, opensAt: opens, closesAt: closes, status: unavailable ? 'unavailable' : before ? 'not_started' : after ? 'closed' : 'open', reason: unavailable ?? (before ? (action === 'check_out' && Date.parse(opens) > Date.parse(session.checkOutOpenAt) ? 'minimum_duration' : 'before_window') : after ? 'window_closed' : null) },
      // 演示写入只实现了场次级定位策略，投影与演示写入保持一致。
      locationRequired: session.locationRequired,
      attendanceStatus: open ? 'present' : !last ? 'not_checked_in' : last.status === 'closed_zero' ? 'early_departed' : 'checked_out',
      lastCheckInAt: open?.checkInAt ?? last?.checkInAt ?? null,
      lastCheckOutAt: !open && last?.status === 'closed_valid' ? last.checkOutAt : null,
      lastEndedAt: open ? null : last?.checkOutAt ?? null,
      isPresent: !!open,
      checkInAt: open?.checkInAt ?? last?.checkInAt ?? null,
      checkOutAllowedAt: open ? checkOutAllowedAt(open.checkInAt) : null,
      distanceMeters: lastEvent?.distanceMeters == null ? null : String(lastEvent.distanceMeters),
      geoVerified: lastEvent?.geoVerified ?? false,
      lowAccuracy: lastEvent?.lowAccuracy ?? false,
      serverTime: ctx.now.toISOString(),
      nextAllowedAction: open ? 'check_out' : 'check_in',
    };
  }),

  route('POST', '/api/app/v1/activities/:activityId/sessions/:sessionId/punches/check-in', (ctx) => punch(ctx, 'check_in')),
  route('POST', '/api/app/v1/activities/:activityId/sessions/:sessionId/punches/check-out', (ctx) => punch(ctx, 'check_out')),
];

/** 成员凭证：仅 SVG 二进制、60 秒有效；客户端不得持久化或解析。 */
export async function renderMemberCredentialSvg(memberId: string, userId: string | null, now: Date): Promise<string> {
  const token = mockToken({
    v: 1,
    purpose: 'attendance-member-credential',
    userId,
    memberId,
    credentialVersion: 0,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    nonce: hash(memberId, now.getTime(), Math.random()).slice(0, 16),
  });
  return QRCode.toString(token, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 1,
    color: { dark: '#0A1426', light: '#FFFFFF' },
  });
}

export const punchRawRoutes: RawRouteDef[] = [
  rawRoute('POST', '/api/app/v1/my/attendance-member-credential/render', async (ctx) => {
    const member = requireMember(ctx);
    return { svg: await renderMemberCredentialSvg(member.id, ctx.user?.id ?? null, ctx.now) };
  }),
];
