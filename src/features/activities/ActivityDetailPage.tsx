import { ActivityLink } from './ActivityLink';
import { ActivityEntry } from '@/features/manage/ActivityEntry';
import { EffectiveAction } from '@/features/manage/EffectiveAction';
import { activityVisibilityLabel } from '@/lib/activity-visibility';
import { useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ChevronDown, Eye, MapPin, QrCode, ShieldAlert, ShieldCheck } from 'lucide-react';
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
import { ActivityFacts } from './components/ActivityFacts';
import { activityListReturnPath } from './navigation';

const REAPPLY_STATUSES = ['pending', 'waitlisted', 'cancelled', 'reject'];

function DetailSkeleton() {
  return (
    <div className="space-y-4 px-4 pt-4" aria-hidden>
      <Skeleton className="h-7 w-3/4" />
      <Skeleton className="h-36 rounded-card" />
      <Skeleton className="h-28 rounded-card" />
      <Skeleton className="h-44 rounded-card" />
    </div>
  );
}

function FeedbackEntry({ activityId, now }: { activityId: string; now: Date }) {
  const feedback = useActivityFeedback(activityId);
  if (!feedback.data) {
    return (
      <Section title="活动评价">
        <Card>
          {feedback.isError ? (
            <ErrorState title="暂时无法查看评价" error={feedback.error} onRetry={() => void feedback.refetch()} />
          ) : (
            <p className="text-sm text-ink-2">正在查看评价…</p>
          )}
        </Card>
      </Section>
    );
  }
  const { canSubmit, windowClosesAt, feedback: existing } = feedback.data;
  if (!canSubmit && !existing) return null;
  const rating = existing?.rating ?? null;
  const windowClosed = !canSubmit && Date.parse(windowClosesAt) < now.getTime();
  const action = canSubmit ? (rating !== null ? '修改评价' : '评价这次活动') : '查看评价';
  return (
    <Section title="活动评价">
      <Card>
        <p className="text-sm text-ink-2">
          {windowClosed
            ? `评价窗口已于 ${fmtDateTime(windowClosesAt)} 关闭。`
            : `评价窗口开放到 ${fmtDateTime(windowClosesAt)}。`}
          {rating !== null && ` 你给出的评分是 ${rating} 分。`}
        </p>
        {existing?.eligibilityCorrected && (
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
  const accept = useAcceptInvitation();
  const decline = useDeclineInvitation();
  const acceptKey = useOperationKey();
  const declineKey = useOperationKey();
  const [declining, setDeclining] = useState<AppActivityDetailInvitationDto | null>(null);

  const myStatus = mine.data?.myRegistrationStatusCode;
  const feedbackEntry =
    mine.data?.statusCode === 'completed' ? <FeedbackEntry activityId={activityId} now={now} /> : null;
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
      navigate(
        `/activities/${activityId}/register?invitation=${encodeURIComponent(invitation.invitationId)}`,
        { state: { activityListReturnTo } },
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
          <ActivityEntry activityId={activityId} />
          <div className="space-y-4 pt-4">
            <Section>
              <Card>
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-lg font-bold text-ink">{row.title}</h2>
                  <StatusBadge tone={stopLabel ? 'neutral' : toneOf(REGISTRATION_STATUS, row.myRegistrationStatusCode)}>
                    {stopLabel && '原报名'}
                    {labelOf(REGISTRATION_STATUS, row.myRegistrationStatusCode)}
                  </StatusBadge>
                </div>
                <p className="mt-2 text-sm text-ink-2 tabular">{fmtRange(row.startAt, row.endAt)}</p>
                <p className="mt-1 text-sm text-ink-2">{row.location}</p>
                <p className="mt-3 rounded-control bg-surface-2 px-3 py-2 text-sm text-ink-2">
                  {stopLabel ?? '活动已结束或已下线，详情不再展示。'}
                </p>
                {!cancelled &&
                  terminated.isSuccess &&
                  !terminated.isFetching &&
                  !terminated.isError &&
                  terminated.data.sessions.length > 0 && (
                    <ButtonLink to={`/activities/${activityId}/scan`} variant="primary" block className="mt-3">
                      查看签退
                    </ButtonLink>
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
            {feedbackEntry}
          </div>
        </div>
      );
    }
    return (
      <div>
        <TopBar title="活动详情" back={() => navigate(activityListReturnTo, { replace: true })} />
        <ActivityEntry activityId={activityId} />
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
  const coverUrl = asText(activity.coverImageUrl);
  const canScan = myStatus === 'pass';
  const blockedByRule = activity.qualification.resultCode === 'fail';
  const canRegister =
    !blockedByRule && activity.publicRegistrationOpen && (!myStatus || REAPPLY_STATUSES.includes(myStatus));
  const registerLabel =
    myStatus === 'pending' || myStatus === 'waitlisted' ? '修改报名' : myStatus ? '重新报名' : '报名';
  const remaining = capacity === null ? null : Math.max(0, capacity - activity.passCount);

  return (
    <div className="animate-rise">
      <TopBar title="活动详情" back={() => navigate(activityListReturnTo, { replace: true })} />

      <ActivityEntry activityId={activityId} />

      <div className="space-y-4 pt-3.5">
        {/* 活动主体头图与核心概览卡 */}
        <Section>
          <Card flush className="overflow-hidden">
            {coverUrl && (
              <img
                src={coverUrl}
                alt="活动封面"
                className="aspect-[16/9] w-full object-cover"
              />
            )}
            <div className="p-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone={toneOf(ACTIVITY_PHASE, activity.phase)}>
                  {labelOf(ACTIVITY_PHASE, activity.phase)}
                </StatusBadge>
                <Tag>{activityTypeLabel(activity.activityTypeCode)}</Tag>
                <Tag>{labelOf(ALLOCATION_MODE, activity.allocationMode)}</Tag>
              </div>
              <h2 className="mt-2.5 text-xl font-bold leading-snug tracking-tight text-ink wrap-anywhere">
                {activity.title}
              </h2>
              <div className="mt-3 rounded-[14px] bg-surface-2/85 p-3 ring-1 ring-inset ring-hairline">
                <ActivityFacts
                  startAt={activity.startAt}
                  endAt={activity.endAt}
                  location={activity.isOnline ? `线上参与方式 ${activity.location || '地点待定'}` : activity.location}
                />
                {activity.location && activity.locationSupplement && (
                  <p className="mt-2 flex items-start gap-2 border-t border-hairline pt-2 text-sm text-ink wrap-anywhere">
                    <MapPin aria-hidden size={14} className="mt-0.5 shrink-0 text-navy" />
                    <span>具体集合点 {activity.locationSupplement}</span>
                  </p>
                )}
              </div>
              {activity.id === activityId && !detail.isFetching && (
                <ActivityLink key={activityId} activityId={activityId} visibility={activity.visibilityCode} />
              )}
            </div>
          </Card>
        </Section>

        <div className="px-4">
          <EffectiveAction key={`effective-${activityId}`} id={activityId} />
        </div>

        {/* 报名名额、本人报名状态与核心行动卡 */}
        <Section>
          <Card>
            <div className="pb-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <h3 className="text-base font-semibold text-ink">
                  {remaining === null ? '已通过报名' : '剩余名额'}{' '}
                  <strong className="text-lg font-bold text-navy tabular">{remaining ?? activity.passCount}</strong> 人
                </h3>
                <span className="text-xs text-ink-2 tabular">
                  {capacity === null ? '本活动不限名额' : `名额 ${capacity} 人，已通过 ${activity.passCount} 人`}
                </span>
              </div>
              {capacity !== null && (
                <Meter
                  className="mt-2"
                  value={activity.passCount}
                  max={capacity}
                  size="sm"
                  tone={remaining === 0 ? 'warn' : 'brand'}
                />
              )}
            </div>

            <KeyValue
              className="border-t border-hairline"
              items={[
                {
                  label: '报名截止',
                  value: deadline ? (
                    <span className="tabular">
                      {fmtDateTimeShort(deadline)}
                      <span className="ml-1.5 inline-block text-xs font-normal text-ink-2">
                        {fmtRelative(deadline)}
                      </span>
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
              <div className="mt-3 rounded-[12px] bg-surface-2 p-3">
                <p className="text-xs font-semibold text-ink-2">报名说明</p>
                <p className="mt-1 text-sm leading-relaxed whitespace-pre-line text-ink">
                  {asText(activity.registrationNotes)}
                </p>
              </div>
            )}

            <div className="mt-3 border-t border-hairline pt-3">
              {myStatus ? (
                <div className="flex items-center justify-between gap-3 rounded-[14px] bg-surface-2/90 px-3.5 py-2.5 ring-1 ring-inset ring-hairline">
                  <div className="min-w-0">
                    <p className="text-xs text-ink-2">我的报名</p>
                    <div className="mt-1">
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
              ) : canRegister ? (
                <p className="text-sm text-ink-2">你还没有报名这个活动。</p>
              ) : null}

              {canRegister && (
                <ButtonLink
                  to={`/activities/${activityId}/register`}
                  state={{ activityListReturnTo }}
                  variant="primary"
                  size="lg"
                  block
                  className="mt-3"
                >
                  {registerLabel}
                </ButtonLink>
              )}

              {canScan && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-brand/20 bg-brand-tint/60 p-3">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">签到与考勤</h3>
                    <p className="text-xs text-ink-2">到场后可扫码记录出勤</p>
                  </div>
                  <ButtonLink
                    to={`/activities/${activityId}/scan`}
                    state={{ activityListReturnTo }}
                    icon={<QrCode size={18} />}
                  >
                    扫码考勤
                  </ButtonLink>
                </div>
              )}

              {blockedByRule && (!canScan || pendingInvitations.length > 0) && (
                <QualificationNotice qualification={activity.qualification} compact className="mt-3" />
              )}

              {!blockedByRule && !canScan && !canRegister && !myStatus && (
                <p className="mt-2 text-sm text-ink-2">
                  {activity.publicRegistrationOpen ? '当前不能报名。' : '你暂时不能自助报名，请核对报名条件或查看邀请。'}
                </p>
              )}
            </div>
          </Card>

          {pendingInvitations.length > 0 && (
            <div className="mt-4">
              <h3 className="mb-2.5 text-base font-semibold text-ink">我的邀请</h3>
              <div className="space-y-2.5">
                {pendingInvitations.map((invitation) => (
                  <Card key={invitation.invitationId} className="border-brand/25">
                    <p className="text-sm font-medium text-ink">
                      {invitation.scope === 'activity'
                        ? '你被邀请参加这个活动。'
                        : invitation.scope === 'session'
                          ? '你被邀请参加其中一个场次。'
                          : '你被邀请担任其中一个岗位。'}
                    </p>
                    <p className="mt-1 text-xs text-ink-2">
                      邀请有效期到 {fmtDateTime(invitation.expiresAt)}。
                    </p>
                    <div className="mt-3 flex gap-2">
                      <Button
                        variant="primary"
                        block
                        loading={accept.isPending}
                        disabled={blockedByRule}
                        onClick={() => handleAccept(invitation)}
                      >
                        接受邀请
                      </Button>
                      <Button variant="secondary" block onClick={() => setDeclining(invitation)}>
                        谢绝
                      </Button>
                    </div>
                  </Card>
                ))}
              </div>
            </div>
          )}

          {(activity.qualification.resultCode === 'warn' || activity.requiresInsurance) && (
            <div className="mt-4">
              <h3 className="mb-2.5 text-base font-semibold text-ink">资格与保险</h3>
              <div className="space-y-2.5">
                {!blockedByRule && <QualificationNotice qualification={activity.qualification} compact />}
                {activity.requiresInsurance && insurance.data && (
                  <div
                    className={`flex gap-2.5 rounded-[14px] px-3.5 py-3 text-sm ${
                      insurance.data.eligible ? 'bg-ok-tint text-ok-ink' : 'bg-warn-tint text-warn-ink'
                    }`}
                  >
                    {insurance.data.eligible ? (
                      <ShieldCheck aria-hidden size={17} className="mt-0.5 shrink-0" />
                    ) : (
                      <ShieldAlert aria-hidden size={17} className="mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="font-semibold">
                        {insurance.data.eligible ? '保险已覆盖活动日期' : '需要覆盖活动日期的有效保险'}
                      </p>
                      {!insurance.data.eligible && (
                        <>
                          <p className="mt-1 text-xs leading-relaxed">
                            当前保险不符合本次活动要求，请核对保障日期和审核状态。
                          </p>
                          <ButtonLink
                            to="/my/insurances"
                            state={{ returnTo: location.pathname + location.search }}
                            variant="secondary"
                            size="sm"
                            className="mt-2"
                          >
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
            <div className="mt-4">
              <h3 className="mb-2.5 text-base font-semibold text-ink">场次与岗位</h3>
              <SessionList
                sessions={activity.sessions}
                shown={blockedByRule && canScan && !pendingInvitations.length ? undefined : activity.qualification}
              />
            </div>
          )}
        </Section>

        <Section title="活动说明">
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 text-xs text-ink-2">
              <span className="inline-flex items-center gap-1.5">
                <Eye aria-hidden size={14} className="text-ink-3" />
                活动可见范围 {activityVisibilityLabel(activity.visibilityCode)}
              </span>
            </div>
            {asText(activity.description) && (
              <p className="border-t border-hairline pt-3 text-base leading-relaxed whitespace-pre-line text-ink">
                {asText(activity.description)}
              </p>
            )}
            {activityBody && (
              <details className="group mt-3 border-t border-hairline pt-1">
                <summary className="disclosure-summary flex min-h-11 cursor-pointer list-none items-center justify-between py-2 text-sm font-semibold text-navy">
                  <span>详情正文</span>
                  <ChevronDown
                    aria-hidden
                    size={17}
                    className="transition-transform duration-200 group-open:rotate-180"
                  />
                </summary>
                <div className="pt-2">
                  <ActivityMarkdown body={activityBody} />
                </div>
              </details>
            )}
            {!canScan && (
              <div className="mt-3 rounded-[12px] bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
                <h3 className="text-xs font-semibold text-ink">签到与考勤</h3>
                <p className="mt-0.5 text-xs">录取后，可在这里查看打卡安排。</p>
              </div>
            )}
          </Card>
        </Section>

        {feedbackEntry}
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
