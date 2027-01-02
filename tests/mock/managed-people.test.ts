import { beforeEach, describe, expect, it, vi } from 'vitest';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import type { MockActivity, MockDb, MockRegistration } from '@/mock/types';

const call = (
  method: string,
  path: string,
  body?: Record<string, unknown>,
  query?: Record<string, unknown>,
) => dispatch({ method, path, body, query });

const login = (username: string) => call('POST', '/api/auth/v1/login', { username, password: DEMO_PASSWORD });

async function expectCode(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

const PREFIX = '/api/app/v1/my/managed-activities';

function activity(id: string): MockActivity {
  const found = getDb().activities.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`缺少活动 ${id}`);
  return found;
}

function registration(id: string): MockRegistration {
  const found = getDb().registrations.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`缺少报名 ${id}`);
  return found;
}

function position(id: string) {
  const found = getDb().positions.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`缺少岗位 ${id}`);
  return found;
}

/** 给测试临时加一条待审报名（队员在该活动上还没有报名头）。 */
function addPending(
  db: MockDb,
  id: string,
  activityId: string,
  memberId: string,
  sessionId: string,
  positionId: string,
): MockRegistration {
  const now = new Date().toISOString();
  const created: MockRegistration = {
    id,
    activityId,
    memberId,
    statusCode: 'pending',
    waitlistPosition: null,
    registeredAt: now,
    reviewedAt: null,
    reviewNote: null,
    cancelledAt: null,
    cancelReason: null,
    extras: null,
    formVersion: null,
    answers: [],
    preferences: [{ sessionId, positionIds: [positionId] }],
    sessionId: null,
    positionId: null,
    sourceCode: 'self',
    revision: 1,
    revisionId: `${id}-r1`,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };
  db.registrations.push(created);
  return created;
}

function ensureInsurance(memberId: string, from: string, to: string): void {
  getDb().insurances.push({
    id: `ins-test-${memberId}`,
    memberId,
    insurerName: '测试保险',
    policyNumber: 'T-0001',
    coverageStart: from,
    coverageEnd: to,
    createdAt: new Date().toISOString(),
    reviewStatusCode: 'verified',
    version: 1,
    reviewedAt: new Date().toISOString(),
    deletedAt: null,
  });
}

/** 把活动改成资格排序 / 抽签并让报名截止，便于走分配批次。 */
function toDeferredMode(id: string, mode: 'qualification_rank' | 'lottery'): void {
  activity(id).allocationModeCode = mode;
  activity(id).registrationDeadline = new Date(Date.now() - 60_000).toISOString();
}

beforeEach(() => {
  resetDb();
});

describe('管理端权限', () => {
  it('未登录 40100；无报名管理责任的队员 30100', async () => {
    await expectCode(call('GET', `${PREFIX}/act-02/registrations`), 40100);
    await login('zhoumo');
    await expectCode(call('GET', `${PREFIX}/act-02/registrations`), 30100);
    await expectCode(call('GET', `${PREFIX}/act-02/invitations`), 30100);
    await expectCode(call('GET', `${PREFIX}/act-02/visitors`), 30100);
    await expectCode(
      call('POST', `${PREFIX}/act-02/allocation-batches`, { operationKey: 'k', sessionId: 's-02a' }),
      30100,
    );
    await expectCode(
      call('POST', `${PREFIX}/act-02/onsite-participations`, {
        operationKey: 'k',
        memberId: 'm-15',
        sessionId: 's-02a',
        reason: '现场',
      }),
      30100,
    );
  });

  it('负责人与报名协办可读；只管考勤的协办不可管报名', async () => {
    await login('chenlan');
    const owner = await call('GET', `${PREFIX}/act-02/registrations`);
    expect(owner.data).toMatchObject({ page: 1 });

    await login('linhai');
    // act-02：报名协办；act-05：只管考勤；act-01：无关。
    await expect(call('GET', `${PREFIX}/act-02/registrations`)).resolves.toBeTruthy();
    await expectCode(call('GET', `${PREFIX}/act-05/registrations`), 30100);
    await expectCode(call('GET', `${PREFIX}/act-01/registrations`), 30100);
    await expectCode(
      call('GET', `${PREFIX}/act-01/registrations`, undefined, { statusCode: 'pending' }),
      30100,
    );
  });
});

describe('报名列表', () => {
  it('按创建时间倒序、按状态过滤、分页；成员标签与岗位占位', async () => {
    await login('chenlan');
    const all = (await call('GET', `${PREFIX}/act-02/registrations`, undefined, { pageSize: 100 })).data as {
      items: {
        registrationId: string;
        statusCode: string;
        activityPosition: { activityPositionId: string; name: string };
        member: { label: string | null; memberNo: string | null };
      }[];
      total: number;
    };
    expect(all.total).toBe(22);
    expect(all.items[0].registrationId).toBe('r-02-202');
    const pending = all.items.filter((item) => item.statusCode === 'pending');
    expect(pending).toHaveLength(4);
    expect(pending[0].member.label).toMatch(/^SRVF-\d{4}-\d{4} · .+$/u);
    expect(pending[0].activityPosition).toEqual({ activityPositionId: '', name: '未分配岗位' });

    const filtered = (
      await call('GET', `${PREFIX}/act-02/registrations`, undefined, {
        statusCode: 'waitlisted',
        pageSize: 1,
      })
    ).data as {
      items: { registrationId: string; waitlistPosition: number | null }[];
      total: number;
      page: number;
      pageSize: number;
    };
    expect(filtered).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(filtered.items[0]).toMatchObject({ registrationId: 'r-02-202', waitlistPosition: 2 });

    const placed = all.items.find((item) => item.registrationId === 'r-02-002');
    expect(placed?.activityPosition).toEqual({ activityPositionId: 'pos-02a-info', name: '信息员' });
  });
});

