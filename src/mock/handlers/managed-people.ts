import { attendanceFinal, attendanceFrozen, onsiteTiming } from '../domain/attendance-preparation';
import type {
  AppActivityAllocationBatchDto,
  AppActivityAllocationCandidateDto,
  AppActivityAllocationCommandReceiptDto,
  AppActivityInvitationDto,
  AppActivityVisitorDto,
  AppManagedActivityOnsiteParticipationReceiptDto,
  AppManagedRegistrationBulkResponseDto,
  AppManagedRegistrationDto,
  AppManagedRegistrationListItemDto,
} from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import {
  MockError,
  activePositions,
  canManageRegistrations,
  fail,
  findActivity,
  findMember,
  hash,
  pageOf,
  qStr,
  requireMember,
  route,
  withOperationKey,
  type RawRouteDef,
  type RouteContext,
  type RouteDef,
} from '../kit';
import { passCount, positionOccupancy } from '../domain/projection';
import { evaluateQualification, hasValidInsurance } from '../domain/qualification';
import type {
  MockActivity,
  MockAllocationBatch,
  MockAllocationCandidate,
  MockDb,
  MockInvitation,
  MockMember,
  MockParticipation,
  MockPosition,
  MockRegistration,
  MockSession,
  MockVisitor,
} from '../types';

/**
 * 管理端·人员与分配：报名审核、邀请、访客、分配批次、现场补录。
 *
 * 状态机与错误码照后端 `activity-registrations`：
 * - 报名：approve pending→pass；reject pending|waitlisted→reject；cancel pending|pass|waitlisted→cancelled；
 *   reopen reject→pending。错态一律 21030。
 * - 审批通过要落位：first_come 在审批时占用名额并写参与身份；资格排序 / 抽签只把报名头置为通过，
 *   身份留待分配批次落位（后端「Managed review leaves identities pending for batch allocation」）。
 * - 分配批次：prepare 冻结候选 → commit 一次写全部结果 → void 作废（已提交的必须与现况一致，否则 20147）。
 * - 现场补录：只复用或新建报名头，直接落位并占用名额。
 */

const PREFIX = '/api/app/v1/my/managed-activities/:activityId';
const ALLOCATION_ALGORITHM_VERSION = 'allocation-v1';
const NOTE_MAX = 500;
const BULK_MAX = 100;

const STATUS_INVALID = () => fail.conflict('报名记录当前状态不允许此操作', 21030);
const RECONCILE_FAILED = (message = '活动容量与当前占用不一致') => fail.conflict(message, 20147);

// ───────────────────────── 公共 ─────────────────────────

/** 管理端入口：登录队员 + 本活动「可管报名」的责任（负责人 / 报名协办）。 */
function managedActivity(ctx: RouteContext): { activity: MockActivity; member: MockMember } {
  const member = requireMember(ctx);
  const activity = findActivity(ctx.db, ctx.params.activityId);
  if (!canManageRegistrations(ctx.db, activity, member.id)) throw fail.forbidden();
  return { activity, member };
}

