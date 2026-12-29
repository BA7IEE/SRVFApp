import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_VENUE } from '@/mock/domain/punch';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

const call = (method: string, path: string, body?: Record<string, unknown>, query?: Record<string, unknown>) =>
  dispatch({ method, path, body, query });

const login = (username: string) => call('POST', '/api/auth/v1/login', { username, password: DEMO_PASSWORD });

async function expectCode(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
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


/** 让某队员当前生效的保险全部失效（测「没有有效保险」的分支），返回还原函数。 */
function expireInsurances(memberId: string): () => void {
  const rows = getDb().insurances.filter((item) => item.memberId === memberId && !item.deletedAt);
  const saved = rows.map((item) => item.coverageEnd);
  rows.forEach((item) => (item.coverageEnd = '2020-01-01T00:00:00.000Z'));
  return () => rows.forEach((item, index) => (item.coverageEnd = saved[index]!));
}

beforeEach(() => {
  resetDb();
});

describe('鉴权', () => {
  it('密码登录后能读到本人与能力', async () => {
    const session = await login('linhai');
    expect(session.data).toMatchObject({ tokenType: 'Bearer' });
    expect(typeof (session.data as { accessToken: string }).accessToken).toBe('string');

    const me = await call('GET', '/api/app/v1/me');
    expect(me.data).toMatchObject({ username: 'linhai', realName: '林海', canUseApp: true });

    const capabilities = await call('GET', '/api/app/v1/me/capabilities');
    expect(capabilities.data).toMatchObject({ account: { canUseApp: true } });
  });

  it('账号或密码错误统一 10004；未登录访问业务接口 40100', async () => {
    await expectCode(call('POST', '/api/auth/v1/login', { username: 'linhai', password: 'wrong' }), 10004);
    await expectCode(login('nobody'), 10004);
    await expectCode(call('GET', '/api/app/v1/me'), 40100);
  });

  it('refresh 每次轮换，旧 token 立即失效', async () => {
    const first = (await login('linhai')).data as { refreshToken: string };
    const second = (await call('POST', '/api/auth/v1/refresh', { refreshToken: first.refreshToken })).data as {
      refreshToken: string;
      refreshExpiresAt: string;
    };
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(Date.parse(second.refreshExpiresAt)).toBeGreaterThan(Date.now());
    await expectCode(call('POST', '/api/auth/v1/refresh', { refreshToken: first.refreshToken }), 10007);
  });

  it('H5 会话：登录 → 续登 → 退出 → 续登失效', async () => {
    const session = await call('POST', '/api/auth/v1/h5/login', { username: 'chenlan', password: DEMO_PASSWORD });
    expect(session.data).toMatchObject({ tokenType: 'Bearer' });
    expect(session.data).not.toHaveProperty('refreshToken');

    const refreshed = await call('POST', '/api/auth/v1/h5/refresh');
    expect(typeof (refreshed.data as { accessToken: string }).accessToken).toBe('string');

    await call('POST', '/api/auth/v1/h5/logout');
    await expectCode(call('POST', '/api/auth/v1/h5/refresh'), 10007);
  });
});

describe('活动可见性', () => {
  it('正式队员能看到内部活动与受邀的邀请制活动', async () => {
    await login('linhai');
    const directory = (await call('GET', '/api/app/v1/activities', undefined, { pageSize: 100 })).data as { items: { id: string }[] };
    const ids = directory.items.map((item) => item.id);
    expect(ids).toContain('act-01');
    expect(ids).toContain('act-03');
    expect(ids).not.toContain('act-07'); // 草稿
    expect(ids).not.toContain('act-10'); // 已取消

    const detail = (await call('GET', '/api/app/v1/activities/act-03')).data as { myInvitations: { status: string }[] };
    expect(detail.myInvitations[0]?.status).toBe('pending');
  });

  it.each(['volunteer','reserve',null])('在册 %s 可看全队与本部门，邀请、报名资格仍单独判断', async gradeCode => {
    await login('zhoumo');
    const db = getDb();
    const member = db.members.find((m) => m.gradeCode === 'volunteer')!;
    member.gradeCode = gradeCode;
    const activity = db.activities.find((a) => a.id === 'act-01')!;
    activity.isPublicRegistration = true;
    const path = '/api/app/v1/activities';
    const ids = async (route: string) =>
      (
        (await call('GET', route, undefined, { pageSize: 100 })).data as { items: { id: string }[] }
      ).items.map((a) => a.id);
    const detail = async () => (await call('GET', path + '/act-01')).data;
    expect(await ids(path)).toContain('act-01');
    expect(await ids(path + '/available')).not.toContain('act-01');
    expect(await detail()).toMatchObject({ visibilityCode: 'internal', publicRegistrationOpen: false });
    activity.registrationDeadline = null;
    expect(await ids(path + '/available')).toContain('act-01');
    expect(await detail()).toMatchObject({ visibilityCode: 'internal', publicRegistrationOpen: false });
    await expectCode(call('GET', path + '/act-03'), 20001);
    activity.visibilityCode = 'department';
    activity.organizationId = member.primaryOrganizationId;
    expect(await ids(path)).toContain('act-01');
    expect(await detail()).toMatchObject({ visibilityCode: 'department', publicRegistrationOpen: false });
    expect((await call('GET', path + '/act-01/positions')).data).toEqual(
      expect.arrayContaining([expect.objectContaining({ canRegister: false })]),
    );
    await expectCode(call('POST', path + '/act-01/registrations', {}), 40000);
    activity.organizationId = 'another-org';
    await expectCode(call('GET', path + '/act-01/positions'), 20001);
    expect(await ids(path)).not.toContain('act-01');
    expect(await ids(path + '/available')).not.toContain('act-01');
    await expectCode(detail(), 20001);
    await expectCode(call('POST', path + '/act-01/registrations', {}), 20001);
    await expectCode(call('POST', path + '/act-01/registration-upload-sessions', {}), 20001);

    const invited = db.activities.find((a) => a.id === 'act-03')!;
    db.invitations.find((i) => i.invitationId === 'inv-03-01')!.memberId = member.id;
    const readInvitation = async () => (await call('GET', path + '/act-03')).data;
    expect(await readInvitation()).toMatchObject({ publicRegistrationOpen: false });
    invited.isPublicRegistration = true;
    invited.registrationModeCode = 'open_apply';
    expect(await readInvitation()).toMatchObject({
      publicRegistrationOpen: false,
      qualification: {
        resultCode: 'fail',
        unmetRules: [expect.objectContaining({ message: '需正式队员 3 级及以上' })],
      },
    });
    db.qualificationRules[invited.id] = [];
    expect(await readInvitation()).toMatchObject({ publicRegistrationOpen: true });
    await expectCode(call('GET', path + '/act-03/positions'), 20001);
  });

  it.each(['reserve', 'volunteer', null])('非正式在册成员 %s 按活动限制报名', async (grade) => {
    await login('zhoumo');
    const db = getDb();
    const member = db.members.find((m) => m.gradeCode === 'volunteer')!;
    member.gradeCode = grade;
    const activity = db.activities.find((a) => a.id === 'act-14')!;
    activity.visibilityCode = 'department';
    activity.organizationId = member.primaryOrganizationId;
    const path = '/api/app/v1/activities/act-14';
    const register = (operationKey: string) =>
      call('POST', path + '/registrations', {
        operationKey,
        formVersion: null,
        answers: [],
        preferences: [],
      });
    expect((await call('GET', path)).data).toMatchObject({ publicRegistrationOpen: true });
    db.qualificationRules[activity.id] = [
      {
        version: 1,
        scope: { sessionId: null, positionId: null },
        rules: [
          {
            ruleTypeCode: 'grade',
            enforcementCode: 'block',
            operator: 'in',
            codes: ['level-1'],
            sortOrder: 0,
            message: null,
            warnScore: null,
          },
        ],
      },
    ];
    expect((await call('GET', path)).data).toMatchObject({
      publicRegistrationOpen: false,
      qualification: { resultCode: 'fail' },
    });
    await expectCode(register('mismatch'), 21040);
    db.qualificationRules[activity.id][0].rules[0].codes = [grade ?? 'volunteer'];
    expect((await call('GET', path)).data).toMatchObject({
      publicRegistrationOpen: true,
      qualification: { resultCode: 'pass' },
    });
    expect((await register('allowed')).data).toMatchObject({ revision: 1 });
  });

  it('我的活动与详情按同一地点范围展示，待审不展示录取后可见地点', async () => {
    await login('linhai');
    const db = getDb();
    const activity = db.activities.find((a) => a.id === 'act-01')!;
    const registration = db.registrations.find((r) => r.activityId === activity.id && r.memberId === 'm-02')!;
    activity.placeVisibility = 'accepted';
    const check = async (location: string) => {
      const page = (await call('GET', '/api/app/v1/my/activities')).data as { items: { activityId: string }[] };
      expect(page.items.find((item) => item.activityId === activity.id)).toMatchObject({ location });
      expect((await call('GET', '/api/app/v1/activities/act-01')).data).toMatchObject({ location });
    };
    registration.statusCode = 'pending';
    await check('');
    registration.statusCode = 'pass';
    await check(activity.location);
    await expectCode(call('GET', '/api/app/v1/activities/act-03/positions'), 20001);
  });

  it('目录按开始时间升序，q 只匹配标题', async () => {
    await login('chenlan');
    const directory = (await call('GET', '/api/app/v1/activities', undefined, { pageSize: 100 })).data as {
      items: { id: string; startAt: string }[];
    };
    const starts = directory.items.map((item) => Date.parse(item.startAt));
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);

    const searched = (await call('GET', '/api/app/v1/activities', undefined, { q: '马拉松' })).data as { items: { id: string }[] };
    expect(searched.items.map((item) => item.id)).toEqual(['act-02']);
  });
});

