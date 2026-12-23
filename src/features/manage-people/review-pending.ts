/** Persist before issuing an individual or batch review; this identifier is local, not a server receipt. */
const activeRequests = new Set<string>();
const rejectedNotices = new Map<string, string>();
export const REVIEW_PENDING_CHANGED = 'srvf:review-pending-changed';
export type ConfirmedReview = { kind: 'batch' } | { kind: 'success' } | { kind: 'rejected'; code: number; message: string };
type ReviewTarget = { registrationId: string; registrationIds?: never } | { registrationIds: string[]; registrationId?: never };
export type PendingReview = ReviewTarget & { id: string; action: string; startedAt: string; confirmed?: ConfirmedReview };
const volatileConfirmed = new Map<string, { id: string; receipt: ConfirmedReview }>();
export function reviewPendingKey(source: string, baseUrl: string, userId: string, activityId: string) {
  return `srvf.review-pending.v1:${JSON.stringify([source, baseUrl, userId, activityId])}`;
}
export function readPendingReview(key: string): PendingReview | null {
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object') throw new Error('待核对操作信息无法读取');
  const value = parsed as Record<string, unknown>;
  if (typeof value.id !== 'string' || typeof value.action !== 'string' || typeof value.startedAt !== 'string' || !Number.isFinite(Date.parse(value.startedAt))) {
    throw new Error('待核对操作信息无法读取');
  }
  const batch = value.action === 'bulk-approve' || value.action === 'bulk-reject';
  let target: ReviewTarget;
  if (batch && Array.isArray(value.registrationIds) && value.registrationIds.length > 0 &&
      value.registrationIds.every((id) => typeof id === 'string' && id)) {
    target = { registrationIds: value.registrationIds };
  } else if (!batch && typeof value.registrationId === 'string') {
    target = { registrationId: value.registrationId };
  } else throw new Error('待核对报名无法读取');
  let confirmed: ConfirmedReview | undefined;
  if (value.confirmed !== undefined) {
    if (!value.confirmed || typeof value.confirmed !== 'object') throw new Error('审核处理结果无法读取');
    const receipt = value.confirmed as Record<string, unknown>;
    if (batch && receipt.kind === 'batch') confirmed = { kind: 'batch' };
    else if (!batch && receipt.kind === 'success') confirmed = { kind: 'success' };
    else if (receipt.kind === 'rejected' && typeof receipt.code === 'number' && typeof receipt.message === 'string') {
      confirmed = { kind: 'rejected', code: receipt.code, message: receipt.message };
    } else throw new Error('审核处理结果无法读取');
  }
  const fallback = volatileConfirmed.get(key);
  if (!confirmed && fallback?.id === value.id) confirmed = fallback.receipt;
  return { id: value.id, ...target, action: value.action, startedAt: value.startedAt, confirmed };
}
export function reservePendingReview(key: string, record: PendingReview): boolean {
  if (readPendingReview(key)) return false;
  localStorage.setItem(key, JSON.stringify(record));
  rejectedNotices.delete(key);
  if (readPendingReview(key)?.id !== record.id) throw new Error('待核对操作信息未能保存');
  activeRequests.add(record.id);
  window.dispatchEvent(new Event(REVIEW_PENDING_CHANGED));
  return true;
}
export function clearPendingReview(key: string, id: string): void {
  if (readPendingReview(key)?.id === id) localStorage.removeItem(key);
  if (volatileConfirmed.get(key)?.id === id) volatileConfirmed.delete(key);
  window.dispatchEvent(new Event(REVIEW_PENDING_CHANGED));
}

export function finishPendingRequest(id: string): void {
  activeRequests.delete(id);
  window.dispatchEvent(new Event(REVIEW_PENDING_CHANGED));
}
export function hasActivePendingRequest(id: string): boolean { return activeRequests.has(id); }

export function rememberReviewRejection(key: string, message: string): void {
  rejectedNotices.set(key, message);
  window.dispatchEvent(new Event(REVIEW_PENDING_CHANGED));
}
export function readReviewRejection(key: string): string | undefined { return rejectedNotices.get(key); }

/** A received response is retained even if persisting it fails during this page process. */
export function rememberConfirmedReview(key: string, id: string, receipt: ConfirmedReview): void {
  const record = readPendingReview(key);
  if (!record || record.id !== id) return;
  volatileConfirmed.set(key, { id, receipt });
  try {
    localStorage.setItem(key, JSON.stringify({ ...record, confirmed: receipt }));
  } finally {
    window.dispatchEvent(new Event(REVIEW_PENDING_CHANGED));
  }
}
