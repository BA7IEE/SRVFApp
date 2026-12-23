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

export function checkoutDeadline(activity: MockActivity, session: MockSession) {
  const deadline = session.terminationCheckOutDeadline;
  return deadline && Date.parse(deadline) < Date.parse(activity.endAt) ? deadline : activity.endAt;
}

export function paperCheckInDeadline(activity: MockActivity, session: MockSession) {
  const deadline = checkoutDeadline(activity, session);
  return activity.terminatedAt && Date.parse(activity.terminatedAt) < Date.parse(deadline)
    ? activity.terminatedAt
    : deadline;
}

export function acceptsWalkIns(db: MockDb, activity: MockActivity) {
  return (
    ['published', 'terminated'].includes(activity.statusCode) &&
    !attendanceFrozen(db, activity.id) &&
    !db.registrationForms[activity.id]?.fields.length &&
    db.sessions.some((s) => s.activityId === activity.id && !s.deletedAt && s.statusCode === 'scheduled')
  );
}
