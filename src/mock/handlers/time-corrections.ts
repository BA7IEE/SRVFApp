import type {
  AppActivityTimeCorrectionCommitResultDto,
  AppActivityTimeCorrectionDetailDto,
  AppActivityTimeCorrectionJobDto,
  AppActivityTimeCorrectionListItemDto,
  AppActivityTimeCorrectionPrepareResultDto,
  AppActivityTimeCorrectionResubmitResultDto,
  AppActivityTimeCorrectionReviewResultDto,
  AppActivityTimeCorrectionSubmitResultDto,
} from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import {
  fail,
  findActivity,
  hash,
  isOwner,
  pageOf,
  qStr,
  route,
  type RouteContext,
  type RouteDef,
} from '../kit';
import { rebuildLedger } from '../domain/ledger';
import { buildSegments } from '../domain/segments';
import {
  CODE,
  SETTLEMENT_RESULT_CODES,
  assertSettlementOwner,
  assertSettlementRead,
  assertSettlementReviewer,
  publishTimeLedger,
  settlementContentHash,
  settlementOf,
  timeRevisionOfVersion,
  versionById,
  withCommandKey,
} from './settlement';
import {
  copyBuckets,
  createTimeRevision,
  ensureTimeState,
  latestTimeRevision,
  timeLedgerContentHash,
} from './time-settlement';
import type {
  MockActivity,
  MockDb,
  MockSettlementItem,
  MockSettlementState,
  MockSettlementVersion,
  MockTimeCorrection,
  MockTimeCorrectionEntry,
  MockTimeCorrectionReport,
  MockTimeLedgerEntry,
  MockTimeRevision,
  SettlementResultCode,
} from '../types';

/**
 * 管理端·时长更正：申请（第二版变更集：时长 + 人员结果）→ 审核（通过 / 退回 / 拒绝）→
 * 退回后重新提交 → 准备（新结算版本 + 账本批次）→ 生效（直接生效或后台任务轮询 / 重试）。
 *
 * 状态机与校验顺序照后端 `correction-application.service.ts`：
 * - 申请要求 run ∈ posted / closed / correction_open；基础版本取当前已入账版本；
 *   同一目标已有开放更正 → 20101；有开放更正时 run 进 `correction_open`。
 * - 审核只接受 pending；基础版本或关账修订漂移 ⇒ 置 voided 并交还 run；禁止自审。
 * - 准备要求 approved；生成新版本（prior = 基础版本）与更正批次，run 进 `posting`。
 * - 生效要求 applying + 准备人与生效人同一；旧关账失效、活动关账指针清空（**不自动重新关账**）。
 *
 * 演示口径的偏离（后端有、这里没有）：
 * - 第三版变更集（改写服务段与认定）需要重写现场事实，演示后端不开放，提交即 50100。
 * - 更正账本只落「金额有变动」的根分录（后端对全部根分录各记一对冲销 / 补记，
 *   金额口径一致），避免未变动人员在账本上出现一对互相抵消的分录。
 * - 更正账本按已入账版本保存**累计链**：根分录不改写，每次更正追加一对冲销 / 补记。
 * - 演示后端没有常驻 worker：后台生效任务在每次轮询时推进一档。
 */

const REQUEST_TYPE_CODES = ['result', 'service', 'time', 'points', 'person_identity', 'other'] as const;
const OPEN_STATUSES: readonly MockTimeCorrection['statusCode'][] = [
  'pending',
  'returned',
  'approved',
  'applying',
];
const SUBMITTABLE_RUN_STATUSES = ['posted', 'closed', 'correction_open'] as const;

function invalidChangeSet(): Error {
  return fail.badRequest('更正变更集不符合约定形状', CODE.correctionChangeSetInvalid);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertExactKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  const keys = Object.keys(value);
  if (
    keys.length !== allowed.length ||
    !allowed.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  ) {
    throw invalidChangeSet();
  }
}

function requireId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) throw invalidChangeSet();
  return value;
}

function requireDecimal2(value: unknown, min: number, max: number): number {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,2})(\.\d{1,2})?$/.test(value)) throw invalidChangeSet();
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw invalidChangeSet();
  return parsed;
}

interface ParsedResult {
  participationIdentityId: string;
  resultCode: SettlementResultCode;
  recognizedServiceHours: number;
  recognizedContributionPoints: number;
  adjustmentReason: string | null;
  lateFlag: boolean;
  earlyLeaveFlag: boolean;
}

interface ParsedTimeCorrectionItem {
  rootEntryId: string;
  recognizedSeconds: number;
}

interface ParsedTimeCorrection {
  baseSettlementVersionId: string;
  baseTimeLedgerHash: string;
  reason: string;
  items: ParsedTimeCorrectionItem[];
}

interface ParsedChangeSet {
  schemaVersion: 2;
  results: ParsedResult[];
  segments: [];
  timeCorrection: ParsedTimeCorrection;
}

/** 第二版变更集（人端只接受第二、三版；第一版是旧内部通路）。 */
export function parseChangeSet(raw: unknown): ParsedChangeSet {
  if (!isPlainObject(raw)) throw invalidChangeSet();
  if (raw.schemaVersion === 3) throw fail.notImplemented('事实更正（第三版变更集）暂未在演示后端开放');
  if (raw.schemaVersion !== 2) throw invalidChangeSet();
  assertExactKeys(raw, ['schemaVersion', 'results', 'segments', 'timeCorrection']);
  if (!Array.isArray(raw.segments) || raw.segments.length !== 0) throw invalidChangeSet();
  return {
    schemaVersion: 2,
    results: parseResults(raw.results),
    segments: [],
    timeCorrection: parseTimeCorrection(raw.timeCorrection),
  };
}

function parseResults(raw: unknown): ParsedResult[] {
  if (!Array.isArray(raw) || raw.length > 2000) throw invalidChangeSet();
  const seen = new Set<string>();
  return raw.map((item) => {
    if (!isPlainObject(item)) throw invalidChangeSet();
    assertExactKeys(item, [
      'participationIdentityId',
      'resultCode',
      'recognizedServiceHours',
      'recognizedContributionPoints',
      'adjustmentReason',
      'lateFlag',
      'earlyLeaveFlag',
    ]);
    const participationIdentityId = requireId(item.participationIdentityId);
    if (seen.has(participationIdentityId)) throw invalidChangeSet();
    seen.add(participationIdentityId);
    const resultCode = item.resultCode;
    if (
      typeof resultCode !== 'string' ||
      !SETTLEMENT_RESULT_CODES.includes(resultCode as SettlementResultCode)
    )
      throw invalidChangeSet();
    const recognizedServiceHours = requireDecimal2(item.recognizedServiceHours, 0, 24);
    const recognizedContributionPoints = requireDecimal2(item.recognizedContributionPoints, 0, 999);
    if (resultCode !== 'present' && (recognizedServiceHours !== 0 || recognizedContributionPoints !== 0))
      throw invalidChangeSet();
    let adjustmentReason: string | null = null;
    if (item.adjustmentReason !== null) {
      if (
        typeof item.adjustmentReason !== 'string' ||
        item.adjustmentReason.length === 0 ||
        item.adjustmentReason.length > 500
      ) {
        throw invalidChangeSet();
      }
      adjustmentReason = item.adjustmentReason;
    }
    if (typeof item.lateFlag !== 'boolean' || typeof item.earlyLeaveFlag !== 'boolean')
      throw invalidChangeSet();
    return {
      participationIdentityId,
      resultCode: resultCode as SettlementResultCode,
      recognizedServiceHours,
      recognizedContributionPoints,
      adjustmentReason,
      lateFlag: item.lateFlag,
      earlyLeaveFlag: item.earlyLeaveFlag,
    };
  });
}

