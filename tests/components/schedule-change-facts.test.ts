import { expect, it } from 'vitest';
import type { EffectiveComparisonDto, EffectiveTargetDto, EffectivePreviewDto } from '@/api/client';
import { editSchedule, requestFor, scheduleChanges } from '@/features/manage/effective-schedule';
import { changeValue, currentChanges, describeChange, sameSchedule, validTarget } from '@/features/manage/schedule-change';

const id = 'act-training';
const title = '周末绳索训练（整场）';
const overview = {
  startAt: '2027-01-03T01:00:00.000Z', endAt: '2027-01-03T09:00:00.000Z',
  capacity: 10, location: '演练基地训练场', locationSupplement: '北门集合',
  locationLongitude: '114.123', locationLatitude: '22.567',
};
const session = {
  sessionId: 'am', name: title, startAt: overview.startAt, endAt: overview.endAt, capacity: 10,
  locationText: overview.location, locationSupplement: overview.locationSupplement,
  longitude: overview.locationLongitude, latitude: overview.locationLatitude,
};
const target: EffectiveTargetDto = {
  activityId: id, title, statusCode: 'published', overview, sessions: [session],
  organizationId: 'training', organizationName: '培训部', visibilityCode: 'department',
  registrationModeCode: 'open_apply', isOnline: false, isPublicRegistration: true, requiresInsurance: false,
};
const latest = (capacity: number | null): EffectiveTargetDto => ({
  ...target, overview: { ...overview, capacity }, sessions: [{ ...session, capacity }],
});
const preview: EffectiveComparisonDto = {
  ...latest(12), before: target.sessions, previousOverview: overview, recipientCount: 0, snapshotHash: 'snapshot',
};

const request = requestFor(target, '', { ...editSchedule(target, ''), capacity: '12' });

it('核对整场和唯一场次时既要同名也要所有安排都相同', () => {
  expect(describeChange(target, request, preview)?.rows).toMatchObject([
    { name: '整场和唯一场次', changes: [{ label: '名额', before: '10 人', after: '12 人' }] },
  ]);
  const distinct = { ...session, name: '北门组' };
  const two = { ...preview, before: [distinct], sessions: [{ ...distinct, capacity: 12 }] };
  expect(describeChange({ ...target, sessions: [distinct] }, request, two)?.rows.map((x) => x.name))
    .toEqual(['整场安排', '北门组']);
});

it.each([
  { locationSupplement: '东门集合' }, { capacity: 11 }, { locationText: '训练场二' },
  { startAt: '2027-01-03T01:00:01.000Z' }, { endAt: '2027-01-03T09:01:00.000Z' },
  { latitude: '22.568' }, { longitude: '114.124' },
])('只有名额相同不能合并整场和单独场次 %o', (patch) => {
  const before = { ...session, ...patch };
  const separate = { ...preview, before: [before], sessions: [{ ...before, capacity: 12 }] };
  expect(scheduleChanges(separate).map((x) => x.name)).toEqual(['整场安排', title]);
  const after = { ...preview, sessions: [{ ...session, capacity: 12, ...patch }] };
  expect(scheduleChanges(after).map((x) => x.name)).toEqual(['整场安排', title]);
});

it('已核实的名额以读回为准，原来合并的场次后来独立调整时分别显示', () => {
  const current = { ...latest(null), sessions: [{ ...session, capacity: 9 }] };
  expect(currentChanges(target, preview, current)).toEqual([
    { id: '', name: '整场安排', text: '名额 不限' },
    { id: 'am', name: title, text: '名额 9 人' },
  ]);
  expect(currentChanges(target, preview, { ...current, organizationId: 'other' })).toBeNull();
  expect(currentChanges(target, preview, { ...current, sessions: [] })).toBeNull();
});

it('场次按标识对照，时刻与坐标采用真实数值比较，字段缺失不能当空串', () => {
  const row = { ...session, sessionId: 'other', name: '东门' };
  const a = { ...target, sessions: [session, row] };
  expect(sameSchedule(a, { ...a, sessions: [row, { ...session, longitude: '114.1230', startAt: '2027-01-03T09:00:00+08:00' }] })).toBe(true);
  for (const invalid of [
    null, { ...target, title: '' }, { ...target, sessions: [session, session] },
    { ...target, sessions: [null] }, { ...target, sessions: [{ ...session, sessionId: '' }] },
    ...[{ locationLatitude: null }, { locationLongitude: ' ' }, { locationSupplement: undefined },
      { startAt: 'invalid' }, { capacity: undefined }].map((patch) => ({ ...target, overview: { ...overview, ...patch } })),
  ]) expect(validTarget(invalid as EffectiveTargetDto, id)).toBe(false);
});

