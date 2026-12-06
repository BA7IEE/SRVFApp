import type {
  AppMyParticipationLedgerTotalsDto,
  AppMyParticipationSummaryDto,
  AppParticipationLedgerEntryDto,
  AppParticipationTimeProofItemDto,
  AppParticipationTimeProofResponseDto,
} from '@/api/generated/app/types';
import { LEDGER_CUTOVER, inFlightTotals, proofSetHash, rebuildLedger } from '../domain/ledger';
import { fail, pageOf, qNum, qStr, requireMember, route, type RouteDef } from '../kit';
import type { MockDb, MockTimeProofItem } from '../types';

/**
 * 我的参与账本 + 时长证明。
 *
 * 账本与证明都由 domain/ledger.ts 从「已入账的结算版本」和「已提交的更正账本」推导，
 * 这里只读 db.ledger / db.timeProof（读前调用一次 rebuildLedger，幂等）。
 * 排序与分页对齐后端：分录按账本日升序；证明分项按 (账本日, 活动, 根清单, 身份, 类别, 来源分录) 升序。
 */

const PROOF_PROVENANCE = 'database_cutover_root_binding_v1';
const PROOF_MAX_ROWS = 10_000;
const PROOF_MAX_PAGE_SIZE = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 与后端 Decimal.toString() 同一种渲染：最多四位小数，去掉多余的 0。 */
function decimal(value: number): string {
  return String(Math.round(value * 10_000) / 10_000);
}

function hours(seconds: number): string {
  return String(Math.round((seconds / 3600) * 100) / 100);
}

function sumBy<T>(items: T[], pick: (item: T) => number): number {
  return Math.round(items.reduce((total, item) => total + pick(item), 0) * 10_000) / 10_000;
}

function ledgerTotalsFor(db: MockDb, memberId: string): AppMyParticipationLedgerTotalsDto {
  const mine = db.ledger.filter((entry) => entry.memberId === memberId);
  const inFlight = inFlightTotals(db, memberId);
  return {
    committedServiceHours: decimal(sumBy(mine, (entry) => entry.serviceHoursDelta)),
    committedContributionPoints: decimal(sumBy(mine, (entry) => entry.creditedPointsDelta)),
    inFlightServiceHours: decimal(inFlight.serviceHours),
    inFlightContributionPoints: decimal(inFlight.contributionPoints),
  };
}

function compareProofItems(left: MockTimeProofItem, right: MockTimeProofItem): number {
  return (
    left.ledgerDate.localeCompare(right.ledgerDate) ||
    left.activityId.localeCompare(right.activityId) ||
    (left.rootManifestId ?? '').localeCompare(right.rootManifestId ?? '') ||
    left.participationIdentityId.localeCompare(right.participationIdentityId) ||
    left.sourceCategoryCode.localeCompare(right.sourceCategoryCode) ||
    left.sourceEntryId.localeCompare(right.sourceEntryId)
  );
}

function toProofItem(item: MockTimeProofItem): AppParticipationTimeProofItemDto {
  return {
    ledgerDate: item.ledgerDate,
    activityId: item.activityId,
    rootManifestId: item.rootManifestId,
    participationIdentityId: item.participationIdentityId,
    sourceCategoryCode: item.sourceCategoryCode,
    sourceEntryId: item.sourceEntryId,
    latestCorrectionManifestId: item.latestCorrectionManifestId,
    sourceMode: item.sourceMode,
    recognizedSeconds: item.recognizedSeconds,
  };
}

function proofRangeInvalid(): Error {
  return fail.badRequest('正式参与时长证明日期范围无效', 20238);
}

/** 校验 YYYY-MM-DD 且是真实存在的日历日，返回原字符串。 */
function proofDay(query: Record<string, unknown>, key: string): string {
  const value = qStr(query, key);
  if (!value || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) throw proofRangeInvalid();
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value)
    throw proofRangeInvalid();
  return value;
}

function categorySeconds(
  items: MockTimeProofItem[],
  category: MockTimeProofItem['sourceCategoryCode'],
): number {
  const total = items
    .filter((item) => item.sourceCategoryCode === category)
    .reduce((sum, item) => sum + item.recognizedSeconds, 0);
  if (!Number.isSafeInteger(total) || total < 0)
    throw fail.conflict('正式参与时长证明来源不完整或不一致', 20236);
  return total;
}

