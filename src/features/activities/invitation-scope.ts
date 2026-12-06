import type {
  AppActivityDetailInvitationDto,
  AppActivityDetailSessionDto,
  AppActivityRegistrationPreferenceCommandDto,
} from '@/api/generated/app/types';

/** 定向邀请只能提交指定的场次与岗位；活动级报名不受此限制。 */
export function invitationSessions(
  sessions: AppActivityDetailSessionDto[],
  invitation?: AppActivityDetailInvitationDto,
): AppActivityDetailSessionDto[] {
  if (!invitation?.sessionId) return sessions;
  return sessions
    .filter((session) => session.id === invitation.sessionId)
    .filter((session) => !invitation.positionId || session.positions.some((position) => position.id === invitation.positionId))
    .map((session) => invitation.positionId
      ? { ...session, positions: session.positions.filter((position) => position.id === invitation.positionId) }
      : session);
}

export function directInvitationPreferences(
  sessions: AppActivityDetailSessionDto[],
  invitation: AppActivityDetailInvitationDto,
): AppActivityRegistrationPreferenceCommandDto[] {
  const scope = invitationSessions(sessions, invitation);
  if (invitation.positionId) return scope.flatMap((session) =>
    session.positions.map((position) => ({ sessionId: session.id, positionIds: [position.id] })));
  return scope.map((session) => ({ sessionId: session.id, positionIds: [] }));
}
