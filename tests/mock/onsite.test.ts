import { beforeEach, describe, expect, it } from 'vitest';
import { openSegmentOf } from '@/mock/domain/segments';
import { DEMO_VENUE, receiptOf } from '@/mock/domain/punch';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { ensureSettlement } from '@/mock/handlers/settlement';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import { hash, mockToken } from '@/mock/kit';

const P = '/api/app/v1/my/managed-activities/act-01';
const ONSITE = `${P}/onsite`;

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

const near = {
  longitude: DEMO_VENUE.longitude + 0.0002,
  latitude: DEMO_VENUE.latitude + 0.0002,
  accuracy: 12,
};
const far = { longitude: 113.2, latitude: 23.1, accuracy: 12 };

function identityOf(memberId: string, sessionId = 's-01a'): string {
  const identity = getDb().participations.find(
    (item) => item.memberId === memberId && item.sessionId === sessionId,
  );
  if (!identity) throw new Error(`seed: 缺少参与身份 ${memberId}/${sessionId}`);
  return identity.id;
}

function memberCredential(memberId: string, expiresInMs = 60_000): string {
  const now = new Date();
  return mockToken({
    v: 1,
    purpose: 'attendance-member-credential',
    userId: `u-${memberId}`,
    memberId,
    credentialVersion: 0,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + expiresInMs).toISOString(),
    nonce: hash(memberId, now.getTime()).slice(0, 16),
  });
}

interface Receipt {
  eventId: string;
  eventTypeCode: string;
  segmentStatusCode: string;
  nextAllowedAction: string;
  geoVerified: boolean;
}

interface JobReceipt {
  jobId: string;
  statusCode: string;
  total: number;
  succeeded: number;
  failed: number;
  skipped: number;
  replayed: boolean;
}

/** 轮询任务进度：演示数据每 300 毫秒处理一项，轮询间隔要跨过这个步长。 */
async function settle(jobId: string): Promise<JobReceipt> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const receipt = (await call('GET', `${ONSITE}/bulk-punch-jobs/${jobId}`)).data as JobReceipt;
    if (['succeeded', 'partial_failed', 'failed'].includes(receipt.statusCode)) return receipt;
    await new Promise((resolve) => setTimeout(resolve, 320));
  }
  throw new Error(`批任务 ${jobId} 没有收束`);
}

beforeEach(() => {
  resetDb();
});

describe('判权', () => {
  it('未登录 40100；非考勤责任人 30100', async () => {
    await expectCode(call('GET', `${P}/check-ins`), 40100);
    await login('linhai');
    await expectCode(call('GET', `${P}/check-ins`), 30100);
    await expectCode(
      call('POST', `${ONSITE}/sessions/s-01a/proxy-punch`, {
        actionCode: 'check_in',
        eventKey: 'e-1',
        participationIdentityId: identityOf('m-02'),
        reason: '代签',
      }),
      30100,
    );
    await expectCode(call('GET', `${P}/sessions/s-01a/qr-credentials`), 30100);
  });

  it('考勤协办可以读打卡记录；已结束活动不能再签发签到码', async () => {
    await login('linhai');
    const checkIns = (await call('GET', '/api/app/v1/my/managed-activities/act-05/check-ins')).data as {
      total: number;
    };
    expect(checkIns.total).toBeGreaterThan(0);

    await login('chenlan');
    await expectCode(
      call('POST', '/api/app/v1/my/managed-activities/act-06/sessions/s-06a/qr-credentials/check-in/issue', {
        operationKey: 'op-issue-1',
      }),
      20030,
    );
    await expectCode(
      call('POST', `${P}/sessions/s-01a/qr-credentials/walk-in/issue`, { operationKey: 'op-issue-2' }),
      40000,
    );
  });
});

