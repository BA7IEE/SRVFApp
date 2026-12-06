import type { AppActivityQualificationDto } from '@/api/generated/app/types';
import { beijingDay } from '@/lib/format';
import type { MockActivity, MockDb, MockMember, MockQualificationRule } from '../types';

/**
 * 报名保险资格：活动要求保险时，本人须有覆盖活动日期的已审核自购保险。
 * 与后端口径一致：起保 ≤ 活动开始日，到期 ≥ 活动结束日。
 */
export function hasValidInsurance(db: MockDb, memberId: string, activity: MockActivity): boolean {
  const from = beijingDay(activity.startAt);
  const to = beijingDay(activity.endAt);
  return db.insurances.some(
    (insurance) =>
      insurance.memberId === memberId &&
      !insurance.deletedAt &&
      insurance.reviewStatusCode === 'approved' &&
      (!insurance.coverageStart || insurance.coverageStart <= from) &&
      insurance.coverageEnd >= to,
  );
}

export function insuranceEligibility(db: MockDb, member: MockMember, activity: MockActivity) {
  return { required: activity.requiresInsurance, eligible: hasValidInsurance(db, member.id, activity) };
}

function ruleMet(db: MockDb, member: MockMember, activity: MockActivity, rule: MockQualificationRule): boolean {
  switch (rule.ruleTypeCode) {
    case 'grade':
      return rule.operator === 'in' ? !!member.gradeCode && (rule.codes ?? []).includes(member.gradeCode) : true;
    case 'gender':
      return rule.operator === 'in' ? (rule.codes ?? []).includes(member.gender) : true;
    case 'organization':
      return (rule.organizationIds ?? []).some((id) => member.organizationIds.includes(id));
    case 'certificate':
      return db.certificates.some(
        (certificate) =>
          certificate.memberId === member.id &&
          certificate.certStatusCode === 'verified' &&
          (rule.standardIds ?? []).includes(certificate.standardId),
      );
    case 'insurance':
      return rule.operator === 'covers_activity' ? hasValidInsurance(db, member.id, activity) : true;
    case 'age': {
      const years = Math.floor((Date.now() - Date.parse(member.birthDate)) / (365.25 * 24 * 3600 * 1000));
      if (rule.minYears != null && years < rule.minYears) return false;
      if (rule.maxYears != null && years > rule.maxYears) return false;
      return true;
    }
    default:
      return true;
  }
}

/**
 * 资格安全投影：只返回 resultCode 与未满足项，不暴露等级、性别、证书等事实本身。
 * 规则集按 scope 匹配：活动级恒生效；场次 / 岗位级在对应 scope 生效。
 */
export function evaluateQualification(
  db: MockDb,
  member: MockMember,
  activity: MockActivity,
  scope: { sessionId?: string | null; positionId?: string | null } = {},
): AppActivityQualificationDto {
  const ruleSets = db.qualificationRules[activity.id] ?? [];
  const unmet: AppActivityQualificationDto['unmetRules'] = [];
  let index = 0;
  for (const set of ruleSets) {
    const matches =
      (set.scope.sessionId == null && set.scope.positionId == null) ||
      (set.scope.sessionId != null && set.scope.sessionId === scope.sessionId && set.scope.positionId == null) ||
      (set.scope.positionId != null && set.scope.positionId === scope.positionId);
    if (!matches) continue;
    for (const rule of set.rules) {
      index += 1;
      if (ruleMet(db, member, activity, rule)) continue;
      unmet.push({
        ruleId: `${activity.id}-r${index}`,
        enforcementCode: rule.enforcementCode,
        resultCode: rule.enforcementCode === 'block' ? 'fail' : 'warn',
        message: rule.message,
        warnScore: rule.warnScore,
      });
    }
  }
  const resultCode = unmet.some((rule) => rule.resultCode === 'fail')
    ? 'fail'
    : unmet.length > 0
      ? 'warn'
      : 'pass';
  return { resultCode, unmetRules: unmet };
}