function parseTimeCorrection(raw: unknown): ParsedTimeCorrection {
  if (!isPlainObject(raw)) throw invalidChangeSet();
  assertExactKeys(raw, ['baseSettlementVersionId', 'baseTimeLedgerHash', 'reason', 'items']);
  const baseSettlementVersionId = requireId(raw.baseSettlementVersionId);
  if (!baseSettlementVersionId.trim()) throw invalidChangeSet();
  if (typeof raw.baseTimeLedgerHash !== 'string' || !/^[a-f0-9]{64}$/u.test(raw.baseTimeLedgerHash))
    throw invalidChangeSet();
  if (typeof raw.reason !== 'string' || !raw.reason.trim() || raw.reason.length > 500)
    throw invalidChangeSet();
  if (!Array.isArray(raw.items) || raw.items.length === 0 || raw.items.length > 8000)
    throw invalidChangeSet();
  const seen = new Set<string>();
  const items = raw.items
    .map((item) => {
      if (!isPlainObject(item)) throw invalidChangeSet();
      assertExactKeys(item, ['rootEntryId', 'recognizedSeconds']);
      const rootEntryId = requireId(item.rootEntryId);
      if (!rootEntryId.trim() || seen.has(rootEntryId)) throw invalidChangeSet();
      seen.add(rootEntryId);
      const recognizedSeconds = item.recognizedSeconds;
      if (
        typeof recognizedSeconds !== 'number' ||
        !Number.isInteger(recognizedSeconds) ||
        recognizedSeconds < 0 ||
        recognizedSeconds > 2147483647
      ) {
        throw invalidChangeSet();
      }
      return { rootEntryId, recognizedSeconds };
    })
    .sort((left, right) => left.rootEntryId.localeCompare(right.rootEntryId));
  return { baseSettlementVersionId, baseTimeLedgerHash: raw.baseTimeLedgerHash, reason: raw.reason, items };
}

// ───────────────────────── 读取 ─────────────────────────

function findRequest(db: MockDb, activityId: string, requestId: string): MockTimeCorrection {
  const request = db.timeCorrections.find(
    (candidate) => candidate.activityId === activityId && candidate.requestId === requestId,
  );
  if (!request) throw fail.conflict('更正申请不存在', CODE.timeSettlementReferenceUnavailable);
  return request;
}

function postedVersionOf(state: MockSettlementState | undefined): MockSettlementVersion | undefined {
  if (!state) return undefined;
  return state.versions
    .filter((version) => version.statusCode === 'posted')
    .reduce<MockSettlementVersion | undefined>(
      (best, version) => (!best || version.version > best.version ? version : best),
      undefined,
    );
}

function activeClosureRevision(state: MockSettlementState | undefined): number {
  return state?.closure && state.closure.statusCode === 'active' ? state.closure.revision : 0;
}

/** 没有开放更正了 ⇒ run 交回常态（有生效关账就是 closed，否则 posted）。 */
function releaseRun(state: MockSettlementState): string {
  const statusCode = activeClosureRevision(state) > 0 ? 'closed' : 'posted';
  state.run.statusCode = statusCode;
  return statusCode;
}

function baseItemsOf(state: MockSettlementState, version: MockSettlementVersion): MockSettlementItem[] {
  return (state.items[version.id] ?? []).filter((item) => item.decisionCode === 'determined');
}

function resultsChanged(baseItems: readonly MockSettlementItem[], results: readonly ParsedResult[]): boolean {
  const byIdentity = new Map(baseItems.map((item) => [item.identityId, item]));
  return results.some((change) => {
    const base = byIdentity.get(change.participationIdentityId);
    if (!base) return true;
    return (
      base.resultCode !== change.resultCode ||
      (base.recognizedServiceHours ?? 0).toFixed(2) !== change.recognizedServiceHours.toFixed(2) ||
      (base.recognizedContributionPoints ?? 0).toFixed(2) !==
        change.recognizedContributionPoints.toFixed(2) ||
      base.adjustmentReason !== change.adjustmentReason ||
      base.lateFlag !== change.lateFlag ||
      base.earlyLeaveFlag !== change.earlyLeaveFlag
    );
  });
}

/** 冻结的来源集合摘要（后端 `CorrectionTimeSourceProof.sourceSetHash`）。 */
function sourceProofHashOf(
  db: MockDb,
  activity: MockActivity,
  baseSettlementVersionId: string,
): string | null {
  const revision = timeRevisionOfVersion(db.timeSettlement[activity.id], baseSettlementVersionId);
  if (!revision) return null;
  return hash(
    'correction-source-proof-v1',
    revision.timeRevisionId,
    revision.bucketContentHash,
    revision.sourceCount,
  );
}

// ───────────────────────── 时长更正锚点与分录 ─────────────────────────

export interface TimeCorrectionAnchor {
  rootManifestId: string;
  rootRevision: MockTimeRevision;
  baseContentHash: string;
  predecessor: MockTimeCorrectionReport | null;
  roots: MockTimeLedgerEntry[];
  /** rootEntryId → 前序补记（当前有效金额的来源）。 */
  previous: Map<string, MockTimeCorrectionEntry>;
}

/** 后端 `ParticipationTimeCorrectionService.source`：基础版本的时长基准 + 根分录 + 前序补记。 */
export function readTimeCorrectionAnchor(
  db: MockDb,
  activity: MockActivity,
  baseVersion: MockSettlementVersion,
): TimeCorrectionAnchor {
  const time = db.timeSettlement[activity.id];
  const rootRevision = timeRevisionOfVersion(time, baseVersion.id);
  const roots = rootRevision ? (time?.ledger[rootRevision.timeRevisionId] ?? []) : [];
  if (!time || !rootRevision || !rootRevision.manifestId || roots.length === 0) {
    throw fail.conflict('基础版本没有可更正的时间基准', CODE.timeLedgerSourceInvalid);
  }
  const predecessor = time.correctionLedgers[baseVersion.id] ?? null;
  const baseContentHash = predecessor
    ? predecessor.contentHash
    : timeLedgerContentHash(rootRevision.manifestId, roots);
  const previous = new Map<string, MockTimeCorrectionEntry>();
  if (predecessor) {
    for (const entry of predecessor.entries) {
      if (entry.entryTypeCode === 'credit') previous.set(entry.rootEntryId, entry);
    }
  }
  return {
    rootManifestId: rootRevision.manifestId,
    rootRevision,
    baseContentHash,
    predecessor,
    roots,
    previous,
  };
}