describe('签到码', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  it('列表只回版本与状态；重签发递增版本并作废旧码', async () => {
    const list = (await call('GET', `${P}/sessions/s-01a/qr-credentials`)).data as {
      credentialId: string;
      actionCode: string;
      credentialVersion: number;
      statusCode: string;
      token?: string;
    }[];
    expect(list.map((item) => [item.actionCode, item.credentialVersion, item.statusCode])).toEqual([
      ['check_in', 1, 'active'],
      ['check_out', 1, 'active'],
    ]);
    expect(list.every((item) => !('token' in item))).toBe(true);

    const issued = (
      await call('POST', `${P}/sessions/s-01a/qr-credentials/check-in/issue`, { operationKey: 'op-issue-1' })
    ).data as {
      credentialId: string;
      credentialVersion: number;
      statusCode: string;
      validFrom: string;
      validUntil: string;
    };
    const activity = getDb().activities.find((item) => item.id === 'act-01');
    expect(issued).toMatchObject({
      credentialVersion: 2,
      statusCode: 'active',
      // 该场次比活动早开始、早结束，签发范围只包含交集。
      validFrom: activity?.startAt,
      validUntil: getDb().sessions.find((s) => s.id === 's-01a')?.endAt,
    });

    const after = (await call('GET', `${P}/sessions/s-01a/qr-credentials`)).data as {
      credentialId: string;
      statusCode: string;
    }[];
    expect(after.find((item) => item.credentialId === 'qr-01a-in')?.statusCode).toBe('revoked');
    expect(after.find((item) => item.credentialId === issued.credentialId)?.statusCode).toBe('active');

    // 同键同意图重放；同键换动作冲突。
    const replay = (
      await call('POST', `${P}/sessions/s-01a/qr-credentials/check-in/issue`, { operationKey: 'op-issue-1' })
    ).data as { credentialId: string };
    expect(replay.credentialId).toBe(issued.credentialId);
    await expectCode(
      call('POST', `${P}/sessions/s-01a/qr-credentials/check-out/issue`, { operationKey: 'op-issue-1' }),
      22087,
    );
  });

  it('作废后不能再作废，也不能再渲染；有效码渲染为 SVG', async () => {
    const rendered = await dispatch(
      { method: 'POST', path: `${P}/qr-credentials/qr-01a-in/render` },
      new FormData(),
    );
    expect(rendered.svg).toContain('<svg');
    expect(rendered.data).toBeUndefined();

    const revoked = (
      await call('POST', `${P}/qr-credentials/qr-01a-in/revoke`, {
        operationKey: 'op-revoke-1',
        reason: '二维码外泄',
      })
    ).data as { statusCode: string; revokedAt: string | null };
    expect(revoked).toMatchObject({ statusCode: 'revoked' });
    expect(revoked.revokedAt).toBeTruthy();

    const replay = (
      await call('POST', `${P}/qr-credentials/qr-01a-in/revoke`, {
        operationKey: 'op-revoke-1',
        reason: '二维码外泄',
      })
    ).data as { statusCode: string };
    expect(replay.statusCode).toBe('revoked');
    await expectCode(
      call('POST', `${P}/qr-credentials/qr-01a-in/revoke`, {
        operationKey: 'op-revoke-2',
        reason: '重复作废',
      }),
      22085,
    );
    await expectCode(
      dispatch({ method: 'POST', path: `${P}/qr-credentials/qr-01a-in/render` }, new FormData()),
      22085,
    );
    await expectCode(
      call('POST', `${P}/qr-credentials/qr-missing/revoke`, {
        operationKey: 'op-revoke-3',
        reason: '不存在',
      }),
      22084,
    );
    await expectCode(
      call('POST', `${P}/qr-credentials/qr-01a-out/revoke`, { operationKey: 'op-revoke-4' }),
      40000,
    );
  });

  it('已结束活动的签到码显示为过期或已作废', async () => {
    const list = (await call('GET', '/api/app/v1/my/managed-activities/act-04/sessions/s-04a/qr-credentials'))
      .data as { credentialId: string; statusCode: string }[];
    expect(Object.fromEntries(list.map((item) => [item.credentialId, item.statusCode]))).toEqual({
      'qr-04a-in-v1': 'revoked',
      'qr-04a-in-v2': 'expired',
      'qr-04a-out-v1': 'expired',
    });
  });
});

