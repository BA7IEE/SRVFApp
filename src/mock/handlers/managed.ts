import { mockInitialDraft } from './managed-setup';
import { acceptsWalkIns } from '../domain/attendance-preparation';
import { createdRules, nextDraftTimestamp, nextRuleVersion, rememberRemovedScopes } from '../domain/qualification-rules';
import type { MockQualificationRule } from '../types';
import { MEMBER_GRADE } from '@/lib/labels';
import type {
  ActivityPublishReviewResponseDto,
  AppActivityArchiveResultDto,
  AppActivityControlPlaneStatusDto,
  AppActivityCreationPlaceDto,
  AppActivityCreationResultDto,
  AppActivityEndingNoticeDto,
  AppActivityEndingWorkbenchDto,
  AppActivityInitiationOrganizationOptionDto,
  AppActivityLifecycleResultDto,
  AppActivityMetricSetOptionDto,
  AppActivityTemplateVersionOptionDto,
  AppCollaboratorOptionsResponseDto,
  AppEmergencyCreationFollowUpDto,
  AppManagedActivityDetailDto,
  AppManagedActivityListItemDto,
  AppManagedActivityProjectionDto,
  AppManagedResponsibilitiesDto,
  AppManagedResponsibilityAssignmentDto,
  AppMyActivityPublishReviewWithdrawalDto,
  AppMyPendingActivityPublishReviewDto,
} from '@/api/generated/app/types';
import { assertPlace } from '../domain/activity-location';
import { bj } from '@/lib/format';
import { ACTIVITY_TYPE, ATTENDANCE_ROLE } from '@/lib/labels';
import { toNullable } from '@/lib/nullable';
import {
  activeRegistrations,
  activeSessions,
  canManageRegistrations,
  fail,
  findActivity,
  hash,
  isFormalMember,
  isInitiator,
  isManager,
  isOwner,
  memberSummary,
  MockError,
  pageOf,
  qNum,
  qStr,
  requireMember,
  requireUser,
  route,
  sortBy,
  type RawRouteDef,
  type RouteContext,
  type RouteDef,
} from '../kit';
import type {
  AllocationMode,
  MockActivity,
  MockCollaborator,
  MockDb,
  MockMember,
  MockPosition,
  MockPublishReview,
  MockSession,
  RegistrationMode,
} from '../types';

/**
 * 管理端·活动本身：列表、创建（快速 / 专业 / 从模板 / 应急）、更新、删除、克隆、生命周期、
 * 封面与相册、责任关系、控制面、收尾工作台。
 *
 * 约定：
 * - 私人草稿由发起人读取，正式活动按 `isManager`（发起人 / 负责人 / 在任协办）判定。
 * - 写接口的职责锚照后端：草稿以发起人为锚，发布后以负责人为锚；协办人不能改活动本身。
 * - 状态机、校验顺序与错误码照后端 `repo/src/modules/activities/**`。
 * - 生命周期命令的 operationKey 全局唯一：同键同内容重放原结果，同键换内容 20142。
 * - 无负责人初稿的移交候选须有可用账号。正式活动沿用原演示库的协办候选。
 */

const BASE = '/api/app/v1/my/managed-activities';
const DAY_MS = 24 * 60 * 60 * 1000;
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 复制草稿改期：按北京时间换日，保留原时刻；省略日期则沿用原时间。 */
function cloneShift(startAt: string, rawNewDate: unknown, now: Date): (iso: string) => string {
  let delta = 0;
  if (rawNewDate !== undefined) {
    if (typeof rawNewDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rawNewDate)) {
      throw fail.badRequest('新开始日期格式不正确');
    }
    const midnight = Date.parse(`${rawNewDate}T00:00:00.000Z`);
    if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== rawNewDate) {
      throw fail.badRequest('新开始日期无效');
    }
    const sourceDay = Math.floor((Date.parse(startAt) + BEIJING_OFFSET_MS) / DAY_MS) * DAY_MS;
    delta = midnight - sourceDay;
    if (Date.parse(startAt) + delta <= now.getTime()) {
      throw fail.badRequest('新开始时间必须晚于当前时间');
    }
  }
  return (iso: string) => new Date(Date.parse(iso) + delta).toISOString();
}
/** 草稿被判为「长期无人处理」的归档阈值（后端 ActivityArchivePolicy）。 */
const STALE_DRAFT_DAYS = 30;
const ALLOCATION_MODES: readonly AllocationMode[] = ['first_come', 'qualification_rank', 'lottery'];
const REGISTRATION_MODES: readonly RegistrationMode[] = [
  'open_apply',
  'invitation_only',
  'admin_only',
  'paused',
];
const VISIBILITY_CODES = ['internal', 'department', 'invitation'] as const;
const GENDER_CODES = ['any', 'male', 'female'];
const PLACE_VISIBILITY_CODES = ['public', 'accepted', 'staff', 'command'] as const;
const ARCHIVABLE_STATUSES = ['draft', 'published', 'completed', 'terminated'];
/** 已发布活动可直改的展示字段（后端 PUBLISHED_ACTIVITY_DISPLAY_FIELDS）。 */
const PUBLISHED_DISPLAY_FIELDS = ['description', 'registrationNotes'];
const EMERGENCY_FOLLOW_UP_CODES = [
  'session',
  'position',
  'detailed_location',
  'equipment',
  'attendance',
  'outcome',
  'incident_relation',
] as const;
type CreationMode = AppActivityCreationResultDto['mode'];

// ───────────────────────── 读取与校验 ─────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.map(asRecord).filter((item): item is Record<string, unknown> => item !== null)
    : [];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function required(body: Record<string, unknown>, key: string, message: string): string {
  const value = text(body[key]);
  if (!value) throw fail.badRequest(message);
  return value;
}

function iso(value: unknown, message: string): string {
  const raw = text(value);
  const time = raw ? Date.parse(raw) : NaN;
  if (!raw || Number.isNaN(time)) throw fail.badRequest(message);
  return new Date(time).toISOString();
}

function optionalIso(value: unknown, message: string): string | null {
  return value === null || value === undefined || value === '' ? null : iso(value, message);
}

function bool(value: unknown, message: string): boolean {
  if (typeof value !== 'boolean') throw fail.badRequest(message);
  return value;
}

function optionalInt(
  value: unknown,
  min: number,
  max: number | null,
  message: string,
  code: number,
): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || (max !== null && value > max)) {
    throw fail.badRequest(message, code);
  }
  return value;
}

interface CoreInput {
  title: string;
  activityTypeCode: string;
  allocationModeCode: AllocationMode;
  organizationId: string;
  startAt: string;
  endAt: string;
  location: string;
  description: string | null;
  content?: MockActivity['content'];
  isOnline?: boolean;
  locationSupplement?: string | null;
  locationLongitude?: number | null;
  locationLatitude?: number | null;
  capacity: number | null;
  genderRequirementCode: string | null;
  registrationDeadline: string | null;
  registrationNotes: string | null;
  isPublicRegistration: boolean;
  requiresInsurance: boolean;
  registrationModeCode: RegistrationMode;
  visibilityCode: (typeof VISIBILITY_CODES)[number];
  defaultLocationRequired: boolean;
  defaultCheckInRadiusMeters: number | null;
  archiveWaitingDays: number;
}

function coreDefaults(organizationId: string): CoreInput {
  return {
    title: '',
    activityTypeCode: '',
    allocationModeCode: 'first_come',
    organizationId,
    startAt: '',
    endAt: '',
    location: '',
    description: null,
    capacity: null,
    genderRequirementCode: null,
    registrationDeadline: null,
    registrationNotes: null,
    isPublicRegistration: true,
    requiresInsurance: false,
    registrationModeCode: 'open_apply',
    visibilityCode: 'internal',
    defaultLocationRequired: false,
    defaultCheckInRadiusMeters: null,
    archiveWaitingDays: 30,
  };
}

/** 逐字段解析并校验；只返回请求体里出现过的键。 */
function readCore(body: Record<string, unknown>): Partial<CoreInput> {
  const out: Partial<CoreInput> = {};
  if ('title' in body) {
    const title = required(body, 'title', '活动标题必填');
    if ([...title].length > 100) throw fail.badRequest('活动标题不能超过 100 字');
    out.title = title;
  }
  if ('activityTypeCode' in body) {
    const code = required(body, 'activityTypeCode', '请选择活动类型');
    if (!ACTIVITY_TYPE[code]) throw fail.badRequest('活动类型不存在或已停用', 20012);
    out.activityTypeCode = code;
  }
  if ('allocationModeCode' in body) {
    const mode = required(body, 'allocationModeCode', '请选择录取方式');
    if (!ALLOCATION_MODES.includes(mode as AllocationMode)) throw fail.badRequest('录取方式无效');
    out.allocationModeCode = mode as AllocationMode;
  }
  if ('organizationId' in body) out.organizationId = required(body, 'organizationId', '请选择活动组织');
  if ('startAt' in body) out.startAt = iso(body.startAt, '活动开始时间无效');
  if ('endAt' in body) out.endAt = iso(body.endAt, '活动结束时间无效');
  if ('isOnline' in body) out.isOnline = bool(body.isOnline, '活动形式无效');
  if ('locationSupplement' in body) out.locationSupplement = text(body.locationSupplement);
  if ('location' in body) out.location = required(body, 'location', '请填写活动地点');
  if ('description' in body) out.description = text(body.description);
  if (body.content !== undefined) {
    const content = body.content as { format?: unknown; body?: unknown } | null;
    if (
      !content ||
      content.format !== 'markdown' ||
      typeof content.body !== 'string' ||
      content.body.length > 50000
    )
      throw fail.badRequest('活动详情正文格式无效');
    out.content = { format: 'markdown', body: content.body };
  }
  if ('locationLongitude' in body || 'locationLatitude' in body) {
    const { locationLongitude, locationLatitude } = body;
    if (
      typeof locationLongitude !== 'number' ||
      !Number.isFinite(locationLongitude) ||
      Math.abs(locationLongitude) > 180 ||
      typeof locationLatitude !== 'number' ||
      !Number.isFinite(locationLatitude) ||
      Math.abs(locationLatitude) > 90
    )
      throw fail.badRequest('地点坐标无效');
    out.locationLongitude = locationLongitude;
    out.locationLatitude = locationLatitude;
  }
  if ('capacity' in body) out.capacity = optionalInt(body.capacity, 1, null, '活动名额配置无效', 20014);
  if ('genderRequirementCode' in body) {
    const gender = text(body.genderRequirementCode);
    if (gender && !GENDER_CODES.includes(gender)) throw fail.badRequest('性别限制不存在或已停用', 20013);
    out.genderRequirementCode = gender;
  }
  if ('registrationDeadline' in body)
    out.registrationDeadline = optionalIso(body.registrationDeadline, '报名截止时间无效');
  if ('registrationNotes' in body) out.registrationNotes = text(body.registrationNotes);
  if ('isPublicRegistration' in body)
    out.isPublicRegistration = bool(body.isPublicRegistration, '是否公开报名无效');
  if ('requiresInsurance' in body) out.requiresInsurance = bool(body.requiresInsurance, '保险要求无效');
  if ('registrationModeCode' in body) {
    const mode = required(body, 'registrationModeCode', '请选择报名方式');
    if (!REGISTRATION_MODES.includes(mode as RegistrationMode))
      throw fail.badRequest('活动草稿配置无效', 20130);
    out.registrationModeCode = mode as RegistrationMode;
    out.isPublicRegistration = mode === 'open_apply';
  }
  if ('visibilityCode' in body) {
    const visibility = required(body, 'visibilityCode', '请选择可见范围');
    if (!VISIBILITY_CODES.includes(visibility as (typeof VISIBILITY_CODES)[number]))
      throw fail.badRequest('活动草稿配置无效', 20130);
    out.visibilityCode = visibility as (typeof VISIBILITY_CODES)[number];
  }
  if ('defaultLocationRequired' in body)
    out.defaultLocationRequired = bool(body.defaultLocationRequired, '默认定位要求无效');
  if ('defaultCheckInRadiusMeters' in body) {
    out.defaultCheckInRadiusMeters = optionalInt(
      body.defaultCheckInRadiusMeters,
      1,
      null,
      '活动草稿配置无效',
      20130,
    );
  }
  if ('archiveWaitingDays' in body) {
    const days = optionalInt(body.archiveWaitingDays, 0, 365, '活动草稿配置无效', 20130);
    out.archiveWaitingDays = days ?? 30;
  }
  return out;
}

function assertCoreConsistent(core: Pick<CoreInput, 'startAt' | 'endAt' | 'registrationDeadline'>): void {
  if (Date.parse(core.startAt) >= Date.parse(core.endAt))
    throw fail.badRequest('活动起止时间无效：开始时间必须早于结束时间', 20015);
  if (core.registrationDeadline && Date.parse(core.registrationDeadline) > Date.parse(core.endAt)) {
    throw fail.badRequest('报名截止时间不得晚于活动结束时间', 20016);
  }
}

function assertFormal(member: MockMember): void {
  if (!isFormalMember(member)) throw fail.forbidden('只有正式队员可以发起活动', 20019);
}

/** 发起资格：组织有效且非根、发起人是正式队员且属于该组织。 */
function assertInitiationEligible(db: MockDb, member: MockMember, organizationId: string): void {
  const organization = db.organizations.find((candidate) => candidate.id === organizationId);
  if (!organization) throw fail.notFound('组织不存在', 11001);
  if (organization.parentId === null) throw fail.badRequest('活动不允许挂在组织根节点', 20011);
  assertFormal(member);
  if (!member.organizationIds.includes(organizationId)) throw fail.forbidden('无权为该组织发起活动', 20020);
  if (
    organization.activityInitiationMode === 'B' &&
    !(member.publishOrganizationIds ?? []).includes(organizationId)
  ) {
    throw fail.forbidden('无权为该组织发起活动', 20020);
  }
}

