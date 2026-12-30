import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { api } from '@/api/client';
import { isApiError, isResultUnknown } from '@/api/errors';
import type { AppManagedActivityDetailDto as Detail } from '@/api/generated/app/types';
import { useAppMutation } from '@/lib/query';
import { toast } from '@/ui/Toast';
import { publicationTimeIssue } from './registration-deadline';
import { registrationProblem } from './activity-recruitment';
import { manageKeys, useCommandKey, type useManagedActivity } from './api';
import { accessDenied, awaitingReview, ownDraft, readManagedDetail, useManagementScope } from './managed-access';

import {
  active,
  changed,
  needsCheck,
  parse,
  read,
  reviewKey,
  save,
  subscribe,
  type Attempt,
} from './initial-review-record';

function useAttempt(activityId: string) {
  const viewer = useManagementScope();
  const key = reviewKey(activityId, viewer.userId, viewer.memberId);
  const client = useQueryClient();
  const observe = useCallback(
    (notify: () => void) => {
      if (!activityId) return () => {};
      // 另一页完成核对时，先丢掉本页锁定前读到的草稿，再按当前权限重读。
      const refresh = (event: StorageEvent) => {
        if (event.key !== key || !needsCheck(parse(event.oldValue)) || needsCheck(parse(event.newValue)))
          return;
        void client.resetQueries({ queryKey: [...manageKeys.detail(activityId), viewer.key], exact: true });
      };
      window.addEventListener('storage', refresh);
      const unsubscribe = subscribe(notify);
      return () => {
        window.removeEventListener('storage', refresh);
        unsubscribe();
      };
    },
    [activityId, client, key, viewer.key],
  );
  const raw = useSyncExternalStore(observe, () => (activityId ? read(key) : null));
  const attempt = parse(raw);
  return { key, viewer, raw, attempt, locked: needsCheck(attempt) };
}

export function useNeedsReviewCheck(activityId: string) {
  return useAttempt(activityId).locked;
}

