import type { AppActivityTimeCorrectionDetailDto, AppSettlementItemDto } from '@/api/generated/app/types';

export interface AttendanceTarget {
  points: number;
  lateFlag: boolean;
  earlyLeaveFlag: boolean;
}
type Entry = {
  id: string;
  identityId: string;
  categoryCode: string;
  effectiveSeconds: number;
};

// 到场和时长是两件事。只对同一已入账结果、四类根分录齐全的身份开放缺席更正。
export function absenceTargets(items: AppSettlementItemDto[], entries: Entry[]) {
  const groups = new Map<string, Set<string>>();
  for (const e of entries) {
    const keys = groups.get(e.identityId) ?? new Set<string>();
    keys.add(e.categoryCode);
    groups.set(e.identityId, keys);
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
      groups.get(item.identityId)?.size !== 4
    )
      continue;
    targets.set(item.identityId, {
      points: item.recognizedContributionPoints,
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

export function hasResultChange(request: AppActivityTimeCorrectionDetailDto) {
  const rows = request.requestedChangeJson?.results;
  return request.requestTypeCode === 'result' || (Array.isArray(rows) && rows.length > 0);
}

// 同时核对身份、认定结果及完整分类快照，不能只看见时长变化就批准或重提另一种申请。
export function verifyAbsence(
  request: AppActivityTimeCorrectionDetailDto,
  entries: Entry[],
  targets: Map<string, AttendanceTarget>,
) {
  const changes = request.requestedChangeJson;
  const id = request.participationIdentityId;
  const prior = id ? targets.get(id) : null;
  if (
    !prior ||
    !id ||
    request.requestTypeCode !== 'result' ||
    changes?.schemaVersion !== 2 ||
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
    typeof time.reason !== 'string' ||
    !time.reason.trim() ||
    !row ||
    !Array.isArray(time.items) ||
    time.items.length !== entries.length
  )
    return null;
  const expected = absenceResult(id, prior, time.reason);
  if (Object.entries(expected).some(([key, value]) => row[key] !== value)) return null;
  const values = new Map(time.items.map((e) => [e?.rootEntryId, e?.recognizedSeconds]));
  if (
    values.size !== entries.length ||
    entries.some((e) => values.get(e.id) !== (e.identityId === id ? 0 : e.effectiveSeconds))
  )
    return null;
  return { id, prior, reason: time.reason };
}
