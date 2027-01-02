import { useCallback, useEffect, useRef, useState } from 'react';
import { authBridge } from '@/api/auth-bridge';
import { useSession } from '@/auth/session';
import type { AppActivityFeedbackResponseDto, UpsertActivityFeedbackDto } from '@/api/generated/app/types';
import { useActivityFeedback } from './api';

type Draft = { rating: number | null; comment: string };
type FeedbackRecord = NonNullable<AppActivityFeedbackResponseDto['feedback']>;
type Attempt = { owner: string; draft: Draft; pending: Promise<void> };
type ReadState = {
  owner: string;
  data?: AppActivityFeedbackResponseDto;
  error?: unknown;
  isError: boolean;
  pending: boolean;
};

// 只在本次登录的内存中保留已尝试提交的内容，不落盘、不写入服务端查询缓存。
const attempts = new Map<string, Attempt>();
// 活动评价查询沿用活动键；记录上次读取身份，换人重进时取消旧读取并重新发请求。
const queryOwners = new Map<string, string>();
useSession.subscribe((next, previous) => {
  if (
    next.me?.userId !== previous.me?.userId ||
    next.me?.memberId !== previous.me?.memberId ||
    next.status !== previous.status
  )
    attempts.clear();
});

export function feedbackOwner() {
  const { me } = useSession.getState();
  return JSON.stringify([me?.userId, me?.memberId, authBridge.getIdentityVersion()]);
}

function sameDraft(local: Draft | undefined, attempt: Draft) {
  return !!local && local.rating === attempt.rating && local.comment.trim() === attempt.comment.trim();
}

function matchesRecord(attempt: Draft, record: FeedbackRecord) {
  return attempt.rating === record.rating && (record.comment?.trim() || '') === attempt.comment.trim();
}

