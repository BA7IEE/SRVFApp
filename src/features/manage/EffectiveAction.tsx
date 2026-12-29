import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  type EffectiveTargetDto,
  type EffectiveComparisonDto,
  type ConfirmEffectiveDto,
} from '@/api/client';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import { useMe } from '@/auth/session';
import { ChevronDown } from 'lucide-react';
import { Button, Card, Sheet, Input, Select, Field } from '@/ui';
import { toast } from '@/ui/Toast';
import { MapPlaceField } from './MapPlaceField';
import { audience, comparison, linked, editSchedule, requestFor } from './effective-schedule';

export function EffectiveAction({ id }: { id?: string }) {
  const me = useMe();
  const q = useQuery({
    queryKey: ['effective', me?.userId, id],
    enabled: !!me,
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      const a = api.app;
      return (
        await (id
          ? a.AppManagedActivitiesControllerGetEffectiveTarget(id)
          : a.AppManagedActivitiesControllerListEffectiveDrafts())
      ).data.items;
    },
  });
  const [selected, set] = useState<EffectiveTargetDto>();
  const client = useQueryClient();
  const list = q.data ?? [];
  if (!selected && (q.isError || !list.length)) return null;
  const buttons = list.map((row) => (
    <Button
      key={row.activityId}
      variant={id && row.statusCode === 'draft' ? 'primary' : 'ghost'}
      size={id && row.statusCode === 'draft' ? 'md' : 'sm'}
      className={id && row.statusCode === 'draft' ? undefined : 'justify-start px-0 text-left text-navy'}
      block={!id}
      onClick={() => set(row)}
    >
      {!id ? row.title : row.statusCode === 'draft' ? '核对并发布' : '调整时间、地点或名额'}
    </Button>
  ));
  return (
    <>
      {id ? (
        buttons
      ) : (
        <div className="px-4">
          <Card>
            <details className="group">
              <summary className="disclosure-summary flex min-h-11 cursor-pointer list-none items-center justify-between py-1 text-sm font-semibold text-ink">
                <span>可发布的草稿 · {list.length}</span>
                <ChevronDown
                  size={17}
                  aria-hidden
                  className="text-ink-3 transition-transform duration-200 group-open:rotate-180"
                />
              </summary>
              <div className="mt-2 space-y-2 border-t border-hairline pt-2">{buttons}</div>
            </details>
          </Card>
        </div>
      )}
      {selected && (
        <Editor
          key={selected.activityId}
          target={selected}
          close={() => set(undefined)}
          done={() => {
            set(undefined);
            void client.invalidateQueries();
          }}
        />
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
    lock.current = true;
    wait(true);
    fail('');
    try {
      if (!review) {
        const dto = requestFor(t, id, v);
        const data = (await api.app.AppManagedActivitiesControllerPreviewEffective(t.activityId, dto)).data;
        show({
          data,
          command: {
            ...dto,
            confirmation: true,
            operationKey: crypto.randomUUID(),
            expectedSnapshotHash: data.snapshotHash,
          },
        });
      } else {
        await api.app.AppManagedActivitiesControllerConfirmEffective(t.activityId, review.command);
        toast.success(initial ? '活动已发布' : '安排已生效');
        done();
      }
    } catch (e) {
      if (review && isResultUnknown(e)) {
        uncertain(true);
        fail('结果未确认。可用原操作重试，系统会先查回执。');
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
                  ? '用原操作重试'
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
                ? '确认后立即发布，保留原发起人。'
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
