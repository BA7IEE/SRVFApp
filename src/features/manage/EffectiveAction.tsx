import { useRef, useState } from 'react';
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
import { audience, comparison, linked, editSchedule, requestFor } from './effective-schedule';

export function EffectiveAction({
  id,
  draft,
  onSubmitReview,
  busy,
}: {
  id: string;
  draft?: Detail;
  onSubmitReview?: () => void;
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
      return data.items.find((row) => row.activityId === id && row.statusCode === status) ?? null;
    },
  });
  const [selected, set] = useState<EffectiveTargetDto>();
  const client = useQueryClient();
  const refresh = () => {
    set(undefined);
    void client.invalidateQueries();
  };
  if (!eligible || !scope.memberId) return null;
  if (checkTarget && q.isError) {
    return draft ? (
      <Button variant="secondary" onClick={() => void q.refetch()}>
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
      <Button variant={emphasis} disabled={busy} onClick={onSubmitReview}>
        提交发布审核
      </Button>
    ) : null;
  return (
    <>
      <Button
        variant={draft ? emphasis : 'ghost'}
        size={draft ? 'md' : 'sm'}
        className={draft ? undefined : 'justify-start px-0 text-left text-navy'}
        disabled={busy}
        onClick={() => set(target)}
      >
        {draft ? '核对并发布' : '调整时间、地点或名额'}
      </Button>
      {selected === target && (
        <Editor key={scope.key + id} target={target} close={() => set(undefined)} done={refresh} />
      )}
    </>
  );
}

function Editor({
  target: t,
  close,
  done,
}: {
  target: EffectiveTargetDto;
  close: () => void;
  done: () => void;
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
  const [busy, wait] = useState(false);
  const [unknown, uncertain] = useState(false);
  const lock = useRef(false);
  const initial = t.statusCode === 'draft';
  const dirty = JSON.stringify(v) !== JSON.stringify(editSchedule(t, id));
  function discard() {
    return !lock.current && (!dirty || window.confirm('放弃本次未生效的修改？'));
  }
  async function proceed() {
    if (lock.current) return;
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
          toast.success('已核对，活动已发布');
          done();
          return;
        }
        if (
          ownDraft(current, scope.memberId) &&
          !awaitingReview(current) &&
          !current.publishReview.emergencyDraft
        ) {
          const { data } = await api.app.AppManagedActivitiesControllerGetEffectiveTarget(t.activityId);
          if (version !== authBridge.getIdentityVersion()) return;
          if (data.items.some((row) => row.activityId === t.activityId && row.statusCode === 'draft')) {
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
          fail('活动已变化，请关闭后重新核对。');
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
        toast.success(initial ? '活动已发布' : '安排已生效');
        done();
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
          fail('活动或名单有变化，输入已保留，请重新核对最新差异。');
        } else fail(e instanceof Error && !isApiError(e) ? e.message : errorMessage(e));
      }
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  return (
    <Sheet
      open
      title={review ? (initial ? '确认发布' : '核对变更') : initial ? '发布前核对' : '调整安排'}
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
            <Button className="flex-1" disabled={busy} onClick={() => void proceed()}>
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
        </>
      }
    >
      <div className="space-y-4 text-sm text-ink">
        <p className="font-semibold">
          {review?.data.title ?? t.title}{' '}
          {(!initial || t.visibilityCode !== 'department') &&
            ' · ' + (review?.data.organizationName ?? t.organizationName)}
        </p>
        {initial && (
          <div>
            {audience(review?.data ?? t).map((x) => (
              <p key={x}>{x}</p>
            ))}
          </div>
        )}
        {review ? (
          <>
            {comparison(review.data).map(({ name, lines }, i) => (
              <div key={i}>
                <p className="font-semibold">{name}</p>
                {lines.map((x) => (
                  <p key={x} className="break-words py-1">
                    {x}
                  </p>
                ))}
              </div>
            ))}
            <p>
              {initial
                ? '确认后将立即发布这场活动。'
                : `确认后立即生效。按时间或地点变化通知 ${review.data.recipientCount} 名受影响的报名者（含待审和候补），保留已有报名。`}
            </p>
          </>
        ) : initial ? (
          <p>共 {t.sessions.length} 场，下一步核对各场安排。</p>
        ) : (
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
