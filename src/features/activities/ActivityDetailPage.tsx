import { allowsSelfRegistration, registrationStop } from './registration-access';
import { ActivityEntry } from '@/features/manage/ActivityEntry';
import { EffectiveAction } from '@/features/manage/EffectiveAction';
import { activityVisibilityLabel } from '@/lib/activity-visibility';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Building2, ChevronDown, Eye, MapPin, QrCode, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { AppActivityDetailDto, AppActivityDetailInvitationDto } from '@/api/generated/app/types';
import { type InfiniteData, skipToken, useIsMutating, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { useAppMutation } from '@/lib/query';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { withRequestIdentity } from '@/api/transport';
import { useMe, useSession } from '@/auth/session';
import { ApiError, errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import { fmtDateTime, fmtRange } from '@/lib/format';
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
  toast,
} from '@/ui';
import {
  activityKeys,
  useActivityDetail,
  useActivityFeedback,
  useMyActivity,
  useRegistrationInsurance,
  useTerminatedCheckout,
} from './api';
import { QualificationNotice } from './components/QualificationNotice';
import { SessionList } from './components/SessionList';
import { directInvitationPreferences, invitationSessions } from './invitation-scope';
import { ActivityFacts } from './components/ActivityFacts';
import { RegistrationDeadlineText } from './components/RegistrationDeadline';
import { activityListReturnPath } from './navigation';

const REAPPLY_STATUSES = ['pending', 'waitlisted', 'cancelled', 'reject'];

function acceptsDirectly(activity: AppActivityDetailDto, invitation: AppActivityDetailInvitationDto) {
  const needsForm =
    activity.registrationForm?.fields.some((field) => field.required || field.typeCode === 'file') ?? false;
  const session = invitation.sessionId
    ? activity.sessions.find((item) => item.id === invitation.sessionId)
    : undefined;
  const position = invitation.positionId
    ? session?.positions.find((item) => item.id === invitation.positionId)
    : undefined;
  const hasPositions = activity.sessions.some((item) => item.positions.length > 0);
  const validScope = (!invitation.sessionId || !!session) && (!invitation.positionId || !!position);
  return validScope && !needsForm && (!hasPositions || (!!session && !!position));
}

function ActivityDocumentTitle() {
  useEffect(() => {
    const original = document.title;
    document.title = '活动详情 · SRVF 队员端';
    return () => {
      document.title = original;
    };
  }, []);
  return null;
}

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

function FeedbackEntry({ activityId, now }: { activityId: string; now: Date }) {
  const feedback = useActivityFeedback(activityId);
  if (!feedback.data) {
    return (
      <Section title="活动评价">
        <Card>
          {feedback.isError ? (
            <ErrorState
              title="暂时无法查看评价"
              error={feedback.error}
              onRetry={() => void feedback.refetch()}
            />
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

type Decision = {
  invitation: AppActivityDetailInvitationDto;
  action: 'accept' | 'decline';
  operationKey: string;
};

type DecisionRecord = { id: string; unknown: boolean };
type InvitationResult = { id: string; kind: 'expired'; at: number } | { id: string; kind: 'declined' };

function invitationTarget(activity: AppActivityDetailDto, invitation: AppActivityDetailInvitationDto) {
  if (invitation.scope === 'activity') return '整个活动';
  const session = activity.sessions.find((item) => item.id === invitation.sessionId);
  if (invitation.scope === 'session') return session?.name;
  const position = session?.positions.find((item) => item.id === invitation.positionId);
  return session && position ? `${session.name} · ${position.name}` : undefined;
}

function InvitationActions({
  activity,
  invitations,
  summary,
  renderCard,
  blocked,
  activityListReturnTo,
  onResult,
  onStop,
}: {
  activity: AppActivityDetailDto;
  invitations: AppActivityDetailInvitationDto[];
  summary: (
    invitation: AppActivityDetailInvitationDto,
    unresolved: DecisionRecord[],
    titleOnly?: boolean,
  ) => React.ReactNode;
  renderCard: (unresolved: DecisionRecord[], verification: React.ReactNode) => React.ReactNode;
  blocked: boolean;
  activityListReturnTo: string;
  onResult: (result?: InvitationResult) => void;
  onStop: (at: number) => void;
}) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const me = useMe();
  const version = authBridge.getIdentityVersion();
  const current = () => {
    const { status, me: user } = useSession.getState();
    return (
      status === 'authenticated' &&
      !!me?.memberId &&
      version === authBridge.getIdentityVersion() &&
      me.memberId === user?.memberId &&
      me.userId === user.userId
    );
  };
  const [declining, setDeclining] = useState<AppActivityDetailInvitationDto | null>(null);
  // 同一身份、活动一次只能办一份。离页再进仍看得到未决请求，操作键只属于这次决定。
  const key = ['detail-invitation', version, me?.userId, me?.memberId, activity.id] as const;
  const pending = useIsMutating({ mutationKey: key }) > 0;
  const { data: records } = useQuery<DecisionRecord[]>({
    queryKey: key,
    queryFn: skipToken,
    gcTime: Infinity,
  });
  const [checked, setChecked] = useState<DecisionRecord[]>();
  const unresolved =
    records?.filter((record) => invitations.some((item) => item.invitationId === record.id)) ?? [];
  // 每一笔独立保留。新结果、换页或身份变化后，不沿用上一次核对。
  const remember = (id: string, unknown: boolean) => {
    client.setQueryData<DecisionRecord[]>(key, (old = []) => [
      ...old.filter((item) => item.id !== id),
      { id, unknown },
    ]);
  };
  const verify = async () => {
    const detailKey = activityKeys.detail(activity.id);
    await refresh();
    const state = client.getQueryState(detailKey);
    if (
      current() &&
      records === client.getQueryData(key) &&
      state?.status === 'success' &&
      state.fetchStatus === 'idle'
    ) {
      setChecked(records);
    }
  };
  const refresh = () => client.invalidateQueries({ queryKey: activityKeys.all });
  const operation = useOperationKey();
  const decision = useAppMutation<string | null, Decision>({
    showErrorToast: false,
    mutationKey: key,
    networkMode: 'always',
    retry: false,
    mutationFn: async ({ invitation, action, operationKey }) => {
      if (!current()) throw new IdentityChangedError();
      const id = invitation.invitationId;
      if (action === 'decline') {
        const { data } = await withRequestIdentity(current, () =>
          api.app.AppMyActivityInvitationsControllerDecline(id, { operationKey }),
        );
        if (
          !data ||
          data.status !== 'declined' ||
          data.invitationId !== id ||
          data.activityId !== activity.id ||
          data.memberId !== me?.memberId
        ) {
          throw new ApiError({ method: 'POST', status: 200, code: -2, message: '邀请处理结果尚未确认' });
        }
        return null;
      }
      const receipt = await withRequestIdentity(current, () =>
        api.app.AppMyActivityInvitationsControllerAccept(id, {
          operationKey,
          formVersion: activity.formVersion ?? null,
          answers: [],
          preferences: directInvitationPreferences(activity.sessions, invitation),
        }),
      );
      return receipt.data.registrationId;
    },
    onSuccess: (_, { invitation }) => {
      if (!current()) return;
      remember(invitation.invitationId, false);
      void refresh();
    },
    onError: (error, { invitation }) => {
      if (!current() || !isResultUnknown(error)) return;
      remember(invitation.invitationId, true);
      void refresh();
    },
  });

  const verification = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isResultUnknown(decision.error) && unresolved.length) verification.current?.focus();
  }, [decision.error, unresolved.length]);

  const busy = pending || decision.isPending;
  // 接受会修改同一份报名。只有谢绝其他邀请只写该邀请本身。
  const locked = (id: string, action: Decision['action']) =>
    busy ||
    (unresolved.length > 0 &&
      (action === 'accept' || checked !== records || unresolved.some((item) => item.id === id)));
  const submit = (invitation: AppActivityDetailInvitationDto, action: Decision['action'], at: number) => {
    if (
      !current() ||
      locked(invitation.invitationId, action) ||
      client.isMutating({ mutationKey: key }) ||
      records !== client.getQueryData(key) ||
      !invitations.some((item) => item.invitationId === invitation.invitationId)
    )
      return;
    if (Date.parse(invitation.expiresAt) <= at) {
      setDeclining(null);
      onResult({ id: invitation.invitationId, kind: 'expired', at });
      return;
    }
    onResult();
    if (action === 'accept') {
      if (declining || blocked) return;
      if (registrationStop(activity, at)) {
        onStop(at);
        return;
      }
      if (!acceptsDirectly(activity, invitation)) {
        navigate(
          `/activities/${activity.id}/register?invitation=${encodeURIComponent(invitation.invitationId)}`,
          { state: { activityListReturnTo } },
        );
        return;
      }
    }
    // 仅当前页面的观察者可显示回执或跳转。旧请求完成只刷新原身份的数据。
    const previous = decision.variables;
    const operationKey =
      previous && (previous.action !== action || previous.invitation.invitationId !== invitation.invitationId)
        ? operation.rotate()
        : operation.key;
    decision.mutate(
      { invitation, action, operationKey },
      {
        onSuccess: (registrationId) => {
          if (!current()) return;
          setDeclining(null);
          if (action === 'decline') {
            onResult({ id: invitation.invitationId, kind: 'declined' });
            return;
          }
          toast.success('已接受邀请');
          if (registrationId) navigate(`/my/registrations/${registrationId}`);
        },
        onError: (error) => {
          if (!current() || error instanceof IdentityChangedError) return;
          setDeclining(null);
          if (!isResultUnknown(error)) toast.error(errorMessage(error));
        },
      },
    );
  };

  return (
    <>
      {renderCard(
        unresolved,
        unresolved.length > 0 && (
          <div ref={verification} tabIndex={-1} className="scroll-mt-20 space-y-1">
            {invitations.length > 1 &&
              invitations.map(
                (item) =>
                  unresolved.some((record) => record.id === item.invitationId) && (
                    <div key={item.invitationId}>{summary(item, unresolved, true)}</div>
                  ),
              )}
            <p role="status">
              {unresolved.some((item) => item.unknown)
                ? '邀请处理结果尚未确认。接受邀请会更改同一份报名，暂不能再次接受。'
                : '邀请已处理，请核对最新状态。'}
            </p>
            {invitations.length > unresolved.length && (
              <p>
                {checked === records
                  ? '仍待确认的邀请不能重复办理，可谢绝其他邀请。'
                  : '核对后可以谢绝其他邀请。'}
              </p>
            )}
            <Button variant="secondary" className="mt-2" disabled={busy} onClick={() => void verify()}>
              核对最新状态
            </Button>
          </div>
        ),
      )}
      {invitations.map((invitation) => (
        <div key={invitation.invitationId} className="mt-3 space-y-2 wrap-anywhere">
          {invitations.length > 1 && <Card>{summary(invitation, unresolved)}</Card>}
          {acceptsDirectly(activity, invitation) && (
            <SessionList
              sessions={invitationSessions(activity.sessions, invitation)}
              shown={activity.qualification}
            />
          )}
          <div className="mt-3 flex gap-2">
            <Button
              variant="secondary"
              block
              loading={
                decision.isPending &&
                decision.variables.action === 'accept' &&
                decision.variables.invitation.invitationId === invitation.invitationId
              }
              disabled={blocked || locked(invitation.invitationId, 'accept') || !!declining}
              onClick={() => submit(invitation, 'accept', Date.now())}
            >
              接受邀请
            </Button>
            <Button
              variant="ghost"
              block
              disabled={locked(invitation.invitationId, 'decline') || !!declining}
              onClick={() => {
                onResult();
                setDeclining(invitation);
              }}
            >
              谢绝
            </Button>
          </div>
        </div>
      ))}
      <ConfirmDialog
        open={!!declining}
        title="谢绝这次邀请？"
        description={
          <>
            {declining && invitations.length > 1 && summary(declining, unresolved, true)}
            谢绝后邀请立即失效，如果之后想参加，需要请活动负责人重新邀请。
          </>
        }
        confirmLabel="谢绝邀请"
        cancelLabel="保留邀请"
        danger
        loading={decision.isPending}
        onCancel={() => setDeclining(null)}
        onConfirm={() => {
          if (declining) submit(declining, 'decline', Date.now());
        }}
      />
    </>
  );
}

export default function ActivityDetailPage() {
  const { key } = useLocation();
  const { activityId } = useParams();
  const member = useMe();
  // 回执只在这一次进入、这一个身份下保留，不从路由、缓存或失权错误反推结果。
  return (
    <ActivityDetail
      key={JSON.stringify([
        key,
        activityId,
        member?.userId,
        member?.memberId,
        authBridge.getIdentityVersion(),
      ])}
    />
  );
}

function ActivityDetail() {
  const client = useQueryClient();
  const member = useMe();
  const location = useLocation();
  const activityListReturnTo = activityListReturnPath(location.state);
  const { activityId = '' } = useParams();
  const navigate = useNavigate();
  const now = useNow(1000);
  const detail = useActivityDetail(activityId);
  const terminated = useTerminatedCheckout(activityId, isApiError(detail.error) && detail.error.isNotFound);
  const mine = useMyActivity(activityId);
  const activity = detail.data;
  const activityBody = markdownBody(activity?.content);
  const insurance = useRegistrationInsurance(activityId, !!activity?.requiresInsurance);
  const myStatus = mine.data?.myRegistrationStatusCode;
  const feedbackEntry =
    mine.data?.statusCode === 'completed' ? <FeedbackEntry activityId={activityId} now={now} /> : null;
  const [result, setResult] = useState<InvitationResult>();
  const expiredAt = result?.kind === 'expired' ? result.at : 0;
  const [stoppedAt, setStoppedAt] = useState(0);
  const stopNotice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (stoppedAt) stopNotice.current?.focus();
  }, [stoppedAt]);
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    notice.current?.focus();
  }, [result]);

  const pendingInvitations = (activity?.myInvitations ?? []).filter(
    (invitation) =>
      invitation.status === 'pending' &&
      invitation.invitationId !== result?.id &&
      Date.parse(invitation.expiresAt) > Math.max(now.getTime(), expiredAt),
  );

  // 同名邀请沿用本页首次办理时的序号。只保留 ID，不保存待核或已谢绝的岗位名称。
  const [originalOrder, setOriginalOrder] = useState<string[]>([]);
  const invitationOrder = [
    ...new Set([...originalOrder, ...pendingInvitations.map((item) => item.invitationId)]),
  ];
  const onResult = (next?: InvitationResult) => {
    if (!next && invitationOrder.length > 1 && invitationOrder.length > originalOrder.length) {
      setOriginalOrder(invitationOrder);
    }
    setResult(next);
    if (!next) return;
    const at = next.kind === 'expired' ? next.at : now.getTime();
    const otherAccess = activity?.myInvitations.some(
      (item) =>
        item.invitationId !== next.id &&
        (item.status === 'accepted' || (item.status === 'pending' && Date.parse(item.expiresAt) > at)),
    );
    if (activity?.visibilityCode === 'invitation' && !otherAccess) {
      // 返回时不能先闪出失权前的搜索结果。保留其他行、页和本人的报名记录。
      for (const list of ['directory', 'available']) {
        const queryKey = [...activityKeys.all, list];
        client.setQueriesData<InfiniteData<{ items: { id: string }[] }>>(
          { queryKey },
          (old) =>
            old && {
              ...old,
              pages: old.pages.map((page) => ({
                ...page,
                items: page.items.filter((item) => item.id !== activityId),
              })),
            },
        );
        void client.invalidateQueries({ queryKey, refetchType: 'none' });
      }
    }
    // 谢绝成功已由写入回调重新查询。到期没有写入，只读核对原活动及本人记录。
    if (next.kind === 'expired') {
      void detail.refetch();
      void mine.refetch();
    }
  };
  // 没有点击时，分钟时钟跨过最后一份邀请的期限，也不能继续展示旧的受邀详情。
  const needsAccessCheck =
    activity?.visibilityCode === 'invitation' &&
    !detail.isError &&
    !pendingInvitations.length &&
    activity.myInvitations.some(
      (item) =>
        item.status === 'pending' &&
        Date.parse(item.expiresAt) > detail.dataUpdatedAt &&
        Date.parse(item.expiresAt) <= now.getTime(),
    );
  const reloadDetail = detail.refetch;
  useEffect(() => {
    if (needsAccessCheck) void reloadDetail({ cancelRefetch: false });
  }, [needsAccessCheck, reloadDetail]);

  // 回读仍可见同一份谢绝记录时才标明岗位，失权、读取中或读取失败时不复述旧详情。
  const receiptNumber =
    result?.kind === 'declined' &&
    pendingInvitations.length > 0 &&
    activity?.id === activityId &&
    detail.isSuccess &&
    !detail.isFetching &&
    !detail.isPaused
      ? originalOrder.indexOf(result.id) + 1
      : 0;
  const declined =
    receiptNumber > 0 &&
    activity?.myInvitations.find((item) => item.invitationId === result?.id && item.status === 'declined');
  const receiptTarget = declined && activity ? invitationTarget(activity, declined) : undefined;
  const header = (
    <>
      <TopBar title="活动详情" back={() => navigate(activityListReturnTo, { replace: true })} />
      {result && (
        <p
          ref={notice}
          tabIndex={-1}
          role="status"
          className="mx-4 mt-4 scroll-mt-20 rounded-card bg-surface p-4 font-medium text-ink"
        >
          {result.kind === 'expired' ? (
            '邀请已过期，本次操作未提交。'
          ) : receiptNumber ? (
            <>
              <span>已谢绝邀请</span>
              <span className="block wrap-anywhere">
                第 {receiptNumber} 份邀请{receiptTarget && ` · ${receiptTarget}`}
              </span>
            </>
          ) : (
            '已谢绝邀请'
          )}
        </p>
      )}
    </>
  );

  // 负责人可从另一台设备终止活动。重新进入时，等本次读取后再显示现场操作。
  if (
    needsAccessCheck ||
    (result && (detail.isFetching || mine.isFetching || detail.isPaused)) ||
    detail.isPending ||
    (detail.isFetching && !detail.isFetchedAfterMount) ||
    (mine.isFetching && !mine.isFetchedAfterMount && mine.data)
  ) {
    return (
      <div>
        {header}
        <DetailSkeleton />
      </div>
    );
  }

  if (detail.isError || !activity) {
    const gone = isApiError(detail.error) && detail.error.isNotFound;
    const row = result && mine.isError ? undefined : mine.data;
    if (gone && row) {
      const cancelled = row.statusCode === 'cancelled';
      const stopLabel = activityStopLabel(row.statusCode);
      return (
        <div>
          {header}
          <ActivityEntry activityId={activityId} />
          <div className="space-y-4 pt-4">
            <Section>
              <Card>
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-lg font-semibold text-ink">{row.title}</h2>
                  <StatusBadge
                    tone={stopLabel ? 'neutral' : toneOf(REGISTRATION_STATUS, row.myRegistrationStatusCode)}
                  >
                    {stopLabel && '原报名'}
                    {labelOf(REGISTRATION_STATUS, row.myRegistrationStatusCode)}
                  </StatusBadge>
                </div>
                <p className="mt-2 text-sm text-ink-2 tabular">{fmtRange(row.startAt, row.endAt)}</p>
                <p className="mt-1 text-sm text-ink-2">{row.location}</p>
                <p className="mt-3 text-sm text-ink-2">
                  {stopLabel ??
                    (result ? '你仍可查看本人的报名记录。' : '活动已结束或已下线，详情不再展示。')}
                </p>
                {!cancelled &&
                  terminated.isSuccess &&
                  !terminated.isFetching &&
                  !terminated.isError &&
                  terminated.data.sessions.length > 0 && (
                    <ButtonLink
                      to={`/activities/${activityId}/scan`}
                      variant="primary"
                      block
                      className="mt-3"
                    >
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
    if (gone && result) {
      // 从通知进入时没有可回的列表；其余情况回到原来源。
      const fromMine = activityListReturnTo.startsWith('/my/activities');
      const list = activityListReturnTo.startsWith('/notifications') ? '/activities' : activityListReturnTo;
      return (
        <div>
          {header}
          <ActivityEntry activityId={activityId} />
          <div className="mx-4 mt-4">
            <ButtonLink to={list} replace block variant="secondary">
              {fromMine ? '回到我的活动' : '回到活动列表'}
            </ButtonLink>
          </div>
        </div>
      );
    }
    return (
      <div>
        {header}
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
  const stop = registrationStop(activity, Math.max(now.getTime(), stoppedAt));
  const canRegister =
    !blockedByRule &&
    !stop &&
    allowsSelfRegistration(activity) &&
    (!myStatus || REAPPLY_STATUSES.includes(myStatus));
  const registerLabel =
    myStatus === 'pending' || myStatus === 'waitlisted' ? '修改报名' : myStatus ? '重新报名' : '报名';
  const positionCount = activity.sessions.reduce((sum, session) => sum + session.positions.length, 0);
  const uploads = activity.registrationForm?.fields
    .filter((field) => field.required && field.typeCode === 'file')
    .map((field) => field.label);
  const remaining = capacity === null ? null : Math.max(0, capacity - activity.passCount);

  // 仅回包顺序变化时保留核对结果和焦点。只对副本排序，邀请增减、内容或办理条件变化仍重新核对。
  const invitationActionsKey = JSON.stringify([
    location.key,
    member?.userId,
    member?.memberId,
    authBridge.getIdentityVersion(),
    activity.id,
    activity.formVersion,
    activity.visibilityCode,
    activity.statusCode,
    activity.phase,
    activity.qualification,
    registrationMode,
    deadline,
    [...pendingInvitations].sort((a, b) => a.invitationId.localeCompare(b.invitationId)),
  ]);
  const onlyInvitation = pendingInvitations.length === 1 ? pendingInvitations[0] : undefined;
  const hasDirectInvitation = pendingInvitations.some((invitation) => acceptsDirectly(activity, invitation));
  const singleDirect =
    onlyInvitation && acceptsDirectly(activity, onlyInvitation) ? onlyInvitation : undefined;
  // 单份直邀的指定范围在操作前列出，其余场次、岗位仍可从下方查看。
  const otherSessions = singleDirect
    ? activity.sessions.flatMap((session) => {
        if (!singleDirect.sessionId) return [];
        if (session.id !== singleDirect.sessionId) return [session];
        const positions = session.positions.filter((position) => position.id !== singleDirect.positionId);
        return positions.length ? [{ ...session, positions }] : [];
      })
    : activity.sessions;
  const invitationSummary = (
    invitation: AppActivityDetailInvitationDto,
    unresolved: DecisionRecord[],
    titleOnly = false,
  ) => {
    const target =
      invitation.scope === 'activity'
        ? '你被邀请参加这个活动。'
        : (invitationTarget(activity, invitation) ?? '邀请范围待核对');
    const number = invitationOrder.indexOf(invitation.invitationId) + 1;
    const title = (
      <p className="font-semibold text-ink">
        {invitationOrder.length > 1 ? (
          <>
            第 {number} 份邀请 · <span>{target}</span>
          </>
        ) : (
          target
        )}
      </p>
    );
    if (titleOnly) return title;
    return (
      <div className="space-y-1">
        {title}
        {pendingInvitations.length > 1 && unresolved.some((item) => item.id === invitation.invitationId) && (
          <p className="font-medium text-warn-ink">结果待核</p>
        )}
        <p className="text-sm tabular text-ink-2">邀请有效期到 {fmtDateTime(invitation.expiresAt)}。</p>
        {!unresolved.length && !blockedByRule && !stop && (
          <p className="text-sm text-navy">
            {acceptsDirectly(activity, invitation)
              ? '接受后立即提交，请查看报名结果。'
              : '接受后还需填写报名信息并提交。'}
          </p>
        )}
      </div>
    );
  };
  const notes = asText(activity.registrationNotes) && (
    <div className="mt-3 rounded-[12px] bg-surface-2 p-3">
      <h3 className="text-xs font-semibold text-ink-2">报名说明</h3>
      <p className="mt-1 text-sm leading-relaxed whitespace-pre-line text-ink">
        {asText(activity.registrationNotes)}
      </p>
    </div>
  );
  const sessions = otherSessions.length > 0 && (
    <div className="mt-4">
      <h3 className="mb-2.5 text-base font-semibold text-ink">
        {singleDirect ? '其他场次与岗位' : '场次与岗位'}
      </h3>
      <SessionList
        sessions={otherSessions}
        shown={blockedByRule && canScan && !pendingInvitations.length ? undefined : activity.qualification}
      />
    </div>
  );

  const renderCard = (unresolved: DecisionRecord[] = [], verification?: React.ReactNode) => (
    <Card className="space-y-3 wrap-anywhere">
      {myStatus && mine.data && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] bg-surface-2/90 px-3.5 py-2.5 ring-1 ring-inset ring-hairline">
          <div className="min-w-0">
            <h3 className="text-xs font-medium text-ink-2">我的报名</h3>
            <div className="mt-1">
              <StatusBadge tone={toneOf(REGISTRATION_STATUS, myStatus)} size="md">
                {labelOf(REGISTRATION_STATUS, myStatus)}
              </StatusBadge>
            </div>
          </div>
          <ButtonLink to={`/my/registrations/${mine.data.myRegistrationId}`} variant="secondary" size="sm">
            查看报名
          </ButtonLink>
        </div>
      )}
      {canScan && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-brand/20 bg-brand-tint/60 p-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-ink">签到与考勤</h3>
            <p className="mt-0.5 text-xs text-ink-2">到场后可扫码记录出勤</p>
          </div>
          <ButtonLink
            to={`/activities/${activityId}/scan`}
            state={{ activityListReturnTo }}
            variant={activity.phase === 'ongoing' ? 'primary' : 'secondary'}
            icon={<QrCode size={18} />}
          >
            扫码考勤
          </ButtonLink>
        </div>
      )}
      {stop && (!canScan || pendingInvitations.length > 0) && (
        <p ref={stopNotice} role="status" tabIndex={-1} className="scroll-mt-20 font-medium text-ink">
          {stop}
        </p>
      )}
      {onlyInvitation ? (
        invitationSummary(onlyInvitation, unresolved)
      ) : pendingInvitations.length > 1 ? (
        <p className="font-medium text-ink">你有 {pendingInvitations.length} 份待处理的邀请</p>
      ) : (
        !stop &&
        !canRegister &&
        !canScan &&
        !blockedByRule && <p className="text-sm text-ink-2">你暂时不能自助报名，请核对报名条件或查看邀请。</p>
      )}
      {verification}
      {(activity.qualification.resultCode === 'warn' ||
        (blockedByRule && (!canScan || pendingInvitations.length > 0))) && (
        <QualificationNotice qualification={activity.qualification} compact />
      )}
      {gender && gender !== 'any' && (
        <p className="text-sm text-ink-2">性别限制 {labelOf(GENDER_REQUIREMENT, gender)}</p>
      )}
      {(canRegister || pendingInvitations.length > 0) && uploads && uploads.length > 0 && (
        <p className="text-sm text-ink-2">报名需上传{uploads.join('、')}</p>
      )}
      {activity.requiresInsurance && !insurance.data && (
        <p className="text-sm text-ink-2">
          需要覆盖活动日期的有效保险。{insurance.isError ? '暂时无法核对保险状态。' : '正在核对保险状态…'}
        </p>
      )}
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
                <ButtonLink
                  to="/my/insurances"
                  state={{ returnTo: location.pathname + location.search }}
                  variant="ghost"
                  size="sm"
                  className="mt-1 -ml-3"
                >
                  去我的保险
                </ButtonLink>
              </>
            )}
          </div>
        </div>
      )}
      {hasDirectInvitation && notes}
    </Card>
  );

  // 管理权限晚于详情返回时，不插入空灰条，避免挤压正在点击的邀请操作。
  const management = (
    <>
      <ActivityEntry activityId={activityId} />
      <EffectiveAction key={`effective-${activityId}`} id={activityId} />
    </>
  );
  const showRegistrationCard = !!(
    (myStatus && mine.data) ||
    canScan ||
    (stop && (!canScan || pendingInvitations.length > 0)) ||
    pendingInvitations.length > 0 ||
    (!stop && !canRegister && !canScan && !blockedByRule) ||
    activity.qualification.resultCode === 'warn' ||
    (blockedByRule && (!canScan || pendingInvitations.length > 0)) ||
    (gender && gender !== 'any') ||
    ((canRegister || pendingInvitations.length > 0) && uploads && uploads.length > 0) ||
    activity.requiresInsurance ||
    (hasDirectInvitation && notes)
  );

  return (
    <div className={canRegister ? 'animate-rise pb-[calc(6rem+var(--safe-bottom))]' : 'animate-rise'}>
      {header}
      {activity.id === activityId && !detail.isFetching && <ActivityDocumentTitle key={activityId} />}
      <div className="space-y-4 pt-3.5">
        <Section>
          <Card flush className="overflow-hidden">
            {coverUrl && <img src={coverUrl} alt="活动封面" className="aspect-[16/9] w-full object-cover" />}
            <div className="p-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone={toneOf(ACTIVITY_PHASE, activity.phase)}>
                  {labelOf(ACTIVITY_PHASE, activity.phase)}
                </StatusBadge>
                <Tag>{activityTypeLabel(activity.activityTypeCode)}</Tag>
                <span
                  className="ml-auto inline-flex max-w-[48%] items-center gap-1 truncate text-xs font-medium text-ink-2"
                  title={activity.organizationName}
                >
                  <Building2 aria-hidden size={13} className="shrink-0" />
                  <span className="truncate">{activity.organizationName}</span>
                </span>
                {activity.sessions.length > 0 && (
                  <span className="text-xs text-ink-2">
                    {activity.sessions.length} 场{positionCount > 0 && ` · ${positionCount} 个岗位`}
                  </span>
                )}
              </div>
              <h2 className="mt-2.5 text-xl font-bold leading-snug tracking-tight text-ink wrap-anywhere">
                {activity.title}
              </h2>
              <div className="mt-3 rounded-[14px] bg-surface-2/85 p-3 ring-1 ring-inset ring-hairline">
                <ActivityFacts
                  startAt={activity.startAt}
                  endAt={activity.endAt}
                  location={
                    activity.isOnline ? `线上参与方式 ${activity.location || '地点待定'}` : activity.location
                  }
                />
                {activity.location && activity.locationSupplement && (
                  <p className="mt-2 flex items-start gap-2 border-t border-hairline pt-2 text-sm text-ink wrap-anywhere">
                    <MapPin aria-hidden size={14} className="mt-0.5 shrink-0 text-navy" />
                    <span>具体集合点 {activity.locationSupplement}</span>
                  </p>
                )}
              </div>
            </div>
          </Card>
        </Section>
        {!pendingInvitations.length && management}
        {showRegistrationCard && (
          <Section>
            {pendingInvitations.length > 0 ? (
              <InvitationActions
                key={invitationActionsKey}
                activity={activity}
                invitations={pendingInvitations}
                summary={invitationSummary}
                renderCard={renderCard}
                onResult={onResult}
                onStop={setStoppedAt}
                blocked={blockedByRule || !!stop}
                activityListReturnTo={activityListReturnTo}
              />
            ) : (
              renderCard()
            )}
          </Section>
        )}
        {pendingInvitations.length > 0 && management}
        {feedbackEntry}
        <Section title="报名安排">
          <Card className="wrap-anywhere">
            <div className="pb-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <h3 className="text-base font-semibold text-ink">
                  {remaining === null ? '已通过报名' : '剩余名额'}{' '}
                  <strong className="text-lg font-bold text-navy tabular">
                    {remaining ?? activity.passCount}
                  </strong>{' '}
                  人
                </h3>
                <span className="text-xs text-ink-2 tabular">
                  {capacity === null
                    ? `不限名额，已通过 ${activity.passCount} 人`
                    : `名额 ${capacity} 人，已通过 ${activity.passCount} 人`}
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
                  label: '报名方式',
                  value: (
                    <>
                      {activity.allocationMode !== 'first_come' && (
                        <>{labelOf(ALLOCATION_MODE, activity.allocationMode)} · </>
                      )}
                      {activity.visibilityCode === 'invitation' && registrationMode === 'open_apply'
                        ? '按邀请报名'
                        : registrationMode
                          ? labelOf(REGISTRATION_MODE, registrationMode)
                          : '—'}
                    </>
                  ),
                },
              ]}
            />
            {!hasDirectInvitation && notes}
          </Card>
          {sessions}
        </Section>
        <Section title="活动说明">
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 text-xs text-ink-2">
              <span className="inline-flex items-center gap-1.5">
                <Eye aria-hidden size={14} className="text-ink-3" />
                活动可见范围 {activityVisibilityLabel(activity.visibilityCode)}
              </span>
            </div>
            {!canScan && (
              <div className="mb-3 rounded-[12px] bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
                <h3 className="text-xs font-semibold text-ink">签到与考勤</h3>
                <p className="mt-0.5 text-xs">录取后，可在这里查看打卡安排。</p>
              </div>
            )}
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
          </Card>
        </Section>
      </div>
      {canRegister &&
        createPortal(
          <div
            role="region"
          aria-label="报名操作"
          className="fixed inset-x-0 bottom-0 z-30 mx-auto w-full max-w-[560px] border-t border-hairline bg-surface/95 px-4 pt-3 pb-[calc(0.75rem+var(--safe-bottom))] shadow-[0_-4px_20px_rgb(13_24_41/0.06)] backdrop-blur-xl"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-ink">
                {mine.isError
                  ? '报名状态暂时无法核对'
                  : mine.isPending
                    ? '正在核对本人报名'
                    : myStatus
                      ? `本人报名 ${labelOf(REGISTRATION_STATUS, myStatus)}`
                      : remaining !== null
                        ? `剩余名额 ${remaining} 人`
                        : '当前可报名'}
              </p>
              <p className="mt-0.5 truncate text-xs text-ink-2 tabular">
                {deadline ? <RegistrationDeadlineText deadline={deadline} now={now} /> : '活动结束前'}
              </p>
            </div>
            <ButtonLink
              to={`/activities/${activityId}/register`}
              state={{ activityListReturnTo }}
              className="shrink-0"
            >
              {registerLabel}
            </ButtonLink>
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
