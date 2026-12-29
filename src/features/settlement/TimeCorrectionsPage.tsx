import { useMemo, useState } from 'react';
import { useHref, useParams } from 'react-router-dom';
import { useCopyToClipboard } from '@/lib/hooks';
import { completeSnapshot, useReadRemainingPages } from './correction-snapshot';
import { isApiError } from '@/api/errors';
import type {
  AppActivityTimeCorrectionJobLinkDto,
  AppActivityTimeCorrectionListItemDto,
} from '@/api/generated/app/types';
import { fmtDateTime, fmtDecimal } from '@/lib/format';
import { TIME_CATEGORY, TIME_CORRECTION_STATUS, TIME_CORRECTION_TYPE, labelOf, toneOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { flattenPages } from '@/lib/query';
import {
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  ErrorState,
  Field,
  Input,
  KeyValue,
  List,
  ListRow,
  LoadMore,
  Meter,
  Section,
  Select,
  Sheet,
  SkeletonList,
  StatusBadge,
  Tag,
  Textarea,
  TopBar,
  toast,
} from '@/ui';
import { SettlementActions } from './SettlementActions';
import {
  isCorrectionCommitBaselineChanged,
  useCommitCorrection,
  useCommitJob,
  useCorrectionLedger,
  useCorrectionJobs,
  useCorrectionSources,
  useEnqueueCommitJob,
  usePrepareCorrection,
  useResubmitCorrection,
  useRetryCommitJob,
  useReviewCorrection,
  useSettlementActivity,
  useSettlementItems,
  useSettlementVersion,
  useSettlementWorkbench,
  useSubmitCorrection,
  useTimeCorrection,
  useTimeCorrections,
  useTimeLedger,
  useTimeSettlementWorkbench,
} from './api';
import {
  absenceResult, correctionTargets, hasResultChange, parsePoints, pointsResult, verifyResultCorrection, type AttendanceTarget,
} from './correction-absence';
import { CORRECTION_ACTION, CORRECTION_JOB_STAGE } from './dict';
import { segmentContext, verifySegments, type CorrectionEntry as RootEntry } from './segment-correction';
import { SegmentComparison, SegmentEditor } from './SegmentEditor';

interface IdentityOption {
  id: string;
  label: string;
}

interface CorrectionApplication {
  applicationId: string;
  postingBatchId: string;
  settlementVersionId: string;
}

interface FormInitial {
  absent: boolean;
  points: string | null;
  target: string | null;
  seconds: Record<string, number>;
  changeReason: string;
  reason: string;
}

const segmentCorrectionNotice =
  '本次结算按贡献分规则计分。更正需要核对原始打卡时段和分配记录。修改时段后需重新审核，已核定的贡献分保留。';

const minutesOf = (seconds: number) => fmtDecimal(seconds / 60);
const hoursOf = (seconds: number) => fmtDecimal(seconds / 3600);

function changeSetOf(
  baseVersionId: string,
  baseHash: string,
  changeReason: string,
  entries: RootEntry[],
  seconds: Record<string, number>,
  result: ReturnType<typeof absenceResult> | null,
) {
  return {
    schemaVersion: 2,
    results: result ? [result] : [],
    segments: [],
    timeCorrection: {
      baseSettlementVersionId: baseVersionId,
      baseTimeLedgerHash: baseHash,
      reason: changeReason.trim(),
      items: entries.map((entry) => ({
        rootEntryId: entry.id,
        recognizedSeconds: seconds[entry.id] ?? entry.effectiveSeconds,
      })),
    },
  };
}

function AbsenceEffect({ name, points }: { name: string; points: number }) {
  return (
    <Card className="space-y-1 break-words text-base">
      <p className="font-medium">{name} · 到场 → 缺席</p>
      <p>仅此场次四类时长归零，认定贡献从 {fmtDecimal(points)} 分变为 0 分。</p>
      <p className="text-sm text-ink-2">更正生效后需重新完成结算。失去评价资格时，原评价保留，不能再修改。</p>
    </Card>
  );
}

function PointsEffect({ name, before, after }: { name: string; before: number; after: string }) {
  return (
    <Card className="space-y-1 break-words text-base">
      <p className="font-medium">{name}</p>
      <p>认定贡献分从 {fmtDecimal(before)} 分改为 {fmtDecimal(after)} 分。</p>
      <p className="text-sm text-ink-2">出勤和时长不变。实际入账仍受每日上限限制。</p>
    </Card>
  );
}

/** 发起 / 重新提交更正申请的表单。 */
function CorrectionFormSheet({
  open,
  onClose,
  title,
  description,
  baseVersionId,
  baseHash,
  entries,
  identityOptions,
  targets,
  targetStatus,
  initial,
  lockTarget = false,
  pointsOnly = false,
  available,
  pending,
  submitLabel,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: string;
  baseVersionId: string;
  baseHash: string;
  entries: RootEntry[];
  identityOptions: IdentityOption[];
  targets: Map<string, AttendanceTarget>;
  targetStatus: string;
  initial: FormInitial | null;
  lockTarget?: boolean;
  pointsOnly?: boolean;
  available: boolean;
  pending: boolean;
  submitLabel: string;
  onSubmit: (vars: {
    requestTypeCode: 'time' | 'result' | 'points';
    participationIdentityId: string | null;
    requestedChangeJson: Record<string, unknown>;
    reason: string;
  }) => void;
}) {
  const [target, setTarget] = useState('');
  const [absent, setAbsent] = useState(false);
  const [points, setPoints] = useState('');
  const [minutes, setMinutes] = useState<Record<string, string>>({});
  const [changeReason, setChangeReason] = useState('');
  const [reason, setReason] = useState('');
  const [seeded, setSeeded] = useState<string | null>(null);

  const seedKey = open ? JSON.stringify(initial ?? {}) : null;
  if (!open && seeded !== null) setSeeded(null);
  if (open && seeded !== seedKey) {
    setSeeded(seedKey);
    setTarget(initial?.target ?? '');
    setAbsent(initial?.absent ?? false);
    setPoints(initial?.points ?? '');
    setMinutes(
      pointsOnly ? {} : Object.fromEntries(
        entries.map((entry) => [entry.id, minutesOf(initial?.seconds[entry.id] ?? entry.effectiveSeconds)]),
      ),
    );
    setChangeReason(initial?.changeReason ?? '');
    setReason(initial?.reason ?? '');
  }
  if (!open) return null;

  const labelOfIdentity = (identityId: string) =>
    identityOptions.find((option) => option.id === identityId)?.label ?? '队员信息暂不可用';
  const prior = targets.get(target);
  const seconds: Record<string, number> = {};
  const invalidEntries: string[] = [];
  const changed: string[] = [];
  // 只改贡献分时不经过分钟输入框，提交时直接取所有分录当前有效的秒数。
  for (const entry of pointsOnly ? [] : entries) {
    if (absent) {
      seconds[entry.id] = entry.identityId === target ? 0 : entry.effectiveSeconds;
      continue;
    }
    const raw = minutes[entry.id];
    const value = raw === undefined ? entry.effectiveSeconds / 60 : Number(raw);
    if (!Number.isFinite(value) || value < 0 || value > 1440) {
      invalidEntries.push(entry.id);
      seconds[entry.id] = entry.effectiveSeconds;
      continue;
    }
    const next = raw === undefined ? entry.effectiveSeconds : Math.round(value * 60);
    seconds[entry.id] = next;
    if (next !== entry.effectiveSeconds) changed.push(entry.id);
  }
  const changeReasonError =
    changeReason.trim().length === 0
      ? '请写明这次改了什么'
      : changeReason.length > 500
        ? '变更说明不能超过 500 字'
        : undefined;
  const reasonLimit = pointsOnly ? 500 : 1024;
  const reasonError = !reason.trim() ? '请写明申请理由'
    : reason.length > reasonLimit ? `申请理由不能超过 ${reasonLimit} 字` : undefined;
  const newPoints = parsePoints(points.trim());
  const pointsError = !newPoints ? '请填写 0 到 999 之间的分数，最多两位小数'
    : Number(newPoints) === prior?.points ? '更正后的贡献分与当前相同' : undefined;
  const scoreChange = pointsOnly && prior ? pointsResult(target, prior, newPoints, reason) : null;
  const invalid = !!reasonError || (pointsOnly ? !scoreChange
    : invalidEntries.length > 0 || !!changeReasonError || (absent ? !prior : changed.length === 0));
  const canSubmit = available && (!lockTarget || initial !== null);
  const options = pointsOnly
    ? identityOptions.filter(({ id }) => targets.get(id)?.serviceHours != null)
    : identityOptions;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      footer={
        <SettlementActions onCancel={onClose} busy={pending}>
          <Button
            variant="primary"
            block
            loading={pending}
            disabled={invalid || !canSubmit}
            onClick={() => {
              if (!canSubmit || invalid) return;
              const result = pointsOnly ? scoreChange : absent && prior ? absenceResult(target, prior, changeReason) : null;
              onSubmit({
                requestTypeCode: pointsOnly ? 'points' : result ? 'result' : 'time',
                participationIdentityId: lockTarget && initial ? initial.target : target === '' ? null : target,
                requestedChangeJson: changeSetOf(baseVersionId, baseHash, pointsOnly ? reason : changeReason, entries, seconds, result),
                reason: reason.trim(),
              });
            }}
          >
            {submitLabel}
          </Button>
        </SettlementActions>
      }
    >
      <div className="space-y-4">
        {!available && <p role="alert" className="text-sm text-warn-ink">入账记录正在核对或版本已更新。请关闭表单，确认最新入账记录后重新打开。</p>}
        {lockTarget && initial ? (
          <KeyValue items={[{
            label: '更正目标',
            value: initial.target === null ? '整场活动' : labelOfIdentity(initial.target),
          }]} />
        ) : (
          <Field label="更正目标" htmlFor="correction-target" required={pointsOnly}
            hint={pointsOnly ? '仅限已到场且记录完整的队员。同一人同一场次只能有一份处理中的申请。' : '选择一名到场队员和场次，才能更正为缺席。同一目标只能有一张处理中的申请。'}>
            <Select id="correction-target" value={target} onChange={(event) => {
              setAbsent(false);
              setPoints('');
              if (pointsOnly && target) setReason('');
              setTarget(event.target.value);
            }}>
              <option value="">{pointsOnly ? '请选择队员和场次' : '整场活动'}</option>
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {!lockTarget && targetStatus && <p role="status" className="text-sm text-ink-2">{targetStatus}</p>}
        {pointsOnly && !targetStatus && !options.length && (
          <p role="status" className="text-sm text-ink-2">暂无可单独更正贡献分的到场队员。</p>
        )}
        {!pointsOnly && prior && (!lockTarget || initial?.absent) && (
          <Checkbox
            label="将本场次的到场结果改为缺席"
            description={changed.length || invalidEntries.length
              ? '请先还原手动修改的时长，再单独更正出席结果。'
              : '只改时长请勿勾选。原始打卡记录会保留。'}
            checked={absent}
            disabled={pending || lockTarget || changed.length > 0 || invalidEntries.length > 0}
            onChange={setAbsent}
          />
        )}
        {pointsOnly ? (
          prior && (
            <div className="space-y-3">
              <Field label="更正后的贡献分" htmlFor="correction-points" required
                hint={`当前 ${fmtDecimal(prior.points)} 分。填写 0 到 999，最多两位小数。`}
                error={points ? pointsError : undefined}>
                <Input id="correction-points" inputMode="decimal" value={points}
                  placeholder="填写更正后的分数" invalid={!!points && !!pointsError}
                  onChange={(event) => setPoints(event.target.value)} />
              </Field>
              {newPoints && !pointsError && (
                <PointsEffect name={labelOfIdentity(target)} before={prior.points} after={newPoints} />
              )}
            </div>
          )
        ) : absent ? (
          prior ? <AbsenceEffect name={labelOfIdentity(target)} points={prior.points} /> : (
            <p role="status">当前无法核对到场结果，请关闭后重新读取。</p>
          )
        ) : (
          <div className="space-y-2">
            <h3 className="text-md font-semibold text-ink">分类时长</h3>
            <p className="text-sm text-ink-2">按分钟填写认定时长。只改时长不会把到场改成缺席。</p>
            {entries.map((entry) => (
              <Card key={entry.id} className="bg-surface-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-base font-medium text-ink">
                      {labelOfIdentity(entry.identityId)}
                    </div>
                    <div className="mt-0.5 text-sm text-ink-2">
                      {labelOf(TIME_CATEGORY, entry.categoryCode)} · 当前 {minutesOf(entry.effectiveSeconds)}{' '}
                      分钟（{hoursOf(entry.effectiveSeconds)} 小时）
                    </div>
                  </div>
                  {changed.includes(entry.id) && <Tag>改动</Tag>}
                </div>
                <Field label="认定时长（分钟）" htmlFor={`entry-${entry.id}`} className="mt-3">
                  <Input
                    id={`entry-${entry.id}`}
                    type="number"
                    inputMode="numeric"
                    step="1"
                    min="0"
                    max="1440"
                    value={minutes[entry.id] ?? ''}
                    invalid={invalidEntries.includes(entry.id)}
                    onChange={(event) => setMinutes((value) => ({ ...value, [entry.id]: event.target.value }))}
                  />
                </Field>
              </Card>
            ))}
            {invalidEntries.length > 0 && (
              <p className="text-sm text-danger-ink">认定时长要在 0 到 1440 分钟之间。</p>
            )}
            {changed.length === 0 && invalidEntries.length === 0 && (
              <p className="text-sm text-ink-2">还没有改动任何条目。</p>
            )}
          </div>
        )}

        {!pointsOnly && <Field
          label="变更说明"
          htmlFor="correction-change-reason"
          required
          error={changeReasonError}
          hint="写进变更集，审核人会看到"
        >
          <Textarea
            id="correction-change-reason"
            value={changeReason}
            maxLength={500}
            invalid={!!changeReasonError}
            placeholder="例如：末段签退时间与现场记录不一致，按现场记录认定"
            onChange={(event) => setChangeReason(event.target.value)}
          />
        </Field>}
        <Field label="申请理由" htmlFor="correction-reason" required error={reason ? reasonError : undefined}>
          <Textarea
            id="correction-reason"
            value={reason}
            invalid={!!reason && !!reasonError}
            maxLength={reasonLimit}
            placeholder={pointsOnly ? '写明调整贡献分的原因和依据' : '例如：队员反映末段提前离场，现场记录可以佐证'}
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </div>
    </Sheet>
  );
}

/** 后台生效任务的进度。 */
function JobPanel({
  activityId,
  requestId,
  jobId,
}: {
  activityId: string;
  requestId: string;
  jobId: string;
}) {
  const job = useCommitJob(activityId, requestId, jobId);
  const retry = useRetryCommitJob(activityId);
  if (job.isPending) return <SkeletonList rows={1} />;
  if (job.isError) {
    return (
      <ErrorState
        title="任务状态读取失败"
        error={job.error}
        onRetry={() => void job.refetch()}
        className="py-6"
      />
    );
  }
  const data = job.data;
  if (!data) return null;
  return (
    <Card className="space-y-3 bg-surface-2">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-ink">后台生效任务</span>
        <StatusBadge tone={toneOf(CORRECTION_JOB_STAGE, data.stage)}>
          {labelOf(CORRECTION_JOB_STAGE, data.stage)}
        </StatusBadge>
      </div>
      <Meter
        value={data.completedUnits}
        max={data.totalUnits}
        tone={data.stage === 'failed' ? 'danger' : data.stage === 'applied' ? 'ok' : 'navy'}
        label={`第 ${data.attempt} 次尝试`}
        valueLabel={`${data.completedUnits} / ${data.totalUnits}`}
      />
      <p className="text-sm text-ink-2">
        {data.stage === 'applied'
          ? '更正已生效，请重新完成结算。'
          : data.stage === 'failed'
            ? data.retryAllowed
              ? '这次尝试没有生效，可以重试。'
              : '这次尝试没有生效，且不能重试。'
            : '任务在后台推进，页面会自动刷新。'}
      </p>
      {data.stage === 'failed' && data.retryAllowed && (
        <Button
          variant="secondary"
          loading={retry.isPending}
          onClick={() => retry.mutate({ requestId, jobId })}
        >
          重试
        </Button>
      )}
    </Card>
  );
}

export default function TimeCorrectionsPage() {
  const { activityId = '' } = useParams<{ activityId: string }>();
  const reviewHref = useHref(`/manage/activities/${activityId}/time-corrections`);
  const { copy, copied } = useCopyToClipboard();
  const timeWorkbench = useTimeSettlementWorkbench(activityId);
  const posted = timeWorkbench.data?.run?.currentPostedVersionId;
  // 终审人按已入账版本查看这一笔更正，无须生成草稿或打开负责人名单。
  const reviewerOnly = !!posted && timeWorkbench.data?.run?.viewerIsOwner === false;
  const ownerScope = !timeWorkbench.isPending && !reviewerOnly ? activityId : undefined;
  const activity = useSettlementActivity(ownerScope);
  const settlement = useSettlementWorkbench(ownerScope);

  const access = reviewerOnly || timeWorkbench.isPending ? timeWorkbench : settlement;
  const workbenchUnavailable = access.isPending || access.isError;
  const isOwner = !!ownerScope && activity.data?.myResponsibility?.responsibilityType === 'owner';
  const baseVersionId = workbenchUnavailable ? '' : reviewerOnly ? posted : (settlement.data?.posted?.id ?? '');
  const runStatus = settlement.data?.run?.statusCode ?? 'not_started';
  const canCreate = isOwner && (runStatus === 'posted' || runStatus === 'closed' || runStatus === 'correction_open');
  const backgroundDisabled = reviewerOnly
    ? timeWorkbench.data?.run?.correctionBackgroundDisabled === true
    : settlement.data?.gaps?.some(
    (gap) => gap.gapCode === 'human_correction_background_disabled',
  ) === true;
  const queryBackgroundJobs = !workbenchUnavailable && (!!settlement.data || reviewerOnly) && !backgroundDisabled;

  const listEnabled = !workbenchUnavailable && (isOwner || !!baseVersionId);
  const list = useTimeCorrections(activityId, isOwner ? '' : baseVersionId, listEnabled);
  const requests = useMemo(() => flattenPages(list.data?.pages), [list.data]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState<'time' | 'points' | null>(null);
  const [resubmitting, setResubmitting] = useState(false);
  const [editor, setEditor] = useState<{
    baseVersionId: string;
    baseHash: string;
    identityId: string;
    requestId?: string;
  } | null>(null);
  const [formBaseline, setFormBaseline] = useState<{
    baseVersionId: string; baseHash: string; entries: RootEntry[]; initial: FormInitial | null;
  } | null>(null);
  const [note, setNote] = useState('');
  const [confirmCommit, setConfirmCommit] = useState(false);
  const [applications, setApplications] = useState<Record<string, CorrectionApplication>>({});
  const [openedJob, setOpenedJob] = useState<AppActivityTimeCorrectionJobLinkDto | null>(null);
  const jobs = useCorrectionJobs(activityId, undefined, queryBackgroundJobs && !reviewerOnly);

  const detail = useTimeCorrection(activityId, selectedId ?? undefined, !!selectedId);
  const selected = detail.data ?? null;

  // 更正要基于已入账版本的时长根分录；更正账本里记着已经生效过的调整。
  const latestRevision = timeWorkbench.data?.latestRevision ?? null;
  const rootRevisionId = baseVersionId ? latestRevision?.timeRevisionId : undefined;
  const ledger = useTimeLedger(activityId, rootRevisionId);
  const report = useCorrectionLedger(activityId, baseVersionId || undefined);
  useReadRemainingPages(ledger);
  useReadRemainingPages(report);

  const { entries, baseHash } = useMemo(() => {
    const root = ledger.isSuccess && !ledger.hasNextPage ? completeSnapshot(ledger.data?.pages) : null;
    const corrections = report.isSuccess && !report.hasNextPage ? completeSnapshot(report.data?.pages) : null;
    const absent = report.data === undefined && isApiError(report.error) &&
      report.error.status === 404 && report.error.code === 20230;
    const empty = { entries: [] as RootEntry[], baseHash: '' };
    if ((posted && posted !== baseVersionId) || !root || root.head.timeRevisionId !== rootRevisionId || root.head.entryCount !== root.rows.length) return empty;
    // The root ledger is sufficient for the first correction only. A corrected version must
    // explicitly refer to this exact root, and its complete report must include every replacement.
    if (!corrections && (!absent || latestRevision?.settlementVersionId !== baseVersionId)) return empty;
    if (corrections && (corrections.head.settlementVersionId !== baseVersionId ||
        corrections.head.rootManifestId !== root.head.manifestId)) return empty;
    const effective = new Map(root.rows.map((entry) => [entry.id, entry.recognizedSeconds]));
    if (corrections) {
      const credits = corrections.rows.filter((row) => row.entryTypeCode === 'credit');
      if (credits.length !== root.rows.length || new Set(credits.map((row) => row.rootEntryId)).size !== root.rows.length ||
          credits.some((row) => !effective.has(row.rootEntryId))) return empty;
      for (const row of credits) effective.set(row.rootEntryId, row.secondsDelta);
    }
    return {
      entries: root.rows.map((row): RootEntry => ({
        id: row.id, identityId: row.participationIdentityId, categoryCode: row.categoryCode,
        effectiveSeconds: effective.get(row.id) ?? row.recognizedSeconds,
      })),
      baseHash: corrections?.head.contentHash ?? root.head.contentHash,
    };
  }, [ledger.isSuccess, ledger.hasNextPage, ledger.data, report.isSuccess, report.hasNextPage,
    report.data, report.error, rootRevisionId, latestRevision?.settlementVersionId, baseVersionId, posted]);
  const rootsLoading = (!!rootRevisionId && (ledger.isPending || ledger.isFetching || (ledger.hasNextPage && !ledger.isError))) ||
    (!!baseVersionId && (report.isPending || report.isFetching || (report.hasNextPage && !report.isError))) ||
    settlement.isFetching || timeWorkbench.isFetching;
  const rootsReady = !rootsLoading && entries.length > 0;
  const rereadLedger = () => {
    void Promise.all([...(ownerScope ? [settlement.refetch()] : []), timeWorkbench.refetch(),
      ...(rootRevisionId ? [ledger.refetch()] : []), ...(baseVersionId ? [report.refetch()] : [])]);
  };

  const resultChange = !!selected && hasResultChange(selected);
  const targetOnly = reviewerOnly && selected?.requestTypeCode === 'points';
  const needResults = !!creating || resubmitting || (resultChange && !targetOnly);
  const version = useSettlementVersion(activityId, baseVersionId, needResults);
  // 政策计分的版本只能走逐段更正。普通结算仍可按原分类更正。
  const policyVersion = !!baseVersionId && (
    settlement.data?.contributionProof?.regimeCode === 'policy_v1' ||
    (version.data?.version?.id === baseVersionId && version.data.contributionProof?.regimeCode === 'policy_v1')
  );
  const segmentRequest = selected?.requestedChangeJson?.schemaVersion === 3;
  const canStart = canCreate && !policyVersion;
  const needSegmentTargets = !!editor || (segmentRequest && selected?.baseSettlementVersionId === baseVersionId);
  const canSubmitForm = canStart && rootsReady && formBaseline?.baseVersionId === baseVersionId &&
    formBaseline.baseHash === baseHash && !(resubmitting && segmentRequest);
  const itemsQuery = useSettlementItems(activityId, {}, !!baseVersionId && (!reviewerOnly || needResults), baseVersionId);
  const pages = itemsQuery.data?.pages;
  const pagesAligned = !!pages?.length && pages.every((page, i) =>
    page.page === i + 1 && page.pageSize === pages[0].pageSize && page.total === pages[0].total);
  useReadRemainingPages({
    data: itemsQuery.data,
    hasNextPage: (needResults || needSegmentTargets) && pagesAligned && itemsQuery.hasNextPage,
    isFetching: itemsQuery.isFetching, isError: itemsQuery.isError, fetchNextPage: itemsQuery.fetchNextPage,
  });
  const checkingResults = needResults && (itemsQuery.isFetching || version.isFetching ||
    (pagesAligned && itemsQuery.hasNextPage && !itemsQuery.isError));
  const targetStatus = checkingResults
    ? '正在核对各场次的到场结果。'
    : itemsQuery.isError || version.isError || !pagesAligned || version.data?.version?.id !== baseVersionId
      ? '到场结果还未核实。需要更正出席或贡献分时，请关闭后重新加载。'
      : version.data?.contributionProof
        ? segmentCorrectionNotice
        : '';
  const targets = useMemo(() => {
    const none = new Map<string, AttendanceTarget>();
    if (!needResults || !pagesAligned || !itemsQuery.isSuccess || itemsQuery.isFetching ||
        itemsQuery.hasNextPage || !version.isSuccess || version.isFetching ||
        version.data?.version?.id !== baseVersionId || version.data?.contributionProof) return none;
    const items = flattenPages(pages);
    if (items.length !== pages[0].total || new Set(items.map(i => i.identityId)).size !== items.length) return none;
    return correctionTargets(items, entries);
  }, [needResults, pagesAligned, itemsQuery.isSuccess, itemsQuery.isFetching, itemsQuery.hasNextPage,
    version.isSuccess, version.isFetching, version.data, baseVersionId, pages, entries]);
  const reviewedResult = useMemo(
    () => resultChange ? verifyResultCorrection(selected, entries, targets, targetOnly) : null,
    [resultChange, selected, entries, targets, targetOnly],
  );
  const identityOptions = useMemo<IdentityOption[]>(
    () => reviewerOnly && !needResults
      ? selected?.participationIdentityId && selected.reviewTargetLabel?.trim()
        ? [{ id: selected.participationIdentityId, label: selected.reviewTargetLabel }]
        : []
      : flattenPages(itemsQuery.data?.pages).map((item) => ({
        id: item.identityId,
        label: `${item.member.label} · ${item.session.name}`,
      })),
    [itemsQuery.data, reviewerOnly, needResults, selected],
  );

  const submit = useSubmitCorrection(activityId);
  const resubmit = useResubmitCorrection(activityId);
  const review = useReviewCorrection(activityId);
  const prepare = usePrepareCorrection(activityId);
  const commit = useCommitCorrection(activityId);
  const enqueue = useEnqueueCommitJob(activityId);

  const labelOfIdentity = (identityId: string) =>
    identityOptions.find((option) => option.id === identityId)?.label ?? '队员信息暂不可用';

  /** 申请里改了哪些分录：与当前有效时长逐条比对。 */
  const changedRows = useMemo(() => {
    const changeSet = selected?.requestedChangeJson;
    const timeCorrection = changeSet?.timeCorrection;
    if (!timeCorrection || typeof timeCorrection !== 'object') return [];
    const items = (timeCorrection as { items?: unknown }).items;
    if (!Array.isArray(items)) return [];
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const sameBase = selected?.baseSettlementVersionId === baseVersionId;
    return items
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const row = item as { rootEntryId?: unknown; recognizedSeconds?: unknown };
        const entry = typeof row.rootEntryId === 'string' ? byId.get(row.rootEntryId) : undefined;
        if (!entry || typeof row.recognizedSeconds !== 'number') return null;
        if (sameBase && row.recognizedSeconds === entry.effectiveSeconds) return null;
        return { entry, requested: row.recognizedSeconds };
      })
      .filter((row): row is { entry: RootEntry; requested: number } => row !== null);
  }, [selected, entries, baseVersionId]);

  const viewerAction = selected?.viewerAction;
  const canApply =
    (selected?.statusCode === 'approved' && viewerAction === 'prepare') ||
    (selected?.statusCode === 'applying' && viewerAction === 'resume');
  const application = canApply && selectedId ? applications[selectedId] : undefined;
  const requestJobs = useCorrectionJobs(activityId, selectedId ?? undefined, queryBackgroundJobs && !!application);
  const jobId = queryBackgroundJobs ? requestJobs.data?.pages[0]?.items[0]?.jobId : undefined;
  const commitConflict = !!selected && commit.variables?.requestId === selected.requestId &&
    isCorrectionCommitBaselineChanged(commit.error);
  const noBackgroundJob = requestJobs.isSuccess && !requestJobs.isFetching && !jobId;
  const canCommit = !commitConflict && (backgroundDisabled || (queryBackgroundJobs && noBackgroundJob));
  const jobLinks = flattenPages(jobs.data?.pages);
  const jobsForbidden = isApiError(jobs.error) && [401, 403].includes(jobs.error.status);
  const showJobs = queryBackgroundJobs && !reviewerOnly && !jobsForbidden &&
    (jobs.isPending || jobs.isError || jobLinks.length > 0 || jobs.hasNextPage);
  const selectedStatus = selected?.statusCode ?? '';
  const reviewChange = selected?.requestedChangeJson?.timeCorrection as
    { baseTimeLedgerHash?: unknown; items?: unknown; reason?: unknown } | undefined;
  const changeNote = asText(reviewChange?.reason);
  const showChangeNote = selected?.requestedChangeJson?.schemaVersion === 2 && !!changeNote &&
    changeNote !== asText(selected.reason) &&
    !(reviewedResult && selectedStatus !== 'applied' && changeNote === reviewedResult.reason);
  const reviewRows = Array.isArray(reviewChange?.items) ? reviewChange.items as Array<{
    rootEntryId?: unknown; recognizedSeconds?: unknown;
  } | null> : [];
  const reviewIds = new Set(reviewRows.map((row) => row?.rootEntryId));
  const segmentIdentity = editor?.identityId ?? (needSegmentTargets ? selected?.participationIdentityId ?? '' : '');
  const sourceQuery = useCorrectionSources(activityId, baseVersionId, segmentIdentity);
  useReadRemainingPages(sourceQuery);
  const segmentLoading = needSegmentTargets && (rootsLoading || itemsQuery.isFetching ||
    (pagesAligned && itemsQuery.hasNextPage && !itemsQuery.isError) ||
    (!!segmentIdentity && (sourceQuery.isFetching || (sourceQuery.hasNextPage && !sourceQuery.isError))));
  const segmentTargets = useMemo(() => {
    if (reviewerOnly) return identityOptions;
    if (!pagesAligned || !itemsQuery.isSuccess || itemsQuery.hasNextPage || !pages ||
      identityOptions.length !== pages[0].total || new Set(identityOptions.map(o => o.id)).size !== identityOptions.length) return [];
    const ids = new Set(entries.map(e => e.identityId));
    return identityOptions.filter(o => ids.has(o.id));
  },[pagesAligned, itemsQuery.isSuccess, itemsQuery.hasNextPage, pages, identityOptions, entries, reviewerOnly]);
  const source = useMemo(() => !sourceQuery.isSuccess || sourceQuery.hasNextPage || !segmentIdentity ||
    !segmentTargets.some(option => option.id === segmentIdentity) ? null :
    segmentContext({ activityId, identityId: segmentIdentity, baseVersionId, baseHash, entries }, sourceQuery.data.pages),
    [sourceQuery.isSuccess, sourceQuery.hasNextPage, sourceQuery.data, segmentIdentity, segmentTargets,
     activityId, baseVersionId, baseHash, entries]);
  const verified = useMemo(() => (source && selected && segmentRequest ? verifySegments(source, selected) : null),
    [source, selected, segmentRequest]);
  const canReviewFullChange = (!segmentRequest || (!!verified && !segmentLoading)) && rootsReady && (!resultChange || !!reviewedResult) &&
    selected?.baseSettlementVersionId === baseVersionId &&
    reviewChange?.baseTimeLedgerHash === baseHash && reviewRows.length === entries.length &&
    reviewIds.size === entries.length && entries.every((entry) => reviewIds.has(entry.id)) &&
    reviewRows.every((row) => typeof row?.recognizedSeconds === 'number');
  const openDetail = (requestId: string) => {
    setSelectedId(requestId);
    setConfirmCommit(false);
    setNote('');
  };

  const resubmitInitial = useMemo<FormInitial | null>(() => {
    if (!selected || !selected.requestedChangeJson || (resultChange && !canReviewFullChange)) return null;
    const target = selected.participationIdentityId;
    if (target !== null && (typeof target !== 'string' || target.length === 0)) return null;
    const changeSet = selected.requestedChangeJson;
    const timeCorrection = changeSet?.timeCorrection;
    const items =
      timeCorrection && typeof timeCorrection === 'object'
        ? (timeCorrection as { items?: unknown }).items
        : undefined;
    const seconds: Record<string, number> = {};
    if (Array.isArray(items)) {
      for (const item of items) {
        if (item && typeof item === 'object') {
          const row = item as { rootEntryId?: unknown; recognizedSeconds?: unknown };
          if (typeof row.rootEntryId === 'string' && typeof row.recognizedSeconds === 'number')
            seconds[row.rootEntryId] = row.recognizedSeconds;
        }
      }
    }
    const changeReason =
      timeCorrection &&
      typeof timeCorrection === 'object' &&
      typeof (timeCorrection as { reason?: unknown }).reason === 'string'
        ? (timeCorrection as { reason: string }).reason
        : '';
    return {
      absent: reviewedResult?.points === null,
      points: reviewedResult?.points ?? null,
      target,
      seconds,
      changeReason,
      reason: asText(selected.reason) ?? '',
    };
  }, [selected, resultChange, canReviewFullChange, reviewedResult]);

  const startCorrection = (kind: 'time' | 'points') => {
    if (!canStart || !rootsReady) return;
    setFormBaseline({ baseVersionId, baseHash, entries, initial: null });
    setCreating(kind);
  };

  if (workbenchUnavailable) {
    const forbidden = isApiError(access.error) && access.error.isForbidden;
    return (
      <div className="space-y-6 pb-8">
        <TopBar title="时长与贡献分更正" back={reviewerOnly ? "/" : `/manage/activities/${activityId}`} />
        <Section title="当前状态">
          <Card>
            {access.isPending ? (
              <SkeletonList rows={1} />
            ) : (
              <ErrorState
                title={forbidden ? '没有权限读取结算状态' : '暂时读不到结算状态'}
                description={forbidden ? '如需查看，请联系管理员核对权限。' : undefined}
                error={access.error}
                onRetry={forbidden ? undefined : () => void access.refetch()}
              />
            )}
          </Card>
        </Section>
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-8">
      <TopBar
        title="时长与贡献分更正"
        subtitle={activity.data?.activity?.id === activityId ? activity.data?.activity?.title : undefined}
        back={reviewerOnly ? '/' : `/manage/activities/${activityId}`}
      />

      <Section title={canCreate ? '发起更正' : '当前状态'}>
        <div className="space-y-3">
          <p className="text-sm text-ink-2">
            {canCreate && policyVersion
              ? segmentCorrectionNotice
              : canStart
              ? '更正经审核生效后，原入账版本会被替换，需要重新关账。'
              : baseVersionId && !isOwner
                ? '本场更正由活动负责人发起。'
                : baseVersionId
                ? runStatus === 'posting'
                  ? '活动已有入账记录，当前更正还在处理中。'
                  : '活动已有入账记录，当前状态不能发起更正。'
                : '活动还没有已入账的结算版本，现在不能发起更正。'}
          </p>
          {canCreate && (
            <fieldset aria-label="选择更正内容" disabled={!rootsReady} className="min-w-0 disabled:opacity-50">
              <List>
                {canStart && (
                  <>
                    <ListRow
                      title="更正时长或出席"
                      onClick={() => startCorrection('time')}
                    />
                    <ListRow
                      title="单独更正贡献分"
                      onClick={() => startCorrection('points')}
                    />
                  </>
                )}
                <ListRow
                  title="发起逐段更正"
                  onClick={() => {
                    if (rootsReady) setEditor({ baseVersionId, baseHash, identityId: '' });
                  }}
                />
              </List>
            </fieldset>
          )}
          {canCreate && !rootsReady && (
            <div className="space-y-2">
              <p className="text-sm text-ink-2">{rootsLoading
                ? '正在读取已入账版本的完整时长明细'
                : '无法核对完整入账记录，暂时不能提交更正或通过审核。'}</p>
              {!rootsLoading && <Button variant="secondary" onClick={rereadLedger}>重新读取入账记录</Button>}
            </div>
          )}
        </div>
      </Section>

      {showJobs && (
        <Section title="我提交的后台更正任务">
          {jobs.isPending ? (
            <SkeletonList rows={1} />
          ) : jobs.isError && !jobs.isFetchNextPageError ? (
            <ErrorState title="后台更正任务加载失败" error={jobs.error} onRetry={() => void jobs.refetch()} />
          ) : (
            <>
              <List>
                {jobLinks.map((job, index) => (
                  <ListRow
                    key={job.jobId}
                    title={`更正进度 · 第 ${index + 1} 项`}
                    subtitle={fmtDateTime(job.createdAt)}
                    onClick={() => setOpenedJob(job)}
                  />
                ))}
              </List>
              {jobs.isFetchNextPageError ? (
                <ErrorState title="更多更正任务加载失败" error={jobs.error} onRetry={() => void jobs.fetchNextPage()} />
              ) : (
                <LoadMore
                  loading={jobs.isFetchingNextPage}
                  hasMore={jobs.hasNextPage}
                  onClick={() => void jobs.fetchNextPage()}
                />
              )}
            </>
          )}
        </Section>
      )}

      <Sheet open={!!openedJob} onClose={() => setOpenedJob(null)} title="后台更正进度">
        {openedJob && (
          <JobPanel activityId={activityId} requestId={openedJob.requestId} jobId={openedJob.jobId} />
        )}
      </Sheet>

      <Section title="更正申请" hint={isOwner ? undefined : baseVersionId ? '当前已入账版本的申请' : undefined}>
        {!listEnabled ? (
          <p className="text-sm text-ink-2"><span>现在看不了更正申请</span>。负责人可以看全部申请，审核人要等结算入账后才能按版本查看。</p>
        ) : list.isPending ? (
          <SkeletonList rows={4} />
        ) : list.isError ? (
          <Card>
            <ErrorState title="更正申请加载失败" error={list.error} onRetry={() => void list.refetch()} />
          </Card>
        ) : requests.length === 0 ? (
          <p className="text-sm text-ink-2" role="status">
            <span>还没有更正申请</span>
            {!baseVersionId && '，结算入账后再来查看。'}
          </p>
        ) : (
          <>
            <List>
              {requests.map((request) => (
                <RequestRow
                  key={request.requestId}
                  request={request}
                  onOpen={() => openDetail(request.requestId)}
                />
              ))}
            </List>
            <LoadMore
              loading={list.isFetchingNextPage}
              hasMore={list.hasNextPage}
              onClick={() => void list.fetchNextPage()}
              endLabel={`共 ${list.data?.pages[0]?.total ?? requests.length} 张申请`}
            />
          </>
        )}
      </Section>

      <CorrectionFormSheet
        open={!!creating}
        onClose={() => setCreating(null)}
        pointsOnly={creating === 'points'}
        title={creating === 'points' ? '单独更正贡献分' : '发起时长更正'}
        description={creating === 'points' ? '只调整所选队员在本场次的贡献分，时长和出勤记录不变。' : '按已入账的结算结果申请更正'}
        baseVersionId={formBaseline?.baseVersionId ?? ''}
        baseHash={formBaseline?.baseHash ?? ''}
        entries={formBaseline?.entries ?? []}
        identityOptions={identityOptions}
        targets={targets}
        targetStatus={targetStatus}
        initial={null}
        available={canSubmitForm}
        pending={submit.isPending}
        submitLabel="提交更正申请"
        onSubmit={(vars) =>
          submit.mutate(
            vars,
            {
              onSuccess: (result) => {
                setCreating(null);
                openDetail(result.requestId);
              },
            },
          )
        }
      />

      {selectedId && (
        <CorrectionFormSheet
          open={resubmitting}
          onClose={() => setResubmitting(false)}
          title="重新提交更正"
          description="原申请会作废，生成一张新的待审申请"
          baseVersionId={formBaseline?.baseVersionId ?? ''}
          baseHash={formBaseline?.baseHash ?? ''}
          entries={formBaseline?.entries ?? []}
          identityOptions={identityOptions}
          targets={targets}
          targetStatus={targetStatus}
          initial={formBaseline?.initial ?? null}
          lockTarget
          pointsOnly={formBaseline?.initial?.points != null}
          available={canSubmitForm && (!resultChange || canReviewFullChange)}
          pending={resubmit.isPending}
          submitLabel="重新提交"
          onSubmit={(vars) =>
            resubmit.mutate(
              { ...vars, requestId: selectedId },
              {
                onSuccess: (result) => {
                  setResubmitting(false);
                  if (result.outcome === 'voided') {
                    toast.info('基础版本已经变化，原申请已作废');
                    setSelectedId(null);
                    return;
                  }
                  openDetail(result.requestId);
                },
              },
            )
          }
        />
      )}

      {editor && (
        <SegmentEditor
          available={canCreate && rootsReady && editor.baseVersionId === baseVersionId && editor.baseHash === baseHash &&
            (!editor.requestId || (!!verified && editor.requestId === selected?.requestId &&
              selectedStatus === 'returned' && viewerAction === 'resubmit' && !detail.isFetching))}
          context={source}
          targets={segmentTargets}
          identityId={editor.identityId}
          loading={segmentLoading}
          pending={submit.isPending || resubmit.isPending}
          prior={editor.requestId && verified && selected ? {
            verified, reason: asText(selected.reason) ?? '', attachmentIds: selected.attachmentIds ?? [],
          } : null}
          onClose={() => setEditor(null)}
          onChoose={identityId => { if (!editor.requestId) setEditor({ ...editor, identityId }); }}
          onRetry={() => {
            rereadLedger();
            void itemsQuery.refetch();
            if (segmentIdentity) void sourceQuery.refetch();
          }}
          onSubmit={vars => {
            if (editor.requestId) {
              resubmit.mutate({ ...vars, requestId: editor.requestId }, {
                onSuccess: result => {
                  setEditor(null);
                  if (result.outcome === 'voided') {
                    toast.info('基础版本已经变化，原申请已作废');
                    setSelectedId(null);
                    return;
                  }
                  openDetail(result.requestId);
                },
              });
            } else {
              submit.mutate(vars, { onSuccess: result => {
                setEditor(null);
                openDetail(result.requestId);
              } });
            }
          }}
        />
      )}

      <Sheet
        open={!!selectedId && !editor}
        onClose={() => setSelectedId(null)}
        title="更正申请"
        description={
          selected
            ? labelOf(TIME_CORRECTION_TYPE, selected.requestTypeCode)
            : undefined
        }
      >
        {detail.isPending ? (
          <SkeletonList rows={4} />
        ) : detail.isError ? (
          <ErrorState title="申请详情加载失败" error={detail.error} onRetry={() => void detail.refetch()} />
        ) : selected ? (
          <div className="space-y-4">
            <Card className="bg-surface-2">
              <KeyValue
                items={[
                  {
                    label: '状态',
                    value: (
                      <StatusBadge tone={toneOf(TIME_CORRECTION_STATUS, selected.statusCode)}>
                        {labelOf(TIME_CORRECTION_STATUS, selected.statusCode)}
                      </StatusBadge>
                    ),
                  },
                  { label: '类型', value: labelOf(TIME_CORRECTION_TYPE, selected.requestTypeCode) },
                  { label: '提交时间', value: fmtDateTime(selected.submittedAt) },
                  {
                    label: '审核时间',
                    value: selected.reviewedAt ? fmtDateTime(asText(selected.reviewedAt)) : '—',
                  },
                  { label: '证明材料', value: selected.evidenceStatusCode === 'frozen' ? '已锁定' : '未锁定' },
                ]}
              />
            </Card>

            {selected.requestedChangeJson === null ? (
              <Card>
                <p className="text-sm text-ink-2">变更内容只有提交人和终审人能看到。</p>
              </Card>
            ) : (
              <>
                <div>
                  <h3 className="mb-2 text-md font-semibold text-ink">变更内容</h3>
                  {selectedStatus !== 'applied' && selected.baseSettlementVersionId !== baseVersionId && (
                    <p className="mb-2 text-sm text-ink-2">这张申请基于旧版本，当前已入账版本已经变化。</p>
                  )}
                  {reviewedResult && canReviewFullChange && selectedStatus !== 'applied' && (
                    <>
                      {!reviewedResult.prior ? (
                        <Card className="space-y-1 break-words text-base">
                          <p className="font-medium">{labelOfIdentity(reviewedResult.id)}</p>
                          <p>申请改为 {fmtDecimal(reviewedResult.points)} 分，志愿服务 {fmtDecimal(reviewedResult.requested.hours)} 小时。</p>
                          <p>申请记录为到场、{reviewedResult.requested.late ? '迟到' : '未迟到'}、{reviewedResult.requested.early ? '早退' : '未早退'}。</p>
                          <p className="text-sm text-ink-2">各项时长已核对。请对照原记录核实出勤标记和贡献分。</p>
                        </Card>
                      ) : reviewedResult.points !== null ? (
                        <PointsEffect name={labelOfIdentity(reviewedResult.id)}
                          before={reviewedResult.prior.points} after={reviewedResult.points} />
                      ) : (
                        <AbsenceEffect name={labelOfIdentity(reviewedResult.id)} points={reviewedResult.prior.points} />
                      )}
                      {reviewedResult.reason !== asText(selected.reason) && (
                        <p className="mb-2 text-sm text-ink-2">{reviewedResult.reason}</p>
                      )}
                    </>
                  )}
                  {verified && canReviewFullChange && (
                    <SegmentComparison verified={verified} label={labelOfIdentity(segmentIdentity)} />
                  )}
                  {selectedStatus === 'applied' ? (
                    <Card>
                      <p className="text-sm text-ink-2">这是已生效的历史申请。可在「活动收尾」查看当前入账版本。</p>
                    </Card>
                  ) : rootsLoading || (resultChange && checkingResults) || (segmentRequest && segmentLoading) ? (
                    <SkeletonList rows={2} />
                  ) : !canReviewFullChange ? (
                    <Card>
                      <p className="text-sm text-ink-2">
                        {selectedStatus === 'pending' && viewerAction === 'review'
                          ? segmentRequest
                            ? '本页无法逐段核对打卡时段和分配记录，暂不可通过。'
                            : '无法与当前完整入账记录核对这份申请，暂不可通过。'
                          : '当前入账记录无法核对原申请的变更。'}
                      </p>
                    </Card>
                  ) : reviewedResult?.points ? null : changedRows.length === 0 ? (
                    <Card>
                      <p className="text-sm text-ink-2">{reviewedResult ? '本场次当前认定时长已为零。' : '与当前有效时长没有差别。'}</p>
                    </Card>
                  ) : (
                    <List>
                      {changedRows.map(({ entry, requested }) => (
                        <ListRow
                          key={entry.id}
                          title={<span className="block whitespace-normal break-words">{`${labelOfIdentity(entry.identityId)} · ${labelOf(TIME_CATEGORY, entry.categoryCode)}`}</span>}
                          subtitle={<span className="block whitespace-normal break-words">{`当前 ${hoursOf(entry.effectiveSeconds)} 小时 → 申请 ${hoursOf(requested)} 小时`}</span>}
                          meta={
                            <span
                              className={
                                requested < entry.effectiveSeconds
                                  ? 'text-sm text-danger-ink tabular'
                                  : 'text-sm text-ink tabular'
                              }
                            >
                              {requested < entry.effectiveSeconds ? '−' : '+'}
                              {fmtDecimal(Math.abs(requested - entry.effectiveSeconds) / 3600)} 小时
                            </span>
                          }
                          className="cursor-default"
                        />
                      ))}
                    </List>
                  )}
                </div>
                <Card className="space-y-2">
                  <div>
                    <div className="text-sm text-ink-2">申请理由</div>
                    <p className="mt-1 text-base text-ink">{asText(selected.reason) || '—'}</p>
                  </div>
                  {showChangeNote && (
                    <div className="border-t border-hairline pt-2">
                      <div className="text-sm text-ink-2">变更说明</div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-base text-ink">{changeNote}</p>
                    </div>
                  )}
                  {selected.reviewNote && (
                    <div className="border-t border-hairline pt-2">
                      <div className="text-sm text-ink-2">审核意见</div>
                      <p className="mt-1 text-base text-ink">{asText(selected.reviewNote)}</p>
                    </div>
                  )}
                  {selected.attachmentIds && selected.attachmentIds.length > 0 && (
                    <div className="border-t border-hairline pt-2">
                      <div className="text-sm text-ink-2">附件</div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        <Tag>共 {selected.attachmentIds.length} 份附件</Tag>
                      </div>
                    </div>
                  )}
                </Card>
              </>
            )}

            {selected.resubmittedSuccessorRequestId && (
              <Button
                variant="secondary"
                block
                onClick={() => openDetail(asText(selected.resubmittedSuccessorRequestId) ?? '')}
              >
                查看重新提交后的申请
              </Button>
            )}

            {selectedStatus === 'pending' && viewerAction !== 'review' && (
              <div className="space-y-2">
                <p className="text-sm text-ink-2">申请已提交，等待其他有权人员审核。</p>
                {isOwner && (
                  <Button variant="secondary" block onClick={async () => {
                    const url = new URL(reviewHref, window.location.origin + window.location.pathname);
                    if (url.origin !== window.location.origin || !(await copy(url.href))) {
                      toast.info('复制失败，请再试一次');
                    }
                  }}>
                    {copied ? '已复制，请发给本场审核人' : '复制本场审核链接'}
                  </Button>
                )}
              </div>
            )}
            {selectedStatus === 'pending' && viewerAction === 'review' && (
              <div className="space-y-3">
                <Field label="审核意见" htmlFor="review-note" hint="退回时写明要补充什么">
                  <Textarea id="review-note" value={note} onChange={(event) => setNote(event.target.value)} />
                </Field>
                <div className="grid grid-cols-3 gap-2">
                  {(['approve', 'return', 'reject'] as const).map((action) => (
                    <Button
                      key={action}
                      variant={
                        action === 'approve' ? 'primary' : action === 'return' ? 'secondary' : 'danger'
                      }
                      loading={review.isPending}
                      disabled={action === 'approve' && (!canReviewFullChange || detail.isFetching)}
                      onClick={() =>
                        review.mutate(
                          {
                            requestId: selected.requestId,
                            actionCode: action,
                            expectedRequestVersion: selected.requestVersion,
                            note,
                          },
                          {
                            onSuccess: (result) => {
                              setNote('');
                              if (result.outcome === 'voided') {
                                toast.info('基础版本已经变化，申请已作废');
                                setSelectedId(null);
                              }
                            },
                          },
                        )
                      }
                    >
                      {labelOf(CORRECTION_ACTION, action)}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            {selectedStatus === 'returned' && viewerAction === 'resubmit' && (segmentRequest && verified && canReviewFullChange ? (
              <Button variant="primary" block disabled={detail.isFetching || !canCreate}
                onClick={() => setEditor({ baseVersionId, baseHash, identityId: segmentIdentity, requestId: selected.requestId })}>
                修改逐段更正
              </Button>
            ) : segmentRequest || policyVersion ? (
              <p role="status" className="text-sm text-ink-2">
                这份更正需要逐段核对打卡时段和分配记录，不能用普通表单重新提交。
              </p>
            ) : resubmitInitial ? (
              <Button variant="primary" block disabled={!rootsReady} onClick={() => {
                if (!rootsReady) return;
                setFormBaseline({ baseVersionId, baseHash, entries, initial: resubmitInitial });
                setResubmitting(true);
              }}>
                重新提交
              </Button>
            ) : (
              <p role="status" className="text-sm text-ink-2">无法核对原申请的更正目标，暂不能重新提交。</p>
            ))}

            {canApply && commitConflict && (
              <div className="space-y-2">
                <p role="status" className="text-sm text-ink-2">
                  {selectedStatus === 'approved'
                    ? '原结算结果已经变化。原入账仍有效，请重新准备更正。'
                    : '原结算结果已经变化，正在核对更正申请。'}
                </p>
                {selectedStatus === 'applying' && !detail.isFetching && (
                  <Button variant="secondary" onClick={() => void detail.refetch()}>重新读取申请</Button>
                )}
              </div>
            )}

            {!canApply && (selectedStatus === 'approved' || selectedStatus === 'applying') && (
              <p className="text-sm text-ink-2">
                {selectedStatus === 'approved' ? '审核已通过，等待有权人员办理生效。' : '已准备，等待原经办人确认生效。'}
              </p>
            )}
            {canApply && (selectedStatus === 'approved' || (selectedStatus === 'applying' && !application && !commitConflict)) && (
              <Button
                variant="primary"
                block
                disabled={commitConflict && detail.isFetching}
                loading={prepare.isPending}
                onClick={() =>
                  prepare.mutate(
                    {
                      requestId: selected.requestId,
                      expectedBaseSettlementVersionId: selected.baseSettlementVersionId,
                    },
                    {
                      onSuccess: (result) => {
                        if (commitConflict) commit.reset();
                        setApplications((value) => ({
                          ...value,
                          [selected.requestId]: {
                            applicationId: result.applicationId,
                            postingBatchId: result.postingBatchId,
                            settlementVersionId: result.settlementVersionId,
                          },
                        }));
                      },
                    },
                  )
                }
              >
                {selectedStatus === 'applying' ? '读取已准备结果' : '准备生效'}
              </Button>
            )}

            {selectedStatus === 'applying' && application && queryBackgroundJobs && requestJobs.isPending && (
              <SkeletonList rows={1} />
            )}
            {selectedStatus === 'applying' && application && queryBackgroundJobs && requestJobs.isError && (
              <ErrorState
                title="无法确认是否已有任务"
                error={requestJobs.error}
                onRetry={() => void requestJobs.refetch()}
              />
            )}
            {selectedStatus === 'applying' && application && canCommit && (
              <div className="space-y-2">
                <p role="status" className="text-sm text-ink-2">更正已准备，确认后才会生效。</p>
                <Button
                  variant="danger"
                  block
                  onClick={() => setConfirmCommit(true)}
                  loading={commit.isPending}
                >
                  立即生效
                </Button>
                {!backgroundDisabled && (
                  <Button
                    variant="secondary"
                    block
                    loading={enqueue.isPending}
                    onClick={() =>
                      enqueue.mutate(
                        {
                          requestId: selected.requestId,
                          expectedBaseSettlementVersionId: selected.baseSettlementVersionId,
                          correctionApplicationId: application.applicationId,
                          postingBatchId: application.postingBatchId,
                        },
                        { onError: () => void requestJobs.refetch() },
                      )
                    }
                  >
                    后台生效
                  </Button>
                )}
              </div>
            )}

            {jobId && <JobPanel activityId={activityId} requestId={selected.requestId} jobId={jobId} />}

            {(selectedStatus === 'applied' ||
              selectedStatus === 'rejected' ||
              selectedStatus === 'voided') && (
              <p className="text-sm text-ink-2">
                {selectedStatus === 'applied'
                  ? '更正已生效，请回到「活动收尾」重新完成结算。'
                  : selectedStatus === 'rejected'
                    ? '这张申请已被拒绝。'
                    : '这张申请已作废。'}
              </p>
            )}
          </div>
        ) : null}
      </Sheet>

      <ConfirmDialog
        open={confirmCommit && canApply && !!application}
        title="立即生效"
        description="会扣回已入账的分类时长并补记更正后的时长，生成新的已入账版本。原结算结果会失效，之后需要重新完成结算。"
        confirmLabel="确认生效"
        danger
        loading={commit.isPending}
        onConfirm={() => {
          if (!selected || !application || !canCommit) return;
          commit.mutate(
            {
              requestId: selected.requestId,
              expectedBaseSettlementVersionId: selected.baseSettlementVersionId,
              correctionApplicationId: application.applicationId,
              postingBatchId: application.postingBatchId,
            },
            {
              onSuccess: () => setConfirmCommit(false),
              onError: (error) => {
                if (!isCorrectionCommitBaselineChanged(error)) return;
                setConfirmCommit(false);
                setApplications((value) => {
                  const previous = value[selected.requestId];
                  if (previous?.applicationId !== application.applicationId ||
                      previous.postingBatchId !== application.postingBatchId) return value;
                  const next = { ...value };
                  delete next[selected.requestId];
                  return next;
                });
              },
            },
          );
        }}
        onCancel={() => setConfirmCommit(false)}
      />
    </div>
  );
}

function RequestRow({
  request,
  onOpen,
}: {
  request: AppActivityTimeCorrectionListItemDto;
  onOpen: () => void;
}) {
  return (
    <ListRow
      title={`结算更正申请 · 第 ${request.requestVersion} 版`}
      subtitle={
        <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="tabular">{fmtDateTime(request.submittedAt)} 提交</span>
          <StatusBadge tone={toneOf(TIME_CORRECTION_STATUS, request.statusCode)}>
            {labelOf(TIME_CORRECTION_STATUS, request.statusCode)}
          </StatusBadge>
        </span>
      }
      onClick={onOpen}
    />
  );
}
