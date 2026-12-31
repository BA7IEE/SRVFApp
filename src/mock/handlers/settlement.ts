import { acceptsWalkIns, attendanceFinal, attendanceFrozen } from '../domain/attendance-preparation';
import type {
  AppContributionProofDto,
  AppEvidenceSealResultDto,
  AppSettlementCloseCheckDto,
  AppSettlementCloseGapDto,
  AppSettlementCloseResponseDto,
  AppSettlementGenerateResponseDto,
  AppSettlementItemDto,
  AppSettlementSealRevisionDto,
  AppSettlementSubmitResponseDto,
  AppSettlementUpdatedDraftItemResponseDto,
  AppSettlementVersionDetailResponseDto,
  AppSettlementWorkbenchResponseDto,
  AppTimeSettlementPolicyDto,
} from '@/api/generated/app/types';
import {
  canManageAttendance,
  canManageRegistrations,
  fail,
  findActivity,
  findMember,
  hash,
  isManager,
  isOwner,
  memberLabel,
  pageOf,
  qStr,
  requireMember,
  requireUser,
  route,
  type RouteContext,
  type RouteDef,
} from '../kit';
import { rebuildLedger } from '../domain/ledger';
import { buildSegments, segmentFlags, type ServiceSegment } from '../domain/segments';
import type {
  MockActivity,
  MockDb,
  MockParticipation,
  MockSeal,
  MockSettlementItem,
  MockSettlementState,
  MockSettlementVersion,
  MockTimeRevision,
  MockTimeSettlementState,
  SettlementResultCode,
} from '../types';

/**
 * 管理端·活动结算：证据封场 → 草稿 → 逐人结果 → 提交 → 一审 / 终审 → 入账 → 关账。
 *
 * 状态机、校验顺序与错误码照后端 `activity-settlement-http.service.ts` /
 * `settlement-*.service.ts` / `activity-closure.service.ts`：
 * - run：`not_started → drafting → pending_first_review → pending_final_review → posting → posted → closed`，
 *   退回回 `drafting`；有开放更正时 `correction_open`。
 * - version：`draft → submitted →（returned）→ posted`；重新生成草稿时旧草稿 `superseded`。
 * - 关账八类缺口**全跑不 fail-fast**，以 `{ outcome:'blocked', gaps }` 返回。
 *
 * 入账（posted）在后端由审核侧的账本批次完成，队员端没有入账端点；这里按后端真实路径
 * 提供 `/api/admin/v1/attendance-settlements/:id/{first,final}-{approve,return}` 与
 * `posting-batch`，供演示数据与测试走通「提交 → 审核 → 入账 → 关账」。
 */

/** 后端 BizCode 数值（`biz-code.constant.ts`）。只列本域用到的。 */
export const CODE = {
  activityNotFound: 20001,
  sealCheckoutWindowOpen: 20040,
  sealOpenSegmentExists: 20041,
  sealManualReviewPending: 20042,
  sealUnprocessedEventEffect: 20043,
  sealChangeReviewPending: 20044,
  sealRevisionChanged: 20045,
  sealAlreadyActive: 20046,
  draftSealMissing: 20047,
  draftSealSuperseded: 20048,
  draftSealStale: 20049,
  draftPopulationTooLarge: 20050,
  draftRunStatusInvalid: 20051,
  submitRunStatusInvalid: 20052,
  submitDraftMissing: 20053,
  submitSealInactive: 20054,
  submitSealStale: 20055,
  submitPendingResult: 20056,
  submitItemCountMismatch: 20057,
  submitDuplicateIdentity: 20058,
  submitOpenSegment: 20059,
  submitMissingRule: 20060,
  submitOperationKeyConflict: 20061,
  selfFirstReviewForbidden: 20062,
  selfFinalReviewForbidden: 20063,
  sameReviewerForbidden: 20064,
  reviewRunStatusInvalid: 20065,
  reviewVersionStatusInvalid: 20066,
  reviewVersionMissing: 20067,
  reviewSealStale: 20068,
  reviewEvidenceRevisionChanged: 20069,
  reviewWorkflowRevisionChanged: 20070,
  reviewContentHashChanged: 20071,
  reviewAlreadyDecided: 20072,
  reviewOperationKeyConflict: 20073,
  reviewActionInvalid: 20074,
  reviewReturnReasonRequired: 20075,
  reviewBatchAlreadyCommitted: 20076,
  closureExecutionNotEnded: 20090,
  closureEvidenceNotSealed: 20091,
  closurePendingWorkExists: 20092,
  closureParticipationUnresolved: 20093,
  closureSettlementIncomplete: 20094,
  closureResultInconsistent: 20095,
  closureLedgerIncomplete: 20096,
  closureAlreadyActive: 20097,
  closureOperationKeyConflict: 20098,
  correctionSubmitRunStatusInvalid: 20099,
  correctionSubmitBaseVersionInvalid: 20100,
  correctionTargetAlreadyOpen: 20101,
  correctionChangeSetInvalid: 20102,
  correctionReviewStatusInvalid: 20103,
  correctionReviewSelfForbidden: 20104,
  correctionBaseVersionChanged: 20105,
  correctionApplyStatusInvalid: 20106,
  correctionOperationKeyConflict: 20111,
  draftOperationKeyConflict: 20113,
  submitExpectedDraftVersionMismatch: 20114,
  submitExpectedEvidenceSealMismatch: 20115,
  closureExpectedSettlementVersionMismatch: 20117,
  closureExpectedPostingBatchMismatch: 20118,
  draftUpdateExpectedDraftVersionMismatch: 20119,
  draftUpdateRunStatusInvalid: 20128,
  resubmitVersionNotReturned: 20129,
  submitActivityNotEnded: 20160,
  timeSettlementInvalid: 20218,
  timeSettlementReferenceUnavailable: 20219,
  timeSettlementStale: 20220,
  timeSettlementCommandConflict: 20221,
  timeSettlementSourceNotReady: 20222,
  timeSettlementPolicyMixed: 20223,
  timeSettlementOverlap: 20224,
  timeSettlementScaleLimit: 20225,
  timeLedgerSourceInvalid: 20226,
  timeLedgerNotReady: 20228,
  timeLedgerReferenceUnavailable: 20230,
  serviceHoursExceedsSpan: 22071,
} as const;

/** §3.20 十值闭集。 */
export const SETTLEMENT_RESULT_CODES: readonly SettlementResultCode[] = [
  'present',
  'leave',
  'absent',
  'cancelled',
  'not_selected',
  'waitlist_expired',
  'review_expired',
  'invitation_expired',
  'exempt',
  'early_departure_zero',
];

/** 负责人可编辑的九个业务结论；`early_departure_zero` 是现场证据投影，不可凭空选出。 */
export const EDITABLE_RESULT_CODES: readonly SettlementResultCode[] = [
  'present',
  'leave',
  'absent',
  'cancelled',
  'not_selected',
  'waitlist_expired',
  'review_expired',
  'invitation_expired',
  'exempt',
];

/** §3.24 队员当日贡献值上限。 */
const GLOBAL_DAILY_CONTRIBUTION_CAP = 3;

/** §5.9 同步生成草稿的人口上限。 */
const DRAFT_POPULATION_LIMIT = 500;

/**
 * 演示用旧链贡献规则（后端 `ContributionRule` 表：activityTypeCode × attendanceRoleCode）。
 * 时长 ≤ threshold 取 below，> threshold 取 above；无规则记 0 分并标 blocker。
 */
const CONTRIBUTION_RULES: Record<
  string,
  Record<string, { threshold: number | null; below: number; above: number | null }>
