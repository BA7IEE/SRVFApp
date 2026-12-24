import type {
  AppActivityInvitationDto,
  AppActivityRegistrationCommandReceiptDto,
  AppMyRegistrationDetailDto,
  AppRegistrationUploadAttachmentDto,
  AppRegistrationUploadSessionCreatedDto,
} from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import {
  fail,
  findActivity,
  hash,
  pageOf,
  qStr,
  rawRoute,
  requireMember,
  route,
  withOperationKey,
  type RawRouteDef,
  type RouteContext,
  type RouteDef,
} from '../kit';
import { evaluateQualification, hasValidInsurance } from '../domain/qualification';
import { passCount, positionOccupancy, toMyActivityListItem, toMyRegistration, toMyRegistrationListItem } from '../domain/projection';
import type { MockActivity, MockDb, MockMember, MockPosition, MockRegistration, RegistrationStatus } from '../types';
import { visibleTo } from './activities';

/**
 * 报名主链（canonical v1.1）：`POST /activities/:activityId/registrations`。
 * 校验顺序与后端一致：幂等重放 → 报名头状态 → 报名时间闸 → 性别 → 表单 → 场次岗位 →
 * 资格 block → 附件会话 → 保险 → 写入。任一步失败都不留任何写入。
 */

interface CommandInput {
  formVersion: number | null;
  answers: Record<string, unknown>[];
  preferences: Record<string, unknown>[];
}

interface NormalizedAnswer {
  fieldCode: string;
  value?: unknown;
  uploadSessionId?: string;
}

interface NormalizedPreference {
  sessionId: string;
  positionIds: string[];
}

type RegistrationSource = 'self' | 'invitation';

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object') : [];
}

function readCommand(body: Record<string, unknown>): CommandInput {
  return {
    formVersion: typeof body.formVersion === 'number' ? body.formVersion : null,
    answers: asArray(body.answers),
    preferences: asArray(body.preferences),
  };
}

/** 报名时间闸：本人自助多一条「公开报名」要求；受邀走管理员口径。 */
function assertParticipation(activity: MockActivity, now: Date, source: RegistrationSource): void {
  if (activity.statusCode === 'cancelled') throw fail.conflict('活动已取消，禁止报名', 20121);
  if (activity.statusCode !== 'published') throw fail.conflict('活动未发布，不可报名、审批或提交考勤', 20126);
  if (source === 'self' && !activity.isPublicRegistration) throw fail.conflict('活动未开放报名', 20120);
  if (activity.registrationDeadline && now.getTime() > Date.parse(activity.registrationDeadline)) {
    throw fail.conflict('活动报名已截止', 20123);
  }
  if (now.getTime() > Date.parse(activity.endAt)) throw fail.conflict('活动已结束，不可报名', 20125);
}

function latestHeader(db: MockDb, activityId: string, memberId: string): MockRegistration | undefined {
  return db.registrations
    .filter((registration) => registration.activityId === activityId && registration.memberId === memberId && !registration.deletedAt)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
}

