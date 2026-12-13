import type {
  AppTimeCorrectionReportDto,
  AppTimeLedgerReportDto,
  AppTimeSettlementAllocationDetailDto,
  AppTimeSettlementAllocationResultDto,
  AppTimeSettlementBucketDto,
  AppTimeSettlementBucketSourceDto,
  AppTimeSettlementDraftDto,
  AppTimeSettlementPolicyDto,
  AppTimeSettlementResultDto,
  AppTimeSettlementRevisionDto,
  AppTimeSettlementRunDto,
  AppTimeSettlementSourceDto,
  AppTimeSettlementWorkbenchDto,
  AppTimeShadowItemDto,
  AppTimeShadowReportDto,
} from '@/api/generated/app/types';
import {
  fail,
  findActivity,
  hash,
  MockError,
  pageOf,
  qStr,
  route,
  type RouteContext,
  type RouteDef,
} from '../kit';
import { buildSegments, type ServiceSegment } from '../domain/segments';
import {
  CODE,
  TIME_POLICY_DEFINITIONS,
  activeSealOf,
  assertSettlementOwner,
  assertSettlementRead,
  evidenceRevisions,
  populationOf,
  settlementOf,
  submitSettlementInPlace,
  versionAt,
  withCommandKey,
} from './settlement';
import type {
  MockActivity,
  MockBucketSource,
  MockDb,
  MockSeal,
  MockSettlementState,
  MockSettlementVersion,
  MockTimeAllocation,
  MockTimeAllocationSlice,
  MockTimeBucket,
  MockTimeLedgerEntry,
  MockTimeRevision,
  MockTimeSettlementState,
  TimeCategory,
} from '../types';

/**
 * 管理端·分类时长结算：服务段认定（自动 / 手工）→ 准备 → 随结算一并送审 → 修订详情
 * （桶 / 桶来源 / 正式时长账本 / 新旧影子对账）→ 更正账本。
 *
 * 口径照后端 `activity-time-settlement*.ts`：
 * - 桶 = 应结算人口 × 四个分类；`calculatedSeconds` 来自自动基线切片，`recognizedSeconds`
 *   来自认定切片，两者都按政策的 `rounding.quantumSeconds` 向下取整。
 * - 就绪缺口按 code 排序：`pending_result / open_segment / allocation_required / policy_mixed / overlap`。
 * - 准备与送审都要求结算 run 处于 `drafting` 且封场凭证现行；送审会连带提交结算草稿。
 */

export const TIME_CATEGORIES: readonly TimeCategory[] = [
  'volunteer_service',
  'training',
  'organization',
  'non_creditable',
];

type PolicyReason = 'invalid' | 'source_not_ready' | 'policy_mixed' | 'overlap' | 'scale_limit';

class TimePolicyError extends Error {
  constructor(readonly reason: PolicyReason) {
    super(`time settlement: ${reason}`);
    this.name = 'TimePolicyError';
  }
}

function reject(reason: PolicyReason): never {
  throw new TimePolicyError(reason);
}

function policyErrorCode(reason: PolicyReason): number {
  switch (reason) {
    case 'invalid':
      return CODE.timeSettlementInvalid;
    case 'source_not_ready':
      return CODE.timeSettlementSourceNotReady;
    case 'policy_mixed':
      return CODE.timeSettlementPolicyMixed;
    case 'overlap':
      return CODE.timeSettlementOverlap;
    case 'scale_limit':
      return CODE.timeSettlementScaleLimit;
  }
}

/** 政策评估失败一律转成后端错误码（`timeSettlementError`）。 */
function toBizError(error: unknown): never {
  if (error instanceof TimePolicyError) {
    if (error.reason === 'invalid') throw fail.badRequest('活动分类结算请求无效', CODE.timeSettlementInvalid);
    throw fail.conflict('分类时长结算条件不满足', policyErrorCode(error.reason));
  }
  throw error;
}

// ───────────────────────── 状态 ─────────────────────────

export function timeStateOf(db: MockDb, activityId: string): MockTimeSettlementState | undefined {
  return db.timeSettlement[activityId];
}

export function ensureTimeState(db: MockDb, activity: MockActivity): MockTimeSettlementState {
  const existing = db.timeSettlement[activity.id];
  if (existing) return existing;
  const created: MockTimeSettlementState = {
    run: {
      settlementRunId: `run-${activity.id}`,
      statusCode: 'not_started',
      currentDraftVersion: null,
      currentSubmittedVersion: null,
    },
    revisions: [],
    buckets: {},
    bucketSources: {},
    allocations: [],
    ledger: {},
    correctionLedgers: {},
    shadow: {},
  };
  db.timeSettlement[activity.id] = created;
  return created;
}

/** 时长域的 run 指针始终镜像结算 run（后端同表同源）。 */
function syncRun(db: MockDb, activity: MockActivity): MockTimeSettlementState {
  const state = ensureTimeState(db, activity);
  const settlement = settlementOf(db, activity.id);
  state.run = {
    settlementRunId: settlement?.run.id ?? `run-${activity.id}`,
    statusCode: settlement?.run.statusCode ?? 'not_started',
    currentDraftVersion: settlement?.run.currentDraftVersion ?? null,
    currentSubmittedVersion: settlement?.run.currentSubmittedVersion ?? null,
  };
  return state;
}

export function latestTimeRevision(state: MockTimeSettlementState): MockTimeRevision | undefined {
  return state.revisions.reduce<MockTimeRevision | undefined>(
    (best, revision) => (!best || revision.revision > best.revision ? revision : best),
    undefined,
  );
}

function revisionById(state: MockTimeSettlementState, timeRevisionId: string): MockTimeRevision | undefined {
  return state.revisions.find((revision) => revision.timeRevisionId === timeRevisionId);
}

// ───────────────────────── 政策 ─────────────────────────

export interface ResolvedTimePolicy {
  policyId: string;
  versionId: string;
  definitionHash: string;
  evaluatorVersion: number;
  effectiveFrom: string;
  effectiveUntil: string | null;
  definition: AppTimeSettlementPolicyDto;
}

/** 解析活动当前生效的时长政策；活动没有显式选择时用系统默认政策。 */
export function resolveTimePolicy(db: MockDb, activity: MockActivity): ResolvedTimePolicy {
  const selection = db.policySelections[activity.id]?.time;
  const item = selection?.items.find(
    (candidate) => candidate.scope.layerCode === 'activity' && candidate.selection.mode === 'explicit',
  );
  const policyId = item?.selection.pointer.policyId ?? 'tp-default';
  const definition = TIME_POLICY_DEFINITIONS[policyId];
  if (!definition)
    throw fail.conflict('冻结时长政策不可用于参与时长认定', CODE.timeSettlementSourceNotReady);
  const catalog = db.catalog.timePolicies.find((row) => row.policyId === policyId);
  return {
    policyId,
    versionId: definition.versionId,
    definitionHash: catalog?.definitionHash ?? definition.definitionHash,
    evaluatorVersion: definition.evaluatorVersion,
    effectiveFrom: catalog?.effectiveFrom ?? definition.effectiveFrom,
    effectiveUntil: catalog?.effectiveUntil ?? null,
    definition: definition.definition,
  };
}

function policyByVersionId(versionId: string): ResolvedTimePolicy | undefined {
  for (const [policyId, definition] of Object.entries(TIME_POLICY_DEFINITIONS)) {
    if (definition.versionId === versionId) {
      return {
        policyId,
        versionId: definition.versionId,
        definitionHash: definition.definitionHash,
        evaluatorVersion: definition.evaluatorVersion,
        effectiveFrom: definition.effectiveFrom,
        effectiveUntil: null,
        definition: definition.definition,
      };
    }
  }
  return undefined;
}

/** 自动基线：整段按角色映射（或默认分类）记一类；政策要求人工认定或含特殊区间时不可用。 */
export function automaticBaseline(
  definition: AppTimeSettlementPolicyDto,
  attendanceRoleCode: string,
  checkInAt: string,
  checkOutAt: string,
): MockTimeAllocationSlice[] | null {
  if (definition.evidence.requireManualRecognition) return null;
  if (Object.values(definition.specialIntervals).some((interval) => interval.mode !== 'exclude')) return null;
  const category =
    definition.roleMappings.find((mapping) => mapping.attendanceRoleCode === attendanceRoleCode)?.category ??
    definition.defaultCategory;
  return [
    { categoryCode: category, startAt: checkInAt, endAt: checkOutAt, intervalKindCode: 'service_segment' },
  ];
}

export function allocationHashOf(slices: readonly MockTimeAllocationSlice[]): string {
  return hash(
    'time-allocation-v1',
    [...slices]
      .sort(
        (left, right) => left.startAt.localeCompare(right.startAt) || left.endAt.localeCompare(right.endAt),
      )
      .map((slice) => `${slice.categoryCode}|${slice.startAt}|${slice.endAt}`)
      .join('\n'),
  );
}

