import { useLayoutEffect, useRef, useState } from 'react';
import { onlineManager, replaceEqualDeep, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  type EffectiveTargetDto,
  type EffectiveComparisonDto,
  type ConfirmEffectiveDto,
} from '@/api/client';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import { useCapabilities } from '@/auth/session';
import { authBridge } from '@/api/auth-bridge';
import { withSignal } from '@/api/transport';
import type { AppManagedActivityDetailDto as Detail } from '@/api/generated/app/types';
import { ALLOCATION_MODE } from '@/lib/labels';
import { useOnline } from '@/lib/hooks';
import { useAppMutation } from '@/lib/query';
import { useCommandKey } from './api';
import {
  accessDenied,
  awaitingReview,
  ownDraft,
  readManagedDetail,
  useManagementScope,
} from './managed-access';
import { Button, Sheet } from '@/ui';
import { toast } from '@/ui/Toast';
import { EffectiveConfirmation, EffectiveNote, rememberGesture, suppressRepeat } from './EffectiveConfirmation';
import { ScheduleChange } from './ScheduleChange';
import { audience, registrationConflict, registrationProblem, sameInitialPublication } from './activity-recruitment';
import { deadlineLabel, publicationTimeIssue } from './registration-deadline';
import { comparison } from './effective-schedule';

type Review = { data: EffectiveComparisonDto; command: ConfirmEffectiveDto };
type Publication = { review: Review; sending: boolean };
type DraftVersion = Pick<Detail['activity'], 'workflowRevision' | 'updatedAt' | 'allocationModeCode' | 'registrationDeadline'>;
type Pending = Publication & DraftVersion;

function sameDraftVersion(a: DraftVersion, b: DraftVersion) {
  return a.workflowRevision === b.workflowRevision && a.updatedAt === b.updatedAt &&
    a.allocationModeCode === b.allocationModeCode && a.registrationDeadline === b.registrationDeadline;
}

// 当前详情页按身份和活动重挂。核对期间子面板会随权限、场次和成果重读而卸载，
// 只有已提交但回执不明的原操作留在本页内存。退出、换人都不写入本机存储。
export function usePublicationReceipt(retired: boolean) {
  const [pending, keep] = useState<Pending>();
  if (retired && pending) keep(undefined);
  return { pending, keep };
}
type Receipt = ReturnType<typeof usePublicationReceipt>;

// 恢复的是同一份待核操作。只要已核对过的安排或范围不同，就不能沿用旧确认。
function samePreview(review: Review, next: EffectiveTargetDto) {
  const { data } = review;
  return sameInitialPublication(data, data.organizationName, next) &&
    replaceEqualDeep(data.overview, next.overview) === data.overview &&
    replaceEqualDeep(data.sessions, next.sessions) === data.sessions;
}

export function PublicationCheck({
  receipt, retry, label = '重新核对活动',
}: { receipt: Receipt; retry?: () => void; label?: string }) {
  if (!receipt.pending) return null;
  const { sending } = receipt.pending;
  return (
    <Sheet
      open
      title="核对发布结果"
      className="animate-none"
      onClose={() => { if (!sending) receipt.keep(undefined); }}
      footer={!sending && retry && (
        <Button block onKeyDown={suppressRepeat} onClick={(e) => { rememberGesture(e); retry(); }}>
          {label}
        </Button>
      )}
    >
      <p role="status" className="text-sm text-pretty text-ink-2">
        {sending ? '正在等待发布回执，请勿重复操作。' : (
          <>没有收到发布回执。{retry ? '暂时无法核对，只会重新读取，不会再次发布。' : '正在核对活动和发布权限…'}</>
        )}
      </p>
    </Sheet>
  );
}