/** 冻结表单答案与场次岗位志愿。 */
function validateCommand(ctx: RouteContext, activity: MockActivity, input: CommandInput) {
  const db = ctx.db;
  const form = db.registrationForms[activity.id];
  const answers: NormalizedAnswer[] = input.answers.map((answer) => ({
    fieldCode: String(answer.fieldCode ?? ''),
    value: answer.value,
    uploadSessionId: typeof answer.uploadSessionId === 'string' ? answer.uploadSessionId : undefined,
  }));

  if (!form) {
    if (input.formVersion !== null || answers.length !== 0) throw fail.conflict('报名表版本不匹配或已失效', 21036);
  } else {
    if (input.formVersion !== form.version) throw fail.conflict('报名表版本不匹配或已失效', 21036);
    for (const answer of answers) {
      if (!form.fields.some((field) => field.fieldCode === answer.fieldCode)) throw fail.badRequest(`未知题目 ${answer.fieldCode}`);
    }
    for (const field of form.fields) {
      const answer = answers.find((candidate) => candidate.fieldCode === field.fieldCode);
      const empty = !answer || answer.value === undefined || answer.value === null || answer.value === '';
      if (field.required) {
        if (field.typeCode === 'file') {
          if (!answer?.uploadSessionId) throw fail.badRequest(`请上传「${field.label}」`);
        } else if (field.typeCode === 'confirmation') {
          if (answer?.value !== true) throw fail.badRequest(`请确认「${field.label}」`);
        } else if (empty) {
          throw fail.badRequest(`请填写「${field.label}」`);
        }
      }
      if (!answer || empty) continue;
      if (field.typeCode === 'multi_choice' && field.maxSelections && Array.isArray(answer.value) && answer.value.length > field.maxSelections) {
        throw fail.badRequest(`「${field.label}」最多选择 ${field.maxSelections} 项`);
      }
      if ((field.typeCode === 'short_text' || field.typeCode === 'long_text') && field.maxLength && typeof answer.value === 'string' && answer.value.length > field.maxLength) {
        throw fail.badRequest(`「${field.label}」不超过 ${field.maxLength} 字`);
      }
      if (field.typeCode === 'single_choice' && field.options && !field.options.some((option) => option.value === answer.value)) {
        throw fail.badRequest(`「${field.label}」选项无效`);
      }
    }
  }

  const preferences: NormalizedPreference[] = [];
  const seenSessions = new Set<string>();
  const seenPositions = new Set<string>();
  for (const raw of input.preferences) {
    const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : '';
    const positionIds = Array.isArray(raw.positionIds) ? raw.positionIds : null;
    if (!sessionId || seenSessions.has(sessionId) || !positionIds) throw fail.badRequest('场次志愿不合法');
    seenSessions.add(sessionId);
    for (const positionId of positionIds) {
      if (typeof positionId !== 'string' || seenPositions.has(positionId)) throw fail.badRequest('岗位志愿不合法');
      seenPositions.add(positionId);
    }
    preferences.push({ sessionId, positionIds: positionIds as string[] });
  }

  // 只有场次岗位（ActivitySessionPosition）参与报名；活动级岗位不在此链。
  const livePositions = db.positions.filter((position) => position.activityId === activity.id && !position.deletedAt && position.sessionId !== null);
  if (preferences.length === 0) {
    if (livePositions.length > 0) throw fail.conflict('该活动报名必须选择活动岗位', 21035);
    return { answers, preferences };
  }
  for (const preference of preferences) {
    const session = db.sessions.find(
      (candidate) =>
        candidate.id === preference.sessionId &&
        candidate.activityId === activity.id &&
        !candidate.deletedAt &&
        candidate.statusCode === 'scheduled',
    );
    if (!session) throw fail.badRequest('所选场次无效');
    if (preference.positionIds.length === 0 && livePositions.some((position) => position.sessionId === session.id)) {
      throw fail.conflict('该活动报名必须选择活动岗位', 21035);
    }
    for (const positionId of preference.positionIds) {
      const position = livePositions.find((candidate) => candidate.id === positionId);
      if (!position || position.sessionId !== session.id) throw fail.badRequest('所选岗位无效');
    }
  }
  return { answers, preferences };
}

/** 资格：block 规则不满足即拒（21040）；warn 只作提示。 */
function assertQualification(db: MockDb, member: MockMember, activity: MockActivity, preferences: NormalizedPreference[]): void {
  const blockedByActivity = evaluateQualification(db, member, activity).unmetRules.find(
    (rule) => rule.resultCode === 'fail',
  );
  if (blockedByActivity) throw fail.conflict(blockedByActivity.message ?? '报名者未满足活动资格条件', 21040);
  for (const preference of preferences) {
    const targets = [
      { sessionId: preference.sessionId, positionId: null },
      ...preference.positionIds.map((positionId) => ({ sessionId: preference.sessionId, positionId })),
    ];
    for (const target of targets) {
      const qualification = evaluateQualification(db, member, activity, target);
      if (qualification.resultCode === 'fail') {
        if (qualification.profileRequirementMessage) throw fail.conflict(qualification.profileRequirementMessage, 21034);
      const blocked = qualification.unmetRules.find((rule) => rule.resultCode === 'fail');
        throw fail.conflict(blocked?.message ?? '报名者未满足活动资格条件', 21040);
      }
    }
  }
}

/** 附件会话：token / session / route / member / form / expiry 任一不匹配统一 13001。 */
function assertUploads(ctx: RouteContext, activity: MockActivity, member: MockMember, answers: NormalizedAnswer[]): void {
  const form = ctx.db.registrationForms[activity.id];
  for (const answer of answers) {
    if (!answer.uploadSessionId) continue;
    const session = ctx.db.uploadSessions.find((candidate) => candidate.id === answer.uploadSessionId);
    if (
      !session ||
      session.activityId !== activity.id ||
      session.memberId !== member.id ||
      session.consumed ||
      Date.parse(session.expiresAt) < ctx.now.getTime() ||
      (form && session.formVersion !== form.version)
    ) {
      throw fail.notFound('附件不存在', 13001);
    }
  }
}

