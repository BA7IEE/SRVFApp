import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { LocateFixed, QrCode, RefreshCw, ScanLine } from 'lucide-react';
import type {
  AppActivityDetailSessionDto,
  AppActivityPunchDto,
  AppActivityPunchReceiptDto,
  AppActivityPunchStateDto,
} from '@/api/generated/app/types';
import { isApiError } from '@/api/errors';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { matchesTokenScanGeneration, readScanGeneration, ScanIdentityChangedError } from '@/auth/scan-generation';
import { useSettings } from '@/api/settings';
import { bj, fmtDateTime, fmtRange } from '@/lib/format';
import { useGeolocation, useNow, type GeoPosition } from '@/lib/hooks';
import { createOperationKey } from '@/lib/operation-key';
import { cn } from '@/lib/cn';
import { toast } from '@/ui/Toast';
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  HeroFigure,
  QrScanner,
  Section,
  Skeleton,
  Tag,
  TopBar,
} from '@/ui';
import { activityKeys, useActivityDetail, usePunch, usePunchState, useTerminatedCheckout } from './api';
import { readDemoPosition, readDemoQrToken } from './demo-qr';
import { PunchReceiptCard } from './components/PunchReceiptCard';
import { punchAvailability } from './punch-availability';
import { describePunchError, type PunchErrorInfo } from './components/punch-errors';
import { activityListReturnPath } from './navigation';
import { clearDirectScan, consumeDirectScan, normalizeScannedLink, peekDirectScan, type DirectScan } from './direct-scan';

interface ProbeResult {
  pending: boolean;
  error: unknown;
  state?: AppActivityPunchStateDto;
  updatedAt?: number;
}
type PunchSession = Pick<
  AppActivityDetailSessionDto,
  'id' | 'name' | 'startAt' | 'endAt' | 'locationText'
> & { locationSupplement?: string | null };

// 同场可能由另一端或工作人员继续打卡。仅凭查询时间变新，不能认定刚才的回执已过期。
function hasLaterPunch(state: AppActivityPunchStateDto | undefined, receipt: AppActivityPunchReceiptDto): boolean {
  if (!state || !isVerifiedState(state)) return false;
  const latest = state.attendanceStatus === 'present' ? state.lastCheckInAt
    : state.attendanceStatus === 'checked_out' ? state.lastCheckOutAt
    : state.attendanceStatus === 'early_departed' ? state.lastEndedAt : null;
  if (!latest) return false;
  const time = Date.parse(latest);
  return time > Date.parse(receipt.occurredAt) && time <= Date.parse(state.serverTime);
}

function receiptAwaitingState(state: AppActivityPunchStateDto, receipt?: AppActivityPunchReceiptDto | null): boolean {
  return !!receipt && (
    (receipt.eventTypeCode === 'check_in' && !state.isPresent) ||
    (receipt.eventTypeCode === 'check_out' && state.isPresent)
  );
}

function punchStatusLabel(state?: AppActivityPunchStateDto, receipt?: AppActivityPunchReceiptDto | null): string {
  if (state && receipt && receiptAwaitingState(state, receipt)) {
    return receipt.eventTypeCode === 'check_in' ? '已签到' : '已签退';
  }
  if (!state) return '读取中';
  if (punchAvailability(state, 0).kind === 'invalid') return '状态待确认';
  const status: unknown = state.attendanceStatus;
  if (status === 'present' && state.isPresent) return '已签到';
  if (status === 'checked_out' && !state.isPresent) return '已签退';
  if (status === 'early_departed' && !state.isPresent) return '提前离场';
  if (status === 'not_checked_in' && !state.isPresent) return '未签到';
  return '状态待确认';
}

function availablePunchTime(value: unknown): string | null {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? bj(value).format('YYYY-MM-DD HH:mm:ss') : null;
}

// 不保存二维码或账号信息。请求一旦发出，收到明确回执或核对实际状态前保留标记，
// 避免刷新、切换账号或重新进入页面后把未知结果当成新的一次扫码。
function pendingKey(activityId: string, sessionId: string) {
  return `srvf-punch-pending:${activityId}:${sessionId}`;
}
function hasPending(key: string) {
  try {
    return sessionStorage.getItem(key) !== null;
  } catch {
    return true;
  }
}
function claimPending(key: string, marker: string) {
  try {
    if (sessionStorage.getItem(key) !== null) return false;
    sessionStorage.setItem(key, marker);
    return sessionStorage.getItem(key) === marker;
  } catch {
    return false;
  }
}
function clearPending(key: string, marker: string) {
  try {
    if (sessionStorage.getItem(key) !== marker) return false;
    sessionStorage.removeItem(key);
    window.dispatchEvent(new CustomEvent('srvf-punch-settled', { detail: key }));
    return true;
  } catch {
    return false;
  }
}

// 仅网络中断可凭同一次登录、同场次、更新的事实恢复下一动作。
// 登录代次是随机标记，不能用于认证。不补写、不推断本次请求拿到了成功回执。
function rememberInterrupted(key: string, marker: string, generation: string | undefined, before: AppActivityPunchStateDto) {
  if (!generation || !/^(active|token):[0-9a-f-]{36}$/i.test(generation)) return;
  try {
    if (sessionStorage.getItem(key) !== marker) return;
    sessionStorage.setItem(key, JSON.stringify({
      marker, generation, action: before.nextAllowedAction, observed: Date.parse(before.serverTime),
      start: before.checkInAt ?? null,
    }));
  } catch {
    // 原标记仍阻止重扫。
  }
}

