import type { AppActivityPunchReceiptDto } from '@/api/generated/app/types';
import { fail } from '../kit';
import type { MockActivity, MockDb, MockParticipation, MockPunchEvent, MockSession } from '../types';
import { openSegmentOf, sessionWindows } from './segments';
import { checkoutDeadline, sessionPeriod } from './attendance-preparation';

/**
 * 现场事件写入的唯一入口：本人打卡与负责人现场处理（staff scan / proxy / bulk / 早退闭合）
 * 都从这里落 PunchEvent，再由 segments.ts 重建服务段。
 *
 * 定位策略（fail-closed）：需要定位的场次，坐标缺失或超出半径一律拒绝，不落「异常证据」。
 *
 * 错误码与后端 `attendance-punch-command.service.ts` / `attendance-punch-location-policy.ts` 一致：
 * 22089 时间窗 · 22090 需要定位 · 22091 范围校验不通过 · 22094 签退距签到不足 30 分钟。
 */

/** 演示签到点（深圳）。真实后端按场次配置签到点坐标。 */
export const DEMO_VENUE = { longitude: 114.0579, latitude: 22.5431 } as const;

const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface GeoEvidence {
  distanceMeters: number | null;
  geoVerified: boolean;
  lowAccuracy: boolean;
}

/** 显式 `null` 不等于缺省：传了就必须合法。无效值以 NaN 返回，由调用方按策略判错。 */
function readCoordinate(body: Record<string, unknown>, key: string): number | undefined {
  if (!(key in body) || body[key] === undefined) return undefined;
  const value = body[key];
  return typeof value === 'number' ? value : Number.NaN;
}

export function effectiveRadius(activity: MockActivity, session: MockSession): number {
  return session.radiusMeters ?? activity.defaultCheckInRadiusMeters ?? 500;
}

export function evaluateGeo(
  activity: MockActivity,
  session: MockSession,
  body: Record<string, unknown>,
): GeoEvidence {
  const longitude = readCoordinate(body, 'longitude');
  const latitude = readCoordinate(body, 'latitude');
  const accuracy = readCoordinate(body, 'accuracy');
  const radius = effectiveRadius(activity, session);
  const invalid = (value: number | undefined) => value !== undefined && !Number.isFinite(value);
  if (invalid(accuracy)) throw fail.badRequest('定位精度不合法', 22091);
  // 显式给了但无效，或只给了一半：要求定位的场次按「未提供有效定位」处理。
  if (invalid(longitude) || invalid(latitude) || (longitude === undefined) !== (latitude === undefined)) {
    throw fail.badRequest('经纬度必须成对提供且为有效数值', session.locationRequired ? 22090 : 22091);
  }
  if (longitude === undefined || latitude === undefined) {
    if (session.locationRequired) throw fail.badRequest('本场次要求定位签到，请开启定位后重试', 22090);
    return { distanceMeters: null, geoVerified: false, lowAccuracy: false };
  }
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180)
    throw fail.badRequest('定位坐标超出有效范围', 22091);
  const distance = Math.round(
    haversineMeters(longitude, latitude, DEMO_VENUE.longitude, DEMO_VENUE.latitude),
  );
  if (session.locationRequired && distance > radius) {
    throw fail.badRequest(`当前位置距签到点约 ${distance} 米，超出 ${radius} 米范围`, 22091);
  }
  return {
    distanceMeters: distance,
    geoVerified: distance <= radius,
    lowAccuracy: accuracy !== undefined && accuracy > session.accuracyWarningMeters,
  };
}

export type PunchAction = 'check_in' | 'check_out';

/** 本人 / 现场处理的下一可执行动作。 */
export function nextActionOf(
  db: MockDb,
  participationId: string,
  activityId: string,
  sessionId: string,
): PunchAction {
  return openSegmentOf(db, activityId, sessionId, participationId) ? 'check_out' : 'check_in';
}