interface BuiltCorrectionEntries {
  entries: MockTimeCorrectionEntry[];
  changedRootIds: Set<string>;
}

/** 后端 `buildParticipationTimeCorrection`：每个根分录一对冲销 / 补记；冲销按当前有效金额。 */
export function buildTimeCorrectionEntries(
  anchor: TimeCorrectionAnchor,
  manifestId: string,
  items: readonly ParsedTimeCorrectionItem[],
): BuiltCorrectionEntries {
  if (items.length !== anchor.roots.length) {
    throw fail.conflict('更正项必须覆盖基础版本的全部时长分录', CODE.timeLedgerSourceInvalid);
  }
  const replacements = new Map(items.map((item) => [item.rootEntryId, item.recognizedSeconds]));
  const entries: MockTimeCorrectionEntry[] = [];
  const changedRootIds = new Set<string>();
  for (const root of [...anchor.roots].sort((left, right) => left.id.localeCompare(right.id))) {
    const replacement = replacements.get(root.id);
    if (replacement === undefined)
      throw fail.conflict('更正项必须覆盖基础版本的全部时长分录', CODE.timeLedgerSourceInvalid);
    const prior = anchor.previous.get(root.id);
    const before = prior ? prior.secondsDelta : root.recognizedSeconds;
    if (before !== replacement) changedRootIds.add(root.id);
    entries.push({
      id: `${manifestId}:${root.id}:reversal`,
      rootEntryId: root.id,
      reversesCorrectionEntryId: prior?.id ?? null,
      participationIdentityId: root.participationIdentityId,
      categoryCode: root.categoryCode,
      entryTypeCode: 'reversal',
      secondsDelta: before === 0 ? 0 : -before,
    });
    entries.push({
      id: `${manifestId}:${root.id}:credit`,
      rootEntryId: root.id,
      reversesCorrectionEntryId: null,
      participationIdentityId: root.participationIdentityId,
      categoryCode: root.categoryCode,
      entryTypeCode: 'credit',
      secondsDelta: replacement,
    });
  }
  return { entries, changedRootIds };
}

/** 申请 / 重新提交 / 准备都要过的时长基准校验。 */
function assertTimeCorrectionSource(
  db: MockDb,
  activity: MockActivity,
  baseVersion: MockSettlementVersion,
  change: ParsedTimeCorrection,
  manifestId: string,
): BuiltCorrectionEntries {
  if (change.baseSettlementVersionId !== baseVersion.id) {
    throw fail.conflict('更正引用的基础结算版本与当前已入账版本不一致', CODE.timeLedgerSourceInvalid);
  }
  const anchor = readTimeCorrectionAnchor(db, activity, baseVersion);
  if (anchor.baseContentHash !== change.baseTimeLedgerHash) {
    throw fail.conflict('基础时长账本已变化，请刷新后重新发起更正', CODE.timeLedgerSourceInvalid);
  }
  return buildTimeCorrectionEntries(anchor, manifestId, change.items);
}

function assertChangeSetResolvable(
  state: MockSettlementState,
  baseVersion: MockSettlementVersion,
  changeSet: ParsedChangeSet,
): void {
  const baseIdentities = new Set(baseItemsOf(state, baseVersion).map((item) => item.identityId));
  for (const change of changeSet.results) {
    if (!baseIdentities.has(change.participationIdentityId)) throw invalidChangeSet();
  }
}

function assertNoOpenRequest(db: MockDb, activityId: string, participationIdentityId: string | null): void {
  const open = db.timeCorrections.find(
    (request) =>
      request.activityId === activityId &&
      request.participationIdentityId === participationIdentityId &&
      OPEN_STATUSES.includes(request.statusCode),
  );
  if (open) throw fail.conflict('该更正目标已有处理中的申请', CODE.correctionTargetAlreadyOpen);
}

export function requestHashOf(request: MockTimeCorrection): string {
  return hash(
    'correction-request-v1',
    request.requestId,
    JSON.stringify(request.requestedChangeJson),
    request.reason,
    request.requestTypeCode,
  );
}

/** 更正清单摘要：只覆盖本次清单自己的分录（不含前序链）。 */
export function correctionReportHash(
  manifestId: string,
  entries: readonly MockTimeCorrectionEntry[],
): string {
  return hash(
    'time-correction-manifest-v1',
    manifestId,
    entries.map((entry) => `${entry.id}:${entry.secondsDelta}`).join('\n'),
  );
}

// ───────────────────────── 申请 ─────────────────────────

function readSubmitInput(body: Record<string, unknown>) {
  const requestTypeCode = body.requestTypeCode;
  if (
    typeof requestTypeCode !== 'string' ||
    !REQUEST_TYPE_CODES.includes(requestTypeCode as (typeof REQUEST_TYPE_CODES)[number])
  ) {
    throw invalidChangeSet();
  }
  const changeSet = parseChangeSet(body.requestedChangeJson);
  const reason = body.reason;
  if (typeof reason !== 'string' || reason.trim().length === 0 || reason.length > 1024)
    throw fail.badRequest('请填写更正原因');
  const attachmentIds = body.attachmentIds;
  if (
    attachmentIds !== undefined &&
    (!Array.isArray(attachmentIds) || attachmentIds.some((id) => typeof id !== 'string'))
  ) {
    throw fail.badRequest('附件标识不正确');
  }
  const operationKey = body.operationKey;
  if (typeof operationKey !== 'string' || operationKey.length === 0)
    throw fail.badRequest('operationKey 必填');
  return {
    requestTypeCode: requestTypeCode as MockTimeCorrection['requestTypeCode'],
    changeSet,
    reason: reason.trim(),
    attachmentIds: (attachmentIds as string[] | undefined) ?? [],
    operationKey,
    participationIdentityId:
      typeof body.participationIdentityId === 'string' ? body.participationIdentityId : null,
  };
}

function createRequest(
  ctx: RouteContext,
  activity: MockActivity,
  state: MockSettlementState,
  input: ReturnType<typeof readSubmitInput>,
  baseVersion: MockSettlementVersion,
  resubmittedFromRequestId: string | null,
): AppActivityTimeCorrectionSubmitResultDto {
  const db = ctx.db;
  const request: MockTimeCorrection = {
    requestId: ctx.id('tc'),
    activityId: activity.id,
    requestVersion: 1,
    baseSettlementVersionId: baseVersion.id,
    baseClosureRevision: activeClosureRevision(state),
    statusCode: 'pending',
    requestTypeCode: input.requestTypeCode,
    participationIdentityId: input.participationIdentityId,
    // 与后端 serializeHumanCorrectionRequest 一致，审批和生效时会再按十进制文本读取。
    requestedChangeJson: {
      ...input.changeSet,
      results: input.changeSet.results.map((row) => ({
        ...row,
        recognizedServiceHours: row.recognizedServiceHours.toFixed(2),
        recognizedContributionPoints: row.recognizedContributionPoints.toFixed(2),
      })),
    },
    reason: input.reason,
    attachmentIds: input.attachmentIds,
    submittedByUserId: ctx.user?.id ?? '',
    submittedByMemberId: ctx.member?.id ?? null,
    submittedAt: ctx.now.toISOString(),
    reviewedByUserId: null,
    reviewedAt: null,
    reviewNote: null,
    evidenceStatusCode: 'not_frozen',
    resubmittedFromRequestId,
    resubmittedSuccessorRequestId: null,
    application: null,
    job: null,
  };
  db.timeCorrections.push(request);
  if (resubmittedFromRequestId) {
    findRequest(db, activity.id, resubmittedFromRequestId).resubmittedSuccessorRequestId = request.requestId;
  }
  state.run.statusCode = 'correction_open';
  return {
    requestId: request.requestId,
    requestVersion: request.requestVersion,
    activityId: activity.id,
    settlementRunId: state.run.id,
    baseSettlementVersionId: baseVersion.id,
    // 演示库没有「结果修订」这一层记录，基础结果修订标识留空。
    baseResultRevisionId: null,
    baseClosureRevision: activeClosureRevision(state),
    statusCode: 'pending',
    replayed: false,
  };
}

