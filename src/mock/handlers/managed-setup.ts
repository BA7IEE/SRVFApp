import { assertPlace } from '../domain/activity-location';
import type {
  ActivityTemplateResolutionResponseDto,
  AppActivityContributionPolicyPointerDto,
  AppActivityContributionPolicySelectionItemDto,
  AppActivityContributionPolicySelectionResponseDto,
  AppActivityContributionPolicySelectionResultDto,
  AppActivityQualificationRuleDto,
  AppActivityQualificationRulesDto,
  AppActivityTimePolicyPointerDto,
  AppActivityTimePolicySelectionItemDto,
  AppActivityTimePolicySelectionResponseDto,
  AppActivityTimePolicySelectionResultDto,
  AppManagedActivityPositionDto,
  AppManagedActivitySessionDto,
  AppManagedActivitySessionPositionDto,
  AppManagedRegistrationFormDto,
  CreateAppManagedActivityPositionDto,
  CreateAppManagedActivitySessionDto,
  CreateAppManagedActivitySessionPositionDto,
  PutAppManagedActivityQualificationRulesDto,
  UpdateAppManagedActivityPositionDto,
  UpdateAppManagedActivitySessionDto,
  UpdateAppManagedActivitySessionPositionDto,
} from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import { toManagedForm } from '../domain/projection';
import {
  MockError,
  fail,
  findActivity,
  findMember,
  hash,
  isManager,
  pageOf,
  qNum,
  requireMember,
  canManageRegistrations,
  route,
  type RouteContext,
  type RouteDef,
} from '../kit';
import type {
  FormFieldType,
  MockActivity,
  MockDb,
  MockFormField,
  MockPosition,
  MockQualificationRule,
  MockQualificationRuleSet,
  MockRegistrationForm,
  MockSession,
} from '../types';

/**
 * 管理端·活动结构与策略：场次、岗位、报名表单、资格规则、时长/贡献政策选择、模板解析。
 * 路由模式写完整路径（/api/app/v1/my/managed-activities/...）。
 *
 * 错误码与后端 `biz-code.constant.ts` 一致；写操作只允许草稿活动（已发布 → 20037，其余 → 20030）。
 * 历史无坐标场次可以查看，新建或修改线下地点须经地图选点。
 */

const BASE = '/api/app/v1/my/managed-activities/:activityId';

const ATTENDANCE_ROLE_CODES = [
  'member',
  'instructor',
  'assistant',
  'coach',
  'front_command',
  'back_command',
  'info',
];
const GENDER_REQUIREMENT_CODES = ['any', 'male', 'female'];

// ───────────────────────── 鉴权与状态 ─────────────────────────

function loadManaged(ctx: RouteContext): MockActivity {
  const member = requireMember(ctx);
  const activity = findActivity(ctx.db, ctx.params.activityId);
  if (!isManager(ctx.db, activity, member.id)) throw fail.forbidden();
  return activity;
}

function loadStructureForRead(ctx: RouteContext): MockActivity {
  const member = requireMember(ctx);
  const activity = findActivity(ctx.db, ctx.params.activityId);
  if (activity.initiatorMemberId !== member.id && !canManageRegistrations(ctx.db, activity, member.id)) {
    throw fail.notFound('活动不存在', 20001);
  }
  return activity;
}

/** 结构与策略的直改只对草稿开放。 */
function assertDraft(activity: MockActivity): void {
  if (activity.statusCode === 'draft') return;
  if (activity.statusCode === 'published') throw fail.conflict('已发布活动修改需先提交审核', 20037);
  throw fail.conflict('活动当前状态不允许此操作', 20030);
}

function assertNoPendingReview(activity: MockActivity): void {
  if (activity.publishReview?.status === 'pending') throw fail.conflict('活动已有待处理的发布审核', 20032);
}

/** 读报名表 / 资格规则：只有草稿与已发布活动可读。 */
function assertReadable(activity: MockActivity): void {
  if (activity.statusCode === 'draft' || activity.statusCode === 'published') return;
  throw fail.conflict('活动当前状态不允许此操作', 20030);
}

// ───────────────────────── 入参解析 ─────────────────────────

function badRequest(message = '请求参数错误', code = 40000): never {
  throw fail.badRequest(message, code);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requiredText(value: unknown, message: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) return badRequest(message);
  return value.trim();
}

