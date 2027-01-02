import type {
  AppActivityDetailDto,
  AppActivityDetailSessionDto,
  AppActivityDetailSessionPositionDto,
  AppActivityDirectoryListItemDto,
  AppActivityPositionDto,
  AppAvailableActivityListItemDto,
  AppManagedRegistrationFormDto,
  AppMyActivityListItemDto,
  AppMyRegistrationDto,
  AppMyRegistrationListItemDto,
  AppRegistrationFormDto,
} from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import { activePositions, activeRegistrations, activeSessions, isFormalMember, organizationName } from '../kit';
import { evaluateQualification } from './qualification';
import type { MockActivity, MockDb, MockMember, MockRegistration, MockRegistrationForm } from '../types';

export function phaseOf(activity: MockActivity, now: Date): 'upcoming' | 'ongoing' | 'ended' {
  const t = now.getTime();
  if (t < Date.parse(activity.startAt)) return 'upcoming';
  if (t > Date.parse(activity.endAt)) return 'ended';
  return 'ongoing';
}

export function passCount(db: MockDb, activityId: string): number {
  return activeRegistrations(db, activityId).filter((registration) => registration.statusCode === 'pass').length;
}

/** 本人在某活动上最新一条有效报名（pending / pass / waitlisted 优先）。 */
export function myActiveRegistration(db: MockDb, activityId: string, memberId: string): MockRegistration | undefined {
  const mine = activeRegistrations(db, activityId)
    .filter((registration) => registration.memberId === memberId)
    .sort((a, b) => Date.parse(b.registeredAt) - Date.parse(a.registeredAt));
  return mine.find((registration) => ['pending', 'pass', 'waitlisted'].includes(registration.statusCode)) ?? mine[0];
}

/** 报名时间闸：未过报名截止、未结束。 */
export function registerableByTime(activity: MockActivity, now: Date): boolean {
  if (activity.registrationDeadline && now.getTime() > Date.parse(activity.registrationDeadline)) return false;
  return now.getTime() <= Date.parse(activity.endAt);
}

/** 本人自助报名：已发布 + 公开报名 + 时间闸（与后端 canRegisterSelf 同口径，不看 registrationMode）。 */
export function publicRegistrationOpen(activity: MockActivity, now: Date): boolean {
  if (activity.statusCode !== 'published') return false;
  if (!activity.isPublicRegistration) return false;
  return registerableByTime(activity, now);
}

function canSeePlace(db: MockDb, activity: MockActivity, member: MockMember, sessionId?: string) {
  const session = sessionId ? db.sessions.find((s) => s.id === sessionId) : undefined;
  const code = session?.placeVisibility ?? activity.placeVisibility ?? 'public';
  switch (code) {
    case 'public':
      return true;
    case 'staff':
      return db.collaborators.some(
        (c) => c.activityId === activity.id && c.memberId === member.id && c.status === 'active',
      );
    case 'accepted':
      return activeRegistrations(db, activity.id).some(
        (r) =>
          r.memberId === member.id &&
          r.statusCode === 'pass' &&
          (!sessionId ||
            r.sessionId === sessionId ||
            db.participations.some(
              (p) => p.registrationId === r.id && p.sessionId === sessionId && p.statusCode === 'active',
            )),
      );
    default:
      return false;
  }
}

export function toDirectoryItem(
  activity: MockActivity,
  db: MockDb,
  member: MockMember,
): AppActivityDirectoryListItemDto {
  return {
    id: activity.id,
    title: activity.title,
    organizationName: organizationName(db, activity.organizationId),
    activityTypeCode: activity.activityTypeCode,
    statusCode: 'published',
    startAt: activity.startAt,
    endAt: activity.endAt,
    location: canSeePlace(db, activity, member) ? activity.location : '',
    registrationMode: toNullable(activity.registrationModeCode),
    coverImageUrl: activity.coverImageUrl,
    createdAt: activity.createdAt,
  };
}

export function toAvailableItem(
  activity: MockActivity,
  db: MockDb,
  member: MockMember,
): AppAvailableActivityListItemDto {
  return {
    id: activity.id,
    title: activity.title,
    organizationName: organizationName(db, activity.organizationId),
    activityTypeCode: activity.activityTypeCode,
    statusCode: activity.statusCode,
    startAt: activity.startAt,
    endAt: activity.endAt,
    location: canSeePlace(db, activity, member) ? activity.location : '',
    capacity: toNullable(activity.capacity),
    registrationDeadline: toNullable(activity.registrationDeadline),
    coverImageUrl: toNullable(activity.coverImageUrl),
    createdAt: activity.createdAt,
  };
}