function optionalString(body: Record<string, unknown>, key: string): string | null {
  const value = body[key];
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** 备注类字段：可省略；传了就必须是 500 字以内的字符串。 */
function optionalNote(body: Record<string, unknown>, key: string, label: string): string | null {
  const value = body[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw fail.badRequest(`${label}格式不正确`);
  if (value.length > NOTE_MAX) throw fail.badRequest(`${label}不超过 ${NOTE_MAX} 字`);
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function requiredNote(body: Record<string, unknown>, key: string, label: string): string {
  const note = optionalNote(body, key, label);
  if (!note) throw fail.badRequest(`请填写${label}`);
  return note;
}

/** 参与身份 id 规则：与报名主链一致。 */
function participationIdOf(registration: MockRegistration, sessionId: string): string {
  return `pi-${registration.id}-${sessionId}-${registration.revision}`;
}

/** 活动层占用：后端按「人」计（一人多场次只占一个活动名额）。 */
function placedMemberCount(db: MockDb, activityId: string): number {
  return new Set(
    db.participations
      .filter(
        (participation) => participation.activityId === activityId && participation.statusCode === 'active',
      )
      .map((participation) => participation.memberId),
  ).size;
}

function sessionOccupancy(db: MockDb, sessionId: string): number {
  return new Set(
    db.participations
      .filter(
        (participation) => participation.sessionId === sessionId && participation.statusCode === 'active',
      )
      .map((participation) => participation.memberId),
  ).size;
}

/**
 * 三层名额（活动 → 场次 → 岗位）是否都还有余量。
 * `passBased` = 按报名头通过数计活动名额（审批通过口径）；否则按已落位的人数计（分配批次口径）。
 */
function hasRoom(
  db: MockDb,
  activity: MockActivity,
  session: MockSession,
  position: MockPosition | null,
  passBased: boolean,
  alreadyCounted = false,
): boolean {
  const activityCount = passBased ? passCount(db, activity.id) : placedMemberCount(db, activity.id);
  if (!alreadyCounted && activity.capacity !== null && activityCount >= activity.capacity) return false;
  if (session.capacity !== null && sessionOccupancy(db, session.id) >= session.capacity) return false;
  if (position && position.capacity !== null && positionOccupancy(db, position.id) >= position.capacity)
    return false;
  return true;
}

function createParticipation(
  db: MockDb,
  registration: MockRegistration,
  session: MockSession,
  position: MockPosition | null,
  createdAt: string,
): MockParticipation {
  const participation: MockParticipation = {
    id: participationIdOf(registration, session.id),
    activityId: registration.activityId,
    sessionId: session.id,
    memberId: registration.memberId,
    registrationId: registration.id,
    positionId: position?.id ?? null,
    attendanceRoleCode: position?.attendanceRoleCode ?? 'member',
    statusCode: 'active',
    revision: registration.revision,
    createdAt,
  };
  db.participations.push(participation);
  return participation;
}

function cancelParticipations(db: MockDb, registrationId: string): void {
  for (const participation of db.participations) {
    if (participation.registrationId === registrationId) participation.statusCode = 'cancelled';
  }
}

/** 资格：block 规则不满足即拒（21040）；warn 只作提示。 */
function assertQualification(
  db: MockDb,
  member: MockMember,
  activity: MockActivity,
  targets: { sessionId: string | null; positionId: string | null }[],
): void {
  for (const target of targets.length ? targets : [{}]) {
    const qualification = evaluateQualification(db, member, activity, target);
    if (qualification.resultCode === 'fail') {
      if (qualification.profileRequirementMessage) throw fail.conflict(qualification.profileRequirementMessage, 21034);
      const blocked = qualification.unmetRules.find((rule) => rule.resultCode === 'fail');
      throw fail.conflict(blocked?.message ?? '报名者未满足活动资格条件', 21040);
    }
  }
}

function assertInsurance(db: MockDb, memberId: string, activity: MockActivity): void {
  if (activity.requiresInsurance && !hasValidInsurance(db, memberId, activity)) {
    throw fail.conflict('该活动要求保险，当前队员无覆盖活动日期的有效保险，不可报名', 26030);
  }
}

function assertGender(requirement: string | null, member: MockMember): void {
  if (requirement && requirement !== 'any' && requirement !== member.gender) {
    throw fail.conflict(member.gender ? '报名者性别不符合活动要求' : '本活动有性别要求，请先补充性别资料。', 21034);
  }
}

// ───────────────────────── 报名 ─────────────────────────

function findRegistration(ctx: RouteContext, activity: MockActivity): MockRegistration {
  const registration = ctx.db.registrations.find(
    (candidate) =>
      candidate.id === ctx.params.registrationId &&
      candidate.activityId === activity.id &&
      !candidate.deletedAt,
  );
  if (!registration) throw fail.notFound('报名记录不存在', 21001);
  return registration;
}

/** 列表项的成员标签：`编号 · 姓名(外号)`，与后端 formatMemberLabel 同形。 */
function managedMemberLabel(member: MockMember): string {
  const base = `${member.memberNo} · ${member.realName}`;
  return member.nickname ? `${base}(${member.nickname})` : base;
}

type MockSessionState = {
  session: MockSession;
  preference: MockRegistration['preferences'][number];
  statusCode: 'pass' | 'rejected' | 'pending';
};

/** 逐场审核状态：已通过看 active participation，拒绝看本地标记，其余待审。 */
function registrationSessionStates(db: MockDb, registration: MockRegistration): MockSessionState[] {
  const reviewableHeader = registration.statusCode === 'pending' || registration.statusCode === 'pass';
  const sessions = db.sessions.filter(
    (session) => session.activityId === registration.activityId && !session.deletedAt,
  );
  return registration.preferences.flatMap((preference) => {
    const session = sessions.find((candidate) => candidate.id === preference.sessionId);
    if (!session) return [];
    const active = db.participations.some(
      (participation) =>
        participation.registrationId === registration.id &&
        participation.sessionId === session.id &&
        participation.statusCode === 'active',
    );
    const rejected = registration.sessionReview?.[session.id] === 'rejected';
    return [{
      session,
      preference,
      statusCode: active ? 'pass' : rejected || !reviewableHeader ? 'rejected' : 'pending',
    }];
  });
}

function pendingReviewTargets(db: MockDb, registration: MockRegistration) {
  return registrationSessionStates(db, registration)
    .filter((state) => state.statusCode === 'pending')
    .map(({ session }) => ({
      sessionId: session.id,
      sessionName: session.name,
      participationIdentityId: participationIdOf(registration, session.id),
      identityRevision: registration.revision,
      canApprove: true,
      canReject: true,
    }));
}

function reconcileSessionHeader(db: MockDb, registration: MockRegistration, now: string): void {
  const statuses = registrationSessionStates(db, registration).map((state) => state.statusCode);
  if (statuses.includes('pass')) {
    registration.statusCode = 'pass';
    registration.waitlistPosition = null;
  } else if (statuses.includes('pending')) {
    registration.statusCode = 'pending';
  } else if (statuses.includes('rejected')) {
    registration.statusCode = 'reject';
    registration.waitlistPosition = null;
  }
  registration.updatedAt = now;
}

function toRegistrationListItem(
  db: MockDb,
  registration: MockRegistration,
): AppManagedRegistrationListItemDto {
  const member = findMember(db, registration.memberId);
  const position = registration.positionId
    ? db.positions.find((candidate) => candidate.id === registration.positionId)
    : undefined;
  const reviewTargets = pendingReviewTargets(db, registration);
  const participations = db.participations.filter((candidate) =>
    candidate.registrationId === registration.id && candidate.activityId === registration.activityId &&
    candidate.memberId === registration.memberId,
  );
  const sessionResults = participations.length === 0 ? undefined : db.sessions
    .filter((session) => session.activityId === registration.activityId && !session.deletedAt)
    .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id))
    .flatMap((session) => {
      const assigned = participations.find((candidate) => candidate.sessionId === session.id && candidate.statusCode === 'active');
      if (!assigned) return [];
      const placed = db.positions.find((candidate) => candidate.id === assigned.positionId &&
        candidate.activityId === registration.activityId && candidate.sessionId === session.id && !candidate.deletedAt);
      return [{ sessionId: session.id, sessionName: session.name, statusCode: 'allocated' as const, positionName: placed?.name ?? null }];
    });
  return {
    registrationId: registration.id,
    activityId: registration.activityId,
    ...(reviewTargets.length ? { reviewTargets } : {}),
    // 契约里该字段不可空：无岗位 / 未落位时给占位，activityPositionId 为空串表示「未落位」。
    activityPosition: { activityPositionId: position?.id ?? '', name: position?.name ?? '未分配岗位' },
    ...(sessionResults === undefined ? {} : { sessionResults }),
    member: {
      id: registration.memberId,
      memberNo: member?.memberNo ?? null,
      realName: member?.realName ?? null,
      nickname: member?.nickname ?? null,
      label: member ? managedMemberLabel(member) : null,
    },
    statusCode: registration.statusCode,
    waitlistPosition: registration.waitlistPosition,
    registeredAt: registration.registeredAt,
    reviewedAt: registration.reviewedAt,
    cancelledAt: registration.cancelledAt,
    createdAt: registration.createdAt,
  };
}

function toRegistrationDto(registration: MockRegistration): AppManagedRegistrationDto {
  return {
    registrationId: registration.id,
    activityId: registration.activityId,
    memberId: registration.memberId,
    statusCode: registration.statusCode,
    registeredAt: registration.registeredAt,
    reviewedAt: registration.reviewedAt,
    reviewNote: registration.reviewNote,
    extras: registration.extras,
    cancelledAt: registration.cancelledAt,
    cancelReason: registration.cancelReason,
    createdAt: registration.createdAt,
    updatedAt: registration.updatedAt,
  };
}

function isDeferredAllocation(activity: MockActivity): boolean {
  return activity.allocationModeCode === 'qualification_rank' || activity.allocationModeCode === 'lottery';
}

/** 审批通过：全部校验先过，再一次性落位与写身份。任一步失败不留写入。 */
function approveRegistration(
  ctx: RouteContext,
  activity: MockActivity,
  registration: MockRegistration,
  reviewNote: string | null,
): void {
  if (registration.statusCode !== 'pending') throw STATUS_INVALID();
  if (activity.statusCode !== 'published') {
    throw activity.statusCode === 'cancelled' || activity.statusCode === 'completed'
      ? fail.conflict('活动已取消或已完结，报名不可审批通过', 20124)
      : fail.conflict('活动未发布，不可报名、审批或提交考勤', 20126);
  }
  if (ctx.now.getTime() > Date.parse(activity.endAt))
    throw fail.conflict('活动已取消或已完结，报名不可审批通过', 20124);

  const db = ctx.db;
  const member = findMember(db, registration.memberId);
  if (!member) throw fail.notFound('队员不存在', 15001);
  if (registration.preferences.length > 0 && member.status !== 'ACTIVE')
    throw fail.conflict('队员状态非活跃，不能挂部门', 17030);

  const targets = registration.preferences.flatMap((preference) => [
    { sessionId: preference.sessionId, positionId: null },
    ...preference.positionIds.map((positionId) => ({ sessionId: preference.sessionId, positionId })),
  ]);
  assertQualification(db, member, activity, targets);
  assertInsurance(db, member.id, activity);
  if (pendingReviewTargets(db, registration).length > 1) {
    throw fail.conflict('该活动必须使用报名主链提交', 21038);
  }

  // 落位方案：先全部算出来，任何一处没有名额都整体拒绝。
  const placements: { session: MockSession; position: MockPosition | null }[] = [];
  if (!isDeferredAllocation(activity)) {
    if (registration.preferences.length === 0) {
      if (activity.capacity !== null && passCount(db, activity.id) >= activity.capacity)
        throw fail.conflict('活动名额已满', 21032);
    }
    for (const preference of registration.preferences) {
      const session = db.sessions.find(
        (candidate) =>
          candidate.id === preference.sessionId &&
          candidate.activityId === activity.id &&
          !candidate.deletedAt,
      );
      if (!session) throw fail.badRequest('所选场次无效');
      const livePositions = activePositions(db, activity.id, session.id);
      if (preference.positionIds.length === 0 && livePositions.length > 0)
        throw fail.conflict('该活动报名必须选择活动岗位', 21035);
      const candidates = preference.positionIds.length > 0 ? preference.positionIds : [null];
      let chosen: MockPosition | null | undefined;
      for (const positionId of candidates) {
        const position = positionId
          ? (livePositions.find((candidate) => candidate.id === positionId) ?? null)
          : null;
        if (positionId && !position) continue;
        if (hasRoom(db, activity, session, position, true)) {
          chosen = position;
          break;
        }
      }
      if (chosen === undefined) throw fail.conflict('活动名额已满', 21032);
      placements.push({ session, position: chosen });
    }
  }

  const now = ctx.now.toISOString();
  registration.statusCode = 'pass';
  registration.waitlistPosition = null;
  registration.reviewedAt = now;
  registration.reviewNote = reviewNote;
  registration.updatedAt = now;
  const first = placements[0];
  if (first) {
    registration.sessionId = first.session.id;
    registration.positionId = first.position?.id ?? null;
  }
  for (const placement of placements)
    createParticipation(db, registration, placement.session, placement.position, now);
}

function rejectRegistration(ctx: RouteContext, registration: MockRegistration, reviewNote: string): void {
  if (registration.statusCode !== 'pending' && registration.statusCode !== 'waitlisted')
    throw STATUS_INVALID();
  if (pendingReviewTargets(ctx.db, registration).length > 1) {
    throw fail.conflict('该活动必须使用报名主链提交', 21038);
  }
  const now = ctx.now.toISOString();
  registration.statusCode = 'reject';
  registration.waitlistPosition = null;
  registration.reviewedAt = now;
  registration.reviewNote = reviewNote;
  registration.updatedAt = now;
  cancelParticipations(ctx.db, registration.id);
}

/** 按场次审核：只处理指定场次身份，保留其他场次的录取和打卡记录。 */
function reviewRegistrationSession(
  ctx: RouteContext,
  activity: MockActivity,
  registration: MockRegistration,
  sessionId: string,
  action: 'approve' | 'reject',
  body: Record<string, unknown>,
) {
  const participationIdentityId = optionalString(body, 'participationIdentityId');
  if (!participationIdentityId) throw fail.badRequest('participationIdentityId 必填');
  const expectedIdentityRevision = Number(body.expectedIdentityRevision);
  if (!Number.isInteger(expectedIdentityRevision) || expectedIdentityRevision < 1) {
    throw fail.badRequest('expectedIdentityRevision 无效');
  }
  const operationKey = optionalString(body, 'operationKey');
  if (!operationKey) throw fail.badRequest('operationKey 必填');
  const reviewNote =
    action === 'reject'
      ? requiredNote(body, 'reviewNote', '拒绝理由')
      : optionalNote(body, 'reviewNote', '审核备注');
  return withOperationKey(
    ctx,
    `session-review:${activity.id}`,
    operationKey,
    { registrationId: registration.id, sessionId, participationIdentityId, expectedIdentityRevision, action, reviewNote },
    () => {
      const db = ctx.db;
      if (!['pending', 'pass', 'waitlisted'].includes(registration.statusCode)) throw STATUS_INVALID();
      if (activity.statusCode !== 'published') {
        throw activity.statusCode === 'cancelled' || activity.statusCode === 'completed'
          ? fail.conflict('活动已取消或已完结，报名不可审批通过', 20124)
          : fail.conflict('活动未发布，不可报名、审批或提交考勤', 20126);
      }
      if (ctx.now.getTime() > Date.parse(activity.endAt)) {
        throw fail.conflict('活动已取消或已完结，报名不可审批通过', 20124);
      }
      const state = registrationSessionStates(db, registration).find(
        (candidate) => candidate.session.id === sessionId,
      );
      if (
        !state ||
        participationIdentityId !== participationIdOf(registration, sessionId) ||
        expectedIdentityRevision !== registration.revision ||
        state.statusCode !== 'pending'
      ) {
        throw STATUS_INVALID();
      }
      const now = ctx.now.toISOString();
      if (action === 'approve') {
        const member = findMember(db, registration.memberId);
        if (!member) throw fail.notFound('队员不存在', 15001);
        if (member.status !== 'ACTIVE') throw fail.conflict('队员状态非活跃，不能挂部门', 17030);
        const livePositions = activePositions(db, activity.id, sessionId);
        if (state.preference.positionIds.length === 0 && livePositions.length > 0) {
          throw fail.conflict('该活动报名必须选择活动岗位', 21035);
        }
        const targets = [
          { sessionId, positionId: null },
          ...state.preference.positionIds.map((positionId) => ({ sessionId, positionId })),
        ];
        assertQualification(db, member, activity, targets);
        assertInsurance(db, member.id, activity);
        const alreadyMember = db.participations.some(
          (participation) =>
            participation.activityId === activity.id &&
            participation.memberId === registration.memberId &&
            participation.statusCode === 'active',
        );
        let chosen: MockPosition | null | undefined;
        for (const positionId of state.preference.positionIds.length ? state.preference.positionIds : [null]) {
          const position = positionId
            ? (livePositions.find((candidate) => candidate.id === positionId) ?? null)
            : null;
          if (positionId && !position) continue;
          if (state.session.capacity !== null && sessionOccupancy(db, sessionId) >= state.session.capacity) continue;
          if (position?.capacity !== null && position?.capacity !== undefined &&
              positionOccupancy(db, position.id) >= position.capacity) continue;
          if (!alreadyMember && activity.capacity !== null &&
              placedMemberCount(db, activity.id) >= activity.capacity) continue;
          chosen = position;
          break;
        }
        if (chosen === undefined) throw fail.conflict('活动名额已满', 21032);
        createParticipation(db, registration, state.session, chosen, now);
        if (!registration.sessionId) {
          registration.sessionId = sessionId;
          registration.positionId = chosen?.id ?? null;
        }
        if (registration.sessionReview) delete registration.sessionReview[sessionId];
        registration.reviewedAt = now;
      } else {
        registration.sessionReview = { ...(registration.sessionReview ?? {}), [sessionId]: 'rejected' };
        registration.reviewNote = reviewNote;
        registration.reviewedAt = now;
      }
      reconcileSessionHeader(db, registration, now);
      return {
        registrationId: registration.id,
        sessionId,
        participationIdentityId,
        identityRevision: expectedIdentityRevision + 1,
        statusCode: action === 'approve' ? 'pass' as const : 'rejected' as const,
        reviewedAt: now,
      };
    },
  );
}

/** 释放名额后的候补递补：分配批次内同岗位候补转通过；否则先报先得队列的队首回到待审。 */
function promoteAfterCancellation(
  ctx: RouteContext,
  activity: MockActivity,
  cancelled: MockRegistration,
): void {
  const db = ctx.db;
  const now = ctx.now.toISOString();
  const freedPositionId = cancelled.positionId;
  const batch = db.allocationBatches.find(
    (candidate) =>
      candidate.activityId === activity.id &&
      candidate.statusCode === 'committed' &&
      candidate.candidates.some(
        (item) => item.registrationId === cancelled.id && item.resultCode === 'allocated',
      ),
  );
  if (batch) {
    const head = batch.candidates
      .filter(
        (candidate) =>
          candidate.resultCode === 'waitlisted' && candidate.waitlistPositionId === freedPositionId,
      )
      .sort(
        (left, right) =>
          (left.waitlistRank ?? 0) - (right.waitlistRank ?? 0) ||
          (left.participationIdentityId < right.participationIdentityId ? -1 : 1),
      )[0];
    const registration = head
      ? db.registrations.find((candidate) => candidate.id === head.registrationId && !candidate.deletedAt)
      : undefined;
    const member = findMember(db, registration?.memberId);
    const session = db.sessions.find((candidate) => candidate.id === batch.sessionId && !candidate.deletedAt);
    const position = freedPositionId
      ? db.positions.find((candidate) => candidate.id === freedPositionId && !candidate.deletedAt)
      : null;
    if (
      !head ||
      !registration ||
      !member ||
      member.status !== 'ACTIVE' ||
      !session ||
      registration.statusCode !== 'waitlisted'
    )
      return;
    // 冻结后报名又改过修订：身份 id 对不上，不递补。
    if (participationIdOf(registration, session.id) !== head.participationIdentityId) return;
    head.resultCode = 'allocated';
    head.waitlistRank = null;
    head.waitlistPositionId = null;
    registration.statusCode = 'pass';
    registration.waitlistPosition = null;
    registration.reviewedAt = now;
    registration.sessionId = session.id;
    registration.positionId = position?.id ?? null;
    registration.updatedAt = now;
    createParticipation(db, registration, session, position ?? null, now);
    return;
  }
  if (isDeferredAllocation(activity) || activity.statusCode !== 'published') return;
  const queue = db.registrations
    .filter(
      (candidate) =>
        candidate.activityId === activity.id &&
        !candidate.deletedAt &&
        candidate.statusCode === 'waitlisted' &&
        candidate.positionId === freedPositionId,
    )
    .sort(
      (left, right) =>
        (left.waitlistPosition ?? 0) - (right.waitlistPosition ?? 0) ||
        Date.parse(left.registeredAt) - Date.parse(right.registeredAt),
    );
  const head = queue[0];
  const member = findMember(db, head?.memberId);
  if (!head || !member || member.status !== 'ACTIVE') return;
  if (activity.capacity !== null && passCount(db, activity.id) >= activity.capacity) return;
  // 递补写的是 waitlisted → pending（不是 pass），仍需负责人审批。
  head.statusCode = 'pending';
  head.waitlistPosition = null;
  head.updatedAt = now;
  queue
    .slice(1)
    .sort(
      (left, right) =>
        (left.waitlistPosition ?? 0) - (right.waitlistPosition ?? 0) ||
        Date.parse(left.registeredAt) - Date.parse(right.registeredAt),
    )
    .forEach((candidate, index) => {
      candidate.waitlistPosition = index + 1;
    });
}

function cancelRegistration(
  ctx: RouteContext,
  activity: MockActivity,
  registration: MockRegistration,
  cancelReason: string | null,
): void {
  if (!['pending', 'pass', 'waitlisted'].includes(registration.statusCode)) throw STATUS_INVALID();
  // 已有考勤 / 打卡证据的报名不可取消。
  if (
    ctx.db.punchEvents.some(
      (event) => event.activityId === activity.id && event.memberId === registration.memberId,
    )
  ) {
    throw fail.conflict('报名已有考勤记录，不可取消', 21033);
  }
  const wasPass = registration.statusCode === 'pass';
  const now = ctx.now.toISOString();
  registration.statusCode = 'cancelled';
  registration.waitlistPosition = null;
  registration.cancelledAt = now;
  registration.cancelReason = cancelReason;
  registration.updatedAt = now;
  registration.revision += 1;
  registration.revisionId = `${registration.id}-r${registration.revision}`;
  cancelParticipations(ctx.db, registration.id);
  if (wasPass && activity.statusCode === 'published' && ctx.now.getTime() < Date.parse(activity.startAt))
    promoteAfterCancellation(ctx, activity, registration);
}

function reopenRegistration(ctx: RouteContext, registration: MockRegistration): void {
  if (registration.statusCode !== 'reject') throw STATUS_INVALID();
  registration.statusCode = 'pending';
  registration.reviewedAt = null;
  registration.reviewNote = null;
  registration.updatedAt = ctx.now.toISOString();
}

/** 批量：逐条独立执行，失败的不影响其他条；保持请求顺序。 */
function bulkReview(
  ctx: RouteContext,
  activity: MockActivity,
  ids: string[],
  reviewNote: string | null,
  action: 'approve' | 'reject',
): AppManagedRegistrationBulkResponseDto {
  const result: AppManagedRegistrationBulkResponseDto = { succeeded: [], failed: [] };
  for (const id of ids) {
    try {
      const registration = ctx.db.registrations.find(
        (candidate) => candidate.id === id && candidate.activityId === activity.id && !candidate.deletedAt,
      );
      if (!registration) throw fail.notFound('报名记录不存在', 21001);
      if (action === 'approve') approveRegistration(ctx, activity, registration, reviewNote);
      else rejectRegistration(ctx, registration, reviewNote ?? '批量驳回');
      result.succeeded.push(id);
    } catch (error) {
      if (!(error instanceof MockError)) throw error;
      result.failed.push({ id, code: error.code, message: error.message });
    }
  }
  return result;
}

function readBulkIds(body: Record<string, unknown>): string[] {
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > BULK_MAX)
    throw fail.badRequest(`请选择 1 至 ${BULK_MAX} 条报名`);
  if (ids.some((id) => typeof id !== 'string' || id.length === 0) || new Set(ids).size !== ids.length) {
    throw fail.badRequest('报名 id 列表不合法');
  }
  return ids as string[];
}