function optionalText(value: unknown, message: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return badRequest(message);
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function requiredBool(value: unknown, message: string): boolean {
  if (typeof value !== 'boolean') return badRequest(message);
  return value;
}

function optionalInt(value: unknown, message: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return badRequest(message);
  return value;
}

function optionalNumber(value: unknown, message: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return badRequest(message);
  return value;
}

function toIso(value: unknown, code: number, message: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw fail.badRequest(message, code);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw fail.badRequest(message, code);
  return parsed.toISOString();
}

function optionalIso(value: unknown, code: number, message: string): string | null {
  if (value === undefined || value === null) return null;
  return toIso(value, code, message);
}

function byOrder<T extends { sortOrder: number; createdAt: string; id: string }>(items: T[]): T[] {
  return [...items].sort(
    (a, b) =>
      a.sortOrder - b.sortOrder ||
      Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
      a.id.localeCompare(b.id),
  );
}

// ───────────────────────── 场次 ─────────────────────────

interface SessionInput {
  code: string;
  name: string;
  startAt: string;
  endAt: string;
  locationText: string;
  locationSupplement: string | null;
  meetingPoint: string | null;
  executionPoint: string | null;
  evacuationPoint: string | null;
  longitude: number | null;
  latitude: number | null;
  capacity: number | null;
  checkInOpenAt: string;
  checkInCloseAt: string;
  checkOutOpenAt: string;
  checkOutCloseAt: string;
  preparationStartAt: string | null;
  locationRequired: boolean;
  radiusMeters: number | null;
  lateGraceMinutes: number;
  earlyLeaveThresholdMinutes: number;
  sortOrder: number;
}

const SESSION_TIME_MESSAGE = '场次时间范围无效';
const SESSION_WINDOW_MESSAGE = '场次考勤时间配置无效';

function sessionCreateInput(body: CreateAppManagedActivitySessionDto): SessionInput {
  return {
    code: requiredText(body.code, '场次编码必填'),
    name: requiredText(body.name, '场次名称必填'),
    startAt: toIso(body.startAt, 20134, SESSION_TIME_MESSAGE),
    endAt: toIso(body.endAt, 20134, SESSION_TIME_MESSAGE),
    locationText: requiredText(body.locationText, '场次地点必填'),
    locationSupplement: optionalText(body.locationSupplement, '具体集合点格式不正确'),
    meetingPoint: optionalText(body.meetingPoint, '集合点格式不正确'),
    executionPoint: optionalText(body.executionPoint, '执行点格式不正确'),
    evacuationPoint: optionalText(body.evacuationPoint, '撤离点格式不正确'),
    longitude: optionalNumber(body.longitude, '经度格式不正确'),
    latitude: optionalNumber(body.latitude, '纬度格式不正确'),
    capacity: optionalInt(body.capacity, '场次名额必须是整数'),
    checkInOpenAt: toIso(body.checkInOpenAt, 20135, SESSION_WINDOW_MESSAGE),
    checkInCloseAt: toIso(body.checkInCloseAt, 20135, SESSION_WINDOW_MESSAGE),
    checkOutOpenAt: toIso(body.checkOutOpenAt, 20135, SESSION_WINDOW_MESSAGE),
    checkOutCloseAt: toIso(body.checkOutCloseAt, 20135, SESSION_WINDOW_MESSAGE),
    preparationStartAt: optionalIso(body.preparationStartAt, 20135, SESSION_WINDOW_MESSAGE),
    locationRequired: requiredBool(body.locationRequired, 'locationRequired 必填'),
    radiusMeters: optionalInt(body.radiusMeters, '签到半径必须是整数'),
    lateGraceMinutes: optionalInt(body.lateGraceMinutes, '迟到宽限必须是整数') ?? 15,
    earlyLeaveThresholdMinutes: optionalInt(body.earlyLeaveThresholdMinutes, '早退阈值必须是整数') ?? 15,
    sortOrder: optionalInt(body.sortOrder, '排序值必须是整数') ?? 0,
  };
}

function sessionUpdateInput(current: MockSession, body: UpdateAppManagedActivitySessionDto): SessionInput {
  return {
    code: current.code,
    name: body.name === undefined ? current.name : requiredText(body.name, '场次名称必填'),
    startAt: body.startAt === undefined ? current.startAt : toIso(body.startAt, 20134, SESSION_TIME_MESSAGE),
    endAt: body.endAt === undefined ? current.endAt : toIso(body.endAt, 20134, SESSION_TIME_MESSAGE),
    locationSupplement:
      body.locationSupplement === undefined
        ? (current.locationSupplement ?? null)
        : optionalText(body.locationSupplement, '具体集合点格式不正确'),
    locationText:
      body.locationText === undefined
        ? current.locationText
        : requiredText(body.locationText, '场次地点必填'),
    meetingPoint:
      body.meetingPoint === undefined
        ? current.meetingPoint
        : optionalText(body.meetingPoint, '集合点格式不正确'),
    executionPoint:
      body.executionPoint === undefined
        ? current.executionPoint
        : optionalText(body.executionPoint, '执行点格式不正确'),
    evacuationPoint:
      body.evacuationPoint === undefined
        ? current.evacuationPoint
        : optionalText(body.evacuationPoint, '撤离点格式不正确'),
    longitude:
      body.longitude === undefined
        ? (current.longitude ?? null)
        : optionalNumber(body.longitude, '经度格式不正确'),
    latitude:
      body.latitude === undefined
        ? (current.latitude ?? null)
        : optionalNumber(body.latitude, '纬度格式不正确'),
    capacity:
      body.capacity === undefined ? current.capacity : optionalInt(body.capacity, '场次名额必须是整数'),
    checkInOpenAt:
      body.checkInOpenAt === undefined
        ? current.checkInOpenAt
        : toIso(body.checkInOpenAt, 20135, SESSION_WINDOW_MESSAGE),
    checkInCloseAt:
      body.checkInCloseAt === undefined
        ? current.checkInCloseAt
        : toIso(body.checkInCloseAt, 20135, SESSION_WINDOW_MESSAGE),
    checkOutOpenAt:
      body.checkOutOpenAt === undefined
        ? current.checkOutOpenAt
        : toIso(body.checkOutOpenAt, 20135, SESSION_WINDOW_MESSAGE),
    checkOutCloseAt:
      body.checkOutCloseAt === undefined
        ? current.checkOutCloseAt
        : toIso(body.checkOutCloseAt, 20135, SESSION_WINDOW_MESSAGE),
    preparationStartAt:
      body.preparationStartAt === undefined
        ? current.preparationStartAt
        : optionalIso(body.preparationStartAt, 20135, SESSION_WINDOW_MESSAGE),
    locationRequired:
      body.locationRequired === undefined
        ? current.locationRequired
        : requiredBool(body.locationRequired, 'locationRequired 必须是布尔值'),
    radiusMeters:
      body.radiusMeters === undefined
        ? current.radiusMeters
        : optionalInt(body.radiusMeters, '签到半径必须是整数'),
    lateGraceMinutes:
      body.lateGraceMinutes === undefined
        ? current.lateGraceMinutes
        : (optionalInt(body.lateGraceMinutes, '迟到宽限必须是整数') ?? 15),
    earlyLeaveThresholdMinutes:
      body.earlyLeaveThresholdMinutes === undefined
        ? current.earlyLeaveThresholdMinutes
        : (optionalInt(body.earlyLeaveThresholdMinutes, '早退阈值必须是整数') ?? 15),
    sortOrder:
      body.sortOrder === undefined
        ? current.sortOrder
        : (optionalInt(body.sortOrder, '排序值必须是整数') ?? 0),
  };
}

function assertSessionValid(activity: MockActivity, input: SessionInput): void {
  if (
    Date.parse(input.startAt) >= Date.parse(input.endAt) ||
    Date.parse(input.startAt) < Date.parse(activity.startAt) ||
    Date.parse(input.endAt) > Date.parse(activity.endAt)
  ) {
    throw fail.badRequest(SESSION_TIME_MESSAGE, 20134);
  }
  if (input.capacity !== null && input.capacity < 1) throw fail.badRequest('场次名额配置无效', 20133);
  const inRange = (minutes: number) => Number.isInteger(minutes) && minutes >= 0 && minutes <= 60;
  if (
    Date.parse(input.checkInOpenAt) > Date.parse(input.checkInCloseAt) ||
    Date.parse(input.checkInCloseAt) > Date.parse(input.checkOutCloseAt) ||
    Date.parse(input.checkOutOpenAt) > Date.parse(input.checkOutCloseAt) ||
    (input.preparationStartAt !== null && Date.parse(input.preparationStartAt) > Date.parse(input.startAt)) ||
    !inRange(input.lateGraceMinutes) ||
    !inRange(input.earlyLeaveThresholdMinutes)
  ) {
    throw fail.badRequest(SESSION_WINDOW_MESSAGE, 20135);
  }
  const coordinatesPaired = (input.longitude === null) === (input.latitude === null);
  const radiusValid = input.radiusMeters !== null && input.radiusMeters >= 50 && input.radiusMeters <= 10000;
  if (
    !coordinatesPaired ||
    (input.locationRequired && !radiusValid) ||
    (!input.locationRequired && input.radiusMeters !== null)
  ) {
    throw fail.badRequest('场次定位策略无效', 20136);
  }
}

function assertSessionNameAvailable(db: MockDb, activityId: string, name: string, excludeId?: string): void {
  const duplicate = db.sessions.some(
    (session) =>
      session.activityId === activityId &&
      !session.deletedAt &&
      session.name === name &&
      session.id !== excludeId,
  );
  if (duplicate) throw fail.conflict('同一活动已存在同名场次', 20132);
}

function assertSessionCodeAvailable(db: MockDb, activityId: string, code: string): void {
  const duplicate = db.sessions.some(
    (session) => session.activityId === activityId && !session.deletedAt && session.code === code,
  );
  if (duplicate) throw fail.conflict('同一活动已存在相同场次编码', 20131);
}

function findSessionOrThrow(db: MockDb, activityId: string, sessionId: string): MockSession {
  const session = db.sessions.find(
    (candidate) => candidate.id === sessionId && candidate.activityId === activityId && !candidate.deletedAt,
  );
  if (!session) throw fail.notFound('活动不存在', 20001);
  return session;
}

function toSessionDto(session: MockSession): AppManagedActivitySessionDto {
  return {
    sessionId: session.id,
    activityId: session.activityId,
    code: session.code,
    name: session.name,
    startAt: session.startAt,
    endAt: session.endAt,
    locationText: session.locationText,
    locationSupplement: session.locationSupplement ?? null,
    ...{ longitude: session.longitude ?? null, latitude: session.latitude ?? null },
    meetingPoint: session.meetingPoint,
    executionPoint: session.executionPoint,
    evacuationPoint: session.evacuationPoint,
    capacity: session.capacity,
    checkInOpenAt: session.checkInOpenAt,
    checkInCloseAt: session.checkInCloseAt,
    checkOutOpenAt: session.checkOutOpenAt,
    checkOutCloseAt: session.checkOutCloseAt,
    preparationStartAt: session.preparationStartAt,
    locationRequired: session.locationRequired,
    radiusMeters: session.radiusMeters,
    locationPolicySourceCode: session.locationPolicySourceCode,
    accuracyWarningMeters: session.accuracyWarningMeters,
    lateGraceMinutes: session.lateGraceMinutes,
    earlyLeaveThresholdMinutes: session.earlyLeaveThresholdMinutes,
    statusCode: session.statusCode,
    workflowRevision: session.workflowRevision,
    sortOrder: session.sortOrder,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
  };
}

// ───────────────────────── 岗位 ─────────────────────────

interface PositionInput {
  name: string;
  attendanceRoleCode: string;
  capacity: number | null;
  startAt: string | null;
  endAt: string | null;
  genderRequirementCode: string | null;
  locationRequired: boolean | null;
  radiusMeters: number | null;
  leaderMemberId: string | null;
  description: string | null;
  equipmentNotes: string | null;
  sortOrder: number;
}

const POSITION_TIME_MESSAGE = '场次岗位时间范围无效';

type PositionCreateBody = CreateAppManagedActivityPositionDto | CreateAppManagedActivitySessionPositionDto;
type PositionUpdateBody = UpdateAppManagedActivityPositionDto | UpdateAppManagedActivitySessionPositionDto;

function positionCreateInput(body: PositionCreateBody): PositionInput {
  const input: PositionInput = {
    name: requiredText(body.name, '岗位名称必填'),
    attendanceRoleCode: requiredText(body.attendanceRoleCode, '考勤角色必填'),
    capacity: optionalInt(body.capacity, '岗位名额必须是整数'),
    startAt: optionalIso(body.startAt, 20140, POSITION_TIME_MESSAGE),
    endAt: optionalIso(body.endAt, 20140, POSITION_TIME_MESSAGE),
    genderRequirementCode: optionalText(body.genderRequirementCode, '性别要求格式不正确'),
    locationRequired: null,
    radiusMeters: null,
    leaderMemberId: null,
    description: optionalText(body.description, '岗位说明格式不正确'),
    equipmentNotes: null,
    sortOrder: optionalInt(body.sortOrder, '排序值必须是整数') ?? 0,
  };
  // 负责人、装备说明与定位覆盖只有场次岗位有。
  if ('code' in body) {
    input.locationRequired =
      body.locationRequired === undefined || body.locationRequired === null
        ? null
        : requiredBool(body.locationRequired, 'locationRequired 必须是布尔值');
    input.radiusMeters = optionalInt(body.radiusMeters, '签到半径必须是整数');
    input.leaderMemberId = optionalText(body.leaderMemberId, '负责人格式不正确');
    input.equipmentNotes = optionalText(body.equipmentNotes, '装备说明格式不正确');
  }
  return input;
}

function positionUpdateInput(current: MockPosition, body: PositionUpdateBody): PositionInput {
  const nullable = <T>(next: T | undefined, fallback: T, parse: (value: unknown) => T): T =>
    next === undefined ? fallback : parse(next);
  const input: PositionInput = {
    name: body.name === undefined ? current.name : requiredText(body.name, '岗位名称必填'),
    attendanceRoleCode:
      body.attendanceRoleCode === undefined
        ? current.attendanceRoleCode
        : requiredText(body.attendanceRoleCode, '考勤角色必填'),
    capacity: nullable(body.capacity, current.capacity, (value) => optionalInt(value, '岗位名额必须是整数')),
    startAt: nullable(body.startAt, current.startAt, (value) =>
      optionalIso(value, 20140, POSITION_TIME_MESSAGE),
    ),
    endAt: nullable(body.endAt, current.endAt, (value) => optionalIso(value, 20140, POSITION_TIME_MESSAGE)),
    genderRequirementCode: nullable(body.genderRequirementCode, current.genderRequirementCode, (value) =>
      optionalText(value, '性别要求格式不正确'),
    ),
    locationRequired: current.locationRequired,
    radiusMeters: current.radiusMeters,
    leaderMemberId: current.leaderMemberId,
    description: nullable(body.description, current.description, (value) =>
      optionalText(value, '岗位说明格式不正确'),
    ),
    equipmentNotes: current.equipmentNotes,
    sortOrder:
      body.sortOrder === undefined
        ? current.sortOrder
        : (optionalInt(body.sortOrder, '排序值必须是整数') ?? 0),
  };
  if ('locationRequired' in body) {
    input.locationRequired = nullable(body.locationRequired, current.locationRequired, (value) =>
      value === null ? null : requiredBool(value, 'locationRequired 必须是布尔值'),
    );
    input.radiusMeters = nullable(body.radiusMeters, current.radiusMeters, (value) =>
      optionalInt(value, '签到半径必须是整数'),
    );
    input.leaderMemberId = nullable(body.leaderMemberId, current.leaderMemberId, (value) =>
      optionalText(value, '负责人格式不正确'),
    );
    input.equipmentNotes = nullable(body.equipmentNotes, current.equipmentNotes, (value) =>
      optionalText(value, '装备说明格式不正确'),
    );
  }
  return input;
}

function assertPositionDictionaries(db: MockDb, input: PositionInput): void {
  if (!ATTENDANCE_ROLE_CODES.includes(input.attendanceRoleCode))
    throw fail.badRequest('考勤角色字典 code 不存在或已停用', 22051);
  if (
    input.genderRequirementCode !== null &&
    !GENDER_REQUIREMENT_CODES.includes(input.genderRequirementCode)
  ) {
    throw fail.badRequest('活动性别要求字典 code 不存在或已停用', 20013);
  }
  if (input.leaderMemberId !== null && findMember(db, input.leaderMemberId)?.status !== 'ACTIVE') {
    throw fail.badRequest('责任人或协办人不符合条件', 20035);
  }
}

/** 场次岗位：时间须落在场次内；定位策略要么完全继承（null），要么自设合法半径。 */
function assertSessionPositionValid(session: MockSession, input: PositionInput): void {
  if (input.capacity !== null && input.capacity < 1) throw fail.badRequest('场次岗位名额配置无效', 20139);
  const paired = (input.startAt === null) === (input.endAt === null);
  if (
    !paired ||
    (input.startAt !== null &&
      input.endAt !== null &&
      (Date.parse(input.startAt) >= Date.parse(input.endAt) ||
        Date.parse(input.startAt) < Date.parse(session.startAt) ||
        Date.parse(input.endAt) > Date.parse(session.endAt)))
  ) {
    throw fail.badRequest(POSITION_TIME_MESSAGE, 20140);
  }
  const radiusInvalid =
    input.radiusMeters !== null && (input.radiusMeters < 50 || input.radiusMeters > 10000);
  if ((input.locationRequired === false && input.radiusMeters !== null) || radiusInvalid) {
    throw fail.badRequest('场次岗位定位策略无效', 20141);
  }
}

/** 活动级岗位：时间须落在活动内。 */
function assertActivityPositionTime(activity: MockActivity, input: PositionInput): void {
  const paired = (input.startAt === null) === (input.endAt === null);
  if (
    !paired ||
    (input.startAt !== null &&
      input.endAt !== null &&
      (Date.parse(input.startAt) >= Date.parse(input.endAt) ||
        Date.parse(input.startAt) < Date.parse(activity.startAt) ||
        Date.parse(input.endAt) > Date.parse(activity.endAt)))
  ) {
    throw fail.badRequest('活动岗位时间范围无效', 20017);
  }
}

/** 活动设了总名额时，每个活动级岗位都要有名额，且合计不超过活动名额。 */
function assertActivityPositionCapacity(
  db: MockDb,
  activity: MockActivity,
  capacity: number | null,
  excludeId?: string,
): void {
  if (capacity !== null && capacity < 1) throw fail.badRequest('活动岗位名额配置无效', 20018);
  if (activity.capacity === null) return;
  const siblings = db.positions.filter(
    (position) =>
      position.activityId === activity.id &&
      position.sessionId === null &&
      !position.deletedAt &&
      position.id !== excludeId,
  );
  const total = siblings.reduce((sum, position) => sum + (position.capacity ?? 0), capacity ?? 0);
  if (
    capacity === null ||
    siblings.some((position) => position.capacity === null) ||
    total > activity.capacity
  ) {
    throw fail.badRequest('活动岗位名额配置无效', 20018);
  }
}

function findSessionPositionOrThrow(
  db: MockDb,
  activityId: string,
  sessionId: string,
  positionId: string,
): MockPosition {
  const position = db.positions.find(
    (candidate) =>
      candidate.id === positionId &&
      candidate.activityId === activityId &&
      candidate.sessionId === sessionId &&
      !candidate.deletedAt,
  );
  if (!position) throw fail.notFound('活动不存在', 20001);
  return position;
}

function findActivityPositionOrThrow(db: MockDb, activityId: string, positionId: string): MockPosition {
  const position = db.positions.find(
    (candidate) =>
      candidate.id === positionId &&
      candidate.activityId === activityId &&
      candidate.sessionId === null &&
      !candidate.deletedAt,
  );
  if (!position) throw fail.notFound('活动岗位不存在', 20002);
  return position;
}

function toActivityPositionDto(position: MockPosition): AppManagedActivityPositionDto {
  return {
    activityPositionId: position.id,
    activityId: position.activityId,
    name: position.name,
    attendanceRoleCode: position.attendanceRoleCode,
    capacity: position.capacity,
    startAt: position.startAt,
    endAt: position.endAt,
    genderRequirementCode: position.genderRequirementCode,
    description: position.description,
    sortOrder: position.sortOrder,
    createdAt: position.createdAt,
    updatedAt: position.updatedAt,
  };
}

function toSessionPositionDto(position: MockPosition): AppManagedActivitySessionPositionDto {
  return {
    positionId: position.id,
    activityId: position.activityId,
    sessionId: position.sessionId ?? '',
    code: position.code,
    name: position.name,
    attendanceRoleCode: position.attendanceRoleCode,
    capacity: position.capacity,
    startAt: position.startAt,
    endAt: position.endAt,
    genderRequirementCode: position.genderRequirementCode,
    locationRequired: position.locationRequired,
    radiusMeters: position.radiusMeters,
    leaderMemberId: position.leaderMemberId,
    description: position.description,
    equipmentNotes: position.equipmentNotes,
    sortOrder: position.sortOrder,
    createdAt: position.createdAt,
    updatedAt: position.updatedAt,
  };
}

function applyPositionInput(position: MockPosition, input: PositionInput, now: string): void {
  position.name = input.name;
  position.attendanceRoleCode = input.attendanceRoleCode;
  position.capacity = input.capacity;
  position.startAt = input.startAt;
  position.endAt = input.endAt;
  position.genderRequirementCode = input.genderRequirementCode;
  position.locationRequired = input.locationRequired;
  position.radiusMeters = input.radiusMeters;
  position.leaderMemberId = input.leaderMemberId;
  position.description = input.description;
  position.equipmentNotes = input.equipmentNotes;
  position.sortOrder = input.sortOrder;
  position.updatedAt = now;
}

// ───────────────────────── 报名表单 ─────────────────────────

const FIELD_TYPES: readonly FormFieldType[] = [
  'short_text',
  'long_text',
  'number',
  'date',
  'single_choice',
  'multi_choice',
  'file',
  'confirmation',
];
const FIELD_VISIBILITIES = ['self_and_registration_staff', 'self_and_owner', 'self_only'] as const;
const GOVERNANCE_PURPOSES = [
  'transport_logistics',
  'accommodation_logistics',
  'dietary_accommodation',
  'equipment_clothing',
  'activity_specific_note',
  'file_confirmation',
] as const;
const FIELD_KEYS = [
  'fieldCode',
  'typeCode',
  'label',
  'helpText',
  'required',
  'visibilityCode',
  'exportable',
  'sortOrder',
  'minValue',
  'maxValue',
  'minLength',
  'maxLength',
  'maxSelections',
  'options',
  'governance',
];
const GOVERNANCE_KEYS = [
  'purposeCode',
  'dataClassCode',
  'retentionPolicyCode',
  'maskingPolicyCode',
  'prefillSourceCode',
];

type FieldVisibility = (typeof FIELD_VISIBILITIES)[number];
type GovernancePurpose = (typeof GOVERNANCE_PURPOSES)[number];

function invalidForm(message = '报名表定义不正确'): never {
  return badRequest(message);
}

function assertOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(record).some((key) => !allowed.includes(key))) invalidForm('报名表定义包含未知的字段');
}