function resolveInitiator(
  db: MockDb,
  member: MockMember,
  organizationId: string,
  requestedMemberId?: unknown,
): string {
  const requested = text(requestedMemberId);
  if (requested && requested !== member.id) throw fail.forbidden('不能代他人发起活动');
  assertInitiationEligible(db, member, organizationId);
  return member.id;
}

function controlPlane(db: MockDb): AppActivityControlPlaneStatusDto {
  return db.controlPlane ?? { mode: 'active', creationAvailability: 'enabled' };
}

function assertCreationAvailable(db: MockDb): void {
  if (controlPlane(db).creationAvailability === 'unavailable') {
    throw new MockError(503, 20163, '暂时不能新建活动，请稍后再试或联系管理员。');
  }
}

// ───────────────────────── 职责锚 ─────────────────────────

function canReadManaged(db: MockDb, activity: MockActivity, memberId: string): boolean {
  if (activity.statusCode === 'draft' || activity.archivedFromStatusCode === 'draft') {
    return isInitiator(activity, memberId);
  }
  return isManager(db, activity, memberId);
}

function loadManaged(ctx: RouteContext, activityId: string): MockActivity {
  const member = requireMember(ctx);
  const activity = findActivity(ctx.db, activityId);
  if (!canReadManaged(ctx.db, activity, member.id)) throw fail.forbidden();
  return activity;
}

function loadInitiated(ctx: RouteContext, activityId: string): MockActivity {
  const member = requireMember(ctx);
  const activity = findActivity(ctx.db, activityId);
  if (!isInitiator(activity, member.id)) throw fail.forbidden();
  return activity;
}

function loadOwned(ctx: RouteContext, activityId: string): MockActivity {
  const member = requireMember(ctx);
  const activity = findActivity(ctx.db, activityId);
  if (!isOwner(activity, member.id)) throw fail.forbidden();
  return activity;
}

/**
 * 生命周期命令的判权锚：草稿认发起人，其余状态认负责人；归档态按「归档前是什么」取锚。
 * 终态重放：本人刚把活动写成 cancelled / terminated，再用同一 operationKey 重放时放行。
 */
function assertLifecycleAuthority(
  ctx: RouteContext,
  activity: MockActivity,
  member: MockMember,
  scope: string,
): void {
  const anchor =
    activity.statusCode === 'archived'
      ? (activity.archivedFromStatusCode ?? activity.statusCode)
      : activity.statusCode;
  if (anchor === 'draft') {
    if (!isInitiator(activity, member.id)) throw fail.forbidden();
    return;
  }
  if (activity.statusCode === 'cancelled' || activity.statusCode === 'terminated') {
    const key = text(ctx.body.operationKey);
    const record = key ? ctx.db.opKeys[`${scope}:${key}`] : undefined;
    if (record && record.fingerprint === fingerprintOf(activity.id, ctx.body)) return;
  }
  if (!isOwner(activity, member.id)) throw fail.forbidden();
}

// ───────────────────────── 幂等 ─────────────────────────

/** 幂等指纹：operationKey 全局唯一，所以活动 id 也要进指纹——同键换活动等于换内容。 */
function fingerprintOf(target: string, body: Record<string, unknown>): string {
  return JSON.stringify([target, body]);
}

/** 同 operationKey + 同内容重放首次结果；同键换内容（含换活动）抛 conflictCode。 */
function replayable<T>(
  ctx: RouteContext,
  scope: string,
  target: string,
  body: Record<string, unknown>,
  conflictCode: number,
  run: () => T,
): T {
  const key = text(body.operationKey);
  if (!key) throw fail.badRequest('operationKey 必填');
  const id = `${scope}:${key}`;
  const fingerprint = fingerprintOf(target, body);
  const existing = ctx.db.opKeys[id];
  if (existing) {
    const receipt = scope === 'review-submit' ? asRecord(existing.result) : null;
    // 回执中的初次发起人是提交时的快照，不能拿活动移交后的现任发起人替代。
    const otherSubmitter =
      scope === 'review-submit' &&
      (!receipt ||
        receipt.submittedByUserId !== requireUser(ctx).id ||
        (receipt.requestType === 'initial' && receipt.initiatorMemberId !== requireMember(ctx).id));
    if (existing.fingerprint !== fingerprint || otherSubmitter)
      throw fail.conflict('相同操作标识已用于不同的请求内容，请更换操作标识', conflictCode);
    return existing.result as T;
  }
  const result = run();
  ctx.db.opKeys[id] = { fingerprint, result };
  return result;
}

// ───────────────────────── 状态与投影 ─────────────────────────

// 模板和专业创建先在同一份临时副本组装，任何一步失败都不落下半份草稿。
function stageDraft(ctx: RouteContext) {
  const { db } = ctx;
  const staging = {
    activities: [...db.activities],
    sessions: [...db.sessions],
    positions: [...db.positions],
    qualificationRules: { ...db.qualificationRules },
    outcomes: { ...db.outcomes },
    policySelections: { ...db.policySelections },
  };
  const candidate = { ...ctx, db: { ...db, ...staging } };
  return { candidate, commit: () => Object.assign(db, staging) };
}

function touch(activity: MockActivity, now: Date): void {
  activity.updatedAt =
    activity.statusCode === 'draft' ? nextDraftTimestamp(activity, now) : now.toISOString();
}

function isStaleDraft(activity: MockActivity, now: Date): boolean {
  return (
    activity.statusCode === 'draft' &&
    now.getTime() - Date.parse(activity.updatedAt) >= STALE_DRAFT_DAYS * DAY_MS
  );
}

function firstSessionStart(db: MockDb, activity: MockActivity): string {
  const sessions = activeSessions(db, activity.id).filter((session) => session.statusCode !== 'cancelled');
  return sortBy(sessions, (session) => session.startAt)[0]?.startAt ?? activity.startAt;
}

/** 责任闭环状态：照后端 ActivityClosurePolicy。 */
function syncClosure(db: MockDb, activity: MockActivity, now: Date): void {
  const reviewStatus = activity.publishReview?.status ?? null;
  if (activity.statusCode === 'draft') {
    activity.closureStatus = reviewStatus === 'pending' ? 'publish-review-pending' : 'draft';
    activity.nextAction =
      activity.origin === 'emergency'
        ? '完善应急草稿（不可发布）'
        : reviewStatus === 'pending'
          ? '等待发布审核'
          : '提交发布审核';
    return;
  }
  if (activity.statusCode === 'cancelled') {
    activity.closureStatus = 'cancelled';
    activity.nextAction = null;
    return;
  }
  if (activity.statusCode === 'archived') {
    activity.closureStatus = 'archived';
    activity.nextAction = null;
    return;
  }
  if (db.settlement[activity.id]?.closure || activity.closureStatus === 'closed') {
    activity.closureStatus = 'closed';
    activity.nextAction = null;
    return;
  }
  const ended = Date.parse(activity.endAt) < now.getTime();
  activity.closureStatus = 'published';
  activity.nextAction = ended ? '处理活动收尾' : null;
}

function activeAssignments(db: MockDb, activityId: string): MockCollaborator[] {
  return db.collaborators.filter((row) => row.activityId === activityId && row.status === 'active');
}

function toProjection(activity: MockActivity): AppManagedActivityProjectionDto {
  return {
    id: activity.id,
    title: activity.title,
    activityTypeCode: activity.activityTypeCode,
    allocationModeCode: activity.allocationModeCode,
    organizationId: activity.organizationId,
    startAt: activity.startAt,
    endAt: activity.endAt,
    location: activity.location,
    isOnline: activity.isOnline ?? false,
    locationSupplement: activity.locationSupplement ?? null,
    description: activity.description,
    ...{
      registrationNotes: activity.registrationNotes,
      registrationDeadline: activity.registrationDeadline,
      genderRequirementCode: activity.genderRequirementCode,
      locationLongitude: activity.locationLongitude ?? null,
      locationLatitude: activity.locationLatitude ?? null,
      content: activity.content ?? null,
    },
    capacity: activity.capacity,
    statusCode: activity.statusCode,
    workflowRevision: activity.workflowRevision,
    requiresInsurance: activity.requiresInsurance,
    isPublicRegistration: activity.isPublicRegistration,
    registrationModeCode: activity.registrationModeCode,
    visibilityCode: activity.visibilityCode,
    defaultCheckInRadiusMeters: activity.defaultCheckInRadiusMeters,
    defaultLocationRequired: activity.defaultLocationRequired,
    archiveWaitingDays: activity.archiveWaitingDays,
    coverImageUrl: activity.coverImageUrl,
    galleryImageUrls: [...activity.galleryImageUrls],
    createdAt: activity.createdAt,
    updatedAt: activity.updatedAt,
  };
}

function settledArchiveReadiness(
  db: MockDb,
  activity: MockActivity,
  now: Date,
): NonNullable<AppManagedActivityDetailDto['settledArchiveReadiness']> {
  const closedAt = db.settlement[activity.id]?.closure?.closedAt;
  if (!closedAt) return 'not_closed';
  return now.getTime() < Date.parse(closedAt) + activity.archiveWaitingDays * DAY_MS ? 'waiting' : 'ready';
}

function canReadEndingWorkbench(activity: MockActivity, memberId: string) {
  const status =
    activity.statusCode === 'archived'
      ? (activity.archivedFromStatusCode ?? activity.statusCode)
      : activity.statusCode;
  return status === 'draft' ? isInitiator(activity, memberId) : isOwner(activity, memberId);
}

function detailGrades(db: MockDb, activity: MockActivity) {
  const scope = db.qualificationRules[activity.id]?.find(
    (set) => !set.scope.sessionId && !set.scope.positionId,
  );
  const rules = scope?.rules.filter((rule) => rule.ruleTypeCode === 'grade') ?? [];
  if (!rules.length) return [];
  if (
    rules.length !== 1 ||
    rules[0].enforcementCode !== 'block' ||
    rules[0].operator !== 'in' ||
    rules[0].message !== null
  )
    return undefined;
  return rules[0].codes;
}
function parseGrades(input: unknown) {
  if (input === undefined) return undefined;
  if (
    !Array.isArray(input) ||
    input.some((code) => typeof code !== 'string' || !Object.hasOwn(MEMBER_GRADE, code)) ||
    new Set(input).size !== input.length
  )
    throw fail.badRequest('请选择有效的队员等级');
  return input as string[];
}
function saveGrades(db: MockDb, activity: MockActivity, grades?: string[]) {
  if (grades === undefined) return;
  const previous = detailGrades(db, activity);
  if (!previous) throw fail.badRequest('请在资格条件中编辑队员等级限制');
  if (previous.length === grades.length && grades.every((code) => previous.includes(code))) return;
  const sets = db.qualificationRules[activity.id] ?? [];
  const level = sets.find((set) => !set.scope.sessionId && !set.scope.positionId);
  const rules: MockQualificationRule[] = level?.rules.filter((rule) => rule.ruleTypeCode !== 'grade') ?? [];
  if (grades.length)
    rules.push({
      ruleTypeCode: 'grade',
      enforcementCode: 'block',
      operator: 'in',
      codes: [...grades].sort((left, right) => left.localeCompare(right)),
      message: null,
      warnScore: null,
      sortOrder:
        level?.rules.find((rule) => rule.ruleTypeCode === 'grade')?.sortOrder ??
        Math.max(-1, ...rules.map((rule) => rule.sortOrder)) + 1,
    });
  rules.sort((a, b) => a.sortOrder - b.sortOrder);
  const next = sets.filter((set) => set !== level);
  const scope = { sessionId: null, positionId: null };
  if (rules.length)
    next.unshift({
      scope,
      version: nextRuleVersion(db, activity.id, scope, level?.version),
      rules,
    });
  rememberRemovedScopes(db, activity.id, next);
  db.qualificationRules[activity.id] = next;
}

// 移交不改申请历史。原账号可能已改绑，非直发的初次申请还要核对提交时的队员。
function visibleWorkflow(ctx: RouteContext, activity: MockActivity) {
  const review = activity.publishReview;
  if (
    review?.requestType === 'initial' &&
    !review.directPublish &&
    (review.submittedByUserId !== requireUser(ctx).id ||
      activity.initiatorMemberId !== requireMember(ctx).id ||
      review.submittedByMemberId !== activity.initiatorMemberId)
  ) {
    const draft = activity.statusCode === 'draft' && activity.origin !== 'emergency' && review.status !== 'pending';
    return { review: null, nextAction: draft ? '提交发布审核' : activity.nextAction };
  }
  return { review, nextAction: activity.nextAction };
}