describe('报名审核状态机', () => {
  it('通过：落位、写参与身份、同步通过数', async () => {
    await login('linhai');
    const before = (await call('GET', '/api/app/v1/activities/act-13')).data as { passCount: number };
    const result = (
      await call('PATCH', `${PREFIX}/act-13/registrations/r-13-101/approve`, { reviewNote: '符合训练要求' })
    ).data as {
      registrationId: string;
      statusCode: string;
      reviewNote: string | null;
      reviewedAt: string | null;
    };
    expect(result).toMatchObject({
      registrationId: 'r-13-101',
      statusCode: 'pass',
      reviewNote: '符合训练要求',
    });
    expect(result.reviewedAt).not.toBeNull();
    expect(registration('r-13-101')).toMatchObject({
      statusCode: 'pass',
      sessionId: 's-13a',
      positionId: 'pos-13a-member',
    });
    const participation = getDb().participations.find((item) => item.registrationId === 'r-13-101');
    expect(participation).toMatchObject({
      id: 'pi-r-13-101-s-13a-1',
      sessionId: 's-13a',
      positionId: 'pos-13a-member',
      statusCode: 'active',
    });
    const after = (await call('GET', '/api/app/v1/activities/act-13')).data as { passCount: number };
    expect(after.passCount).toBe(before.passCount + 1);
  });

  it('错态一律 21030；拒绝必须给理由；重开清空审核痕迹', async () => {
    await login('linhai');
    await call('PATCH', `${PREFIX}/act-13/registrations/r-13-101/approve`);
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-101/approve`), 21030);
    await expectCode(
      call('PATCH', `${PREFIX}/act-13/registrations/r-13-001/reject`, { reviewNote: '已通过的不接受拒绝' }),
      21030,
    );
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-102/reject`), 40000);
    await expectCode(
      call('PATCH', `${PREFIX}/act-13/registrations/r-13-102/reject`, { reviewNote: '   ' }),
      40000,
    );
    await expectCode(call('POST', `${PREFIX}/act-13/registrations/r-13-101/reopen`), 21030);
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-999/approve`), 21001);

    const rejected = (
      await call('PATCH', `${PREFIX}/act-13/registrations/r-13-102/reject`, { reviewNote: '本期名额已满' })
    ).data as { statusCode: string; reviewNote: string };
    expect(rejected).toMatchObject({ statusCode: 'reject', reviewNote: '本期名额已满' });
    const reopened = (await call('POST', `${PREFIX}/act-13/registrations/r-13-102/reopen`)).data as {
      statusCode: string;
      reviewNote: string | null;
      reviewedAt: string | null;
    };
    expect(reopened).toMatchObject({ statusCode: 'pending', reviewNote: null, reviewedAt: null });
  });

  it('取消：通过的报名连同参与身份一起失效；已有打卡证据的不可取消', async () => {
    await login('linhai');
    const cancelled = (
      await call('PATCH', `${PREFIX}/act-13/registrations/r-13-001/cancel`, { cancelReason: '临时请假' })
    ).data as { statusCode: string; cancelReason: string | null };
    expect(cancelled).toMatchObject({ statusCode: 'cancelled', cancelReason: '临时请假' });
    expect(registration('r-13-001').revision).toBe(2);
    expect(
      getDb()
        .participations.filter((item) => item.registrationId === 'r-13-001')
        .every((item) => item.statusCode === 'cancelled'),
    ).toBe(true);
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-001/cancel`), 21030);

    await login('chenlan');
    await expectCode(
      call('PATCH', `${PREFIX}/act-01/registrations/r-01-001/cancel`, { cancelReason: '测试' }),
      21033,
    );
  });

  it('开场后本人不可退报，管理人员可处理未打卡队员，候补不再自动递补', async () => {
    await login('linhai');
    activity('act-13').startAt = new Date(Date.now() - 1000).toISOString();
    const waitlisted = addPending(getDb(), 'r-13-901', 'act-13', 'm-20', 's-13a', 'pos-13a-member');
    waitlisted.statusCode = 'waitlisted';
    waitlisted.waitlistPosition = 1;
    waitlisted.positionId = 'pos-13a-member';
    await call('PATCH', PREFIX + '/act-13/registrations/r-13-001/cancel', {});
    expect(waitlisted.statusCode).toBe('waitlisted');
    await expectCode(call('PATCH', '/api/app/v1/my/registrations/r-01-002/cancel', {}), 21030);
    expect(registration('r-01-002').statusCode).toBe('pass');
  });

  it('取消通过后，先报先得的候补队首回到待审', async () => {
    await login('linhai');
    const db = getDb();
    const waitlisted = addPending(db, 'r-13-901', 'act-13', 'm-20', 's-13a', 'pos-13a-member');
    waitlisted.statusCode = 'waitlisted';
    waitlisted.waitlistPosition = 1;
    waitlisted.positionId = 'pos-13a-member';
    const second = addPending(db, 'r-13-902', 'act-13', 'm-21', 's-13a', 'pos-13a-member');
    second.statusCode = 'waitlisted';
    second.waitlistPosition = 2;
    second.positionId = 'pos-13a-member';

    await call('PATCH', `${PREFIX}/act-13/registrations/r-13-001/cancel`, { cancelReason: '请假' });
    expect(registration('r-13-901')).toMatchObject({ statusCode: 'pending', waitlistPosition: null });
    expect(registration('r-13-902')).toMatchObject({ statusCode: 'waitlisted', waitlistPosition: 1 });
  });

  it('审批闸：活动未发布 / 已完结 / 已结束，以及资格与保险', async () => {
    await login('linhai');
    activity('act-13').statusCode = 'draft';
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-101/approve`), 20126);
    activity('act-13').statusCode = 'completed';
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-101/approve`), 20124);
    activity('act-13').statusCode = 'published';
    activity('act-13').endAt = new Date(Date.now() - 60_000).toISOString();
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-101/approve`), 20124);
    // 报名截止不限制审批。
    activity('act-13').endAt = new Date(Date.now() + 9 * 24 * 3600_000).toISOString();
    activity('act-13').registrationDeadline = new Date(Date.now() - 60_000).toISOString();

    // 资格 block：志愿者不满足「仅限正式队员」。
    getDb().qualificationRules['act-13'] = [
      {
        scope: { sessionId: null, positionId: null },
        version: 1,
        rules: [
          {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            codes: ['level-1', 'level-2', 'level-3', 'level-4', 'level-5', 'level-6', 'level-7'],
            message: '仅限正式队员参加',
            warnScore: null,
            sortOrder: 0,
          },
        ],
      },
    ];
    addPending(getDb(), 'r-13-903', 'act-13', 'm-03', 's-13a', 'pos-13a-member');
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-903/approve`), 21040);
    // 保险：没有资格规则时，活动要求保险而队员没有覆盖活动日期的保险 → 26030。
    delete getDb().qualificationRules['act-13'];
    activity('act-13').requiresInsurance = true;
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-903/approve`), 26030);
    expect(registration('r-13-903').statusCode).toBe('pending');
  });

  it('名额：岗位满员时通过被拒（21032），不落位', async () => {
    await login('linhai');
    position('pos-13a-member').capacity = 5;
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/r-13-101/approve`), 21032);
    expect(registration('r-13-101')).toMatchObject({ statusCode: 'pending', sessionId: null });
    expect(getDb().participations.some((item) => item.registrationId === 'r-13-101')).toBe(false);
  });
});