function assertSlicesWithinSource(
  slices: readonly MockTimeAllocationSlice[],
  sourceStart: string,
  sourceEnd: string,
  allowSplit: boolean,
): void {
  if (slices.length < 1 || slices.length > 500) reject('invalid');
  let previousEnd: string | null = null;
  let total = 0;
  for (const slice of slices) {
    if (
      slice.intervalKindCode !== 'service_segment' ||
      slice.startAt < sourceStart ||
      slice.endAt > sourceEnd ||
      slice.startAt >= slice.endAt ||
      (previousEnd !== null && slice.startAt < previousEnd)
    ) {
      reject('invalid');
    }
    previousEnd = slice.endAt;
    total += Date.parse(slice.endAt) - Date.parse(slice.startAt);
  }
  if (total > Date.parse(sourceEnd) - Date.parse(sourceStart)) reject('invalid');
  if (
    !allowSplit &&
    (slices.length !== 1 || slices[0]?.startAt !== sourceStart || slices[0]?.endAt !== sourceEnd)
  ) {
    reject('invalid');
  }
}

/** 政策是否要求附认定凭证（生成类型的 `requiredSources` 形状不可直接用 `.includes`）。 */
function requiresAttachmentEvidence(definition: AppTimeSettlementPolicyDto): boolean {
  const sources: unknown = definition.evidence.requiredSources;
  return Array.isArray(sources) && sources.includes('attachment');
}

function millisecondsOf(slices: readonly MockTimeAllocationSlice[], categoryCode: TimeCategory): number {
  return slices
    .filter((slice) => slice.categoryCode === categoryCode)
    .reduce((total, slice) => total + (Date.parse(slice.endAt) - Date.parse(slice.startAt)), 0);
}

/** 按量子向下取整到秒（后端 `roundTimeSettlementMilliseconds`）。 */
function roundToQuantum(milliseconds: number, quantumSeconds: number): number {
  return Math.floor(milliseconds / (quantumSeconds * 1000)) * quantumSeconds;
}

// ───────────────────────── 服务段与来源集合 ─────────────────────────

export type TimeSegmentResult = 'valid' | 'early_departure_zero' | 'voided' | 'open';

export function segmentResultCode(segment: ServiceSegment): TimeSegmentResult {
  switch (segment.status) {
    case 'closed_valid':
      return 'valid';
    case 'closed_zero':
      return 'early_departure_zero';
    case 'voided':
      return 'voided';
    case 'open':
      return 'open';
  }
}

export interface TimeDraftProof {
  state: MockSettlementState;
  draft: MockSettlementVersion;
  seal: MockSeal;
}

export interface TimePopulationRow {
  participationIdentityId: string;
  memberId: string;
  pending: boolean;
}

export interface TimeSourceSet {
  activityId: string;
  proof: TimeDraftProof;
  population: TimePopulationRow[];
  segments: ServiceSegment[];
  /** sourceSegmentId → 当前有效的认定。 */
  allocations: Map<string, MockTimeAllocation>;
  sourceSetHash: string;
}

export function allocationMatches(
  allocation: MockTimeAllocation | undefined,
  segment: ServiceSegment,
): allocation is MockTimeAllocation {
  return (
    !!allocation &&
    allocation.sourceSegmentId === segment.id &&
    allocation.sourceSegmentRevision === segment.revision
  );
}

/** 后端 `requireTimeSettlementDraft`：缺草稿上下文 → 20222；run 非 drafting 或封场非现行 → 20220。 */
export function requireTimeDraft(db: MockDb, activity: MockActivity): TimeDraftProof {
  const state = settlementOf(db, activity.id);
  const draft = state ? versionAt(state, state.run.currentDraftVersion) : undefined;
  const seal = activeSealOf(state);
  if (!state || !draft || draft.statusCode !== 'draft' || !seal) {
    throw fail.conflict('尚无可整理的结算草稿，请先生成结算草稿并封场', CODE.timeSettlementSourceNotReady);
  }
  const live = evidenceRevisions(db, activity);
  const sealCurrent =
    seal.id === draft.evidenceSealId &&
    seal.evidenceRevision === draft.evidenceRevision &&
    seal.populationRevision === draft.populationRevision &&
    seal.workflowRevision === draft.workflowRevision &&
    seal.evidenceRevision === live.evidenceRevision &&
    seal.populationRevision === live.populationRevision &&
    seal.workflowRevision === live.workflowRevision &&
    seal.openSegmentCount === 0 &&
    seal.manualReviewPendingCount === 0;
  if (state.run.statusCode !== 'drafting' || !sealCurrent) {
    throw fail.conflict('结算草稿或封场凭证已变化，请刷新后重试', CODE.timeSettlementStale);
  }
  return { state, draft, seal };
}

export function readSourceSet(db: MockDb, activity: MockActivity, proof: TimeDraftProof): TimeSourceSet {
  const state = ensureTimeState(db, activity);
  const decided = new Set(
    (proof.state.items[proof.draft.id] ?? [])
      .filter((item) => item.decisionCode === 'determined')
      .map((item) => item.identityId),
  );
  const population = populationOf(db, activity.id)
    .map((participation) => ({
      participationIdentityId: participation.id,
      memberId: participation.memberId,
      pending: !decided.has(participation.id),
    }))
    .sort((left, right) => left.participationIdentityId.localeCompare(right.participationIdentityId));
  const segments = buildSegments(db, activity.id);
  const allocations = new Map(
    state.allocations.map((allocation) => [allocation.sourceSegmentId, allocation]),
  );
  const sourceSetHash = hash(
    'time-source-set-v1',
    activity.id,
    proof.draft.id,
    proof.draft.contentHash,
    population.map((row) => `${row.participationIdentityId}:${row.pending ? 1 : 0}`).join('\n'),
    segments
      .map(
        (segment) =>
          `${segment.id}:${segment.revision}:${segment.status}:${segment.checkInAt}:${segment.checkOutAt ?? ''}`,
      )
      .join('\n'),
    [...allocations.values()]
      .sort((left, right) => left.allocationRevisionId.localeCompare(right.allocationRevisionId))
      .map(
        (allocation) =>
          `${allocation.allocationRevisionId}:${allocation.revision}:${allocation.allocationHash}`,
      )
      .join('\n'),
  );
  return { activityId: activity.id, proof, population, segments, allocations, sourceSetHash };
}

/** 后端 `timeSettlementReadinessBlockers`：计数按 code 升序。 */
export function readinessBlockers(set: TimeSourceSet): { code: string; count: number }[] {
  const counts = new Map<string, number>();
  const increment = (code: string) => counts.set(code, (counts.get(code) ?? 0) + 1);
  const population = new Set(set.population.map((row) => row.participationIdentityId));
  for (const identity of set.population) if (identity.pending) increment('pending_result');
  const policies = new Map<string, Set<string>>();
  const intervals = new Map<string, { start: number; end: number }[]>();
  for (const source of set.segments) {
    if (!population.has(source.participationIdentityId)) continue;
    if (source.checkOutAt === null) {
      increment('open_segment');
      continue;
    }
    if (segmentResultCode(source) !== 'valid') continue;
    const allocation = set.allocations.get(source.id);
    if (!allocationMatches(allocation, source)) increment('allocation_required');
    else {
      const versions = policies.get(source.participationIdentityId) ?? new Set<string>();
      versions.add(
        JSON.stringify([allocation.policyVersionId, allocation.definitionHash, allocation.evaluatorVersion]),
      );
      policies.set(source.participationIdentityId, versions);
    }
    const rows = intervals.get(source.memberId) ?? [];
    rows.push({ start: Date.parse(source.checkInAt), end: Date.parse(source.checkOutAt) });
    intervals.set(source.memberId, rows);
  }
  for (const versions of policies.values()) if (versions.size > 1) increment('policy_mixed');
  for (const rows of intervals.values()) {
    rows.sort((left, right) => left.start - right.start || left.end - right.end);
    let end = -Infinity;
    for (const row of rows) {
      if (row.start < end) increment('overlap');
      end = Math.max(end, row.end);
    }
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([code, count]) => ({ code, count }));
}

// ───────────────────────── 桶 ─────────────────────────

export interface BuiltBucketSource {
  allocationRevisionId: string;
  sourceSegmentId: string;
  sourceSegmentRevision: number;
  rawCalculatedMilliseconds: string | null;
  rawRecognizedMilliseconds: string;
}

export interface BuiltBucket {
  participationIdentityId: string;
  categoryCode: TimeCategory;
  calculatedSeconds: number | null;
  recognizedSeconds: number;
  rawCalculatedMilliseconds: string | null;
  rawRecognizedMilliseconds: string;
  timePolicyVersionId: string | null;
  definitionHash: string | null;
  evaluatorVersion: number | null;
  quantumSeconds: number | null;
  hasAdjustment: boolean;
  emptyReasonCode: 'no_valid_segment' | null;
  sources: BuiltBucketSource[];
}