async function requestMark(id?: string | null) {
  if (!id) return null;
  if (!globalThis.crypto?.subtle) throw new Error('当前浏览器无法安全核对申请，请使用安全连接重试。');
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sameVersion(attempt: Attempt, detail: Detail) {
  return (
    attempt.revision === detail.activity.workflowRevision &&
    attempt.updated === Date.parse(detail.activity.updatedAt)
  );
}

// 只确认本人看到的这份稿件，不将刷新后的内容套入旧确认。
export function sameReviewDraft(before: Detail, after: Detail) {
  const a = before.activity;
  const b = after.activity;
  return !!a.organizationId?.trim() && !!a.title?.trim() &&
    before.initiator?.id === after.initiator?.id &&
    before.publishReview.latestRequestId === after.publishReview.latestRequestId &&
    before.publishReview.status === after.publishReview.status &&
    before.publishReview.requestType === after.publishReview.requestType &&
    !after.publishReview.emergencyDraft && !awaitingReview(after) &&
    ([
      'id', 'statusCode', 'workflowRevision', 'updatedAt', 'organizationId', 'title', 'activityTypeCode',
      'visibilityCode', 'registrationModeCode', 'isPublicRegistration', 'allocationModeCode',
      'startAt', 'endAt', 'registrationDeadline', 'isOnline', 'location', 'locationSupplement', 'locationLatitude',
      'locationLongitude', 'capacity', 'requiresInsurance',
    ] as const).every((field) => a[field] === b[field]);
}

/** 核对的是服务器当前状态。旧申请、矛盾字段和早于送审的快照都不能证明这次送审成功。 */
async function reviewState(current: Detail, attempt: Attempt, explicit: boolean) {
  const { activity, publishReview: review, closure } = current;
  if (
    !(activity.workflowRevision >= attempt.revision) ||
    !(Date.parse(activity.updatedAt) >= attempt.updated)
  )
    return;
  if (activity.statusCode !== 'draft') return 'current';
  if (!review || !closure) return;
  const id = review.latestRequestId;
  if (id !== null && (typeof id !== 'string' || !id.trim())) return;
  const unchanged = (await requestMark(id)) === attempt.previous;
  if (review.requestType === 'initial' && id?.trim()) {
    if (review.status === 'pending' && closure.status === 'publish-review-pending' && !unchanged)
      return 'current';
    if (closure.status !== 'draft' || !['returned', 'withdrawn', 'cancelled'].includes(review.status ?? ''))
      return;
    if (!unchanged) return 'current';
  } else if (
    closure.status !== 'draft' ||
    id !== null ||
    review.status !== null ||
    review.requestType !== null ||
    !unchanged
  )
    return;
  if (explicit && attempt.phase !== 'received')
    return sameVersion(attempt, current) && !registrationProblem(activity) ? 'retry' : 'changed';
}

/** 首次送审和随后只读核对共用一个入口。离开本页、换人或另一次核对后，不再处理旧响应。 */
export function useInitialReview(
  activityId: string,
  detail: ReturnType<typeof useManagedActivity>,
  close: () => void,
  dialog?: { draft: Detail },
) {
  const { key, viewer, raw, attempt, locked } = useAttempt(activityId);
  const command = useCommandKey();
  const client = useQueryClient();
  const [startedHere, setStartedHere] = useState(false);
  // 本页内的明确拒绝独立于先前待核的回执。自动读回草稿不能恢复确认。
  const [stopReason, setStopReason] = useState<'denied' | 'unverified' | number | null>(null);
  // 每次打开独立读取。关闭或换人后，旧响应不得换掉当前确认内容。
  const closeDialog = useRef(close);
  useEffect(() => { closeDialog.current = close; }, [close]);
  const [opened, setOpened] = useState<{ dialog: typeof dialog; key: string; data?: Detail }>();
  const snapshot = dialog && opened?.dialog === dialog && opened.key === viewer.key ? opened.data : undefined;
  useEffect(() => {
    if (!dialog) return;
    const controller = new AbortController();
    const { signal } = controller;
    const scope = { key: viewer.key, userId: viewer.userId, memberId: viewer.memberId, version: viewer.version };
    void readManagedDetail(activityId, scope, signal, true).then(data => {
      if (!sameReviewDraft(dialog.draft, data)) {
        if (!signal.aborted) setOpened({dialog, key: scope.key});
        if (!signal.aborted) void client.invalidateQueries({ queryKey: [...manageKeys.detail(activityId), scope.key], exact: true });
        return;
      }
      const proof = data.initialDraftConfirmation;
      const form = proof?.registrationForm;
      const valid = proof && /^[a-f0-9]{64}$/.test(proof.hash) &&
        (form === null || (form && Number.isSafeInteger(form.version) && form.version > 0 && Array.isArray(form.fields))) &&
        Array.isArray(proof.sessions) && proof.sessions.every(s => s.activityId === activityId) &&
        Array.isArray(proof.positions) && proof.positions.every(p => p.activityId === activityId &&
          proof.sessions.some(s => s.sessionId === p.sessionId)) &&
        Array.isArray(proof.qualificationRules?.ruleSets) && Array.isArray(proof.templateResolution?.sessions) &&
        Array.isArray(data.activity.galleryImageUrls) &&
        ownDraft(data, scope.memberId);
      if (!signal.aborted) setOpened({ dialog, key: scope.key, data: valid ? data : undefined });
    }).catch(error => {
      if (signal.aborted || scope.version !== authBridge.getIdentityVersion()) return;
      if (accessDenied(error)) {
        closeDialog.current();
        setStopReason('denied');
      }
      setOpened({ dialog, key: scope.key });
    });
    return () => controller.abort();
  }, [activityId, client, dialog, viewer.key, viewer.userId, viewer.memberId, viewer.version]);
  const mounted = useRef(false);
  const running = useRef(false);
  const busyElsewhere = useSyncExternalStore(subscribe, () => active.has(key));
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // 重新进入后若已经读到同场新申请或正式活动，按最新状态展示。
  // 仅重读到原稿不会自动解锁，仍需本人明确核对。
  const verified =
    detail.isSuccess && detail.isFetchedAfterMount && !detail.isFetching ? detail.data : undefined;
  useEffect(() => {
    if (!raw || !verified || busyElsewhere || active.has(key)) return;
    const marker = parse(raw);
    if (!marker) return;
    let ignored = false;
    const release = () => {
      if (
        !ignored &&
        !active.has(key) &&
        viewer.version === authBridge.getIdentityVersion() &&
        read(key) === raw
      )
        save(key, null);
    };
    if (marker.phase === 'retry') {
      if (
        !sameVersion(marker, verified) ||
        awaitingReview(verified) ||
        verified.activity.statusCode !== 'draft'
      )
        release();
    } else {
      void reviewState(verified, marker, false)
        .then((state) => {
          if (state === 'current') release();
        })
        .catch(() => {
          /* 无法核对时保留只读入口。 */
        });
    }
    return () => {
      ignored = true;
    };
  }, [busyElsewhere, key, raw, verified, viewer.version]);
  const mutation = useAppMutation({
    networkMode: 'always',
    mutationFn: async (confirmed?: Detail) => {
      let expected = raw;
      const current = () =>
        mounted.current && viewer.version === authBridge.getIdentityVersion() && read(key) === expected;
      const store = (next: Attempt | null) => {
        if (!current()) throw new IdentityChangedError();
        save(key, next);
        expected = next ? JSON.stringify(next) : null;
      };
      let receivedId: string | undefined;
      const refresh = async (pending: Attempt, reason: 'submit' | 'check' | 'retry') => {
        if (!current()) return;
        const fresh = await detail.refetch();
        if (!current()) return;
        if (!fresh.isSuccess || fresh.data.activity.id !== activityId) {
          if (reason !== 'submit' && !accessDenied(fresh.error)) toast.info('未读到最新进度，请稍后再核对。');
          return;
        }
        const state = await reviewState(fresh.data, pending, reason !== 'submit');
        if (!current() || client.getQueryData([...manageKeys.detail(activityId), viewer.key]) !== fresh.data)
          return;
        if (!state) {
          if (reason !== 'submit') toast.info('暂时还不能确认最新进度，请稍后再核对。');
          return;
        }
        if (reason === 'retry' && state === 'retry') {
          if (detail.data && sameReviewDraft(detail.data, fresh.data)) return true;
          close();
          return;
        }
        if (reason === 'check') setStopReason(null);
        store(state === 'retry' ? { ...pending, phase: 'retry' } : null);
        command.reset();
        close();
        if (state === 'changed') toast.info('目前仍是草稿，内容已更新，请重新核对后再送审。');
        if (state === 'current') {
          void client.invalidateQueries({ queryKey: manageKeys.list() });
          const sameRequest =
            reason === 'submit' &&
            !!receivedId &&
            fresh.data.publishReview?.latestRequestId === receivedId &&
            fresh.data.publishReview.status === 'pending';
          toast.success(sameRequest ? '已提交发布审核' : '已核对发布审核状态');
        }
      };
      if (locked && attempt) {
        await refresh(attempt, 'check');
        return;
      }
      if (stopReason) {
        const fresh = await detail.refetch();
        if (current() && fresh.isSuccess && fresh.data.activity.id === activityId &&
            client.getQueryData([...manageKeys.detail(activityId), viewer.key]) === fresh.data)
          setStopReason(null);
        return;
      }
      const draft = detail.data;
      const proof = confirmed?.initialDraftConfirmation;
      if (!confirmed || !proof || !draft || !sameReviewDraft(draft, confirmed)) return;
      const formVersion = proof.registrationForm?.version ?? null;
      if (
        !draft ||
        !ownDraft(draft, viewer.memberId) ||
        awaitingReview(draft) ||
        draft.publishReview.emergencyDraft ||
        registrationProblem(draft.activity)
      )
        return;
      if (
        !Number.isInteger(draft.activity.workflowRevision) ||
        !Number.isFinite(Date.parse(draft.activity.updatedAt))
      ) {
        throw new Error('无法确认当前草稿版本，请刷新后再送审。');
      }
      const previous = await requestMark(draft.publishReview.latestRequestId);
      if (!current() || client.getQueryData([...manageKeys.detail(activityId), viewer.key]) !== draft) return;
      const retry =
        attempt?.phase === 'retry' && sameVersion(attempt, draft) && previous === attempt.previous;
      if (retry && (attempt.hash !== proof.hash || attempt.formVersion !== formVersion)) {
        store(null);
        command.reset();
        close();
        toast.info('草稿内容已更新，请重新核对后再送审。');
        return;
      }
      if (!retry) {
        const fresh = await detail.refetch();
        if (!current()) return;
        if (!fresh.isSuccess || !sameReviewDraft(draft, fresh.data) ||
            client.getQueryData([...manageKeys.detail(activityId), viewer.key]) !== fresh.data) {
          close();
          setStopReason('unverified');
          return;
        }
      }
      let pending: Attempt = {
        operationKey: retry
          ? attempt.operationKey
          : command.next(JSON.stringify([activityId, draft.activity.updatedAt, previous, proof.hash, formVersion])),
        previous,
        hash: proof.hash,
        formVersion,
        revision: draft.activity.workflowRevision,
        updated: Date.parse(draft.activity.updatedAt),
        phase: 'checking',
      };
      store(pending);
      setStartedHere(true);
      // 首次点击可能迟到。本人再次确认时先读一次，只有同版草稿才用原请求和原键重试。
      if (retry && !(await refresh(pending, 'retry'))) return;
      if (!current()) return;
      try {
        const { data } = await api.app.AppManagedActivitiesControllerCreatePublishReview(activityId, {
          operationKey: pending.operationKey,
          confirmation: true,
          expectedInitialDraftHash: proof.hash,
          expectedRegistrationFormVersion: formVersion,
        });
        if (
          data?.activityId === activityId &&
          data.operationKey === pending.operationKey &&
          data.expectedRegistrationFormVersion === formVersion &&
          data.id?.trim() &&
          data.id !== draft.publishReview.latestRequestId &&
          data.requestType === 'initial' &&
          data.status === 'pending' &&
          data.directPublish === false &&
          data.submittedByUserId === viewer.userId &&
          data.baseRevision === pending.revision
        ) {
          receivedId = data.id;
          pending = { ...pending, phase: 'received' };
          store(pending);
        }
      } catch (error) {
        if (!current() || error instanceof IdentityChangedError) return;
        if (
          isApiError(error) &&
          !isResultUnknown(error) &&
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 408 &&
          error.code !== 20032 &&
          error.code !== 20143
        ) {
          if (error.code === 20144 || error.code === 21036) {
            store(null);
            command.reset();
            close();
            toast.info('草稿或报名表已更新，请重新核对后再送审。');
            await detail.refetch();
            return;
          }
          if (error.isForbidden || publicationTimeIssue(error.code)) {
            close();
            setStopReason(error.isForbidden ? 'denied' : error.code);
            // 原键重试被拒不能证明前一次未受理，仍须沿用原先的只读核对。
            if (!retry) store(null);
            await detail.refetch();
            return;
          }
          if (accessDenied(error)) await detail.refetch();
          store(null);
          throw error;
        }
      }
      await refresh(pending, 'submit');
    },
  });
  const run = async () => {
    if (running.current || active.has(key) || read(key) !== raw || detail.isFetching) return;
    if (!navigator.onLine) {
      toast.error('网络已断开，请联网后再核对。');
      return;
    }
    running.current = true;
    active.add(key);
    window.dispatchEvent(new Event(changed));
    try {
      const proceed = () => {
        if (mounted.current && read(key) === raw && viewer.version === authBridge.getIdentityVersion())
          return mutation.mutateAsync(snapshot);
      };
      if (navigator.locks) {
        await navigator.locks.request(key, { ifAvailable: true }, (lock) => {
          if (lock) return proceed();
          toast.info('另一页面正在核对这场活动，请稍后再试。');
        });
      } else await proceed();
    } catch {
      // 明确拒绝由 useAppMutation 提示。未确认时保留本机记录，不补发。
    } finally {
      running.current = false;
      active.delete(key);
      window.dispatchEvent(new Event(changed));
    }
  };
  return {
    snapshot,
    loadingSnapshot: !!dialog && opened?.dialog !== dialog,
    locked,
    stopReason,
    run,
    startedHere,
    busy: mutation.isPending || busyElsewhere,
    retry:
      attempt?.phase === 'retry' &&
      !!detail.data &&
      sameVersion(attempt, detail.data) &&
      !awaitingReview(detail.data),
    received: attempt?.phase === 'received',
  };
}
