import { ManualAttendance, type ManualTarget } from './ManualAttendance';
import { useState } from 'react';
import { errorMessage } from '@/api/errors';
import type { AppManagedSessionRosterPageDto } from '@/api/generated/app/types';
import { useIntentKey, usePreparationRoster, usePostEndCheckouts, isRosterAccessDenied } from './onsite-api';
import { fmtDateTime, fromDateTimeLocal, toDateTimeLocal } from '@/lib/format';
import { Button, Checkbox, ErrorState, Field, Input, Skeleton, Textarea } from '@/ui';

const maximum = 200;

export function departureError(start?: string | null, limit?: string, departure?: string) {
  if (!start || !limit || !departure) return '请核对签到、离开和截止时间。';
  const duration = Date.parse(departure) - Date.parse(start);
  if (
    !Number.isFinite(duration) ||
    !Number.isFinite(Date.parse(limit)) ||
    duration <= 0 ||
    Date.parse(departure) > Date.parse(limit)
  ) {
    return '离开时间必须晚于签到，不能超过签退截止时间。';
  }
  if (duration < 30 * 60_000) return '距签到不足 30 分钟，不能补签退。请核对签到记录，改用结算手工认定。';
  return undefined;
}

function checkoutTime(raw: string | undefined, deadline: string | undefined) {
  if (raw === undefined) return deadline;
  try {
    return fromDateTimeLocal(raw);
  } catch {
    return '';
  }
}

