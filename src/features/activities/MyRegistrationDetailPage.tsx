import { registrationFilterQuery } from './navigation';
import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useSettings } from '@/api/settings';
import { RegistrationAttachments } from './RegistrationAttachments';
import { errorMessage, isApiError, isSelfCancelConflict, SELF_CANCEL_CLOSED } from '@/api/errors';
import { fmtDateTime, fmtRange } from '@/lib/format';
import { asText } from '@/lib/nullable';
import { REGISTRATION_STATUS, activityStopLabel, labelOf, toneOf } from '@/lib/labels';
import {
  Button,
  ButtonLink,
  Card,
  ConfirmDialog,
  ErrorState,
  KeyValue,
  Section,
  Skeleton,
  StatusBadge,
  Textarea,
  TopBar,
} from '@/ui';
import { useActivityDetail, useCancelMyRegistration, useMyActivity, useMyRegistration, useTerminatedCheckout } from './api';

const CANCELLABLE = ['pending', 'pass', 'waitlisted'];
const REAPPLY = ['cancelled', 'reject'];

const STATUS_NOTE: Record<string, string> = {
  pending: '报名已提交，等待负责人审核。',
  pass: '报名已通过，录取以各场次结果为准。',
  waitlisted: '名额已满，你在候补队列中。活动开始后不再自动递补。',
  reject: '报名未通过。',
  cancelled: '报名已取消。',
};

const SESSION_RESULT_LABELS = {
  allocated: '已录取',
  waitlisted: '候补',
  unallocated: '未录取',
} as const;

function DetailSkeleton() {
  return (
    <div className="space-y-4 px-4 pt-4" aria-hidden>
      <Skeleton className="h-32 rounded-card" />
      <Skeleton className="h-48 rounded-card" />
    </div>
  );
}

