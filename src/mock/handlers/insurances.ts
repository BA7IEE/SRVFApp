import type { AppMyInsuranceDto } from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import { fail, pageOf, requireMember, route, type RouteContext, type RouteDef } from '../kit';
import type { MockInsurance, MockMember } from '../types';

/**
 * 我的自购保险：只读写本人记录，软删后不可见。
 *
 * - 新增：自报即可，无核验；起保 ≤ 到期，否则 26010。
 * - 更新：expectedVersion 必填；旧版本 26011；实质变更重置审核为 pending；等值为空操作。
 * - 删除：软删，expectedVersion 必填；保留原审核结论。
 *
 * 记录里起保 / 到期是北京日（YYYY-MM-DD，domain/qualification.ts 按日比较），
 * 出参按后端的 date-only 归一（该北京日的 UTC 午夜）输出。
 */

const TEXT_MAX = 128;
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/u;
const ISO_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/u;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw fail.badRequest(`${label}必填`);
  const text = value.trim();
  if (text.length > TEXT_MAX) throw fail.badRequest(`${label}不能超过 ${TEXT_MAX} 个字符`);
  return text;
}

/** 任意 ISO 8601 输入 → 它所处的北京日历日；date-only 按 UTC 午夜解释（与后端一致）。 */
function toBeijingDay(value: unknown, label: string): string {
  if (typeof value !== 'string' || (!DATE_SHAPE.test(value) && !ISO_SHAPE.test(value))) {
    throw fail.badRequest(`${label}格式不正确`);
  }
  const timestamp = Date.parse(DATE_SHAPE.test(value) ? `${value}T00:00:00.000Z` : value);
  if (!Number.isFinite(timestamp)) throw fail.badRequest(`${label}格式不正确`);
  if (DATE_SHAPE.test(value) && new Date(timestamp).toISOString().slice(0, 10) !== value) {
    throw fail.badRequest(`${label}不是有效的日期`);
  }
  return new Date(timestamp + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

function expectedVersionOf(value: unknown): number {
  const version = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw fail.badRequest('expectedVersion 必填，且为非负整数');
  }
  return version;
}

function findOwn(ctx: RouteContext, member: MockMember, id: string): MockInsurance {
  const record = ctx.db.insurances.find(
    (insurance) => insurance.id === id && insurance.memberId === member.id && !insurance.deletedAt,
  );
  // 他人 / 不存在 / 已删统一 26001，防侧信道。
  if (!record) throw fail.notFound('保险记录不存在', 26001);
  return record;
}

function toDto(insurance: MockInsurance): AppMyInsuranceDto {
  return {
    id: insurance.id,
    insurerName: insurance.insurerName,
    policyNumber: insurance.policyNumber,
    coverageStart: toNullable(insurance.coverageStart ? `${insurance.coverageStart}T00:00:00.000Z` : null),
    coverageEnd: `${insurance.coverageEnd}T00:00:00.000Z`,
    createdAt: insurance.createdAt,
    reviewStatusCode: insurance.reviewStatusCode,
    version: insurance.version,
    reviewedAt: toNullable(insurance.reviewedAt),
  };
}

function assertRange(start: string | null, end: string): void {
  if (start !== null && start > end) throw fail.badRequest('起保日期不得晚于到期日期', 26010);
}

export const insuranceRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/me/insurances', (ctx) => {
    const member = requireMember(ctx);
    const items = ctx.db.insurances
      .filter((insurance) => insurance.memberId === member.id && !insurance.deletedAt)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .map(toDto);
    return pageOf(items, ctx.query);
  }),

  route('POST', '/api/app/v1/me/insurances', (ctx) => {
    const member = requireMember(ctx);
    const insurerName = requiredText(ctx.body.insurerName, '保险公司');
    const policyNumber = requiredText(ctx.body.policyNumber, '保单号');
    const coverageEnd = toBeijingDay(ctx.body.coverageEnd, '到期日期');
    const coverageStart =
      ctx.body.coverageStart === undefined ? null : toBeijingDay(ctx.body.coverageStart, '起保日期');
    assertRange(coverageStart, coverageEnd);

    const record: MockInsurance = {
      id: ctx.id('ins'),
      memberId: member.id,
      insurerName,
      policyNumber,
      coverageStart,
      coverageEnd,
      createdAt: ctx.now.toISOString(),
      reviewStatusCode: 'pending',
      version: 0,
      reviewedAt: null,
      deletedAt: null,
    };
    ctx.db.insurances.push(record);
    return toDto(record);
  }),

  route('PATCH', '/api/app/v1/me/insurances/:id', (ctx) => {
    const member = requireMember(ctx);
    const expectedVersion = expectedVersionOf(ctx.body.expectedVersion);
    const patch: Partial<
      Pick<MockInsurance, 'insurerName' | 'policyNumber' | 'coverageStart' | 'coverageEnd'>
    > = {};
    if (ctx.body.insurerName !== undefined)
      patch.insurerName = requiredText(ctx.body.insurerName, '保险公司');
    if (ctx.body.policyNumber !== undefined)
      patch.policyNumber = requiredText(ctx.body.policyNumber, '保单号');
    if (ctx.body.coverageStart !== undefined)
      patch.coverageStart = toBeijingDay(ctx.body.coverageStart, '起保日期');
    if (ctx.body.coverageEnd !== undefined)
      patch.coverageEnd = toBeijingDay(ctx.body.coverageEnd, '到期日期');

    const record = findOwn(ctx, member, ctx.params.id);
    if (expectedVersion !== record.version) throw fail.conflict('保险记录已更新，请刷新后重试', 26011);

    // 合并后的终态参与跨字段校验：只改其一也不能造成起保晚于到期。
    const nextStart = patch.coverageStart !== undefined ? patch.coverageStart : record.coverageStart;
    const nextEnd = patch.coverageEnd ?? record.coverageEnd;
    assertRange(nextStart, nextEnd);

    const changed =
      (patch.insurerName !== undefined && patch.insurerName !== record.insurerName) ||
      (patch.policyNumber !== undefined && patch.policyNumber !== record.policyNumber) ||
      nextStart !== record.coverageStart ||
      nextEnd !== record.coverageEnd;
    // 等值（含只改大小写前后的 trim 等值）是空操作：版本、审核状态都不动。
    if (!changed) return toDto(record);

    record.insurerName = patch.insurerName ?? record.insurerName;
    record.policyNumber = patch.policyNumber ?? record.policyNumber;
    record.coverageStart = nextStart;
    record.coverageEnd = nextEnd;
    record.version += 1;
    record.reviewStatusCode = 'pending';
    record.reviewedAt = null;
    return toDto(record);
  }),

  route('DELETE', '/api/app/v1/me/insurances/:id', (ctx) => {
    const member = requireMember(ctx);
    const expectedVersion = expectedVersionOf(ctx.query.expectedVersion);
    const record = findOwn(ctx, member, ctx.params.id);
    if (expectedVersion !== record.version) throw fail.conflict('保险记录已更新，请刷新后重试', 26011);
    record.deletedAt = ctx.now.toISOString();
    record.version += 1;
    return toDto(record);
  }),
];
