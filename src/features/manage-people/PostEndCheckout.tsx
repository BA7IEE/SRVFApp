import { AttendanceFailure } from './AttendanceFailure';
import { ManualAttendance, type ManualTarget } from './ManualAttendance';
import { useState } from 'react';
import { errorMessage } from '@/api/errors';
import type { AppManagedSessionRosterPageDto } from '@/api/generated/app/types';
import { useIntentKey, usePreparationRoster, usePostEndCheckouts, isRosterAccessDenied } from './onsite-api';
import { bj, fmtDateTime, fromDateTimeLocal, toDateTimeLocal } from '@/lib/format';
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

function checkoutTime(raw: string | undefined) {
  if (!raw) return '';
  try {
    return fromDateTimeLocal(raw);
  } catch {
    return '';
  }
}

function PostEndList({
  activityId,
  sessionId,
  page,
  readAt,
  readOnly,
  refreshing,
  readFailure,
  onRefresh,
  loading,
  onSaved,
}: {
  activityId: string;
  sessionId: string;
  page: AppManagedSessionRosterPageDto;
  readAt: number;
  readOnly: boolean;
  refreshing: boolean;
  readFailure?: { error: unknown; retry: () => void };
  onRefresh: () => void;
  loading?: boolean;
  onSaved?: () => void;
}) {
  const checkout = usePostEndCheckouts(activityId, sessionId);
  const keys = useIntentKey(checkout.receipts?.pending);
  const [manual, setManual] = useState<ManualTarget>();
  const [missingOnly,setMissingOnly]=useState(false);
  const [selected, setSelected] = useState(new Map<string, string>());
  const [times, setTimes] = useState<Record<string, string>>({});
  const [common, setCommon] = useState('');
  const [reason, setReason] = useState('');
  const manualForm = manual && (
    <ManualAttendance
      key="manual"
      hidden={!!readFailure || loading}
      activityId={activityId}
      sessionId={sessionId}
      page={page}
      target={manual}
      refreshing={refreshing}
      close={() => setManual(undefined)}
      finish={() => {
        if (manual.mode === 'short') {
          setSelected((current) => {
            const next = new Map(current);
            next.delete(manual.row.participationIdentityId);
            return next;
          });
          setTimes((current) => {
            const next = { ...current };
            delete next[manual.row.participationIdentityId];
            return next;
          });
          // A different person's unresolved checkout can still be retried with
          // its original intent. keys.next rotates only when that intent changes.
          checkout.reset();
        }
        setManual(undefined);
        onSaved?.();
      }}
    />
  );
  if (readFailure || loading) {
    return (
      <div className="space-y-2">
        {manualForm}
        {checkout.isError && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(checkout.error)}
          </p>
        )}
        {readFailure ? (
          <ErrorState title="名单读取失败" error={readFailure.error} onRetry={readFailure.retry} />
        ) : (
          <Skeleton className="h-16" />
        )}
      </div>
    );
  }
  const { items, canPostEndCheckout, checkOutDeadline } = page;
  const uncertain = checkout.receipts?.pending.filter((row) => row.sessionId === sessionId) ?? [];
  const savingElsewhere = uncertain.some((row) => row.marker < 0 && readAt <= row.since);
  const canVerify =
    !refreshing &&
    !manual &&
    !checkout.isPending &&
    items.length === page.total &&
    uncertain.every((row) => readAt > row.since);
  const open = items.filter((row) => row.state === 'present');
  const hasMissingArrivals = items.some((row) => row.state === 'not_checked_in');
  // 网络中断后名单可能重新排序。按原勾选顺序重试，保证请求内容和操作键都不变。
  const openById = new Map(open.map((row) => [row.participationIdentityId, row]));
  const picked = Array.from(selected.keys(), (id) => openById.get(id)).filter((row) => row !== undefined);
  const all = open.length > 0 && picked.length === open.length;
  const fingerprint = (row: (typeof open)[number]) =>
    JSON.stringify([row.openCheckInEventId, row.openCheckInAt, checkOutDeadline]);
  const changed =
    picked.length !== selected.size ||
    picked.some((row) => selected.get(row.participationIdentityId) !== fingerprint(row));
  const selectionClosed = changed && open.length === 0;
  const clearSelection = () => {
    checkout.reset();
    keys.reset();
    setSelected(new Map());
    setTimes({});
    setCommon('');
  };
  const valid =
    picked.length > 0 &&
    picked.length <= maximum &&
    !changed &&
    reason.trim() &&
    picked.every(
      (row) =>
        !departureError(
          row.openCheckInAt,
          checkOutDeadline,
          checkoutTime(times[row.participationIdentityId]),
        ),
    );
  const save = () => {
    if (!valid || checkout.isPending || refreshing || !canPostEndCheckout) return;
    const body = {
      reason: reason.trim(),
      items: picked.map(({ participationIdentityId, openCheckInEventId }) => {
        const value = times[participationIdentityId];
        return {
          participationIdentityId,
          ...(openCheckInEventId ? { sourceCheckInEventId: openCheckInEventId } : {}),
          checkOutAt: fromDateTimeLocal(value),
        };
      }),
    };
    const intent = [activityId, sessionId, picked.map(fingerprint), body];
    checkout.mutate(
      { ...body, operationKey: keys.next(intent) },
      {
        onSuccess: () => {
          keys.reset();
          setSelected(new Map());
          setTimes({});
          setCommon('');
          setReason('');
          onSaved?.();
        },
      },
    );
  };

  return (
    <div className="space-y-3">
      {manualForm}
      {uncertain.length > 0 && (
        <div className="space-y-2 text-sm">
          <p role="alert" className="text-danger">
            {savingElsewhere
              ? '考勤正在保存。请等保存结束再刷新名单。如果提交页面已关闭，请稍后重新核对。'
              : canVerify
              ? '上次保存没收到确认结果。请核对最新名单，确认结果后再补漏记的人。'
              : '这场还有操作没收到确认结果，请先刷新名单。'}
          </p>
          <Button
            variant="secondary"
            disabled={!canVerify}
            onClick={() => {
              checkout.receipts.verified(sessionId, readAt);
              checkout.refreshAfterCheck();
              onSaved?.();
              if (selectionClosed) clearSelection();
            }}
          >
            已核对这场的考勤
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2">
      <p className="text-sm text-ink-2">
        共 {items.length} 人 · 已签退 {items.filter((row) => row.state === 'checked_out').length} 人 · 未签到{' '}
        {items.filter((row) => row.state === 'not_checked_in').length} 人
      </p>
      <Button
        size="sm"
        variant="ghost"
        className="shrink-0 px-1 text-navy"
        disabled={refreshing || checkout.isPending || !!manual}
        onClick={onRefresh}
      >
        刷新名单
      </Button>
      </div>
      {hasMissingArrivals&&<button type="button" className="min-h-11 text-sm font-medium text-navy" aria-pressed={missingOnly} onClick={()=>setMissingOnly(!missingOnly)}>{missingOnly?'收起待核名单':'查看未签到人员 · 待核实'}</button>}
      <details className="border-t border-hairline pt-3" open={missingOnly || !canPostEndCheckout || uncertain.length > 0}>
        <summary className="min-h-11 cursor-pointer text-navy" onClick={()=>setMissingOnly(false)}>{missingOnly?'未签到不代表未到':'查看本场全部名单'}</summary>
        <ul className="divide-y divide-hairline">
          {items.filter(row=>!missingOnly||row.state==='not_checked_in').map((row) => (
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
      {checkout.isError && !(selectionClosed && uncertain.length > 0) && (
        <AttendanceFailure error={checkout.error} submitted={checkout.variables?.items} rows={changed || readOnly ? [] : picked} form="checkout" />
      )}
      {changed && !selectionClosed && (
        <div role="alert" className="space-y-2">
          <p>名单已变化，请重新勾选需要补签退的人。</p>
          <Button variant="secondary" onClick={clearSelection} disabled={checkout.isPending}>
            清除选择
          </Button>
        </div>
      )}
      {readOnly ? (
        <p role="status" className="text-sm text-ink-2">
          目前只能核对名单，不能修改考勤。若已锁定，请联系结算负责人核对差异。已入账的时长需走时长更正流程。
        </p>
      ) : !open.length ? (
        <p role="status">本场没有需要补签退的人。</p>
      ) : (
        <>
          <h3 className="font-semibold">已签到，未签退 · {open.length} 人</h3>
          <p className="text-sm text-ink-2">
            签退截止 {fmtDateTime(checkOutDeadline)}。截止时间仅用于校验，请核实每人的实际离开时间。
          </p>
          {!canPostEndCheckout && (
            <p role="status" className="text-sm text-warn">
              目前不能补签退。请核对签退截止时间和锁定考勤状态。
            </p>
          )}
          <fieldset
            className="min-w-0 space-y-3"
            disabled={!canPostEndCheckout || checkout.isPending || changed}
          >
            {open.length <= maximum && open.length > 1 && (
              <Checkbox
                label="全选未签退人员"
                checked={all}
                className="py-2"
                onChange={(on) => {
                  checkout.reset();
                  if (on)
                    setSelected(new Map(open.map((row) => [row.participationIdentityId, fingerprint(row)])));
                  else clearSelection();
                }}
              />
            )}
            {open.length > maximum && <p className="text-sm">每次最多补签退 {maximum} 人，请分批处理。</p>}
            {picked.length > 1 && (
              <Field
                label="统一填写空白离开时间"
                htmlFor="common-checkout"
                hint="只填已勾选且时间为空的人，填好后可逐人修改。"
              >
                <Input
                  id="common-checkout"
                  type="datetime-local"
                  max={toDateTimeLocal(checkOutDeadline)}
                  value={common}
                  onChange={(event) => setCommon(event.target.value)}
                />
                <Button
                  variant="secondary"
                  disabled={!common || !picked.some((row) => !times[row.participationIdentityId])}
                  onClick={() => {
                    checkout.reset();
                    const next = { ...times };
                    for (const row of picked) next[row.participationIdentityId] ||= common;
                    setTimes(next);
                    setCommon('');
                  }}
                >
                  填入空白时间
                </Button>
              </Field>
            )}
            {open.map((row) => {
              const id = row.participationIdentityId;
              const checked = selected.has(id);
              const shown = times[id] ?? '';
              const departure = checkoutTime(times[id]);
              const distance = Date.parse(departure ?? '') - Date.parse(row.openCheckInAt ?? '');
              const short =
                distance > 0 &&
                distance < 30 * 60_000 &&
                Date.parse(departure ?? '') <= Date.parse(checkOutDeadline ?? '');
              const issue = departureError(row.openCheckInAt, checkOutDeadline, checkoutTime(times[id]));
              return (
                <div className="min-w-0 space-y-2 border-t border-hairline pt-3" key={id}>
                  <Checkbox
                    label={row.memberLabel}
                    description={`${row.positionName ? row.positionName + ' · ' : ''}签到 ${fmtDateTime(row.openCheckInAt)}`}
                    checked={checked}
                    disabled={!checked && picked.length >= maximum}
                    onChange={(on) => {
                      checkout.reset();
                      setCommon('');
                      const next = new Map(selected);
                      if (on) next.set(id, fingerprint(row));
                      else {
                        next.delete(id);
                        const remaining = { ...times };
                        delete remaining[id];
                        setTimes(remaining);
                      }
                      setSelected(next);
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
            <Field label="补签退原因" required htmlFor="checkout-reason">
              <Textarea
                id="checkout-reason"
                rows={2}
                maxLength={500}
                placeholder="请说明核实方式和补签退原因"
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
      {hasMissingArrivals && (
        <p className="text-sm text-ink-2">
          未签到不等于未到。已核实未到的请在结算时核对缺席。只有签退或依据不足的，请先核对打卡记录，不要按报名或计划补填。
        </p>
      )}
      {!readOnly && hasMissingArrivals && !canPostEndCheckout && checkOutDeadline && (
        <p role="status" className="text-sm text-warn">
          本场暂不能补录到离时间。签退截止时间为 {bj(checkOutDeadline).format('YYYY-MM-DD HH:mm:ss')}
          ，截止后请点「刷新名单」。
        </p>
      )}
      {!readOnly && canPostEndCheckout && hasMissingArrivals && (
        <Button
          variant="secondary"
          block
          disabled={refreshing || checkout.isPending}
          onClick={() => setManual({ mode: 'paper' })}
        >
          补录到场和离开（需纸质表）
        </Button>
      )}

    </div>
  );
}

export function PostEndRoster({
  activityId,
  sessionId,
  onSaved,
  source,
  sessionsUnavailable = false,
  readOnly = false,
}: {
  readOnly?: boolean;
  sessionsUnavailable?: boolean;
  activityId: string;
  sessionId: string;
  onSaved?: () => void;
  source?: {
    firstPage: AppManagedSessionRosterPageDto;
    readAt: number;
    error: unknown;
    fetching: boolean;
    refetch: () => void;
  };
}) {
  // The onsite screen may already have every row. Keep the form mounted
  // when a new walk-in pushes the roster onto a second page.
  const complete = source && source.firstPage.total === source.firstPage.items.length;
  const roster = usePreparationRoster(activityId, complete ? '' : sessionId);
  const page = complete ? source.firstPage : roster.data;
  const refresh = complete ? source.refetch : () => void roster.refetch();
  const error = complete ? source.error : roster.error;
  const snapshot = page ?? source?.firstPage;
  if (error && (!snapshot || isRosterAccessDenied(error)))
    return <ErrorState title="名单读取失败" error={error} onRetry={refresh} />;
  if (!snapshot) return <Skeleton className="h-16" />;
  return (
    <PostEndList
      activityId={activityId}
      sessionId={sessionId}
      page={readOnly ? { ...snapshot, canPostEndCheckout: false } : snapshot}
      readOnly={readOnly}
      readAt={complete ? source.readAt : (roster.data?.readStartedAt ?? 0)}
      loading={!page}
      refreshing={sessionsUnavailable || (complete ? source.fetching : roster.isFetching)}
      readFailure={error ? { error, retry: refresh } : undefined}
      onRefresh={refresh}
      onSaved={onSaved}
    />
  );
}
