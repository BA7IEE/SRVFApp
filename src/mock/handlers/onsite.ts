import { attendanceFrozen, checkoutDeadline, paperCheckInDeadline, sessionPeriod } from '../domain/attendance-preparation';
import QRCode from 'qrcode';
import type {
  AppManagedSessionRosterItemDto,
  AppManagedPunchEventDto,
  PostEndCheckoutsReceiptDto,
  AppActivityPunchReceiptDto,
  AppManagedActivityCheckInDto,
  AppManagedAttendanceQrCredentialDto,
  AppManagedImportPreviewDto,
  AppManagedOfflinePackageDto,
  AppManagedOfflinePackageIssueReceiptDto,
  AppManagedOfflineReviewItemDto,
  AppManagedOnsiteBatchJobReceiptDto,
} from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import {
  MockError,
  canManageAttendance,
  decodeTokenPayload,
  fail,
  findActivity,
  hash,
  memberLabel,
  mockToken,
  pageOf,
  rawRoute,
  requireMember,
  route,
  type RawRouteDef,
  type RouteContext,
  type RouteDef,
} from '../kit';
import {
  CHECK_OUT_MIN_MS,
  assertCheckOutDelay,
  assertPunchWindow,
  effectiveRadius,
  evaluateGeo,
  isSamePunchRequest,
  nextActionOf,
  receiptOf,
  recordPunch,
  type PunchAction,
} from '../domain/punch';
import { buildSegments, openSegmentOf, sessionWindows, type ServiceSegment } from '../domain/segments';
import type {
  MockActivity,
  MockBatchJob,
  MockDb,
  MockImportPreview,
  MockMember,
  MockOfflinePackage,
  MockOfflineReviewItem,
  MockOnsiteState,
  MockParticipation,
  MockPunchEvent,
  MockQrCredential,
  MockSession,
} from '../types';

/**
 * 管理端·现场作业：签到码、工作人员扫码、代签、批量打卡、离线包与复核、导入预览、事件作废/替换。
 * 路由模式写完整路径（/api/app/v1/my/managed-activities/...）。
 *
 * 语义对齐后端 modules/attendances：
 * - 判权一律 canManageAttendance（负责人或考勤协办），不满足 30100。
 * - 现场事件只经 domain/punch.recordPunch 落库，服务段由 domain/segments.buildSegments 推导。
 * - 错误码用后端 attendance 段（22076、22084–22100）；时间窗与定位复用 domain/punch 的共享校验。
 * - 批任务 / 导入预览的执行参数不进入共享的 MockBatchJob 形状，随创建它的操作键记录（db.opKeys）保存。
 */

const PREFIX = '/api/app/v1/my/managed-activities/:activityId';
const ONSITE = `${PREFIX}/onsite`;
const OPERATION_KEY = /^[A-Za-z0-9_-]{1,96}$/;
const IMPORT_PARSER_VERSION = 'attendance-import-csv/v1';
const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
const IMPORT_MAX_ROWS = 10_000;
const IMPORT_HEADER = [
  'participationIdentityId',
  'actionCode',
  'occurredAt',
  'longitude',
  'latitude',
  'accuracy',
];
const FUTURE_TOLERANCE_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** 批任务每 300 毫秒推进一项，页面轮询时能看到进度。 */
const JOB_STEP_MS = 300;

type AnomalyCode = MockOfflineReviewItem['anomalyCode'];
const REJECT_ONLY_ANOMALIES = new Set<AnomalyCode>([
  'device_mismatch',
  'sequence_gap',
  'sequence_duplicate',
  'hash_chain_invalid',
  'signature_invalid',
  'participant_snapshot_mismatch',
]);

const biz = {
  badRequest: (message = '请求参数错误') => fail.badRequest(message, 40000),
  forbidden: () => fail.forbidden('无权执行此操作', 30100),
  activityStatusInvalid: () => fail.conflict('活动当前状态不允许此操作', 20030),
  registrationInvalid: () => fail.badRequest('关联报名必须属于该活动与该队员且已审核通过', 22076),
  qrNotFound: () => fail.notFound('二维码凭证不存在或无效', 22084),
  qrRevoked: () => fail.conflict('二维码凭证已作废', 22085),
  qrVersionConflict: () => fail.conflict('二维码版本或操作键与当前请求冲突', 22087),
  idempotencyConflict: () => fail.conflict('打卡防重键已用于不同请求', 22088),
  outsideWindow: () => fail.conflict('当前不在可打卡时段或打卡凭证无效', 22089),
  openSegmentExists: () => fail.conflict('当前已有未闭合服务段，不能重复签到', 22092),
  checkOutRequiresOpen: () => fail.conflict('请先完成签到再签退或特殊闭合', 22093),
  earlyDepartureReason: () => fail.badRequest('提前离场清零已停用，请核对原打卡记录', 22095),
  eventAlreadyVoided: () => fail.conflict('该现场事件已被作废或替代', 22096),
  offlinePackageInvalid: () => fail.conflict('离线考勤包不存在或无效', 22097),
  offlinePackageExpired: () => fail.conflict('离线考勤包已过期', 22098),
  offlineReviewRequired: () => fail.conflict('该离线考勤记录需要人工复核', 22099),
  importPreviewMismatch: () => fail.conflict('导入文件与已冻结预览不一致', 22100),
  mimeNotAllowed: () => fail.badRequest('附件 MIME 类型不在白名单', 13012),
  sizeExceeded: () => fail.badRequest('附件大小超过上限', 13013),
} as const;

// ───────────────────────── 判权与入参 ─────────────────────────

/** 读接口：后端先判考勤责任，活动不存在与无责同码 30100。 */
function readable(ctx: RouteContext): { activity: MockActivity; member: MockMember } {
  const member = requireMember(ctx);
  const activity = ctx.db.activities.find((item) => item.id === ctx.params.activityId && !item.deletedAt);
  if (!activity || !canManageAttendance(ctx.db, activity, member.id)) throw biz.forbidden();
  return { activity, member };
}

/** 写接口：活动存在（20001）→ 状态（20030）→ 考勤责任（30100）。 */
function writable(
  ctx: RouteContext,
  allowed: readonly MockActivity['statusCode'][],
): { activity: MockActivity; member: MockMember } {
  const member = requireMember(ctx);
  const activity = findActivity(ctx.db, ctx.params.activityId);
  if (!allowed.includes(activity.statusCode)) throw biz.activityStatusInvalid();
  if (!canManageAttendance(ctx.db, activity, member.id)) throw biz.forbidden();
  return { activity, member };
}

/** 场次必须属于活动且未软删；后端对不可锁的场次一律 40000。 */
function sessionOf(ctx: RouteContext, activity: MockActivity): MockSession {
  const session = ctx.db.sessions.find(
    (item) =>
      item.id === ctx.params.sessionId &&
      item.activityId === activity.id &&
      !item.deletedAt &&
      item.statusCode === 'scheduled',
  );
  if (!session) throw biz.badRequest();
  return session;
}

function reasonOf(body: Record<string, unknown>, blank: () => MockError = biz.badRequest): string {
  const value = body.reason;
  if (typeof value !== 'string') throw blank();
  const normalized = value.trim().replace(/\s+/gu, ' ');
  if (normalized.length === 0 || normalized.length > 500) throw blank();
  return normalized;
}

function optionalReason(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw biz.badRequest();
  const normalized = value.trim().replace(/\s+/gu, ' ');
  return normalized.length === 0 ? null : normalized;
}

function punchActionOf(value: unknown): PunchAction {
  if (value === 'check_in' || value === 'check_out') return value;
  throw biz.badRequest();
}

function eventKeyOf(body: Record<string, unknown>): string {
  const value = body.eventKey;
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 128) throw biz.badRequest();
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** location 缺省或字段为 null 视为未提供；显式给了非数字才拒绝。 */
function locationOf(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw biz.badRequest();
  const location: Record<string, unknown> = {};
  for (const key of ['longitude', 'latitude', 'accuracy'] as const) {
    const item = value[key];
    if (item === undefined || item === null) continue;
    if (typeof item !== 'number' || !Number.isFinite(item)) throw biz.badRequest();
    location[key] = item;
  }
  return location;
}

function participationOf(
  db: MockDb,
  activityId: string,
  sessionId: string,
  identityId: string,
): MockParticipation {
  const participation = db.participations.find(
    (item) =>
      item.id === identityId &&
      item.activityId === activityId &&
      item.sessionId === sessionId &&
      item.statusCode === 'active',
  );
  if (!participation) throw biz.badRequest();
  return participation;
}

function registrationPassed(db: MockDb, participation: MockParticipation): boolean {
  const registration = db.registrations.find(
    (item) => item.id === participation.registrationId && !item.deletedAt,
  );
  return registration?.statusCode === 'pass';
}

/** 成员凭证（队员端 SVG 二维码里的令牌）→ 队员。无效或过期按调用方给的错误抛。 */
function memberFromCredential(db: MockDb, token: string, at: Date, invalid: () => MockError): string {
  const payload = decodeTokenPayload(token);
  if (!payload || payload.purpose !== 'attendance-member-credential' || typeof payload.memberId !== 'string')
    throw invalid();
  if (typeof payload.expiresAt === 'string' && Date.parse(payload.expiresAt) < at.getTime()) throw invalid();
  const member = db.members.find((item) => item.id === payload.memberId && item.status === 'ACTIVE');
  if (!member) throw invalid();
  return member.id;
}

// ───────────────────────── 操作键 ─────────────────────────

interface KeyedCommand<T> {
  scope: string;
  key: unknown;
  /** 操作键格式；缺省用批任务 / 导入 / 离线命令的 1–96 位字母数字下划线。 */
  pattern?: RegExp;
  intent: unknown;
  conflict: () => MockError;
  run: () => T;
  /** 落库的结果标识（必须可 JSON 序列化）。 */
  store: (value: T) => string;
  load: (stored: string) => T;
}

/** 同一操作键 + 同一意图重放首次结果；换了意图按命令各自的冲突码拒绝。 */
function withKey<T>(ctx: RouteContext, command: KeyedCommand<T>): T {
  const { scope, key, intent, conflict, run, store, load } = command;
  if (typeof key !== 'string' || !(command.pattern ?? OPERATION_KEY).test(key)) throw biz.badRequest();
  const id = `${scope}:${ctx.params.activityId}:${key}`;
  const fingerprint = JSON.stringify(intent ?? null);
  const existing = ctx.db.opKeys[id];
  if (existing) {
    if (existing.fingerprint !== fingerprint) throw conflict();
    return load(String(existing.result));
  }
  const value = run();
  ctx.db.opKeys[id] = { fingerprint, result: store(value) };
  return value;
}

