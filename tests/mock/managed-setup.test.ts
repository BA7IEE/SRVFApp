import { beforeEach, describe, expect, it } from 'vitest';
import { evaluateQualification } from '@/mock/domain/qualification';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import type { MockActivity, MockMember, MockParticipation, MockRegistration } from '@/mock/types';

const BASE = '/api/app/v1/my/managed-activities';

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

function activityOf(activityId: string): MockActivity {
  const activity = getDb().activities.find((candidate) => candidate.id === activityId);
  if (!activity) throw new Error(`seed: 缺少活动 ${activityId}`);
  return activity;
}

/** 相对活动开始时间的 ISO 串（分钟）。 */
function at(activityId: string, minutes: number): string {
  return new Date(Date.parse(activityOf(activityId).startAt) + minutes * 60_000).toISOString();
}

function sessionBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    code: 'S2',
    name: '下午演练',
    startAt: at('act-07', 240),
    endAt: at('act-07', 480),
    locationText: '大鹏湾训练水域',
    longitude: 114.496,
    latitude: 22.574,
    checkInOpenAt: at('act-07', 210),
    checkInCloseAt: at('act-07', 270),
    checkOutOpenAt: at('act-07', 450),
    checkOutCloseAt: at('act-07', 510),
    locationRequired: true,
    radiusMeters: 300,
    ...overrides,
  };
}

function sessionPositionBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { code: 'safety', name: '安全员', attendanceRoleCode: 'member', capacity: 2, ...overrides };
}

beforeEach(() => {
  resetDb();
});

describe('权限与状态', () => {
  it('未登录 40100；无权场次读取与活动不存在均为 20001', async () => {
    await expectCode(call('GET', `${BASE}/act-07/sessions`), 40100);
    await login('linhai');
    await expectCode(call('GET', `${BASE}/act-07/sessions`), 20001);
    await expectCode(call('GET', `${BASE}/act-07/registration-form`), 30100);
    await expectCode(call('GET', `${BASE}/act-07/time-policy-selection`), 30100);
    await expectCode(call('GET', `${BASE}/act-07/template-resolution`), 30100);
  });

  it('仅考勤协办可见概览计数，不能读取报名场次；撤权后概览也不可见', async () => {
    await login('linhai');
    const collaborator = getDb().collaborators.find(
      (assignment) => assignment.activityId === 'act-02' && assignment.responsibilityType === 'collaborator',
    )!;
    collaborator.canManageRegistrations = false;
    collaborator.canManageAttendance = true;
    expect((await call('GET', `${BASE}/act-02`)).data).toMatchObject({ counts: { sessions: 2 } });
    await expectCode(call('GET', `${BASE}/act-02/sessions`), 20001);
    collaborator.status = 'ended';
    await expectCode(call('GET', `${BASE}/act-02`), 30100);
    await expectCode(call('GET', `${BASE}/act-02/sessions`), 20001);
  });

  it('协办人可读；写操作只对草稿开放', async () => {
    await login('linhai');
    const sessions = (await call('GET', `${BASE}/act-02/sessions`)).data as { total: number };
    expect(sessions.total).toBe(2);
    await expectCode(call('POST', `${BASE}/act-02/sessions`, sessionBody()), 20037);
    await expectCode(call('PUT', `${BASE}/act-02/registration-form`, { form: { fields: [] } }), 20037);
    await expectCode(call('PUT', `${BASE}/act-02/qualification-rules`, { ruleSets: [] }), 20037);

    await login('chenlan');
    activityOf('act-07').statusCode = 'completed';
    await expectCode(call('POST', `${BASE}/act-07/sessions`, sessionBody()), 20030);
    await expectCode(call('GET', `${BASE}/act-07/registration-form`), 20030);
    await expectCode(call('GET', `${BASE}/act-07/qualification-rules`), 20030);
    const activityScope = { layerCode: 'activity', sessionId: null, positionId: null };
    await expectCode(
      call('PATCH', `${BASE}/act-07/time-policy-selection`, {
        operationKey: 'op',
        expectedRevision: 1,
        changes: [{ scope: activityScope, selection: { mode: 'inherit', pointer: null } }],
      }),
      20206,
    );
  });
});

