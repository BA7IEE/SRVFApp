import type {
  AppActivityMetricCandidateDetailDto,
  AppActivityMetricCandidateDirectoryDto,
  AppActivityMetricCandidateResultDto,
  AppActivityMetricSetPointerDto,
  AppActivityOutcomeConfirmedDto,
  AppActivityOutcomeDetailDto,
  AppActivityOutcomeEntryContextDto,
  AppActivityOutcomeFinalizationResultDto,
  AppActivityOutcomeReportDetailDto,
  AppActivityOutcomeReportDto,
  AppActivityOutcomeResultDto,
  AppActivityOutcomeSummaryDto,
  AppActivityOutcomeValueDto,
} from '@/api/generated/app/types';
import {
  fail,
  findActivity,
  hash,
  isInitiator,
  isManager,
  isOwner,
  MockError,
  pageOf,
  qNum,
  requireMember,
  route,
  sortBy,
  withOperationKey,
  type RouteContext,
  type RouteDef,
} from '../kit';
import {
  actualParticipantCount,
  actualParticipationHours,
  METRIC_SOURCE_LIMIT,
  readMetricSource,
} from '../domain/metrics';
import type {
  MockActivity,
  MockDb,
  MockMetricBinding,
  MockMetricCandidate,
  MockMetricDefinition,
  MockMetricSetItem,
  MockOutcomeRevision,
  MockOutcomeState,
  MockOutcomeValue,
} from '../types';

/**
 * 成果与指标（后端 activity-outcome* / activity-metric-*）。
 *
 * 错误码：20172 引用的指标定义不可用 · 20174 指标选择无效 · 20175 选择已变化 · 20176 选择操作键冲突
 * · 20184 成果内容无效 · 20185 成果或指标版本已变化 · 20186 成果操作键冲突 · 20188 引用不存在或不可访问
 * · 20189 候选请求无效 · 20190 候选或指标引用已变化 · 20191 候选操作键冲突 · 20192 候选引用不存在
 * · 20193 参与来源尚未完整闭合 · 20195 参与来源超过上限。
 *
 * 顺序照后端：先解析请求体（无效即 20184 / 20189 / 20174），再判权，再查操作键回执
 * （成功过的键换意图即冲突；失败过的命令不占键），最后才读状态做锚点校验。
 *
 * 权限：成果读写草稿活动看发起人，其余看现任负责人，协办不自动获权（统一 20188）。
 */

const PREFIX = '/api/app/v1/my/managed-activities/:activityId';
const WRITABLE = new Set(['draft', 'published', 'completed', 'terminated']);
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const MAX_REVISION = 2147483647;

const invalid = (message = '活动成果内容无效') => fail.badRequest(message, 20184);
const stale = (message = '活动成果或指标版本已变化，请刷新后重试') => fail.conflict(message, 20185);
const unavailable = (message = '活动成果引用不存在或不可访问') => fail.notFound(message, 20188);
const candidateMissing = (message = '指标候选引用不存在或不可访问') => fail.notFound(message, 20192);
const candidateStale = (message = '候选或指标引用已变化，请刷新后重试') => fail.conflict(message, 20190);

function text(value: unknown, max = 64): string {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : '';
}
function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}
/** 后端 metricInteger：必须是 [min, max] 内的安全整数。 */
function isIntIn(value: unknown, min: number, max: number): value is number {
  return isInt(value) && value >= min && value <= max;
}
/** 传输层只接受有界的标量；按定义的取值范围在锁定指标集之后再判。 */
function isScalar(raw: unknown): boolean {
  return (
    typeof raw === 'boolean' ||
    (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && !Object.is(raw, -0)) ||
    (typeof raw === 'string' && raw.length > 0 && raw.length <= 64)
  );
}

/** 同一操作键换意图：按命令域给出各自的冲突码（通用工具箱固定 21003）。 */
function operationKeyed<T>(
  ctx: RouteContext,
  scope: string,
  key: string,
  intent: unknown,
  conflictCode: number,
  run: () => T,
): T {
  try {
    return withOperationKey(ctx, scope, key, intent, run);
  } catch (error) {
    if (error instanceof MockError && error.code === 21003)
      throw fail.conflict('该操作键已用于其他请求', conflictCode);
    throw error;
  }
}

function stateOf(db: MockDb, activityId: string, create = false): MockOutcomeState {
  const existing = db.outcomes[activityId];
  if (existing) {
    existing.revisions ??= [];
    existing.candidates ??= [];
    existing.confirmedRevisionId ??= null;
    existing.metricSelectionRevision ??= 0;
    existing.metricRequirementCode ??= 'unconfigured';
    return existing;
  }
  const fresh: MockOutcomeState = {
    metricRequirementCode: 'unconfigured',
    metricSelectionRevision: 0,
    metricSetVersionId: null,
    metricSetName: null,
    selectable: false,
    revisions: [],
    confirmedRevisionId: null,
    candidates: [],
  };
  if (create) db.outcomes[activityId] = fresh;
  return fresh;
}

/** 成果读写权：草稿活动只有发起人；其余状态只有现任负责人。 */
function requireOutcomeAccess(ctx: RouteContext, activityId: string): MockActivity {
  const member = requireMember(ctx);
  const activity = ctx.db.activities.find((candidate) => candidate.id === activityId && !candidate.deletedAt);
  if (!activity) throw unavailable();
  const status = activity.statusCode === 'archived' ? activity.archivedFromStatusCode : activity.statusCode;
  const allowed = status === 'draft' ? isInitiator(activity, member.id) : isOwner(activity, member.id);
  if (!allowed) throw unavailable();
  return activity;
}

const setOf = (db: MockDb, id: string | null | undefined) =>
  db.catalog.metricSets.find((set) => set.id === id);
const itemsOf = (db: MockDb, setId: string | null | undefined): MockMetricSetItem[] =>
  db.catalog.metricDefinitions[setId ?? ''] ?? [];
const latestOf = (state: MockOutcomeState) =>
  state.revisions.reduce<MockOutcomeRevision | undefined>(
    (best, revision) => (!best || revision.revision > best.revision ? revision : best),
    undefined,
  );
const confirmedOf = (state: MockOutcomeState) =>
  state.revisions.find((revision) => revision.statusCode === 'confirmed') ?? null;
const revisionOf = (state: MockOutcomeState, outcomeRevisionId: string | null | undefined) =>
  state.revisions.find((revision) => revision.outcomeRevisionId === outcomeRevisionId);
