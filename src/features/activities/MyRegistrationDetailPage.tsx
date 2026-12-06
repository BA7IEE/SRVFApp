import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { QrCode } from 'lucide-react';
import { isApiError } from '@/api/errors';
import { fmtDateTime, fmtRange } from '@/lib/format';
import { asText } from '@/lib/nullable';
import { REGISTRATION_STATUS, labelOf, toneOf } from '@/lib/labels';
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
  pass: '报名已通过。按时到场后扫描现场二维码签到。',
  waitlisted: '名额已满，你在候补队列中，有空位时会按顺序递补。',
  reject: '报名未通过。',
  cancelled: '报名已取消。',
};

function DetailSkeleton() {
  return (
    <div className="space-y-4 px-4 pt-4" aria-hidden>
      <Skeleton className="h-32 rounded-card" />
      <Skeleton className="h-48 rounded-card" />
    </div>
  );
}

export default function MyRegistrationDetailPage() {
  const { registrationId = '' } = useParams();
  const registration = useMyRegistration(registrationId);
  const activityId = registration.data?.activityId;
  const mine = useMyActivity(activityId);
  const detail = useActivityDetail(activityId);
  const terminated = useTerminatedCheckout(activityId, isApiError(detail.error) && detail.error.isNotFound);
  const cancel = useCancelMyRegistration();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState('');

  if (registration.isPending) {
    return (
      <div>
        <TopBar title="报名详情" back="/my/registrations" />
        <DetailSkeleton />
      </div>
    );
  }

  if (registration.isError || !registration.data) {
    const missing = isApiError(registration.error) && registration.error.isNotFound;
    return (
      <div>
        <TopBar title="报名详情" back="/my/registrations" />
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
  const activity = detail.data;
  const canFinishCheckout = terminated.isSuccess && !terminated.isFetching && !terminated.isError && terminated.data.sessions.length > 0;
  const canScan = (status === 'pass' && activity?.statusCode === 'published') || canFinishCheckout;
  const canReapply = REAPPLY.includes(status) && !!activity?.publicRegistrationOpen;
  const canCancel = CANCELLABLE.includes(status);
  const reviewNote = asText(record.reviewNote);
  const cancelReason = asText(record.cancelReason);

  return (
    <div>
      <TopBar title="报名详情" back="/my/registrations" />

      <div className="space-y-6 pt-4">
        <Section>
          <Card>
            <div className="flex items-start justify-between gap-3">
              <h2 className="text-lg font-semibold leading-snug text-ink">{mine.data?.title ?? '活动'}</h2>
              <StatusBadge tone={toneOf(REGISTRATION_STATUS, status)} size="md">
                {labelOf(REGISTRATION_STATUS, status)}
              </StatusBadge>
            </div>
            <p className="mt-2 text-sm text-ink-2">{STATUS_NOTE[status] ?? ''}</p>
            {status === 'waitlisted' && record.waitlistPosition != null && (
              <p className="mt-1 text-sm text-ink-2">当前候补第 {record.waitlistPosition} 位。</p>
            )}
            {mine.data && (
              <p className="mt-3 border-t border-hairline pt-3 text-sm text-ink-2 tabular">
                {fmtRange(mine.data.startAt, mine.data.endAt)} · {mine.data.location || '地点待定'}
              </p>
            )}

            {(canScan || canReapply) && (
              <div className="mt-3">
                {canScan && (
                  <ButtonLink
                    to={`/activities/${record.activityId}/scan`}
                    variant="primary"
                    block
                    icon={<QrCode size={18} />}
                  >
                    {canFinishCheckout ? '查看签退' : '扫码签到'}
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
            <div className="mt-3 flex gap-2 border-t border-hairline pt-3">
              <ButtonLink to={`/activities/${record.activityId}`} variant="secondary" block>
                查看活动
              </ButtonLink>
              {canCancel && (
                <Button variant="danger" block onClick={() => setConfirmOpen(true)}>
                  取消报名
                </Button>
              )}
            </div>
          </Card>
        </Section>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        title="取消这次报名？"
        description={
          <div className="space-y-3">
            <p>
              {status === 'pass'
                ? '取消后你的参与名额会被释放，需要重新报名并再次审核。'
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
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          cancel.mutate(
            { registrationId: record.id, cancelReason: reason.trim() || undefined },
            {
              onSuccess: () => {
                setConfirmOpen(false);
                setReason('');
              },
            },
          );
        }}
      />
    </div>
  );
}