> = {
  wutongshan_duty: {
    member: { threshold: 6, below: 1, above: 2 },
    front_command: { threshold: 6, below: 1.5, above: 3 },
    back_command: { threshold: 6, below: 1.5, above: 3 },
    info: { threshold: 6, below: 1, above: 2 },
  },
  futian_ustation: {
    member: { threshold: 6, below: 1, above: 2 },
    info: { threshold: 6, below: 1.5, above: 2.5 },
  },
  team_training: {
    member: { threshold: 4, below: 0.5, above: 1 },
    instructor: { threshold: 4, below: 1, above: 2 },
    assistant: { threshold: 4, below: 0.5, above: 1 },
    coach: { threshold: 4, below: 1, above: 2 },
  },
  event_support: {
    member: { threshold: 6, below: 1, above: 2 },
    front_command: { threshold: 6, below: 1.5, above: 3 },
    back_command: { threshold: 6, below: 1.5, above: 3 },
    info: { threshold: 6, below: 1, above: 2 },
  },
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 后端 `roundServiceHours`：两位小数、四舍五入。 */
function roundServiceHours(seconds: number): number {
  return Math.round((seconds / 3600) * 100) / 100;
}

/** 旧链贡献分：按活动类型 × 考勤角色查表；查不到记 0（后端 fail-closed 标 blocker）。 */
export function contributionPointsOf(
  activityTypeCode: string,
  roleCode: string,
  serviceHours: number,
): number {
  const rule = CONTRIBUTION_RULES[activityTypeCode]?.[roleCode];
  if (!rule) return 0;
  if (rule.threshold === null) return rule.below;
  return serviceHours <= rule.threshold ? rule.below : (rule.above ?? rule.below);
}

export function hasContributionRule(activityTypeCode: string, roleCode: string): boolean {
  return !!CONTRIBUTION_RULES[activityTypeCode]?.[roleCode];
}

// ───────────────────────── 职责判定 ─────────────────────────

/** 读面：发起人 / 负责人 / 在任协办。 */
export function assertSettlementRead(ctx: RouteContext, activity: MockActivity): void {
  const member = requireMember(ctx);
  if (!isManager(ctx.db, activity, member.id)) throw fail.forbidden();
}

/** 写面：负责人（后端 `assertOwner`）。 */
export function assertSettlementOwner(ctx: RouteContext, activity: MockActivity): void {
  const member = requireMember(ctx);
  if (!isOwner(activity, member.id)) throw fail.forbidden();
}

/**
 * 审核面（后端 RBAC 全局权限 `activity.settlement-*.record`）。
 * 演示口径：系统管理员账号，或本活动的发起人 / 负责人 / 在任协办；提交人不得自审由各命令另判。
 */
export function assertSettlementReviewer(ctx: RouteContext, activity: MockActivity): void {
  const user = requireUser(ctx);
  if (user.role !== 'USER') return;
  const member = requireMember(ctx);
  if (!isManager(ctx.db, activity, member.id)) throw fail.forbidden();
}

// ───────────────────────── 状态读取 ─────────────────────────

export function settlementOf(db: MockDb, activityId: string): MockSettlementState | undefined {
  return db.settlement[activityId];
}

export function ensureSettlement(db: MockDb, activityId: string): MockSettlementState {
  const existing = db.settlement[activityId];
  if (existing) return existing;
  const created: MockSettlementState = {
    run: {
      id: `run-${activityId}`,
      statusCode: 'not_started',
      currentDraftVersion: null,
      currentSubmittedVersion: null,
      currentPostedVersion: null,
      currentClosureRevision: null,
    },
    seals: [],
    versions: [],
    items: {},
    closure: null,
    gaps: [],
  };
  db.settlement[activityId] = created;
  return created;
}

export function activeSealOf(state: MockSettlementState | undefined): MockSeal | undefined {
  return state?.seals.find((seal) => seal.statusCode === 'current');
}

export function versionById(state: MockSettlementState, id: string): MockSettlementVersion | undefined {
  return state.versions.find((version) => version.id === id);
}

export function versionAt(
  state: MockSettlementState,
  version: number | null | undefined,
): MockSettlementVersion | undefined {
  if (version === null || version === undefined) return undefined;
  return state.versions.find((candidate) => candidate.version === version);
}

export function maxVersion(state: MockSettlementState): number {
  return state.versions.reduce((max, version) => Math.max(max, version.version), 0);
}

/**
 * 证据 / 人口 / 流程三个修订号（后端 `ActivityEvidenceState` + `Activity.workflowRevision`）。
 * 演示口径：证据修订 = 本活动现场事件条数，人口修订 = 参与身份与报名条数之和 ——
 * 任何新证据或人口变化都会让旧封场失配。
 */
export function evidenceRevisions(
  db: MockDb,
  activity: MockActivity,
): { evidenceRevision: number; populationRevision: number; workflowRevision: number } {
  return {
    evidenceRevision: db.punchEvents.filter((event) => event.activityId === activity.id).length,
    populationRevision:
      db.participations.filter((participation) => participation.activityId === activity.id).length +
      db.registrations.filter((registration) => registration.activityId === activity.id).length,
    workflowRevision: activity.workflowRevision,
  };
}

/** 应结算人口：活动下在任的参与身份。 */
export function populationOf(db: MockDb, activityId: string): MockParticipation[] {
  return db.participations.filter(
    (participation) => participation.activityId === activityId && participation.statusCode === 'active',
  );
}

export function segmentsOf(db: MockDb, activityId: string): ServiceSegment[] {
  return buildSegments(db, activityId).filter((segment) => segment.status !== 'voided');
}

function missingWalkInTimes(db: MockDb, activity: MockActivity) {
  const onsite = new Set(db.registrations
    .filter((row) => row.activityId === activity.id && row.sourceCode === 'onsite')
    .map((row) => row.id));
  const recorded = new Set(segmentsOf(db, activity.id).map((s) => s.participationIdentityId));
  const scheduled = new Set(
    db.sessions
      .filter((s) => s.activityId === activity.id && !s.deletedAt && s.statusCode === 'scheduled')
      .map((s) => s.id),
  );
  return populationOf(db, activity.id).filter(
    (p) =>
      scheduled.has(p.sessionId) &&
      (p.requiresAttendanceTimes ??
        (onsite.has(p.registrationId) && Date.parse(p.createdAt) > Date.parse(activity.endAt))) &&
      !recorded.has(p.id),
  ).length;
}

/** 人口名下当前未闭合的服务段。 */
export function openSegmentsOf(db: MockDb, activityId: string): ServiceSegment[] {
  const population = new Set(populationOf(db, activityId).map((participation) => participation.id));
  return segmentsOf(db, activityId).filter(
    (segment) => segment.checkOutAt === null && population.has(segment.participationIdentityId),
  );
}

// ───────────────────────── 草稿项投影 ─────────────────────────

/** 链自相矛盾（后端 `punch_chain_conflict`）：重复签到、被作废的签到 / 签退。 */
const CHAIN_CONFLICT_ANOMALIES = new Set(['duplicate_check_in', 'voided_check_in', 'voided_check_out']);

export interface ProjectedSettlementItem {
  item: MockSettlementItem;
  /** 未决原因（后端 `pendingReasons`）；已认定为空。 */
  pendingReasons: string[];
}

/**
 * 逐人草稿项（后端 `SettlementDraftService.buildItem` 的判定表）：
 *   链自相矛盾 / 有开放段 / 一条段都没有 ⇒ 未决（不写结果行）；
 *   有有效时长 ⇒ present；只有早退闭合 ⇒ early_departure_zero（0 时长 0 分）。
 * 迟到 / 早退标签取自服务段，PATCH 不改标签。
 */
export function projectSettlementItems(
  db: MockDb, activity: MockActivity, segments = segmentsOf(db, activity.id),
): ProjectedSettlementItem[] {
  const sessions = new Map(
    db.sessions
      .filter((session) => session.activityId === activity.id)
      .map((session) => [session.id, session]),
  );
  const members = new Map(db.members.map((member) => [member.id, member]));
  const population = [...populationOf(db, activity.id)].sort((left, right) => {
    const sessionOrder =
      (sessions.get(left.sessionId)?.sortOrder ?? 0) - (sessions.get(right.sessionId)?.sortOrder ?? 0);
    if (sessionOrder !== 0) return sessionOrder;
    const memberNo = (members.get(left.memberId)?.memberNo ?? '').localeCompare(
      members.get(right.memberId)?.memberNo ?? '',
    );
    return memberNo !== 0 ? memberNo : left.id.localeCompare(right.id);
  });

  const manual=new Set(db.punchEvents.filter(p=>p.manualAttendance).map(e=>e.id));
  return population.map((participation) => {
    const session = sessions.get(participation.sessionId);
    const mine = segments.filter((segment) => segment.participationIdentityId === participation.id);
    const lateFlag = mine.some((segment) => (session ? segmentFlags(segment, session).late : false));
    const earlyLeaveFlag = mine.some(
      (segment) =>
        segment.status === 'closed_zero' || (session ? segmentFlags(segment, session).earlyLeave : false),
    );
    const base: MockSettlementItem = {
      identityId: participation.id,
      sessionId: participation.sessionId,
      memberId: participation.memberId,
      decisionCode: 'pending',
      resultCode: null,
      recognizedServiceHours: null,
      recognizedContributionPoints: null,
      calculatedServiceHours: null,
      calculatedContributionPoints: null,
      adjustmentReason: null,
      lateFlag,
      earlyLeaveFlag,
    };

    const pendingReasons: string[] = [];
    if (mine.some((segment) => segment.anomalies.some((anomaly) => CHAIN_CONFLICT_ANOMALIES.has(anomaly)))) {
      pendingReasons.push('punch_chain_conflict');
    }
    if (mine.some((segment) => segment.checkOutAt === null)) pendingReasons.push('open_segment');
    if (mine.length === 0) pendingReasons.push('no_punch_event');
    if (mine.some(s => manual.has(s.checkInEventId) || (s.checkOutEventId && manual.has(s.checkOutEventId)))) {
      pendingReasons.push('manual_attendance');
    }
    if (pendingReasons.length > 0) return { item: base, pendingReasons };

    const valid = mine.filter((segment) => segment.status === 'closed_valid');
    const hours = round2(valid.reduce((sum, segment) => sum + roundServiceHours(segment.durationSeconds), 0));
    const resultCode: SettlementResultCode = valid.length > 0 ? 'present' : 'early_departure_zero';
    const points =
      resultCode === 'present'
        ? contributionPointsOf(activity.activityTypeCode, participation.attendanceRoleCode, hours)
        : 0;
    return {
      item: {
        ...base,
        decisionCode: 'determined',
        resultCode,
        recognizedServiceHours: hours,
        recognizedContributionPoints: points,
        calculatedServiceHours: hours,
        calculatedContributionPoints: points,
      },
      pendingReasons: [],
    };
  });
}

function itemSignature(item: MockSettlementItem): string {
  return JSON.stringify([
    item.resultCode,
    item.lateFlag,
    item.earlyLeaveFlag,
    item.recognizedServiceHours,
    item.recognizedContributionPoints,
    item.calculatedServiceHours,
    item.calculatedContributionPoints,
    item.adjustmentReason,
  ]);
}

export function settlementContentHash(
  activity: MockActivity,
  runId: string,
  seal: MockSeal,
  version: Pick<
    MockSettlementVersion,
    | 'evidenceRevision'
    | 'populationRevision'
    | 'workflowRevision'
    | 'personCount'
    | 'sessionParticipationCount'
    | 'serviceSegmentCount'
  >,
  items: readonly MockSettlementItem[],
): string {
  const rows = [...items]
    .sort((left, right) => left.identityId.localeCompare(right.identityId))
    .map((item) => `${item.identityId}:${itemSignature(item)}`)
    .join('\n');
  return hash(
    'settlement-content-v1',
    activity.id,
    runId,
    seal.id,
    seal.sealRevision,
    version.evidenceRevision,
    version.populationRevision,
    version.workflowRevision,
    version.personCount,
    version.sessionParticipationCount,
    version.serviceSegmentCount,
    rows,
  );
}

// ───────────────────────── 幂等键 ─────────────────────────

/**
 * 操作键幂等：同键同意图重放首次结果；同键换意图按该命令自己的冲突码拒绝
 * （后端每个命令一个具名冲突码，不共用 21003）。
 */
export function withCommandKey<T>(
  ctx: RouteContext,
  scope: string,
  key: unknown,
  intent: unknown,
  conflictCode: number,
  run: () => T,
): T {
  if (typeof key !== 'string' || key.length === 0) throw fail.badRequest('operationKey 必填');
  const id = `${scope}:${key}`;
  const fingerprint = JSON.stringify(intent ?? null);
  const existing = ctx.db.opKeys[id];
  if (existing) {
    if (existing.fingerprint !== fingerprint)
      throw fail.conflict('相同操作标识已用于其它内容，请更换操作标识', conflictCode);
    const stored = existing.result;
    // 重放原结果；回执里带 replayed 标记的，第二次起标成 true。
    if (typeof stored === 'object' && stored !== null && !Array.isArray(stored) && 'replayed' in stored) {
      return { ...stored, replayed: true } as T;
    }
    return stored as T;
  }
  const result = run();
  ctx.db.opKeys[id] = { fingerprint, result };
  return result;
}

function requireString(body: Record<string, unknown>, key: string, message: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.trim().length === 0) throw fail.badRequest(message);
  return value.trim();
}

function requireInteger(body: Record<string, unknown>, key: string, message: string): number {
  const value = body[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) throw fail.badRequest(message);
  return value;
}

