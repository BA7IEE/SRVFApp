import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ApiError, errorMessage } from '@/api/errors';
import { QualificationNotice } from '@/features/activities/components/QualificationNotice';
import { describeRegistrationError } from '@/features/activities/components/registration-errors';
import { evaluateQualification } from '@/mock/domain/qualification';
import { createSeed } from '@/mock/seed';
import { toActivityDetail } from '@/mock/domain/projection';
import type { MockQualificationRule } from '@/mock/types';

afterEach(cleanup);
const gender = '本活动有性别要求，请先补充性别资料。';
const age = '本活动有年龄要求，请先补充出生日期。';

it.each([
  ['POST', '/api/app/v1/activities/a/registrations'],
  ['POST', '/api/app/v1/my/registrations'],
  ['POST', '/api/app/v1/my/activity-invitations/i/accept'],
  ['POST', '/api/app/v1/my/managed-activities/a/onsite-participations'],
  ['PATCH', '/api/app/v1/my/managed-activities/a/registrations/r/approve'],
])('仅在报名相关操作显示固定缺项说明 %s %s', (method, path) => {
  for (const [code, message] of [
    [21034, gender],
    [21040, gender],
    [21040, age],
  ] as const) {
    const error = new ApiError({ code, message, method, path, status: 409 });
    expect(errorMessage(error)).toBe(message);
    expect(describeRegistrationError(error).next).toMatch(/管理员补录/);
    expect(
      errorMessage(new ApiError({ code, message: message + '附加原文', method, path, status: 409 })),
    ).not.toContain('原文');
    expect(errorMessage(new ApiError({ code, message, method: 'GET', path, status: 409 }))).not.toBe(message);
    expect(
      errorMessage(new ApiError({ code, message, method, path: '/api/app/v1/me', status: 409 })),
    ).not.toBe(message);
  }
});

it('独立岗位限制与上级重复时只提示一次，没有伪造的未满足规则', () => {
  const qualification = { resultCode: 'fail' as const, unmetRules: [], profileRequirementMessage: gender };
  render(
    <>
      <QualificationNotice qualification={qualification} />
      <QualificationNotice qualification={qualification} inherited={qualification} compact />
    </>,
  );
  expect(screen.getAllByText(gender)).toHaveLength(1);
  expect(screen.queryByText(/未满足一项必备条件/)).toBeNull();
});

it('有独立性别限制和提醒项时两者分开展示', () => {
  const qualification = {
    resultCode: 'fail' as const,
    profileRequirementMessage: gender,
    unmetRules: [
      {
        ruleId: 'r',
        enforcementCode: 'warn' as const,
        resultCode: 'warn' as const,
        message: '建议携带装备',
        warnScore: 1,
      },
    ],
  };
  render(<QualificationNotice qualification={qualification} />);
  expect(screen.getByRole('alert')).toHaveTextContent(gender);
  expect(screen.getByRole('alert')).not.toHaveTextContent('建议携带装备');
  expect(screen.getByText('建议携带装备')).toBeVisible();
});

it('普通活动容许缺项，有硬性要求时拒绝。按活动开始的北京时间计算周岁', () => {
  const db = createSeed();
  const member = { ...db.members[0], gender: null, birthDate: null };
  const activity = { ...db.activities[0], genderRequirementCode: null, startAt: '2030-03-01T16:00:00.000Z' };
  const evaluate = () => evaluateQualification(db, member, activity);
  db.qualificationRules[activity.id] = [];
  expect(evaluate().resultCode).toBe('pass');
  expect(evaluateQualification(db, member, { ...activity, genderRequirementCode: 'female' })).toMatchObject({
    resultCode: 'fail',
    profileRequirementMessage: gender,
  });
  const rule: MockQualificationRule = {
    ruleTypeCode: 'age',
    operator: 'between',
    enforcementCode: 'block',
    minYears: 18,
    warnScore: null,
    sortOrder: 1,
    message: null,
  };
  db.qualificationRules[activity.id] = [
    { scope: { sessionId: null, positionId: null }, version: 1, rules: [rule] },
  ];
  expect(evaluate().unmetRules[0].message).toBe(age);
  expect(evaluateQualification(db, { ...member, birthDate: '2012-03-02' }, activity).resultCode).toBe('pass');
  expect(evaluateQualification(db, { ...member, birthDate: '2012-03-03' }, activity).resultCode).toBe('fail');
  rule.enforcementCode = 'warn';
  expect(evaluate().resultCode).toBe('warn');
  Object.assign(rule, {
    ruleTypeCode: 'gender',
    operator: 'in',
    codes: ['female'],
    enforcementCode: 'block',
  });
  expect(evaluate().unmetRules[0].message).toBe(gender);
});

it('只有场次限制年龄时，该场次下的岗位也应提示缺生日，其他场次不继承', () => {
  const db = createSeed();
  const member = { ...db.members[0], birthDate: null };
  const activity = db.activities.find((item) => item.id === 'act-07')!;
  const original = db.sessions.find((session) => session.id === 's-07a')!;
  db.sessions.push({ ...original, id: 's-07b', code: 'S2' });
  db.qualificationRules[activity.id] = [
    {
      version: 1,
      scope: { sessionId: 's-07a', positionId: null },
      rules: [
        { ruleTypeCode: 'age', operator: 'between', enforcementCode: 'block', minYears: 18, warnScore: null, sortOrder: 1, message: null },
      ],
    },
  ];
  const sessions = toActivityDetail(db, activity, member, new Date()).sessions;
  const selected = sessions.find((session) => session.id === 's-07a')!;
  expect(selected.qualification?.resultCode).toBe('fail');
  expect(selected.positions.find((position) => position.id === 'pos-07a-member')?.qualification?.unmetRules[0].message).toBe(age);
  expect(sessions.find((session) => session.id === 's-07b')?.qualification?.resultCode).toBe('pass');
});
