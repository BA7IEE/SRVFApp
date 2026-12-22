import { useCallback, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Dices, ListChecks } from 'lucide-react';
import type {
  AppActivityAllocationBatchDto,
  AppActivityAllocationCandidateDto,
  AppActivityDetailDto,
} from '@/api/generated/app/types';
import { useActivityDetail } from '@/features/activities/api';
import { fmtDateTimeShort, fmtDecimal, shortId } from '@/lib/format';
import { ALLOCATION_MODE, labelOf, type Tone } from '@/lib/labels';
import { useOperationKey } from '@/lib/operation-key';
import {
  Button,
  ButtonLink,
  Card,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  HeroFigure,
  KeyValue,
  List,
  Modal,
  Section,
  Select,
  Skeleton,
  SkeletonList,
  StatusBadge,
  Textarea,
  TopBar,
} from '@/ui';
import {
  readRememberedBatches,
  rememberBatch,
  useAllocationBatch,
  useCommitAllocationBatch,
  useCreateOnsiteParticipation,
  useManagedActivity,
  useManagedSessions,
  useManagedSessionPositions,
  useMemberOptions,
  usePrepareAllocationBatch,
  useRegistrationDirectory,
  useVoidAllocationBatch,
  type DirectoryEntry,
} from './api';

const BATCH_STATUS: Record<string, { label: string; tone: Tone }> = {
  preparing: { label: '待提交', tone: 'warn' },
  committed: { label: '已提交', tone: 'ok' },
  voided: { label: '已作废', tone: 'neutral' },
};

const ALLOCATION_RESULT: Record<string, { label: string; tone: Tone }> = {
  allocated: { label: '已落位', tone: 'ok' },
  waitlisted: { label: '候补', tone: 'navy' },
  not_selected: { label: '未入选', tone: 'neutral' },
};

const QUALIFICATION_HINT: Record<string, string> = { warn: '资格有提醒项', fail: '资格不通过' };

const MODE_CAPTION: Record<string, string> = {
  first_come: '审批通过时就占用名额，不需要分配批次。',
  qualification_rank: '报名截止后冻结候选，按资格分从高到低落位，同分看报名时间。',
  lottery: '报名截止后冻结候选，公布抽签校验码，按抽签结果安排岗位。',
};

const EMPTY_DIRECTORY = new Map<string, DirectoryEntry>();
const RESULT_ORDER: Record<string, number> = { allocated: 0, waitlisted: 1, not_selected: 2 };

function compareCandidates(
  left: AppActivityAllocationCandidateDto,
  right: AppActivityAllocationCandidateDto,
): number {
  const byResult =
    RESULT_ORDER[left.resultCode ?? 'not_selected'] - RESULT_ORDER[right.resultCode ?? 'not_selected'];
  if (byResult !== 0) return byResult;
  if (left.resultCode === 'waitlisted') return (left.waitlistRank ?? 0) - (right.waitlistRank ?? 0);
  if (left.lotteryOrder != null && right.lotteryOrder != null) return left.lotteryOrder - right.lotteryOrder;
  return (
    Number(right.qualificationScore ?? 0) - Number(left.qualificationScore ?? 0) ||
    Date.parse(left.acceptedAt) - Date.parse(right.acceptedAt)
  );
}

function candidateLabel(
  candidate: AppActivityAllocationCandidateDto,
  directory: Map<string, DirectoryEntry>,
): string {
  return directory.get(candidate.registrationId)?.label ?? shortId(candidate.registrationId);
}

function CandidateRow({
  candidate,
  directory,
  mode,
}: {
  candidate: AppActivityAllocationCandidateDto;
  directory: Map<string, DirectoryEntry>;
  mode: string;
}) {
  const result = candidate.resultCode ? ALLOCATION_RESULT[candidate.resultCode] : null;
  const hint = QUALIFICATION_HINT[candidate.qualificationResultCode];
  return (
    <div className="px-4 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 truncate text-base font-medium text-ink">
          {candidateLabel(candidate, directory)}
        </p>
        <StatusBadge tone={result?.tone ?? 'neutral'}>{result?.label ?? '待提交'}</StatusBadge>
      </div>
      <p className="mt-0.5 text-sm text-ink-2 tabular">
        {mode === 'qualification_rank' ? `资格分 ${fmtDecimal(candidate.qualificationScore)}` : '抽签'}
        {candidate.lotteryOrder != null && ` · 抽签第 ${candidate.lotteryOrder} 位`}
        {candidate.waitlistRank != null && ` · 候补第 ${candidate.waitlistRank} 位`}
        {` · 报名于 ${fmtDateTimeShort(candidate.acceptedAt)}`}
      </p>
      {hint && <p className="mt-0.5 text-xs text-ink-3">{hint}</p>}
    </div>
  );
}

