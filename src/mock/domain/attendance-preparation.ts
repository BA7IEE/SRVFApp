import type { MockActivity, MockDb, MockSession } from '../types';

export function attendanceFrozen(db: MockDb, id: string) {
  const state = db.settlement[id];
  if (!state) return false;
  const { run } = state;
  return (
    state.seals.some((s) => s.statusCode === 'current') ||
    state.closure?.statusCode === 'active' ||
    !['not_started', 'drafting'].includes(run.statusCode) ||
    run.currentSubmittedVersion !== null ||
    run.currentPostedVersion !== null ||
    run.currentClosureRevision !== null
  );
}

export function checkoutDeadline(activity: MockActivity, session: MockSession) {
  const stopped = session.statusCode === 'terminated' ||
    (activity.statusCode === 'terminated' && session.terminationCheckOutDeadline != null);
  const deadline = session.terminationCheckOutDeadline ?? session.checkOutCloseAt;
  return stopped && Date.parse(deadline) < Date.parse(activity.endAt) ? deadline : activity.endAt;
}

export function acceptsWalkIns(db: MockDb, activity: MockActivity) {
  return activity.statusCode === 'published' && !attendanceFrozen(db, activity.id) &&
    !db.registrationForms[activity.id]?.fields.length &&
    db.sessions.some(s => s.activityId === activity.id && !s.deletedAt && s.statusCode === 'scheduled');
}
