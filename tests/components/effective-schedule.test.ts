import { expect, it } from 'vitest';
import { editSchedule, requestFor, linked } from '@/features/manage/effective-schedule';
import type { EffectiveTargetDto } from '@/api/client';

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