interface ResolvedSource {
  segment: ServiceSegment;
  allocation: MockTimeAllocation;
  policy: ResolvedTimePolicy;
  automatic: MockTimeAllocationSlice[] | null;
}

/** 后端 `buildTimeSettlementBuckets`：任何一条不满足即整体拒绝。 */
export function buildBuckets(set: TimeSourceSet): {
  buckets: BuiltBucket[];
  bucketCount: number;
  sourceCount: number;
  bucketContentHash: string;
} {
  const population = new Map(set.population.map((row) => [row.participationIdentityId, row]));
  if (population.size !== set.population.length) reject('invalid');
  if (set.population.some((row) => row.pending)) reject('source_not_ready');

  const byIdentity = new Map<string, ResolvedSource[]>();
  const intervals: { memberId: string; start: number; end: number }[] = [];
  for (const segment of set.segments) {
    const identity = population.get(segment.participationIdentityId);
    if (!identity || identity.memberId !== segment.memberId || segment.activityId !== set.activityId)
      reject('invalid');
    if (segment.checkOutAt === null) reject('source_not_ready');
    if (segmentResultCode(segment) !== 'valid') {
      if (set.allocations.has(segment.id)) reject('invalid');
      continue;
    }
    const allocation = set.allocations.get(segment.id);
    if (
      !allocationMatches(allocation, segment) ||
      allocation.participationIdentityId !== segment.participationIdentityId ||
      Date.parse(segment.checkOutAt) <= Date.parse(segment.checkInAt)
    ) {
      reject('source_not_ready');
    }
    const policy = policyByVersionId(allocation.policyVersionId);
    if (
      !policy ||
      policy.definitionHash !== allocation.definitionHash ||
      policy.evaluatorVersion !== allocation.evaluatorVersion ||
      policy.effectiveFrom > segment.checkInAt ||
      (policy.effectiveUntil !== null && policy.effectiveUntil < segment.checkOutAt)
    ) {
      reject('source_not_ready');
    }
    assertSlicesWithinSource(
      allocation.slices,
      segment.checkInAt,
      segment.checkOutAt,
      policy.definition.allowSplit,
    );
    if (allocationHashOf(allocation.slices) !== allocation.allocationHash) reject('invalid');
    const automatic = automaticBaseline(
      policy.definition,
      segment.attendanceRoleCode,
      segment.checkInAt,
      segment.checkOutAt,
    );
    if (allocation.recognitionModeCode === 'automatic') {
      if (
        allocation.manualReason !== null ||
        automatic === null ||
        allocationHashOf(automatic) !== allocation.allocationHash
      ) {
        reject('invalid');
      }
    } else if (!policy.definition.manualAdjustment.enabled || !allocation.manualReason) {
      reject('invalid');
    }
    intervals.push({
      memberId: segment.memberId,
      start: Date.parse(segment.checkInAt),
      end: Date.parse(segment.checkOutAt),
    });
    const rows = byIdentity.get(segment.participationIdentityId) ?? [];
    rows.push({ segment, allocation, policy, automatic });
    byIdentity.set(segment.participationIdentityId, rows);
  }
  intervals.sort(
    (left, right) =>
      left.memberId.localeCompare(right.memberId) || left.start - right.start || left.end - right.end,
  );
  for (let index = 1; index < intervals.length; index += 1) {
    const previous = intervals[index - 1]!;
    const current = intervals[index]!;
    if (current.memberId === previous.memberId && current.start < previous.end) reject('overlap');
  }

  const buckets: BuiltBucket[] = [];
  for (const identity of [...set.population].sort((left, right) =>
    left.participationIdentityId.localeCompare(right.participationIdentityId),
  )) {
    const rows = (byIdentity.get(identity.participationIdentityId) ?? []).sort((left, right) =>
      left.allocation.allocationRevisionId.localeCompare(right.allocation.allocationRevisionId),
    );
    const first = rows[0];
    if (
      first &&
      rows.some(
        (row) =>
          row.allocation.policyVersionId !== first.allocation.policyVersionId ||
          row.policy.definitionHash !== first.policy.definitionHash ||
          row.policy.evaluatorVersion !== first.policy.evaluatorVersion ||
          row.policy.definition.rounding.quantumSeconds !== first.policy.definition.rounding.quantumSeconds,
      )
    ) {
      reject('policy_mixed');
    }
    for (const categoryCode of TIME_CATEGORIES) {
      const sources: BuiltBucketSource[] = rows.map(({ segment, allocation, automatic }) => ({
        allocationRevisionId: allocation.allocationRevisionId,
        sourceSegmentId: segment.id,
        sourceSegmentRevision: segment.revision,
        rawCalculatedMilliseconds:
          automatic === null ? null : String(millisecondsOf(automatic, categoryCode)),
        rawRecognizedMilliseconds: String(millisecondsOf(allocation.slices, categoryCode)),
      }));
      const rawRecognizedMilliseconds = sources.reduce(
        (total, source) => total + Number(source.rawRecognizedMilliseconds),
        0,
      );
      const rawCalculatedMilliseconds = sources.some((source) => source.rawCalculatedMilliseconds === null)
        ? null
        : sources.reduce((total, source) => total + Number(source.rawCalculatedMilliseconds), 0);
      const quantumSeconds = first?.policy.definition.rounding.quantumSeconds ?? null;
      const hasAdjustment = rows.some((row) => row.allocation.recognitionModeCode === 'manual');
      if (
        (rawCalculatedMilliseconds === null || rawCalculatedMilliseconds !== rawRecognizedMilliseconds) &&
        !hasAdjustment
      ) {
        reject('invalid');
      }
      buckets.push({
        participationIdentityId: identity.participationIdentityId,
        categoryCode,
        calculatedSeconds:
          rawCalculatedMilliseconds === null
            ? null
            : quantumSeconds === null
              ? 0
              : roundToQuantum(rawCalculatedMilliseconds, quantumSeconds),
        recognizedSeconds:
          quantumSeconds === null ? 0 : roundToQuantum(rawRecognizedMilliseconds, quantumSeconds),
        rawCalculatedMilliseconds:
          rawCalculatedMilliseconds === null ? null : String(rawCalculatedMilliseconds),
        rawRecognizedMilliseconds: String(rawRecognizedMilliseconds),
        timePolicyVersionId: first?.allocation.policyVersionId ?? null,
        definitionHash: first?.policy.definitionHash ?? null,
        evaluatorVersion: first?.policy.evaluatorVersion ?? null,
        quantumSeconds,
        hasAdjustment,
        emptyReasonCode: first ? null : 'no_valid_segment',
        sources,
      });
    }
  }
  const sourceCount = buckets.reduce((count, bucket) => count + bucket.sources.length, 0);
  const bucketContentHash = hash(
    'time-bucket-manifest-v1',
    set.activityId,
    buckets
      .map(
        (bucket) =>
          `${bucket.participationIdentityId}|${bucket.categoryCode}|${bucket.rawCalculatedMilliseconds ?? 'null'}|${bucket.rawRecognizedMilliseconds}|${bucket.sources
            .map(
              (source) =>
                `${source.allocationRevisionId}:${source.rawCalculatedMilliseconds ?? 'null'}:${source.rawRecognizedMilliseconds}`,
            )
            .join(',')}`,
      )
      .join('\n'),
  );
  return { buckets, bucketCount: buckets.length, sourceCount, bucketContentHash };
}