export const ledgerRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/my/participation-summary', (ctx): AppMyParticipationSummaryDto => {
    const member = requireMember(ctx);
    rebuildLedger(ctx.db);
    const mine = ctx.db.ledger.filter((entry) => entry.memberId === member.id);
    const ledgerTotals = ledgerTotalsFor(ctx.db, member.id);
    // 正式时长口径：历史认定服务 + 志愿服务；更正冲销净额为负属异常数据，汇总不显示负数。
    const eligibleSeconds = ctx.db.timeProof
      .filter(
        (item) =>
          item.memberId === member.id &&
          (item.sourceCategoryCode === 'legacy_recognized_service' ||
            item.sourceCategoryCode === 'volunteer_service'),
      )
      .reduce((sum, item) => sum + item.recognizedSeconds, 0);
    return {
      totalServiceHours: hours(Math.max(0, eligibleSeconds)),
      activityCount: new Set(mine.map((entry) => entry.activityId)).size,
      // 记录条数 = 账本日行数（身份 × 北京日 去重），不是分录条数。
      recordCount: new Set(mine.map((entry) => `${entry.participationIdentityId}|${entry.ledgerDate}`)).size,
      contributionPoints: ledgerTotals.committedContributionPoints,
      ledgerTotals,
    };
  }),

  route('GET', '/api/app/v1/my/participation-ledger', (ctx) => {
    const member = requireMember(ctx);
    rebuildLedger(ctx.db);
    const activityId = qStr(ctx.query, 'activityId');
    const entryKey = qStr(ctx.query, 'entryKey');
    const entries = ctx.db.ledger
      .filter(
        (entry) =>
          entry.memberId === member.id &&
          (!activityId || entry.activityId === activityId) &&
          (!entryKey || entry.entryKey === entryKey),
      )
      .sort(
        (left, right) =>
          left.ledgerDate.localeCompare(right.ledgerDate) ||
          left.activityId.localeCompare(right.activityId) ||
          left.entryTypeCode.localeCompare(right.entryTypeCode) ||
          left.entryKey.localeCompare(right.entryKey),
      )
      .map((entry): AppParticipationLedgerEntryDto => ({
        entryKey: entry.entryKey,
        activityId: entry.activityId,
        sessionId: entry.sessionId,
        activityTitle: null,
        sessionName: null,
        participationIdentityId: entry.participationIdentityId,
        ledgerDate: entry.ledgerDate,
        entryTypeCode: entry.entryTypeCode,
        serviceHoursDelta: entry.serviceHoursDelta,
        recognizedPointsDelta: entry.recognizedPointsDelta,
        creditedPointsDelta: entry.creditedPointsDelta,
        cappedOutPointsDelta: entry.cappedOutPointsDelta,
        ...(entryKey ? { attendanceSegments: [] } : {}),
      }));
    return pageOf(entries, ctx.query);
  }),

  route('GET', '/api/app/v1/my/participation-time-proof', (ctx): AppParticipationTimeProofResponseDto => {
    const member = requireMember(ctx);
    rebuildLedger(ctx.db);
    const dateFrom = proofDay(ctx.query, 'dateFrom');
    const dateTo = proofDay(ctx.query, 'dateTo');
    const from = Date.parse(`${dateFrom}T00:00:00.000Z`);
    const to = Date.parse(`${dateTo}T00:00:00.000Z`);
    const page = qNum(ctx.query, 'page', 1);
    const pageSize = qNum(ctx.query, 'pageSize', 20);
    if (
      from > to ||
      (to - from) / DAY_MS + 1 > 366 ||
      !Number.isInteger(page) ||
      page < 1 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > PROOF_MAX_PAGE_SIZE
    ) {
      throw proofRangeInvalid();
    }

    const items = ctx.db.timeProof
      .filter(
        (item) => item.memberId === member.id && item.ledgerDate >= dateFrom && item.ledgerDate <= dateTo,
      )
      .sort(compareProofItems);
    if (items.length > PROOF_MAX_ROWS) throw fail.conflict('正式参与时长证明集合超过处理上限', 20237);

    const legacyRecognizedSeconds = categorySeconds(items, 'legacy_recognized_service');
    const volunteerServiceSeconds = categorySeconds(items, 'volunteer_service');
    const trainingSeconds = categorySeconds(items, 'training');
    const organizationSeconds = categorySeconds(items, 'organization');
    const nonCreditableSeconds = categorySeconds(items, 'non_creditable');
    const eligibleServiceSeconds = legacyRecognizedSeconds + volunteerServiceSeconds;
    const offset = (page - 1) * pageSize;

    return {
      proofVersion: LEDGER_CUTOVER.proofVersion,
      cutoverReceiptId: LEDGER_CUTOVER.cutoverReceiptId,
      cutoverAt: LEDGER_CUTOVER.cutoverAt,
      asOf: ctx.now.toISOString(),
      memberId: member.id,
      dateFrom,
      dateTo,
      legacyRecognizedSeconds,
      volunteerServiceSeconds,
      trainingSeconds,
      organizationSeconds,
      nonCreditableSeconds,
      eligibleServiceSeconds,
      // kit 的 hash 在某一段为负数时会带出 '-' 并少一位十六进制，DTO 要求 64 位十六进制：
      // 投影时只做字符归一（去 '-' 后左侧补 0），不改摘要算法；同一集合的摘要仍然稳定。
      proofSetHash: proofSetHash(ctx.db, member.id, dateFrom, dateTo).replace(/-/g, '').padStart(64, '0'),
      isPubliclyVerifiable: false,
      provenance: PROOF_PROVENANCE,
      items: items.slice(offset, offset + pageSize).map(toProofItem),
      total: items.length,
      page,
      pageSize,
    };
  }),
];