describe('场次', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  it('列表按排序值返回，DTO 字段齐全', async () => {
    const page = (await call('GET', `${BASE}/act-07/sessions`)).data as {
      items: Record<string, unknown>[];
      total: number;
      page: number;
      pageSize: number;
    };
    expect(page).toMatchObject({ total: 1, page: 1 });
    expect(page.items[0]).toMatchObject({
      sessionId: 's-07a',
      activityId: 'act-07',
      code: 'S1',
      name: '上午演练',
      locationRequired: true,
      radiusMeters: 400,
      locationPolicySourceCode: 'session',
      statusCode: 'scheduled',
      lateGraceMinutes: 10,
      earlyLeaveThresholdMinutes: 30,
    });
    expect(typeof page.items[0]?.checkInOpenAt).toBe('string');
  });

  it('新增场次：默认值与落库', async () => {
    const created = (
      await call('POST', `${BASE}/act-07/sessions`, sessionBody({ meetingPoint: '码头集合点', capacity: 12 }))
    ).data as Record<string, unknown>;
    expect(created).toMatchObject({
      activityId: 'act-07',
      code: 'S2',
      name: '下午演练',
      meetingPoint: '码头集合点',
      capacity: 12,
      lateGraceMinutes: 15,
      earlyLeaveThresholdMinutes: 15,
    });
    expect(
      getDb().sessions.some((session) => session.id === created.sessionId && session.activityId === 'act-07'),
    ).toBe(true);

    const page = (await call('GET', `${BASE}/act-07/sessions`)).data as { total: number };
    expect(page.total).toBe(2);
  });

  it('新增场次的校验顺序与错误码', async () => {
    const post = (overrides: Record<string, unknown>) =>
      call('POST', `${BASE}/act-07/sessions`, sessionBody(overrides));
    await expectCode(post({ code: 'S1' }), 20131);
    await expectCode(post({ name: '上午演练' }), 20132);
    await expectCode(post({ endAt: at('act-07', 200) }), 20134);
    await expectCode(post({ endAt: at('act-07', 600) }), 20134);
    await expectCode(post({ capacity: 0 }), 20133);
    await expectCode(post({ checkInCloseAt: at('act-07', 520) }), 20135);
    await expectCode(post({ lateGraceMinutes: 61 }), 20135);
    await expectCode(post({ preparationStartAt: at('act-07', 300) }), 20135);
    await expectCode(post({ radiusMeters: null }), 20136);
    await expectCode(post({ radiusMeters: 20 }), 20136);
    await expectCode(post({ locationRequired: false }), 20136);
    await expectCode(post({ longitude: 114.05, latitude: undefined }), 20136);
    await expectCode(
      post({ longitude: undefined, latitude: undefined, locationRequired: false, radiusMeters: null }),
      20260,
    );
    await expectCode(post({ startAt: 'not-a-date' }), 20134);
    expect(getDb().sessions.filter((session) => session.activityId === 'act-07')).toHaveLength(1);
  });

  it('修改场次：合并后校验，重名被拒', async () => {
    const created = (await call('POST', `${BASE}/act-07/sessions`, sessionBody())).data as {
      sessionId: string;
    };
    const updated = (
      await call('PATCH', `${BASE}/act-07/sessions/${created.sessionId}`, {
        name: '下午演练（改）',
        radiusMeters: 500,
      })
    ).data as Record<string, unknown>;
    expect(updated).toMatchObject({
      name: '下午演练（改）',
      radiusMeters: 500,
      code: 'S2',
      startAt: at('act-07', 240),
    });
    await expectCode(
      call('PATCH', `${BASE}/act-07/sessions/${created.sessionId}`, { name: '上午演练' }),
      20132,
    );
    await expectCode(
      call('PATCH', `${BASE}/act-07/sessions/${created.sessionId}`, { radiusMeters: null }),
      20136,
    );
    await expectCode(call('PATCH', `${BASE}/act-07/sessions/s-01a`, { name: 'x' }), 20001);
  });

  it('删除场次：连带软删岗位；有参与身份时 20127', async () => {
    const participation: MockParticipation = {
      id: 'pi-test-1',
      activityId: 'act-07',
      sessionId: 's-07a',
      memberId: 'm-02',
      registrationId: 'r-test-1',
      positionId: 'pos-07a-member',
      attendanceRoleCode: 'member',
      statusCode: 'active',
      revision: 1,
      createdAt: new Date().toISOString(),
    };
    getDb().participations.push(participation);
    await expectCode(call('DELETE', `${BASE}/act-07/sessions/s-07a`), 20127);

    getDb().participations.pop();
    const removed = (await call('DELETE', `${BASE}/act-07/sessions/s-07a`)).data as { sessionId: string };
    expect(removed.sessionId).toBe('s-07a');
    const page = (await call('GET', `${BASE}/act-07/sessions`)).data as { total: number };
    expect(page.total).toBe(0);
    await expectCode(call('GET', `${BASE}/act-07/sessions/s-07a/positions`), 20001);
    expect(
      getDb().positions.filter((position) => position.sessionId === 's-07a' && !position.deletedAt),
    ).toHaveLength(0);
  });
});