/** 把算好的桶落成一条时长修订（准备 / 送审 / 更正都走这里）。 */
export function createTimeRevision(
  db: MockDb,
  activity: MockActivity,
  input: {
    timeRevisionId: string;
    revision: number;
    kindCode: 'draft' | 'submitted';
    settlementVersionId: string;
    settlementVersion: number;
    settlementRunId: string;
    sourceDraftTimeRevisionId: string | null;
    seal: MockSeal;
    contentHash: string;
    built: { buckets: BuiltBucket[]; bucketCount: number; sourceCount: number; bucketContentHash: string };
    postingBatchId: string | null;
    manifestId: string | null;
    createdAt: string;
  },
): MockTimeRevision {
  const state = ensureTimeState(db, activity);
  const revision: MockTimeRevision = {
    timeRevisionId: input.timeRevisionId,
    activityId: activity.id,
    settlementRunId: input.settlementRunId,
    settlementVersionId: input.settlementVersionId,
    settlementVersion: input.settlementVersion,
    revision: input.revision,
    kindCode: input.kindCode,
    sourceDraftTimeRevisionId: input.sourceDraftTimeRevisionId,
    evidenceSealId: input.seal.id,
    evidenceRevision: input.seal.evidenceRevision,
    populationRevision: input.seal.populationRevision,
    workflowRevision: input.seal.workflowRevision,
    bucketContentHash: input.built.bucketContentHash,
    contentHash: input.contentHash,
    bucketCount: input.built.bucketCount,
    sourceCount: input.built.sourceCount,
    postingBatchId: input.postingBatchId,
    manifestId: input.manifestId,
    createdAt: input.createdAt,
  };
  state.revisions.push(revision);
  state.buckets[revision.timeRevisionId] = input.built.buckets.map((bucket, index) => ({
    bucketId: `${revision.timeRevisionId}-b${String(index + 1).padStart(4, '0')}`,
    timeRevisionId: revision.timeRevisionId,
    participationIdentityId: bucket.participationIdentityId,
    categoryCode: bucket.categoryCode,
    calculatedSeconds: bucket.calculatedSeconds,
    recognizedSeconds: bucket.recognizedSeconds,
    rawCalculatedMilliseconds: bucket.rawCalculatedMilliseconds,
    rawRecognizedMilliseconds: bucket.rawRecognizedMilliseconds,
    timePolicyVersionId: bucket.timePolicyVersionId,
    definitionHash: bucket.definitionHash,
    evaluatorVersion: bucket.evaluatorVersion,
    quantumSeconds: bucket.quantumSeconds,
    hasAdjustment: bucket.hasAdjustment,
    emptyReasonCode: bucket.emptyReasonCode,
  }));
  const buckets = state.buckets[revision.timeRevisionId] ?? [];
  state.bucketSources[revision.timeRevisionId] = input.built.buckets.flatMap((bucket, bucketIndex) =>
    bucket.sources.map((source, sourceIndex) => ({
      sourceId: `${revision.timeRevisionId}-s${String(bucketIndex * 1000 + sourceIndex + 1).padStart(5, '0')}`,
      bucketId: buckets[bucketIndex]!.bucketId,
      timeRevisionId: revision.timeRevisionId,
      allocationRevisionId: source.allocationRevisionId,
      sourceSegmentId: source.sourceSegmentId,
      sourceSegmentRevision: source.sourceSegmentRevision,
      rawCalculatedMilliseconds: source.rawCalculatedMilliseconds,
      rawRecognizedMilliseconds: source.rawRecognizedMilliseconds,
    })),
  );
  return revision;
}

/** 复制一条修订的桶与桶来源到另一条修订（送审 / 更正沿用根清单金额）；返回旧桶 id → 新桶 id。 */
export function copyBuckets(
  state: MockTimeSettlementState,
  from: MockTimeRevision,
  to: MockTimeRevision,
): Map<string, string> {
  const buckets = state.buckets[from.timeRevisionId] ?? [];
  const sources = state.bucketSources[from.timeRevisionId] ?? [];
  const bucketIdMap = new Map<string, string>();
  state.buckets[to.timeRevisionId] = buckets.map((bucket, index) => {
    const bucketId = `${to.timeRevisionId}-b${String(index + 1).padStart(4, '0')}`;
    bucketIdMap.set(bucket.bucketId, bucketId);
    return { ...bucket, bucketId, timeRevisionId: to.timeRevisionId };
  });
  state.bucketSources[to.timeRevisionId] = sources.map((source, index) => ({
    ...source,
    sourceId: `${to.timeRevisionId}-s${String(index + 1).padStart(5, '0')}`,
    bucketId: bucketIdMap.get(source.bucketId) ?? source.bucketId,
    timeRevisionId: to.timeRevisionId,
  }));
  return bucketIdMap;
}

/** 正式时长账本分录（根清单）：认定秒数 > 0 的桶各一行；分录 id 跨修订稳定，更正按它引用。 */
export function rootLedgerEntriesOf(
  activityId: string,
  buckets: readonly MockTimeBucket[],
): MockTimeLedgerEntry[] {
  return buckets
    .filter((bucket) => bucket.recognizedSeconds > 0)
    .map((bucket) => ({
      id: `tle-${activityId}-${bucket.participationIdentityId}-${bucket.categoryCode}`,
      bucketId: bucket.bucketId,
      participationIdentityId: bucket.participationIdentityId,
      categoryCode: bucket.categoryCode,
      recognizedSeconds: bucket.recognizedSeconds,
    }));
}

export function timeLedgerContentHash(manifestId: string, entries: readonly MockTimeLedgerEntry[]): string {
  return hash(
    'time-ledger-manifest-v1',
    manifestId,
    entries.map((entry) => `${entry.id}:${entry.recognizedSeconds}`).join('\n'),
  );
}

// ───────────────────────── 投影 ─────────────────────────

function toRevisionDto(revision: MockTimeRevision): AppTimeSettlementRevisionDto {
  return {
    activityId: revision.activityId,
    timeRevisionId: revision.timeRevisionId,
    settlementRunId: revision.settlementRunId,
    settlementVersionId: revision.settlementVersionId,
    revision: revision.revision,
    kindCode: revision.kindCode,
    sourceDraftTimeRevisionId: revision.sourceDraftTimeRevisionId,
    evidenceSealId: revision.evidenceSealId,
    evidenceRevision: revision.evidenceRevision,
    populationRevision: revision.populationRevision,
    workflowRevision: revision.workflowRevision,
    bucketContentHash: revision.bucketContentHash,
    bucketCount: revision.bucketCount,
    sourceCount: revision.sourceCount,
    createdAt: revision.createdAt,
  };
}

function toResultDto(activityId: string, revision: MockTimeRevision): AppTimeSettlementResultDto {
  return {
    schemaVersion: 1,
    activityId,
    timeRevisionId: revision.timeRevisionId,
    revision: revision.revision,
    kindCode: revision.kindCode,
    settlementRunId: revision.settlementRunId,
    settlementVersionId: revision.settlementVersionId,
    settlementVersion: revision.settlementVersion,
    contentHash: revision.contentHash,
    bucketContentHash: revision.bucketContentHash,
    bucketCount: revision.bucketCount,
    sourceCount: revision.sourceCount,
    createdAt: revision.createdAt,
  };
}

function toBucketDto(bucket: MockTimeBucket): AppTimeSettlementBucketDto {
  return {
    bucketId: bucket.bucketId,
    timeRevisionId: bucket.timeRevisionId,
    participationIdentityId: bucket.participationIdentityId,
    categoryCode: bucket.categoryCode,
    calculatedSeconds: bucket.calculatedSeconds,
    recognizedSeconds: bucket.recognizedSeconds,
    rawCalculatedMilliseconds: bucket.rawCalculatedMilliseconds,
    rawRecognizedMilliseconds: bucket.rawRecognizedMilliseconds,
    timePolicyVersionId: bucket.timePolicyVersionId,
    definitionHash: bucket.definitionHash,
    evaluatorVersion: bucket.evaluatorVersion,
    quantumSeconds: bucket.quantumSeconds,
    hasAdjustment: bucket.hasAdjustment,
    emptyReasonCode: bucket.emptyReasonCode,
  };
}

function toBucketSourceDto(source: MockBucketSource): AppTimeSettlementBucketSourceDto {
  return {
    sourceId: source.sourceId,
    bucketId: source.bucketId,
    timeRevisionId: source.timeRevisionId,
    allocationRevisionId: source.allocationRevisionId,
    sourceSegmentId: source.sourceSegmentId,
    sourceSegmentRevision: source.sourceSegmentRevision,
    rawCalculatedMilliseconds: source.rawCalculatedMilliseconds,
    rawRecognizedMilliseconds: source.rawRecognizedMilliseconds,
  };
}

// ───────────────────────── 工作台 ─────────────────────────

/**
 * 生成类型把 `run / draft / latestRevision` 标成必填，后端在「没有草稿 / 没有修订」时
 * 实际返回 null；这里按后端真实行为返回，页面读取处判空。
 */
type TimeSettlementWorkbench = Omit<AppTimeSettlementWorkbenchDto, 'run' | 'draft' | 'latestRevision'> & {
  run: AppTimeSettlementRunDto | null;
  draft: AppTimeSettlementDraftDto | null;
  latestRevision: AppTimeSettlementRevisionDto | null;
};

