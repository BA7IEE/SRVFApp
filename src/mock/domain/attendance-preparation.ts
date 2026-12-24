import type { MockActivity, MockDb, MockSession } from '../types';

export function attendanceFrozen(db: MockDb, id: string) {
  return !!db.settlement[id]?.seals.some((s) => s.statusCode === 'current') || attendanceFinal(db, id);
}

export function attendanceFinal(db: MockDb, id: string) {
  const state = db.settlement[id];
  if (!state) return false;
  const { run } = state;
  const submitted = state.versions.find(v => v.version === run.currentSubmittedVersion);
  return (
    state.closure?.statusCode === 'active' ||
    !['not_started', 'drafting'].includes(run.statusCode) ||
    (run.currentSubmittedVersion !== null && !(run.statusCode === 'drafting' && submitted?.statusCode === 'returned' && submitted.returnFromStage)) ||
    run.currentPostedVersion !== null ||
    run.currentClosureRevision !== null
  );
}

// 对齐候选 API：普通打卡以场次与活动的交集为准，结束时刻仍允许现场打卡。
export function sessionPeriod(activity: MockActivity, session: MockSession) {
  return {
    startAt: Date.parse(session.startAt) > Date.parse(activity.startAt) ? session.startAt : activity.startAt,
    endAt: Date.parse(session.endAt) < Date.parse(activity.endAt) ? session.endAt : activity.endAt,
  };
}

export function onsiteTiming(activity: MockActivity, session: MockSession, now: Date) {
  const { startAt, endAt } = sessionPeriod(activity, session);
  if (Date.parse(endAt) <= Date.parse(startAt)) return 'invalid_period';
  if (activity.statusCode === 'terminated') {
    return !activity.terminatedAt || Date.parse(activity.terminatedAt) < Date.parse(startAt) ? 'not_held' : 'post_end';
  }
  return now.getTime() > Date.parse(endAt) ? 'post_end' : 'live';
}

export function checkoutDeadline(activity: MockActivity, session: MockSession) {
  const deadline = session.terminationCheckOutDeadline;
  const { endAt } = sessionPeriod(activity, session);
  return deadline && Date.parse(deadline) < Date.parse(endAt) ? deadline : endAt;
}

export function paperCheckInDeadline(activity: MockActivity, session: MockSession) {
  const deadline = checkoutDeadline(activity, session);
  return activity.terminatedAt && Date.parse(activity.terminatedAt) < Date.parse(deadline)
    ? activity.terminatedAt
    : deadline;
}

export function acceptsWalkIns(db: MockDb, activity: MockActivity, now: Date) {
  return (
    ['published', 'terminated'].includes(activity.statusCode) &&
    !attendanceFrozen(db, activity.id) &&
    db.sessions.some((s) => {
      if (s.activityId !== activity.id || s.deletedAt || s.statusCode !== 'scheduled') return false;
      const timing = onsiteTiming(activity, s, now);
      return timing === 'post_end' || (timing === 'live' && !db.registrationForms[activity.id]?.fields.length);
    })
  );
}