function toDetail(
  ctx: RouteContext,
  activity: MockActivity,
  member: MockMember,
): AppManagedActivityDetailDto {
  const { db, now } = ctx;
  const assignments = activeAssignments(db, activity.id);
  const owner = assignments.find((row) => row.responsibilityType === 'owner');
  const mine = assignments.find((row) => row.memberId === member.id);
  const registrations = activeRegistrations(db, activity.id);
  const { review, nextAction } = visibleWorkflow(ctx, activity);
  return {
    activity: toProjection(activity),
    // 模拟库没有附件表。仅在已发布且确实无图时，向当前绑定的发起人投影可编辑空集。
    ...(activity.statusCode === 'published' &&
    ctx.user?.memberId === member.id &&
    activity.initiatorMemberId === member.id &&
    activity.coverImageUrl === null &&
    activity.galleryImageUrls.length === 0
      ? { editableCoverAttachmentId: null, editableGalleryAttachmentIds: [] }
      : {}),
    ...(activity.statusCode === 'draft' && activity.initiatorMemberId === member.id
      ? { gradeCodes: detailGrades(db, activity) }
      : {}),
    canReadRegistrations: canManageRegistrations(db, activity, member.id),
    canAddOnsiteParticipation: acceptsWalkIns(db, activity, now) && canManageRegistrations(db, activity, member.id),
    canReadEndingWorkbench: canReadEndingWorkbench(activity, member.id),
    staleDraft: isStaleDraft(activity, now),
    ...(mine?.responsibilityType === 'owner' &&
    activity.closureStatus === 'closed' &&
    activity.statusCode !== 'draft' &&
    ARCHIVABLE_STATUSES.includes(activity.statusCode)
      ? { settledArchiveReadiness: settledArchiveReadiness(db, activity, now) }
      : {}),
    ...(activity.statusCode === 'draft' && activity.initiatorMemberId === member.id
      ? { draftCreationMode: activity.templateVersionId ? ('template' as const) : ('managed' as const) }
      : {}),
    initiator: memberSummary(db, activity.initiatorMemberId),
    owner: owner ? memberSummary(db, owner.memberId) : undefined,
    myResponsibility: mine
      ? {
          responsibilityType: mine.responsibilityType === 'owner' ? 'owner' : 'collaborator',
          canManageRegistrations: mine.canManageRegistrations,
          canManageAttendance: mine.canManageAttendance,
        }
      : undefined,
    publishReview: {
      ...(activity.statusCode === 'draft' && activity.origin === 'emergency' ? { emergencyDraft: true } : {}),
      latestRequestId: review?.requestId ?? null,
      requestType: review?.requestType ?? null,
      status: review?.status ?? null,
      reviewNote: review?.reviewNote ?? null,
      // 后端已封死直接发布：发布能力只表示可发起审核。
      canDirectPublish: false,
    },
    counts: {
      sessions: db.sessions.filter((session) => session.activityId === activity.id && !session.deletedAt)
        .length,
      pendingRegistrations: registrations.filter((registration) => registration.statusCode === 'pending')
        .length,
      waitlistedRegistrations: registrations.filter(
        (registration) => registration.statusCode === 'waitlisted',
      ).length,
    },
    closure: {
      status: activity.closureStatus,
      nextAction,
    },
  };
}

function toListItem(
  ctx: RouteContext,
  activity: MockActivity,
  member: MockMember,
): AppManagedActivityListItemDto {
  const { db, now } = ctx;
  const mine = activeAssignments(db, activity.id).find((row) => row.memberId === member.id);
  const relationship = mine?.responsibilityType === 'owner' ? 'owner' : mine ? 'collaborator' : 'initiator';
  return {
    activityId: activity.id,
    title: activity.title,
    statusCode: activity.statusCode,
    startAt: activity.startAt,
    endAt: activity.endAt,
    relationship,
    pendingRegistrations: activeRegistrations(db, activity.id).filter(
      (registration) => registration.statusCode === 'pending',
    ).length,
    nextAction: visibleWorkflow(ctx, activity).nextAction,
    staleDraft: isStaleDraft(activity, now),
  };
}

function toAssignment(db: MockDb, row: MockCollaborator): AppManagedResponsibilityAssignmentDto {
  const member = memberSummary(db, row.memberId);
  if (!member) throw fail.notFound('活动责任记录不存在', 20005);
  return {
    id: row.id,
    activityId: row.activityId,
    memberId: row.memberId,
    responsibilityType: row.responsibilityType,
    canManageRegistrations: row.canManageRegistrations,
    canManageAttendance: row.canManageAttendance,
    status: row.status,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    assignedByUserId: row.assignedByUserId,
    endedByUserId: row.endedByUserId,
    source: row.source,
    reason: row.reason,
    member,
  };
}

function toResponsibilities(db: MockDb, activity: MockActivity): AppManagedResponsibilitiesDto {
  const assignments = sortBy(
    activeAssignments(db, activity.id),
    (row) => `${row.responsibilityType}|${row.startedAt}|${row.id}`,
  );
  const owner = assignments.find((row) => row.responsibilityType === 'owner');
  return {
    activityId: activity.id,
    initiator: memberSummary(db, activity.initiatorMemberId),
    owner: owner ? toAssignment(db, owner) : undefined,
    collaborators: assignments
      .filter((row) => row.responsibilityType === 'collaborator')
      .map((row) => toAssignment(db, row)),
    legacyUnassigned:
      (activity.statusCode === 'draft' && activity.initiatorMemberId === null) ||
      (activity.statusCode === 'published' && !owner),
  };
}

function snapshotOf(db: MockDb, activity: MockActivity): Record<string, unknown> {
  return {
    schemaVersion: 2,
    activity: {
      title: activity.title,
      activityTypeCode: activity.activityTypeCode,
      organizationId: activity.organizationId,
      startAt: activity.startAt,
      endAt: activity.endAt,
      location: activity.location,
      description: activity.description,
      capacity: activity.capacity,
      registrationDeadline: activity.registrationDeadline,
      registrationNotes: activity.registrationNotes,
      isPublicRegistration: activity.isPublicRegistration,
      requiresInsurance: activity.requiresInsurance,
    },
    sessions: activeSessions(db, activity.id).map((session) => ({
      id: session.id,
      code: session.code,
      name: session.name,
      startAt: session.startAt,
      endAt: session.endAt,
      locationText: session.locationText,
    })),
  };
}

function toReview(
  db: MockDb,
  activity: MockActivity,
  review: MockPublishReview,
): ActivityPublishReviewResponseDto {
  return {
    id: review.requestId,
    activityId: activity.id,
    requestType: review.requestType,
    requestVersion: review.requestVersion,
    baseRevision: activity.workflowRevision,
    status: review.status,
    snapshot: snapshotOf(db, activity),
    directPublish: review.directPublish,
    audienceTagCodes: null,
    audienceOrganizationIds: null,
    submittedByUserId: review.submittedByUserId ?? '',
    submittedAt: review.submittedAt,
    reviewedByUserId: null,
    reviewedAt: review.reviewedAt,
    reviewNote: review.reviewNote,
    createdAt: review.submittedAt,
    updatedAt: review.reviewedAt ?? review.submittedAt,
    activityTitle: activity.title,
    organizationId: activity.organizationId,
    initiatorMemberId: activity.initiatorMemberId,
  };
}

// ───────────────────────── 创建 ─────────────────────────

function checkLocationPatch(activity: MockActivity, patch: Partial<CoreInput>) {
  const online = patch.isOnline ?? activity.isOnline ?? false;
  const modeChanged = online !== (activity.isOnline ?? false);
  const moved = patch.location !== undefined && patch.location !== activity.location;
  if (
    !modeChanged &&
    patch.location === undefined &&
    patch.locationLongitude === undefined &&
    patch.locationSupplement === undefined &&
    !patch.defaultLocationRequired
  )
    return;
  if (
    (modeChanged && !patch.location) ||
    (!online &&
      (((moved || modeChanged) && patch.locationLongitude == null) ||
        (patch.locationLongitude != null && !patch.location)))
  )
    throw fail.badRequest('请重新选择活动地点', 20260);
  assertPlace(
    online,
    patch.location ?? activity.location,
    patch.locationLongitude ?? (modeChanged ? null : activity.locationLongitude),
    patch.locationLatitude ?? (modeChanged ? null : activity.locationLatitude),
    patch.defaultLocationRequired ?? activity.defaultLocationRequired,
  );
}

