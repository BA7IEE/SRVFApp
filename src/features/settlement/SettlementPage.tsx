import { useEffect, useMemo, useRef, useState } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { useSealAttendanceSummary } from '@/features/manage-people/onsite-api';
import { requireConnection } from '@/features/manage-people/preparation-receipts';
import { Link, useParams } from 'react-router-dom';
import { ArrowRight, Search } from 'lucide-react';
import { AttendancePreparation } from './AttendancePreparation';
import { BatchDecision } from './BatchDecision';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import type { AppSettlementCloseResponseDto, AppSettlementItemDto } from '@/api/generated/app/types';
import { fmtDateTime, fmtDecimal, shortId } from '@/lib/format';
import { useDebouncedValue } from '@/lib/hooks';
import { SETTLEMENT_RESULT, SETTLEMENT_VERSION_STATUS, labelOf, toneOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { flattenPages } from '@/lib/query';
import {
  Button,
  ButtonLink,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  HeroFigure,
  Input,
  KeyValue,
  List,
  ListRow,
  LoadMore,
  Modal,
  Section,
  Segmented,
  Select,
  Sheet,
  Skeleton,
  SkeletonList,
  StatusBadge,
  Tag,
  Textarea,
  TopBar,
  toast,
} from '@/ui';
import {
  useCloseSettlement,
  useGenerateSettlement,
  useSealEvidence,
  useUnlockAttendance,
  useSettlementItems,
  useSettlementVersion,
  useSettlementWorkbench,
  useSubmitSettlement,
  useUpdateDraftItem,
} from './api';
import {
  CLOSURE_CHECK,
  EDITABLE_RESULT_CODES,
  SETTLEMENT_GAP,
  SETTLEMENT_GAP_NEXT,
  SEALED_OPEN_GUIDE,
  SETTLEMENT_RUN_STATUS,
} from './dict';

type ItemFilter = 'all' | 'pending' | 'present' | 'absent' | 'other';
type ConfirmKind = 'submit' | 'resubmit' | 'close' | 'regenerate';
type DraftIntent = {
  kind: 'draft';
  previousDraftId: string | undefined;
  evidenceSealId?: string;
  previousJobId?: string;
};
type SubmitIntent = {
  kind: 'submit';
  draftId: string;
  expectedDraftVersion: number;
  evidenceSealId: string;
  previousSubmittedId: string | undefined;
  returnedVersionId?: string;
};
type SettlementIntent = DraftIntent | SubmitIntent;
type SettlementReadback = {
  activityId: string;
  intent: SettlementIntent;
  state: 'checking' | 'unknown' | 'retry';
};

const BLOCKING_GAPS = ['onsite_times_missing', 'pending_result', 'open_segment', 'missing_contribution_rule', 'evidence_seal_stale', 'draft_version_stale'];

function statusSentence(status: string, hasDraft: boolean, returned: boolean): string {
  switch (status) {
    case 'not_started':
      return '活动结束后先核对考勤。处理好未签退和漏登人员后，再封场生成结算草稿。';
    case 'drafting':
      if (returned) return '审核已退回。请查看退回原因，核对草稿后重新送审。';
      return hasDraft
        ? '把待认定的人员结果认定完，就可以提交送审。'
        : '已封场，生成草稿后会按现场服务段逐人给出结果。';
    case 'pending_first_review':
      return '已提交，等待初审。审核人通过后进入终审。';
    case 'pending_final_review':
      return '已通过初审，等待终审。终审通过后自动入账。';
    case 'posting':
      return '终审已通过，正在入账。';
    case 'posted':
      return '已入账。关账后调整时长需提交更正。队员现在就能在参与账本核对入账记录。';
    case 'closed':
      return '已关账。之后的修改只能走时长更正。';
    case 'correction_open':
      return '有更正申请在处理中。先在「时长更正」处理完，再回到这里关账。';
    default:
      return '结算状态已变化，请刷新后查看。';
  }
}

function matchesFilter(item: AppSettlementItemDto, filter: ItemFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'pending') return item.decisionCode === 'pending';
  if (item.decisionCode !== 'determined') return false;
  if (filter === 'present') return item.resultCode === 'present';
  if (filter === 'absent') return item.resultCode === 'absent';
  return item.resultCode !== 'present' && item.resultCode !== 'absent';
}

// 先按秒汇总，再按正式工时规则四舍五入到百分之一小时。
function displayHours(hours: number): string {
  return fmtDecimal(Math.round(Math.round(hours * 3600) / 36) / 100);
}

function ItemRow({
  item,
  editable,
  onEdit,
}: {
  item: AppSettlementItemDto;
  editable: boolean;
  onEdit: () => void;
}) {
  const pending = item.decisionCode === 'pending';
  const hours = item.recognizedServiceHours ?? null;
  const points = item.recognizedContributionPoints ?? null;
  const subtitle = pending
    ? `${item.session.name} · 现场计算 ${fmtDecimal(item.calculatedServiceHours)} 小时，需要人工认定`
    : `${item.session.name} · 认定 ${hours == null ? '—' : displayHours(hours)} 小时 · 贡献分 ${fmtDecimal(points)}`;
  return (
    <div>
      <ListRow
        title={item.member.label}
        subtitle={subtitle}
        meta={
          <div className="flex flex-col items-end gap-1">
            <StatusBadge tone={pending ? 'warn' : toneOf(SETTLEMENT_RESULT, item.resultCode)}>
              {pending ? '待认定' : labelOf(SETTLEMENT_RESULT, item.resultCode)}
            </StatusBadge>
            {(item.lateFlag || item.earlyLeaveFlag) && (
              <div className="flex gap-1">
                {item.lateFlag && <Tag>迟到</Tag>}
                {item.earlyLeaveFlag && <Tag>早退</Tag>}
              </div>
            )}
          </div>
        }
        onClick={editable ? onEdit : undefined}
        className={editable ? '' : 'cursor-default'}
      />
      {!editable && item.adjustmentReason?.trim() && (
        <p className="whitespace-pre-wrap break-words px-4 pb-3 text-sm text-ink-2">
          <span className="mr-2 font-medium">认定依据</span>
          {item.adjustmentReason}
        </p>
      )}
    </div>
  );
}