function submitCorrection(
  ctx: RouteContext,
  activity: MockActivity,
): AppActivityTimeCorrectionSubmitResultDto {
  assertSettlementOwner(ctx, activity);
  const db = ctx.db;
  const input = readSubmitInput(ctx.body);
  const state = settlementOf(db, activity.id);
  if (!state) throw fail.conflict('当前结算状态不允许发起更正', CODE.correctionSubmitRunStatusInvalid);
  return withCommandKey(
    ctx,
    `correction-submit:${activity.id}`,
    input.operationKey,
    {
      activityId: activity.id,
      requestedChangeJson: input.changeSet,
      reason: input.reason,
      participationIdentityId: input.participationIdentityId,
    },
    CODE.correctionOperationKeyConflict,
    () => {
      if (
        !SUBMITTABLE_RUN_STATUSES.includes(state.run.statusCode as (typeof SUBMITTABLE_RUN_STATUSES)[number])
      ) {
        throw fail.conflict('当前结算状态不允许发起更正', CODE.correctionSubmitRunStatusInvalid);
      }
      const baseVersion = postedVersionOf(state);
      if (!baseVersion)
        throw fail.conflict('尚无已入账的结算版本，不可更正', CODE.correctionSubmitBaseVersionInvalid);
      assertChangeSetResolvable(state, baseVersion, input.changeSet);
      const built = assertTimeCorrectionSource(
        db,
        activity,
        baseVersion,
        input.changeSet.timeCorrection,
        'validation',
      );
      if (
        !built.changedRootIds.size &&
        !resultsChanged(baseItemsOf(state, baseVersion), input.changeSet.results)
      ) {
        throw invalidChangeSet();
      }
      assertNoOpenRequest(db, activity.id, input.participationIdentityId);
      return createRequest(ctx, activity, state, input, baseVersion, null);
    },
  );
}

function detectBaseDrift(state: MockSettlementState, request: MockTimeCorrection) {
  const current = postedVersionOf(state);
  const currentClosureRevision = activeClosureRevision(state);
  if (
    current?.id === request.baseSettlementVersionId &&
    currentClosureRevision === (request.baseClosureRevision ?? 0)
  )
    return null;
  return {
    baseSettlementVersionId: request.baseSettlementVersionId,
    currentSettlementVersionId: current?.id ?? null,
    baseClosureRevision: request.baseClosureRevision ?? 0,
    currentClosureRevision,
  };
}

function resubmitCorrection(
  ctx: RouteContext,
  activity: MockActivity,
  requestId: string,
): AppActivityTimeCorrectionResubmitResultDto {
  assertSettlementOwner(ctx, activity);
  const db = ctx.db;
  const input = readSubmitInput(ctx.body);
  const state = settlementOf(db, activity.id);
  if (!state) throw fail.conflict('更正申请不存在', CODE.timeSettlementReferenceUnavailable);
  const previous = findRequest(db, activity.id, requestId);
  const actorId = ctx.user?.id ?? '';
  return withCommandKey(
    ctx,
    `correction-resubmit:${activity.id}:${requestId}`,
    input.operationKey,
    { activityId: activity.id, requestId, requestedChangeJson: input.changeSet, reason: input.reason },
    CODE.correctionOperationKeyConflict,
    () => {
      if (previous.statusCode !== 'returned') {
        throw fail.conflict('该更正申请当前不可重新提交', CODE.correctionReviewStatusInvalid);
      }
      if (previous.submittedByUserId !== actorId) throw fail.forbidden('只有原提交人可以重新提交', 40300);
      if (previous.participationIdentityId !== input.participationIdentityId) throw invalidChangeSet();
      if (state.run.statusCode !== 'correction_open') {
        throw fail.conflict('当前结算状态不允许重新提交更正', CODE.correctionSubmitRunStatusInvalid);
      }
      const drift = detectBaseDrift(state, previous);
      if (drift) {
        previous.statusCode = 'voided';
        releaseRun(state);
        return {
          outcome: 'voided',
          requestId: previous.requestId,
          baseSettlementVersionId: drift.baseSettlementVersionId,
          currentSettlementVersionId: toNullable(drift.currentSettlementVersionId),
          baseClosureRevision: drift.baseClosureRevision,
        };
      }
      const baseVersion = postedVersionOf(state);
      if (!baseVersion)
        throw fail.conflict('尚无已入账的结算版本，不可更正', CODE.correctionSubmitBaseVersionInvalid);
      assertChangeSetResolvable(state, baseVersion, input.changeSet);
      const built = assertTimeCorrectionSource(
        db,
        activity,
        baseVersion,
        input.changeSet.timeCorrection,
        'validation',
      );
      if (
        !built.changedRootIds.size &&
        !resultsChanged(baseItemsOf(state, baseVersion), input.changeSet.results)
      ) {
        throw invalidChangeSet();
      }
      previous.statusCode = 'voided';
      assertNoOpenRequest(db, activity.id, input.participationIdentityId);
      return {
        outcome: 'resubmitted',
        ...createRequest(ctx, activity, state, input, baseVersion, previous.requestId),
      };
    },
  );
}

// ───────────────────────── 审核 ─────────────────────────

