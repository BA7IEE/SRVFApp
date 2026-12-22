import { activityVisibilityLabel } from '@/lib/activity-visibility';
import { useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { QrCode, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { AppActivityDetailInvitationDto } from '@/api/generated/app/types';
import { isApiError } from '@/api/errors';
import { fmtDateTime, fmtDateTimeShort, fmtRange, fmtRelative } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { asNumber, asText } from '@/lib/nullable';
import { useOperationKey } from '@/lib/operation-key';
import { ActivityMarkdown, markdownBody } from './ActivityMarkdown';
import {
  ACTIVITY_PHASE,
  ALLOCATION_MODE,
  GENDER_REQUIREMENT,
  REGISTRATION_MODE,
  REGISTRATION_STATUS,
  activityStopLabel,
  activityTypeLabel,
  labelOf,
  toneOf,
} from '@/lib/labels';
import {
  Button,
  ButtonLink,
  Card,
  ConfirmDialog,
  ErrorState,
  HeroFigure,
  KeyValue,
  Meter,
  Section,
  Skeleton,
  StatusBadge,
  Tag,
  TopBar,
} from '@/ui';
import {
  useAcceptInvitation,
  useActivityDetail,
  useActivityFeedback,
  useDeclineInvitation,
  useMyActivity,
  useRegistrationInsurance,
  useTerminatedCheckout,
} from './api';
import { QualificationNotice } from './components/QualificationNotice';
import { SessionList } from './components/SessionList';
import { directInvitationPreferences } from './invitation-scope';
import { activityListReturnPath } from './navigation';

const REAPPLY_STATUSES = ['pending', 'waitlisted', 'cancelled', 'reject'];

function DetailSkeleton() {
  return (
    <div className="space-y-4 px-4 pt-4" aria-hidden>
      <Skeleton className="h-6 w-2/3" />
      <Skeleton className="h-36 rounded-card" />
      <Skeleton className="h-24 rounded-card" />
      <Skeleton className="h-40 rounded-card" />
    </div>
  );
}

function FeedbackEntry({
  activityId,
  canSubmit,
  windowClosesAt,
  rating,
  eligibilityCorrected,
  now,
}: {
  activityId: string;
  canSubmit: boolean;
  windowClosesAt: string;
  rating: number | null;
  eligibilityCorrected: boolean;
  now: Date;
}) {
  const windowClosed = !canSubmit && Date.parse(windowClosesAt) < now.getTime();
  const action = canSubmit ? (rating !== null ? '修改评价' : '评价这次活动') : '查看评价';
  return (
    <Section title="收尾">
      <Card>
        <p className="text-sm text-ink-2">
          {windowClosed
            ? `评价窗口已于 ${fmtDateTime(windowClosesAt)} 关闭。`
            : `评价窗口开放到 ${fmtDateTime(windowClosesAt)}。`}
          {rating !== null && ` 你给出的评分是 ${rating} 分。`}
        </p>
        {eligibilityCorrected && (
          <p className="mt-2 text-sm text-ink-2">结算更正后，你已不具备评价资格。</p>
        )}
        <ButtonLink to={`/my/activities/${activityId}/feedback`} variant="secondary" block className="mt-3">
          {action}
        </ButtonLink>
      </Card>
    </Section>
  );
}

export default function ActivityDetailPage() {
  const location = useLocation();
  const activityListReturnTo = activityListReturnPath(location.state);
  const { activityId = '' } = useParams();
  const navigate = useNavigate();
  const now = useNow(60_000);
  const detail = useActivityDetail(activityId);
  const terminated = useTerminatedCheckout(activityId, isApiError(detail.error) && detail.error.isNotFound);
  const mine = useMyActivity(activityId);
  const activity = detail.data;
  const activityBody = markdownBody(activity?.content);
  const insurance = useRegistrationInsurance(activityId, !!activity?.requiresInsurance);
  const feedback = useActivityFeedback(activityId, mine.data?.statusCode === 'completed');
  const accept = useAcceptInvitation();
  const decline = useDeclineInvitation();
  const acceptKey = useOperationKey();
  const declineKey = useOperationKey();
  const [declining, setDeclining] = useState<AppActivityDetailInvitationDto | null>(null);

  const myStatus = mine.data?.myRegistrationStatusCode;
  const existingFeedback = feedback.data?.feedback ?? null;
  const pendingInvitations = (activity?.myInvitations ?? []).filter(
    (invitation) => invitation.status === 'pending' && Date.parse(invitation.expiresAt) > now.getTime(),
  );

  const handleAccept = (invitation: AppActivityDetailInvitationDto) => {
    if (!activity) return;
    const needsForm = activity.registrationForm?.fields.some((field) => field.required) ?? false;
    const session = invitation.sessionId
      ? activity.sessions.find((item) => item.id === invitation.sessionId)
      : undefined;
    const position = invitation.positionId
      ? session?.positions.find((item) => item.id === invitation.positionId)
      : undefined;
    const hasPositions = activity.sessions.some((item) => item.positions.length > 0);
    const validScope = (!invitation.sessionId || !!session) && (!invitation.positionId || !!position);
    const direct = validScope && !needsForm && (!hasPositions || (!!session && !!position));
    if (!direct) {
      // 有必填表单或需要自己挑岗位：到报名页按邀请范围填完再提交。
      navigate(
        `/activities/${activityId}/register?invitation=${encodeURIComponent(invitation.invitationId)}`,
      );
      return;
    }
    const preferences = directInvitationPreferences(activity.sessions, invitation);
    accept.mutate(
      {
        invitationId: invitation.invitationId,
        body: {
          operationKey: acceptKey.key,
          formVersion: activity.formVersion ?? null,
          answers: [],
          preferences,
        },
      },
      { onSuccess: (receipt) => navigate(`/my/registrations/${receipt.registrationId}`) },
    );
  };

  // 负责人可从另一台设备终止活动。重新进入时，等本次读取后再显示现场操作。
  if (
    detail.isPending ||
    (detail.isFetching && !detail.isFetchedAfterMount) ||
    (mine.isFetching && !mine.isFetchedAfterMount && mine.data)
  ) {
    return (
      <div>
        <TopBar title="活动详情" back={() => navigate(activityListReturnTo, { replace: true })} />
        <DetailSkeleton />
      </div>
    );
  }

  if (detail.isError || !activity) {
    const gone = isApiError(detail.error) && detail.error.isNotFound;
    const row = mine.data;
    if (gone && row) {
      const cancelled = row.statusCode === 'cancelled';
      const stopLabel = activityStopLabel(row.statusCode);
      return (
        <div>
          <TopBar title="活动详情" back={() => navigate(activityListReturnTo, { replace: true })} />
          <div className="space-y-6 pt-4">
            <Section>
              <Card>
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-lg font-semibold text-ink">{row.title}</h2>
                  <StatusBadge tone={stopLabel ? 'neutral' : toneOf(REGISTRATION_STATUS, row.myRegistrationStatusCode)}>
                    {stopLabel && '原报名'}
                    {labelOf(REGISTRATION_STATUS, row.myRegistrationStatusCode)}
                  </StatusBadge>
                </div>
                <p className="mt-2 text-sm text-ink-2 tabular">{fmtRange(row.startAt, row.endAt)}</p>
                <p className="mt-1 text-sm text-ink-2">{row.location}</p>
                <p className="mt-3 text-sm text-ink-2">{stopLabel ?? '活动已结束或已下线，详情不再展示。'}</p>
                {!cancelled && terminated.isSuccess && !terminated.isFetching && !terminated.isError && terminated.data.sessions.length > 0 && (
                  <ButtonLink to={`/activities/${activityId}/scan`} variant="primary" block className="mt-3">查看签退</ButtonLink>
                )}
                <ButtonLink
                  to={`/my/registrations/${row.myRegistrationId}`}
                  variant="secondary"
                  block
                  className="mt-3"
                >
                  查看报名
                </ButtonLink>
              </Card>
            </Section>
            {!cancelled && feedback.data && (feedback.data.canSubmit || existingFeedback) && (
              <FeedbackEntry
                activityId={activityId}
                canSubmit={feedback.data.canSubmit}
                windowClosesAt={feedback.data.windowClosesAt}
                rating={existingFeedback?.rating ?? null}
                eligibilityCorrected={existingFeedback?.eligibilityCorrected ?? false}
                now={now}
              />
            )}
          </div>
        </div>
      );
    }
    return (
      <div>
        <TopBar title="活动详情" back={() => navigate(activityListReturnTo, { replace: true })} />
        <ErrorState
          title={gone ? '活动不存在或已下线' : '加载失败'}
          description={gone ? '这个活动可能已取消、已结束，或你没有查看权限。' : undefined}
          error={gone ? undefined : detail.error}
          onRetry={gone ? undefined : () => void detail.refetch()}
          className="pt-16"
        />
        {gone && (
          <div className="flex justify-center">
            <ButtonLink to="/activities" variant="secondary">
              回到活动列表
            </ButtonLink>
          </div>
        )}
      </div>
    );
  }

  const capacity = asNumber(activity.capacity);
  const deadline = asText(activity.registrationDeadline);
  const gender = activity.genderRequirementCode;
  const registrationMode = asText(activity.registrationMode);
  const canScan = myStatus === 'pass';
  const blockedByRule = activity.qualification.resultCode === 'fail';
  const canRegister =
    !blockedByRule && activity.publicRegistrationOpen && (!myStatus || REAPPLY_STATUSES.includes(myStatus));
  const registerLabel =
    myStatus === 'pending' || myStatus === 'waitlisted' ? '修改报名' : myStatus ? '重新报名' : '报名';
  const remaining = capacity === null ? null : Math.max(0, capacity - activity.passCount);

  return (
    <div>
      <TopBar title="活动详情" back={() => navigate(activityListReturnTo, { replace: true })} />

      <div className="space-y-6 pt-4">
        <Section>
          {asText(activity.coverImageUrl) && (
            <img
              src={asText(activity.coverImageUrl) ?? undefined}
              alt="活动封面"
              className="mb-3 aspect-[16/9] w-full rounded-card object-cover"
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={toneOf(ACTIVITY_PHASE, activity.phase)}>
              {labelOf(ACTIVITY_PHASE, activity.phase)}
            </StatusBadge>
            <Tag>{activityTypeLabel(activity.activityTypeCode)}</Tag>
            <Tag>{labelOf(ALLOCATION_MODE, activity.allocationMode)}</Tag>
          </div>
          <h2 className="mt-2.5 text-xl font-semibold leading-snug tracking-tight text-ink">
            {activity.title}
          </h2>
        </Section>

        <Section title="基本信息">
          <Card>
            <KeyValue
              items={[
                {
                  label: '时间',
                  value: <span className="tabular">{fmtRange(activity.startAt, activity.endAt)}</span>,
                },
                {
                  label: activity.isOnline ? '线上参与方式' : '地点',
                  value: activity.location || '地点待定',
                },
                ...(activity.location && activity.locationSupplement
                  ? [{ label: '具体集合点', value: activity.locationSupplement }]
                  : []),
                { label: '活动可见范围', value: activityVisibilityLabel(activity.visibilityCode) },
              ]}
            />
            {asText(activity.description) && (
              <p className="mt-3 border-t border-hairline pt-3 text-base leading-relaxed whitespace-pre-line text-ink">
                {asText(activity.description)}
              </p>
            )}
            {activityBody && (
              <details className="mt-2 border-t border-hairline">
                <summary className="min-h-11 cursor-pointer py-3 font-medium">详情正文</summary>
                <ActivityMarkdown body={activityBody} />
              </details>
            )}
          </Card>
        </Section>

        <Section title="报名">
          <Card>
            <HeroFigure
              label={remaining === null ? '已通过报名' : '剩余名额'}
              value={remaining ?? activity.passCount}
              unit="人"
              caption={
                capacity === null ? '本活动不限名额' : `名额 ${capacity} 人，已通过 ${activity.passCount} 人`
              }
            />
            {capacity !== null && (
              <Meter
                value={activity.passCount}
                max={capacity}
                tone={remaining === 0 ? 'warn' : 'navy'}
                label="名额占用"
                valueLabel={`${activity.passCount} / ${capacity}`}
                className="mt-3"
              />
            )}
            <KeyValue className="mt-4 border-t border-hairline"
              items={[
                {
                  label: '报名截止',
                  value: deadline ? (
                    <span className="tabular">
                      {fmtDateTimeShort(deadline)}
                      <span className="ml-1.5 text-sm text-ink-2">{fmtRelative(deadline)}</span>
                    </span>
                  ) : (
                    '活动结束前'
                  ),
                },
                {
                  label: '报名方式',
                  value: registrationMode ? labelOf(REGISTRATION_MODE, registrationMode) : '—',
                },
                ...(gender && gender !== 'any'
                  ? [{ label: '性别限制', value: labelOf(GENDER_REQUIREMENT, gender) }]
                  : []),
              ]}
            />
            {asText(activity.registrationNotes) && (
              <div className="mt-3 border-t border-hairline pt-3">
                <p className="text-sm font-medium text-ink-2">报名说明</p>
                <p className="mt-1 text-base leading-relaxed whitespace-pre-line text-ink">{asText(activity.registrationNotes)}</p>
              </div>
            )}
            <div className="mt-3 border-t border-hairline pt-3">
            {myStatus ? (
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm text-ink-2">我的报名</p>
                  <div className="mt-1.5">
                    <StatusBadge tone={toneOf(REGISTRATION_STATUS, myStatus)} size="md">
                      {labelOf(REGISTRATION_STATUS, myStatus)}
                    </StatusBadge>
                  </div>
                </div>
                {mine.data && (
                  <ButtonLink
                    to={`/my/registrations/${mine.data.myRegistrationId}`}
                    variant="secondary"
                    size="sm"
                  >
                    查看报名
                  </ButtonLink>
                )}
              </div>
            ) : (
              <p className="text-sm text-ink-2">你还没有报名这个活动。</p>
            )}
            {canRegister && (
              <ButtonLink
                to={`/activities/${activityId}/register`}
                variant="primary"
                block
                className="mt-3"
              >
                {registerLabel}
              </ButtonLink>
            )}
            {blockedByRule && (!canScan || pendingInvitations.length > 0) && <QualificationNotice qualification={activity.qualification} compact />}
            {!blockedByRule && !canScan && !canRegister && !myStatus && (
              <p className="mt-2 text-sm text-ink-2">
                {activity.publicRegistrationOpen ? '当前不能报名。' : '你暂时不能自助报名，请核对报名条件或查看邀请。'}
              </p>
            )}
            </div>
          </Card>
        {pendingInvitations.length > 0 && (
          <div className="mt-3"><h3 className="mb-2 font-medium text-ink">我的邀请</h3>
            <div className="space-y-2.5">
              {pendingInvitations.map((invitation) => (
                <Card key={invitation.invitationId}>
                  <p className="text-sm text-ink">
                    {invitation.scope === 'activity'
                      ? '你被邀请参加这个活动。'
                      : invitation.scope === 'session'
                        ? '你被邀请参加其中一个场次。'
                        : '你被邀请担任其中一个岗位。'}
                  </p>
                  <p className="mt-1 text-sm text-ink-2">
                    邀请有效期到 {fmtDateTime(invitation.expiresAt)}。
                  </p>
                  <div className="mt-3 flex gap-2">
                    <Button
                      variant="secondary"
                      block
                      loading={accept.isPending}
                      disabled={blockedByRule}
                      onClick={() => handleAccept(invitation)}
                    >
                      接受邀请
                    </Button>
                    <Button variant="ghost" block onClick={() => setDeclining(invitation)}>
                      谢绝
                    </Button>
                  </div>
                </Card>
              ))}
            </div>
          </div>
        )}

        {(activity.qualification.resultCode === 'warn' || activity.requiresInsurance) && (
          <div className="mt-3"><h3 className="mb-2 font-medium text-ink">资格与保险</h3>
            <div className="space-y-2.5">
              {!blockedByRule && <QualificationNotice qualification={activity.qualification} compact />}
              {activity.requiresInsurance && insurance.data && (
                <div
                  className={`flex gap-2 rounded-control px-3 py-2.5 text-sm ${
                    insurance.data.eligible ? 'bg-ok-tint text-ok-ink' : 'bg-warn-tint text-warn-ink'
                  }`}
                >
                  {insurance.data.eligible ? (
                    <ShieldCheck aria-hidden size={16} className="mt-0.5 shrink-0" />
                  ) : (
                    <ShieldAlert aria-hidden size={16} className="mt-0.5 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className="font-medium">
                      {insurance.data.eligible ? '保险已覆盖活动日期' : '需要覆盖活动日期的有效保险'}
                    </p>
                    {!insurance.data.eligible && (
                      <>
                        <p className="mt-1">当前保险不符合本次活动要求，请核对保障日期和审核状态。</p>
                        <ButtonLink to="/my/insurances" state={{ returnTo: location.pathname + location.search }} variant="ghost" size="sm" className="mt-1 -ml-3">
                          去我的保险
                        </ButtonLink>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {activity.sessions.length > 0 && (
          <div className="mt-3"><h3 className="mb-2 font-medium text-ink">场次与岗位</h3>
            <SessionList sessions={activity.sessions} shown={blockedByRule && canScan && !pendingInvitations.length ? undefined : activity.qualification} />
          </div>
        )}

        </Section>
        <Section title="签到与考勤">
          {canScan ? (
            <Card>
              <ButtonLink
                to={`/activities/${activityId}/scan`}
                state={{ activityListReturnTo }}
                variant="primary"
                block
                className="mt-3"
                icon={<QrCode size={18} />}
              >
                扫码考勤
              </ButtonLink>
            </Card>
          ) : (
            <Card><p className="text-sm text-ink-2">录取后，可在这里查看打卡安排。</p></Card>
          )}
        </Section>

        {feedback.data && (feedback.data.canSubmit || existingFeedback) ? (
          <FeedbackEntry
            activityId={activityId}
            canSubmit={feedback.data.canSubmit}
            windowClosesAt={feedback.data.windowClosesAt}
            rating={existingFeedback?.rating ?? null}
            eligibilityCorrected={existingFeedback?.eligibilityCorrected ?? false}
            now={now}
          />
        ) : (
          <Section title="收尾">
            <Card>
              {feedback.isError ? (
                <ErrorState title="暂时无法查看评价" error={feedback.error} onRetry={() => void feedback.refetch()} />
              ) : (
                <p className="text-sm text-ink-2">{feedback.isFetching ? '正在查看评价…' : '有可以填写的活动评价时，会显示在这里。'}</p>
              )}
            </Card>
          </Section>
        )}
      </div>

      <ConfirmDialog
        open={!!declining}
        title="谢绝这次邀请？"
        description="谢绝后邀请立即失效，如果之后想参加，需要请活动负责人重新邀请。"
        confirmLabel="谢绝邀请"
        cancelLabel="保留邀请"
        danger
        loading={decline.isPending}
        onCancel={() => setDeclining(null)}
        onConfirm={() => {
          if (!declining) return;
          decline.mutate(
            { invitationId: declining.invitationId, body: { operationKey: declineKey.key } },
            { onSuccess: () => setDeclining(null) },
          );
        }}
      />
    </div>
  );
}