describe('工作人员扫码与代签', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  const staffScan = (body: Record<string, unknown>) =>
    call('POST', `${ONSITE}/sessions/s-01a/staff-scan`, body);

  it('人工确认签到 → 签退：防重、定位、服务段状态都生效', async () => {
    const identity = identityOf('m-02');
    const checkIn = (body: Record<string, unknown>) =>
      staffScan({
        actionCode: 'check_in',
        manualConfirmation: { participationIdentityId: identity, reason: '手机没电' },
        ...body,
      });

    await expectCode(checkIn({ eventKey: 'e-1' }), 22090);
    await expectCode(checkIn({ eventKey: 'e-2', location: far }), 22091);

    const receipt = (await checkIn({ eventKey: 'e-3', location: near })).data as Receipt;
    expect(receipt).toMatchObject({
      eventTypeCode: 'check_in',
      segmentStatusCode: 'open',
      nextAllowedAction: 'check_out',
      geoVerified: true,
    });
    expect(getDb().punchEvents.find((event) => event.id === receipt.eventId)).toMatchObject({
      sourceCode: 'staff',
      memberId: 'm-02',
      reason: '手机没电',
    });

    const replay = (await checkIn({ eventKey: 'e-3', location: near })).data as Receipt;
    expect(replay.eventId).toBe(receipt.eventId);
    await expectCode(checkIn({ eventKey: 'e-3', location: far }), 22088);

    await expectCode(checkIn({ eventKey: 'e-4', location: near }), 22092);
    await expectCode(
      staffScan({
        actionCode: 'check_out',
        manualConfirmation: { participationIdentityId: identityOf('m-04'), reason: '未签到' },
        eventKey: 'e-5',
        location: near,
      }),
      22093,
    );
    await expectCode(
      staffScan({
        actionCode: 'check_out',
        manualConfirmation: { participationIdentityId: identity, reason: '马上签退' },
        eventKey: 'e-6',
        location: near,
      }),
      22094,
    );

    // 孙博已签到超过 30 分钟，可以由工作人员签退。
    const closed = (
      await staffScan({
        actionCode: 'check_out',
        manualConfirmation: { participationIdentityId: identityOf('m-05'), reason: '离场' },
        eventKey: 'e-7',
        location: near,
      })
    ).data as Receipt;
    expect(closed).toMatchObject({
      eventTypeCode: 'check_out',
      segmentStatusCode: 'closed_valid',
      nextAllowedAction: 'check_in',
    });
  });

  it('成员凭证与人工确认二选一；凭证无效按二维码不存在处理', async () => {
    await expectCode(staffScan({ actionCode: 'check_in', eventKey: 'e-1' }), 40000);
    await expectCode(
      staffScan({
        actionCode: 'check_in',
        eventKey: 'e-2',
        manualConfirmation: { participationIdentityId: identityOf('m-02'), reason: '重复' },
        memberCredential: memberCredential('m-02'),
        location: near,
      }),
      40000,
    );
    await expectCode(
      staffScan({ actionCode: 'check_in', eventKey: 'e-3', memberCredential: 'not-a-token', location: near }),
      22084,
    );
    await expectCode(
      staffScan({
        actionCode: 'check_in',
        eventKey: 'e-4',
        memberCredential: memberCredential('m-02', -60_000),
        location: near,
      }),
      22084,
    );
    await expectCode(
      staffScan({
        actionCode: 'check_in',
        eventKey: 'e-5',
        memberCredential: memberCredential('m-03'),
        location: near,
      }),
      40000,
    );

    const receipt = (
      await staffScan({
        actionCode: 'check_in',
        eventKey: 'e-6',
        memberCredential: memberCredential('m-02'),
        location: near,
      })
    ).data as Receipt;
    expect(receipt.segmentStatusCode).toBe('open');
    expect(getDb().punchEvents.find((event) => event.id === receipt.eventId)).toMatchObject({
      memberId: 'm-02',
      sourceCode: 'staff',
    });
  });

  it('要求定位时可无定位代签，仍拒绝不完整和越界坐标，重放不多记一次', async () => {
    const path = `${ONSITE}/sessions/s-01a/proxy-punch`;
    const body = {
      actionCode: 'check_in',
      eventKey: 'indoor-proxy',
      participationIdentityId: identityOf('m-02'),
      reason: '室内定位失败，已核对本人',
    };
    await expectCode(call('POST', path, { ...body, location: null }), 40000);
    await expectCode(call('POST', path, { ...body, location: { longitude: null, latitude: null } }), 40000);
    await expectCode(call('POST', path, { ...body, location: { accuracy: 9 } }), 22090);
    await expectCode(call('POST', path, { ...body, location: { latitude: near.latitude } }), 22090);
    await expectCode(call('POST', path, { ...body, location: far }), 22091);
    const receipt = (await call('POST', path, body)).data as Receipt;
    expect(receipt).toMatchObject({ geoVerified: false, distanceMeters: null });
    expect((await call('POST', path, body)).data).toMatchObject({ eventId: receipt.eventId });
    expect(getDb().punchEvents.filter((event) => event.eventKey === body.eventKey)).toEqual([
      expect.objectContaining({ sourceCode: 'proxy', reason: body.reason, longitude: null, latitude: null, geoVerified: false }),
    ]);
  });

  it('代签写入、作废后按当前场次重读原事件，不另列作废命令', async () => {
    const participationIdentityId = identityOf('m-02');
    const session = ONSITE + '/sessions/s-01a';
    const read = async () => (await call('GET', session + '/punch-events', undefined, {page:1,pageSize:50})).data as {
      items: { eventId: string }[];
      total: number;
    };
    const before = await read();
    const receipt = (await call('POST', session + '/proxy-punch', {
      actionCode: 'check_in', eventKey: 'onsite-read', participationIdentityId, reason: '现场核实',
    })).data as Receipt;
    const after = await read();
    expect(after.total).toBe(before.total + 1);
    expect(after.items).toContainEqual(expect.objectContaining({
      eventId: receipt.eventId, participationIdentityId, eventType: 'check_in', state: 'active', canCorrect: true,
    }));
    await call('POST', ONSITE + '/punch-events/' + receipt.eventId + '/void', {
      operationKey: 'void-onsite-read', reason: '核对签到错误',
    });
    const corrected = await read();
    expect(corrected.total).toBe(after.total);
    expect(corrected.items).toContainEqual(expect.objectContaining({
      eventId: receipt.eventId, participationIdentityId, state: 'voided', canCorrect: false,
    }));
    await expectCode(call('GET', ONSITE + '/sessions/other/punch-events'), 40000);
  });

  it('代签必须写原因，事件来源记为 proxy', async () => {
    const body = {
      actionCode: 'check_in',
      eventKey: 'e-1',
      participationIdentityId: identityOf('m-02'),
      location: near,
    };
    await expectCode(call('POST', `${ONSITE}/sessions/s-01a/proxy-punch`, body), 40000);
    await expectCode(call('POST', `${ONSITE}/sessions/s-01a/proxy-punch`, { ...body, reason: '   ' }), 40000);

    const receipt = (
      await call('POST', `${ONSITE}/sessions/s-01a/proxy-punch`, { ...body, reason: '队员迟到，负责人代签' })
    ).data as Receipt;
    expect(getDb().punchEvents.find((event) => event.id === receipt.eventId)).toMatchObject({
      sourceCode: 'proxy',
      reason: '队员迟到，负责人代签',
    });
  });
});