/** 候选值的稳定标识：确认 / 更正时作为 sourceValueId 引用。 */
const candidateValueId = (candidateId: string, metricDefinitionId: string) =>
  `${candidateId}:${metricDefinitionId}`;

function pointerOf(set: {
  id: string;
  code: string;
  version: number;
  definitionHash: string;
}): AppActivityMetricSetPointerDto {
  return {
    id: set.id,
    code: set.code,
    version: set.version,
    schemaVersion: 1,
    definitionHash: set.definitionHash,
  };
}

/** 当前选择是否可新用：已配置，且必填时引用的指标集与条目都有效。 */
function selectionUsable(db: MockDb, state: MockOutcomeState): boolean {
  if (state.metricRequirementCode === 'unconfigured') return false;
  if (state.metricRequirementCode === 'not_required') return true;
  const items = itemsOf(db, state.metricSetVersionId);
  return !!setOf(db, state.metricSetVersionId) && items.length >= 1 && items.length <= 100;
}

/** 成果命令要求活动已选「必填」指标集且与请求一致（20185），指标集本身必须存在（20188）。 */
function requireSelectedSet(db: MockDb, state: MockOutcomeState, setId: string, definitionHash: string) {
  if (state.metricRequirementCode !== 'required' || state.metricSetVersionId !== setId) throw stale();
  const set = setOf(db, setId);
  if (!set) throw unavailable();
  // 演示库里「已选哈希」就是指标集自身的哈希：与请求不一致即版本已变化。
  if (set.definitionHash !== definitionHash) throw stale();
  return set;
}

function parseValue(definition: MockMetricDefinition, raw: unknown): number | string | boolean {
  const config = definition.configuration;
  if (config.kindCode === 'non_negative_integer') {
    if (!isIntIn(raw, config.minimum, config.maximum) || Object.is(raw, -0)) {
      throw invalid(`「${definition.name}」需为 ${config.minimum}–${config.maximum} 的整数`);
    }
    return raw;
  }
  if (config.kindCode === 'non_negative_decimal') {
    // 小数按后端要求传规范字符串：不带尾零、不带前导零、不接受 number。
    const value = typeof raw === 'string' && raw.length <= 20 ? raw : '';
    if (!/^(0|[1-9][0-9]*)(\.[0-9]*[1-9])?$/.test(value)) {
      throw invalid(`「${definition.name}」需为不带尾零的非负小数，最多 ${config.scale} 位`);
    }
    const [integer, fraction = ''] = value.split('.');
    if (integer.length > 18 - config.scale || fraction.length > config.scale) {
      throw invalid(`「${definition.name}」超出精度，最多 ${config.scale} 位小数`);
    }
    const scaled = (input: string) => {
      const [whole, part = ''] = input.split('.');
      return Number(whole + part.padEnd(config.scale, '0'));
    };
    if (scaled(value) < scaled(config.minimum) || scaled(value) > scaled(config.maximum)) {
      throw invalid(`「${definition.name}」需在 ${config.minimum}–${config.maximum} 之间`);
    }
    return value;
  }
  if (config.kindCode === 'boolean') {
    if (typeof raw !== 'boolean') throw invalid(`「${definition.name}」需为是或否`);
    return raw;
  }
  if (config.kindCode === 'single_choice') {
    if (typeof raw !== 'string' || !config.options.some((option) => option.code === raw)) {
      throw invalid(`「${definition.name}」需为选项之一`);
    }
    return raw;
  }
  throw invalid(`「${definition.name}」不支持录入`);
}

function evidenceIds(raw: unknown, required: boolean): string[] {
  if (raw === undefined && !required) return [];
  if (!Array.isArray(raw) || raw.length > 20) throw invalid('证据附件格式不正确');
  const ids = raw.map((id) => text(id));
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length || (required && ids.length === 0)) {
    throw invalid('证据附件需为不重复的附件 ID');
  }
  return ids;
}

/** 证据附件必须属于本活动：演示库里以本活动成果修订里出现过的附件为准。 */
function assertOwnedEvidence(db: MockDb, activityId: string, ids: string[]): void {
  if (ids.length === 0) return;
  const owned = new Set(
    (db.outcomes[activityId]?.revisions ?? []).flatMap((revision) =>
      revision.values.flatMap((value) => value.evidenceAttachmentIds),
    ),
  );
  if (ids.some((id) => !owned.has(id))) throw unavailable('证据附件不存在或不属于本活动');
}

function itemOf(db: MockDb, setId: string, metricDefinitionId: string): MockMetricSetItem {
  const item = itemsOf(db, setId).find((candidate) => candidate.metricDefinitionId === metricDefinitionId);
  if (!item) throw unavailable();
  return item;
}

function toValueDto(
  db: MockDb,
  revision: MockOutcomeRevision,
  value: MockOutcomeValue,
): AppActivityOutcomeValueDto {
  return {
    valueRevisionId: value.valueRevisionId,
    metricDefinitionId: value.metricDefinitionId,
    definition: itemOf(db, revision.metricSetVersionId, value.metricDefinitionId).definition,
    value: value.value,
    sourceCode: value.sourceCode,
    evidence: value.evidenceAttachmentIds.map((attachmentId, sortOrder) => ({ attachmentId, sortOrder })),
  };
}

function toSummary(revision: MockOutcomeRevision): AppActivityOutcomeSummaryDto {
  return {
    outcomeRevisionId: revision.outcomeRevisionId,
    activityId: revision.activityId,
    revision: revision.revision,
    metricSetVersionId: revision.metricSetVersionId,
    metricSetDefinitionHash: revision.metricSetDefinitionHash,
    statusCode: revision.statusCode,
    priorRevisionId: revision.priorRevisionId,
    createdAt: revision.createdAt,
  };
}

/** 修订里的取值按指标定义 ID 升序输出（与后端一致），与录入顺序无关。 */
function sortedValues(revision: MockOutcomeRevision): MockOutcomeValue[] {
  return [...revision.values].sort((a, b) => a.metricDefinitionId.localeCompare(b.metricDefinitionId));
}

function toDetail(db: MockDb, revision: MockOutcomeRevision): AppActivityOutcomeDetailDto {
  return {
    ...toSummary(revision),
    values: sortedValues(revision).map((value) => toValueDto(db, revision, value)),
  };
}