export function receiptOf(
  event: MockPunchEvent,
  nextAllowedAction: PunchAction,
  now: Date,
): AppActivityPunchReceiptDto {
  return {
    eventId: event.id,
    eventTypeCode: event.eventTypeCode,
    occurredAt: event.occurredAt,
    segmentStatusCode:
      event.eventTypeCode === 'check_in'
        ? 'open'
        : event.eventTypeCode === 'early_departure_close'
          ? 'closed_zero'
          : 'closed_valid',
    serverTime: now.toISOString(),
    distanceMeters: event.distanceMeters === null ? null : String(event.distanceMeters),
    geoVerified: event.geoVerified,
    lowAccuracy: event.lowAccuracy,
    nextAllowedAction,
  };
}

export interface RecordPunchInput {
  activity: MockActivity;
  session: MockSession;
  participation: MockParticipation;
  action: PunchAction | 'early_departure_close';
  eventKey: string;
  sourceCode: MockPunchEvent['sourceCode'];
  now: Date;
  id: string;
  geo?: GeoEvidence;
  longitude?: number | null;
  latitude?: number | null;
  accuracy?: number | null;
  reason?: string | null;
  targetEventId?: string | null;
}

/**
 * 写入一条现场事件。服务端时间是唯一 occurredAt。
 * 同一 eventKey 由调用方先查重（全局防重键）。
 */
export function recordPunch(db: MockDb, input: RecordPunchInput): MockPunchEvent {
  const geo = input.geo;
  const event: MockPunchEvent = {
    id: input.id,
    activityId: input.activity.id,
    sessionId: input.session.id,
    participationIdentityId: input.participation.id,
    memberId: input.participation.memberId,
    eventTypeCode: input.action,
    occurredAt: input.now.toISOString(),
    eventKey: input.eventKey,
    sourceCode: input.sourceCode,
    longitude: input.longitude ?? null,
    latitude: input.latitude ?? null,
    accuracy: input.accuracy ?? null,
    distanceMeters: geo?.distanceMeters ?? null,
    geoVerified: geo?.geoVerified ?? false,
    lowAccuracy: geo?.lowAccuracy ?? false,
    reason: input.reason ?? null,
    targetEventId: input.targetEventId ?? null,
  };
  db.punchEvents.push(event);
  return event;
}

/** eventKey 重放判定：同 key 必须同一人、同一动作、同一坐标，否则稳定冲突。 */
export function isSamePunchRequest(
  event: MockPunchEvent,
  memberId: string,
  action: string,
  body: Record<string, unknown>,
): boolean {
  if (event.memberId !== memberId || event.eventTypeCode !== action) return false;
  const sameNumber = (key: string, stored: number | null) => {
    const value = body[key];
    if (value === undefined) return stored === null;
    return typeof value === 'number' && stored !== null && Math.abs(value - stored) < 1e-6;
  };
  return (
    sameNumber('longitude', event.longitude) &&
    sameNumber('latitude', event.latitude) &&
    sameNumber('accuracy', event.accuracy)
  );
}

/** 分场次校验打卡时段。 */
export function assertPunchWindow(activity: MockActivity, action: PunchAction, now: Date, session: MockSession): void {
  const period = sessionPeriod(activity, session);
  const windows = sessionWindows(period, now);
  if (action === 'check_in' && !windows.checkInOpen) {
    throw fail.conflict(`不在签到时间内（${clock(period.startAt)}–${clock(period.endAt)}）`, 22089);
  }
  const until = checkoutDeadline(activity, session);
  if (action === 'check_out' && (!windows.checkOutOpen || now.getTime() > Date.parse(until))) {
    throw fail.conflict(`不在签退时间内（${clock(period.startAt)}–${clock(until)}）`, 22089);
  }
}

/** 普通签退距签到至少 30 分钟（后端 THIRTY_MINUTES_MS）。 */
export const CHECK_OUT_MIN_MS = 30 * 60_000;

export function checkOutAllowedAt(checkInAt: string): string {
  return new Date(Date.parse(checkInAt) + CHECK_OUT_MIN_MS).toISOString();
}

export function assertCheckOutDelay(checkInAt: string, now: Date): void {
  if (now.getTime() - Date.parse(checkInAt) < CHECK_OUT_MIN_MS) {
    throw fail.conflict('签到后不足 30 分钟，暂不能签退', 22094);
  }
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  });
}
