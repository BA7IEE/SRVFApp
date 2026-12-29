export function attendancePriority(
  activity: { statusCode: string; startAt: string; endAt: string },
  allowed: boolean,
  now: Date,
  closed: boolean,
) {
  if (!allowed) return null;
  if (activity.statusCode === 'terminated' || activity.statusCode === 'completed') return 'check';
  if (activity.statusCode !== 'published') return null;
  if (closed || Date.parse(activity.endAt) < now.getTime()) return 'check';
  return Date.parse(activity.startAt) <= now.getTime() ? 'live' : null;
}
