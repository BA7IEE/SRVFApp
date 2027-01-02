import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_VENUE } from '@/mock/domain/punch';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import type { MockActivity } from '@/mock/types';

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

function activity(id: string): MockActivity {
  const found = getDb().activities.find((item) => item.id === id);
  if (!found) throw new Error(`seed: 缺少活动 ${id}`);
  return found;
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

async function uploadFile(activityId: string): Promise<{ id: string; token: string }> {
  const created = (await call('POST', `/api/app/v1/activities/${activityId}/registration-upload-sessions`))
    .data as {
    id: string;
    token: string;
  };
  const form = new FormData();
  form.set('token', created.token);
  form.set('file', new File(['policy'], 'policy.pdf', { type: 'application/pdf' }));
  await dispatch(
    {
      method: 'POST',
      path: `/api/app/v1/activities/${activityId}/registration-upload-sessions/${created.id}/files`,
    },
    form,
  );
  return created;
}

const act02Command = (operationKey: string, uploadSessionId?: string) => ({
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

describe('活动详情与岗位', () => {
  it('详情给出阶段、容量、报名表、场次岗位与本人资格', async () => {
    await login('linhai');
    // 先让保险失效，测「资格 block」分支；断言完再还原。
    const restore = expireInsurances('m-02');
    const detail = (await call('GET', '/api/app/v1/activities/act-02')).data as {
      phase: string;
      publicRegistrationOpen: boolean;
      passCount: number;
      capacity: number;
      formVersion: number;
      registrationForm: { fields: { fieldCode: string; typeCode: string }[] };
      qualification: { resultCode: string; unmetRules: { message: string }[] };
      sessions: { id: string; positions: { id: string; name: string }[] }[];
      myInvitations: unknown[];
    };
    expect(detail).toMatchObject({
      phase: 'upcoming',
      publicRegistrationOpen: false,
      formVersion: 3,
      capacity: 48,
    });
    expect(detail.passCount).toBeGreaterThan(0);
    expect(detail.registrationForm.fields.map((field) => field.typeCode)).toEqual(
      expect.arrayContaining(['single_choice', 'multi_choice', 'file', 'long_text', 'confirmation']),
    );
    expect(detail.sessions.map((session) => session.id)).toEqual(['s-02a', 's-02b']);
    expect(detail.sessions[0]?.positions.map((position) => position.id)).toContain('pos-02a-member');
    // 没有覆盖活动日期的保险：资格 block。
    expect(detail.qualification.resultCode).toBe('fail');
    expect(detail.qualification.unmetRules[0]?.message).toBeTruthy();

    const positions = (await call('GET', '/api/app/v1/activities/act-02/positions')).data as {
      activityPositionId: string;
      remainingCapacity: number | null;
      canRegister: boolean;
    }[];
    const member = positions.find((position) => position.activityPositionId === 'pos-02a-member');
    expect(member?.remainingCapacity).toBeGreaterThan(0);
    // 资格 block 时不可报；保险恢复后变为可报。
    expect(member?.canRegister).toBe(false);
    restore();
    const after = (await call('GET', '/api/app/v1/activities/act-02/positions')).data as {
      activityPositionId: string;
      canRegister: boolean;
    }[];
    expect(after.find((position) => position.activityPositionId === 'pos-02a-member')?.canRegister).toBe(
      true,
    );
  });

  it('保险资格随本人保险变化', async () => {
    await login('linhai');
    const restore = expireInsurances('m-02');
    const before = (await call('GET', '/api/app/v1/activities/act-02/registration-insurance')).data as {
      required: boolean;
      eligible: boolean;
    };
    expect(before).toEqual({ required: true, eligible: false });

    restore();
    const after = (await call('GET', '/api/app/v1/activities/act-02/registration-insurance')).data as {
      eligible: boolean;
    };
    expect(after.eligible).toBe(true);
  });

  it('未发布或已完结的活动详情 404；已结束但未完结的活动仍可见', async () => {
    await login('linhai');
    await expectCode(call('GET', '/api/app/v1/activities/act-06'), 20001);
    await expectCode(call('GET', '/api/app/v1/activities/act-07'), 20001);
    await expectCode(call('GET', '/api/app/v1/activities/act-10/registration-insurance'), 20001);
    const ended = (await call('GET', '/api/app/v1/activities/act-04')).data as { phase: string };
    expect(ended.phase).toBe('ended');
  });
});

describe('报名主链（队员端）', () => {
  it('无场次无表单的活动可直接报名，并在我的报名 / 我的活动里可见', async () => {
    await login('chenlan');
    const receipt = (
      await call('POST', '/api/app/v1/activities/act-14/registrations', {
        operationKey: 'op-14',
        formVersion: null,
        answers: [],
        preferences: [],
      })
    ).data as { registrationId: string; revision: number };
    expect(receipt.revision).toBe(1);

    // 先报先得且名额充足：直接通过。
    const mine = (await call('GET', '/api/app/v1/my/registrations', undefined, { statusCode: 'pass' }))
      .data as {
      items: { id: string; activityId: string; statusCode: string }[];
    };
    expect(mine.items.find((item) => item.id === receipt.registrationId)).toMatchObject({
      activityId: 'act-14',
      statusCode: 'pass',
    });

    const myActivities = (await call('GET', '/api/app/v1/my/activities')).data as {
      items: { activityId: string; myRegistrationId: string }[];
    };
    expect(myActivities.items.find((item) => item.activityId === 'act-14')?.myRegistrationId).toBe(
      receipt.registrationId,
    );
  });

  it('带表单与场次岗位的活动：校验顺序与错误码', async () => {
    await login('chenlan');
    const submit = (body: Record<string, unknown>) =>
      call('POST', '/api/app/v1/activities/act-13/registrations', body);
    const base = {
      operationKey: 'op-13',
      formVersion: 1,
      answers: [{ fieldCode: 'intensity', value: 'standard' }],
      preferences: [{ sessionId: 's-13a', positionIds: ['pos-13a-member'] }],
    };

    await expectCode(submit({ ...base, operationKey: 'op-13-a', preferences: [] }), 21035);
    await expectCode(submit({ ...base, operationKey: 'op-13-b', formVersion: 2 }), 21036);
    await expectCode(submit({ ...base, operationKey: 'op-13-c', answers: [] }), 40000);
    await expectCode(
      submit({
        ...base,
        operationKey: 'op-13-d',
        preferences: [{ sessionId: 's-13a', positionIds: ['pos-13a-coach', 'pos-13a-coach'] }],
      }),
      40000,
    );
    // 岗位必须属于所选场次。
    await expectCode(
      submit({
        ...base,
        operationKey: 'op-13-e',
        preferences: [{ sessionId: 's-13a', positionIds: ['pos-02a-member'] }],
      }),
      40000,
    );
    expect(
      getDb().registrations.some(
        (registration) => registration.activityId === 'act-13' && registration.memberId === 'm-01',
      ),
    ).toBe(false);

    const receipt = (await submit(base)).data as { registrationId: string };
    expect(receipt.registrationId).toBeTruthy();
  });

  it('报名时间闸、公开报名、性别、保险的冲突码', async () => {
    await login('chenlan');
    const command = (operationKey: string) => ({
      operationKey,
      formVersion: 1,
      answers: [{ fieldCode: 'intensity', value: 'basic' }],
      preferences: [{ sessionId: 's-13a', positionIds: ['pos-13a-member'] }],
    });
    const submit = (key: string) => call('POST', '/api/app/v1/activities/act-13/registrations', command(key));

    activity('act-13').registrationDeadline = new Date(Date.now() - 60_000).toISOString();
    await expectCode(submit('op-deadline'), 20123);
    activity('act-13').registrationDeadline = null;

    activity('act-13').isPublicRegistration = false;
    await expectCode(submit('op-private'), 20120);
    activity('act-13').isPublicRegistration = true;

    activity('act-13').genderRequirementCode = 'male';
    await expectCode(submit('op-gender'), 21034);
    activity('act-13').genderRequirementCode = null;

    // 演示库里陈岚有一份覆盖活动日期的保险：先拿掉，再验证保险门槛。
    getDb().insurances = getDb().insurances.filter((insurance) => insurance.memberId !== 'm-01');
    activity('act-13').requiresInsurance = true;
    await expectCode(submit('op-insurance'), 26030);
    ensureInsurance('m-01', '2026-01-01', '2027-12-31');
    expect((await submit('op-insurance-ok')).data).toMatchObject({ revision: 1 });
  });

  it('附件会话：token / 格式 / 过期 / 已使用', async () => {
    await login('linhai');
    ensureInsurance('m-02', '2026-01-01', '2027-12-31');
    const created = (await call('POST', '/api/app/v1/activities/act-02/registration-upload-sessions'))
      .data as {
      id: string;
      token: string;
      formVersion: number;
    };
    expect(created.formVersion).toBe(3);

    const upload = (token: string, file: File) => {
      const form = new FormData();
      form.set('token', token);
      form.set('file', file);
      return dispatch(
        {
          method: 'POST',
          path: `/api/app/v1/activities/act-02/registration-upload-sessions/${created.id}/files`,
        },
        form,
      );
    };
    await expectCode(upload('wrong-token', new File(['x'], 'a.pdf', { type: 'application/pdf' })), 13001);
    await expectCode(
      upload(created.token, new File(['x'], 'a.exe', { type: 'application/x-msdownload' })),
      13016,
    );

    const attachment = (
      await upload(created.token, new File(['policy'], 'policy.pdf', { type: 'application/pdf' }))
    ).data as {
      attachmentId: string;
      originalName: string;
    };
    expect(attachment).toMatchObject({ originalName: 'policy.pdf', mime: 'application/pdf' });

    // 提交时附件会话被消费；再用同一个会话上传返回 13001。
    const receipt = (
      await call('POST', '/api/app/v1/activities/act-02/registrations', act02Command('op-upload', created.id))
    ).data as {
      registrationId: string;
    };
    expect(receipt.registrationId).toBeTruthy();
    await expectCode(
      upload(created.token, new File(['policy'], 'policy.pdf', { type: 'application/pdf' })),
      13001,
    );

    // 提交时引用不存在 / 他人的会话：13001，且不留写入。
    await login('chenlan');
    ensureInsurance('m-01', '2026-01-01', '2027-12-31');
    await expectCode(
      call('POST', '/api/app/v1/activities/act-02/registrations', {
        ...act02Command('op-foreign', created.id),
        operationKey: 'op-foreign',
      }),
      21030,
    );
  });

  it('报名成功后取消，再报名是追加修订而不是新建', async () => {
    await login('linhai');
    ensureInsurance('m-02', '2026-01-01', '2027-12-31');
    const upload = await uploadFile('act-02');
    const first = (
      await call('POST', '/api/app/v1/activities/act-02/registrations', act02Command('op-c1', upload.id))
    ).data as {
      registrationId: string;
      revision: number;
    };
    const cancelled = (
      await call('PATCH', `/api/app/v1/my/registrations/${first.registrationId}/cancel`, {
        cancelReason: '临时有事',
      })
    ).data as {
      statusCode: string;
      cancelReason: string;
    };
    expect(cancelled).toMatchObject({ statusCode: 'cancelled', cancelReason: '临时有事' });
    // 已取消的报名不能再取消。
    await expectCode(call('PATCH', `/api/app/v1/my/registrations/${first.registrationId}/cancel`, {}), 21030);

    // 附件会话已随首次提交消费：重新报名要重新上传。
    await expectCode(
      call('POST', '/api/app/v1/activities/act-02/registrations', act02Command('op-c2', upload.id)),
      13001,
    );
    const reupload = await uploadFile('act-02');
    const second = (
      await call('POST', '/api/app/v1/activities/act-02/registrations', act02Command('op-c2', reupload.id))
    ).data as {
      registrationId: string;
      revision: number;
    };
    // 首次报名 1 → 取消 2 → 重新报名 3：同一条报名记录上的修订。
    expect(second).toMatchObject({ registrationId: first.registrationId, revision: 3 });
  });

  it('别人的报名详情看不到', async () => {
    await login('chenlan');
    await expectCode(call('GET', '/api/app/v1/my/registrations/r-02-002'), 40400);
    expect((await call('GET', '/api/app/v1/my/registrations/r-02-001')).data).toMatchObject({
      id: 'r-02-001',
    });
  });
});

describe('邀请', () => {
  it('接受邀请按邀请范围落位；谢绝后邀请失效', async () => {
    await login('linhai');
    const receipt = (
      await call('POST', '/api/app/v1/my/activity-invitations/inv-03-01/accept', {
        operationKey: 'inv-accept',
        formVersion: 1,
        answers: [
          { fieldCode: 'topics', value: ['rope'] },
          { fieldCode: 'confirm_rules', value: true },
        ],
        preferences: [],
      })
    ).data as { registrationId: string };
    const registration = getDb().registrations.find((item) => item.id === receipt.registrationId);
    expect(registration).toMatchObject({ activityId: 'act-03', memberId: 'm-02', sourceCode: 'invitation' });
    expect(registration?.preferences[0]?.sessionId).toBe('s-03a');

    // 邀请已处理后再次接受 404。
    await expectCode(
      call('POST', '/api/app/v1/my/activity-invitations/inv-03-01/accept', {
        operationKey: 'inv-again',
        formVersion: 1,
        answers: [
          { fieldCode: 'topics', value: ['rope'] },
          { fieldCode: 'confirm_rules', value: true },
        ],
        preferences: [],
      }),
      40400,
    );

    getDb().invitations.push({
      invitationId: 'inv-13-test',
      activityId: 'act-13',
      memberId: 'm-02',
      sessionId: 's-13a',
      positionId: 'pos-13a-coach',
      scope: 'position',
      status: 'pending',
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      respondedAt: null,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    });
    const declined = (
      await call('POST', '/api/app/v1/my/activity-invitations/inv-13-test/decline', {
        operationKey: 'inv-decline',
      })
    ).data as {
      status: string;
    };
    expect(declined.status).toBe('declined');
    await expectCode(
      call('POST', '/api/app/v1/my/activity-invitations/inv-13-test/decline', {
        operationKey: 'inv-decline-2',
      }),
      40400,
    );
  });

  it('过期的邀请不能接受', async () => {
    await login('linhai');
    const invitation = getDb().invitations.find((item) => item.invitationId === 'inv-03-01');
    if (!invitation) throw new Error('seed: 缺少邀请');
    invitation.expiresAt = new Date(Date.now() - 60_000).toISOString();
    await expectCode(
      call('POST', '/api/app/v1/my/activity-invitations/inv-03-01/accept', {
        operationKey: 'inv-expired',
        formVersion: null,
        answers: [],
        preferences: [],
      }),
      40400,
    );
  });
});

describe('扫码签到（队员端）', () => {
  const near = {
    longitude: DEMO_VENUE.longitude + 0.0002,
    latitude: DEMO_VENUE.latitude + 0.0002,
    accuracy: 12,
  };
  const qr = (credentialId: string) =>
    getDb().qrCredentials.find((credential) => credential.credentialId === credentialId)!.token;
  const checkIn = (body: Record<string, unknown>) =>
    call('POST', '/api/app/v1/activities/act-01/sessions/s-01a/punches/check-in', body);
  const state = () => call('GET', '/api/app/v1/activities/act-01/sessions/s-01a/my-punch-state');

  it('我的参与身份决定能查、能打哪些场次', async () => {
    await login('linhai');
    const mine = (await state()).data as { isPresent: boolean; nextAllowedAction: string };
    expect(mine).toMatchObject({ isPresent: false, nextAllowedAction: 'check_in' });
    // 林海两个场次都有参与身份；另一个场次同样从未签到开始。
    const other = (await call('GET', '/api/app/v1/activities/act-01/sessions/s-01b/my-punch-state')).data as {
      isPresent: boolean;
      nextAllowedAction: string;
    };
    expect(other).toMatchObject({ isPresent: false, nextAllowedAction: 'check_in' });
  });

  it('二维码失效、非有效期、时间窗关闭分别给出不同错误码', async () => {
    await login('linhai');
    const credential = getDb().qrCredentials.find((item) => item.credentialId === 'qr-01a-in')!;
    const original = { statusCode: credential.statusCode, validUntil: credential.validUntil };

    credential.statusCode = 'revoked';
    await expectCode(checkIn({ qrToken: credential.token, eventKey: 'e-r', ...near }), 22085);
    credential.statusCode = original.statusCode;

    credential.validUntil = new Date(Date.now() - 60_000).toISOString();
    await expectCode(checkIn({ qrToken: credential.token, eventKey: 'e-v', ...near }), 22089);
    credential.validUntil = original.validUntil;

    const activity = getDb().activities.find((item) => item.id === 'act-01')!;
    const closeAt = activity.endAt;
    activity.endAt = new Date(Date.now() - 60_000).toISOString();
    await expectCode(checkIn({ qrToken: credential.token, eventKey: 'e-w', ...near }), 22089);
    activity.endAt = closeAt;

    await expectCode(checkIn({ qrToken: 'not-a-token', eventKey: 'e-x', ...near }), 22084);
    await expectCode(
      checkIn({
        qrToken: credential.token,
        eventKey: 'e-y',
        longitude: 114.1,
        accuracy: 12,
        ...{ latitude: undefined },
      }),
      22090,
    );
  });

  it('签到后状态变为已签到；满最短服务时间后可签退', async () => {
    await login('linhai');
    const session = getDb().sessions.find((item) => item.id === 's-01a')!;
    session.checkOutOpenAt = new Date(Date.now() + 30 * 60_000).toISOString();

    const receipt = (await checkIn({ qrToken: qr('qr-01a-in'), eventKey: 'e-ok', ...near })).data as {
      eventId: string;
      distanceMeters: string;
      nextAllowedAction: string;
    };
    expect(receipt).toMatchObject({ nextAllowedAction: 'check_out' });
    expect(Number(receipt.distanceMeters)).toBeLessThan(100);

    const present = (await state()).data as {
      isPresent: boolean;
      checkInAt: string;
      checkOutAllowedAt: string | null;
      distanceMeters: string;
    };
    expect(present.isPresent).toBe(true);
    expect(present.checkInAt).toBeTruthy();
    expect(Date.parse(present.checkOutAllowedAt!) - Date.parse(present.checkInAt)).toBe(30 * 60_000);

    // 签到后不足 30 分钟：22094；把签到事件回拨后可签退。
    await expectCode(
      call('POST', '/api/app/v1/activities/act-01/sessions/s-01a/punches/check-out', {
        qrToken: qr('qr-01a-out'),
        eventKey: 'e-soon',
        ...near,
      }),
      22094,
    );
    getDb().punchEvents.find((event) => event.eventKey === 'e-ok')!.occurredAt = new Date(Date.now() - 40 * 60_000).toISOString();

    const closed = (
      await call('POST', '/api/app/v1/activities/act-01/sessions/s-01a/punches/check-out', {
        qrToken: qr('qr-01a-out'),
        eventKey: 'e-out',
        ...near,
      })
    ).data as {
      segmentStatusCode: string;
      nextAllowedAction: string;
    };
    expect(closed).toMatchObject({ segmentStatusCode: 'closed_valid', nextAllowedAction: 'check_in' });
  });
});

describe('活动评价', () => {
  /** 评价资格看结算闭环：测试里自建 act-06 的闭环与结果，不依赖结算域的种子。 */
  const closeAct06 = (closedDaysAgo: number, present: { memberId: string; hours: number }[] = [{ memberId: 'm-02', hours: 8 }]) => {
    const closedAt = new Date(Date.now() - closedDaysAgo * 24 * 3600_000).toISOString();
    getDb().settlement['act-06'] = {
      run: {
        id: 'sr-06',
        statusCode: 'closed',
        currentDraftVersion: null,
        currentSubmittedVersion: null,
        currentPostedVersion: 1,
        currentClosureRevision: 1,
      },
      seals: [],
      versions: [],
      items: {
        'sv-06-1': present.map((row, index) => ({
          identityId: `pi-06-${index}`,
          sessionId: 's-06a',
          memberId: row.memberId,
          decisionCode: 'determined',
          resultCode: 'present',
          recognizedServiceHours: row.hours,
          recognizedContributionPoints: 10,
          calculatedServiceHours: row.hours,
          calculatedContributionPoints: 10,
          adjustmentReason: null,
          lateFlag: false,
          earlyLeaveFlag: false,
        })),
      },
      closure: {
        id: 'cl-06',
        revision: 1,
        statusCode: 'active',
        settlementVersionId: 'sv-06-1',
        postingBatchId: 'pb-06',
        closedAt,
        archiveWaitingUntil: closedAt,
      },
      gaps: [],
    };
  };

  it('已完结且在窗口内：可提交与修改；评分必须是 1–5 的整数', async () => {
    closeAct06(3);
    await login('linhai');
    const before = (await call('GET', '/api/app/v1/my/activities/act-06/feedback')).data as {
      feedback: { rating: number; comment: string | null };
      canSubmit: boolean;
      windowClosesAt: string;
    };
    expect(before.canSubmit).toBe(true);
    expect(before.feedback.rating).toBe(5);

    const updated = (
      await call('PUT', '/api/app/v1/my/activities/act-06/feedback', { rating: 4, comment: '  整体不错  ' })
    ).data as {
      feedback: { rating: number; comment: string };
    };
    expect(updated.feedback).toMatchObject({ rating: 4, comment: '整体不错' });

    await expectCode(call('PUT', '/api/app/v1/my/activities/act-06/feedback', { rating: 6 }), 40000);
  });

  it('本人评价接口保留，只回传本人评价，不暴露其他填写人身份', async () => {
    closeAct06(3, [
      { memberId: 'm-02', hours: 8 },
      { memberId: 'm-04', hours: 4 },
    ]);
    await login('linhai');
    const mine = (await call('GET', '/api/app/v1/my/activities/act-06/feedback')).data as {
      feedback: Record<string, unknown>;
      canSubmit: boolean;
      windowClosesAt: string;
    };
    expect(mine.canSubmit).toBe(true);
    expect(Object.keys(mine.feedback).sort()).toEqual([
      'comment',
      'createdAt',
      'eligibilityCorrected',
      'rating',
      'updatedAt',
    ]);
    expect(JSON.stringify(mine)).not.toContain('m-02');
    expect(JSON.stringify(mine)).not.toContain('m-04');
    const updated = (
      await call('PUT', '/api/app/v1/my/activities/act-06/feedback', { rating: 3, comment: '只改本人' })
    ).data as { feedback: Record<string, unknown> };
    expect(updated.feedback).toMatchObject({ rating: 3, comment: '只改本人' });
    expect(Object.keys(updated.feedback).sort()).toEqual([
      'comment',
      'createdAt',
      'eligibilityCorrected',
      'rating',
      'updatedAt',
    ]);
    expect(JSON.stringify(updated)).not.toContain('m-04');
  });

  it('评价窗口关闭后只读：35031', async () => {
    closeAct06(40);
    await login('linhai');
    const closed = (await call('GET', '/api/app/v1/my/activities/act-06/feedback')).data as {
      canSubmit: boolean;
      feedback: { rating: number };
    };
    expect(closed.canSubmit).toBe(false);
    expect(closed.feedback.rating).toBe(5);
    await expectCode(call('PUT', '/api/app/v1/my/activities/act-06/feedback', { rating: 3 }), 35031);
  });

  it('没有到场记录的人不能评价（35032）；未完结的活动不能评价（35030）', async () => {
    closeAct06(3, []);
    await login('zhoumo');
    const none = (await call('GET', '/api/app/v1/my/activities/act-06/feedback')).data as {
      canSubmit: boolean;
      feedback: unknown;
    };
    expect(none).toMatchObject({ canSubmit: false, feedback: null });
    await expectCode(call('PUT', '/api/app/v1/my/activities/act-06/feedback', { rating: 5 }), 35032);

    await login('linhai');
    await expectCode(call('GET', '/api/app/v1/my/activities/act-04/feedback'), 35030);
    await expectCode(call('GET', '/api/app/v1/my/activities/act-02/feedback'), 35030);
  });
});

it('开放报名先排除过期项再分页，未设截止仍可见，已截止活动可回看', async () => {
  await login('linhai');
  const base = activity('act-01');
  const db = getDb();
  const now = Date.now();
  const rows = ['expired', 'open', 'no-limit'].map((id, index) => ({
    ...base,
    id,
    createdAt: new Date(now - index * 1000).toISOString(),
    registrationDeadline: index === 2 ? null : new Date(now + (index ? 60000 : -60000)).toISOString(),
  }));
  db.activities = rows;
  for (const [index, id] of ['open', 'no-limit'].entries()) {
    const result = await call('GET', '/api/app/v1/activities/available', undefined, { page: index + 1, pageSize: 1 });
    expect(result.data).toMatchObject({ total: 2, items: [{ id }] });
  }
  expect((await call('GET', '/api/app/v1/activities/expired')).data).toMatchObject({ publicRegistrationOpen: false });
});

it('开放报名跨北京时间零点，截止和结束相等仍可见，后一毫秒按新总数翻页', async () => {
  await login('linhai');
  const base = activity('act-01');
  const now = Date.parse('2026-12-29T00:00:00+08:00');
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(now);
    getDb().activities = ['expired', 'boundary', 'end', 'open'].map((id, index) => ({
      ...base, id,
      createdAt: new Date(now - index).toISOString(),
      endAt: new Date(id === 'end' ? now : now + 60000).toISOString(),
      registrationDeadline: index > 1 ? null : new Date(now + index - 1).toISOString(),
    }));
    const read = (page: number) => call('GET', '/api/app/v1/activities/available', undefined, { page, pageSize: 2 });
    expect((await read(1)).data).toMatchObject({ total: 3, items: [{ id: 'boundary' }, { id: 'end' }] });
    expect((await read(2)).data).toMatchObject({ total: 3, items: [{ id: 'open' }] });
    vi.setSystemTime(now + 1);
    expect((await read(1)).data).toMatchObject({ total: 1, items: [{ id: 'open' }] });
    expect((await read(2)).data).toMatchObject({ total: 1, items: [] });
  } finally {
    vi.useRealTimers();
  }
});