export function EffectiveAction({
  id,
  draft,
  receipt,
  organizationName,
  metricLabel,
  wholeSession,
  recheckFocus,
  onSubmitReview,
  onPublished,
  busy,
}: {
  id: string;
  draft?: Detail;
  receipt?: Receipt;
  organizationName?: string;
  metricLabel?: string;
  wholeSession?: string;
  recheckFocus?: { request: () => void; attach: (button: HTMLButtonElement | null) => void };
  onSubmitReview?: () => void;
  onPublished?: () => void;
  busy?: boolean;
}) {
  const scope = useManagementScope();
  const capabilities = useCapabilities();
  const status = draft ? 'draft' : 'published';
  const emphasis = draft?.publishReview.status === 'returned' ? 'secondary' : 'primary';
  const eligible =
    !draft ||
    (draft.activity.id === id &&
      ownDraft(draft, scope.memberId) &&
      !awaitingReview(draft) &&
      !draft.publishReview.emergencyDraft);
  const checkTarget = eligible && (!draft || capabilities?.activities?.canDirectPublishOwnActivity === true);
  const q = useQuery({
    queryKey: ['effective', scope.key, id, status],
    enabled: !!scope.memberId && checkTarget,
    retry: false,
    gcTime: 0,
    refetchOnReconnect: !!draft,
    networkMode: draft ? 'online' : 'always',
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const { data } = await withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerGetEffectiveTarget(id),
      );
      if (scope.version !== authBridge.getIdentityVersion()) return null;
      if (data.items.length &&
          (data.items.length !== 1 || data.items[0].activityId !== id || data.items[0].statusCode !== status)) {
        throw new Error('无法核对本场活动的权限');
      }
      return data.items.find((row) => row.activityId === id && row.statusCode === status) ?? null;
    },
  });
  const [selected, set] = useState<EffectiveTargetDto>();
  const client = useQueryClient();
  const keep = receipt?.keep;
  const revoked = !checkTarget || accessDenied(q.error) ||
    (q.isFetchedAfterMount && q.isSuccess && !q.isFetching && !q.data);
  if (selected && (revoked || q.isFetching || q.isError)) set(undefined);
  useLayoutEffect(() => {
    if (revoked) keep?.(undefined);
  }, [revoked, keep]);
  const refresh = (recheck = false) => {
    if (recheck) recheckFocus?.request();
    set(undefined);
    receipt?.keep(undefined);
    void client.invalidateQueries();
  };
  if (!eligible || !scope.memberId) return null;
  if (!draft) {
    return (
      <ScheduleChange
        key={scope.key + id}
        id={id}
        target={q.isFetchedAfterMount ? q.data : undefined}
        loading={q.isFetching}
        error={q.error}
        reload={async () => (await q.refetch({ throwOnError: true })).data}
      />
    );
  }
  const pending = receipt?.pending;
  if (checkTarget && pending && !accessDenied(q.error) && (q.isError || q.isFetching || !q.isFetchedAfterMount)) {
    return (
      <PublicationCheck
        receipt={receipt}
        retry={q.isError && !q.isFetching ? () => void q.refetch() : undefined}
        label="重新核对发布权限"
      />
    );
  }
  if (checkTarget && q.isError) {
    return (
      <Button ref={recheckFocus?.attach} variant="secondary" onClick={() => {
        recheckFocus?.request();
        void q.refetch();
      }}>
        重新核对发布权限
      </Button>
    );
  }
  if (checkTarget && (!q.isFetchedAfterMount || q.isFetching)) {
    return (
      <p role="status" className="text-sm text-ink-2">
        正在核对发布权限…
      </p>
    );
  }
  const problem = registrationProblem(draft.activity);
  if (problem && !pending) {
    return (
      <div className="w-full space-y-2 text-sm text-ink-2" role="status">
        {registrationConflict(draft.activity) ? (
          <p>{problem}<span className="block">请在「编辑活动」中重新选择报名方式。</span></p>
        ) : (
          <>
            <p>{problem}</p>
            <Button ref={recheckFocus?.attach} variant="secondary" onClick={() => refresh(true)}>重新核对</Button>
          </>
        )}
      </div>
    );
  }
  const target = checkTarget ? q.data : undefined;
  if (!target)
    return onSubmitReview ? (
      <Button ref={recheckFocus?.attach} variant={emphasis} disabled={busy} onClick={onSubmitReview}>
        提交发布审核
      </Button>
    ) : null;
  // 若查询在请求结束前重挂了面板，原请求仍由同一次操作收尾。
  if (receipt?.pending?.sending && selected !== target) return <PublicationCheck receipt={receipt} />;
  const verified = Object.hasOwn(ALLOCATION_MODE, draft.activity.allocationModeCode) &&
    sameInitialPublication(draft.activity, organizationName, target);
  if (pending && (!verified || !sameDraftVersion(pending, draft.activity) || !samePreview(pending.review, target))) {
    return <PublicationCheck receipt={receipt} retry={() => refresh(true)} label="活动有变化，重新核对" />;
  }
  if (!verified) {
    return (
      <div className="w-full space-y-2">
        <p role="alert" className="text-sm text-danger-ink">
          无法核对活动、承办部门或报名范围，请刷新后再试。
        </p>
        <Button ref={recheckFocus?.attach} variant="secondary" onClick={() => refresh(true)}>重新核对</Button>
      </div>
    );
  }
  return (
    <>
      <Button
        ref={recheckFocus?.attach}
        variant={emphasis}
        disabled={busy || !!pending}
        onClick={() => set(target)}
      >
        核对并发布
      </Button>
      {(selected === target || pending) && (
        <Editor
          key={JSON.stringify([scope.key, id, draft.activity.workflowRevision, draft.activity.updatedAt, draft.activity.registrationDeadline])}
          target={target}
          pending={pending}
          onReceipt={(next) => {
            if (next && !next.sending) {
              // 失权、退出或已读到发布结果后，迟到的失败不能重建旧操作。
              receipt?.keep((saved) => saved?.review === next.review ? { ...saved, sending: false } : saved);
              return;
            }
            set(target);
            const { workflowRevision, updatedAt, allocationModeCode, registrationDeadline } = draft.activity;
            receipt?.keep(next && { ...next, workflowRevision, updatedAt, allocationModeCode, registrationDeadline });
          }}
          activity={draft.activity}
          metricLabel={metricLabel}
          wholeSession={wholeSession}
          close={() => { set(undefined); receipt?.keep(undefined); }}
          done={(result) => {
            if (result === 'published') onPublished?.();
            refresh(result === 'recheck');
          }}
        />
      )}
    </>
  );
}