describe('岗位', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  it('活动级岗位：新增、同名与名额校验', async () => {
    const post = (body: Record<string, unknown>) => call('POST', `${BASE}/act-07/positions`, body);
    const created = (
      await post({ name: '后勤', attendanceRoleCode: 'member', capacity: 4, description: '物资与餐饮' })
    ).data as Record<string, unknown>;
    expect(created).toMatchObject({
      activityId: 'act-07',
      name: '后勤',
      attendanceRoleCode: 'member',
      capacity: 4,
      description: '物资与餐饮',
    });
    const list = (await call('GET', `${BASE}/act-07/positions`)).data as { activityPositionId: string }[];
    expect(list.map((position) => position.activityPositionId)).toEqual([created.activityPositionId]);

    await expectCode(post({ name: '后勤', attendanceRoleCode: 'member', capacity: 1 }), 20003);
    await expectCode(post({ name: '摄影', attendanceRoleCode: 'pilot', capacity: 1 }), 22051);
    await expectCode(
      post({ name: '摄影', attendanceRoleCode: 'member', capacity: 1, genderRequirementCode: 'x' }),
      20013,
    );
    await expectCode(post({ name: '摄影', attendanceRoleCode: 'member', capacity: 0 }), 20018);
    await expectCode(post({ name: '摄影', attendanceRoleCode: 'member', capacity: 21 }), 20018);
    await expectCode(post({ name: '摄影', attendanceRoleCode: 'member' }), 20018);
    await expectCode(
      post({
        name: '摄影',
        attendanceRoleCode: 'member',
        capacity: 1,
        startAt: at('act-07', -10),
        endAt: at('act-07', 30),
      }),
      20017,
    );
    await expectCode(
      post({ name: '摄影', attendanceRoleCode: 'member', capacity: 1, startAt: at('act-07', 30) }),
      20017,
    );
  });

  it('活动级岗位：审核中不可改；活跃报名不可删', async () => {
    await expectCode(
      call('POST', `${BASE}/act-08-uav/positions`, { name: '后勤', attendanceRoleCode: 'member', capacity: 1 }),
      20032,
    );

    const created = (
      await call('POST', `${BASE}/act-07/positions`, {
        name: '后勤',
        attendanceRoleCode: 'member',
        capacity: 4,
      })
    ).data as { activityPositionId: string };
    const registration: MockRegistration = {
      id: 'r-test-pos',
      activityId: 'act-07',
      memberId: 'm-02',
      statusCode: 'pending',
      waitlistPosition: null,
      registeredAt: new Date().toISOString(),
      reviewedAt: null,
      reviewNote: null,
      cancelledAt: null,
      cancelReason: null,
      extras: null,
      formVersion: null,
      answers: [],
      preferences: [],
      sessionId: null,
      positionId: created.activityPositionId,
      sourceCode: 'self',
      revision: 1,
      revisionId: 'r-test-pos-r1',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      deletedAt: null,
    };
    getDb().registrations.push(registration);
    await expectCode(call('DELETE', `${BASE}/act-07/positions/${created.activityPositionId}`), 20031);

    registration.statusCode = 'cancelled';
    const removed = (await call('DELETE', `${BASE}/act-07/positions/${created.activityPositionId}`)).data as {
      activityPositionId: string;
    };
    expect(removed.activityPositionId).toBe(created.activityPositionId);
    expect((await call('GET', `${BASE}/act-07/positions`)).data).toEqual([]);
    await expectCode(call('DELETE', `${BASE}/act-07/positions/${created.activityPositionId}`), 20002);
  });

  it('场次岗位：新增、修改与校验', async () => {
    const path = `${BASE}/act-07/sessions/s-07a/positions`;
    const post = (overrides: Record<string, unknown>) => call('POST', path, sessionPositionBody(overrides));
    const created = (await post({ leaderMemberId: 'm-07', equipmentNotes: '救生衣、抛绳包' })).data as Record<
      string,
      unknown
    >;
    expect(created).toMatchObject({
      sessionId: 's-07a',
      code: 'safety',
      name: '安全员',
      leaderMemberId: 'm-07',
      equipmentNotes: '救生衣、抛绳包',
      locationRequired: null,
      radiusMeters: null,
    });

    await expectCode(post({ code: 'safety' }), 20137);
    await expectCode(post({ code: 'safety-2', name: '安全员' }), 20138);
    await expectCode(post({ code: 'safety-2', name: '观察员', leaderMemberId: 'm-99' }), 20035);
    await expectCode(post({ code: 'safety-3', name: '观察员', attendanceRoleCode: 'pilot' }), 22051);
    await expectCode(
      post({ code: 'safety-4', name: '观察员', startAt: at('act-07', 300), endAt: at('act-07', 330) }),
      20140,
    );
    await expectCode(
      post({ code: 'safety-5', name: '观察员', locationRequired: false, radiusMeters: 200 }),
      20141,
    );
    await expectCode(post({ code: 'safety-6', name: '观察员', radiusMeters: 20000 }), 20141);

    const updated = (
      await call('PATCH', `${path}/${created.positionId}`, { capacity: 3, genderRequirementCode: 'female' })
    ).data as Record<string, unknown>;
    expect(updated).toMatchObject({ capacity: 3, genderRequirementCode: 'female', code: 'safety' });
    await expectCode(call('PATCH', `${path}/${created.positionId}`, { name: '教练' }), 20138);
    await expectCode(call('PATCH', `${path}/${created.positionId}`, { capacity: 0 }), 20139);
    await expectCode(call('PATCH', `${path}/pos-01a-member`, { capacity: 1 }), 20001);
    await expectCode(call('POST', `${BASE}/act-07/sessions/s-01a/positions`, sessionPositionBody()), 20001);
  });

  it('场次岗位：有参与身份时 20127', async () => {
    const path = `${BASE}/act-07/sessions/s-07a/positions`;
    getDb().participations.push({
      id: 'pi-test-2',
      activityId: 'act-07',
      sessionId: 's-07a',
      memberId: 'm-02',
      registrationId: 'r-test-2',
      positionId: 'pos-07a-member',
      attendanceRoleCode: 'member',
      statusCode: 'cancelled',
      revision: 1,
      createdAt: new Date().toISOString(),
    });
    await expectCode(call('DELETE', `${path}/pos-07a-member`), 20127);

    getDb().participations.pop();
    const removed = (await call('DELETE', `${path}/pos-07a-member`)).data as { positionId: string };
    expect(removed.positionId).toBe('pos-07a-member');
    const page = (await call('GET', path)).data as { total: number; items: { positionId: string }[] };
    expect(page.total).toBe(2);
    expect(page.items.map((position) => position.positionId)).toEqual(['pos-07a-coach', 'pos-07a-info']);
  });
});

