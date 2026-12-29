import type { AppManagedActivityDetailDto as Detail } from '@/api/generated/app/types';

export function isToday(start: string, end: string, now: Date) {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const from = day.getTime();
  day.setDate(day.getDate() + 1);
  return Date.parse(start) < day.getTime() && Date.parse(end) >= from && Date.parse(start) <= Date.parse(end);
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