function toReport(db: MockDb, activity: MockActivity, state: MockOutcomeState): AppActivityOutcomeReportDto {
  const confirmed = confirmedOf(state);
  return {
    activityId: activity.id,
    activityStatusCode: activity.statusCode,
    metricRequirementCode: state.metricRequirementCode,
    metricSelectionRevision: state.metricSelectionRevision,
    formalStatus: confirmed ? 'confirmed' : 'not_confirmed',
    currentConfirmed: confirmed
      ? {
          outcomeRevisionId: confirmed.outcomeRevisionId,
          revision: confirmed.revision,
          metricSetVersionId: confirmed.metricSetVersionId,
          metricSetDefinitionHash: confirmed.metricSetDefinitionHash,
          confirmedAt: confirmed.confirmedAt ?? confirmed.createdAt,
          metrics: sortedValues(confirmed).map((value) => {
            const item = itemOf(db, confirmed.metricSetVersionId, value.metricDefinitionId);
            return {
              valueRevisionId: value.valueRevisionId,
              metricDefinitionId: value.metricDefinitionId,
              definitionHash: item.definitionHash,
              definition: item.definition,
              value: value.value,
              sourceCode: value.sourceCode === 'system' ? 'system' : 'manual',
            };
          }),
        }
      : null,
  };
}

/** 确认 / 更正 / 取消的锚点：活动已完结或终止，且最新修订号与正式修订号都与请求一致。 */
function assertAnchors(
  activity: MockActivity,
  expectedLatestRevision: unknown,
  expectedConfirmedRevision: unknown,
  latest: MockOutcomeRevision | undefined,
  confirmed: MockOutcomeRevision | null,
): void {
  if (activity.statusCode !== 'completed' && activity.statusCode !== 'terminated') {
    throw fail.conflict('活动当前状态不允许此操作', 20030);
  }
  if (
    !isIntIn(expectedLatestRevision, 0, MAX_REVISION) ||
    !isIntIn(expectedConfirmedRevision, 0, expectedLatestRevision) ||
    (latest?.revision ?? 0) !== expectedLatestRevision ||
    (confirmed?.revision ?? 0) !== expectedConfirmedRevision
  ) {
    throw stale();
  }
}

function finalizationResult(
  operationCode: AppActivityOutcomeFinalizationResultDto['operationCode'],
  revision: MockOutcomeRevision,
  createdStatusCode: AppActivityOutcomeFinalizationResultDto['createdStatusCode'],
): AppActivityOutcomeFinalizationResultDto {
  return {
    schemaVersion: 1,
    activityId: revision.activityId,
    outcomeRevisionId: revision.outcomeRevisionId,
    revision: revision.revision,
    createdStatusCode,
    valueCount: revision.values.length,
    evidenceCount: revision.values.reduce((count, value) => count + value.evidenceAttachmentIds.length, 0),
    createdAt: revision.createdAt,
    operationCode,
  };
}

/** 确认 / 更正里引用候选：候选必须属于本活动与指标集，且仍是针对当前修订、用当前来源算出来的。 */
function validateCandidate(
  db: MockDb,
  state: MockOutcomeState,
  activity: MockActivity,
  set: { id: string; definitionHash: string },
  candidateId: string,
  latestRevision: number,
  prepared?: { draftRevision: number; priorRevision: number; preparedAgainstRevision: number },
): MockMetricCandidate {
  const candidate = state.candidates.find(
    (item) => item.candidateId === candidateId && item.activityId === activity.id,
  );
  if (!candidate) throw candidateMissing();
  if (
    state.metricRequirementCode !== 'required' ||
    candidate.metricSetVersionId !== set.id ||
    candidate.metricSetDefinitionHash !== set.definitionHash
  ) {
    throw candidateStale();
  }
  if (
    !isIntIn(candidate.expectedOutcomeRevision, 0, MAX_REVISION) ||
    !isIntIn(latestRevision, 0, MAX_REVISION)
  )
    throw candidateStale();
  if (prepared) {
    if (
      prepared.draftRevision !== latestRevision ||
      prepared.draftRevision !== prepared.priorRevision + 1 ||
      prepared.preparedAgainstRevision !== prepared.priorRevision ||
      candidate.expectedOutcomeRevision !== prepared.preparedAgainstRevision
    ) {
      throw candidateStale();
    }
  } else if (candidate.expectedOutcomeRevision !== latestRevision) {
    throw candidateStale();
  }
  if (
    candidate.values.length < 1 ||
    candidate.values.length > 100 ||
    candidate.sourceCount > METRIC_SOURCE_LIMIT
  )
    throw candidateMissing();
  if (!candidate.reproducible) throw candidateMissing();
  if (readMetricSource(db, activity.id).digest !== candidate.sourceDigest) throw candidateStale();
  return candidate;
}

function toCandidateDetail(
  db: MockDb,
  activityId: string,
  state: MockOutcomeState,
  candidate: MockMetricCandidate,
): AppActivityMetricCandidateDetailDto {
  // 候选永久留存；fresh / stale 由「是否仍针对最新修订」与「来源是否变化」共同决定。
  const current = readMetricSource(db, activityId);
  const fresh =
    candidate.sourceDigest === current.digest &&
    candidate.expectedOutcomeRevision === (latestOf(state)?.revision ?? 0);
  return {
    schemaVersion: 1,
    candidateId: candidate.candidateId,
    activityId: candidate.activityId,
    revision: candidate.revision,
    metricSetVersionId: candidate.metricSetVersionId,
    metricSetDefinitionHash: candidate.metricSetDefinitionHash,
    createdStatusCode: 'candidate',
    sourceCode: 'system',
    valueCount: candidate.values.length,
    sourceCount: candidate.sourceCount,
    createdAt: candidate.createdAt,
    freshness: !candidate.reproducible ? 'unavailable' : fresh ? 'fresh' : 'stale',
    reproducible: candidate.reproducible,
    values: candidate.values,
  };
}

interface SelectionInput {
  metricDefinitionId: string;
  sourceKind: 'manual' | 'system';
  /** 更正草稿里人工录入的取值（确认命令不接受客户端传值）。 */
  value?: unknown;
  sourceValueId: string;
  evidenceAttachmentIds: string[];
}

function isSourceKind(value: unknown): value is 'manual' | 'system' {
  return value === 'manual' || value === 'system';
}

/**
 * 确认（manualValue=false）：每项是「指标 + 来源值 id + 必填证据」。
 * 更正（manualValue=true）：人工项带取值，系统项带来源值 id，且必须指定候选。
 */