describe('提前离场与事件更正', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  it('历史提前离场仍展示零时长，不能通过原入口追加新事件', async () => {
    const historical = getDb().punchEvents.find((event) => event.eventTypeCode === 'early_departure_close')!;
    expect(receiptOf(historical, 'check_in', new Date())).toMatchObject({
      eventId: historical.id,
      eventTypeCode: 'early_departure_close',
      segmentStatusCode: 'closed_zero',
      nextAllowedAction: 'check_in',
    });
    const body = { participationIdentityId: identityOf('m-05'), eventKey: 'e-1' };
    await expectCode(call('POST', `${ONSITE}/sessions/s-01a/early-departure-close`, body), 22095);
    const before = structuredClone(getDb().punchEvents);
    for (const member of ['m-02', 'm-05']) {
      await expectCode(call('POST', `${ONSITE}/sessions/s-01a/early-departure-close`, {
        ...body, participationIdentityId: identityOf(member), reason: '提前离场',
      }), 40000);
    }
    expect(getDb().punchEvents).toEqual(before);
    const checkIns = (await call('GET', `${P}/check-ins`, undefined, { pageSize: 100 })).data as {
      items: { member: { id: string }; checkOutAt: string | null }[];
    };
    expect(checkIns.items.find((item) => item.member.id === 'm-05')).toMatchObject({ checkOutAt: null });
    expect(openSegmentOf(getDb(), 'act-01', 's-01a', identityOf('m-05'))).toMatchObject({ checkOutAt: null });
  });

  it('活动终止也不能用旧入口关掉未签退记录', async () => {
    const activity = getDb().activities.find((item) => item.id === 'act-01')!;
    const session = getDb().sessions.find((item) => item.id === 's-01a')!;
    activity.statusCode = 'terminated';
    session.checkOutOpenAt = activity.endAt;
    const before = structuredClone(getDb().punchEvents);
    await expectCode(call('POST', `${ONSITE}/sessions/s-01a/early-departure-close`, {
      participationIdentityId: identityOf('m-05'),
      eventKey: 'early-close-after-termination',
      reason: '活动已提前终止',
    }), 40000);
    expect(getDb().punchEvents).toEqual(before);
  });

  it('作废签到事件后服务段消失；同一事件不能更正两次', async () => {
    const checkIn = getDb().punchEvents.find(
      (event) =>
        event.memberId === 'm-05' && event.sessionId === 's-01a' && event.eventTypeCode === 'check_in',
    );
    if (!checkIn) throw new Error('seed: 缺少孙博的签到事件');
    const voidEvent = (body: Record<string, unknown>) =>
      call('POST', `${ONSITE}/punch-events/${checkIn.id}/void`, body);

    const receipt = (await voidEvent({ operationKey: 'op-void-1', reason: '误触签到' })).data as Receipt;
    expect(receipt).toMatchObject({
      eventTypeCode: 'void',
      segmentStatusCode: 'closed_valid',
      nextAllowedAction: 'check_in',
    });
    expect(getDb().punchEvents.find((event) => event.id === receipt.eventId)).toMatchObject({
      targetEventId: checkIn.id,
      sourceCode: 'staff',
    });

    const replay = (await voidEvent({ operationKey: 'op-void-1', reason: '误触签到' })).data as Receipt;
    expect(replay.eventId).toBe(receipt.eventId);
    await expectCode(voidEvent({ operationKey: 'op-void-1', reason: '换个理由' }), 22088);
    await expectCode(voidEvent({ operationKey: 'op-void-2', reason: '再作废一次' }), 22096);
    await expectCode(
      call('POST', `${ONSITE}/punch-events/${receipt.eventId}/void`, {
        operationKey: 'op-void-3',
        reason: '更正事实本身',
      }),
      22096,
    );
    await expectCode(
      call('POST', `${ONSITE}/punch-events/pe-missing/void`, { operationKey: 'op-void-4', reason: '不存在' }),
      40000,
    );
    await expectCode(voidEvent({ operationKey: 'op-void-5' }), 40000);

    const checkIns = (await call('GET', `${P}/check-ins`, undefined, { pageSize: 100 })).data as {
      items: { member: { id: string } }[];
    };
    expect(checkIns.items.some((item) => item.member.id === 'm-05')).toBe(false);
  });

  it('结束后不能把原签到替换为已经越过签退截止的当前时间', async () => {
    const db = getDb();
    const original = db.punchEvents.find(
      (e) => e.memberId === 'm-01' && e.sessionId === 's-01a' && e.eventTypeCode === 'check_in',
    )!;
    db.activities.find((a) => a.id === 'act-01')!.endAt = new Date(Date.now() - 1_000).toISOString();
    const count = db.punchEvents.length;
    await expect(
      call('POST', `${ONSITE}/punch-events/${original.id}/replace`, {
        operationKey: 'no-out-of-period',
        reason: '核对原件',
      }),
    ).rejects.toThrow(/不能用当前时间替换/);
    expect(db.punchEvents).toHaveLength(count);
  });

  it.each(['check_in', 'check_out'])('封场后不可拆开混合来源的到离记录，%s 来自导入', async (type) => {
    const db = getDb();
    const pair = db.punchEvents.filter((e) => e.memberId === 'm-01' && e.sessionId === 's-01a');
    const imported = pair.find((e) => e.eventTypeCode === type)!;
    const other = pair.find((e) => e.eventTypeCode === (type === 'check_in' ? 'check_out' : 'check_in'))!;
    imported.eventKey = 'attendance-import:mix:1';
    imported.sourceCode = 'bulk';
    const state = ensureSettlement(db, 'act-01');
    state.seals.push({
      id: 'sealed-mix', sealRevision: 1, statusCode: 'current', evidenceRevision: 1,
      populationRevision: 1, workflowRevision: 1, manualReviewPendingCount: 0,
      sealedAt: new Date().toISOString(), allWindowsClosedAt: new Date().toISOString(),
      openSegmentCount: 0, populationCountDistinct: 1, populationCountBySession: { 's-01a': 1 },
      contentHash: 'frozen', supersededSealCount: 0,
    });
    const count = db.punchEvents.length;
    for (const action of ['void', 'replace']) {
      await expectCode(call('POST', `${ONSITE}/punch-events/${other.id}/${action}`, {
        operationKey: 'frozen-mixed-' + action,
        reason: '核对混合到离记录',
      }), 20030);
    }
    expect(db.punchEvents).toHaveLength(count);
  });

  it('替换签退事件后服务段按新时间闭合', async () => {
    const checkOut = getDb().punchEvents.find(
      (event) =>
        event.memberId === 'm-01' && event.sessionId === 's-01a' && event.eventTypeCode === 'check_out',
    );
    if (!checkOut) throw new Error('seed: 缺少陈岚的签退事件');
    const before = (await call('GET', `${P}/check-ins`, undefined, { pageSize: 100 })).data as {
      items: { member: { id: string }; checkOutAt: string }[];
    };
    const previous = before.items.find((item) => item.member.id === 'm-01')?.checkOutAt;

    await call('POST', `${ONSITE}/punch-events/${checkOut.id}/replace`, {
      operationKey: 'op-replace-1',
      reason: '按现场记录更正签退时间',
    });
    const after = (await call('GET', `${P}/check-ins`, undefined, { pageSize: 100 })).data as {
      items: { member: { id: string }; checkOutAt: string }[];
    };
    const current = after.items.find((item) => item.member.id === 'm-01')?.checkOutAt;
    expect(current).toBeTruthy();
    expect(current).not.toBe(previous);
    await expectCode(
      call('POST', `${ONSITE}/punch-events/${checkOut.id}/replace`, {
        operationKey: 'op-replace-2',
        reason: '再替换一次',
      }),
      22096,
    );
  });
});