describe('报名表单', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  const textField = (overrides: Record<string, unknown> = {}) => ({
    fieldCode: 'remark',
    typeCode: 'short_text',
    label: '备注',
    required: false,
    visibilityCode: 'self_and_owner',
    exportable: false,
    sortOrder: 0,
    maxLength: 60,
    ...overrides,
  });

  it('读取：没有表单返回 null；治理信息只在管理端出现', async () => {
    expect((await call('GET', `${BASE}/act-08-uav/registration-form`)).data).toBeNull();
    const form = (await call('GET', `${BASE}/act-07/registration-form`)).data as {
      version: number;
      fields: Record<string, unknown>[];
    };
    expect(form.version).toBe(1);
    expect(form.fields).toHaveLength(5);
    expect(form.fields[0]).toMatchObject({
      fieldCode: 'swim_ability',
      typeCode: 'single_choice',
      required: true,
    });
    expect(form.fields[0]?.governance).toMatchObject({
      purposeCode: 'activity_specific_note',
      dataClassCode: 'ordinary',
      prefillSourceCode: null,
    });

    const memberForm = (await call('GET', '/api/app/v1/activities/act-02')).data as {
      registrationForm: { fields: Record<string, unknown>[] };
    };
    expect(memberForm.registrationForm.fields[0]?.governance).toBeUndefined();
  });

  it('整表保存：内容不变不升版本，变更后版本 +1 并按排序值落库', async () => {
    const before = (await call('GET', `${BASE}/act-07/registration-form`)).data as { fields: unknown[] };
    const same = (await call('PUT', `${BASE}/act-07/registration-form`, { form: { fields: before.fields } }))
      .data as { version: number };
    expect(same.version).toBe(1);

    const reordered = [...before.fields]
      .reverse()
      .map((field, index) => ({ ...(field as Record<string, unknown>), sortOrder: index }));
    const saved = (await call('PUT', `${BASE}/act-07/registration-form`, { form: { fields: reordered } }))
      .data as { version: number; fields: { fieldCode: string; sortOrder: number }[] };
    expect(saved.version).toBe(2);
    expect(saved.fields.map((field) => field.fieldCode)).toEqual([
      'confirm_safety',
      'health_note',
      'first_aid_cert',
      'wetsuit_size',
      'swim_ability',
    ]);
    expect(getDb().registrationForms['act-07']?.version).toBe(2);
  });

  it('旧式表单：新增字段、数值规范化与停用', async () => {
    const saved = (
      await call('PUT', `${BASE}/act-09/registration-form`, {
        form: {
          fields: [
            textField(),
            textField({
              fieldCode: 'age',
              typeCode: 'number',
              label: '年龄',
              sortOrder: 1,
              maxLength: null,
              minValue: 18,
              maxValue: '60.50',
            }),
          ],
        },
      })
    ).data as {
      version: number;
      fields: {
        fieldCode: string;
        minValue: string | null;
        maxValue: string | null;
        maxLength: number | null;
      }[];
    };
    expect(saved.version).toBe(2);
    expect(saved.fields[1]).toMatchObject({
      fieldCode: 'age',
      minValue: '18',
      maxValue: '60.5',
      maxLength: null,
    });

    expect((await call('PUT', `${BASE}/act-09/registration-form`, { form: null })).data).toBeNull();
    expect((await call('GET', `${BASE}/act-09/registration-form`)).data).toBeNull();
    expect(getDb().registrationForms['act-09']).toBeUndefined();
  });

  it('字段校验与后端一致', async () => {
    const put = (fields: unknown[]) => call('PUT', `${BASE}/act-09/registration-form`, { form: { fields } });
    await expectCode(put([]), 40000);
    await expectCode(put([textField(), textField({ sortOrder: 0 })]), 40000);
    await expectCode(put([textField({ minValue: 1 })]), 40000);
    await expectCode(put([textField({ minLength: 80 })]), 40000);
    await expectCode(put([textField({ typeCode: 'single_choice' })]), 40000);
    await expectCode(
      put([
        textField({
          typeCode: 'single_choice',
          options: [
            { value: 'a', label: 'A' },
            { value: 'a', label: 'B' },
          ],
        }),
      ]),
      40000,
    );
    await expectCode(
      put([textField({ typeCode: 'multi_choice', options: [{ value: 'a', label: 'A' }], maxSelections: 2 })]),
      40000,
    );
    await expectCode(put([textField({ typeCode: 'date', maxLength: 10 })]), 40000);
    await expectCode(put([textField({ typeCode: 'number', minValue: 10, maxValue: 1 })]), 40000);
    await expectCode(put([textField({ visibilityCode: 'everyone' })]), 40000);
    await expectCode(put([textField({ unknownKey: true })]), 40000);
    await expectCode(
      call('PUT', `${BASE}/act-09/registration-form`, { form: { fields: [textField()], extra: 1 } }),
      40000,
    );
    expect(getDb().registrationForms['act-09']?.version).toBe(1);
  });

  it('治理信息：整表统一，敏感与可导出被拒，已治理的表不能退回旧式', async () => {
    const governance = {
      purposeCode: 'activity_specific_note',
      dataClassCode: 'ordinary',
      retentionPolicyCode: 'activity_lifecycle',
      maskingPolicyCode: 'none',
      prefillSourceCode: null,
    };
    const put = (fields: unknown[]) => call('PUT', `${BASE}/act-09/registration-form`, { form: { fields } });
    await expectCode(put([textField({ governance }), textField({ fieldCode: 'other' })]), 40000);
    await expectCode(put([textField({ governance, exportable: true })]), 40000);
    await expectCode(put([textField({ governance: { ...governance, dataClassCode: 'sensitive' } })]), 40000);
    await expectCode(put([textField({ governance: { purposeCode: 'activity_specific_note' } })]), 40000);

    const governed = (await put([textField({ governance })]).then((response) => response.data)) as {
      version: number;
      fields: { governance?: unknown }[];
    };
    expect(governed.version).toBe(2);
    expect(governed.fields[0]?.governance).toMatchObject({ dataClassCode: 'ordinary' });
    await expectCode(put([textField()]), 40000);
  });
});