function newActivity(
  ctx: RouteContext,
  core: CoreInput,
  initiatorMemberId: string,
  origin: MockActivity['origin'],
): MockActivity {
  assertPlace(
    core.isOnline ?? false,
    core.location,
    core.locationLongitude,
    core.locationLatitude,
    core.defaultLocationRequired,
  );
  const now = ctx.now.toISOString();
  const id = ctx.id('act');
  const activity: MockActivity = {
    id,
    code: `A-${bj(ctx.now).format('YYYY')}-${id.slice(4)}`,
    title: core.title,
    description: core.description,
    content: core.content,
    locationLongitude: core.locationLongitude,
    locationLatitude: core.locationLatitude,
    activityTypeCode: core.activityTypeCode,
    allocationModeCode: core.allocationModeCode,
    organizationId: core.organizationId,
    statusCode: 'draft',
    archivedFromStatusCode: null,
    startAt: core.startAt,
    endAt: core.endAt,
    location: core.location,
    isOnline: core.isOnline ?? false,
    locationSupplement: core.locationSupplement ?? null,
    capacity: core.capacity,
    genderRequirementCode: core.genderRequirementCode,
    registrationDeadline: core.registrationDeadline,
    registrationNotes: core.registrationNotes,
    isPublicRegistration: core.isPublicRegistration,
    registrationModeCode: core.registrationModeCode,
    visibilityCode: core.visibilityCode,
    requiresInsurance: core.requiresInsurance,
    defaultLocationRequired: core.defaultLocationRequired,
    defaultCheckInRadiusMeters: core.defaultCheckInRadiusMeters,
    archiveWaitingDays: core.archiveWaitingDays,
    coverImageUrl: null,
    galleryImageUrls: [],
    initiatorMemberId,
    ownerMemberId: null,
    workflowRevision: 1,
    origin,
    templateVersionId: null,
    publishReview: null,
    closureStatus: 'draft',
    nextAction: origin === 'emergency' ? '完善应急草稿（不可发布）' : '提交发布审核',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  ctx.db.activities.push(activity);
  return activity;
}

function addSession(
  ctx: RouteContext,
  activity: MockActivity,
  input: {
    code: string;
    name: string;
    startAt: string;
    endAt: string;
    locationText: string;
    locationSupplement?: string | null;
    longitude?: number | null;
    latitude?: number | null;
    meetingPoint?: string | null;
    capacity: number | null;
    checkInOpenAt: string;
    checkInCloseAt: string;
    checkOutOpenAt: string;
    checkOutCloseAt: string;
    locationRequired: boolean;
    radiusMeters: number | null;
  },
  sortOrder: number,
): MockSession {
  assertPlace(
    activity.isOnline ?? false,
    input.locationText,
    input.longitude,
    input.latitude,
    input.locationRequired,
  );
  const now = ctx.now.toISOString();
  const session: MockSession = {
    id: ctx.id('ses'),
    activityId: activity.id,
    code: input.code,
    name: input.name,
    startAt: input.startAt,
    endAt: input.endAt,
    locationText: input.locationText,
    locationSupplement: input.locationSupplement ?? null,
    longitude: input.longitude,
    latitude: input.latitude,
    meetingPoint: input.meetingPoint ?? null,
    executionPoint: null,
    evacuationPoint: null,
    capacity: input.capacity,
    checkInOpenAt: input.checkInOpenAt,
    checkInCloseAt: input.checkInCloseAt,
    checkOutOpenAt: input.checkOutOpenAt,
    checkOutCloseAt: input.checkOutCloseAt,
    preparationStartAt: null,
    locationRequired: input.locationRequired,
    radiusMeters: input.radiusMeters,
    locationPolicySourceCode: 'session',
    accuracyWarningMeters: 50,
    lateGraceMinutes: 10,
    earlyLeaveThresholdMinutes: 30,
    statusCode: 'scheduled',
    workflowRevision: 1,
    sortOrder,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  ctx.db.sessions.push(session);
  return session;
}

function addPosition(
  ctx: RouteContext,
  activity: MockActivity,
  session: MockSession,
  input: {
    code: string;
    name: string;
    attendanceRoleCode: string;
    capacity: number | null;
    description: string | null;
    equipmentNotes: string | null;
  },
  sortOrder: number,
): MockPosition {
  const now = ctx.now.toISOString();
  const position: MockPosition = {
    id: ctx.id('pos'),
    activityId: activity.id,
    sessionId: session.id,
    code: input.code,
    name: input.name,
    attendanceRoleCode: input.attendanceRoleCode,
    capacity: input.capacity,
    startAt: null,
    endAt: null,
    genderRequirementCode: null,
    locationRequired: null,
    radiusMeters: null,
    leaderMemberId: null,
    description: input.description,
    equipmentNotes: input.equipmentNotes,
    sortOrder,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  ctx.db.positions.push(position);
  return position;
}

/** 专业创建的场次与岗位：编码 / 名称去重、时间落在活动区间内、签到签退窗口成对。 */
function createSessions(ctx: RouteContext, activity: MockActivity, raw: unknown): void {
  const items = asArray(raw);
  const codes = new Set<string>();
  const names = new Set<string>();
  items.forEach((item, index) => {
    const source = asRecord(item.session);
    if (!source) throw fail.badRequest('场次信息不完整');
    const code = required(source, 'code', '场次编码必填');
    const name = required(source, 'name', '场次名称必填');
    if (codes.has(code)) throw fail.conflict('同一活动已存在相同场次编码', 20131);
    if (names.has(name)) throw fail.conflict('同一活动已存在同名场次', 20132);
    codes.add(code);
    names.add(name);
    const startAt = iso(source.startAt, '场次开始时间无效');
    const endAt = iso(source.endAt, '场次结束时间无效');
    if (
      Date.parse(startAt) >= Date.parse(endAt) ||
      Date.parse(startAt) < Date.parse(activity.startAt) ||
      Date.parse(endAt) > Date.parse(activity.endAt)
    ) {
      throw fail.badRequest('场次时间范围无效', 20134);
    }
    const checkInOpenAt = iso(source.checkInOpenAt, '签到开始时间无效');
    const checkInCloseAt = iso(source.checkInCloseAt, '签到结束时间无效');
    const checkOutOpenAt = iso(source.checkOutOpenAt, '签退开始时间无效');
    const checkOutCloseAt = iso(source.checkOutCloseAt, '签退结束时间无效');
    if (
      Date.parse(checkInOpenAt) >= Date.parse(checkInCloseAt) ||
      Date.parse(checkOutOpenAt) >= Date.parse(checkOutCloseAt)
    ) {
      throw fail.badRequest('场次考勤时间配置无效', 20135);
    }
    const locationRequired = typeof source.locationRequired === 'boolean' ? source.locationRequired : true;
    const radiusMeters = optionalInt(source.radiusMeters, 1, null, '场次定位策略无效', 20136);
    if (locationRequired && radiusMeters === null) throw fail.badRequest('场次定位策略无效', 20136);
    const session = addSession(
      ctx,
      activity,
      {
        code,
        name,
        startAt,
        endAt,
        locationText: required(source, 'locationText', '场次地点必填'),
        locationSupplement: text(source.locationSupplement),
        longitude: typeof source.longitude === 'number' ? source.longitude : null,
        latitude: typeof source.latitude === 'number' ? source.latitude : null,
        meetingPoint: text(source.meetingPoint),
        capacity: optionalInt(source.capacity, 1, null, '场次名额配置无效', 20133),
        checkInOpenAt,
        checkInCloseAt,
        checkOutOpenAt,
        checkOutCloseAt,
        locationRequired,
        radiusMeters,
      },
      index,
    );
    const positionCodes = new Set<string>();
    const positionNames = new Set<string>();
    asArray(item.positions).forEach((position, positionIndex) => {
      const positionCode = required(position, 'code', '岗位编码必填');
      const positionName = required(position, 'name', '岗位名称必填');
      if (positionCodes.has(positionCode)) throw fail.conflict('同一场次已存在相同岗位编码', 20137);
      if (positionNames.has(positionName)) throw fail.conflict('同一场次已存在同名岗位', 20138);
      positionCodes.add(positionCode);
      positionNames.add(positionName);
      const role = required(position, 'attendanceRoleCode', '请选择考勤角色');
      if (!ATTENDANCE_ROLE[role]) throw fail.badRequest('考勤角色无效');
      addPosition(
        ctx,
        activity,
        session,
        {
          code: positionCode,
          name: positionName,
          attendanceRoleCode: role,
          capacity: optionalInt(position.capacity, 1, null, '场次岗位名额配置无效', 20139),
          description: text(position.description),
          equipmentNotes: text(position.equipmentNotes),
        },
        positionIndex,
      );
    });
  });
}

interface PolicyPointer {
  policyId: string;
  versionId: string;
  definitionHash: string;
}

/** 活动级政策选择：指针必须在目录里；inherit 落到目录默认版本。 */
function readPolicyPointer(db: MockDb, kind: 'time' | 'contribution', raw: unknown): PolicyPointer | null {
  const selection = asRecord(raw);
  const value = selection ? asRecord(selection.activity) : null;
  if (!value) return null;
  const catalog = kind === 'time' ? db.catalog.timePolicies : db.catalog.contributionPolicies;
  const invalid = kind === 'time' ? 20210 : 20252;
  const fallback = catalog[0];
  if (!fallback) throw fail.badRequest('当前政策引用不可用于新的选择', invalid);
  if (value.mode === 'inherit')
    return {
      policyId: fallback.policyId,
      versionId: fallback.versionId,
      definitionHash: fallback.definitionHash,
    };
  const pointer = asRecord(value.pointer);
  if (!pointer)
    throw fail.badRequest(
      kind === 'time' ? '活动时长政策选择无效' : '活动贡献政策选择无效',
      kind === 'time' ? 20205 : 20247,
    );
  const match = catalog.find(
    (entry) =>
      entry.versionId === pointer.versionId &&
      entry.policyId === pointer.policyId &&
      entry.definitionHash === pointer.definitionHash,
  );
  if (!match) throw fail.badRequest('当前政策引用不可用于新的选择', invalid);
  return { policyId: match.policyId, versionId: match.versionId, definitionHash: match.definitionHash };
}

/** 指标选择：metricSetPointer 必须命中目录里的指标集。 */
function applyMetricSelection(db: MockDb, activity: MockActivity, raw: unknown): void {
  const selection = asRecord(raw);
  if (!selection) return;
  const requirement = selection.metricRequirementCode;
  if (requirement !== 'not_required' && requirement !== 'required')
    throw fail.badRequest('活动指标选择无效', 20174);
  const pointer = asRecord(selection.metricSetPointer);
  const set = pointer
    ? db.catalog.metricSets.find(
        (candidate) => candidate.id === pointer.id && candidate.definitionHash === pointer.definitionHash,
      )
    : undefined;
  if (requirement === 'required' && !set) throw fail.badRequest('指标集不存在', 20167);
  if (requirement === 'not_required' && selection.metricSetPointer !== null)
    throw fail.badRequest('无需填报时不能指定指标集', 20174);
  const existing = db.outcomes[activity.id];
  db.outcomes[activity.id] = {
    metricRequirementCode: requirement,
    metricSelectionRevision: (existing?.metricSelectionRevision ?? 0) + 1,
    metricSetVersionId: set?.id ?? null,
    metricSetName: set?.name ?? null,
    selectable: true,
    revisions: existing?.revisions ?? [],
    confirmedRevisionId: existing?.confirmedRevisionId ?? null,
    candidates: existing?.candidates ?? [],
  };
}

/** 活动级时长 / 贡献政策选择落库（策略域的集合，由创建命令原子写入）。 */
function applyPolicySelections(
  ctx: RouteContext,
  activity: MockActivity,
  body: Record<string, unknown>,
): void {
  const time = readPolicyPointer(ctx.db, 'time', body.timePolicySelection);
  const contribution = readPolicyPointer(ctx.db, 'contribution', body.contributionPolicySelection);
  if (!time && !contribution) return;
  const now = ctx.now.toISOString();
  const existing = ctx.db.policySelections[activity.id];
  const build = (pointer: PolicyPointer, code: string) => ({
    selectionRevisionId: ctx.id(code),
    revision: 1,
    selectionHash: hash(activity.id, code, pointer.versionId),
    createdAt: now,
    items: [
      {
        scope: { layerCode: 'activity' as const, sessionId: null, positionId: null },
        selection: { mode: 'explicit' as const, pointer },
      },
    ],
  });
  ctx.db.policySelections[activity.id] = {
    time: time ? build(time, 'tsel') : (existing?.time ?? null),
    contribution: contribution ? build(contribution, 'csel') : (existing?.contribution ?? null),
  };
}

function emergencyFollowUps(db: MockDb, activity: MockActivity): AppEmergencyCreationFollowUpDto[] {
  const sessions = activeSessions(db, activity.id);
  const hasPosition = db.positions.some(
    (position) => position.activityId === activity.id && !position.deletedAt,
  );
  const hasDetailedLocation = sessions.some((session) => !!session.meetingPoint || !!session.executionPoint);
  const statusOf: Record<
    (typeof EMERGENCY_FOLLOW_UP_CODES)[number],
    AppEmergencyCreationFollowUpDto['statusCode']
  > = {
    session: sessions.length > 0 ? 'verified' : 'pending',
    position: hasPosition ? 'verified' : 'pending',
    detailed_location: hasDetailedLocation ? 'verified' : 'pending',
    equipment: 'unrepresentable',
    attendance: 'pending',
    outcome: 'unrepresentable',
    incident_relation: 'unrepresentable',
  };
  return EMERGENCY_FOLLOW_UP_CODES.map((itemCode) => ({ itemCode, statusCode: statusOf[itemCode] }));
}

function creationResult(
  activity: MockActivity,
  mode: CreationMode,
  replayed: boolean,
  followUpItems: AppEmergencyCreationFollowUpDto[],
): AppActivityCreationResultDto {
  return {
    activity: { activityId: activity.id, createdAt: activity.createdAt, createdStatusCode: 'draft' },
    mode,
    replayed,
    followUpItems,
  };
}

/** 创建命令的幂等：同一调用者 + 同一 operationKey + 同一内容重放；换内容按模式给冲突码。 */
function creationCommand(
  ctx: RouteContext,
  mode: CreationMode,
  body: Record<string, unknown>,
  run: () => AppActivityCreationResultDto,
): AppActivityCreationResultDto {
  const key = text(body.operationKey);
  if (!key || key.length < 8 || key.length > 128) throw fail.badRequest('operationKey 需为 8–128 位字符');
  const id = `create-${mode}:${ctx.user?.id ?? ''}:${key}`;
  const fingerprint = JSON.stringify(body);
  const existing = ctx.db.opKeys[id];
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      if (mode === 'quick') throw fail.conflict('从模板创建活动的操作键与首次请求不一致', 20162);
      throw fail.badRequest('创建请求内容与首次请求不一致');
    }
    const first = existing.result as AppActivityCreationResultDto;
    const activity = ctx.db.activities.find((candidate) => candidate.id === first.activity.activityId);
    return {
      ...first,
      replayed: true,
      followUpItems:
        activity && mode === 'emergency' ? emergencyFollowUps(ctx.db, activity) : first.followUpItems,
    };
  }
  const result = run();
  ctx.db.opKeys[id] = { fingerprint, result };
  return result;
}

/** 紧急呼叫：冻结受众（呼叫组织含子树，或指定成员）并给每人一条定向通知。 */
function queueEmergencyCall(
  ctx: RouteContext,
  activity: MockActivity,
  coarseLocation: string,
  organizationIds: string[],
  memberIds: string[],
): number {
  const subtree = new Set<string>(organizationIds);
  for (const organization of ctx.db.organizations) {
    if (organization.parentId && subtree.has(organization.parentId)) subtree.add(organization.id);
  }
  const recipients = ctx.db.members.filter((member) => {
    if (member.status !== 'ACTIVE' || member.id === activity.initiatorMemberId) return false;
    if (memberIds.length > 0) return memberIds.includes(member.id);
    return member.organizationIds.some((organizationId) => subtree.has(organizationId));
  });
  const publishedAt = ctx.now.toISOString();
  const range = `${bj(activity.startAt).format('M月D日 HH:mm')}–${bj(activity.endAt).format('HH:mm')}`;
  for (const recipient of recipients) {
    ctx.db.notifications.push({
      id: ctx.id('ntf'),
      title: `紧急呼叫：${activity.title}`,
      body: `${range} · ${coarseLocation}。请尽快确认能否参加。`,
      notificationTypeCode: 'emergency',
      visibilityCode: 'member',
      pinned: false,
      publishedAt,
      createdAt: publishedAt,
      targetMemberId: recipient.id,
    });
  }
  return recipients.length;
}

// ───────────────────────── 发布审核 ─────────────────────────

function assertInitialPublishable(activity: MockActivity, now: Date): void {
  if (activity.statusCode !== 'draft') throw fail.conflict('活动当前状态不允许此操作', 20030);
  assertCoreConsistent(activity);
  if (Date.parse(activity.endAt) <= now.getTime())
    throw fail.conflict('活动结束时间已过，不能提交发布审核', 20030);
  if (activity.registrationDeadline && Date.parse(activity.registrationDeadline) < now.getTime()) {
    throw fail.conflict('活动报名已截止', 20123);
  }
}

function createReview(
  ctx: RouteContext,
  activity: MockActivity,
  requestType: MockPublishReview['requestType'],
  submittedTitle = activity.title,
): MockPublishReview {
  const review: MockPublishReview = {
    submittedTitle,
    requestId: ctx.id('review'),
    submittedByUserId: requireUser(ctx).id,
    submittedByMemberId: requireMember(ctx).id,
    requestType,
    requestVersion: (activity.publishReview?.requestVersion ?? 0) + 1,
    status: 'pending',
    reviewNote: null,
    submittedAt: ctx.now.toISOString(),
    reviewedAt: null,
    directPublish: false,
  };
  // 只在生成新申请时留存前一份，移交与读取均不清空历史。
  if (activity.publishReview) (activity.previousPublishReviews ??= []).push(activity.publishReview);
  activity.publishReview = review;
  touch(activity, ctx.now);
  syncClosure(ctx.db, activity, ctx.now);
  return review;
}

/** 初次发布审核：发起人提交；紧急活动在补齐事项完成前不能走正式发布。 */
function submitInitial(
  ctx: RouteContext,
  activity: MockActivity,
  member: MockMember,
  body: Record<string, unknown>,
): ActivityPublishReviewResponseDto {
  if (!isInitiator(activity, member.id)) throw fail.forbidden();
  if (activity.origin === 'emergency')
    throw fail.conflict('紧急活动补齐事项完成前不能提交正式发布审核', 20030);
  const run = () => {
    if (body.expectedInitialDraftHash !== undefined) {
      const current = mockInitialDraft(ctx.db, activity);
      if (body.expectedRegistrationFormVersion !== (current.registrationForm?.version ?? null))
        throw fail.conflict('报名表已更新，请重新核对', 21036);
      if (body.expectedInitialDraftHash !== current.hash)
        throw fail.conflict('草稿已更新，请重新核对', 20144);
    }
    assertInitialPublishable(activity, ctx.now);
    assertPlace(
      activity.isOnline ?? false,
      activity.location,
      activity.locationLongitude,
      activity.locationLatitude,
      activity.defaultLocationRequired,
    );
    for (const s of activeSessions(ctx.db, activity.id)) {
      if (s.statusCode === 'scheduled')
        assertPlace(activity.isOnline ?? false, s.locationText, s.longitude, s.latitude, s.locationRequired);
    }
    if (activity.publishReview?.status === 'pending') throw fail.conflict('活动已有待处理的发布审核', 20032);
    return {
      ...toReview(ctx.db, activity, createReview(ctx, activity, 'initial')),
      ...(body.operationKey ? { operationKey: body.operationKey } : {}),
      ...(body.expectedRegistrationFormVersion !== undefined
        ? { expectedRegistrationFormVersion: body.expectedRegistrationFormVersion } : {}),
    };
  };
  return text(body.operationKey) ? replayable(ctx, 'review-submit', activity.id, body, 20143, run) : run();
}

/** 变更审核：负责人提交已发布活动的修改提案；批准前不改活动本身。 */
function submitChange(
  ctx: RouteContext,
  activity: MockActivity,
  member: MockMember,
  patch: Record<string, unknown>,
  keyBody: Record<string, unknown> | null,
): ActivityPublishReviewResponseDto {
  if (!isOwner(activity, member.id)) throw fail.forbidden();
  if (activity.statusCode !== 'published') throw fail.conflict('活动当前状态不允许此操作', 20030);
  const run = () => {
    if (
      keyBody?.expectedWorkflowRevision !== undefined &&
      keyBody.expectedWorkflowRevision !== activity.workflowRevision
    ) {
      throw fail.conflict('活动审核快照无效或已过期', 20022);
    }
    if (activity.publishReview?.status === 'pending') throw fail.conflict('活动已有待处理的发布审核', 20032);
    const next = readCore(patch);
    checkLocationPatch(activity, next);
    if (next.organizationId && next.organizationId !== activity.organizationId)
      throw fail.conflict('活动审核快照无效或已过期', 20022);
    assertCoreConsistent({ ...activity, ...next });
    return toReview(ctx.db, activity, createReview(ctx, activity, 'change', next.title));
  };
  return keyBody ? replayable(ctx, 'review-submit', activity.id, keyBody, 20143, run) : run();
}

const MY_REVIEWS = '/api/app/v1/my/activity-publish-reviews';

// 申请跟随提交时的账号和队员。交接后按活动查到的现任负责人不一定是提交人。
function ownSubmission(
  ctx: RouteContext,
  activity: MockActivity,
  review: MockPublishReview,
) {
  return !activity.deletedAt && !review.directPublish &&
    review.submittedByUserId === requireUser(ctx).id &&
    review.submittedByMemberId === requireMember(ctx).id &&
    (review.requestType === 'change' || (review.requestType === 'initial' &&
      (review.status !== 'pending' ||
        (activity.statusCode === 'draft' && activity.initiatorMemberId === review.submittedByMemberId))));
}

function pendingReviews(ctx: RouteContext) {
  requireMember(ctx);
  const page = qNum(ctx.query, 'page', 'page' in ctx.query ? NaN : 1);
  const pageSize = qNum(ctx.query, 'pageSize', 'pageSize' in ctx.query ? NaN : 20);
  if (
    Object.keys(ctx.query).some((key) => key !== 'page' && key !== 'pageSize') ||
    !Number.isSafeInteger(page) || page < 1 ||
    !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
  ) throw fail.badRequest('分页参数无效');
  const rows = ctx.db.activities.flatMap((activity): AppMyPendingActivityPublishReviewDto[] => {
    const review = activity.publishReview;
    if (review?.status !== 'pending' || !ownSubmission(ctx, activity, review)) return [];
    return [{
      id: review.requestId,
      activityId: activity.id,
      requestType: review.requestType,
      requestVersion: review.requestVersion,
      submittedAt: review.submittedAt,
      title: review.submittedTitle?.trim() ? review.submittedTitle : null,
    }];
  });
  rows.sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt) ||
    b.requestVersion - a.requestVersion || b.id.localeCompare(a.id));
  return pageOf(rows, { page, pageSize });
}