describe('按场次审核', () => {
  function addMultiPending(db: MockDb) {
    ensureInsurance('m-02', new Date(Date.now() - 30 * 86_400_000).toISOString(), new Date(Date.now() + 30 * 86_400_000).toISOString());
    const created = addPending(db, 'r-02-multi', 'act-02', 'm-02', 's-02a', 'pos-02a-member');
    created.preferences.push({ sessionId: 's-02b', positionIds: ['pos-02b-member'] });
    return created;
  }

  it('列表返回逐场待审目标；旧整单审核在多场时提示改用逐场；待审筛选只保留可办理报名', async () => {
    await login('chenlan');
    addMultiPending(getDb());
    const all = (
      await call('GET', `${PREFIX}/act-02/registrations`, undefined, { pageSize: 100 })
    ).data as {
      items: {
        registrationId: string;
        reviewTargets?: {
          sessionId: string;
          sessionName: string;
          participationIdentityId: string;
          identityRevision: number;
          canApprove: boolean;
          canReject: boolean;
        }[];
      }[];
    };
    const item = all.items.find((row) => row.registrationId === 'r-02-multi')!;
    expect(item.reviewTargets).toEqual([
      {
        sessionId: 's-02a',
        sessionName: '起点保障',
        participationIdentityId: 'pi-r-02-multi-s-02a-1',
        identityRevision: 1,
        canApprove: true,
        canReject: true,
      },
      {
        sessionId: 's-02b',
        sessionName: '终点保障',
        participationIdentityId: 'pi-r-02-multi-s-02b-1',
        identityRevision: 1,
        canApprove: true,
        canReject: true,
      },
    ]);
    const pendingOnly = (
      await call('GET', `${PREFIX}/act-02/registrations`, undefined, {
        reviewPendingOnly: 'true',
        pageSize: 100,
      })
    ).data as { items: { registrationId: string; reviewTargets?: unknown[] }[]; total: number };
    expect(pendingOnly.items.map((row) => row.registrationId)).toContain('r-02-multi');
    expect(pendingOnly.items.every((row) => (row.reviewTargets?.length ?? 0) > 0)).toBe(true);
    expect(pendingOnly.items.map((row) => row.registrationId)).not.toContain('r-02-201');
    await expectCode(
      call('PATCH', `${PREFIX}/act-02/registrations/r-02-multi/approve`, { reviewNote: '整单通过' }),
      21038,
    );
    await expectCode(
      call('PATCH', `${PREFIX}/act-02/registrations/r-02-multi/reject`, { reviewNote: '整单拒绝' }),
      21038,
    );
  });

  it('逐场通过只落位该场次并保留其他待审场次；逐场拒绝不清除已通过的场次', async () => {
    await login('chenlan');
    addMultiPending(getDb());
    const item = (
      await call('GET', `${PREFIX}/act-02/registrations`, undefined, { pageSize: 100 })
    ).data as {
      items: { registrationId: string; reviewTargets?: { sessionId: string; participationIdentityId: string; identityRevision: number }[] }[];
    };
    const targets = item.items.find((row) => row.registrationId === 'r-02-multi')!.reviewTargets!;
    const targetA = targets.find((target) => target.sessionId === 's-02a')!;
    const targetB = targets.find((target) => target.sessionId === 's-02b')!;
    const approveA = {
      participationIdentityId: targetA.participationIdentityId,
      expectedIdentityRevision: targetA.identityRevision,
      operationKey: 'op-session-a-1',
      reviewNote: '第一场通过',
    };
    const pathA = `${PREFIX}/act-02/registrations/r-02-multi/sessions/s-02a`;
    await expectCode(call('PATCH', `${pathA}/approve`, { ...approveA, expectedIdentityRevision: 99 }), 21030);
    const receiptA = (await call('PATCH', `${pathA}/approve`, approveA)).data as {
      registrationId: string;
      sessionId: string;
      participationIdentityId: string;
      identityRevision: number;
      statusCode: string;
      reviewedAt: string;
    };
    expect(receiptA).toMatchObject({
      registrationId: 'r-02-multi',
      sessionId: 's-02a',
      participationIdentityId: targetA.participationIdentityId,
      identityRevision: 2,
      statusCode: 'pass',
    });
    expect(receiptA.reviewedAt).toBeTruthy();
    expect(registration('r-02-multi').statusCode).toBe('pass');
    expect(
      getDb().participations.filter((participation) => participation.registrationId === 'r-02-multi'),
    ).toEqual([
      expect.objectContaining({
        sessionId: 's-02a',
        positionId: 'pos-02a-member',
        statusCode: 'active',
      }),
    ]);

    // 同键同内容重放返回原回执，不重复落位；同键换请求拒绝 21003。
    const replay = (await call('PATCH', `${pathA}/approve`, approveA)).data;
    expect(replay).toEqual(receiptA);
    expect(
      getDb().participations.filter((participation) => participation.registrationId === 'r-02-multi'),
    ).toHaveLength(1);
    await expectCode(
      call('PATCH', `${pathA}/approve`, { ...approveA, reviewNote: '换了备注' }),
      21003,
    );

    const afterApprove = (
      await call('GET', `${PREFIX}/act-02/registrations`, undefined, { pageSize: 100 })
    ).data as {
      items: { registrationId: string; reviewTargets?: { sessionId: string; participationIdentityId: string; identityRevision: number }[] }[];
    };
    const remaining = afterApprove.items.find((row) => row.registrationId === 'r-02-multi')!.reviewTargets!;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].sessionId).toBe('s-02b');
    expect(remaining[0].participationIdentityId).toBe(targetB.participationIdentityId);

    const pathB = `${PREFIX}/act-02/registrations/r-02-multi/sessions/s-02b`;
    await expectCode(
      call('PATCH', `${pathB}/reject`, {
        participationIdentityId: remaining[0].participationIdentityId,
        expectedIdentityRevision: remaining[0].identityRevision,
        operationKey: 'op-session-b-1',
      }),
      40000,
    );
    const receiptB = (
      await call('PATCH', `${pathB}/reject`, {
        participationIdentityId: remaining[0].participationIdentityId,
        expectedIdentityRevision: remaining[0].identityRevision,
        operationKey: 'op-session-b-1',
        reviewNote: '第二场不通过',
      })
    ).data as { statusCode: string; identityRevision: number; sessionId: string };
    expect(receiptB).toMatchObject({ statusCode: 'rejected', identityRevision: 2, sessionId: 's-02b' });
    expect(registration('r-02-multi')).toMatchObject({ statusCode: 'pass', reviewNote: '第二场不通过' });
    expect(
      getDb().participations.filter((participation) => participation.registrationId === 'r-02-multi'),
    ).toEqual([
      expect.objectContaining({
        sessionId: 's-02a',
        positionId: 'pos-02a-member',
        statusCode: 'active',
      }),
    ]);
    const settled = (
      await call('GET', `${PREFIX}/act-02/registrations`, undefined, { pageSize: 100 })
    ).data as {
      items: {
        registrationId: string;
        reviewTargets?: unknown[];
        sessionResults?: { sessionId: string; statusCode: string }[];
      }[];
    };
    const finalItem = settled.items.find((row) => row.registrationId === 'r-02-multi')!;
    expect(finalItem.reviewTargets).toBeUndefined();
    expect(finalItem.sessionResults).toEqual([
      expect.objectContaining({ sessionId: 's-02a', statusCode: 'allocated' }),
    ]);

    // 全部场次都拒绝后报名头转为未通过。
    await login('chenlan');
    const db = getDb();
    ensureInsurance('m-04', new Date(Date.now() - 30 * 86_400_000).toISOString(), new Date(Date.now() + 30 * 86_400_000).toISOString());
    const bothRejected = addPending(db, 'r-02-multi-reject', 'act-02', 'm-04', 's-02a', 'pos-02a-member');
    bothRejected.preferences.push({ sessionId: 's-02b', positionIds: ['pos-02b-member'] });
    const list = (
      await call('GET', `${PREFIX}/act-02/registrations`, undefined, { pageSize: 100 })
    ).data as {
      items: { registrationId: string; reviewTargets?: { sessionId: string; participationIdentityId: string; identityRevision: number }[] }[];
    };
    const rejectTargets = list.items.find((row) => row.registrationId === 'r-02-multi-reject')!.reviewTargets!;
    for (const [index, target] of rejectTargets.entries()) {
      await call(
        'PATCH',
        `${PREFIX}/act-02/registrations/r-02-multi-reject/sessions/${target.sessionId}/reject`,
        {
          participationIdentityId: target.participationIdentityId,
          expectedIdentityRevision: target.identityRevision,
          operationKey: `op-session-reject-${index}`,
          reviewNote: '逐场拒绝',
        },
      );
    }
    expect(registration('r-02-multi-reject').statusCode).toBe('reject');
  });
});