/** 取回创建某个批任务 / 预览时冻结的参数。 */
function intentOfJob(db: MockDb, scope: string, jobId: string): unknown {
  for (const [key, record] of Object.entries(db.opKeys)) {
    if (key.startsWith(`${scope}:`) && record.result === jobId)
      return JSON.parse(record.fingerprint) as unknown;
  }
  return null;
}

// ───────────────────────── 现场事件写入 ─────────────────────────

interface ManagedPunchInput {
  activity: MockActivity;
  session: MockSession;
  participation: MockParticipation;
  action: PunchAction;
  eventKey: string;
  sourceCode: 'staff' | 'proxy' | 'bulk' | 'offline';
  reason: string | null;
  now: Date;
  /** 仅导入：事件时间取 CSV 里的时间。 */
  occurredAt?: Date;
  location: Record<string, unknown>;
  id: string;
}

/**
 * 工作人员扫码 / 代签 / 批量 / 导入 / 离线上传共用的写核：
 * 防重键重放 → 活动状态 → 场次时间窗 → 服务段状态 → 定位 → recordPunch。
 * 时间窗、签退间隔与定位都直接用 domain/punch 的共享校验，错误码与本人打卡一致。
 */
function writeManagedPunch(db: MockDb, input: ManagedPunchInput): AppActivityPunchReceiptDto {
  const { activity, session, participation, action, eventKey, now } = input;
  const at = input.occurredAt ?? now;

  const replay = db.punchEvents.find((event) => event.eventKey === eventKey);
  if (replay) {
    if (!isSamePunchRequest(replay, participation.memberId, action, input.location))
      throw biz.idempotencyConflict();
    return receiptOf(replay, nextActionOf(db, participation.id, activity.id, session.id), now);
  }

  if (activity.statusCode === 'terminated' && action !== 'check_out') throw biz.activityStatusInvalid();

  assertPunchWindow(activity, action, at, session);

  const open = openSegmentOf(db, activity.id, session.id, participation.id);
  if (action === 'check_in') {
    if (open) throw biz.openSegmentExists();
    if (!registrationPassed(db, participation)) throw biz.registrationInvalid();
  } else {
    if (!open) throw biz.checkOutRequiresOpen();
    assertCheckOutDelay(open.checkInAt, at);
  }

  if (eventKey.startsWith('attendance-import:')) {
    if (attendanceFrozen(db, activity.id)) throw biz.activityStatusInvalid();
    ensureNoOverlap(db, activity.id)(
      participation,
      open ? Date.parse(open.checkInAt) : at.getTime(),
      open ? at.getTime() : at.getTime() + 1,
    );
  }
  const geo = input.sourceCode === 'proxy' && Object.keys(input.location).length === 0
    ? { distanceMeters: null, geoVerified: false, lowAccuracy: false }
    : evaluateGeo(activity, session, input.location);
  const event = recordPunch(db, {
    activity,
    session,
    participation,
    action,
    eventKey,
    sourceCode: input.sourceCode,
    now: at,
    id: input.id,
    geo,
    longitude: numberOrNull(input.location.longitude),
    latitude: numberOrNull(input.location.latitude),
    accuracy: numberOrNull(input.location.accuracy),
    reason: input.reason,
  });
  return receiptOf(event, action === 'check_in' ? 'check_out' : 'check_in', now);
}

// ───────────────────────── 打卡记录 ─────────────────────────

function checkInDto(
  db: MockDb,
  activity: MockActivity,
  segment: ServiceSegment,
): AppManagedActivityCheckInDto {
  const participation = db.participations.find((item) => item.id === segment.participationIdentityId);
  const member = db.members.find((item) => item.id === segment.memberId);
  const session = db.sessions.find((item) => item.id === segment.sessionId);
  const checkIn = db.punchEvents.find((item) => item.id === segment.checkInEventId);
  const replacement = segment.checkOutEventId
    ? db.punchEvents.find(
        (item) => item.eventTypeCode === 'replace' && item.targetEventId === segment.checkOutEventId,
      )
    : undefined;
  const close =
    replacement ??
    (segment.checkOutEventId
      ? db.punchEvents.find((item) => item.id === segment.checkOutEventId)
      : undefined);
  const distance = (event: MockPunchEvent | undefined) =>
    event?.distanceMeters == null ? null : String(event.distanceMeters);
  const radius = session ? effectiveRadius(activity, session) : (activity.defaultCheckInRadiusMeters ?? 500);
  const outOfRange =
    !!checkIn && checkIn.distanceMeters !== null && !checkIn.geoVerified && checkIn.distanceMeters > radius;
  return {
    id: segment.id,
    activityId: activity.id,
    registrationId: participation?.registrationId ?? '',
    member: member
      ? {
          id: member.id,
          memberNo: member.memberNo,
          realName: member.realName,
          nickname: member.nickname,
          label: memberLabel(db, member),
        }
      : { id: segment.memberId, memberNo: '—', realName: '未知成员', nickname: null, label: '未知成员' },
    checkInAt: segment.checkInAt,
    checkOutAt: segment.checkOutAt,
    checkInDistance: distance(checkIn),
    checkOutDistance: distance(close),
    geoVerified: checkIn?.geoVerified ?? false,
    outOfRange,
    createdAt: segment.checkInAt,
    updatedAt: segment.checkOutAt ?? segment.checkInAt,
  };
}

// ───────────────────────── 签到码 ─────────────────────────

function credentialOf(db: MockDb, activityId: string, credentialId: string): MockQrCredential {
  const credential = db.qrCredentials.find(
    (item) => item.credentialId === credentialId && item.activityId === activityId,
  );
  if (!credential) throw biz.qrNotFound();
  return credential;
}

/** 存储状态只有 active / revoked；过了有效期对外显示为 expired。 */
function qrDto(credential: MockQrCredential, now: Date): AppManagedAttendanceQrCredentialDto {
  const expired = credential.statusCode === 'active' && now.getTime() > Date.parse(credential.validUntil);
  return {
    credentialId: credential.credentialId,
    activityId: credential.activityId,
    sessionId: credential.sessionId,
    actionCode: credential.actionCode,
    credentialVersion: credential.credentialVersion,
    statusCode: expired ? 'expired' : credential.statusCode,
    validFrom: credential.validFrom,
    validUntil: credential.validUntil,
    issuedAt: credential.issuedAt,
    revokedAt: credential.revokedAt,
  };
}

// ───────────────────────── 批任务 ─────────────────────────

function jobReceipt(job: MockBatchJob, replayed: boolean): AppManagedOnsiteBatchJobReceiptDto {
  const statusCode = job.statusCode === 'cancelled' || job.statusCode === 'dead' ? 'failed' : job.statusCode;
  return {
    jobId: job.jobId,
    statusCode,
    total: job.total,
    succeeded: job.succeeded,
    failed: job.failed,
    skipped: job.skipped,
    replayed,
  };
}

function jobOf(
  db: MockDb,
  activityId: string,
  jobId: string,
  jobTypeCode: MockBatchJob['jobTypeCode'],
): MockBatchJob {
  const job = db.batchJobs.find(
    (item) => item.jobId === jobId && item.activityId === activityId && item.jobTypeCode === jobTypeCode,
  );
  if (!job) throw biz.badRequest();
  return job;
}

function runItem(job: MockBatchJob, item: MockBatchJob['items'][number], run: () => void): void {
  item.attempts += 1;
  try {
    run();
    item.statusCode = 'succeeded';
    job.succeeded += 1;
  } catch (error) {
    if (!(error instanceof MockError)) throw error;
    item.statusCode = 'failed';
    item.lastErrorCode = String(error.code);
    item.safeMessage = error.message;
    job.failed += 1;
  }
}

/** 按经过的时间推进批任务：每 JOB_STEP_MS 处理一项，全部处理完即收束状态。 */
function advanceJob(
  ctx: RouteContext,
  job: MockBatchJob,
  process: (item: MockBatchJob['items'][number]) => void,
  immediate = false,
): void {
  if (job.statusCode !== 'pending' && job.statusCode !== 'processing') return;
  const startedAt = Date.parse(job.startedAt ?? job.createdAt);
  const due = immediate
    ? job.total
    : Math.min(job.total, 1 + Math.max(0, Math.floor((ctx.now.getTime() - startedAt) / JOB_STEP_MS)));
  let done = job.items.filter((item) => item.statusCode !== 'pending').length;
  for (const item of job.items) {
    if (done >= due) break;
    if (item.statusCode !== 'pending') continue;
    runItem(job, item, () => process(item));
    done += 1;
  }
  if (job.items.some((item) => item.statusCode === 'pending')) return;
  job.statusCode =
    job.succeeded === job.total ? 'succeeded' : job.succeeded === 0 ? 'failed' : 'partial_failed';
  job.completedAt = ctx.now.toISOString();
  job.leaseStateText = '当前没有执行中的占用';
  job.retryStateText = job.failed > 0 ? `有 ${job.failed} 项失败，可重新发起` : '已全部成功，无需重试';
}

function createJob(
  ctx: RouteContext,
  input: {
    activityId: string;
    memberId: string;
    jobTypeCode: MockBatchJob['jobTypeCode'];
    itemKeys: string[];
  },
): MockBatchJob {
  const now = ctx.now.toISOString();
  const job: MockBatchJob = {
    jobId: ctx.id('job'),
    jobTypeCode: input.jobTypeCode,
    activityId: input.activityId,
    createdByMemberId: input.memberId,
    statusCode: 'processing',
    total: input.itemKeys.length,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    leaseStateText: '正在执行中',
    retryStateText: '尚未发生重试',
    createdAt: now,
    startedAt: now,
    completedAt: null,
    items: input.itemKeys.map((itemKey) => ({
      itemId: ctx.id('ji'),
      itemKey,
      statusCode: 'pending',
      attempts: 0,
      lastErrorCode: null,
      safeMessage: null,
    })),
  };
  ctx.db.batchJobs.push(job);
  return job;
}

interface BulkParams {
  sessionId: string;
  actionCode: PunchAction;
  reason: string;
  identityIds: string[];
  location: Record<string, unknown>;
}

function bulkParamsOf(value: unknown): BulkParams | null {
  if (!isRecord(value)) return null;
  const { sessionId, actionCode, reason, identityIds, location } = value;
  if (typeof sessionId !== 'string' || (actionCode !== 'check_in' && actionCode !== 'check_out')) return null;
  if (typeof reason !== 'string' || !Array.isArray(identityIds) || !isRecord(location)) return null;
  if (identityIds.some((item) => typeof item !== 'string')) return null;
  return { sessionId, actionCode, reason, identityIds: identityIds as string[], location };
}