function workbench(ctx: RouteContext, activity: MockActivity): TimeSettlementWorkbench {
  const db = ctx.db;
  const state = syncRun(db, activity);
  const settlement = settlementOf(db, activity.id);
  const draft = settlement ? versionAt(settlement, settlement.run.currentDraftVersion) : undefined;
  const latest = latestTimeRevision(state);
  const blockers: { code: string; count: number }[] = [];
  if (settlement && draft && draft.statusCode === 'draft') {
    try {
      const proof = requireTimeDraft(db, activity);
      const set = readSourceSet(db, activity, proof);
      blockers.push(...readinessBlockers(set));
      if (blockers.length === 0) buildBuckets(set);
    } catch (error) {
      if (error instanceof TimePolicyError) blockers.push({ code: error.reason, count: 1 });
      else if (
        error instanceof MockError &&
        (error.code === CODE.timeSettlementSourceNotReady || error.code === CODE.timeSettlementStale)
      ) {
        blockers.push({
          code: error.code === CODE.timeSettlementStale ? 'stale' : 'source_not_ready',
          count: 1,
        });
      } else throw error;
    }
  } else {
    blockers.push({ code: 'source_not_ready', count: 1 });
  }
  const seal = activeSealOf(settlement);
  return {
    activityId: activity.id,
    run: state.run,
    draft: draft
      ? {
          settlementVersionId: draft.id,
          version: draft.version,
          evidenceSealId: draft.evidenceSealId,
          evidenceRevision: draft.evidenceRevision,
          populationRevision: draft.populationRevision,
          workflowRevision: draft.workflowRevision,
          sealCurrent:
            !!seal && seal.id === draft.evidenceSealId && seal.evidenceRevision === draft.evidenceRevision,
        }
      : null,
    latestRevision: latest ? toRevisionDto(latest) : null,
    ready: blockers.length === 0,
    blockers,
  };
}

// ───────────────────────── 来源 ─────────────────────────

function currentSources(ctx: RouteContext, activity: MockActivity) {
  const db = ctx.db;
  syncRun(db, activity);
  const proof = requireTimeDraft(db, activity);
  const set = readSourceSet(db, activity, proof);
  const population = new Set(set.population.map((row) => row.participationIdentityId));
  const rows: AppTimeSettlementSourceDto[] = set.segments.map((segment) => {
    const allocation = set.allocations.get(segment.id);
    const included = population.has(segment.participationIdentityId);
    const resultCode = segmentResultCode(segment);
    const excluded = !included || resultCode !== 'valid';
    return {
      sourceSegmentId: segment.id,
      participationIdentityId: segment.participationIdentityId,
      sessionId: segment.sessionId,
      sourceSegmentRevision: segment.revision,
      statusCode: 'draft',
      resultCode,
      checkInAt: segment.checkInAt,
      checkOutAt: segment.checkOutAt,
      allocationRevisionId: allocation?.allocationRevisionId ?? null,
      allocationRevision: allocation?.revision ?? 0,
      exclusionReasonCode: !included ? 'not_in_population' : excluded ? resultCode : null,
      blockerCode: !included
        ? null
        : segment.checkOutAt === null
          ? 'open_segment'
          : excluded
            ? null
            : allocationMatches(allocation, segment)
              ? null
              : 'allocation_required',
    };
  });
  return pageOf(rows, ctx.query);
}

// ───────────────────────── 认定 ─────────────────────────

function parseOperationKey(body: Record<string, unknown>, code: number): string {
  const key = body.operationKey;
  if (typeof key !== 'string' || key.length < 8 || key.length > 128) {
    throw fail.badRequest('操作标识长度需在 8 到 128 个字符之间', code);
  }
  return key;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(value);
  return (
    keys.length === allowed.length && allowed.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function parseSlices(value: unknown): MockTimeAllocationSlice[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) reject('invalid');
  return value.map((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) reject('invalid');
    const row = item as Record<string, unknown>;
    if (!exactKeys(row, ['categoryCode', 'startAt', 'endAt'])) reject('invalid');
    if (typeof row.categoryCode !== 'string' || !TIME_CATEGORIES.includes(row.categoryCode as TimeCategory))
      reject('invalid');
    if (typeof row.startAt !== 'string' || typeof row.endAt !== 'string') reject('invalid');
    if (
      Number.isNaN(Date.parse(row.startAt)) ||
      Number.isNaN(Date.parse(row.endAt)) ||
      Date.parse(row.startAt) >= Date.parse(row.endAt)
    ) {
      reject('invalid');
    }
    return {
      categoryCode: row.categoryCode as TimeCategory,
      startAt: new Date(row.startAt).toISOString(),
      endAt: new Date(row.endAt).toISOString(),
      intervalKindCode: 'service_segment',
    };
  });
}

function allocate(ctx: RouteContext, activity: MockActivity): AppTimeSettlementAllocationResultDto {
  const db = ctx.db;
  const body = ctx.body;
  const mode = body.recognitionModeCode;
  if (mode !== 'automatic' && mode !== 'manual')
    throw fail.badRequest('未知的认定方式', CODE.timeSettlementInvalid);
  const baseKeys = [
    'operationKey',
    'sourceSegmentId',
    'expectedRevision',
    'recognitionModeCode',
    'evidenceAttachmentIds',
    'expectedDraftVersion',
    'expectedEvidenceSealId',
    'expectedEvidenceRevision',
    'expectedPopulationRevision',
    'expectedWorkflowRevision',
  ];
  if (!exactKeys(body, mode === 'manual' ? [...baseKeys, 'manualReason', 'slices'] : baseKeys)) {
    throw fail.badRequest('请求参数不正确', CODE.timeSettlementInvalid);
  }
  const operationKey = parseOperationKey(body, CODE.timeSettlementInvalid);
  const sourceSegmentId = body.sourceSegmentId;
  if (typeof sourceSegmentId !== 'string' || sourceSegmentId.length === 0 || sourceSegmentId.length > 64) {
    throw fail.badRequest('请求参数不正确', CODE.timeSettlementInvalid);
  }
  const expectedRevision = body.expectedRevision;
  if (typeof expectedRevision !== 'number' || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
    throw fail.badRequest('请求参数不正确', CODE.timeSettlementInvalid);
  }
  const evidenceAttachmentIds = body.evidenceAttachmentIds;
  if (
    !Array.isArray(evidenceAttachmentIds) ||
    evidenceAttachmentIds.length > 20 ||
    evidenceAttachmentIds.some((id) => typeof id !== 'string' || id.length === 0 || id.length > 128) ||
    new Set(evidenceAttachmentIds).size !== evidenceAttachmentIds.length
  ) {
    throw fail.badRequest('请求参数不正确', CODE.timeSettlementInvalid);
  }
  let manualReason: string | null = null;
  let requestedSlices: MockTimeAllocationSlice[] = [];
  if (mode === 'manual') {
    if (
      typeof body.manualReason !== 'string' ||
      body.manualReason.trim().length === 0 ||
      body.manualReason.length > 1024
    ) {
      throw fail.badRequest('手工认定必须填写原因', CODE.timeSettlementInvalid);
    }
    manualReason = body.manualReason;
    try {
      requestedSlices = parseSlices(body.slices);
    } catch {
      throw fail.badRequest('手工认定的切片不正确', CODE.timeSettlementInvalid);
    }
  }

  const state = syncRun(db, activity);
  const actorId = ctx.user?.id ?? '';
  return withCommandKey(
    ctx,
    `time-allocation:${activity.id}:${actorId}`,
    operationKey,
    {
      activityId: activity.id,
      sourceSegmentId,
      expectedRevision,
      mode,
      manualReason,
      requestedSlices,
      evidenceAttachmentIds,
    },
    CODE.timeSettlementCommandConflict,
    () => {
      const proof = requireTimeDraft(db, activity);
      if (
        proof.draft.version !== body.expectedDraftVersion ||
        proof.seal.id !== body.expectedEvidenceSealId ||
        proof.draft.evidenceRevision !== body.expectedEvidenceRevision ||
        proof.draft.populationRevision !== body.expectedPopulationRevision ||
        proof.draft.workflowRevision !== body.expectedWorkflowRevision
      ) {
        throw fail.conflict('结算草稿或封场凭证已变化，请刷新后重试', CODE.timeSettlementStale);
      }

      const segment = buildSegments(db, activity.id).find((candidate) => candidate.id === sourceSegmentId);
      if (
        !segment ||
        segmentResultCode(segment) !== 'valid' ||
        segment.checkOutAt === null ||
        Date.parse(segment.checkOutAt) <= Date.parse(segment.checkInAt)
      ) {
        throw fail.notFound('该服务段当前不可认定', CODE.timeSettlementReferenceUnavailable);
      }

      const policy = resolveTimePolicy(db, activity);
      let slices: MockTimeAllocationSlice[];
      try {
        if (mode === 'automatic') {
          const automatic = automaticBaseline(
            policy.definition,
            segment.attendanceRoleCode,
            segment.checkInAt,
            segment.checkOutAt,
          );
          if (automatic === null) {
            throw fail.conflict(
              '当前时长政策不允许自动认定，请改为手工认定',
              CODE.timeSettlementSourceNotReady,
            );
          }
          slices = automatic;
        } else {
          if (!policy.definition.manualAdjustment.enabled) {
            throw fail.conflict('当前时长政策不允许手工认定', CODE.timeSettlementSourceNotReady);
          }
          slices = requestedSlices;
        }
        assertSlicesWithinSource(slices, segment.checkInAt, segment.checkOutAt, policy.definition.allowSplit);
      } catch (error) {
        if (error instanceof TimePolicyError)
          throw fail.badRequest('认定切片超出服务段范围', CODE.timeSettlementInvalid);
        throw error;
      }
      const attachmentRequired = requiresAttachmentEvidence(policy.definition);
      const manualEvidenceRequired =
        mode === 'manual' &&
        policy.definition.manualAdjustment.enabled &&
        policy.definition.manualAdjustment.evidenceRequired === true;
      if ((attachmentRequired || manualEvidenceRequired) && evidenceAttachmentIds.length < 1) {
        throw fail.badRequest('当前时长政策要求附认定凭证', CODE.timeSettlementInvalid);
      }

      const previous = state.allocations.find((allocation) => allocation.sourceSegmentId === segment.id);
      if ((previous?.revision ?? 0) !== expectedRevision) {
        throw fail.conflict('该服务段的认定已被他人更新，请刷新后重试', CODE.timeSettlementStale);
      }

      const createdAt = ctx.now.toISOString();
      const allocation: MockTimeAllocation = {
        allocationRevisionId: ctx.id('tal'),
        activityId: activity.id,
        sourceSegmentId: segment.id,
        sourceSegmentRevision: segment.revision,
        revision: expectedRevision + 1,
        recognitionModeCode: mode,
        allocationHash: allocationHashOf(slices),
        participationIdentityId: segment.participationIdentityId,
        manualReason,
        evidenceAttachmentIds: [...(evidenceAttachmentIds as string[])],
        slices,
        policyVersionId: policy.versionId,
        definitionHash: policy.definitionHash,
        evaluatorVersion: policy.evaluatorVersion,
        createdAt,
      };
      state.allocations = [
        ...state.allocations.filter((candidate) => candidate.sourceSegmentId !== segment.id),
        allocation,
      ];
      return {
        schemaVersion: 1,
        activityId: activity.id,
        allocationRevisionId: allocation.allocationRevisionId,
        revision: allocation.revision,
        sourceSegmentId: allocation.sourceSegmentId,
        sourceSegmentRevision: allocation.sourceSegmentRevision,
        recognitionModeCode: allocation.recognitionModeCode,
        allocationHash: allocation.allocationHash,
        sliceCount: allocation.slices.length,
        evidenceCount: allocation.evidenceAttachmentIds.length,
        createdAt,
      };
    },
  );
}