describe('批量打卡', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  const createJob = (body: Record<string, unknown>) =>
    call('POST', `${ONSITE}/sessions/s-01a/bulk-punch-jobs`, body);

  it('按参与身份创建任务，轮询到全部成功', async () => {
    const body = {
      operationKey: 'op-bulk-1',
      actionCode: 'check_in',
      reason: '集结时统一签到',
      participationIdentityIds: [identityOf('m-02'), identityOf('m-11')],
      location: near,
    };
    const created = (await createJob(body)).data as JobReceipt;
    expect(created).toMatchObject({ statusCode: 'processing', total: 2, succeeded: 0, replayed: false });

    const settled = await settle(created.jobId);
    expect(settled).toMatchObject({ statusCode: 'succeeded', total: 2, succeeded: 2, failed: 0 });
    const events = getDb().punchEvents.filter((event) =>
      event.eventKey.startsWith(`attendance-bulk:${created.jobId}:`),
    );
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.sourceCode === 'bulk')).toBe(true);

    const replay = (await createJob(body)).data as JobReceipt;
    expect(replay).toMatchObject({ jobId: created.jobId, replayed: true });
    await expectCode(createJob({ ...body, reason: '换个理由' }), 22088);
  });

  it('部分失败：已签到的人再签到记为失败项', async () => {
    const created = (
      await createJob({
        operationKey: 'op-bulk-2',
        actionCode: 'check_in',
        reason: '统一签到',
        participationIdentityIds: [identityOf('m-02'), identityOf('m-05')],
        location: near,
      })
    ).data as JobReceipt;
    const settled = await settle(created.jobId);
    expect(settled).toMatchObject({ statusCode: 'partial_failed', succeeded: 1, failed: 1 });
    const job = getDb().batchJobs.find((item) => item.jobId === created.jobId);
    expect(job?.items.find((item) => item.itemKey.endsWith(identityOf('m-05')))?.lastErrorCode).toBe('22092');
    expect(job?.completedAt).toBeTruthy();
  });

  it('名单与选择条件二选一；身份不属于本场次按报名无效处理', async () => {
    const base = { operationKey: 'op-bulk-3', actionCode: 'check_in', reason: '统一签到', location: near };
    await expectCode(createJob(base), 40000);
    await expectCode(
      createJob({
        ...base,
        participationIdentityIds: [identityOf('m-02')],
        selection: { mode: 'session-all' },
      }),
      40000,
    );
    await expectCode(createJob({ ...base, participationIdentityIds: [] }), 40000);
    await expectCode(createJob({ ...base, participationIdentityIds: [identityOf('m-02', 's-01b')] }), 22076);
    await expectCode(createJob({ ...base, reason: '' }), 40000);

    // 巡线队员 9 人：4 人已签到未签退可以签退，5 人没有未闭合服务段。
    const created = (
      await createJob({
        ...base,
        actionCode: 'check_out',
        selection: { mode: 'session-all', positionId: 'pos-01a-member' },
      })
    ).data as JobReceipt;
    expect(created.total).toBe(9);
    const settled = await settle(created.jobId);
    expect(settled).toMatchObject({ statusCode: 'partial_failed', succeeded: 4, failed: 5 });
  });
});