function processBulkItem(
  ctx: RouteContext,
  job: MockBatchJob,
  params: BulkParams,
  item: MockBatchJob['items'][number],
): void {
  const activity = findActivity(ctx.db, job.activityId);
  const session = ctx.db.sessions.find(
    (candidate) => candidate.id === params.sessionId && !candidate.deletedAt,
  );
  const participation = ctx.db.participations.find(
    (candidate) => candidate.id === item.itemKey.slice('identity:'.length),
  );
  if (!session || !participation) throw biz.badRequest();
  if (activity.statusCode !== 'published') throw biz.activityStatusInvalid();
  writeManagedPunch(ctx.db, {
    activity,
    session,
    participation,
    action: params.actionCode,
    eventKey: `attendance-bulk:${job.jobId}:${item.itemKey}`,
    sourceCode: 'bulk',
    reason: params.reason,
    now: ctx.now,
    location: params.location,
    id: ctx.id('pe'),
  });
}

// ───────────────────────── 导入 ─────────────────────────

interface ImportRow {
  line: number;
  participationIdentityId: string | null;
  actionCode: PunchAction | null;
  occurredAt: string | null;
  longitude: number | null;
  latitude: number | null;
  accuracy: number | null;
  rowHash: string;
  valid: boolean;
}

function invalidRow(line: number): ImportRow {
  return {
    line,
    participationIdentityId: null,
    actionCode: null,
    occurredAt: null,
    longitude: null,
    latitude: null,
    accuracy: null,
    rowHash: hash('import-row', line),
    valid: false,
  };
}

type ParsedLocation =
  { present: false } | { present: true; longitude: number; latitude: number; accuracy: number | null };

function parseLocation(
  longitude: string | undefined,
  latitude: string | undefined,
  accuracy: string | undefined,
): ParsedLocation | null {
  const values = [longitude, latitude, accuracy].map((value) => value?.trim() ?? '');
  if (values.every((value) => value === '')) return { present: false };
  const [rawLongitude, rawLatitude, rawAccuracy] = values;
  if (rawLongitude === '' || rawLatitude === '') return null;
  const parsedLongitude = Number(rawLongitude);
  const parsedLatitude = Number(rawLatitude);
  const parsedAccuracy = rawAccuracy === '' ? null : Number(rawAccuracy);
  if (
    !Number.isFinite(parsedLongitude) ||
    !Number.isFinite(parsedLatitude) ||
    (parsedAccuracy !== null && !Number.isFinite(parsedAccuracy)) ||
    parsedLongitude < -180 ||
    parsedLongitude > 180 ||
    parsedLatitude < -90 ||
    parsedLatitude > 90 ||
    (parsedAccuracy !== null && (parsedAccuracy < 0 || parsedAccuracy > 99_999_999.99))
  ) {
    return null;
  }
  return { present: true, longitude: parsedLongitude, latitude: parsedLatitude, accuracy: parsedAccuracy };
}

function parseImportRow(line: number, cells: string[]): ImportRow {
  const identity = cells[0]?.trim() ?? '';
  const action = cells[1]?.trim();
  const rawTime = cells[2]?.trim() ?? '';
  const time = new Date(rawTime);
  const location = parseLocation(cells[3], cells[4], cells[5]);
  const valid =
    cells.length === IMPORT_HEADER.length &&
    /^[A-Za-z0-9_-]{8,64}$/u.test(identity) &&
    (action === 'check_in' || action === 'check_out') &&
    rawTime !== '' &&
    Number.isFinite(time.getTime()) &&
    location !== null;
  const longitude = location?.present ? location.longitude : null;
  const latitude = location?.present ? location.latitude : null;
  const accuracy = location?.present ? location.accuracy : null;
  return {
    line,
    participationIdentityId: valid ? identity : null,
    actionCode: valid ? (action as PunchAction) : null,
    occurredAt: valid ? time.toISOString() : null,
    longitude,
    latitude,
    accuracy,
    rowHash: hash(
      'import-row',
      line,
      valid ? identity : '',
      valid ? action : '',
      valid ? time.toISOString() : '',
      longitude,
      latitude,
      accuracy,
    ),
    valid,
  };
}

function parseImportCsv(text: string): ImportRow[] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const lines = source.split(/\r\n|\n|\r/u);
  if (lines.at(-1) === '') lines.pop();
  const header = lines[0]?.split(',') ?? [];
  if (
    lines.length === 0 ||
    header.length !== IMPORT_HEADER.length ||
    header.some((cell, index) => cell !== IMPORT_HEADER[index])
  ) {
    return [invalidRow(1)];
  }
  const data = lines.slice(1);
  if (data.length > IMPORT_MAX_ROWS) return [invalidRow(1)];
  return data.map((line, index) => parseImportRow(index + 2, line.split(',')));
}

interface ImportParams {
  sessionId: string;
  reason: string;
  rows: ImportRow[];
}

function importParamsOf(value: unknown): ImportParams | null {
  if (!isRecord(value)) return null;
  const { sessionId, reason, rows } = value;
  if (typeof sessionId !== 'string' || typeof reason !== 'string' || !Array.isArray(rows)) return null;
  return { sessionId, reason, rows: rows as ImportRow[] };
}

function processImportItem(
  ctx: RouteContext,
  job: MockBatchJob,
  params: ImportParams,
  item: MockBatchJob['items'][number],
): void {
  const line = Number(item.itemKey.slice('line:'.length));
  const row = params.rows.find((candidate) => candidate.line === line && candidate.valid);
  const activity = findActivity(ctx.db, job.activityId);
  const session = ctx.db.sessions.find(
    (candidate) => candidate.id === params.sessionId && !candidate.deletedAt,
  );
  const participation = ctx.db.participations.find(
    (candidate) => candidate.id === row?.participationIdentityId,
  );
  if (!row || !row.actionCode || !row.occurredAt || !session || !participation) throw biz.badRequest();
  if (activity.statusCode !== 'published') throw biz.activityStatusInvalid();
  const location: Record<string, unknown> = {};
  if (row.longitude !== null && row.latitude !== null) {
    location.longitude = row.longitude;
    location.latitude = row.latitude;
    if (row.accuracy !== null) location.accuracy = row.accuracy;
  }
  // MockPunchEvent.sourceCode 没有 import 取值，导入事件按批量来源落库，事件键带 attendance-import 前缀。
  writeManagedPunch(ctx.db, {
    activity,
    session,
    participation,
    action: row.actionCode,
    eventKey: `attendance-import:${job.jobId}:${item.itemKey}`,
    sourceCode: 'bulk',
    reason: params.reason,
    now: ctx.now,
    occurredAt: new Date(row.occurredAt),
    location,
    id: ctx.id('pe'),
  });
}

function onsiteState(db: MockDb, activityId: string): MockOnsiteState {
  const existing = db.onsite[activityId];
  if (existing) return existing;
  const created: MockOnsiteState = { offlinePackages: [], reviewItems: [], importPreviews: [] };
  db.onsite[activityId] = created;
  return created;
}

// ───────────────────────── 离线包与复核 ─────────────────────────

function packageDto(pkg: MockOfflinePackage): AppManagedOfflinePackageDto {
  return {
    id: pkg.id,
    activityId: pkg.activityId,
    sessionId: pkg.sessionId,
    deviceId: pkg.deviceId,
    packageVersion: pkg.packageVersion,
    packageKeyVersion: 0,
    statusCode: pkg.statusCode,
    validFrom: pkg.validFrom,
    validUntil: pkg.validUntil,
    uploadUntil: pkg.uploadUntil,
    sequenceStart: pkg.sequenceStart,
    nextExpectedSequence: pkg.nextExpectedSequence,
    ruleSnapshotHash: pkg.ruleSnapshotHash,
    workflowRevision: pkg.workflowRevision,
    participantSnapshotHash: pkg.participantSnapshotHash,
  };
}

function packageOf(state: MockOnsiteState, activityId: string, packageId: string): MockOfflinePackage {
  const pkg = state.offlinePackages.find((item) => item.id === packageId && item.activityId === activityId);
  if (!pkg) throw biz.offlinePackageInvalid();
  return pkg;
}

function reviewDto(item: MockOfflineReviewItem): AppManagedOfflineReviewItemDto {
  return {
    id: item.id,
    packageId: item.packageId,
    sessionId: item.sessionId,
    sequence: item.sequence,
    eventKey: item.eventKey,
    statusCode: item.statusCode,
    anomalyCode: item.anomalyCode,
    approvalPolicyCode: item.approvalPolicyCode,
    participationIdentityId: item.participationIdentityId,
    actionCode: item.actionCode,
    deviceTime: item.deviceTime,
    stagedAt: item.stagedAt,
    reviewedAt: item.reviewedAt,
    reviewReason: item.reviewReason,
    formalPunchEventId: item.formalPunchEventId,
  };
}

interface OfflineUploadInput {
  sequence: number;
  priorHash: string;
  eventKey: string;
  actionCode: PunchAction;
  deviceTime: Date;
  memberCredential: string;
  location: Record<string, unknown>;
}

function stageReview(
  ctx: RouteContext,
  state: MockOnsiteState,
  pkg: MockOfflinePackage,
  anomaly: AnomalyCode,
  input: OfflineUploadInput,
  participation: MockParticipation | null,
): void {
  const existing = state.reviewItems.find(
    (item) => item.packageId === pkg.id && item.sequence === input.sequence,
  );
  if (existing) {
    if (existing.eventKey !== input.eventKey) throw biz.idempotencyConflict();
    return;
  }
  const itemId = ctx.id('rv');
  // 复核项形状里没有坐标；批准时要按当时上传的定位重放，坐标随操作键记录保存。
  ctx.db.opKeys[`onsite.offline.review:${itemId}`] = {
    fingerprint: JSON.stringify(input.location),
    result: itemId,
  };
  state.reviewItems.push({
    id: itemId,
    packageId: pkg.id,
    activityId: pkg.activityId,
    sessionId: pkg.sessionId,
    sequence: input.sequence,
    eventKey: input.eventKey,
    statusCode: 'pending',
    anomalyCode: anomaly,
    approvalPolicyCode: REJECT_ONLY_ANOMALIES.has(anomaly) ? 'reject_only' : 'approvable',
    participationIdentityId: participation?.id ?? null,
    actionCode: input.actionCode,
    deviceTime: input.deviceTime.toISOString(),
    stagedAt: ctx.now.toISOString(),
    reviewedAt: null,
    reviewReason: null,
    formalPunchEventId: null,
  });
  if (anomaly === 'package_expired') {
    if (pkg.statusCode === 'active' || pkg.statusCode === 'review_required') pkg.statusCode = 'expired';
  } else if (pkg.statusCode === 'active') {
    pkg.statusCode = 'review_required';
  }
}