function allocationDetail(
  ctx: RouteContext,
  activity: MockActivity,
  allocationRevisionId: string,
): AppTimeSettlementAllocationDetailDto {
  const state = syncRun(ctx.db, activity);
  const allocation = state.allocations.find(
    (candidate) => candidate.allocationRevisionId === allocationRevisionId,
  );
  if (!allocation) throw fail.conflict('认定记录不存在或已失效', CODE.timeSettlementReferenceUnavailable);
  const policy = policyByVersionId(allocation.policyVersionId);
  if (!policy) throw fail.conflict('认定记录不存在或已失效', CODE.timeSettlementReferenceUnavailable);
  return {
    allocationRevisionId: allocation.allocationRevisionId,
    activityId: allocation.activityId,
    sourceSegmentId: allocation.sourceSegmentId,
    sourceSegmentRevision: allocation.sourceSegmentRevision,
    revision: allocation.revision,
    recognitionModeCode: allocation.recognitionModeCode,
    allocationHash: allocation.allocationHash,
    sliceCount: allocation.slices.length,
    createdAt: allocation.createdAt,
    slices: allocation.slices.map((slice) => ({
      categoryCode: slice.categoryCode,
      startAt: slice.startAt,
      endAt: slice.endAt,
      intervalKindCode: 'service_segment',
    })),
    evidence: allocation.evidenceAttachmentIds.map((attachmentId, ordinal) => ({ attachmentId, ordinal })),
    participationIdentityId: allocation.participationIdentityId,
    manualReason: allocation.manualReason,
    // 演示库不保存认定与草稿版本的绑定列；草稿上下文可由工作台读取。
    settlementDraftVersionId: null,
    settlementEvidenceSealId: null,
    policyVersionId: allocation.policyVersionId,
    definitionHash: allocation.definitionHash,
    evaluatorVersion: allocation.evaluatorVersion,
    policy: policy.definition,
    effectiveFrom: policy.effectiveFrom,
    effectiveUntil: policy.effectiveUntil,
  };
}

// ───────────────────────── 准备 / 送审 ─────────────────────────

function prepare(ctx: RouteContext, activity: MockActivity): AppTimeSettlementResultDto {
  const db = ctx.db;
  const body = ctx.body;
  if (
    !exactKeys(body, [
      'operationKey',
      'expectedDraftVersion',
      'expectedEvidenceSealId',
      'expectedTimeRevision',
    ])
  ) {
    throw fail.conflict('请求参数不正确', CODE.timeSettlementInvalid);
  }
  const operationKey = parseOperationKey(body, CODE.timeSettlementInvalid);
  const expectedTimeRevision = body.expectedTimeRevision;
  if (
    typeof expectedTimeRevision !== 'number' ||
    !Number.isInteger(expectedTimeRevision) ||
    expectedTimeRevision < 0
  ) {
    throw fail.conflict('请求参数不正确', CODE.timeSettlementInvalid);
  }
  const state = syncRun(db, activity);
  const actorId = ctx.user?.id ?? '';
  return withCommandKey(
    ctx,
    `time-prepare:${activity.id}:${actorId}`,
    operationKey,
    {
      activityId: activity.id,
      expectedDraftVersion: body.expectedDraftVersion,
      expectedEvidenceSealId: body.expectedEvidenceSealId,
      expectedTimeRevision,
    },
    CODE.timeSettlementCommandConflict,
    () => {
      const proof = requireTimeDraft(db, activity);
      if (
        proof.draft.version !== body.expectedDraftVersion ||
        proof.seal.id !== body.expectedEvidenceSealId
      ) {
        throw fail.conflict('结算草稿或封场凭证已变化，请刷新后重试', CODE.timeSettlementStale);
      }
      const set = readSourceSet(db, activity, proof);
      let built: ReturnType<typeof buildBuckets>;
      try {
        built = buildBuckets(set);
      } catch (error) {
        return toBizError(error);
      }
      const previous = latestTimeRevision(state);
      if ((previous?.revision ?? 0) !== expectedTimeRevision) {
        throw fail.conflict('时长修订已变化，请刷新后重试', CODE.timeSettlementStale);
      }
      const revision = createTimeRevision(db, activity, {
        timeRevisionId: ctx.id('ts'),
        revision: expectedTimeRevision + 1,
        kindCode: 'draft',
        settlementVersionId: proof.draft.id,
        settlementVersion: proof.draft.version,
        settlementRunId: proof.state.run.id,
        sourceDraftTimeRevisionId: null,
        seal: proof.seal,
        contentHash: proof.draft.contentHash,
        built,
        postingBatchId: null,
        manifestId: null,
        createdAt: ctx.now.toISOString(),
      });
      return toResultDto(activity.id, revision);
    },
  );
}