export function PostEndList({
  activityId,
  sessionId,
  page,
  refreshing,
  readFailure,
  onSaved,
}: {
  activityId: string;
  sessionId: string;
  page: AppManagedSessionRosterPageDto;
  refreshing: boolean;
  readFailure?: { error: unknown; retry: () => void };
  onSaved?: () => void;
}) {
  const checkout = usePostEndCheckouts(activityId, sessionId);
  const keys = useIntentKey();
  const [manual, setManual] = useState<ManualTarget>();
  const [selected, setSelected] = useState<string[]>([]);
  const [times, setTimes] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  if (readFailure) {
    return (
      <div className="space-y-2">
        {checkout.isError && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(checkout.error)}
          </p>
        )}
        <ErrorState title="名单读取失败" error={readFailure.error} onRetry={readFailure.retry} />
      </div>
    );
  }
  const { items, canPostEndCheckout, checkOutDeadline } = page;
  const open = items.filter((row) => row.state === 'present');
  const picked = open.filter((row) => selected.includes(row.participationIdentityId));
  const all = open.length > 0 && picked.length === open.length;
  const repeated = selected.length !== picked.length;
  const valid =
    picked.length > 0 &&
    picked.length <= maximum &&
    !repeated &&
    reason.trim() &&
    picked.every(
      (row) =>
        !departureError(
          row.openCheckInAt,
          checkOutDeadline,
          checkoutTime(times[row.participationIdentityId], checkOutDeadline),
        ),
    );
  const save = () => {
    if (!valid || checkout.isPending || refreshing || !canPostEndCheckout) return;
    const body = {
      reason: reason.trim(),
      items: picked.map(({ participationIdentityId }) => {
        const value = times[participationIdentityId];
        return {
          participationIdentityId,
          ...(value === undefined ? {} : { checkOutAt: fromDateTimeLocal(value) }),
        };
      }),
    };
    const intent = [activityId, sessionId, checkOutDeadline, body];
    checkout.mutate(
      { ...body, operationKey: keys.next(intent) },
      {
        onSuccess: () => {
          keys.reset();
          setSelected([]);
          setTimes({});
          setReason('');
          onSaved?.();
        },
      },
    );
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-2">
        共 {items.length} 人 · 已签退 {items.filter((row) => row.state === 'checked_out').length} 人 · 未签到{' '}
        {items.filter((row) => row.state === 'not_checked_in').length} 人
      </p>
      {checkout.isError && (
        <p role="alert" className="text-sm text-danger">
          {errorMessage(checkout.error)}
        </p>
      )}
      {!open.length ? (
        <p role="status">本场没有需要补签退的人。</p>
      ) : (
        <>
          <h3 className="font-semibold">已签到，未签退 · {open.length} 人</h3>
          <p className="text-sm text-ink-2">
            签退截止 {fmtDateTime(checkOutDeadline)}。请按实际离开时间核对，提前走的要改时间。
          </p>
          {!canPostEndCheckout && (
            <p role="status" className="text-sm text-warn">
              目前不能补签退。请核对签退截止时间和封场状态。
            </p>
          )}
          <fieldset className="min-w-0 space-y-3" disabled={!canPostEndCheckout || checkout.isPending}>
            {open.length <= maximum && open.length > 1 && (
              <Checkbox
                label="全选未签退人员"
                checked={all}
                className="py-2"
                onChange={(on) => {
                  checkout.reset();
                  setSelected(on ? open.map((row) => row.participationIdentityId) : []);
                }}
              />
            )}
            {open.length > maximum && <p className="text-sm">每次最多补签退 {maximum} 人，请分批处理。</p>}
            {open.map((row) => {
              const id = row.participationIdentityId;
              const checked = selected.includes(id);
              const shown = times[id] ?? toDateTimeLocal(checkOutDeadline);
              const departure = checkoutTime(times[id], checkOutDeadline);
              const distance = Date.parse(departure ?? '') - Date.parse(row.openCheckInAt ?? '');
              const short =
                distance > 0 &&
                distance < 30 * 60_000 &&
                Date.parse(departure ?? '') <= Date.parse(checkOutDeadline ?? '');
              const issue = departureError(
                row.openCheckInAt,
                checkOutDeadline,
                checkoutTime(times[id], checkOutDeadline),
              );
              return (
                <div className="min-w-0 space-y-2 border-t border-hairline pt-3" key={id}>
                  <Checkbox
                    label={row.memberLabel}
                    description={`${row.positionName ? row.positionName + ' · ' : ''}签到 ${fmtDateTime(row.openCheckInAt)}`}
                    checked={checked}
                    disabled={!checked && picked.length >= maximum}
                    onChange={(on) => {
                      checkout.reset();
                      setSelected(on ? [...selected, id] : selected.filter((value) => value !== id));
                    }}
                  />
                  {checked && (
                    <Field label={`${row.memberLabel}的离开时间`} htmlFor={`checkout-${id}`} error={issue}>
                      <Input
                        type="datetime-local"
                        id={`checkout-${id}`}
                        value={shown}
                        max={toDateTimeLocal(checkOutDeadline)}
                        onChange={(event) => {
                          checkout.reset();
                          setTimes({ ...times, [id]: event.target.value });
                        }}
                      />
                    </Field>
                  )}
                  {checked && short && row.openCheckInEventId && departure && (
                    <Button
                      variant="secondary"
                      disabled={refreshing}
                      onClick={() => setManual({ mode: 'short', row, departure })}
                    >
                      转手工认定
                    </Button>
                  )}
                </div>
              );
            })}
            {repeated && (
              <div role="alert" className="space-y-2">
                <p>名单已变化，请重新勾选需要补签退的人。</p>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setSelected([]);
                    setTimes({});
                    checkout.reset();
                  }}
                >
                  清除选择
                </Button>
              </div>
            )}
            <Field label="补签退原因" required htmlFor="checkout-reason">
              <Textarea
                id="checkout-reason"
                rows={2}
                maxLength={500}
                placeholder="如：按纸质签退表核实了离开时间"
                value={reason}
                onChange={(event) => {
                  checkout.reset();
                  setReason(event.target.value);
                }}
              />
            </Field>
            <Button
              block
              variant="secondary"
              disabled={!valid || refreshing}
              loading={checkout.isPending}
              onClick={save}
            >
              为 {picked.length} 人补签退
            </Button>
          </fieldset>
        </>
      )}
      {canPostEndCheckout && items.some((row) => row.state === 'not_checked_in') && (
        <Button
          variant="secondary"
          block
          disabled={refreshing || checkout.isPending}
          onClick={() => setManual({ mode: 'paper' })}
        >
          按纸质表录入到离时间
        </Button>
      )}
      {manual && (
        <ManualAttendance
          activityId={activityId}
          sessionId={sessionId}
          page={page}
          target={manual}
          refreshing={refreshing}
          close={() => setManual(undefined)}
          finish={() => {
            if (manual.mode === 'short') {
              setSelected((current) => current.filter((id) => id !== manual.row.participationIdentityId));
              setTimes((current) => {
                const next = { ...current };
                delete next[manual.row.participationIdentityId];
                return next;
              });
              checkout.reset();
              keys.reset();
            }
            setManual(undefined);
            onSaved?.();
          }}
        />
      )}
      <details className="border-t border-hairline pt-3">
        <summary className="cursor-pointer text-navy">查看本场全部名单</summary>
        <ul className="divide-y divide-hairline">
          {items.map((row) => (
            <li key={row.participationIdentityId} className="flex justify-between gap-3 py-3 text-sm">
              <span>{row.memberLabel}</span>
              <span className="shrink-0">
                {row.manualAttendance === 'paper'
                  ? '纸质表已录入'
                  : row.manualAttendance === 'short'
                    ? '已转手工认定'
                    : { present: '未签退', checked_out: '已签退', not_checked_in: '未签到' }[row.state]}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export function PostEndRoster({
  activityId,
  sessionId,
  onSaved,
}: {
  activityId: string;
  sessionId: string;
  onSaved?: () => void;
}) {
  const roster = usePreparationRoster(activityId, sessionId);
  if (roster.isError && (!roster.data || isRosterAccessDenied(roster.error)))
    return <ErrorState title="名单读取失败" error={roster.error} onRetry={() => void roster.refetch()} />;
  if (!roster.data) return <Skeleton className="h-16" />;
  return (
    <PostEndList
      activityId={activityId}
      sessionId={sessionId}
      page={roster.data}
      refreshing={roster.isFetching}
      readFailure={roster.isError ? { error: roster.error, retry: () => void roster.refetch() } : undefined}
      onSaved={onSaved}
    />
  );
}