function nullableUint(value: unknown, label: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    return invalidForm(`${label}必须是非负整数`);
  return value;
}

/** 数值范围按十进制字符串保存（后端 Decimal(18,6)），避免浮点漂移。 */
function normalizeDecimal(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return invalidForm(`${label}必须是数字`);
  if (!Number.isFinite(Number(value))) return invalidForm(`${label}必须是数字`);
  const source = typeof value === 'string' ? value.trim() : String(value);
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(source)) return invalidForm(`${label}必须是数字`);
  const negative = source.startsWith('-');
  const [rawInteger, rawFraction = ''] = (negative ? source.slice(1) : source).split('.');
  const integer = rawInteger.replace(/^0+(?=\d)/, '');
  const fraction = rawFraction.replace(/0+$/, '');
  if (integer.length > 12 || fraction.length > 6) return invalidForm(`${label}超出可保存的精度`);
  const normalized = `${negative && (integer !== '0' || fraction !== '') ? '-' : ''}${integer}${fraction === '' ? '' : `.${fraction}`}`;
  return normalized === '-0' ? '0' : normalized;
}

function compareDecimals(left: string, right: string): number {
  const sign = (value: string) => (value.startsWith('-') ? -1 : 1);
  if (sign(left) !== sign(right)) return sign(left) < sign(right) ? -1 : 1;
  const magnitude = (value: string) => {
    const [integer, fraction = ''] = value.replace(/^-/, '').split('.');
    return `${integer.padStart(13, '0')}.${fraction.padEnd(6, '0')}`;
  };
  const result = magnitude(left).localeCompare(magnitude(right));
  return sign(left) < 0 ? -result : result;
}

function normalizeOptions(value: unknown, label: string): { value: string; label: string }[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length === 0) return invalidForm(`${label}至少需要一个选项`);
  const seen = new Set<string>();
  return value.map((option) => {
    const record = asRecord(option);
    if (!record || Object.keys(record).some((key) => key !== 'value' && key !== 'label'))
      return invalidForm(`${label}的选项格式不正确`);
    const optionValue = record.value;
    const optionLabel = record.label;
    if (
      typeof optionValue !== 'string' ||
      optionValue.trim().length === 0 ||
      typeof optionLabel !== 'string' ||
      optionLabel.trim().length === 0
    ) {
      return invalidForm(`${label}的选项值与选项名都不能为空`);
    }
    if (seen.has(optionValue)) return invalidForm(`${label}的选项值不能重复`);
    seen.add(optionValue);
    return { value: optionValue, label: optionLabel.trim() };
  });
}