function resolveReview(ctx: RouteContext, action: 'approve' | 'reject'): AppManagedOfflineReviewItemDto {
  const reason = reasonOf(ctx.body);
  const { activity } = writable(ctx, ['published', 'terminated']);
  const state = onsiteState(ctx.db, activity.id);
  const item = state.reviewItems.find(
    (candidate) => candidate.id === ctx.params.reviewItemId && candidate.activityId === activity.id,
  );
  if (!item) throw biz.badRequest();
  const pkg = packageOf(state, activity.id, item.packageId);
  return withKey(ctx, {
    scope: `onsite.offline.${action}`,
    key: ctx.body.operationKey,
    intent: { reviewItemId: item.id, reason },
    conflict: biz.idempotencyConflict,
    store: (value) => value.id,
    load: (stored) => {
      const replayed = state.reviewItems.find((candidate) => candidate.id === stored);
      if (!replayed) throw biz.badRequest();
      return reviewDto(replayed);
    },
    run: () => {
      if (item.statusCode !== 'pending') throw biz.badRequest();
      if (action === 'approve') {
        if (activity.statusCode === 'terminated' && item.actionCode !== 'check_out')
          throw biz.activityStatusInvalid();
        if (item.approvalPolicyCode !== 'approvable') throw biz.badRequest();
        const deviceTime = item.deviceTime ? new Date(item.deviceTime) : null;
        if (
          !item.participationIdentityId ||
          !item.actionCode ||
          !deviceTime ||
          item.sequence !== pkg.nextExpectedSequence ||
          deviceTime.getTime() < Date.parse(pkg.validFrom) ||
          deviceTime.getTime() > Date.parse(pkg.validUntil) ||
          deviceTime.getTime() > ctx.now.getTime() + FUTURE_TOLERANCE_MS
        ) {
          throw biz.outsideWindow();
        }
        const participation = ctx.db.participations.find(
          (candidate) =>
            candidate.id === item.participationIdentityId &&
            candidate.activityId === activity.id &&
            candidate.sessionId === pkg.sessionId &&
            candidate.statusCode === 'active',
        );
        if (!participation || !registrationPassed(ctx.db, participation)) throw biz.registrationInvalid();
        const session = ctx.db.sessions.find(
          (candidate) => candidate.id === pkg.sessionId && !candidate.deletedAt,
        );
        if (!session) throw biz.badRequest();
        const remembered = ctx.db.opKeys[`onsite.offline.review:${item.id}`];
        let location: Record<string, unknown> = {};
        if (remembered) {
          const parsed: unknown = JSON.parse(remembered.fingerprint);
          if (isRecord(parsed)) location = parsed;
        }
        const receipt = writeManagedPunch(ctx.db, {
          activity,
          session,
          participation,
          action: item.actionCode,
          eventKey: item.eventKey,
          sourceCode: 'offline',
          reason: null,
          now: ctx.now,
          occurredAt: deviceTime,
          location,
          id: ctx.id('pe'),
        });
        item.formalPunchEventId = receipt.eventId;
        pkg.nextExpectedSequence = Math.max(pkg.nextExpectedSequence, item.sequence + 1);
        if (pkg.statusCode === 'review_required' && ctx.now.getTime() <= Date.parse(pkg.uploadUntil)) {
          pkg.statusCode = 'active';
        }
      } else if (pkg.statusCode === 'review_required') {
        pkg.statusCode = 'revoked';
      }
      item.statusCode = action === 'approve' ? 'approved' : 'rejected';
      item.reviewedAt = ctx.now.toISOString();
      item.reviewReason = reason;
      return reviewDto(item);
    },
  });
}

// ───────────────────────── 路由 ─────────────────────────

function ensureNoOverlap(db: MockDb, activityId: string) {
  const participants = new Set(
    db.participations
      .filter((p) => p.activityId === activityId && p.statusCode === 'active')
      .map((p) => p.id),
  );
  const spans = buildSegments(db, activityId).filter(
    (s) => (s.status === 'closed_valid' || s.status === 'open') && participants.has(s.participationIdentityId),
  );
  return (person: MockParticipation, from: number, to: number, onConflict?: () => void) => {
    if (
      spans.some(
        (s) =>
          s.memberId === person.memberId &&
          Date.parse(s.checkInAt) < to &&
          (s.checkOutAt
            ? from < Date.parse(s.checkOutAt)
            : s.participationIdentityId !== person.id && Date.parse(s.checkInAt) >= from),
      )
    ) {
      if (onConflict) return onConflict();
      throw biz.badRequest('这段时间和该队员的其他打卡时间重叠，请核对实际到离时间。');
    }
  };
}

// 补录接口在写入前核对整批。回执只携带提交顺序和固定原因。
function rejectOverlaps(positions: number[]) {
  if (!positions.length) return;
  const reason = '这段时间与该队员在本活动的其他到场记录重叠，请核对实际到离时间。';
  throw new MockError(409, 20224, '整批未保存。' + positions.map((n) => `第${n}项：${reason}`).join('；'));
}

function canComplete(ctx: RouteContext, activity: MockActivity, session: MockSession) {
  return (
    (activity.statusCode === 'published' || activity.statusCode === 'terminated') &&
    ctx.now.getTime() > Date.parse(checkoutDeadline(activity, session)) &&
    !attendanceFrozen(ctx.db, activity.id)
  );
}

function punchEvents(ctx: RouteContext) {
  const { activity } = readable(ctx);
  const session = sessionOf(ctx, activity);
  const { db } = ctx;
  const facts = db.punchEvents.filter(e => e.activityId === activity.id && e.sessionId === session.id);
  const corrections = new Map(facts.filter(e => e.targetEventId).map(e => [e.targetEventId, e.eventTypeCode]));
  const retrospective = new Set(facts.filter(e => e.sourceCode === 'proxy' && e.eventKey.startsWith('post-end:')).map(e => e.id));
  const linked = new Set(buildSegments(db, activity.id, session.id)
    .filter(s => s.status !== 'voided' && s.checkOutEventId &&
      (retrospective.has(s.checkOutEventId) || retrospective.has(s.checkInEventId)))
    .map(s => s.checkInEventId));
  const writableNow = ['published', 'terminated'].includes(activity.statusCode) && !attendanceFrozen(db, activity.id);
  const people = new Map(db.members.map(person => [person.id, person]));
  const rows = facts.flatMap((event): AppManagedPunchEventDto[] => {
    const eventType = event.eventTypeCode;
    if (eventType !== 'check_in' && eventType !== 'check_out' && eventType !== 'early_departure_close') return [];
    const person = people.get(event.memberId);
    const correction = corrections.get(event.id);
    return [{
      eventId: event.id,
      participationIdentityId: event.participationIdentityId,
      memberLabel: person ? memberLabel(db, person) : '',
      eventType,
      occurredAt: event.occurredAt,
      state: correction ? correction === 'void' ? 'voided' : 'replaced' : 'active',
      canCorrect: writableNow && !correction && !linked.has(event.id),
    }];
  });
  rows.sort((a,b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt) || b.eventId.localeCompare(a.eventId));
  return pageOf(rows, ctx.query);
}

function roster(ctx: RouteContext) {
  const { activity } = readable(ctx);
  const session = sessionOf(ctx, activity);
  const { db, now } = ctx;
  const people = db.participations.filter(
    (p) => p.sessionId === session.id && p.activityId === activity.id && p.statusCode === 'active',
  );
  const byId = new Map(db.punchEvents.map((event) => [event.id, event]));
  const currentByIdentity = new Map(
    buildSegments(db, activity.id, session.id)
      .filter((s) => s.status !== 'voided')
      .map((s) => [s.participationIdentityId, s]),
  );
  const period = sessionPeriod(activity, session);
  const windows = sessionWindows(period, now);
  const checkInOpen = windows.checkInOpen && activity.statusCode === 'published';
  const checkOutOpen =
    windows.checkOutOpen && now.getTime() <= Date.parse(checkoutDeadline(activity, session));
  const rows = people.map((p): AppManagedSessionRosterItemDto => {
    const current = currentByIdentity.get(p.id);
    const open = current?.checkOutAt === null;
    const canLeave =
      open && checkOutOpen && now.getTime() - Date.parse(current.checkInAt) >= CHECK_OUT_MIN_MS;
    const person = db.members.find((m) => m.id === p.memberId);
    const position = db.positions.find((item) => item.id === p.positionId);
    return {
      participationIdentityId: p.id,
      memberLabel: person ? memberLabel(db, person) : '',
      positionName: position?.name ?? null,
      locationRequired: position?.locationRequired ?? session.locationRequired,
      openCheckInAt: open ? current.checkInAt : null,
      openCheckInEventId: open ? current.checkInEventId : null,
      manualAttendance: current
        ? (byId.get(current.checkInEventId)?.manualAttendance ??
          (current.checkOutEventId ? byId.get(current.checkOutEventId)?.manualAttendance : null) ??
          null)
        : null,
      state: open ? 'present' : current ? 'checked_out' : 'not_checked_in',
      allowedAction: open ? (canLeave ? 'check_out' : null) : checkInOpen ? 'check_in' : null,
    };
  });
  return {
    ...pageOf(rows, ctx.query),
    attendanceStartAt: period.startAt,
    paperCheckInDeadline: paperCheckInDeadline(activity, session),
    checkOutDeadline: checkoutDeadline(activity, session),
    canPostEndCheckout: canComplete(ctx, activity, session),
  };
}

