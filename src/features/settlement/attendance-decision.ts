import { isApiError } from '@/api/errors';
import type {
  AppSettlementItemDto,
  AppSettlementUpdatedDraftItemResponseDto,
} from '@/api/generated/app/types';

export function validAmount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 999.99 &&
    Number(value.toFixed(2)) === value
  );
}

export interface DecisionScope {
  identity: number;
  draftId: string;
  sealId: string;
  ordinary: boolean;
  unresolved: boolean;
  search: string;
}

export function missingRule(error: unknown) {
  return isApiError(error) && error.code === 20060;
}

export const ruleAdvice = '本次未保存。请联系行政外联部补齐贡献分规则，再刷新名单重新核对。';

// 只核当前名单上的同一人次。没有完整到离时，不从计划或旧工作稿推算。
export function attendanceDecision(row: AppSettlementItemDto, result: string, scope: DecisionScope) {
  const hours = row.evidenceHoursLimit;
  if (result !== 'present') {
    if (hours !== null) return { problem: '请先核对打卡记录，有出勤记录不能改为未到场。' } as const;
    if (scope.ordinary) {
      if (scope.unresolved) return { problem: '还有到离记录待核对，请先查看打卡记录。' } as const;
      return { values: { recognizedServiceHours: 0 } };
    }
    return { values: { recognizedServiceHours: 0, recognizedContributionPoints: 0 } };
  }
  if (!validAmount(hours)) return { problem: '请先核对打卡记录，补齐实际签到和签退时间。' } as const;
  const points = row.recognizedContributionPoints;
  if (scope.ordinary) {
    if (points != null && !validAmount(points)) return { problem: '认定记录异常，请刷新名单核对。' } as const;
    return { values: { recognizedServiceHours: hours } };
  }
  if (!validAmount(points)) return { problem: '贡献分待核算，请先刷新名单核对。' } as const;
  return { values: { recognizedServiceHours: hours, recognizedContributionPoints: points } };
}

export function sameAttendance(a: AppSettlementItemDto, b?: AppSettlementItemDto) {
  return (
    !!b &&
    a.identityId === b.identityId &&
    a.session.id === b.session.id &&
    a.member.id === b.member.id &&
    a.decisionCode === b.decisionCode &&
    a.resultCode === b.resultCode &&
    a.evidenceHoursLimit === b.evidenceHoursLimit &&
    a.recognizedServiceHours === b.recognizedServiceHours &&
    a.recognizedContributionPoints === b.recognizedContributionPoints &&
    a.adjustmentReason === b.adjustmentReason
  );
}

export function matchesSavedRows(
  draftId: string,
  version: number,
  before: AppSettlementItemDto[],
  current: AppSettlementItemDto[],
  requested: string[],
  saved: AppSettlementUpdatedDraftItemResponseDto[],
) {
  const prior = new Map(before.map((r) => [r.identityId, r]));
  const after = new Map(current.map((r) => [r.identityId, r]));
  const receipts = new Map(saved.map((r) => [r.identityId, r]));
  return (
    !!requested.length &&
    new Set(requested).size === requested.length &&
    prior.size === before.length &&
    after.size === current.length &&
    receipts.size === requested.length &&
    saved.length === requested.length &&
    requested.every((id) => {
      const old = prior.get(id);
      const row = after.get(id);
      const receipt = receipts.get(id);
      return (
        !!old &&
        !!row &&
        !!receipt &&
        receipt.settlementVersionId === draftId &&
        receipt.settlementVersion === version &&
        row.member.id === old.member.id &&
        row.session.id === old.session.id &&
        row.decisionCode === 'determined' &&
        row.resultCode === receipt.resultCode &&
        row.adjustmentReason === receipt.adjustmentReason &&
        validAmount(row.recognizedServiceHours) &&
        row.recognizedServiceHours === receipt.recognizedServiceHours &&
        validAmount(row.recognizedContributionPoints) &&
        row.recognizedContributionPoints === receipt.recognizedContributionPoints
      );
    })
  );
}