function reviewCorrection(
  ctx: RouteContext,
  activity: MockActivity,
  requestId: string,
): AppActivityTimeCorrectionReviewResultDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  if (!state) throw fail.conflict('更正申请不存在', CODE.timeSettlementReferenceUnavailable);
  const request = findRequest(db, activity.id, requestId);
  assertSettlementReviewer(ctx, activity);
  const actorId = ctx.user?.id ?? '';
  const actionCode = ctx.body.actionCode;
  if (actionCode !== 'approve' && actionCode !== 'return' && actionCode !== 'reject')
    throw fail.badRequest('审核动作不正确');
  if (ctx.body.expectedRequestVersion !== request.requestVersion) {
    throw fail.conflict('更正申请已变化，请刷新后重新审核', CODE.correctionReviewStatusInvalid);
  }
  const note =
    typeof ctx.body.note === 'string' && ctx.body.note.trim().length > 0 ? ctx.body.note.trim() : null;
  const targetStatus: MockTimeCorrection['statusCode'] =
    actionCode === 'approve' ? 'approved' : actionCode === 'return' ? 'returned' : 'rejected';

  // 幂等：同一个人对同一条申请重复审同一个动作 ⇒ 原样返回。
  if (
    request.statusCode === targetStatus &&
    request.reviewedByUserId === actorId &&
    request.reviewNote === note
  ) {
    return {
      outcome: 'reviewed',
      requestId: request.requestId,
      statusCode: request.statusCode,
      runStatus: state.run.statusCode,
      reviewedByUserId: actorId,
      replayed: true,
    };
  }
  if (request.statusCode !== 'pending') {
    throw fail.conflict('该更正申请当前不可审核', CODE.correctionReviewStatusInvalid);
  }
  // 基础版本变化 ⇒ 置 voided 并要求新申请（刻意排在人员隔离之前）。
  const drift = detectBaseDrift(state, request);
  if (drift) {
    request.statusCode = 'voided';
    const runStatus = releaseRun(state);
    return {
      outcome: 'voided',
      requestId: request.requestId,
      runStatus,
      currentSettlementVersionId: toNullable(drift.currentSettlementVersionId),
      replayed: false,
    };
  }
  if (request.submittedByUserId === actorId) {
    throw fail.conflict('不可审核自己提交的更正申请', CODE.correctionReviewSelfForbidden);
  }
  request.statusCode = targetStatus;
  request.reviewedByUserId = actorId;
  request.reviewedAt = ctx.now.toISOString();
  request.reviewNote = note;
  // 拒绝不再占住目标 ⇒ run 交回常态；通过 / 退回仍占住。
  const runStatus = targetStatus === 'rejected' ? releaseRun(state) : state.run.statusCode;
  return {
    outcome: 'reviewed',
    requestId: request.requestId,
    statusCode: targetStatus,
    runStatus,
    reviewedByUserId: actorId,
    replayed: false,
  };
}

// ───────────────────────── 准备 ─────────────────────────

function prepareCorrection(
  ctx: RouteContext,
  activity: MockActivity,
  requestId: string,
): AppActivityTimeCorrectionPrepareResultDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  if (!state) throw fail.conflict('更正申请不存在', CODE.timeSettlementReferenceUnavailable);
  const request = findRequest(db, activity.id, requestId);
  assertSettlementReviewer(ctx, activity);
  const actorId = ctx.user?.id ?? '';
  if (ctx.body.expectedBaseSettlementVersionId !== request.baseSettlementVersionId) {
    throw fail.conflict('更正申请的基础结算版本已变化', CODE.correctionBaseVersionChanged);
  }
  const sourceProofHash = sourceProofHashOf(db, activity, request.baseSettlementVersionId);
  return withCommandKey(
    ctx,
    `correction-prepare:${activity.id}:${requestId}`,
    ctx.body.operationKey,
    {
      activityId: activity.id,
      requestId,
      expectedBaseSettlementVersionId: ctx.body.expectedBaseSettlementVersionId,
    },
    CODE.correctionOperationKeyConflict,
    () => {
      const existing = request.application;
      if (existing) {
        return {
          requestId: request.requestId,
          applicationId: existing.applicationId,
          postingBatchId: existing.postingBatchId,
          settlementVersionId: existing.settlementVersionId,
          requestHash: existing.requestHash,
          sourceProofHash: toNullable(sourceProofHash),
          replayed: true,
        };
      }
      if (request.statusCode !== 'approved') {
        throw fail.conflict('该更正申请当前不可准备', CODE.correctionApplyStatusInvalid);
      }
      if (detectBaseDrift(state, request)) {
        request.statusCode = 'voided';
        releaseRun(state);
        throw fail.conflict('更正申请的基础版本已变化，请重新发起更正', CODE.correctionBaseVersionChanged);
      }

      const changeSet = parseChangeSet(request.requestedChangeJson);
      const baseVersion = versionById(state, request.baseSettlementVersionId);
      if (!baseVersion)
        throw fail.conflict('更正申请的基础结算版本不存在', CODE.correctionSubmitBaseVersionInvalid);
      const built = assertTimeCorrectionSource(
        db,
        activity,
        baseVersion,
        changeSet.timeCorrection,
        'validation',
      );
      if (!built.changedRootIds.size && !resultsChanged(baseItemsOf(state, baseVersion), changeSet.results)) {
        throw invalidChangeSet();
      }

      // 新结算版本：基础版本的结果 + 变更集里的人员结果。
      const changes = new Map(changeSet.results.map((change) => [change.participationIdentityId, change]));
      const volunteer = request.requestTypeCode === 'points' && changes.size === 1 && !built.changedRootIds.size
        ? built.entries.find((e) => e.participationIdentityId === request.participationIdentityId &&
            e.categoryCode === 'volunteer_service' && e.entryTypeCode === 'credit')
        : undefined;
      const resolved: MockSettlementItem[] = (state.items[baseVersion.id] ?? []).map((item) => {
        const change = changes.get(item.identityId);
        if (!change) return { ...item };
        const pointsOnly = volunteer?.participationIdentityId === item.identityId &&
          change.resultCode === 'present' && item.resultCode === change.resultCode &&
          item.lateFlag === change.lateFlag && item.earlyLeaveFlag === change.earlyLeaveFlag &&
          item.recognizedContributionPoints !== change.recognizedContributionPoints &&
          (volunteer.secondsDelta / 3600).toFixed(2) === change.recognizedServiceHours.toFixed(2);
        return {
          ...item,
          decisionCode: 'determined',
          resultCode: change.resultCode,
          recognizedServiceHours: pointsOnly ? item.recognizedServiceHours : change.recognizedServiceHours,
          recognizedContributionPoints: change.recognizedContributionPoints,
          calculatedServiceHours: item.calculatedServiceHours ?? change.recognizedServiceHours,
          calculatedContributionPoints:
            item.calculatedContributionPoints ?? change.recognizedContributionPoints,
          adjustmentReason: change.adjustmentReason,
          lateFlag: change.lateFlag,
          earlyLeaveFlag: change.earlyLeaveFlag,
        };
      });
      const seal = state.seals.find((candidate) => candidate.id === baseVersion.evidenceSealId);
      if (!seal) throw fail.conflict('基础版本的封场凭证不存在', CODE.timeLedgerSourceInvalid);
      const version = state.versions.reduce((max, candidate) => Math.max(max, candidate.version), 0) + 1;
      const newVersion: MockSettlementVersion = {
        ...baseVersion,
        id: ctx.id('sv'),
        version,
        // 演示库的版本状态没有「终审通过待入账」这一档：准备好的更正版本先记为已提交，
        // 生效时翻成已入账（账本的「在途」口径与后端一致）。
        statusCode: 'submitted',
        submittedAt: ctx.now.toISOString(),
        priorVersionId: baseVersion.id,
        returnFromStage: null,
        returnReason: null,
        postingBatchId: null,
        createdAt: ctx.now.toISOString(),
        submittedByUserId: request.submittedByUserId,
        firstReviewedByUserId: null,
        finalReviewedByUserId: null,
        resultRowCount: resolved.filter((item) => item.decisionCode === 'determined').length,
      };
      newVersion.contentHash = settlementContentHash(activity, state.run.id, seal, newVersion, resolved);
      state.versions.push(newVersion);
      state.items[newVersion.id] = resolved;

      const postingBatchId = ctx.id('pb');
      const requestHash = requestHashOf(request);
      request.application = {
        applicationId: ctx.id('ca'),
        postingBatchId,
        settlementVersionId: newVersion.id,
        requestHash,
        preparedByUserId: actorId,
        preparedAt: ctx.now.toISOString(),
        committedAt: null,
      };
      request.statusCode = 'applying';
      request.evidenceStatusCode = 'frozen';
      state.run.statusCode = 'posting';
      state.run.currentSubmittedVersion = newVersion.version;

      // 更正不改写根分录：新版本挂一条沿用根清单金额的时长修订，差额记在更正账本里。
      const time = ensureTimeState(db, activity);
      const baseRevision = timeRevisionOfVersion(time, baseVersion.id);
      if (baseRevision && baseRevision.manifestId) {
        const created = createTimeRevision(db, activity, {
          timeRevisionId: ctx.id('ts'),
          revision: (latestTimeRevision(time)?.revision ?? 0) + 1,
          kindCode: 'submitted',
          settlementVersionId: newVersion.id,
          settlementVersion: newVersion.version,
          settlementRunId: state.run.id,
          sourceDraftTimeRevisionId: null,
          seal,
          contentHash: newVersion.contentHash,
          built: {
            buckets: [],
            bucketCount: 0,
            sourceCount: 0,
            bucketContentHash: baseRevision.bucketContentHash,
          },
          postingBatchId: null,
          manifestId: baseRevision.manifestId,
          createdAt: ctx.now.toISOString(),
        });
        const bucketIdMap = copyBuckets(time, baseRevision, created);
        created.bucketCount = baseRevision.bucketCount;
        created.sourceCount = baseRevision.sourceCount;
        time.ledger[created.timeRevisionId] = (time.ledger[baseRevision.timeRevisionId] ?? []).map(
          (entry) => ({
            ...entry,
            bucketId: bucketIdMap.get(entry.bucketId) ?? entry.bucketId,
          }),
        );
      }

      return {
        requestId: request.requestId,
        applicationId: request.application.applicationId,
        postingBatchId,
        settlementVersionId: newVersion.id,
        requestHash,
        sourceProofHash: toNullable(sourceProofHash),
        replayed: false,
      };
    },
  );
}