function recordManualAttendance(ctx: RouteContext) {
  const { activity, member } = readable(ctx);
  const session = sessionOf(ctx, activity);
  const reason = reasonOf(ctx.body);
  const { mode, operationKey, items, confirmed } = ctx.body;
  if (
    confirmed !== true ||
    !Array.isArray(items) ||
    !items.length ||
    items.length > 200 ||
    (mode !== 'paper' && mode !== 'short') ||
    (mode === 'short' && items.length !== 1)
  )
    throw biz.badRequest();
  return withKey<PostEndCheckoutsReceiptDto>(ctx, {
    scope: 'post-end',
    key: operationKey,
    pattern: /^(?=.*\S).{1,128}$/,
    intent: [member.id, session.id, items, reason, mode],
    conflict: biz.idempotencyConflict,
    run: () => {
      if (!canComplete(ctx, activity, session)) throw biz.activityStatusInvalid();
      // An orphaned checkout must never silently close a paper arrival.
      const facts = ctx.db.punchEvents.filter(
        (p) => p.activityId === activity.id && p.sessionId === session.id,
      );
      const retiredIds = new Set(facts.filter((p) => p.eventTypeCode === 'void').map((p) => p.targetEventId));
      const activeCloses = new Set(
        facts
          .filter(
            (p) =>
              (p.eventTypeCode === 'check_out' || p.eventTypeCode === 'early_departure_close') &&
              !retiredIds.has(p.id),
          )
          .map((p) => p.participationIdentityId),
      );
      const replacedArrivals = new Set(facts.filter((p) => p.eventTypeCode === 'replace').map((p) => p.id));
      const conflicts: number[] = [];
      const checkOverlap = ensureNoOverlap(ctx.db, activity.id);
      const deadline = Date.parse(checkoutDeadline(activity, session));
      const byIdentity = new Map(
        buildSegments(ctx.db, activity.id, session.id)
          .filter((s) => s.status !== 'voided')
          .map((s) => [s.participationIdentityId, s]),
      );
      const seen = new Set<string>();
      const prepared = items.map((item) => {
        if (
          !isRecord(item) ||
          typeof item.participationIdentityId !== 'string' ||
          seen.has(item.participationIdentityId) ||
          typeof item.checkInAt !== 'string' ||
          typeof item.checkOutAt !== 'string'
        )
          throw biz.badRequest();
        const id = item.participationIdentityId;
        seen.add(id);
        const participation = participationOf(ctx.db, activity.id, session.id, id);
        const current = byIdentity.get(id);
        const start = Date.parse(item.checkInAt),
          end = Date.parse(item.checkOutAt);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end || end > deadline)
          throw biz.badRequest();
        if (mode === 'paper') {
          if (
            current ||
            activeCloses.has(id) ||
            item.sourceCheckInEventId !== undefined ||
            start < Date.parse(sessionPeriod(activity, session).startAt) ||
            start > Date.parse(paperCheckInDeadline(activity, session))
          )
            throw biz.badRequest();
        } else if (
          current?.status !== 'open' ||
          current.checkInEventId !== item.sourceCheckInEventId ||
          start !== Date.parse(current.checkInAt) ||
          end - start >= CHECK_OUT_MIN_MS
        )
          throw biz.badRequest();
        if (items.length > 1 && end - start < CHECK_OUT_MIN_MS)
          throw biz.badRequest('不足 30 分钟的纸质表记录请单独确认');
        checkOverlap(participation, start, end, () => conflicts.push(seen.size));
        return { participation, current, start, end };
      });
      rejectOverlaps(conflicts);
      return {
        items: prepared.map(({ participation, current, start, end }, i) => {
          const eventKey = `post-end:${operationKey}:${i}`;
          const basis = (mode === 'short' ? '【短时转手工认定】' : '【纸质表录入】') + reason;
          const retainArrival = mode === 'short' && current && replacedArrivals.has(current.checkInEventId);
          if (mode === 'short' && current && !retainArrival) {
            const retired = recordPunch(ctx.db, {
              activity,
              session,
              participation,
              sourceCode: 'staff',
              action: 'check_in',
              eventKey: eventKey + ':void',
              now: ctx.now,
              reason: basis,
              id: ctx.id('pe'),
              targetEventId: current.checkInEventId,
            });
            retired.eventTypeCode = 'void';
            retired.manualAttendance = 'short';
          }
          if (!retainArrival) {
            const arrival = recordPunch(ctx.db, {
              activity,
              session,
              participation,
              sourceCode: 'proxy',
              action: 'check_in',
              eventKey: eventKey + ':in',
              now: new Date(start),
              reason: basis,
              id: ctx.id('pe'),
            });
            arrival.manualAttendance = mode;
          }
          const departure = recordPunch(ctx.db, {
            activity,
            session,
            participation,
            sourceCode: 'proxy',
            action: 'check_out',
            eventKey,
            now: new Date(end),
            reason: '【结束后补签退】' + basis,
            id: ctx.id('pe'),
          });
          if (retainArrival) departure.manualAttendance = 'short';
          return {
            participationIdentityId: participation.id,
            eventId: departure.id,
            occurredAt: departure.occurredAt,
            receivedAt: ctx.now.toISOString(),
          };
        }),
      };
    },
    store: (value) => JSON.stringify(value),
    load: (value) => JSON.parse(value) as PostEndCheckoutsReceiptDto,
  });
}

function postEndCheckouts(ctx: RouteContext) {
  const { activity, member } = readable(ctx);
  const session = sessionOf(ctx, activity);
  const reason = reasonOf(ctx.body);
  const { operationKey, items } = ctx.body;
  if (!Array.isArray(items) || !items.length || items.length > 200) throw biz.badRequest();
  return withKey<PostEndCheckoutsReceiptDto>(ctx, {
    scope: 'post-end',
    key: operationKey,
    pattern: /^(?=.*\S).{1,128}$/,
    intent: [member.id, session.id, items, reason],
    conflict: biz.idempotencyConflict,
    run: () => {
      if (!canComplete(ctx, activity, session)) throw biz.activityStatusInvalid();
      const conflicts: number[] = [];
      const checkOverlap = ensureNoOverlap(ctx.db, activity.id);
      const deadline = checkoutDeadline(activity, session);
      const openByIdentity = new Map(
        buildSegments(ctx.db, activity.id, session.id)
          .filter((segment) => segment.status === 'open')
          .map((segment) => [segment.participationIdentityId, segment]),
      );
      const seen = new Set<string>();
      const prepared = items.map((item) => {
        if (
          !isRecord(item) ||
          typeof item.participationIdentityId !== 'string' ||
          seen.has(item.participationIdentityId)
        )
          throw biz.badRequest();
        const id = item.participationIdentityId;
        seen.add(id);
        const participation = participationOf(ctx.db, activity.id, session.id, id);
        const open = openByIdentity.get(id);
        if (!open) throw biz.checkOutRequiresOpen();
        if (item.sourceCheckInEventId !== undefined && item.sourceCheckInEventId !== open.checkInEventId) {
          throw biz.badRequest();
        }
        const at = item.checkOutAt === undefined ? deadline : item.checkOutAt;
        if (
          typeof at !== 'string' ||
          !Number.isFinite(Date.parse(at)) ||
          Date.parse(at) <= Date.parse(open.checkInAt) ||
          Date.parse(at) > Date.parse(deadline)
        )
          throw biz.badRequest();
        const now = new Date(at);
        assertCheckOutDelay(open.checkInAt, now);
        checkOverlap(participation, Date.parse(open.checkInAt), now.getTime(), () => conflicts.push(seen.size));
        return { participation, now };
      });
      rejectOverlaps(conflicts);
      return {
        items: prepared.map(({ participation, now }, i) => {
          const event = recordPunch(ctx.db, {
            id: ctx.id('pe'),
            activity,
            session,
            participation,
            action: 'check_out',
            sourceCode: 'proxy',
            now,
            reason: '【结束后补签退】' + reason,
            eventKey: `post-end:${operationKey}:${i}`,
          });
          return {
            participationIdentityId: participation.id,
            eventId: event.id,
            occurredAt: event.occurredAt,
            receivedAt: ctx.now.toISOString(),
          };
        }),
      };
    },
    store: (value) => JSON.stringify(value),
    load: (value) => JSON.parse(value) as PostEndCheckoutsReceiptDto,
  });
}