/** 认定 / 调整某一个人的结果。 */
function EditItemSheet({
  item,
  draftVersion,
  open,
  onClose,
  activityId,
}: {
  item: AppSettlementItemDto | null;
  draftVersion: number;
  open: boolean;
  onClose: () => void;
  activityId: string;
}) {
  const update = useUpdateDraftItem(activityId);
  const [resultCode, setResultCode] = useState<string>('present');
  const [hours, setHours] = useState('0');
  const [points, setPoints] = useState('0');
  const [reason, setReason] = useState('');
  const [seeded, setSeeded] = useState<string | null>(null);

  // 打开时用当前行预填一次；切换行或关掉再打开时重新预填。
  if (!item && seeded !== null) setSeeded(null);
  if (item && seeded !== item.identityId) {
    setSeeded(item.identityId);
    setResultCode(
      item.resultCode && item.resultCode !== 'early_departure_zero' ? item.resultCode : 'present',
    );
    setHours(String(item.recognizedServiceHours ?? item.calculatedServiceHours ?? item.evidenceHoursLimit ?? 0));
    setPoints(String(item.recognizedContributionPoints ?? item.calculatedContributionPoints ?? ''));
    setReason(item.adjustmentReason ?? '');
  }

  if (!item) return null;
  const present = resultCode === 'present';
  const hoursValue = present ? Number(hours) : 0;
  const pointsValue = present ? Number(points) : 0;
  const reasonError = reason.trim().length === 0 ? '请写明认定依据' : undefined;
  const hoursError =
    present && hours.trim() === ''
      ? '请填写认定时长，零时长请填 0'
      : !Number.isFinite(hoursValue) || hoursValue < 0 || hoursValue > 999.99
        ? '认定时长需在 0 到 999.99 小时之间'
        : Number(hoursValue.toFixed(2)) !== hoursValue
          ? '认定时长最多保留两位小数'
          : item.evidenceHoursLimit===null&&(hoursValue>0||pointsValue>0)
            ?'没有到离时间，请先联系考勤负责人核对记录。'
            :item.evidenceHoursLimit!=null&&hoursValue>item.evidenceHoursLimit ? `最多可认定 ${item.evidenceHoursLimit} 小时` : undefined;
  const pointsError =
    present && points.trim() === ''
      ? '请填写认定贡献分，零分请填 0'
      : !Number.isFinite(pointsValue) || pointsValue < 0 || pointsValue > 999.99
        ? '贡献分需在 0 到 999.99 之间'
        : Number(pointsValue.toFixed(2)) !== pointsValue
          ? '贡献分最多保留两位小数'
          : undefined;
  const invalid = !!reasonError || !!hoursError || !!pointsError;

  const fillCalculated = () => {
    setResultCode('present');
    setHours(String(item.calculatedServiceHours ?? item.evidenceHoursLimit ?? 0));
    setPoints(String(item.calculatedContributionPoints ?? ''));
  };
  const submit = () => {
    if (invalid) return;
    update.mutate(
      {
        identityId: item.identityId,
        body: {
          expectedDraftVersion: draftVersion,
          resultCode: resultCode as (typeof EDITABLE_RESULT_CODES)[number],
          recognizedServiceHours: Math.round(hoursValue * 100) / 100,
          recognizedContributionPoints: Math.round(pointsValue * 100) / 100,
          reason: reason.trim(),
        },
      },
      { onSuccess: onClose },
    );
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={item.member.label}
      description={`${item.session.name} · 草稿 v${draftVersion}`}
      footer={
        <>
          <Button variant="secondary" block onClick={onClose} disabled={update.isPending}>
            取消
          </Button>
          <Button variant="primary" block onClick={submit} loading={update.isPending} disabled={invalid}>
            保存认定
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Card className="bg-surface-2">
          <KeyValue
            items={[
              { label: '现场计算服务时长', value: `${fmtDecimal(item.calculatedServiceHours)} 小时` },
              { label: '系统建议贡献分', value: fmtDecimal(item.calculatedContributionPoints) },
            ]}
          />
          <Button variant="ghost" size="sm" className="mt-2" onClick={fillCalculated} disabled={item.calculatedContributionPoints == null}>
            按现场计算值填入
          </Button>
        </Card>
        <Field label="结算结果" htmlFor="item-result" required>
          <Select id="item-result" value={resultCode} onChange={(event) => setResultCode(event.target.value)}>
            {EDITABLE_RESULT_CODES.map((code) => (
              <option key={code} value={code}>
                {labelOf(SETTLEMENT_RESULT, code)}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="认定服务时长（小时）"
          htmlFor="item-hours"
          required={present}
          error={hoursError}
          hint={present ? '可以按现场记录调整，最多两位小数' : '非到场结果的时长记 0'}
        >
          <Input
            id="item-hours"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            max="999.99"
            value={present ? hours : '0'}
            disabled={!present}
            invalid={!!hoursError}
            onChange={(event) => setHours(event.target.value)}
          />
        </Field>
        <Field
          label="认定贡献分"
          htmlFor="item-points"
          required={present}
          error={pointsError}
          hint={present ? undefined : '非到场结果的贡献分记 0'}
        >
          <Input
            id="item-points"
            type="number"
            inputMode="decimal"
            step="0.01"
            min="0"
            max="999.99"
            value={present ? points : '0'}
            disabled={!present}
            invalid={!!pointsError}
            onChange={(event) => setPoints(event.target.value)}
          />
        </Field>
        <Field
          label="认定依据"
          htmlFor="item-reason"
          required
          error={reasonError}
          hint="审核人会看到这段认定依据，请写明实际情况。"
        >
          <Textarea
            id="item-reason"
            maxLength={500}
            value={reason}
            invalid={!!reasonError}
            placeholder="例如：重复签到，按首次签到与末次签退认定"
            onChange={(event) => setReason(event.target.value)}
          />
        </Field>
      </div>
    </Sheet>
  );
}

// 服务端只返回检查类别与数量。说明核对方向，不能据此断言具体哪笔有误。
const closureSuggestions: Partial<Record<string, string>> = {
  settlement_incomplete: '请核对终审结果，逐人检查有无漏记或混入其他活动的人员。',
  ledger_incomplete: '请逐日核对认定时长和贡献分与入账明细，并检查当日封顶分。',
};

/** 关账闸门结果：八类检查逐条列出，没过的写明原因。 */
function CloseGateSheet({
  result,
  onClose,
}: {
  result: AppSettlementCloseResponseDto | null;
  onClose: () => void;
}) {
  if (!result) return null;
  return (
    <Sheet open onClose={onClose} title="关账检查" description="八类检查全部通过才会落关账记录">
      <List>
        {result.checks.map((check) => (
          <ListRow
            key={check.gapCode}
            title={labelOf(CLOSURE_CHECK, check.gapCode)}
            subtitle={
              check.passed ? '通过' : (
                <span className="block whitespace-normal break-words">
                  <span>{result.gaps.find((gap) => gap.gapCode === check.gapCode)?.message}</span>
                  {closureSuggestions[check.gapCode] && (
                    <span className="mt-1 block text-ink">{closureSuggestions[check.gapCode]}</span>
                  )}
                </span>
              )
            }
            meta={
              <StatusBadge tone={check.passed ? 'ok' : 'danger'}>
                {check.passed ? '通过' : `${check.count} 项`}
              </StatusBadge>
            }
            className="cursor-default"
          />
        ))}
      </List>
    </Sheet>
  );
}

function focusPreparation() {
  const panel = document.getElementById('attendance-preparation');
  panel?.focus();
  panel?.scrollIntoView?.({ block: 'start' });
}

function SealConfirmation({
  activityId,
  canReadRoster,
  onClose,
  onPrepare,
  onConfirm,
}: {
  activityId: string;
  canReadRoster: boolean;
  onClose: () => void;
  onPrepare: () => void;
  onConfirm: () => void;
}) {
  const summary = useSealAttendanceSummary(activityId, canReadRoster);
  const checking = summary.isPending || summary.isFetching;
  const missing = summary.data ?? [];
  const total = missing.reduce((sum, session) => sum + session.count, 0);
  return (
    <Modal
      open
      title="确认封场"
      onClose={onClose}
      footer={
        <div className="grid w-full gap-2">
          <Button variant="secondary" autoFocus onClick={onPrepare}>去考勤整理</Button>
          <Button variant="danger" disabled={canReadRoster && (checking || summary.isError)} onClick={onConfirm}>
            已核对，确认封场
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        {!canReadRoster ? (
          <p>当前无法查看名单，请先与考勤负责人核对各场次的到离记录。</p>
        ) : checking ? (
          <p role="status">正在核对各场次名单…</p>
        ) : summary.isError ? (
          <p role="alert" className="text-danger">未能读全各场次名单，请返回考勤整理，核对后重试。</p>
        ) : total > 0 ? (
          <div className="space-y-1 rounded-control bg-warn-tint p-3 text-warn-ink" role="status">
            <p className="font-medium">还有 {total} 人次已报名，但没有打卡或纸质到离记录。</p>
            {missing.map(({ sessionId, name, count }) => (
              <p key={sessionId} className="wrap-anywhere text-sm">{name} {count} 人</p>
            ))}
          </div>
        ) : null}
        <p className="text-balance">封场后考勤会锁定，实际到场的队员请先按纸质表录入时间。送审后，只有审核退回才能解锁。</p>
      </div>
    </Modal>
  );
}

export default function SettlementPage() {
  const { activityId = '' } = useParams<{ activityId: string }>();
  const workbench = useSettlementWorkbench(activityId);
  const [unlockReview, setUnlockReview] = useState<{
    activityId: string;
    sealId: string;
    identity: number;
  } | null>(null);
  const sealIntent = useRef<symbol | null>(null);
  const [sealReview, setSealReview] = useState<{
    activityId: string;
    identity: number;
    updatedAt: number;
  } | null>(null);
  const [preparationRequest, setPreparationRequest] = useState<{ activityId: string } | null>(null);
  useEffect(() => {
    if (preparationRequest?.activityId === activityId) focusPreparation();
  }, [activityId, preparationRequest]);
  useEffect(() => {
    const cancel = () => {
      sealIntent.current = null;
      setSealReview(null);
      setUnlockReview(null);
    };
    const stop = onlineManager.subscribe(online => { if (!online) cancel(); });
    window.addEventListener('offline', cancel);
    return () => {
      cancel();
      stop();
      window.removeEventListener('offline', cancel);
    };
  }, [activityId]);
  const [filter, setFilter] = useState<ItemFilter>('all');
  const [keyword, setKeyword] = useState('');
  const debounced = useDebouncedValue(keyword, 300);
  const [editing, setEditing] = useState<{ draftId: string; item: AppSettlementItemDto } | null>(null);
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [gate, setGate] = useState<AppSettlementCloseResponseDto | null>(null);
  const [readback, setReadback] = useState<SettlementReadback | null>(null);

  const data = workbench.data;
  const run = data?.run;
  const status = run?.statusCode ?? 'not_started';
  const seal = data?.seal;
  const draft = data?.draft;
  const generationJob = data?.draftGenerationJob;
  const awaitingGeneratedDraft = generationJob?.statusCode === 'succeeded' &&
    !!generationJob.settlementVersionId && draft?.id !== generationJob.settlementVersionId;
  const generationInProgress = generationJob?.statusCode === 'pending' ||
    generationJob?.statusCode === 'processing' || awaitingGeneratedDraft;
  const generationProgressText = generationJob?.statusCode === 'pending'
    ? '生成任务已排队'
    : awaitingGeneratedDraft ? '草稿已生成，正在读取结果' : '正在生成结算草稿';
  const generationFailed = ['failed', 'partial_failed', 'cancelled', 'dead'].includes(generationJob?.statusCode ?? '');
  const pendingWrite = readback?.activityId === activityId ? readback : null;
  const submitted = data?.submitted;
  const posted = data?.posted;
  const closure = data?.closure;
  const returned = submitted?.statusCode === 'returned';
  const editable = status === 'drafting' && !!draft;

  const isPosted = status === 'posted' || status === 'closed' || status === 'correction_open';
  const reviewing = ['pending_first_review', 'pending_final_review', 'posting'].includes(status);
  const selected = isPosted ? posted : reviewing ? submitted : draft;
  const usesPolicy = data?.contributionProof?.regimeCode === 'policy_v1';
  const itemsQuery = useSettlementItems(
    activityId,
    { q: debounced || undefined },
    workbench.isSuccess && !generationInProgress,
    selected?.id,
  );
  const items = useMemo(() => flattenPages(itemsQuery.data?.pages), [itemsQuery.data]);
  const total = itemsQuery.data?.pages[0]?.total ?? 0;
  const canShowTotal = !debounced && itemsQuery.isSuccess && !itemsQuery.hasNextPage && items.length === total;
  const version = useSettlementVersion(activityId, versionId ?? undefined, !!versionId);

  const postingBatchId = posted?.postingBatchId;

  const sealEvidence = useSealEvidence(activityId);
  const unlock = useUnlockAttendance(activityId);
  const blockedByCheckouts = sealEvidence.isError && isApiError(sealEvidence.error) && sealEvidence.error.code === 20041;
  const generate = useGenerateSettlement(activityId);
  const submit = useSubmitSettlement(activityId);
  const close = useCloseSettlement(activityId);

  const gaps = data?.gaps ?? [];
  const missingTimes = gaps.find(gap => gap.gapCode === 'onsite_times_missing')?.count ?? 0;
  const blocking = gaps.filter((gap) => BLOCKING_GAPS.includes(gap.gapCode));
  const counts = useMemo(() => {
    const pending = items.filter((item) => item.decisionCode === 'pending').length;
    const determined = items.length - pending;
    const hours = items.reduce((sum, item) => sum + (item.recognizedServiceHours ?? 0), 0);
    const points = items.some((item) => item.resultCode === 'present' && item.recognizedContributionPoints == null)
      ? null
      : items.reduce((sum, item) => sum + (item.recognizedContributionPoints ?? 0), 0);
    return { pending, determined, hours, points };
  }, [items]);
  const visible = useMemo(() => items.filter((item) => matchesFilter(item, filter)), [items, filter]);
  const unlocking = !!unlock.isPending || (unlock.isSuccess && unlock.data?.supersededSealId === seal?.id && !!seal);
  const canSubmit = !unlocking && workbench.isSuccess && editable && !!seal && blocking.length === 0 && !usesPolicy;
  const sealStale = gaps.some((gap) => gap.gapCode === 'evidence_seal_stale');
  const draftStale = gaps.some((gap) => gap.gapCode === 'draft_version_stale');
  const canDecide = !unlocking && editable && !!seal && data?.canEditDraftItems !== false && !sealStale && !draftStale && !generationInProgress;
  const editingItem = canDecide && editing && editing.draftId === draft?.id ? editing.item : null;
  const canSeal = status === 'not_started' || status === 'drafting';
  const sealed = !!seal && !sealStale;
  const canUnlock = !!seal && canSeal && data?.canUnlockAttendance === true && !generationInProgress;
  const currentUnlock = canUnlock && unlockReview?.activityId === activityId &&
    unlockReview.sealId === seal.id && unlockReview.identity === authBridge.getIdentityVersion();
  const sealDisabled = unlocking || missingTimes > 0 || workbench.isFetching || workbench.isError ||
    sealEvidence.preparing || sealEvidence.awaitingCheck || sealEvidence.isPending;
  const showPreparation = seal
    ? sealEvidence.awaitingCheck
    : data?.attendancePreparation || blockedByCheckouts || preparationRequest?.activityId === activityId;
  const reviewIsCurrent = sealReview?.activityId === activityId &&
    sealReview.identity === authBridge.getIdentityVersion() && sealReview.updatedAt === workbench.dataUpdatedAt;
  const reviewSeal = async () => {
    try {
      requireConnection();
    } catch {
      toast.error('网络已断开，未封场。请联网后重新核对名单。');
      return;
    }
    const identity = authBridge.getIdentityVersion();
    let updatedAt = workbench.dataUpdatedAt;
    if (!data?.attendancePreparation) {
      // 提前打开的页面可能刚跨过截止时间。先让负责人查看新开放的整理区。
      const intent = Symbol();
      sealIntent.current = intent;
      const result = await workbench.refetch();
      if (identity !== authBridge.getIdentityVersion() || sealIntent.current !== intent) return;
      sealIntent.current = null;
      if (!result.isSuccess || result.data.seal || result.data.attendancePreparation ||
          result.data.gaps.some(gap => gap.gapCode === 'onsite_times_missing')) return;
      updatedAt = result.dataUpdatedAt;
    }
    setSealReview({ activityId, identity, updatedAt });
  };
  const preparationFailed = gaps.some((gap) => gap.gapCode === 'posting_preparation_failed');
  const canRegenerate = !unlocking && editable && !!seal && !sealStale &&
    (draftStale || preparationFailed || blocking.some((gap) => gap.gapCode === 'missing_contribution_rule'));
  const regenerationReason = draftStale
    ? '重新生成将使用最新封场凭证。'
    : preparationFailed
      ? '上次入账准备未完成，请先核对现场记录。'
      : '请先确认贡献规则已补齐。';
  const canClose = status === 'posted' && !!posted && !!postingBatchId;

  const checkSettlement = async (intent: SettlementIntent) => {
    const checking: SettlementReadback = { activityId, intent, state: 'checking' };
    setReadback(checking);
    try {
      const result = await workbench.refetch({ throwOnError: true });
      const current = result.data;
      if (!current) {
        setReadback((pending) => pending === checking ? { ...checking, state: 'unknown' } : pending);
        return;
      }
      if (intent.kind === 'draft') {
        if (current.seal?.id !== intent.evidenceSealId || (current.draft && current.draft.id !== intent.previousDraftId)) {
          generate.confirmDraft(intent);
          setReadback((pending) => pending === checking ? null : pending);
          return;
        }
        const job = current.draftGenerationJob;
        if (job && (job.jobId !== intent.previousJobId || job.statusCode === 'pending' || job.statusCode === 'processing')) {
          setReadback((pending) => pending === checking ? null : pending);
          return;
        }
      } else if (
        current.submitted?.id !== intent.previousSubmittedId || current.draft?.id !== intent.draftId ||
        current.seal?.id !== intent.evidenceSealId || current.run?.statusCode !== 'drafting' ||
        (intent.returnedVersionId && current.submitted?.statusCode !== 'returned')
      ) {
        submit.confirmSubmission(intent);
        setReadback((pending) => pending === checking ? null : pending);
        return;
      }
      setReadback((pending) => pending === checking ? { ...checking, state: 'retry' } : pending);
    } catch {
      setReadback((pending) => pending === checking ? { ...checking, state: 'unknown' } : pending);
    }
  };

  const sendSettlement = (intent: SettlementIntent) => {
    if (generate.isPending || submit.isPending) return;
    const callbacks = {
      onSuccess: () => {
        setConfirm(null);
        setReadback(null);
      },
      onError: (error: unknown) => {
        if (error instanceof IdentityChangedError) return;
        if (isResultUnknown(error) || (intent.kind === 'draft' && isApiError(error) && error.code === 20259)) {
          setConfirm(null);
          void checkSettlement(intent);
          return;
        }
        setReadback(null);
        toast.error(errorMessage(error));
      },
    };
    if (intent.kind === 'draft') generate.mutate(intent, callbacks);
    else submit.mutate(intent, callbacks);
  };

  const generateDraft = () => sendSettlement({
    kind: 'draft', previousDraftId: draft?.id, evidenceSealId: seal?.id, previousJobId: generationJob?.jobId,
  });

  const confirmSubmit = () => {
    if (!draft || !seal) return;
    sendSettlement({
      kind: 'submit',
      draftId: draft.id,
      expectedDraftVersion: draft.version,
      evidenceSealId: seal.id,
      previousSubmittedId: submitted?.id,
      returnedVersionId: returned ? submitted?.id : undefined,
    });
  };
  const confirmClose = () => {
    if (!posted || !postingBatchId) return;
    close.mutate(
      { expectedSettlementVersionId: posted.id, expectedPostingBatchId: postingBatchId },
      {
        onSuccess: (result) => {
          setConfirm(null);
          if (result.outcome === 'closed') toast.success('活动已关账');
          else setGate(result);
        },
      },
    );
  };

  if (workbench.isPending) {
    return (
      <div className="space-y-6">
        <TopBar title="活动结算" back={`/manage/activities/${activityId}`} />
        <Section>
          <Card className="space-y-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-12 w-44" />
            <Skeleton className="h-3 w-2/3" />
          </Card>
        </Section>
        <Section title="逐人结果">
          <SkeletonList rows={5} />
        </Section>
      </div>
    );
  }
  if (workbench.isError && !data) {
    return (
      <div className="space-y-6">
        <TopBar title="活动结算" back={`/manage/activities/${activityId}`} />
        <Section>
          <Card>
            <ErrorState
              title="结算工作台加载失败"
              error={workbench.error}
              onRetry={() => void workbench.refetch()}
            />
          </Card>
        </Section>
      </div>
    );
  }

  if (pendingWrite) {
    const writing = generate.isPending || submit.isPending;
    const copy = pendingWrite.intent.kind === 'submit'
      ? { operation: '送审', unknown: '暂时无法确认是否已送审，请先查询当前状态。', retry: '当前草稿还未送审，可以用原请求重试。' }
      : { operation: '草稿', unknown: '暂时无法确认草稿是否生成，请先查询当前状态。', retry: '还没查到新草稿，可以用原请求重试。' };
    return (
      <div className="space-y-6">
        <TopBar title="活动结算" back={`/manage/activities/${activityId}`} />
        <Section title={`${copy.operation}状态待核对`}>
          <Card className="space-y-3">
            <p className="text-sm text-ink-2" role="status">
              {pendingWrite.state === 'retry' ? copy.retry : copy.unknown}
            </p>
            <Button variant="secondary" block loading={pendingWrite.state === 'checking'} disabled={writing}
              onClick={() => void checkSettlement(pendingWrite.intent)}>
              查询{copy.operation}状态
            </Button>
            {pendingWrite.state === 'retry' && (
              <Button variant="secondary" block loading={writing}
                onClick={() => sendSettlement(pendingWrite.intent)}>
                用原请求重试
              </Button>
            )}
          </Card>
        </Section>
      </div>
    );
  }

  if (generationInProgress) {
    return (
      <div className="space-y-6">
        <TopBar title="活动结算" back={`/manage/activities/${activityId}`} />
        <Section title="草稿生成进度">
          <Card className="space-y-3">
            <p className="text-sm text-ink-2" role="status">
              {generationProgressText}
            </p>
            <Button variant="secondary" block loading={workbench.isFetching} onClick={() => void workbench.refetch()}>
              刷新生成进度
            </Button>
          </Card>
        </Section>
      </div>
    );
  }

  const reopened = !seal && canSeal && (!!draft || returned || unlock.data?.activityId === activityId);
  const currentStatus = () => {
    if (unlocking) return '正在核对解锁结果，请稍候。';
    if (reopened) return '考勤已解锁。请先核对到离时间，重新封场后再生成草稿送审。';
    if (status === 'not_started' && sealed) return '现场已封场，请生成结算草稿。';
    if (editable && sealed && draftStale) return '封场凭证已更新，请重新生成草稿并核对人工认定。';
    return statusSentence(status, !!draft, returned);
  };
  const pointers = [
    { key: 'draft', label: '草稿', pointer: draft },
    { key: 'submitted', label: '送审', pointer: submitted },
    { key: 'posted', label: '已入账', pointer: posted },
  ];

  return (
    <div className="space-y-6 pb-8">
      <TopBar title="活动结算" back={`/manage/activities/${activityId}`} />

      {workbench.isError && (
        <ErrorState
          title="结算状态未能更新，请先重新读取再操作"
          error={workbench.error}
          onRetry={() => void workbench.refetch()}
        />
      )}
      {showPreparation && (
        <fieldset className="min-w-0" disabled={sealEvidence.isPending || sealEvidence.preparing}>
          <AttendancePreparation
            key={activityId}
            activityId={activityId}
            access={seal ? undefined : data?.attendancePreparation}
            verifyOnly={seal ? sealEvidence.pendingSessions : undefined}
            onSaved={sealEvidence.reset}
          />
        </fieldset>
      )}
      <Section title="当前状态">
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={toneOf(SETTLEMENT_RUN_STATUS, status)} size="md">
              {labelOf(SETTLEMENT_RUN_STATUS, status)}
            </StatusBadge>
            {seal && <Tag>封场第 {seal.sealRevision} 版</Tag>}
            {closure && <Tag>关账第 {closure.revision} 版</Tag>}
          </div>
          <p className="text-sm text-ink-2">{currentStatus()}</p>
          {status === 'closed' && data?.activityStatusCode === 'published' && (
            <p className="text-sm font-medium text-navy">已完成关账。如需开放队员评价，请由管理员在电脑后台点击「完结」。</p>
          )}
          {canUnlock && (
            <div className="space-y-2">
              <p className="text-sm text-ink-2">漏了纸质表或打卡有误？解锁后可以补录或修改考勤，完成后请重新封场并生成草稿。</p>
              <Button variant="secondary" block disabled={workbench.isFetching || workbench.isError || unlocking || generate.isPending || submit.isPending}
                loading={unlock.isPending}
                onClick={() => setUnlockReview({ activityId, sealId: seal.id, identity: authBridge.getIdentityVersion() })}>
                {returned ? '审核退回后补充或修改考勤' : '解锁考勤'}
              </Button>
              {unlocking && !unlock.isPending && !workbench.isFetching && (
                <Button variant="secondary" block onClick={() => void workbench.refetch()}>刷新结算状态</Button>
              )}
            </div>
          )}
          {generationFailed && <p className="text-sm text-ink-2">上次生成任务未完成，请核对后重新生成。</p>}

          {selected && items.length > 0 && (
            <HeroFigure
              label={canShowTotal ? (isPosted ? '已入账服务时长' : '草稿认定服务时长') : debounced ? '已加载搜索人次时长小计' : '已加载人次时长小计'}
              value={displayHours(counts.hours)}
              unit="小时"
              caption={`${canShowTotal ? '' : `已加载 ${items.length} / ${total} 人次 · `}已认定 ${counts.determined} 人次，待认定 ${counts.pending} 人次 · ${isPosted ? '认定' : ''}贡献分${canShowTotal ? '合计' : '小计'} ${counts.points == null ? '待核算' : fmtDecimal(counts.points)}`}
            />
          )}

          {sealEvidence.isError && !blockedByCheckouts && !(sealEvidence.error instanceof IdentityChangedError) && (
            <p role="alert" className="text-sm text-danger">{errorMessage(sealEvidence.error)}</p>
          )}
          {seal && blockedByCheckouts && (
            <p role="alert" className="text-sm text-danger">
              重新封场失败，仍有人未签退。{SEALED_OPEN_GUIDE}
            </p>
          )}
          {!seal && blockedByCheckouts && (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-danger">上次封场时还有人没签退，请核对后再试。</p>
              <Button variant="secondary" block onClick={focusPreparation}>去考勤整理</Button>
            </div>
          )}
          {!seal && data?.attendancePreparation && (
            <p className="text-sm text-ink-2">
              请先核对各场次名单。签退截止后，可在「考勤整理」补签退或录入纸质表。
            </p>
          )}
          {!seal && data?.attendancePreparation?.canReadRoster && (
            <ButtonLink variant="secondary" block to={`/manage/activities/${activityId}/onsite?tab=records`}>
              去现场考勤核对或更正打卡
            </ButtonLink>
          )}
          {!seal && missingTimes > 0 && (
            <p role="alert" className="text-sm text-danger">
              还有 {missingTimes} 人次缺到离时间。请先{data?.attendancePreparation?.canReadRoster ? '在签退截止后到「考勤整理」录入纸质表' : '联系考勤负责人补齐'}，再封场。
            </p>
          )}
          {!seal && canSeal && (
            <Button variant="secondary" block loading={workbench.isFetching} onClick={() => void workbench.refetch()}>
              刷新结算状态
            </Button>
          )}
          {sealEvidence.awaitingCheck && (
            <p role="alert" className="text-sm text-danger">还有考勤没核实。请在「考勤整理」切换到对应场次，重新读取并核对名单后再封场。</p>
          )}
          {canSeal && !sealed && (
            <Button
              variant="primary"
              block
              onClick={seal ? () => sealEvidence.mutate() : reviewSeal}
              disabled={sealDisabled}
              loading={sealEvidence.isPending}
            >
              {sealEvidence.preparing ? '正在保存考勤…' : seal || reopened ? '重新封场' : '封场'}
            </Button>
          )}
          {!unlocking && seal && !sealStale && !draft && canSeal && (
            <Button variant="primary" block onClick={generateDraft} loading={generate.isPending}>
              生成结算草稿
            </Button>
          )}
          {canRegenerate && (
            <Button variant="secondary" block onClick={() => setConfirm('regenerate')} disabled={workbench.isFetching} loading={generate.isPending}>
              重新生成结算草稿
            </Button>
          )}
          {!unlocking && editable && sealed && !draftStale && usesPolicy && (
            <Link to={`/manage/activities/${activityId}/time-settlement`} className="block text-center font-medium text-navy">
              前往分类时长结算，核对贡献分后{returned ? '重新送审' : '送审'}
            </Link>
          )}
          {editable && !usesPolicy && (
            <Button
              variant="primary"
              block
              onClick={() => setConfirm(returned ? 'resubmit' : 'submit')}
              disabled={!canSubmit}
            >
              {returned ? '重新提交送审' : '提交送审'}
            </Button>
          )}
          {editable && !usesPolicy && !canSubmit && !unlocking && !reopened && !draftStale && <p className="text-sm text-ink-2">还有缺口没处理完，处理完才能提交。</p>}
          {status === 'posted' && (
            <>
              <Button
                variant="primary"
                block
                onClick={() => setConfirm('close')}
                disabled={!canClose}
                loading={close.isPending}
              >
                关账
              </Button>
              {!postingBatchId && (
                <p className="text-sm text-ink-2">
                  读不到已入账版本的账本批次，暂时不能关账。
                </p>
              )}
            </>
          )}
          {(status === 'pending_first_review' ||
            status === 'pending_final_review' ||
            status === 'posting') && (
            <div className="space-y-2">
              <p className="text-sm text-ink-2">审核在管理后台完成。终审通过后由系统入账。</p>
              <Button
                variant="secondary"
                onClick={() => void workbench.refetch()}
                loading={workbench.isFetching}
              >
                刷新结算状态
              </Button>
            </div>
          )}
          {status === 'correction_open' && (
            <ButtonLink
              variant="secondary"
              block
              to={`/manage/activities/${activityId}/time-corrections`}
              iconRight={<ArrowRight size={16} />}
            >
              去处理更正申请
            </ButtonLink>
          )}
          {status === 'closed' && (
            <ButtonLink
              variant="secondary"
              block
              to={`/manage/activities/${activityId}/time-corrections`}
              iconRight={<ArrowRight size={16} />}
            >
              {usesPolicy ? '逐段更正时长' : '发起时长更正'}
            </ButtonLink>
          )}
        </Card>
      </Section>

      {gaps.length > 0 && (status === 'not_started' || status === 'drafting') && (
        <Section title="还差什么" hint="处理完这些才能提交送审">
          <List>
            {gaps.map((gap) => (
              // 指引要能完整显示（ListRow 的副标题只占一行，会把「下一步怎么做」截掉）。
              <div key={gap.gapCode} className="flex items-start justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0">
                  <p className="text-base font-medium text-ink">{labelOf(SETTLEMENT_GAP, gap.gapCode)}</p>
                  <p className="mt-0.5 text-sm text-ink-2">
                    {sealed && gap.gapCode === 'settlement_run_missing'
                      ? '生成草稿后将建立结算记录'
                      : gap.gapCode === 'open_segment' && seal
                        ? SEALED_OPEN_GUIDE
                        : gap.gapCode === 'pending_result' && (!sealed || draftStale)
                          ? (sealed ? '请重新生成草稿，再逐人认定。' : '请先核对考勤，重新封场并生成草稿，再逐人认定。')
                          : SETTLEMENT_GAP_NEXT[gap.gapCode]}
                  </p>
                </div>
                <span className="shrink-0">
                  <StatusBadge tone={toneOf(SETTLEMENT_GAP, gap.gapCode)}>{gap.count} 项</StatusBadge>
                </span>
              </div>
            ))}
          </List>
        </Section>
      )}

      <Section title="版本" hint="点开看这一版的封场凭证与差异">
        <List>
          {pointers.map(({ key, label, pointer }) =>
            pointer ? (
              <ListRow
                key={key}
                title={`${label} v${pointer.version}`}
                subtitle={pointer.submittedAt ? `提交于 ${fmtDateTime(pointer.submittedAt)}` : '尚未提交'}
                meta={
                  <StatusBadge tone={toneOf(SETTLEMENT_VERSION_STATUS, pointer.statusCode)}>
                    {labelOf(SETTLEMENT_VERSION_STATUS, pointer.statusCode)}
                  </StatusBadge>
                }
                onClick={() => setVersionId(pointer.id)}
              />
            ) : (
              <ListRow key={key} title={`${label} —`} subtitle="还没有这一版" className="cursor-default" />
            ),
          )}
          {closure && (
            <ListRow
              title={`关账第 ${closure.revision} 版`}
              subtitle={`${fmtDateTime(closure.closedAt)} · 批次 ${shortId(closure.postingBatchId)}`}
              meta={<StatusBadge tone="ok">已生效</StatusBadge>}
              className="cursor-default"
            />
          )}
        </List>
      </Section>

      <Section
        title="逐人结果"
        hint={selected
          ? `${isPosted ? '已入账' : reviewing ? '送审版' : '草稿'} v${selected.version}${itemsQuery.isSuccess ? `，共 ${total} 人次` : ''}`
          : '生成草稿后在这里逐人认定'}
        action={
          !unlocking && editable && sealed && !draftStale ? (
            <Link to={`/manage/activities/${activityId}/time-settlement`} className="font-medium text-navy">
              分类时长结算
            </Link>
          ) : undefined
        }
      >
        <div className="space-y-3">
          <Segmented<ItemFilter>
            ariaLabel="结果筛选"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: '全部', count: items.length },
              { value: 'pending', label: '待认定', count: counts.pending },
              { value: 'present', label: '到场' },
              { value: 'absent', label: '缺席' },
              { value: 'other', label: '其他' },
            ]}
          />
          <div className="relative">
            <Field label="搜索队员" htmlFor="settlement-q">
              <Input
                id="settlement-q"
                value={keyword}
                placeholder="姓名或队员编号"
                onChange={(event) => setKeyword(event.target.value)}
                className="pl-9"
              />
            </Field>
            <Search
              aria-hidden
              size={16}
              className="pointer-events-none absolute bottom-[14px] left-3 text-ink-3"
            />
          </div>

          {canDecide && draft && data?.canEditDraftItems && (
            <BatchDecision key={`${activityId}:${draft.id}`} activityId={activityId} version={draft.version}
              rows={visible.filter(item => item.decisionCode === 'pending')} hasMore={!!itemsQuery.hasNextPage}
              readFailed={itemsQuery.isError || workbench.isError}
              retry={async () => {
                if (workbench.isError) {
                  const current = await workbench.refetch();
                  if (!current.isSuccess || current.data.draft?.id !== draft.id) return;
                }
                await itemsQuery.refetch();
              }}
              refreshing={itemsQuery.isFetching || workbench.isFetching || keyword !== debounced} />
          )}
          {itemsQuery.isPending ? (
            <SkeletonList rows={5} />
          ) : itemsQuery.isError && !itemsQuery.isFetchNextPageError ? (
            <Card>
              <ErrorState
                title="逐人结果加载失败"
                error={itemsQuery.error}
                onRetry={() => void itemsQuery.refetch()}
              />
            </Card>
          ) : items.length === 0 ? (
            <Card>
              <EmptyState
                title={selected ? '没有匹配的人员结果' : '还没有结算草稿'}
                description={
                  selected
                    ? '换个筛选条件或清空搜索词再试。'
                    : sealed
                      ? '生成草稿后可以逐人认定结算结果。'
                      : '先封场并生成草稿，再逐人认定结算结果。'
                }
                className="py-8"
              />
            </Card>
          ) : visible.length === 0 ? (
            <Card>
              <EmptyState
                title={itemsQuery.hasNextPage ? '已加载的名单里没有符合条件的人' : '这个筛选下没有人次'}
                description={itemsQuery.hasNextPage ? '可以继续加载下一页。' : '换一个筛选条件再试。'}
                className="py-8"
              />
            </Card>
          ) : (
            <List>
              {visible.map((item) => (
                <ItemRow
                  key={item.identityId}
                  item={item}
                  editable={canDecide && workbench.isSuccess}
                  onEdit={() => draft && setEditing({ draftId: draft.id, item })}
                />
              ))}
            </List>
          )}
          {items.length > 0 && !itemsQuery.isError && !itemsQuery.isFetchNextPageError && (
            <LoadMore
              loading={itemsQuery.isFetchingNextPage}
              hasMore={itemsQuery.hasNextPage}
              onClick={() => void itemsQuery.fetchNextPage()}
              endLabel={`已加载 ${items.length} / 共 ${total} 人次`}
            />
          )}
          {itemsQuery.isFetchNextPageError && (
            <ErrorState
              title="更多逐人结果加载失败"
              error={itemsQuery.error}
              onRetry={() => void itemsQuery.fetchNextPage()}
            />
          )}
        </div>
      </Section>

      <EditItemSheet
        item={editingItem}
        draftVersion={draft?.version ?? 0}
        open={!!editingItem}
        onClose={() => setEditing(null)}
        activityId={activityId}
      />

      {!seal && canSeal && !sealDisabled && reviewIsCurrent && (
        <SealConfirmation
          activityId={activityId}
          canReadRoster={!!data?.attendancePreparation?.canReadRoster}
          onClose={() => setSealReview(null)}
          onPrepare={() => {
            setSealReview(null);
            if (data?.attendancePreparation?.canReadRoster) sealEvidence.refreshPreparation();
            setPreparationRequest({ activityId });
          }}
          onConfirm={() => {
            setSealReview(null);
            if (sealReview.identity === authBridge.getIdentityVersion()) sealEvidence.mutate();
          }}
        />
      )}

      <ConfirmDialog
        open={currentUnlock && !workbench.isError}
        title="确认解锁考勤"
        description="当前封场凭证会失效，操作会留记录。补录或更正后，请重新封场，再生成草稿。原草稿中的人工调整需要重新核对。"
        confirmLabel="确认解锁"
        danger
        loading={unlock.isPending || workbench.isFetching}
        onConfirm={() => {
          if (!currentUnlock || !unlockReview || workbench.isFetching || unlocking || workbench.isError) return;
          setUnlockReview(null);
          setEditing(null);
          unlock.mutate(unlockReview.sealId);
        }}
        onCancel={() => setUnlockReview(null)}
      />

      <ConfirmDialog
        open={confirm === 'regenerate' && canRegenerate}
        title="重新生成结算草稿"
        description={regenerationReason +
          '重新生成将按现有考勤和贡献规则计算，若生成新版，会替换当前未送审草稿及其人工调整，旧草稿记录仍然保留。'}
        confirmLabel="确认重新生成"
        danger
        loading={generate.isPending}
        onConfirm={generateDraft}
        onCancel={() => setConfirm(null)}
      />

      <ConfirmDialog
        open={confirm === 'submit' || confirm === 'resubmit'}
        title={confirm === 'resubmit' ? '重新提交送审' : '提交送审'}
        description={
          <>
            草稿 v{draft?.version}{' '}
            会生成新的送审版本，由审核人初审与终审；终审通过后自动入账。入账前活动不能关账，
            提交后草稿不能再改。
          </>
        }
        confirmLabel={confirm === 'resubmit' ? '重新提交送审' : '提交送审'}
        loading={submit.isPending}
        onConfirm={confirmSubmit}
        onCancel={() => setConfirm(null)}
      />

      <ConfirmDialog
        open={confirm === 'close'}
        title="关账"
        description="关账后活动进入闭环，队员端可以看到结算结果与时长明细。之后的修改只能走时长更正，更正生效后需要重新关账。"
        confirmLabel="确认关账"
        danger
        loading={close.isPending}
        onConfirm={confirmClose}
        onCancel={() => setConfirm(null)}
      />

      <CloseGateSheet result={gate} onClose={() => setGate(null)} />

      <Sheet
        open={!!versionId}
        onClose={() => setVersionId(null)}
        title={version.data ? `结算版本 v${version.data.version.version}` : '版本详情'}
        description={
          version.data ? labelOf(SETTLEMENT_VERSION_STATUS, version.data.version.statusCode) : undefined
        }
      >
        {version.isPending ? (
          <SkeletonList rows={4} />
        ) : version.isError ? (
          <ErrorState title="版本详情加载失败" error={version.error} onRetry={() => void version.refetch()} />
        ) : version.data ? (
          <div className="space-y-4">
            <Card className="bg-surface-2">
              <KeyValue
                items={[
                  {
                    label: '状态',
                    value: labelOf(SETTLEMENT_VERSION_STATUS, version.data.version.statusCode),
                  },
                  { label: '提交时间', value: fmtDateTime(version.data.version.submittedAt) },
                  {
                    label: '人数 / 人次 / 服务段',
                    value: `${version.data.version.personCount} / ${version.data.version.sessionParticipationCount} / ${version.data.version.serviceSegmentCount}`,
                  },
                  { label: '内容摘要', value: shortId(version.data.version.contentHash, 8, 6) },
                  {
                    label: '证据 / 人口 / 流程修订',
                    value: `${version.data.version.evidenceRevision} / ${version.data.version.populationRevision} / ${version.data.version.workflowRevision}`,
                  },
                  ...(version.data.version.returnReason
                    ? [{ label: '退回原因', value: asText(version.data.version.returnReason) ?? '—' }]
                    : []),
                  ...(version.data.diff.priorVersionId
                    ? [
                        {
                          label: '与上一版差异',
                          value: `新增 ${version.data.diff.addedItemCount} · 移除 ${version.data.diff.removedItemCount} · 变更 ${version.data.diff.changedItemCount}`,
                        },
                      ]
                    : []),
                ]}
              />
            </Card>
            <div>
              <h3 className="mb-2 text-sm font-medium text-ink-2">封场凭证</h3>
              <List>
                {version.data.sealRevisions.map((sealRevision) => (
                  <ListRow
                    key={sealRevision.id}
                    title={`第 ${sealRevision.sealRevision} 版`}
                    subtitle={`${fmtDateTime(sealRevision.sealedAt)} · 证据修订 ${sealRevision.evidenceRevision}`}
                    meta={
                      <StatusBadge tone={['active', 'current'].includes(sealRevision.statusCode) ? 'ok' : 'neutral'}>
                        {['active', 'current'].includes(sealRevision.statusCode) ? '当前' : '已替代'}
                      </StatusBadge>
                    }
                    className="cursor-default"
                  />
                ))}
              </List>
            </div>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
