import { useState } from 'react';
import { fmtRange } from '@/lib/format';
import { useOperationKey } from '@/lib/operation-key';
import { MemberPicker } from './MemberPicker';
import { errorMessage, isApiError } from '@/api/errors';
import { Button, Card, CardHeader, ErrorState, Field, Select, Skeleton, Textarea } from '@/ui';
import {
  useCreateOnsiteParticipation,
  useManagedSessions,
  useManagedSessionPositions,
  useMemberOptions,
} from './api';

/** 两个入口共用一份表单。是否允许补录以本人的管理权限和后台封场状态为准。 */
export function OnsiteForm({
  activityId,
  initialSessionId,
  onAdded,
}: {
  activityId: string;
  initialSessionId?: string;
  onAdded?: (sessionId: string) => void;
}) {
  const sessionQuery = useManagedSessions(activityId);
  const memberQuery = useMemberOptions(activityId);
  const sessions = (sessionQuery.data ?? []).filter((s) => !s.statusCode || s.statusCode === 'scheduled');
  const members = memberQuery.data ?? [];
  const onsite = useCreateOnsiteParticipation(activityId);
  const operationKey = useOperationKey();
  const [memberId, setMemberId] = useState('');
  const [picked, setSessionId] = useState(initialSessionId ?? '');
  const sessionId = sessions.some((s) => s.sessionId === picked)
    ? picked
    : sessions.length === 1
      ? (sessions[0]?.sessionId ?? '')
      : '';
  const [positionId, setPositionId] = useState('');
  const [reason, setReason] = useState('');
  const positions = useManagedSessionPositions(activityId, sessionId || undefined);
  const [lastName, setLastName] = useState('');
  const invalidPosition =
    (positions.data?.length ?? 0) > 0 && !positions.data?.some((p) => p.positionId === positionId);
  const member = members.find((m) => m.id === memberId);

  const reset = () => {
    setLastName(member?.label ?? '');
    setMemberId('');
    setPositionId('');
    setReason('');
    operationKey.rotate();
  };
  const denied = isApiError(memberQuery.error) && memberQuery.error.isForbidden;
  if (sessionQuery.isError || denied || (memberQuery.isError && !memberQuery.isFetchNextPageError)) {
    return (
      <ErrorState
        title="暂时读不到场次或队员"
        error={sessionQuery.error ?? memberQuery.error}
        onRetry={() => {
          void sessionQuery.refetch();
          void memberQuery.refetch();
        }}
      />
    );
  }
  if (sessionQuery.isPending || memberQuery.isPending) return <Skeleton className="h-20" />;
  if (!sessions.length) return <p>没有可以补录的场次。</p>;
  return (
    <Card>
      <CardHeader
        title="补录到场队员"
        subtitle="只加确实到场、还不在本场次名单中的队员。补录会占用名额，不会代人打卡。"
      />
      <fieldset className="mt-3 min-w-0 space-y-3" disabled={onsite.isPending}>
        <MemberPicker
          key={activityId}
          id="onsite-member"
          label="队员"
          members={memberQuery}
          value={memberId}
          onChange={(id) => {
            setMemberId(id);
            operationKey.rotate();
          }}
        />
        <Field label="场次" htmlFor="onsite-session" required hint="有报名表时，未填表队员须在本场次结束后补录">
          <Select
            id="onsite-session"
            value={sessionId}
            disabled={sessions.length === 0}
            onChange={(event) => {
              setSessionId(event.target.value);
              setPositionId('');
              operationKey.rotate();
            }}
          >
            <option value="">选择场次</option>
            {sessions.map((session) => (
              <option key={session.sessionId} value={session.sessionId}>
                {session.name}{session.startAt && session.endAt && ' · ' + fmtRange(session.startAt, session.endAt)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="岗位"
          htmlFor="onsite-position"
          error={positions.isError ? '岗位没加载出来，请重试' : undefined}
          hint={sessionId ? '该场次有岗位时必须选择' : '先选场次'}
        >
          <Select
            id="onsite-position"
            value={positionId}
            disabled={!sessionId || positions.isPending || positions.isError}
            onChange={(event) => {
              setPositionId(event.target.value);
              operationKey.rotate();
            }}
          >
            <option value="">选择岗位</option>
            {(positions.data ?? []).map((position) => (
              <option key={position.positionId} value={position.positionId}>
                {position.name}
              </option>
            ))}
          </Select>
        </Field>
        {positions.isError && (
          <Button variant="secondary" onClick={() => void positions.refetch()}>
            重试加载岗位
          </Button>
        )}
        <Field
          label="补录原因"
          htmlFor="onsite-reason"
          required
          hint="写清楚为什么现场加人，会记在审核备注里"
        >
          <Textarea
            id="onsite-reason"
            value={reason}
            maxLength={500}
            rows={3}
            placeholder="如：队员现场增援，经前指确认"
            onChange={(event) => {
              setReason(event.target.value);
              operationKey.rotate();
            }}
          />
        </Field>
        <Button
          variant="secondary"
          block
          loading={onsite.isPending}
          disabled={
            !member ||
            !sessionId ||
            positions.isPending ||
            positions.isError ||
            invalidPosition ||
            reason.trim().length === 0
          }
          onClick={() =>
            onsite.mutate(
              {
                operationKey: operationKey.key,
                memberId,
                sessionId,
                positionId: positions.data?.length ? positionId : undefined,
                reason: reason.trim(),
              },
              {
                onSuccess: () => {
                  reset();
                  onAdded?.(sessionId);
                },
              },
            )
          }
        >
          补录参与
        </Button>
      </fieldset>
      {onsite.isError && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {errorMessage(onsite.error)}
        </p>
      )}
      {onsite.isSuccess && (
        <p role="status" className="mt-3 text-sm text-ok">
          已把 {lastName} 加入名单。本场签退截止后，没打卡的人请先到「考勤整理」按纸质表录入实际到离时间，再锁定考勤。
        </p>
      )}
    </Card>
  );
}
