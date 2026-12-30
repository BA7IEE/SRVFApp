import { getSettings } from '@/api/settings';
import type { AppManagedActivityDetailDto as Detail } from '@/api/generated/app/types';

// 同一浏览器按服务、账号、队员和活动隔离。只保存重试键与版本依据，不存标题、意见或旧申请号。
export const changed = 'srvf:initial-review-changed';
export const active = new Set<string>();
export type Attempt = {
  operationKey: string;
  previous: string | null;
  hash?: string;
  formVersion?: number | null;
  revision: number;
  updated: number;
  phase: 'checking' | 'received' | 'retry';
};

export function subscribe(onChange: () => void) {
  window.addEventListener(changed, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(changed, onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function parse(raw: string | null): Attempt | null {
  if (!raw) return null;
  try {
    const item = JSON.parse(raw);
    if (
      item &&
      typeof item.operationKey === 'string' &&
      /^[\w-]{8,128}$/u.test(item.operationKey) &&
      (item.previous === null || typeof item.previous === 'string') &&
      Number.isInteger(item.revision) &&
      Number.isFinite(item.updated) &&
      ['checking', 'received', 'retry'].includes(item.phase)
    )
      return item;
  } catch {
    // 损坏的本地记录不能用来重试。
  }
  return null;
}

export function save(key: string, attempt: Attempt | null) {
  try {
    if (attempt) localStorage.setItem(key, JSON.stringify(attempt));
    else localStorage.removeItem(key);
  } catch {
    throw new Error('无法记录本次送审进度，请检查浏览器存储设置后再试。');
  }
  window.dispatchEvent(new Event(changed));
}

export function reviewKey(activityId: string, userId: string | undefined, memberId: string) {
  const { source, baseUrl } = getSettings();
  return 'srvfapp:initial-review:v1:' + JSON.stringify([source, baseUrl, userId, memberId, activityId]);
}

export function needsCheck(attempt: Attempt | null) {
  return !!attempt && attempt.phase !== 'retry';
}

export function assertReviewWritable(key: string) {
  if (active.has(key) || needsCheck(parse(read(key)))) throw new Error('请先核对审核状态，再修改活动。');
}

/** 先按原账号校验访问权，再拒收比送审时更旧的详情，避免旧稿写回查询缓存。 */
export function assertReviewVersion(key: string, detail: Detail) {
  const attempt = parse(read(key));
  if (!needsCheck(attempt) || !attempt) return;
  const { activity } = detail;
  if (
    !(activity.workflowRevision >= attempt.revision) ||
    !(Date.parse(activity.updatedAt) >= attempt.updated)
  ) {
    throw new Error('读到的活动信息已过期，请重新核对审核状态。');
  }
}
