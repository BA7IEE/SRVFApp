import type { AppActivityDetailDto, AppActivityDetailInvitationDto } from '@/api/generated/app/types';
import { asText } from '@/lib/nullable';
import { invitationSessions } from './invitation-scope';

// 受邀可见、能自行申请、能接受这份邀请是三个不同条件。
export function registrationStop(activity: AppActivityDetailDto, now: number): string | null {
  if (asText(activity.registrationMode) === 'paused') return '报名已暂停。';
  const deadline = asText(activity.registrationDeadline);
  if (deadline && now > Date.parse(deadline)) return '报名已截止。';
  if (activity.phase === 'ended' || (activity.statusCode && activity.statusCode !== 'published')) {
    return '活动当前不接受报名。';
  }
  return null;
}

export function allowsSelfRegistration(activity: AppActivityDetailDto): boolean {
  const mode = asText(activity.registrationMode);
  return activity.publicRegistrationOpen && activity.visibilityCode !== 'invitation' &&
    (mode === 'open_apply' || activity.registrationMode == null);
}

export function validInvitation(
  activity: AppActivityDetailDto, invitation: AppActivityDetailInvitationDto | undefined, now: number,
): boolean {
  return !!invitation && invitation.status === 'pending' && Date.parse(invitation.expiresAt) > now &&
    (!invitation.positionId || !!invitation.sessionId) &&
    (!invitation.sessionId || invitationSessions(activity.sessions, invitation).length > 0);
}