/** 队员视角的报名表：只给安全题目定义，不含治理信息。 */
export function toMemberForm(form: MockRegistrationForm): AppRegistrationFormDto {
  return {
    version: form.version,
    fields: form.fields.map((field) => ({
      fieldCode: field.fieldCode,
      typeCode: field.typeCode,
      label: field.label,
      helpText: field.helpText,
      required: field.required,
      visibilityCode: field.visibilityCode,
      exportable: field.exportable,
      sortOrder: field.sortOrder,
      minValue: field.minValue,
      maxValue: field.maxValue,
      minLength: field.minLength,
      maxLength: field.maxLength,
      maxSelections: field.maxSelections,
      options: field.options,
    })),
  };
}

export function toManagedForm(form: MockRegistrationForm): AppManagedRegistrationFormDto {
  return {
    version: form.version,
    fields: form.fields.map((field) => ({
      fieldCode: field.fieldCode,
      typeCode: field.typeCode,
      label: field.label,
      helpText: field.helpText,
      required: field.required,
      visibilityCode: field.visibilityCode,
      exportable: field.exportable,
      sortOrder: field.sortOrder,
      minValue: field.minValue,
      maxValue: field.maxValue,
      minLength: field.minLength,
      maxLength: field.maxLength,
      maxSelections: field.maxSelections,
      options: field.options,
      governance: field.governance,
    })),
  };
}

function toDetailPosition(
  db: MockDb,
  activity: MockActivity,
  member: MockMember,
  positionId: string,
): AppActivityDetailSessionPositionDto | null {
  const position = db.positions.find((candidate) => candidate.id === positionId && !candidate.deletedAt);
  if (!position) return null;
  return {
    id: position.id,
    code: position.code,
    name: position.name,
    attendanceRoleCode: position.attendanceRoleCode,
    capacity: toNullable(position.capacity),
    ...(activity.isPublicRegistration && (activity.visibilityCode !== 'invitation' || isFormalMember(member))
      ? {
          remainingCapacity:
            position.capacity === null
              ? null
              : Math.max(0, position.capacity - positionOccupancy(db, position.id)),
        }
      : {}),
    startAt: toNullable(position.startAt),
    endAt: toNullable(position.endAt),
    genderRequirementCode: toNullable(position.genderRequirementCode),
    description: toNullable(position.description),
    equipmentNotes: toNullable(position.equipmentNotes),
    sortOrder: position.sortOrder,
    qualification: evaluateQualification(db, member, activity, { sessionId: position.sessionId, positionId: position.id }),
  };
}

export function toActivityDetail(db: MockDb, activity: MockActivity, member: MockMember, now: Date): AppActivityDetailDto {
  const form = db.registrationForms[activity.id];
  const sessions: AppActivityDetailSessionDto[] = activeSessions(db, activity.id).map((session) => ({
    id: session.id,
    code: session.code,
    name: session.name,
    startAt: session.startAt,
    endAt: session.endAt,
    locationText: canSeePlace(db, activity, member, session.id) ? session.locationText : '',
    locationSupplement: canSeePlace(db, activity, member, session.id)
      ? (session.locationSupplement ?? null)
      : null,
    locationRequired: session.locationRequired,
    capacity: toNullable(session.capacity),
    positions: activePositions(db, activity.id, session.id)
      .map((position) => toDetailPosition(db, activity, member, position.id))
      .filter((position): position is AppActivityDetailSessionPositionDto => position !== null),
    qualification: evaluateQualification(db, member, activity, { sessionId: session.id }),
  }));
  const qualification = evaluateQualification(db, member, activity);
  return {
    id: activity.id,
    title: activity.title,
    organizationName: organizationName(db, activity.organizationId),
    description: toNullable(activity.description),
    activityTypeCode: activity.activityTypeCode,
    allocationMode: activity.allocationModeCode,
    statusCode: activity.statusCode,
    phase: phaseOf(activity, now),
    startAt: activity.startAt,
    endAt: activity.endAt,
    isOnline: activity.isOnline ?? false,
    locationSupplement: canSeePlace(db, activity, member) ? (activity.locationSupplement ?? null) : null,
    location: canSeePlace(db, activity, member) ? activity.location : '',
    capacity: toNullable(activity.capacity),
    registrationDeadline: toNullable(activity.registrationDeadline),
    registrationNotes: toNullable(activity.registrationNotes),
    genderRequirementCode: activity.genderRequirementCode,
    requiresInsurance: activity.requiresInsurance,
    passCount: passCount(db, activity.id),
    coverImageUrl: toNullable(activity.coverImageUrl),
    ...(activity.content ? { content: activity.content } : {}),
    createdAt: activity.createdAt,
    registrationMode: toNullable(activity.registrationModeCode),
    visibilityCode: activity.visibilityCode ?? 'internal',
    publicRegistrationOpen: qualification.resultCode !== 'fail' && publicRegistrationOpen(activity, now),
    formVersion: form?.version ?? null,
    registrationForm: form ? toMemberForm(form) : undefined,
    myInvitations: db.invitations
      .filter((invitation) => invitation.activityId === activity.id && invitation.memberId === member.id)
      .map((invitation) => ({
        invitationId: invitation.invitationId,
        scope: invitation.scope,
        sessionId: invitation.sessionId,
        positionId: invitation.positionId,
        status: invitation.status,
        expiresAt: invitation.expiresAt,
      })),
    qualification,
    sessions,
  };
}

