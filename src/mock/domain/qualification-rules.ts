import { fail } from '../kit';
import type { MockActivity, MockDb, MockQualificationRule, MockQualificationRuleSet } from '../types';

// 与 API 一样，每次实际修改都让草稿版本向前推进，包括测试里时钟不变的情况。
export function nextDraftTimestamp(activity: MockActivity, now: Date) {
  return new Date(Math.max(now.getTime(), Date.parse(activity.updatedAt) + 1)).toISOString();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const RULE_TYPES = [
  'grade',
  'gender',
  'organization',
  'certificate',
  'training',
  'age',
  'insurance',
] as const;
type RuleType = (typeof RULE_TYPES)[number];

function invalidRules(message = '资格规则定义不正确'): never {
  throw fail.badRequest(message);
}

function ruleStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0) return invalidRules(`${label}至少需要选择一项`);
  const values = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0) return invalidRules(`${label}包含无效的选项`);
    values.add(item.trim());
  }
  return [...values].sort((a, b) => a.localeCompare(b));
}

function ruleAge(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    return invalidRules(`${label}必须是非负整数`);
  return value;
}

function canonicalRule(input: unknown): MockQualificationRule {
  const record = asRecord(input);
  if (!record) return invalidRules();
  const ruleTypeCode = record.ruleTypeCode;
  if (typeof ruleTypeCode !== 'string' || !(RULE_TYPES as readonly string[]).includes(ruleTypeCode))
    return invalidRules('规则类型不正确');
  const enforcementCode = record.enforcementCode;
  if (enforcementCode !== 'block' && enforcementCode !== 'warn') return invalidRules('强制方式不正确');
  const sortOrder = record.sortOrder;
  if (typeof sortOrder !== 'number' || !Number.isSafeInteger(sortOrder) || sortOrder < 0)
    return invalidRules('规则排序值不正确');
  const message = record.message;
  if (
    message !== undefined &&
    message !== null &&
    (typeof message !== 'string' || message.trim().length === 0)
  )
    return invalidRules('提示文案不能为空字符串');

  let warnScore: number | null = null;
  if (enforcementCode === 'warn') {
    const score = record.warnScore;
    if (typeof score !== 'number' || !Number.isSafeInteger(score) || score < 0 || score > 100)
      return invalidRules('提醒规则的分值必须是 0–100 的整数');
    warnScore = score;
  } else if (record.warnScore !== undefined) {
    return invalidRules('拦截规则不能设置分值');
  }

  const type = ruleTypeCode as RuleType;
  const operator = record.operator;
  const hasOther = (allowed: readonly string[]) =>
    ['codes', 'organizationIds', 'standardIds', 'minYears', 'maxYears'].some(
      (key) => record[key] !== undefined && !allowed.includes(key),
    );
  const common: Pick<
    MockQualificationRule,
    'ruleTypeCode' | 'enforcementCode' | 'warnScore' | 'message' | 'sortOrder'
  > = {
    ruleTypeCode: type,
    enforcementCode,
    warnScore,
    message: typeof message === 'string' ? message.trim() : null,
    sortOrder,
  };

  switch (type) {
    case 'grade':
    case 'gender':
      if (operator !== 'in' || hasOther(['codes']))
        return invalidRules('等级与性别规则只能用「属于」并选择取值');
      return { ...common, operator: 'in', codes: ruleStringArray(record.codes, '取值') };
    case 'organization':
      if (operator !== 'in_subtree' || hasOther(['organizationIds']))
        return invalidRules('组织规则只能用「属于组织及下级」并选择组织');
      return {
        ...common,
        operator: 'in_subtree',
        organizationIds: ruleStringArray(record.organizationIds, '组织'),
      };
    case 'certificate':
    case 'training':
      if (operator !== 'has_any' || hasOther(['standardIds']))
        return invalidRules('证书与培训规则只能用「持有任意一项」并选择标准');
      return { ...common, operator: 'has_any', standardIds: ruleStringArray(record.standardIds, '标准') };
    case 'age': {
      if (operator !== 'between' || hasOther(['minYears', 'maxYears']))
        return invalidRules('年龄规则只能用「介于」并填写周岁范围');
      const minYears = ruleAge(record.minYears, '最小周岁');
      const maxYears = ruleAge(record.maxYears, '最大周岁');
      if (minYears === null && maxYears === null) return invalidRules('年龄规则至少填写最小或最大周岁');
      if (minYears !== null && maxYears !== null && minYears > maxYears)
        return invalidRules('最小周岁不能大于最大周岁');
      return { ...common, operator: 'between', minYears, maxYears };
    }
    default:
      if (operator !== 'covers_activity' || hasOther([]))
        return invalidRules('保险规则只能用「覆盖活动日期」');
      return { ...common, operator: 'covers_activity' };
  }
}