function requireNumber(body: Record<string, unknown>, key: string, message: string): number {
  const value = body[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw fail.badRequest(message);
  return value;
}

// ───────────────────────── 投影 ─────────────────────────

function toSealSummary(seal: MockSeal) {
  return {
    id: seal.id,
    sealRevision: seal.sealRevision,
    statusCode: seal.statusCode,
    evidenceRevision: seal.evidenceRevision,
    populationRevision: seal.populationRevision,
    workflowRevision: seal.workflowRevision,
    manualReviewPendingCount: seal.manualReviewPendingCount,
  };
}

function toVersionPointer(version: MockSettlementVersion) {
  return {
    id: version.id,
    version: version.version,
    statusCode: version.statusCode,
    evidenceSealId: version.evidenceSealId,
    submittedAt: version.submittedAt,
  };
}

function toSettlementItem(db: MockDb, item: MockSettlementItem): AppSettlementItemDto {
  const session = db.sessions.find((candidate) => candidate.id === item.sessionId);
  const member = findMember(db, item.memberId);
  const determined = item.decisionCode === 'determined';
  return {
    identityId: item.identityId,
    decisionCode: item.decisionCode,
    session: { id: item.sessionId, code: session?.code ?? '', name: session?.name ?? '', startAt: session?.startAt, endAt: session?.endAt },
    member: {
      id: item.memberId,
      memberNo: member?.memberNo ?? '',
      realName: member?.realName ?? '',
      nickname: member?.nickname ?? null,
      label: member ? memberLabel(db, member) : '',
    },
    resultCode: determined ? item.resultCode : null,
    recognizedServiceHours: determined ? item.recognizedServiceHours : null,
    recognizedContributionPoints: determined ? item.recognizedContributionPoints : null,
    calculatedServiceHours: determined ? item.calculatedServiceHours : null,
    calculatedContributionPoints: determined ? item.calculatedContributionPoints : null,
    adjustmentReason: item.adjustmentReason,
    lateFlag: determined ? item.lateFlag : null,
    earlyLeaveFlag: determined ? item.earlyLeaveFlag : null,
  };
}

function pendingManualReviewCount(db: MockDb, activityId: string): number {
  return (db.onsite[activityId]?.reviewItems ?? []).filter((item) => item.statusCode === 'pending').length;
}

/** 未投影到服务段的现场事件：找不到在任参与身份的事件。 */
function unprocessedEventCount(db: MockDb, activityId: string): number {
  const active = new Set(populationOf(db, activityId).map((participation) => participation.id));
  return db.punchEvents.filter(
    (event) => event.activityId === activityId && !active.has(event.participationIdentityId),
  ).length;
}

// ───────────────────────── 工作台 ─────────────────────────

export function settlementGaps(
  db: MockDb,
  activity: MockActivity,
  state: MockSettlementState | undefined,
  now = new Date(),
): { gapCode: string; count: number }[] {
  const gaps: { gapCode: string; count: number }[] = [];
  const run = state?.run;
  const seal = activeSealOf(state);
  if (!seal && !attendanceFrozen(db, activity.id)) {
    const count = missingWalkInTimes(db, activity);
    if (count) gaps.push({ gapCode: 'onsite_times_missing', count });
  }
  if (!run) gaps.push({ gapCode: 'settlement_run_missing', count: 1 });
  if (!seal) gaps.push({ gapCode: 'evidence_seal_missing', count: 1 });
  else if (seal.manualReviewPendingCount > 0)
    gaps.push({ gapCode: 'manual_review_pending', count: seal.manualReviewPendingCount });

  const draft = state ? versionAt(state, run?.currentDraftVersion) : undefined;
  if (!draft) {
    gaps.push({ gapCode: 'draft_missing', count: 1 });
    if (!seal && !attendanceFrozen(db, activity.id) &&
        (activity.statusCode === 'terminated' || now.getTime() > Date.parse(activity.endAt))) {
      const count = openSegmentsOf(db, activity.id).length;
      if (count) gaps.push({ gapCode: 'open_segment', count });
    }
    return gaps;
  }
  const live = evidenceRevisions(db, activity);
  if (
    seal &&
    (draft.evidenceSealId !== seal.id ||
      draft.evidenceRevision !== seal.evidenceRevision ||
      draft.populationRevision !== seal.populationRevision ||
      draft.workflowRevision !== seal.workflowRevision ||
      seal.evidenceRevision !== live.evidenceRevision ||
      seal.populationRevision !== live.populationRevision ||
      seal.workflowRevision !== live.workflowRevision)
  ) {
    gaps.push({ gapCode: 'draft_version_stale', count: 1 });
  }
  const items = state?.items[draft.id] ?? [];
  const population = populationOf(db, activity.id);
  const decided = new Set(
    items.filter((item) => item.decisionCode === 'determined').map((item) => item.identityId),
  );
  const pendingResultCount = population.filter((participation) => !decided.has(participation.id)).length;
  if (pendingResultCount > 0) gaps.push({ gapCode: 'pending_result', count: pendingResultCount });
  const openSegmentCount = openSegmentsOf(db, activity.id).length;
  if (openSegmentCount > 0) gaps.push({ gapCode: 'open_segment', count: openSegmentCount });
  const missingRuleCount = items.filter(
    (item) =>
      item.decisionCode === 'determined' &&
      item.resultCode === 'present' &&
      (item.calculatedContributionPoints ?? 0) === 0 &&
      !hasContributionRule(
        activity.activityTypeCode,
        db.participations.find((participation) => participation.id === item.identityId)?.attendanceRoleCode ??
          '',
      ),
  ).length;
  if (missingRuleCount > 0) gaps.push({ gapCode: 'missing_contribution_rule', count: missingRuleCount });
  return gaps;
}

// 演示数据只汇总已有的逐人认定分；正式的政策计算由后端负责。
export function mockDraftContribution(db: MockDb, activityId: string): AppContributionProofDto | undefined {
  const selection = db.policySelections[activityId]?.contribution;
  const settlement = settlementOf(db, activityId);
  if (!selection || settlement?.run.statusCode !== 'drafting') return;
  const draft = versionAt(settlement, settlement.run.currentDraftVersion);
  if (!draft) return;
  const state = db.timeSettlement[activityId];
  const latest = state?.revisions.at(-1);
  const prepared = latest?.kindCode === 'draft' && latest.settlementVersionId === draft.id &&
    latest.contentHash === draft.contentHash && !state?.allocations.some(row => row.createdAt > latest.createdAt);
  const rows = settlement.items[draft.id] ?? [];
  const cents = rows.reduce((sum, item) => sum + Math.round((item.recognizedContributionPoints ?? 0) * 100), 0);
  return {
    regimeCode:'policy_v1',pending:!prepared,selectionHash:selection.selectionHash,sourceSetHash:null,
    revisionId:prepared ? latest.timeRevisionId : null, sourceKindCode: prepared ? 'time' : null,
    evaluationSetHash:null, recognizedPointsTotal:prepared ? (cents / 100).toFixed(2) : null,
    evaluationCount:prepared ? rows.length : null, hasMore:false, evaluations:[],
  };
}

function workbench(ctx: RouteContext, activity: MockActivity): AppSettlementWorkbenchResponseDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  const run = state?.run;
  const seal = activeSealOf(state);
  const closure = state?.closure && state.closure.statusCode === 'active' ? state.closure : undefined;
  const posted = state && run ? versionAt(state, run.currentPostedVersion) : undefined;
  const postingBatchId = run?.statusCode === 'posted' || run?.statusCode === 'closed' ? posted?.postingBatchId ?? null : null;
  const member = requireMember(ctx);
  const gaps = settlementGaps(db, activity, state, ctx.now);
  const contributionProof = mockDraftContribution(db, activity.id);
  if (contributionProof?.pending) gaps.push({gapCode:'contribution_pending',count:1});
  const prepare = !attendanceFrozen(db, activity.id) && (activity.statusCode === 'terminated' ||
    (activity.statusCode === 'published' && ctx.now.getTime() > Date.parse(activity.endAt)));
  return {
    activityId: activity.id,
    activityStatusCode: activity.statusCode,
    contributionProof,
    canUnlockAttendance: !!seal && ['published', 'terminated'].includes(activity.statusCode) &&
      isOwner(activity, member.id) && !attendanceFinal(db, activity.id),
    attendancePreparation: prepare ? {
      canReadRoster: canManageAttendance(db, activity, member.id),
      canAddOnsiteParticipation: acceptsWalkIns(db, activity, ctx.now) && canManageRegistrations(db, activity, member.id),
    } : undefined,
    canEditDraftItems: run?.statusCode === 'drafting' && !!seal && isOwner(activity, member.id) &&
      !gaps.some(gap => gap.gapCode === 'draft_version_stale' || gap.gapCode === 'draft_missing'),
    run: run
      ? {
          id: run.id,
          statusCode: run.statusCode,
          currentDraftVersion: run.currentDraftVersion,
          currentSubmittedVersion: run.currentSubmittedVersion,
          currentPostedVersion: run.currentPostedVersion,
          currentClosureRevision: run.currentClosureRevision,
        }
      : undefined,
    seal: seal ? toSealSummary(seal) : undefined,
    draft: state && run ? pointerOrUndefined(state, run.currentDraftVersion) : undefined,
    submitted: state && run ? pointerOrUndefined(state, run.currentSubmittedVersion) : undefined,
    posted: posted ? { ...toVersionPointer(posted), postingBatchId } : undefined,
    closure: closure
      ? {
          id: closure.id,
          revision: closure.revision,
          statusCode: closure.statusCode,
          settlementVersionId: closure.settlementVersionId,
          postingBatchId: closure.postingBatchId,
          closedAt: closure.closedAt,
        }
      : undefined,
    gaps,
  };
}

function pointerOrUndefined(state: MockSettlementState, version: number | null) {
  const found = versionAt(state, version);
  return found ? toVersionPointer(found) : undefined;
}

// ───────────────────────── 证据封场 ─────────────────────────

function sealEvidence(ctx: RouteContext, activity: MockActivity): AppEvidenceSealResultDto {
  const db = ctx.db;
  const state = ensureSettlement(db, activity.id);
  const now = ctx.now;

  const sessions = db.sessions.filter(
    (session) =>
      session.activityId === activity.id && !session.deletedAt && session.statusCode !== 'cancelled',
  );
  // 封场沿用证据截止规则，与打卡接口的可操作时间分别校验。
  const deadlines = sessions.map(session => {
    if (session.terminationCheckOutDeadline) return Date.parse(session.terminationCheckOutDeadline);
    const endAt = Date.parse(activity.endAt);
    return activity.statusCode === 'terminated' || session.statusCode === 'terminated'
      ? Math.max(endAt, Date.parse(session.checkOutCloseAt)) : endAt;
  });

  if (deadlines.some((deadline) => deadline >= now.getTime())) {
    throw fail.conflict(
      '尚未到封场时间。请等活动结束，提前终止的场次请等到签退截止后再试。',
      CODE.sealCheckoutWindowOpen,
    );
  }

  const openSegmentCount = openSegmentsOf(db, activity.id).length;
  if (openSegmentCount > 0) throw fail.conflict('仍有未闭合的服务段，不可封场', CODE.sealOpenSegmentExists);
  if (missingWalkInTimes(db, activity) > 0)
    throw fail.conflict('还有结束后补录的到场队员没填到离时间。请先在「考勤整理」按纸质表核实并录入。', CODE.sealManualReviewPending);

  const manualReviewPendingCount = pendingManualReviewCount(db, activity.id);
  if (manualReviewPendingCount > 0)
    throw fail.conflict('仍有待人工复核项，不可封场', CODE.sealManualReviewPending);

  if (unprocessedEventCount(db, activity.id) > 0) {
    throw fail.conflict('仍有未投影到服务段的打卡事件，不可封场', CODE.sealUnprocessedEventEffect);
  }

  const revisions = evidenceRevisions(db, activity);
  const active = activeSealOf(state);
  if (
    active &&
    active.evidenceRevision === revisions.evidenceRevision &&
    active.populationRevision === revisions.populationRevision &&
    active.workflowRevision === revisions.workflowRevision
  ) {
    throw fail.conflict('当前版本已有生效的封场凭证，无需重复封场', CODE.sealAlreadyActive);
  }

  if (activity.publishReview?.status === 'pending') {
    throw fail.conflict('仍有待处理的变更审核，不可封场', CODE.sealChangeReviewPending);
  }

  const population = populationOf(db, activity.id);
  const populationCountBySession: Record<string, number> = {};
  for (const participation of [...population].sort((left, right) =>
    left.sessionId.localeCompare(right.sessionId),
  )) {
    populationCountBySession[participation.sessionId] =
      (populationCountBySession[participation.sessionId] ?? 0) + 1;
  }
  const populationCountDistinct = new Set(population.map((participation) => participation.memberId)).size;
  const allWindowsClosedAt =
    deadlines.length === 0 ? now.toISOString() : new Date(Math.max(...deadlines)).toISOString();
  const sealRevision = state.seals.reduce((max, seal) => Math.max(max, seal.sealRevision), 0) + 1;
  const seal: MockSeal = {
    id: ctx.id('seal'),
    sealRevision,
    statusCode: 'current',
    evidenceRevision: revisions.evidenceRevision,
    populationRevision: revisions.populationRevision,
    workflowRevision: revisions.workflowRevision,
    manualReviewPendingCount,
    sealedAt: now.toISOString(),
    allWindowsClosedAt,
    openSegmentCount,
    populationCountDistinct,
    populationCountBySession,
    contentHash: hash(
      'evidence-seal-v1',
      activity.id,
      sealRevision,
      revisions.evidenceRevision,
      revisions.populationRevision,
      revisions.workflowRevision,
      allWindowsClosedAt,
      openSegmentCount,
      manualReviewPendingCount,
      populationCountDistinct,
    ),
    supersededSealCount: state.seals.filter((candidate) => candidate.statusCode === 'superseded').length,
  };
  for (const candidate of state.seals) {
    if (candidate.statusCode === 'current') {
      candidate.statusCode = 'superseded';
      seal.supersededSealCount += 1;
    }
  }
  state.seals.push(seal);
  return {
    sealId: seal.id,
    activityId: activity.id,
    sealRevision: seal.sealRevision,
    evidenceRevision: seal.evidenceRevision,
    populationRevision: seal.populationRevision,
    workflowRevision: seal.workflowRevision,
    allWindowsClosedAt: seal.allWindowsClosedAt,
    openSegmentCount: seal.openSegmentCount,
    manualReviewPendingCount: seal.manualReviewPendingCount,
    populationCountDistinct: seal.populationCountDistinct,
    populationCountBySession: seal.populationCountBySession,
    contentHash: seal.contentHash,
    sealedAt: seal.sealedAt,
    supersededSealCount: seal.supersededSealCount,
  };
}

// ───────────────────────── 草稿生成 ─────────────────────────

function requireLiveSeal(
  db: MockDb,
  activity: MockActivity,
  state: MockSettlementState,
  missingCode: number,
  supersededCode: number,
  staleCode: number,
): MockSeal {
  const seal =
    state.seals.find((candidate) => candidate.statusCode !== 'superseded') ??
    state.seals[state.seals.length - 1];
  if (!seal) throw fail.conflict('活动尚未封场，不可生成结算草稿', missingCode);
  if (seal.statusCode !== 'current')
    throw fail.conflict('封场凭证已失效，请重新封场后再生成结算草稿', supersededCode);
  const live = evidenceRevisions(db, activity);
  if (
    seal.evidenceRevision !== live.evidenceRevision ||
    seal.populationRevision !== live.populationRevision ||
    seal.workflowRevision !== live.workflowRevision
  ) {
    throw fail.conflict('封场凭证与当前证据/人口版本不一致，请重新封场', staleCode);
  }
  return seal;
}