// ───────────────────────── 生效 ─────────────────────────

function applyCommit(
  ctx: RouteContext,
  activity: MockActivity,
  state: MockSettlementState,
  request: MockTimeCorrection,
): AppActivityTimeCorrectionCommitResultDto {
  const db = ctx.db;
  const application = request.application;
  if (!application) throw fail.conflict('该更正申请尚未准备', CODE.correctionApplyStatusInvalid);
  const newVersion = versionById(state, application.settlementVersionId);
  const baseVersion = versionById(state, request.baseSettlementVersionId);
  if (!newVersion || !baseVersion)
    throw fail.conflict('更正生成的结算版本不存在', CODE.correctionApplyStatusInvalid);

  // 生效是原子的：先把要写的东西全部算出来（任何一步不满足都在改动之前抛出），再一次性切换。
  const time = db.timeSettlement[activity.id];
  const revision = timeRevisionOfVersion(time, newVersion.id);
  let correction: {
    manifestId: string;
    anchor: TimeCorrectionAnchor;
    own: MockTimeCorrectionEntry[];
    manifestEntries: MockTimeCorrectionEntry[];
  } | null = null;
  if (time && revision && revision.manifestId) {
    // 按基础版本重算一遍更正分录（后端 `assertComplete` 同样只依据根清单与前序补记）。
    const changeSet = parseChangeSet(request.requestedChangeJson);
    const anchor = readTimeCorrectionAnchor(db, activity, baseVersion);
    const manifestId = `tlm-${revision.timeRevisionId}`;
    const built = buildTimeCorrectionEntries(anchor, manifestId, changeSet.timeCorrection.items);
    correction = {
      manifestId,
      anchor,
      own: built.entries.filter((entry) => built.changedRootIds.has(entry.rootEntryId)),
      manifestEntries: built.entries,
    };
  }
  const committedAt = ctx.now.toISOString();

  newVersion.statusCode = 'posted';
  newVersion.postingBatchId = application.postingBatchId;
  newVersion.finalReviewedByUserId = ctx.user?.id ?? null;
  state.run.statusCode = 'posted';
  state.run.currentPostedVersion = newVersion.version;
  // 旧关账失效：活动不再有生效的闭环（后端清空关账指针；演示库只有一格关账记录）。
  state.closure = null;
  state.run.currentClosureRevision = null;
  activity.closureStatus = 'published';
  activity.nextAction = '重新关账';
  application.committedAt = committedAt;
  request.statusCode = 'applied';
  if (request.job) {
    request.job.stage = 'applied';
    request.job.applied = true;
    request.job.retryAllowed = false;
  }

  publishTimeLedger(db, activity, newVersion);
  if (time && correction) {
    time.correctionLedgers[newVersion.id] = {
      manifestId: correction.manifestId,
      postingBatchId: application.postingBatchId,
      settlementVersionId: newVersion.id,
      baseSettlementVersionId: request.baseSettlementVersionId,
      rootManifestId: correction.anchor.rootManifestId,
      predecessorManifestId: correction.anchor.predecessor?.manifestId ?? null,
      contentHash: correctionReportHash(correction.manifestId, correction.manifestEntries),
      manifestEntries: correction.manifestEntries,
      entries: [...(correction.anchor.predecessor?.entries ?? []), ...correction.own],
      createdAt: committedAt,
    };
  }
  rebuildLedger(db);

  return {
    requestId: request.requestId,
    applicationId: application.applicationId,
    postingBatchId: application.postingBatchId,
    settlementVersionId: newVersion.id,
    settlementVersion: newVersion.version,
    correctionStatus: 'applied',
    applicationStatus: 'committed',
    replayed: false,
  };
}