function scopeLevel(scope: MockQualificationRuleSet['scope']): number {
  return scope.positionId !== null ? 2 : scope.sessionId !== null ? 1 : 0;
}

export function compareScopes(
  left: MockQualificationRuleSet['scope'],
  right: MockQualificationRuleSet['scope'],
): number {
  return (
    scopeLevel(left) - scopeLevel(right) ||
    (left.sessionId ?? '').localeCompare(right.sessionId ?? '') ||
    (left.positionId ?? '').localeCompare(right.positionId ?? '')
  );
}

export function canonicalRuleSets(input: unknown): Omit<MockQualificationRuleSet, 'version'>[] {
  const record = asRecord(input);
  if (!record || !Array.isArray(record.ruleSets)) return invalidRules();
  const seen = new Set<string>();
  const ruleSets = record.ruleSets.map((raw) => {
    const set = asRecord(raw);
    const rawScope = set ? asRecord(set.scope) : null;
    if (!set || !rawScope) return invalidRules('规则集不正确');
    const sessionId = rawScope.sessionId;
    const positionId = rawScope.positionId;
    if (sessionId !== null && (typeof sessionId !== 'string' || sessionId.trim().length === 0))
      return invalidRules('规则集范围不正确');
    if (positionId !== null && (typeof positionId !== 'string' || positionId.trim().length === 0))
      return invalidRules('规则集范围不正确');
    if (positionId !== null && sessionId === null) return invalidRules('岗位级规则集必须同时指定场次');
    if (!Array.isArray(set.rules) || set.rules.length === 0)
      return invalidRules('每个规则集至少需要一条规则');
    const sortOrders = new Set<number>();
    const rules = set.rules.map((rawRule) => {
      const rule = canonicalRule(rawRule);
      if (sortOrders.has(rule.sortOrder)) return invalidRules('同一规则集内排序值不能重复');
      sortOrders.add(rule.sortOrder);
      return rule;
    });
    rules.sort((left, right) => left.sortOrder - right.sortOrder);
    const scope = { sessionId, positionId };
    const key = `${sessionId ?? ''}\u0000${positionId ?? ''}`;
    if (seen.has(key)) return invalidRules('同一范围只能有一个规则集');
    seen.add(key);
    return { scope, rules };
  });
  return ruleSets.sort((left, right) => compareScopes(left.scope, right.scope));
}

// 创建时用场次、岗位编码，编辑时用 ID。两条路径复用同一套范围与规则校验。
export function createdRules(db: MockDb, activity: MockActivity, sets: unknown): MockQualificationRuleSet[] {
  if (sets === undefined) return [];
  if (!Array.isArray(sets)) return invalidRules();
  const ruleSets = sets.map((input) => {
    const item = asRecord(input);
    if (!item) return invalidRules();
    const session =
      item.sessionCode === undefined
        ? undefined
        : db.sessions.find(
            (candidate) =>
              candidate.activityId === activity.id &&
              candidate.code === item.sessionCode &&
              !candidate.deletedAt,
          );
    if (item.sessionCode !== undefined && !session) return invalidRules('场次不存在');
    const position =
      session && item.positionCode !== undefined
        ? db.positions.find(
            (candidate) =>
              candidate.sessionId === session.id &&
              candidate.code === item.positionCode &&
              !candidate.deletedAt,
          )
        : undefined;
    if (item.positionCode !== undefined && !position) return invalidRules('岗位不存在');
    return { scope: { sessionId: session?.id ?? null, positionId: position?.id ?? null }, rules: item.rules };
  });
  return canonicalRuleSets({ ruleSets }).map((set) => ({ ...set, version: 1 }));
}

type RuleScope = MockQualificationRuleSet['scope'];

export function scopeRevisionKey(scope: RuleScope) {
  return JSON.stringify([scope.sessionId, scope.positionId]);
}

export function nextRuleVersion(db: MockDb, activityId: string, scope: RuleScope, previous?: number) {
  const key = JSON.stringify([activityId, scopeRevisionKey(scope)]);
  return (previous ?? db.retiredQualificationVersions?.[key] ?? 0) + 1;
}

export function rememberRemovedScopes(db: MockDb, activityId: string, next: MockQualificationRuleSet[]) {
  const kept = new Set(next.map((set) => scopeRevisionKey(set.scope)));
  for (const current of db.qualificationRules[activityId] ?? []) {
    const scope = scopeRevisionKey(current.scope);
    if (kept.has(scope)) continue;
    const retired = db.retiredQualificationVersions ??= {};
    retired[JSON.stringify([activityId, scope])] = current.version;
  }
}