export const onsiteRoutes: RouteDef[] = [
  route('GET', `${ONSITE}/sessions/:sessionId/punch-events`, punchEvents),
  route('GET', `${PREFIX}/sessions/:sessionId/attendance-roster`, roster),
  route('POST', `${PREFIX}/sessions/:sessionId/manual-attendance`, recordManualAttendance),
  route('POST', `${PREFIX}/sessions/:sessionId/post-end-checkouts`, postEndCheckouts),
  route('GET', `${ONSITE}/sessions`, (ctx) => {
    const { activity } = readable(ctx);
    const sessions = ctx.db.sessions
      .filter((s) => s.activityId === activity.id && !s.deletedAt)
      .sort(
        (a, b) =>
          a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
      )
      .map((s) => ({
        sessionId: s.id,
        code: s.code,
        name: s.name,
        startAt: s.startAt,
        endAt: s.endAt,
        checkInOpenAt: sessionPeriod(activity, s).startAt,
        checkInCloseAt: sessionPeriod(activity, s).endAt,
        checkOutOpenAt: sessionPeriod(activity, s).startAt,
        checkOutCloseAt: checkoutDeadline(activity, s),
        activityStatusCode: activity.statusCode,
        terminationCheckOutDeadline: s.terminationCheckOutDeadline ?? null,
        locationRequired: s.locationRequired,
        radiusMeters: s.radiusMeters,
        lateGraceMinutes: s.lateGraceMinutes,
        earlyLeaveThresholdMinutes: s.earlyLeaveThresholdMinutes,
      }));
    return pageOf(sessions, ctx.query);
  }),
  // 打卡证据：后端只列已闭合的正式服务段（valid / early_departure_zero），按创建时间倒序。
  route('GET', `${PREFIX}/check-ins`, (ctx) => {
    const { activity } = readable(ctx);
    const rows = buildSegments(ctx.db, activity.id)
      .filter((segment) => segment.status === 'open' || segment.status === 'closed_valid' || segment.status === 'closed_zero')
      .sort((a, b) => Date.parse(b.checkInAt) - Date.parse(a.checkInAt) || b.id.localeCompare(a.id))
      .map((segment) => checkInDto(ctx.db, activity, segment));
    return pageOf(rows, ctx.query);
  }),

  route('GET', `${PREFIX}/sessions/:sessionId/qr-credentials`, (ctx) => {
    const { activity } = readable(ctx);
    const session = sessionOf(ctx, activity);
    return ctx.db.qrCredentials
      .filter((item) => item.activityId === activity.id && item.sessionId === session.id)
      .sort(
        (a, b) =>
          a.actionCode.localeCompare(b.actionCode) ||
          a.credentialVersion - b.credentialVersion ||
          a.credentialId.localeCompare(b.credentialId),
      )
      .map((item) => qrDto(item, ctx.now));
  }),

  route('POST', `${PREFIX}/sessions/:sessionId/qr-credentials/:action/issue`, (ctx) => {
    const action: PunchAction | null =
      ctx.params.action === 'check-in' ? 'check_in' : ctx.params.action === 'check-out' ? 'check_out' : null;
    if (!action) throw biz.badRequest();
    const { activity } = writable(ctx, ['published']);
    const session = sessionOf(ctx, activity);
    return withKey(ctx, {
      scope: 'onsite.qr.issue',
      key: ctx.body.operationKey,
      intent: { sessionId: session.id, actionCode: action },
      conflict: biz.qrVersionConflict,
      store: (value) => value.credentialId,
      load: (stored) => qrDto(credentialOf(ctx.db, activity.id, stored), ctx.now),
      run: () => {
        const same = ctx.db.qrCredentials.filter(
          (item) =>
            item.activityId === activity.id && item.sessionId === session.id && item.actionCode === action,
        );
        const issuedAt = ctx.now.toISOString();
        for (const item of same) {
          if (item.statusCode !== 'active') continue;
          item.statusCode = 'revoked';
          item.revokedAt = issuedAt;
        }
        const credential: MockQrCredential = {
          credentialId: ctx.id('qr'),
          activityId: activity.id,
          sessionId: session.id,
          actionCode: action,
          credentialVersion: Math.max(0, ...same.map((item) => item.credentialVersion)) + 1,
          statusCode: 'active',
          validFrom: sessionPeriod(activity, session).startAt,
          validUntil: action === 'check_in' ? sessionPeriod(activity, session).endAt : checkoutDeadline(activity, session),
          issuedAt,
          revokedAt: null,
          token: '',
        };
        credential.token = mockToken({
          v: 1,
          credentialId: credential.credentialId,
          activityId: credential.activityId,
          sessionId: credential.sessionId,
          actionCode: credential.actionCode,
          credentialVersion: credential.credentialVersion,
          validFrom: credential.validFrom,
          validUntil: credential.validUntil,
        });
        ctx.db.qrCredentials.push(credential);
        return qrDto(credential, ctx.now);
      },
    });
  }),

  route('POST', `${PREFIX}/qr-credentials/:credentialId/revoke`, (ctx) => {
    const reason = reasonOf(ctx.body);
    const { activity } = writable(ctx, ['published']);
    const credential = credentialOf(ctx.db, activity.id, ctx.params.credentialId);
    return withKey(ctx, {
      scope: 'onsite.qr.revoke',
      key: ctx.body.operationKey,
      intent: { credentialId: credential.credentialId, reason },
      conflict: biz.qrVersionConflict,
      store: (value) => value.credentialId,
      load: (stored) => qrDto(credentialOf(ctx.db, activity.id, stored), ctx.now),
      run: () => {
        if (credential.statusCode !== 'active') throw biz.qrRevoked();
        credential.statusCode = 'revoked';
        credential.revokedAt = ctx.now.toISOString();
        return qrDto(credential, ctx.now);
      },
    });
  }),

  route('POST', `${ONSITE}/sessions/:sessionId/staff-scan`, (ctx) => {
    const action = punchActionOf(ctx.body.actionCode);
    const eventKey = eventKeyOf(ctx.body);
    const hasManual = ctx.body.manualConfirmation !== undefined;
    const hasCredential = ctx.body.memberCredential !== undefined;
    if (hasManual === hasCredential) throw biz.badRequest();
    const { activity } = writable(ctx, ['published', 'terminated']);
    const session = sessionOf(ctx, activity);
    let participation: MockParticipation;
    let reason: string | null = null;
    if (hasManual) {
      if (!isRecord(ctx.body.manualConfirmation)) throw biz.badRequest();
      reason = optionalReason(ctx.body.manualConfirmation.reason);
      const identityId = ctx.body.manualConfirmation.participationIdentityId;
      if (typeof identityId !== 'string' || identityId.length === 0) throw biz.badRequest();
      participation = participationOf(ctx.db, activity.id, session.id, identityId);
    } else {
      if (typeof ctx.body.memberCredential !== 'string' || ctx.body.memberCredential.length === 0)
        throw biz.badRequest();
      const memberId = memberFromCredential(ctx.db, ctx.body.memberCredential, ctx.now, biz.qrNotFound);
      const found = ctx.db.participations.find(
        (item) =>
          item.activityId === activity.id &&
          item.sessionId === session.id &&
          item.memberId === memberId &&
          item.statusCode === 'active',
      );
      if (!found) throw biz.badRequest();
      participation = found;
    }
    return writeManagedPunch(ctx.db, {
      activity,
      session,
      participation,
      action,
      eventKey,
      sourceCode: 'staff',
      reason,
      now: ctx.now,
      location: locationOf(ctx.body.location),
      id: ctx.id('pe'),
    });
  }),

  route('POST', `${ONSITE}/sessions/:sessionId/proxy-punch`, (ctx) => {
    const action = punchActionOf(ctx.body.actionCode);
    const eventKey = eventKeyOf(ctx.body);
    const reason = reasonOf(ctx.body);
    const identityId = ctx.body.participationIdentityId;
    if (typeof identityId !== 'string' || identityId.length === 0) throw biz.badRequest();
    const { activity } = writable(ctx, ['published', 'terminated']);
    const session = sessionOf(ctx, activity);
    const participation = participationOf(ctx.db, activity.id, session.id, identityId);
    // 可省略定位。显式 null 和不完整的坐标不能当作未定位放行。
    const location = ctx.body.location;
    if (location === null || (isRecord(location) &&
      ['longitude', 'latitude', 'accuracy'].some((key) => location[key] === null))) throw biz.badRequest();
    const position = ctx.db.positions.find((item) => item.id === participation.positionId);
    return writeManagedPunch(ctx.db, {
      activity,
      session: {
        ...session,
        locationRequired: position?.locationRequired ?? session.locationRequired,
        radiusMeters: position?.radiusMeters ?? session.radiusMeters,
      },
      participation,
      action,
      eventKey,
      sourceCode: 'proxy',
      reason,
      now: ctx.now,
      location: locationOf(location),
      id: ctx.id('pe'),
    });
  }),

  route('POST', `${ONSITE}/sessions/:sessionId/early-departure-close`, (ctx) => {
    reasonOf(ctx.body, biz.earlyDepartureReason);
    eventKeyOf(ctx.body);
    const identityId = ctx.body.participationIdentityId;
    if (typeof identityId !== 'string' || identityId.length === 0) throw biz.badRequest();
    const { activity } = writable(ctx, ['published', 'terminated']);
    const session = sessionOf(ctx, activity);
    participationOf(ctx.db, activity.id, session.id, identityId);
    // 演示事件没有原操作人的绑定证据，不能用事件键代替本人核验。
    throw biz.badRequest();
  }),

  route('POST', `${ONSITE}/punch-events/:eventId/void`, (ctx) => correctEvent(ctx, 'void')),
  route('POST', `${ONSITE}/punch-events/:eventId/replace`, (ctx) => correctEvent(ctx, 'replace')),

  route('POST', `${ONSITE}/sessions/:sessionId/bulk-punch-jobs`, (ctx) => {
    const action = punchActionOf(ctx.body.actionCode);
    const reason = reasonOf(ctx.body);
    const rawIds = ctx.body.participationIdentityIds;
    const rawSelection = ctx.body.selection;
    const hasIds = rawIds !== undefined;
    const hasSelection = rawSelection !== undefined;
    if (hasIds === hasSelection) throw biz.badRequest();
    let identityIds: string[] = [];
    let selection: { mode: 'session-all'; statusCodes: string[] | null; positionId: string | null } | null =
      null;
    if (hasIds) {
      if (
        !Array.isArray(rawIds) ||
        rawIds.length === 0 ||
        rawIds.length > 500 ||
        !rawIds.every((item): item is string => typeof item === 'string' && item.length > 0)
      ) {
        throw biz.badRequest();
      }
      identityIds = [...new Set(rawIds)].sort();
    } else {
      if (!isRecord(rawSelection) || rawSelection.mode !== 'session-all') throw biz.badRequest();
      const statusCodes = rawSelection.statusCodes;
      const positionId = rawSelection.positionId;
      if (
        statusCodes !== undefined &&
        (!Array.isArray(statusCodes) ||
          !statusCodes.every((item): item is string => typeof item === 'string'))
      ) {
        throw biz.badRequest();
      }
      if (positionId !== undefined && typeof positionId !== 'string') throw biz.badRequest();
      selection = {
        mode: 'session-all',
        statusCodes: statusCodes ? [...new Set(statusCodes)].sort() : null,
        positionId: positionId ?? null,
      };
    }
    const { activity, member } = writable(ctx, ['published']);
    const session = sessionOf(ctx, activity);
    const location = locationOf(ctx.body.location);
    return withKey(ctx, {
      scope: 'onsite.bulk',
      key: ctx.body.operationKey,
      intent: { sessionId: session.id, actionCode: action, reason, identityIds, selection, location },
      conflict: biz.idempotencyConflict,
      store: (value) => value.jobId,
      load: (stored) => jobReceipt(jobOf(ctx.db, activity.id, stored, 'bulk_proxy'), true),
      run: () => {
        let targets: MockParticipation[];
        if (selection === null) {
          targets = [];
          for (const id of identityIds) {
            const found = ctx.db.participations.find(
              (item) =>
                item.id === id &&
                item.activityId === activity.id &&
                item.sessionId === session.id &&
                item.statusCode === 'active',
            );
            if (!found) throw biz.registrationInvalid();
            targets.push(found);
          }
        } else {
          targets = ctx.db.participations.filter((item) => {
            if (
              item.activityId !== activity.id ||
              item.sessionId !== session.id ||
              item.statusCode !== 'active'
            )
              return false;
            if (selection.positionId !== null && item.positionId !== selection.positionId) return false;
            if (selection.statusCodes === null) return true;
            const registration = ctx.db.registrations.find(
              (candidate) => candidate.id === item.registrationId && !candidate.deletedAt,
            );
            return !!registration && selection.statusCodes.includes(registration.statusCode);
          });
          if (targets.length === 0) throw biz.badRequest();
        }
        const job = createJob(ctx, {
          activityId: activity.id,
          memberId: member.id,
          jobTypeCode: 'bulk_proxy',
          itemKeys: targets.map((item) => `identity:${item.id}`),
        });
        return jobReceipt(job, false);
      },
    });
  }),

  route('GET', `${ONSITE}/bulk-punch-jobs/:jobId`, (ctx) => {
    const { activity } = writable(ctx, ['published']);
    const job = jobOf(ctx.db, activity.id, ctx.params.jobId, 'bulk_proxy');
    const params = bulkParamsOf(intentOfJob(ctx.db, 'onsite.bulk', job.jobId));
    if (params) advanceJob(ctx, job, (item) => processBulkItem(ctx, job, params, item));
    return jobReceipt(job, false);
  }),

  route('POST', `${ONSITE}/sessions/:sessionId/offline-packages`, (ctx) => {
    const { activity, member } = writable(ctx, ['published']);
    const session = sessionOf(ctx, activity);
    const deviceId = ctx.body.deviceId;
    if (typeof deviceId !== 'string' || deviceId.trim().length === 0 || deviceId.length > 128)
      throw biz.badRequest();
    const state = onsiteState(ctx.db, activity.id);
    return withKey(ctx, {
      scope: 'onsite.offline.issue',
      key: ctx.body.operationKey,
      intent: { sessionId: session.id, deviceId },
      conflict: biz.idempotencyConflict,
      store: (value) => value.package.id,
      load: (stored) => {
        const replayed = packageOf(state, activity.id, stored);
        return { package: packageDto(replayed), packageToken: replayed.packageToken };
      },
      run: (): AppManagedOfflinePackageIssueReceiptDto => {
        const now = ctx.now;
        if (now.getTime() >= Date.parse(activity.endAt)) throw biz.badRequest();
        const sameDevice = state.offlinePackages.filter(
          (item) => item.sessionId === session.id && item.deviceId === deviceId,
        );
        if (
          sameDevice.some((item) => item.statusCode === 'active' || item.statusCode === 'review_required')
        ) {
          throw biz.badRequest();
        }
        const participants = ctx.db.participations
          .filter(
            (item) =>
              item.activityId === activity.id &&
              item.sessionId === session.id &&
              item.statusCode === 'active' &&
              registrationPassed(ctx.db, item),
          )
          .sort((a, b) => a.id.localeCompare(b.id));
        if (participants.length === 0) throw biz.badRequest();
        const validFrom = now.toISOString();
        const validUntil = activity.endAt;
        const uploadUntil = new Date(Date.parse(validUntil) + DAY_MS).toISOString();
        const pkg: MockOfflinePackage = {
          id: ctx.id('op'),
          activityId: activity.id,
          sessionId: session.id,
          deviceId,
          packageVersion: Math.max(0, ...sameDevice.map((item) => item.packageVersion)) + 1,
          statusCode: 'active',
          validFrom,
          validUntil,
          uploadUntil,
          sequenceStart: 1,
          nextExpectedSequence: 1,
          ruleSnapshotHash: hash('rule-snapshot', activity.id, session.workflowRevision),
          workflowRevision: session.workflowRevision,
          participantSnapshotHash: hash('participant-snapshot', ...participants.map((item) => item.id)),
          packageToken: '',
        };
        pkg.packageToken = mockToken({
          v: 1,
          purpose: 'attendance-offline-package',
          packageId: pkg.id,
          activityId: pkg.activityId,
          sessionId: pkg.sessionId,
          operatorMemberId: member.id,
          deviceId,
          packageVersion: pkg.packageVersion,
          packageKeyVersion: 0,
          validFrom,
          validUntil,
          uploadUntil,
          sequenceStart: 1,
          ruleSnapshotHash: pkg.ruleSnapshotHash,
          workflowRevision: pkg.workflowRevision,
          participantSnapshotHash: pkg.participantSnapshotHash,
        });
        state.offlinePackages.push(pkg);
        return { package: packageDto(pkg), packageToken: pkg.packageToken };
      },
    });
  }),

  route('POST', `${ONSITE}/offline-packages/:packageId/revoke`, (ctx) => {
    const reason = reasonOf(ctx.body);
    const { activity } = writable(ctx, ['published', 'terminated']);
    const state = onsiteState(ctx.db, activity.id);
    const pkg = packageOf(state, activity.id, ctx.params.packageId);
    return withKey(ctx, {
      scope: 'onsite.offline.revoke',
      key: ctx.body.operationKey,
      intent: { packageId: pkg.id, reason },
      conflict: biz.idempotencyConflict,
      store: (value) => value.id,
      load: (stored) => packageDto(packageOf(state, activity.id, stored)),
      run: () => {
        if (pkg.statusCode !== 'active' && pkg.statusCode !== 'review_required') throw biz.badRequest();
        pkg.statusCode = 'revoked';
        return packageDto(pkg);
      },
    });
  }),

  route('POST', `${ONSITE}/offline-packages/:packageId/upload`, (ctx) => {
    const { activity } = writable(ctx, ['published', 'terminated']);
    const state = onsiteState(ctx.db, activity.id);
    const pkg = packageOf(state, activity.id, ctx.params.packageId);
    const body = ctx.body;
    const packageToken = body.packageToken;
    const sequence = body.sequence;
    const deviceTime = new Date(typeof body.deviceTime === 'string' ? body.deviceTime : '');
    if (
      typeof packageToken !== 'string' ||
      typeof body.priorHash !== 'string' ||
      typeof body.memberCredential !== 'string' ||
      typeof body.signature !== 'string' ||
      typeof sequence !== 'number' ||
      !Number.isSafeInteger(sequence) ||
      sequence < 1 ||
      !Number.isFinite(deviceTime.getTime())
    ) {
      throw biz.badRequest();
    }
    const input: OfflineUploadInput = {
      sequence,
      priorHash: body.priorHash,
      eventKey: eventKeyOf(body),
      actionCode: punchActionOf(body.actionCode),
      deviceTime,
      memberCredential: body.memberCredential,
      location: locationOf(body.location),
    };

    const payload = decodeTokenPayload(packageToken);
    if (
      !payload ||
      payload.purpose !== 'attendance-offline-package' ||
      payload.packageId !== pkg.id ||
      payload.activityId !== activity.id ||
      packageToken !== pkg.packageToken
    ) {
      throw biz.offlinePackageInvalid();
    }
    const memberId = memberFromCredential(
      ctx.db,
      input.memberCredential,
      deviceTime,
      biz.offlinePackageInvalid,
    );
    const session = ctx.db.sessions.find((item) => item.id === pkg.sessionId && !item.deletedAt);
    if (!session) throw biz.offlinePackageInvalid();
    const participation =
      ctx.db.participations.find(
        (item) =>
          item.activityId === pkg.activityId &&
          item.sessionId === pkg.sessionId &&
          item.memberId === memberId &&
          item.statusCode === 'active',
      ) ?? null;
    const eventPayloadHash = hash(
      'offline-event',
      pkg.id,
      input.sequence,
      input.priorHash,
      input.eventKey,
      input.actionCode,
      input.deviceTime.toISOString(),
      input.memberCredential,
      numberOrNull(input.location.longitude),
      numberOrNull(input.location.latitude),
      numberOrNull(input.location.accuracy),
    );
    const signatureValid = body.signature === hash('offline-signature', pkg.packageToken, eventPayloadHash);

    const formal = ctx.db.punchEvents.find((event) => event.eventKey === input.eventKey);
    if (formal) {
      if (
        formal.sourceCode !== 'offline' ||
        !isSamePunchRequest(formal, memberId, input.actionCode, input.location)
      ) {
        throw biz.idempotencyConflict();
      }
      return receiptOf(
        formal,
        nextActionOf(ctx.db, formal.participationIdentityId, activity.id, pkg.sessionId),
        ctx.now,
      );
    }
    if (activity.statusCode === 'terminated' && input.actionCode !== 'check_out')
      throw biz.activityStatusInvalid();

    const pending = state.reviewItems.find(
      (item) => item.packageId === pkg.id && item.statusCode === 'pending',
    );
    if (pending) {
      if (pending.sequence === input.sequence) {
        if (pending.eventKey !== input.eventKey) throw biz.idempotencyConflict();
        throw pending.anomalyCode === 'package_expired'
          ? biz.offlinePackageExpired()
          : biz.offlineReviewRequired();
      }
      throw biz.offlineReviewRequired();
    }

    const windows = sessionWindows(sessionPeriod(activity, session), deviceTime);
    let anomaly: AnomalyCode | null = null;
    let response: () => MockError = biz.offlineReviewRequired;
    if (input.sequence < pkg.nextExpectedSequence) anomaly = 'sequence_duplicate';
    else if (input.sequence > pkg.nextExpectedSequence) anomaly = 'sequence_gap';
    else if (input.priorHash !== hash('offline-chain', pkg.id, input.sequence - 1))
      anomaly = 'hash_chain_invalid';
    else if (!signatureValid) anomaly = 'signature_invalid';
    else if (!participation) anomaly = 'participant_snapshot_mismatch';
    else if (ctx.now.getTime() > Date.parse(pkg.uploadUntil)) {
      anomaly = 'package_expired';
      response = biz.offlinePackageExpired;
    } else if (pkg.statusCode === 'revoked') anomaly = 'package_revoked';
    else if (deviceTime.getTime() > ctx.now.getTime() + FUTURE_TOLERANCE_MS) anomaly = 'future_time';
    else if (
      deviceTime.getTime() < Date.parse(pkg.validFrom) ||
      deviceTime.getTime() > Date.parse(pkg.validUntil) ||
      !(input.actionCode === 'check_in' ? windows.checkInOpen : windows.checkOutOpen)
    ) {
      anomaly = 'time_out_of_window';
    }
    if (anomaly !== null) {
      stageReview(ctx, state, pkg, anomaly, input, participation);
      throw response();
    }
    if (!participation) throw biz.offlinePackageInvalid();

    const receipt = writeManagedPunch(ctx.db, {
      activity,
      session,
      participation,
      action: input.actionCode,
      eventKey: input.eventKey,
      sourceCode: 'offline',
      reason: null,
      now: ctx.now,
      occurredAt: deviceTime,
      location: input.location,
      id: ctx.id('pe'),
    });
    pkg.nextExpectedSequence += 1;
    return receipt;
  }),

  route('GET', `${ONSITE}/offline-review-items`, (ctx) => {
    const { activity } = writable(ctx, ['published', 'terminated']);
    const state = onsiteState(ctx.db, activity.id);
    const sessionId =
      typeof ctx.query.sessionId === 'string' && ctx.query.sessionId ? ctx.query.sessionId : undefined;
    const statusCode =
      typeof ctx.query.statusCode === 'string' && ctx.query.statusCode ? ctx.query.statusCode : undefined;
    if (statusCode !== undefined && !['pending', 'approved', 'rejected'].includes(statusCode))
      throw biz.badRequest();
    const rows = state.reviewItems
      .filter((item) => item.activityId === activity.id)
      .filter((item) => sessionId === undefined || item.sessionId === sessionId)
      .filter((item) => statusCode === undefined || item.statusCode === statusCode)
      .sort((a, b) => Date.parse(b.stagedAt) - Date.parse(a.stagedAt) || b.id.localeCompare(a.id))
      .map(reviewDto);
    return pageOf(rows, ctx.query);
  }),

  route('POST', `${ONSITE}/offline-review-items/:reviewItemId/approve`, (ctx) =>
    resolveReview(ctx, 'approve'),
  ),
  route('POST', `${ONSITE}/offline-review-items/:reviewItemId/reject`, (ctx) => resolveReview(ctx, 'reject')),

  route('GET', `${ONSITE}/import-previews/:previewId`, (ctx) => {
    const { activity } = writable(ctx, ['published']);
    const preview = onsiteState(ctx.db, activity.id).importPreviews.find(
      (item) => item.jobId === ctx.params.previewId,
    );
    if (!preview) throw biz.badRequest();
    // 后端按 itemKey 升序（`line:10` 排在 `line:2` 之前），这里保持一致，页面按行号重排展示。
    const rows = [...preview.items].sort((a, b) => `line:${a.line}`.localeCompare(`line:${b.line}`));
    const page = pageOf(rows, ctx.query);
    const dto: AppManagedImportPreviewDto = {
      jobId: preview.jobId,
      statusCode: preview.statusCode,
      total: preview.total,
      succeeded: preview.succeeded,
      failed: preview.failed,
      skipped: preview.skipped,
      fileDigest: preview.fileDigest,
      parserVersion: preview.parserVersion,
      previewHash: preview.previewHash,
      items: {
        items: page.items.map((item) => ({
          line: item.line,
          statusCode: item.statusCode,
          lastErrorCode: toNullable(item.lastErrorCode),
          safeMessage: toNullable(item.safeMessage),
        })),
        total: page.total,
        page: page.page,
        pageSize: page.pageSize,
      },
    };
    return dto;
  }),

  route('POST', `${ONSITE}/import-previews/:previewId/execute`, (ctx) => {
    const { activity, member } = writable(ctx, ['published']);
    const { operationKey, fileDigest, parserVersion, previewHash } = ctx.body;
    if (
      typeof operationKey !== 'string' ||
      !OPERATION_KEY.test(operationKey) ||
      typeof fileDigest !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(fileDigest) ||
      parserVersion !== IMPORT_PARSER_VERSION ||
      typeof previewHash !== 'string' ||
      !/^[0-9a-f]{64}$/u.test(previewHash)
    ) {
      throw biz.badRequest();
    }
    return withKey(ctx, {
      scope: 'onsite.import.execute',
      key: operationKey,
      intent: { previewId: ctx.params.previewId, fileDigest, parserVersion, previewHash },
      conflict: biz.idempotencyConflict,
      store: (value) => value.jobId,
      load: (stored) => jobReceipt(jobOf(ctx.db, activity.id, stored, 'import_execute'), true),
      run: () => {
        const state = onsiteState(ctx.db, activity.id);
        const preview = state.importPreviews.find((item) => item.jobId === ctx.params.previewId);
        if (!preview) throw biz.badRequest();
        if (preview.statusCode !== 'succeeded') throw biz.badRequest();
        if (
          preview.fileDigest !== fileDigest ||
          preview.parserVersion !== parserVersion ||
          preview.previewHash !== previewHash
        ) {
          throw biz.importPreviewMismatch();
        }
        const params = importParamsOf(intentOfJob(ctx.db, 'onsite.import.preview', preview.jobId));
        if (!params) throw biz.badRequest();
        const job = createJob(ctx, {
          activityId: activity.id,
          memberId: member.id,
          jobTypeCode: 'import_execute',
          itemKeys: params.rows.filter((row) => row.valid).map((row) => `line:${row.line}`),
        });
        // 导入执行没有负责人可轮询的任务端点，命令返回前处理完所有行。
        advanceJob(ctx, job, (item) => processImportItem(ctx, job, params, item), true);
        preview.executed = true;
        return jobReceipt(job, false);
      },
    });
  }),
];