describe('资格规则', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  it('读取：按活动 / 场次 / 岗位排序，规则按排序值', async () => {
    const rules = (await call('GET', `${BASE}/act-07/qualification-rules`)).data as {
      ruleSets: {
        scope: { sessionId: string | null; positionId: string | null };
        version: number;
        rules: Record<string, unknown>[];
      }[];
    };
    expect(rules.ruleSets.map((set) => [set.scope.sessionId, set.scope.positionId])).toEqual([
      [null, null],
      ['s-07a', null],
      ['s-07a', 'pos-07a-coach'],
    ]);
    expect(rules.ruleSets[0]?.rules[1]).toMatchObject({
      ruleTypeCode: 'grade',
      enforcementCode: 'warn',
      operator: 'in',
      warnScore: 5,
    });
    expect(rules.ruleSets[0]?.rules[0]).toMatchObject({
      ruleTypeCode: 'insurance',
      operator: 'covers_activity',
      warnScore: null,
    });
    expect(rules.ruleSets[0]?.rules[0]?.codes).toBeUndefined();
  });

  it('保存：不变的规则集保持版本，变更的规则集版本 +1', async () => {
    const before = (await call('GET', `${BASE}/act-07/qualification-rules`)).data as {
      ruleSets: { scope: unknown; version: number; rules: Record<string, unknown>[] }[];
    };
    // 读回来的拦截规则带 warnScore: null；写回去时必须省略（后端对 block + warnScore 一律 40000）。
    const toInput = (ruleSets: { scope: unknown; rules: Record<string, unknown>[] }[]) =>
      ruleSets.map((set) => ({
        scope: set.scope,
        rules: set.rules.map(({ warnScore, ...rule }) =>
          warnScore === null ? rule : { ...rule, warnScore },
        ),
      }));
    const same = (
      await call('PUT', `${BASE}/act-07/qualification-rules`, {
        expectedVersions: before.ruleSets.map(({scope, version}) => ({scope, version})),
        ruleSets: toInput(before.ruleSets),
      })
    ).data as { ruleSets: { version: number }[] };
    expect(same.ruleSets.map((set) => set.version)).toEqual([1, 1, 1]);

    const changed = structuredClone(toInput(before.ruleSets));
    changed[0]!.rules = [
      {
        ruleTypeCode: 'grade',
        enforcementCode: 'block',
        operator: 'in',
        codes: ['level-2', 'level-1'],
        message: '仅限正式队员',
        sortOrder: 0,
      },
    ];
    const saved = (await call('PUT', `${BASE}/act-07/qualification-rules`, { ruleSets: changed })).data as {
      ruleSets: { version: number; rules: { codes?: string[] }[] }[];
    };
    expect(saved.ruleSets.map((set) => set.version)).toEqual([2, 1, 1]);
    expect(saved.ruleSets[0]?.rules[0]?.codes).toEqual(['level-1', 'level-2']);

    const cleared = (await call('PUT', `${BASE}/act-07/qualification-rules`, { ruleSets: [changed[1]] }))
      .data as { ruleSets: { scope: { sessionId: string | null }; version: number }[] };
    expect(cleared.ruleSets).toHaveLength(1);
    expect(cleared.ruleSets[0]).toMatchObject({ scope: { sessionId: 's-07a' }, version: 1 });
  });

  it('规则校验与后端一致', async () => {
    const put = (ruleSets: unknown[]) => call('PUT', `${BASE}/act-09/qualification-rules`, { ruleSets });
    const scope = { sessionId: null, positionId: null };
    const base = {
      ruleTypeCode: 'grade',
      enforcementCode: 'block',
      operator: 'in',
      codes: ['level-1'],
      message: '仅限正式队员',
      sortOrder: 0,
    };
    await expectCode(put([{ scope, rules: [] }]), 40000);
    await expectCode(put([{ scope, rules: [{ ...base, operator: 'has_any' }] }]), 40000);
    await expectCode(put([{ scope, rules: [{ ...base, codes: [] }] }]), 40000);
    await expectCode(put([{ scope, rules: [{ ...base, enforcementCode: 'warn' }] }]), 40000);
    await expectCode(put([{ scope, rules: [{ ...base, warnScore: 5 }] }]), 40000);
    await expectCode(put([{ scope, rules: [{ ...base, enforcementCode: 'warn', warnScore: 101 }] }]), 40000);
    await expectCode(put([{ scope, rules: [{ ...base, message: '' }] }]), 40000);
    await expectCode(put([{ scope, rules: [base, { ...base, sortOrder: 0 }] }]), 40000);
    await expectCode(
      put([
        {
          scope,
          rules: [
            {
              ...base,
              ruleTypeCode: 'age',
              operator: 'between',
              codes: undefined,
              minYears: 30,
              maxYears: 20,
            },
          ],
        },
      ]),
      40000,
    );
    await expectCode(
      put([
        { scope, rules: [{ ...base, ruleTypeCode: 'insurance', operator: 'covers_activity', codes: ['x'] }] },
      ]),
      40000,
    );
    await expectCode(put([{ scope, rules: [{ ...base, warnScore: null }] }]), 40000);
    await expectCode(
      put([{ scope: { sessionId: null, positionId: 'pos-09a-instructor' }, rules: [base] }]),
      40000,
    );
    await expectCode(
      put([
        { scope, rules: [base] },
        { scope, rules: [base] },
      ]),
      40000,
    );
    await expectCode(put([{ scope: { sessionId: 's-01a', positionId: null }, rules: [base] }]), 21041);
    await expectCode(
      put([{ scope: { sessionId: 's-09a', positionId: 'pos-07a-member' }, rules: [base] }]),
      21041,
    );
    expect(getDb().qualificationRules['act-09']).toHaveLength(2);
  });

  it('保存后报名资格判定跟着变', async () => {
    const db = getDb();
    const activity = activityOf('act-07');
    const volunteer = db.members.find((member) => member.id === 'm-03') as MockMember;
    const before = evaluateQualification(db, volunteer, activity);
    expect(before.resultCode).toBe('fail');

    const rules = (await call('GET', `${BASE}/act-07/qualification-rules`)).data as {
      ruleSets: { scope: { sessionId: string | null }; rules: Record<string, unknown>[] }[];
    };
    const withoutInsurance = rules.ruleSets.map((set) => ({
      scope: set.scope,
      rules: set.rules
        .filter((rule) => rule.ruleTypeCode !== 'insurance')
        .map(({ warnScore, ...rule }) => (warnScore === null ? rule : { ...rule, warnScore })),
    }));
    await call('PUT', `${BASE}/act-07/qualification-rules`, { ruleSets: withoutInsurance });

    const after = evaluateQualification(db, volunteer, activity);
    expect(after.resultCode).toBe('warn');
    expect(after.unmetRules[0]).toMatchObject({
      resultCode: 'warn',
      warnScore: 5,
      message: '非正式队员报名需负责人确认',
    });
  });
});