function generateDraft(
  ctx: RouteContext,
  activity: MockActivity,
  body: Record<string, unknown>,
): AppSettlementGenerateResponseDto {
  const db = ctx.db;
  return withCommandKey(
    ctx,
    `settlement-generate:${activity.id}`,
    body.operationKey,
    { activityId: activity.id },
    CODE.draftOperationKeyConflict,
    () => {
      const state = ensureSettlement(db, activity.id);
      const seal = requireLiveSeal(
        db,
        activity,
        state,
        CODE.draftSealMissing,
        CODE.draftSealSuperseded,
        CODE.draftSealStale,
      );
      const population = populationOf(db, activity.id);
      if (population.length > DRAFT_POPULATION_LIMIT) {
        throw fail.conflict('结算人口超过同步生成上限，请改用批处理任务', CODE.draftPopulationTooLarge);
      }
      if (state.run.statusCode !== 'not_started' && state.run.statusCode !== 'drafting') {
        throw fail.conflict('当前结算状态不允许重新生成草稿', CODE.draftRunStatusInvalid);
      }

      const projected = projectSettlementItems(db, activity);
      const items = projected.map((row) => row.item);
      const personCount = new Set(population.map((participation) => participation.memberId)).size;
      const serviceSegmentCount = segmentsOf(db, activity.id).filter(
        (segment) => segment.status === 'closed_valid',
      ).length;
      const version = maxVersion(state) + 1;
      for (const candidate of state.versions) {
        if (candidate.statusCode === 'draft') candidate.statusCode = 'superseded';
      }
      const draft: MockSettlementVersion = {
        id: ctx.id('sv'),
        version,
        statusCode: 'draft',
        evidenceSealId: seal.id,
        submittedAt: null,
        contentHash: '',
        evidenceRevision: seal.evidenceRevision,
        populationRevision: seal.populationRevision,
        workflowRevision: seal.workflowRevision,
        personCount,
        sessionParticipationCount: population.length,
        serviceSegmentCount,
        resultRowCount: items.filter((item) => item.decisionCode === 'determined').length,
        priorVersionId: null,
        returnFromStage: null,
        returnReason: null,
        postingBatchId: null,
        createdAt: ctx.now.toISOString(),
        submittedByUserId: null,
        firstReviewedByUserId: null,
        finalReviewedByUserId: null,
      };
      draft.contentHash = settlementContentHash(activity, state.run.id, seal, draft, items);
      state.versions.push(draft);
      state.items[draft.id] = items;
      state.gaps = settlementGaps(db, activity, state);
      state.run.statusCode = 'drafting';
      state.run.currentDraftVersion = version;
      return {
        outcome: 'draft',
        activityId: activity.id,
        settlementRunId: state.run.id,
        settlementVersionId: draft.id,
        settlementVersion: version,
        personCount,
        sessionParticipationCount: population.length,
        jobId: null,
        statusCode: null,
        total: null,
        replayed: false,
      };
    },
  );
}

// ───────────────────────── 逐人结果 ─────────────────────────

export function timeRevisionOfVersion(
  time: MockTimeSettlementState | undefined,
  versionId: string,
): MockTimeRevision | undefined {
  return time?.revisions
    .filter((revision) => revision.kindCode === 'submitted' && revision.settlementVersionId === versionId)
    .reduce<MockTimeRevision | undefined>(
      (best, revision) => (!best || revision.revision > best.revision ? revision : best),
      undefined,
    );
}

/** 入账页用当前志愿服务秒数。保留原始结果行，供后续冲回与补记核对。 */
function postedHours(time: MockTimeSettlementState | undefined, versionId: string) {
  const hours = new Map<string, number>();
  const revision = timeRevisionOfVersion(time, versionId);
  if (!time || !revision) return hours;
  for (const entry of time.ledger[revision.timeRevisionId] ?? []) {
    if (entry.categoryCode === 'volunteer_service')
      hours.set(entry.participationIdentityId, entry.recognizedSeconds / 3600);
  }
  for (const entry of time.correctionLedgers[versionId]?.manifestEntries ?? []) {
    if (entry.categoryCode === 'volunteer_service' && entry.entryTypeCode === 'credit')
      hours.set(entry.participationIdentityId, entry.secondsDelta / 3600);
  }
  return hours;
}

function settlementItems(
  ctx: RouteContext,
  activity: MockActivity,
): { items: AppSettlementItemDto[]; total: number; page: number; pageSize: number } {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  const run = state?.run;
  const posted = !!run && ['posted', 'closed', 'correction_open'].includes(run.statusCode);
  const version = state && versionAt(state, posted ? run?.currentPostedVersion : run?.currentDraftVersion);
  if (!state || !version || version.statusCode !== (posted ? 'posted' : 'draft'))
    return pageOf<AppSettlementItemDto>([], ctx.query);
  const hours = posted ? postedHours(db.timeSettlement[activity.id], version.id) : null;
  const session = qStr(ctx.query, 'session');
  const result = qStr(ctx.query, 'result');
  const keyword = qStr(ctx.query, 'q')?.toLowerCase();
  const rows = (state.items[version.id] ?? []).filter((item) => {
    if (session && item.sessionId !== session) return false;
    if (result && item.resultCode !== result) return false;
    if (keyword) {
      const member = findMember(db, item.memberId);
      const hit =
        (member?.memberNo ?? '').toLowerCase().includes(keyword) ||
        (member?.realName ?? '').toLowerCase().includes(keyword);
      if (!hit) return false;
    }
    return true;
  });
  const page = pageOf(rows, ctx.query);
  if (hours) {
    return {
      ...page,
      items: page.items.map((item) => {
        const row = toSettlementItem(db, item);
        return row.decisionCode === 'determined'
          ? { ...row, recognizedServiceHours: hours.get(item.identityId) ?? row.recognizedServiceHours }
          : row;
      }),
    };
  }
  const limits=new Map<string,number>();
  for(const segment of segmentsOf(db,activity.id)){
    if(segment.status==='closed_valid'){
       const id=segment.participationIdentityId;
       limits.set(id,round2((limits.get(id)??0)+roundServiceHours(segment.durationSeconds)));
    }
  }
  return {
    items: page.items.map((item) => ({...toSettlementItem(db, item),evidenceHoursLimit:limits.get(item.identityId)??null})),
    total: page.total,
    page: page.page,
    pageSize: page.pageSize,
  };
}

/** 后端 `assertManualHoursWithinEvidence`：手工认定时长不得超过现场证据跨度。 */
function assertManualHoursWithinEvidence(
  evidence: ServiceSegment[],
  identityId: string,
  recognizedHours: number,
): void {
  const segments = evidence.filter(
    (segment) => segment.participationIdentityId === identityId,
  );
  const open = segments.some((segment) => segment.checkOutAt === null);
  const unresolved = segments.some((segment) =>
    segment.anomalies.some((anomaly) => CHAIN_CONFLICT_ANOMALIES.has(anomaly)),
  );
  if (open) throw fail.conflict('仍有未闭合的服务段，请先整理考勤。', CODE.submitOpenSegment);
  if (unresolved && recognizedHours === 0) {
    throw fail.conflict('仍有队员的结算结果未认定，请先逐一认定后再提交', CODE.submitPendingResult);
  }
  if (segments.length === 0) return;
  const limit = segments
    .filter((segment) => segment.status === 'closed_valid')
    .reduce((sum, segment) => sum + roundServiceHours(segment.durationSeconds), 0);
  if (recognizedHours > round2(limit))
    throw fail.badRequest('服务时长不可超过签到签退跨度', CODE.serviceHoursExceedsSpan);
}

function decisionEvidence(db: MockDb, activity: MockActivity) {
  const segments = segmentsOf(db, activity.id);
  return {
    segments,
    projected: new Map(projectSettlementItems(db, activity, segments).map(row => [row.item.identityId, row])),
    people: new Map(populationOf(db, activity.id).map(row => [row.id, row])),
  };
}

function updateDraftItem(
  ctx: RouteContext,
  activity: MockActivity,
  identityId: string,
  body: Record<string, unknown>,
  batch?: { evidence: ReturnType<typeof decisionEvidence>; first: boolean; last: boolean },
): AppSettlementUpdatedDraftItemResponseDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  if (!state || state.run.statusCode !== 'drafting') {
    throw fail.conflict('当前结算状态不允许编辑草稿', CODE.draftUpdateRunStatusInvalid);
  }
  const expectedDraftVersion = requireInteger(body, 'expectedDraftVersion', 'expectedDraftVersion 必填');
  if (state.run.currentDraftVersion !== expectedDraftVersion) {
    throw fail.conflict('结算草稿版本已变化，请刷新后重新编辑', CODE.draftUpdateExpectedDraftVersionMismatch);
  }
  const draft = state.versions.find(
    (version) => version.version === state.run.currentDraftVersion && version.statusCode === 'draft',
  );
  if (!draft) throw fail.conflict('尚无结算草稿可提交，请先生成草稿', CODE.submitDraftMissing);

  if (!batch || batch.first) {
    const seal = requireLiveSeal(db, activity, state, CODE.draftSealMissing, CODE.draftSealSuperseded, CODE.draftSealStale);
    if (draft.evidenceSealId !== seal.id || draft.evidenceRevision !== seal.evidenceRevision ||
        draft.populationRevision !== seal.populationRevision || draft.workflowRevision !== seal.workflowRevision) {
      throw fail.conflict('封场记录已更新，请重新生成结算草稿', CODE.draftSealStale);
    }
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  const resultCode = body.resultCode as SettlementResultCode;
  if (reason.length === 0 || !EDITABLE_RESULT_CODES.includes(resultCode))
    throw fail.badRequest('请求参数错误');

  const evidence = batch?.evidence ?? decisionEvidence(db, activity);
  const participation = evidence.people.get(identityId);
  if (!participation) throw fail.notFound('活动不存在', CODE.activityNotFound);

  const policy = !!db.policySelections[activity.id]?.contribution;
  const requestedHours = requireNumber(body, 'recognizedServiceHours', 'recognizedServiceHours 必填');
  const requestedPoints = policy || 'recognizedContributionPoints' in body
    ? requireNumber(body, 'recognizedContributionPoints', 'recognizedContributionPoints 必填')
    : undefined;
  if (requestedHours < 0 || requestedHours > 999.99 || requestedHours !== round2(requestedHours) ||
      (requestedPoints !== undefined && (requestedPoints < 0 || requestedPoints > 999.99 ||
        requestedPoints !== round2(requestedPoints))) ||
      (resultCode !== 'present' && (requestedHours !== 0 || (policy && requestedPoints !== 0)))) {
    throw fail.badRequest('请求参数错误');
  }
  assertManualHoursWithinEvidence(evidence.segments, identityId, requestedHours);
  const closed = evidence.segments.filter(s => s.participationIdentityId === identityId && s.status === 'closed_valid');
  const actual = round2(closed.reduce((sum, s) => sum + roundServiceHours(s.durationSeconds), 0));
  if (policy && (requestedHours > 0 || (requestedPoints ?? 0) > 0) && !closed.length) {
    throw fail.badRequest('没有可核对的到离时间，请核对原始记录');
  }
  if (!policy && ((resultCode === 'present') !== !!closed.length || requestedHours !== actual)) {
    throw fail.badRequest('请核对原始打卡记录并重新读取名单', CODE.serviceHoursExceedsSpan);
  }
  const recognizedServiceHours = policy ? requestedHours : actual;
  const score = () => {
    if (policy && requestedPoints !== undefined) return requestedPoints;
    if (resultCode !== 'present') return 0;
    const returned = versionAt(state, state.run.currentSubmittedVersion);
    if (returned?.statusCode === 'returned' && returned.firstReviewedByUserId && returned.returnFromStage === 'final') {
      const reviewed = state.items[returned.id]?.find(r => r.identityId === identityId &&
        r.memberId === participation.memberId && r.sessionId === participation.sessionId && r.resultCode === 'present');
      if (reviewed?.recognizedContributionPoints != null) return reviewed.recognizedContributionPoints;
    }
    if (!hasContributionRule(activity.activityTypeCode, participation.attendanceRoleCode)) {
      throw fail.conflict('请先补齐贡献分规则', CODE.submitMissingRule);
    }
    return contributionPointsOf(activity.activityTypeCode, participation.attendanceRoleCode, actual);
  };
  const recognizedContributionPoints = score();

  const items = state.items[draft.id] ?? [];
  const projected = evidence.projected.get(identityId);
  const existing = items.find((item) => item.identityId === identityId);
  const row: MockSettlementItem = existing
    ? {
        ...existing,
        decisionCode: 'determined',
        resultCode,
        recognizedServiceHours: round2(recognizedServiceHours),
        recognizedContributionPoints: round2(recognizedContributionPoints),
        adjustmentReason: reason,
      }
    : {
        identityId,
        sessionId: participation.sessionId,
        memberId: participation.memberId,
        decisionCode: 'determined',
        resultCode,
        recognizedServiceHours: round2(recognizedServiceHours),
        recognizedContributionPoints: round2(recognizedContributionPoints),
        // 未决项没有可持久化的机器计算值；迟到 / 早退标签取自现场服务段。
        calculatedServiceHours: 0,
        calculatedContributionPoints: 0,
        adjustmentReason: reason,
        lateFlag: projected?.item.lateFlag ?? false,
        earlyLeaveFlag: projected?.item.earlyLeaveFlag ?? false,
      };
  if (existing) items[items.indexOf(existing)] = row;
  else items.push(row);
  state.items[draft.id] = items;
  mockEdits.set(draft, (mockEdits.get(draft) ?? 0) + 1);
  if (!batch || batch.last) {
    draft.resultRowCount = items.filter((item) => item.decisionCode === 'determined').length;
    draft.contentHash = settlementContentHash(
      activity,
      state.run.id,
      state.seals.find((seal) => seal.id === draft.evidenceSealId)!,
      draft,
      items,
    );
    state.gaps = settlementGaps(db, activity, state);
  }
  return {
    settlementVersionId: draft.id,
    settlementVersion: draft.version,
    identityId,
    resultCode: row.resultCode as Exclude<SettlementResultCode, null>,
    recognizedServiceHours: row.recognizedServiceHours ?? 0,
    recognizedContributionPoints: row.recognizedContributionPoints ?? 0,
    calculatedServiceHours: row.calculatedServiceHours ?? 0,
    calculatedContributionPoints: row.calculatedContributionPoints ?? 0,
    adjustmentReason: row.adjustmentReason,
    lateFlag: row.lateFlag,
    earlyLeaveFlag: row.earlyLeaveFlag,
  };
}

