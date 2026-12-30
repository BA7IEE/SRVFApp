import { useLayoutEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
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
import { audience, sameInitialPublication } from './activity-recruitment';
import { comparison } from './effective-schedule';

export function EffectiveAction({
  id,
  draft,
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
  const refresh = (recheck = false) => {
    if (recheck) recheckFocus?.request();
    set(undefined);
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
  const target = checkTarget ? q.data : undefined;
  if (!target)
    return onSubmitReview ? (
      <Button ref={recheckFocus?.attach} variant={emphasis} disabled={busy} onClick={onSubmitReview}>
        提交发布审核
      </Button>
    ) : null;
  if (!Object.hasOwn(ALLOCATION_MODE, draft.activity.allocationModeCode) ||
      !sameInitialPublication(draft.activity, organizationName, target)) {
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
        disabled={busy}
        onClick={() => set(target)}
      >
        核对并发布
      </Button>
      {selected === target && (
        <Editor
          key={scope.key + id}
          target={target}
          activity={draft.activity}
          metricLabel={metricLabel}
          wholeSession={wholeSession}
          close={() => set(undefined)}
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
  activity,
  wholeSession,
  metricLabel,
  close,
  done,
}: {
  target: EffectiveTargetDto;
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
  const [review, show] = useState<{ data: EffectiveComparisonDto; command: ConfirmEffectiveDto }>();
  const [error, fail] = useState('');
  const [conflict, setConflict] = useState('');
  const [busy, wait] = useState(false);
  const [unknown, uncertain] = useState(false);
  const lock = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  // 操作区切换时保留同一弹层，将焦点交回有标题的面板，不默认选中确认按钮。
  useLayoutEffect(() => {
    const body = content.current;
    body?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    if (!busy) body?.parentElement?.scrollTo?.({ top: 0 });
  }, [review, conflict, unknown, busy]);
  async function proceed() {
    if (lock.current || conflict) return;
    if (!navigator.onLine) {
      fail('网络已断开，请联网后再试。');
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
          if (data.items.length === 1 &&
              current.activity.allocationModeCode === activity.allocationModeCode &&
              current.activity.updatedAt === activity.updatedAt &&
              current.activity.workflowRevision === activity.workflowRevision &&
              sameInitialPublication(current.activity, t.organizationName, data.items[0]) &&
              sameInitialPublication(t, t.organizationName, data.items[0])) {
            uncertain(false);
            fail('活动仍是草稿。请核对内容，确认后再尝试发布。');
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
            current.activity.allocationModeCode !== activity.allocationModeCode ||
            current.activity.workflowRevision !== activity.workflowRevision ||
            current.activity.updatedAt !== activity.updatedAt) {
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
        const confirmed = await confirm.mutateAsync(review.command);
        if (version !== authBridge.getIdentityVersion()) return;
        if (!confirmed) {
          uncertain(true);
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
        fail('暂时无法核对发布结果，请联网后再核对。');
      } else if (review && isResultUnknown(e)) {
        uncertain(true);
        fail('没有收到发布回执，请先核对结果。');
      } else {
        uncertain(false);
        if (isApiError(e) && e.code === 20144) {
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
      title={unknown ? '核对发布结果' : review ? '确认发布' : '发布前核对'}
      onClose={() => {
        if (!lock.current) close();
      }}
      footer={
        <>
          {error && (
            <p role="alert" className="mb-2 text-sm text-danger">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            {review && !unknown && (
              <Button
                disabled={busy}
                variant="secondary"
                onClick={() => {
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
