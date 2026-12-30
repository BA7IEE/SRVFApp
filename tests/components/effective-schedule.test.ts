import { expect, it } from 'vitest';
import { comparison, editSchedule, requestFor, linked } from '@/features/manage/effective-schedule';
import type { EffectiveComparisonDto, EffectiveSessionDto, EffectiveTargetDto } from '@/api/client';

const overview = {
  startAt: '2027-02-08T06:00:00.000Z',
  endAt: '2027-02-08T08:00:00.000Z',
  capacity: 20,
  location: '原地点',
  locationSupplement: '',
  locationLongitude: null,
  locationLatitude: null,
};
const row = {
  ...overview,
  name: '第一场',
  sessionId: 'first',
  locationText: overview.location,
  longitude: null,
  latitude: null,
};
const target = { statusCode: 'published', overview, sessions: [row] } as unknown as EffectiveTargetDto;
it('单场与活动原安排一致才同步，不带入未修改的地点', () => {
  const v = { ...editSchedule(target, ''), capacity: '22' };
  expect(requestFor(target, '', v)).toStrictEqual({
    intent: 'change_now',
    activityChange: { capacity: 22 },
    change: { sessionId: 'first', capacity: 22 },
  });
  expect(linked({ ...target, sessions: [{ ...row, locationText: '独立地点' }] })).toBe(false);
});
it('多场只提交选中场次的差异，地点字段必须缺省', () => {
  const t = { ...target, sessions: [row, { ...row, sessionId: 'second', locationText: '下午场集合处' }] };
  const v = editSchedule(t, 'second');
  expect(() => requestFor(t, 'second', v)).toThrow();
  expect(requestFor(t, 'second', { ...v, startAt: '2027-02-08T14:15', capacity: '22' })).toStrictEqual({
    intent: 'change_now',
    change: { sessionId: 'second', startAt: '2027-02-08T06:15:00.000Z', capacity: 22 },
  });
});

function firstPreview(overrides: Partial<EffectiveSessionDto> = {}): EffectiveComparisonDto {
  const title = '年末城市联合搜救演练与跨区域通信装备复核（东门组）';
  const root = { ...overview, locationSupplement: '东门集合' };
  const sessions = [{ ...row, name: title, locationSupplement: '东门集合', ...overrides }];
  return {
    ...target,
    activityId: 'draft',
    statusCode: 'draft',
    title,
    organizationId: 'city',
    organizationName: '城市专业救援队',
    visibilityCode: 'department',
    registrationModeCode: 'open_apply',
    isOnline: false,
    isPublicRegistration: true,
    requiresInsurance: false,
    previousOverview: root,
    overview: root,
    before: sessions,
    sessions,
    recipientCount: 0,
    snapshotHash: 'synthetic-version',
  };
}

it('只在能核对整场保存回执且安排完全一致时合并显示，保留集合点', () => {
  const one = firstPreview();
  const summary = comparison(one, 'first');
  expect(summary).toHaveLength(1);
  expect(summary[0].lines).toContain('原地点 · 东门集合 · 20 人');
  expect(comparison(one)).toHaveLength(2);
  expect(comparison(one)[1]).toEqual({ name: '第 1 场与整场安排相同', lines: [] });
  expect(comparison(firstPreview({ name: '早班' }))[1].lines).toContain('原地点 · 东门集合 · 20 人');
  expect(comparison(firstPreview({ locationSupplement: undefined }))[1].lines.length).toBeGreaterThan(0);
  expect(comparison(one, 'another')).toHaveLength(2);
  const two = { ...one, sessions: [...one.sessions, { ...one.sessions[0], sessionId: 'second' }] };
  expect(comparison(two, 'first').map((item) => item.name)).toEqual(['整场安排', '第 1 场', '第 2 场']);
});

it.each([
  { name: '第二批' },
  { startAt: '2027-02-08T07:00:00.000Z' },
  { endAt: '2027-02-08T07:30:00.000Z' },
  { locationText: '西区备勤室' },
  { locationSupplement: '西门集合' },
  { capacity: 10 },
  { capacity: null },
  { longitude: '114.226', latitude: '22.56' },
])('有不同的场次字段 %o 时逐项展示，不凭数量或名称折叠', (change) => {
  const rows = comparison(firstPreview(change), 'first');
  expect(rows).toHaveLength(2);
  expect(rows[1].name).toContain('第 1 场');
  expect(rows[1].lines.length).toBeGreaterThan(0);
  expect(comparison(firstPreview(change))[1]).toEqual(rows[1]);
  expect(rows[0].lines).toContain('原地点 · 东门集合 · 20 人');
  if ('longitude' in change) expect(rows[1].lines).toContain('坐标 114.226, 22.56');
});