describe('政策选择', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  const pointer = (versionId: string) => {
    const policy = getDb().catalog.timePolicies.find((entry) => entry.versionId === versionId);
    if (!policy) throw new Error(`seed: 缺少时长政策 ${versionId}`);
    return { policyId: policy.policyId, versionId: policy.versionId, definitionHash: policy.definitionHash };
  };

  const contributionPointer = (versionId: string) => {
    const policy = getDb().catalog.contributionPolicies.find((entry) => entry.versionId === versionId);
    if (!policy) throw new Error(`seed: 缺少贡献政策 ${versionId}`);
    return {
      policyId: policy.policyId,
      versionId: policy.versionId,
      definitionHash: policy.definitionHash,
      evaluatorVersion: policy.evaluatorVersion,
    };
  };

  it('读取：修订号、条目、解析汇总', async () => {
    const selection = (await call('GET', `${BASE}/act-07/time-policy-selection`)).data as {
      activityId: string;
      selectionRevisionId: string | null;
      revision: number;
      selectionHash: string | null;
      items: {
        scope: { layerCode: string; sessionId: string | null; positionId: string | null };
        selection: { mode: string; pointer: { versionId: string } | null };
      }[];
      total: number;
      resolutionSummary: { targetCount: number; resolvedTargetCount: number; unresolvedTargetCount: number };
    };
    expect(selection).toMatchObject({ activityId: 'act-07', revision: 1, total: 3 });
    expect(selection.selectionRevisionId).toBeTruthy();
    expect(selection.selectionHash).toMatch(/^[0-9a-f]{64}$/);
    expect(selection.items.map((item) => item.scope.layerCode)).toEqual(['activity', 'position', 'session']);
    expect(selection.items.find((item) => item.scope.layerCode === 'session')?.selection).toEqual({
      mode: 'inherit',
      pointer: null,
    });
    // 活动 + 场次 + 3 个岗位都有解析结果。
    expect(selection.resolutionSummary).toEqual({
      targetCount: 5,
      resolvedTargetCount: 5,
      unresolvedTargetCount: 0,
    });

    const empty = (await call('GET', `${BASE}/act-09/time-policy-selection`)).data as Record<string, unknown>;
    expect(empty).toMatchObject({
      revision: 0,
      selectionRevisionId: null,
      selectionHash: null,
      items: [],
      total: 0,
    });
    await expectCode(
      call('GET', `${BASE}/act-09/time-policy-selection`, undefined, { pageSize: 101 }),
      40000,
    );
    await expectCode(call('GET', `${BASE}/act-07/time-policy-selection`, undefined, { revision: 5 }), 20206);
  });

  it('增量保存：修订号 +1、哈希变化、同意图重放、换意图冲突', async () => {
    const body = {
      operationKey: 'op-time-1',
      expectedRevision: 1,
      changes: [
        {
          scope: { layerCode: 'position', sessionId: 's-07a', positionId: 'pos-07a-info' },
          selection: { mode: 'explicit', pointer: pointer('tp-training-v2') },
        },
      ],
    };
    const before = (await call('GET', `${BASE}/act-07/time-policy-selection`)).data as {
      selectionHash: string;
    };
    const receipt = (await call('PATCH', `${BASE}/act-07/time-policy-selection`, body)).data as {
      selectionRevisionId: string;
      revision: number;
      selectionHash: string;
      createdAt: string;
    };
    expect(receipt).toMatchObject({ activityId: 'act-07', revision: 2 });
    expect(receipt.selectionHash).not.toBe(before.selectionHash);

    const replay = (await call('PATCH', `${BASE}/act-07/time-policy-selection`, body)).data as {
      selectionRevisionId: string;
    };
    expect(replay.selectionRevisionId).toBe(receipt.selectionRevisionId);
    await expectCode(
      call('PATCH', `${BASE}/act-07/time-policy-selection`, {
        ...body,
        changes: [
          {
            scope: { layerCode: 'session', sessionId: 's-07a', positionId: null },
            selection: { mode: 'inherit', pointer: null },
          },
        ],
      }),
      20208,
    );

    const after = (await call('GET', `${BASE}/act-07/time-policy-selection`)).data as {
      revision: number;
      items: {
        scope: { positionId: string | null };
        selection: { mode: string; pointer: { versionId: string } | null };
      }[];
    };
    expect(after.revision).toBe(2);
    expect(after.items.find((item) => item.scope.positionId === 'pos-07a-info')?.selection).toEqual({
      mode: 'explicit',
      pointer: pointer('tp-training-v2'),
    });

    await expectCode(
      call('PATCH', `${BASE}/act-07/time-policy-selection`, { ...body, operationKey: 'op-time-2' }),
      20207,
    );
  });

  it('增量保存的校验：过期、无变化、引用不可用、非草稿', async () => {
    const patch = (body: Record<string, unknown>) =>
      call('PATCH', `${BASE}/act-07/time-policy-selection`, {
        operationKey: `op-${Math.random()}`,
        expectedRevision: 1,
        ...body,
      });
    const activityScope = { layerCode: 'activity', sessionId: null, positionId: null };
    await expectCode(
      patch({
        expectedRevision: 0,
        changes: [
          { scope: activityScope, selection: { mode: 'explicit', pointer: pointer('tp-default-v1') } },
        ],
      }),
      20207,
    );
    await expectCode(
      patch({
        changes: [
          { scope: activityScope, selection: { mode: 'explicit', pointer: pointer('tp-training-v2') } },
        ],
      }),
      20211,
    );
    await expectCode(
      patch({
        changes: [
          {
            scope: activityScope,
            selection: {
              mode: 'explicit',
              pointer: { ...pointer('tp-default-v1'), versionId: 'tp-missing' },
            },
          },
        ],
      }),
      20206,
    );
    await expectCode(
      patch({
        changes: [
          {
            scope: activityScope,
            selection: {
              mode: 'explicit',
              pointer: { ...pointer('tp-default-v1'), definitionHash: 'deadbeef' },
            },
          },
        ],
      }),
      20210,
    );
    await expectCode(
      patch({
        changes: [
          {
            scope: { layerCode: 'session', sessionId: 's-01a', positionId: null },
            selection: { mode: 'inherit', pointer: null },
          },
        ],
      }),
      20206,
    );
    await expectCode(
      patch({
        changes: [
          {
            scope: { layerCode: 'activity', sessionId: 's-07a', positionId: null },
            selection: { mode: 'inherit', pointer: null },
          },
        ],
      }),
      20205,
    );
    await expectCode(patch({ changes: [] }), 20205);
    await expectCode(
      call('PATCH', `${BASE}/act-07/time-policy-selection`, { expectedRevision: 1, changes: [] }),
      40000,
    );
    await expectCode(
      call('PATCH', `${BASE}/act-02/time-policy-selection`, {
        operationKey: 'op-pub',
        expectedRevision: 1,
        changes: [{ scope: activityScope, selection: { mode: 'inherit', pointer: null } }],
      }),
      20206,
    );
    await expectCode(
      call('PATCH', `${BASE}/act-08-uav/time-policy-selection`, {
        operationKey: 'op-review',
        expectedRevision: 1,
        changes: [{ scope: activityScope, selection: { mode: 'inherit', pointer: null } }],
      }),
      20206,
    );
    expect(getDb().policySelections['act-07']?.time?.revision).toBe(1);
  });

  it('贡献政策：岗位继承等于撤销岗位级选择；首次保存必须带活动级', async () => {
    const contribution = (await call('GET', `${BASE}/act-07/contribution-policy-selection`)).data as {
      revision: number;
      items: {
        scope: { layerCode: string; positionId: string | null };
        selection: { mode: string; pointer: { versionId: string; evaluatorVersion: number } | null };
      }[];
      resolved: {
        scope: { layerCode: string; positionId: string | null };
        pointer: { versionId: string } | null;
        sourceLayerCode: string | null;
      }[];
    };
    expect(contribution.revision).toBe(1);
    expect(
      contribution.items.find((item) => item.scope.positionId === 'pos-07a-coach')?.selection.pointer,
    ).toMatchObject({ versionId: 'cp-default-v1', evaluatorVersion: 1 });
    expect(contribution.resolved.find((entry) => entry.scope.positionId === 'pos-07a-coach')).toMatchObject({
      sourceLayerCode: 'position',
    });
    expect(contribution.resolved.find((entry) => entry.scope.positionId === 'pos-07a-info')).toMatchObject({
      sourceLayerCode: 'activity',
    });

    const removed = (
      await call('PATCH', `${BASE}/act-07/contribution-policy-selection`, {
        operationKey: 'op-contrib-1',
        expectedRevision: 1,
        changes: [
          {
            scope: { layerCode: 'position', sessionId: 's-07a', positionId: 'pos-07a-coach' },
            selection: { mode: 'inherit', pointer: null },
          },
        ],
      })
    ).data as { revision: number };
    expect(removed.revision).toBe(2);
    const after = (await call('GET', `${BASE}/act-07/contribution-policy-selection`)).data as {
      items: { scope: { positionId: string | null } }[];
      resolved: { scope: { positionId: string | null }; sourceLayerCode: string | null }[];
    };
    expect(after.items.some((item) => item.scope.positionId === 'pos-07a-coach')).toBe(false);
    expect(after.resolved.find((entry) => entry.scope.positionId === 'pos-07a-coach')?.sourceLayerCode).toBe(
      'activity',
    );

    const positionOnly = {
      scope: { layerCode: 'position', sessionId: 's-09a', positionId: 'pos-09a-instructor' },
      selection: { mode: 'explicit', pointer: contributionPointer('cp-event-v2') },
    };
    await expectCode(
      call('PATCH', `${BASE}/act-09/contribution-policy-selection`, {
        operationKey: 'op-contrib-2',
        expectedRevision: 0,
        changes: [positionOnly],
      }),
      20247,
    );
    await expectCode(
      call('PATCH', `${BASE}/act-09/contribution-policy-selection`, {
        operationKey: 'op-contrib-3',
        expectedRevision: 0,
        changes: [
          {
            scope: { layerCode: 'session', sessionId: 's-09a', positionId: null },
            selection: { mode: 'inherit', pointer: null },
          },
        ],
      }),
      20247,
    );
    const first = (
      await call('PATCH', `${BASE}/act-09/contribution-policy-selection`, {
        operationKey: 'op-contrib-4',
        expectedRevision: 0,
        changes: [
          {
            scope: { layerCode: 'activity', sessionId: null, positionId: null },
            selection: { mode: 'explicit', pointer: contributionPointer('cp-event-v2') },
          },
          positionOnly,
        ],
      })
    ).data as { revision: number; selectionRevisionId: string };
    expect(first.revision).toBe(1);
    await expectCode(
      call('PATCH', `${BASE}/act-09/contribution-policy-selection`, {
        operationKey: 'op-contrib-5',
        expectedRevision: 1,
        changes: [
          {
            scope: { layerCode: 'activity', sessionId: null, positionId: null },
            selection: {
              mode: 'explicit',
              pointer: { ...contributionPointer('cp-event-v2'), evaluatorVersion: 2 },
            },
          },
        ],
      }),
      20252,
    );
  });
});