// ───────────────────────── 邀请 / 访客 ─────────────────────────

function toInvitationDto(invitation: MockInvitation, now: Date): AppActivityInvitationDto {
  return {
    invitationId: invitation.invitationId,
    activityId: invitation.activityId,
    memberId: invitation.memberId,
    sessionId: toNullable(invitation.sessionId),
    positionId: toNullable(invitation.positionId),
    scope: invitation.scope,
    // 过期的 pending 在读侧投影为 expired（不落库）。
    status:
      invitation.status === 'pending' && Date.parse(invitation.expiresAt) <= now.getTime()
        ? 'expired'
        : invitation.status,
    expiresAt: invitation.expiresAt,
    respondedAt: toNullable(invitation.respondedAt),
    revokedAt: toNullable(invitation.revokedAt),
    createdAt: invitation.createdAt,
  };
}

function toVisitorDto(visitor: MockVisitor): AppActivityVisitorDto {
  return {
    visitorId: visitor.visitorId,
    activityId: visitor.activityId,
    sessionId: visitor.sessionId,
    name: visitor.name,
    organization: toNullable(visitor.organization),
    invitedByMemberId: toNullable(visitor.invitedByMemberId),
    note: toNullable(visitor.note),
    createdAt: visitor.createdAt,
  };
}

