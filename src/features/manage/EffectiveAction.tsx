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
import { Button, Sheet, Input, Select, Field } from '@/ui';
import { toast } from '@/ui/Toast';
import { MapPlaceField } from './MapPlaceField';
import { audience, sameInitialPublication } from './activity-recruitment';
import { comparison, linked, editSchedule, requestFor } from './effective-schedule';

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
    staleTime: 0,
    queryFn: async ({ signal }) => {
      const { data } = await withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerGetEffectiveTarget(id),
      );
      if (scope.version !== authBridge.getIdentityVersion()) return null;
      if (draft && data.items.length &&
          (data.items.length !== 1 || data.items[0].activityId !== id || data.items[0].statusCode !== status)) {
        throw new Error('无法核对本场的发布权限');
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
  if (checkTarget && q.isError) {
    return draft ? (
      <Button ref={recheckFocus?.attach} variant="secondary" onClick={() => {
        recheckFocus?.request();
        void q.refetch();
      }}>
        重新核对发布权限
      </Button>
    ) : null;
  }
  if (checkTarget && (!q.isFetchedAfterMount || q.isFetching)) {
    return draft ? (
      <p role="status" className="text-sm text-ink-2">
        正在核对发布权限…
      </p>
    ) : null;
  }
  const target = checkTarget ? q.data : undefined;
  if (!target)
    return draft && onSubmitReview ? (
      <Button ref={recheckFocus?.attach} variant={emphasis} disabled={busy} onClick={onSubmitReview}>
        提交发布审核
      </Button>
    ) : null;
  if (draft && (!Object.hasOwn(ALLOCATION_MODE, draft.activity.allocationModeCode) ||
      !sameInitialPublication(draft.activity, organizationName, target))) {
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
        variant={draft ? emphasis : 'ghost'}
        size={draft ? 'md' : 'sm'}
        className={draft ? undefined : 'justify-start px-0 text-left text-navy'}
        disabled={busy}
        onClick={() => set(target)}
      >
        {draft ? '核对并发布' : '调整时间、地点或名额'}
      </Button>
      {selected === target && (
        <Editor
          key={scope.key + id}
          target={target}
          activity={draft?.activity}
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
  activity?: Detail['activity'];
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
  const [id, select] = useState('');
  const [v, set] = useState(() => editSchedule(t, ''));
  const [review, show] = useState<{ data: EffectiveComparisonDto; command: ConfirmEffectiveDto }>();
  const [error, fail] = useState('');
  const [conflict, setConflict] = useState('');
  const [busy, wait] = useState(false);
  const [unknown, uncertain] = useState(false);
  const lock = useRef(false);
  const initial = t.statusCode === 'draft';
  const content = useRef<HTMLDivElement>(null);
  // 操作区切换时保留同一弹层，将焦点交回有标题的面板，不默认选中确认按钮。
  useLayoutEffect(() => {
    if (!initial) return;
    const body = content.current;
    body?.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
    if (!busy) body?.parentElement?.scrollTo?.({ top: 0 });
  }, [initial, review, conflict, unknown, busy]);
  const dirty = JSON.stringify(v) !== JSON.stringify(editSchedule(t, id));
  function discard() {
    return !lock.current && (!dirty || window.confirm('放弃本次未生效的修改？'));
  }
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
      if (initial && unknown) {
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
              current.activity.allocationModeCode === activity?.allocationModeCode &&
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
        const dto = requestFor(t, id, v);
        const data = (await api.app.AppManagedActivitiesControllerPreviewEffective(t.activityId, dto)).data;
        if (version !== authBridge.getIdentityVersion()) return;
        if (data?.activityId !== t.activityId || data.statusCode !== t.statusCode || !data.snapshotHash) {
          if (initial) setConflict('活动已变化，本次未发布。');
          else fail('活动已变化，请关闭后重新核对。');
          return;
        }
        if (initial) {
          if (!sameInitialPublication(t, t.organizationName, data)) {
            setConflict('活动、承办部门或报名范围不一致，本次未发布。');
            return;
          }
          // 直发预览没有录取方式。对照本场最新详情后才展示，确认仍使用服务端的快照校验。
          const current = await readManagedDetail(t.activityId, scope);
          if (version !== authBridge.getIdentityVersion()) return;
          if (!activity || !ownDraft(current, scope.memberId) || awaitingReview(current) ||
              current.publishReview.emergencyDraft ||
              !sameInitialPublication(current.activity, t.organizationName, data) ||
              current.activity.allocationModeCode !== activity.allocationModeCode ||
              current.activity.workflowRevision !== activity.workflowRevision ||
              current.activity.updatedAt !== activity.updatedAt) {
            setConflict('活动或录取方式已变化，本次未发布。');
            return;
          }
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
        if (!initial) toast.success('安排已生效');
        done(initial ? 'published' : undefined);
      }
    } catch (e) {
      if (version !== authBridge.getIdentityVersion()) return;
      if (accessDenied(e)) {
        toast.error('当前无法操作，请核对活动和权限。');
        done();
      } else if (initial && unknown) {
        fail('暂时无法核对发布结果，请联网后再核对。');
      } else if (review && isResultUnknown(e)) {
        uncertain(true);
        fail(initial ? '没有收到发布回执，请先核对结果。' : '结果未确认。可用原操作重试，系统会先查回执。');
      } else {
        uncertain(false);
        if (isApiError(e) && e.code === 20144) {
          show(undefined);
          if (initial) setConflict('活动或名单有变化，本次未发布。');
          else fail('活动或名单有变化，输入已保留，请重新核对最新差异。');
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
      className={initial ? 'animate-none' : undefined}
      title={initial && unknown ? '核对发布结果' : review ? (initial ? '确认发布' : '核对变更') : initial ? '发布前核对' : '调整安排'}
      onClose={() => {
        if (discard()) close();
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
                {initial ? '返回' : '返回修改'}
              </Button>
            )}
            <Button
              key={unknown ? 'recheck' : review ? 'confirm' : 'preview'}
              className="flex-1"
              disabled={busy}
              onClick={() => void proceed()}
            >
              {busy
                ? '处理中…'
                : unknown
                  ? initial
                    ? '核对发布结果'
                    : '用原操作重试'
                  : review
                    ? initial
                      ? '确认直接发布'
                      : '确认立即生效'
                    : initial
                      ? '核对发布范围'
                      : '核对变更'}
            </Button>
          </div>
          {/* 核对键下方保留一个完整触控高度，第二屏的发布键不会落在上一步的触点上。 */}
          {initial && (!review || unknown) && (
            <p className="mt-1 flex min-h-11 items-center justify-center text-center text-sm text-ink-2">
              {unknown ? '本次只查询结果，不会再次发布。' : `共 ${t.sessions.length} 场，核对安排不会发布活动`}
            </p>
          )}
        </>
      }
    >
      <div ref={content} className={initial ? 'space-y-3 text-sm wrap-anywhere text-ink' : 'space-y-4 text-sm text-ink'}>
        <p className={initial ? 'text-base leading-snug font-semibold text-balance' : 'font-semibold'}>
          {review?.data.title ?? t.title}{' '}
          {(!initial || t.visibilityCode !== 'department') &&
            ' · ' + (review?.data.organizationName ?? t.organizationName)}
        </p>
        {initial && activity && (
          <div className="space-y-0.5 text-pretty">
            {metricLabel && <p>成果要求 · {metricLabel}</p>}
            {audience(review?.data ?? t, activity).map((x) => (
              <p key={x}>{x}</p>
            ))}
          </div>
        )}
        {review ? (
          <>
            {comparison(review.data, wholeSession).map(({ name, lines }, i) => (
              <div key={i}>
                <p className="font-semibold">{name}</p>
                {lines.map((x) => (
                  <p key={x} className={initial ? 'pt-1 break-words tabular' : 'break-words py-1'}>
                    {x}
                  </p>
                ))}
              </div>
            ))}
            {initial ? (
              !unknown && <p>确认后将立即发布这场活动。</p>
            ) : (
              <p>确认后立即生效。按时间或地点变化通知 {review.data.recipientCount} 名受影响的报名者（含待审和候补），保留已有报名。</p>
            )}
          </>
        ) : initial ? null : (
          <>
            <Field label="调整范围" htmlFor="schedule-scope">
              <Select
                id="schedule-scope"
                disabled={busy}
                value={id}
                onChange={(e) => {
                  if (discard()) {
                    select(e.target.value);
                    set(editSchedule(t, e.target.value));
                    fail('');
                  }
                }}
              >
                <option value="">{linked(t) ? '整场与唯一场次' : '整场安排'}</option>
                {t.sessions.map((s) => (
                  <option key={s.sessionId} value={s.sessionId}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="text-ink-2">
              {id
                ? '只调整本场次，整场信息保持不变。'
                : linked(t)
                  ? '同步调整整场与唯一场次。'
                  : '仅修改活动概览，各场次的具体安排保持不变。'}
              时间按北京时间填写。
            </p>
            <fieldset disabled={busy} className="min-w-0 space-y-3">
              {(['startAt', 'endAt', 'capacity'] as const).map((k, i) => (
                <Field key={k} label={['开始时间', '结束时间', '名额（留空不限）'][i]} htmlFor={k}>
                  <Input
                    id={k}
                    type={i === 2 ? 'text' : 'datetime-local'}
                    value={v[k]}
                    onChange={(e) => set({ ...v, [k]: e.target.value })}
                  />
                </Field>
              ))}
              <MapPlaceField
                online={t.isOnline}
                address={v.location}
                point={
                  v.locationLongitude == null
                    ? null
                    : { longitude: Number(v.locationLongitude), latitude: Number(v.locationLatitude) }
                }
                supplement={v.locationSupplement}
                onPlace={(location, pt, locationSupplement) =>
                  set({
                    ...v,
                    location,
                    locationSupplement,
                    locationLongitude: pt ? String(pt.longitude) : null,
                    locationLatitude: pt ? String(pt.latitude) : null,
                  })
                }
                onSupplement={(locationSupplement) => set({ ...v, locationSupplement })}
              />
            </fieldset>
          </>
        )}
      </div>
    </Sheet>
  );
}