describe('离线包与复核', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  function uploadBody(
    packageId: string,
    packageToken: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const sequence = (overrides.sequence as number | undefined) ?? 1;
    const priorHash =
      (overrides.priorHash as string | undefined) ?? hash('offline-chain', packageId, sequence - 1);
    const credential = memberCredential('m-02');
    const eventKey = `offline-${packageId}-${sequence}`;
    const deviceTime = new Date().toISOString();
    const body: Record<string, unknown> = {
      packageToken,
      sequence,
      priorHash,
      eventKey,
      actionCode: 'check_in',
      deviceTime,
      memberCredential: credential,
      location: near,
      signature: '',
      ...overrides,
    };
    const eventPayloadHash = hash(
      'offline-event',
      packageId,
      sequence,
      priorHash,
      eventKey,
      'check_in',
      new Date(deviceTime).toISOString(),
      credential,
      near.longitude,
      near.latitude,
      near.accuracy,
    );
    body.signature = overrides.signature ?? hash('offline-signature', packageToken, eventPayloadHash);
    return body;
  }

  it('签发 → 上传：链与签名正确才落正式事件', async () => {
    const issued = (
      await call('POST', `${ONSITE}/sessions/s-01a/offline-packages`, {
        operationKey: 'op-pkg-1',
        deviceId: 'DEV-TEST-01',
      })
    ).data as {
      package: {
        id: string;
        statusCode: string;
        packageVersion: number;
        nextExpectedSequence: number;
        packageToken?: string;
      };
      packageToken: string;
    };
    expect(issued.package).toMatchObject({
      statusCode: 'active',
      packageVersion: 1,
      nextExpectedSequence: 1,
    });
    expect(issued.package.packageToken).toBeUndefined();
    expect(issued.packageToken.split('.')).toHaveLength(3);

    const replay = (
      await call('POST', `${ONSITE}/sessions/s-01a/offline-packages`, {
        operationKey: 'op-pkg-1',
        deviceId: 'DEV-TEST-01',
      })
    ).data as { package: { id: string } };
    expect(replay.package.id).toBe(issued.package.id);
    await expectCode(
      call('POST', `${ONSITE}/sessions/s-01a/offline-packages`, {
        operationKey: 'op-pkg-2',
        deviceId: 'DEV-TEST-01',
      }),
      40000,
    );

    const upload = (body: Record<string, unknown>) =>
      call('POST', `${ONSITE}/offline-packages/${issued.package.id}/upload`, body);
    await expectCode(
      upload({
        ...uploadBody(issued.package.id, issued.packageToken),
        packageToken: `${issued.packageToken}x`,
      }),
      22097,
    );

    const receipt = (await upload(uploadBody(issued.package.id, issued.packageToken))).data as Receipt;
    expect(receipt).toMatchObject({ eventTypeCode: 'check_in', segmentStatusCode: 'open' });
    expect(getDb().punchEvents.find((event) => event.id === receipt.eventId)?.sourceCode).toBe('offline');

    const again = (await upload(uploadBody(issued.package.id, issued.packageToken))).data as Receipt;
    expect(again.eventId).toBe(receipt.eventId);
    expect(
      getDb().onsite['act-01'].offlinePackages.find((item) => item.id === issued.package.id)
        ?.nextExpectedSequence,
    ).toBe(2);
  });

  it('序号断档、签名无效进入复核；拒绝后离线包作废', async () => {
    const pkg = getDb().onsite['act-01'].offlinePackages.find((item) => item.id === 'op-01a-front');
    if (!pkg) throw new Error('seed: 缺少离线包');
    const upload = (body: Record<string, unknown>) =>
      call('POST', `${ONSITE}/offline-packages/${pkg.id}/upload`, body);

    await expectCode(upload(uploadBody(pkg.id, pkg.packageToken, { sequence: 3 })), 22099);
    const pending = (
      await call('GET', `${ONSITE}/offline-review-items`, undefined, {
        sessionId: 's-01a',
        statusCode: 'pending',
      })
    ).data as {
      items: {
        id: string;
        packageId: string;
        sequence: number;
        anomalyCode: string;
        approvalPolicyCode: string;
        participationIdentityId: string | null;
      }[];
    };
    const staged = pending.items.find((item) => item.packageId === pkg.id);
    expect(staged).toMatchObject({
      sequence: 3,
      anomalyCode: 'sequence_gap',
      approvalPolicyCode: 'reject_only',
      participationIdentityId: identityOf('m-02'),
    });
    expect(getDb().onsite['act-01'].offlinePackages.find((item) => item.id === pkg.id)?.statusCode).toBe(
      'review_required',
    );

    // 包上已有待复核项时，后续上传一律转复核。
    await expectCode(
      upload(uploadBody(pkg.id, pkg.packageToken, { sequence: 1, signature: 'bad-signature' })),
      22099,
    );
    expect(
      getDb().onsite['act-01'].reviewItems.some(
        (item) => item.packageId === pkg.id && item.anomalyCode === 'signature_invalid',
      ),
    ).toBe(false);

    const rejected = (
      await call('POST', `${ONSITE}/offline-review-items/${staged?.id}/reject`, {
        operationKey: 'op-review-1',
        reason: '序号不连续，无法确认来源',
      })
    ).data as { statusCode: string; reviewReason: string };
    expect(rejected).toMatchObject({ statusCode: 'rejected', reviewReason: '序号不连续，无法确认来源' });
    expect(getDb().onsite['act-01'].offlinePackages.find((item) => item.id === pkg.id)?.statusCode).toBe(
      'revoked',
    );
    await expectCode(
      call('POST', `${ONSITE}/offline-review-items/${staged?.id}/reject`, {
        operationKey: 'op-review-2',
        reason: '再拒绝一次',
      }),
      40000,
    );
    await expectCode(
      call('POST', `${ONSITE}/offline-review-items/${staged?.id}/approve`, {
        operationKey: 'op-review-3',
        reason: '批准',
      }),
      40000,
    );
  });

  it('签名无效进入复核；包作废后再上传记为包已作废', async () => {
    const pkg = getDb().onsite['act-01'].offlinePackages.find((item) => item.id === 'op-01a-front');
    if (!pkg) throw new Error('seed: 缺少离线包');
    await expectCode(
      call(
        'POST',
        `${ONSITE}/offline-packages/${pkg.id}/upload`,
        uploadBody(pkg.id, pkg.packageToken, { signature: 'bad-signature' }),
      ),
      22099,
    );
    const staged = getDb().onsite['act-01'].reviewItems.find((item) => item.packageId === pkg.id);
    expect(staged).toMatchObject({
      anomalyCode: 'signature_invalid',
      approvalPolicyCode: 'reject_only',
      statusCode: 'pending',
    });

    const revoked = (
      await call('POST', `${ONSITE}/offline-packages/${pkg.id}/revoke`, {
        operationKey: 'op-pkg-revoke-1',
        reason: '设备遗失',
      })
    ).data as { statusCode: string };
    expect(revoked.statusCode).toBe('revoked');
    await expectCode(
      call('POST', `${ONSITE}/offline-packages/${pkg.id}/revoke`, {
        operationKey: 'op-pkg-revoke-2',
        reason: '再作废',
      }),
      40000,
    );

    // 同一序号的事件键已被占用的包不能再传；换一台新设备的包，作废后上传走 package_revoked 复核。
    await expectCode(
      call(
        'POST',
        `${ONSITE}/offline-packages/${pkg.id}/upload`,
        uploadBody(pkg.id, pkg.packageToken, { eventKey: 'offline-revoked-1' }),
      ),
      22088,
    );
    const issued = (
      await call('POST', `${ONSITE}/sessions/s-01a/offline-packages`, {
        operationKey: 'op-pkg-3',
        deviceId: 'DEV-TEST-02',
      })
    ).data as {
      package: { id: string };
      packageToken: string;
    };
    await call('POST', `${ONSITE}/offline-packages/${issued.package.id}/revoke`, {
      operationKey: 'op-pkg-revoke-3',
      reason: '测试设备作废',
    });
    await expectCode(
      call(
        'POST',
        `${ONSITE}/offline-packages/${issued.package.id}/upload`,
        uploadBody(issued.package.id, issued.packageToken),
      ),
      22099,
    );
    expect(
      getDb().onsite['act-01'].reviewItems.find((item) => item.packageId === issued.package.id),
    ).toMatchObject({
      anomalyCode: 'package_revoked',
      approvalPolicyCode: 'approvable',
    });
  });

  it('超过上传截止时间的记录按包过期处理', async () => {
    const pkg = getDb().onsite['act-01'].offlinePackages.find((item) => item.id === 'op-01a-front');
    if (!pkg) throw new Error('seed: 缺少离线包');
    pkg.uploadUntil = new Date(Date.now() - 60_000).toISOString();
    await expectCode(
      call('POST', `${ONSITE}/offline-packages/${pkg.id}/upload`, uploadBody(pkg.id, pkg.packageToken)),
      22098,
    );
    expect(getDb().onsite['act-01'].reviewItems.find((item) => item.packageId === pkg.id)).toMatchObject({
      anomalyCode: 'package_expired',
      approvalPolicyCode: 'approvable',
    });
    expect(pkg.statusCode).toBe('expired');
  });

  it('批准可批准的复核项会补一条正式事件；不可批准项只能拒绝', async () => {
    const items = (await call('GET', `${ONSITE}/offline-review-items`)).data as {
      total: number;
      items: { id: string; anomalyCode: string }[];
    };
    expect(items.total).toBe(2);

    await expectCode(
      call('POST', `${ONSITE}/offline-review-items/rv-01a-02/approve`, {
        operationKey: 'op-review-1',
        reason: '批准',
      }),
      40000,
    );
    const approved = (
      await call('POST', `${ONSITE}/offline-review-items/rv-01a-01/approve`, {
        operationKey: 'op-review-2',
        reason: '队员在签到窗口内到场',
      })
    ).data as {
      statusCode: string;
      formalPunchEventId: string | null;
      reviewReason: string;
    };
    expect(approved.statusCode).toBe('approved');
    expect(approved.formalPunchEventId).toBeTruthy();
    expect(getDb().punchEvents.find((event) => event.id === approved.formalPunchEventId)).toMatchObject({
      memberId: 'm-02',
      sourceCode: 'offline',
    });
    expect(
      getDb().onsite['act-01'].offlinePackages.find((item) => item.id === 'op-01a-info')
        ?.nextExpectedSequence,
    ).toBe(3);

    const replay = (
      await call('POST', `${ONSITE}/offline-review-items/rv-01a-01/approve`, {
        operationKey: 'op-review-2',
        reason: '队员在签到窗口内到场',
      })
    ).data as { statusCode: string };
    expect(replay.statusCode).toBe('approved');
    await expectCode(
      call('POST', `${ONSITE}/offline-review-items/rv-01a-01/approve`, {
        operationKey: 'op-review-3',
        reason: '再批准',
      }),
      40000,
    );
    await expectCode(
      call('POST', `${ONSITE}/offline-review-items/rv-missing/reject`, {
        operationKey: 'op-review-4',
        reason: '不存在',
      }),
      40000,
    );
  });
});