describe('报名主链', () => {
  const command = (operationKey: string, uploadSessionId?: string) => ({
    operationKey,
    formVersion: 3,
    answers: [
      { fieldCode: 'tshirt_size', value: 'l' },
      { fieldCode: 'transport', value: 'public' },
      { fieldCode: 'insurance_policy', uploadSessionId },
      { fieldCode: 'confirm_rules', value: true },
    ],
    preferences: [{ sessionId: 's-02a', positionIds: ['pos-02a-member'] }],
  });

  async function createUploadSession(): Promise<{ id: string; token: string }> {
    const created = (await call('POST', '/api/app/v1/activities/act-02/registration-upload-sessions')).data as { id: string; token: string };
    const form = new FormData();
    form.set('token', created.token);
    form.set('file', new File(['policy'], 'policy.pdf', { type: 'application/pdf' }));
    const uploaded = await dispatch({ method: 'POST', path: `/api/app/v1/activities/act-02/registration-upload-sessions/${created.id}/files` }, form);
    expect(uploaded.data).toMatchObject({ originalName: 'policy.pdf', mime: 'application/pdf' });
    return created;
  }

  it('保险 → 附件 → 提交；同键同请求重放，换意图换键冲突', async () => {
    await login('linhai');
    const submit = (body: Record<string, unknown>) => call('POST', '/api/app/v1/activities/act-02/registrations', body);

    // 没有覆盖活动日期的有效保险：资格 block（21040）先于保险门槛（26030），且不留任何写入。
    const restore = expireInsurances('m-02');
    await expectCode(submit(command('op-1', 'up-none')), 21040);
    expect(getDb().registrations.some((registration) => registration.activityId === 'act-02' && registration.memberId === 'm-02')).toBe(false);
    restore();

    ensureInsurance('m-02', '2026-01-01', '2027-12-31');
    const upload = await createUploadSession();

    // 表单版本、岗位志愿先于附件校验。
    await expectCode(submit({ ...command('op-2', upload.id), formVersion: 2 }), 21036);
    await expectCode(submit({ ...command('op-3', upload.id), preferences: [] }), 21035);

    const receipt = (await submit(command('op-4', upload.id))).data as { registrationId: string; revision: number };
    expect(receipt.registrationId).toBeTruthy();

    const replay = (await submit(command('op-4', upload.id))).data as { registrationId: string };
    expect(replay.registrationId).toBe(receipt.registrationId);
    await expectCode(submit({ ...command('op-4', upload.id), preferences: [{ sessionId: 's-02b', positionIds: ['pos-02b-member'] }] }), 21003);

    const mine = (await call('GET', '/api/app/v1/my/registrations')).data as { items: { id: string; statusCode: string }[] };
    expect(mine.items.find((item) => item.id === receipt.registrationId)?.statusCode).toBe('pass');

    // 已通过后再提交：21030。
    await expectCode(submit(command('op-5', upload.id)), 21030);
  });

  it('取消本人报名', async () => {
    await login('linhai');
    ensureInsurance('m-02', '2026-01-01', '2027-12-31');
    const upload = await createUploadSession();
    const receipt = (await call('POST', '/api/app/v1/activities/act-02/registrations', command('op-cancel', upload.id))).data as { registrationId: string };

    const cancelled = (await call('PATCH', `/api/app/v1/my/registrations/${receipt.registrationId}/cancel`, { cancelReason: '临时有事' })).data as {
      statusCode: string;
      cancelReason: string;
    };
    expect(cancelled).toMatchObject({ statusCode: 'cancelled', cancelReason: '临时有事' });
    const identities = getDb().participations.filter((participation) => participation.registrationId === receipt.registrationId);
    expect(identities.length).toBeGreaterThan(0);
    expect(identities.every((participation) => participation.statusCode === 'cancelled')).toBe(true);
  });

  it('legacy 报名入口对 v1.1 活动返回 21038', async () => {
    await login('linhai');
    await expectCode(call('POST', '/api/app/v1/my/registrations', { activityId: 'act-02' }), 21038);
  });

  it('接受邀请后生成报名', async () => {
    await login('linhai');
    const before = (await call('GET', '/api/app/v1/activities/act-03')).data as { myInvitations: { invitationId: string }[] };
    const invitationId = before.myInvitations[0]!.invitationId;

    const receipt = (await call('POST', `/api/app/v1/my/activity-invitations/${invitationId}/accept`, {
      operationKey: 'inv-1',
      formVersion: 1,
      answers: [
        { fieldCode: 'topics', value: ['rope'] },
        { fieldCode: 'confirm_rules', value: true },
      ],
      preferences: [],
    })).data as {
      registrationId: string;
    };
    expect(receipt.registrationId).toBeTruthy();

    const after = (await call('GET', '/api/app/v1/activities/act-03')).data as { myInvitations: { status: string }[] };
    expect(after.myInvitations[0]?.status).toBe('accepted');
  });
});

