import { beforeEach, describe, expect, it } from 'vitest';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD, DEMO_SMS_CODE } from '@/mock/handlers/auth';
import type { MockLedgerEntry } from '@/mock/types';

const call = (
  method: string,
  path: string,
  body?: Record<string, unknown>,
  query?: Record<string, unknown>,
) => dispatch({ method, path, body, query });

const login = (username: string) => call('POST', '/api/auth/v1/login', { username, password: DEMO_PASSWORD });

const stepUp = async (action: 'PHONE_BIND' | 'WECHAT_BIND' | 'WECOM_BIND', password = DEMO_PASSWORD) => {
  const { data } = await call('POST', '/api/auth/v1/step-up/password', { action, password });
  return (data as { stepUpToken: string }).stepUpToken;
};

const ledgerEntry = (memberId: string, ledgerDate: string, creditedPointsDelta: number): MockLedgerEntry => ({
  entryKey: `${memberId}:${ledgerDate}:${creditedPointsDelta}`,
  memberId,
  activityId: 'act-01',
  sessionId: 's-01a',
  participationIdentityId: 'part-01',
  ledgerDate,
  entryTypeCode: 'contribution_credit',
  serviceHoursDelta: 0,
  recognizedPointsDelta: creditedPointsDelta,
  creditedPointsDelta,
  cappedOutPointsDelta: 0,
});