export default function MyRegistrationDetailPage() {
  const [params] = useSearchParams();
  const listBack = '/my/registrations' + registrationFilterQuery(params.get('fromStatus'), 'status');
  const { registrationId = '' } = useParams();
  const source = useSettings((settings) => settings.source);
  const registration = useMyRegistration(registrationId);
  const activityId = registration.data?.activityId;
  const mine = useMyActivity(activityId);
  const detail = useActivityDetail(activityId);
  const activityUnavailable = isApiError(detail.error) && detail.error.isNotFound;
  const terminated = useTerminatedCheckout(activityId, activityUnavailable);
  const cancel = useCancelMyRegistration();
  const [confirming, setConfirming] = useState('');
  const [reason, setReason] = useState('');
  const [now, setNow] = useState(() => Date.now());

  // 报名详情没有活动时间。公开详情下架时，仍可从本人活动记录核对。
  const activity = detail.isError ? undefined : detail.data;
  const own = mine.isError ? undefined : mine.data;
  const start = Date.parse(activity?.startAt ?? own?.startAt ?? '');
  useEffect(() => {
    if (!Number.isFinite(start) || now >= start) return;
    const check = () => setNow(Date.now());
    const timer = window.setTimeout(check, Math.min(start - Date.now(), 2_000_000_000));
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [start, now]);

  if (
    registration.isPending ||
    (registration.isFetching && !registration.isFetchedAfterMount) ||
    (detail.isFetching && !detail.isFetchedAfterMount && detail.data) ||
    (mine.isFetching && !mine.isFetchedAfterMount && mine.data)
  ) {
    return (
      <div>
        <TopBar title="报名详情" back={listBack} />
        <DetailSkeleton />
      </div>
    );
  }

  if (registration.isError || !registration.data) {
    const missing = isApiError(registration.error) && registration.error.isNotFound;
    return (
      <div>
        <TopBar title="报名详情" back={listBack} />
        <ErrorState
          title={missing ? '报名记录不存在' : '加载失败'}
          description={missing ? '这条报名可能已被删除，或者不属于当前账号。' : undefined}
          error={missing ? undefined : registration.error}
          onRetry={missing ? undefined : () => void registration.refetch()}
          className="pt-16"
        />
      </div>
    );
  }

  const record = registration.data;
  const status = record.statusCode;
  const canFinishCheckout = activityUnavailable && terminated.isSuccess && !terminated.isFetching && !terminated.isError && terminated.data.sessions.length > 0;
  const sessionsById = new Map(activity?.sessions?.map((session) => [session.id, session]));
  const cancelled = mine.data?.statusCode === 'cancelled';
  const stopLabel = activityStopLabel(mine.data?.statusCode);
  const sessionResults = record.sessionResults;
  const checkingActivity = detail.isPending || mine.isPending ||
    (activityUnavailable && (terminated.isPending || terminated.isFetching));
  const canViewAttendance = !checkingActivity && !cancelled && (
    canFinishCheckout || sessionResults.some((result) => result.statusCode === 'allocated')
  );
  const viewLedger = (activityUnavailable || mine.data?.statusCode === 'terminated') && !canFinishCheckout;
  const activityInfo = activity ?? own;
  const canReapply = !stopLabel && REAPPLY.includes(status) && !!activity?.publicRegistrationOpen;
  const activeRegistration = CANCELLABLE.includes(status);
  const started = now >= start || activity?.phase === 'ongoing' || activity?.phase === 'ended' ||
    own?.statusCode === 'terminated' || own?.statusCode === 'completed';
  // 候补结单也可能返回 21030。回读前或仍读到旧状态时，不可再次提交这笔退报。
  const conflict = cancel.variables?.registrationId === record.id && isSelfCancelConflict(cancel.error);
  const canCancel = activeRegistration && !conflict && !started && Number.isFinite(start) && !detail.isPending && !mine.isPending;
  const beforeStart = () => {
    const current = Date.now();
    if (canCancel && current < start) return true;
    setConfirming('');
    setNow(current);
    return false;
  };
  const reviewNote = asText(record.reviewNote);
  const cancelReason = asText(record.cancelReason);

  return (
    <div>
      <TopBar title="报名详情" back={listBack} />

      <div className="space-y-6 pt-4">
        <Section>
          <Card>
            <div className="flex items-start justify-between gap-3">
              <h2 className="text-lg font-semibold leading-snug text-ink">
                {activityInfo?.title || asText(record.activityTitle) || '活动'}
              </h2>
              <StatusBadge tone={stopLabel ? 'neutral' : toneOf(REGISTRATION_STATUS, status)} size="md">
                {stopLabel && '原报名'}
                {labelOf(REGISTRATION_STATUS, status)}
              </StatusBadge>
            </div>
            <p className="mt-2 text-sm text-ink-2">{stopLabel ?? STATUS_NOTE[status] ?? ''}</p>
            {!stopLabel && canCancel && status === 'waitlisted' && record.waitlistPosition != null && (
              <p className="mt-1 text-sm text-ink-2">当前候补第 {record.waitlistPosition} 位。</p>
            )}
            {activityInfo && (
              <p className="mt-3 border-t border-hairline pt-3 text-sm text-ink-2 tabular">
                {fmtRange(activityInfo.startAt, activityInfo.endAt)} · {activityInfo.location || '地点待定'}
              </p>
            )}

            {(canViewAttendance || canReapply) && (
              <div className="mt-3">
                {canViewAttendance && (
                  <ButtonLink
                    to={viewLedger ? '/ledger' : `/activities/${record.activityId}/scan`}
                    variant="primary"
                    block
                  >
                    {viewLedger ? '查看参与与工时记录' : canFinishCheckout ? '查看签退' : '查看场次与考勤'}
                  </ButtonLink>
                )}
                {canReapply && (
                  <ButtonLink to={`/activities/${record.activityId}/register`} variant="primary" block>
                    重新报名
                  </ButtonLink>
                )}
              </div>
            )}
          </Card>
        </Section>

        {source === 'real' && (
          <RegistrationAttachments key={record.id} registrationId={record.id} />
        )}

        {sessionResults.length > 0 && (
          <Section title={stopLabel ? '原场次录取结果' : '场次录取结果'}>
            <Card>
              <ul className="divide-y divide-hairline">
                {sessionResults.map((result) => (
                  <li key={result.sessionId} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <div>
                      <p className="text-sm font-semibold text-ink">
                        {asText(result.sessionName) || sessionsById.get(result.sessionId)?.name || '场次名称暂不可用'}
                      </p>
                      {result.statusCode === 'allocated' && asText(result.positionName) && (
                        <p className="mt-1 text-xs text-ink-2">岗位：{result.positionName}</p>
                      )}
                    </div>
                    <StatusBadge
                      tone={
                        result.statusCode === 'allocated'
                          ? 'ok'
                          : result.statusCode === 'waitlisted'
                            ? 'navy'
                            : 'neutral'
                      }
                    >
                      {SESSION_RESULT_LABELS[result.statusCode]}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            </Card>
          </Section>
        )}

        <Section title="报名记录">
          <Card>
            <KeyValue
              items={[
                {
                  label: '报名时间',
                  value: <span className="tabular">{fmtDateTime(record.registeredAt)}</span>,
                },
                ...(asText(record.reviewedAt)
                  ? [
                      {
                        label: '审核时间',
                        value: <span className="tabular">{fmtDateTime(asText(record.reviewedAt))}</span>,
                      },
                    ]
                  : []),
                ...(reviewNote ? [{ label: '审核意见', value: reviewNote }] : []),
                ...(asText(record.cancelledAt)
                  ? [
                      {
                        label: '取消时间',
                        value: <span className="tabular">{fmtDateTime(asText(record.cancelledAt))}</span>,
                      },
                    ]
                  : []),
                ...(cancelReason ? [{ label: '取消原因', value: cancelReason }] : []),
              ]}
            />
            {activeRegistration && !canCancel && (
              <p role="status" className="mt-3 text-sm text-ink-2">
                {conflict ? errorMessage(cancel.error)
                  : started ? SELF_CANCEL_CLOSED
                  : detail.isPending || mine.isPending ? '正在核对活动开始时间…'
                  : '暂时无法确认活动开始时间，不能自行取消报名。请刷新后重试，或联系活动负责人。'}
              </p>
            )}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t border-hairline pt-2">
              {!checkingActivity && !activityUnavailable && !stopLabel && (
                <ButtonLink to={`/activities/${record.activityId}`} variant="ghost" className="px-1 text-navy">
                  查看活动
                </ButtonLink>
              )}
              {canCancel && (
                <Button variant="ghost" className="px-1 text-danger-ink" onClick={() => {
                  if (beforeStart()) setConfirming(record.id);
                }}>
                  取消报名
                </Button>
              )}
            </div>
          </Card>
        </Section>
      </div>

      <ConfirmDialog
        open={canCancel && confirming === record.id}
        title="取消这次报名？"
        description={
          <div className="space-y-3">
            <p>
              {cancelled
                ? '整场活动已取消，无须另行取消报名。继续将撤销这条报名并释放所占名额，无法重新报名。'
                : status === 'pass'
                  ? '已有考勤记录的报名不能取消。取消成功后名额会释放，能否重新报名以当时的报名条件为准。'
                  : '取消后这条报名会保留为已取消状态。'}
            </p>
            <Textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={200}
              rows={3}
              placeholder="取消原因（选填）"
              aria-label="取消原因"
            />
          </div>
        }
        confirmLabel="取消报名"
        cancelLabel="保留报名"
        danger
        loading={cancel.isPending}
        onCancel={() => setConfirming('')}
        onConfirm={() => {
          if (cancel.isPending || !beforeStart()) return;
          cancel.mutate(
            { registrationId: record.id, cancelReason: reason.trim() || undefined },
            {
              onError: (error) => {
                if (!isSelfCancelConflict(error)) return;
                setConfirming('');
                void registration.refetch();
              },
              onSuccess: () => {
                setConfirming('');
                setReason('');
              },
            },
          );
        }}
      />
    </div>
  );
}
