import { bj } from '@/lib/format';
import type { MockDb } from '../types';

/**
 * 管理端·人员与分配的演示数据：邀请、访客。
 * 只写自己负责的集合（invitations / visitors），不改 base 的集合。
 *
 * 分配批次不预置：演示库里没有「资格排序 / 抽签」的活动（base 全部是先报先得），
 * 预置批次会与活动分配方式不一致。批次由管理端在报名截止后现场生成。
 */
export function seedManagedPeople(db: MockDb): void {
  const now = Date.now();
  const rel = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const at = (day: number, hour: number, minute = 0) =>
    bj().add(day, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate().toISOString();

  // ───────── 邀请 ─────────
  // 赛事保障（act-02）：给已取消的许明一次定向邀请，范围到场次岗位。
  db.invitations.push(
    {
      invitationId: 'inv-02-01',
      activityId: 'act-02',
      memberId: 'm-09',
      sessionId: 's-02a',
      positionId: 'pos-02a-member',
      scope: 'position',
      status: 'pending',
      expiresAt: at(2, 18, 0),
      respondedAt: null,
      revokedAt: null,
      createdAt: at(-1, 14, 20),
    },
    // 体能训练（act-13）：活动级 / 场次级 / 岗位级各一条，另有一条已撤回与一条已过期。
    {
      invitationId: 'inv-13-01',
      activityId: 'act-13',
      memberId: 'm-10',
      sessionId: null,
      positionId: null,
      scope: 'activity',
      status: 'pending',
      expiresAt: at(7, 20, 0),
      respondedAt: null,
      revokedAt: null,
      createdAt: at(-1, 11, 0),
    },
    {
      invitationId: 'inv-13-02',
      activityId: 'act-13',
      memberId: 'm-08',
      sessionId: 's-13a',
      positionId: 'pos-13a-coach',
      scope: 'position',
      status: 'pending',
      expiresAt: at(7, 20, 0),
      respondedAt: null,
      revokedAt: null,
      createdAt: at(-1, 11, 5),
    },
    {
      invitationId: 'inv-13-03',
      activityId: 'act-13',
      memberId: 'm-11',
      sessionId: 's-13a',
      positionId: null,
      scope: 'session',
      status: 'revoked',
      expiresAt: at(7, 20, 0),
      respondedAt: null,
      revokedAt: at(-1, 16, 0),
      createdAt: at(-1, 11, 10),
    },
    {
      invitationId: 'inv-13-04',
      activityId: 'act-13',
      memberId: 'm-15',
      sessionId: null,
      positionId: null,
      scope: 'activity',
      // 仍是 pending 且已过有效期：读侧投影为 expired。
      status: 'pending',
      expiresAt: at(-1, 12, 0),
      respondedAt: null,
      revokedAt: null,
      createdAt: at(-3, 9, 0),
    },
  );

  // ───────── 访客 ─────────
  db.visitors.push(
    {
      visitorId: 'vis-01-01',
      activityId: 'act-01',
      sessionId: 's-01a',
      name: '周启明',
      organization: '云岭应急志愿者协会',
      invitedByMemberId: 'm-01',
      note: '现场观摩巡线流程，需佩戴访客证',
      createdAt: rel(-95),
    },
    {
      visitorId: 'vis-01-02',
      activityId: 'act-01',
      sessionId: 's-01b',
      name: '林晓',
      organization: '星野户外俱乐部',
      invitedByMemberId: 'm-07',
      note: '随队记录训练素材',
      createdAt: rel(-55),
    },
    {
      visitorId: 'vis-02-01',
      activityId: 'act-02',
      sessionId: 's-02a',
      name: '陈国栋',
      organization: '海豚湾赛事组委会',
      invitedByMemberId: 'm-01',
      note: '起点医疗点物资对接',
      createdAt: at(-1, 15, 30),
    },
    {
      visitorId: 'vis-02-02',
      activityId: 'act-02',
      sessionId: 's-02b',
      name: '黄敏',
      organization: '青禾社区服务中心',
      invitedByMemberId: null,
      note: '终点引导动线确认',
      createdAt: at(-1, 15, 40),
    },
  );
}