// ───────────────────────── 提交 / 重提 ─────────────────────────

export interface SettlementSubmitOptions {
  operationKey: unknown;
  expectedDraftVersion: number;
  evidenceSealId: string;
  /** 分类时长送审时由时长域传入：跳过 operationKey 归属与二次确认。 */
  internal?: boolean;
}

/** 提交前四项校验（后端 `validateSettlementSubmission`，顺序照抄）。 */
function assertSubmittable(
  db: MockDb,
  activity: MockActivity,
  state: MockSettlementState,
  draft: MockSettlementVersion,
): void {
  const population = populationOf(db, activity.id);
  const items = state.items[draft.id] ?? [];
  const determined = items.filter((item) => item.decisionCode === 'determined');
  const decided = new Set(determined.map((item) => item.identityId));
  if (population.some((participation) => !decided.has(participation.id))) {
    throw fail.conflict('仍有队员的结算结果未认定，请先逐一认定后再提交', CODE.submitPendingResult);
  }
  if (determined.length !== population.length) {
    throw fail.conflict('结算项数与应结算人口不一致，请重新生成草稿', CODE.submitItemCountMismatch);
  }
  if (new Set(determined.map((item) => item.identityId)).size !== determined.length) {
    throw fail.conflict('结算项存在重复的参与身份，请重新生成草稿', CODE.submitDuplicateIdentity);
  }
  if (openSegmentsOf(db, activity.id).length > 0) {
    throw fail.conflict('仍有未闭合的服务段，请先处理签退后再提交', CODE.submitOpenSegment);
  }
  const blocked = determined.filter(
    (item) =>
      item.resultCode === 'present' &&
      (item.calculatedContributionPoints ?? 0) === 0 &&
      !hasContributionRule(
        activity.activityTypeCode,
        db.participations.find((participation) => participation.id === item.identityId)?.attendanceRoleCode ??
          '',
      ),
  );
  if (blocked.length > 0) {
    throw fail.conflict('存在缺少有效贡献规则的结算项，请先补齐规则后再提交', CODE.submitMissingRule);
  }
}

/** 把当前草稿固化为不可变版本；返回新版本。分类时长送审复用这条路径。 */
export function submitSettlementInPlace(
  ctx: RouteContext,
  activity: MockActivity,
  options: SettlementSubmitOptions,
): AppSettlementSubmitResponseDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  if (!state || state.run.statusCode !== 'drafting') {
    throw fail.conflict('当前结算状态不允许提交送审', CODE.submitRunStatusInvalid);
  }
  const seal =
    state.seals.find((candidate) => candidate.id === options.evidenceSealId) ?? activeSealOf(state);
  if (!seal || seal.statusCode !== 'current') {
    throw fail.conflict('封场凭证已失效，请重新封场后再提交', CODE.submitSealInactive);
  }
  const live = evidenceRevisions(db, activity);
  if (
    seal.evidenceRevision !== live.evidenceRevision ||
    seal.populationRevision !== live.populationRevision ||
    seal.workflowRevision !== live.workflowRevision
  ) {
    throw fail.conflict('封场凭证与当前证据/人口版本不一致，请重新封场并重新生成草稿', CODE.submitSealStale);
  }
  const draft = state.versions.find(
    (version) => version.version === state.run.currentDraftVersion && version.statusCode === 'draft',
  );
  if (!draft) throw fail.conflict('尚无结算草稿可提交，请先生成草稿', CODE.submitDraftMissing);
  if (draft.version !== options.expectedDraftVersion) {
    throw fail.conflict('结算草稿版本已变化，请刷新后重新确认提交', CODE.submitExpectedDraftVersionMismatch);
  }
  if (seal.id !== options.evidenceSealId) {
    throw fail.conflict(
      '结算草稿引用的封场凭证已变化，请刷新后重新确认提交',
      CODE.submitExpectedEvidenceSealMismatch,
    );
  }
  if (Date.parse(activity.endAt) > ctx.now.getTime()) {
    throw fail.conflict('活动尚未结束，只允许整理结算草稿，不能提交', CODE.submitActivityNotEnded);
  }
  assertSubmittable(db, activity, state, draft);

  const items = (state.items[draft.id] ?? []).map((item) => ({ ...item }));
  const prior = [...state.versions]
    .filter(
      (version) =>
        version.statusCode === 'submitted' ||
        version.statusCode === 'returned' ||
        version.statusCode === 'posted',
    )
    .sort((left, right) => right.version - left.version)[0];
  const version = maxVersion(state) + 1;
  const submitted: MockSettlementVersion = {
    ...draft,
    id: ctx.id('sv'),
    version,
    statusCode: 'submitted',
    submittedAt: ctx.now.toISOString(),
    priorVersionId: prior?.id ?? null,
    returnFromStage: null,
    returnReason: null,
    postingBatchId: null,
    createdAt: ctx.now.toISOString(),
    submittedByUserId: ctx.user?.id ?? null,
    firstReviewedByUserId: null,
    finalReviewedByUserId: null,
    resultRowCount: items.length,
  };
  submitted.contentHash = settlementContentHash(activity, state.run.id, seal, submitted, items);
  state.versions.push(submitted);
  state.items[submitted.id] = items;
  state.run.statusCode = 'pending_first_review';
  state.run.currentSubmittedVersion = version;
  state.gaps = settlementGaps(db, activity, state);
  return {
    activityId: activity.id,
    settlementRunId: state.run.id,
    settlementVersionId: submitted.id,
    settlementVersion: version,
    priorVersionId: submitted.priorVersionId,
    draftVersionId: draft.id,
    evidenceSealId: seal.id,
    evidenceRevision: submitted.evidenceRevision,
    populationRevision: submitted.populationRevision,
    workflowRevision: submitted.workflowRevision,
    sealRevision: seal.sealRevision,
    personCount: submitted.personCount,
    sessionParticipationCount: submitted.sessionParticipationCount,
    serviceSegmentCount: submitted.serviceSegmentCount,
    resultRowCount: submitted.resultRowCount,
    contentHash: submitted.contentHash,
    replayed: false,
  };
}

// 仅演示层使用。即使改回原值，旧确认也失效。正式摘要始终由服务端给出。
const mockEdits = new WeakMap<MockSettlementVersion, number>();

function mockPaper(ctx: RouteContext, activity: MockActivity) {
  const state = settlementOf(ctx.db, activity.id);
  if (!state || state.run.statusCode !== 'drafting' || ctx.db.policySelections[activity.id]?.contribution) return;
  const draft = versionAt(state, state.run.currentDraftVersion);
  const prior = versionAt(state, state.run.currentSubmittedVersion);
  if (!draft || draft.statusCode !== 'draft' ||
    (state.run.currentSubmittedVersion != null && prior?.statusCode !== 'returned')) return;
  const items = (state.items[draft.id] ?? []).map(row => toSettlementItem(ctx.db, row));
  if (!items.length || items.length !== draft.sessionParticipationCount ||
      items.some(row => row.decisionCode !== 'determined')) return;
  const returnedVersionId = prior?.id ?? null;
  const returnReason = prior?.returnReason ?? null;
  return {
    hash: hash(activity.id, draft.id, draft.contentHash, mockEdits.get(draft) ?? 0,
      returnedVersionId, returnReason, JSON.stringify(items)),
    items, returnedVersionId, returnReason,
  };
}

function checkMockPaper(ctx: RouteContext, activity: MockActivity, body: Record<string, unknown>, prior: string | null) {
  if (body.expectedDraftHash === undefined) return;
  const paper = mockPaper(ctx, activity);
  if (paper && paper.returnedVersionId !== prior)
    throw fail.conflict('退回记录已变化', prior ? CODE.resubmitVersionNotReturned : CODE.submitRunStatusInvalid);
  if (!paper || paper.hash !== body.expectedDraftHash)
    throw fail.conflict('草稿已变化，请重新核对', CODE.submitExpectedDraftVersionMismatch);
}

function submitSettlement(
  ctx: RouteContext,
  activity: MockActivity,
  body: Record<string, unknown>,
): AppSettlementSubmitResponseDto {
  assertSettlementOwner(ctx, activity);
  if (body.confirmation !== true) throw fail.badRequest('请先确认此操作');
  const expectedDraftVersion = requireInteger(body, 'expectedDraftVersion', 'expectedDraftVersion 必填');
  const evidenceSealId = requireString(body, 'evidenceSealId', 'evidenceSealId 必填');
  return withCommandKey(
    ctx,
    `settlement-submit:${activity.id}`,
    body.operationKey,
    { activityId: activity.id, expectedDraftVersion, evidenceSealId, expectedDraftHash: body.expectedDraftHash },
    CODE.submitOperationKeyConflict,
    () => {
      checkMockPaper(ctx, activity, body, null);
      return submitSettlementInPlace(ctx, activity, {
        operationKey: body.operationKey,
        expectedDraftVersion,
        evidenceSealId,
      });
    },
  );
}

function resubmitSettlement(
  ctx: RouteContext,
  activity: MockActivity,
  versionId: string,
  body: Record<string, unknown>,
): AppSettlementSubmitResponseDto {
  assertSettlementOwner(ctx, activity);
  if (body.confirmation !== true) throw fail.badRequest('请先确认此操作');
  const state = settlementOf(ctx.db, activity.id);
  const returned = state ? versionById(state, versionId) : undefined;
  if (!returned) throw fail.notFound('活动不存在', CODE.activityNotFound);
  if (returned.statusCode !== 'returned') {
    throw fail.conflict('该结算版本尚未退回，不可重新提交', CODE.resubmitVersionNotReturned);
  }
  const expectedDraftVersion = requireInteger(body, 'expectedDraftVersion', 'expectedDraftVersion 必填');
  const evidenceSealId = requireString(body, 'evidenceSealId', 'evidenceSealId 必填');
  return withCommandKey(
    ctx,
    `settlement-submit:${activity.id}`,
    body.operationKey,
    { activityId: activity.id, versionId, expectedDraftVersion, evidenceSealId, expectedDraftHash: body.expectedDraftHash },
    CODE.submitOperationKeyConflict,
    () => {
      checkMockPaper(ctx, activity, body, versionId);
      return submitSettlementInPlace(ctx, activity, {
        operationKey: body.operationKey,
        expectedDraftVersion,
        evidenceSealId,
      });
    },
  );
}

// ───────────────────────── 版本详情 ─────────────────────────

