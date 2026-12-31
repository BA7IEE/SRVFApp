import { PendingWithdrawal, WithdrawnNotice } from './WithdrawalEntry';
import { withdrawnDraft, offeredVersion } from './withdrawal-guard';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { useManagedActivity } from '@/features/manage/api';
import { SealConfirmation } from './SealConfirmation';
import { CloseGateSheet } from './CloseGateSheet';
import { ItemRow, EditItemSheet } from './SettlementItem';
import { SettlementVersions } from './SettlementVersions';
import { requireConnection } from '@/features/manage-people/preparation-receipts';
import { useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { CloseoutGuideCard, type CloseoutGuide } from './CloseoutGuideCard';
import { OrdinaryReviewDialog } from './OrdinaryReviewDialog';
import { SubmitReviewDialog } from './SubmitReviewDialog';
import { TimeSegments, allocationMessage } from './TimeSegments';
import { useRevisionHours, validPages } from './useRevisionHours';
import { usePolicyCloseout } from './usePolicyCloseout';
import { useReadRemainingPages } from './correction-snapshot';
import { AttendancePreparation } from './AttendancePreparation';
import { sameAttendance } from './attendance-decision';
import { BatchDecision } from './BatchDecision';
import { useSession } from '@/auth/session';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { errorMessage, isApiError, isMissingOnsiteTimes, isResultUnknown } from '@/api/errors';
import type { AppSettlementCloseResponseDto, AppSettlementItemDto } from '@/api/generated/app/types';
import { fmtDecimal, fmtHoursFromSeconds } from '@/lib/format';
import { useDebouncedValue } from '@/lib/hooks';
import { labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import {
  Button,
  ButtonLink,
  Card,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  List,
  LoadMore,
  Section,
  Segmented,
  Skeleton,
  SkeletonList,
  StatusBadge,
  TopBar,
  toast,
} from '@/ui';
import {
  type TimeSubmission,
  useCompleteActivity,
  useCloseSettlement,
  useGenerateSettlement,
  useSealEvidence,
  useUnlockAttendance,
  useSettlementItems,
  useSettlementWorkbench,
  useSubmitSettlement,
} from './api';
import {
  SETTLEMENT_GAP,
  SETTLEMENT_GAP_NEXT,
  SEALED_OPEN_GUIDE,
  TIME_BLOCKER,
  TIME_BLOCKER_NEXT,
} from './dict';

type ItemFilter = 'all' | 'pending' | 'present' | 'absent' | 'other';
type ConfirmKind = { kind: 'regenerate' | 'submit'; snapshot: string };
type DraftIntent = {
  kind: 'draft';
  previousDraftId: string | undefined;
  evidenceSealId?: string;
  previousJobId?: string;
};
type SubmitIntent = {
  identity: number;
  expectedDraftHash?: string;
  kind: 'submit';
  time?: TimeSubmission;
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
  state: 'checking' | 'unknown' | 'retry' | 'unresolved';
};

const BLOCKING_GAPS = [
  'manual_review_pending',
  'onsite_times_missing',
  'pending_result',
  'open_segment',
  'missing_contribution_rule',
  'evidence_seal_stale',
  'draft_version_stale',
];

function matchesFilter(item: AppSettlementItemDto, filter: ItemFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'pending') return item.decisionCode === 'pending';
  if (item.decisionCode !== 'determined') return false;
  if (filter === 'present') return item.resultCode === 'present';
  if (filter === 'absent') return item.resultCode === 'absent';
  return item.resultCode !== 'present' && item.resultCode !== 'absent';
}

function focusSection(id: string) {
  const panel = document.getElementById(id);
  if (id === 'closeout-guide') {
    panel?.focus({ preventScroll: true });
    document.documentElement.scrollTop = 0;
    return;
  }
  panel?.focus();
  panel?.scrollIntoView?.({ block: 'start' });
}

// 重新发起核对、断网或离开页面后，旧请求不再能打开封场确认。
function useSealCheck() {
  const active = useRef<symbol | null>(null);
  const cancel = useCallback(() => {
    active.current = null;
  }, []);
  const start = () => {
    const token = Symbol();
    active.current = token;
    return () => active.current === token;
  };
  return { start, cancel };
}

// 在异步写入状态传回页面前，同一轮点击也只受理一次。
function useWriteGuard() {
  const busy = useRef(false);
  return {
    begin() {
      if (busy.current) return false;
      busy.current = true;
      return true;
    },
    finish() {
      busy.current = false;
    },
  };
}

export default function SettlementPage() {
  const { activityId = '' } = useParams<{ activityId: string }>();
  const duty = useOutletContext<{ assisting?: boolean } | null>();
  return <CloseoutFlow key={activityId} activityId={activityId} assisting={duty?.assisting} />;
}

export function CloseoutFlow({
  activityId,
  overview = false,
  outcomeDue,
  assisting = false,
}: {
  activityId: string;
  overview?: boolean;
  assisting?: boolean;
  outcomeDue?: boolean;
}) {
  const navigate = useNavigate();
  const { hash, state } = useLocation();
  const base = `/manage/activities/${activityId}`;
  const main = `${base}/settlement`;
  const header = !overview && <TopBar title="活动收尾" back={base} />;
  const workbench = useSettlementWorkbench(activityId);
  const [unlockReview, setUnlockReview] = useState<{
    activityId: string;
    sealId: string;
    identity: number;
  } | null>(null);
  const { start: startSealCheck, cancel: cancelSealCheck } = useSealCheck();
  const [sealReview, setSealReview] = useState<{
    activityId: string;
    identity: number;
    updatedAt: number;
  } | null>(null);
  const [focus, setFocus] = useState<{ id: string } | null>(null);
  const [reviewedReturn, setReviewedReturn] = useState<string>(() =>
    hash === '#review' && typeof state?.reviewedReturn === 'string' ? state.reviewedReturn : '',
  );
  const [segmentsOpen, setSegmentsOpen] = useState(false);
  const [segmentVisit, setSegmentVisit] = useState(0);
  useEffect(() => {
    const cancel = () => {
      cancelSealCheck();
      setSealReview(null);
      setUnlockReview(null);
    };
    const stop = onlineManager.subscribe((online) => {
      if (!online) cancel();
    });
    window.addEventListener('offline', cancel);
    return () => {
      cancel();
      stop();
      window.removeEventListener('offline', cancel);
    };
  }, [activityId, cancelSealCheck]);
  const [filter, setFilter] = useState<ItemFilter>(hash === '#pending' ? 'pending' : 'all');
  const [keyword, setKeyword] = useState('');
  const debounced = useDebouncedValue(keyword, 300);
  const [editing, setEditing] = useState<{ context: string; item: AppSettlementItemDto } | null>(null);
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  const [gate, setGate] = useState<AppSettlementCloseResponseDto | null>(null);
  const sending = useWriteGuard();
  const [notice, setNotice] = useState('');
  const [readback, setReadback] = useState<SettlementReadback | null>(null);

  const data = workbench.data;
  const run = data?.run;
  const status = run?.statusCode ?? 'not_started';
  const checkOwner = !overview && status === 'closed' && data?.activityStatusCode === 'published';
  const ownerDetail = useManagedActivity(checkOwner ? activityId : undefined, true);
  const seal = data?.seal;
  const draft = data?.draft;
  const generationJob = data?.draftGenerationJob;
  const awaitingGeneratedDraft =
    generationJob?.statusCode === 'succeeded' &&
    !!generationJob.settlementVersionId &&
    draft?.id !== generationJob.settlementVersionId;
  const generationInProgress =
    ['not_started', 'drafting'].includes(status) &&
    (generationJob?.statusCode === 'pending' ||
      generationJob?.statusCode === 'processing' ||
      awaitingGeneratedDraft);
  const generationProgressText =
    generationJob?.statusCode === 'pending'
      ? '生成任务已排队'
      : awaitingGeneratedDraft
        ? '草稿已生成，正在读取结果'
        : '正在生成结算草稿';
  const generationFailed = ['failed', 'partial_failed', 'cancelled', 'dead'].includes(
    generationJob?.statusCode ?? '',
  );
  const pendingWrite = readback?.activityId === activityId &&
    (readback.intent.kind !== 'submit' || readback.intent.identity === authBridge.getIdentityVersion())
    ? readback : null;
  const submitted = data?.submitted;
  const posted = data?.posted;
  const closure = data?.closure;
  const preparationFailed = data?.gaps?.some((gap) => gap.gapCode === 'posting_preparation_failed');
  const returned = status === 'drafting' && submitted?.statusCode === 'returned' && !preparationFailed;
  const returnPending = returned && reviewedReturn !== submitted.id;
  const editable = status === 'drafting' && !!draft;

  const isPosted = status === 'posted' || status === 'closed' || status === 'correction_open';
  const reviewing = ['pending_first_review', 'pending_final_review', 'posting'].includes(status);
  const selected = isPosted ? posted : reviewing ? submitted : draft;
  const usesPolicy = data?.contributionProof?.regimeCode === 'policy_v1';
  // 概览只读工作台。重新进入名单先等本次工作台授权，再核名单权限。
  const readItems = !overview && workbench.isSuccess && workbench.isFetchedAfterMount &&
    !!selected && !generationInProgress;
  const itemsQuery = useSettlementItems(
    activityId,
    { q: debounced || undefined },
    readItems,
    selected?.id,
    undefined,
    true,
  );
  const pages = readItems && itemsQuery.isFetchedAfterMount &&
    (itemsQuery.isSuccess || itemsQuery.isFetchNextPageError) ? itemsQuery.data?.pages : undefined;
  const items = useMemo(() => flattenPages(pages), [pages]);
  const total = pages?.[0]?.total ?? 0;
  const canShowTotal =
    !debounced && !!pages && itemsQuery.isSuccess && !itemsQuery.hasNextPage && items.length === total;

  const postingBatchId = posted?.postingBatchId;

  const sealEvidence = useSealEvidence(activityId);
  const unlock = useUnlockAttendance(activityId);
  const sealCode =
    sealEvidence.isError && isApiError(sealEvidence.error) ? sealEvidence.error.code : undefined;
  const blockedByCheckouts = sealCode === 20041;
  const generate = useGenerateSettlement(activityId);
  const submit = useSubmitSettlement(activityId);
  const close = useCloseSettlement(activityId);
  const complete = useCompleteActivity(activityId);

  const gaps = data?.gaps ?? [];
  const pendingInDraft = gaps.find((gap) => gap.gapCode === 'pending_result')?.count ?? 0;
  const missingTimes = gaps.find((gap) => gap.gapCode === 'onsite_times_missing')?.count ?? 0;
  const blocking = gaps.filter((gap) => BLOCKING_GAPS.includes(gap.gapCode));
  const counts = useMemo(() => {
    const pending = items.filter((item) => item.decisionCode === 'pending').length;
    const determined = items.length - pending;
    const hours = items.reduce(
      (sum, item) => item.decisionCode === 'determined' ? sum + (item.recognizedServiceHours ?? 0) : sum,
      0,
    );
    const points = items.some(
      (item) => item.decisionCode === 'pending' || (item.resultCode === 'present' && item.recognizedContributionPoints == null),
    )
      ? null
      : items.reduce((sum, item) => sum + (item.recognizedContributionPoints ?? 0), 0);
    return { pending, determined, hours, points };
  }, [items]);
  const visible = useMemo(() => items.filter((item) => matchesFilter(item, filter)), [items, filter]);
  const unlocking =
    !!unlock.isPending || (unlock.isSuccess && unlock.data?.supersededSealId === seal?.id && !!seal);
  const sealStale = gaps.some((gap) => gap.gapCode === 'evidence_seal_stale');
  const draftStale = gaps.some((gap) => gap.gapCode === 'draft_version_stale');
  const canDecide =
    !unlocking &&
    editable &&
    !!seal &&
    data?.canEditDraftItems !== false &&
    !sealStale &&
    !draftStale &&
    !generationInProgress;
  // 当前工作台只为分类稿提供 contributionProof，包括待算状态。
  const decisionScope = {
    identity: authBridge.getIdentityVersion(),
    draftId: draft?.id ?? '',
    sealId: seal?.id ?? '',
    ordinary: data?.contributionProof === undefined,
    unresolved: gaps.some((g) => ['open_segment', 'manual_review_pending', 'onsite_times_missing'].includes(g.gapCode) && g.count > 0),
    search: debounced,
  };
  const decisionContext = JSON.stringify([activityId, draft?.version, decisionScope.draftId,
    decisionScope.sealId, decisionScope.identity, decisionScope.ordinary]);
  const editingItem = pages && canDecide && editing && editing.context === decisionContext ? editing.item : null;
  const staleEdit = !editingItem || !workbench.isSuccess || !itemsQuery.isSuccess || !!itemsQuery.isFetching || !!workbench.isFetching ||
    !sameAttendance(editingItem, items.find(r=>r.identityId===editingItem.identityId));
  const canSeal = status === 'not_started' || status === 'drafting';
  const sealed = !!seal && !sealStale;
  const canUnlock = !!seal && canSeal && data?.canUnlockAttendance === true && !generationInProgress;
  const currentUnlock =
    canUnlock &&
    unlockReview?.activityId === activityId &&
    unlockReview.sealId === seal.id &&
    unlockReview.identity === authBridge.getIdentityVersion();
  const sealDisabled =
    unlocking ||
    missingTimes > 0 ||
    workbench.isFetching ||
    workbench.isError ||
    sealEvidence.preparing ||
    sealEvidence.awaitingCheck ||
    sealEvidence.isPending;
  const showPreparation = seal
    ? sealEvidence.awaitingCheck
    : data?.attendancePreparation || blockedByCheckouts || focus?.id === 'attendance-preparation';
  const reviewIsCurrent =
    sealReview?.activityId === activityId &&
    sealReview.identity === authBridge.getIdentityVersion() &&
    sealReview.updatedAt === workbench.dataUpdatedAt;
  const reviewSeal = async () => {
    try {
      requireConnection();
    } catch {
      toast.error('网络已断开，还没锁定考勤。请联网后重新核对名单。');
      return;
    }
    const identity = authBridge.getIdentityVersion();
    let updatedAt = workbench.dataUpdatedAt;
    if (!data?.attendancePreparation) {
      // 提前打开的页面可能刚跨过截止时间。先让负责人查看新开放的整理区。
      const current = startSealCheck();
      const result = await workbench.refetch();
      if (identity !== authBridge.getIdentityVersion() || !current()) return;
      cancelSealCheck();
      if (
        !result.isSuccess ||
        result.data.seal ||
        result.data.attendancePreparation ||
        result.data.gaps.some((gap) => gap.gapCode === 'onsite_times_missing')
      )
        return;
      updatedAt = result.dataUpdatedAt;
    }
    setSealReview({ activityId, identity, updatedAt });
  };
  const mayCalculate = !!(
    !assisting &&
    usesPolicy &&
    editable &&
    sealed &&
    blocking.length === 0 &&
    !returnPending &&
    !generationInProgress &&
    !generationFailed &&
    !unlocking &&
    !pendingWrite &&
    !preparationFailed
  );
  const withdrawn = !usesPolicy && !preparationFailed && withdrawnDraft(data, activityId);
  const offered = !overview && !assisting && !usesPolicy && !pendingWrite &&
    workbench.isSuccess && workbench.isFetchedAfterMount && data?.activityId === activityId &&
    status === 'pending_first_review' && submitted?.statusCode === 'submitted' &&
    run?.currentSubmittedVersion === submitted.version &&
    offeredVersion(submitted.id, data.withdrawableVersionId, data.withdrawnVersionId);
  const readSubmitted = !overview && !assisting && usesPolicy && reviewing && !!submitted;
  const policy = usePolicyCloseout(
    activityId,
    data,
    mayCalculate || readSubmitted,
    mayCalculate &&
      !overview &&
      workbench.isSuccess &&
      !workbench.isFetching &&
      !generate.isPending &&
      !submit.isPending &&
      !editingItem &&
      !confirm,
  );
  const canSubmit = !!(
    !assisting &&
    !pendingWrite &&
    (!data?.activityId || data.activityId === activityId) &&
    (usesPolicy || (
      !!draft?.id &&
      (!draft.statusCode || draft.statusCode === 'draft') &&
      (!draft.evidenceSealId || draft.evidenceSealId === seal?.id) &&
      (withdrawn || (data?.withdrawableVersionId == null && data?.withdrawnVersionId == null &&
        (!submitted || (returned && !!submitted.id)))) &&
      (run?.currentSubmittedVersion == null || run.currentSubmittedVersion === submitted?.version) &&
      (run?.currentDraftVersion == null || run.currentDraftVersion === draft.version)
    )) &&
    !unlocking &&
    workbench.isSuccess &&
    editable &&
    sealed &&
    !returnPending &&
    !generationFailed &&
    !generationInProgress &&
    !preparationFailed &&
    blocking.length === 0 &&
    (!usesPolicy || (policy.revision && !policy.writing && !policy.error))
  );
  const binding = useSession((session) => session.me?.memberId);
  const snapshot = JSON.stringify([
    binding,
    activityId,
    data?.activityId,
    draft?.statusCode,
    draft?.evidenceSealId,
    draft?.id,
    draft?.version,
    seal?.id,
    seal?.populationRevision,
    seal?.evidenceRevision,
    seal?.workflowRevision,
    submitted?.id,
    withdrawn,
    submitted?.statusCode,
    submitted?.version,
    run?.id,
    returned,
    policy.revision?.timeRevisionId,
    policy.revision?.bucketContentHash,
    data?.contributionProof?.revisionId,
    data?.contributionProof?.recognizedPointsTotal,
    generationJob?.jobId,
    authBridge.getIdentityVersion(),
  ]);
  const classified = readSubmitted
    ? policy.submittedRevision
    : !overview && usesPolicy
      ? policy.revision
      : undefined;
  const showClassified = readSubmitted || !!classified;
  const revisionHours = useRevisionHours(activityId, classified);
  // 人员列表可能尚未翻完。只在分类记录完整、贡献汇总也已固化时展示整场合计。
  const proof = data?.contributionProof;
  const totals =
    !debounced &&
    revisionHours.summary &&
    proof?.pending === false &&
    proof.revisionId &&
    proof.recognizedPointsTotal != null &&
    proof.recognizedPointsTotal === policy.pointsTotal
      ? { seconds: revisionHours.summary.total, points: proof.recognizedPointsTotal }
      : null;
  const shownSeconds =
    totals?.seconds ??
    (showClassified
      ? revisionHours.summary &&
        items.reduce((sum, item) => sum + (revisionHours.summary?.byPerson.get(item.identityId) ?? 0), 0)
      : Math.round(counts.hours * 3600));
  const noDecisions = editable && !usesPolicy && counts.determined === 0;
  const summaryLabel = totals
    ? '送审总时长'
    : !canShowTotal
      ? debounced
        ? '已加载搜索人次时长小计'
        : '已加载人次时长小计'
      : isPosted
        ? '已入账服务时长'
        : classified
          ? '送审总时长'
          : reviewing
            ? '送审版认定服务时长'
            : counts.pending ? '已认定人次时长小计' : '草稿认定服务时长';
  const listScope = canShowTotal ? '' : `已加载 ${items.length} / ${total} 人次 · `;
  const decisionCounts = `已认定 ${counts.determined} 人次` +
    (canShowTotal || counts.pending ? `，待认定 ${counts.pending} 人次` : '');
  const summaryCaption = totals
    ? `共 ${total} 人次 · 贡献分合计 ${fmtDecimal(totals.points)}`
    : `${listScope}${decisionCounts} · ${isPosted ? '认定' : ''}贡献分${canShowTotal ? '合计' : '小计'} ${counts.points == null ? '待核算' : fmtDecimal(counts.points)}`;
  const needMore =
    (filter === 'pending' && (focus?.id === 'pending' || hash === '#pending') && counts.pending === 0) ||
    (!!policy.target && !items.some((row) => row.identityId === policy.target?.participationIdentityId));
  useReadRemainingPages({
    ...itemsQuery,
    hasNextPage: !!pages && needMore && itemsQuery.hasNextPage && validPages(pages),
  });
  const identityInfo = useMemo(
    () =>
      new Map(
        items.map((item) => [item.identityId, { label: item.member.label, session: item.session.name }]),
      ),
    [items],
  );
  const jump = (id: string) => {
    if (overview) {
      navigate(`${main}#${id}`, id === 'review' ? { state: { reviewedReturn: submitted?.id } } : undefined);
      return;
    }
    if (id === 'pending' || id === 'results' || (id === 'review' && usesPolicy)) {
      setKeyword('');
      setFilter(id === 'pending' ? 'pending' : 'all');
    }
    if (id === 'segments') {
      setSegmentsOpen(true);
      setSegmentVisit((value) => value + 1);
    }
    setFocus({ id });
  };
  const initialFocus = useRef(hash.slice(1));
  useEffect(() => {
    if (overview || !workbench.isSuccess || generationInProgress) return;
    const target = focus?.id ?? initialFocus.current;
    if (!target) return;
    const id = ['pending', 'review'].includes(target) ? 'results' : target;
    if (!document.getElementById(id)) return;
    initialFocus.current = '';
    focusSection(id);
  }, [
    focus,
    overview,
    workbench.isSuccess,
    workbench.isFetchedAfterMount,
    generationInProgress,
    selected?.id,
    segmentsOpen,
    policy.draft?.settlementVersionId,
  ]);

  const canRegenerate =
    workbench.isSuccess &&
    !unlocking &&
    editable &&
    sealed &&
    !generationInProgress &&
    (draftStale ||
      generationFailed ||
      preparationFailed ||
      blocking.some((gap) => gap.gapCode === 'missing_contribution_rule'));
  // 其他设备操作后，旧弹窗不能用于新的草稿、封场或时长版本。
  if (
    confirm &&
    (confirm.snapshot !== snapshot || !(confirm.kind === 'submit' ? canSubmit : canRegenerate))
  ) {
    if (confirm.kind === 'submit' && !usesPolicy && !submit.isPending && !pendingWrite && editable)
      setNotice('草稿或退回记录已变化，请重新核对整份名单后再提交。');
    setConfirm(null);
  }
  const regenerationReason = generationFailed
    ? '上次生成未完成，请核对后重试。'
    : draftStale
      ? '重新生成将使用最新锁定考勤记录。'
      : preparationFailed
        ? '上次入账准备未完成，请先核对现场记录。'
        : '请先确认贡献规则已补齐。';
  const canClose = !assisting && status === 'posted' && !!posted && !!postingBatchId;

  const checkSettlement = async (intent: SettlementIntent) => {
    if (intent.kind === 'submit' && intent.identity !== authBridge.getIdentityVersion()) return;
    const checking: SettlementReadback = { activityId, intent, state: 'checking' };
    setReadback(checking);
    try {
      const result = await workbench.refetch({ throwOnError: true });
      const current = result.data;
      if (intent.kind === 'submit' && intent.identity !== authBridge.getIdentityVersion()) return;
      if (!current) {
        setReadback((pending) => (pending === checking ? { ...checking, state: 'unknown' } : pending));
        return;
      }
      if (intent.kind === 'draft') {
        if (
          current.seal?.id !== intent.evidenceSealId ||
          (current.draft && current.draft.id !== intent.previousDraftId)
        ) {
          generate.confirmDraft(intent);
          setReadback((pending) => (pending === checking ? null : pending));
          return;
        }
        const job = current.draftGenerationJob;
        if (
          job &&
          (job.jobId !== intent.previousJobId ||
            job.statusCode === 'pending' ||
            job.statusCode === 'processing')
        ) {
          setReadback((pending) => (pending === checking ? null : pending));
          return;
        }
      } else if (
        current.submitted?.id !== intent.previousSubmittedId ||
        current.draft?.id !== intent.draftId ||
        current.seal?.id !== intent.evidenceSealId ||
        current.run?.statusCode !== 'drafting' ||
        (intent.returnedVersionId && current.submitted?.statusCode !== 'returned')
      ) {
        if (!intent.time) {
          // 其他设备也可能送审。工作台变化不能证明原操作成功或失败。
          setReadback((pending) => pending === checking ? { ...checking, state: 'unresolved' } : pending);
          return;
        }
        submit.confirmSubmission(intent);
        setReadback((pending) => (pending === checking ? null : pending));
        return;
      }
      setReadback((pending) => (pending === checking ? { ...checking, state: 'retry' } : pending));
    } catch {
      setReadback((pending) => (pending === checking ? { ...checking, state: 'unknown' } : pending));
    }
  };

  const sendSettlement = (intent: SettlementIntent) => {
    const stale = () => intent.kind === 'submit' && intent.identity !== authBridge.getIdentityVersion();
    if (stale() || generate.isPending || submit.isPending || !sending.begin()) return;
    const recovering = pendingWrite?.intent === intent;
    const callbacks = {
      onSettled: sending.finish,
      onSuccess: () => {
        if (stale()) return;
        setConfirm(null);
        setReadback(null);
        if (intent.kind === 'draft' && returned && submitted) setReviewedReturn(submitted.id);
        if (overview && intent.kind === 'draft') {
          if (returned) jump('review');
          else navigate(main);
        } else if (!overview) jump('closeout-guide');
      },
      onError: (error: unknown) => {
        if (stale() || error instanceof IdentityChangedError) return;
        if (intent.kind === 'submit' && !intent.time) {
          setConfirm(null);
          if (recovering) {
            setReadback({ activityId, intent, state: 'unresolved' });
            return;
          }
          if (!isResultUnknown(error)) {
            const message = isApiError(error) && error.code === 20061
              ? '与上次送审内容冲突，请先核对原操作。'
              : isApiError(error) && [20052, 20054, 20055, 20057, 20114, 20115, 20129].includes(error.code)
                ? '草稿或退回记录已变化，请重新核对整份名单后再提交。'
                : errorMessage(error);
            setNotice(message);
            void workbench.refetch();
            return;
          }
        }
        if (
          isResultUnknown(error) ||
          (intent.kind === 'draft' && isApiError(error) && error.code === 20259)
        ) {
          setConfirm(null);
          void checkSettlement(intent);
          return;
        }
        setReadback(null);
        if (
          intent.kind === 'submit' &&
          intent.time &&
          isApiError(error) &&
          (error.code === 20219 || error.isForbidden)
        ) {
          setConfirm(null);
          toast.error('无法提交本次时长，请联系管理员核对活动和送审权限。');
        } else toast.error(errorMessage(error));
      },
    };
    if (intent.kind === 'draft') generate.mutate(intent, callbacks);
    else submit.mutate(intent, callbacks);
  };

  const generateDraft = () =>
    sendSettlement({
      kind: 'draft',
      previousDraftId: draft?.id,
      evidenceSealId: seal?.id,
      previousJobId: generationJob?.jobId,
    });

  const sealAndGenerate = () => {
    if (sealDisabled || generate.isPending || !canSeal || sealed) return;
    const identity = authBridge.getIdentityVersion();
    setSealReview(null);
    sealEvidence.mutate(undefined, {
      onSuccess: (receipt) => {
        if (
          identity !== authBridge.getIdentityVersion() ||
          receipt.activityId !== activityId ||
          !receipt.sealId ||
          receipt.openSegmentCount ||
          receipt.manualReviewPendingCount
        )
          return;
        sendSettlement({
          kind: 'draft',
          evidenceSealId: receipt.sealId,
          previousDraftId: draft?.id,
          previousJobId: generationJob?.jobId,
        });
      },
    });
  };

  const confirmSubmit = (expectedDraftHash?: string) => {
    if (!usesPolicy && (!expectedDraftHash || !/^[a-f0-9]{64}$/.test(expectedDraftHash))) return;
    if (
      !draft ||
      !seal ||
      !canSubmit ||
      workbench.isFetching ||
      (usesPolicy && policy.reading) ||
      confirm?.kind !== 'submit' ||
      confirm.snapshot !== snapshot
    )
      return;
    sendSettlement({
      kind: 'submit',
      identity: authBridge.getIdentityVersion(),
      ...(usesPolicy ? {} : { expectedDraftHash }),
      draftId: draft.id,
      expectedDraftVersion: draft.version,
      evidenceSealId: seal.id,
      previousSubmittedId: submitted?.id,
      returnedVersionId: returned ? submitted?.id : undefined,
      time:
        usesPolicy && policy.revision
          ? {
              timeRevisionId: policy.revision.timeRevisionId,
              expectedBucketContentHash: policy.revision.bucketContentHash,
            }
          : undefined,
    });
  };
  const confirmClose = () => {
    if (!posted || !postingBatchId || !canClose || workbench.isFetching || close.isPending) return;
    close.mutate(
      { expectedSettlementVersionId: posted.id, expectedPostingBatchId: postingBatchId },
      {
        onSuccess: (result) => {
          setConfirm(null);
          if (result.outcome === 'closed') focusSection('closeout-guide');
          else setGate(result);
        },
      },
    );
  };

  // 权限拒绝时不得继续展示查询缓存中的名单和编辑中的依据。
  const denied = [workbench.error, readItems && itemsQuery.isFetchedAfterMount ? itemsQuery.error : null].some((error) =>
    isApiError(error) && (error.isForbidden || error.isUnauthorized || error.isNotFound || error.code === 20219),
  );
  if (denied) {
    return (
      <div className="space-y-6">
        {header}
        <Section>
          <Card>
            <p role="alert">当前无法查看这份名单。如果刚才保存时没有收到回执，结果可能已生效。请恢复权限后从活动列表重新进入核对，不要重复提交。</p>
          </Card>
        </Section>
      </div>
    );
  }
  if (workbench.isPending || (!workbench.isFetchedAfterMount && !workbench.isError)) {
    return (
      <div className="space-y-6">
        {header}
        <Section>
          <Card className="space-y-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-12 w-44" />
            <Skeleton className="h-3 w-2/3" />
          </Card>
        </Section>
        {!overview && (
          <Section title="逐人结果">
            <SkeletonList rows={5} />
          </Section>
        )}
      </div>
    );
  }
  if (workbench.isError && !data) {
    return (
      <div className="space-y-6">
        {header}
        <Section>
          <Card>
            <ErrorState
              title="活动收尾加载失败"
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
    const copy =
      pendingWrite.intent.kind === 'submit'
        ? {
            operation: '送审',
            unknown: '暂时无法确认是否已送审，请先查询当前状态。',
            retry: '尚未查到送审结果。可以用原操作号和原内容再次核查。',
          }
        : {
            operation: '草稿',
            unknown: '暂时无法确认草稿是否生成，请先查询当前状态。',
            retry: '还没查到新草稿，可以再试一次。',
          };
    return (
      <div className="space-y-6">
        {header}
        <Section title={`${copy.operation}状态待核对`}>
          <Card className="space-y-3">
            <p className="text-sm text-ink-2" role="status">
              {pendingWrite.state === 'unresolved' ? '上次送审结果仍不确定。请查询最新进度，或返回活动详情核对，勿另行送审。' : pendingWrite.state === 'retry' ? copy.retry : copy.unknown}
            </p>
            <Button
              variant="secondary"
              block
              loading={pendingWrite.state === 'checking'}
              disabled={writing}
              onClick={() => void checkSettlement(pendingWrite.intent)}
            >
              查询{copy.operation}状态
            </Button>
            {pendingWrite.state === 'retry' && (
              <Button
                variant="secondary"
                block
                loading={writing}
                onClick={() => sendSettlement(pendingWrite.intent)}
              >
                可以再试一次
              </Button>
            )}
          </Card>
        </Section>
      </div>
    );
  }

  const reopened = !seal && canSeal && (!!draft || returned || unlock.data?.activityId === activityId);
  const returnedId = returned ? submitted.id : undefined;
  const terminated = data?.activityStatusCode === 'terminated';
  const open = gaps.find((gap) => gap.gapCode === 'open_segment')?.count ?? 0;
  const pending = gaps.find((gap) => gap.gapCode === 'pending_result')?.count ?? 0;
  const manual = sealCode === 20042 || gaps.some((gap) => gap.gapCode === 'manual_review_pending');
  const showActions = () => {
    const panel = document.getElementById('activity-actions');
    if (overview && panel instanceof HTMLDetailsElement) {
      panel.open = true;
      focusSection('activity-actions');
    } else navigate(`${base}#activity-actions`);
  };
  const reviewAction = {
    label: '查看变更审核',
    run: () => {
      if (sealCode === 20044) sealEvidence.reset();
      if (complete.isError) complete.reset();
      showActions();
    },
  };
  const reviewReturn = () => {
    if (returnedId) setReviewedReturn(returnedId);
    jump('review');
  };
  const askUnlock = () => {
    if (seal && canUnlock)
      setUnlockReview({ activityId, sealId: seal.id, identity: authBridge.getIdentityVersion() });
  };
  const retry = () => {
    void workbench.refetch();
    if (mayCalculate) policy.resume();
  };
  const showRoster = () => {
    if (!sealEvidence.awaitingCheck && (seal || (!data?.attendancePreparation && !blockedByCheckouts)))
      navigate(`${base}/onsite?tab=records`);
    else jump('attendance-preparation');
  };
  const attendanceAction = { label: '去核对考勤', run: showRoster };
  const unlockAction = {
    label: '解锁考勤',
    run: askUnlock,
    disabled: workbench.isFetching || policy.writing,
  };
  const resultsAction = { label: '去逐人核对', run: () => jump(pending ? 'pending' : 'results') };
  const regenerateAction = {
    label: '重新生成结算草稿',
    run: () => setConfirm({ kind: 'regenerate', snapshot }),
    disabled: workbench.isFetching,
  };
  const refreshAction = { label: '重新读取', run: retry, loading: workbench.isFetching || policy.reading };
  const segmentAction = { label: '去核对时段', run: () => jump('segments') };
  const timeAction = (code: string) => {
    if (code === 'pending_result') return { label: '查看待认定', run: () => jump('pending') };
    if (['overlap', 'open_segment'].includes(code)) return canUnlock ? unlockAction : attendanceAction;
    if (['stale', 'source_not_ready'].includes(code)) return refreshAction;
    return segmentAction;
  };
  const next = (): CloseoutGuide => {
    if (workbench.isError || !data || (data.activityId && data.activityId !== activityId))
      return {
        step: isPosted ? 4 : reviewing ? 3 : draft ? 2 : 1,
        message: '结算状态未能更新，请先重新读取再操作。',
        action: refreshAction,
      };
    if (status === 'closed' || (status === 'not_started' && data.activityStatusCode === 'completed')) {
      if (terminated)
        return {
          step: 5,
          terminated,
          finished: true,
          message: '活动提前终止，结算已完成，收尾已完成，无需完结。',
        };
      if (data.activityStatusCode === 'completed')
        return { step: 5, finished: true, message: '活动已完结，队员可以评价了。' };
      if (
        checkOwner &&
        (ownerDetail.isError || (ownerDetail.isSuccess && ownerDetail.data.activity.id !== activityId))
      ) {
        return {
          step: 5,
          message: '结算已完成，请刷新活动信息，确认负责人。',
          action: {
            label: '重新读取活动',
            run: () => void ownerDetail.refetch(),
            loading: ownerDetail.isFetching,
          },
        };
      }
      if (
        checkOwner &&
        (!ownerDetail.isSuccess || !ownerDetail.isFetchedAfterMount || ownerDetail.isFetching)
      ) {
        return { step: 5, message: '结算已完成，正在确认活动负责人。' };
      }
      if (assisting || (checkOwner && ownerDetail.data?.myResponsibility?.responsibilityType !== 'owner')) {
        return { step: 5, message: '结算已完成，等活动负责人完结后，队员就能评价。' };
      }
      if (isApiError(complete.error) && complete.error.code === 20032)
        return { step: 5, message: '活动变更还在审核，处理完成后才能完结。', action: reviewAction };
      if (data.activityStatusCode !== 'published')
        return { step: 5, message: '结算已完成，请核对活动状态。', action: refreshAction };
      return {
        step: 5,
        message: '结算已完成，点完结后队员就能评价这次活动。',
        action: {
          label: '完结活动（开放队员评价）',
          run: () => complete.mutate(),
          loading: complete.isPending,
          disabled: workbench.isFetching,
        },
      };
    }
    if (assisting && !reviewing) {
      if (isPosted) return { step: 4, message: '已入账，由活动负责人核对并完成结算。' };
      if (sealed)
        return {
          step: 2,
          message: '考勤已锁定，结果由活动负责人核对后送审。',
          action: selected ? { label: '查看逐人结果', run: main + '#results' } : undefined,
        };
      return {
        step: 1,
        message: '请协助核对考勤，确认后由活动负责人锁定考勤。',
        action: { label: '去核对考勤', run: base + '/onsite?tab=records' },
      };
    }
    if (status === 'correction_open')
      return {
        step: 4,
        message: '有结算更正正在处理，处理完再完成结算。',
        action: { label: '去处理更正申请', run: `${base}/time-corrections` },
      };
    if (status === 'posted')
      return canClose
        ? {
            step: 4,
            message: '审核已通过。完成结算后队员可查看时长和贡献分，之后如需修改，请提交更正申请。',
            action: {
              label: '完成结算',
              run: confirmClose,
              disabled: workbench.isFetching,
              loading: close.isPending,
            },
          }
        : { step: 4, message: '暂时无法查看入账记录，暂时不能完成结算。', action: refreshAction };
    if (reviewing)
      return {
        step: 3,
        message:
          status === 'posting'
            ? '终审已通过，正在入账，完成后这里会自动更新。'
            : `已提交，正在等${status === 'pending_first_review' ? '初审' : '终审'}，审核后这里会自动更新。`,
      };
    if (!canSeal) return { step: 1, message: '收尾进度暂时无法确认，请重新读取。', action: refreshAction };
    if (unlocking)
      return {
        step: 1,
        message: '正在核对解锁结果，请稍候。',
        action: !unlock.isPending && !workbench.isFetching ? refreshAction : undefined,
      };
    if (sealEvidence.isPending) return { step: 1, message: '正在锁定考勤，完成后会自动生成结算。' };
    if (generate.isPending || generationInProgress)
      return {
        step: 2,
        message: `${generationInProgress ? generationProgressText : '正在生成结算草稿'}，完成后会自动更新。`,
      };
    if (sealEvidence.awaitingCheck)
      return { step: 1, message: '还有考勤没核实，请重新读取对应场次的名单。', action: attendanceAction };
    // 另一位负责人刚补录人员时，封场也会返回 20042；这里应去补到离时间。
    if (sealEvidence.isError && isMissingOnsiteTimes(sealEvidence.error))
      return { step: 1, message: errorMessage(sealEvidence.error), action: attendanceAction };
    if (manual)
      return {
        step: 1,
        message: '有离线打卡需要你先复核。',
        action: { label: '去复核考勤', run: `${base}/onsite?tab=review` },
      };
    if (sealCode === 20044)
      return { step: 1, message: '活动变更还在审核，处理完成后才能锁定考勤。', action: reviewAction };
    if (sealCode === 20043)
      return {
        step: 1,
        message: '有打卡尚未计入服务时段，请先核对打卡记录。',
        action: { label: '查看打卡记录', run: `${base}/onsite?tab=records` },
      };
    if (returnPending && sealed && !draftStale)
      return {
        step: canUnlock ? 1 : 2,
        message: canUnlock
          ? '考勤有误可解锁补录，只改结果可直接逐人核对。'
          : '请按退回原因核对每个人的结果。',
        action: canUnlock ? unlockAction : { label: '去逐人核对', run: reviewReturn },
      };
    if (blockedByCheckouts && seal)
      return {
        step: 1,
        message: '重新锁定考勤失败，仍有人未签退，请核对原始打卡。',
        action: canUnlock ? unlockAction : attendanceAction,
      };
    if (missingTimes || open || blockedByCheckouts)
      return {
        step: 1,
        message: missingTimes
          ? `还有 ${missingTimes} 人次缺到离时间，请先补齐。`
          : open
            ? `还有 ${open} 人次未签退，请核对离开时间。`
            : '上次锁定考勤时还有人没签退，请核对后再试。',
        action: canUnlock ? unlockAction : attendanceAction,
      };
    if (!sealed) {
      if (overview && !data.attendancePreparation?.canReadRoster)
        return {
          step: 1,
          message: '先核对各场次的签到和签退记录。',
          action: { label: '去核对考勤', run: main },
        };
      return {
        step: 1,
        message:
          reopened || sealStale
            ? '请重新核对考勤，锁定考勤后会重新生成草稿，原人工调整需要复核。'
            : '请核对签到和签退，确认锁定后将不能直接修改考勤。',
        action: {
          label: sealEvidence.preparing ? '正在保存考勤…' : '确认锁定考勤并生成结算',
          run: () => {
            if (seal) sealAndGenerate();
            else void reviewSeal();
          },
          disabled: sealDisabled,
        },
      };
    }
    if (canRegenerate) return { step: 2, message: regenerationReason, action: regenerateAction };
    if (!draft)
      return {
        step: 2,
        message: '考勤已锁定，结算草稿还没生成，不用再锁定考勤。',
        action: { label: '重试生成结算草稿', run: generateDraft, disabled: workbench.isFetching },
      };
    if (pending) return { step: 2, message: `还有 ${pending} 人次需要你确认结果。`, action: resultsAction };
    if (usesPolicy) {
      if (policy.calculating || (policy.reading && !policy.revision))
        return {
          step: 2,
          message: policy.reading && !policy.writing ? '正在核对时长和贡献分…' : '正在计算时长和贡献分…',
        };
      if (policy.target)
        return { step: 2, message: '这个时段需要你手工核对，保存后会继续计算。', action: segmentAction };
      if (policy.error) {
        if (isApiError(policy.error) && (policy.error.code === 20219 || policy.error.isForbidden)) {
          return {
            step: 2,
            message: '无法访问本次时长，请联系管理员核对活动和时长权限。',
            action: refreshAction,
          };
        }
        return {
          step: 2,
          message: errorMessage(policy.error),
          action: { label: '重新核对并计算', run: retry },
        };
      }
      if (policy.manualBlockers.length)
        return {
          step: 2,
          message: '还有时段需要核对，处理后才能提交。',
          action: timeAction(policy.manualBlockers[0].code),
        };
      if (overview && policy.needsWork)
        return {
          step: 2,
          message: '草稿已生成，去核对每个人的时长和贡献分。',
          action: { label: '去逐人核对', run: main },
        };
      if (!policy.revision)
        return { step: 2, message: '时长和人员结果还没对齐，请重新读取。', action: refreshAction };
    }
    if (!canSubmit) return { step: 2, message: '请先处理下方待核对的记录。', action: resultsAction };
    return {
      step: 3,
      message: '请核对每人结果，无误后提交审核。',
      action: {
        label: '提交审核',
        run: () => {
          if (!usesPolicy && (data.activityId !== activityId || draft?.statusCode !== 'draft' ||
            !seal?.id || draft.evidenceSealId !== seal.id)) {
            setNotice('工作稿信息未读全，请刷新后重新核对。');
            void workbench.refetch();
            return;
          }
          setNotice('');
          setConfirm({ kind: 'submit', snapshot });
        },
        disabled: workbench.isFetching || policy.reading,
        loading: submit.isPending,
      },
    };
  };
  const guide = next();
  const gateAction = (code: string) => {
    if (code === 'closure_already_active') return { label: '核对结算状态', run: retry };
    if (code === 'participation_unresolved')
      return { label: '去核对报名', run: () => navigate(`${base}/registrations`) };
    if (code === 'ledger_incomplete')
      return { label: '去查看时长明细', run: () => navigate(`${base}/time-settlement`) };
    if (['settlement_incomplete', 'result_inconsistent'].includes(code)) return resultsAction;
    if (code === 'evidence_not_sealed') return attendanceAction;
    return { label: '去查看活动', run: showActions };
  };
  const gapAction = (code: string) => {
    if (code === 'manual_review_pending')
      return { label: '离线复核', run: () => navigate(`${base}/onsite?tab=review`) };
    if (code === 'evidence_seal_stale') return { label: '去重新锁定考勤', run: () => jump('closeout-guide') };
    if (code === 'open_segment' || code === 'onsite_times_missing')
      return canUnlock
        ? { ...unlockAction, label: '去解锁' }
        : { ...attendanceAction, label: code === 'open_segment' ? '核对签退' : '核对到离' };
    if (!sealed) return attendanceAction;
    if (canRegenerate) return { ...regenerateAction, label: '去更新草稿' };
    if (code === 'pending_result') return { label: '查看待认定', run: () => jump('pending') };
    return refreshAction;
  };
  const gapsToShow =
    canSeal && !generationInProgress
      ? gaps.filter(
          (gap) =>
            ![
              'settlement_run_missing',
              'evidence_seal_missing',
              'draft_missing',
              'contribution_pending',
              'human_correction_background_disabled',
            ].includes(gap.gapCode),
        )
      : [];
  const summary = (
    <CloseoutGuideCard
      activityId={activityId}
      guide={{ ...guide, terminated }}
      returnedVersionId={returnedId}
      outcomeDue={outcomeDue}
    >
      {offered && run && submitted && (
        <PendingWithdrawal activityId={activityId} runId={run.id}
          versionId={submitted.id} versionNumber={submitted.version} />
      )}
      {withdrawn && !overview && !assisting && run && submitted && (
        <WithdrawnNotice activityId={activityId} runId={run.id} versionId={submitted.id} />
      )}
      {notice && editable && <p role="alert">{notice}</p>}
      {!assisting && returnPending && canUnlock && sealed && !draftStale && (
        <Button variant="secondary" block onClick={reviewReturn}>
          只改结果，去逐人核对
        </Button>
      )}
      {sealEvidence.isError &&
        ![20041, 20042, 20043, 20044].includes(sealCode ?? 0) &&
        !(sealEvidence.error instanceof IdentityChangedError) && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(sealEvidence.error)}
          </p>
        )}
      {policy.error != null && policy.allocationFailed && !policy.target && (
        <p className="text-sm text-warn-ink" role="alert">
          {policy.progress
            ? `已确认 ${policy.progress.done} / ${policy.progress.total} 条出勤时段认定成功。请核对剩余出勤时段后再继续。`
            : '无法读齐出勤时段，本次未开始认定。'}
        </p>
      )}
      {policy.writing && policy.progress && (
        <progress
          aria-label="时段认定进度"
          className="block w-full"
          max={policy.progress.total}
          value={policy.progress.done}
        />
      )}
    </CloseoutGuideCard>
  );
  const controls = (
    <>
      {!seal && canSeal && !sealDisabled && reviewIsCurrent && (
        <SealConfirmation
          activityId={activityId}
          canReadRoster={!!data?.attendancePreparation?.canReadRoster}
          allowDirect={!focus && !reopened && !open && !missingTimes && !blockedByCheckouts}
          onClose={() => setSealReview(null)}
          onPrepare={() => {
            setSealReview(null);
            if (data?.attendancePreparation?.canReadRoster) sealEvidence.refreshPreparation();
            jump('attendance-preparation');
          }}
          onConfirm={sealAndGenerate}
        />
      )}

      <ConfirmDialog
        open={currentUnlock && !workbench.isError}
        title="确认解锁考勤"
        description="当前锁定考勤记录会失效，操作会留记录。补录或更正后，请重新锁定考勤并生成结算。原草稿中的人工调整需要重新核对。"
        confirmLabel="确认解锁"
        danger
        loading={unlock.isPending || workbench.isFetching}
        onConfirm={() => {
          if (!currentUnlock || !unlockReview || workbench.isFetching || unlocking || workbench.isError)
            return;
          setUnlockReview(null);
          setEditing(null);
          unlock.mutate(unlockReview.sealId);
        }}
        onCancel={() => setUnlockReview(null)}
      />

      <ConfirmDialog
        open={confirm?.kind === 'regenerate' && canRegenerate}
        title="重新生成结算草稿"
        description={
          regenerationReason +
          '重新生成将按现有考勤和贡献规则计算，若生成新版，会替换当前未送审草稿及其人工调整，旧草稿记录仍然保留。'
        }
        confirmLabel="确认重新生成"
        danger
        loading={generate.isPending || workbench.isFetching}
        onConfirm={() => {
          if (canRegenerate && !workbench.isFetching && confirm?.snapshot === snapshot) generateDraft();
        }}
        onCancel={() => setConfirm(null)}
      />

      {confirm?.kind === 'submit' && confirm.snapshot === snapshot && canSubmit && draft && seal && !usesPolicy && (
        <OrdinaryReviewDialog
          key={snapshot}
          activityId={activityId}
          draftId={draft.id}
          version={draft.version}
          seal={seal}
          returnedId={returned ? submitted?.id ?? null : null}
          busy={submit.isPending || workbench.isFetching}
          onRefresh={() => {
            setConfirm(null);
            setNotice('请重新打开整份名单，核对后再提交。');
            void workbench.refetch();
          }}
          onConfirm={confirmSubmit}
          onCancel={() => setConfirm(null)}
        />
      )}
      {confirm?.kind === 'submit' && confirm.snapshot === snapshot && canSubmit && draft && usesPolicy && (
        <SubmitReviewDialog
          activityId={activityId}
          draftId={draft.id}
          revision={usesPolicy ? policy.revision : undefined}
          pointsTotal={policy.pointsTotal}
          busy={submit.isPending || workbench.isFetching || (usesPolicy && policy.reading)}
          onConfirm={confirmSubmit}
          onCancel={() => setConfirm(null)}
        />
      )}
      <CloseGateSheet result={gate} onClose={() => setGate(null)} actionFor={gateAction} />
    </>
  );
  if (overview)
    return (
      <div className="space-y-2">
        {summary}
        {controls}
        {!assisting && typeof guide.action?.run !== 'string' && !guide.finished && !generationInProgress && (
          <ButtonLink variant="ghost" block to={main}>
            {selected ? '查看逐人结果' : '查看考勤记录'}
          </ButtonLink>
        )}
      </div>
    );

  return (
    <div className="space-y-4 pb-8 [overflow-anchor:none]">
      {header}
      <div className="px-4">
        {summary}
      </div>
      {controls}
      {!generationInProgress && !generate.isPending && (
        <>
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

          {canSeal && !seal && !data?.attendancePreparation && (
            <Section>
              <Button
                variant="ghost"
                block
                loading={workbench.isFetching}
                onClick={() => void workbench.refetch()}
              >
                刷新结算状态
              </Button>
            </Section>
          )}
          {canSeal && !sealed && data?.attendancePreparation?.canReadRoster && (
            <Section>
              <ButtonLink variant="ghost" className="px-0 text-navy" to={`${base}/onsite?tab=records`}>
                去现场考勤核对或更正打卡
              </ButtonLink>
            </Section>
          )}
          {gapsToShow.length > 0 && (
            <Section title="还差什么" hint="点右边按钮去处理">
              <List>
                {gapsToShow.map((gap) => {
                  const action = gapAction(gap.gapCode);
                  return (
                    // 指引要能完整显示（ListRow 的副标题只占一行，会把「下一步怎么做」截掉）。
                    <div key={gap.gapCode} className="flex items-start justify-between gap-3 px-4 py-3.5">
                      <div className="min-w-0">
                        <p className="text-base font-medium text-ink">
                          {labelOf(SETTLEMENT_GAP, gap.gapCode)}
                        </p>
                        <p className="mt-0.5 text-sm text-ink-2">
                          {sealed && gap.gapCode === 'settlement_run_missing'
                            ? '生成草稿后将建立结算记录'
                            : gap.gapCode === 'open_segment' && seal
                              ? SEALED_OPEN_GUIDE
                              : gap.gapCode === 'pending_result' && (!sealed || draftStale)
                                ? sealed
                                  ? '请重新生成草稿，再逐人认定。'
                                  : '请先核对考勤，重新锁定考勤并生成草稿，再逐人认定。'
                                : SETTLEMENT_GAP_NEXT[gap.gapCode]}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-2">
                        <StatusBadge tone={toneOf(SETTLEMENT_GAP, gap.gapCode)}>{gap.count} 项</StatusBadge>
                        <Button variant="secondary" onClick={action.run}>
                          {action.label}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </List>
            </Section>
          )}

          {mayCalculate && policy.manualBlockers.length > 0 && (
            <Section title="时段待核对">
              <List>
                {policy.manualBlockers.map(({ code, count }) => {
                  const action = timeAction(code);
                  return (
                    <div key={code} className="space-y-2 p-3">
                      <p>
                        {labelOf(TIME_BLOCKER, code)} · {count} 项
                      </p>
                      <p className="text-sm text-ink-2">{TIME_BLOCKER_NEXT[code]}</p>
                      <Button variant="secondary" onClick={action.run}>
                        {action.label}
                      </Button>
                    </div>
                  );
                })}
              </List>
            </Section>
          )}
          {mayCalculate &&
            policy.draft &&
            !policy.writing &&
            (policy.target || segmentsOpen || hash === '#segments') && (
              <div
                id="segments"
                tabIndex={-1}
                className="scroll-mt-20"
              >
                <TimeSegments
                  key={`${policy.draft.settlementVersionId}:${policy.target?.sourceSegmentId ?? ''}:${segmentVisit}`}
                  activityId={activityId}
                  draft={policy.draft}
                  target={policy.target}
                  hint={policy.target ? allocationMessage(policy.error) : undefined}
                  identityInfo={identityInfo}
                  onSaved={() => {
                    setSegmentsOpen(false);
                    policy.resume();
                    jump('closeout-guide');
                  }}
                />
              </div>
            )}
          {selected && (
            <div
              id="results"
              tabIndex={-1}
              className="scroll-mt-20 space-y-4"
            >
              <Section>
                {readSubmitted &&
                  !classified &&
                  (policy.reading ? (
                    <p role="status">正在读取送审时长…</p>
                  ) : (
                    <Button variant="secondary" onClick={() => void policy.refetch()}>
                      重新读取送审时长
                    </Button>
                  ))}
                {classified &&
                  !revisionHours.summary &&
                  (revisionHours.reading ? (
                    <p role="status">正在核对逐人时长…</p>
                  ) : (
                    <Button variant="secondary" onClick={() => void revisionHours.refetch()}>
                      时长没读全，点此重读
                    </Button>
                  ))}
                {items.length > 0 && shownSeconds != null && (
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    {noDecisions ? (
                      <span className="text-sm font-medium text-ink-2">
                        {canShowTotal ? '暂无已确认记录' : '当前列表暂无已确认记录'}
                      </span>
                    ) : (
                      <>
                        <span className="text-sm font-medium text-ink-2">{summaryLabel}</span>
                        <span className="text-sm text-ink-2">
                          <strong className="mr-1 text-xl font-semibold text-ink">{fmtHoursFromSeconds(shownSeconds)}</strong>小时
                        </span>
                      </>
                    )}
                    <p className="w-full text-sm text-ink-2">{summaryCaption}</p>
                    {editable && !usesPolicy && !canShowTotal && pendingInDraft > 0 && (
                      <p className="w-full text-sm font-medium">全稿仍有 {pendingInDraft} 人次待确认</p>
                    )}
                  </div>
                )}
              </Section>
              <Section
                title="逐人结果"
                hint={
                  selected
                    ? `${isPosted ? '已入账' : reviewing ? '送审版' : '草稿'} 第 ${selected.version} 版${pages && itemsQuery.isSuccess ? `，共 ${total} 人次` : ''}`
                    : '生成草稿后在这里逐人认定'
                }
              >
                <div className="space-y-3">
                  {!!posted && (status === 'posted' || status === 'closed') && (
                    <ButtonLink variant="ghost" className="px-0 text-navy" to={`${base}/time-corrections`}>
                      {usesPolicy ? '查看逐段更正' : '时长与贡献分更正'}
                    </ButtonLink>
                  )}
                  {!workbench.isError && (
                    <>
                      <Segmented<ItemFilter>
                        ariaLabel="结果筛选"
                        className="grid-cols-[1.25fr_1.45fr_1fr_1fr_1fr] gap-0.5 [&>button]:px-0.5"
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
                    </>
                  )}

                  {!workbench.isError && canDecide && !policy.writing && draft && data?.canEditDraftItems && (
                    <BatchDecision
                      key={decisionContext}
                      scope={decisionScope}
                      activityId={activityId}
                      version={draft.version}
                      rows={visible.filter((item) => item.decisionCode === 'pending')}
                      hasMore={!!itemsQuery.hasNextPage}
                      readFailed={itemsQuery.isError}
                      retry={async () => {
                        await itemsQuery.refetch();
                      }}
                      refreshing={itemsQuery.isFetching || workbench.isFetching || keyword !== debounced}
                    />
                  )}
                  {workbench.isError ? null : itemsQuery.isPending || (readItems && !itemsQuery.isFetchedAfterMount) ? (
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
                              : '先锁定考勤并生成草稿，再逐人认定结算结果。'
                        }
                        className="py-8"
                      />
                    </Card>
                  ) : visible.length === 0 ? (
                    <Card>
                      <EmptyState
                        title={
                          itemsQuery.hasNextPage ? '已加载的名单里没有符合条件的人' : '这个筛选下没有人次'
                        }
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
                          classifiedSeconds={
                            showClassified
                              ? revisionHours.summary
                                ? (revisionHours.summary.byPerson.get(item.identityId) ?? 0)
                                : null
                              : undefined
                          }
                          editable={canDecide && !policy.writing && workbench.isSuccess}
                          onEdit={() => draft && setEditing({ context: decisionContext, item })}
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
                  {!workbench.isError && itemsQuery.isFetchNextPageError && (
                    <ErrorState
                      title="更多逐人结果加载失败"
                      error={itemsQuery.error}
                      onRetry={() => void itemsQuery.fetchNextPage()}
                    />
                  )}
                </div>
              </Section>
            </div>
          )}
          {policy.revision && !segmentsOpen && hash !== '#segments' && (
            <Section>
              <Button block variant="secondary" onClick={() => jump('segments')}>
                查看或调整服务时段
              </Button>
            </Section>
          )}
          {canUnlock && !returnPending && !open && !missingTimes && (
            <Section>
              <Button
                variant="secondary"
                block
                disabled={
                  workbench.isFetching ||
                  workbench.isError ||
                  unlocking ||
                  generate.isPending ||
                  submit.isPending ||
                  policy.writing
                }
                loading={unlock.isPending}
                onClick={askUnlock}
              >
                解锁考勤
              </Button>
            </Section>
          )}
          {(selected || closure) && (
            <SettlementVersions
              activityId={activityId}
              draft={draft}
              submitted={submitted}
              posted={posted}
              closure={closure}
              refresh={reviewing ? () => void workbench.refetch() : undefined}
              refreshing={workbench.isFetching}
            />
          )}
          <EditItemSheet
            key={JSON.stringify([activityId,draft?.id,editingItem?.identityId,authBridge.getIdentityVersion()])}
            scope={decisionScope}
            stale={staleEdit || policy.writing}
            item={editingItem}
            draftVersion={draft?.version ?? 0}
            open={!!editingItem}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              if (usesPolicy) policy.resume();
            }}
            activityId={activityId}
          />
        </>
      )}
    </div>
  );
}