function submit(ctx: RouteContext, activity: MockActivity): AppTimeSettlementResultDto {
  const db = ctx.db;
  const body = ctx.body;
  if (
    !exactKeys(body, [
      'operationKey',
      'expectedDraftVersion',
      'expectedEvidenceSealId',
      'timeRevisionId',
      'expectedBucketContentHash',
    ])
  ) {
    throw fail.conflict('请求参数不正确', CODE.timeSettlementInvalid);
  }
  const operationKey = parseOperationKey(body, CODE.timeSettlementInvalid);
  const timeRevisionId = body.timeRevisionId;
  const expectedBucketContentHash = body.expectedBucketContentHash;
  if (
    typeof timeRevisionId !== 'string' ||
    timeRevisionId.length === 0 ||
    timeRevisionId.length > 64 ||
    typeof expectedBucketContentHash !== 'string' ||
    !/^[0-9a-f]{64}$/u.test(expectedBucketContentHash)
  ) {
    throw fail.conflict('请求参数不正确', CODE.timeSettlementInvalid);
  }
  const state = syncRun(db, activity);
  const actorId = ctx.user?.id ?? '';
  return withCommandKey(
    ctx,
    `time-submit:${activity.id}:${actorId}`,
    operationKey,
    {
      activityId: activity.id,
      expectedDraftVersion: body.expectedDraftVersion,
      expectedEvidenceSealId: body.expectedEvidenceSealId,
      timeRevisionId,
      expectedBucketContentHash,
    },
    CODE.timeSettlementCommandConflict,
    () => {
      const proof = requireTimeDraft(db, activity);
      if (
        proof.draft.version !== body.expectedDraftVersion ||
        proof.seal.id !== body.expectedEvidenceSealId
      ) {
        throw fail.conflict('结算草稿或封场凭证已变化，请刷新后重试', CODE.timeSettlementStale);
      }
      const prepared = latestTimeRevision(state);
      if (
        !prepared ||
        prepared.timeRevisionId !== timeRevisionId ||
        prepared.kindCode !== 'draft' ||
        prepared.settlementVersionId !== proof.draft.id ||
        prepared.bucketContentHash !== expectedBucketContentHash ||
        prepared.contentHash !== proof.draft.contentHash ||
        prepared.evidenceSealId !== proof.seal.id ||
        prepared.evidenceRevision !== proof.draft.evidenceRevision ||
        prepared.populationRevision !== proof.draft.populationRevision ||
        prepared.workflowRevision !== proof.draft.workflowRevision
      ) {
        throw fail.conflict('待送审的时长修订已变化，请重新准备后再送审', CODE.timeSettlementStale);
      }
      const set = readSourceSet(db, activity, proof);
      // 来源集合或桶内容自准备以来变了 ⇒ 修订已过期（后端比对 sourceSetHash 与桶摘要）。
      let rebuilt: ReturnType<typeof buildBuckets>;
      try {
        rebuilt = buildBuckets(set);
      } catch {
        throw fail.conflict('时长来源已变化，请重新准备后再送审', CODE.timeSettlementStale);
      }
      if (rebuilt.bucketContentHash !== prepared.bucketContentHash) {
        throw fail.conflict('时长桶内容已变化，请重新准备后再送审', CODE.timeSettlementInvalid);
      }
      const bucketContentHash = prepared.bucketContentHash;
      const preparedId = prepared.timeRevisionId;
      const preparedRevision = prepared.revision;

      // 连带提交结算草稿（后端 `submitTimeSettlementInTx`，内部操作键由本命令派生）。
      const settlementResult = submitSettlementInPlace(ctx, activity, {
        operationKey,
        expectedDraftVersion: proof.draft.version,
        evidenceSealId: proof.seal.id,
        internal: true,
      });
      const submitted = createTimeRevision(db, activity, {
        timeRevisionId: ctx.id('ts'),
        revision: preparedRevision + 1,
        kindCode: 'submitted',
        settlementVersionId: settlementResult.settlementVersionId,
        settlementVersion: settlementResult.settlementVersion,
        settlementRunId: settlementResult.settlementRunId,
        sourceDraftTimeRevisionId: preparedId,
        seal: proof.seal,
        contentHash: settlementResult.contentHash,
        built: { buckets: [], bucketCount: 0, sourceCount: 0, bucketContentHash },
        postingBatchId: null,
        manifestId: null,
        createdAt: ctx.now.toISOString(),
      });
      copyBuckets(state, prepared, submitted);
      submitted.bucketCount = prepared.bucketCount;
      submitted.sourceCount = prepared.sourceCount;
      syncRun(db, activity);
      return toResultDto(activity.id, submitted);
    },
  );
}

// ───────────────────────── 修订详情 ─────────────────────────

function requireRevision(
  ctx: RouteContext,
  activity: MockActivity,
  timeRevisionId: string,
  submittedOnly = false,
): { state: MockTimeSettlementState; revision: MockTimeRevision } {
  const state = syncRun(ctx.db, activity);
  const revision = revisionById(state, timeRevisionId);
  if (!revision || (submittedOnly && revision.kindCode !== 'submitted')) {
    throw fail.conflict('时长修订不存在', CODE.timeSettlementReferenceUnavailable);
  }
  return { state, revision };
}

function buckets(ctx: RouteContext, activity: MockActivity, timeRevisionId: string) {
  const { state, revision } = requireRevision(ctx, activity, timeRevisionId);
  const rows = [...(state.buckets[revision.timeRevisionId] ?? [])].sort(
    (left, right) =>
      left.participationIdentityId.localeCompare(right.participationIdentityId) ||
      left.categoryCode.localeCompare(right.categoryCode),
  );
  const page = pageOf(rows, ctx.query);
  return {
    items: page.items.map(toBucketDto),
    total: revision.bucketCount,
    page: page.page,
    pageSize: page.pageSize,
  };
}

function bucketSources(ctx: RouteContext, activity: MockActivity, timeRevisionId: string) {
  const { state, revision } = requireRevision(ctx, activity, timeRevisionId);
  const bucketId = qStr(ctx.query, 'bucketId');
  if (
    bucketId &&
    !(state.buckets[revision.timeRevisionId] ?? []).some((bucket) => bucket.bucketId === bucketId)
  ) {
    throw fail.conflict('时长修订不存在', CODE.timeSettlementReferenceUnavailable);
  }
  const rows = [...(state.bucketSources[revision.timeRevisionId] ?? [])]
    .filter((source) => !bucketId || source.bucketId === bucketId)
    .sort(
      (left, right) =>
        left.bucketId.localeCompare(right.bucketId) ||
        left.allocationRevisionId.localeCompare(right.allocationRevisionId),
    );
  const page = pageOf(rows, ctx.query);
  return {
    items: page.items.map(toBucketSourceDto),
    total: bucketId ? rows.length : revision.sourceCount,
    page: page.page,
    pageSize: page.pageSize,
  };
}

function ledger(ctx: RouteContext, activity: MockActivity, timeRevisionId: string): AppTimeLedgerReportDto {
  const { state, revision } = requireRevision(ctx, activity, timeRevisionId, true);
  const entries = state.ledger[revision.timeRevisionId] ?? [];
  if (!revision.manifestId || !revision.postingBatchId) {
    throw fail.conflict('该时长修订尚未形成正式时长账本', CODE.timeLedgerReferenceUnavailable);
  }
  const ordered = [...entries].sort(
    (left, right) =>
      left.participationIdentityId.localeCompare(right.participationIdentityId) ||
      left.categoryCode.localeCompare(right.categoryCode) ||
      left.id.localeCompare(right.id),
  );
  const page = pageOf(ordered, ctx.query);
  const recognizedSecondsTotal = entries.reduce((total, entry) => total + entry.recognizedSeconds, 0);
  return {
    postingBatchId: revision.postingBatchId,
    manifestId: revision.manifestId,
    timeRevisionId: revision.timeRevisionId,
    formatVersion: 1,
    contentHash: timeLedgerContentHash(revision.manifestId, ordered),
    entryCount: entries.length,
    recognizedSecondsTotal: String(recognizedSecondsTotal),
    categories: TIME_CATEGORIES.map((categoryCode) => ({
      categoryCode,
      recognizedSecondsTotal: String(
        entries
          .filter((entry) => entry.categoryCode === categoryCode)
          .reduce((total, entry) => total + entry.recognizedSeconds, 0),
      ),
    })),
    resultPage: { page: page.page, pageSize: page.pageSize, total: entries.length, items: page.items },
  };
}