function versionDetail(
  ctx: RouteContext,
  activity: MockActivity,
  versionId: string,
): AppSettlementVersionDetailResponseDto {
  const db = ctx.db;
  const state = settlementOf(db, activity.id);
  const version = state ? versionById(state, versionId) : undefined;
  if (!state || !version) throw fail.notFound('活动不存在', CODE.activityNotFound);
  const items = state.items[version.id] ?? [];
  const priorItems = version.priorVersionId ? (state.items[version.priorVersionId] ?? []) : [];
  const priorById = new Map(priorItems.map((item) => [item.identityId, item]));
  const currentById = new Map(items.map((item) => [item.identityId, item]));
  let addedItemCount = 0;
  let removedItemCount = 0;
  let changedItemCount = 0;
  for (const [identityId, item] of currentById) {
    const before = priorById.get(identityId);
    if (!before) addedItemCount += 1;
    else if (itemSignature(before) !== itemSignature(item)) changedItemCount += 1;
  }
  for (const identityId of priorById.keys()) if (!currentById.has(identityId)) removedItemCount += 1;

  const sealRevisions: AppSettlementSealRevisionDto[] = [...state.seals]
    .sort((left, right) => left.sealRevision - right.sealRevision)
    .map((seal) => ({
      id: seal.id,
      sealRevision: seal.sealRevision,
      statusCode: seal.statusCode,
      evidenceRevision: seal.evidenceRevision,
      populationRevision: seal.populationRevision,
      workflowRevision: seal.workflowRevision,
      manualReviewPendingCount: seal.manualReviewPendingCount,
      sealedAt: seal.sealedAt,
    }));

  return {
    version: {
      id: version.id,
      version: version.version,
      statusCode: version.statusCode,
      evidenceSealId: version.evidenceSealId,
      submittedAt: version.submittedAt,
      contentHash: version.contentHash,
      evidenceRevision: version.evidenceRevision,
      populationRevision: version.populationRevision,
      workflowRevision: version.workflowRevision,
      personCount: version.personCount,
      sessionParticipationCount: version.sessionParticipationCount,
      serviceSegmentCount: version.serviceSegmentCount,
      priorVersionId: version.priorVersionId,
      returnFromStage: version.returnFromStage,
      returnReason: version.returnReason,
    },
    diff: { priorVersionId: version.priorVersionId, addedItemCount, removedItemCount, changedItemCount },
    sealRevisions,
  };
}

// ───────────────────────── 关账 ─────────────────────────

const CLOSURE_GAP_ORDER = [
  {
    gapCode: 'execution_not_ended',
    bizCode: CODE.closureExecutionNotEnded,
    message: '活动尚未自然结束或正式提前终止，不可关账',
  },
  {
    gapCode: 'evidence_not_sealed',
    bizCode: CODE.closureEvidenceNotSealed,
    message: '当前证据版本尚未封场或封场凭证已失配，不可关账',
  },
  {
    gapCode: 'pending_work_exists',
    bizCode: CODE.closurePendingWorkExists,
    message: '仍有待处理的变更、更正、人工复核、开放服务段或未完成批量任务',
  },
  {
    gapCode: 'participation_unresolved',
    bizCode: CODE.closureParticipationUnresolved,
    message: '仍有报名、邀请或参与身份未形成终态，或与应结算人口不一致',
  },
  {
    gapCode: 'settlement_incomplete',
    bizCode: CODE.closureSettlementIncomplete,
    message: '当前结算版本未终审生效或未覆盖全部应结算人口',
  },
  {
    gapCode: 'result_inconsistent',
    bizCode: CODE.closureResultInconsistent,
    message: '存在服务段缺失、零时长结果金额不为零或标签不一致的人员结果',
  },
  {
    gapCode: 'ledger_incomplete',
    bizCode: CODE.closureLedgerIncomplete,
    message: '正式账本尚未全部生效，或存在日上限、重复入账、时间重叠、名额对账异常',
  },
  {
    gapCode: 'closure_already_active',
    bizCode: CODE.closureAlreadyActive,
    message: '该活动已有生效的关闭版本，请先完成更正流程再重新关账',
  },
] as const;

type ClosureGapCode = (typeof CLOSURE_GAP_ORDER)[number]['gapCode'];

function closureDetails(
  db: MockDb,
  activity: MockActivity,
  state: MockSettlementState | undefined,
  now: Date,
): Record<ClosureGapCode, Record<string, number>> {
  const run = state?.run;
  const population = populationOf(db, activity.id);
  const populationIds = new Set(population.map((participation) => participation.id));
  const registrations = db.registrations.filter(
    (registration) => registration.activityId === activity.id && !registration.deletedAt,
  );
  const segments = segmentsOf(db, activity.id);
  const seal = activeSealOf(state);
  const live = evidenceRevisions(db, activity);
  const postedVersion =
    state && run && (run.statusCode === 'posted' || run.statusCode === 'closed')
      ? versionAt(state, run.currentPostedVersion)
      : undefined;
  const postedItems = postedVersion ? (state?.items[postedVersion.id] ?? []) : [];
  const determined = postedItems.filter((item) => item.decisionCode === 'determined');

  // ① 执行态
  const notEnded = Date.parse(activity.endAt) > now.getTime() && activity.statusCode !== 'terminated' ? 1 : 0;
  const cancelled = activity.statusCode === 'cancelled' ? 1 : 0;

  // ② 封场
  const missingActiveSeal = seal ? 0 : 1;
  const staleSeal =
    seal &&
    (seal.evidenceRevision !== live.evidenceRevision ||
      seal.populationRevision !== live.populationRevision ||
      seal.workflowRevision !== live.workflowRevision)
      ? 1
      : 0;

  // ③ 待办
  const pendingChangeReview = activity.publishReview?.status === 'pending' ? 1 : 0;
  const pendingCorrection = db.timeCorrections.filter(
    (request) =>
      request.activityId === activity.id &&
      ['pending', 'returned', 'approved', 'applying'].includes(request.statusCode),
  ).length;
  const manualReviewPending = pendingManualReviewCount(db, activity.id);
  const openSegment = segments.filter(
    (segment) => segment.checkOutAt === null && populationIds.has(segment.participationIdentityId),
  ).length;
  const unfinishedJob = db.batchJobs.filter(
    (job) =>
      job.activityId === activity.id && job.statusCode !== 'succeeded' && job.statusCode !== 'cancelled',
  ).length;

  // ④ 报名 / 邀请 / 身份
  const nonTerminalRegistration = registrations.filter(
    (registration) => registration.statusCode === 'pending' || registration.statusCode === 'waitlisted',
  ).length;
  const pendingInvitation = db.invitations.filter(
    (invitation) => invitation.activityId === activity.id && invitation.status === 'pending',
  ).length;
  const participatingRegistrations = registrations.filter(
    (registration) => registration.statusCode === 'pass',
  );
  const participatingRegistrationWithoutIdentity = participatingRegistrations.filter(
    (registration) =>
      !db.participations.some(
        (participation) =>
          participation.registrationId === registration.id && participation.statusCode === 'active',
      ),
  ).length;
  const activeIdentities = db.participations.filter(
    (participation) => participation.activityId === activity.id && participation.statusCode === 'active',
  );

  // ⑤ 结算覆盖
  const decided = new Set(determined.map((item) => item.identityId));
  const populationWithoutResult = population.filter((participation) => !decided.has(participation.id)).length;
  const resultOutOfPopulation = determined.filter((item) => !populationIds.has(item.identityId)).length;

  // ⑥ 结果一致性
  const validSegments = new Set(
    segments
      .filter((segment) => segment.status === 'closed_valid' && segment.checkOutAt !== null)
      .map((segment) => segment.participationIdentityId),
  );
  const presentWithoutSegment = determined.filter(
    (item) => item.resultCode === 'present' && !validSegments.has(item.identityId),
  ).length;
  const zeroResultWithNonZeroTotals = determined.filter(
    (item) =>
      item.resultCode !== 'present' &&
      ((item.recognizedServiceHours ?? 0) !== 0 || (item.recognizedContributionPoints ?? 0) !== 0),
  ).length;
  const flagsOf = (identityId: string) => {
    const mine = segments.filter(
      (segment) => segment.participationIdentityId === identityId && segment.status !== 'voided',
    );
    const session = (sessionId: string) => db.sessions.find((candidate) => candidate.id === sessionId);
    return {
      late: mine.some((segment) => {
        const found = session(segment.sessionId);
        return found ? segmentFlags(segment, found).late : false;
      }),
      earlyLeave: mine.some((segment) => {
        if (segment.status === 'closed_zero') return true;
        const found = session(segment.sessionId);
        return found ? segmentFlags(segment, found).earlyLeave : false;
      }),
    };
  };
  const flagMismatch = determined.filter((item) => {
    const flags = flagsOf(item.identityId);
    return item.lateFlag !== flags.late || item.earlyLeaveFlag !== flags.earlyLeave;
  }).length;
  const earlyDepartureFlagMissing = determined.filter(
    (item) => item.resultCode === 'early_departure_zero' && !item.earlyLeaveFlag,
  ).length;

  // ⑦ 账本
  rebuildLedger(db);
  const committedBatchMissing = postedVersion?.postingBatchId ? 0 : 1;
  const entries = db.ledger.filter((entry) => entry.activityId === activity.id);
  const entryKeys = new Set(
    entries.map((entry) => `${entry.participationIdentityId}:${entry.entryTypeCode}`),
  );
  const resultWithoutLedgerEntry = determined.filter((item) => {
    const hours = item.recognizedServiceHours ?? 0;
    const points = item.recognizedContributionPoints ?? 0;
    if (hours === 0 && points === 0) return false;
    if (hours !== 0 && !entryKeys.has(`${item.identityId}:service_credit`)) return true;
    if (points !== 0 && !entryKeys.has(`${item.identityId}:contribution_credit`)) return true;
    return false;
  }).length;
  const dayTotals = new Map<string, number>();
  for (const entry of entries) {
    const key = `${entry.memberId}:${entry.ledgerDate}`;
    dayTotals.set(key, (dayTotals.get(key) ?? 0) + entry.creditedPointsDelta);
  }
  const dayCapExceeded = [...dayTotals.values()].filter(
    (total) => total > GLOBAL_DAILY_CONTRIBUTION_CAP,
  ).length;
  const duplicatePosting = 0;
  const overlappingSegment = (() => {
    let count = 0;
    const closed = segments.filter((segment) => segment.checkOutAt !== null && segment.status !== 'voided');
    const byIdentity = new Map<string, ServiceSegment[]>();
    for (const segment of closed) {
      const rows = byIdentity.get(segment.participationIdentityId) ?? [];
      rows.push(segment);
      byIdentity.set(segment.participationIdentityId, rows);
    }
    for (const rows of byIdentity.values()) {
      for (let index = 0; index < rows.length; index += 1) {
        for (let next = index + 1; next < rows.length; next += 1) {
          const left = rows[index]!;
          const right = rows[next]!;
          if (
            Date.parse(left.checkInAt) < Date.parse(right.checkOutAt!) &&
            Date.parse(right.checkInAt) < Date.parse(left.checkOutAt!)
          )
            count += 1;
        }
      }
    }
    return count;
  })();
  const capacityReconciliationMismatch = db.sessions
    .filter(
      (session) => session.activityId === activity.id && !session.deletedAt && session.capacity !== null,
    )
    .filter(
      (session) =>
        activeIdentities.filter((participation) => participation.sessionId === session.id).length >
        (session.capacity ?? 0),
    ).length;

  // ⑧ 已有生效 closure
  const activeClosure = state?.closure && state.closure.statusCode === 'active' ? 1 : 0;

  return {
    execution_not_ended: { notEnded, cancelled },
    evidence_not_sealed: { missingActiveSeal, staleSeal },
    pending_work_exists: {
      pendingChangeReview,
      pendingCorrection,
      manualReviewPending,
      openSegment,
      unfinishedJob,
    },
    participation_unresolved: {
      nonTerminalRegistration,
      pendingInvitation,
      unresolvedIdentity: 0,
      populationIdentityNotParticipating: population.filter(
        (participation) => participation.statusCode !== 'active',
      ).length,
      participatingIdentityOutOfPopulation: activeIdentities.filter(
        (participation) => !populationIds.has(participation.id),
      ).length,
      participatingRegistrationWithoutIdentity,
    },
    settlement_incomplete: {
      runNotPosted: run && (run.statusCode === 'posted' || run.statusCode === 'closed') ? 0 : 1,
      postedVersionMissing: postedVersion ? 0 : 1,
      populationWithoutResult,
      resultOutOfPopulation,
      uncommittedResult: 0,
    },
    result_inconsistent: {
      presentWithoutSegment,
      zeroResultWithNonZeroTotals,
      flagMismatch,
      earlyDepartureFlagMissing,
    },
    ledger_incomplete: {
      committedBatchMissing,
      entriesInUncommittedBatch: 0,
      resultWithoutLedgerEntry,
      dayCapExceeded,
      duplicatePosting,
      overlappingSegment,
      capacityReconciliationMismatch,
    },
    closure_already_active: { activeClosure },
  };
}