describe('批量审批', () => {
  it('逐条独立：成功与失败分开返回，失败的不影响其他条', async () => {
    await login('linhai');
    const result = (
      await call('PATCH', `${PREFIX}/act-13/registrations/bulk-approve`, {
        ids: ['r-13-101', 'r-13-001', 'r-13-102'],
        reviewNote: '统一通过',
      })
    ).data as {
      succeeded: string[];
      failed: { id: string; code: number; message: string }[];
    };
    expect(result.succeeded).toEqual(['r-13-101', 'r-13-102']);
    expect(result.failed).toEqual([{ id: 'r-13-001', code: 21030, message: '报名记录当前状态不允许此操作' }]);
    expect(registration('r-13-101').reviewNote).toBe('统一通过');
    expect(registration('r-13-001').statusCode).toBe('pass');
  });

  it('批量拒绝默认理由；id 列表不合法直接 40000', async () => {
    await login('linhai');
    const result = (await call('PATCH', `${PREFIX}/act-13/registrations/bulk-reject`, { ids: ['r-13-103'] }))
      .data as { succeeded: string[]; failed: unknown[] };
    expect(result).toMatchObject({ succeeded: ['r-13-103'], failed: [] });
    expect(registration('r-13-103')).toMatchObject({ statusCode: 'reject', reviewNote: '批量驳回' });
    await expectCode(call('PATCH', `${PREFIX}/act-13/registrations/bulk-approve`, { ids: [] }), 40000);
    await expectCode(
      call('PATCH', `${PREFIX}/act-13/registrations/bulk-approve`, { ids: ['r-13-101', 'r-13-101'] }),
      40000,
    );
    await expectCode(
      call('PATCH', `${PREFIX}/act-13/registrations/bulk-approve`, {
        ids: ['r-13-101'],
        reviewNote: 'x'.repeat(501),
      }),
      40000,
    );
  });
});