async function expectCode(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

const NEW_PHONE = '13900000000';

beforeEach(() => {
  resetDb();
});

describe('我的资料', () => {
  it('资料只开放昵称：空 body 与超长昵称都被拒', async () => {
    await login('linhai');
    const profile = (await call('GET', '/api/app/v1/me/profile')).data as {
      memberNo: string;
      hasMemberProfile: boolean;
      nickname: string;
    };
    expect(profile).toMatchObject({ memberNo: 'SRVF-2021-0312', hasMemberProfile: true, nickname: '海哥' });

    await expectCode(call('PATCH', '/api/app/v1/me/profile', {}), 40000);
    await expectCode(call('PATCH', '/api/app/v1/me/profile', { nickname: 'x'.repeat(51) }), 40000);

    const saved = (await call('PATCH', '/api/app/v1/me/profile', { nickname: '林海（山地）' })).data as {
      nickname: string;
    };
    expect(saved.nickname).toBe('林海（山地）');
    const me = (await call('GET', '/api/app/v1/me')).data as { nickname: string };
    expect(me.nickname).toBe('林海（山地）');
  });

  it('没有队员身份的账号：账号信息可读，资料与入队申请不可用', async () => {
    await login('admin');
    const me = (await call('GET', '/api/app/v1/me')).data as { canUseApp: boolean; appAccessReason: string };
    expect(me).toMatchObject({ canUseApp: false, appAccessReason: 'MEMBER_NOT_LINKED' });

    const account = (await call('GET', '/api/app/v1/me/account')).data as {
      username: string;
      canUseApp: boolean;
    };
    expect(account).toMatchObject({ username: 'admin', canUseApp: false });

    // 后端 canUseApp=false 一律 BizCode.FORBIDDEN = 40300。
    await expectCode(call('GET', '/api/app/v1/me/profile'), 40300);
    await expectCode(call('GET', '/api/app/v1/me/team-join/applications/current'), 40300);
  });
});

describe('账号与安全', () => {
  it('改密：先校验新密码形状，再校验当前密码与新旧相同', async () => {
    await login('linhai');
    const user = getDb().users.find((candidate) => candidate.username === 'linhai')!;
    user.password = 'demo1234';

    await expectCode(
      call('PUT', '/api/app/v1/me/password', { oldPassword: 'demo1234', newPassword: 'short1' }),
      40000,
    );
    await expectCode(
      call('PUT', '/api/app/v1/me/password', { oldPassword: 'demo1234', newPassword: 'abcdefgh' }),
      40000,
    );
    await expectCode(
      call('PUT', '/api/app/v1/me/password', { oldPassword: 'wrong-password', newPassword: 'abcd1234' }),
      10005,
    );
    await expectCode(
      call('PUT', '/api/app/v1/me/password', { oldPassword: 'demo1234', newPassword: 'demo1234' }),
      10006,
    );

    const changed = (
      await call('PUT', '/api/app/v1/me/password', { oldPassword: 'demo1234', newPassword: 'abcd1234' })
    ).data as { username: string };
    expect(changed.username).toBe('linhai');
  });

  it('换绑手机：需要 step-up，号码被占用 24002，验证码错误 24010 且 proof 可复用', async () => {
    await login('linhai');

    await expectCode(call('PUT', '/api/app/v1/me/phone', { phone: NEW_PHONE, code: DEMO_SMS_CODE }), 10008);
    // 别人的号码与本人已绑号码都算占用。
    await expectCode(call('POST', '/api/app/v1/me/phone/send-code', { phone: '13800000001' }), 24002);
    await expectCode(call('POST', '/api/app/v1/me/phone/send-code', { phone: '13800000002' }), 24002);
    expect((await call('POST', '/api/app/v1/me/phone/send-code', { phone: NEW_PHONE })).data).toMatchObject({
      expiresInSeconds: 300,
    });

    // action 不匹配的 proof 不能用于换手机。
    await expectCode(
      call('PUT', '/api/app/v1/me/phone', {
        phone: NEW_PHONE,
        code: DEMO_SMS_CODE,
        stepUpToken: await stepUp('WECHAT_BIND'),
      }),
      10008,
    );

    const token = await stepUp('PHONE_BIND');
    await expectCode(
      call('PUT', '/api/app/v1/me/phone', { phone: NEW_PHONE, code: '000000', stepUpToken: token }),
      24010,
    );
    // proof 不消费：改错验证码后同一个 proof 还能重试。
    const bound = (
      await call('PUT', '/api/app/v1/me/phone', { phone: NEW_PHONE, code: DEMO_SMS_CODE, stepUpToken: token })
    ).data as { phone: string };
    expect(bound.phone).toBe(NEW_PHONE);
    // 同目标 no-op。
    const again = (
      await call('PUT', '/api/app/v1/me/phone', { phone: NEW_PHONE, code: '000000', stepUpToken: token })
    ).data as { phone: string };
    expect(again.phone).toBe(NEW_PHONE);
  });

  it('头像：上传、类型校验与删除', async () => {
    await login('linhai');
    expect((await call('GET', '/api/app/v1/me/avatar')).data).toMatchObject({ accessUrl: null });

    const upload = (file: File) => {
      const form = new FormData();
      form.set('file', file);
      return dispatch({ method: 'POST', path: '/api/app/v1/me/avatar' }, form);
    };
    await expectCode(upload(new File(['x'], 'note.txt', { type: 'text/plain' })), 13012);

    const uploaded = (await upload(new File(['x'], 'face.png', { type: 'image/png' }))).data as {
      accessUrl: string;
    };
    expect(uploaded.accessUrl.startsWith('data:image/png')).toBe(true);
    expect((await call('GET', '/api/app/v1/me/avatar')).data).toMatchObject({
      accessUrl: uploaded.accessUrl,
    });

    await call('DELETE', '/api/app/v1/me/avatar');
    expect((await call('GET', '/api/app/v1/me/avatar')).data).toMatchObject({ accessUrl: null });
  });

  it('微信与企业微信绑定：都要 step-up；企微的 state 必须来自本人授权且一次性', async () => {
    await login('zhoumo');
    expect((await call('GET', '/api/app/v1/me/wechat')).data).toMatchObject({ bound: false });
    expect((await call('GET', '/api/app/v1/me/wecom')).data).toMatchObject({ bound: false });

    await expectCode(call('PUT', '/api/app/v1/me/wechat', { code: 'wx-code' }), 10008);
    const wechat = (
      await call('PUT', '/api/app/v1/me/wechat', {
        code: 'wx-code',
        stepUpToken: await stepUp('WECHAT_BIND'),
      })
    ).data as {
      bound: boolean;
      openidMasked: string;
    };
    expect(wechat.bound).toBe(true);
    expect(wechat.openidMasked).toMatch(/\*/);

    const wecomToken = await stepUp('WECOM_BIND');
    await expectCode(
      call('PUT', '/api/app/v1/me/wecom', { code: 'wecom-code', state: 'made-up', stepUpToken: wecomToken }),
      36010,
    );

    const authorize = (await call('POST', '/api/auth/v1/wecom-bind/authorize', { returnPath: '/me/account' }))
      .data as { authorizeUrl: string };
    const state = new URL(authorize.authorizeUrl).searchParams.get('state')!;
    const wecom = (
      await call('PUT', '/api/app/v1/me/wecom', { code: 'wecom-code', state, stepUpToken: wecomToken })
    ).data as {
      bound: boolean;
      wecomUserIdMasked: string;
    };
    expect(wecom.bound).toBe(true);
    expect(wecom.wecomUserIdMasked).toMatch(/\*/);
    // 同一个 state 不能再用。
    await expectCode(
      call('PUT', '/api/app/v1/me/wecom', { code: 'wecom-code', state, stepUpToken: wecomToken }),
      36010,
    );
  });
});

describe('入队申请', () => {
  it('没有申请时 404；志愿者可发起，同轮重复发起 28203', async () => {
    await login('zhoumo');
    getDb().teamJoin = [];
    await expectCode(call('GET', '/api/app/v1/me/team-join/applications/current'), 28202);

    const created = (
      await call('POST', '/api/app/v1/me/team-join/applications', { targetOrganizationIds: ['org-city'] })
    ).data as {
      id: string;
      statusCode: string;
      gates: { code: string; marked: boolean; satisfied: boolean }[];
      generalGatesSatisfied: boolean;
      contributionPoints: string;
      contributionSatisfied: boolean;
      maxTargetOrgs: number;
      openOrganizationIds: string[];
    };
    expect(created).toMatchObject({
      statusCode: 'joining',
      generalGatesSatisfied: false,
      contributionPoints: '0',
      contributionSatisfied: false,
      maxTargetOrgs: 2,
    });
    expect(created.gates).toHaveLength(12);
    expect(created.gates.every((gate) => !gate.marked && !gate.satisfied)).toBe(true);
    expect(created.openOrganizationIds).toContain('org-city');

    await expectCode(
      call('POST', '/api/app/v1/me/team-join/applications', { targetOrganizationIds: ['org-city'] }),
      28203,
    );

    const current = (await call('GET', '/api/app/v1/me/team-join/applications/current')).data as {
      id: string;
      statusCode: string;
    };
    expect(current).toMatchObject({ id: created.id, statusCode: 'joining' });
  });

  it('候选部门：数量、存在性与开放清单', async () => {
    await login('zhoumo');
    const submit = (targetOrganizationIds: unknown) =>
      call('POST', '/api/app/v1/me/team-join/applications', { targetOrganizationIds });

    await expectCode(submit([]), 40000);
    // 3 项及以上由 DTO 直接拒（去重前）。
    await expectCode(submit(['org-city', 'org-water', 'org-mountain']), 40000);
    await expectCode(submit(['org-nope']), 11001);
    // 总部不在本轮开放清单里。
    await expectCode(submit(['org-hq']), 28242);

    const created = (await submit(['org-city', 'org-city'])).data as { targetOrganizationIds: string[] };
    expect(created.targetOrganizationIds).toEqual(['org-city']);
  });

  it('已入队的人不能再发起', async () => {
    await login('linhai');
    await expectCode(
      call('POST', '/api/app/v1/me/team-join/applications', { targetOrganizationIds: ['org-city'] }),
      28210,
    );
  });

  it('改候选：仅本人 joining 态可改', async () => {
    await login('zhoumo');
    // 上一轮已结束的申请不能改。
    await expectCode(
      call('PATCH', '/api/app/v1/me/team-join/applications/tja-2025-0001/targets', {
        targetOrganizationIds: ['org-city'],
      }),
      28240,
    );

    const created = (
      await call('POST', '/api/app/v1/me/team-join/applications', { targetOrganizationIds: ['org-city'] })
    ).data as { id: string };
    const updated = (
      await call('PATCH', `/api/app/v1/me/team-join/applications/${created.id}/targets`, {
        targetOrganizationIds: ['org-water', 'org-mountain'],
      })
    ).data as {
      targetOrganizationIds: string[];
    };
    expect(updated.targetOrganizationIds).toEqual(['org-water', 'org-mountain']);

    // 别人的申请一律 404。
    await login('linhai');
    await expectCode(
      call('PATCH', `/api/app/v1/me/team-join/applications/${created.id}/targets`, {
        targetOrganizationIds: ['org-city'],
      }),
      28202,
    );
  });

  it('贡献分：按入队年 4-1 之前已入账的分录计算，≥5 达标', async () => {
    await login('zhoumo');
    const db = getDb();
    db.teamJoin = [];
    db.ledger = [
      ledgerEntry('m-03', '2026-03-31', 3),
      // 截止日当天与之后不计入；别人的分录也不计入。
      ledgerEntry('m-03', '2026-04-01', 4),
      ledgerEntry('m-03', '2025-12-31', 1.5),
      ledgerEntry('m-02', '2026-01-01', 9),
    ];

    const created = (
      await call('POST', '/api/app/v1/me/team-join/applications', { targetOrganizationIds: ['org-city'] })
    ).data as {
      contributionPoints: string;
      contributionSatisfied: boolean;
    };
    expect(created).toMatchObject({ contributionPoints: '4.5', contributionSatisfied: false });

    db.ledger.push(ledgerEntry('m-03', '2026-02-01', 0.5));
    const current = (await call('GET', '/api/app/v1/me/team-join/applications/current')).data as {
      contributionPoints: string;
      contributionSatisfied: boolean;
      generalGatesSatisfied: boolean;
    };
    expect(current).toMatchObject({
      contributionPoints: '5',
      contributionSatisfied: true,
      generalGatesSatisfied: false,
    });
  });

  it('演示数据：周沫上一轮的申请是已结束状态，门槛与淘汰环节可读', async () => {
    await login('zhoumo');
    const current = (await call('GET', '/api/app/v1/me/team-join/applications/current')).data as {
      cycleName: string;
      statusCode: string;
      eliminationStage: string;
      gates: { code: string; satisfied: boolean }[];
      generalGatesSatisfied: boolean;
    };
    expect(current).toMatchObject({
      cycleName: '2025 年度入队',
      statusCode: 'rejected',
      eliminationStage: 'evaluation',
      generalGatesSatisfied: false,
    });
    expect(current.gates.filter((gate) => gate.satisfied).map((gate) => gate.code)).toEqual([
      'fitness',
      'first-aid-training',
      'military',
      'psych',
      'interview',
    ]);
  });
});