function closeSettlement(
  ctx: RouteContext,
  activity: MockActivity,
  body: Record<string, unknown>,
): AppSettlementCloseResponseDto {
  assertSettlementOwner(ctx, activity);
  const db = ctx.db;
  const expectedSettlementVersionId = requireString(
    body,
    'expectedSettlementVersionId',
    'expectedSettlementVersionId 必填',
  );
  const expectedPostingBatchId = requireString(body, 'expectedPostingBatchId', 'expectedPostingBatchId 必填');
  return withCommandKey(
    ctx,
    `settlement-close:${activity.id}`,
    body.operationKey,
    { activityId: activity.id, expectedSettlementVersionId, expectedPostingBatchId },
    CODE.closureOperationKeyConflict,
    () => {
      const state = settlementOf(db, activity.id);
      const run = state?.run;
      const postedVersion =
        state && run && (run.statusCode === 'posted' || run.statusCode === 'closed')
          ? versionAt(state, run.currentPostedVersion)
          : undefined;
      if (postedVersion?.id !== expectedSettlementVersionId) {
        throw fail.conflict(
          '待关账的结算版本已变化，请刷新后重新确认关账',
          CODE.closureExpectedSettlementVersionMismatch,
        );
      }
      if (postedVersion.postingBatchId !== expectedPostingBatchId) {
        throw fail.conflict(
          '待关账的账本批次已变化，请刷新后重新确认关账',
          CODE.closureExpectedPostingBatchMismatch,
        );
      }

      const details = closureDetails(db, activity, state, ctx.now);
      const checks: AppSettlementCloseCheckDto[] = CLOSURE_GAP_ORDER.map((entry) => {
        const count = Object.values(details[entry.gapCode]).reduce((sum, value) => sum + value, 0);
        return { gapCode: entry.gapCode, bizCode: entry.bizCode, passed: count === 0, count };
      });
      const gaps: AppSettlementCloseGapDto[] = CLOSURE_GAP_ORDER.flatMap((entry, index) => {
        const check = checks[index]!;
        return check.passed
          ? []
          : [{ gapCode: entry.gapCode, bizCode: entry.bizCode, message: entry.message, count: check.count }];
      });
      if (gaps.length > 0) {
        return {
          outcome: 'blocked',
          activityId: activity.id,
          settlementRunId: null,
          closureRevisionId: null,
          revision: null,
          settlementVersionId: null,
          postingBatchId: null,
          closedAt: null,
          archiveWaitingUntil: null,
          checks,
          gaps,
          replayed: null,
        };
      }

      const revision = (state?.closure?.revision ?? 0) + 1;
      const closedAt = ctx.now.toISOString();
      const archiveWaitingUntil = new Date(
        ctx.now.getTime() + activity.archiveWaitingDays * 24 * 3600_000,
      ).toISOString();
      const closure = {
        id: ctx.id('closure'),
        revision,
        statusCode: 'active',
        settlementVersionId: postedVersion.id,
        postingBatchId: postedVersion.postingBatchId ?? '',
        closedAt,
        archiveWaitingUntil,
      };
      state!.closure = closure;
      state!.run.statusCode = 'closed';
      state!.run.currentClosureRevision = revision;
      activity.closureStatus = 'closed';
      activity.nextAction = null;
      return {
        outcome: 'closed',
        activityId: activity.id,
        settlementRunId: state!.run.id,
        closureRevisionId: closure.id,
        revision,
        settlementVersionId: closure.settlementVersionId,
        postingBatchId: closure.postingBatchId,
        closedAt,
        archiveWaitingUntil,
        checks,
        gaps: [],
        replayed: false,
      };
    },
  );
}

// ───────────────────────── 审核面（后端 admin 端点） ─────────────────────────

/**
 * 入账时发布该版本的时长根清单：分类账本分录 = 绑定该版本的 submitted 时长修订里
 * 每人每场保留四类分录，包括零秒，供更正时逐条核对（分录 id 跨修订稳定）。
 * 更正不改写根分录，差额记在更正账本里；更正链上的修订已在准备时复制好根分录，这里只补批次号。
 */
export function publishTimeLedger(db: MockDb, activity: MockActivity, version: MockSettlementVersion): void {
  const time = db.timeSettlement[activity.id];
  if (!time) return;
  const revision = timeRevisionOfVersion(time, version.id);
  if (!revision) return;
  revision.postingBatchId = version.postingBatchId;
  revision.manifestId = revision.manifestId ?? `tlm-${revision.timeRevisionId}`;
  if (!time.ledger[revision.timeRevisionId]) {
    time.ledger[revision.timeRevisionId] = (time.buckets[revision.timeRevisionId] ?? []).map((bucket) => ({
      id: `tle-${activity.id}-${bucket.participationIdentityId}-${bucket.categoryCode}`,
      bucketId: bucket.bucketId,
      participationIdentityId: bucket.participationIdentityId,
      categoryCode: bucket.categoryCode,
      recognizedSeconds: bucket.recognizedSeconds,
    }));
  }
}

type ReviewStage = 'first' | 'final';

interface ReviewCommand {
  operationKey: string;
  evidenceSealId: string;
  evidenceRevision: number;
  populationRevision: number;
  workflowRevision: number;
  contentHash: string;
  note: string | null;
}

function readReviewCommand(body: Record<string, unknown>): ReviewCommand {
  return {
    operationKey: requireString(body, 'operationKey', 'operationKey 必填'),
    evidenceSealId: requireString(body, 'evidenceSealId', 'evidenceSealId 必填'),
    evidenceRevision: requireInteger(body, 'evidenceRevision', 'evidenceRevision 必填'),
    populationRevision: requireInteger(body, 'populationRevision', 'populationRevision 必填'),
    workflowRevision: requireInteger(body, 'workflowRevision', 'workflowRevision 必填'),
    contentHash: requireString(body, 'contentHash', 'contentHash 必填'),
    note: typeof body.note === 'string' && body.note.trim().length > 0 ? body.note.trim() : null,
  };
}

function findVersionOwner(
  db: MockDb,
  versionId: string,
): { activity: MockActivity; state: MockSettlementState; version: MockSettlementVersion } | undefined {
  for (const activity of db.activities) {
    const state = db.settlement[activity.id];
    const version = state ? versionById(state, versionId) : undefined;
    if (state && version) return { activity, state, version };
  }
  return undefined;
}

/** 一审 / 终审：三方分离 + 四项比对 + 状态推进（后端 `SettlementReviewService`）。 */
function reviewSettlement(
  ctx: RouteContext,
  versionId: string,
  stage: ReviewStage,
  action: 'approve' | 'return',
): unknown {
  const db = ctx.db;
  const found = findVersionOwner(db, versionId);
  if (!found) throw fail.notFound('资源不存在');
  const { activity, state, version } = found;
  assertSettlementReviewer(ctx, activity);
  const command = readReviewCommand(ctx.body);
  const actorId = ctx.user?.id ?? '';

  return withCommandKey(
    ctx,
    `settlement-review:${versionId}:${stage}:${action}`,
    command.operationKey,
    { versionId, stage, action, ...command },
    CODE.reviewOperationKeyConflict,
    () => {
      const requiredRunStatus = stage === 'first' ? 'pending_first_review' : 'pending_final_review';
      if (state.run.statusCode !== requiredRunStatus) {
        throw fail.conflict('当前结算状态不允许执行该审核动作', CODE.reviewRunStatusInvalid);
      }
      if (version.statusCode !== 'submitted') {
        throw fail.conflict('该结算版本当前状态不可审核', CODE.reviewVersionStatusInvalid);
      }
      if (version.submittedByUserId === actorId) {
        throw fail.conflict(
          stage === 'first' ? '不可一审自己提交的结算版本' : '不可终审自己提交的结算版本',
          stage === 'first' ? CODE.selfFirstReviewForbidden : CODE.selfFinalReviewForbidden,
        );
      }
      if (stage === 'final' && version.firstReviewedByUserId === actorId) {
        throw fail.conflict('一审人不可再对同一结算版本终审', CODE.sameReviewerForbidden);
      }
      const seal = state.seals.find((candidate) => candidate.id === version.evidenceSealId);
      if (!seal || seal.id !== command.evidenceSealId) {
        throw fail.conflict('封场凭证已变化，该结算版本不可审核，请重新封场并重新提交', CODE.reviewSealStale);
      }
      if (
        version.evidenceRevision !== command.evidenceRevision ||
        version.populationRevision !== command.populationRevision
      ) {
        throw fail.conflict(
          '证据或人口版本已变化，该结算版本不可审核，请重新生成草稿并提交',
          CODE.reviewEvidenceRevisionChanged,
        );
      }
      if (version.workflowRevision !== command.workflowRevision) {
        throw fail.conflict(
          '活动流程版本已变化，该结算版本不可审核，请重新生成草稿并提交',
          CODE.reviewWorkflowRevisionChanged,
        );
      }
      if (version.contentHash !== command.contentHash) {
        throw fail.conflict(
          '审核内容摘要与该结算版本不一致，请刷新后重新审核',
          CODE.reviewContentHashChanged,
        );
      }
      if (action === 'return' && !command.note) {
        throw fail.conflict('退回结算版本必须填写退回原因', CODE.reviewReturnReasonRequired);
      }

      const actedAt = ctx.now.toISOString();
      if (action === 'return') {
        if (stage === 'final' && version.postingBatchId) {
          throw fail.conflict(
            '账本发布批次已生效，不可再退回，请改走更正流程',
            CODE.reviewBatchAlreadyCommitted,
          );
        }
        version.statusCode = 'returned';
        version.returnFromStage = stage;
        version.returnReason = command.note;
        state.run.statusCode = 'drafting';
        return {
          settlementVersionId: version.id,
          stageCode: stage,
          actionCode: action,
          statusCode: version.statusCode,
          runStatusCode: state.run.statusCode,
          actedAt,
          replayed: false,
        };
      }

      if (stage === 'first') {
        version.firstReviewedByUserId = actorId;
        state.run.statusCode = 'pending_final_review';
        return {
          settlementVersionId: version.id,
          stageCode: stage,
          actionCode: action,
          statusCode: version.statusCode,
          runStatusCode: state.run.statusCode,
          actedAt,
          replayed: false,
        };
      }

      // 终审通过：准备并生效账本批次（演示里同步完成准备与生效），版本入账。
      version.finalReviewedByUserId = actorId;
      version.statusCode = 'posted';
      version.postingBatchId = ctx.id('pb');
      state.run.statusCode = 'posted';
      state.run.currentPostedVersion = version.version;
      publishTimeLedger(db, activity, version);
      rebuildLedger(db);
      return {
        settlementVersionId: version.id,
        stageCode: stage,
        actionCode: action,
        statusCode: version.statusCode,
        runStatusCode: state.run.statusCode,
        postingBatchId: version.postingBatchId,
        actedAt,
        replayed: false,
      };
    },
  );
}

function postingBatch(ctx: RouteContext, versionId: string): unknown {
  const found = findVersionOwner(ctx.db, versionId);
  if (!found) throw fail.notFound('资源不存在');
  assertSettlementReviewer(ctx, found.activity);
  const { version, state } = found;
  const committed = version.statusCode === 'posted' && !!version.postingBatchId;
  return {
    id: version.postingBatchId ?? `pb-${version.id}`,
    settlementVersionId: version.id,
    statusCode: committed ? 'committed' : version.statusCode === 'returned' ? 'voided' : 'preparing',
    preparedCount: committed ? version.personCount : 0,
    totalCount: version.personCount,
    failureCount: 0,
    effective: committed,
    effectiveLabel: committed ? '已生效' : '未生效',
    postedAt: committed
      ? (state.versions.find((candidate) => candidate.id === version.id)?.submittedAt ?? null)
      : null,
  };
}

// ───────────────────────── 路由 ─────────────────────────

const base = '/api/app/v1/my/managed-activities/:activityId';

function withActivity(handler: (ctx: RouteContext, activity: MockActivity) => unknown) {
  return (ctx: RouteContext) => handler(ctx, findActivity(ctx.db, ctx.params.activityId));
}