describe('现场打卡', () => {
  const near = { longitude: DEMO_VENUE.longitude + 0.0002, latitude: DEMO_VENUE.latitude + 0.0002, accuracy: 12 };
  const qr = (credentialId: string) => getDb().qrCredentials.find((credential) => credential.credentialId === credentialId)!.token;
  const state = () => call('GET', '/api/app/v1/activities/act-01/sessions/s-01a/my-punch-state');

  it('签到 → 签退：窗口、二维码、定位、防重都生效', async () => {
    await login('linhai');
    const initial = (await state()).data as { isPresent: boolean; nextAllowedAction: string };
    expect(initial).toMatchObject({ isPresent: false, nextAllowedAction: 'check_in' });

    const checkIn = (body: Record<string, unknown>) => call('POST', '/api/app/v1/activities/act-01/sessions/s-01a/punches/check-in', body);
    const checkOut = (body: Record<string, unknown>) => call('POST', '/api/app/v1/activities/act-01/sessions/s-01a/punches/check-out', body);

    await expectCode(checkIn({ qrToken: qr('qr-01a-out'), eventKey: 'e-1', ...near }), 22086);
    await expectCode(checkIn({ qrToken: qr('qr-01a-in'), eventKey: 'e-2', longitude: 113.2, latitude: 23.1, accuracy: 12 }), 22091);
    await expectCode(checkIn({ qrToken: qr('qr-01a-in'), eventKey: 'e-3' }), 22090);

    const receipt = (await checkIn({ qrToken: qr('qr-01a-in'), eventKey: 'e-4', ...near })).data as {
      eventId: string;
      segmentStatusCode: string;
      nextAllowedAction: string;
      geoVerified: boolean;
    };
    expect(receipt).toMatchObject({ segmentStatusCode: 'open', nextAllowedAction: 'check_out', geoVerified: true, lowAccuracy: false });

    // 同 eventKey 同请求重放原回执；异内容冲突。
    const replay = (await checkIn({ qrToken: qr('qr-01a-in'), eventKey: 'e-4', ...near })).data as { eventId: string };
    expect(replay.eventId).toBe(receipt.eventId);
    await expectCode(checkIn({ qrToken: qr('qr-01a-in'), eventKey: 'e-4' }), 22088);

    // 已有未闭合服务段：不能再签到。
    await expectCode(checkIn({ qrToken: qr('qr-01a-in'), eventKey: 'e-5', ...near }), 22092);

    const present = (await state()).data as { isPresent: boolean; nextAllowedAction: string; checkInAt: string };
    expect(present).toMatchObject({ isPresent: true, nextAllowedAction: 'check_out' });
    expect(present.checkInAt).toBeTruthy();

    // 签到后不足 30 分钟不能签退（22094）；把签到事件回拨后即可签退。
    await expectCode(checkOut({ qrToken: qr('qr-01a-out'), eventKey: 'e-6', ...near }), 22094);
    getDb().punchEvents.find((event) => event.eventKey === 'e-4')!.occurredAt = new Date(Date.now() - 40 * 60_000).toISOString();
    const closed = (await checkOut({ qrToken: qr('qr-01a-out'), eventKey: 'e-7', ...near })).data as { segmentStatusCode: string };
    expect(closed.segmentStatusCode).toBe('closed_valid');
    await expectCode(checkOut({ qrToken: qr('qr-01a-out'), eventKey: 'e-8', ...near }), 22093);
  });

  it('没有本场次参与身份的人不能打卡', async () => {
    await login('zhoumo');
    await expectCode(state(), 22076);
  });

  it('成员凭证只返回 SVG', async () => {
    await login('linhai');
    const rendered = await dispatch({ method: 'POST', path: '/api/app/v1/my/attendance-member-credential/render' }, new FormData());
    expect(rendered.svg).toContain('<svg');
    expect(rendered.data).toBeUndefined();
  });
});