it('核对变更不能悄悄夹带新地点，也不能用另一场次、另一时刻或旧名额作原值', () => {
  for (const change of [
    { title: '西门组' }, { organizationName: '西门组' }, { statusCode: 'draft' },
    { previousOverview: { ...overview, location: '东门' } }, { before: [{ ...session, capacity: 9 }] },
    { sessions: [{ ...preview.sessions[0], locationSupplement: '东门集合' }] },
    { sessions: [{ ...preview.sessions[0], startAt: '2027-01-03T01:00:01.000Z' }] },
    { recipientCount: -1 }, { recipientCount: 0.5 }, { snapshotHash: ' ' },
  ]) expect(describeChange(target, request, { ...preview, ...change })).toBeNull();
  expect(describeChange(target, request, { ...preview, overview, sessions: [session] })).toBeNull();
});

it('只调整下午场的时间和名额时按预览显示本场次去重人数，结果只列当前时间和名额', () => {
  const pm = { ...session, sessionId: 'pm', name: '下午实操训练', startAt: '2027-01-03T06:00:00.000Z' };
  const base = { ...target, sessions: [session, pm] };
  const dto = requestFor(base, 'pm', { ...editSchedule(base, 'pm'), startAt: '2027-01-03T14:15', capacity: '13' });
  const next = { ...pm, capacity: 13, startAt: '2027-01-03T06:15:00.000Z' };
  const p = { ...preview, overview, before: base.sessions, sessions: [session, next], recipientCount: 2 };
  const check = describeChange(base, dto, p);
  expect(check?.notice).toBe('本场次预计通知 2 名报名者（含待审和候补）');
  expect(check?.rows.map((x) => x.name)).toEqual(['下午实操训练']);
  expect(currentChanges(base, p, { ...base, sessions: [next, session] })).toEqual([
    { id: 'pm', name: '下午实操训练', text: '开始 14:15、名额 13 人' },
  ]);
  expect(describeChange(base, dto, { ...p, recipientCount: 0 })?.notice).toBe('目前没有需要通知的报名者');
  expect(describeChange(base, dto, { ...p, overview: { ...overview, capacity: 13 } })).toBeNull();
});

it.each([
  { locationSupplement: '西门集合' }, { locationSupplement: '' }, { location: '东门' },
  { locationLongitude: '114.125' }, { locationLatitude: '22.569' },
  { endAt: '2027-01-04T00:15' },
])('整场时地变化（含集合说明与坐标）以服务端返回的去重人数提示 %o', (update) => {
  const dto = requestFor(target, '', { ...editSchedule(target, ''), ...update });
  const { activityChange, change } = dto;
  const after = {
    ...overview, ...activityChange,
    locationLongitude: String(activityChange?.locationLongitude ?? overview.locationLongitude),
    locationLatitude: String(activityChange?.locationLatitude ?? overview.locationLatitude),
  };
  const s = {
    ...session, ...change, longitude: after.locationLongitude, latitude: after.locationLatitude,
  };
  const p = { ...preview, overview: after, sessions: [s], recipientCount: 3 };
  expect(describeChange(target, dto, p)?.notice).toBe('整场预计通知 3 名报名者（含待审和候补）');
  expect(describeChange(target, dto, { ...p, recipientCount: 0 })?.notice).toBe('目前没有需要通知的报名者');
});

it('没有实际差异时不能确认，补充说明清空与字面“未填写”也须可区分', () => {
  const noop: EffectivePreviewDto = { intent: 'change_now', activityChange: { capacity: 10 } };
  expect(describeChange(target, noop, { ...preview, sessions: [session], overview })).toBeNull();
  const p = {
    ...preview, sessions: [session], previousOverview: { ...overview, locationSupplement: '未填写' },
    overview: { ...overview, locationSupplement: '' },
  };
  const row = scheduleChanges(p)[0];
  expect(row.changes[0].after).not.toBe(row.changes[0].before);
});

it('同日只重复显示时刻，跨日、跨年和非时间差异保留完整内容', () => {
  const before = '2027-01-03 14:00';
  expect(changeValue({ label: '开始', before, after: '2027-01-03 14:15' })).toBe('14:15');
  expect(changeValue({ label: '结束', before, after: '2027-01-03 14:15:30' })).toBe('14:15:30');
  for (const after of ['2027-01-04 14:00', '2028-01-03 14:00'])
    expect(changeValue({ label: '开始', before, after })).toBe(after);
  expect(changeValue({ label: '地点', before, after: '2027-01-03 备勤组' })).toBe('2027-01-03 备勤组');
});