export const settlementRoutes: RouteDef[] = [
  route(
    'GET',
    `${base}/settlement`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return workbench(ctx, activity);
    }),
  ),
  route(
    'POST',
    `${base}/evidence-seals`,
    withActivity((ctx, activity) => {
      assertSettlementOwner(ctx, activity);
      return sealEvidence(ctx, activity);
    }),
  ),
  route(
    'POST',
    `${base}/evidence-seals/unlock`,
    withActivity((ctx, activity) => {
      assertSettlementOwner(ctx, activity);
      const seal = activeSealOf(settlementOf(ctx.db, activity.id));
      if (!seal || seal.id !== ctx.body.expectedSealId || !['published', 'terminated'].includes(activity.statusCode) ||
          attendanceFinal(ctx.db, activity.id)) throw fail.conflict('考勤状态有变化，请刷新后核对', CODE.sealRevisionChanged);
      seal.statusCode = 'superseded';
      return { activityId: activity.id, supersededSealId: seal.id };
    }),
  ),
  route(
    'POST',
    `${base}/settlement/generate`,
    withActivity((ctx, activity) => {
      assertSettlementOwner(ctx, activity);
      return generateDraft(ctx, activity, ctx.body);
    }),
  ),
  route(
    'GET',
    `${base}/settlement/items`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      return settlementItems(ctx, activity);
    }),
  ),
  route(
    'PATCH',
    `${base}/settlement/items`,
    withActivity((ctx, activity) => {
      assertSettlementOwner(ctx, activity);
      const { items, reason, expectedDraftVersion } = ctx.body;
      if (!Array.isArray(items) || !items.length || items.length > 200 || typeof reason !== 'string' || reason.length > 500) {
        throw fail.badRequest('请选择 1 到 200 人次并填写认定依据');
      }
      const ids = new Set<string>();
      const staged = { ...ctx, db: { ...ctx.db, settlement: structuredClone(ctx.db.settlement) } };
      const evidence = decisionEvidence(staged.db, activity);
      const decisions = items.map((item, index) => {
        if (!item || typeof item.identityId !== 'string' || ids.has(item.identityId)) throw fail.badRequest('名单无效或有重复');
        ids.add(item.identityId);
        return updateDraftItem(staged, activity, item.identityId, { ...item, reason, expectedDraftVersion }, {
          evidence, first: index === 0, last: index === items.length - 1,
        });
      });
      ctx.db.settlement[activity.id] = staged.db.settlement[activity.id];
      return { items: decisions };
    }),
  ),
  route(
    'PATCH',
    `${base}/settlement/items/:identityId`,
    withActivity((ctx, activity) => {
      assertSettlementOwner(ctx, activity);
      return updateDraftItem(ctx, activity, ctx.params.identityId, ctx.body);
    }),
  ),
  route(
    'POST',
    `${base}/settlement/submit`,
    withActivity((ctx, activity) => submitSettlement(ctx, activity, ctx.body)),
  ),
  route(
    'GET',
    `${base}/settlement/versions/:versionId`,
    withActivity((ctx, activity) => {
      assertSettlementRead(ctx, activity);
      if (String(ctx.query.includeDraftConfirmation) !== 'true')
        return versionDetail(ctx, activity, ctx.params.versionId);
      assertSettlementOwner(ctx, activity);
      const detail = versionDetail(ctx, activity, ctx.params.versionId);
      const state = settlementOf(ctx.db, activity.id);
      return detail.version.statusCode === 'draft' && detail.version.version === state?.run.currentDraftVersion
        ? { ...detail, draftConfirmation: mockPaper(ctx, activity) }
        : detail;
    }),
  ),
  route(
    'POST',
    `${base}/settlement/versions/:versionId/resubmit`,
    withActivity((ctx, activity) => resubmitSettlement(ctx, activity, ctx.params.versionId, ctx.body)),
  ),
  route(
    'POST',
    `${base}/settlement/close`,
    withActivity((ctx, activity) => closeSettlement(ctx, activity, ctx.body)),
  ),

  // 审核面：后端 admin 端点（队员端没有入账入口，审核与入账由审核人完成）。
  route('POST', '/api/admin/v1/attendance-settlements/:versionId/first-approve', (ctx) =>
    reviewSettlement(ctx, ctx.params.versionId, 'first', 'approve'),
  ),
  route('POST', '/api/admin/v1/attendance-settlements/:versionId/first-return', (ctx) =>
    reviewSettlement(ctx, ctx.params.versionId, 'first', 'return'),
  ),
  route('POST', '/api/admin/v1/attendance-settlements/:versionId/final-approve', (ctx) =>
    reviewSettlement(ctx, ctx.params.versionId, 'final', 'approve'),
  ),
  route('POST', '/api/admin/v1/attendance-settlements/:versionId/final-return', (ctx) =>
    reviewSettlement(ctx, ctx.params.versionId, 'final', 'return'),
  ),
  route('GET', '/api/admin/v1/attendance-settlements/:versionId/posting-batch', (ctx) =>
    postingBatch(ctx, ctx.params.versionId),
  ),
];

/** 供种子复用：按当前现场事实生成一条封场凭证。 */
export function buildSeal(
  db: MockDb,
  activity: MockActivity,
  input: { id: string; sealedAt: string; allWindowsClosedAt: string },
): MockSeal {
  const revisions = evidenceRevisions(db, activity);
  const population = populationOf(db, activity.id);
  const populationCountBySession: Record<string, number> = {};
  for (const participation of [...population].sort((left, right) =>
    left.sessionId.localeCompare(right.sessionId),
  )) {
    populationCountBySession[participation.sessionId] =
      (populationCountBySession[participation.sessionId] ?? 0) + 1;
  }
  const populationCountDistinct = new Set(population.map((participation) => participation.memberId)).size;
  return {
    id: input.id,
    sealRevision: 1,
    statusCode: 'current',
    evidenceRevision: revisions.evidenceRevision,
    populationRevision: revisions.populationRevision,
    workflowRevision: revisions.workflowRevision,
    manualReviewPendingCount: 0,
    sealedAt: input.sealedAt,
    allWindowsClosedAt: input.allWindowsClosedAt,
    openSegmentCount: 0,
    populationCountDistinct,
    populationCountBySession,
    contentHash: hash(
      'evidence-seal-v1',
      activity.id,
      1,
      revisions.evidenceRevision,
      revisions.populationRevision,
      revisions.workflowRevision,
      input.allWindowsClosedAt,
      0,
      0,
      populationCountDistinct,
    ),
    supersededSealCount: 0,
  };
}

/** 供种子复用：不可变结算版本。 */
export function buildVersion(
  activity: MockActivity,
  input: {
    id: string;
    runId: string;
    seal: MockSeal;
    version: number;
    statusCode: MockSettlementVersion['statusCode'];
    items: readonly MockSettlementItem[];
    personCount: number;
    sessionParticipationCount: number;
    serviceSegmentCount: number;
    createdAt: string;
    submittedAt?: string | null;
    priorVersionId?: string | null;
    postingBatchId?: string | null;
    submittedByUserId?: string | null;
  },
): MockSettlementVersion {
  const version: MockSettlementVersion = {
    id: input.id,
    version: input.version,
    statusCode: input.statusCode,
    evidenceSealId: input.seal.id,
    submittedAt: input.submittedAt ?? null,
    contentHash: '',
    evidenceRevision: input.seal.evidenceRevision,
    populationRevision: input.seal.populationRevision,
    workflowRevision: input.seal.workflowRevision,
    personCount: input.personCount,
    sessionParticipationCount: input.sessionParticipationCount,
    serviceSegmentCount: input.serviceSegmentCount,
    resultRowCount: input.items.filter((item) => item.decisionCode === 'determined').length,
    priorVersionId: input.priorVersionId ?? null,
    returnFromStage: null,
    returnReason: null,
    postingBatchId: input.postingBatchId ?? null,
    createdAt: input.createdAt,
    submittedByUserId: input.submittedByUserId ?? null,
    firstReviewedByUserId: null,
    finalReviewedByUserId: null,
  };
  version.contentHash = settlementContentHash(activity, input.runId, input.seal, version, input.items);
  return version;
}

/** 供种子与时长域复用：把活动状态投影成结算运行状态。 */
export function runStatusLabel(statusCode: string): string {
  switch (statusCode) {
    case 'not_started':
      return '未开始';
    case 'drafting':
      return '草稿整理中';
    case 'pending_first_review':
      return '待一审';
    case 'pending_final_review':
      return '待终审';
    case 'posting':
      return '入账中';
    case 'posted':
      return '已入账';
    case 'closed':
      return '已关账';
    case 'correction_open':
      return '更正处理中';
    default:
      return statusCode;
  }
}

/** 分类时长政策定义（后端 `TimePolicyVersion.definitionJson`）；与 `db.catalog.timePolicies` 的 hash 对齐。 */
/**
 * 生成类型把 `requiredSources` 写成了 `"punch_event" | "service_segment" | "attachment"[]`
 * （括号错位，实际是「字符串或字符串数组」的联合）。演示政策只用到打卡事件与服务段两类来源，
 * 这里显式收敛成数组形状。
 */
const REQUIRED_EVIDENCE_SOURCES = [
  'punch_event',
  'service_segment',
] as unknown as AppTimeSettlementPolicyDto['evidence']['requiredSources'];
export const TIME_POLICY_DEFINITIONS: Record<
  string,
  {
    versionId: string;
    definitionHash: string;
    evaluatorVersion: number;
    effectiveFrom: string;
    definition: AppTimeSettlementPolicyDto;
  }
> = {
  'tp-default': {
    versionId: 'tp-default-v1',
    definitionHash: hash('tp-default-v1'),
    evaluatorVersion: 1,
    effectiveFrom: '2024-01-01T00:00:00.000Z',
    definition: {
      defaultCategory: 'volunteer_service',
      roleMappings: [
        { attendanceRoleCode: 'member', category: 'volunteer_service' },
        { attendanceRoleCode: 'front_command', category: 'organization' },
        { attendanceRoleCode: 'back_command', category: 'organization' },
        { attendanceRoleCode: 'info', category: 'organization' },
        { attendanceRoleCode: 'instructor', category: 'training' },
        { attendanceRoleCode: 'assistant', category: 'training' },
        { attendanceRoleCode: 'coach', category: 'training' },
      ],
      allowSplit: true,
      specialIntervals: {
        preparation: { mode: 'exclude' },
        duty: { mode: 'exclude' },
        travel: { mode: 'exclude' },
      },
      rounding: { mode: 'floor', quantumSeconds: 60 },
      evidence: { requiredSources: REQUIRED_EVIDENCE_SOURCES, requireManualRecognition: false },
      manualAdjustment: { enabled: true, reasonRequired: true, evidenceRequired: false },
    },
  },
  'tp-training': {
    versionId: 'tp-training-v2',
    definitionHash: hash('tp-training-v2'),
    evaluatorVersion: 1,
    effectiveFrom: '2024-01-01T00:00:00.000Z',
    definition: {
      defaultCategory: 'training',
      roleMappings: [
        { attendanceRoleCode: 'member', category: 'training' },
        { attendanceRoleCode: 'instructor', category: 'training' },
        { attendanceRoleCode: 'assistant', category: 'training' },
        { attendanceRoleCode: 'coach', category: 'training' },
        { attendanceRoleCode: 'front_command', category: 'organization' },
        { attendanceRoleCode: 'back_command', category: 'organization' },
        { attendanceRoleCode: 'info', category: 'organization' },
      ],
      allowSplit: true,
      specialIntervals: {
        preparation: { mode: 'exclude' },
        duty: { mode: 'exclude' },
        travel: { mode: 'exclude' },
      },
      rounding: { mode: 'floor', quantumSeconds: 60 },
      evidence: { requiredSources: REQUIRED_EVIDENCE_SOURCES, requireManualRecognition: false },
      manualAdjustment: { enabled: true, reasonRequired: true, evidenceRequired: false },
    },
  },
  // 目录里的「救援时长政策」：活动级可以选它，认定口径与默认政策相同（后端没有单独的救援定义）。
  'tp-rescue': {
    versionId: 'tp-rescue-v1',
    definitionHash: hash('tp-rescue-v1'),
    evaluatorVersion: 1,
    effectiveFrom: '2024-01-01T00:00:00.000Z',
    definition: {
      defaultCategory: 'volunteer_service',
      roleMappings: [
        { attendanceRoleCode: 'member', category: 'volunteer_service' },
        { attendanceRoleCode: 'front_command', category: 'organization' },
        { attendanceRoleCode: 'back_command', category: 'organization' },
        { attendanceRoleCode: 'info', category: 'organization' },
        { attendanceRoleCode: 'instructor', category: 'training' },
        { attendanceRoleCode: 'assistant', category: 'training' },
        { attendanceRoleCode: 'coach', category: 'training' },
      ],
      allowSplit: true,
      specialIntervals: {
        preparation: { mode: 'exclude' },
        duty: { mode: 'exclude' },
        travel: { mode: 'exclude' },
      },
      rounding: { mode: 'floor', quantumSeconds: 60 },
      evidence: { requiredSources: REQUIRED_EVIDENCE_SOURCES, requireManualRecognition: false },
      manualAdjustment: { enabled: true, reasonRequired: true, evidenceRequired: false },
    },
  },
};