describe('导入', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  function csv(rows: string[]): File {
    return new File(
      [['participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy', ...rows].join('\n')],
      'attendance.csv',
      { type: 'text/csv' },
    );
  }

  function previewForm(file: File, operationKey = 'op-import-1', reason = '补录纸质签到表'): FormData {
    const form = new FormData();
    form.set('operationKey', operationKey);
    form.set('reason', reason);
    form.set('file', file);
    return form;
  }

  const createPreview = (form: FormData) =>
    dispatch({ method: 'POST', path: `${ONSITE}/sessions/s-01a/import-previews` }, form);
  const now = () => new Date().toISOString();

  it('上传 → 预览行级状态 → 执行；摘要不一致拒绝执行', async () => {
    const file = csv([
      `${identityOf('m-02')},check_in,${now()},${near.longitude},${near.latitude},12`,
      `${identityOf('m-11')},check_in,${now()},${near.longitude},${near.latitude},12`,
    ]);
    const created = (await createPreview(previewForm(file))).data as JobReceipt;
    expect(created).toMatchObject({
      statusCode: 'succeeded',
      total: 2,
      succeeded: 2,
      failed: 0,
      replayed: false,
    });

    const preview = (await call('GET', `${ONSITE}/import-previews/${created.jobId}`)).data as {
      jobId: string;
      fileDigest: string;
      parserVersion: string;
      previewHash: string;
      items: { total: number; items: { line: number; statusCode: string; lastErrorCode: string | null }[] };
    };
    expect(preview).toMatchObject({ parserVersion: 'attendance-import-csv/v1', total: 2, succeeded: 2 });
    expect(preview.items.items.map((item) => [item.line, item.statusCode, item.lastErrorCode])).toEqual([
      [2, 'succeeded', null],
      [3, 'succeeded', null],
    ]);

    const execute = (body: Record<string, unknown>) =>
      call('POST', `${ONSITE}/import-previews/${created.jobId}/execute`, body);
    const command = {
      operationKey: 'op-execute-1',
      fileDigest: preview.fileDigest,
      parserVersion: preview.parserVersion,
      previewHash: preview.previewHash,
    };
    await expectCode(execute({ ...command, previewHash: hash('other') }), 22100);
    await expectCode(execute({ ...command, parserVersion: 'attendance-import-csv/v2' }), 40000);

    const executed = (await execute(command)).data as JobReceipt;
    expect(executed).toMatchObject({ statusCode: 'succeeded', total: 2, succeeded: 2, replayed: false });
    expect(
      getDb().punchEvents.filter((event) =>
        event.eventKey.startsWith(`attendance-import:${executed.jobId}:`),
      ),
    ).toHaveLength(2);
    expect(
      getDb().onsite['act-01'].importPreviews.find((item) => item.jobId === created.jobId)?.executed,
    ).toBe(true);

    const replay = (await execute(command)).data as JobReceipt;
    expect(replay).toMatchObject({ jobId: executed.jobId, replayed: true });
    await expectCode(
      execute({ ...command, operationKey: 'op-execute-1', previewHash: hash('other') }),
      22088,
    );
  });

  it('有不合格行的预览不能执行；表头不符整份记为第 1 行失败', async () => {
    const mixed = (
      await createPreview(
        previewForm(
          csv([
            `${identityOf('m-02')},check_in,${now()},${near.longitude},${near.latitude},12`,
            'pi-unknown-0001,check_in,2026-12-06T10:00:00Z,,,',
            `${identityOf('m-11')},checkin,${now()},,,`,
          ]),
          'op-import-2',
        ),
      )
    ).data as JobReceipt;
    expect(mixed).toMatchObject({ statusCode: 'partial_failed', total: 3, succeeded: 1, failed: 2 });
    const preview = (await call('GET', `${ONSITE}/import-previews/${mixed.jobId}`)).data as {
      fileDigest: string;
      parserVersion: string;
      previewHash: string;
      items: { items: { line: number; statusCode: string; safeMessage: string | null }[] };
    };
    expect(preview.items.items.map((item) => [item.line, item.statusCode])).toEqual([
      [2, 'succeeded'],
      [3, 'failed'],
      [4, 'failed'],
    ]);
    expect(preview.items.items[1]?.safeMessage).toBeTruthy();
    await expectCode(
      call('POST', `${ONSITE}/import-previews/${mixed.jobId}/execute`, {
        operationKey: 'op-execute-2',
        fileDigest: preview.fileDigest,
        parserVersion: preview.parserVersion,
        previewHash: preview.previewHash,
      }),
      40000,
    );

    const badHeader = (
      await createPreview(
        previewForm(new File(['a,b,c\n1,2,3'], 'attendance.csv', { type: 'text/csv' }), 'op-import-3'),
      )
    ).data as JobReceipt;
    expect(badHeader).toMatchObject({ statusCode: 'partial_failed', total: 1, failed: 1 });
    const badHeaderPreview = (await call('GET', `${ONSITE}/import-previews/${badHeader.jobId}`)).data as {
      items: { items: { line: number }[] };
    };
    expect(badHeaderPreview.items.items[0]?.line).toBe(1);
  });

  it('非 CSV 文件与缺文件按附件规则拒绝；同键换文件冲突', async () => {
    await expectCode(
      createPreview(previewForm(new File(['x'], 'attendance.xlsx', { type: 'application/vnd.ms-excel' }))),
      13012,
    );
    await expectCode(
      createPreview(previewForm(new File(['x'], 'attendance.csv', { type: 'text/csv' }), 'bad key!')),
      40000,
    );

    const form = new FormData();
    form.set('operationKey', 'op-import-4');
    form.set('reason', '补录');
    await expectCode(
      dispatch({ method: 'POST', path: `${ONSITE}/sessions/s-01a/import-previews` }, form),
      40000,
    );

    await createPreview(previewForm(csv([`${identityOf('m-02')},check_in,${now()},,,`]), 'op-import-5'));
    await expectCode(
      createPreview(previewForm(csv([`${identityOf('m-11')},check_in,${now()},,,`]), 'op-import-5')),
      22088,
    );
    await expectCode(call('GET', `${ONSITE}/import-previews/job-missing`), 40000);
  });

  it('演示数据里的预览可以执行，窗口外的行记为失败项', async () => {
    const seeded = getDb().onsite['act-01'].importPreviews.find(
      (item) => item.jobId === 'job-seed-onsite-import-01',
    );
    if (!seeded) throw new Error('seed: 缺少导入预览');
    const executed = (
      await call('POST', `${ONSITE}/import-previews/${seeded.jobId}/execute`, {
        operationKey: 'op-execute-seed-1',
        fileDigest: seeded.fileDigest,
        parserVersion: seeded.parserVersion,
        previewHash: seeded.previewHash,
      })
    ).data as JobReceipt;
    expect(executed).toMatchObject({ total: 2, succeeded: 2, statusCode: 'succeeded' });
    expect(
      getDb().punchEvents.filter((event) => event.memberId === 'm-02' && event.sessionId === 's-01a'),
    ).toHaveLength(1);
  });
});