function createParticipations(
  db: MockDb,
  registration: MockRegistration,
  preferences: NormalizedPreference[],
  positions: MockPosition[],
): void {
  for (const preference of preferences) {
    const positionId = preference.positionIds[0] ?? null;
    const position = positions.find((candidate) => candidate.id === positionId);
    db.participations.push({
      id: `pi-${registration.id}-${preference.sessionId}-${registration.revision}`,
      activityId: registration.activityId,
      sessionId: preference.sessionId,
      memberId: registration.memberId,
      registrationId: registration.id,
      positionId,
      attendanceRoleCode: position?.attendanceRoleCode ?? 'member',
      statusCode: 'active',
      revision: registration.revision,
      createdAt: registration.registeredAt,
    });
  }
}

function createRegistration(
  ctx: RouteContext,
  activity: MockActivity,
  member: MockMember,
  input: CommandInput,
  source: RegistrationSource,
  options: { legacy?: boolean } = {},
): AppActivityRegistrationCommandReceiptDto {
  const db = ctx.db;

  // 已有报名头：只有 pending / waitlisted / cancelled / reject 可以续报（追加修订）；已通过或已打卡为终态。
  const header = latestHeader(db, activity.id, member.id);
  if (header) {
    const punched = db.punchEvents.some((event) => event.activityId === activity.id && event.memberId === member.id);
    if (header.statusCode === 'pass' || punched) throw fail.conflict('报名记录当前状态不允许此操作', 21030);
  }

  assertParticipation(activity, ctx.now, source);
  if (activity.genderRequirementCode && activity.genderRequirementCode !== 'any' && activity.genderRequirementCode !== member.gender) {
    throw fail.conflict(member.gender ? '报名者性别不符合活动要求' : '本活动有性别要求，请先补充性别资料。', 21034);
  }

  const { answers, preferences } = validateCommand(ctx, activity, input);
  assertQualification(db, member, activity, preferences);
  assertUploads(ctx, activity, member, answers);
  if (activity.requiresInsurance && !hasValidInsurance(db, member.id, activity)) {
    throw fail.conflict('该活动要求保险，当前队员无覆盖活动日期的有效保险，不可报名', 26030);
  }

  const positions = db.positions.filter((position) => position.activityId === activity.id && !position.deletedAt && position.sessionId !== null);
  let status: RegistrationStatus = 'pending';
  let waitlistPosition: number | null = null;
  if (activity.allocationModeCode === 'first_come' && !options.legacy) {
    const capacityOk = activity.capacity === null || passCount(db, activity.id) < activity.capacity;
    const positionOk = preferences.every((preference) => {
      const positionId = preference.positionIds[0];
      const position = positions.find((candidate) => candidate.id === positionId);
      if (!position || position.capacity === null) return true;
      return positionOccupancy(db, position.id) < position.capacity;
    });
    status = capacityOk && positionOk ? 'pass' : 'waitlisted';
    if (status === 'waitlisted') {
      waitlistPosition = db.registrations.filter((item) => item.activityId === activity.id && !item.deletedAt && item.statusCode === 'waitlisted').length + 1;
    }
  }

  const now = ctx.now.toISOString();
  let registration: MockRegistration;
  if (header) {
    for (const participation of db.participations) {
      if (participation.registrationId === header.id) participation.statusCode = 'cancelled';
    }
    header.statusCode = status;
    header.waitlistPosition = waitlistPosition;
    header.registeredAt = now;
    header.reviewedAt = status === 'pass' ? now : null;
    header.reviewNote = null;
    header.cancelledAt = null;
    header.cancelReason = null;
    header.formVersion = input.formVersion;
    header.answers = answers;
    header.preferences = preferences;
    header.sessionId = preferences[0]?.sessionId ?? null;
    header.positionId = preferences[0]?.positionIds[0] ?? null;
    header.sourceCode = source;
    header.revision += 1;
    header.revisionId = `${header.id}-r${header.revision}`;
    header.updatedAt = now;
    registration = header;
  } else {
    const id = ctx.id('reg');
    registration = {
      id,
      activityId: activity.id,
      memberId: member.id,
      statusCode: status,
      waitlistPosition,
      registeredAt: now,
      reviewedAt: status === 'pass' ? now : null,
      reviewNote: null,
      cancelledAt: null,
      cancelReason: null,
      extras: null,
      formVersion: input.formVersion,
      answers,
      preferences,
      sessionId: preferences[0]?.sessionId ?? null,
      positionId: preferences[0]?.positionIds[0] ?? null,
      sourceCode: source,
      revision: 1,
      revisionId: `${id}-r1`,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    db.registrations.push(registration);
  }

  for (const answer of answers) {
    if (!answer.uploadSessionId) continue;
    const session = db.uploadSessions.find((candidate) => candidate.id === answer.uploadSessionId);
    if (session) session.consumed = true;
  }
  if (status === 'pass') createParticipations(db, registration, preferences, positions);
  return { registrationId: registration.id, registrationRevisionId: registration.revisionId, revision: registration.revision, submittedAt: now };
}

function toInvitationDto(invitation: MockDb['invitations'][number]): AppActivityInvitationDto {
  return {
    invitationId: invitation.invitationId,
    activityId: invitation.activityId,
    memberId: invitation.memberId,
    sessionId: toNullable(invitation.sessionId),
    positionId: toNullable(invitation.positionId),
    scope: invitation.scope,
    status: invitation.status,
    expiresAt: invitation.expiresAt,
    respondedAt: toNullable(invitation.respondedAt),
    revokedAt: toNullable(invitation.revokedAt),
    createdAt: invitation.createdAt,
  };
}

const ACTIVE_STATUSES: RegistrationStatus[] = ['pending', 'pass', 'waitlisted'];

export const registrationRoutes: RouteDef[] = [
  // ── 我的报名 ──
  route('GET', '/api/app/v1/my/registrations', (ctx) => {
    const member = requireMember(ctx);
    const statusCode = qStr(ctx.query, 'statusCode');
    const items = ctx.db.registrations
      .filter((registration) => registration.memberId === member.id && !registration.deletedAt)
      .filter((registration) => !statusCode || registration.statusCode === statusCode)
      .sort((a, b) => Date.parse(b.registeredAt) - Date.parse(a.registeredAt));
    return pageOf(items.map((registration) => toMyRegistrationListItem(ctx.db, registration)), ctx.query);
  }),

  route('POST', '/api/app/v1/my/registrations', (ctx) => {
    // legacy 链：仅限没有场次、没有报名表、也没有场次/岗位级资格规则的活动；一律待审核。
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, String(ctx.body.activityId ?? ''));
    if (activity.visibilityCode === 'department' && !visibleTo(ctx.db, activity, member, ctx.now))
      throw fail.notFound('活动不存在', 20001);
    const scopedRules = (ctx.db.qualificationRules[activity.id] ?? []).some(
      (set) => set.scope.sessionId !== null || set.scope.positionId !== null,
    );
    const v11 =
      ctx.db.sessions.some((session) => session.activityId === activity.id && !session.deletedAt) ||
      !!ctx.db.registrationForms[activity.id] ||
      scopedRules;
    if (v11) throw fail.conflict('该活动必须使用报名主链提交', 21038);
    const receipt = createRegistration(ctx, activity, member, { formVersion: null, answers: [], preferences: [] }, 'self', { legacy: true });
    const registration = ctx.db.registrations.find((candidate) => candidate.id === receipt.registrationId);
    return toMyRegistration(registration!);
  }),

  route('GET', '/api/app/v1/my/registrations/:id', (ctx) => {
    const member = requireMember(ctx);
    const registration = ctx.db.registrations.find(
      (candidate) => candidate.id === ctx.params.id && candidate.memberId === member.id && !candidate.deletedAt,
    );
    if (!registration) throw fail.notFound('报名不存在');
    const { activityId } = registration;
    const activity = ctx.db.activities.find((candidate) => candidate.id === activityId);
    const participations = new Map(ctx.db.participations
      .filter((p) => p.activityId === activityId && p.registrationId === registration.id
        && p.memberId === member.id && p.statusCode === 'active')
      .map((p) => [p.sessionId, p]));
    const sessionResults = ctx.db.sessions
      .filter((session) => session.activityId === activityId && !session.deletedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))
      .flatMap((session) => {
        const participation = participations.get(session.id);
        if (!participation) return [];
        const position = ctx.db.positions.find((p) => p.id === participation.positionId
          && p.activityId === activityId && p.sessionId === session.id && !p.deletedAt);
        return [{ sessionId: session.id, sessionName: session.name, statusCode: 'allocated' as const, positionName: position?.name ?? null }];
      });
    return { ...toMyRegistration(registration), activityTitle: activity?.title ?? '', sessionResults } satisfies AppMyRegistrationDetailDto;
  }),

  route('PATCH', '/api/app/v1/my/registrations/:id/cancel', (ctx) => {
    const member = requireMember(ctx);
    const registration = ctx.db.registrations.find(
      (candidate) => candidate.id === ctx.params.id && candidate.memberId === member.id && !candidate.deletedAt,
    );
    if (!registration) throw fail.notFound('报名不存在');
    if (!ACTIVE_STATUSES.includes(registration.statusCode)) throw fail.conflict('报名记录当前状态不允许此操作', 21030);
    const activity = findActivity(ctx.db, registration.activityId);
    if (ctx.db.punchEvents.some((event) => event.activityId === activity.id && event.memberId === member.id))
      throw fail.conflict('报名已有考勤记录，不可取消', 21033);
    if (ctx.now.getTime() >= Date.parse(activity.startAt) || ['terminated', 'completed'].includes(activity.statusCode))
      throw fail.conflict('活动已开始，不能自行取消报名。如需请假或安排替补，请联系活动负责人。', 21030);
    const now = ctx.now.toISOString();
    registration.statusCode = 'cancelled';
    registration.cancelledAt = now;
    registration.cancelReason = ctx.body.cancelReason == null ? null : String(ctx.body.cancelReason).slice(0, 200);
    registration.updatedAt = now;
    registration.revision += 1;
    registration.revisionId = `${registration.id}-r${registration.revision}`;
    for (const participation of ctx.db.participations) {
      if (participation.registrationId === registration.id) participation.statusCode = 'cancelled';
    }
    return toMyRegistration(registration);
  }),

  route('GET', '/api/app/v1/my/activities', (ctx) => {
    const member = requireMember(ctx);
    const statusCode = qStr(ctx.query, 'registrationStatusCode');
    // 每活动一行：取本人最新一条报名。
    const latestByActivity = new Map<string, MockRegistration>();
    for (const registration of ctx.db.registrations) {
      if (registration.memberId !== member.id || registration.deletedAt) continue;
      const current = latestByActivity.get(registration.activityId);
      if (!current || Date.parse(registration.registeredAt) > Date.parse(current.registeredAt)) {
        latestByActivity.set(registration.activityId, registration);
      }
    }
    const items = [...latestByActivity.values()]
      .filter((registration) => !statusCode || registration.statusCode === statusCode)
      .sort((a, b) => Date.parse(b.registeredAt) - Date.parse(a.registeredAt));
    return pageOf(items.map((registration) => toMyActivityListItem(ctx.db, registration, member)), ctx.query);
  }),

  // ── canonical 报名主链 ──
  route('POST', '/api/app/v1/activities/:activityId/registrations', (ctx) => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    // 幂等重放先于一切业务校验，但准入事实（可见性）必须仍然成立。
    if (!visibleTo(ctx.db, activity, member, ctx.now)) throw fail.notFound('活动不存在', 20001);
    const input = readCommand(ctx.body);
    return withOperationKey(ctx, `reg:${activity.id}:${member.id}`, ctx.body.operationKey, input, () =>
      createRegistration(ctx, activity, member, input, 'self'),
    );
  }),

  // ── 一次性报名附件会话 ──
  route('POST', '/api/app/v1/activities/:activityId/registration-upload-sessions', (ctx): AppRegistrationUploadSessionCreatedDto => {
    const member = requireMember(ctx);
    const activity = findActivity(ctx.db, ctx.params.activityId);
    if (!visibleTo(ctx.db, activity, member, ctx.now)) throw fail.notFound('活动不存在', 20001);
    const form = ctx.db.registrationForms[activity.id];
    if (!form || !form.fields.some((field) => field.typeCode === 'file')) {
      throw fail.badRequest('该活动没有需要上传附件的题目');
    }
    const id = ctx.id('up');
    const token = `ut-${hash(id, ctx.now.getTime(), Math.random())}`;
    const expiresAt = new Date(ctx.now.getTime() + 30 * 60_000).toISOString();
    ctx.db.uploadSessions.push({ id, activityId: activity.id, memberId: member.id, token, expiresAt, formVersion: form.version, consumed: false, files: [] });
    // token 仅此一次返回，客户端须立刻暂存。
    return { id, token, expiresAt, formVersion: form.version };
  }),

  // ── 我的邀请 ──
  route('POST', '/api/app/v1/my/activity-invitations/:invitationId/accept', (ctx) => {
    const member = requireMember(ctx);
    const invitation = ctx.db.invitations.find(
      (candidate) => candidate.invitationId === ctx.params.invitationId && candidate.memberId === member.id,
    );
    if (!invitation || invitation.status !== 'pending' || Date.parse(invitation.expiresAt) < ctx.now.getTime()) {
      throw fail.notFound('邀请不存在或已失效');
    }
    const activity = findActivity(ctx.db, invitation.activityId);
    if (!visibleTo(ctx.db, activity, member, ctx.now)) throw fail.notFound('活动不存在', 20001);
    const input = readCommand(ctx.body);
    return withOperationKey(ctx, `inv:${invitation.invitationId}`, ctx.body.operationKey, input, () => {
      if (input.preferences.length === 0) {
        // 未指定志愿时按邀请范围落位：场次 / 岗位取首个可用项。
        const sessionId = invitation.sessionId;
        const sessions = ctx.db.sessions
          .filter((session) => session.activityId === activity.id && !session.deletedAt && session.statusCode === 'scheduled')
          .filter((session) => !sessionId || session.id === sessionId);
        input.preferences = sessions.map((session) => ({
          sessionId: session.id,
          positionIds: ctx.db.positions
            .filter(
              (position) =>
                position.activityId === activity.id &&
                position.sessionId === session.id &&
                !position.deletedAt &&
                (!invitation.positionId || position.id === invitation.positionId),
            )
            .slice(0, 1)
            .map((position) => position.id),
        }));
        input.formVersion = ctx.db.registrationForms[activity.id]?.version ?? null;
      }
      const receipt = createRegistration(ctx, activity, member, input, 'invitation');
      invitation.status = 'accepted';
      invitation.respondedAt = ctx.now.toISOString();
      return receipt;
    });
  }),

  route('POST', '/api/app/v1/my/activity-invitations/:invitationId/decline', (ctx) => {
    const member = requireMember(ctx);
    const invitation = ctx.db.invitations.find(
      (candidate) => candidate.invitationId === ctx.params.invitationId && candidate.memberId === member.id,
    );
    if (!invitation || invitation.status !== 'pending' || Date.parse(invitation.expiresAt) < ctx.now.getTime()) {
      throw fail.notFound('邀请不存在或已失效');
    }
    return withOperationKey(ctx, `inv-decline:${invitation.invitationId}`, ctx.body.operationKey, ctx.body.reason ?? null, () => {
      invitation.status = 'declined';
      invitation.respondedAt = ctx.now.toISOString();
      return toInvitationDto(invitation);
    });
  }),
];

