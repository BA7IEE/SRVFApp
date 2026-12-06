import { describe, expect, it } from 'vitest';
import type { AppActivityDetailInvitationDto, AppActivityDetailSessionDto } from '@/api/generated/app/types';
import { directInvitationPreferences, invitationSessions } from '@/features/activities/invitation-scope';

const sessions = [
  { id: 'morning', positions: [{ id: 'first-aid' }, { id: 'logistics' }] },
  { id: 'afternoon', positions: [{ id: 'guide' }] },
] as AppActivityDetailSessionDto[];
const invite = (sessionId: string | null, positionId: string | null) =>
  ({ sessionId, positionId } as AppActivityDetailInvitationDto);

describe('定向邀请限制', () => {
  it('场次邀请只允许这个场次，普通报名保留全部场次', () => {
    expect(invitationSessions(sessions, invite('morning', null)).map((row) => row.id)).toEqual(['morning']);
    expect(invitationSessions(sessions).map((row) => row.id)).toEqual(['morning', 'afternoon']);
    expect(directInvitationPreferences(sessions, invite('morning', null))).toEqual([
      { sessionId: 'morning', positionIds: [] },
    ]);
  });
  it('岗位邀请只允许指定岗位，缺失或已删除的岗位不伪造提交范围', () => {
    const scoped = invitationSessions(sessions, invite('morning', 'first-aid'));
    expect(scoped).toHaveLength(1);
    expect(scoped[0].positions.map((position) => position.id)).toEqual(['first-aid']);
    expect(directInvitationPreferences(sessions, invite('morning', 'first-aid'))).toEqual([
      { sessionId: 'morning', positionIds: ['first-aid'] },
    ]);
    expect(invitationSessions(sessions, invite('morning', 'removed'))).toEqual([]);
  });
});