it('前场已截止、后场未开始时，补签退、代签与本人打卡各按本场时段', async () => {
  await login('chenlan');
  const db = getDb();
  const first = db.sessions.find((s) => s.id === 's-01a')!;
  const next = db.sessions.find((s) => s.id === 's-01b')!;
  first.endAt = new Date(Date.now() - 60_000).toISOString();
  next.startAt = new Date(Date.now() + 60_000).toISOString();
  const roster = async (session: string) => (await call('GET', P + '/sessions/' + session + '/attendance-roster')).data;
  expect(await roster(first.id)).toMatchObject({ canPostEndCheckout: true, checkOutDeadline: first.endAt });
  expect(await roster(next.id)).toMatchObject({ canPostEndCheckout: false, attendanceStartAt: next.startAt });
  for (const session of [first, next]) {
    await expectCode(call('POST', ONSITE + '/sessions/' + session.id + '/proxy-punch', {
      actionCode: 'check_in', eventKey: 'outside-' + session.id,
      participationIdentityId: identityOf('m-02', session.id), reason: '测试代签',
    }), 22089);
  }
  await login('linhai');
  const state = async (session: string) =>
    (await call('GET', '/api/app/v1/activities/act-01/sessions/' + session + '/my-punch-state')).data;
  expect(await state(first.id)).toMatchObject({ actionAvailability: { status: 'closed', closesAt: first.endAt } });
  expect(await state(next.id)).toMatchObject({ actionAvailability: { status: 'not_started', opensAt: next.startAt } });
});