function withdrawOwnReview(ctx: RouteContext): AppMyActivityPublishReviewWithdrawalDto {
  requireMember(ctx);
  const { reviewId } = ctx.params;
  const { activityId } = ctx.body;
  const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(id);
  if (!validId(activityId) || !validId(reviewId) || Object.keys(ctx.body).length !== 1)
    throw fail.badRequest('请核对要撤回的申请');
  const activity = ctx.db.activities.find((row) => row.id === activityId);
  const review = activity?.publishReview?.requestId === reviewId
    ? activity.publishReview
    : activity?.previousPublishReviews?.find((row) => row.requestId === reviewId);
  if (!activity || !review || !ownSubmission(ctx, activity, review))
    throw fail.notFound('活动发布审核记录不存在', 20004);
  if (activity.publishReview !== review || review.status !== 'pending')
    throw fail.conflict('申请已不在审核中', 20033);
  review.status = 'withdrawn';
  touch(activity, ctx.now);
  syncClosure(ctx.db, activity, ctx.now);
  return {
    id: review.requestId,
    activityId,
    requestType: review.requestType,
    requestVersion: review.requestVersion,
    status: 'withdrawn',
  };
}

function withdrawReview(
  ctx: RouteContext,
  activity: MockActivity,
  member: MockMember,
): ActivityPublishReviewResponseDto {
  const review = activity.publishReview;
  const submitter = review
    ? review.requestType === 'initial'
      ? activity.initiatorMemberId
      : activity.ownerMemberId
    : null;
  if (!review || review.status !== 'pending' || submitter !== member.id || review.submittedByUserId !== requireUser(ctx).id)
    throw fail.notFound('活动发布审核记录不存在', 20004);
  review.status = 'withdrawn';
  touch(activity, ctx.now);
  syncClosure(ctx.db, activity, ctx.now);
  return toReview(ctx.db, activity, review);
}

// ───────────────────────── 路由 ─────────────────────────

const PLACES = '/api/app/v1/my/activity-place-presets';

function myPlaces(ctx: RouteContext) {
  requireMember(ctx);
  if (!ctx.user) throw fail.forbidden();
  const places = (ctx.db.activityPlacePresets ??= {});
  return (places[ctx.user.id] ??= []);
}