function commitCorrection(
  ctx: RouteContext,
  activity: MockActivity,
  requestId: string,
): AppActivityTimeCorrectionCommitResultDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  if (!state) throw fail.conflict('更正申请不存在', CODE.timeSettlementReferenceUnavailable);
  const request = findRequest(db, activity.id, requestId);
  assertSettlementReviewer(ctx, activity);
  const actorId = ctx.user?.id ?? '';
  const application = request.application;
  if (ctx.body.expectedBaseSettlementVersionId !== request.baseSettlementVersionId) {
    throw fail.conflict('更正申请的基础结算版本已变化', CODE.correctionBaseVersionChanged);
  }
  if (
    !application ||
    application.applicationId !== ctx.body.correctionApplicationId ||
    application.postingBatchId !== ctx.body.postingBatchId ||
    application.preparedByUserId !== actorId
  ) {
    throw fail.conflict('更正生效目标不正确', CODE.correctionApplyStatusInvalid);
  }
  return withCommandKey(
    ctx,
    `correction-commit:${activity.id}:${requestId}`,
    ctx.body.operationKey,
    {
      activityId: activity.id,
      requestId,
      applicationId: application.applicationId,
      postingBatchId: application.postingBatchId,
    },
    CODE.correctionOperationKeyConflict,
    () => {
      if (application.committedAt !== null) {
        const version = versionById(state, application.settlementVersionId);
        return {
          requestId: request.requestId,
          applicationId: application.applicationId,
          postingBatchId: application.postingBatchId,
          settlementVersionId: application.settlementVersionId,
          settlementVersion: version?.version ?? 0,
          correctionStatus: 'applied',
          applicationStatus: 'committed',
          replayed: true,
        };
      }
      if (request.statusCode !== 'applying') {
        throw fail.conflict('该更正申请当前不可生效', CODE.correctionApplyStatusInvalid);
      }
      return applyCommit(ctx, activity, state, request);
    },
  );
}

// ───────────────────────── 后台生效任务 ─────────────────────────

function jobDto(request: MockTimeCorrection): AppActivityTimeCorrectionJobDto {
  const job = request.job;
  const application = request.application;
  if (!job || !application) throw fail.notFound('后台任务不存在');
  return {
    jobId: job.jobId,
    correctionApplicationId: application.applicationId,
    postingBatchId: application.postingBatchId,
    stage: job.stage,
    applied: job.applied,
    completedUnits: job.applied ? 1 : 0,
    totalUnits: 1,
    segmentCount: 0,
    attempt: job.attempt,
    retryAllowed: job.retryAllowed,
  };
}

function isUnapplied(request: MockTimeCorrection): boolean {
  return request.statusCode === 'applying' && request.application?.committedAt === null;
}

function enqueueJob(
  ctx: RouteContext,
  activity: MockActivity,
  requestId: string,
): AppActivityTimeCorrectionJobDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  if (!state) throw fail.conflict('更正申请不存在', CODE.timeSettlementReferenceUnavailable);
  const request = findRequest(db, activity.id, requestId);
  assertSettlementReviewer(ctx, activity);
  const actorId = ctx.user?.id ?? '';
  const application = request.application;
  if (
    !application ||
    application.applicationId !== ctx.body.correctionApplicationId ||
    application.postingBatchId !== ctx.body.postingBatchId ||
    request.baseSettlementVersionId !== ctx.body.expectedBaseSettlementVersionId ||
    application.preparedByUserId !== actorId
  ) {
    throw fail.conflict('后台生效目标不正确', CODE.correctionApplyStatusInvalid);
  }
  parseChangeSet(request.requestedChangeJson);
  if (typeof ctx.body.operationKey !== 'string' || ctx.body.operationKey.length === 0)
    throw fail.badRequest('operationKey 必填');
  if (!timeRevisionOfVersion(db.timeSettlement[activity.id], application.settlementVersionId)) {
    throw fail.conflict('后台生效目标不正确', CODE.correctionApplyStatusInvalid);
  }
  if (request.job) {
    // 同一批次已有任务：同一操作人原样返回，换人按操作键冲突拒绝。
    if (application.preparedByUserId !== actorId)
      throw fail.conflict('相同操作标识已用于其它内容', CODE.correctionOperationKeyConflict);
    return jobDto(request);
  }
  const applied = application.committedAt !== null;
  if (!applied && !isUnapplied(request)) {
    throw fail.conflict('该更正申请当前不可生效', CODE.correctionApplyStatusInvalid);
  }
  request.job = {
    jobId: ctx.id('cj'),
    createdAt: ctx.now.toISOString(),
    stage: applied ? 'applied' : 'queued',
    applied,
    attempt: 1,
    retryAllowed: false,
  };
  return jobDto(request);
}

function listJobs(ctx: RouteContext, activity: MockActivity) {
  assertSettlementReviewer(ctx, activity);
  const requestId = qStr(ctx.query, 'requestId');
  const rows = ctx.db.timeCorrections.flatMap((request) => {
    if (
      request.activityId !== activity.id ||
      (requestId && request.requestId !== requestId) ||
      !request.job ||
      request.application?.preparedByUserId !== ctx.user?.id
    )
      return [];
    return [
      {
        requestId: request.requestId,
        jobId: request.job.jobId,
        createdAt: request.job.createdAt ?? request.submittedAt,
      },
    ];
  });
  rows.sort(
    (left, right) => right.createdAt.localeCompare(left.createdAt) || right.jobId.localeCompare(left.jobId),
  );
  return pageOf(rows, ctx.query);
}

/** 演示后端没有常驻 worker：每次轮询推进一档，核验档完成真正的生效。 */
function advanceJob(
  ctx: RouteContext,
  activity: MockActivity,
  state: MockSettlementState,
  request: MockTimeCorrection,
): void {
  const job = request.job;
  if (!job || job.stage === 'applied' || job.stage === 'failed') return;
  if (job.stage === 'queued') {
    job.stage = 'executing';
    return;
  }
  if (job.stage === 'executing') {
    job.stage = 'verifying';
    return;
  }
  try {
    applyCommit(ctx, activity, state, request);
  } catch {
    job.stage = 'failed';
    job.applied = false;
    job.retryAllowed = isUnapplied(request);
  }
}

function jobDetail(
  ctx: RouteContext,
  activity: MockActivity,
  requestId: string,
  jobId: string,
): AppActivityTimeCorrectionJobDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  if (!state) throw fail.notFound('后台任务不存在');
  const request = findRequest(db, activity.id, requestId);
  if (
    !request.job ||
    request.job.jobId !== jobId ||
    request.application?.preparedByUserId !== (ctx.user?.id ?? '')
  ) {
    throw fail.notFound('后台任务不存在');
  }
  assertSettlementReviewer(ctx, activity);
  advanceJob(ctx, activity, state, request);
  return jobDto(request);
}

function retryJob(
  ctx: RouteContext,
  activity: MockActivity,
  requestId: string,
  jobId: string,
): AppActivityTimeCorrectionJobDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  if (!state) throw fail.notFound('后台任务不存在');
  const request = findRequest(db, activity.id, requestId);
  if (
    !request.job ||
    request.job.jobId !== jobId ||
    request.application?.preparedByUserId !== (ctx.user?.id ?? '')
  ) {
    throw fail.notFound('后台任务不存在');
  }
  assertSettlementReviewer(ctx, activity);
  if (request.job.stage !== 'failed' || !request.job.retryAllowed || !isUnapplied(request)) {
    throw fail.conflict('该后台任务当前不可重试', CODE.correctionApplyStatusInvalid);
  }
  request.job.stage = 'queued';
  request.job.attempt += 1;
  request.job.retryAllowed = false;
  return jobDto(request);
}

// ───────────────────────── 列表与详情 ─────────────────────────