// ───────────────────────── 分配批次 ─────────────────────────

function findBatch(db: MockDb, activityId: string, batchId: string): MockAllocationBatch {
  const batch = db.allocationBatches.find(
    (candidate) => candidate.batchId === batchId && candidate.activityId === activityId,
  );
  if (!batch) throw RECONCILE_FAILED('分配批次不存在');
  return batch;
}

function assertDeferredMode(activity: MockActivity): void {
  if (!isDeferredAllocation(activity)) throw fail.conflict('录取方式已变化，请核对上次的录取结果', 20152);
}

function assertHistoricalModes(db: MockDb, activity: MockActivity): void {
  if (
    db.allocationBatches.some(
      (batch) => batch.activityId === activity.id && batch.modeCode !== activity.allocationModeCode,
    )
  ) {
    throw fail.conflict('录取方式已变化，请核对上次的录取结果', 20152);
  }
}

function assertTargetShape(
  db: MockDb,
  activity: MockActivity,
  sessionId: string,
  positionId: string | null,
): void {
  const session = db.sessions.find(
    (candidate) =>
      candidate.id === sessionId &&
      candidate.activityId === activity.id &&
      !candidate.deletedAt &&
      candidate.statusCode === 'scheduled',
  );
  if (!session) throw RECONCILE_FAILED('所选场次不可用于分配');
  if (
    positionId !== null &&
    !db.positions.some(
      (position) =>
        position.id === positionId &&
        position.activityId === activity.id &&
        position.sessionId === sessionId &&
        !position.deletedAt,
    )
  ) {
    throw RECONCILE_FAILED('所选岗位不可用于分配');
  }
}

/** 候选来源：该场次已通过但尚未落位的报名（岗位级批次还要有该岗位志愿）。 */
function candidateSources(
  db: MockDb,
  activity: MockActivity,
  sessionId: string,
  positionId: string | null,
): MockRegistration[] {
  return db.registrations.filter(
    (registration) =>
      registration.activityId === activity.id &&
      !registration.deletedAt &&
      registration.statusCode === 'pass' &&
      registration.preferences.some(
        (preference) =>
          preference.sessionId === sessionId &&
          (positionId === null || preference.positionIds.includes(positionId)),
      ) &&
      !db.participations.some(
        (participation) =>
          participation.registrationId === registration.id &&
          participation.sessionId === sessionId &&
          participation.statusCode === 'active',
      ),
  );
}

/** 冻结资格结论与分数：资格排序给分（100 − warn 扣分），抽签不给分。 */
function freezeQualification(
  db: MockDb,
  activity: MockActivity,
  registration: MockRegistration,
  sessionId: string,
  positionId: string | null,
): { resultCode: MockAllocationCandidate['qualificationResultCode']; score: string | null } {
  const member = findMember(db, registration.memberId);
  const qualification = member
    ? evaluateQualification(db, member, activity, { sessionId, positionId })
    : { resultCode: 'fail' as const, unmetRules: [] };
  if (activity.allocationModeCode !== 'qualification_rank' || qualification.resultCode === 'fail') {
    return { resultCode: qualification.resultCode, score: null };
  }
  const penalty = qualification.unmetRules
    .filter((rule) => rule.resultCode === 'warn')
    .reduce((sum, rule) => sum + (rule.warnScore ?? 0), 0);
  return { resultCode: qualification.resultCode, score: Math.max(0, 100 - penalty).toFixed(4) };
}