/** 历史批次里的一行：按 id 读取批次摘要。 */
function HistoryRow({
  activityId,
  batchId,
  active,
  sessionNames,
  onOpen,
}: {
  activityId: string;
  batchId: string;
  active: boolean;
  sessionNames: Map<string, string>;
  onOpen: () => void;
}) {
  const batch = useAllocationBatch(activityId, batchId);
  if (batch.isPending) {
    return (
      <div className="px-4 py-3.5">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-2 h-3 w-56" />
      </div>
    );
  }
  if (batch.isError) {
    return (
      <div className="flex items-center justify-between gap-3 px-4 py-3.5">
        <span className="text-sm text-ink-2">批次 {shortId(batchId)} 读取失败</span>
        <Button variant="ghost" size="sm" onClick={() => void batch.refetch()}>
          重试
        </Button>
      </div>
    );
  }
  const status = BATCH_STATUS[batch.data.statusCode] ?? {
    label: batch.data.statusCode,
    tone: 'neutral' as Tone,
  };
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={active ? 'true' : undefined}
      className="block w-full px-4 py-3.5 text-left active:bg-surface-2"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 truncate text-base font-medium text-ink">
          {sessionNames.get(batch.data.sessionId) ?? shortId(batch.data.sessionId)} ·{' '}
          {labelOf(ALLOCATION_MODE, batch.data.modeCode)}
        </span>
        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
      </div>
      <p className="mt-0.5 text-sm text-ink-2 tabular">
        {batch.data.candidates.length} 位候选
        {batch.data.committedAt ? ` · 提交于 ${fmtDateTimeShort(batch.data.committedAt)}` : ''}
        {batch.data.voidedAt ? ` · 作废于 ${fmtDateTimeShort(batch.data.voidedAt)}` : ''}
        {active ? ' · 当前查看' : ''}
      </p>
    </button>
  );
}