function normalizeGovernance(value: unknown, label: string): MockFormField['governance'] {
  if (value === undefined || value === null) return undefined;
  const record = asRecord(value);
  if (
    !record ||
    Object.keys(record).length !== GOVERNANCE_KEYS.length ||
    GOVERNANCE_KEYS.some((key) => !(key in record))
  ) {
    return invalidForm(`${label}的治理信息不完整`);
  }
  const purposeCode = record.purposeCode;
  if (typeof purposeCode !== 'string' || !(GOVERNANCE_PURPOSES as readonly string[]).includes(purposeCode))
    return invalidForm(`${label}的治理目的不正确`);
  if (record.dataClassCode !== 'ordinary' && record.dataClassCode !== 'sensitive')
    return invalidForm(`${label}的数据分级不正确`);
  if (
    record.retentionPolicyCode !== 'activity_lifecycle' ||
    record.maskingPolicyCode !== 'none' ||
    record.prefillSourceCode !== null
  ) {
    return invalidForm(`${label}的留存或掩码策略不正确`);
  }
  return {
    purposeCode: purposeCode as GovernancePurpose,
    dataClassCode: record.dataClassCode,
    retentionPolicyCode: 'activity_lifecycle',
    maskingPolicyCode: 'none',
    prefillSourceCode: null,
  };
}

function canonicalField(input: unknown): MockFormField {
  const record = asRecord(input);
  if (!record) return invalidForm('字段定义不正确');
  assertOnlyKeys(record, FIELD_KEYS);
  const fieldCode = record.fieldCode;
  const label = record.label;
  if (typeof fieldCode !== 'string' || fieldCode.trim().length === 0) return invalidForm('字段编码必填');
  if (typeof label !== 'string' || label.trim().length === 0) return invalidForm('字段名称必填');
  const name = label.trim();
  const typeCode = record.typeCode;
  if (typeof typeCode !== 'string' || !(FIELD_TYPES as readonly string[]).includes(typeCode))
    return invalidForm(`字段「${name}」的类型不正确`);
  const visibilityCode = record.visibilityCode;
  if (
    typeof visibilityCode !== 'string' ||
    !(FIELD_VISIBILITIES as readonly string[]).includes(visibilityCode)
  )
    return invalidForm(`字段「${name}」的可见范围不正确`);
  if (typeof record.required !== 'boolean' || typeof record.exportable !== 'boolean')
    return invalidForm(`字段「${name}」的必填或导出设置不正确`);
  const sortOrder = record.sortOrder;
  if (typeof sortOrder !== 'number' || !Number.isSafeInteger(sortOrder) || sortOrder < 0)
    return invalidForm(`字段「${name}」的排序值不正确`);
  const helpText = record.helpText;
  if (helpText !== undefined && helpText !== null && typeof helpText !== 'string')
    return invalidForm(`字段「${name}」的填写说明不正确`);

  const minValue = normalizeDecimal(record.minValue, `字段「${name}」的最小值`);
  const maxValue = normalizeDecimal(record.maxValue, `字段「${name}」的最大值`);
  const minLength = nullableUint(record.minLength, `字段「${name}」的最小长度`);
  const maxLength = nullableUint(record.maxLength, `字段「${name}」的最大长度`);
  const maxSelections = nullableUint(record.maxSelections, `字段「${name}」的最多可选数`);
  if (maxSelections !== null && maxSelections < 1)
    return invalidForm(`字段「${name}」的最多可选数必须大于 0`);
  const options = normalizeOptions(record.options, `字段「${name}」`);
  const governance = normalizeGovernance(record.governance, `字段「${name}」`);

  if (minValue !== null && maxValue !== null && compareDecimals(minValue, maxValue) > 0)
    return invalidForm(`字段「${name}」的最小值不能大于最大值`);
  if (minLength !== null && maxLength !== null && minLength > maxLength)
    return invalidForm(`字段「${name}」的最小长度不能大于最大长度`);

  const hasRange = minValue !== null || maxValue !== null;
  const hasLength = minLength !== null || maxLength !== null;
  const hasSelections = maxSelections !== null;
  switch (typeCode as FormFieldType) {
    case 'short_text':
    case 'long_text':
      if (hasRange || hasSelections || options !== null)
        return invalidForm(`字段「${name}」是文本题，不能设置数值范围、最多可选数或选项`);
      break;
    case 'number':
      if (hasLength || hasSelections || options !== null)
        return invalidForm(`字段「${name}」是数字题，不能设置长度、最多可选数或选项`);
      break;
    case 'single_choice':
      if (hasRange || hasLength || hasSelections || options === null)
        return invalidForm(`字段「${name}」是单选题，只能设置选项`);
      break;
    case 'multi_choice':
      if (hasRange || hasLength || options === null)
        return invalidForm(`字段「${name}」是多选题，只能设置选项与最多可选数`);
      if (maxSelections !== null && options !== null && maxSelections > options.length)
        return invalidForm(`字段「${name}」的最多可选数超过了选项数量`);
      break;
    default:
      if (hasRange || hasLength || hasSelections || options !== null)
        return invalidForm(`字段「${name}」不能设置数值范围、长度、最多可选数或选项`);
  }

  const field: MockFormField = {
    fieldCode: fieldCode.trim(),
    typeCode: typeCode as FormFieldType,
    label: name,
    helpText: typeof helpText === 'string' && helpText.trim().length > 0 ? helpText.trim() : null,
    required: record.required,
    visibilityCode: visibilityCode as FieldVisibility,
    exportable: record.exportable,
    sortOrder,
    minValue,
    maxValue,
    minLength,
    maxLength,
    maxSelections,
    options,
  };
  if (governance !== undefined) field.governance = governance;
  return field;
}

/** 整表规范化：字段编码唯一、按排序值排列；治理信息要么整表都有，要么整表都没有。 */
function canonicalizeForm(form: unknown): MockFormField[] {
  const record = asRecord(form);
  if (!record || !Array.isArray(record.fields) || record.fields.length === 0)
    return invalidForm('报名表至少需要一个字段');
  assertOnlyKeys(record, ['fields']);
  const seen = new Set<string>();
  const fields = record.fields.map((input) => {
    const field = canonicalField(input);
    if (seen.has(field.fieldCode)) return invalidForm(`字段编码「${field.fieldCode}」重复`);
    seen.add(field.fieldCode);
    return field;
  });
  const governed = fields.filter((field) => field.governance !== undefined).length;
  if (governed !== 0 && governed !== fields.length)
    return invalidForm('治理信息需要整表统一：每个字段都要记录，或全部不记录');
  fields.sort((left, right) =>
    left.sortOrder === right.sortOrder
      ? left.fieldCode.localeCompare(right.fieldCode)
      : left.sortOrder - right.sortOrder,
  );
  return fields;
}

/** B3 闸门：敏感字段与可导出字段在治理表里都还不被接受。 */
function assertGovernanceGate(fields: MockFormField[]): void {
  for (const field of fields) {
    const governance = field.governance;
    if (!governance) continue;
    if (governance.dataClassCode !== 'ordinary')
      return invalidForm(`字段「${field.label}」是敏感字段，暂不支持保存`);
    if (field.exportable) return invalidForm(`字段「${field.label}」记录了治理信息，不能同时设为可导出`);
  }
}

/** 按固定键序比较，避开对象键顺序差异。 */
function sameFields(left: MockFormField[], right: MockFormField[]): boolean {
  const fingerprint = (fields: MockFormField[]) =>
    JSON.stringify(
      fields.map((field) => [
        field.fieldCode,
        field.typeCode,
        field.label,
        field.helpText,
        field.required,
        field.visibilityCode,
        field.exportable,
        field.sortOrder,
        field.minValue,
        field.maxValue,
        field.minLength,
        field.maxLength,
        field.maxSelections,
        field.options,
        field.governance ?? null,
      ]),
    );
  return fingerprint(left) === fingerprint(right);
}

function toFormDto(form: MockRegistrationForm): AppManagedRegistrationFormDto {
  return toManagedForm(form);
}

// ───────────────────────── 资格规则 ─────────────────────────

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
  return badRequest(message);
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

function sameRules(left: MockQualificationRule[], right: MockQualificationRule[]): boolean {
  const fingerprint = (rules: MockQualificationRule[]) =>
    JSON.stringify(
      rules.map((rule) => [
        rule.ruleTypeCode,
        rule.enforcementCode,
        rule.operator,
        rule.codes ?? null,
        rule.organizationIds ?? null,
        rule.standardIds ?? null,
        rule.minYears ?? null,
        rule.maxYears ?? null,
        rule.warnScore,
        rule.message,
        rule.sortOrder,
      ]),
    );
  return fingerprint(left) === fingerprint(right);
}

function scopeLevel(scope: MockQualificationRuleSet['scope']): number {
  return scope.positionId !== null ? 2 : scope.sessionId !== null ? 1 : 0;
}

function compareScopes(
  left: MockQualificationRuleSet['scope'],
  right: MockQualificationRuleSet['scope'],
): number {
  return (
    scopeLevel(left) - scopeLevel(right) ||
    (left.sessionId ?? '').localeCompare(right.sessionId ?? '') ||
    (left.positionId ?? '').localeCompare(right.positionId ?? '')
  );
}