function matchingTransition(key: string, state: AppActivityPunchStateDto) {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw || !isVerifiedState(state)) return;
    const prior: unknown = JSON.parse(raw);
    if (!prior || typeof prior !== 'object' || !('marker' in prior) || typeof prior.marker !== 'string' ||
        !('generation' in prior) || typeof prior.generation !== 'string' || !prior.generation ||
        !('observed' in prior) || typeof prior.observed !== 'number' || !('action' in prior)) return;
    let at: number;
    if (prior.action === 'check_in' && state.attendanceStatus === 'present' &&
        state.lastCheckInAt && state.lastCheckInAt === state.checkInAt) {
      at = Date.parse(state.lastCheckInAt);
    } else if (prior.action === 'check_out' && state.attendanceStatus === 'checked_out' &&
        'start' in prior && state.lastCheckInAt && prior.start === state.lastCheckInAt &&
        state.lastCheckOutAt && state.lastCheckOutAt === state.lastEndedAt) {
      at = Date.parse(state.lastCheckOutAt);
    } else return;
    if (at > prior.observed && at <= Date.parse(state.serverTime)) return { raw, generation: prior.generation };
  } catch {
    // 无法读取或只有原始请求标记时继续拦截。
  }
}

// selfPunch 在事务创建考勤事件前返回的业务错误；与其余冲突或无效信封区分。
const safeRejectStatus: Record<number, number> = {
  22076: 400,
  22084: 404,
  22085: 409,
  22086: 409,
  22087: 409,
  22089: 409,
  22090: 400,
  22091: 400,
  22092: 409,
  22093: 409,
  22094: 409,
  22101: 409,
};
function isDefiniteRejection(error: unknown, path: string) {
  if (
    !isApiError(error) ||
    error.method !== 'POST' ||
    error.path !== path ||
    safeRejectStatus[error.code] !== error.status
  )
    return false;
  if ((error.code === 22076 || error.code === 22101) && !path.endsWith('/punches/check-in')) return false;
  return (
    typeof error.data === 'object' &&
    error.data !== null &&
    'code' in error.data &&
    error.data.code === error.code
  );
}
function isCorrectedEvent(error: unknown, path: string): boolean {
  return isApiError(error) && error.method === 'POST' && error.path === path && error.status === 409 && error.code === 22096 &&
    typeof error.data === 'object' && error.data !== null && 'code' in error.data && error.data.code === 22096;
}
function isVerifiedState(value: AppActivityPunchStateDto): boolean {
  return punchAvailability(value, 0).kind !== 'invalid';
}

/** 逐场次读取本人的打卡状态；没有参与身份的场次后端返回 22076。 */
function SessionProbe({
  activityId,
  session,
  onResult,
}: {
  activityId: string;
  session: PunchSession;
  onResult: (sessionId: string, result: ProbeResult) => void;
}) {
  const query = usePunchState(activityId, session.id);
  useEffect(() => {
    onResult(session.id, { pending: query.isPending, error: query.error, state: query.data, updatedAt: query.dataUpdatedAt });
  }, [session.id, query.isPending, query.error, query.data, query.dataUpdatedAt, onResult]);
  return null;
}

function StepTitle({ index, children }: { index: number; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-tint text-xs font-bold text-navy tabular"
      >
        {index}
      </span>
      <h4 className="text-sm font-semibold text-ink">{children}</h4>
    </div>
  );
}