/** 现场补录：给到场但没有报名记录的队员直接落位。 */
function OnsiteForm({
  activityId,
  sessions,
  sessionsError,
  members,
  phase,
}: {
  activityId: string;
  sessions: { sessionId: string; name: string }[];
  sessionsError: boolean;
  members: { id: string; label: string }[];
  phase: AppActivityDetailDto['phase'] | undefined;
}) {
  const onsite = useCreateOnsiteParticipation(activityId);
  const ended = phase === 'ended';
  const operationKey = useOperationKey();
  const [memberId, setMemberId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [positionId, setPositionId] = useState('');
  const [reason, setReason] = useState('');
  const positions = useManagedSessionPositions(activityId, sessionId || undefined);
  const receipt = onsite.data;

  const reset = () => {
    setMemberId('');
    setPositionId('');
    setReason('');
    operationKey.rotate();
  };

  return (
    <Card>
      <CardHeader title="现场补录" subtitle="给到场但没有报名记录的队员补录参与，直接占用名额。" />
      {ended && (
        <p role="status" className="mt-3 text-sm text-ink-2">活动已结束，不能再补录参与。</p>
      )}
      {phase === undefined && (
        <p className="mt-3 text-sm text-ink-2">活动结束后不能补录。提交时会核对活动状态。</p>
      )}
      <fieldset className="mt-3 min-w-0 space-y-3" disabled={ended}>
        <Field label="队员" htmlFor="onsite-member" required hint="只列出到场者或活动组织成员（最多 100 人）">
          <Select
            id="onsite-member"
            value={memberId}
            onChange={(event) => {
              setMemberId(event.target.value);
              operationKey.rotate();
            }}
          >
            <option value="">选择队员</option>
            {members.map((member) => (
              <option key={member.id} value={member.id}>
                {member.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="场次"
          htmlFor="onsite-session"
          required
          error={sessionsError ? '暂时读不到场次' : undefined}
        >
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
                {session.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="岗位"
          htmlFor="onsite-position"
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
          disabled={!memberId || !sessionId || reason.trim().length === 0}
          onClick={() =>
            onsite.mutate(
              {
                operationKey: operationKey.key,
                memberId,
                sessionId,
                positionId: positionId || undefined,
                reason: reason.trim(),
              },
              { onSuccess: reset },
            )
          }
        >
          补录参与
        </Button>
      </fieldset>
      {onsite.isSuccess && receipt && (
        <div className="mt-3 rounded-control bg-ok-tint px-3">
          <KeyValue
            items={[
              {
                label: '报名记录',
                value: <span className="tabular">{shortId(receipt.registrationId)}</span>,
              },
              {
                label: '参与身份',
                value: <span className="tabular">{shortId(receipt.participationIdentityId)}</span>,
              },
              { label: '岗位', value: receipt.positionId ? shortId(receipt.positionId) : '无岗位' },
              {
                label: '批准时间',
                value: <span className="tabular">{fmtDateTimeShort(receipt.approvedAt)}</span>,
              },
            ]}
          />
        </div>
      )}
    </Card>
  );
}

export default function AllocationPage() {
  const { activityId = '' } = useParams();
  const activity = useManagedActivity(activityId);
  const published = activity.data?.activity.statusCode === 'published';
  const memberActivity = useActivityDetail(published ? activityId : undefined);
  // Both reads must agree on the current end time. A hidden activity can still use the server write guard.
  const onsitePhase = memberActivity.isSuccess && published &&
    memberActivity.data.statusCode === 'published' &&
    memberActivity.data.endAt === activity.data?.activity.endAt
    ? memberActivity.data.phase
    : undefined;
  const sessions = useManagedSessions(activityId);
  const members = useMemberOptions(activityId);
  const mode = activity.data?.activity.allocationModeCode;
  const deferred = mode === 'qualification_rank' || mode === 'lottery';
  const hasRegistrationDeadline = Boolean(activity.data?.activity.registrationDeadline);
  const directory = useRegistrationDirectory(activityId, deferred);

  const [pickedSessionId, setPickedSessionId] = useState('');
  const [positionId, setPositionId] = useState('');
  const sessionList = useMemo(() => sessions.data ?? [], [sessions.data]);
  // 场次读回来之前不预选；读到后默认选第一个。
  const sessionId = pickedSessionId || sessionList[0]?.sessionId || '';
  const positions = useManagedSessionPositions(activityId, sessionId || undefined, deferred);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [remembered, setRemembered] = useState<string[]>(() => readRememberedBatches(activityId));
  const [dialog, setDialog] = useState<'commit' | 'void' | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const prepareKey = useOperationKey();
  const commitKey = useOperationKey();
  const voidKey = useOperationKey();
  const batch = useAllocationBatch(activityId, batchId);
  const onReceipt = useCallback(
    (next: AppActivityAllocationBatchDto) => {
      setBatchId(next.batchId);
      setRemembered(rememberBatch(activityId, next.batchId));
    },
    [activityId],
  );
  const prepare = usePrepareAllocationBatch(activityId, onReceipt);
  const commit = useCommitAllocationBatch(activityId, onReceipt);
  const voidBatch = useVoidAllocationBatch(activityId, onReceipt);

  const sessionNames = useMemo(
    () => new Map(sessionList.map((session) => [session.sessionId, session.name])),
    [sessionList],
  );
  const positionNames = useMemo(
    () => new Map((positions.data ?? []).map((position) => [position.positionId, position.name])),
    [positions.data],
  );

  const openBatch = (id: string) => {
    setBatchId(id);
    commitKey.rotate();
    voidKey.rotate();
  };
  const closeDialog = () => {
    setDialog(null);
    setVoidReason('');
  };

  const current = batch.data;
  const candidates = useMemo(
    () => (current ? [...current.candidates].sort(compareCandidates) : []),
    [current],
  );
  const resultCounts = useMemo(() => {
    const counts = { allocated: 0, waitlisted: 0, not_selected: 0 };
    for (const candidate of candidates) {
      if (candidate.resultCode) counts[candidate.resultCode] += 1;
    }
    return counts;
  }, [candidates]);
  const status = current
    ? (BATCH_STATUS[current.statusCode] ?? { label: current.statusCode, tone: 'neutral' as Tone })
    : null;
  const preparingOpen = current?.statusCode === 'preparing';

  return (
    <div className="space-y-5 pb-6">
      <TopBar
        title="分配"
        subtitle={activity.data?.activity.title}
        back={`/manage/activities/${activityId}`}
      />

      <div className="px-4">
        {activity.isPending ? (
          <Skeleton className="h-28 rounded-card" />
        ) : activity.isError ? (
          <ErrorState title="读不到活动信息" error={activity.error} onRetry={() => void activity.refetch()} />
        ) : (
          <Card>
            <HeroFigure
              label="本活动录取方式"
              value={labelOf(ALLOCATION_MODE, mode)}
              caption={MODE_CAPTION[mode ?? ''] ?? '按活动设置执行。'}
            />
            {mode === 'first_come' && (
              <ButtonLink
                to={`/manage/activities/${activityId}/registrations`}
                variant="secondary"
                size="sm"
                className="mt-3"
                icon={<ListChecks size={16} />}
              >
                去审核报名
              </ButtonLink>
            )}
          </Card>
        )}
      </div>

      {deferred && (
        <>
          <Section title="生成批次" hint="冻结候选后先核对，再提交结果。">
            <Card>
              <div className="space-y-3">
                <Field
                  label="场次"
                  htmlFor="allocation-session"
                  required
                  error={sessions.isError ? '暂时读不到场次，请重新加载' : undefined}
                >
                  <Select
                    id="allocation-session"
                    value={sessionId}
                    disabled={sessionList.length === 0}
                    onChange={(event) => {
                      setPickedSessionId(event.target.value);
                      setPositionId('');
                      prepareKey.rotate();
                    }}
                  >
                    <option value="">选择场次</option>
                    {sessionList.map((session) => (
                      <option key={session.sessionId} value={session.sessionId}>
                        {session.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field
                  label="岗位"
                  htmlFor="allocation-position"
                  hint="不选表示场次级批次：按每个人的岗位志愿依次尝试"
                >
                  <Select
                    id="allocation-position"
                    value={positionId}
                    disabled={!sessionId || positions.isPending || positions.isError}
                    onChange={(event) => {
                      setPositionId(event.target.value);
                      prepareKey.rotate();
                    }}
                  >
                    <option value="">不指定岗位</option>
                    {(positions.data ?? []).map((position) => (
                      <option key={position.positionId} value={position.positionId}>
                        {position.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="录取方式" hint="由活动设置决定">
                  <p className="text-base text-ink">{labelOf(ALLOCATION_MODE, mode)}</p>
                </Field>
                {!hasRegistrationDeadline && (
                  <p role="status" className="text-sm text-ink-2">
                    请先设置报名截止时间。报名截止后才能冻结候选。
                  </p>
                )}
                <Button
                  variant={preparingOpen ? 'secondary' : 'primary'}
                  block
                  icon={<Dices size={18} />}
                  loading={prepare.isPending}
                  disabled={!sessionId || !hasRegistrationDeadline}
                  onClick={() =>
                    prepare.mutate(
                      { operationKey: prepareKey.key, sessionId, positionId: positionId || null },
                      { onSuccess: () => prepareKey.rotate() },
                    )
                  }
                >
                  冻结候选
                </Button>
              </div>
            </Card>
          </Section>

          {batchId && (
            <Section title="当前批次">
              {batch.isPending ? (
                <SkeletonList rows={3} />
              ) : batch.isError ? (
                <ErrorState error={batch.error} onRetry={() => void batch.refetch()} />
              ) : current && status ? (
                <div className="space-y-3">
                  <Card>
                    <CardHeader
                      title={`${sessionNames.get(current.sessionId) ?? shortId(current.sessionId)}${current.positionId ? ` · ${positionNames.get(current.positionId) ?? shortId(current.positionId)}` : ' · 场次级'}`}
                      subtitle={`${labelOf(ALLOCATION_MODE, current.modeCode)} · ${current.candidates.length} 位候选`}
                      action={<StatusBadge tone={status.tone}>{status.label}</StatusBadge>}
                    />
                    <KeyValue
                      className="mt-2"
                      items={[
                        ...(current.statusCode === 'committed'
                          ? [
                              {
                                label: '结果',
                                value: `落位 ${resultCounts.allocated} · 候补 ${resultCounts.waitlisted} · 未入选 ${resultCounts.not_selected}`,
                              },
                              {
                                label: '提交时间',
                                value: (
                                  <span className="tabular">{fmtDateTimeShort(current.committedAt)}</span>
                                ),
                              },
                            ]
                          : []),
                        ...(current.randomSeedReveal
                          ? [
                              {
                                label: '抽签校验码',
                                value: (
                                  <span className="break-all text-xs tabular">
                                    {current.randomSeedReveal}
                                  </span>
                                ),
                              },
                            ]
                          : []),
                        ...(current.voidReason ? [{ label: '作废原因', value: current.voidReason }] : []),
                        ...(current.voidedAt
                          ? [
                              {
                                label: '作废时间',
                                value: <span className="tabular">{fmtDateTimeShort(current.voidedAt)}</span>,
                              },
                            ]
                          : []),
                      ]}
                    />
                    {current.statusCode !== 'voided' && (
                      <div className="mt-3 flex gap-2">
                        {preparingOpen && (
                          <Button variant="primary" block onClick={() => setDialog('commit')}>
                            提交分配结果
                          </Button>
                        )}
                        <Button variant="danger" block onClick={() => setDialog('void')}>
                          作废批次
                        </Button>
                      </div>
                    )}
                  </Card>
                  {candidates.length === 0 ? (
                    <EmptyState
                      title="这个批次没有候选"
                      description="冻结时没有符合条件的报名：需要已通过审核、尚未在该场次落位，并且有该场次的志愿。"
                      className="py-8"
                    />
                  ) : (
                    <List>
                      {candidates.map((candidate) => (
                        <CandidateRow
                          key={candidate.participationIdentityId}
                          candidate={candidate}
                          directory={directory.data ?? EMPTY_DIRECTORY}
                          mode={current.modeCode}
                        />
                      ))}
                    </List>
                  )}
                </div>
              ) : null}
            </Section>
          )}

          <Section title="历史批次" hint="本机记住的最近 8 个批次。">
            {remembered.length === 0 ? (
              <EmptyState title="还没有批次" description="冻结候选后会出现在这里。" className="py-8" />
            ) : (
              <List>
                {remembered.map((id) => (
                  <HistoryRow
                    key={id}
                    activityId={activityId}
                    batchId={id}
                    active={id === batchId}
                    sessionNames={sessionNames}
                    onOpen={() => openBatch(id)}
                  />
                ))}
              </List>
            )}
          </Section>
        </>
      )}

      <Section title="现场补录">
        <OnsiteForm
          activityId={activityId}
          sessions={sessionList}
          sessionsError={sessions.isError}
          members={(members.data ?? []).map((member) => ({ id: member.id, label: member.label }))}
          phase={onsitePhase}
        />
      </Section>

      <ConfirmDialog
        open={dialog === 'commit'}
        title="提交分配结果"
        description={`将按规则为 ${candidates.length} 位候选确定结果并占用名额，提交后不可修改。`}
        confirmLabel="提交分配结果"
        loading={commit.isPending}
        onCancel={closeDialog}
        onConfirm={() => {
          if (!current) return;
          commit.mutate(
            { batchId: current.batchId, operationKey: commitKey.key },
            {
              onSuccess: () => {
                commitKey.rotate();
                closeDialog();
              },
            },
          );
        }}
      />

      <Modal
        open={dialog === 'void'}
        onClose={closeDialog}
        title="作废批次"
        description={
          current?.statusCode === 'committed'
            ? '已提交的结果会被撤销：已落位的名额全部释放，相关报名回到待审核，需要重新审批。'
            : '冻结的候选会被丢弃，之后可以重新生成批次。'
        }
        footer={
          <>
            <Button variant="secondary" block onClick={closeDialog} disabled={voidBatch.isPending}>
              返回
            </Button>
            <Button
              variant="danger"
              block
              loading={voidBatch.isPending}
              disabled={voidReason.trim().length === 0}
              onClick={() => {
                if (!current) return;
                voidBatch.mutate(
                  { batchId: current.batchId, operationKey: voidKey.key, reason: voidReason.trim() },
                  {
                    onSuccess: () => {
                      voidKey.rotate();
                      closeDialog();
                    },
                  },
                );
              }}
            >
              作废批次
            </Button>
          </>
        }
      >
        <Field label="作废原因" htmlFor="void-reason" required>
          <Textarea
            id="void-reason"
            value={voidReason}
            maxLength={500}
            placeholder="写清楚为什么要作废"
            onChange={(event) => setVoidReason(event.target.value)}
          />
        </Field>
      </Modal>
    </div>
  );
}