export function useFeedbackDraft(activityId: string, owner: string) {
  const [prior] = useState(() => {
    const attempt = attempts.get(activityId);
    return attempt?.owner === owner ? attempt : undefined;
  });
  // 旧请求未结束时不抢先读取，避免把写入前的快照当成核对结果。
  const feedback = useActivityFeedback(activityId, !prior);
  const { refetch, isFetchedAfterMount } = feedback;
  const [needsRead] = useState(isFetchedAfterMount === false);
  const [read, setRead] = useState<ReadState>(() =>
    needsRead || prior
      ? { owner, pending: true, isError: false }
      : {
          owner,
          data: feedback.data,
          error: feedback.error,
          isError: feedback.isError,
          pending: feedback.isPending,
        },
  );
  const [draft, setDraftState] = useState<Draft | undefined>(prior?.draft);
  const [checking, setChecking] = useState(!!prior?.pending);
  const [attempted, setAttempted] = useState(!!prior);
  const draftRef = useRef<Draft | undefined>(prior?.draft);
  const editVersion = useRef(0);
  const busy = useRef(false);
  const mounted = useRef(true);
  const setDraft = useCallback((next: Draft) => {
    draftRef.current = next;
    editVersion.current += 1;
    setDraftState(next);
  }, []);
  const clearConfirmed = () => {
    draftRef.current = undefined;
    setDraftState(undefined);
    setAttempted(false);
  };
  const currentAttempt = useCallback(() => {
    const attempt = attempts.get(activityId);
    return attempt?.owner === owner ? attempt : undefined;
  }, [activityId, owner]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const readFresh = useCallback(
    async (cancelRefetch: boolean) => {
      let result: Awaited<ReturnType<typeof refetch>>;
      try {
        result = await refetch({ cancelRefetch });
      } catch (error) {
        if (!mounted.current || owner !== feedbackOwner()) return null;
        setRead({ owner, error, isError: true, pending: false });
        return null;
      }
      if (!mounted.current || owner !== feedbackOwner()) return null;
      setRead({ owner, data: result.data, error: result.error, isError: result.isError, pending: false });
      return result;
    },
    [owner, refetch],
  );

  // 从详情带来的缓存可能仍在有效期内。重进时先等同一笔写入结束，再读本人最新记录。
  useEffect(() => {
    let live = true;
    const versionAtStart = editVersion.current;
    async function resume() {
      if (prior?.pending) await prior.pending;
      if (!live) return;
      if (prior || needsRead) {
        const previousOwner = queryOwners.get(activityId);
        queryOwners.set(activityId, owner);
        const result = await readFresh(prior ? true : previousOwner !== undefined && previousOwner !== owner);
        if (!live) return;
        if (!result) {
          if (mounted.current && owner === feedbackOwner()) setChecking(false);
          return;
        }
        const record = result.data?.feedback;
        const attempt = currentAttempt();
        if (
          !result.isError &&
          record &&
          attempt &&
          editVersion.current === versionAtStart &&
          sameDraft(draftRef.current, attempt.draft) &&
          matchesRecord(attempt.draft, record)
        ) {
          if (attempts.get(activityId) === attempt) attempts.delete(activityId);
          clearConfirmed();
        }
        setChecking(false);
      }
    }
    void resume();
    return () => {
      live = false;
    };
  }, [activityId, currentAttempt, prior, readFresh, owner, needsRead]);

  const saved = read.data?.feedback;
  const value = draft ?? { rating: saved?.rating ?? null, comment: saved?.comment ?? '' };
  const comment = value.comment.trim() || null;
  const unchanged = !!saved && value.rating === saved.rating && comment === (saved.comment?.trim() || null);

  async function retryRead() {
    const versionAtStart = editVersion.current;
    const result = await readFresh(true);
    if (!result) {
      if (mounted.current && owner === feedbackOwner()) setChecking(false);
      return;
    }
    const record = result.data?.feedback;
    const attempt = currentAttempt();
    if (
      !result.isError &&
      record &&
      attempt &&
      editVersion.current === versionAtStart &&
      sameDraft(draftRef.current, attempt.draft) &&
      matchesRecord(attempt.draft, record)
    ) {
      if (attempts.get(activityId) === attempt) attempts.delete(activityId);
      clearConfirmed();
    }
    if (mounted.current && owner === feedbackOwner()) setChecking(false);
  }

  async function submit(write: (body: UpsertActivityFeedbackDto) => Promise<unknown>) {
    const { rating } = value;
    if (
      busy.current ||
      checking ||
      unchanged ||
      !rating ||
      owner !== feedbackOwner() ||
      !read.data?.canSubmit ||
      read.isError ||
      Date.now() > Date.parse(read.data.windowClosesAt)
    )
      return;
    busy.current = true;
    const versionAtStart = editVersion.current;
    setChecking(true);
    setAttempted(true);
    // 请求失败也可能已写入。这里只读回，不自动重发。
    const pending = write({ rating, comment }).then(
      () => undefined,
      () => undefined,
    );
    const attempt = { owner, draft: value, pending };
    if (useSession.getState().me?.memberId) attempts.set(activityId, attempt);
    await attempt.pending;
    if (!mounted.current || owner !== feedbackOwner()) return;
    const result = await readFresh(true);
    if (!mounted.current || owner !== feedbackOwner()) return;
    if (!result) {
      busy.current = false;
      setChecking(false);
      return;
    }
    const record = result.data?.feedback;
    if (
      !result.isError &&
      record &&
      attempts.get(activityId) === attempt &&
      editVersion.current === versionAtStart &&
      sameDraft(draftRef.current, attempt.draft) &&
      matchesRecord(attempt.draft, record)
    ) {
      attempts.delete(activityId);
      clearConfirmed();
    }
    busy.current = false;
    setChecking(false);
  }

  const feedbackView = {
    ...feedback,
    data: read.data,
    error: read.error,
    isError: read.isError,
    isPending: read.pending,
    refetch: retryRead,
  };

  return { feedback: feedbackView, saved, value, setDraft, unchanged, checking, attempted, submit };
}