/** 事件更正：追加 void / replace 事实，不覆盖原事件；更正事件的防重键就是 operationKey。 */
function correctEvent(ctx: RouteContext, action: 'void' | 'replace'): AppActivityPunchReceiptDto {
  const reason = reasonOf(ctx.body);
  const { activity } = writable(ctx, [
    'published',
    'terminated',
    'completed',
    'cancelled',
    'draft',
    'archived',
  ]);
  const target = ctx.db.punchEvents.find(
    (event) => event.id === ctx.params.eventId && event.activityId === activity.id,
  );
  if (!target) throw biz.badRequest();
  const session = ctx.db.sessions.find((item) => item.id === target.sessionId);
  const participation = ctx.db.participations.find((item) => item.id === target.participationIdentityId);
  if (!session || !participation) throw biz.badRequest();
  const present = (
    event: MockPunchEvent,
    segmentStatusCode: 'open' | 'closed_valid',
  ): AppActivityPunchReceiptDto => ({
    ...receiptOf(event, segmentStatusCode === 'open' ? 'check_out' : 'check_in', ctx.now),
    segmentStatusCode,
  });
  return withKey(ctx, {
    scope: 'onsite.punch.correct',
    key: ctx.body.operationKey,
    pattern: /^.{1,128}$/u,
    intent: { eventId: target.id, action, reason },
    conflict: biz.idempotencyConflict,
    store: (value) => value.eventId,
    load: (stored) => {
      const replayed = ctx.db.punchEvents.find((event) => event.id === stored);
      if (!replayed) throw biz.badRequest();
      return present(replayed, 'closed_valid');
    },
    run: () => {
      if (target.eventTypeCode === 'void' || target.eventTypeCode === 'replace')
        throw biz.eventAlreadyVoided();
      if (ctx.db.punchEvents.some((event) => event.targetEventId === target.id))
        throw biz.eventAlreadyVoided();
      if (ctx.db.punchEvents.some((event) => event.eventKey === String(ctx.body.operationKey))) {
        throw biz.idempotencyConflict();
      }
      // 已入账（存在已提交的结算版本或关账记录）后不能再改现场事实。
      const settlement = ctx.db.settlement[activity.id];
      const posted =
        settlement?.versions.some((version) => version.statusCode === 'posted') || !!settlement?.closure;
      if (posted || (activity.statusCode !== 'published' && !(activity.statusCode === 'terminated' && action === 'void'))) {
        throw biz.activityStatusInvalid();
      }
      const facts = ctx.db.punchEvents.filter(e => e.participationIdentityId === participation.id);
      const retrospective = new Set(facts
        .filter(e => e.sourceCode === 'proxy' && e.eventKey.startsWith('post-end:'))
        .map(e => e.id));
      if (attendanceFrozen(ctx.db, activity.id)) throw biz.activityStatusInvalid();
      const pair = buildSegments(ctx.db, activity.id, target.sessionId).find(
        s => s.status !== 'voided' && (s.checkInEventId === target.id || s.checkOutEventId === target.id),
      );
      const linked = pair?.checkInEventId === target.id && pair.checkOutEventId &&
        (retrospective.has(pair.checkOutEventId) || retrospective.has(target.id));
      if (retrospective.has(target.id) || linked) {
        if (linked || action === 'replace') {
          throw biz.badRequest('不能直接替换事后核实的时间。封场前如需重录，请先作废相应签退，再核对签到。');
        }
      }
      if (action === 'replace' && target.eventTypeCode === 'check_in' &&
        ctx.now.getTime() > Date.parse(paperCheckInDeadline(activity, session))) {
        throw biz.badRequest('已过签到时间，不能用当前时间替换原签到。');
      }
      if (action === 'replace' && ctx.now.getTime() > Date.parse(checkoutDeadline(activity, session))) {
        throw biz.badRequest('不能直接替换事后核实的时间。封场前如需重录，请先作废相应签退，再核对签到。');
      }
      // recordPunch 的入参类型只收签到 / 签退 / 提前离场；更正事实复用同一写入入口，写入后改回真实类型。
      const event = recordPunch(ctx.db, {
        activity,
        session,
        participation,
        action: 'check_in',
        eventKey: String(ctx.body.operationKey),
        sourceCode: 'staff',
        now: ctx.now,
        id: ctx.id('pe'),
        reason,
        targetEventId: target.id,
      });
      event.eventTypeCode = action;
      const hasOpen = !!openSegmentOf(ctx.db, activity.id, target.sessionId, target.participationIdentityId);
      return present(event, hasOpen ? 'open' : 'closed_valid');
    },
  });
}