describe('邀请', () => {
  it('补录和邀请的候选按编号分页，姓名和编号均可用于筛选', async () => {
    await login('chenlan');
    const list = async (page: number, pageSize: number) => {
      const response = await call('GET', `${PREFIX}/act-01/registration-member-options`, undefined, { page, pageSize });
      return (response.data as { items: { id: string; label: string }[] }).items;
    };
    const first = await list(1, 2);
    expect(first).toHaveLength(2);
    expect(await list(2, 1)).toEqual([first[1]]);
    for (const item of first) {
      const member = getDb().members.find((row) => row.id === item.id)!;
      expect(item.label).toContain(`${member.memberNo} · ${member.realName}`);
    }
    expect(first[0].label < first[1].label).toBe(true);
  });

  it('列表按创建时间倒序；过期的 pending 投影为 expired', async () => {
    await login('linhai');
    const list = (await call('GET', `${PREFIX}/act-13/invitations`, undefined, { pageSize: 50 })).data as {
      items: { invitationId: string; status: string; scope: string }[];
      total: number;
    };
    expect(list.total).toBe(4);
    expect(list.items.map((item) => item.invitationId)).toEqual([
      'inv-13-03',
      'inv-13-02',
      'inv-13-01',
      'inv-13-04',
    ]);
    expect(list.items.find((item) => item.invitationId === 'inv-13-04')?.status).toBe('expired');
    expect(list.items.find((item) => item.invitationId === 'inv-13-02')?.scope).toBe('position');
  });

  it('创建：范围校验、同范围已有未过期邀请 20150、过期邀请被顺带置为 expired', async () => {
    await login('linhai');
    const expiresAt = new Date(Date.now() + 3 * 24 * 3600_000).toISOString();
    await expectCode(call('POST', `${PREFIX}/act-13/invitations`, { memberId: 'm-10', expiresAt }), 20150);
    await expectCode(
      call('POST', `${PREFIX}/act-13/invitations`, {
        memberId: 'm-01',
        positionId: 'pos-13a-member',
        expiresAt,
      }),
      40000,
    );
    const positioned = (
      await call('POST', `${PREFIX}/act-13/invitations`, {
        memberId: 'm-01',
        sessionId: 's-13a',
        positionId: 'pos-13a-member',
        expiresAt,
      })
    ).data as { scope: string };
    expect(positioned.scope).toBe('position');
    // 同一队员、同一场次范围（不论是否指定岗位）只允许一条未过期邀请。
    await expectCode(
      call('POST', `${PREFIX}/act-13/invitations`, { memberId: 'm-01', sessionId: 's-13a', expiresAt }),
      20150,
    );
    await expectCode(
      call('POST', `${PREFIX}/act-13/invitations`, { memberId: 'm-01', sessionId: 's-02a', expiresAt }),
      20148,
    );
    await expectCode(call('POST', `${PREFIX}/act-13/invitations`, { memberId: 'm-99', expiresAt }), 15001);
    await expectCode(
      call('POST', `${PREFIX}/act-13/invitations`, {
        memberId: 'm-01',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
      40000,
    );

    // m-15 的邀请已过期：同范围可以再发。
    const created = (await call('POST', `${PREFIX}/act-13/invitations`, { memberId: 'm-15', expiresAt }))
      .data as { invitationId: string; scope: string; status: string };
    expect(created).toMatchObject({ scope: 'activity', status: 'pending' });
    expect(getDb().invitations.find((item) => item.invitationId === 'inv-13-04')?.status).toBe('expired');
  });

  it('撤回：只允许未过期的 pending；其余 20149 / 20148', async () => {
    await login('linhai');
    const revoked = (
      await call('POST', `${PREFIX}/act-13/invitations/inv-13-01/revoke`, { reason: '名额调整' })
    ).data as { status: string; revokedAt: unknown };
    expect(revoked.status).toBe('revoked');
    expect(revoked.revokedAt).not.toBeNull();
    await expectCode(
      call('POST', `${PREFIX}/act-13/invitations/inv-13-03/revoke`, { reason: '重复撤回' }),
      20149,
    );
    await expectCode(
      call('POST', `${PREFIX}/act-13/invitations/inv-13-04/revoke`, { reason: '已过期' }),
      20149,
    );
    await expectCode(call('POST', `${PREFIX}/act-13/invitations/inv-13-01/revoke`, { reason: '' }), 40000);
    await expectCode(
      call('POST', `${PREFIX}/act-13/invitations/inv-99-99/revoke`, { reason: '不存在' }),
      20148,
    );
  });
});

describe('访客', () => {
  it('登记与列表；场次无效 40000，邀请人不存在 15001', async () => {
    await login('chenlan');
    const created = (
      await call('POST', `${PREFIX}/act-02/visitors`, {
        operationKey: 'new-guest-0',
        sessionId: 's-02b',
        name: '吴越',
        organization: '青禾社区服务中心',
        invitedByMemberId: 'm-01',
        note: '终点引导',
      })
    ).data as {
      visitorId: string;
      sessionId: string;
      name: string;
      organization: unknown;
      invitedByMemberId: unknown;
    };
    expect(created).toMatchObject({
      sessionId: 's-02b',
      name: '吴越',
      organization: '青禾社区服务中心',
      invitedByMemberId: 'm-01',
    });
    const list = (await call('GET', `${PREFIX}/act-02/visitors`)).data as {
      items: { visitorId: string }[];
      total: number;
    };
    expect(list.total).toBe(3);
    expect(list.items[0].visitorId).toBe(created.visitorId);
    await expectCode(call('POST', `${PREFIX}/act-02/visitors`, { operationKey: 'new-guest-1', sessionId: 's-01a', name: '越界' }), 40000);
    await expectCode(call('POST', `${PREFIX}/act-02/visitors`, { operationKey: 'new-guest-2', sessionId: 's-02a', name: '' }), 40000);
    await expectCode(
      call('POST', `${PREFIX}/act-02/visitors`, {
        operationKey: 'new-guest-3',
        sessionId: 's-02a',
        name: '无邀请人',
        invitedByMemberId: 'm-99',
      }),
      15001,
    );
  });

  it('访客重复提醒后可核实继续，已成功的重试只返回原记录', async () => {
    await login('chenlan');
    const path = `${PREFIX}/act-02/visitors`;
    const body = { sessionId: 's-02b', name: '同名访客', operationKey: 'first' };
    const first = (await call('POST', path, body)).data;
    expect((await call('POST', path, body)).data).toEqual(first);
    await expectCode(call('POST', path, { ...body, name: '其他访客' }), 21043);
    await expectCode(call('POST', path, { ...body, operationKey: ' ' }), 40000);
    const duplicate = { ...body, organization: '  ', operationKey: 'second' };
    await expectCode(call('POST', path, duplicate), 21042);
    const verified = { ...duplicate, confirmDuplicate: true };
    const second = (await call('POST', path, verified)).data;
    expect(second).not.toEqual(first);
    expect((await call('POST', path, verified)).data).toEqual(second);
    await call('POST', path, { ...body, organization: '另一单位', operationKey: 'third' });
    await call('POST', path, { ...body, sessionId: 's-02a', operationKey: 'fourth' });
    expect((await call('GET', path)).data).toMatchObject({ total: 6 });
  });
});

describe('分配批次', () => {
  const approveAllPending = async () => {
    for (const id of ['r-13-101', 'r-13-102', 'r-13-103']) {
      await call('PATCH', `${PREFIX}/act-13/registrations/${id}/approve`);
    }
  };

  it('资格排序 / 抽签活动：审批只通过不落位，候选来自已通过未落位的报名', async () => {
    await login('linhai');
    toDeferredMode('act-13', 'qualification_rank');
    await approveAllPending();
    expect(registration('r-13-101')).toMatchObject({ statusCode: 'pass', sessionId: null, positionId: null });
    expect(getDb().participations.some((item) => item.registrationId === 'r-13-101')).toBe(false);

    const receipt = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep-1',
        sessionId: 's-13a',
      })
    ).data as {
      commandCode: string;
      responseHash: string;
      batch: {
        batchId: string;
        statusCode: string;
        modeCode: string;
        positionId: string | null;
        randomSeedReveal: string | null;
        candidates: {
          registrationId: string;
          qualificationScore: string | null;
          resultCode: string | null;
          participationIdentityId: string;
        }[];
      };
    };
    expect(receipt.commandCode).toBe('prepare');
    expect(receipt.responseHash).toMatch(/^[0-9a-f-]{64,}$/u);
    expect(receipt.batch).toMatchObject({
      statusCode: 'preparing',
      modeCode: 'qualification_rank',
      positionId: null,
      randomSeedReveal: null,
    });
    expect(receipt.batch.candidates.map((item) => item.registrationId).sort()).toEqual([
      'r-13-101',
      'r-13-102',
      'r-13-103',
    ]);
    expect(
      receipt.batch.candidates.every(
        (item) => item.qualificationScore === '100.0000' && item.resultCode === null,
      ),
    ).toBe(true);

    // 同一操作键重放返回首次回执；换意图用同一个键 21003；同目标再冻结 20147。
    const replay = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep-1',
        sessionId: 's-13a',
      })
    ).data as { batch: { batchId: string } };
    expect(replay.batch.batchId).toBe(receipt.batch.batchId);
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep-1',
        sessionId: 's-13a',
        positionId: 'pos-13a-member',
      }),
      21003,
    );
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches`, { operationKey: 'op-prep-2', sessionId: 's-13a' }),
      20147,
    );
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches`, { operationKey: 'op-prep-3', sessionId: 's-02a' }),
      20147,
    );

    const detail = (await call('GET', `${PREFIX}/act-13/allocation-batches/${receipt.batch.batchId}`))
      .data as { batchId: string; candidates: unknown[] };
    expect(detail.batchId).toBe(receipt.batch.batchId);
    expect(detail.candidates).toHaveLength(3);
  });

  it('先报先得不建批次（20152）；报名未截止不可冻结（20123）', async () => {
    await login('linhai');
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches`, { operationKey: 'op-fc', sessionId: 's-13a' }),
      20152,
    );
    toDeferredMode('act-13', 'lottery');
    activity('act-13').registrationDeadline = new Date(Date.now() + 3600_000).toISOString();
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches`, { operationKey: 'op-early', sessionId: 's-13a' }),
      20123,
    );
    await expectCode(call('POST', `${PREFIX}/act-13/allocation-batches`, { sessionId: 's-13a' }), 40000);
  });

  it('提交：按分数与报名时间排序落位，写回报名与参与身份', async () => {
    await login('linhai');
    toDeferredMode('act-13', 'qualification_rank');
    await approveAllPending();
    // 让最早报名的 r-13-103 有一个 warn 扣分，排序应把它排到最后。
    getDb().qualificationRules['act-13'] = [
      {
        scope: { sessionId: null, positionId: null },
        version: 1,
        rules: [
          {
            ruleTypeCode: 'certificate',
            enforcementCode: 'warn',
            operator: 'has_any',
            standardIds: ['std-first-aid'],
            message: '建议持有救护员证',
            warnScore: 30,
            sortOrder: 0,
          },
        ],
      },
    ];
    const prepared = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep',
        sessionId: 's-13a',
      })
    ).data as {
      batch: { batchId: string; candidates: { registrationId: string; qualificationScore: string | null }[] };
    };
    expect(
      prepared.batch.candidates.find((item) => item.registrationId === 'r-13-103')?.qualificationScore,
    ).toBe('70.0000');

    const committed = (
      await call('POST', `${PREFIX}/act-13/allocation-batches/${prepared.batch.batchId}/commit`, {
        operationKey: 'op-commit',
      })
    ).data as {
      commandCode: string;
      batch: {
        statusCode: string;
        committedAt: string | null;
        randomSeedReveal: string | null;
        candidates: { registrationId: string; resultCode: string | null; waitlistRank: number | null }[];
      };
    };
    expect(committed.commandCode).toBe('commit');
    expect(committed.batch).toMatchObject({ statusCode: 'committed', randomSeedReveal: null });
    expect(committed.batch.committedAt).not.toBeNull();
    expect(
      committed.batch.candidates.every(
        (item) => item.resultCode === 'allocated' && item.waitlistRank === null,
      ),
    ).toBe(true);

    for (const id of ['r-13-101', 'r-13-102', 'r-13-103']) {
      expect(registration(id)).toMatchObject({
        statusCode: 'pass',
        sessionId: 's-13a',
        positionId: 'pos-13a-member',
      });
      expect(
        getDb().participations.some((item) => item.id === `pi-${id}-s-13a-1` && item.statusCode === 'active'),
      ).toBe(true);
    }
    // 已提交批次不能再次提交；操作键重放返回原回执。
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches/${prepared.batch.batchId}/commit`, {
        operationKey: 'op-commit-2',
      }),
      20147,
    );
    const replay = (
      await call('POST', `${PREFIX}/act-13/allocation-batches/${prepared.batch.batchId}/commit`, {
        operationKey: 'op-commit',
      })
    ).data as { batch: { statusCode: string } };
    expect(replay.batch.statusCode).toBe('committed');
  });

  it('名额不足：按顺序落位，其余进入候补并记名次', async () => {
    await login('linhai');
    toDeferredMode('act-13', 'qualification_rank');
    position('pos-13a-member').capacity = 6;
    await approveAllPending();
    const prepared = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep',
        sessionId: 's-13a',
      })
    ).data as { batch: { batchId: string } };
    const committed = (
      await call('POST', `${PREFIX}/act-13/allocation-batches/${prepared.batch.batchId}/commit`, {
        operationKey: 'op-commit',
      })
    ).data as {
      batch: {
        candidates: {
          registrationId: string;
          resultCode: string | null;
          waitlistRank: number | null;
          waitlistPositionId: string | null;
        }[];
      };
    };
    const byRegistration = new Map(committed.batch.candidates.map((item) => [item.registrationId, item]));
    // 报名时间：r-13-101 < r-13-102 < r-13-103，只剩 1 个名额。
    expect(byRegistration.get('r-13-101')).toMatchObject({
      resultCode: 'allocated',
      waitlistRank: null,
      waitlistPositionId: null,
    });
    expect(byRegistration.get('r-13-102')).toMatchObject({
      resultCode: 'waitlisted',
      waitlistRank: 1,
      waitlistPositionId: 'pos-13a-member',
    });
    expect(byRegistration.get('r-13-103')).toMatchObject({
      resultCode: 'waitlisted',
      waitlistRank: 2,
      waitlistPositionId: 'pos-13a-member',
    });
    expect(registration('r-13-102')).toMatchObject({ statusCode: 'waitlisted', waitlistPosition: 1 });
    expect(registration('r-13-103')).toMatchObject({ statusCode: 'waitlisted', waitlistPosition: 2 });
    expect(
      getDb().participations.filter(
        (item) => item.positionId === 'pos-13a-member' && item.statusCode === 'active',
      ),
    ).toHaveLength(6);
  });

  it('资格不通过：候选记为未入选，报名头转为未通过', async () => {
    await login('linhai');
    toDeferredMode('act-13', 'qualification_rank');
    await approveAllPending();
    // 审批时规则还不存在；冻结前新增一条 block 规则，候选按新规则判定。
    getDb().qualificationRules['act-13'] = [
      {
        scope: { sessionId: null, positionId: null },
        version: 1,
        rules: [
          {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            codes: ['level-5', 'level-6', 'level-7'],
            message: '需 5 级及以上',
            warnScore: null,
            sortOrder: 0,
          },
        ],
      },
    ];
    const prepared = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep',
        sessionId: 's-13a',
      })
    ).data as {
      batch: {
        batchId: string;
        candidates: {
          registrationId: string;
          qualificationResultCode: string;
          qualificationScore: string | null;
        }[];
      };
    };
    // m-05 level-2、m-06 level-1、m-12 level-2 都不满足。
    expect(
      prepared.batch.candidates.every(
        (item) => item.qualificationResultCode === 'fail' && item.qualificationScore === null,
      ),
    ).toBe(true);
    const committed = (
      await call('POST', `${PREFIX}/act-13/allocation-batches/${prepared.batch.batchId}/commit`, {
        operationKey: 'op-commit',
      })
    ).data as {
      batch: { candidates: { resultCode: string | null }[] };
    };
    expect(committed.batch.candidates.every((item) => item.resultCode === 'not_selected')).toBe(true);
    expect(registration('r-13-101')).toMatchObject({ statusCode: 'reject', sessionId: null });
    expect(getDb().participations.some((item) => item.registrationId === 'r-13-101')).toBe(false);
  });

  it('抽签：提交时公开种子并给出抽签序号，同一份数据可复现', async () => {
    const run = async () => {
      resetDb();
      await login('linhai');
      toDeferredMode('act-13', 'lottery');
      await approveAllPending();
      const prepared = (
        await call('POST', `${PREFIX}/act-13/allocation-batches`, {
          operationKey: 'op-prep',
          sessionId: 's-13a',
        })
      ).data as {
        batch: {
          batchId: string;
          randomSeedReveal: string | null;
          candidates: { qualificationScore: string | null; lotteryOrder: number | null }[];
        };
      };
      expect(prepared.batch.randomSeedReveal).toBeNull();
      expect(
        prepared.batch.candidates.every(
          (item) => item.qualificationScore === null && item.lotteryOrder === null,
        ),
      ).toBe(true);
      const committed = (
        await call('POST', `${PREFIX}/act-13/allocation-batches/${prepared.batch.batchId}/commit`, {
          operationKey: 'op-commit',
        })
      ).data as {
        batch: {
          randomSeedReveal: string | null;
          candidates: { registrationId: string; lotteryOrder: number | null; resultCode: string | null }[];
        };
      };
      expect(committed.batch.randomSeedReveal).toMatch(/^[0-9a-f-]{64,}$/u);
      expect(committed.batch.candidates.map((item) => item.lotteryOrder).sort()).toEqual([1, 2, 3]);
      return committed.batch.candidates
        .sort((left, right) => (left.lotteryOrder ?? 0) - (right.lotteryOrder ?? 0))
        .map((item) => item.registrationId);
    };
    const first = await run();
    const second = await run();
    expect(second).toEqual(first);
  });

  it('作废：冻结中的直接作废；已提交的释放名额并让报名回到待审', async () => {
    await login('linhai');
    toDeferredMode('act-13', 'qualification_rank');
    await approveAllPending();
    const preparing = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep',
        sessionId: 's-13a',
      })
    ).data as { batch: { batchId: string } };
    const voided = (
      await call('POST', `${PREFIX}/act-13/allocation-batches/${preparing.batch.batchId}/void`, {
        operationKey: 'op-void',
        reason: '候选有误',
      })
    ).data as {
      commandCode: string;
      batch: { statusCode: string; voidReason: string | null; voidedAt: string | null };
    };
    expect(voided).toMatchObject({ commandCode: 'void' });
    expect(voided.batch).toMatchObject({ statusCode: 'voided', voidReason: '候选有误' });
    expect(voided.batch.voidedAt).not.toBeNull();
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches/${preparing.batch.batchId}/void`, {
        operationKey: 'op-void-2',
        reason: '重复',
      }),
      20147,
    );
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches/${preparing.batch.batchId}/void`, {
        operationKey: 'op-void-3',
        reason: '  ',
      }),
      40000,
    );

    // 作废后可以重新冻结并提交，再作废已提交批次。
    const second = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep-2',
        sessionId: 's-13a',
      })
    ).data as { batch: { batchId: string } };
    await call('POST', `${PREFIX}/act-13/allocation-batches/${second.batch.batchId}/commit`, {
      operationKey: 'op-commit',
    });
    const released = (
      await call('POST', `${PREFIX}/act-13/allocation-batches/${second.batch.batchId}/void`, {
        operationKey: 'op-void-4',
        reason: '岗位调整',
      })
    ).data as {
      batch: { statusCode: string; candidates: { resultCode: string | null; lotteryOrder: number | null }[] };
    };
    expect(released.batch.statusCode).toBe('voided');
    expect(released.batch.candidates.every((item) => item.resultCode === null)).toBe(true);
    expect(registration('r-13-101')).toMatchObject({
      statusCode: 'pending',
      sessionId: null,
      positionId: null,
      reviewedAt: null,
    });
    expect(
      getDb().participations.some(
        (item) => item.id === 'pi-r-13-101-s-13a-1' && item.statusCode === 'active',
      ),
    ).toBe(false);
  });

  it('已提交批次与现况不一致时不可作废（20147）', async () => {
    await login('linhai');
    toDeferredMode('act-13', 'qualification_rank');
    await approveAllPending();
    const prepared = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep',
        sessionId: 's-13a',
      })
    ).data as { batch: { batchId: string } };
    await call('POST', `${PREFIX}/act-13/allocation-batches/${prepared.batch.batchId}/commit`, {
      operationKey: 'op-commit',
    });
    // 冻结后资格规则变了：提交前就应被拒。
    const other = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep-x',
        sessionId: 's-13a',
        positionId: 'pos-13a-coach',
      })
    ).data as { batch: { batchId: string } };
    expect(other.batch.batchId).not.toBe(prepared.batch.batchId);

    // 落位后已有打卡：作废会破坏考勤事实，拒绝。
    const participation = getDb().participations.find((item) => item.id === 'pi-r-13-101-s-13a-1');
    getDb().punchEvents.push({
      id: 'pe-test-1',
      activityId: 'act-13',
      sessionId: 's-13a',
      participationIdentityId: participation!.id,
      memberId: 'm-05',
      eventTypeCode: 'check_in',
      occurredAt: new Date().toISOString(),
      eventKey: 'test-1',
      sourceCode: 'staff',
      longitude: null,
      latitude: null,
      accuracy: null,
      distanceMeters: null,
      geoVerified: false,
      lowAccuracy: false,
      reason: null,
      targetEventId: null,
    });
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches/${prepared.batch.batchId}/void`, {
        operationKey: 'op-void',
        reason: '测试',
      }),
      20147,
    );
    expect(
      getDb().allocationBatches.find((item) => item.batchId === prepared.batch.batchId)?.statusCode,
    ).toBe('committed');
  });

  it('冻结后事实漂移：候选被取消后提交被拒（20147）', async () => {
    await login('linhai');
    toDeferredMode('act-13', 'qualification_rank');
    await approveAllPending();
    const prepared = (
      await call('POST', `${PREFIX}/act-13/allocation-batches`, {
        operationKey: 'op-prep',
        sessionId: 's-13a',
      })
    ).data as { batch: { batchId: string } };
    await call('PATCH', `${PREFIX}/act-13/registrations/r-13-102/cancel`, { cancelReason: '临时退出' });
    await expectCode(
      call('POST', `${PREFIX}/act-13/allocation-batches/${prepared.batch.batchId}/commit`, {
        operationKey: 'op-commit',
      }),
      20147,
    );
    expect(getDb().participations.some((item) => item.registrationId === 'r-13-101')).toBe(false);
  });
});