export const managedRoutes: RouteDef[] = [
  route('GET', `${MY_REVIEWS}/pending`, pendingReviews),
  route('POST', `${MY_REVIEWS}/:reviewId/withdraw`, withdrawOwnReview),

  route('GET', PLACES, (ctx) => myPlaces(ctx)),
  route('POST', PLACES, (ctx) => {
    const mine = myPlaces(ctx);
    const addressText = required(ctx.body, 'addressText', '请先在地图上选点');
    const { longitude, latitude } = ctx.body;
    if (typeof longitude !== 'number' || typeof latitude !== 'number')
      throw fail.badRequest('请先在地图上选点', 20260);
    assertPlace(false, addressText, longitude, latitude);
    const existing = mine.findIndex((row) => row.longitude === longitude && row.latitude === latitude);
    const id = existing < 0 ? ctx.id('place') : mine.splice(existing, 1)[0].id;
    const item = { id, addressText, longitude, latitude, instruction: text(ctx.body.instruction) };
    mine.unshift(item);
    return item;
  }),
  route('DELETE', `${PLACES}/:id`, (ctx) => {
    const mine = myPlaces(ctx);
    const index = mine.findIndex((row) => row.id === ctx.params.id);
    if (index >= 0) mine.splice(index, 1);
    return { id: ctx.params.id };
  }),
  route('GET', '/api/app/v1/my/activity-authoring/activity-types', (ctx) => {
    requireMember(ctx);
    return Object.entries(ACTIVITY_TYPE).map(([code, { label }]) => ({ code, label }));
  }),

  // ── 列表与创建 ──
  route('GET', BASE, (ctx) => {
    const member = requireMember(ctx);
    const statusCode = qStr(ctx.query, 'statusCode');
    const includeArchived = ctx.query.includeArchived === true || ctx.query.includeArchived === 'true';
    const items = ctx.db.activities
      .filter((activity) => !activity.deletedAt && canReadManaged(ctx.db, activity, member.id))
      .filter((activity) =>
        statusCode
          ? activity.statusCode === statusCode
          : includeArchived || activity.statusCode !== 'archived',
      )
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.id.localeCompare(a.id));
    return pageOf(
      items.map((activity) => toListItem(ctx, activity, member)),
      ctx.query,
    );
  }),

  route('POST', BASE, (ctx) => {
    const member = requireMember(ctx);
    const body = ctx.body;
    const core = { ...coreDefaults(required(body, 'organizationId', '请选择活动组织')), ...readCore(body) };
    for (const [key, message] of [
      ['title', '活动标题必填'],
      ['activityTypeCode', '请选择活动类型'],
      ['allocationModeCode', '请选择录取方式'],
      ['startAt', '活动开始时间无效'],
      ['endAt', '活动结束时间无效'],
      ['location', '请填写活动地点'],
    ] as const) {
      if (!core[key]) throw fail.badRequest(message);
    }
    assertCoreConsistent(core);
    const initiator = resolveInitiator(ctx.db, member, core.organizationId);
    const grades = parseGrades(body.gradeCodes);
    const activity = newActivity(ctx, core, initiator, 'legacy');
    saveGrades(ctx.db, activity, grades);
    return toDetail(ctx, activity, member);
  }),

  route('POST', `${BASE}/from-template`, (ctx) => {
    const member = requireMember(ctx);
    assertFormal(member);
    assertCreationAvailable(ctx.db);
    return creationCommand(ctx, 'quick', ctx.body, () => {
      const body = ctx.body;
      const organizationId = required(body, 'organizationId', '请选择活动组织');
      const template = ctx.db.catalog.templateVersions.find(
        (candidate) => candidate.id === body.templateVersionId && candidate.statusCode === 'active',
      );
      if (!template) throw fail.conflict('该活动模板版本当前不可用于创建活动', 20161);
      if (body.confirmedCapacity !== undefined && body.confirmedCapacity !== (template.capacity ?? null))
        throw fail.badRequest('名额与所选模板不一致');
      const visibility =
        body.defaultPlaceVisibilityCode === undefined
          ? 'public'
          : required(body, 'defaultPlaceVisibilityCode', '地点可见范围无效');
      if (!PLACE_VISIBILITY_CODES.includes(visibility as (typeof PLACE_VISIBILITY_CODES)[number]))
        throw fail.badRequest('地点可见范围无效');
      const places = Array.isArray(body.places) ? (body.places as AppActivityCreationPlaceDto[]) : [];
      const primaryPlace = places.find((place) => place?.roleCode === 'primary' && !place.sessionCode);
      const primary = primaryPlace?.inline;
      const placeVisibility = (place?: AppActivityCreationPlaceDto) => {
        const code = place ? (place.visibilityCode ?? 'public') : visibility;
        const accepted = PLACE_VISIBILITY_CODES.find((candidate) => candidate === code);
        if (!accepted) throw fail.badRequest('地点可见范围无效');
        return accepted;
      };
      const readPlacePoint = (
        coordinate: NonNullable<AppActivityCreationPlaceDto['inline']>['coordinate'],
      ) =>
        coordinate?.coordinateSystemCode === 'wgs84'
          ? readCore({ locationLongitude: coordinate.longitude, locationLatitude: coordinate.latitude })
          : {};
      const core: CoreInput = {
        ...coreDefaults(organizationId),
        title: required(body, 'title', '活动标题必填'),
        activityTypeCode: template.activityTypeCode,
        visibilityCode: template.visibilityCode,
        ...(body.visibilityCode === undefined ? {} : readCore({ visibilityCode: body.visibilityCode })),
        startAt: iso(body.startAt, '活动开始时间无效'),
        endAt: iso(body.endAt, '活动结束时间无效'),
        location: required(body, 'location', '请填写活动地点'),
        isOnline: body.isOnline === true,
        locationSupplement: primary?.instruction ?? null,
        capacity: template.capacity ?? null,
        registrationDeadline: optionalIso(body.registrationDeadline, '报名截止时间无效'),
        ...readPlacePoint(primary?.coordinate),
      };
      // 模板的独立场次须有自己的有效地图点，或明确改用本次活动地点。
      const templateLocation = body.useActivityLocationForUnmappedSessions
        ? core.location
        : (template.sessionLocationText ?? core.location);
      core.location = text(primary?.addressText) ?? core.location;
      const scopedPrimary = places.find(
        (place) => place?.roleCode === 'primary' && place.sessionCode === 'S1',
      );
      const sessionPoint = scopedPrimary
        ? readPlacePoint(scopedPrimary.inline?.coordinate)
        : templateLocation.trim() === core.location.trim()
          ? core
          : {};
      assertCoreConsistent(core);
      const initiator = resolveInitiator(ctx.db, member, organizationId, body.initiatorMemberId);
      const grades = parseGrades(body.gradeCodes);
      const { candidate, commit } = stageDraft(ctx);
      const activity = newActivity(candidate, core, initiator, 'quick');
      saveGrades(candidate.db, activity, grades);
      activity.templateVersionId = template.id;
      activity.placeVisibility = placeVisibility(primaryPlace);
      // 模板物化：一个与活动同期的场次，队员与前指两个岗位。
      const session = addSession(
        candidate,
        activity,
        {
          code: 'S1',
          name: `${template.family.name}主场次`,
          startAt: core.startAt,
          endAt: core.endAt,
          locationText: text(scopedPrimary?.inline?.addressText) ?? templateLocation,
          locationSupplement:
            scopedPrimary?.inline?.instruction ?? (sessionPoint === core ? core.locationSupplement : null),
          longitude: sessionPoint.locationLongitude,
          latitude: sessionPoint.locationLatitude,
          capacity: core.capacity,
          checkInOpenAt: core.startAt,
          checkInCloseAt: core.endAt,
          checkOutOpenAt: core.startAt,
          checkOutCloseAt: core.endAt,
          locationRequired: false,
          radiusMeters: null,
        },
        0,
      );
      session.placeVisibility = scopedPrimary ? placeVisibility(scopedPrimary) : activity.placeVisibility;
      addPosition(
        candidate,
        activity,
        session,
        {
          code: 'member',
          name: '队员',
          attendanceRoleCode: 'member',
          capacity: core.capacity,
          description: null,
          equipmentNotes: null,
        },
        0,
      );
      addPosition(
        candidate,
        activity,
        session,
        {
          code: 'front_command',
          name: '前指',
          attendanceRoleCode: 'front_command',
          capacity: 2,
          description: null,
          equipmentNotes: null,
        },
        1,
      );
      commit();
      return creationResult(activity, 'quick', false, []);
    });
  }),

  route('POST', `${BASE}/professional`, (ctx) => {
    const member = requireMember(ctx);
    assertFormal(member);
    assertCreationAvailable(ctx.db);
    return creationCommand(ctx, 'professional', ctx.body, () => {
      const body = ctx.body;
      const organizationId = required(body, 'organizationId', '请选择活动组织');
      const core = { ...coreDefaults(organizationId), ...readCore(body) };
      for (const [key, message] of [
        ['title', '活动标题必填'],
        ['activityTypeCode', '请选择活动类型'],
        ['allocationModeCode', '请选择录取方式'],
        ['startAt', '活动开始时间无效'],
        ['endAt', '活动结束时间无效'],
        ['location', '请填写活动地点'],
      ] as const) {
        if (!core[key]) throw fail.badRequest(message);
      }
      assertCoreConsistent(core);
      const initiator = resolveInitiator(ctx.db, member, organizationId, body.initiatorMemberId);
      // 先在副本里核对场次、岗位、资格与政策，全部成功后一次提交。
      const { candidate, commit } = stageDraft(ctx);
      const activity = newActivity(candidate, core, initiator, 'professional');
      createSessions(candidate, activity, body.sessions);
      const rules = createdRules(candidate.db, activity, body.qualificationRuleSets);
      if (rules.length) candidate.db.qualificationRules[activity.id] = rules;
      applyMetricSelection(candidate.db, activity, body.metricSelection);
      applyPolicySelections(candidate, activity, body);
      commit();
      return creationResult(activity, 'professional', false, []);
    });
  }),

  route('POST', `${BASE}/emergency`, (ctx) => {
    const member = requireMember(ctx);
    assertFormal(member);
    assertCreationAvailable(ctx.db);
    return creationCommand(ctx, 'emergency', ctx.body, () => {
      const body = ctx.body;
      const organizationId = required(body, 'organizationId', '请选择活动组织');
      const core = {
        ...coreDefaults(organizationId),
        ...readCore(body),
        isPublicRegistration: false,
        registrationModeCode: 'admin_only' as const,
      };
      for (const [key, message] of [
        ['title', '活动标题必填'],
        ['activityTypeCode', '请选择活动类型'],
        ['allocationModeCode', '请选择录取方式'],
        ['startAt', '活动开始时间无效'],
        ['endAt', '活动结束时间无效'],
        ['location', '请填写活动地点'],
      ] as const) {
        if (!core[key]) throw fail.badRequest(message);
      }
      assertCoreConsistent(core);
      const organizationIds = Array.isArray(body.organizationIds) ? body.organizationIds.map(String) : [];
      const memberIds = Array.isArray(body.memberIds) ? body.memberIds.map(String) : [];
      if ((organizationIds.length === 0) === (memberIds.length === 0))
        throw fail.badRequest('呼叫组织与呼叫成员须且只需提供一个非空集合');
      const options = ctx.db.organizations.filter(
        (organization) => organization.parentId !== null && member.organizationIds.includes(organization.id),
      );
      if (organizationIds.some((id) => !options.some((option) => option.id === id)))
        throw fail.forbidden('呼叫组织不在你获准的范围内');
      if (
        memberIds.some(
          (id) =>
            !ctx.db.members.some(
              (candidate) =>
                candidate.id === id &&
                candidate.status === 'ACTIVE' &&
                candidate.organizationIds.some((org) => member.organizationIds.includes(org)),
            ),
        )
      ) {
        throw fail.forbidden('呼叫成员不在你获准的组织范围内');
      }
      const initiator = resolveInitiator(ctx.db, member, organizationId, body.initiatorMemberId ?? member.id);
      const coarseLocation = required(body, 'coarseLocation', '请填写通知中显示的大致区域');
      if (coarseLocation.length > 200) throw fail.badRequest('大致区域最多 200 字');
      const activity = newActivity(ctx, core, initiator, 'emergency');
      applyMetricSelection(ctx.db, activity, body.metricSelection);
      applyPolicySelections(ctx, activity, body);
      queueEmergencyCall(ctx, activity, coarseLocation, organizationIds, memberIds);
      return creationResult(activity, 'emergency', false, emergencyFollowUps(ctx.db, activity));
    });
  }),

  // ── 选项与控制面 ──
  route('GET', `${BASE}/organization-options`, (ctx) => {
    const member = requireMember(ctx);
    assertFormal(member);
    const items: AppActivityInitiationOrganizationOptionDto[] = sortBy(
      ctx.db.organizations.filter(
        (organization) => organization.parentId !== null && member.organizationIds.includes(organization.id),
      ),
      (organization) => organization.pathLabel,
    ).map((organization) => ({
      organizationId: organization.id,
      name: organization.name,
      pathLabel: organization.pathLabel,
      source: 'membership',
      membershipType: organization.id === member.primaryOrganizationId ? 'PRIMARY' : 'SECONDARY',
    }));
    return items;
  }),

  route('GET', `${BASE}/template-version-options`, (ctx) => {
    const member = requireMember(ctx);
    assertInitiationEligible(ctx.db, member, required(ctx.query, 'organizationId', 'organizationId 必填'));
    const items: AppActivityTemplateVersionOptionDto[] = ctx.db.catalog.templateVersions
      .filter((template) => template.statusCode === 'active')
      .map(({ sessionLocationText: _sessionLocationText, capacity: _capacity, ...option }) => option);
    return pageOf(items, ctx.query);
  }),

  route('GET', `${BASE}/time-policy-options`, (ctx) => {
    const member = requireMember(ctx);
    assertInitiationEligible(ctx.db, member, required(ctx.query, 'organizationId', 'organizationId 必填'));
    const plannedFrom = iso(ctx.query.plannedFrom, 'plannedFrom 必填');
    const plannedUntil = iso(ctx.query.plannedUntil, 'plannedUntil 必填');
    return pageOf(
      ctx.db.catalog.timePolicies.filter(
        (policy) =>
          Date.parse(policy.effectiveFrom) <= Date.parse(plannedUntil) &&
          (policy.effectiveUntil === null || Date.parse(policy.effectiveUntil) >= Date.parse(plannedFrom)),
      ),
      ctx.query,
    );
  }),

  route('GET', `${BASE}/contribution-policy-options`, (ctx) => {
    const member = requireMember(ctx);
    assertInitiationEligible(ctx.db, member, required(ctx.query, 'organizationId', 'organizationId 必填'));
    const plannedFrom = iso(ctx.query.plannedFrom, 'plannedFrom 必填');
    const plannedUntil = iso(ctx.query.plannedUntil, 'plannedUntil 必填');
    return pageOf(
      ctx.db.catalog.contributionPolicies.filter(
        (policy) =>
          Date.parse(policy.effectiveFrom) <= Date.parse(plannedUntil) &&
          (policy.effectiveUntil === null || Date.parse(policy.effectiveUntil) >= Date.parse(plannedFrom)),
      ),
      ctx.query,
    );
  }),

  route('GET', `${BASE}/metric-set-options`, (ctx) => {
    const member = requireMember(ctx);
    assertInitiationEligible(ctx.db, member, required(ctx.query, 'organizationId', 'organizationId 必填'));
    const items: AppActivityMetricSetOptionDto[] = ctx.db.catalog.metricSets;
    return pageOf(items, ctx.query);
  }),

  route('GET', `${BASE}/control-plane/status`, (ctx) => {
    requireMember(ctx);
    return controlPlane(ctx.db);
  }),

  // ── 本体 ──
  route('GET', `${BASE}/:activityId`, (ctx) => {
    const member = requireMember(ctx);
    const activity = loadManaged(ctx, ctx.params.activityId);
    if (String(ctx.query.includeInitialDraftConfirmation) === 'true' &&
        activity.statusCode === 'draft' && isInitiator(activity, member.id) &&
        activity.publishReview?.status !== 'pending' && activity.origin !== 'emergency') {
      return { ...toDetail(ctx, activity, member), initialDraftConfirmation: mockInitialDraft(ctx.db, activity) };
    }
    return toDetail(ctx, activity, member);
  }),

  route('PATCH', `${BASE}/:activityId`, (ctx) => {
    const member = requireMember(ctx);
    const activity = loadInitiated(ctx, ctx.params.activityId);
    const fields = Object.keys(ctx.body).filter((key) => ctx.body[key] !== undefined);
    if (fields.length === 0) throw fail.badRequest('没有需要更新的字段');
    // 展示字段白名单只对已发布活动生效；终态活动一律拒改（后端 managed 分支）。
    const displayOnly =
      activity.statusCode === 'published' &&
      fields.every((field) => PUBLISHED_DISPLAY_FIELDS.includes(field));
    if (activity.statusCode !== 'draft' && !displayOnly) {
      if (activity.statusCode === 'published') throw fail.conflict('已发布活动修改需先提交审核', 20037);
      throw fail.conflict('活动当前状态不允许此操作', 20030);
    }
    if (!displayOnly && activity.publishReview?.status === 'pending')
      throw fail.conflict('活动已有待处理的发布审核', 20032);
    const expected = ctx.body.expectedUpdatedAt;
    if (
      activity.statusCode === 'draft' &&
      expected !== undefined &&
      (typeof expected !== 'string' || Date.parse(expected) !== Date.parse(activity.updatedAt))
    ) {
      throw fail.conflict('草稿已更新，请核对最新内容后再保存。', 20255);
    }
    const next = readCore(ctx.body);
    checkLocationPatch(activity, next);
    if (next.isOnline !== undefined && next.isOnline !== (activity.isOnline ?? false)) {
      for (const s of activeSessions(ctx.db, activity.id)) {
        if (s.statusCode === 'scheduled')
          assertPlace(next.isOnline, s.locationText, s.longitude, s.latitude, s.locationRequired);
      }
    }
    if (next.startAt !== undefined || next.endAt !== undefined || next.registrationDeadline !== undefined)
      assertCoreConsistent({ ...activity, ...next });
    if (next.organizationId && next.organizationId !== activity.organizationId) {
      const organization = ctx.db.organizations.find((candidate) => candidate.id === next.organizationId);
      if (!organization) throw fail.notFound('组织不存在', 11001);
      if (organization.parentId === null) throw fail.badRequest('活动不允许挂在组织根节点', 20011);
    }
    saveGrades(ctx.db, activity, parseGrades(ctx.body.gradeCodes));
    if (next.title !== undefined) activity.title = next.title;
    if (next.activityTypeCode !== undefined) activity.activityTypeCode = next.activityTypeCode;
    if (next.allocationModeCode !== undefined) activity.allocationModeCode = next.allocationModeCode;
    if (next.organizationId !== undefined) activity.organizationId = next.organizationId;
    if (next.startAt !== undefined) activity.startAt = next.startAt;
    if (next.endAt !== undefined) activity.endAt = next.endAt;
    if (next.isOnline !== undefined) {
      activity.isOnline = next.isOnline;
      if (next.isOnline) {
        activity.locationLongitude = null;
        activity.locationLatitude = null;
      }
    }
    if (next.locationSupplement !== undefined) activity.locationSupplement = next.locationSupplement;
    if (next.location !== undefined) activity.location = next.location;
    if (next.description !== undefined) activity.description = next.description;
    if (next.content !== undefined) activity.content = next.content;
    if (next.locationLongitude !== undefined) activity.locationLongitude = next.locationLongitude;
    if (next.locationLatitude !== undefined) activity.locationLatitude = next.locationLatitude;
    if (next.capacity !== undefined) activity.capacity = next.capacity;
    if (next.genderRequirementCode !== undefined) activity.genderRequirementCode = next.genderRequirementCode;
    if (next.registrationDeadline !== undefined) activity.registrationDeadline = next.registrationDeadline;
    if (next.registrationNotes !== undefined) activity.registrationNotes = next.registrationNotes;
    if (next.isPublicRegistration !== undefined) activity.isPublicRegistration = next.isPublicRegistration;
    if (next.requiresInsurance !== undefined) activity.requiresInsurance = next.requiresInsurance;
    if (next.registrationModeCode !== undefined) activity.registrationModeCode = next.registrationModeCode;
    if (next.visibilityCode !== undefined) activity.visibilityCode = next.visibilityCode;
    if (next.defaultLocationRequired !== undefined)
      activity.defaultLocationRequired = next.defaultLocationRequired;
    if (next.defaultCheckInRadiusMeters !== undefined)
      activity.defaultCheckInRadiusMeters = next.defaultCheckInRadiusMeters;
    if (next.archiveWaitingDays !== undefined) activity.archiveWaitingDays = next.archiveWaitingDays;
    activity.workflowRevision += 1;
    touch(activity, ctx.now);
    return toDetail(ctx, activity, member);
  }),

  route('DELETE', `${BASE}/:activityId`, (ctx) => {
    loadInitiated(ctx, ctx.params.activityId);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    if (activity.statusCode !== 'draft') {
      if (activity.statusCode === 'published') throw fail.conflict('已发布活动修改需先提交审核', 20037);
      throw fail.conflict('活动当前状态不允许此操作', 20030);
    }
    if (activity.publishReview) throw fail.conflict('活动已有发布审核记录，不能删除', 20030);
    if (
      activeRegistrations(ctx.db, activity.id).length > 0 ||
      ctx.db.participations.some((participation) => participation.activityId === activity.id)
    ) {
      throw fail.conflict('该项已关联报名或考勤记录，不能删除。', 20127);
    }
    activity.deletedAt = ctx.now.toISOString();
    touch(activity, ctx.now);
    return { ...toProjection(activity), coverImageUrl: null, galleryImageUrls: [] };
  }),

  route('POST', `${BASE}/:activityId/clone`, (ctx) => {
    const member = requireMember(ctx);
    const source = findActivity(ctx.db, ctx.params.activityId);
    assertLifecycleAuthority(ctx, source, member, 'clone');
    const organizationId = text(ctx.body.organizationId) ?? source.organizationId;
    const initiator = resolveInitiator(ctx.db, member, organizationId);
    const shift = cloneShift(source.startAt, ctx.body.newDate, ctx.now);
    const core: CoreInput = {
      title: text(ctx.body.title) ?? source.title,
      activityTypeCode: source.activityTypeCode,
      allocationModeCode: source.allocationModeCode,
      organizationId,
      startAt: shift(source.startAt),
      endAt: shift(source.endAt),
      location: source.location,
      isOnline: source.isOnline,
      locationSupplement: source.locationSupplement,
      locationLongitude: source.locationLongitude,
      locationLatitude: source.locationLatitude,
      description: source.description,
      capacity: source.capacity,
      genderRequirementCode: source.genderRequirementCode,
      registrationDeadline:
        ctx.body.newDate === undefined &&
        source.registrationDeadline &&
        Date.parse(source.registrationDeadline) > ctx.now.getTime()
          ? source.registrationDeadline
          : null,
      registrationNotes: source.registrationNotes,
      isPublicRegistration: source.isPublicRegistration,
      requiresInsurance: source.requiresInsurance,
      registrationModeCode: source.registrationModeCode ?? 'open_apply',
      visibilityCode: source.visibilityCode ?? 'internal',
      defaultLocationRequired: source.defaultLocationRequired ?? false,
      defaultCheckInRadiusMeters: source.defaultCheckInRadiusMeters,
      archiveWaitingDays: source.archiveWaitingDays,
    };
    const created = newActivity(ctx, core, initiator, source.origin);
    created.templateVersionId = source.templateVersionId;
    // 只复制配置：场次、岗位、报名表、资格规则；封面与相册不复制（附件归属源活动）。
    const sessionIds = new Map<string, string>();
    const positionIds = new Map<string, string>();
    for (const sourceSession of activeSessions(ctx.db, source.id)) {
      const session = addSession(
        ctx,
        created,
        {
          code: sourceSession.code,
          name: sourceSession.name,
          startAt: shift(sourceSession.startAt),
          endAt: shift(sourceSession.endAt),
          locationText: sourceSession.locationText,
          locationSupplement: sourceSession.locationSupplement ?? null,
          longitude: sourceSession.longitude,
          latitude: sourceSession.latitude,
          meetingPoint: sourceSession.meetingPoint,
          capacity: sourceSession.capacity,
          checkInOpenAt: shift(sourceSession.checkInOpenAt),
          checkInCloseAt: shift(sourceSession.checkInCloseAt),
          checkOutOpenAt: shift(sourceSession.checkOutOpenAt),
          checkOutCloseAt: shift(sourceSession.checkOutCloseAt),
          locationRequired: sourceSession.locationRequired,
          radiusMeters: sourceSession.radiusMeters,
        },
        sourceSession.sortOrder,
      );
      if (sourceSession.preparationStartAt) {
        session.preparationStartAt = shift(sourceSession.preparationStartAt);
      }
      sessionIds.set(sourceSession.id, session.id);
      for (const sourcePosition of ctx.db.positions.filter(
        (position) => position.sessionId === sourceSession.id && !position.deletedAt,
      )) {
        const position = addPosition(
          ctx,
          created,
          session,
          {
            code: sourcePosition.code,
            name: sourcePosition.name,
            attendanceRoleCode: sourcePosition.attendanceRoleCode,
            capacity: sourcePosition.capacity,
            description: sourcePosition.description,
            equipmentNotes: sourcePosition.equipmentNotes,
          },
          sourcePosition.sortOrder,
        );
        if (sourcePosition.startAt) position.startAt = shift(sourcePosition.startAt);
        if (sourcePosition.endAt) position.endAt = shift(sourcePosition.endAt);
        positionIds.set(sourcePosition.id, position.id);
      }
    }
    const form = ctx.db.registrationForms[source.id];
    if (form)
      ctx.db.registrationForms[created.id] = {
        version: 1,
        fields: form.fields.map((field) => ({ ...field })),
      };
    const rules = ctx.db.qualificationRules[source.id];
    if (rules) {
      ctx.db.qualificationRules[created.id] = rules.map((set) => ({
        version: 1,
        rules: set.rules.map((rule) => ({ ...rule })),
        scope: {
          sessionId: set.scope.sessionId ? (sessionIds.get(set.scope.sessionId) ?? null) : null,
          positionId: set.scope.positionId ? (positionIds.get(set.scope.positionId) ?? null) : null,
        },
      }));
    }
    const outcome = ctx.db.outcomes[source.id];
    if (outcome) {
      ctx.db.outcomes[created.id] = {
        ...outcome,
        metricSelectionRevision: 0,
        revisions: [],
        confirmedRevisionId: null,
        candidates: [],
      };
    }
    const policies = ctx.db.policySelections[source.id];
    if (policies) {
      const remap = (state: typeof policies.time) =>
        state
          ? {
              ...state,
              revision: 0,
              selectionRevisionId: null,
              items: state.items.map((item) => ({
                ...item,
                scope: {
                  ...item.scope,
                  sessionId: item.scope.sessionId ? (sessionIds.get(item.scope.sessionId) ?? null) : null,
                  positionId: item.scope.positionId ? (positionIds.get(item.scope.positionId) ?? null) : null,
                },
              })),
            }
          : null;
      ctx.db.policySelections[created.id] = {
        time: remap(policies.time),
        contribution: remap(policies.contribution),
      };
    }
    return { activityId: created.id };
  }),

  // ── 生命周期 ──
  route('POST', `${BASE}/:activityId/publish-reviews`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    if (ctx.body.confirmation !== true) throw fail.badRequest('请先确认提交发布审核');
    return submitInitial(ctx, activity, member, ctx.body);
  }),

  route('POST', `${BASE}/:activityId/submit-publish-review`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    return submitInitial(ctx, activity, member, {});
  }),

  route('POST', `${BASE}/:activityId/direct-publish`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    if (activity.publishReview?.status === 'pending' && activity.publishReview.requestType === 'initial') {
      throw fail.conflict('活动已有待处理的发布审核', 20032);
    }
    // 后端已把直接发布降级为「发起审核」的兼容入口：从不直接批准。
    submitInitial(ctx, activity, member, {
      operationKey: `compat-publish:${ctx.id('op')}`,
      confirmation: true,
    });
    return toDetail(ctx, activity, member);
  }),

  route('POST', `${BASE}/:activityId/change-reviews`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    if (ctx.body.confirmation !== true) throw fail.badRequest('请先确认提交变更审核');
    const patch = asRecord(ctx.body.activityPatch);
    if (!patch) throw fail.badRequest('activityPatch 必填');
    return submitChange(ctx, activity, member, patch, ctx.body);
  }),

  route('POST', `${BASE}/:activityId/submit-change-review`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    const patch = asRecord(ctx.body.activity);
    if (!patch) throw fail.badRequest('activity 必填');
    return submitChange(ctx, activity, member, patch, null);
  }),

  route('POST', `${BASE}/:activityId/reviews/withdraw`, (ctx) => {
    const member = requireMember(ctx);
    return withdrawReview(ctx, findActivity(ctx.db, ctx.params.activityId), member);
  }),

  route('POST', `${BASE}/:activityId/withdraw-publish-review`, (ctx) => {
    const member = requireMember(ctx);
    return withdrawReview(ctx, findActivity(ctx.db, ctx.params.activityId), member);
  }),

  route('POST', `${BASE}/:activityId/cancel`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    const body = ctx.body;
    if (body.strongConfirmed !== true) throw fail.badRequest('请先确认取消活动');
    const reason = required(body, 'reason', '请填写取消原因');
    assertLifecycleAuthority(ctx, activity, member, 'cancel');
    return replayable(ctx, 'cancel', activity.id, body, 20142, () => {
      if (ctx.now.getTime() >= Date.parse(firstSessionStart(ctx.db, activity)))
        throw fail.conflict('活动首场已开始，不能取消', 20030);
      if (activity.statusCode !== 'draft' && activity.statusCode !== 'published')
        throw fail.conflict('活动当前状态不允许此操作', 20030);
      const superseded = new Set(
        ctx.db.punchEvents
          .filter((event) => event.activityId === activity.id && event.targetEventId)
          .map((event) => event.targetEventId as string),
      );
      const hasFacts = ctx.db.punchEvents.some(
        (event) =>
          event.activityId === activity.id &&
          ['check_in', 'check_out', 'early_departure_close'].includes(event.eventTypeCode) &&
          !superseded.has(event.id),
      );
      if (hasFacts) throw fail.conflict('活动已有现场打卡记录，不能取消', 20030);
      if (activity.publishReview?.status === 'pending') activity.publishReview.status = 'cancelled';
      activity.statusCode = 'cancelled';
      touch(activity, ctx.now);
      syncClosure(ctx.db, activity, ctx.now);
      const result: AppActivityLifecycleResultDto = {
        activityId: activity.id,
        statusCode: 'cancelled',
        occurredAt: ctx.now.toISOString(),
        reason: toNullable(reason),
      };
      return result;
    });
  }),

  route('POST', `${BASE}/:activityId/complete`, (ctx) => {
    const activity = loadOwned(ctx, ctx.params.activityId);
    if (activity.publishReview?.requestType === 'change' && activity.publishReview.status === 'pending')
      throw fail.conflict('活动已有待处理的发布审核', 20032);
    if (activity.statusCode !== 'published' || Date.parse(activity.endAt) >= ctx.now.getTime())
      throw fail.conflict('活动当前状态不允许此操作', 20030);
    const run = ctx.db.settlement[activity.id]?.run;
    if (run ? !run.currentPostedVersion || !['posted', 'closed'].includes(run.statusCode)
      : activeSessions(ctx.db, activity.id).some(s => s.statusCode === 'scheduled') ||
        ctx.db.participations.some(row => row.activityId === activity.id) ||
        ctx.db.punchEvents.some(row => row.activityId === activity.id)) {
      throw fail.conflict('考勤结算尚未入账，请先完成结算入账。', 20030);
    }
    activity.statusCode = 'completed';
    touch(activity, ctx.now);
    syncClosure(ctx.db, activity, ctx.now);
    return { activityId: activity.id, statusCode: 'completed' };
  }),

  route('POST', `${BASE}/:activityId/terminate`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    const body = ctx.body;
    const reason = required(body, 'reason', '请填写终止原因');
    assertLifecycleAuthority(ctx, activity, member, 'terminate');
    return replayable(ctx, 'terminate', activity.id, body, 20142, () => {
      if (activity.statusCode !== 'published') throw fail.conflict('活动当前状态不允许此操作', 20030);
      if (ctx.now.getTime() < Date.parse(firstSessionStart(ctx.db, activity)))
        throw fail.conflict('活动尚未开始，不能提前终止', 20030);
      const occurredAt = ctx.now.toISOString();
      // 未结束场次的签到码立即作废，避免终止后继续签到。
      const unfinished = new Set(
        activeSessions(ctx.db, activity.id)
          .filter((session) => Date.parse(session.endAt) > ctx.now.getTime())
          .map((session) => session.id),
      );
      for (const credential of ctx.db.qrCredentials) {
        if (
          credential.activityId === activity.id &&
          unfinished.has(credential.sessionId) &&
          credential.actionCode === 'check_in' &&
          credential.statusCode === 'active'
        ) {
          credential.statusCode = 'revoked';
          credential.revokedAt = occurredAt;
        }
      }
      for (const session of activeSessions(ctx.db, activity.id)) {
        if (unfinished.has(session.id)) {
          session.terminationCheckOutDeadline = new Date(ctx.now.getTime() + 30 * 60_000).toISOString();
        }
      }
      activity.statusCode = 'terminated';
      activity.terminatedAt = occurredAt;
      touch(activity, ctx.now);
      syncClosure(ctx.db, activity, ctx.now);
      const result: AppActivityLifecycleResultDto = {
        activityId: activity.id,
        statusCode: 'terminated',
        occurredAt,
        reason: toNullable(reason),
      };
      return result;
    });
  }),

  route('POST', `${BASE}/:activityId/archive`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    assertLifecycleAuthority(ctx, activity, member, 'archive');
    return replayable(ctx, 'archive', activity.id, ctx.body, 20142, () => {
      if (!ARCHIVABLE_STATUSES.includes(activity.statusCode))
        throw fail.conflict('活动当前状态不允许此操作', 20030);
      let reasonCode: AppActivityArchiveResultDto['reasonCode'];
      if (activity.statusCode === 'draft') {
        if (!isStaleDraft(activity, ctx.now))
          throw fail.conflict('草稿尚未达到长期无人处理的归档阈值', 20155);
        reasonCode = 'stale_draft';
      } else {
        const readiness = settledArchiveReadiness(ctx.db, activity, ctx.now);
        if (readiness === 'not_closed') throw fail.conflict('活动尚未机器关账，不能按结算路径归档', 20156);
        if (readiness === 'waiting') throw fail.conflict('归档等待期尚未结束', 20157);
        reasonCode = 'settled';
      }
      const archivedFromStatusCode = activity.statusCode;
      activity.archivedFromStatusCode = archivedFromStatusCode;
      activity.statusCode = 'archived';
      touch(activity, ctx.now);
      syncClosure(ctx.db, activity, ctx.now);
      const result: AppActivityArchiveResultDto = {
        activityId: activity.id,
        statusCode: 'archived',
        occurredAt: ctx.now.toISOString(),
        reasonCode,
        archivedFromStatusCode: toNullable(archivedFromStatusCode),
      };
      return result;
    });
  }),

  route('POST', `${BASE}/:activityId/unarchive`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    assertLifecycleAuthority(ctx, activity, member, 'unarchive');
    return replayable(ctx, 'unarchive', activity.id, ctx.body, 20142, () => {
      const restore = activity.archivedFromStatusCode;
      if (activity.statusCode !== 'archived' || !restore || !ARCHIVABLE_STATUSES.includes(restore)) {
        throw fail.conflict('活动当前状态不允许此操作', 20030);
      }
      activity.statusCode = restore;
      touch(activity, ctx.now);
      syncClosure(ctx.db, activity, ctx.now);
      const result: AppActivityArchiveResultDto = {
        activityId: activity.id,
        statusCode: restore as AppActivityArchiveResultDto['statusCode'],
        occurredAt: ctx.now.toISOString(),
        reasonCode: null,
        archivedFromStatusCode: toNullable(restore),
      };
      return result;
    });
  }),

  // ── 媒体 ──
  route('PUT', `${BASE}/:activityId/cover`, (ctx) => {
    const member = requireMember(ctx);
    const activity = loadInitiated(ctx, ctx.params.activityId);
    const attachmentId = ctx.body.attachmentId;
    if (attachmentId !== null) {
      if (typeof attachmentId !== 'string' || attachmentId.trim() === '')
        throw fail.badRequest('attachmentId 必填');
      // 演示库没有活动附件表：任何附件 id 都不属于本活动。
      throw fail.notFound('附件不存在或不属于本活动', 20001);
    }
    activity.coverImageUrl = null;
    touch(activity, ctx.now);
    return toDetail(ctx, activity, member);
  }),

  route('PUT', `${BASE}/:activityId/gallery`, (ctx) => {
    const member = requireMember(ctx);
    const activity = loadInitiated(ctx, ctx.params.activityId);
    const attachmentIds = ctx.body.attachmentIds;
    if (!Array.isArray(attachmentIds)) throw fail.badRequest('attachmentIds 必填');
    if (attachmentIds.length > 0) throw fail.notFound('附件不存在或不属于本活动', 20001);
    activity.galleryImageUrls = [];
    touch(activity, ctx.now);
    return toDetail(ctx, activity, member);
  }),

  // ── 责任关系 ──
  route('GET', `${BASE}/:activityId/responsibilities`, (ctx) => {
    return toResponsibilities(ctx.db, loadManaged(ctx, ctx.params.activityId));
  }),

  route('GET', `${BASE}/:activityId/collaborator-options`, (ctx) => {
    const activity = loadManaged(ctx, ctx.params.activityId);
    const assignments = activeAssignments(ctx.db, activity.id);
    const draftTransfer =
      activity.statusCode === 'draft' &&
      activity.publishReview?.status !== 'pending' &&
      !activity.ownerMemberId &&
      !assignments.some((row) => row.responsibilityType === 'owner') &&
      ctx.db.organizations.some((org) => org.id === activity.organizationId && org.parentId !== null);
    if (!draftTransfer && !isOwner(activity, requireMember(ctx).id)) throw fail.forbidden();
    const keyword = qStr(ctx.query, 'q')?.toLowerCase();
    const assigned = new Set(assignments.map((row) => row.memberId));
    const participants = new Set(
      activeRegistrations(ctx.db, activity.id)
        .filter((registration) => registration.statusCode === 'pass')
        .map((registration) => registration.memberId),
    );
    const candidates = ctx.db.members
      .filter((member) => member.status === 'ACTIVE' && !assigned.has(member.id))
      .filter((member) => {
        const belongs = member.organizationIds.includes(activity.organizationId);
        if (!draftTransfer) return participants.has(member.id) || belongs;
        return (
          belongs &&
          !isInitiator(activity, member.id) &&
          isFormalMember(member) &&
          ctx.db.users.some((user) => user.memberId === member.id && user.status === 'ACTIVE')
        );
      })
      .filter(
        (member) =>
          !keyword ||
          member.realName.toLowerCase().includes(keyword) ||
          member.memberNo.toLowerCase().includes(keyword),
      )
      .sort((a, b) => a.memberNo.localeCompare(b.memberNo) || a.id.localeCompare(b.id));
    const page = Math.max(1, qNum(ctx.query, 'page', 1));
    const pageSize = Math.max(1, Math.min(200, qNum(ctx.query, 'pageSize', 20)));
    const items = candidates.slice((page - 1) * pageSize, page * pageSize).map((member) => ({
      id: member.id,
      memberNo: member.memberNo,
      realName: member.realName,
      nickname: member.nickname,
      label: memberLabelOf(ctx.db, member),
      gradeCode: member.gradeCode,
      eligibilitySource: !draftTransfer && participants.has(member.id)
        ? ('participant' as const)
        : ('organization-member' as const),
    }));
    const result: AppCollaboratorOptionsResponseDto = { items, total: candidates.length, page, pageSize };
    return result;
  }),

  route('POST', `${BASE}/:activityId/collaborators`, (ctx) => {
    const activity = loadOwned(ctx, ctx.params.activityId);
    const body = ctx.body;
    const canManageRegistrations = bool(body.canManageRegistrations, 'canManageRegistrations 必填');
    const canManageAttendance = bool(body.canManageAttendance, 'canManageAttendance 必填');
    if (!canManageRegistrations && !canManageAttendance)
      throw fail.badRequest('协办人至少需要一项权限', 20035);
    const target = ctx.db.members.find((member) => member.id === body.memberId && member.status === 'ACTIVE');
    if (!target) throw fail.badRequest('协办人不符合条件', 20035);
    if (activeAssignments(ctx.db, activity.id).some((row) => row.memberId === target.id))
      throw fail.conflict('该人员已承担此活动责任', 20034);
    const eligible =
      activeRegistrations(ctx.db, activity.id).some(
        (registration) => registration.memberId === target.id && registration.statusCode === 'pass',
      ) || target.organizationIds.includes(activity.organizationId);
    if (!eligible) throw fail.badRequest('协办人须为本活动到场者或活动组织成员', 20035);
    const row: MockCollaborator = {
      id: ctx.id('col'),
      activityId: activity.id,
      memberId: target.id,
      responsibilityType: 'collaborator',
      canManageRegistrations,
      canManageAttendance,
      status: 'active',
      startedAt: ctx.now.toISOString(),
      endedAt: null,
      assignedByUserId: ctx.user?.id ?? '',
      endedByUserId: null,
      source: 'delegation',
      reason: text(body.reason),
    };
    ctx.db.collaborators.push(row);
    touch(activity, ctx.now);
    return toAssignment(ctx.db, row);
  }),

  route('DELETE', `${BASE}/:activityId/collaborators/:assignmentId`, (ctx) => {
    loadOwned(ctx, ctx.params.activityId);
    const row = ctx.db.collaborators.find(
      (candidate) =>
        candidate.id === ctx.params.assignmentId &&
        candidate.activityId === ctx.params.activityId &&
        candidate.responsibilityType === 'collaborator' &&
        candidate.status === 'active',
    );
    if (!row) throw fail.notFound('活动责任记录不存在', 20005);
    row.status = 'ended';
    row.endedAt = ctx.now.toISOString();
    row.endedByUserId = ctx.user?.id ?? null;
    return toAssignment(ctx.db, row);
  }),

  route('POST', `${BASE}/:activityId/transfer-initiator`, (ctx) => {
    const activity = loadInitiated(ctx, ctx.params.activityId);
    if (activity.statusCode !== 'draft') throw fail.conflict('活动当前状态不允许此操作', 20030);
    if (activity.publishReview?.status === 'pending') throw fail.conflict('活动已有待处理的发布审核', 20032);
    if (!activity.initiatorMemberId) throw fail.notFound('活动责任记录不存在', 20005);
    const newInitiatorMemberId = required(ctx.body, 'newInitiatorMemberId', '请选择新发起人');
    if (newInitiatorMemberId === activity.initiatorMemberId)
      throw fail.conflict('该人员已承担此活动责任', 20034);
    const target = ctx.db.members.find(
      (member) => member.id === newInitiatorMemberId && member.status === 'ACTIVE',
    );
    if (!target) throw fail.badRequest('责任人或协办人不符合条件', 20035);
    assertInitiationEligible(ctx.db, target, activity.organizationId);
    activity.initiatorMemberId = target.id;
    touch(activity, ctx.now);
    return toResponsibilities(ctx.db, activity);
  }),

  route('POST', `${BASE}/:activityId/transfer-owner`, (ctx) => {
    const activity = loadOwned(ctx, ctx.params.activityId);
    const body = ctx.body;
    const newOwnerMemberId = required(body, 'newOwnerMemberId', '请选择新负责人');
    const reason = required(body, 'reason', '请填写移交原因');
    const retain = bool(body.retainPreviousOwnerAsCollaborator, 'retainPreviousOwnerAsCollaborator 必填');
    const assignments = activeAssignments(ctx.db, activity.id);
    const currentOwner = assignments.find((row) => row.responsibilityType === 'owner');
    if (!currentOwner) throw fail.conflict('历史活动尚未指定负责人', 20038);
    if (currentOwner.memberId === newOwnerMemberId) throw fail.conflict('该人员已承担此活动责任', 20034);
    const target = ctx.db.members.find(
      (member) => member.id === newOwnerMemberId && member.status === 'ACTIVE',
    );
    if (!target || !isFormalMember(target)) throw fail.badRequest('责任人或协办人不符合条件', 20035);
    const now = ctx.now.toISOString();
    const actor = ctx.user?.id ?? '';
    for (const row of assignments.filter(
      (candidate) => candidate.memberId === newOwnerMemberId || candidate.id === currentOwner.id,
    )) {
      row.status = 'ended';
      row.endedAt = now;
      row.endedByUserId = actor;
    }
    ctx.db.collaborators.push({
      id: ctx.id('col'),
      activityId: activity.id,
      memberId: target.id,
      responsibilityType: 'owner',
      canManageRegistrations: true,
      canManageAttendance: true,
      status: 'active',
      startedAt: now,
      endedAt: null,
      assignedByUserId: actor,
      endedByUserId: null,
      source: 'transfer',
      reason,
    });
    if (retain) {
      ctx.db.collaborators.push({
        id: ctx.id('col'),
        activityId: activity.id,
        memberId: currentOwner.memberId,
        responsibilityType: 'collaborator',
        canManageRegistrations: true,
        canManageAttendance: true,
        status: 'active',
        startedAt: now,
        endedAt: null,
        assignedByUserId: actor,
        endedByUserId: null,
        source: 'transfer',
        reason,
      });
    }
    activity.ownerMemberId = target.id;
    touch(activity, ctx.now);
    return toResponsibilities(ctx.db, activity);
  }),

  // ── 收尾工作台 ──
  route('GET', `${BASE}/:activityId/ending-workbench`, (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    if (!canReadEndingWorkbench(activity, member.id)) throw fail.forbidden();
    const outcome = ctx.db.outcomes[activity.id];
    const revisions = outcome ? sortBy(outcome.revisions, (revision) => revision.revision, true) : [];
    const confirmed = outcome?.confirmedRevisionId
      ? revisions.find((revision) => revision.outcomeRevisionId === outcome.confirmedRevisionId)
      : undefined;
    const latest = revisions[0];
    const pendingDraft =
      latest?.statusCode === 'draft'
        ? {
            id: latest.outcomeRevisionId,
            revision: latest.revision,
            kind: confirmed ? ('correction' as const) : ('initial' as const),
            baseConfirmedRevision: confirmed?.revision ?? null,
          }
        : null;
    const metricRequirementCode = outcome?.metricRequirementCode ?? 'unconfigured';
    const notices: AppActivityEndingNoticeDto[] = [];
    if (metricRequirementCode === 'unconfigured')
      notices.push({ code: 'metric_selection_unconfigured', target: 'metric_selection' });
    if (metricRequirementCode === 'required' && !confirmed)
      notices.push({ code: 'formal_outcome_missing', target: 'outcome_history' });
    if (pendingDraft)
      notices.push({
        code: pendingDraft.kind === 'initial' ? 'initial_draft_pending' : 'correction_pending',
        target: 'outcome_history',
      });
    const result: AppActivityEndingWorkbenchDto = {
      activityId: activity.id,
      activityStatusCode: activity.statusCode,
      metricRequirementCode,
      metricSelectionRevision: outcome?.metricSelectionRevision ?? 0,
      selectedMetricSetVersionId: outcome?.metricSetVersionId ?? null,
      currentConfirmed: confirmed
        ? {
            id: confirmed.outcomeRevisionId,
            revision: confirmed.revision,
            metricSetVersionId: confirmed.metricSetVersionId,
            confirmedAt: confirmed.confirmedAt ?? confirmed.createdAt,
            valueCount: confirmed.values.length,
          }
        : null,
      pendingDraft,
      notices,
    };
    return result;
  }),
];

function memberLabelOf(db: MockDb, member: MockMember): string {
  return memberSummary(db, member.id)?.label ?? member.realName;
}

/** 本域没有 multipart / SVG 路由。 */
export const managedRawRoutes: RawRouteDef[] = [];
