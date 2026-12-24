import type { AppActivityQualificationDto } from '@/api/generated/app/types';
import { beijingDay } from '@/lib/format';
import type { MockActivity, MockDb, MockMember, MockQualificationRule } from '../types';

/**
 * 模拟严格核验下的自购保险，需要已核验且覆盖活动日期。
 * 与后端口径一致：起保 ≤ 活动开始日，到期 ≥ 活动结束日。
 */
export function hasValidInsurance(db: MockDb, memberId: string, activity: MockActivity): boolean {
  const from = beijingDay(activity.startAt);
  const to = beijingDay(activity.endAt);
  return db.insurances.some(
    (insurance) =>
      insurance.memberId === memberId &&
      !insurance.deletedAt &&
      insurance.reviewStatusCode === 'verified' &&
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
      return rule.operator === 'in' ? (rule.codes ?? []).includes(member.gradeCode ?? 'volunteer') : true;
    case 'gender':
      return !!member.gender && (rule.operator !== 'in' || (rule.codes ?? []).includes(member.gender));
    case 'organization':
      return member.organizationIds.some((id) => {
        const visited = new Set<string>();
        let current: string | null = id;
        while (current && !visited.has(current)) {
          if (rule.organizationIds?.includes(current)) return true;
          if (rule.operator !== 'in_subtree') break;
          visited.add(current);
          current = db.organizations.find((candidate) => candidate.id === current)?.parentId ?? null;
        }
        return false;
      });
    case 'training':
    case 'certificate':
      return db.certificates.some(
        (certificate) =>
          certificate.memberId === member.id &&
          certificate.certStatusCode === 'verified' &&
          beijingDay(certificate.issuedAt) <= beijingDay(activity.startAt) &&
          (!certificate.expiredAt || beijingDay(certificate.expiredAt) >= beijingDay(activity.endAt)) &&
          (rule.standardIds ?? []).includes(certificate.standardId),
      );
    case 'insurance':
      return rule.operator === 'covers_activity' ? hasValidInsurance(db, member.id, activity) : true;
    case 'age': {
      if (!member.birthDate || !Number.isFinite(Date.parse(member.birthDate))) return false;
      const birth = member.birthDate.length === 10 ? member.birthDate : beijingDay(member.birthDate);
      const start = beijingDay(activity.startAt);
      const years = Number(start.slice(0, 4)) - Number(birth.slice(0, 4)) - Number(start.slice(5) < birth.slice(5));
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
  for (const [setIndex, set] of ruleSets.entries()) {
    const matches =
      (set.scope.sessionId == null && set.scope.positionId == null) ||
      (set.scope.sessionId != null &&
        set.scope.sessionId === scope.sessionId &&
        set.scope.positionId == null) ||
      (set.scope.positionId != null && set.scope.positionId === scope.positionId);
    if (!matches) continue;
    for (const rule of set.rules) {
      if (ruleMet(db, member, activity, rule)) continue;
      const missing = rule.enforcementCode !== 'block'
        ? undefined
        : rule.ruleTypeCode === 'age' && !member.birthDate
          ? '本活动有年龄要求，请先补充出生日期。'
          : rule.ruleTypeCode === 'gender' && !member.gender
            ? '本活动有性别要求，请先补充性别资料。'
            : undefined;
      unmet.push({
        ruleId: `${activity.id}-r${setIndex}-${rule.sortOrder}`,
        enforcementCode: rule.enforcementCode,
        resultCode: rule.enforcementCode === 'block' ? 'fail' : 'warn',
        message:
          missing ?? rule.message ??
          (rule.ruleTypeCode === 'grade'
            ? rule.enforcementCode === 'warn'
              ? '队员等级与建议不符。这项提醒不影响报名。'
              : '队员等级不符合要求，请查看报名条件。'
            : null),
        warnScore: rule.warnScore,
      });
    }
  }
  const position = scope.positionId
    ? db.positions.find((row) => row.id === scope.positionId && row.activityId === activity.id && !row.deletedAt)
    : undefined;
  const genderBlocked = [activity.genderRequirementCode, position?.genderRequirementCode].some(
    (code) => code && code !== 'any' && code !== member.gender,
  );
  if (genderBlocked) {
    return {
      resultCode: 'fail',
      profileRequirementMessage: member.gender ? '报名者性别不符合活动要求' : '本活动有性别要求，请先补充性别资料。',
      unmetRules: unmet,
    };
  }
  const resultCode = unmet.some((rule) => rule.resultCode === 'fail')
    ? 'fail'
    : unmet.length > 0
      ? 'warn'
      : 'pass';
  return { resultCode, unmetRules: unmet };
}