describe('现场补录', () => {
  const onsite = (body: Record<string, unknown>) =>
    call('POST', `${PREFIX}/act-01/onsite-participations`, body);

  it('有报名表时前场可补录，后场仍需填表，补录不伪造回答或打卡', async () => {
    await login('chenlan');
    ensureInsurance('m-15', '2020-01-01', '2030-12-31');
    const db = getDb();
    db.registrationForms['act-01'] = db.registrationForms['act-13'];
    const first = db.sessions.find((s) => s.id === 's-01a')!;
    first.endAt = new Date(Date.now() - 60_000).toISOString();
    const total = db.punchEvents.length;
    registration('r-01-104').answers = [{ fieldCode: 'note', value: '已取消的旧答卷' }];
    registration('r-01-104').formVersion = 1;
    expect((await call('GET', PREFIX + '/act-01')).data).toMatchObject({ canAddOnsiteParticipation: true });
    await expectCode(onsite({
      operationKey: 'current', memberId: 'm-15', sessionId: 's-01b', positionId: 'pos-01b-member', reason: '增援',
    }), 21039);
    await onsite({
      operationKey: 'earlier', memberId: 'm-15', sessionId: 's-01a', positionId: 'pos-01a-member', reason: '到场',
    });
    expect(db.punchEvents).toHaveLength(total);
    expect(registration('r-01-104').answers).toEqual([]);
    expect(db.participations.find((p) => p.memberId === 'm-15' && p.sessionId === first.id))
      .toMatchObject({ requiresAttendanceTimes: true });
  });

  it('已在另一场录取的人可补本场，原答卷和另一场身份不受影响，同场仍不可重复', async () => {
    await login('chenlan');
    ensureInsurance('m-04', '2020-01-01', '2030-12-31');
    const db = getDb();
    db.registrationForms['act-01'] = db.registrationForms['act-13'];
    const original = registration('r-01-003');
    original.formVersion = 1;
    original.answers = [{ fieldCode: 'note', value: '原有答卷' }];
    db.sessions.find((s) => s.id === 's-01b')!.endAt = new Date(Date.now() - 60_000).toISOString();
    activity('act-01').capacity = new Set(db.participations
      .filter((p) => p.activityId === 'act-01' && p.statusCode === 'active').map((p) => p.memberId)).size;
    const body = { memberId: 'm-04', sessionId: 's-01b', positionId: 'pos-01b-member', reason: '补另一场' };
    await onsite({ ...body, operationKey: 'second-session' });
    expect(original.answers).toEqual([{ fieldCode: 'note', value: '原有答卷' }]);
    expect(db.participations.filter((p) => p.registrationId === original.id && p.statusCode === 'active'))
      .toMatchObject([{ sessionId: 's-01a' }, { sessionId: 's-01b', requiresAttendanceTimes: true }]);
    await expectCode(onsite({ ...body, operationKey: 'same-session' }), 21030);
  });

  it('活动提前终止后仍可把到场队员补入名单，必须补齐到离时间', async () => {
    await login('chenlan');
    ensureInsurance('m-15', '2020-01-01', '2030-12-31');
    const event = activity('act-01');
    event.startAt = new Date(Date.now() - 3600_000).toISOString();
    event.endAt = new Date(Date.now() + 3600_000).toISOString();
    event.statusCode = 'terminated';
    event.terminatedAt = new Date(Date.now() - 600_000).toISOString();
    const read = async () => (await call('GET', PREFIX + '/act-01/settlement')).data;
    expect(await read()).toMatchObject({
      activityStatusCode: 'terminated', attendancePreparation: { canAddOnsiteParticipation: true },
    });
    await onsite({
      operationKey: 'terminated-before-end', memberId: 'm-15', sessionId: 's-01a',
      positionId: 'pos-01a-member', reason: '已在纸质表登记',
    });
    expect(await read()).toMatchObject({
      gaps: expect.arrayContaining([{ gapCode: 'onsite_times_missing', count: 1 }]),
    });
  });

  it('活动后补录的人在核实到离时间前阻止封场，预先报名但没有打卡的人不受影响', async () => {
    await login('chenlan');
    ensureInsurance('m-15', '2020-01-01', '2030-12-31');
    const app = activity('act-01');
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    app.startAt = ago(180);
    app.endAt = ago(30);
    const db = getDb();
    db.sessions.find((s) => s.id === 's-01a')!.startAt = app.startAt;
    // Pure paper attendance with no imports or pending offline reviews.
    db.onsite[app.id].reviewItems = [];
    db.punchEvents = db.punchEvents.filter((e) => e.activityId !== app.id);
    const path = `${PREFIX}/act-01`;
    const receipt = (
      await onsite({
        operationKey: 'after-end',
        memberId: 'm-15',
        sessionId: 's-01a',
        positionId: 'pos-01a-member',
        reason: '纸质签到表第二页',
      })
    ).data as { participationIdentityId: string };
    const read = async () =>
      ((await call('GET', `${path}/settlement`)).data as { gaps: { gapCode: string }[] }).gaps;
    expect(await read()).toContainEqual({ gapCode: 'onsite_times_missing', count: 1 });
    const walkIn = db.participations.find((row) => row.id === receipt.participationIdentityId)!;
    delete walkIn.requiresAttendanceTimes;
    expect(await read()).toContainEqual({ gapCode: 'onsite_times_missing', count: 1 });
    walkIn.requiresAttendanceTimes = false;
    expect(await read()).not.toContainEqual(expect.objectContaining({ gapCode: 'onsite_times_missing' }));
    walkIn.requiresAttendanceTimes = true;
    app.endAt = new Date(Date.now() + 5_000).toISOString();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now()+10_000);
      expect(await read()).toContainEqual({ gapCode: 'onsite_times_missing', count: 1 });
      await expectCode(call('POST', `${path}/evidence-seals`), 20042);
    } finally {
      vi.useRealTimers();
      app.endAt = ago(30);
    }
    await call('POST', `${path}/sessions/s-01a/manual-attendance`, {
      operationKey: 'confirmed-walkin',
      mode: 'paper',
      reason: '按原件逐行核实',
      confirmed: true,
      items: [
        {
          participationIdentityId: receipt.participationIdentityId,
          checkInAt: ago(120),
          checkOutAt: ago(60),
        },
      ],
    });
    expect(await read()).not.toContainEqual(expect.objectContaining({ gapCode: 'onsite_times_missing' }));
    const first = (await call('POST', `${path}/evidence-seals`)).data as {sealId: string};
    const unlock = () => call('POST', `${path}/evidence-seals/unlock`, { expectedSealId: first.sealId });
    expect((await call('GET', `${path}/settlement`)).data).toMatchObject({canUnlockAttendance: true});
    expect((await unlock()).data).toEqual({activityId: 'act-01', supersededSealId: first.sealId});
    const second = (await call('POST', `${path}/evidence-seals`)).data as {sealId: string};
    expect(second.sealId).not.toBe(first.sealId);
    await expectCode(unlock(), 20045);
    expect((await call('GET', `${path}/settlement`)).data).toMatchObject({seal: {id: second.sealId}});
  });

  it('复用已取消的报名头，直接落位并占用名额', async () => {
    await login('chenlan');
    ensureInsurance('m-15', '2020-01-01', '2030-12-31');
    const receipt = (
      await onsite({
        operationKey: 'op-onsite-1',
        memberId: 'm-15',
        sessionId: 's-01a',
        positionId: 'pos-01a-member',
        reason: '现场增援',
      })
    ).data as {
      registrationId: string;
      registrationRevisionId: string;
      participationIdentityId: string;
      statusCode: string;
      sourceCode: string;
      positionId: string | null;
      approvedAt: string;
    };
    expect(receipt).toMatchObject({
      registrationId: 'r-01-104',
      registrationRevisionId: 'r-01-104-r2',
      participationIdentityId: 'pi-r-01-104-s-01a-2',
      statusCode: 'pass',
      sourceCode: 'onsite',
      positionId: 'pos-01a-member',
    });
    expect(registration('r-01-104')).toMatchObject({
      statusCode: 'pass',
      sessionId: 's-01a',
      positionId: 'pos-01a-member',
      sourceCode: 'onsite',
      reviewNote: '现场增援',
    });

    // 同一操作键重放原回执；换键再补录同一场次 21030。
    const replay = (
      await onsite({
        operationKey: 'op-onsite-1',
        memberId: 'm-15',
        sessionId: 's-01a',
        positionId: 'pos-01a-member',
        reason: '现场增援',
      })
    ).data as { participationIdentityId: string };
    expect(replay.participationIdentityId).toBe(receipt.participationIdentityId);
    await expectCode(
      onsite({
        operationKey: 'op-onsite-2',
        memberId: 'm-15',
        sessionId: 's-01a',
        positionId: 'pos-01a-member',
        reason: '重复补录',
      }),
      21030,
    );
    expect(getDb().participations.filter((item) => item.registrationId === 'r-01-104')).toHaveLength(1);
  });

  it('校验顺序：场次 → 岗位 → 报名表 → 队员 → 资格 / 保险 → 状态 → 名额', async () => {
    await login('chenlan');
    ensureInsurance('m-15', '2020-01-01', '2030-12-31');
    await expectCode(
      onsite({
        operationKey: 'k1',
        memberId: 'm-15',
        sessionId: 's-02a',
        positionId: 'pos-02a-member',
        reason: '越界',
      }),
      40000,
    );
    await expectCode(
      onsite({ operationKey: 'k2', memberId: 'm-15', sessionId: 's-01a', reason: '没选岗位' }),
      21035,
    );
    await expectCode(
      onsite({
        operationKey: 'k3',
        memberId: 'm-15',
        sessionId: 's-01a',
        positionId: 'pos-01b-member',
        reason: '岗位不属于该场次',
      }),
      40000,
    );
    await expectCode(
      onsite({
        operationKey: 'k4',
        memberId: 'm-99',
        sessionId: 's-01a',
        positionId: 'pos-01a-member',
        reason: '未知队员',
      }),
      15001,
    );
    await expectCode(
      onsite({
        operationKey: 'k5',
        memberId: 'm-03',
        sessionId: 's-01a',
        positionId: 'pos-01a-member',
        reason: '志愿者',
      }),
      21040,
    );
    await expectCode(
      onsite({
        operationKey: 'k6',
        memberId: 'm-15',
        sessionId: 's-01a',
        positionId: 'pos-01a-member',
        reason: '  ',
      }),
      40000,
    );
    // 已通过的队员（m-02）与已有参与身份的不可再补录。
    await expectCode(
      onsite({
        operationKey: 'k7',
        memberId: 'm-02',
        sessionId: 's-01b',
        positionId: 'pos-01b-member',
        reason: '已在名单',
      }),
      21030,
    );
    // 岗位满员。
    position('pos-01a-member').capacity = 9;
    await expectCode(
      onsite({
        operationKey: 'k8',
        memberId: 'm-15',
        sessionId: 's-01a',
        positionId: 'pos-01a-member',
        reason: '满员',
      }),
      21032,
    );

    // act-13 有报名表且场次未结束 → 21039。
    await login('linhai');
    await expectCode(
      call('POST', `${PREFIX}/act-13/onsite-participations`, {
        operationKey: 'k9',
        memberId: 'm-01',
        sessionId: 's-13a',
        positionId: 'pos-13a-member',
        reason: '现场',
      }),
      21039,
    );
  });
});