function PunchPanel({
  activityId,
  session,
  state,
  isMock,
  directScan,
  terminated,
  stateUpdatedAt,
  receipt,
  setReceipt,
}: {
  activityId: string;
  session: PunchSession;
  state: AppActivityPunchStateDto;
  isMock: boolean;
  directScan?: DirectScan;
  terminated: boolean;
  stateUpdatedAt?: number;
  receipt: AppActivityPunchReceiptDto | null;
  setReceipt: (sessionId: string, receipt: AppActivityPunchReceiptDto | null) => void;
}) {
  const queryClient = useQueryClient();
  const { checkIn, checkOut } = usePunch(activityId, session.id);
  const { state: geoState, position: geoPosition, error: geoError, request: requestGeo } = useGeolocation();
  const [demoPosition, setDemoPosition] = useState<GeoPosition | null>(null);
  const [intent, setIntent] = useState<{
    token: string;
    key: string;
    action: 'check_in' | 'check_out';
    identityVersion: number;
    tokenGeneration?: string;
  } | null>(null);
  const attempted = useRef<string | null>(null);
  const activeScanner = useRef<{ identityVersion: number } | null>(null);
  const pendingId = pendingKey(activityId, session.id);
  const [resultUnknown, setResultUnknown] = useState(() => hasPending(pendingId));
  const mounted = useRef(false);
  const [scannerAttempt, setScannerAttempt] = useState<{ identityVersion: number } | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const refreshedBoundary = useRef<string | null>(null);
  const [failure, setFailure] = useState<PunchErrorInfo | null>(null);
  const now = useNow(1000).getTime();
  const [positionLocationRequired, setPositionLocationRequired] = useState(false);
  const locationRequired = positionLocationRequired || state.locationRequired === true;

  useEffect(() => {
    mounted.current = true;
    const onSettled = (event: Event) => {
      if ((event as CustomEvent<string>).detail === pendingId) setResultUnknown(hasPending(pendingId));
    };
    window.addEventListener('srvf-punch-settled', onSettled);
    return () => {
      mounted.current = false;
      window.removeEventListener('srvf-punch-settled', onSettled);
    };
  }, [pendingId]);

  useEffect(() => {
    if (!resultUnknown) return;
    const match = matchingTransition(pendingId, state);
    if (!match) return;
    const identity = authBridge.getIdentityVersion();
    let stale = false;
    void readScanGeneration().then((current) => {
      if (stale || identity !== authBridge.getIdentityVersion() || current !== match.generation) return;
      if (!clearPending(pendingId, match.raw)) return;
      setIntent(null);
      setFailure(null);
    }).catch(() => { /* 未核对登录代次时保留标记 */ });
    return () => { stale = true; };
  }, [pendingId, resultUnknown, state]);

  const position = geoPosition ?? demoPosition;
  const action = terminated ? 'check_out' : state.nextAllowedAction;
  const availability = punchAvailability(state, typeof stateUpdatedAt === 'number' ? now - stateUpdatedAt : NaN);
  const terminatedBlocked = terminated && (!state.isPresent || state.nextAllowedAction !== 'check_out');
  const windowBlocked = availability.kind !== 'open';
  const stateConflict = availability.kind === 'invalid';
  const attendanceEnded = !stateConflict && !state.isPresent && (
    availability.kind === 'closed' ||
    (availability.kind === 'unavailable' &&
      (state.attendanceStatus === 'checked_out' || state.attendanceStatus === 'early_departed'))
  );
  const awaitingState = receiptAwaitingState(state, receipt);
  const confirmedCompletion = attendanceEnded && !awaitingState &&
    (state.attendanceStatus === 'checked_out' || state.attendanceStatus === 'early_departed');
  // POST 回执已确认本次操作。下一步资格和时间仍须等状态接口读回。
  const statusLabel = stateConflict && !awaitingState ? '状态待确认' : punchStatusLabel(state, receipt);
  const refreshBoundary = availability.kind === 'open' || (availability.kind === 'closed' && availability.value.status === 'open') ? availability.value.closesAt : availability.kind === 'not_started' ? availability.value.opensAt : null;
  const actionLabel = action === 'check_in' ? '签到' : '签退';
  const canReturn = state.attendanceStatus === 'checked_out' && !state.isPresent &&
    action === 'check_in' && availability.kind === 'open' && !awaitingState;
  const requestLocation = !terminatedBlocked && !windowBlocked && !awaitingState && locationRequired;
  useEffect(() => {
    if (requestLocation) requestGeo();
  }, [requestGeo, requestLocation]);
  const mutation = action === 'check_in' ? checkIn : checkOut;
  const locationMissing = locationRequired && (!position || (geoState !== 'ready' && !demoPosition));
  const locationInvalid =
    !!position &&
    (!Number.isFinite(position.longitude) ||
      Math.abs(position.longitude) > 180 ||
      !Number.isFinite(position.latitude) ||
      Math.abs(position.latitude) > 90 ||
      !Number.isFinite(position.accuracy) ||
      position.accuracy < 0 ||
      position.accuracy > 99999999.99);

  const refreshState = useCallback(
    () => void queryClient.invalidateQueries({ queryKey: activityKeys.punchState(activityId, session.id) }),
    [queryClient, activityId, session.id],
  );

  useEffect(() => {
    const refreshOnReturn = () => { if (document.visibilityState === 'visible') refreshState(); };
    document.addEventListener('visibilitychange', refreshOnReturn);
    window.addEventListener('focus', refreshOnReturn);
    return () => { document.removeEventListener('visibilitychange', refreshOnReturn); window.removeEventListener('focus', refreshOnReturn); };
  }, [refreshState]);

  useEffect(() => {
    if (!refreshBoundary || typeof stateUpdatedAt !== 'number') return;
    const refreshKey = JSON.stringify([session.id, state.serverTime, stateUpdatedAt, refreshBoundary]);
    if (refreshedBoundary.current === refreshKey) return;
    const boundary = Date.parse(refreshBoundary);
    const serverAt = Date.parse(state.serverTime);
    const remaining = boundary - serverAt - (now - stateUpdatedAt);
    if (!Number.isFinite(remaining)) return;
    const timer = window.setTimeout(() => {
      if (refreshedBoundary.current === refreshKey) return;
      refreshedBoundary.current = refreshKey;
      refreshState();
    }, Math.max(0, Math.min(remaining + 250, 2_147_000_000)));
    return () => window.clearTimeout(timer);
  }, [session.id, refreshBoundary, state.serverTime, stateUpdatedAt, refreshState, now]);

  useEffect(() => {
    if (!directScan || directScan.sessionId !== session.id || !consumeDirectScan(directScan)) return;
    if (directScan.identityVersion !== authBridge.getIdentityVersion() || terminatedBlocked || windowBlocked || awaitingState || stateConflict || resultUnknown || mutation.isPending || directScan.actionCode !== action) {
      queueMicrotask(() => { if (mounted.current) setFailure({ message: '考勤状态已变化', next: '请核对当前状态后重新扫码。' }); });
      return;
    }
    queueMicrotask(() => { if (mounted.current) setIntent({
      token: directScan.token, key: createOperationKey(), action,
      identityVersion: directScan.identityVersion, tokenGeneration: directScan.tokenGeneration,
    }); });
  }, [directScan, session.id, action, mutation.isPending, stateConflict, resultUnknown, terminatedBlocked, windowBlocked, awaitingState]);

  const scanBlocked = terminatedBlocked || windowBlocked || awaitingState || stateConflict || resultUnknown || mutation.isPending;
  useEffect(() => {
    if (!scanBlocked || !scannerAttempt || activeScanner.current !== scannerAttempt) return;
    // 截止提示不能被扫码层挡住。即便之后重新开放，旧相册的迟到回调也不能提交。
    activeScanner.current = null;
    queueMicrotask(() => {
      if (mounted.current) setScannerAttempt((current) => current === scannerAttempt ? null : current);
    });
  }, [scanBlocked, scannerAttempt]);

  const onScan = (text: string, attempt: { identityVersion: number } | null) => {
    if (!attempt || activeScanner.current !== attempt || !text || scanBlocked) return;
    activeScanner.current = null;
    setScannerAttempt(null);
    if (attempt.identityVersion !== authBridge.getIdentityVersion()) {
      setIntent(null);
      setReceipt(session.id, null);
      setFailure({ message: '登录状态已变化', next: '请重新扫码。' });
      return;
    }
    setIntent({ token: normalizeScannedLink(text), key: createOperationKey(), action, identityVersion: attempt.identityVersion });
    setFailure(null);
    setReceipt(session.id, null);
  };

  const fillDemoQr = async () => {
    setDemoBusy(true);
    try {
      const token = await readDemoQrToken(activityId, session.id, action);
      if (token) onScan(token, scannerAttempt);
      else toast.error('这个场次现在没有可用的演示二维码', '请换一个场次，或稍后再试。');
    } finally {
      setDemoBusy(false);
    }
  };

  const fillDemoGeo = async () => {
    const demo = await readDemoPosition();
    if (demo) setDemoPosition(demo);
  };

  // 状态冲突出现后，旧扫码意图失效；状态恢复也不得自动补发。
  useEffect(() => {
    if ((stateConflict || terminatedBlocked || windowBlocked || awaitingState) && intent) attempted.current = intent.key;
  }, [stateConflict, terminatedBlocked, windowBlocked, awaitingState, intent]);

  useEffect(() => {
    if (
      !intent ||
      terminatedBlocked ||
      windowBlocked ||
      awaitingState ||
      stateConflict ||
      intent.action !== action ||
      locationMissing ||
      (locationRequired && locationInvalid) ||
      mutation.isPending ||
      resultUnknown ||
      attempted.current === intent.key
    )
      return;
    const sameIdentity = () => intent.identityVersion === authBridge.getIdentityVersion()
      && matchesTokenScanGeneration(intent.tokenGeneration);
    if (!sameIdentity()) {
      attempted.current = intent.key;
      queueMicrotask(() => {
        if (mounted.current) { setIntent(null); setFailure({ message: '登录状态已变化', next: '请重新扫码。' }); }
      });
      return;
    }
    const body: AppActivityPunchDto = { qrToken: intent.token, eventKey: intent.key };
    if (locationRequired && position) {
      body.longitude = Number(position.longitude.toFixed(7));
      body.latitude = Number(position.latitude.toFixed(7));
      body.accuracy = Number(position.accuracy.toFixed(2));
    }
    attempted.current = intent.key;
    if (!claimPending(pendingId, intent.key)) {
      queueMicrotask(() => {
        if (mounted.current) setResultUnknown(true);
      });
      return;
    }
    const generation = readScanGeneration().catch(() => undefined);
    void mutation.mutateAsync(intent.tokenGeneration === undefined ? body : { ...body, checkIdentity: sameIdentity }).then(
      (data) => {
        clearPending(pendingId, intent.key);
        if (!mounted.current) return;
        if (!sameIdentity()) {
          setIntent(null);
          setFailure({ message: '登录状态已变化', next: '请重新扫码。' });
          return;
        }
        setReceipt(session.id, data);
        setIntent(null);
      },
      async (error: unknown) => {
        if (error instanceof ScanIdentityChangedError) {
          clearPending(pendingId, intent.key);
          if (mounted.current) {
            setIntent(null);
            setFailure({ message: '登录状态已变化', next: '请重新扫码。' });
          }
          return;
        }
        const info = describePunchError(error);
        const endpoint = `/api/app/v1/activities/${activityId}/sessions/${session.id}/punches/${intent.action === 'check_in' ? 'check-in' : 'check-out'}`;
        if (isCorrectedEvent(error, endpoint)) {
          if (mounted.current) {
            setResultUnknown(true);
            setFailure({ message: '这条考勤记录已被调整', next: '正在核对当前考勤状态。' });
          }
          void api.app.AppActivityPunchesControllerState(activityId, session.id).then(({ data }) => {
            if (!sameIdentity() || !isVerifiedState(data)) throw new Error('状态无法确认');
            queryClient.setQueryData(activityKeys.punchState(activityId, session.id), data);
            clearPending(pendingId, intent.key);
            if (!mounted.current) return;
            setResultUnknown(hasPending(pendingId));
            setIntent(null);
            setFailure({ message: '这条考勤记录已被调整', next: '请联系现场负责人核对并获取新二维码，再重新扫码。', rescan: true });
          }).catch(() => {
            if (mounted.current) setFailure({ message: '这条考勤记录已被调整', next: '暂时无法核对当前状态，请联系现场负责人。' });
          });
          return;
        }
        const unknown = !isDefiniteRejection(error, endpoint);
        if (!unknown) clearPending(pendingId, intent.key);
        if (unknown && isApiError(error) && error.method === 'POST' && error.path === endpoint &&
            (error.isNetwork || (error.status === 201 && error.code === -2))) {
          const atSend = await generation;
          if (sameIdentity()) rememberInterrupted(pendingId, intent.key, atSend, state);
        }
        if (!mounted.current) return;
        if (!unknown && isApiError(error) && (error.code === 22090 || error.code === 22091)) {
          setPositionLocationRequired(true);
        }
        setFailure(
          unknown
            ? isApiError(error) && error.code === 22096
              ? { message: '这条考勤记录已被调整', next: '请联系现场负责人核对记录后再处理。' }
              : { message: '未能确认打卡结果', next: '请先刷新打卡状态核对，或联系现场负责人。' }
            : info.relocate
              ? { ...info, next: '请重新定位后再扫码。', rescan: true }
              : info,
        );
        if (unknown) setResultUnknown(true);
        if (info.refresh) refreshState();
      },
    );
  }, [
    action,
    activityId,
    intent,
    locationInvalid,
    locationMissing,
    locationRequired,
    mutation,
    pendingId,
    position,
    queryClient,
    refreshState,
    resultUnknown,
    state,
    stateConflict,
    terminatedBlocked,
    windowBlocked,
    awaitingState,
    setReceipt,
    session.id,
  ]);

  const openScanner = () => {
    if (scanBlocked) return;
    const attempt = { identityVersion: authBridge.getIdentityVersion() };
    activeScanner.current = attempt;
    setScannerAttempt(attempt);
  };

  return (
    <div className="space-y-3">
      {receipt && <div role="status" aria-live="polite"><PunchReceiptCard receipt={receipt} /></div>}
      <Card
        className={cn(
          state.isPresent && !stateConflict && 'border-ok/30',
          stateConflict && 'border-warn/35',
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-base font-semibold text-ink">{session.name}</h3>
          {!stateConflict && <Tag>{locationRequired ? '需定位签到' : '无需定位'}</Tag>}
        </div>
        <p className="mt-1.5 text-sm text-ink-2 tabular">{fmtRange(session.startAt, session.endAt)}</p>
        {!awaitingState && !terminatedBlocked && !confirmedCompletion && availability.kind !== 'invalid' && availability.kind !== 'unavailable' &&
          (Date.parse(availability.value.opensAt) !== Date.parse(session.startAt) ||
            Date.parse(availability.value.closesAt) !== Date.parse(session.endAt)) && (
            <p className="mt-1 text-sm text-ink-2 tabular">
              本场{actionLabel}时间 {fmtRange(availability.value.opensAt, availability.value.closesAt)}
            </p>
          )}
        <p className="mt-1 text-sm text-ink-2">{session.locationText || '地点待定'}</p>
        {session.locationText && session.locationSupplement && (
          <p className="mt-1 break-words text-sm text-ink-2">具体集合点 {session.locationSupplement}</p>
        )}
        <HeroFigure
          className={cn(
            'mt-4 rounded-[14px] p-3.5',
            state.isPresent && !stateConflict
              ? 'bg-ok-tint/60'
              : stateConflict
                ? 'bg-warn-tint/60'
                : 'bg-surface-2/90',
          )}
          label="当前状态"
          value={statusLabel}
          caption={
            awaitingState
              ? '正在核对当前考勤状态。'
              : stateConflict ? '请刷新后确认本场次的状态。'
              : state.isPresent
              ? `签到时间 ${fmtDateTime(state.checkInAt)}。${availability.kind === 'open' ? '离开前请签退。' : ''}`
              : state.attendanceStatus === 'checked_out'
                ? '本次考勤已完成。'
                : state.attendanceStatus === 'early_departed'
                  ? '已记录提前离场。'
                  : attendanceEnded ? '本场次签到已结束。' : '如需签到，请扫描负责人展示的签到二维码。'
          }
        />
        {!awaitingState && (statusLabel === '已签退' || statusLabel === '提前离场') && (availablePunchTime(state.lastCheckInAt) || availablePunchTime(state.attendanceStatus === 'early_departed' ? state.lastEndedAt : state.lastCheckOutAt)) && (
          <dl className="mt-3 space-y-1.5 rounded-[12px] bg-surface-2/70 px-3 py-2.5 text-sm text-ink-2">
            <div><dt className="inline">签到时间：</dt><dd className="inline font-medium text-ink tabular">{availablePunchTime(state.lastCheckInAt) ?? '暂无'}</dd></div>
            <div><dt className="inline">{state.attendanceStatus === 'early_departed' ? '结束时间：' : '签退时间：'}</dt><dd className="inline font-medium text-ink tabular">{availablePunchTime(state.attendanceStatus === 'early_departed' ? state.lastEndedAt : state.lastCheckOutAt) ?? '暂无'}</dd></div>
          </dl>
        )}
      </Card>

      {terminatedBlocked && !state.isPresent && !stateConflict && !receipt && !confirmedCompletion && <p role="status" className="text-sm text-ink-2">当前没有待签退记录。</p>}

      {awaitingState && <p role="status" className="text-sm text-ink-2">考勤已记录，正在更新状态。</p>}
      {!awaitingState && availability.kind === 'not_started' && <p role="status" className="text-sm text-ink-2">{action === 'check_in' ? '签到' : '签退'}尚未开始，请在 {fmtDateTime(availability.value.opensAt)} 后刷新状态。</p>}
      {!awaitingState && !confirmedCompletion && availability.kind === 'closed' && <p role="status" className="text-sm text-ink-2">{action === 'check_in' ? '签到' : '签退'}时间已结束。如有疑问，请联系负责人。</p>}
      {!awaitingState && !confirmedCompletion && availability.kind === 'unavailable' && (
        <p role="status" className="text-sm text-ink-2">
          {availability.value.action === 'check_out' && availability.value.reason === 'no_valid_window'
            ? '签退截止前无法满足最短间隔，请联系负责人处理。'
            : '当前无法考勤，请联系负责人。'}
        </p>
      )}
      {(windowBlocked || awaitingState) && !stateConflict && (!confirmedCompletion || resultUnknown) && <Button variant="secondary" size="sm" onClick={refreshState}>刷新考勤状态</Button>}
      {stateConflict && (
        <div role="alert" className="rounded-[14px] border border-warn/25 bg-warn-tint px-3.5 py-3 text-sm text-warn-ink">
          <p className="font-medium">考勤状态不一致，请刷新状态后再扫码。</p>
          <Button variant="secondary" size="sm" className="mt-2.5" onClick={refreshState}>刷新状态</Button>
        </div>
      )}

      {failure && (
        <div role="alert" className="rounded-[14px] border border-danger/25 bg-danger-tint px-3.5 py-3 text-sm text-danger-ink">
          <p className="font-semibold">{failure.message}</p>
          <p className="mt-1">{failure.next}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {failure.relocate && (
              <Button variant="secondary" size="sm" icon={<LocateFixed size={15} />} onClick={requestGeo}>
                重新定位
              </Button>
            )}
            {failure.rescan && (
              <Button
                variant="secondary"
                size="sm"
                icon={<QrCode size={15} />}
                onClick={openScanner}
                disabled={scanBlocked}
              >
                重新扫码
              </Button>
            )}
            {failure.refresh && (
              <Button variant="secondary" size="sm" icon={<RefreshCw size={15} />} onClick={refreshState}>
                刷新状态
              </Button>
            )}
          </div>
        </div>
      )}

      {attendanceEnded && (
        <>
          {resultUnknown && <p role="status" className="text-sm text-ink-2">结果尚未确认或浏览器无法安全保存状态，请先刷新状态核对，或联系现场负责人。</p>}
          <ButtonLink to="/ledger" variant="secondary" block>查看参与与工时记录</ButtonLink>
        </>
      )}
      {!stateConflict && !attendanceEnded && <Card className="space-y-4">
        <div>
          <StepTitle index={1}>定位</StepTitle>
          <p className="mt-1.5 pl-8 text-sm text-ink-2">
            {locationRequired && locationInvalid
              ? '定位信息无效，请重新定位。'
              : position && !locationMissing
                ? `已获取位置，精度约 ${Math.round(position.accuracy)} 米。`
                : geoState === 'locating'
                  ? '正在获取位置…'
                  : geoState === 'denied' || geoState === 'unavailable'
                    ? geoError
                    : locationRequired
                      ? '本场次要求定位签到。'
                      : '本次考勤无需定位。'}
          </p>
          {locationRequired && (
            <div className="mt-2.5 flex flex-wrap gap-2 pl-8">
              <Button
                variant="secondary"
                size="sm"
                icon={<LocateFixed size={15} />}
                loading={geoState === 'locating'}
                onClick={requestGeo}
              >
                {position ? '重新定位' : '获取定位'}
              </Button>
              {isMock && !geoPosition && (
                <Button variant="ghost" size="sm" onClick={() => void fillDemoGeo()}>
                  使用演示定位
                </Button>
              )}
            </div>
          )}
        </div>

        <div className="border-t border-hairline pt-4">
          <StepTitle index={2}>扫码</StepTitle>
          <p className="mt-1.5 pl-8 text-sm text-ink-2">
            {windowBlocked || awaitingState
              ? '请先核对考勤状态。'
              : intent ? `已识别${actionLabel}二维码。`
                : canReturn ? '只有重新到场才需要再次签到。' : `请扫描现场负责人展示的${actionLabel}二维码。`}
          </p>
          <div className="mt-3 pl-8">
            <Button
              variant={scanBlocked ? 'secondary' : 'primary'}
              size="lg"
              block
              icon={<ScanLine size={18} />}
              onClick={openScanner}
              disabled={scanBlocked}
            >
              {awaitingState ? '正在核对考勤状态' : intent ? '重新扫码' : `扫码${actionLabel}`}
            </Button>
          </div>
        </div>

        <div className="border-t border-hairline pt-4">
          <StepTitle index={3}>打卡结果</StepTitle>
          <p className="mt-1.5 pl-8 text-sm text-ink-2">
            {resultUnknown
              ? '结果尚未确认或浏览器无法安全保存状态，请先刷新状态核对，或联系现场负责人。'
              : windowBlocked || awaitingState
                ? '暂不能扫码，请刷新考勤状态或联系负责人。'
              : locationMissing && intent
                ? '二维码已识别，获取定位后会自动提交。'
                : mutation.isPending
                  ? `正在${actionLabel}…`
                  : intent && intent.action !== action
                    ? '考勤状态已变化，请刷新后重新扫码。'
                    : canReturn && !intent
                      ? '已记录本次签退，无需重复扫码。'
                      : `扫码后自动${actionLabel}，成功后显示打卡结果。`}
          </p>
          {resultUnknown && (
            <Button variant="secondary" className="mt-3 ml-8" onClick={refreshState}>
              刷新状态
            </Button>
          )}
        </div>
      </Card>}

      <QrScanner
        open={scannerAttempt !== null && !scanBlocked}
        onClose={() => {
          if (activeScanner.current !== scannerAttempt) return;
          activeScanner.current = null;
          setScannerAttempt(null);
        }}
        onResult={(text) => onScan(text, scannerAttempt)}
        title={`扫描${actionLabel}二维码`}
        hint={`只接受本场次的${actionLabel}二维码`}
        demo={
          isMock ? (
            <button
              type="button"
              disabled={demoBusy}
              onClick={() => void fillDemoQr()}
              className="flex h-11 w-full items-center justify-center rounded-control bg-white/12 text-sm font-medium text-white active:bg-white/20 disabled:opacity-50"
            >
              {demoBusy ? '正在读取…' : `使用演示${actionLabel}二维码`}
            </button>
          ) : undefined
        }
      />
    </div>
  );
}

export default function ScanPunchPage() {
  const { activityId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const returnToActivity = () => {
    clearDirectScan();
    navigate(`/activities/${activityId}`, {
      replace: true,
      state: { activityListReturnTo: activityListReturnPath(location.state) },
    });
  };
  const source = useSettings((settings) => settings.source);
  const queryClient = useQueryClient();
  const detail = useActivityDetail(activityId);
  const gone = isApiError(detail.error) && detail.error.isNotFound;
  const terminated = useTerminatedCheckout(activityId, gone, 'scan');
  const terminatedAvailable = gone && terminated.isSuccess && !terminated.isFetching && !terminated.isError;
  const activity = gone ? (terminatedAvailable ? terminated.data : undefined) : detail.isError ? undefined : detail.data;
  const sessions = activity?.sessions ?? [];
  const [directScan] = useState(() => peekDirectScan(activityId));
  const [probes, setProbes] = useState<Record<string, ProbeResult>>({});
  const [lastReceipt, setLastReceipt] = useState<{
    activityId: string;
    sessionId: string;
    identityVersion: number;
    source: string;
    data: AppActivityPunchReceiptDto;
  } | null>(null);
  const [selected, setSelected] = useState<string | null>(() => directScan?.sessionId ?? null);
  const report = useCallback((sessionId: string, result: ProbeResult) => {
    setProbes((previous) => ({ ...previous, [sessionId]: result }));
  }, []);

  const probing =
    sessions.length > 0 && sessions.some((session) => !probes[session.id] || probes[session.id].pending);
  // 后台刷新失败时，查询库可能仍保留旧数据；不能把旧状态当作当前打卡依据。
  const mySessions = sessions.filter((session) => probes[session.id]?.state && !probes[session.id]?.error);
  // 未确认身份的场次若有读取失败，不能推断队员没有参与身份。
  const unreadable = sessions.filter((session) => {
    const probe = probes[session.id];
    return !!probe && !probe.pending && (!probe.state || !!probe.error) && !isNoIdentity(probe.error);
  });
  const failed = mySessions.length === 0 && unreadable.length > 0;
  const current = mySessions.find((session) => session.id === selected) ?? (directScan && selected === directScan.sessionId ? undefined : mySessions[0]);
  const currentState = current ? probes[current.id]?.state : undefined;
  const identityVersion = authBridge.getIdentityVersion();
  const receipt = lastReceipt?.activityId === activityId &&
    lastReceipt.source === source &&
    lastReceipt.identityVersion === identityVersion &&
    !hasLaterPunch(probes[lastReceipt.sessionId]?.state, lastReceipt.data)
    ? lastReceipt
    : null;
  const setReceipt = useCallback((sessionId: string, data: AppActivityPunchReceiptDto | null) => {
    setLastReceipt(data ? { activityId, sessionId, source, identityVersion, data } : null);
  }, [activityId, source, identityVersion]);
  const retryProbes = () =>
    void queryClient.invalidateQueries({ queryKey: ['activities', 'punch-state', activityId] });

  if (detail.isPending || (gone && (terminated.isPending || terminated.isFetching))) {
    return (
      <div>
        <TopBar title="扫码考勤" back={returnToActivity} />
        <div className="space-y-4 px-4 pt-4" aria-hidden>
          <Skeleton className="h-24 rounded-card" />
          <Skeleton className="h-48 rounded-card" />
          <Skeleton className="h-56 rounded-card" />
        </div>
      </div>
    );
  }

  if (!activity) {
    const privateError = gone && terminated.isError && !(isApiError(terminated.error) && terminated.error.isNotFound);
    return (
      <div>
        <TopBar title="扫码考勤" back={returnToActivity} />
        <ErrorState
          title={privateError ? '读取签退状态失败' : gone ? '活动当前不可打卡' : '加载失败'}
          description={gone && !privateError ? '活动可能已结束、已取消，或签退时间已过。' : undefined}
          error={privateError ? terminated.error : gone ? undefined : detail.error}
          onRetry={privateError ? () => void terminated.refetch() : gone ? undefined : () => void detail.refetch()}
          className="pt-16"
        />
      </div>
    );
  }

  return (
    <div>
      <TopBar title="扫码考勤" back={returnToActivity} />
      {sessions.map((session) => (
        <SessionProbe key={session.id} activityId={activityId} session={session} onResult={report} />
      ))}

      <div className="space-y-4 pt-4">
        <Section>
          <h2 className="text-lg font-semibold text-ink">{activity.title}</h2>
        </Section>

        {probing && mySessions.length === 0 ? (
          <Section>
            <Skeleton className="h-24 rounded-card" />
          </Section>
        ) : failed ? (
          <ErrorState title="读取打卡状态失败" description="请检查网络后重试。" onRetry={retryProbes} />
        ) : mySessions.length === 0 ? (
          <EmptyState
            icon={<QrCode size={22} />}
            title="你还没有通过这个活动的报名"
            description="请返回活动详情查看报名情况。"
            action={
              <Button onClick={returnToActivity} variant="secondary">
                返回活动详情
              </Button>
            }
          />
        ) : (
          <>
            {probing && (
              <Section>
                <p className="text-sm text-ink-2">其他场次仍在加载，已显示的场次可以正常操作。</p>
              </Section>
            )}
            {unreadable.length > 0 && (
              <Section>
                <div className="flex items-center justify-between gap-3 rounded-control bg-warn-tint px-3 py-2.5 text-sm text-warn-ink">
                  <span>有 {unreadable.length} 个场次的状态没有读到。</span>
                  <button type="button" onClick={retryProbes} className="shrink-0 font-medium underline">
                    重新读取
                  </button>
                </div>
              </Section>
            )}
            {mySessions.length > 1 && (
              <Section title="选择场次">
                <div className="space-y-2">
                  {mySessions.map((session) => {
                    const state = probes[session.id]?.state;
                    const active = session.id === current?.id;
                    return (
                      <button
                        key={session.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => { clearDirectScan(); if (!active) setLastReceipt(null); setSelected(session.id); }}
                        className={cn(
                          'flex w-full items-center justify-between gap-3 rounded-card border px-4 py-3 text-left shadow-card transition-all duration-150',
                          active
                            ? 'border-brand/60 bg-brand-tint/35 ring-2 ring-brand/15'
                            : 'border-hairline bg-surface active:bg-surface-2',
                        )}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-base font-semibold text-ink">
                            {session.name}
                          </span>
                          <span className="mt-0.5 block truncate text-xs text-ink-2 tabular">
                            {fmtRange(session.startAt, session.endAt)}
                          </span>
                        </span>
                        <Tag>{punchStatusLabel(state, receipt?.sessionId === session.id ? receipt.data : null)}</Tag>
                      </button>
                    );
                  })}
                </div>
              </Section>
            )}
            {current && currentState && (
              <Section>
                <PunchPanel
                  key={current.id}
                  activityId={activityId}
                  session={current}
                  state={currentState}
                  isMock={source === 'mock'}
                  directScan={directScan}
                  terminated={terminatedAvailable}
                  stateUpdatedAt={probes[current.id]?.updatedAt}
                  receipt={receipt?.sessionId === current.id ? receipt.data : null}
                  setReceipt={setReceipt}
                />
              </Section>
            )}
            {!probing && !current && directScan && <ErrorState title="无法读取扫码场次" description="请确认账号和场次后重新扫码。" onRetry={retryProbes} />}
          </>
        )}
      </div>
    </div>
  );
}

/** 22076：没有本场次的参与身份——这是正常回答，不算错误。 */
function isNoIdentity(error: unknown): boolean {
  return isApiError(error) && error.code === 22076;
}
