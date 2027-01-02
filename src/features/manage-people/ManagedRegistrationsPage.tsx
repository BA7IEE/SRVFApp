import { managedReturnSearch } from '../manage/managed-activity-filter';
import {FilterBar} from '../manage/FilterBar';
import { useDetailBack } from '../manage/useDetailBack';
import {useManagementReturn} from '../manage/useManagementReturn';
import { RegistrationAnswers } from './RegistrationAnswers';
import { SessionReviewSection } from './SessionReviewSection';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router-dom';
import { useSettings } from '@/api/settings';
import { errorMessage, friendlyText, isApiError, isResultUnknown } from '@/api/errors';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { useSession } from '@/auth/session';
import { REVIEW_PENDING_CHANGED, clearPendingReview, finishPendingRequest, hasActivePendingRequest, readPendingReview, readReviewRejection, rememberConfirmedReview, rememberReviewRejection, reservePendingReview, reviewPendingKey, type PendingReview } from './review-pending';
import { RegistrationAttachments } from '@/features/activities/RegistrationAttachments';
import { ChevronDown, ClipboardList } from 'lucide-react';
import type { AppManagedRegistrationDto, AppManagedRegistrationListItemDto } from '@/api/generated/app/types';
import { fmtDateTimeShort } from '@/lib/format';
import { useDebouncedValue } from '@/lib/hooks';
import { REGISTRATION_STATUS, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import {
  Button,
  Card,

  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,

  Input,
  KeyValue,
  List,
  LoadMore,
  Modal,
  Skeleton,
  SkeletonList,
  StatusBadge,
  Textarea,
  TopBar,
  toast,
} from '@/ui';
import {
  REGISTRATION_STATUS_CODES,
  managePeopleKeys,
  useApproveRegistration,
  useBulkReviewRegistrations,
  useCancelRegistration,
  useManagedRegistrations,
  useRegistrationCounts,
  useReopenRegistration,
  useRejectRegistration,
  type RegistrationStatusCode,
} from './api';

type DialogState =
  | { kind: 'approve' | 'reject' | 'cancel' | 'reopen'; registrationId: string }
  | { kind: 'bulk-approve' | 'bulk-reject' };

type SingleReviewAction = 'approve' | 'reject' | 'cancel' | 'reopen';
/** 仅认可 B57 已核对且与当前请求完全对应的事务拒绝。 */
function isKnownRejection(error: unknown, activityId: string, registrationId: string, action: SingleReviewAction): boolean {
  if (!isApiError(error) || error.method !== (action === 'reopen' ? 'POST' : 'PATCH')) return false;
  if (error.path !== `/api/app/v1/my/managed-activities/${activityId}/registrations/${registrationId}/${action}`) return false;
  const body = error.data;
  if (!body || typeof body !== 'object' || !('code' in body) || body.code !== error.code) return false;
  if (error.status === 404) return error.code === 20001 || error.code === 21001 || (action === 'approve' && error.code === 15001);
  if (error.status !== 409) return false;
  if (error.code === 21030) return true;
  if (action === 'approve') return [20124, 20126, 17030, 26030, 21034, 21035, 21038, 21040, 21041, 21032].includes(error.code);
  return action === 'cancel' && error.code === 21033;
}

interface ReviewNote {
  reviewNote: string | null;
  cancelReason: string | null;
}

interface BulkReviewReceipt {
  activityId: string;
  action: '通过' | '拒绝';
  rows: { id: string; name: string; problem: string | null }[];
}

const NOTE_MAX = 500;

/** 哪些状态可以做哪些动作（与后端状态机一致）。 */
const ACTIONS: Record<string, { approve?: boolean; reject?: boolean; cancel?: boolean; reopen?: boolean }> = {
  pending: { approve: true, reject: true, cancel: true },
  waitlisted: { reject: true, cancel: true },
  pass: { cancel: true },
  reject: { reopen: true },
  cancelled: {},
};

const SELECTABLE = new Set(['pending', 'waitlisted']);
const REVIEW_ACTION_LABELS: Record<string, string> = { 'bulk-approve': '批量通过', 'bulk-reject': '批量拒绝', approve: '通过报名', reject: '拒绝报名', cancel: '取消报名', reopen: '重开为待审' };

function memberName(item: AppManagedRegistrationListItemDto): string {
  return item.member.label ?? item.member.realName ?? item.member.memberNo ?? '未知队员';
}

const SESSION_RESULT_LABELS = {
  allocated: '已录取',
  waitlisted: '候补',
  unallocated: '未录取',
};

function placedLabel(item: AppManagedRegistrationListItemDto): string {
  if (item.sessionResults === undefined) {
    return item.activityPosition?.activityPositionId ? item.activityPosition.name : '未落位';
  }
  const allocated = item.sessionResults.filter((session) => session.statusCode === 'allocated');
  if (allocated.length === 0) return '未落位';
  if (allocated.length > 1) return `已录取 ${allocated.length} 场`;
  const position = allocated[0].positionName;
  return position ? `已录取 · ${position}` : '已录取';
}

interface ReasonDialogProps {
  open: boolean;
  title: string;
  description: string;
  label: string;
  hint?: string;
  required?: boolean;
  danger?: boolean;
  confirmLabel: string;
  loading: boolean;
  value: string;
  onChange: (value: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
  onStopWaiting?: () => void;
}

/** 需要写明理由或后果的二次确认：破坏性动作在这里落确认。 */
function ReasonDialog({
  open,
  title,
  description,
  label,
  hint,
  required,
  danger,
  confirmLabel,
  loading,
  value,
  onChange,
  onConfirm,
  onCancel,
  onStopWaiting,
}: ReasonDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="secondary" block onClick={loading && onStopWaiting ? onStopWaiting : onCancel} disabled={loading && !onStopWaiting}>
            {loading && onStopWaiting ? '停止等待并核对状态' : '返回'}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            block
            onClick={onConfirm}
            loading={loading}
            disabled={required && value.trim().length === 0}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Field label={label} htmlFor="review-reason" required={required} hint={hint}>
        <Textarea
          id="review-reason"
          value={value}
          maxLength={NOTE_MAX}
          placeholder={required ? '写清楚原因，队员会看到' : '可不填'}
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
    </Modal>
  );
}

interface RecoveryScope {
  activityId: string;
  identityVersion: number;
  intent: number;
}

export default function ManagedRegistrationsPage() {
  const { activityId = '' } = useParams();
  const accountId = useSession((session) => session.me?.userId ?? '');
  return <ManagedRegistrationsActivity key={`${activityId}:${accountId}`} activityId={activityId} />;
}

function ManagedRegistrationsActivity({ activityId }: { activityId: string }) {
  const [params] = useSearchParams();
  const detailBack = useDetailBack(activityId);
  const source = useSettings((settings) => settings.source);
  const baseUrl = useSettings((settings) => settings.baseUrl);
  const accountId = useSession((session) => session.me?.userId ?? '');
  const listBack=useManagementReturn(activityId);
  const pendingKey = accountId ? reviewPendingKey(source, baseUrl, accountId, activityId) : '';
  const queryClient = useQueryClient();
  const mounted = useRef(false);
  const intent = useRef(0);
  const reviewRequest = useRef<RecoveryScope | null>(null);
  const stoppedRequest = useRef<{ original: RecoveryScope; recovery: RecoveryScope } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; intent.current += 1; };
  }, []);
  const isCurrent = (scope: RecoveryScope) => mounted.current && scope.activityId === activityId &&
    scope.intent === intent.current && scope.identityVersion === authBridge.getIdentityVersion();
  const [reviewRequestState, setReviewRequestState] = useState<RecoveryScope | null>(null);
  const requestPendingHere = reviewRequestState?.activityId === activityId &&
    reviewRequestState.identityVersion === authBridge.getIdentityVersion();
  const [storedReview, setStoredReview] = useState<{ key: string; record: PendingReview | null; failed: boolean; notice?: string }>({ key: '', record: null, failed: true });
  useEffect(() => {
    const read = () => {
      if (!pendingKey) { setStoredReview({ key: '', record: null, failed: true }); return; }
      try { setStoredReview({ key: pendingKey, record: readPendingReview(pendingKey), failed: false, notice: readReviewRejection(pendingKey) }); }
      catch { setStoredReview({ key: pendingKey, record: null, failed: true }); }
    };
    read();
    window.addEventListener(REVIEW_PENDING_CHANGED, read);
    window.addEventListener('storage', read);
    return () => { window.removeEventListener(REVIEW_PENDING_CHANGED, read); window.removeEventListener('storage', read); };
  }, [pendingKey]);
  const unknownHere = storedReview.key !== pendingKey || storedReview.failed || storedReview.record !== null;
  const [showUnknownConfirmation, setShowUnknownConfirmation] = useState(false);
  const [confirmedRetrying, setConfirmedRetrying] = useState(false);
  const [confirmedRetryFailed, setConfirmedRetryFailed] = useState(false);
  const [search] = useSearchParams();
  const [status, setStatus] = useState<RegistrationStatusCode | ''>(() => search.get('status') === 'pending' ? 'pending' : '');
  const [keyword, setKeyword] = useState('');
  const debouncedKeyword = useDebouncedValue(keyword);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [notes, setNotes] = useState<Record<string, ReviewNote>>({});
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [reason, setReason] = useState('');
  const [bulkReceipt, setBulkReceipt] = useState<BulkReviewReceipt | null>(null);
  const [conflictRecovery, setConflictRecovery] = useState<(RecoveryScope & {
    phase: 'refreshing' | 'failed' | 'ready'; cause: 'conflict' | 'unknown' | 'settled'; receiptId?: string;
  }) | null>(null);
  const recovery = conflictRecovery?.activityId === activityId &&
    conflictRecovery.identityVersion === authBridge.getIdentityVersion() ? conflictRecovery.phase : null;
  const receipt = bulkReceipt?.activityId === activityId ? bulkReceipt : null;
  const receiptSuccessCount = receipt?.rows.filter((row) => row.problem === null).length ?? 0;

  const list = useManagedRegistrations(activityId, status || undefined);
  const counts = useRegistrationCounts(activityId);
  const refetchList = list.refetch;
  const refetchCounts = counts.refetch;
  const [unknownSnapshot, setUnknownSnapshot] = useState('');
  const snapshotKey = storedReview.record ? `${pendingKey}:${storedReview.record.id}:${status}` : '';
  useEffect(() => {
    if (!snapshotKey || requestPendingHere || storedReview.record?.confirmed) return;
    let active = true;
    void Promise.all([refetchList(), refetchCounts()]).then(() => {
      if (active) setUnknownSnapshot(snapshotKey);
    }).catch(() => { if (active) setUnknownSnapshot(snapshotKey); });
    return () => { active = false; };
  }, [snapshotKey, requestPendingHere, storedReview.record?.confirmed, refetchList, refetchCounts]);
  const remember = useCallback((registration: AppManagedRegistrationDto) => {
    setNotes((previous) => ({
      ...previous,
      [registration.registrationId]: {
        reviewNote: registration.reviewNote,
        cancelReason: registration.cancelReason,
      },
    }));
  }, []);
  const approve = useApproveRegistration(activityId, undefined, false, false);
  const reject = useRejectRegistration(activityId, undefined, false, false);
  const cancel = useCancelRegistration(activityId, undefined, false, false);
  const reopen = useReopenRegistration(activityId, undefined, false, false);
  const bulkApprove = useBulkReviewRegistrations(activityId, 'approve');
  const bulkReject = useBulkReviewRegistrations(activityId, 'reject');

  const items = flattenPages(list.data?.pages);
  const visible = useMemo(() => {
    const query = debouncedKeyword.trim().toLowerCase();
    if (!query) return items;
    return items.filter((item) =>
      [item.member.label, item.member.realName, item.member.memberNo, item.member.nickname].some((value) =>
        value?.toLowerCase().includes(query),
      ),
    );
  }, [items, debouncedKeyword]);

  // 只对当前列表里还可选的条目做批量操作，避免把已经处理掉的 id 再发出去。
  const selectedItems = useMemo(
    () => items.filter((item) => selected.includes(item.registrationId) && SELECTABLE.has(item.statusCode)),
    [items, selected],
  );
  const approvableIds = selectedItems
    .filter((item) => item.statusCode === 'pending')
    .map((item) => item.registrationId);
  const rejectableIds = selectedItems.map((item) => item.registrationId);

  const toggleSelected = (registrationId: string) => {
    setSelected((previous) =>
      previous.includes(registrationId)
        ? previous.filter((id) => id !== registrationId)
        : [...previous, registrationId],
    );
  };

  const hasCurrentReviewRequest = () => reviewRequest.current !== null && isCurrent(reviewRequest.current);
  const openDialog = (next: DialogState) => {
    if (hasCurrentReviewRequest() || unknownHere) return;
    intent.current += 1;
    setConflictRecovery(null);
    setReason('');
    setDialog(next);
  };
  const closeDialog = () => {
    intent.current += 1;
    setDialog(null);
    setReason('');
  };

  const dismissDialog = () => {
    if (!hasCurrentReviewRequest()) closeDialog();
  };

  const singleLoading = requestPendingHere &&
    (dialog?.kind === 'approve' || dialog?.kind === 'reject' || dialog?.kind === 'cancel');
  const reopenLoading = requestPendingHere && dialog?.kind === 'reopen';

  const refreshAfterConflict = async (scope: RecoveryScope, cause: 'conflict' | 'unknown' | 'settled' = 'conflict', receiptId?: string) => {
    if (!isCurrent(scope)) return;
    setConflictRecovery({ ...scope, cause, receiptId, phase: 'refreshing' });
    // 其他筛选的旧缓存不能在下次读取完成前展示；当前筛选由下方重读。
    const currentStatus = status || 'all';
    queryClient.removeQueries({
      queryKey: [...managePeopleKeys.root(scope.activityId), 'registrations'],
      predicate: (query) => query.queryKey[4] !== currentStatus,
    });
    void queryClient.invalidateQueries({
      queryKey: managePeopleKeys.registrations(scope.activityId, status || undefined),
      exact: true, refetchType: 'none',
    });
    try {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registrations'], type: 'active' }),
        queryClient.cancelQueries({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registration-counts'], type: 'active' }),
      ]);
      if (!isCurrent(scope)) return;
      const [latestList, latestCounts] = await Promise.all([list.refetch(), counts.refetch()]);
      if (!isCurrent(scope)) return;
      const failed = latestList.isError || latestCounts.isError;
      if (!failed) {
        try {
          const current = readPendingReview(pendingKey);
          if (receiptId && current?.id === receiptId && current.confirmed) clearPendingReview(pendingKey, current.id);
        } catch { setConflictRecovery({ ...scope, cause, receiptId, phase: 'failed' }); return; }
      }
      setConflictRecovery({ ...scope, cause, receiptId, phase: failed ? 'failed' : 'ready' });
    } catch {
      if (isCurrent(scope)) setConflictRecovery({ ...scope, cause, receiptId, phase: 'failed' });
    }
  };

  const retryConfirmed = async () => {
    const current = storedReview.record;
    if (!current?.confirmed || storedReview.key !== pendingKey || confirmedRetrying) return;
    const scope: RecoveryScope = { activityId, identityVersion: authBridge.getIdentityVersion(), intent: intent.current };
    setConfirmedRetrying(true);
    setConfirmedRetryFailed(false);
    try {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registrations'], type: 'active' }),
        queryClient.cancelQueries({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registration-counts'], type: 'active' }),
      ]);
      if (!isCurrent(scope)) return;
      const [latestList, latestCounts] = await Promise.all([list.refetch(), counts.refetch()]);
      if (!isCurrent(scope)) return;
      if (latestList.isError || latestCounts.isError) { setConfirmedRetryFailed(true); return; }
      const latest = readPendingReview(pendingKey);
      if (latest?.id !== current.id || !latest.confirmed) { setConfirmedRetryFailed(true); return; }
      clearPendingReview(pendingKey, current.id);
      setConflictRecovery(null);
    } catch {
      if (isCurrent(scope)) setConfirmedRetryFailed(true);
    } finally {
      if (isCurrent(scope)) setConfirmedRetrying(false);
    }
  };

  const stopWaiting = () => {
    const original = reviewRequest.current;
    if (!original || !isCurrent(original)) return;
    closeDialog();
    const recovery = { ...original, intent: intent.current };
    stoppedRequest.current = { original, recovery };
    setNotes({});
    reviewRequest.current = null;
    setReviewRequestState(null);
    setSelected([]);
    setExpandedId(null);
    void refreshAfterConflict(recovery, 'unknown');
  };

  const confirm = () => {
    if (!dialog || hasCurrentReviewRequest() || unknownHere) return;
    const target = 'registrationId' in dialog
      ? { registrationId: dialog.registrationId }
      : { registrationIds: dialog.kind === 'bulk-approve' ? approvableIds : rejectableIds };
    if (target.registrationIds?.length === 0) return;
    let reservation: PendingReview;
    try {
      reservation = { id: crypto.randomUUID(), ...target, action: dialog.kind, startedAt: new Date().toISOString() };
      if (!pendingKey || !reservePendingReview(pendingKey, reservation)) {
        toast.error('存在待核对的操作，请先核实结果。');
        return;
      }
    } catch {
      toast.error('无法保存待核对记录，暂不能提交。');
      return;
    }
    const scope: RecoveryScope = { activityId, identityVersion: authBridge.getIdentityVersion(), intent: intent.current };
    reviewRequest.current = scope;
    setReviewRequestState(scope);
    const text = reason.trim() || undefined;
    const conflictedId = 'registrationId' in dialog ? dialog.registrationId : null;
    const singleAction = 'registrationId' in dialog ? dialog.kind : null;
    const knownRejection = (error: unknown) => conflictedId !== null && singleAction !== null &&
      isKnownRejection(error, activityId, conflictedId, singleAction);
    const done = {
      onSuccess: (registration: AppManagedRegistrationDto) => {
        const stopped = stoppedRequest.current;
        if (stopped?.original === scope) {
          stoppedRequest.current = null;
          if (isCurrent(stopped.recovery)) {
            void refreshAfterConflict(stopped.recovery, 'settled', reservation?.id);
          }
          return;
        }
        if (reviewRequest.current === scope) reviewRequest.current = null;
        setReviewRequestState((current) => current === scope ? null : current);
        if (isCurrent(scope)) {
          remember(registration);
          toast.success(({ approve: '报名已通过', reject: '报名已拒绝', cancel: '报名已取消', reopen: '已重开为待审' } as const)[dialog.kind as 'approve' | 'reject' | 'cancel' | 'reopen']);
          closeDialog();
        }
      },
      onError: (error: unknown) => {
        const stopped = stoppedRequest.current;
        if (stopped?.original === scope) {
          if (isCurrent(stopped.recovery) && knownRejection(error)) {
            stoppedRequest.current = null;
            toast.error(errorMessage(error));
            void refreshAfterConflict(stopped.recovery, 'settled', reservation?.id);
          }
          return;
        }
        if (isCurrent(scope) && !(error instanceof IdentityChangedError) &&
            (isResultUnknown(error) || !knownRejection(error))) {
          stopWaiting();
          return;
        }
        if (reviewRequest.current === scope) reviewRequest.current = null;
        setReviewRequestState((current) => current === scope ? null : current);
        if (!isCurrent(scope) || error instanceof IdentityChangedError) return;
        toast.error(errorMessage(error));
        if (!knownRejection(error) || !isApiError(error)) return;
        if (error.code !== 21030) {
          try { if (readPendingReview(pendingKey)?.confirmed) closeDialog(); } catch { /* 保存异常时保持可见错误。 */ }
          return;
        }
        closeDialog();
        setSelected([]);
        setExpandedId(null);
        if (conflictedId)
          setNotes((previous) => {
            const next = { ...previous };
            delete next[conflictedId];
            return next;
          });
        void refreshAfterConflict({ ...scope, intent: intent.current }, 'conflict', reservation?.id);
      },
    };
    const settleReservation = async (confirmed: boolean) => {
      if (!reservation) return;
      if (confirmed && scope.identityVersion === authBridge.getIdentityVersion()) {
        const activeLists = queryClient.getQueryCache().findAll({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registrations'], type: 'active' });
        const activeCounts = queryClient.getQueryCache().findAll({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registration-counts'], type: 'active' });
        if (activeLists.length === 0 || activeCounts.length === 0) confirmed = false;
        // 先取消旧读取，排除早于回执开始的请求，再验证两组查询确实各自成功更新。
        queryClient.removeQueries({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registrations'], type: 'inactive' });
        try {
          await Promise.all([
            queryClient.cancelQueries({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registrations'], type: 'active' }),
            queryClient.cancelQueries({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registration-counts'], type: 'active' }),
          ]);
          const before = [...activeLists, ...activeCounts].map((query) => query.state.dataUpdateCount);
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registrations'], refetchType: 'active' }, { throwOnError: true }),
            queryClient.invalidateQueries({ queryKey: [...managePeopleKeys.root(scope.activityId), 'registration-counts'], refetchType: 'active' }, { throwOnError: true }),
          ]);
          if ([...activeLists, ...activeCounts].some((query, index) =>
            query.getObserversCount() === 0 || query.state.status !== 'success' || query.state.dataUpdateCount <= before[index])) confirmed = false;
        } catch { confirmed = false; }
      }
      if (scope.identityVersion !== authBridge.getIdentityVersion()) confirmed = false;
      finishPendingRequest(reservation.id);
      if (confirmed) {
        try { clearPendingReview(pendingKey, reservation.id); } catch { /* 保持待核对，不猜测已清除。 */ }
      }
    };
    const settleSuccess = async (registration: AppManagedRegistrationDto) => {
      if (reservation && registration.registrationId === reservation.registrationId && registration.activityId === activityId) {
        try { rememberConfirmedReview(pendingKey, reservation.id, { kind: 'success' }); } catch { /* 进程内继续保留处理结果，无法持久化不猜测。 */ }
      } else {
        await settleReservation(false);
        if (mounted.current && isCurrent(scope)) stopWaiting();
        return;
      }
      await settleReservation(true);
      if (mounted.current) done.onSuccess(registration);
    };
    const settleError = async (error: unknown) => {
      if (reservation && knownRejection(error) && isApiError(error)) {
        try { rememberConfirmedReview(pendingKey, reservation.id, { kind: 'rejected', code: error.code, message: errorMessage(error) }); } catch { /* 处理结果仍保留在进程内。 */ }
      }
      if (!mounted.current && knownRejection(error)) rememberReviewRejection(pendingKey, errorMessage(error));
      // 只把业务契约中的 409/21030 当作本次冲突回执；其他失败保守保留待核对。
      await settleReservation(knownRejection(error));
      if (mounted.current) done.onError(error);
    };
    switch (dialog.kind) {
      case 'approve':
        void approve.mutateAsync({ registrationId: dialog.registrationId, reviewNote: text }).then(settleSuccess, settleError);
        break;
      case 'reject':
        void reject.mutateAsync({ registrationId: dialog.registrationId, reviewNote: reason.trim() }).then(settleSuccess, settleError);
        break;
      case 'cancel':
        void cancel.mutateAsync({ registrationId: dialog.registrationId, cancelReason: text }).then(settleSuccess, settleError);
        break;
      case 'reopen':
        void reopen.mutateAsync(dialog.registrationId).then(settleSuccess, settleError);
        break;
      case 'bulk-approve':
      case 'bulk-reject': {
        const isApprove = dialog.kind === 'bulk-approve';
        const ids = isApprove ? approvableIds : rejectableIds;
        const submitted = selectedItems
          .filter((item) => ids.includes(item.registrationId))
          .map((item) => ({ id: item.registrationId, name: memberName(item) }));
        const mutation = isApprove ? bulkApprove : bulkReject;
        // 每笔独立提交。只有收到与所选各项对应的回执才能结束待核对，不能从当前状态推断本次写入。
        void mutation.mutateAsync({ ids, reviewNote: text }).then(
          async (result) => {
            if (!Array.isArray(result?.succeeded) || !Array.isArray(result.failed) || result.failed.some((item) => !item?.id || !item.message)) {
              await settleError(new Error('批量处理结果无法读取'));
              return;
            }
            const returned = [...result.succeeded, ...result.failed.map((item) => item.id)];
            if (returned.length !== ids.length || new Set(returned).size !== ids.length || ids.some((id) => !returned.includes(id))) {
              await settleError(new Error('批量处理结果与所选报名不符'));
              return;
            }
            const succeeded = new Set(result.succeeded);
            const failed = new Map(result.failed.map((item) => [item.id, friendlyText(item.message, '未能处理这条报名，请刷新名单核对')]));
            try { rememberConfirmedReview(pendingKey, reservation.id, { kind: 'batch' }); } catch { /* 会话内保留已收到的处理结果。 */ }
            await settleReservation(true);
            const stopped = stoppedRequest.current;
            if (stopped?.original === scope) {
              stoppedRequest.current = null;
              if (isCurrent(stopped.recovery)) void refreshAfterConflict(stopped.recovery, 'settled', reservation.id);
              return;
            }
            if (reviewRequest.current === scope) reviewRequest.current = null;
            if (!isCurrent(scope)) return;
            setReviewRequestState(null);
            setExpandedId(null);
            setNotes({});
            setBulkReceipt({
              activityId,
              action: isApprove ? '通过' : '拒绝',
              rows: submitted.map((item) => ({
                ...item,
                problem: succeeded.has(item.id)
                  ? null
                  : failed.get(item.id) ?? '未收到这条报名的处理结果，请刷新名单核对。',
              })),
            });
            setSelected([]);
            closeDialog();
          },
          settleError,
        );
        break;
      }
    }
  };

  const dialogItem =
    dialog && 'registrationId' in dialog
      ? items.find((item) => item.registrationId === dialog.registrationId)
      : undefined;
  const dialogName = dialogItem ? memberName(dialogItem) : '';
  const totalCount = counts.data
    ? REGISTRATION_STATUS_CODES.reduce((sum, code) => sum + counts.data[code], 0)
    : null;

  if (recovery === 'refreshing' || recovery === 'failed') {
    return (
      <div className="pb-20">
        <TopBar title="报名与审核" back={listBack ?? detailBack ?? `/manage/activities/${activityId}${managedReturnSearch(params)}`} />
        <div className="px-4 pt-3">
          <Card>
            <p role="alert" className="text-sm text-ink-2">
              {recovery === 'refreshing'
                ? (conflictRecovery?.cause === 'unknown' ? '操作结果未知，正在读取当前名单和统计；请勿重复操作。' : '正在重新读取名单和统计。')
                : (conflictRecovery?.cause === 'unknown' ? '操作结果未知，暂时无法读取名单，请重试，勿重复操作。' : '暂时无法读取最新名单，请重试。')}
            </p>
            {recovery === 'failed' && (
              <Button variant="secondary" size="sm" onClick={() => { if (conflictRecovery) void refreshAfterConflict(conflictRecovery, conflictRecovery.cause, conflictRecovery.receiptId); }}>
                重新读取
              </Button>
            )}
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="pb-20">
      <TopBar title="报名与审核" back={listBack ?? detailBack ?? `/manage/activities/${activityId}${managedReturnSearch(params)}`} />

      {storedReview.key === pendingKey && storedReview.notice && (
        <p role="status" className="px-4 pt-3 text-sm text-ink-2">上次报名操作未通过：{storedReview.notice}</p>
      )}
      {unknownHere && !requestPendingHere && (
        <div role="status" className="px-4 pt-3 text-sm text-ink-2">
          {storedReview.record?.confirmed ? (
            <>
              <p>{storedReview.record.confirmed.kind === 'batch' ? '已收到批量审核的逐项处理结果' : storedReview.record.confirmed.kind === 'success' ? '操作已成功' : `操作未通过：${friendlyText(storedReview.record.confirmed.message)}`}，请重新读取名单和统计后继续。</p>
              {confirmedRetryFailed && <p>名单或统计暂时无法读取，请重试。</p>}
              <Button variant="secondary" size="sm" onClick={() => void retryConfirmed()} loading={confirmedRetrying}>重新读取名单和统计</Button>
            </>
          ) : <p>操作结果未知，可能仍在处理。请联系管理员核实这次操作已结束，再决定后续处理；不要重复审核。</p>}
          {storedReview.record && <p className="break-all">待核对报名：{storedReview.record.registrationIds?.length ?? 1} 条。操作：{REVIEW_ACTION_LABELS[storedReview.record.action] ?? '报名审核'}；提交时间：{fmtDateTimeShort(storedReview.record.startedAt)}</p>}
          {storedReview.record && !storedReview.record.confirmed && !hasActivePendingRequest(storedReview.record.id) && (
            <Button variant="secondary" size="sm" onClick={() => setShowUnknownConfirmation(true)}>管理员已核实</Button>
          )}
        </div>
      )}
      <ConfirmDialog
        open={showUnknownConfirmation}
        title="确认解除待核对状态"
        description="只有管理员已核实上次操作已经结束时才能继续。仅查看报名当前状态无法确认上次操作已经结束；无法确认时请选择取消。"
        confirmLabel="已核实上次操作结束"
        onCancel={() => setShowUnknownConfirmation(false)}
        onConfirm={() => {
          const record = storedReview.record;
          if (!record || hasActivePendingRequest(record.id)) return;
          try { clearPendingReview(pendingKey, record.id); setShowUnknownConfirmation(false); }
          catch { toast.error('无法保存核对结果，请稍后重试。'); }
        }}
      />
      {recovery === 'ready' && conflictRecovery?.cause !== 'unknown' && (
        <p role="status" className="px-4 pt-3 text-sm text-ink-2">
          {conflictRecovery?.cause === 'settled' ? '请求已返回，名单和统计已更新，请核对。' : '报名状态已变化，名单和统计已更新，请核对。'}
        </p>
      )}
      <div className="px-4 pt-3">
        <Input id="registration-search" aria-label="搜索报名" type="search" value={keyword}
          placeholder="已加载 · 姓名/外号/编号" onChange={e=>setKeyword(e.target.value)}/>
        {counts.isPending?<Skeleton className="mt-2 h-3 w-20"/>:counts.isError&&<div role="alert">
          <span className="text-sm text-ink-2">暂时读不到报名统计，下面的列表不受影响。</span>
          <Button variant="ghost" size="sm" onClick={()=>void counts.refetch()}>重新读取</Button>
        </div>}
      </div>
      <FilterBar<RegistrationStatusCode|''> label="按报名状态筛选" value={status}
        primary={['','pending','pass']}
        options={[{value:'',label:'全部',count:counts.isError?null:totalCount},...REGISTRATION_STATUS_CODES.map(code=>({value:code,label:labelOf(REGISTRATION_STATUS,code),count:counts.isError?null:counts.data?.[code]}))]}
        disabled={singleLoading||reopenLoading||confirmedRetrying} onChange={next=>{
          if(hasCurrentReviewRequest())return;
          setStatus(next);
          setSelected([]);
        }}/>
      <div className="mt-3 px-4">
        {list.isPending || (unknownHere && snapshotKey !== '' && unknownSnapshot !== snapshotKey) ? (
          <SkeletonList rows={5} />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<ClipboardList size={22} />}
            title={
              debouncedKeyword.trim()
                ? '没有匹配的报名'
                : status
                  ? `没有${labelOf(REGISTRATION_STATUS, status)}的报名`
                  : '还没有报名'
            }
            description={
              debouncedKeyword.trim()
                ? '换一个关键词，或清空搜索看全部。'
                : status
                  ? '换一个状态看看。'
                  : '队员提交报名后会出现在这里。'
            }
            action={
              debouncedKeyword.trim() || status ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setKeyword('');
                    setStatus('');
                    setSelected([]);
                  }}
                >
                  查看全部报名
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <List>
              {visible.map((item) => {
                const id = item.registrationId;
                const expanded = expandedId === id;
                const actions = ACTIONS[item.statusCode] ?? {};
                const sessionTargets = item.reviewTargets ?? [];
                const sessionReview = sessionTargets.length > 0;
                const selectable = !unknownHere && SELECTABLE.has(item.statusCode);
                const checked = selected.includes(id);
                const note = notes[id];
                return (
                  <div key={id} className="px-4 py-2.5">
                    <div className="flex items-start gap-2">
                      {selectable ? (
                        <label className="-ml-2 flex size-11 shrink-0 items-center justify-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSelected(id)}
                            aria-label={`选择 ${memberName(item)} 的报名`}
                            className="size-5 accent-brand"
                          />
                        </label>
                      ) : <span aria-hidden className="-ml-2 w-11 shrink-0" />}
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setExpandedId(expanded ? null : id)}
                        className="grid min-h-11 min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 py-1 text-left"
                      >
                        <span className="min-w-0 flex-1">
                          {/* 标题只放姓名：队员编号很长，放同一行会把名字挤掉（编号在展开详情里）。 */}
                          <span className="block break-words text-base font-medium text-ink">
                            {item.member.realName ?? memberName(item)}
                          </span>
                        </span>
                        <span className="flex max-w-36 flex-wrap items-center justify-end gap-1">
                          {item.statusCode === 'waitlisted' && item.waitlistPosition != null && (
                            <span className="text-xs text-ink-3 tabular">第 {item.waitlistPosition} 位</span>
                          )}
                          <StatusBadge tone={toneOf(REGISTRATION_STATUS, item.statusCode)}>
                            {labelOf(REGISTRATION_STATUS, item.statusCode)}
                          </StatusBadge>
                          <ChevronDown
                            aria-hidden
                            size={16}
                            className={`text-ink-3 transition-transform ${expanded ? 'rotate-180' : ''}`}
                          />
                        </span>
                        <span className="col-span-2 break-words text-sm text-ink-2 tabular">
                          {placedLabel(item)} · <span className="inline-block">报名于 {fmtDateTimeShort(item.registeredAt)}</span>
                        </span>
                      </button>
                    </div>

                    {expanded && (
                      <div className="mt-2 rounded-control bg-surface-2 px-3">
                        <KeyValue
                          items={[
                            {
                              label: '队员编号',
                              value: <span className="tabular">{item.member.memberNo ?? '—'}</span>,
                            },
                            { label: '姓名', value: item.member.realName ?? '—' },
                            { label: '外号', value: item.member.nickname ?? '—' },
                            {
                              label: item.sessionResults === undefined ? '落位岗位' : '场次录取结果',
                              value: item.sessionResults?.length ? (
                                <ul className="space-y-1">
                                  {item.sessionResults.map((session) => (
                                    <li key={session.sessionId}>
                                      <span>{session.sessionName} · {SESSION_RESULT_LABELS[session.statusCode]}</span>
                                      {session.positionName && <span className="block text-sm text-ink-2">{session.positionName}</span>}
                                    </li>
                                  ))}
                                </ul>
                              ) : placedLabel(item),
                            },
                            {
                              label: '报名时间',
                              value: <span className="tabular">{fmtDateTimeShort(item.registeredAt)}</span>,
                            },
                            {
                              label: '审核时间',
                              value: <span className="tabular">{fmtDateTimeShort(item.reviewedAt)}</span>,
                            },
                            ...(item.cancelledAt
                              ? [
                                  {
                                    label: '取消时间',
                                    value: (
                                      <span className="tabular">{fmtDateTimeShort(item.cancelledAt)}</span>
                                    ),
                                  },
                                ]
                              : []),
                            ...(note?.reviewNote ? [{ label: '审核备注', value: note.reviewNote }] : []),
                            ...(note?.cancelReason ? [{ label: '取消原因', value: note.cancelReason }] : []),
                          ]}
                        />
                        {sessionReview && (
                          <SessionReviewSection
                            activityId={activityId}
                            registrationId={id}
                            memberName={memberName(item)}
                            targets={sessionTargets}
                            disabled={unknownHere || requestPendingHere}
                          />
                        )}
                        {!unknownHere && ((actions.approve && !sessionReview) || (actions.reject && !sessionReview) || actions.cancel || actions.reopen) && (
                          <div className="flex flex-wrap gap-2 border-t border-hairline py-3">
                            {actions.approve && !sessionReview && (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => openDialog({ kind: 'approve', registrationId: id })}
                              >
                                通过
                              </Button>
                            )}
                            {actions.reject && !sessionReview && (
                              <Button
                                variant="danger"
                                size="sm"
                                onClick={() => openDialog({ kind: 'reject', registrationId: id })}
                              >
                                拒绝
                              </Button>
                            )}
                            {actions.cancel && (
                              <Button
                                variant="danger"
                                size="sm"
                                onClick={() => openDialog({ kind: 'cancel', registrationId: id })}
                              >
                                取消报名
                              </Button>
                            )}
                            {actions.reopen && (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => openDialog({ kind: 'reopen', registrationId: id })}
                              >
                                重开为待审
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    {expanded && source === 'real' && (
                      <RegistrationAnswers accountId={accountId} activityId={activityId} registrationId={id} refreshedAt={list.dataUpdatedAt} />
                    )}
                    {expanded && source === 'real' && (
                      <RegistrationAttachments key={activityId + ':' + id} registrationId={id} activityId={activityId} />
                    )}
                  </div>
                );
              })}
            </List>
            <LoadMore
              loading={list.isFetchingNextPage}
              hasMore={!!list.hasNextPage}
              onClick={() => void list.fetchNextPage()}
              endLabel="已显示全部报名"
            />
          </>
        )}
      </div>

      {selectedItems.length > 0 && (
        <div
          className="fixed inset-x-0 bottom-0 z-20 mx-auto w-full max-w-[560px] border-t border-hairline bg-surface/95 px-4 pt-3 backdrop-blur-md"
          style={{ paddingBottom: 'calc(0.75rem + var(--safe-bottom))' }}
        >
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-sm text-ink-2">已选 {selectedItems.length} 条</span>
            <Button variant="ghost" size="sm" onClick={() => setSelected([])}>
              清空
            </Button>
            <Button variant="danger" size="sm" onClick={() => openDialog({ kind: 'bulk-reject' })}>
              批量拒绝
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={approvableIds.length === 0}
              onClick={() => openDialog({ kind: 'bulk-approve' })}
            >
              批量通过
            </Button>
          </div>
          {approvableIds.length < selectedItems.length && (
            <p className="mt-1.5 text-xs text-ink-3">
              所选里有候补报名，批量通过只处理其中的 {approvableIds.length} 条待审核。
            </p>
          )}
        </div>
      )}

      <ReasonDialog
        open={dialog?.kind === 'approve'}
        title="通过报名"
        description={`${dialogName} 的报名将通过审核，录取结果以场次分配为准。`}
        label="审核备注"
        hint="可不填，队员会看到。"
        confirmLabel="通过报名"
        loading={singleLoading}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={dismissDialog}
        onStopWaiting={stopWaiting}
      />
      <ReasonDialog
        open={dialog?.kind === 'reject'}
        title="拒绝报名"
        description={`${dialogName} 的报名将被拒绝，队员会看到理由。`}
        label="拒绝理由"
        required
        danger
        confirmLabel="拒绝报名"
        loading={singleLoading}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={dismissDialog}
        onStopWaiting={stopWaiting}
      />
      <ReasonDialog
        open={dialog?.kind === 'cancel'}
        title="取消报名"
        description={`${dialogName} 将失去本活动的名额，已落位的参与身份同时失效。`}
        label="取消原因"
        danger
        confirmLabel="取消报名"
        loading={singleLoading}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={dismissDialog}
        onStopWaiting={stopWaiting}
      />
      <ConfirmDialog
        open={dialog?.kind === 'reopen'}
        title="重开为待审"
        description={`${dialogName} 的报名会回到待审核，原拒绝理由会被清除，需要重新审核。`}
        confirmLabel="重开为待审"
        loading={reopenLoading}
        onConfirm={confirm}
        onCancel={dismissDialog}
        onStopWaiting={stopWaiting}
      />
      <ReasonDialog
        open={dialog?.kind === 'bulk-approve'}
        title="批量通过"
        description={`将通过 ${approvableIds.length} 条待审报名，录取结果以场次分配为准。`}
        label="统一备注"
        confirmLabel="批量通过"
        loading={requestPendingHere}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={dismissDialog}
        onStopWaiting={stopWaiting}
      />
      <ReasonDialog
        open={dialog?.kind === 'bulk-reject'}
        title="批量拒绝"
        description={`将拒绝 ${rejectableIds.length} 条报名，队员会看到理由。`}
        label="统一拒绝理由"
        hint="不填会记为「批量驳回」。"
        danger
        confirmLabel="批量拒绝"
        loading={requestPendingHere}
        value={reason}
        onChange={setReason}
        onConfirm={confirm}
        onCancel={dismissDialog}
        onStopWaiting={stopWaiting}
      />
      {receipt && (
        <Modal
          open
          title={`批量${receipt.action}结果`}
          description={`已${receipt.action} ${receiptSuccessCount} 条，${receipt.rows.length - receiptSuccessCount} 条未处理`}
          onClose={() => setBulkReceipt(null)}
          footer={<Button block onClick={() => setBulkReceipt(null)}>知道了</Button>}
        >
          <ul className="divide-y divide-hairline">
            {receipt.rows.map((row) => (
              <li key={row.id} className="space-y-1 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="min-w-0 break-words font-medium">{row.name}</span>
                  <StatusBadge tone={row.problem === null ? 'ok' : 'danger'}>
                    {row.problem === null ? `已${receipt.action}` : '未处理'}
                  </StatusBadge>
                </div>
                {row.problem !== null && <p className="text-sm text-danger-ink">{row.problem}</p>}
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  );
}