function listCorrections(ctx: RouteContext, activity: MockActivity) {
  const db = ctx.db;
  assertSettlementRead(ctx, activity);
  const baseSettlementVersionId = qStr(ctx.query, 'baseSettlementVersionId');
  const owner = ctx.member ? isOwner(activity, ctx.member.id) : false;
  if (!owner && !baseSettlementVersionId) {
    // 后端：列表的宽口径只给负责人；审核人必须指定确切的基础版本。
    throw fail.conflict('请指定基础结算版本后再查看更正申请', CODE.timeSettlementReferenceUnavailable);
  }
  const rows = db.timeCorrections
    .filter(
      (request) =>
        request.activityId === activity.id &&
        (!baseSettlementVersionId || request.baseSettlementVersionId === baseSettlementVersionId),
    )
    .sort(
      (left, right) =>
        right.submittedAt.localeCompare(left.submittedAt) || right.requestId.localeCompare(left.requestId),
    );
  const page = pageOf(rows, ctx.query);
  const items: AppActivityTimeCorrectionListItemDto[] = page.items.map((request) => ({
    requestId: request.requestId,
    requestVersion: request.requestVersion,
    baseSettlementVersionId: request.baseSettlementVersionId,
    statusCode: request.statusCode,
    submittedAt: request.submittedAt,
    reviewedAt: toNullable(request.reviewedAt),
  }));
  return { items, total: page.total, page: page.page, pageSize: page.pageSize };
}

function correctionDetail(
  ctx: RouteContext,
  activity: MockActivity,
  requestId: string,
): AppActivityTimeCorrectionDetailDto {
  const db = ctx.db;
  assertSettlementRead(ctx, activity);
  const request = findRequest(db, activity.id, requestId);
  const actorId = ctx.user?.id ?? '';
  const author = request.submittedByUserId === actorId && !!ctx.member && isOwner(activity, ctx.member.id);
  let reviewer = false;
  try {
    assertSettlementReviewer(ctx, activity);
    reviewer = true;
  } catch {
    // A summary-only viewer may still read this request.
  }
  const fullDetail = author || reviewer;
  let viewerAction: AppActivityTimeCorrectionDetailDto['viewerAction'] = null;
  if (request.statusCode === 'pending' && reviewer && request.submittedByUserId !== actorId) viewerAction = 'review';
  if (request.statusCode === 'returned' && author && !request.resubmittedSuccessorRequestId) viewerAction = 'resubmit';
  if (request.statusCode === 'approved' && reviewer) viewerAction = 'prepare';
  if (request.statusCode === 'applying' && reviewer && request.application?.preparedByUserId === actorId) viewerAction = 'resume';
  const state = settlementOf(db, activity.id);
  const baseVersion = state ? versionById(state, request.baseSettlementVersionId) : undefined;
  const time = db.timeSettlement[activity.id];
  const baseRevision = baseVersion ? timeRevisionOfVersion(time, baseVersion.id) : undefined;
  const segments = buildSegments(db, activity.id);
  const sourceRows = (baseRevision ? (time?.bucketSources[baseRevision.timeRevisionId] ?? []) : []).map(
    (source) => {
      const segment = segments.find((candidate) => candidate.id === source.sourceSegmentId);
      return {
        sourceSegmentId: source.sourceSegmentId,
        allocationRevisionId: source.allocationRevisionId,
        participationIdentityId: segment?.participationIdentityId ?? null,
        sessionId: segment?.sessionId ?? null,
        checkInAt: segment?.checkInAt ?? null,
        checkOutAt: segment?.checkOutAt ?? null,
        rawRecognizedMilliseconds: source.rawRecognizedMilliseconds,
      };
    },
  );
  const page = pageOf(sourceRows, ctx.query);
  return {
    viewerAction,
    requestId: request.requestId,
    requestVersion: request.requestVersion,
    baseSettlementVersionId: request.baseSettlementVersionId,
    statusCode: request.statusCode,
    submittedAt: request.submittedAt,
    reviewedAt: toNullable(request.reviewedAt),
    requestTypeCode: request.requestTypeCode,
    ...(fullDetail ? { participationIdentityId: request.participationIdentityId } : {}),
    requestedChangeJson: fullDetail ? request.requestedChangeJson : null,
    reason: fullDetail ? toNullable(request.reason) : null,
    attachmentIds: fullDetail ? request.attachmentIds : null,
    reviewNote: fullDetail ? toNullable(request.reviewNote) : null,
    resubmittedFromRequestId: toNullable(request.resubmittedFromRequestId),
    resubmittedSuccessorRequestId: toNullable(request.resubmittedSuccessorRequestId),
    sourceProofHash: toNullable(sourceProofHashOf(db, activity, request.baseSettlementVersionId)),
    evidenceStatusCode: request.application ? 'frozen' : 'not_frozen',
    sourcePage:
      fullDetail && request.application
        ? { items: page.items, total: page.total, page: page.page, pageSize: page.pageSize }
        : null,
  };
}

// ───────────────────────── 路由 ─────────────────────────

const base = '/api/app/v1/my/managed-activities/:activityId/time-corrections';

function withActivity(handler: (ctx: RouteContext, activity: MockActivity) => unknown) {
  return (ctx: RouteContext) => handler(ctx, findActivity(ctx.db, ctx.params.activityId));
}

export const timeCorrectionRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/my/managed-activities/:activityId/time-correction-jobs', withActivity(listJobs)),
  route(
    'GET',
    base,
    withActivity((ctx, activity) => listCorrections(ctx, activity)),
  ),
  route(
    'POST',
    base,
    withActivity((ctx, activity) => submitCorrection(ctx, activity)),
  ),
  route(
    'GET',
    `${base}/:requestId`,
    withActivity((ctx, activity) => correctionDetail(ctx, activity, ctx.params.requestId)),
  ),
  route(
    'POST',
    `${base}/:requestId/review`,
    withActivity((ctx, activity) => reviewCorrection(ctx, activity, ctx.params.requestId)),
  ),
  route(
    'POST',
    `${base}/:requestId/resubmit`,
    withActivity((ctx, activity) => resubmitCorrection(ctx, activity, ctx.params.requestId)),
  ),
  route(
    'POST',
    `${base}/:requestId/prepare`,
    withActivity((ctx, activity) => prepareCorrection(ctx, activity, ctx.params.requestId)),
  ),
  route(
    'POST',
    `${base}/:requestId/commit`,
    withActivity((ctx, activity) => commitCorrection(ctx, activity, ctx.params.requestId)),
  ),
  route(
    'POST',
    `${base}/:requestId/commit-jobs`,
    withActivity((ctx, activity) => enqueueJob(ctx, activity, ctx.params.requestId)),
  ),
  route(
    'GET',
    `${base}/:requestId/commit-jobs/:jobId`,
    withActivity((ctx, activity) => jobDetail(ctx, activity, ctx.params.requestId, ctx.params.jobId)),
  ),
  route(
    'POST',
    `${base}/:requestId/commit-jobs/:jobId/retry`,
    withActivity((ctx, activity) => retryJob(ctx, activity, ctx.params.requestId, ctx.params.jobId)),
  ),
];