/** 批次内某报名在每个志愿场次上的身份状态（用于回写报名头）。 */
function identityStatuses(
  db: MockDb,
  registration: MockRegistration,
): ('pass' | 'pending' | 'waitlisted' | 'not_selected')[] {
  return registration.preferences.map((preference) => {
    if (
      db.participations.some(
        (participation) =>
          participation.registrationId === registration.id &&
          participation.sessionId === preference.sessionId &&
          participation.statusCode === 'active',
      )
    ) {
      return 'pass';
    }
    for (const batch of db.allocationBatches) {
      if (
        batch.activityId !== registration.activityId ||
        batch.statusCode !== 'committed' ||
        batch.sessionId !== preference.sessionId
      )
        continue;
      const candidate = batch.candidates.find((item) => item.registrationId === registration.id);
      if (candidate?.resultCode === 'waitlisted') return 'waitlisted';
      if (candidate?.resultCode === 'not_selected' || candidate?.resultCode === 'allocated')
        return candidate.resultCode === 'allocated' ? 'pass' : 'not_selected';
    }
    return 'pending';
  });
}

/** 按各场次身份状态回写报名头：任一通过→通过；否则任一待落位→待审；否则任一候补→候补；全未入选→未通过。 */
function reconcileHeader(db: MockDb, registration: MockRegistration, now: string): void {
  const statuses = identityStatuses(db, registration);
  const placed = db.participations.find(
    (participation) =>
      participation.registrationId === registration.id && participation.statusCode === 'active',
  );
  if (statuses.includes('pass')) {
    registration.statusCode = 'pass';
    registration.waitlistPosition = null;
    registration.reviewedAt = registration.reviewedAt ?? now;
    registration.sessionId = placed?.sessionId ?? registration.sessionId;
    registration.positionId = placed?.positionId ?? registration.positionId;
  } else if (statuses.includes('pending')) {
    registration.statusCode = 'pending';
    registration.waitlistPosition = null;
    registration.reviewedAt = null;
    registration.reviewNote = null;
    registration.sessionId = null;
    registration.positionId = null;
  } else if (statuses.includes('waitlisted')) {
    registration.statusCode = 'waitlisted';
    const ranks = db.allocationBatches
      .filter((batch) => batch.activityId === registration.activityId && batch.statusCode === 'committed')
      .flatMap((batch) =>
        batch.candidates
          .filter(
            (candidate) =>
              candidate.registrationId === registration.id && candidate.resultCode === 'waitlisted',
          )
          .map((candidate) => candidate.waitlistRank),
      )
      .filter((rank): rank is number => rank !== null);
    registration.waitlistPosition = ranks.length > 0 ? Math.min(...ranks) : null;
    registration.sessionId = null;
    registration.positionId = null;
  } else {
    registration.statusCode = 'reject';
    registration.waitlistPosition = null;
    registration.reviewedAt = now;
    registration.reviewNote = '本轮分配未入选';
    registration.sessionId = null;
    registration.positionId = null;
  }
  registration.updatedAt = now;
}

function toBatchDto(batch: MockAllocationBatch, receiptStatus?: 'preparing'): AppActivityAllocationBatchDto {
  const isPrepareReceipt = receiptStatus === 'preparing';
  const statusCode = receiptStatus ?? batch.statusCode;
  const candidates: AppActivityAllocationCandidateDto[] = [...batch.candidates]
    .sort((left, right) =>
      left.participationIdentityId < right.participationIdentityId
        ? -1
        : left.participationIdentityId > right.participationIdentityId
          ? 1
          : 0,
    )
    .map((candidate) => ({
      participationIdentityId: candidate.participationIdentityId,
      registrationId: candidate.registrationId,
      acceptedAt: candidate.acceptedAt,
      qualificationScore: candidate.qualificationScore,
      qualificationResultCode: candidate.qualificationResultCode,
      lotteryOrder: isPrepareReceipt ? null : candidate.lotteryOrder,
      resultCode: isPrepareReceipt ? null : candidate.resultCode,
      waitlistRank: isPrepareReceipt ? null : candidate.waitlistRank,
      waitlistPositionId: isPrepareReceipt ? null : candidate.waitlistPositionId,
    }));
  return {
    batchId: batch.batchId,
    activityId: batch.activityId,
    sessionId: batch.sessionId,
    positionId: batch.positionId,
    modeCode: batch.modeCode,
    statusCode,
    algorithmVersionCode: batch.algorithmVersionCode,
    randomSeedReveal: statusCode === 'committed' ? batch.randomSeedReveal : null,
    committedAt: isPrepareReceipt ? null : batch.committedAt,
    voidReason: statusCode === 'voided' ? batch.voidReason : null,
    voidedAt: statusCode === 'voided' ? batch.voidedAt : null,
    candidates,
  };
}

function toAllocationReceipt(
  commandCode: AppActivityAllocationCommandReceiptDto['commandCode'],
  batch: MockAllocationBatch,
): AppActivityAllocationCommandReceiptDto {
  const dto = toBatchDto(batch, commandCode === 'prepare' ? 'preparing' : undefined);
  return {
    commandCode,
    responseHash: hash(
      'allocation-command-response-v1',
      batch.activityId,
      batch.batchId,
      commandCode,
      dto.statusCode,
    ),
    batch: dto,
  };
}