function canonicalRuleSets(input: unknown): Omit<MockQualificationRuleSet, 'version'>[] {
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

function assertRuleScopeTargets(
  db: MockDb,
  activityId: string,
  ruleSets: Omit<MockQualificationRuleSet, 'version'>[],
): void {
  for (const set of ruleSets) {
    if (set.scope.sessionId === null) continue;
    const session = db.sessions.find(
      (candidate) =>
        candidate.id === set.scope.sessionId && candidate.activityId === activityId && !candidate.deletedAt,
    );
    if (!session) throw fail.conflict('资格规则配置无法安全判定', 21041);
    if (set.scope.positionId === null) continue;
    const position = db.positions.find(
      (candidate) =>
        candidate.id === set.scope.positionId &&
        candidate.activityId === activityId &&
        candidate.sessionId === set.scope.sessionId &&
        !candidate.deletedAt,
    );
    if (!position) throw fail.conflict('资格规则配置无法安全判定', 21041);
  }
}

function toRuleDto(rule: MockQualificationRule): AppActivityQualificationRuleDto {
  return {
    ruleTypeCode: rule.ruleTypeCode,
    enforcementCode: rule.enforcementCode,
    operator: rule.operator,
    ...(rule.codes ? { codes: rule.codes } : {}),
    ...(rule.organizationIds ? { organizationIds: rule.organizationIds } : {}),
    ...(rule.standardIds ? { standardIds: rule.standardIds } : {}),
    ...(rule.ruleTypeCode === 'age'
      ? { minYears: rule.minYears ?? null, maxYears: rule.maxYears ?? null }
      : {}),
    warnScore: rule.warnScore,
    message: rule.message,
    sortOrder: rule.sortOrder,
  };
}

function toRulesDto(ruleSets: MockQualificationRuleSet[]): AppActivityQualificationRulesDto {
  return {
    ruleSets: [...ruleSets]
      .sort((left, right) => compareScopes(left.scope, right.scope))
      .map((set) => ({
        scope: { sessionId: set.scope.sessionId, positionId: set.scope.positionId },
        version: set.version,
        rules: [...set.rules].sort((left, right) => left.sortOrder - right.sortOrder).map(toRuleDto),
      })),
  };
}

// ───────────────────────── 政策选择 ─────────────────────────

type PolicyKind = 'time' | 'contribution';
type LayerCode = 'activity' | 'session' | 'position';

interface StoredScope {
  layerCode: LayerCode;
  sessionId: string | null;
  positionId: string | null;
}
interface StoredPointer {
  policyId: string;
  versionId: string;
  definitionHash: string;
}
type StoredSelection = { mode: 'inherit'; pointer: null } | { mode: 'explicit'; pointer: StoredPointer };
interface StoredItem {
  scope: StoredScope;
  selection: StoredSelection;
}
interface StoredState {
  selectionRevisionId: string | null;
  revision: number;
  selectionHash: string | null;
  createdAt: string | null;
  items: StoredItem[];
}

const POLICY = {
  time: {
    label: '时长政策',
    layers: ['activity', 'session', 'position'] as readonly LayerCode[],
    invalid: 20205,
    unavailable: 20206,
    stale: 20207,
    conflict: 20208,
    policyUnavailable: 20210,
    unchanged: 20211,
    idPrefix: 'tsel',
  },
  contribution: {
    label: '贡献政策',
    layers: ['activity', 'position'] as readonly LayerCode[],
    invalid: 20247,
    unavailable: 20248,
    stale: 20249,
    conflict: 20250,
    policyUnavailable: 20252,
    unchanged: 20253,
    idPrefix: 'csel',
  },
} as const;

const EMPTY_STATE: StoredState = {
  selectionRevisionId: null,
  revision: 0,
  selectionHash: null,
  createdAt: null,
  items: [],
};

type PolicyErrorKey = 'invalid' | 'unavailable' | 'stale' | 'conflict' | 'policyUnavailable' | 'unchanged';

function policyError(kind: PolicyKind, key: PolicyErrorKey): never {
  const config = POLICY[kind];
  const messages: Record<PolicyErrorKey, string> = {
    invalid: `活动${config.label}选择无效`,
    unavailable: `活动${config.label}选择引用不存在或不可访问`,
    stale: `活动${config.label}选择已变化，请刷新后重试`,
    conflict: `此操作标识已用于其他${config.label}选择`,
    policyUnavailable: `当前${config.label}引用不可用于新的选择`,
    unchanged: `活动${config.label}选择没有实际变化`,
  };
  const status = key === 'invalid' || key === 'policyUnavailable' ? 400 : key === 'unavailable' ? 404 : 409;
  throw new MockError(status, config[key], messages[key]);
}

function storedState(db: MockDb, activityId: string, kind: PolicyKind): StoredState {
  const state = db.policySelections[activityId]?.[kind];
  return state ? (state as unknown as StoredState) : EMPTY_STATE;
}

function scopeKey(scope: StoredScope): string {
  return `${scope.layerCode}:${scope.sessionId ?? ''}:${scope.positionId ?? ''}`;
}

function compareItems(left: StoredItem, right: StoredItem): number {
  const last = '\uffff';
  return (
    left.scope.layerCode.localeCompare(right.scope.layerCode) ||
    (left.scope.sessionId ?? last).localeCompare(right.scope.sessionId ?? last) ||
    (left.scope.positionId ?? last).localeCompare(right.scope.positionId ?? last)
  );
}

function selectionHash(kind: PolicyKind, activityId: string, items: StoredItem[]): string {
  const keys = [...items].sort(compareItems).map((item) => {
    const pointer = item.selection.pointer;
    return `${scopeKey(item.scope)}=${item.selection.mode}:${pointer?.versionId ?? ''}:${pointer?.definitionHash ?? ''}`;
  });
  return hash(kind, activityId, ...keys);
}

function parseScope(kind: PolicyKind, raw: unknown): StoredScope {
  const record = asRecord(raw);
  if (!record) return policyError(kind, 'invalid');
  const layerCode = record.layerCode;
  if (typeof layerCode !== 'string' || !POLICY[kind].layers.includes(layerCode as LayerCode))
    return policyError(kind, 'invalid');
  const id = (value: unknown): string | null => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || value.trim().length === 0) return policyError(kind, 'invalid');
    return value;
  };
  const sessionId = id(record.sessionId);
  const positionId = id(record.positionId);
  if (layerCode === 'activity' && (sessionId !== null || positionId !== null))
    return policyError(kind, 'invalid');
  if (layerCode === 'session' && (sessionId === null || positionId !== null))
    return policyError(kind, 'invalid');
  if (layerCode === 'position' && (sessionId === null || positionId === null))
    return policyError(kind, 'invalid');
  return { layerCode: layerCode as LayerCode, sessionId, positionId };
}

function parseSelection(db: MockDb, kind: PolicyKind, raw: unknown): StoredSelection {
  const record = asRecord(raw);
  if (!record) return policyError(kind, 'invalid');
  if (record.mode === 'inherit') return { mode: 'inherit', pointer: null };
  if (record.mode !== 'explicit') return policyError(kind, 'invalid');
  const pointer = asRecord(record.pointer);
  if (!pointer) return policyError(kind, 'invalid');
  const text = (value: unknown): string =>
    typeof value === 'string' && value.trim().length > 0 ? value : policyError(kind, 'invalid');
  const policyId = text(pointer.policyId);
  const versionId = text(pointer.versionId);
  const definitionHash = text(pointer.definitionHash);
  const catalog: {
    policyId: string;
    versionId: string;
    definitionHash: string;
    evaluatorVersion?: number;
  }[] = kind === 'time' ? db.catalog.timePolicies : db.catalog.contributionPolicies;
  const match = catalog.find((entry) => entry.versionId === versionId && entry.policyId === policyId);
  if (!match) return policyError(kind, 'unavailable');
  if (match.definitionHash !== definitionHash) return policyError(kind, 'policyUnavailable');
  if (kind === 'contribution' && pointer.evaluatorVersion !== match.evaluatorVersion)
    return policyError(kind, 'policyUnavailable');
  return { mode: 'explicit', pointer: { policyId, versionId, definitionHash } };
}

function assertScopeTarget(db: MockDb, activityId: string, kind: PolicyKind, scope: StoredScope): void {
  if (scope.sessionId === null) return;
  const session = db.sessions.find(
    (candidate) =>
      candidate.id === scope.sessionId && candidate.activityId === activityId && !candidate.deletedAt,
  );
  if (!session) return policyError(kind, 'unavailable');
  if (scope.positionId === null) return;
  const position = db.positions.find(
    (candidate) =>
      candidate.id === scope.positionId &&
      candidate.activityId === activityId &&
      candidate.sessionId === scope.sessionId &&
      !candidate.deletedAt,
  );
  if (!position) return policyError(kind, 'unavailable');
}

function applyChanges(kind: PolicyKind, current: StoredItem[], changes: StoredItem[]): StoredItem[] {
  const next = new Map(current.map((item) => [scopeKey(item.scope), item]));
  const seen = new Set<string>();
  for (const change of changes) {
    const key = scopeKey(change.scope);
    if (seen.has(key)) return policyError(kind, 'invalid');
    seen.add(key);
    // 贡献政策没有场次层：岗位「继承」等于撤销岗位级选择。
    if (
      kind === 'contribution' &&
      change.scope.layerCode === 'position' &&
      change.selection.mode === 'inherit'
    )
      next.delete(key);
    else next.set(key, change);
  }
  return [...next.values()].sort(compareItems);
}

interface ResolvedTarget {
  scope: StoredScope;
  pointer: StoredPointer | null;
  sourceLayerCode: LayerCode | null;
}

function explicitAt(items: StoredItem[], scope: StoredScope): StoredPointer | null {
  const item = items.find((candidate) => scopeKey(candidate.scope) === scopeKey(scope));
  return item?.selection.mode === 'explicit' ? item.selection.pointer : null;
}

function resolveTargets(kind: PolicyKind, items: StoredItem[], targets: StoredScope[]): ResolvedTarget[] {
  const activityScope: StoredScope = { layerCode: 'activity', sessionId: null, positionId: null };
  const rootPointer = explicitAt(items, activityScope);
  const root: ResolvedTarget = {
    scope: activityScope,
    pointer: rootPointer,
    sourceLayerCode: rootPointer ? 'activity' : null,
  };
  return targets.map((scope) => {
    if (scope.layerCode === 'activity') return root;
    if (kind === 'contribution') {
      const pointer = explicitAt(items, scope);
      return {
        scope,
        pointer: pointer ?? rootPointer,
        sourceLayerCode: pointer ? 'position' : root.sourceLayerCode,
      };
    }
    const sessionScope: StoredScope = { layerCode: 'session', sessionId: scope.sessionId, positionId: null };
    const sessionPointer = scope.layerCode === 'position' ? explicitAt(items, sessionScope) : null;
    const own = explicitAt(items, scope);
    const pointer = own ?? (scope.layerCode === 'position' ? sessionPointer : null) ?? rootPointer;
    const source: LayerCode | null = own
      ? scope.layerCode
      : scope.layerCode === 'position' && sessionPointer
        ? 'session'
        : rootPointer
          ? 'activity'
          : null;
    return { scope, pointer, sourceLayerCode: source };
  });
}