const UPLOAD_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

export const registrationRawRoutes: RawRouteDef[] = [
  rawRoute('POST', '/api/app/v1/activities/:activityId/registration-upload-sessions/:sessionId/files', (ctx) => {
    const member = requireMember(ctx);
    const session = ctx.db.uploadSessions.find(
      (candidate) =>
        candidate.id === ctx.params.sessionId &&
        candidate.activityId === ctx.params.activityId &&
        candidate.memberId === member.id,
    );
    const token = ctx.formData?.get('token');
    if (!session || session.token !== token || session.consumed || Date.parse(session.expiresAt) < ctx.now.getTime()) {
      throw fail.notFound('附件不存在', 13001);
    }
    const activity = ctx.db.activities.find((item) => item.id === session.activityId);
    if (!activity || !visibleTo(ctx.db, activity, member, ctx.now)) throw fail.notFound('附件不存在', 13001);
    const file = ctx.formData?.get('file');
    if (!(file instanceof File)) throw fail.badRequest('请选择要上传的文件');
    if (!UPLOAD_MIME.includes(file.type)) throw fail.badRequest('仅支持 JPEG / PNG / WebP / PDF', 13016);
    if (file.size > 10 * 1024 * 1024) throw fail.badRequest('文件不能超过 10 MB');
    const attachment: AppRegistrationUploadAttachmentDto = {
      attachmentId: ctx.id('att'),
      originalName: file.name,
      mime: file.type,
      size: file.size,
      createdAt: ctx.now.toISOString(),
    };
    session.files.push(attachment);
    return { data: attachment };
  }),
];