export const onsiteRawRoutes: RawRouteDef[] = [
  rawRoute('POST', `${PREFIX}/qr-credentials/:credentialId/render`, async (ctx) => {
    const { activity } = writable(ctx, ['published']);
    const credential = credentialOf(ctx.db, activity.id, ctx.params.credentialId);
    if (credential.statusCode !== 'active') throw biz.qrRevoked();
    const svg = await QRCode.toString(credential.token, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 1,
      color: { dark: '#0A1426', light: '#FFFFFF' },
    });
    return { svg };
  }),

  rawRoute('POST', `${ONSITE}/sessions/:sessionId/import-previews`, async (ctx) => {
    const form = ctx.formData;
    const operationKey = form?.get('operationKey');
    const reason = form?.get('reason');
    const file = form?.get('file');
    if (typeof operationKey !== 'string' || !OPERATION_KEY.test(operationKey)) throw biz.badRequest();
    if (typeof reason !== 'string' || reason.trim().length === 0 || reason.trim().length > 500)
      throw biz.badRequest();
    if (!(file instanceof File)) throw biz.badRequest();
    if (file.type !== 'text/csv') throw biz.mimeNotAllowed();
    if (file.size > IMPORT_MAX_BYTES) throw biz.sizeExceeded();

    const { activity, member } = writable(ctx, ['published']);
    const session = sessionOf(ctx, activity);
    const text = await file.text();
    const fileDigest = hash('import-file', text);
    const rows = parseImportCsv(text).map((row) => ({
      ...row,
      valid:
        row.valid &&
        ctx.db.participations.some(
          (item) =>
            item.id === row.participationIdentityId &&
            item.activityId === activity.id &&
            item.sessionId === session.id &&
            item.statusCode === 'active',
        ),
    }));
    const previewHash = hash(
      'import-preview',
      activity.id,
      session.id,
      reason.trim(),
      fileDigest,
      ...rows.map((row) => row.rowHash),
    );
    const receipt = withKey(ctx, {
      scope: 'onsite.import.preview',
      key: operationKey,
      intent: { sessionId: session.id, reason: reason.trim(), fileDigest, previewHash, rows },
      conflict: biz.idempotencyConflict,
      store: (value) => value.jobId,
      load: (stored) => jobReceipt(jobOf(ctx.db, activity.id, stored, 'import_preview'), true),
      run: () => {
        const succeeded = rows.filter((row) => row.valid).length;
        const failed = rows.length - succeeded;
        const statusCode = failed === 0 ? 'succeeded' : 'partial_failed';
        const now = ctx.now.toISOString();
        const rowError = (valid: boolean) =>
          valid
            ? { lastErrorCode: null, safeMessage: null }
            : { lastErrorCode: 'BizException:40000', safeMessage: 'CSV 行不符合受控导入预览条件' };
        const job: MockBatchJob = {
          jobId: ctx.id('job'),
          jobTypeCode: 'import_preview',
          activityId: activity.id,
          createdByMemberId: member.id,
          statusCode,
          total: rows.length,
          succeeded,
          failed,
          skipped: 0,
          leaseStateText: '当前没有执行中的占用',
          retryStateText: failed > 0 ? `有 ${failed} 行不符合导入条件` : '已全部通过预览',
          createdAt: now,
          startedAt: now,
          completedAt: now,
          items: rows.map((row) => ({
            itemId: ctx.id('ji'),
            itemKey: `line:${row.line}`,
            statusCode: row.valid ? 'succeeded' : 'failed',
            attempts: 1,
            ...rowError(row.valid),
          })),
        };
        ctx.db.batchJobs.push(job);
        const preview: MockImportPreview = {
          jobId: job.jobId,
          activityId: activity.id,
          sessionId: session.id,
          statusCode,
          total: rows.length,
          succeeded,
          failed,
          skipped: 0,
          fileDigest,
          parserVersion: IMPORT_PARSER_VERSION,
          previewHash,
          executed: false,
          items: rows.map((row) => ({
            line: row.line,
            statusCode: row.valid ? 'succeeded' : 'failed',
            ...rowError(row.valid),
          })),
        };
        onsiteState(ctx.db, activity.id).importPreviews.push(preview);
        return jobReceipt(job, false);
      },
    });
    return { data: receipt };
  }),
];