function parseSelections(body: Record<string, unknown>, options: { manualValue: boolean }): SelectionInput[] {
  const rawValues = body.values;
  if (!Array.isArray(rawValues) || rawValues.length < 1 || rawValues.length > 100)
    throw invalid('成果指标不能为空');
  const selections = rawValues.map((item) => {
    const row = (item ?? {}) as Record<string, unknown>;
    const sourceKind = row.sourceKind;
    if (!isSourceKind(sourceKind)) throw invalid('成果来源类型无效');
    const metricDefinitionId = text(row.metricDefinitionId);
    if (!metricDefinitionId) throw invalid();
    const takesValue = options.manualValue && sourceKind === 'manual';
    const sourceValueId = takesValue ? '' : text(row.sourceValueId);
    if (!takesValue && !sourceValueId) throw invalid();
    if (takesValue && !isScalar(row.value)) throw invalid();
    return {
      metricDefinitionId,
      sourceKind,
      value: takesValue ? row.value : undefined,
      sourceValueId,
      evidenceAttachmentIds: evidenceIds(row.evidenceAttachmentIds, !options.manualValue),
    };
  });
  if (new Set(selections.map((selection) => selection.metricDefinitionId)).size !== selections.length)
    throw invalid('成果指标不能重复');
  selections.sort((a, b) => a.metricDefinitionId.localeCompare(b.metricDefinitionId));
  return selections;
}

function parseFinalizationAnchors(body: Record<string, unknown>, min: number) {
  const operationKey = text(body.operationKey, 128);
  const expectedLatestRevision = body.expectedLatestRevision;
  const expectedConfirmedRevision = body.expectedConfirmedRevision;
  if (!operationKey || !isIntIn(expectedLatestRevision, min, MAX_REVISION)) throw invalid();
  if (!isIntIn(expectedConfirmedRevision, min, expectedLatestRevision)) throw invalid();
  return { operationKey, expectedLatestRevision, expectedConfirmedRevision };
}