/** 新旧影子对账（后端 `compareTimeShadow`）：只比较，不审批、不入账。 */
function shadow(ctx: RouteContext, activity: MockActivity, timeRevisionId: string): AppTimeShadowReportDto {
  const { state, revision } = requireRevision(ctx, activity, timeRevisionId, true);
  const settlement = settlementOf(ctx.db, activity.id);
  const version = settlement?.versions.find((candidate) => candidate.id === revision.settlementVersionId);
  if (!settlement || !version || !version.submittedAt) {
    throw fail.conflict('时长修订不存在', CODE.timeSettlementReferenceUnavailable);
  }
  const legacyRows = (settlement.items[version.id] ?? [])
    .filter((item) => item.decisionCode === 'determined')
    .map((item) => ({
      participationIdentityId: item.identityId,
      calculatedServiceHours: (item.calculatedServiceHours ?? 0).toFixed(2),
      recognizedServiceHours: (item.recognizedServiceHours ?? 0).toFixed(2),
      manuallyAdjusted: item.adjustmentReason !== null,
    }));
  const bucketRows = [...(state.buckets[revision.timeRevisionId] ?? [])].sort(
    (left, right) =>
      left.participationIdentityId.localeCompare(right.participationIdentityId) ||
      left.categoryCode.localeCompare(right.categoryCode),
  );
  const hoursToSeconds = (hours: string) => {
    const [whole, fraction = ''] = hours.split('.');
    return Number((BigInt(whole ?? '0') * 100n + BigInt(fraction.padEnd(2, '0'))) * 36n);
  };
  const oldByIdentity = new Map(legacyRows.map((row) => [row.participationIdentityId, row]));
  const newByIdentity = new Map<string, MockTimeBucket[]>();
  for (const bucket of bucketRows) {
    const rows = newByIdentity.get(bucket.participationIdentityId) ?? [];
    rows.push(bucket);
    newByIdentity.set(bucket.participationIdentityId, rows);
  }
  const identities = [...new Set([...oldByIdentity.keys(), ...newByIdentity.keys()])].sort();
  const items: AppTimeShadowItemDto[] = identities.map((participationIdentityId) => {
    const old = oldByIdentity.get(participationIdentityId);
    const categories = (newByIdentity.get(participationIdentityId) ?? []).map((bucket) => ({
      bucketId: bucket.bucketId,
      categoryCode: bucket.categoryCode,
      calculatedSeconds: bucket.calculatedSeconds,
      recognizedSeconds: bucket.recognizedSeconds,
      manuallyAdjusted: bucket.hasAdjustment,
    }));
    const reasons: string[] = [];
    if (!old) reasons.push('missing_legacy_result');
    if (TIME_CATEGORIES.some((category) => !categories.some((row) => row.categoryCode === category)))
      reasons.push('missing_bucket');
    const volunteer = categories.find((row) => row.categoryCode === 'volunteer_service');
    if (volunteer?.calculatedSeconds === null) reasons.push('calculation_unknown');
    const legacyCalculatedSeconds = old ? hoursToSeconds(old.calculatedServiceHours) : null;
    const legacyRecognizedSeconds = old ? hoursToSeconds(old.recognizedServiceHours) : null;
    const invalid = reasons.some((reason) => reason !== 'calculation_unknown');
    const calculatedDifferenceSeconds =
      !invalid && volunteer?.calculatedSeconds != null && legacyCalculatedSeconds !== null
        ? volunteer.calculatedSeconds - legacyCalculatedSeconds
        : null;
    const recognizedDifferenceSeconds =
      !invalid && volunteer && legacyRecognizedSeconds !== null
        ? volunteer.recognizedSeconds - legacyRecognizedSeconds
        : null;
    const status: AppTimeShadowItemDto['status'] =
      reasons.length > 0
        ? 'not_comparable'
        : calculatedDifferenceSeconds === 0 && recognizedDifferenceSeconds === 0
          ? 'matched'
          : 'different';
    if (old?.manuallyAdjusted || categories.some((row) => row.manuallyAdjusted))
      reasons.push('manual_recognition_present');
    if (categories.some((row) => row.categoryCode !== 'volunteer_service' && row.recognizedSeconds > 0))
      reasons.push('non_volunteer_time_present');
    if (status === 'different') reasons.push('unexplained');
    return {
      participationIdentityId,
      status,
      reasons,
      legacyCalculatedSeconds,
      legacyRecognizedSeconds,
      calculatedDifferenceSeconds,
      recognizedDifferenceSeconds,
      categories,
    };
  });
  state.shadow[revision.timeRevisionId] = items.map((item) => ({
    participationIdentityId: item.participationIdentityId,
    status: item.status,
    reasons: item.reasons,
    legacyCalculatedSeconds: item.legacyCalculatedSeconds,
    legacyRecognizedSeconds: item.legacyRecognizedSeconds,
    calculatedDifferenceSeconds: item.calculatedDifferenceSeconds,
    recognizedDifferenceSeconds: item.recognizedDifferenceSeconds,
    categories: item.categories.map((category) => ({
      bucketId: category.bucketId,
      categoryCode: category.categoryCode as TimeCategory,
      calculatedSeconds: category.calculatedSeconds,
      recognizedSeconds: category.recognizedSeconds,
      manuallyAdjusted: category.manuallyAdjusted,
    })),
  }));
  const page = pageOf(items, ctx.query);
  const evidence = {
    activityId: activity.id,
    settlementRunId: revision.settlementRunId,
    settlementVersionId: revision.settlementVersionId,
    timeRevisionId: revision.timeRevisionId,
    legacyContentHash: version.contentHash,
    draftContentHash: revision.contentHash,
    sourceSetHash: hash('time-source-set-v1', revision.timeRevisionId),
    bucketContentHash: revision.bucketContentHash,
  };
  return {
    formatVersion: 1,
    comparatorVersion: 1,
    ...evidence,
    inputFingerprint: hash(
      'time-shadow-v1',
      JSON.stringify(evidence),
      items
        .map((item) => `${item.participationIdentityId}:${item.status}:${item.reasons.join(',')}`)
        .join('\n'),
    ),
    summary: {
      total: items.length,
      matched: items.filter((item) => item.status === 'matched').length,
      different: items.filter((item) => item.status === 'different').length,
      notComparable: items.filter((item) => item.status === 'not_comparable').length,
      empty: items.length === 0,
    },
    resultPage: { items: page.items, total: items.length, page: page.page, pageSize: page.pageSize },
  };
}

function correctionLedger(
  ctx: RouteContext,
  activity: MockActivity,
  settlementVersionId: string,
): AppTimeCorrectionReportDto {
  const state = syncRun(ctx.db, activity);
  const report = state.correctionLedgers[settlementVersionId];
  if (!report) throw fail.notFound('该结算版本没有更正账本', CODE.timeLedgerReferenceUnavailable);
  if (!report.manifestEntries) throw fail.conflict('该模拟更正账本缺少清单明细', CODE.timeLedgerReferenceUnavailable);
  const ordered = [...report.manifestEntries].sort(
    (left, right) =>
      left.participationIdentityId.localeCompare(right.participationIdentityId) ||
      left.categoryCode.localeCompare(right.categoryCode) ||
      left.entryTypeCode.localeCompare(right.entryTypeCode) ||
      left.id.localeCompare(right.id),
  );
  const page = pageOf(ordered, ctx.query);
  const reversalSecondsTotal = ordered
    .filter((entry) => entry.entryTypeCode === 'reversal')
    .reduce((total, entry) => total + entry.secondsDelta, 0);
  const replacementSecondsTotal = ordered
    .filter((entry) => entry.entryTypeCode === 'credit')
    .reduce((total, entry) => total + entry.secondsDelta, 0);
  return {
    manifestId: report.manifestId,
    postingBatchId: report.postingBatchId,
    settlementVersionId: report.settlementVersionId,
    baseSettlementVersionId: report.baseSettlementVersionId,
    rootManifestId: report.rootManifestId,
    predecessorManifestId: report.predecessorManifestId,
    formatVersion: 1,
    contentHash: report.contentHash,
    reversalSecondsTotal: String(reversalSecondsTotal),
    replacementSecondsTotal: String(replacementSecondsTotal),
    netSecondsDelta: String(reversalSecondsTotal + replacementSecondsTotal),
    categories: TIME_CATEGORIES.map((categoryCode) => {
      const reversal = ordered
        .filter((entry) => entry.categoryCode === categoryCode && entry.entryTypeCode === 'reversal')
        .reduce((total, entry) => total + entry.secondsDelta, 0);
      const replacement = ordered
        .filter((entry) => entry.categoryCode === categoryCode && entry.entryTypeCode === 'credit')
        .reduce((total, entry) => total + entry.secondsDelta, 0);
      return {
        categoryCode,
        reversalSecondsTotal: String(reversal),
        replacementSecondsTotal: String(replacement),
        netSecondsDelta: String(reversal + replacement),
      };
    }),
    resultPage: { page: page.page, pageSize: page.pageSize, total: ordered.length, items: page.items },
  };
}

// ───────────────────────── 路由 ─────────────────────────

const base = '/api/app/v1/my/managed-activities/:activityId/time-settlement';

function withActivity(handler: (ctx: RouteContext, activity: MockActivity) => unknown) {
  return (ctx: RouteContext) => handler(ctx, findActivity(ctx.db, ctx.params.activityId));
}

export const timeSettlementRoutes: RouteDef[] = [
  route(
    'GET',
    base,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return workbench(ctx, activity);
    }),
  ),
  route(
    'GET',
    `${base}/sources`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return currentSources(ctx, activity);
    }),
  ),
  route(
    'POST',
    `${base}/allocations`,
    withActivity((ctx, activity) => {
      assertSettlementOwner(ctx, activity);
      return allocate(ctx, activity);
    }),
  ),
  route(
    'GET',
    `${base}/allocations/:allocationRevisionId`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return allocationDetail(ctx, activity, ctx.params.allocationRevisionId);
    }),
  ),
  route(
    'POST',
    `${base}/prepare`,
    withActivity((ctx, activity) => {
      assertSettlementOwner(ctx, activity);
      return prepare(ctx, activity);
    }),
  ),
  route(
    'POST',
    `${base}/submit`,
    withActivity((ctx, activity) => {
      assertSettlementOwner(ctx, activity);
      return submit(ctx, activity);
    }),
  ),
  route(
    'GET',
    `${base}/revisions/:timeRevisionId/buckets`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return buckets(ctx, activity, ctx.params.timeRevisionId);
    }),
  ),
  route(
    'GET',
    `${base}/revisions/:timeRevisionId/sources`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return bucketSources(ctx, activity, ctx.params.timeRevisionId);
    }),
  ),
  route(
    'GET',
    `${base}/revisions/:timeRevisionId/ledger`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return ledger(ctx, activity, ctx.params.timeRevisionId);
    }),
  ),
  route(
    'GET',
    `${base}/revisions/:timeRevisionId/shadow`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return shadow(ctx, activity, ctx.params.timeRevisionId);
    }),
  ),
  route(
    'GET',
    `${base}/versions/:settlementVersionId/correction-ledger`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return correctionLedger(ctx, activity, ctx.params.settlementVersionId);
    }),
  ),
];