function resolutionTargets(db: MockDb, activityId: string, kind: PolicyKind): StoredScope[] {
  const activityScope: StoredScope = { layerCode: 'activity', sessionId: null, positionId: null };
  const sessions = db.sessions
    .filter((session) => session.activityId === activityId && !session.deletedAt)
    .sort((a, b) => a.id.localeCompare(b.id));
  const positions = db.positions
    .filter(
      (position) => position.activityId === activityId && position.sessionId !== null && !position.deletedAt,
    )
    .sort((a, b) => (a.sessionId ?? '').localeCompare(b.sessionId ?? '') || a.id.localeCompare(b.id));
  if (kind === 'contribution') {
    return [
      activityScope,
      ...positions.map((position) => ({
        layerCode: 'position' as const,
        sessionId: position.sessionId,
        positionId: position.id,
      })),
    ];
  }
  return [
    activityScope,
    ...sessions.flatMap((session) => [
      { layerCode: 'session' as const, sessionId: session.id, positionId: null },
      ...positions
        .filter((position) => position.sessionId === session.id)
        .map((position) => ({
          layerCode: 'position' as const,
          sessionId: session.id,
          positionId: position.id,
        })),
    ]),
  ];
}

function selectionPage(ctx: RouteContext): { page: number; pageSize: number } {
  const page = qNum(ctx.query, 'page', 1);
  const pageSize = qNum(ctx.query, 'pageSize', 50);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100
  )
    return badRequest();
  return { page, pageSize };
}

function toTimeItem(item: StoredItem): AppActivityTimePolicySelectionItemDto {
  return {
    scope: {
      layerCode: item.scope.layerCode,
      sessionId: toNullable(item.scope.sessionId),
      positionId: toNullable(item.scope.positionId),
    },
    selection:
      item.selection.mode === 'explicit'
        ? { mode: 'explicit', pointer: item.selection.pointer }
        : { mode: 'inherit', pointer: null as unknown as AppActivityTimePolicyPointerDto },
  };
}

function toContributionItem(db: MockDb, item: StoredItem): AppActivityContributionPolicySelectionItemDto {
  const pointer = item.selection.pointer;
  const evaluatorVersion = pointer
    ? (db.catalog.contributionPolicies.find((entry) => entry.versionId === pointer.versionId)
        ?.evaluatorVersion ?? 1)
    : 1;
  return {
    scope: {
      layerCode: item.scope.layerCode === 'session' ? 'activity' : item.scope.layerCode,
      sessionId: item.scope.sessionId,
      positionId: item.scope.positionId,
    },
    selection:
      pointer !== null
        ? { mode: 'explicit', pointer: { ...pointer, evaluatorVersion } }
        : { mode: 'inherit', pointer: null as unknown as AppActivityContributionPolicyPointerDto },
  };
}

function getTimePolicyReadiness(ctx: RouteContext) {
  const activity = loadManaged(ctx);
  const state = storedState(ctx.db, activity.id, 'time');
  const targets = resolutionTargets(ctx.db, activity.id, 'time');
  const issues = new Set<string>();
  if (!state.items.length) issues.add('TIME_POLICY_UNREPRESENTABLE');
  else {
    const scopeKeys = new Set(targets.map(scopeKey));
    for (const item of state.items) {
      if (!scopeKeys.has(scopeKey(item.scope))) issues.add('TIME_POLICY_TARGET_INVALID');
      const pointer = item.selection.pointer;
      if (pointer && !ctx.db.catalog.timePolicies.some((entry) =>
        entry.policyId === pointer.policyId && entry.versionId === pointer.versionId &&
        entry.definitionHash === pointer.definitionHash,
      )) issues.add('TIME_POLICY_REFERENCE_UNAVAILABLE');
    }
    if (resolveTargets('time', state.items, targets).some((entry) => !entry.pointer))
      issues.add('TIME_POLICY_COVERAGE_INCOMPLETE');
  }
  return { revision: state.revision, checkedAt: ctx.now.toISOString(), issueCodes: [...issues] };
}

function getSelection(
  ctx: RouteContext,
  kind: PolicyKind,
): AppActivityTimePolicySelectionResponseDto | AppActivityContributionPolicySelectionResponseDto {
  const activity = loadManaged(ctx);
  const state = storedState(ctx.db, activity.id, kind);
  const { page, pageSize } = selectionPage(ctx);
  const requested = ctx.query.revision;
  if (requested !== undefined) {
    const revision = Number(requested);
    if (!Number.isSafeInteger(revision) || revision < 0) return badRequest();
    if (revision !== state.revision) return policyError(kind, 'unavailable');
  }
  const items = [...state.items].sort(compareItems);
  const pageItems = items.slice((page - 1) * pageSize, page * pageSize);
  const resolved = resolveTargets(kind, items, resolutionTargets(ctx.db, activity.id, kind));
  const resolvedTargetCount = resolved.filter((entry) => entry.pointer !== null).length;
  const base = {
    activityId: activity.id,
    selectionRevisionId: state.selectionRevisionId,
    revision: state.revision,
    selectionHash: state.selectionHash,
    createdAt: state.createdAt,
    total: items.length,
    page,
    pageSize,
    resolutionSummary: {
      targetCount: resolved.length,
      resolvedTargetCount,
      unresolvedTargetCount: resolved.length - resolvedTargetCount,
    },
  };
  if (kind === 'time') {
    return { ...base, items: pageItems.map(toTimeItem) };
  }
  return {
    ...base,
    items: pageItems.map((item) => toContributionItem(ctx.db, item)),
    resolved: resolved.map((entry) => ({
      scope: entry.scope,
      pointer: entry.pointer,
      sourceLayerCode: entry.sourceLayerCode,
    })),
  };
}