export const outcomeRoutes: RouteDef[] = [
  // ───────── 指标选择 ─────────
  // 契约把 metricSetPointer 生成成非空类型，后端在未配置 / 无需填报时实际返回 null；这里不写返回类型注解以如实表达。
  route('GET', `${PREFIX}/metric-selection`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    if (!isManager(ctx.db, activity, member.id)) throw fail.notFound('活动不存在', 20001);
    const state = stateOf(ctx.db, activity.id);
    const set = setOf(ctx.db, state.metricSetVersionId);
    return {
      activityId: activity.id,
      metricRequirementCode: state.metricRequirementCode,
      metricSetPointer: state.metricRequirementCode === 'required' && set ? pointerOf(set) : null,
      metricSelectionRevision: state.metricSelectionRevision,
      metricSetName: state.metricRequirementCode === 'required' && set ? set.name : null,
      selectable: selectionUsable(ctx.db, state),
    };
  }),

  route('PUT', `${PREFIX}/metric-selection`, (ctx) => {
    const member = requireMember(ctx);
    const operationKey = text(ctx.body.operationKey, 128);
    const expectedRevision = ctx.body.expectedRevision;
    const selection = ctx.body.metricSelection as Record<string, unknown> | undefined;
    const requirement = selection?.metricRequirementCode;
    if (
      !operationKey ||
      !isIntIn(expectedRevision, 0, MAX_REVISION) ||
      (requirement !== 'not_required' && requirement !== 'required')
    ) {
      throw fail.badRequest('活动指标选择无效', 20174);
    }
    const rawPointer =
      requirement === 'required'
        ? (selection?.metricSetPointer as Record<string, unknown> | undefined)
        : null;
    if (requirement === 'required' && !rawPointer) throw fail.badRequest('活动指标选择无效', 20174);

    const activity = findActivity(ctx.db, ctx.params.activityId);
    // 管理范围之外：RBAC 拒绝；范围内但不是发起人：与「活动不存在」同码。
    if (!isManager(ctx.db, activity, member.id)) throw fail.forbidden();
    if (!isInitiator(activity, member.id)) throw fail.notFound('活动不存在', 20001);
    // 只有草稿可改；已发布要先走变更审核，有待处理审核时一律拒绝。
    if (activity.statusCode !== 'draft') {
      throw activity.statusCode === 'published'
        ? fail.conflict('已发布活动修改需先提交审核', 20037)
        : fail.conflict('活动当前状态不允许此操作', 20030);
    }
    if (activity.publishReview?.status === 'pending') throw fail.conflict('活动已有待处理的发布审核', 20032);

    return operationKeyed(
      ctx,
      `metric-select:${activity.id}`,
      operationKey,
      { expectedRevision, requirement, pointer: rawPointer ?? null },
      20176,
      () => {
        const state = stateOf(ctx.db, activity.id, true);
        if (state.metricSelectionRevision !== expectedRevision)
          throw fail.conflict('活动指标选择已变化，请刷新后重试', 20175);
        let pointer: AppActivityMetricSetPointerDto | null = null;
        let name: string | null = null;
        if (requirement === 'required' && rawPointer) {
          const set = setOf(ctx.db, text(rawPointer.id));
          const items = itemsOf(ctx.db, set?.id);
          if (
            !set ||
            set.code !== text(rawPointer.code) ||
            set.version !== rawPointer.version ||
            set.definitionHash !== text(rawPointer.definitionHash) ||
            items.length < 1 ||
            items.length > 100
          ) {
            throw fail.conflict('引用的指标定义不可用，请重新选择', 20172);
          }
          pointer = pointerOf(set);
          name = set.name;
        }
        state.metricRequirementCode = requirement;
        state.metricSetVersionId = pointer?.id ?? null;
        state.metricSetName = name;
        state.metricSelectionRevision = expectedRevision + 1;
        state.selectable = true;
        return {
          activityId: activity.id,
          metricRequirementCode: requirement,
          metricSetPointer: pointer,
          metricSelectionRevision: state.metricSelectionRevision,
        };
      },
    );
  }),

  // ───────── 系统指标候选 ─────────
  route('POST', `${PREFIX}/metric-candidates`, (ctx): AppActivityMetricCandidateResultDto => {
    const operationKey = text(ctx.body.operationKey, 128);
    const expectedCandidateRevision = ctx.body.expectedCandidateRevision;
    const expectedOutcomeRevision = ctx.body.expectedOutcomeRevision;
    const setId = text(ctx.body.metricSetVersionId);
    const definitionHash = text(ctx.body.metricSetDefinitionHash);
    const rawBindings = ctx.body.bindingIds;
    if (
      ctx.body.schemaVersion !== 1 ||
      !operationKey ||
      !isIntIn(expectedCandidateRevision, 0, MAX_REVISION) ||
      !isIntIn(expectedOutcomeRevision, 0, MAX_REVISION) ||
      !setId ||
      !HASH_PATTERN.test(definitionHash) ||
      !Array.isArray(rawBindings) ||
      rawBindings.length < 1 ||
      rawBindings.length > 100
    ) {
      throw fail.badRequest('系统指标候选请求或取值无效', 20189);
    }
    const bindingIds = rawBindings.map((id) => text(id));
    if (bindingIds.some((id) => !id) || new Set(bindingIds).size !== bindingIds.length) {
      throw fail.badRequest('系统指标候选请求或取值无效', 20189);
    }
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);

    return operationKeyed(
      ctx,
      `metric-candidate:${activity.id}`,
      operationKey,
      {
        expectedCandidateRevision,
        expectedOutcomeRevision,
        setId,
        definitionHash,
        bindingIds: [...bindingIds].sort(),
      },
      20191,
      () => {
        const state = stateOf(ctx.db, activity.id, true);
        const latestCandidate = state.candidates.reduce<MockMetricCandidate | undefined>(
          (best, candidate) => (!best || candidate.revision > best.revision ? candidate : best),
          undefined,
        );
        const selected = setOf(ctx.db, state.metricSetVersionId);
        if (
          !WRITABLE.has(activity.statusCode) ||
          (latestCandidate?.revision ?? 0) !== expectedCandidateRevision ||
          (latestOf(state)?.revision ?? 0) !== expectedOutcomeRevision ||
          state.metricRequirementCode !== 'required' ||
          state.metricSetVersionId !== setId ||
          (selected && selected.definitionHash !== definitionHash)
        ) {
          throw candidateStale();
        }
        const set = selected ?? setOf(ctx.db, setId);
        if (!set || set.definitionHash !== definitionHash) throw candidateMissing();
        const items = itemsOf(ctx.db, set.id);
        if (items.length > 100) throw fail.badRequest('系统指标候选请求或取值无效', 20189);
        const bindings = bindingIds.map((id) =>
          ctx.db.catalog.metricBindings.find((binding) => binding.bindingId === id),
        );
        if (
          bindings.some((binding) => !binding) ||
          new Set(bindings.map((binding) => binding!.metricDefinitionId)).size !== bindings.length ||
          bindings.some(
            (binding) => !items.some((item) => item.metricDefinitionId === binding!.metricDefinitionId),
          )
        ) {
          throw candidateMissing();
        }
        const resolved = bindings as MockMetricBinding[];
        const source = readMetricSource(ctx.db, activity.id);
        if (source.segments.length > METRIC_SOURCE_LIMIT)
          throw fail.conflict('参与来源超过单次计算上限，未生成候选', 20195);
        if (!source.complete) throw fail.conflict('参与来源尚未完整闭合，暂不能计算', 20193);

        const candidateId = ctx.id('mc');
        const candidate: MockMetricCandidate = {
          candidateId,
          activityId: activity.id,
          revision: expectedCandidateRevision + 1,
          metricSetVersionId: set.id,
          metricSetDefinitionHash: set.definitionHash,
          createdAt: ctx.now.toISOString(),
          freshness: 'fresh',
          reproducible: true,
          sourceDigest: source.digest,
          expectedOutcomeRevision,
          sourceCount: source.segments.length,
          values: resolved.map((binding) => ({
            metricDefinitionId: binding.metricDefinitionId,
            definitionHash: binding.definitionHash,
            value:
              binding.ruleCode === 'actual_participant_count_v1'
                ? actualParticipantCount(source)
                : actualParticipationHours(source, binding.scale),
            valueHash: hash(binding.bindingId, binding.ruleCode, source.digest),
            ruleCode: binding.ruleCode,
            evaluatorVersion: binding.evaluatorVersion,
            unitCode: binding.unitCode,
            scale: binding.scale,
          })),
        };
        state.candidates.push(candidate);
        return {
          schemaVersion: 1,
          candidateId: candidate.candidateId,
          activityId: activity.id,
          revision: candidate.revision,
          metricSetVersionId: set.id,
          metricSetDefinitionHash: set.definitionHash,
          createdStatusCode: 'candidate',
          sourceCode: 'system',
          valueCount: candidate.values.length,
          sourceCount: candidate.sourceCount,
          createdAt: candidate.createdAt,
        };
      },
    );
  }),

  route('GET', `${PREFIX}/metric-candidates`, (ctx): AppActivityMetricCandidateDirectoryDto => {
    const rawCursor = ctx.query.beforeRevision;
    const cursor = rawCursor === undefined ? undefined : Number(rawCursor);
    if (cursor !== undefined && !isIntIn(cursor, 1, MAX_REVISION)) throw fail.badRequest();
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);
    const state = stateOf(ctx.db, activity.id);
    const all = [...state.candidates].sort((a, b) => b.revision - a.revision);
    const rows = all.filter((candidate) => cursor === undefined || candidate.revision < cursor).slice(0, 21);
    const data: AppActivityMetricCandidateDirectoryDto = {
      latestCandidateRevision: all[0]?.revision ?? 0,
      latestOutcomeRevision: latestOf(state)?.revision ?? 0,
      calculationStatus: 'read_only',
      rules: [],
      candidates: rows.slice(0, 20).map(({ candidateId, revision, createdAt }) => ({ candidateId, revision, createdAt })),
      ...(rows.length > 20 ? { nextBeforeRevision: rows[19].revision } : {}),
    };
    if (!WRITABLE.has(activity.statusCode)) return data;
    if (state.metricRequirementCode !== 'required') {
      data.calculationStatus = state.metricRequirementCode;
      return data;
    }
    const set = setOf(ctx.db, state.metricSetVersionId);
    if (!set || !selectionUsable(ctx.db, state)) {
      data.calculationStatus = 'set_unavailable';
      return data;
    }
    data.rules = itemsOf(ctx.db, set.id).flatMap((item) =>
      ctx.db.catalog.metricBindings.filter((binding) =>
        binding.metricDefinitionId === item.metricDefinitionId && binding.definitionHash === item.definitionHash,
      ).map(({ bindingId, metricDefinitionId, ruleCode }) => ({
        bindingId, metricDefinitionId, ruleCode, name: item.definition.name,
      })),
    );
    data.calculationStatus = data.rules.length ? 'ready' : 'no_rules';
    data.metricSetVersionId = set.id;
    data.metricSetDefinitionHash = set.definitionHash;
    return data;
  }),

  route('GET', `${PREFIX}/metric-candidates/:candidateId`, (ctx): AppActivityMetricCandidateDetailDto => {
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);
    const state = stateOf(ctx.db, activity.id);
    const candidate = state.candidates.find((item) => item.candidateId === ctx.params.candidateId);
    if (!candidate) throw candidateMissing();
    return toCandidateDetail(ctx.db, activity.id, state, candidate);
  }),

  // ───────── 成果修订 ─────────
  route('GET', `${PREFIX}/outcomes`, (ctx) => {
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);
    const pageSize = qNum(ctx.query, 'pageSize', 20);
    if (pageSize < 1 || pageSize > 100) throw fail.badRequest();
    const state = stateOf(ctx.db, activity.id);
    return pageOf(
      sortBy(state.revisions, (revision) => revision.revision, true),
      ctx.query,
    );
  }),

  route('GET', `${PREFIX}/outcomes/entry-context`, (ctx): AppActivityOutcomeEntryContextDto => {
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);
    const state = stateOf(ctx.db, activity.id);
    const latest = latestOf(state);
    if (!WRITABLE.has(activity.statusCode)) throw fail.conflict('活动当前状态不允许此操作', 20030);
    if (latest && latest.statusCode !== 'draft') throw stale();
    const set = setOf(ctx.db, state.metricSetVersionId);
    if (state.metricRequirementCode !== 'required' || !set || !selectionUsable(ctx.db, state))
      throw unavailable();
    return {
      metricSetVersionId: set.id,
      metricSetDefinitionHash: set.definitionHash,
      expectedRevision: latest?.revision ?? 0,
      definitions: itemsOf(ctx.db, set.id).map(({ metricDefinitionId, definition, required }) => ({
        metricDefinitionId, definition, required,
      })),
    };
  }),

  route('GET', `${PREFIX}/outcomes/:outcomeRevisionId`, (ctx): AppActivityOutcomeDetailDto => {
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);
    const revision = revisionOf(stateOf(ctx.db, activity.id), ctx.params.outcomeRevisionId);
    if (!revision) throw unavailable();
    return toDetail(ctx.db, revision);
  }),

  // 人工草稿：提交完整快照；同键同请求重放，换意图换键。
  route('POST', `${PREFIX}/outcomes`, (ctx): AppActivityOutcomeResultDto => {
    const operationKey = text(ctx.body.operationKey, 128);
    const expectedRevision = ctx.body.expectedRevision;
    const setId = text(ctx.body.metricSetVersionId);
    const definitionHash = text(ctx.body.metricSetDefinitionHash);
    if (
      !operationKey ||
      !isIntIn(expectedRevision, 0, MAX_REVISION - 1) ||
      !setId ||
      !HASH_PATTERN.test(definitionHash)
    )
      throw invalid();
    const rawValues = ctx.body.values;
    if (!Array.isArray(rawValues) || rawValues.length < 1 || rawValues.length > 100)
      throw invalid('成果指标不能为空');
    const inputs = rawValues.map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      if (!text(row.metricDefinitionId) || !isScalar(row.value)) throw invalid();
      return {
        metricDefinitionId: text(row.metricDefinitionId),
        value: row.value,
        evidenceAttachmentIds: evidenceIds(row.evidenceAttachmentIds, false),
      };
    });
    if (new Set(inputs.map((input) => input.metricDefinitionId)).size !== inputs.length)
      throw invalid('成果指标不能重复');
    inputs.sort((a, b) => a.metricDefinitionId.localeCompare(b.metricDefinitionId));
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);

    return operationKeyed(
      ctx,
      `outcome-record:${activity.id}`,
      operationKey,
      { expectedRevision, setId, definitionHash, inputs },
      20186,
      () => {
        const state = stateOf(ctx.db, activity.id, true);
        const latest = latestOf(state);
        if (!WRITABLE.has(activity.statusCode)) throw fail.conflict('活动当前状态不允许此操作', 20030);
        if (expectedRevision !== (latest?.revision ?? 0) || (latest && latest.statusCode !== 'draft'))
          throw stale();
        const set = requireSelectedSet(ctx.db, state, setId, definitionHash);
        const items = itemsOf(ctx.db, set.id);
        const values: MockOutcomeValue[] = inputs.map((input) => {
          const item = items.find((candidate) => candidate.metricDefinitionId === input.metricDefinitionId);
          if (!item) throw invalid();
          return {
            valueRevisionId: ctx.id('ov'),
            metricDefinitionId: input.metricDefinitionId,
            value: parseValue(item.definition, input.value),
            sourceCode: 'manual',
            evidenceAttachmentIds: input.evidenceAttachmentIds,
          };
        });
        assertOwnedEvidence(
          ctx.db,
          activity.id,
          values.flatMap((value) => value.evidenceAttachmentIds),
        );
        if (latest) latest.statusCode = 'superseded';
        const revision: MockOutcomeRevision = {
          outcomeRevisionId: ctx.id('out'),
          activityId: activity.id,
          revision: expectedRevision + 1,
          metricSetVersionId: set.id,
          metricSetDefinitionHash: set.definitionHash,
          statusCode: 'draft',
          kind: 'initial',
          priorRevisionId: latest?.outcomeRevisionId ?? null,
          createdAt: ctx.now.toISOString(),
          confirmedAt: null,
          values,
        };
        state.revisions.push(revision);
        return {
          schemaVersion: 1,
          activityId: activity.id,
          outcomeRevisionId: revision.outcomeRevisionId,
          revision: revision.revision,
          metricSetVersionId: set.id,
          metricSetDefinitionHash: set.definitionHash,
          createdStatusCode: 'draft',
          sourceCode: 'manual',
          valueCount: values.length,
          evidenceCount: values.reduce((count, value) => count + value.evidenceAttachmentIds.length, 0),
          createdAt: revision.createdAt,
        };
      },
    );
  }),

  // 确认：把草稿值（人工）或候选值（系统）定稿为正式成果；每项必须附证据。
  route('POST', `${PREFIX}/outcome-confirmations`, (ctx): AppActivityOutcomeFinalizationResultDto => {
    const { operationKey, expectedLatestRevision, expectedConfirmedRevision } = parseFinalizationAnchors(
      ctx.body,
      0,
    );
    const setId = text(ctx.body.metricSetVersionId);
    const definitionHash = text(ctx.body.metricSetDefinitionHash);
    const manualDraftId = ctx.body.manualDraftId == null ? null : text(ctx.body.manualDraftId);
    const candidateId = ctx.body.candidateId == null ? null : text(ctx.body.candidateId);
    if (!setId || !HASH_PATTERN.test(definitionHash)) throw invalid();
    const selections = parseSelections(ctx.body, { manualValue: false });
    if (selections.some((selection) => selection.sourceKind === 'manual') && !manualDraftId)
      throw invalid('人工确认需要指定草稿');
    if (selections.some((selection) => selection.sourceKind === 'system') && !candidateId)
      throw invalid('系统确认需要指定候选');
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);

    return operationKeyed(
      ctx,
      `outcome-confirm:${activity.id}`,
      operationKey,
      {
        expectedLatestRevision,
        expectedConfirmedRevision,
        setId,
        definitionHash,
        manualDraftId,
        candidateId,
        selections,
      },
      20186,
      () => {
        const state = stateOf(ctx.db, activity.id, true);
        const latest = latestOf(state);
        const confirmed = confirmedOf(state);
        assertAnchors(activity, expectedLatestRevision, expectedConfirmedRevision, latest, confirmed);
        if (latest && latest.statusCode !== 'draft') throw stale();
        if (manualDraftId !== null && manualDraftId !== latest?.outcomeRevisionId) throw stale();
        if (
          latest &&
          (latest.metricSetVersionId !== setId ||
            latest.metricSetDefinitionHash !== definitionHash ||
            latest.values.length > 100)
        ) {
          throw stale();
        }
        // 已有正式成果时只能确认「针对它准备的更正草稿」；首次确认只能确认人工录入的草稿。
        if (confirmed) {
          if (!latest || latest.baseConfirmedRevisionId !== confirmed.outcomeRevisionId) throw stale();
        } else if (latest && latest.kind !== 'initial') {
          throw stale();
        }
        const set = requireSelectedSet(ctx.db, state, setId, definitionHash);
        const items = itemsOf(ctx.db, set.id);
        if (
          items.length > 100 ||
          items.some(
            (item) =>
              item.required &&
              !selections.some((selection) => selection.metricDefinitionId === item.metricDefinitionId),
          )
        ) {
          throw invalid('缺少必填指标');
        }

        const hasSystem = selections.some((selection) => selection.sourceKind === 'system');
        let prepared:
          { draftRevision: number; priorRevision: number; preparedAgainstRevision: number } | undefined;
        if (hasSystem && confirmed) {
          // 更正草稿里的系统值必须来自「针对上一版（即正式成果）准备」的候选。
          const prior = revisionOf(state, latest?.priorRevisionId);
          if (!latest || !prior) throw stale();
          for (const selection of selections.filter((item) => item.sourceKind === 'system')) {
            const draftValue = latest.values.find(
              (value) =>
                value.metricDefinitionId === selection.metricDefinitionId && value.sourceCode === 'system',
            );
            if (
              !draftValue ||
              draftValue.sourceValueId !== selection.sourceValueId ||
              draftValue.preparedAgainstRevision !== prior.revision
            ) {
              throw candidateStale();
            }
          }
          prepared = {
            draftRevision: latest.revision,
            priorRevision: prior.revision,
            preparedAgainstRevision: prior.revision,
          };
        }
        const candidate =
          hasSystem && candidateId
            ? validateCandidate(ctx.db, state, activity, set, candidateId, latest?.revision ?? 0, prepared)
            : null;

        const values: MockOutcomeValue[] = selections.map((selection) => {
          if (!items.some((item) => item.metricDefinitionId === selection.metricDefinitionId))
            throw invalid();
          let value: number | string | boolean;
          if (selection.sourceKind === 'manual') {
            const source = latest?.values.find(
              (row) =>
                row.valueRevisionId === selection.sourceValueId &&
                row.metricDefinitionId === selection.metricDefinitionId &&
                row.sourceCode === 'manual',
            );
            if (!source) throw unavailable();
            value = source.value;
          } else {
            const source = candidate?.values.find(
              (row) => row.metricDefinitionId === selection.metricDefinitionId,
            );
            if (
              !candidate ||
              !source ||
              candidateValueId(candidate.candidateId, selection.metricDefinitionId) !==
                selection.sourceValueId
            )
              throw unavailable();
            value = source.value;
          }
          return {
            valueRevisionId: ctx.id('ov'),
            metricDefinitionId: selection.metricDefinitionId,
            value,
            sourceCode: selection.sourceKind,
            evidenceAttachmentIds: selection.evidenceAttachmentIds,
            sourceValueId: selection.sourceValueId,
            preparedAgainstRevision: null,
          };
        });
        assertOwnedEvidence(
          ctx.db,
          activity.id,
          values.flatMap((value) => value.evidenceAttachmentIds),
        );

        if (confirmed) confirmed.statusCode = 'superseded';
        if (latest) latest.statusCode = 'superseded';
        const revision: MockOutcomeRevision = {
          outcomeRevisionId: ctx.id('out'),
          activityId: activity.id,
          revision: (latest?.revision ?? 0) + 1,
          metricSetVersionId: set.id,
          metricSetDefinitionHash: set.definitionHash,
          statusCode: 'confirmed',
          kind: confirmed ? 'correction' : 'initial',
          priorRevisionId: latest?.outcomeRevisionId ?? null,
          createdAt: ctx.now.toISOString(),
          confirmedAt: ctx.now.toISOString(),
          values,
        };
        state.revisions.push(revision);
        state.confirmedRevisionId = revision.outcomeRevisionId;
        return finalizationResult('confirm_outcome', revision, 'confirmed');
      },
    );
  }),

  route('GET', `${PREFIX}/outcome-confirmed`, (ctx): AppActivityOutcomeConfirmedDto | null => {
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);
    const confirmed = confirmedOf(stateOf(ctx.db, activity.id));
    if (!confirmed) return null;
    return {
      ...toSummary(confirmed),
      values: sortedValues(confirmed).map((value) => toValueDto(ctx.db, confirmed, value)),
      isCurrentConfirmed: true,
      confirmedAt: confirmed.confirmedAt ?? confirmed.createdAt,
    };
  }),

  // 更正：针对已确认成果准备一份草稿（人工值或系统候选值），确认前不改变正式成果。
  route('POST', `${PREFIX}/outcome-corrections`, (ctx): AppActivityOutcomeFinalizationResultDto => {
    const { operationKey, expectedLatestRevision, expectedConfirmedRevision } = parseFinalizationAnchors(
      ctx.body,
      1,
    );
    const setId = text(ctx.body.metricSetVersionId);
    const definitionHash = text(ctx.body.metricSetDefinitionHash);
    const candidateId = ctx.body.candidateId == null ? null : text(ctx.body.candidateId);
    if (!setId || !HASH_PATTERN.test(definitionHash)) throw invalid();
    const inputs = parseSelections(ctx.body, { manualValue: true });
    if (inputs.some((input) => input.sourceKind === 'system') && !candidateId)
      throw invalid('系统更正需要指定候选');
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);

    return operationKeyed(
      ctx,
      `outcome-correction:${activity.id}`,
      operationKey,
      { expectedLatestRevision, expectedConfirmedRevision, setId, definitionHash, candidateId, inputs },
      20186,
      () => {
        const state = stateOf(ctx.db, activity.id, true);
        const latest = latestOf(state);
        const confirmed = confirmedOf(state);
        if (!latest || !confirmed) throw stale('还没有正式成果，无需更正');
        assertAnchors(activity, expectedLatestRevision, expectedConfirmedRevision, latest, confirmed);
        if (latest.outcomeRevisionId !== confirmed.outcomeRevisionId) {
          // 最新一版不是正式成果：它必须是为正式成果准备的更正草稿（待确认或已取消）。
          if (latest.baseConfirmedRevisionId !== confirmed.outcomeRevisionId) throw stale();
          if (
            latest.statusCode === 'superseded' &&
            state.revisions.some((revision) => revision.revision > latest.revision)
          )
            throw stale();
          if (latest.statusCode !== 'draft' && latest.statusCode !== 'superseded') throw stale();
        }
        const set = requireSelectedSet(ctx.db, state, setId, definitionHash);
        const items = itemsOf(ctx.db, set.id);
        if (items.length > 100) throw invalid();
        const hasSystem = inputs.some((input) => input.sourceKind === 'system');
        const candidate =
          hasSystem && candidateId
            ? validateCandidate(ctx.db, state, activity, set, candidateId, latest.revision)
            : null;

        const values: MockOutcomeValue[] = inputs.map((input) => {
          const item = items.find(
            (candidateItem) => candidateItem.metricDefinitionId === input.metricDefinitionId,
          );
          if (!item) throw invalid();
          if (input.sourceKind === 'manual') {
            return {
              valueRevisionId: ctx.id('ov'),
              metricDefinitionId: input.metricDefinitionId,
              value: parseValue(item.definition, input.value),
              sourceCode: 'manual',
              evidenceAttachmentIds: input.evidenceAttachmentIds,
            };
          }
          const source = candidate?.values.find((row) => row.metricDefinitionId === input.metricDefinitionId);
          if (
            !candidate ||
            !source ||
            candidateValueId(candidate.candidateId, input.metricDefinitionId) !== input.sourceValueId
          )
            throw candidateMissing();
          return {
            valueRevisionId: ctx.id('ov'),
            metricDefinitionId: input.metricDefinitionId,
            value: source.value,
            sourceCode: 'system',
            evidenceAttachmentIds: input.evidenceAttachmentIds,
            sourceValueId: input.sourceValueId,
            preparedAgainstRevision: latest.revision,
          };
        });
        assertOwnedEvidence(
          ctx.db,
          activity.id,
          values.flatMap((value) => value.evidenceAttachmentIds),
        );

        if (latest.statusCode === 'draft') latest.statusCode = 'superseded';
        const revision: MockOutcomeRevision = {
          outcomeRevisionId: ctx.id('out'),
          activityId: activity.id,
          revision: latest.revision + 1,
          metricSetVersionId: set.id,
          metricSetDefinitionHash: set.definitionHash,
          statusCode: 'draft',
          kind: 'correction',
          priorRevisionId: latest.outcomeRevisionId,
          createdAt: ctx.now.toISOString(),
          confirmedAt: null,
          values,
          baseConfirmedRevisionId: confirmed.outcomeRevisionId,
        };
        state.revisions.push(revision);
        return finalizationResult('prepare_outcome_correction', revision, 'draft');
      },
    );
  }),

  // 取消更正：把针对正式成果准备的更正草稿作废，正式成果保持不变；不占用新修订号。
  route(
    'POST',
    `${PREFIX}/outcome-corrections/:outcomeRevisionId/cancel`,
    (ctx): AppActivityOutcomeFinalizationResultDto => {
      const { operationKey, expectedLatestRevision, expectedConfirmedRevision } = parseFinalizationAnchors(
        ctx.body,
        1,
      );
      const activity = requireOutcomeAccess(ctx, ctx.params.activityId);

      return operationKeyed(
        ctx,
        `outcome-cancel:${activity.id}:${ctx.params.outcomeRevisionId}`,
        operationKey,
        { expectedLatestRevision, expectedConfirmedRevision },
        20186,
        () => {
          const state = stateOf(ctx.db, activity.id, true);
          const latest = latestOf(state);
          const confirmed = confirmedOf(state);
          assertAnchors(activity, expectedLatestRevision, expectedConfirmedRevision, latest, confirmed);
          if (
            !confirmed ||
            !latest ||
            latest.outcomeRevisionId !== ctx.params.outcomeRevisionId ||
            latest.statusCode !== 'draft' ||
            latest.baseConfirmedRevisionId !== confirmed.outcomeRevisionId
          ) {
            throw stale();
          }
          latest.statusCode = 'superseded';
          return finalizationResult('cancel_outcome_correction', latest, 'superseded');
        },
      );
    },
  ),

  // ───────── 成果报告 ─────────
  route('GET', `${PREFIX}/outcome-report`, (ctx): AppActivityOutcomeReportDetailDto => {
    const activity = requireOutcomeAccess(ctx, ctx.params.activityId);
    const report = toReport(ctx.db, activity, stateOf(ctx.db, activity.id));
    const canConfirm = report.metricRequirementCode === 'required'
      && (activity.statusCode === 'completed' || activity.statusCode === 'terminated');
    return {
      ...report,
      actions: { canCorrect: canConfirm && report.currentConfirmed !== null, canConfirm },
    };
  }),

  route('POST', '/api/app/v1/my/managed-activities/outcome-reports/query', (ctx) => {
    requireMember(ctx);
    const ids = ctx.body.activityIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20) throw fail.badRequest();
    const activityIds = ids.map((id) => text(id));
    if (activityIds.some((id) => !id) || new Set(activityIds).size !== activityIds.length)
      throw fail.badRequest();
    activityIds.sort();
    return {
      items: activityIds.map((id) => toReport(ctx.db, requireOutcomeAccess(ctx, id), stateOf(ctx.db, id))),
    };
  }),
];