describe('模板解析', () => {
  beforeEach(async () => {
    await login('chenlan');
  });

  it('有模板时给出活动级与场次级的最终值和来源', async () => {
    const resolution = (await call('GET', `${BASE}/act-07/template-resolution`)).data as {
      templateVersionId: string | null;
      activity: Record<string, { value: unknown; source: string }>;
      sessions: {
        sessionId: string;
        code: string;
        resolution: Record<string, { value: unknown; source: string }>;
        positions: { positionId: string; resolution: Record<string, { value: unknown; source: string }> }[];
      }[];
    };
    expect(resolution.templateVersionId).toBe('tv-training-v4');
    expect(resolution.activity.locationRequired).toEqual({ value: true, source: 'activity' });
    expect(resolution.activity.registrationModeCode).toEqual({ value: 'admin_only', source: 'activity' });
    expect(resolution.activity.archiveWaitingDays).toEqual({ value: 30, source: 'activity' });
    expect(resolution.sessions).toHaveLength(1);
    expect(resolution.sessions[0]?.resolution.checkInOpenAt).toEqual({
      value: at('act-07', -30),
      source: 'activity',
    });
    expect(resolution.sessions[0]?.resolution.radiusMeters).toEqual({ value: 400, source: 'activity' });
    expect(resolution.sessions[0]?.positions.map((position) => position.positionId)).toEqual([
      'pos-07a-member',
      'pos-07a-coach',
      'pos-07a-info',
    ]);
    expect(resolution.sessions[0]?.positions[0]?.resolution.locationRequired).toEqual({
      value: true,
      source: 'activity',
    });
  });

  it('活动自身没设的值回落到模板或系统默认', async () => {
    const activity = activityOf('act-09');
    activity.registrationModeCode = null;
    activity.archiveWaitingDays = null as unknown as number;
    activity.defaultCheckInRadiusMeters = null;
    const resolution = (await call('GET', `${BASE}/act-09/template-resolution`)).data as {
      templateVersionId: string | null;
      activity: Record<string, { value: unknown; source: string }>;
    };
    expect(resolution.templateVersionId).toBeNull();
    expect(resolution.activity.registrationModeCode).toEqual({
      value: 'open_apply',
      source: 'system-default',
    });
    expect(resolution.activity.checkInRadiusMeters).toEqual({ value: 200, source: 'system-default' });

    getDb().catalog.templateVersions.push({
      ...getDb().catalog.templateVersions[0]!,
      id: 'tv-external-v1',
      activityTypeCode: 'external_training',
    });
    const withTemplate = (await call('GET', `${BASE}/act-09/template-resolution`)).data as {
      templateVersionId: string | null;
      activity: Record<string, { value: unknown; source: string }>;
    };
    expect(withTemplate.templateVersionId).toBe('tv-external-v1');
    expect(withTemplate.activity.registrationModeCode).toEqual({ value: 'open_apply', source: 'template' });
    expect(withTemplate.activity.checkInRadiusMeters).toEqual({ value: 300, source: 'template' });
    expect(withTemplate.activity.archiveWaitingDays).toEqual({ value: 30, source: 'template' });
  });
});