/** 抽签种子：可复现（活动 + 批次 + 算法版本），提交时公开。 */
function lotterySeedOf(batch: MockAllocationBatch): string {
  return hash('allocation-lottery-seed', batch.activityId, batch.batchId, batch.algorithmVersionCode);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

// ───────────────────────── 路由 ─────────────────────────

export const managedPeopleRoutes: RouteDef[] = [
  route('GET', `${PREFIX}/registration-member-options`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const participants = new Set(
      ctx.db.registrations.filter((row) => row.activityId === activity.id && row.statusCode === 'pass')
        .map((row) => row.memberId),
    );
    const rows = ctx.db.members
      .filter((member) => member.status === 'ACTIVE' && (
        participants.has(member.id) || member.organizationIds.includes(activity.organizationId)
      ))
      .sort((a, b) => compareText(a.memberNo, b.memberNo) || compareText(a.id, b.id))
      .map((member) => ({ id: member.id, label: managedMemberLabel(member) }));
    return pageOf(rows, ctx.query);
  }),

  // ── 报名与审核 ──
  route('GET', `${PREFIX}/registrations`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const statusCode = qStr(ctx.query, 'statusCode');
    const reviewPendingOnly =
      ctx.query.reviewPendingOnly === true || qStr(ctx.query, 'reviewPendingOnly') === 'true';
    const items = ctx.db.registrations
      .filter((registration) => registration.activityId === activity.id && !registration.deletedAt)
      .filter((registration) => !statusCode || registration.statusCode === statusCode)
      .sort(
        (left, right) =>
          Date.parse(right.createdAt) - Date.parse(left.createdAt) || compareText(right.id, left.id),
      );
    return pageOf(
      items
        .map((registration) => toRegistrationListItem(ctx.db, registration))
        .filter((item) => !reviewPendingOnly || (item.reviewTargets?.length ?? 0) > 0),
      ctx.query,
    );
  }),

  route('PATCH', `${PREFIX}/registrations/bulk-approve`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const ids = readBulkIds(ctx.body);
    const reviewNote = optionalNote(ctx.body, 'reviewNote', '审核备注');
    return bulkReview(ctx, activity, ids, reviewNote, 'approve');
  }),

  route('PATCH', `${PREFIX}/registrations/bulk-reject`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const ids = readBulkIds(ctx.body);
    const reviewNote = optionalNote(ctx.body, 'reviewNote', '拒绝理由');
    return bulkReview(ctx, activity, ids, reviewNote, 'reject');
  }),

  route('PATCH', `${PREFIX}/registrations/:registrationId/sessions/:sessionId/approve`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const registration = findRegistration(ctx, activity);
    return reviewRegistrationSession(ctx, activity, registration, ctx.params.sessionId, 'approve', ctx.body);
  }),

  route('PATCH', `${PREFIX}/registrations/:registrationId/sessions/:sessionId/reject`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const registration = findRegistration(ctx, activity);
    return reviewRegistrationSession(ctx, activity, registration, ctx.params.sessionId, 'reject', ctx.body);
  }),

  route('PATCH', `${PREFIX}/registrations/:registrationId/approve`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const registration = findRegistration(ctx, activity);
    approveRegistration(ctx, activity, registration, optionalNote(ctx.body, 'reviewNote', '审核备注'));
    return toRegistrationDto(registration);
  }),

  route('PATCH', `${PREFIX}/registrations/:registrationId/reject`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const registration = findRegistration(ctx, activity);
    rejectRegistration(ctx, registration, requiredNote(ctx.body, 'reviewNote', '拒绝理由'));
    return toRegistrationDto(registration);
  }),

  route('PATCH', `${PREFIX}/registrations/:registrationId/cancel`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const registration = findRegistration(ctx, activity);
    cancelRegistration(ctx, activity, registration, optionalNote(ctx.body, 'cancelReason', '取消原因'));
    return toRegistrationDto(registration);
  }),

  route('POST', `${PREFIX}/registrations/:registrationId/reopen`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const registration = findRegistration(ctx, activity);
    reopenRegistration(ctx, registration);
    return toRegistrationDto(registration);
  }),

  // ── 邀请 ──
  route('GET', `${PREFIX}/invitations`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const items = ctx.db.invitations
      .filter((invitation) => invitation.activityId === activity.id)
      .sort(
        (left, right) =>
          Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
          compareText(right.invitationId, left.invitationId),
      );
    return pageOf(
      items.map((invitation) => toInvitationDto(invitation, ctx.now)),
      ctx.query,
    );
  }),

  route('POST', `${PREFIX}/invitations`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const memberId = optionalString(ctx.body, 'memberId');
    if (!memberId) throw fail.badRequest('请选择受邀队员');
    const sessionId = optionalString(ctx.body, 'sessionId');
    const positionId = optionalString(ctx.body, 'positionId');
    const expiresAt = typeof ctx.body.expiresAt === 'string' ? ctx.body.expiresAt : '';
    const expiresAtMs = Date.parse(expiresAt);
    if (!expiresAt || Number.isNaN(expiresAtMs) || expiresAtMs <= ctx.now.getTime())
      throw fail.badRequest('邀请过期时间必须晚于当前时间');
    if (positionId && !sessionId) throw fail.badRequest('指定岗位时必须同时指定场次');

    const member = findMember(ctx.db, memberId);
    if (!member) throw fail.notFound('队员不存在', 15001);
    if (member.status !== 'ACTIVE') throw fail.conflict('队员状态非活跃，不能挂部门', 17030);
    if (sessionId) {
      const session = ctx.db.sessions.find(
        (candidate) =>
          candidate.id === sessionId &&
          candidate.activityId === activity.id &&
          !candidate.deletedAt &&
          candidate.statusCode !== 'cancelled',
      );
      if (!session) throw fail.notFound('活动邀请不存在', 20148);
    }
    if (positionId) {
      const position = ctx.db.positions.find(
        (candidate) =>
          candidate.id === positionId &&
          candidate.activityId === activity.id &&
          candidate.sessionId === sessionId &&
          !candidate.deletedAt,
      );
      if (!position) throw fail.notFound('活动邀请不存在', 20148);
    }

    // 同一活动、同一队员、同一场次范围只允许一条未过期的待处理邀请；过期的顺手置为 expired。
    const pending = ctx.db.invitations.filter(
      (invitation) =>
        invitation.activityId === activity.id &&
        invitation.memberId === memberId &&
        invitation.sessionId === sessionId &&
        invitation.status === 'pending',
    );
    for (const invitation of pending) {
      if (Date.parse(invitation.expiresAt) <= ctx.now.getTime()) invitation.status = 'expired';
    }
    if (pending.some((invitation) => invitation.status === 'pending'))
      throw fail.conflict('该活动范围内已有未过期的待处理邀请', 20150);

    const created: MockInvitation = {
      invitationId: ctx.id('inv'),
      activityId: activity.id,
      memberId,
      sessionId,
      positionId,
      scope: positionId ? 'position' : sessionId ? 'session' : 'activity',
      status: 'pending',
      expiresAt: new Date(expiresAtMs).toISOString(),
      respondedAt: null,
      revokedAt: null,
      createdAt: ctx.now.toISOString(),
    };
    ctx.db.invitations.push(created);
    return toInvitationDto(created, ctx.now);
  }),

  route('POST', `${PREFIX}/invitations/:invitationId/revoke`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const reason = optionalString(ctx.body, 'reason');
    if (!reason) throw fail.badRequest('请填写撤回原因');
    const invitation = ctx.db.invitations.find(
      (candidate) =>
        candidate.invitationId === ctx.params.invitationId && candidate.activityId === activity.id,
    );
    if (!invitation) throw fail.notFound('活动邀请不存在', 20148);
    if (invitation.status !== 'pending' || Date.parse(invitation.expiresAt) <= ctx.now.getTime()) {
      throw fail.conflict('活动邀请当前状态不允许此操作', 20149);
    }
    invitation.status = 'revoked';
    invitation.revokedAt = ctx.now.toISOString();
    return toInvitationDto(invitation, ctx.now);
  }),

  // ── 访客 ──
  route('GET', `${PREFIX}/visitors`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const items = ctx.db.visitors
      .filter((visitor) => visitor.activityId === activity.id)
      .sort(
        (left, right) =>
          Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
          compareText(right.visitorId, left.visitorId),
      );
    return pageOf(
      items.map((visitor) => toVisitorDto(visitor)),
      ctx.query,
    );
  }),

  route('POST', `${PREFIX}/visitors`, (ctx) => {
    const { activity, member } = managedActivity(ctx);
    const sessionId = optionalString(ctx.body, 'sessionId');
    if (!sessionId) throw fail.badRequest('请选择场次');
    const name = optionalString(ctx.body, 'name');
    if (!name) throw fail.badRequest('请填写访客姓名');
    const organization = optionalString(ctx.body, 'organization');
    const invitedByMemberId = optionalString(ctx.body, 'invitedByMemberId');
    const note = optionalString(ctx.body, 'note');

    const session = ctx.db.sessions.find(
      (candidate) =>
        candidate.id === sessionId && candidate.activityId === activity.id && !candidate.deletedAt,
    );
    if (!session) throw fail.badRequest('所选场次无效');
    const key = ctx.body.operationKey;
    if (typeof key !== 'string' || !key.trim() || key.length > 128) throw fail.badRequest('请重新登记');
    const confirmed = ctx.body.confirmDuplicate;
    if (confirmed != null && typeof confirmed !== 'boolean') throw fail.badRequest('请核实访客');
    return withOperationKey(
      ctx,
      `visitor-create:${activity.id}:${member.id}`,
      key,
      { sessionId, name, organization, invitedByMemberId, note },
      () => {
        if (invitedByMemberId && !findMember(ctx.db, invitedByMemberId)) throw fail.notFound('队员不存在', 15001);
        if (
          confirmed !== true &&
          ctx.db.visitors.some((row) =>
            row.activityId === activity.id && row.sessionId === sessionId &&
            row.name === name && row.organization === organization,
          )
        ) throw fail.conflict('本场已有同名、同单位的访客，请核实是否为另一人', 21042);
        const visitor: MockVisitor = {
          visitorId: ctx.id('vis'),
          activityId: activity.id,
          sessionId,
          name,
          organization,
          invitedByMemberId,
          note,
          createdAt: ctx.now.toISOString(),
        };
        ctx.db.visitors.push(visitor);
        return toVisitorDto(visitor);
      },
      21043,
    );
  }),

  // ── 分配批次 ──
  route('POST', `${PREFIX}/allocation-batches`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const sessionId = optionalString(ctx.body, 'sessionId');
    if (!sessionId) throw fail.badRequest('请选择场次');
    const positionId = optionalString(ctx.body, 'positionId');
    return withOperationKey(
      ctx,
      `alloc-prepare:${activity.id}`,
      ctx.body.operationKey,
      { sessionId, positionId },
      () => {
        assertDeferredMode(activity);
        // 报名截止之后才冻结候选；截止前候选还会变。
        if (
          !activity.registrationDeadline ||
          ctx.now.getTime() <= Date.parse(activity.registrationDeadline)
        ) {
          throw fail.conflict('报名尚未截止，暂不可冻结分配批次', 20123);
        }
        assertHistoricalModes(ctx.db, activity);
        assertTargetShape(ctx.db, activity, sessionId, positionId);
        if (
          ctx.db.allocationBatches.some(
            (batch) =>
              batch.activityId === activity.id &&
              batch.sessionId === sessionId &&
              batch.positionId === positionId &&
              batch.statusCode !== 'voided',
          )
        ) {
          throw RECONCILE_FAILED('该场次岗位已有未作废的分配批次');
        }
        const candidates: MockAllocationCandidate[] = candidateSources(
          ctx.db,
          activity,
          sessionId,
          positionId,
        ).map((registration) => {
          const frozen = freezeQualification(ctx.db, activity, registration, sessionId, positionId);
          return {
            participationIdentityId: participationIdOf(registration, sessionId),
            registrationId: registration.id,
            acceptedAt: registration.registeredAt,
            qualificationScore: frozen.score,
            qualificationResultCode: frozen.resultCode,
            lotteryOrder: null,
            resultCode: null,
            waitlistRank: null,
            waitlistPositionId: null,
          };
        });
        const batch: MockAllocationBatch = {
          batchId: ctx.id('alloc'),
          activityId: activity.id,
          sessionId,
          positionId,
          modeCode: activity.allocationModeCode === 'lottery' ? 'lottery' : 'qualification_rank',
          statusCode: 'preparing',
          algorithmVersionCode: ALLOCATION_ALGORITHM_VERSION,
          randomSeedReveal: null,
          committedAt: null,
          voidReason: null,
          voidedAt: null,
          candidates,
          createdAt: ctx.now.toISOString(),
        };
        ctx.db.allocationBatches.push(batch);
        return toAllocationReceipt('prepare', batch);
      },
    );
  }),

  route('GET', `${PREFIX}/allocation-batches/:batchId`, (ctx) => {
    const { activity } = managedActivity(ctx);
    return toBatchDto(findBatch(ctx.db, activity.id, ctx.params.batchId));
  }),

  route('POST', `${PREFIX}/allocation-batches/:batchId/commit`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const batchId = ctx.params.batchId;
    return withOperationKey(ctx, `alloc-commit:${activity.id}`, ctx.body.operationKey, { batchId }, () => {
      assertDeferredMode(activity);
      assertHistoricalModes(ctx.db, activity);
      const db = ctx.db;
      const batch = findBatch(db, activity.id, batchId);
      if (
        batch.statusCode !== 'preparing' ||
        batch.modeCode !== activity.allocationModeCode ||
        batch.algorithmVersionCode !== ALLOCATION_ALGORITHM_VERSION
      ) {
        throw RECONCILE_FAILED();
      }
      assertTargetShape(db, activity, batch.sessionId, batch.positionId);
      const session = db.sessions.find((candidate) => candidate.id === batch.sessionId)!;

      // 冻结后事实必须原样：报名仍是通过且未落位、身份 id 未变、资格结论与分数未变。
      const checked = batch.candidates.map((candidate) => {
        const registration = db.registrations.find(
          (item) =>
            item.id === candidate.registrationId && item.activityId === activity.id && !item.deletedAt,
        );
        if (
          !registration ||
          registration.statusCode !== 'pass' ||
          participationIdOf(registration, batch.sessionId) !== candidate.participationIdentityId ||
          db.participations.some(
            (participation) =>
              participation.registrationId === registration.id &&
              participation.sessionId === batch.sessionId &&
              participation.statusCode === 'active',
          )
        ) {
          throw RECONCILE_FAILED();
        }
        const frozen = freezeQualification(db, activity, registration, batch.sessionId, batch.positionId);
        if (
          frozen.resultCode !== candidate.qualificationResultCode ||
          frozen.score !== candidate.qualificationScore
        )
          throw RECONCILE_FAILED();
        return { candidate, registration };
      });

      const eligible = checked.filter((item) => item.candidate.qualificationResultCode !== 'fail');
      const notSelected = checked.filter((item) => item.candidate.qualificationResultCode === 'fail');
      const byIdentity = (
        left: { candidate: MockAllocationCandidate },
        right: { candidate: MockAllocationCandidate },
      ) => compareText(left.candidate.participationIdentityId, right.candidate.participationIdentityId);
      let order: typeof eligible;
      let seed: string | null = null;
      if (batch.modeCode === 'qualification_rank') {
        order = [...eligible].sort(
          (left, right) =>
            Number(right.candidate.qualificationScore ?? 0) -
              Number(left.candidate.qualificationScore ?? 0) ||
            Date.parse(left.candidate.acceptedAt) - Date.parse(right.candidate.acceptedAt) ||
            byIdentity(left, right),
        );
      } else {
        seed = lotterySeedOf(batch);
        order = [...eligible].sort(
          (left, right) =>
            compareText(
              hash(seed!, left.candidate.participationIdentityId),
              hash(seed!, right.candidate.participationIdentityId),
            ) || byIdentity(left, right),
        );
        order.forEach((item, index) => {
          item.candidate.lotteryOrder = index + 1;
        });
      }

      const now = ctx.now.toISOString();
      const nextRankByPosition = new Map<string, number>();
      const touched = new Set<MockRegistration>();
      for (const { candidate, registration } of order) {
        const preference = registration.preferences.find((item) => item.sessionId === batch.sessionId)!;
        const positionIds = batch.positionId
          ? [batch.positionId]
          : preference.positionIds.length > 0
            ? preference.positionIds
            : [null];
        let chosen: MockPosition | null | undefined;
        for (const positionId of positionIds) {
          const position = positionId
            ? (db.positions.find((item) => item.id === positionId && !item.deletedAt) ?? null)
            : null;
          if (positionId && !position) continue;
          if (hasRoom(db, activity, session, position, false)) {
            chosen = position;
            break;
          }
        }
        if (chosen === undefined) {
          const waitlistPositionId = positionIds[0] ?? null;
          if (waitlistPositionId === null) throw RECONCILE_FAILED();
          const rank = nextRankByPosition.get(waitlistPositionId) ?? 1;
          nextRankByPosition.set(waitlistPositionId, rank + 1);
          candidate.resultCode = 'waitlisted';
          candidate.waitlistRank = rank;
          candidate.waitlistPositionId = waitlistPositionId;
        } else {
          candidate.resultCode = 'allocated';
          candidate.waitlistRank = null;
          candidate.waitlistPositionId = null;
          createParticipation(db, registration, session, chosen, now);
        }
        touched.add(registration);
      }
      for (const { candidate, registration } of notSelected) {
        candidate.resultCode = 'not_selected';
        candidate.waitlistRank = null;
        candidate.waitlistPositionId = null;
        touched.add(registration);
      }
      // 批次先转已提交，报名头才能按本批次的结果回写。
      batch.statusCode = 'committed';
      batch.committedAt = now;
      if (seed !== null) batch.randomSeedReveal = seed;
      for (const registration of touched) reconcileHeader(db, registration, now);
      return toAllocationReceipt('commit', batch);
    });
  }),

  route('POST', `${PREFIX}/allocation-batches/:batchId/void`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const batchId = ctx.params.batchId;
    const reason = optionalString(ctx.body, 'reason');
    if (!reason) throw fail.badRequest('请填写作废原因');
    if (reason.length > NOTE_MAX) throw fail.badRequest(`作废原因不超过 ${NOTE_MAX} 字`);
    return withOperationKey(
      ctx,
      `alloc-void:${activity.id}`,
      ctx.body.operationKey,
      { batchId, reason },
      () => {
        assertDeferredMode(activity);
        assertHistoricalModes(ctx.db, activity);
        const db = ctx.db;
        const batch = findBatch(db, activity.id, batchId);
        if (batch.modeCode !== activity.allocationModeCode || batch.statusCode === 'voided')
          throw RECONCILE_FAILED();
        const now = ctx.now.toISOString();
        if (batch.statusCode === 'committed') {
          // 已提交批次：现况必须与提交时逐条一致（已落位的有身份且未考勤；候补 / 未入选的没有身份）。
          const touched: MockRegistration[] = [];
          for (const candidate of batch.candidates) {
            const registration = db.registrations.find(
              (item) =>
                item.id === candidate.registrationId && item.activityId === activity.id && !item.deletedAt,
            );
            if (!registration) throw RECONCILE_FAILED();
            const participation = db.participations.find(
              (item) => item.id === candidate.participationIdentityId && item.statusCode === 'active',
            );
            if (candidate.resultCode === 'allocated') {
              if (
                !participation ||
                participation.sessionId !== batch.sessionId ||
                (batch.positionId !== null && participation.positionId !== batch.positionId) ||
                db.punchEvents.some((event) => event.participationIdentityId === participation.id)
              ) {
                throw RECONCILE_FAILED('批次结果已被后续操作改变，无法作废');
              }
            } else if (participation) {
              throw RECONCILE_FAILED('批次结果已被后续操作改变，无法作废');
            }
            touched.push(registration);
          }
          for (const candidate of batch.candidates) {
            const participation = db.participations.find(
              (item) => item.id === candidate.participationIdentityId && item.statusCode === 'active',
            );
            if (participation) participation.statusCode = 'cancelled';
            candidate.resultCode = null;
            candidate.waitlistRank = null;
            candidate.waitlistPositionId = null;
            candidate.lotteryOrder = null;
          }
          // 身份全部回到待落位，报名头按各场次身份重算（通常回到待审，需要重新审批）。
          for (const registration of touched) reconcileHeader(db, registration, now);
        }
        batch.statusCode = 'voided';
        batch.voidReason = reason;
        batch.voidedAt = now;
        return toAllocationReceipt('void', batch);
      },
    );
  }),

  // ── 现场补录 ──
  route('POST', `${PREFIX}/onsite-participations`, (ctx) => {
    const { activity } = managedActivity(ctx);
    const memberId = optionalString(ctx.body, 'memberId');
    if (!memberId) throw fail.badRequest('请选择队员');
    const sessionId = optionalString(ctx.body, 'sessionId');
    if (!sessionId) throw fail.badRequest('请选择场次');
    const positionId = optionalString(ctx.body, 'positionId');
    const reason = optionalString(ctx.body, 'reason');
    if (!reason) throw fail.badRequest('请填写现场参加原因');
    if (reason.length > NOTE_MAX) throw fail.badRequest(`现场参加原因不超过 ${NOTE_MAX} 字`);

    return withOperationKey(
      ctx,
      `onsite:${activity.id}`,
      ctx.body.operationKey,
      { memberId, sessionId, positionId, reason },
      () => {
        const db = ctx.db;
        if (!['published', 'terminated'].includes(activity.statusCode))
          throw fail.conflict(activity.statusCode === 'completed' ? '活动已完结，不能再补录到场队员。'
            : activity.statusCode === 'cancelled' ? '活动已取消，不能再补录到场队员。' : '活动尚未发布，不能补录到场队员。', 20126);
        if (attendanceFinal(db, activity.id)) throw fail.conflict('结算已送审、入账或关账，不能再补录到场队员。', 21030);
        if (attendanceFrozen(db, activity.id)) throw fail.conflict('考勤已锁定，不能再补录到场队员。请联系活动负责人核对。', 21030);
        const session = db.sessions.find(
          (candidate) =>
            candidate.id === sessionId &&
            candidate.activityId === activity.id &&
            !candidate.deletedAt &&
            candidate.statusCode === 'scheduled',
        );
        if (!session) throw fail.badRequest('所选场次不存在或已取消，请刷新后重新选择。');
        const timing = onsiteTiming(activity, session, ctx.now);
        if (timing === 'invalid_period') throw fail.badRequest('本场次时间与活动时间不重叠，请先核对活动和场次的起止时间。');
        if (timing === 'not_held') throw fail.conflict('无法确认本场次在活动中止前已开始，不能补录。请核对场次和中止时间。', 21030);
        const livePositions = activePositions(db, activity.id, session.id);
        if (livePositions.length > 0 && !positionId) throw fail.conflict('该活动报名必须选择活动岗位', 21035);
        const position = positionId
          ? (livePositions.find((candidate) => candidate.id === positionId) ?? null)
          : null;
        if (positionId && !position) throw fail.badRequest('所选岗位不属于本场次或已删除，请重新选择。');
        if (timing === 'live' && db.registrationForms[activity.id]?.fields.length)
          throw fail.conflict('这场活动有报名表，请让队员本人填写。已到场但未报名的队员，可在本场次结束后补录。', 21039);

        const member = findMember(db, memberId);
        if (!member) throw fail.notFound('队员不存在', 15001);
        if (member.status !== 'ACTIVE') throw fail.conflict('这位队员已停用，不能补录。请先核对队员状态。', 17030);
        assertGender(activity.genderRequirementCode, member);
        if (position) assertGender(position.genderRequirementCode, member);
        assertQualification(db, member, activity, [{ sessionId, positionId }]);
        assertInsurance(db, member.id, activity);

        const header = db.registrations
          .filter(
            (registration) =>
              registration.activityId === activity.id &&
              registration.memberId === memberId &&
              !registration.deletedAt,
          )
          .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0];
        const active = db.participations.filter((p) =>
          p.activityId === activity.id && p.memberId === memberId && p.statusCode === 'active');
        if (active.some((p) => p.sessionId === sessionId))
          throw fail.conflict('这位队员已在本场次的参加名单中，无需重复补录。', 21030);
        if (header?.statusCode === 'pass' && !active.length) throw STATUS_INVALID();
        // 同一人跨场次只占一个活动名额，本场和岗位容量仍需检查。
        if (!hasRoom(db, activity, session, position, false, !!active.length)) throw fail.conflict('活动名额已满', 21032);

        const now = ctx.now.toISOString();
        let registration = header;
        if (!registration) {
          const id = ctx.id('reg');
          registration = {
            id,
            activityId: activity.id,
            memberId,
            statusCode: 'pass',
            waitlistPosition: null,
            registeredAt: now,
            reviewedAt: now,
            reviewNote: reason,
            cancelledAt: null,
            cancelReason: null,
            extras: null,
            formVersion: null,
            answers: [],
            preferences: [],
            sessionId,
            positionId: position?.id ?? null,
            sourceCode: 'onsite',
            revision: 1,
            revisionId: `${id}-r1`,
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          };
          db.registrations.push(registration);
        } else {
          // 仅保留其他有效场次共用的原答卷。补录不继承已取消或拒绝的表单。
          const keepForm = active.length > 0 ||
            (['pending', 'waitlisted'].includes(registration.statusCode) &&
              registration.preferences.some((item) => item.sessionId !== sessionId));
          if (!keepForm) {
            registration.formVersion = null;
            registration.answers = [];
          }
          registration.statusCode = 'pass';
          registration.waitlistPosition = null;
          registration.reviewedAt = now;
          registration.reviewNote = reason;
          registration.cancelledAt = null;
          registration.cancelReason = null;
          registration.sessionId = sessionId;
          registration.positionId = position?.id ?? null;
          registration.sourceCode = 'onsite';
          registration.revision += 1;
          registration.revisionId = `${registration.id}-r${registration.revision}`;
          registration.updatedAt = now;
        }
        const participation = createParticipation(db, registration, session, position, now);
        participation.requiresAttendanceTimes = timing === 'post_end';
        const receipt: AppManagedActivityOnsiteParticipationReceiptDto = {
          registrationId: registration.id,
          registrationRevisionId: registration.revisionId,
          participationIdentityId: participation.id,
          participationRevisionId: `${participation.id}-r1`,
          statusCode: 'pass',
          sourceCode: 'onsite',
          positionId: position?.id ?? null,
          approvedAt: now,
        };
        return receipt;
      },
    );
  }),
];

export const managedPeopleRawRoutes: RawRouteDef[] = [];