function patchSelection(
  ctx: RouteContext,
  kind: PolicyKind,
): AppActivityTimePolicySelectionResultDto | AppActivityContributionPolicySelectionResultDto {
  const activity = loadManaged(ctx);
  const config = POLICY[kind];
  const operationKey = ctx.body.operationKey;
  if (typeof operationKey !== 'string' || operationKey.length === 0) return badRequest('operationKey 必填');
  const expectedRevision = ctx.body.expectedRevision;
  if (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
    return policyError(kind, 'invalid');
  const rawChanges = ctx.body.changes;
  if (!Array.isArray(rawChanges) || rawChanges.length === 0 || rawChanges.length > 10001)
    return policyError(kind, 'invalid');
  const changes: StoredItem[] = rawChanges.map((raw) => {
    const record = asRecord(raw);
    if (!record) return policyError(kind, 'invalid');
    return {
      scope: parseScope(kind, record.scope),
      selection: parseSelection(ctx.db, kind, record.selection),
    };
  });

  // 幂等：同一操作键 + 同一意图重放首次回执；换了意图返回操作键冲突。
  const receiptId = `policy-${kind}:${activity.id}:${operationKey}`;
  const fingerprint = JSON.stringify({ activityId: activity.id, expectedRevision, changes });
  const prior = ctx.db.opKeys[receiptId];
  if (prior) {
    if (prior.fingerprint !== fingerprint) return policyError(kind, 'conflict');
    return prior.result as AppActivityTimePolicySelectionResultDto;
  }

  const state = storedState(ctx.db, activity.id, kind);
  if (state.revision !== expectedRevision || expectedRevision >= 2147483646)
    return policyError(kind, 'stale');
  if (activity.statusCode !== 'draft' || activity.publishReview?.status === 'pending')
    return policyError(kind, 'unavailable');
  for (const change of changes) assertScopeTarget(ctx.db, activity.id, kind, change.scope);

  const next = applyChanges(kind, state.items, changes);
  if (kind === 'contribution' && !next.some((item) => item.scope.layerCode === 'activity'))
    return policyError(kind, 'invalid');
  if (selectionHash(kind, activity.id, next) === selectionHash(kind, activity.id, state.items))
    return policyError(kind, 'unchanged');

  const createdAt = ctx.now.toISOString();
  const result = {
    activityId: activity.id,
    selectionRevisionId: ctx.id(config.idPrefix),
    revision: expectedRevision + 1,
    selectionHash: selectionHash(kind, activity.id, next),
    createdAt,
  };
  const existing = ctx.db.policySelections[activity.id];
  const stored = { ...result, items: next } as unknown as NonNullable<
    MockDb['policySelections'][string]['time']
  >;
  ctx.db.policySelections[activity.id] = {
    time: kind === 'time' ? stored : (existing?.time ?? null),
    contribution: kind === 'contribution' ? stored : (existing?.contribution ?? null),
  };
  ctx.db.opKeys[receiptId] = { fingerprint, result };
  return result;
}

// ───────────────────────── 模板解析 ─────────────────────────

type ResolutionSource = 'template' | 'activity' | 'system-default';

interface TemplateDefaults {
  registrationModeCode: string;
  locationRequired: boolean;
  checkInRadiusMeters: number;
  archiveWaitingDays: number;
}

/** 模板带来的默认值（按模板 code）；演示库的模板定义不落库，这里给出可解析的默认结构。 */
const TEMPLATE_DEFAULTS: Record<string, TemplateDefaults> = {
  event_support_v5: {
    registrationModeCode: 'open_apply',
    locationRequired: true,
    checkInRadiusMeters: 300,
    archiveWaitingDays: 30,
  },
  team_training_v4: {
    registrationModeCode: 'open_apply',
    locationRequired: true,
    checkInRadiusMeters: 200,
    archiveWaitingDays: 14,
  },
  general_meeting_v3: {
    registrationModeCode: 'open_apply',
    locationRequired: false,
    checkInRadiusMeters: 200,
    archiveWaitingDays: 7,
  },
  rescue_mission_v2: {
    registrationModeCode: 'admin_only',
    locationRequired: true,
    checkInRadiusMeters: 500,
    archiveWaitingDays: 30,
  },
  wutongshan_duty_v3: {
    registrationModeCode: 'open_apply',
    locationRequired: true,
    checkInRadiusMeters: 300,
    archiveWaitingDays: 30,
  },
};

const SYSTEM_DEFAULTS: TemplateDefaults = {
  registrationModeCode: 'open_apply',
  locationRequired: false,
  checkInRadiusMeters: 200,
  archiveWaitingDays: 30,
};

function resolveValue<T>(
  activityValue: T | null | undefined,
  templateValue: T | undefined,
  systemValue: T,
): { value: T; source: ResolutionSource } {
  if (activityValue !== null && activityValue !== undefined)
    return { value: activityValue, source: 'activity' };
  if (templateValue !== undefined) return { value: templateValue, source: 'template' };
  return { value: systemValue, source: 'system-default' };
}

function templateResolution(db: MockDb, activity: MockActivity): ActivityTemplateResolutionResponseDto {
  // 演示库的活动记录没有存 templateVersionId；未存时按活动类型匹配目录里的模板，仅用于展示来源。
  const template =
    db.catalog.templateVersions.find((version) => version.id === activity.templateVersionId) ??
    db.catalog.templateVersions.find(
      (version) => version.statusCode === 'active' && version.activityTypeCode === activity.activityTypeCode,
    ) ??
    null;
  const defaults = template ? TEMPLATE_DEFAULTS[template.code] : undefined;
  const activityLevel = {
    registrationModeCode: resolveValue(
      activity.registrationModeCode,
      defaults?.registrationModeCode,
      SYSTEM_DEFAULTS.registrationModeCode,
    ),
    locationRequired: resolveValue(
      activity.defaultLocationRequired,
      defaults?.locationRequired,
      SYSTEM_DEFAULTS.locationRequired,
    ),
    checkInRadiusMeters: resolveValue(
      activity.defaultCheckInRadiusMeters,
      defaults?.checkInRadiusMeters,
      SYSTEM_DEFAULTS.checkInRadiusMeters,
    ),
    archiveWaitingDays: resolveValue(
      activity.archiveWaitingDays,
      defaults?.archiveWaitingDays,
      SYSTEM_DEFAULTS.archiveWaitingDays,
    ),
  };
  const sessions = db.sessions
    .filter((session) => session.activityId === activity.id && !session.deletedAt)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
    .map((session) => {
      const own =
        session.locationPolicySourceCode === 'session' || session.locationPolicySourceCode === 'position';
      const locationRequired = own
        ? { value: session.locationRequired, source: 'activity' as const }
        : activityLevel.locationRequired;
      const radiusMeters =
        session.radiusMeters !== null
          ? { value: session.radiusMeters, source: 'activity' as const }
          : session.locationRequired
            ? activityLevel.checkInRadiusMeters
            : { value: null, source: 'activity' as const };
      const positions = db.positions
        .filter(
          (position) =>
            position.activityId === activity.id && position.sessionId === session.id && !position.deletedAt,
        )
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
        .map((position) => ({
          positionId: position.id,
          code: position.code,
          name: position.name,
          cancelled: false,
          locationRequired: position.locationRequired ?? session.locationRequired,
          radiusMeters: position.radiusMeters,
          locationPolicySourceCode:
            position.locationRequired === null ? session.locationPolicySourceCode : 'position',
          resolution: {
            locationRequired:
              position.locationRequired === null
                ? locationRequired
                : { value: position.locationRequired, source: 'activity' as const },
            radiusMeters:
              position.radiusMeters !== null
                ? { value: position.radiusMeters, source: 'activity' as const }
                : position.locationRequired === false
                  ? { value: null, source: 'activity' as const }
                  : radiusMeters,
          },
        }));
      return {
        sessionId: session.id,
        code: session.code,
        name: session.name,
        statusCode: session.statusCode,
        startAt: session.startAt,
        endAt: session.endAt,
        locationRequired: session.locationRequired,
        radiusMeters: session.radiusMeters,
        locationPolicySourceCode: session.locationPolicySourceCode,
        checkInOpenAt: session.checkInOpenAt,
        checkInCloseAt: session.checkInCloseAt,
        checkOutOpenAt: session.checkOutOpenAt,
        checkOutCloseAt: session.checkOutCloseAt,
        lateGraceMinutes: session.lateGraceMinutes,
        earlyLeaveThresholdMinutes: session.earlyLeaveThresholdMinutes,
        resolution: {
          locationRequired,
          radiusMeters,
          checkInOpenAt: { value: session.checkInOpenAt, source: 'activity' as const },
          checkInCloseAt: { value: session.checkInCloseAt, source: 'activity' as const },
          checkOutOpenAt: { value: session.checkOutOpenAt, source: 'activity' as const },
          checkOutCloseAt: { value: session.checkOutCloseAt, source: 'activity' as const },
          lateGraceMinutes: { value: session.lateGraceMinutes, source: 'activity' as const },
          earlyLeaveThresholdMinutes: {
            value: session.earlyLeaveThresholdMinutes,
            source: 'activity' as const,
          },
        },
        positions,
      };
    });
  return { templateVersionId: template?.id ?? null, activity: activityLevel, sessions };
}

// ───────────────────────── 路由 ─────────────────────────

export const managedSetupRoutes: RouteDef[] = [
  // ── 场次 ──
  route('GET', `${BASE}/sessions`, (ctx) => {
    const activity = loadStructureForRead(ctx);
    const items = byOrder(
      ctx.db.sessions.filter((session) => session.activityId === activity.id && !session.deletedAt),
    ).map(toSessionDto);
    return pageOf(items, ctx.query);
  }),

  route('POST', `${BASE}/sessions`, (ctx) => {
    const activity = loadManaged(ctx);
    assertDraft(activity);
    const input = sessionCreateInput(ctx.body as unknown as CreateAppManagedActivitySessionDto);
    assertSessionCodeAvailable(ctx.db, activity.id, input.code);
    assertSessionNameAvailable(ctx.db, activity.id, input.name);
    assertSessionValid(activity, input);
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
      locationSupplement: input.locationSupplement,
      longitude: input.longitude,
      latitude: input.latitude,
      meetingPoint: input.meetingPoint,
      executionPoint: input.executionPoint,
      evacuationPoint: input.evacuationPoint,
      capacity: input.capacity,
      checkInOpenAt: input.checkInOpenAt,
      checkInCloseAt: input.checkInCloseAt,
      checkOutOpenAt: input.checkOutOpenAt,
      checkOutCloseAt: input.checkOutCloseAt,
      preparationStartAt: input.preparationStartAt,
      locationRequired: input.locationRequired,
      radiusMeters: input.radiusMeters,
      locationPolicySourceCode: 'session',
      accuracyWarningMeters: 50,
      lateGraceMinutes: input.lateGraceMinutes,
      earlyLeaveThresholdMinutes: input.earlyLeaveThresholdMinutes,
      statusCode: 'scheduled',
      workflowRevision: activity.workflowRevision,
      sortOrder: input.sortOrder,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    ctx.db.sessions.push(session);
    return toSessionDto(session);
  }),

  route('PATCH', `${BASE}/sessions/:sessionId`, (ctx) => {
    const activity = loadManaged(ctx);
    assertDraft(activity);
    const current = findSessionOrThrow(ctx.db, activity.id, ctx.params.sessionId);
    const input = sessionUpdateInput(current, ctx.body as unknown as UpdateAppManagedActivitySessionDto);
    assertSessionNameAvailable(ctx.db, activity.id, input.name, current.id);
    assertSessionValid(activity, input);
    const { locationText, longitude, latitude, locationSupplement, locationRequired } = ctx.body;
    const changed = locationText !== undefined && locationText !== current.locationText;
    if (
      !activity.isOnline &&
      (changed || longitude !== undefined || latitude !== undefined) &&
      (locationText === undefined || longitude == null || latitude == null)
    )
      throw fail.badRequest('请重新选择场次地点', 20260);
    if (
      changed ||
      longitude !== undefined ||
      latitude !== undefined ||
      locationSupplement !== undefined ||
      locationRequired === true
    )
      assertPlace(
        activity.isOnline ?? false,
        input.locationText,
        input.longitude,
        input.latitude,
        input.locationRequired,
      );
    const now = ctx.now.toISOString();
    current.locationSupplement = input.locationSupplement;
    current.name = input.name;
    current.startAt = input.startAt;
    current.endAt = input.endAt;
    current.locationText = input.locationText;
    current.longitude = input.longitude;
    current.latitude = input.latitude;
    current.meetingPoint = input.meetingPoint;
    current.executionPoint = input.executionPoint;
    current.evacuationPoint = input.evacuationPoint;
    current.capacity = input.capacity;
    current.checkInOpenAt = input.checkInOpenAt;
    current.checkInCloseAt = input.checkInCloseAt;
    current.checkOutOpenAt = input.checkOutOpenAt;
    current.checkOutCloseAt = input.checkOutCloseAt;
    current.preparationStartAt = input.preparationStartAt;
    current.locationRequired = input.locationRequired;
    current.radiusMeters = input.radiusMeters;
    current.lateGraceMinutes = input.lateGraceMinutes;
    current.earlyLeaveThresholdMinutes = input.earlyLeaveThresholdMinutes;
    current.sortOrder = input.sortOrder;
    current.updatedAt = now;
    return toSessionDto(current);
  }),

  route('DELETE', `${BASE}/sessions/:sessionId`, (ctx) => {
    const activity = loadManaged(ctx);
    assertDraft(activity);
    const session = findSessionOrThrow(ctx.db, activity.id, ctx.params.sessionId);
    const hasParticipation = ctx.db.participations.some(
      (participation) => participation.activityId === activity.id && participation.sessionId === session.id,
    );
    if (hasParticipation) throw fail.conflict('该项已关联报名或考勤记录，不能删除。', 20127);
    const now = ctx.now.toISOString();
    session.deletedAt = now;
    session.updatedAt = now;
    for (const position of ctx.db.positions) {
      if (position.activityId === activity.id && position.sessionId === session.id && !position.deletedAt) {
        position.deletedAt = now;
        position.updatedAt = now;
      }
    }
    return toSessionDto(session);
  }),

  // ── 活动级岗位 ──
  route('GET', `${BASE}/positions`, (ctx) => {
    const activity = loadManaged(ctx);
    return byOrder(
      ctx.db.positions.filter(
        (position) =>
          position.activityId === activity.id && position.sessionId === null && !position.deletedAt,
      ),
    ).map(toActivityPositionDto);
  }),

  route('POST', `${BASE}/positions`, (ctx) => {
    const activity = loadManaged(ctx);
    assertNoPendingReview(activity);
    assertDraft(activity);
    const input = positionCreateInput(ctx.body as unknown as CreateAppManagedActivityPositionDto);
    if (
      ctx.db.positions.some(
        (position) =>
          position.activityId === activity.id &&
          position.sessionId === null &&
          !position.deletedAt &&
          position.name === input.name,
      )
    ) {
      throw fail.conflict('同一活动已存在同名岗位', 20003);
    }
    assertPositionDictionaries(ctx.db, input);
    assertActivityPositionTime(activity, input);
    assertActivityPositionCapacity(ctx.db, activity, input.capacity);
    const now = ctx.now.toISOString();
    const id = ctx.id('pos');
    const position: MockPosition = {
      id,
      activityId: activity.id,
      sessionId: null,
      code: `activity-${id}`,
      name: input.name,
      attendanceRoleCode: input.attendanceRoleCode,
      capacity: input.capacity,
      startAt: input.startAt,
      endAt: input.endAt,
      genderRequirementCode: input.genderRequirementCode,
      locationRequired: null,
      radiusMeters: null,
      leaderMemberId: null,
      description: input.description,
      equipmentNotes: null,
      sortOrder: input.sortOrder,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    ctx.db.positions.push(position);
    return toActivityPositionDto(position);
  }),

  route('PATCH', `${BASE}/positions/:activityPositionId`, (ctx) => {
    const activity = loadManaged(ctx);
    assertNoPendingReview(activity);
    assertDraft(activity);
    const current = findActivityPositionOrThrow(ctx.db, activity.id, ctx.params.activityPositionId);
    const input = positionUpdateInput(current, ctx.body as unknown as UpdateAppManagedActivityPositionDto);
    if (
      ctx.db.positions.some(
        (position) =>
          position.activityId === activity.id &&
          position.sessionId === null &&
          !position.deletedAt &&
          position.name === input.name &&
          position.id !== current.id,
      )
    ) {
      throw fail.conflict('同一活动已存在同名岗位', 20003);
    }
    assertPositionDictionaries(ctx.db, input);
    assertActivityPositionTime(activity, input);
    assertActivityPositionCapacity(ctx.db, activity, input.capacity, current.id);
    const passed = ctx.db.registrations.filter(
      (registration) =>
        registration.activityId === activity.id &&
        !registration.deletedAt &&
        registration.statusCode === 'pass' &&
        registration.positionId === current.id,
    ).length;
    if (input.capacity !== null && input.capacity < passed)
      throw fail.badRequest('活动岗位名额配置无效', 20018);
    applyPositionInput(current, input, ctx.now.toISOString());
    return toActivityPositionDto(current);
  }),

  route('DELETE', `${BASE}/positions/:activityPositionId`, (ctx) => {
    const activity = loadManaged(ctx);
    assertNoPendingReview(activity);
    assertDraft(activity);
    const current = findActivityPositionOrThrow(ctx.db, activity.id, ctx.params.activityPositionId);
    const active = ctx.db.registrations.some(
      (registration) =>
        registration.activityId === activity.id &&
        !registration.deletedAt &&
        registration.positionId === current.id &&
        ['pending', 'pass', 'waitlisted'].includes(registration.statusCode),
    );
    if (active) throw fail.conflict('活动岗位仍有活跃报名，不可删除', 20031);
    current.deletedAt = ctx.now.toISOString();
    current.updatedAt = current.deletedAt;
    return toActivityPositionDto(current);
  }),

  // ── 场次岗位 ──
  route('GET', `${BASE}/sessions/:sessionId/positions`, (ctx) => {
    const activity = loadStructureForRead(ctx);
    const session = findSessionOrThrow(ctx.db, activity.id, ctx.params.sessionId);
    const items = byOrder(
      ctx.db.positions.filter(
        (position) =>
          position.activityId === activity.id && position.sessionId === session.id && !position.deletedAt,
      ),
    ).map(toSessionPositionDto);
    return pageOf(items, ctx.query);
  }),

  route('POST', `${BASE}/sessions/:sessionId/positions`, (ctx) => {
    const activity = loadManaged(ctx);
    assertDraft(activity);
    const session = findSessionOrThrow(ctx.db, activity.id, ctx.params.sessionId);
    const body = ctx.body as unknown as CreateAppManagedActivitySessionPositionDto;
    const code = requiredText(body.code, '岗位编码必填');
    const input = positionCreateInput(body);
    const siblings = ctx.db.positions.filter(
      (position) =>
        position.activityId === activity.id && position.sessionId === session.id && !position.deletedAt,
    );
    if (siblings.some((position) => position.code === code))
      throw fail.conflict('同一场次已存在相同岗位编码', 20137);
    if (siblings.some((position) => position.name === input.name))
      throw fail.conflict('同一场次已存在同名岗位', 20138);
    assertPositionDictionaries(ctx.db, input);
    assertSessionPositionValid(session, input);
    const now = ctx.now.toISOString();
    const position: MockPosition = {
      id: ctx.id('pos'),
      activityId: activity.id,
      sessionId: session.id,
      code,
      name: input.name,
      attendanceRoleCode: input.attendanceRoleCode,
      capacity: input.capacity,
      startAt: input.startAt,
      endAt: input.endAt,
      genderRequirementCode: input.genderRequirementCode,
      locationRequired: input.locationRequired,
      radiusMeters: input.radiusMeters,
      leaderMemberId: input.leaderMemberId,
      description: input.description,
      equipmentNotes: input.equipmentNotes,
      sortOrder: input.sortOrder,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    ctx.db.positions.push(position);
    return toSessionPositionDto(position);
  }),

  route('PATCH', `${BASE}/sessions/:sessionId/positions/:positionId`, (ctx) => {
    const activity = loadManaged(ctx);
    assertDraft(activity);
    const session = findSessionOrThrow(ctx.db, activity.id, ctx.params.sessionId);
    const current = findSessionPositionOrThrow(ctx.db, activity.id, session.id, ctx.params.positionId);
    const input = positionUpdateInput(
      current,
      ctx.body as unknown as UpdateAppManagedActivitySessionPositionDto,
    );
    const duplicate = ctx.db.positions.some(
      (position) =>
        position.activityId === activity.id &&
        position.sessionId === session.id &&
        !position.deletedAt &&
        position.name === input.name &&
        position.id !== current.id,
    );
    if (duplicate) throw fail.conflict('同一场次已存在同名岗位', 20138);
    assertPositionDictionaries(ctx.db, input);
    assertSessionPositionValid(session, input);
    applyPositionInput(current, input, ctx.now.toISOString());
    return toSessionPositionDto(current);
  }),

  route('DELETE', `${BASE}/sessions/:sessionId/positions/:positionId`, (ctx) => {
    const activity = loadManaged(ctx);
    assertDraft(activity);
    const session = findSessionOrThrow(ctx.db, activity.id, ctx.params.sessionId);
    const current = findSessionPositionOrThrow(ctx.db, activity.id, session.id, ctx.params.positionId);
    const hasParticipation = ctx.db.participations.some(
      (participation) =>
        participation.activityId === activity.id &&
        participation.sessionId === session.id &&
        participation.positionId === current.id,
    );
    if (hasParticipation) throw fail.conflict('该项已关联报名或考勤记录，不能删除。', 20127);
    current.deletedAt = ctx.now.toISOString();
    current.updatedAt = current.deletedAt;
    return toSessionPositionDto(current);
  }),

  // ── 报名表单 ──
  route('GET', `${BASE}/registration-form`, (ctx) => {
    const activity = loadManaged(ctx);
    assertReadable(activity);
    const form = ctx.db.registrationForms[activity.id];
    return form ? toFormDto(form) : null;
  }),

  route('PUT', `${BASE}/registration-form`, (ctx) => {
    const activity = loadManaged(ctx);
    assertDraft(activity);
    const form = ctx.body.form;
    const existing = ctx.db.registrationForms[activity.id];
    // form: null 是「停用报名表」；其余一律按整表定义规范化。
    if (form === null) {
      delete ctx.db.registrationForms[activity.id];
      return null;
    }
    const fields = canonicalizeForm(form);
    assertGovernanceGate(fields);
    if (existing && sameFields(existing.fields, fields)) return toFormDto(existing);
    if (
      existing &&
      existing.fields.some((field) => field.governance !== undefined) &&
      fields.every((field) => field.governance === undefined)
    ) {
      return invalidForm('当前报名表已记录治理信息，不能改回不带治理信息的表单');
    }
    const next: MockRegistrationForm = { version: (existing?.version ?? 0) + 1, fields };
    ctx.db.registrationForms[activity.id] = next;
    return toFormDto(next);
  }),

  // ── 资格规则 ──
  route('GET', `${BASE}/qualification-rules`, (ctx) => {
    const activity = loadManaged(ctx);
    assertReadable(activity);
    return toRulesDto(ctx.db.qualificationRules[activity.id] ?? []);
  }),

  route('PUT', `${BASE}/qualification-rules`, (ctx) => {
    const activity = loadManaged(ctx);
    assertDraft(activity);
    const body = ctx.body as unknown as PutAppManagedActivityQualificationRulesDto;
    const target = canonicalRuleSets(body);
    assertRuleScopeTargets(ctx.db, activity.id, target);
    const existing = ctx.db.qualificationRules[activity.id] ?? [];
    const next: MockQualificationRuleSet[] = target.map((set) => {
      const previous = existing.find(
        (candidate) =>
          candidate.scope.sessionId === set.scope.sessionId &&
          candidate.scope.positionId === set.scope.positionId,
      );
      const unchanged = previous !== undefined && sameRules(previous.rules, set.rules);
      return {
        scope: set.scope,
        version: previous ? (unchanged ? previous.version : previous.version + 1) : 1,
        rules: set.rules,
      };
    });
    ctx.db.qualificationRules[activity.id] = next;
    return toRulesDto(next);
  }),

  // ── 时长 / 贡献政策选择 ──
  route('GET', `${BASE}/time-policy-readiness`, getTimePolicyReadiness),
  route('GET', `${BASE}/time-policy-selection`, (ctx) => getSelection(ctx, 'time')),
  route('PATCH', `${BASE}/time-policy-selection`, (ctx) => patchSelection(ctx, 'time')),
  route('GET', `${BASE}/contribution-policy-selection`, (ctx) => getSelection(ctx, 'contribution')),
  route('PATCH', `${BASE}/contribution-policy-selection`, (ctx) => patchSelection(ctx, 'contribution')),

  // ── 模板解析 ──
  route('GET', `${BASE}/template-resolution`, (ctx) => templateResolution(ctx.db, loadManaged(ctx))),
];
