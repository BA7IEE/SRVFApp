import { bj } from '@/lib/format';
import type { AppManagedActivityDetailDto as Detail } from '@/api/generated/app/types';

/** 详情与设置保持同一时间口径，跨年时保留完整年份。 */
export function managementRange(startAt: string, endAt: string) {
  const start = bj(startAt);
  const end = bj(endAt);
  const date = start.format(start.isSame(bj(), 'year') ? 'M月D日 ddd' : 'YYYY年M月D日 ddd');
  const finish = end.format(
    start.isSame(end, 'day') ? 'HH:mm' : start.isSame(end, 'year') ? 'M月D日 HH:mm' : 'YYYY年M月D日 HH:mm',
  );
  return { date, time: start.format('HH:mm') + ' – ' + finish };
}

export function isToday(start: string, end: string, now: Date) {
  const day = bj(now).startOf('day');
  const first = Date.parse(start);
  const last = Date.parse(end);
  return first < day.add(1, 'day').valueOf() && last >= day.valueOf() && first <= last;
}

export function managementTask(d: Detail | undefined, now: Date) {
  if (!d?.activity) return null;
  const a = d.activity,
    role = d.myResponsibility;
  const past = Date.parse(a.endAt) < now.getTime();
  const live = Date.parse(a.startAt) <= now.getTime() && !past;
  const canAttend = role?.responsibilityType === 'owner' || role?.canManageAttendance;
  if (
    canAttend &&
    (a.statusCode === 'completed' ||
      a.statusCode === 'terminated' ||
      (a.statusCode === 'published' && (past || live)))
  ) {
    if (d.closure.status === 'closed' || a.statusCode === 'completed')
      return { path: 'onsite?tab=records', label: '查看记录' };
    if (d.counts.sessions != null && d.counts.sessions > 0)
      return {
        path: 'onsite?tab=proxy',
        label: a.statusCode === 'terminated' || past ? '核对考勤' : '现场考勤',
      };
  }
  if (
    a.statusCode === 'published' &&
    d.canReadRegistrations &&
    !past &&
    (role?.canManageRegistrations || role?.responsibilityType === 'owner')
  )
    return { path: 'registrations', label: d.counts.pendingRegistrations > 0 ? '审核报名' : '查看报名' };
  return null;
}