function Editor({
  target: t,
  pending,
  onReceipt,
  activity,
  wholeSession,
  metricLabel,
  close,
  done,
}: {
  target: EffectiveTargetDto;
  pending?: Pending;
  onReceipt: (next?: Publication) => void;
  activity: Detail['activity'];
  wholeSession?: string;
  metricLabel?: string;
  close: () => void;
  done: (result?: 'recheck' | 'published') => void;
}) {
  const scope = useManagementScope();
  const key = useCommandKey();
  const confirm = useAppMutation({
    networkMode: 'always',
    showErrorToast: false,
    gcTime: 0,
    mutationFn: async (command: ConfirmEffectiveDto) => {
      const { data } = await api.app.AppManagedActivitiesControllerConfirmEffective(t.activityId, command);
      return data?.activityId === t.activityId && !!data.receiptId;
    },
  });
  const [review, show] = useState<Review | undefined>(pending?.review);
  const [error, fail] = useState('');
  const [conflict, setConflict] = useState('');
  const [working, wait] = useState(false);
  const busy = working || pending?.sending === true;
  const online = useOnline();
  // 本次读回只解锁当前面板的重试。若权限或场次再次重读，先回到待核状态。
  const [unknown, uncertain] = useState(!!pending);
  useLayoutEffect(() => {
    if (!pending || pending.sending || unknown) return;
    return onlineManager.subscribe((connected) => {
      if (!connected) {
        uncertain(true);
        fail('');
      }
    });
  }, [pending, unknown]);
  let notice = error;
  if (unknown && !online) notice = '没有收到发布回执。网络已断开，联网后请核对结果。';
  else if (unknown && !notice) notice = '没有收到发布回执，请先核对结果。';
  const lock = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  // 操作区切换时保留同一弹层，将焦点交回有标题的面板，不默认选中确认按钮。
  useLayoutEffect(() => {
    const body = content.current;
    body?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    if (!busy) body?.parentElement?.scrollTo?.({ top: 0 });
  }, [review, conflict, unknown, busy]);
  async function proceed() {
    if (lock.current || busy || conflict) return;
    if (!navigator.onLine) {
      if (!unknown) fail('网络已断开，请联网后再试。');
      return;
    }
    const version = scope.version;
    if (version !== authBridge.getIdentityVersion()) return;
    lock.current = true;
    wait(true);
    fail('');
    try {
      if (unknown) {
        const current = await readManagedDetail(t.activityId, scope);
        if (version !== authBridge.getIdentityVersion()) return;
        if (current.activity.statusCode === 'published') {
          done('published');
          return;
        }
        if (
          ownDraft(current, scope.memberId) &&
          !awaitingReview(current) &&
          !current.publishReview.emergencyDraft
        ) {
          const { data } = await api.app.AppManagedActivitiesControllerGetEffectiveTarget(t.activityId);
          if (version !== authBridge.getIdentityVersion()) return;
          if (review && data.items.length === 1 && sameDraftVersion(current.activity, activity) &&
              sameInitialPublication(current.activity, t.organizationName, data.items[0]) &&
              samePreview(review, data.items[0])) {
            uncertain(false);
            fail('目前仍是草稿。请核对内容，确认后将用原操作重试。');
            return;
          }
        }
        toast.error('活动状态或发布权限已变化，请重新核对。');
        done();
        return;
      }
      if (!review) {
        const dto = { intent: 'publish_now' } as const;
        const data = (await api.app.AppManagedActivitiesControllerPreviewEffective(t.activityId, dto)).data;
        if (version !== authBridge.getIdentityVersion()) return;
        if (data?.activityId !== t.activityId || data.statusCode !== t.statusCode || !data.snapshotHash) {
          setConflict('活动已变化，本次未发布。');
          return;
        }
        if (!sameInitialPublication(t, t.organizationName, data)) {
          setConflict('活动、承办部门或报名范围不一致，本次未发布。');
          return;
        }
        // 直发预览没有录取方式。对照本场最新详情后才展示，确认仍使用服务端的快照校验。
        const current = await readManagedDetail(t.activityId, scope);
        if (version !== authBridge.getIdentityVersion()) return;
        if (!ownDraft(current, scope.memberId) || awaitingReview(current) ||
            current.publishReview.emergencyDraft ||
            !sameInitialPublication(current.activity, t.organizationName, data) ||
            !sameDraftVersion(current.activity, activity)) {
          setConflict('活动或录取方式已变化，本次未发布。');
          return;
        }
        show({
          data,
          command: {
            ...dto,
            confirmation: true,
            operationKey: key.next(JSON.stringify([t.activityId, dto, data.snapshotHash])),
            expectedSnapshotHash: data.snapshotHash,
          },
        });
      } else {
        onReceipt({ review, sending: true });
        const confirmed = await confirm.mutateAsync(review.command);
        if (version !== authBridge.getIdentityVersion()) return;
        if (!confirmed) {
          uncertain(true);
          onReceipt({ review, sending: false });
          fail('尚未收到本场活动的回执，请核对结果。');
          return;
        }
        done('published');
      }
    } catch (e) {
      if (version !== authBridge.getIdentityVersion()) return;
      if (accessDenied(e)) {
        toast.error('当前无法操作，请核对活动和权限。');
        done();
      } else if (unknown) {
        fail('没有收到发布回执。暂时无法核对，请稍后再试。');
      } else if (review && isResultUnknown(e)) {
        uncertain(true);
        onReceipt({ review, sending: false });
        fail('没有收到发布回执，请先核对结果。');
      } else {
        if (review) onReceipt();
        const issue = isApiError(e) && !isResultUnknown(e) && publicationTimeIssue(e.code);
        if (issue) {
          show(undefined);
          setConflict(issue);
        } else if (isApiError(e) && e.code === 20144) {
          show(undefined);
          setConflict('活动或名单有变化，本次未发布。');
        } else fail(e instanceof Error && !isApiError(e) ? e.message : errorMessage(e));
      }
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  if (conflict) {
    return (
      <Sheet
        open
        title="发布信息有变化"
        onClose={close}
        footer={<Button block onClick={() => done('recheck')}>重新核对活动</Button>}
      >
        <div ref={content} className="space-y-2 text-sm">
          <p role="alert" className="font-medium text-danger-ink">{conflict}</p>
          <p className="text-ink-2">重新读取草稿和发布权限，核对后再决定是否发布。</p>
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet
      open
      className="animate-none"
      title={pending?.sending ? '正在等待发布回执' : unknown ? '核对发布结果' : review ? '确认发布' : '发布前核对'}
      onClose={() => {
        if (!lock.current && !busy) close();
      }}
      footer={
        <>
          {notice && !pending?.sending && (
            <p role="alert" className="mb-2 text-sm text-danger">
              {notice}
            </p>
          )}
          <div className="flex gap-2">
            {review && !unknown && (
              <Button
                disabled={busy}
                variant="secondary"
                onClick={() => {
                  onReceipt();
                  show(undefined);
                  fail('');
                }}
              >
                返回
              </Button>
            )}
            {review && !unknown ? (
              <EffectiveConfirmation disabled={busy} onConfirm={() => void proceed()}>
                {busy ? '处理中…' : '确认直接发布'}
              </EffectiveConfirmation>
            ) : (
              <Button
                key={unknown ? 'recheck' : 'preview'}
                className="flex-1"
                disabled={busy}
                onKeyDown={suppressRepeat}
                onClick={(e) => { rememberGesture(e); void proceed(); }}
              >
                {busy ? '处理中…' : unknown ? '核对发布结果' : '核对发布范围'}
              </Button>
            )}
          </div>
          {(!review || unknown) && (
            <EffectiveNote>
              {unknown ? '本次只查询结果，不会再次发布。' : `共 ${t.sessions.length} 场，核对安排不会发布活动`}
            </EffectiveNote>
          )}
        </>
      }
    >
      <div ref={content} className="space-y-3 text-sm wrap-anywhere text-ink">
        <p className="text-base leading-snug font-semibold text-balance">
          {review?.data.title ?? t.title}{' '}
          {t.visibilityCode !== 'department' &&
            ' · ' + (review?.data.organizationName ?? t.organizationName)}
        </p>
        <div className="space-y-0.5 text-pretty">
          <p>报名截止 · {deadlineLabel(activity.registrationDeadline)}</p>
          {metricLabel && <p>成果要求 · {metricLabel}</p>}
          {audience(review?.data ?? t, activity).map((x) => (
            <p key={x}>{x}</p>
          ))}
        </div>
        {review && (
          <>
            {comparison(review.data, wholeSession).map(({ name, lines }, i) => (
              <div key={i}>
                <p className="font-semibold">{name}</p>
                {lines.map((x) => (
                  <p key={x} className="pt-1 break-words tabular">
                    {x}
                  </p>
                ))}
              </div>
            ))}
            {!unknown && <p>确认后将立即发布这场活动。</p>}
          </>
        )}
      </div>
    </Sheet>
  );
}