/** 某岗位当前占用数（有效参与身份）。 */
export function positionOccupancy(db: MockDb, positionId: string): number {
  return db.participations.filter(
    (participation) => participation.positionId === positionId && participation.statusCode === 'active',
  ).length;
}

export function toPublicPositions(db: MockDb, activity: MockActivity, member: MockMember, now: Date): AppActivityPositionDto[] {
  const alreadyRegistered = !!myActiveRegistration(db, activity.id, member.id);
  const open = publicRegistrationOpen(activity, now);
  return activePositions(db, activity.id)
    .filter((position) => position.sessionId !== null)
    .map((position) => {
      const occupied = positionOccupancy(db, position.id);
      const qualification = evaluateQualification(db, member, activity, { positionId: position.id });
      return {
        activityPositionId: position.id,
        name: position.name,
        attendanceRoleCode: position.attendanceRoleCode,
        capacity: position.capacity,
        remainingCapacity: position.capacity === null ? null : Math.max(0, position.capacity - occupied),
        startAt: position.startAt,
        endAt: position.endAt,
        genderRequirementCode: position.genderRequirementCode,
        description: position.description,
        sortOrder: position.sortOrder,
        canRegister: open && !alreadyRegistered && qualification.resultCode !== 'fail',
      };
    });
}

export function toMyRegistration(registration: MockRegistration): AppMyRegistrationDto {
  return {
    id: registration.id,
    activityId: registration.activityId,
    statusCode: registration.statusCode,
    waitlistPosition: registration.waitlistPosition,
    registeredAt: registration.registeredAt,
    reviewedAt: toNullable(registration.reviewedAt),
    reviewNote: toNullable(registration.reviewNote),
    extras: registration.extras,
    cancelledAt: toNullable(registration.cancelledAt),
    cancelReason: toNullable(registration.cancelReason),
    createdAt: registration.createdAt,
    updatedAt: registration.updatedAt,
  };
}

export function toMyRegistrationListItem(db: MockDb, registration: MockRegistration): AppMyRegistrationListItemDto {
  const activity = db.activities.find((candidate) => candidate.id === registration.activityId);
  return {
    id: registration.id,
    activityId: registration.activityId,
    activityTitle: activity?.title ?? '（活动已删除）',
    activityStartAt: activity?.startAt ?? registration.registeredAt,
    activityEndAt: activity?.endAt ?? registration.registeredAt,
    activityCoverImageUrl: toNullable(activity?.coverImageUrl),
    statusCode: registration.statusCode,
    waitlistPosition: registration.waitlistPosition,
    registeredAt: registration.registeredAt,
    reviewedAt: toNullable(registration.reviewedAt),
    cancelledAt: toNullable(registration.cancelledAt),
    createdAt: registration.createdAt,
  };
}

export function toMyActivityListItem(
  db: MockDb,
  registration: MockRegistration,
  member: MockMember,
): AppMyActivityListItemDto {
  const activity = db.activities.find((candidate) => candidate.id === registration.activityId);
  return {
    activityId: registration.activityId,
    title: activity?.title ?? '（活动已删除）',
    organizationName: organizationName(db, activity?.organizationId),
    activityTypeCode: activity?.activityTypeCode ?? 'other',
    statusCode: activity?.statusCode ?? 'cancelled',
    startAt: activity?.startAt ?? registration.registeredAt,
    endAt: activity?.endAt ?? registration.registeredAt,
    location: activity && canSeePlace(db, activity, member) ? activity.location : '',
    coverImageUrl: toNullable(activity?.coverImageUrl),
    myRegistrationId: registration.id,
    myRegistrationStatusCode: registration.statusCode,
    myRegisteredAt: registration.registeredAt,
  };
}
