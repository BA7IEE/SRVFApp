import { api } from '@/api/client';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import type { AppManagedActivityDetailDto as Detail } from '@/api/generated/app/types';
import { accessDenied, awaitingReview, ownDraft, readManagedDetail } from './managed-access';
import { assertReviewWritable, reviewKey } from './initial-review-record';
import { currentCreator, type CreationScope } from './quick-activity-input';

export type VerifyCreatedDraft = (current?: Detail) => Promise<Detail>;

export async function readDraftMedia(id: string, verify?: VerifyCreatedDraft) {
  if (verify) return (await verify()).activity;
  const { data, code } = await api.app.AppManagedActivitiesControllerDetail(id);
  if (code !== 0) throw new Error('无法核对草稿');
  return data?.activity;
}

// 新建成功不代表此刻仍能继续写入。已有读取结果可直接核验，避免重复下载正文。
export async function verifyCreatedDraft(
  id: string,
  scope: CreationScope,
  current: () => boolean,
  unavailable: () => void,
  known?: Detail,
  signal?: AbortSignal,
) {
  const assertCurrent = () => {
    signal?.throwIfAborted();
    if (!current() || !currentCreator(scope)) throw new IdentityChangedError();
    if (!navigator.onLine) throw new Error('联网后再核对草稿。');
  };
  assertCurrent();
  try {
    await authBridge.validateIdentity();
    assertCurrent();
    const detail = known ?? (await readManagedDetail(id, scope, signal));
    assertCurrent();
    if (detail.activity.id !== id || !ownDraft(detail, scope.memberId) || awaitingReview(detail)) {
      unavailable();
      throw new Error('草稿归属或状态已变化。');
    }
    assertReviewWritable(reviewKey(id, scope.userId, scope.memberId));
    return detail;
  } catch (error) {
    if (!signal?.aborted && current() && accessDenied(error)) unavailable();
    throw error;
  }
}
