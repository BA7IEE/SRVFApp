import type { MockActivity, MockDb, MockPunchEvent, MockSession } from '../types';

/**
 * 服务段（service segment）：一次「签到 → 签退」构成的事实。
 * 结算、分类时长、考勤视图都从现场事件重建服务段，不另存副本 ——
 * 这样作废 / 替换 / 补签会自然反映到下游，不会出现两套事实。
 */
export type SegmentStatus = 'closed_valid' | 'open' | 'closed_zero' | 'voided';
export type SegmentAnomaly =
  'duplicate_check_in' | 'missing_check_out' | 'voided_check_in' | 'voided_check_out' | 'replaced_check_out';

export interface ServiceSegment {
  /** sourceSegmentId：稳定标识（参与身份 + 场次 + 签到事件）。 */
  id: string;
  activityId: string;
  sessionId: string;
  participationIdentityId: string;
  memberId: string;
  attendanceRoleCode: string;
  checkInAt: string;
  checkOutAt: string | null;
  checkInEventId: string;
  checkOutEventId: string | null;
  status: SegmentStatus;
  /** 仅 closed_valid 有时长；open / closed_zero / voided 均为 0。 */
  durationSeconds: number;
  anomalies: SegmentAnomaly[];
  revision: number;
}

function byTime(a: MockPunchEvent, b: MockPunchEvent): number {
  const diff = Date.parse(a.occurredAt) - Date.parse(b.occurredAt);
  return diff !== 0 ? diff : a.id.localeCompare(b.id);
}

export function activityEvents(db: MockDb, activityId: string): MockPunchEvent[] {
  return db.punchEvents.filter((event) => event.activityId === activityId).sort(byTime);
}

/** 重建某活动（可选某场次）的全部服务段。 */
export function buildSegments(db: MockDb, activityId: string, sessionId?: string): ServiceSegment[] {
  const events = activityEvents(db, activityId);
  const voided = new Set<string>();
  const replaced = new Map<string, MockPunchEvent>();
  const transferred = new Set<string>();
  for (const event of events) {
    if (!event.targetEventId) continue;
    if (event.eventTypeCode === 'void') {
      voided.add(event.targetEventId);
      if (event.manualAttendance === 'short') transferred.add(event.targetEventId);
    }
    if (event.eventTypeCode === 'replace') replaced.set(event.targetEventId, event);
  }

  // Keep the original event log immutable. An amended arrival is the
  // effective fact and determines which checkout follows it.
  const effective = events.map((event) => {
    if (event.eventTypeCode !== 'check_in') return event;
    const replacement = replaced.get(event.id);
    return replacement ? { ...event, id: replacement.id, occurredAt: replacement.occurredAt } : event;
  }).sort(byTime);

  const participations = db.participations.filter(
    (participation) =>
      participation.activityId === activityId &&
      participation.statusCode === 'active' &&
      (!sessionId || participation.sessionId === sessionId),
  );

  const segments: ServiceSegment[] = [];
  for (const participation of participations) {
    const mine = effective.filter(
      (event) =>
        event.participationIdentityId === participation.id && event.sessionId === participation.sessionId,
    );
    let open: ServiceSegment | null = null;

    for (const event of mine) {
      if (event.eventTypeCode === 'check_in') {
        // A confirmed short transfer has its own complete pair. Its voided
        // predecessor is history, never another open time-allocation source.
        if (transferred.has(event.id)) continue;
        const arrival: ServiceSegment = {
          id: `${participation.id}:${participation.sessionId}:${event.id}`,
          activityId,
          sessionId: participation.sessionId,
          participationIdentityId: participation.id,
          memberId: participation.memberId,
          attendanceRoleCode: participation.attendanceRoleCode,
          checkInAt: event.occurredAt,
          checkOutAt: null,
          checkInEventId: event.id,
          checkOutEventId: null,
          status: voided.has(event.id) ? 'voided' : 'open',
          durationSeconds: 0,
          anomalies: voided.has(event.id) ? ['voided_check_in'] : [],
          revision: 1,
        };
        if (arrival.status === 'voided') segments.push(arrival);
        else if (open) open.anomalies.push('duplicate_check_in');
        else open = arrival;
        continue;
      }

      if (!open || open.status !== 'open') continue;

      if (event.eventTypeCode === 'check_out') {
        if (voided.has(event.id)) {
          // 签退被作废：服务段保持未闭合，等待补签或现场处理。
          open.anomalies.push('voided_check_out');
          continue;
        }
        const replacement = replaced.get(event.id);
        const at = replacement?.occurredAt ?? event.occurredAt;
        open.checkOutAt = at;
        open.checkOutEventId = event.id;
        open.status = 'closed_valid';
        open.durationSeconds = Math.max(0, Math.round((Date.parse(at) - Date.parse(open.checkInAt)) / 1000));
        if (replacement) open.anomalies.push('replaced_check_out');
        segments.push(open);
        open = null;
      } else if (event.eventTypeCode === 'early_departure_close') {
        open.checkOutAt = event.occurredAt;
        open.checkOutEventId = event.id;
        open.status = 'closed_zero';
        open.durationSeconds = 0;
        segments.push(open);
        open = null;
      }
    }

    if (open) {
      if (open.status === 'open') open.anomalies.push('missing_check_out');
      segments.push(open);
    }
  }

  return segments.sort((a, b) => Date.parse(a.checkInAt) - Date.parse(b.checkInAt));
}

/** 某参与身份在某场次当前未闭合的服务段（用于本人打卡状态）。 */
export function openSegmentOf(
  db: MockDb,
  activityId: string,
  sessionId: string,
  participationIdentityId: string,
): ServiceSegment | null {
  return (
    buildSegments(db, activityId, sessionId).find(
      (segment) => segment.participationIdentityId === participationIdentityId && segment.status === 'open',
    ) ?? null
  );
}

export function segmentFlags(
  segment: ServiceSegment,
  session: MockSession,
): { late: boolean; earlyLeave: boolean } {
  const late =
    Date.parse(segment.checkInAt) > Date.parse(session.startAt) + session.lateGraceMinutes * 60_000;
  const earlyLeave =
    segment.status === 'closed_valid' &&
    !!segment.checkOutAt &&
    Date.parse(segment.checkOutAt) < Date.parse(session.endAt) - session.earlyLeaveThresholdMinutes * 60_000;
  return { late, earlyLeave };
}

/** 普通签到、签退的场次时段包含起止时刻。 */
export function sessionWindows(activity: Pick<MockActivity, 'startAt' | 'endAt'>, now: Date) {
  const t = now.getTime();
  const open = t >= Date.parse(activity.startAt) && t <= Date.parse(activity.endAt);
  return { checkInOpen: open, checkOutOpen: open };
}
