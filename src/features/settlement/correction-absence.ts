import type { AppActivityTimeCorrectionDetailDto, AppSettlementItemDto } from '@/api/generated/app/types';
import { TIME_CATEGORY_ORDER } from '@/lib/labels';
import { asText } from '@/lib/nullable';

export interface AttendanceTarget {
  points: number;
  serviceHours: string | null;
  lateFlag: boolean;
  earlyLeaveFlag: boolean;
}
type Entry = {
  id: string;
  identityId: string;
  categoryCode: string;
  effectiveSeconds: number;
};

function completeTimes(entries: Entry[]) {
  return (
    entries.length === TIME_CATEGORY_ORDER.length &&
    TIME_CATEGORY_ORDER.every((code) => entries.some((e) => e.categoryCode === code)) &&
    entries.every((e) => Number.isSafeInteger(e.effectiveSeconds) && e.effectiveSeconds >= 0)
  );
}

// 更正结果只适用于同一入账版本中已到场、四类时长齐全的队员和场次。
export function correctionTargets(items: AppSettlementItemDto[], entries: Entry[]) {
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    const group = groups.get(e.identityId) ?? [];
    group.push(e);
    groups.set(e.identityId, group);
  }
  const targets = new Map<string, AttendanceTarget>();
  for (const item of items) {
    if (
      item.decisionCode !== 'determined' ||
      item.resultCode !== 'present' ||
      typeof item.lateFlag !== 'boolean' ||
      typeof item.earlyLeaveFlag !== 'boolean' ||
      typeof item.recognizedContributionPoints !== 'number' ||
      !Number.isFinite(item.recognizedContributionPoints) ||
      !completeTimes(groups.get(item.identityId) ?? [])
    )
      continue;
    const hours = item.recognizedServiceHours;
    targets.set(item.identityId, {
      points: item.recognizedContributionPoints,
      // 结果行只接受两位小数的小时数。分类账的有效秒数另行逐条原样提交。
      serviceHours: typeof hours === 'number' && hours >= 0 && hours <= 24 ? hours.toFixed(2) : null,
      lateFlag: item.lateFlag,
      earlyLeaveFlag: item.earlyLeaveFlag,
    });
  }
  return targets;
}

// correction-change-set 要求十进制文本。到场标签属于原现场事实，不重新推算。
export function absenceResult(identity: string, prior: AttendanceTarget, reason: string) {
  return {
    participationIdentityId: identity,
    resultCode: 'absent',
    lateFlag: prior.lateFlag,
    earlyLeaveFlag: prior.earlyLeaveFlag,
    recognizedServiceHours: '0.00',
    recognizedContributionPoints: '0.00',
    adjustmentReason: reason.trim(),
  };
}

// 与后端 correction-change-set 的十进制文本格式一致。先校验原文，不能把多余小数舍入后入账。
export function parsePoints(value: unknown) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,2})(\.\d{1,2})?$/.test(value)) return null;
  return Number(value) <= 999 ? Number(value).toFixed(2) : null;
}

export function pointsResult(identity: string, prior: AttendanceTarget, value: unknown, reason: string) {
  const points = parsePoints(value);
  if (
    !points ||
    Number(points) === prior.points ||
    prior.serviceHours === null ||
    !reason.trim() ||
    reason.trim().length > 500
  )
    return null;
  return {
    participationIdentityId: identity,
    resultCode: 'present',
    lateFlag: prior.lateFlag,
    earlyLeaveFlag: prior.earlyLeaveFlag,
    recognizedServiceHours: prior.serviceHours,
    recognizedContributionPoints: points,
    adjustmentReason: reason.trim(),
  };
}

export function hasResultChange(request: AppActivityTimeCorrectionDetailDto) {
  const rows = request.requestedChangeJson?.results;
  return (
    request.requestTypeCode === 'result' ||
    request.requestTypeCode === 'points' ||
    (Array.isArray(rows) && rows.length > 0)
  );
}

// 同时核对身份、认定结果及完整分类快照，不能只看见时长变化就批准或重提另一种申请。
export function verifyResultCorrection(
  request: AppActivityTimeCorrectionDetailDto,
  entries: Entry[],
  targets: Map<string, AttendanceTarget>,
  targetOnly = false,
) {
  const changes = request.requestedChangeJson;
  const id = request.participationIdentityId;
  const prior = id ? targets.get(id) : null;
  if (
    !id ||
    (request.requestTypeCode !== 'result' && request.requestTypeCode !== 'points') ||
    changes?.schemaVersion !== 2 ||
    Object.keys(changes).length !== 4 ||
    !Array.isArray(changes.segments) ||
    changes.segments.length ||
    !Array.isArray(changes.results) ||
    changes.results.length !== 1
  )
    return null;
  const row = changes.results[0];
  const time = changes.timeCorrection as
    | {
        baseSettlementVersionId?: string;
        reason?: string;
        items?: { rootEntryId: string; recognizedSeconds: number }[];
      }
    | undefined;
  if (
    time?.baseSettlementVersionId !== request.baseSettlementVersionId ||
    Object.keys(time).length !== 4 ||
    typeof time.reason !== 'string' ||
    !time.reason.trim() ||
    time.reason.length > 500 ||
    !row ||
    typeof row !== 'object' ||
    !Array.isArray(time.items) ||
    time.items.some((item) => !item || Object.keys(item).length !== 2) ||
    time.items.length !== entries.length
  )
    return null;
  const pointsOnly = request.requestTypeCode === 'points';
  if (pointsOnly && !asText(request.reason)?.trim()) return null;
  const values = new Map(time.items.map((e) => [e?.rootEntryId, e?.recognizedSeconds]));
  if (
    values.size !== entries.length ||
    entries.some((e) => values.get(e.id) !== (!pointsOnly && e.identityId === id ? 0 : e.effectiveSeconds))
  )
    return null;
  if (targetOnly) {
    // 独立终审人只能读到本申请的目标。与后端入账明细一致，用有效志愿服务秒数核对小时数。
    // 原贡献分和原出勤标记不在这个读面内，展示申请里的每一个值，不能声称已比对原记录。
    const own = entries.filter((entry) => entry.identityId === id);
    const volunteer = own.find((entry) => entry.categoryCode === 'volunteer_service');
    const points = parsePoints(row.recognizedContributionPoints);
    if (
      !pointsOnly ||
      !request.reviewTargetLabel?.trim() ||
      !completeTimes(own) ||
      !volunteer ||
      volunteer.effectiveSeconds > 86400 ||
      Object.keys(row).length !== 7 ||
      row.participationIdentityId !== id ||
      row.resultCode !== 'present' ||
      typeof row.lateFlag !== 'boolean' ||
      typeof row.earlyLeaveFlag !== 'boolean' ||
      row.recognizedServiceHours !== (volunteer.effectiveSeconds / 3600).toFixed(2) ||
      !points ||
      row.recognizedContributionPoints !== points ||
      row.adjustmentReason !== time.reason.trim()
    )
      return null;
    return {
      id,
      prior: null,
      reason: time.reason,
      points,
      requested: {
        late: row.lateFlag,
        early: row.earlyLeaveFlag,
        hours: row.recognizedServiceHours as string,
      },
    };
  }
  if (!prior) return null;
  const expected = pointsOnly
    ? pointsResult(id, prior, row.recognizedContributionPoints, time.reason)
    : absenceResult(id, prior, time.reason);
  if (
    !expected ||
    Object.keys(row).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([key, value]) => row[key] !== value)
  )
    return null;
  return {
    id,
    prior,
    reason: time.reason,
    points: pointsOnly ? expected.recognizedContributionPoints : null,
  };
}
