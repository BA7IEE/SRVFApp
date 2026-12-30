import { useIndependentOnsiteTargets } from './use-independent-onsite-targets';
import { managedReturnSearch } from '../manage/managed-activity-filter';
import { useDetailBack } from '../manage/useDetailBack';
import {useManagementReturn} from '../manage/useManagementReturn';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useIsMutating } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'react-router-dom';
import { Copy, MapPin, ScanLine } from 'lucide-react';
import type {
  AppActivityPunchReceiptDto,
  AppManagedActivityCheckInDto,
  AppManagedOnsiteSessionDto,
  AppManagedSessionRosterPageDto,
  AppManagedAttendanceQrCredentialDto,
  AppManagedOfflineReviewItemDto,
  AppManagedOnsiteBatchJobReceiptDto,
} from '@/api/generated/app/types';
import { PostEndRoster } from './PostEndCheckout';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import { api } from '@/api/client';
import { useSettings } from '@/api/settings';
import { authBridge } from '@/api/auth-bridge';
import { useSession } from '@/auth/session';
import { ONSITE_WRITE_CHANGED, type OnsitePendingWrite, matchesEarlyReceiptTarget, isDefinitiveOnsiteRejection, onsiteWriteScope, onsiteStorageChanged, readOnsitePendingWrite, releaseOnsiteWrite, reserveOnsiteWrite } from './onsite-write-guard';
import {
  discardImportPreview,
  findImportJob,
  finishImportPreview,
  readImportRecovery,
  rememberImportJob,
  reserveImportPreview,
  useImportJob,
  useImportScope,
} from './onsite-import-recovery';
import {
  fmtDateTime,
  fmtDateTimeShort,
  fmtDistance,
  fmtRange,
  fromDateTimeLocal,
  toDateTimeLocal,
} from '@/lib/format';
import { useCopyToClipboard, useGeolocation, useNow, useOnline } from '@/lib/hooks';
import {
  BATCH_JOB_STATUS,
  OFFLINE_ANOMALY,
  PUNCH_EVENT_TYPE,
  PUNCH_SOURCE,
  batchJobItemLabel,
  labelOf,
  toneOf,
  type Dict,
  type Tone,
} from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { flattenPages } from '@/lib/query';
import {
  Button,
  ButtonLink,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  FilePicker,
  HeroFigure,
  Input,
  KeyValue,
  List,
  ListRow,
  LoadMore,
  Meter,
  PageState,
  QrCode,
  QrScanner,
  Segmented,
  Select,
  Sheet,
  Skeleton,
  SkeletonList,
  StatusBadge,
  Tabs,
  Tag,
  Textarea,
  TopBar,
  toast,
} from '@/ui';
import type { SegmentOption } from '@/ui/Segmented';
import { PunchCorrectionPanel } from './PunchCorrectionPanel';
import {
  onsiteKeys,
  buildDemoImportCsv,
  buildDemoOfflineDraft,
  useBulkJob,
  useBulkPunchJob,
  useCheckIns,
  useCreateImportPreview,
  useDemoLocation,
  useDemoMemberCredential,
  useDemoSnapshot,
  useExecuteImportPreview,
  useImportPreview,
  useIntentKey,
  useIssueOfflinePackage,
  useOwnOfflinePackages,
  useIssueQr,
  useJobFailures,
  useOfflineReviewItems,
  useOnsiteActivity,
  useOnsiteSessions,
  useOnsiteRefresh,
  useSessionRoster,
  LivePunchNotSent,
  isRosterAccessDenied,
  useProxyPunch,
  QR_IMAGE_MAX_AGE_MS,
  useQrCredentials,
  useQrSvg,
  useReplacePunchEvent,
  useResolveOfflineReview,
  useRevokeOfflinePackage,
  useRevokeQr,
  useStaffScan,
  useUploadOfflineEvent,
  useVoidPunchEvent,
  type BulkPunchInput,
  type DemoOfflineDraft,
  type DemoSegmentEvents,
} from './onsite-api';

type PunchAction = 'check_in' | 'check_out';
type TabKey = 'qr' | 'records' | 'proxy' | 'offline' | 'import';
type DemoState = ReturnType<typeof useDemoSnapshot>;

function pastCheckoutDeadline(deadline: number, now = Date.now()) {
  return Number.isFinite(deadline) && now > deadline;
}

const IMPORT_PARSER_VERSION = 'attendance-import-csv/v1' as const;
const EMPTY_SESSIONS: AppManagedOnsiteSessionDto[] = [];

const TABS: readonly SegmentOption<TabKey>[] = [
  { value: 'qr', label: '签到码' },
  { value: 'records', label: '打卡记录' },
  { value: 'proxy', label: '代签与批量' },
  { value: 'offline', label: '离线' },
  { value: 'import', label: '导入' },
];

const ACTION_OPTIONS: readonly SegmentOption<PunchAction>[] = [
  { value: 'check_in', label: '签到' },
  { value: 'check_out', label: '签退' },
];

const QR_STATUS: Dict = {
  active: { label: '有效', tone: 'ok' },
  revoked: { label: '已作废', tone: 'neutral' },
  expired: { label: '已过期', tone: 'warn' },
};

const PARTICIPANT_STATE: Dict = {
  not_checked_in: { label: '未签到', tone: 'neutral' },
  present: { label: '在场', tone: 'ok' },
  checked_out: { label: '已签退', tone: 'navy' },
};

const PACKAGE_STATUS: Dict = {
  active: { label: '可用', tone: 'ok' },
  review_required: { label: '待复核', tone: 'warn' },
  revoked: { label: '已作废', tone: 'neutral' },
  expired: { label: '已过期', tone: 'neutral' },
};

const REVIEW_STATUS: Dict = {
  pending: { label: '待复核', tone: 'warn' },
  approved: { label: '已批准', tone: 'ok' },
  rejected: { label: '已拒绝', tone: 'neutral' },
};

const PREVIEW_STATUS: Dict = {
  succeeded: { label: '可执行', tone: 'ok' },
  partial_failed: { label: '有不合格行', tone: 'warn' },
  failed: { label: '不可执行', tone: 'danger' },
};

const ROW_STATUS: Dict = {
  succeeded: { label: '合格', tone: 'ok' },
  failed: { label: '不合格', tone: 'danger' },
};

const REVIEW_FILTERS: readonly SegmentOption<'pending' | 'approved' | 'rejected'>[] = [
  { value: 'pending', label: '待复核' },
  { value: 'approved', label: '已批准' },
  { value: 'rejected', label: '已拒绝' },
];

const ACTION_LABEL: Record<PunchAction, string> = { check_in: '签到', check_out: '签退' };

interface TabProps {
  activityId: string;
  session: AppManagedOnsiteSessionDto;
  demo: DemoState;
}

/** 必须或可选定位；演示数据源用签到点附近的演示坐标。 */
function useOnsiteLocation(session: AppManagedOnsiteSessionDto, required = session.locationRequired, optional = false) {
  const isMock = useSettings((settings) => settings.source) === 'mock';
  const geo = useGeolocation();
  const demo = useDemoLocation();
  const position = required || optional ? (isMock ? demo : geo.position) : null;

  let note = '本场次不要求定位';
  if (required) {
    if (isMock) note = '演示时会模拟你在签到点附近';
    else if (geo.state === 'locating') note = '正在获取定位…';
    else if (geo.position) note = `定位已获取，精度约 ${Math.round(geo.position.accuracy)} 米`;
    else note = geo.error ?? '本场次要求定位，请先获取定位';
  } else if (optional) {
    if (geo.state === 'locating') note = '正在获取定位…';
    else if (position) note = position.accuracy == null ? '定位已获取' : `定位已获取，精度约 ${Math.round(position.accuracy)} 米`;
    else note = geo.error ?? '部分岗位可能要求定位，可先获取定位避免打卡失败';
  }

  return {
    position: position ?? undefined,
    missing: required && !position,
    canRequest: (required || optional) && !position && !isMock,
    note,
    request: geo.request,
  };
}

type OnsiteLocation = ReturnType<typeof useOnsiteLocation>;

const proxyLocationNotice = '当前未获取到定位，将以工作人员代签方式记录';

function LocationLine({ location, missingNote }: { location: OnsiteLocation; missingNote?: string }) {
  return (
    <div className="mt-3 flex items-center gap-2 text-sm text-ink-2">
      <MapPin size={16} className="shrink-0 text-ink-3" aria-hidden />
      <span role="status" className="min-w-0 flex-1">
        {location.missing && missingNote ? missingNote : location.note}
      </span>
      {location.canRequest && (
        <Button size="sm" variant="secondary" onClick={location.request}>
          获取定位
        </Button>
      )}
    </div>
  );
}

function ReceiptLine({ receipt }: { receipt: AppActivityPunchReceiptDto }) {
  return (
    <p className="mt-3 text-sm text-ink-2">
      最近一次：{labelOf(PUNCH_EVENT_TYPE, receipt.eventTypeCode)} {fmtDateTimeShort(receipt.occurredAt)}
      {receipt.distanceMeters ? `，距签到点 ${fmtDistance(receipt.distanceMeters)}` : ''}
    </p>
  );
}

function SessionBrief({
  session,
  activityStatus,
}: {
  session: AppManagedOnsiteSessionDto;
  activityStatus?: string;
}) {
  // 签退码可能比场次截止更早失效，提前结束时只在对应凭证上显示有效期。
  const endedEarly =
    (session.activityStatusCode ?? activityStatus) === 'terminated' || !!session.terminationCheckOutDeadline;
  const sameWindow =
    session.checkInOpenAt && session.checkInCloseAt &&
    session.checkInOpenAt === session.checkOutOpenAt && session.checkInCloseAt === session.checkOutCloseAt;
  return (
    <div className="mt-1 space-y-1 text-sm text-ink-2">
      {endedEarly ? (
        <p>本场提前结束。请在「签到码」里查看签退码是否仍有效。</p>
      ) : sameWindow && session.checkInOpenAt && session.checkInCloseAt ? (
        <p>签到与签退：{fmtRange(session.checkInOpenAt, session.checkInCloseAt)}</p>
      ) : (
        <>
          {session.checkInOpenAt && session.checkInCloseAt && (
            <p>签到时间：{fmtRange(session.checkInOpenAt, session.checkInCloseAt)}</p>
          )}
          {session.checkOutOpenAt && session.checkOutCloseAt && (
            <p>签退时间：{fmtRange(session.checkOutOpenAt, session.checkOutCloseAt)}</p>
          )}
        </>
      )}
      <p>{session.locationRequired ? `需定位（${session.radiusMeters ?? '—'} 米内）` : '不要求定位'}</p>
    </div>
  );
}

// ───────────────────────── 签到码 ─────────────────────────

function QrCard({
  activityId,
  action,
  credential,
  visible,
  activityStatusCode,
  canWrite,
  terminationCheckOutDeadline,
  now,
  issuing,
  onIssue,
  onRevoke,
}: {
  activityId: string;
  action: PunchAction;
  credential: AppManagedAttendanceQrCredentialDto | null;
  visible: boolean;
  activityStatusCode: string | undefined;
  canWrite: boolean;
  terminationCheckOutDeadline: string | null | undefined;
  now: number;
  issuing: boolean;
  onIssue: () => void;
  onRevoke: () => void;
}) {
  const active = credential?.statusCode === 'active';
  const terminated = activityStatusCode === 'terminated';
  const deadline = Math.min(
    Date.parse(terminationCheckOutDeadline ?? ''),
    Date.parse(credential?.validUntil ?? ''),
  );
  const hasDeadline = terminated && action === 'check_out' && Number.isFinite(deadline);
  const expiresAt = hasDeadline ? deadline : Date.parse(credential?.validUntil ?? '');
  const expired = active && (now > expiresAt || Date.parse(credential.validFrom) > expiresAt);
  const canRender = active && !expired && (!terminated || action === 'check_out');
  const svg = useQrSvg(activityId, credential?.credentialId, canRender && visible);
  const staleImage = !!svg.data && now - svg.dataUpdatedAt >= QR_IMAGE_MAX_AGE_MS;
  const title = action === 'check_in' ? '签到码' : '签退码';
  const status = expired ? 'expired' : credential?.statusCode;
  const showStatus = (!canRender || (!staleImage && !svg.isError)) &&
    (!terminated || status !== 'active' || hasDeadline);
  let subtitle = '还没有签发';
  if (credential) {
    subtitle = `第 ${credential.credentialVersion} 版`;
    if (hasDeadline) {
      subtitle += ` · 签退截止 ${fmtDateTime(new Date(deadline).toISOString())}`;
    } else if (activityStatusCode && !terminated) {
      subtitle += ` · 有效 ${fmtRange(credential.validFrom, credential.validUntil)}`;
    }
  }

  return (
    <Card>
      <CardHeader
        title={title}
        subtitle={subtitle}
        action={showStatus && status ? (
          <StatusBadge tone={toneOf(QR_STATUS, status)}>{labelOf(QR_STATUS, status)}</StatusBadge>
        ) : undefined}
      />
      {canRender ? (
        <div className="mt-3 flex flex-col items-center">
          {svg.isPending ? (
            <Skeleton className="size-[220px] rounded-[12px]" />
          ) : svg.isError ? (
            <ErrorState
              title="二维码读取失败"
              description={isResultUnknown(svg.error) ? '请检查网络后重新加载，无需重新签发。' : undefined}
              error={svg.error}
              onRetry={() => void svg.refetch()}
              className="py-6"
            />
          ) : staleImage ? (
            <div className="space-y-2 text-center" role="status">
              <p>{svg.isFetching ? '正在更新二维码…' : '请刷新二维码后再让队员扫码。'}</p>
              <Button size="sm" variant="secondary" disabled={svg.isFetching || svg.isPaused} onClick={() => void svg.refetch()}>
                {svg.isPaused ? '等待网络恢复' : '刷新二维码'}
              </Button>
            </div>
          ) : svg.data ? (
            <QrCode svg={svg.data} size={220} />
          ) : null}
          <p className="mt-2 text-center text-sm text-ink-3">
            {terminated ? '请让尚未签退的队员当面扫码，不要转发。' : '只在上面的时间内有效。请让队员当面扫码，不要转发。'}
          </p>
        </div>
      ) : (
        <p className="mt-3 text-sm text-ink-2">
          {terminated
            ? action === 'check_in' ? '活动已提前终止，签到码停止使用。' : '当前没有可用的签退码。'
            : credential ? '这份二维码已经不能用了，队员扫码会收到失效提示。' : '签发后队员才能扫码打卡。'}
        </p>
      )}
      {canWrite && (
        <div className="mt-3 flex gap-2">
          <Button
            className="flex-1"
            variant={credential || action === 'check_out' ? 'secondary' : 'primary'}
            loading={issuing}
            onClick={onIssue}
          >
            {credential ? '重新签发' : `签发${title}`}
          </Button>
          {active && !expired && (
            <Button variant="danger" onClick={onRevoke}>
              作废
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

function StaffScanCard({ activityId, session, demo, checkoutOnly, canManageAttendance }: TabProps & {
  checkoutOnly: boolean;
  canManageAttendance: boolean;
}) {
  const scan = useStaffScan(activityId, session.sessionId);
  const key = useIntentKey();
  const location = useOnsiteLocation(session);
  const credential = useDemoMemberCredential();
  const [action, setAction] = useState<PunchAction>(checkoutOnly ? 'check_out' : 'check_in');
  const [open, setOpen] = useState(false);

  const submit = (memberCredential: string) => {
    setOpen(false);
    // 每次扫码都是一次新的意图：新凭证对应新防重键。
    scan.mutate(
      {
        actionCode: action,
        eventKey: key.next({ action, memberCredential }),
        memberCredential,
        location: location.position,
      },
      { onSuccess: () => key.reset() },
    );
  };

  const pick = async (memberId: string) => {
    try {
      submit(await credential.issue(memberId));
    } catch {
      toast.error('演示二维码生成失败', '请重试。');
    }
  };

  return (
    <Card>
      <CardHeader
        title="工作人员扫码"
        subtitle={checkoutOnly ? '活动已终止，仅可扫码签退。' : '队员出示签到二维码，由你代为完成签到或签退'}
      />
      {!checkoutOnly && (
        <Segmented
          className="mt-3"
          ariaLabel="扫码动作"
          options={ACTION_OPTIONS}
          value={action}
          onChange={setAction}
        />
      )}
      <LocationLine location={location} />
      <Button
        className="mt-3"
        variant="secondary"
        block
        icon={<ScanLine size={18} />}
        loading={scan.isPending}
        disabled={location.missing}
        onClick={() => setOpen(true)}
      >
        扫队员二维码
      </Button>
      {isApiError(scan.error) && scan.error.status === 404 && scan.error.code === 22084 && (
        <p role="alert" className="mt-3 text-sm text-warn-ink">
          签到二维码无效，可能已过期。请队员在「我的 → 我的签到二维码」点「立即刷新」，再扫新码。
        </p>
      )}
      {scan.data && <ReceiptLine receipt={scan.data} />}
      <QrScanner
        open={open}
        allowManual={canManageAttendance}
        onClose={() => setOpen(false)}
        onResult={submit}
        title={`扫描队员二维码（${ACTION_LABEL[action]}）`}
        hint="只接受本活动队员的签到二维码"
        demo={
          demo.available ? (
            <div className="space-y-2">
              <p className="text-sm text-white/70">演示：模拟队员出示签到二维码</p>
              <div className="flex flex-wrap gap-2">
                {demo.snapshot.participants.map((item) => (
                  <button
                    key={item.participationIdentityId}
                    type="button"
                    disabled={credential.pending}
                    onClick={() => void pick(item.memberId)}
                    className="h-11 rounded-control bg-white/12 px-3 text-sm text-white active:bg-white/20 disabled:opacity-50"
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            </div>
          ) : undefined
        }
      />
    </Card>
  );
}

function QrTab({
  activityId,
  session,
  demo,
  fallbackActivityStatus,
  activityEndAt,
  visible,
  canManageAttendance,
}: TabProps & {
  activityEndAt?: string;
  fallbackActivityStatus?: string;
  visible: boolean;
  canManageAttendance: boolean;
}) {
  const activityStatusCode = session.activityStatusCode ?? fallbackActivityStatus;
  const now = useNow(1_000).getTime();
  const terminated = activityStatusCode === 'terminated';
  // 工作人员扫的是队员二维码，不依赖现场展示码的有效期。
  const staffEarly = now < Date.parse(session.checkOutOpenAt);
  const staffExpired = now > Date.parse(session.checkOutCloseAt) || (terminated && (
    now > Date.parse(session.terminationCheckOutDeadline ?? '') || now > Date.parse(activityEndAt ?? '')
  ));
  const canWrite = activityStatusCode === 'published' && !staffExpired;
  const credentials = useQrCredentials(activityId, session.sessionId, visible);
  const issue = useIssueQr(activityId, session.sessionId);
  const revoke = useRevokeQr(activityId);
  const issueKey = useIntentKey();
  const revokeKey = useIntentKey();
  const [reissue, setReissue] = useState<AppManagedAttendanceQrCredentialDto | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<AppManagedAttendanceQrCredentialDto | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeConfirm, setRevokeConfirm] = useState(false);

  if (credentials.isPending) return <SkeletonList rows={2} />;
  if (credentials.isError) {
    return <ErrorState error={credentials.error} onRetry={() => void credentials.refetch()} />;
  }

  const latest = (action: PunchAction) => {
    const credential = [...credentials.data]
      .filter((item) => item.actionCode === action)
      .sort((a, b) => b.credentialVersion - a.credentialVersion)[0];
    if (!credential) return null;
    // 改期或旧版签发的二维码可能比本场时段更宽，不延长原有效期。
    const opens = action === 'check_in' ? session.checkInOpenAt : session.checkOutOpenAt;
    const closes = action === 'check_in' ? session.checkInCloseAt : session.checkOutCloseAt;
    return {
      ...credential,
      validFrom: Date.parse(opens) > Date.parse(credential.validFrom) ? opens : credential.validFrom,
      validUntil: Date.parse(closes) < Date.parse(credential.validUntil) ? closes : credential.validUntil,
    };
  };

  const runIssue = (action: 'check-in' | 'check-out') => {
    if (!canWrite) return;
    setReissue(null);
    issue.mutate(
      { action, operationKey: issueKey.next({ action, sessionId: session.sessionId }) },
      { onSuccess: () => issueKey.reset() },
    );
  };

  // 已弹出的二次确认只针对打开时那一版，不能把别人的新码再次作废。
  const stillCurrent = (target: AppManagedAttendanceQrCredentialDto | null) => {
    if (!canWrite || !target) return false;
    const current = latest(target.actionCode);
    return current?.credentialId === target.credentialId &&
      current.statusCode === 'active' && now <= Date.parse(current.validUntil);
  };
  const submitRevoke = () => {
    if (!revokeTarget || !stillCurrent(revokeTarget)) return;
    const reason = revokeReason.trim();
    revoke.mutate(
      {
        credentialId: revokeTarget.credentialId,
        reason,
        operationKey: revokeKey.next({ credentialId: revokeTarget.credentialId, reason }),
      },
      {
        onSuccess: () => {
          revokeKey.reset();
          setRevokeConfirm(false);
          setRevokeTarget(null);
          setRevokeReason('');
        },
      },
    );
  };

  return (
    <>
      {(['check_in', 'check_out'] as const).map((action) => {
        const credential = latest(action);
        // 回执能确定旧码已失效。新码能否展示仍以当前场次的凭证列表为准。
        const superseded = credential?.statusCode === 'active' && (
          (issue.data?.sessionId === session.sessionId && issue.data.actionCode === action &&
            issue.data.credentialVersion > credential.credentialVersion) ||
          revoke.data?.credentialId === credential.credentialId
        );
        if (superseded) {
          return (
            <Card key={action}>
              <CardHeader title={action === 'check_in' ? '签到码' : '签退码'} />
              {credentials.isFetching ? (
                <p className="py-6 text-center text-sm text-ink-2" role="status">正在更新二维码…</p>
              ) : (
                <ErrorState
                  title="二维码状态尚未更新"
                  description="请重新加载，核对最新状态。"
                  onRetry={() => void credentials.refetch()}
                />
              )}
            </Card>
          );
        }
        const pathAction = action === 'check_in' ? 'check-in' : 'check-out';
        return (
          <QrCard
            key={action}
            activityId={activityId}
            action={action}
            credential={credential}
            visible={visible}
            activityStatusCode={activityStatusCode}
            canWrite={canWrite}
            terminationCheckOutDeadline={session.terminationCheckOutDeadline}
            now={now}
            issuing={issue.isPending && issue.variables?.action === pathAction}
            onIssue={() =>
              stillCurrent(credential) ? setReissue(credential) : runIssue(pathAction)
            }
            onRevoke={() => {
              if (!credential) return;
              setRevokeTarget(credential);
              setRevokeConfirm(false);
              setRevokeReason('');
            }}
          />
        );
      })}
      {staffExpired || staffEarly ? (
        <Card>
          <CardHeader title="工作人员扫码" subtitle={staffExpired
            ? '已过签退时间，工作人员扫码已结束。'
            : '本场次尚未开始，请在本场次开始后扫码。'} />
        </Card>
      ) : (
        <StaffScanCard
          key={terminated ? 'checkout-only' : 'normal'}
          activityId={activityId}
          session={session}
          demo={demo}
          checkoutOnly={terminated}
          canManageAttendance={canManageAttendance}
        />
      )}

      <ConfirmDialog
        open={stillCurrent(reissue)}
        title="重新签发二维码"
        description="当前二维码会立即作废，扫到旧码的队员无法打卡。"
        confirmLabel="重新签发"
        loading={issue.isPending}
        onConfirm={() => reissue && stillCurrent(reissue) && runIssue(reissue.actionCode === 'check_in' ? 'check-in' : 'check-out')}
        onCancel={() => setReissue(null)}
      />

      <Sheet
        open={stillCurrent(revokeTarget)}
        onClose={() => setRevokeTarget(null)}
        title="作废二维码"
        description="作废后队员扫码会收到失效提示，需要重新签发才能继续打卡。"
        footer={
          <div className="flex gap-2">
            <Button variant="ghost" block onClick={() => setRevokeTarget(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              block
              disabled={!revokeReason.trim()}
              onClick={() => setRevokeConfirm(true)}
            >
              作废二维码
            </Button>
          </div>
        }
      >
        <Field label="作废原因" htmlFor="qr-revoke-reason" required hint="会记入操作记录">
          <Textarea
            id="qr-revoke-reason"
            rows={3}
            value={revokeReason}
            onChange={(event) => setRevokeReason(event.target.value)}
            placeholder="例如：二维码被转发到了群聊"
          />
        </Field>
      </Sheet>

      <ConfirmDialog
        open={revokeConfirm && stillCurrent(revokeTarget)}
        title="确认作废二维码"
        description="作废不能撤销。现场还在排队的队员需要等新码签发后才能打卡。"
        confirmLabel="确认作废"
        danger
        loading={revoke.isPending}
        onConfirm={submitRevoke}
        onCancel={() => setRevokeConfirm(false)}
      />
    </>
  );
}

// ───────────────────────── 打卡记录 ─────────────────────────

function flagsOf(row: AppManagedActivityCheckInDto, session: AppManagedOnsiteSessionDto | undefined) {
  if (!session) return { late: false, earlyLeave: false };
  const late = Date.parse(row.checkInAt) > Date.parse(session.startAt) + session.lateGraceMinutes * 60_000;
  const earlyLeave =
    !!row.checkOutAt &&
    Date.parse(row.checkOutAt) < Date.parse(session.endAt) - session.earlyLeaveThresholdMinutes * 60_000;
  return { late, earlyLeave };
}

function RecordRow({
  row,
  events,
  session,
  onCorrect,
}: {
  row: AppManagedActivityCheckInDto;
  events: DemoSegmentEvents | undefined;
  session: AppManagedOnsiteSessionDto | undefined;
  onCorrect: () => void;
}) {
  const { late, earlyLeave } = flagsOf(row, session);
  const earlyDeparture = row.earlyDeparture === true;
  const corrected = !!events && (events.checkInCorrected || events.checkOutCorrected);

  return (
    <div className="px-4 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-base font-medium text-ink">{row.member.realName}</p>
          {row.member.label!==row.member.realName&&<p className="mt-0.5 break-words text-sm text-ink-2">{row.member.label}</p>}
        </div>
        <StatusBadge tone={row.geoVerified ? 'ok' : row.outOfRange ? 'danger' : 'neutral'}>
          {row.geoVerified ? '定位已核验' : row.outOfRange ? '超出范围' : '未核验定位'}
        </StatusBadge>
      </div>
      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <div>
          <dt className="text-ink-3">签到</dt>
          <dd className="text-ink tabular">{fmtDateTimeShort(row.checkInAt)}</dd>
        </div>
        <div>
          <dt className="text-ink-3">{earlyDeparture ? '提前离场' : '签退'}</dt>
          <dd className="text-ink tabular">{row.checkOutAt ? fmtDateTimeShort(row.checkOutAt) : '未签退'}</dd>
        </div>
        <div>
          <dt className="text-ink-3">签到距离</dt>
          <dd className="text-ink tabular">{fmtDistance(row.checkInDistance)}</dd>
        </div>
        {earlyDeparture ? (
          <div>
            <dt className="text-ink-3">认定结果</dt>
            <dd className="text-ink">0 工时，0 贡献</dd>
          </div>
        ) : (
          <div>
            <dt className="text-ink-3">签退距离</dt>
            <dd className="text-ink tabular">{row.checkOutAt ? fmtDistance(row.checkOutDistance) : '—'}</dd>
          </div>
        )}
      </dl>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {events && <Tag>{labelOf(PUNCH_SOURCE, events.checkInSource)}</Tag>}
        {late && <StatusBadge tone="warn">迟到</StatusBadge>}
        {earlyLeave && <StatusBadge tone="warn">早退</StatusBadge>}
        {corrected && <Tag>已更正</Tag>}
        {events && !events.frozen && (
          <Button className="ml-auto" size="sm" variant="ghost" onClick={onCorrect}>
            更正
          </Button>
        )}
      </div>
    </div>
  );
}

function CorrectSheet({
  activityId,
  row,
  events,
  onClose,
}: {
  activityId: string;
  row: AppManagedActivityCheckInDto;
  events: DemoSegmentEvents;
  onClose: () => void;
}) {
  const voidEvent = useVoidPunchEvent(activityId);
  const replaceEvent = useReplacePunchEvent(activityId);
  const key = useIntentKey();
  const [target, setTarget] = useState<PunchAction>(events.checkOutEventId ? 'check_out' : 'check_in');
  const [reason, setReason] = useState('');
  const [confirmVoid, setConfirmVoid] = useState(false);

  const eventId = target === 'check_in' ? events.checkInEventId : events.checkOutEventId;
  const corrected = target === 'check_in' ? events.checkInCorrected : events.checkOutCorrected;
  const canCorrect = !!eventId && !corrected;
  const trimmed = reason.trim();
  const label = ACTION_LABEL[target];

  const options: SegmentOption<PunchAction>[] = [
    { value: 'check_out', label: '签退记录', disabled: !events.checkOutEventId },
    { value: 'check_in', label: '签到记录' },
  ];

  const run = (action: 'void' | 'replace') => {
    if (!eventId) return;
    const mutation = action === 'void' ? voidEvent : replaceEvent;
    mutation.mutate(
      { eventId, reason: trimmed, operationKey: key.next({ action, eventId, reason: trimmed }) },
      {
        onSuccess: () => {
          key.reset();
          setConfirmVoid(false);
          setReason('');
          onClose();
        },
      },
    );
  };

  return (
    <>
      <Sheet
        open
        onClose={onClose}
        title={`更正打卡 · ${row.member.realName}`}
        description="更正只改现场事实；已经入账的时长要走时长更正流程。"
        footer={
          <div className="flex flex-col gap-2">
            <Button
              variant="secondary"
              block
              loading={replaceEvent.isPending}
              disabled={!canCorrect || !trimmed}
              onClick={() => run('replace')}
            >
              以当前时间替换{label}
            </Button>
            <Button
              variant="danger"
              block
              loading={voidEvent.isPending}
              disabled={!canCorrect || !trimmed}
              onClick={() => setConfirmVoid(true)}
            >
              作废这条{label}
            </Button>
          </div>
        }
      >
        <Segmented ariaLabel="要更正的事件" options={options} value={target} onChange={setTarget} />
        <KeyValue
          className="mt-3"
          items={[
            { label: '签到时间', value: fmtDateTime(row.checkInAt) },
            { label: '签退时间', value: row.checkOutAt ? fmtDateTime(row.checkOutAt) : '未签退' },
          ]}
        />
        <p className="mt-2 text-sm text-ink-2">
          作废：这次{label}不再计入出勤时段。替换：添加一条新的打卡记录，以当前时间作为这次{label}
          的时间。原事件都会保留在记录里。
        </p>
        <Field className="mt-3" label="更正原因" htmlFor="correct-reason" required hint="会记入操作记录">
          <Textarea
            id="correct-reason"
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：队员签退时扫错了场次"
          />
        </Field>
        {corrected && <p className="mt-2 text-sm text-warn">这条事件已经更正过，不能再次更正。</p>}
        {!events.checkOutEventId && target === 'check_out' && (
          <p className="mt-2 text-sm text-warn">这条记录还没有签退记录。</p>
        )}
      </Sheet>
      <ConfirmDialog
        open={confirmVoid}
        title={`作废这条${label}`}
        description="作废后这次打卡不再计入服务时长。操作会记入审计，不能撤销。"
        confirmLabel="确认作废"
        danger
        loading={voidEvent.isPending}
        onConfirm={() => run('void')}
        onCancel={() => setConfirmVoid(false)}
      />
    </>
  );
}

function RecordsTab({
  activityId,
  sessions,
  demo,
}: {
  activityId: string;
  sessions: AppManagedOnsiteSessionDto[];
  demo: DemoState;
}) {
  const checkIns = useCheckIns(activityId);
  const rows = flattenPages(checkIns.data?.pages);
  const [target, setTarget] = useState<AppManagedActivityCheckInDto | null>(null);

  return (
    <>
      <p className="rounded-control bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
        这里显示本活动所有场次的签到记录，包括未签退的记录，暂不能按场次筛选。
      </p>
      <PageState
        loading={checkIns.isPending}
        error={checkIns.data ? undefined : checkIns.error}
        empty={rows.length === 0 && !checkIns.error}
        onRetry={() => void checkIns.refetch()}
        emptyState={
          <EmptyState
            title="还没有打卡记录"
            description={
              demo.available
                ? '队员签到后，记录会出现在这里。在场未签退的人也可在「代签与批量」查看。'
                : '队员签到后，记录会出现在这里。'
            }
          />
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-1 text-sm text-ink-2">
          <span>打卡记录 <strong>{checkIns.data?.pages[0]?.total??'—'}</strong> 条</span>
          <span>包括已签到、未签退的记录</span>
        </div>
        <List>
          {rows.map((row) => {
            const events = demo.snapshot.segments[row.id];
            return (
              <RecordRow
                key={row.id}
                row={row}
                events={events}
                session={sessions.find((item) => item.sessionId === events?.sessionId)}
                onCorrect={() => setTarget(row)}
              />
            );
          })}
        </List>
        {checkIns.error ? (
          <ErrorState
            title={checkIns.isFetchNextPageError ? '更多打卡记录加载失败' : '打卡记录更新失败'}
            description="已加载的记录仍可查看，请重新加载。"
            onRetry={() => void (checkIns.isFetchNextPageError ? checkIns.fetchNextPage() : checkIns.refetch())}
          />
        ) : (
          <LoadMore
            loading={checkIns.isFetchingNextPage}
            hasMore={!!checkIns.hasNextPage}
            onClick={() => void checkIns.fetchNextPage()}
          />
        )}
      </PageState>
      {target && demo.snapshot.segments[target.id] && !demo.snapshot.segments[target.id].frozen && (
        <CorrectSheet
          activityId={activityId}
          row={target}
          events={demo.snapshot.segments[target.id]}
          onClose={() => setTarget(null)}
        />
      )}
    </>
  );
}

// ───────────────────────── 代签与批量 ─────────────────────────

function JobFailureList({
  jobId, failed, kind,
}: {
  jobId: string;
  failed: number;
  kind: 'import_execute' | 'bulk_proxy';
}) {
  const failures = useJobFailures(failed > 0 ? jobId : null);
  if (failed === 0) return null;
  if (failures.isPending) return <Skeleton className="mt-3 h-12 w-full" />;
  if (failures.isError) return <p className="mt-3 text-sm text-ink-2">失败明细暂时读不到，请稍后刷新。</p>;
  if (failures.data.length === 0) {
    return <p className="mt-3 text-sm text-ink-2">失败明细已归档，请到成果与批任务查看。</p>;
  }
  return (
    <>
      <List className="mt-3">
        {failures.data.map((item) => (
          <ListRow
            key={item.itemId}
            title={asText(item.safeMessage) ?? '处理失败'}
            subtitle={batchJobItemLabel(kind, item.itemKey, item.memberLabel)}
          />
        ))}
      </List>
      {failed > failures.data.length && (
        <ButtonLink to={`/manage/jobs/${jobId}`} variant="secondary">
          查看任务明细（共 {failed} 项失败）
        </ButtonLink>
      )}
    </>
  );
}

type ProxyBulkProps = TabProps & {
  roster: ReturnType<typeof useSessionRoster>;
  unknownOutcome: boolean;
  onUnknown: () => void;
};

function ProxyBulkTab(props: ProxyBulkProps) {
  const { roster } = props;
  if (isRosterAccessDenied(roster.error) || !roster.data) {
    return (
      <Card>
        <CardHeader title="本场次名单" />
        <PageState
          loading={roster.isPending}
          error={roster.error}
          onRetry={() => void roster.refetch()}
        >
          {null}
        </PageState>
      </Card>
    );
  }
  return <ProxyBulkForms {...props} />;
}

function ProxyBulkForms({ activityId, session, demo, unknownOutcome, onUnknown, roster }: ProxyBulkProps) {
  const source = useSettings((state) => state.source);
  const accountId = useSession((state) => state.me?.userId ?? '');
  // 待核记录沿用原账号存储范围，迟到的回执只能由发起查询时的成员接收。
  const memberId = useSession((state) => state.me?.memberId);
  const context = JSON.stringify([source, accountId, memberId, activityId, session.sessionId]);
  const contextRef = useRef(context);
  useLayoutEffect(() => {
    contextRef.current = context;
    return () => { contextRef.current = ''; };
  }, [context]);
  const reserving = useRef(false);
  const lookingUp = useRef(false);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupMessage, setLookupMessage] = useState('');
  const [proxyReceipt, setProxyReceipt] = useState<{ eventId: string; occurredAt: string; actionCode: PunchAction } | null>(null);
  const [receiptContext, setReceiptContext] = useState(context);
  const [guard, setGuard] = useState<{ context: string; scope: string; pending?: OnsitePendingWrite | null; state: 'checking' | 'ready' | 'blocked' | 'unavailable' }>({
    context: '', scope: '', state: 'checking',
  });
  useEffect(() => {
    let active = true;
    if (source === 'mock') {
      queueMicrotask(() => { if (active) setGuard({ context, scope: '', state: 'ready' }); });
      return () => { active = false; };
    }
    let scope = '';
    const refreshGuard = () => {
      if (!active || !scope) return;
      try {
        const pending = readOnsitePendingWrite(scope);
        setGuard({ context, scope, pending, state: pending ? 'blocked' : 'ready' });
      }
      catch { setGuard({ context, scope, state: 'unavailable' }); }
    };
    const onStorage = (event: StorageEvent) => {
      if (scope && onsiteStorageChanged(scope, event.key)) refreshGuard();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(ONSITE_WRITE_CHANGED, refreshGuard);
    void onsiteWriteScope(source, accountId, activityId, session.sessionId).then((value) => {
      scope = value;
      refreshGuard();
    }).catch(() => {
      if (active) setGuard({ context, scope: '', state: 'unavailable' });
    });
    return () => { active = false; window.removeEventListener('storage', onStorage); window.removeEventListener(ONSITE_WRITE_CHANGED, refreshGuard); };
  }, [source, accountId, activityId, session.sessionId, context]);
  const refresh = useOnsiteRefresh(activityId);
  // Demo and real screens follow the same allowed actions. A display
  // snapshot cannot tell whether a sealed session still accepts punches.
  const rosterRows = flattenPages(roster.data?.pages);
  const participants = [...new Map(rosterRows.map(item => [item.participationIdentityId, item])).values()];
  const loading = roster.isPending;
  const online = useOnline();
  const proxy = useProxyPunch(activityId, session.sessionId);
  const bulk = useBulkPunchJob(activityId, session.sessionId);
  const proxyKey = useIntentKey();
  const bulkKey = useIntentKey();
  const [selectedKey, setSelectedKey] = useState('');
  const [proxyReason, setProxyReason] = useState('');
  const [term,setTerm]=useState('');
  const [selectedOnly,setSelectedOnly]=useState(false);
  const searchRef=useRef<HTMLInputElement>(null);
  const [bulkAction, setBulkAction] = useState<PunchAction>('check_in');
  const [bulkMode, setBulkMode] = useState<'selected' | 'session-all'>('selected');
  const [bulkReason, setBulkReason] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [jobReference, setJobReference] = useState<{ context: string; id: string } | null>(null);
  const jobId = jobReference?.context === context ? jobReference.id : null;
  const job = useBulkJob(activityId, jobId);
  const [proxyRecovery, setProxyRecovery] = useState<{ context: string; key: string } | null>(null);
  const recoveryRef = useRef<HTMLDivElement>(null);
  const localProxy = proxyRecovery?.context === context && guard.context === context;
  const inlinePending = localProxy && guard.state === 'blocked' && guard.pending?.kind === 'proxy' &&
    guard.pending.operationKey === proxyRecovery.key;
  const inlineReceipt = localProxy && receiptContext === context && !!proxyReceipt;
  useEffect(() => {
    if ((!inlinePending && !inlineReceipt) || lookupBusy) return;
    const region = recoveryRef.current;
    if (!region) return;
    region.focus({ preventScroll: true });
    region.scrollIntoView?.({ block: 'center' });
  }, [inlinePending, inlineReceipt, lookupMessage, lookupBusy]);
  const earlyPending = guard.context === context && guard.pending?.kind === 'early' ? guard.pending : null;
  const independent = useIndependentOnsiteTargets(earlyPending, participants.map(item => item.participationIdentityId));
  const proxyTargets = participants.filter(item => item.allowedAction !== null &&
    (!earlyPending || (item.allowedAction === 'check_out' && independent(item.participationIdentityId))));
  // 姓名和岗位仅用于本人辨认。包括无可用动作的人，避免把同名队员误当作唯一目标。
  const byName = new Map<string, Map<string, number>>();
  const ambiguous = new Set<string>();
  for (const item of participants) {
    const name = item.memberLabel.trim();
    const position = item.positionName?.trim() ?? '';
    const counts = byName.get(name) ?? new Map<string, number>();
    counts.set(position, (counts.get(position) ?? 0) + 1);
    byName.set(name, counts);
  }
  for (const item of participants) {
    const name = item.memberLabel.trim();
    const counts = byName.get(name)!;
    const position = item.positionName?.trim() ?? '';
    if (!name || (counts.get(position) ?? 0) > 1 || (counts.size > 1 && counts.has(''))) {
      ambiguous.add(item.participationIdentityId);
    }
  }
  const proxyLabel = (item: typeof participants[number]) =>
    [item.memberLabel.trim(), item.positionName?.trim()].filter(Boolean).join(' · ');
  const targetKey = (item: typeof participants[number]) => JSON.stringify([
    context, item.participationIdentityId, item.memberLabel, item.positionName, item.allowedAction,
    item.openCheckInEventId, item.openCheckInAt, item.locationRequired,
  ]);
  const partial = !!roster.hasNextPage;
  const inconsistent = rosterRows.length !== participants.length ||
    (!partial && participants.length !== roster.data?.pages[0]?.total);
  const proxyTarget = selectedKey && !partial && !inconsistent
    ? proxyTargets.find(item => !ambiguous.has(item.participationIdentityId) && targetKey(item) === selectedKey)
    : undefined;
  const proxyId = proxyTarget?.participationIdentityId ?? '';
  const proxyAction = proxyTarget?.allowedAction;
  const bulkTargets = participants.filter((item) => item.allowedAction === bulkAction);
  const selected = bulkTargets.filter((item) => picked.includes(item.participationIdentityId));
  const shown=participants.filter(row=>(!selectedOnly||selected.some(x=>x.participationIdentityId===row.participationIdentityId)) &&
    [row.memberLabel,row.positionName].some(v=>v?.toLowerCase().includes(term.trim().toLowerCase())));
  const hiddenCount=selected.filter(row=>!shown.includes(row)).length;
  const proxyLocation = useOnsiteLocation(session, proxyTarget?.locationRequired ?? session.locationRequired);
  const bulkLocation = useOnsiteLocation(
    session,
    bulkMode === 'session-all'
      ? session.locationRequired || bulkTargets.some((item) => item.locationRequired)
      : selected.some((item) => item.locationRequired),
    bulkMode === 'session-all',
  );
  const [confirm, setConfirm] = useState<{ type: 'proxy' | 'bulk'; fingerprint: string } | null>(null);
  // 刷新时人员、岗位或开放段有变，旧选择和确认一起失效，不能在下一次刷新时复活。
  if (selectedKey && !proxyTarget) {
    setSelectedKey('');
    if (confirm?.type === 'proxy') setConfirm(null);
  }
  const proxyFingerprint = JSON.stringify([selectedKey, proxyReason, proxyLocation.position]);
  const bulkFingerprint = JSON.stringify([
    bulkAction,
    bulkMode,
    bulkReason,
    selected.map((item) => item.participationIdentityId).sort(),
    bulkLocation.position,
  ]);
  const guardReady = guard.context === context && guard.state === 'ready';
  const busy = proxy.isPending || bulk.isPending || unknownOutcome || !guardReady;
  const proxyBusy = busy && (!earlyPending || proxy.isPending || bulk.isPending || unknownOutcome);
  const firstPage: (AppManagedSessionRosterPageDto & { readStartedAt?: number }) | undefined = roster.data?.pages[0];
  const deadline = Date.parse(firstPage?.checkOutDeadline ?? '');
  const [expiredAt, setExpiredAt] = useState<number>();
  const { refetch: reread } = roster;
  // A short outage can straddle the server cutoff while the page remains
  // "fresh" in the query cache. Never reuse the old confirmation on reconnect.
  const connection = useRef(0);
  const [rechecking, setRechecking] = useState(false);
  useEffect(() => {
    let active = true;
    const disconnect = () => {
      connection.current++;
      setConfirm(null);
    };
    const reconnect = () => {
      const revision = ++connection.current;
      setConfirm(null);
      setRechecking(true);
      void reread().finally(() => {
        if (active && connection.current === revision) setRechecking(false);
      });
    };
    window.addEventListener('offline', disconnect);
    window.addEventListener('online', reconnect);
    return () => {
      active = false;
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('online', reconnect);
    };
  }, [reread]);
  // One cutoff timer, including pages left open through an early termination.
  useEffect(() => {
    if (!Number.isFinite(deadline) || firstPage?.canPostEndCheckout) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      clearTimeout(timer);
      const remaining = deadline - Date.now();
      if (remaining < 0) {
        setExpiredAt(deadline);
        void reread();
      } else timer = setTimeout(check, Math.min(remaining + 1, 2_000_000_000));
    };
    check();
    const resume = () => {
      if (document.visibilityState === 'visible') void reread();
    };
    document.addEventListener('visibilitychange', resume);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [deadline, firstPage?.canPostEndCheckout, reread]);
  // A fast device clock can trigger an early refresh. If the current
  // roster still offers live punches, keep them available.
  const localCutoff = !!firstPage && expiredAt === deadline;
  const readPastDeadline = (firstPage?.readStartedAt ?? 0) > deadline;
  const fresh = !localCutoff || readPastDeadline;
  const ready = online && !rechecking && fresh && !loading && !roster.error && roster.fetchStatus === 'idle';
  const afterWindow = firstPage?.canPostEndCheckout === true ||
    (localCutoff && fresh && proxyTargets.length === 0);
  const canProxy = !afterWindow && ready && !!proxyAction && !!proxyReason.trim() && proxyReason.trim().length <= 500;
  const canBulk = !afterWindow && ready && !!bulkReason.trim() && !bulkLocation.missing && (
    bulkMode === 'session-all' ? !demo.available && (!!roster.hasNextPage || bulkTargets.length > 0)
      : selected.length > 0 && selected.length <= 500
  );
  const loadMore = () => {
    if (!online || rechecking || roster.fetchStatus !== 'idle') return;
    if (pastCheckoutDeadline(deadline)) {
      void reread();
      return;
    }
    void roster.fetchNextPage({ cancelRefetch: false });
  };
  const terminalJob =
    job.data && job.data.statusCode !== 'pending' && job.data.statusCode !== 'processing'
      ? job.data.jobId
      : null;
  useEffect(() => {
    if (terminalJob) refresh();
  }, [terminalJob, refresh]);

  const reserve = async (kind: 'proxy' | 'bulk', operationKey: string, payload: unknown): Promise<string | null> => {
    if (source === 'mock') return '';
    const scope = guard.scope;
    const version = authBridge.getIdentityVersion();
    if (!scope || !accountId || (!guardReady && !(kind === 'proxy' && earlyPending))) return null;
    const connectedAt = connection.current;
    setGuard({ context, scope, state: 'checking' });
    try {
      const accepted = await reserveOnsiteWrite(scope, kind, operationKey, payload);
      if (!accepted) {
        if (contextRef.current === context) setGuard({ context, scope, state: 'blocked' });
        return null;
      }
      if (contextRef.current !== context || useSession.getState().me?.userId !== accountId || useSession.getState().me?.memberId !== memberId || authBridge.getIdentityVersion() !== version) {
        // No business request has been sent, so this reservation is safe to release.
        await releaseOnsiteWrite(scope, operationKey);
        return null;
      }
      if (connection.current !== connectedAt) {
        await releaseOnsiteWrite(scope, operationKey);
        toast.info('网络已变化，尚未提交。请重新核对名单。');
        return null;
      }
      if (pastCheckoutDeadline(deadline) && !readPastDeadline) {
        // Time crossed the boundary while this tab was waiting to write.
        await releaseOnsiteWrite(scope, operationKey);
        setExpiredAt(deadline);
        void reread();
        toast.info('已到签退截止时间，请重新核对名单。');
        return null;
      }
      return scope;
    } catch {
      if (contextRef.current === context) setGuard({ context, scope, state: 'unavailable' });
      return null;
    }
  };

  const settle = (scope: string, operationKey: string, kind: 'proxy' | 'bulk', error?: unknown) => {
    if (source === 'mock') {
      if (error && (isResultUnknown(error) || (isApiError(error) && error.status >= 500))) onUnknown();
      return;
    }
    // A success receipt or an explicitly verified pre-commit business rejection clears the guard.
    const definitive = error === undefined || error instanceof LivePunchNotSent || isDefinitiveOnsiteRejection(error, kind, activityId, session.sessionId);
    if (!definitive) {
      if (contextRef.current === context) {
        setGuard(previous => ({ context, scope, state: 'blocked', pending: previous.context === context ? previous.pending : null }));
        if (kind === 'proxy') setProxyRecovery({ context, key: operationKey });
      }
      return;
    }
    if (error && kind === 'proxy' && contextRef.current === context) toast.error(errorMessage(error));
    void releaseOnsiteWrite(scope, operationKey).catch(() => {
      if (contextRef.current === context) setGuard({ context, scope, state: 'unavailable' });
    });
  };

  const lookupPendingReceipt = async () => {
    if (lookingUp.current || source !== 'real' || guard.context !== context || guard.state !== 'blocked' || !guard.scope || proxy.isPending || bulk.isPending) return;
    const scope = guard.scope;
    const version = authBridge.getIdentityVersion();
    const stillCurrent = () => contextRef.current === context && useSession.getState().me?.userId === accountId && useSession.getState().me?.memberId === memberId && authBridge.getIdentityVersion() === version;
    lookingUp.current = true;
    setLookupBusy(true);
    setReceiptContext(context);
    setLookupMessage('');
    setProxyReceipt(null);
    try {
      const pending = readOnsitePendingWrite(scope);
      if (!pending) throw new Error('待确认记录已变化');
      if (pending.kind === 'import') {
        setLookupMessage('本场次有待核对的 CSV 导入，请到「导入」查询同一批结果。');
      } else if (pending.kind === 'correction') {
        setLookupMessage('本场次有待核对的考勤更正，请到「打卡记录」查询更正结果。');
      } else if (pending.kind === 'early') {
        const { data } = await api.app.AppManagedActivityOnsitePunchesControllerEarlyCloseReceipt(activityId, session.sessionId, { eventKey: pending.operationKey });
        if (!stillCurrent()) return;
        if (data.status === 'unknown') { setLookupMessage('暂时查不到结果，操作可能仍在处理中。请稍后再次核查。'); return; }
        if (data.status !== 'committed' || data.actionCode !== 'early_departure_close' || typeof data.eventId !== 'string' || !data.eventId || typeof data.participationIdentityId !== 'string' || !data.participationIdentityId || typeof data.occurredAt !== 'string' || !Number.isFinite(Date.parse(data.occurredAt))) throw new Error('处理结果不完整');
        if (!(await matchesEarlyReceiptTarget(pending, data.participationIdentityId)) || !stillCurrent()) throw new Error('处理结果与所选队员不符');
        const released = await releaseOnsiteWrite(scope, pending.operationKey, { kind: pending.kind, payloadDigest: pending.payloadDigest, targetDigest: pending.targetDigest, stillCurrent });
        if (!released || !stillCurrent()) return;
        setLookupMessage(`已确认提前离场操作于 ${fmtDateTime(data.occurredAt)} 提交，当前状态请以名单为准。`);
        refresh();
      } else if (pending.kind === 'proxy') {
        const { data } = await api.app.AppManagedActivityOnsiteOperationsControllerLookupProxyPunch(activityId, session.sessionId, { eventKey: pending.operationKey });
        if (!stillCurrent()) return;
        if (data.status === 'unknown') { setLookupMessage('暂时查不到结果，操作可能仍在处理中。请稍后再次核查。'); return; }
        if (data.status !== 'committed' || typeof data.eventId !== 'string' || !data.eventId || typeof data.participationIdentityId !== 'string' || !data.participationIdentityId || typeof data.occurredAt !== 'string' || !data.occurredAt || Number.isNaN(Date.parse(data.occurredAt)) || (data.actionCode !== 'check_in' && data.actionCode !== 'check_out')) throw new Error('处理结果不完整');
        const released = await releaseOnsiteWrite(scope, pending.operationKey, { kind: pending.kind, payloadDigest: pending.payloadDigest, stillCurrent });
        if (!released) return;
        if (!stillCurrent()) return;
        setProxyReceipt({ eventId: data.eventId, occurredAt: data.occurredAt, actionCode: data.actionCode });
        refresh();
      } else {
        const { data } = await api.app.AppManagedActivityOnsiteOperationsControllerLookupBulkPunch(activityId, session.sessionId, { operationKey: pending.operationKey });
        if (!stillCurrent()) return;
        if (data.status === 'unknown') { setLookupMessage('暂时查不到结果，操作可能仍在处理中。请稍后再次核查。'); return; }
        if (data.status !== 'committed' || typeof data.jobId !== 'string' || !data.jobId || typeof data.jobStatus !== 'string' || !data.jobStatus || (data.actionCode !== 'check_in' && data.actionCode !== 'check_out')) throw new Error('处理结果不完整');
        const released = await releaseOnsiteWrite(scope, pending.operationKey, { kind: pending.kind, payloadDigest: pending.payloadDigest, stillCurrent });
        if (!released) return;
        if (!stillCurrent()) return;
        setJobReference({ context, id: data.jobId });
        setLookupMessage('已确认批量任务创建，具体结果请查看任务进度和明细。');
        refresh();
      }
    } catch {
      if (stillCurrent()) setLookupMessage('暂时无法核对结果，请稍后再查原操作。请勿重复提交。');
    } finally {
      lookingUp.current = false;
      setLookupBusy(false);
    }
  };

  const submitProxy = async () => {
    if (!canProxy || !proxyAction || proxyBusy || reserving.current || confirm?.fingerprint !== proxyFingerprint) return;
    const reason = proxyReason.trim();
    const payload = {
      actionCode: proxyAction,
      participationIdentityId: proxyId,
      reason,
      ...(proxyLocation.position ? { location: proxyLocation.position } : {}),
    };
    const eventKey = proxyKey.next(payload);
    reserving.current = true;
    const scope = await reserve('proxy', eventKey, payload);
    reserving.current = false;
    setConfirm(null);
    if (scope === null) return;
    try {
      setProxyRecovery(null);
      setLookupMessage('');
      setProxyReceipt(null);
      await proxy.mutateAsync({ ...payload, eventKey });
      settle(scope, eventKey, 'proxy');
      proxyKey.reset();
      setProxyReason('');
      setSelectedKey('');
    } catch (error) {
      settle(scope, eventKey, 'proxy', error);
    }
  };

  const submitBulk = async () => {
    if (!canBulk || busy || reserving.current || confirm?.fingerprint !== bulkFingerprint) return;
    const payload = {
      actionCode: bulkAction,
      reason: bulkReason.trim(),
      ...(bulkMode === 'session-all'
        ? { selection: { mode: 'session-all' as const } }
        : { participationIdentityIds: selected.map((item) => item.participationIdentityId).sort() }),
      location: bulkLocation.position,
    };
    const body: BulkPunchInput = { ...payload, operationKey: bulkKey.next(payload) };
    reserving.current = true;
    const scope = await reserve('bulk', body.operationKey, payload);
    reserving.current = false;
    setConfirm(null);
    if (scope === null) return;
    try {
      const receipt = await bulk.mutateAsync(body);
      settle(scope, body.operationKey, 'bulk');
      setJobReference({ context, id: receipt.jobId });
      bulkKey.reset();
      setPicked([]);
    } catch (error) {
      settle(scope, body.operationKey, 'bulk', error);
    }
  };

  const toggle = (id: string, checked: boolean) =>
    setPicked((current) => (checked ? [...current, id] : current.filter((item) => item !== id)));

  const jobData = job.data;
  const jobDone = jobData ? jobData.succeeded + jobData.failed + jobData.skipped : 0;
  const jobTone: Tone = !jobData
    ? 'neutral'
    : jobData.statusCode === 'succeeded'
      ? 'ok'
      : jobData.statusCode === 'partial_failed'
        ? 'warn'
        : jobData.statusCode === 'failed'
          ? 'danger'
          : 'navy';

  const feedback = (
    <>
      {(unknownOutcome || (guard.context === context && guard.state === 'blocked')) && (
        <div role="alert" className="rounded-control bg-warn-tint px-3 py-3 text-sm text-warn-ink">
          {inlinePending
            ? '没有收到操作结果，可能已经生效。请先核查这笔操作，不要重复提交。'
            : earlyPending
            ? '没有收到操作结果。请核对原提前离场记录。其他队员可在下方单人代签区签退。'
            : '没有收到操作结果，可能已经生效。请先到打卡记录或批任务核对；当前页面暂停再次提交。'}
          {source === 'real' && guard.state === 'blocked' && (
            <Button className="mt-2" size="sm" variant="secondary" loading={lookupBusy} disabled={lookupBusy || proxy.isPending || bulk.isPending} onClick={() => void lookupPendingReceipt()}>
              核查操作结果
            </Button>
          )}
        </div>
      )}
      {receiptContext === context && lookupMessage && <p role="status" className="mt-2 text-sm text-ink-2">{lookupMessage}</p>}
      {!inlineReceipt && receiptContext === context && proxyReceipt && <p role="status" className="mt-2 text-sm text-ink-2">已确认代{ACTION_LABEL[proxyReceipt.actionCode]}：{fmtDateTime(proxyReceipt.occurredAt)}</p>}
    </>
  );

  return (
    <>
      {!inlinePending && feedback}
      {guard.context === context && guard.state === 'unavailable' && (
        <div role="alert" className="rounded-control bg-warn-tint px-3 py-3 text-sm text-warn-ink">
          无法安全核对操作状态。请先查看打卡记录或批任务，再检查浏览器存储。
        </div>
      )}
      {!online && (
        <p role="status" className="text-sm text-warn">网络已断开，暂时不能打卡。请联网后重新核对名单。</p>
      )}
      {afterWindow && firstPage ? (
        <Card className="space-y-3">
          <CardHeader title="考勤整理" subtitle={firstPage.canPostEndCheckout ? "已过签退截止时间。核实后可补签退，未签到不代表未到。" : "打卡已截止，请核对本场名单。"} />
          <PostEndRoster
            key={context}
            activityId={activityId}
            sessionId={session.sessionId}
            readOnly={busy || !online || rechecking || !firstPage.canPostEndCheckout}
            source={{ firstPage, readAt: firstPage.readStartedAt ?? 0, error: roster.error, fetching: roster.fetchStatus !== 'idle', refetch: () => void roster.refetch() }}
          />
          {firstPage.canPostEndCheckout && (
            <p className="text-sm text-ink-2">名单外有人到场，请报名负责人在「分配」核对补录资格。补录名单不会生成打卡记录。</p>
          )}
        </Card>
      ) : (
      <>
      <Card>
        <CardHeader
          title="本场次名单"
          subtitle={!loading && !roster.error ? `已加载 ${participants.length} 人` : undefined}
          action={
            <Button
              size="sm"
              variant="ghost"
              className="px-1 text-navy"
              disabled={roster.isFetching || proxyBusy || !online}
              onClick={() => void roster.refetch()}
            >
              刷新名单
            </Button>
          }
        />
        {!demo.available && (
          <Segmented
            className="mt-3"
            ariaLabel="批量范围"
            value={bulkMode}
            options={[
              { value: 'selected', label: '选择队员', disabled: busy },
              { value: 'session-all', label: '整场次', disabled: busy },
            ]}
            onChange={(mode) => { setBulkMode(mode); setPicked([]);setSelectedOnly(false); }}
          />
        )}
        <Segmented
          className="mt-3"
          ariaLabel="批量动作"
          options={ACTION_OPTIONS.map((option) => ({ ...option, disabled: busy }))}
          value={bulkAction}
          onChange={(action) => {
            setBulkAction(action);
            setPicked([]);setSelectedOnly(false);
          }}
        />
        <div className="mt-2 flex items-center gap-2">
          <Input ref={searchRef} type="search" aria-label="搜索本场次名单" placeholder="姓名或岗位" value={term} onChange={e=>setTerm(e.target.value)}/>
          {bulkMode==='selected'&&<button type="button" className="min-h-11 min-w-11 shrink-0 px-1 text-sm font-medium text-navy" aria-pressed={selectedOnly} onClick={()=>{setSelectedOnly(!selectedOnly);setTerm('')}}>{selectedOnly?'看全部':'看已选'}</button>}
        </div>
        <p role="status" className="my-2 text-sm text-ink-2">
          {bulkMode==='session-all'?'整场次符合条件的人员，不受搜索限制':`批量${ACTION_LABEL[bulkAction]} · 已选 ${selected.length} 人${hiddenCount?'（筛选外 '+hiddenCount+' 人）':''}`}
          {term.trim()&&' · 已加载中匹配 '+shown.length+' 人'}
        </p>
        <PageState
          loading={loading}
          error={!roster.isFetchNextPageError ? roster.error : null}
          empty={participants.length === 0}
          onRetry={() => void roster.refetch()}
          emptyState={<EmptyState title="本场次没有考勤名单" />}
        >
          <div className="divide-y divide-hairline">
            {!shown.length&&<p className="py-3 text-sm text-ink-2">{selectedOnly?'暂无符合条件的已选人员':'已加载的名单里没有匹配人员'}</p>}
            {shown.map(item=>{
              const id=item.participationIdentityId;
              const checked=selected.some(row=>row.participationIdentityId===id);
              const canPick=bulkMode==='selected'&&item.allowedAction===bulkAction;
              const state=labelOf(PARTICIPANT_STATE,item.state);
              return <div key={id} className="flex min-h-11 items-center justify-between gap-2 py-1 text-sm">
              {canPick?<Checkbox className="flex-1 min-h-11 py-2" checked={checked} disabled={!ready||busy||(!checked&&selected.length>=500)}
                onChange={on=>{toggle(id,on);if(on&&term.trim()&&shown.length===1){setTerm('');searchRef.current?.focus()}}}
                label={item.memberLabel} description={item.positionName??undefined}/>:
                <span className="min-w-0 break-words py-1">{item.memberLabel}{item.positionName&&<span className="block text-xs text-ink-2">{item.positionName}</span>}</span>}
                <StatusBadge tone={toneOf(PARTICIPANT_STATE,item.state)}>{state}</StatusBadge>
              </div>
            })}
          </div>
        </PageState>
        {roster.isFetchNextPageError && (
          <ErrorState
            title="更多队员加载失败"
            error={roster.error}
            onRetry={loadMore}
          />
        )}
        {online && !!roster.hasNextPage && !roster.error && (
          <LoadMore
            hasMore={!!roster.hasNextPage}
            loading={rechecking || roster.fetchStatus !== 'idle'}
            onClick={loadMore}
          />
        )}
        <div className="mt-2 border-t border-hairline pt-2">
        <h3 className="font-medium text-ink">批量打卡</h3>
        <Field className="mt-3" label="批量原因" htmlFor="bulk-reason" required>
          <Textarea
            id="bulk-reason"
            rows={2}
            value={bulkReason}
            onChange={(event) => setBulkReason(event.target.value)}
            placeholder="例如：现场网络中断，统一补记签到"
          />
        </Field>
        <LocationLine location={bulkLocation} />
        <Button
          className="mt-3"
          variant="secondary"
          block
          loading={bulk.isPending}
          disabled={!canBulk || busy}
          onClick={() => setConfirm({ type: 'bulk', fingerprint: bulkFingerprint })}
        >
          {bulkMode === 'session-all' ? '为整场次' : `为所选 ${selected.length} 人`}批量{ACTION_LABEL[bulkAction]}
        </Button>
        </div>
      </Card>
      <details className="space-y-2">
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium text-navy">单人代签</summary>
      {!loading && proxyTargets.length === 0 && ready && <p className="text-sm text-ink-2">当前没有可代签的队员。</p>}
      {!loading && proxyTargets.length > 0 && (
        <Card>
          <CardHeader title="代签" subtitle="队员不方便扫码时由你代为记录，会记入操作记录" />
          {partial ? <p role="status" className="mt-2 text-sm text-ink-2">请先在上方名单点「加载更多」，看全本场名单再核对同名队员。</p>
            : inconsistent ? <p role="alert">名单有重复记录，请刷新名单后重新核对。</p>
            : proxyTargets.some(item => ambiguous.has(item.participationIdentityId)) && (
              <p role="status" className="mt-2 text-sm text-warn">同名同岗或信息不足的队员不能代签。请与本人核对本场岗位，刷新名单后再选。</p>
            )}
          <Field className="mt-3" label="队员" htmlFor="proxy-member" required>
            <Select
              id="proxy-member"
              value={proxyTarget ? proxyId : ''}
              onChange={(event) => {
                const row = proxyTargets.find(item => item.participationIdentityId === event.target.value);
                setSelectedKey(row ? targetKey(row) : '');
              }}
              disabled={proxyBusy || !ready || partial || inconsistent}
            >
              <option value="">请选择队员</option>
              {proxyTargets.map((item) => (
                <option key={item.participationIdentityId} value={item.participationIdentityId} disabled={ambiguous.has(item.participationIdentityId)}>
                  {proxyLabel(item)}（{item.allowedAction ? ACTION_LABEL[item.allowedAction] : ''}）
                </option>
              ))}
            </Select>
          </Field>
          <Field className="mt-3" label="代签原因" htmlFor="proxy-reason" required>
            <Textarea
              id="proxy-reason"
              rows={2}
              maxLength={500}
              value={proxyReason}
              onChange={(event) => setProxyReason(event.target.value)}
              placeholder="例如：队员手机没电，现场核对身份后代签"
            />
          </Field>
          <LocationLine location={proxyLocation} missingNote={proxyLocationNotice} />
          <Button
            className="mt-3"
            block
            loading={proxy.isPending}
            disabled={!canProxy || proxyBusy}
            onClick={() => setConfirm({ type: 'proxy', fingerprint: proxyFingerprint })}
          >
            提交代签
          </Button>
          {proxy.data && <ReceiptLine receipt={proxy.data} />}
        </Card>
      )}

      </details>


      </>
      )}

      {(inlinePending || inlineReceipt) && (
        <div ref={recoveryRef} tabIndex={-1} role="region" aria-label="单人代签核查" className="scroll-mt-20">
          {inlinePending && feedback}
          {inlineReceipt && proxyReceipt && (
            <p role="status" className="text-sm text-ink-2">已确认代{ACTION_LABEL[proxyReceipt.actionCode]}：{fmtDateTime(proxyReceipt.occurredAt)}</p>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirm?.type === 'proxy' && confirm.fingerprint === proxyFingerprint && canProxy}
        title="确认代签"
        description={
          proxyAction && proxyTarget
            ? `为${proxyLabel(proxyTarget)}${ACTION_LABEL[proxyAction]}。${proxyLocation.missing ? proxyLocationNotice : '本次操作将记入考勤记录'}。`
            : '该队员当前不可代签。'
        }
        confirmLabel="确认代签"
        onConfirm={submitProxy}
        onCancel={() => setConfirm(null)}
        loading={proxyBusy}
      />
      <ConfirmDialog
        open={confirm?.type === 'bulk' && confirm.fingerprint === bulkFingerprint && canBulk}
        title={`确认批量${ACTION_LABEL[bulkAction]}`}
        description={bulkMode === 'session-all' ? '为本场次符合条件的人员记录打卡，后台逐条执行。' : `为所选 ${selected.length} 人记录打卡，后台逐条执行。`}
        confirmLabel="确认发起"
        onConfirm={submitBulk}
        onCancel={() => setConfirm(null)}
        loading={busy}
      />

      {jobId && (
        <Card>
          <CardHeader
            title="批量任务"

            action={
              jobData ? (
                <StatusBadge tone={toneOf(BATCH_JOB_STATUS, jobData.statusCode)}>
                  {labelOf(BATCH_JOB_STATUS, jobData.statusCode)}
                </StatusBadge>
              ) : undefined
            }
          />
          {job.isError ? (
            <ErrorState
              title="任务进度读取失败"
              error={job.error}
              onRetry={() => void job.refetch()}
              className="py-6"
            />
          ) : !jobData ? (
            <Skeleton className="mt-3 h-16 w-full" />
          ) : (
            <>
              <HeroFigure className="mt-3" label="已处理" value={jobDone} unit={`/ ${jobData.total} 人`} />
              <Meter
                className="mt-3"
                value={jobDone}
                max={Math.max(jobData.total, 1)}
                tone={jobTone === 'neutral' ? 'navy' : jobTone}
                label="处理进度"
                valueLabel={`${jobDone}/${jobData.total}`}
              />
              <KeyValue
                className="mt-2"
                items={[
                  { label: '成功', value: jobData.succeeded },
                  { label: '失败', value: jobData.failed },
                  { label: '跳过', value: jobData.skipped },
                ]}
              />
              {jobData.replayed && <p className="mt-2 text-sm text-ink-2">这次请求是重放，任务早已创建。</p>}
              <JobFailureList kind="bulk_proxy" jobId={jobId} failed={jobData.failed} />
            </>
          )}
        </Card>
      )}
    </>
  );
}

// ───────────────────────── 离线 ─────────────────────────

interface PackageRow {
  id: string;
  deviceId: string;
  packageVersion: number;
  statusCode: string;
  uploadUntil: string;
  nextExpectedSequence: number;
  token: string | null;
}

function OfflineTab({ activityId, session, demo }: TabProps) {
  const real = useSettings((settings) => settings.source === 'real');
  const location = useOnsiteLocation(session);
  const issue = useIssueOfflinePackage(activityId, session.sessionId);
  const revoke = useRevokeOfflinePackage(activityId);
  const issueKey = useIntentKey();
  const revokeKey = useIntentKey();
  const [deviceId, setDeviceId] = useState('');
  const [issued, setIssued] = useState<{ packageId: string; token: string } | null>(null);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [revokeTarget, setRevokeTarget] = useState<PackageRow | null>(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeConfirm, setRevokeConfirm] = useState(false);
  const { copied, copy } = useCopyToClipboard();

  const [uploadPackageId, setUploadPackageId] = useState('');
  const [uploadAction, setUploadAction] = useState<PunchAction>('check_in');
  const [sequence, setSequence] = useState<string | null>(null);
  const [priorHash, setPriorHash] = useState('');
  const [eventKey, setEventKey] = useState('');
  const [deviceTime, setDeviceTime] = useState('');
  const [memberCredential, setMemberCredential] = useState('');
  const [signature, setSignature] = useState('');
  const [draft, setDraft] = useState<DemoOfflineDraft | null>(null);
  const [draftMember, setDraftMember] = useState('');
  const [filling, setFilling] = useState(false);

  const [reviewStatus, setReviewStatus] = useState<'pending' | 'approved' | 'rejected'>('pending');
  const [reviewReason, setReviewReason] = useState('');
  const [rejectTarget, setRejectTarget] = useState<AppManagedOfflineReviewItemDto | null>(null);
  const upload = useUploadOfflineEvent(activityId, (error) => {
    // 异常事件不会直接入账，而是转入离线复核。
    if (isApiError(error) && (error.code === 22099 || error.code === 22098)) setReviewStatus('pending');
  });
  const resolve = useResolveOfflineReview(activityId);
  const resolveKey = useIntentKey();
  const review = useOfflineReviewItems(activityId, session.sessionId, reviewStatus);
  const reviewRows = flattenPages(review.data?.pages);
  const packageQuery = useOwnOfflinePackages(activityId, session.sessionId, real);
  const recoveredPackages = packageQuery.isError ? [] : flattenPages(packageQuery.data?.pages);

  const packages: PackageRow[] = demo.available
    ? demo.snapshot.packages
        .filter((item) => item.sessionId === session.sessionId)
        .map((item) => ({
          id: item.id,
          deviceId: item.deviceId,
          packageVersion: item.packageVersion,
          statusCode: item.statusCode,
          uploadUntil: item.uploadUntil,
          nextExpectedSequence: item.nextExpectedSequence,
          token: item.packageToken,
        }))
    : recoveredPackages.map((item) => ({
        id: item.id,
        deviceId: item.deviceId,
        packageVersion: item.packageVersion,
        statusCode: item.statusCode,
        uploadUntil: item.uploadUntil,
        nextExpectedSequence: item.nextExpectedSequence,
        token: tokens[item.id] ?? null,
      }));

  const uploadable = packages.filter(
    (item) => item.token && (item.statusCode === 'active' || item.statusCode === 'review_required'),
  );
  const uploadPackage = uploadable.find((item) => item.id === uploadPackageId) ?? uploadable[0] ?? null;
  const participants = demo.snapshot.participants;
  const draftMemberValue =
    draftMember ||
    participants.find((item) => item.state === 'not_checked_in')?.memberId ||
    participants[0]?.memberId ||
    '';

  const submitIssue = () => {
    const device = deviceId.trim();
    issue.mutate(
      { deviceId: device, operationKey: issueKey.next({ deviceId: device, sessionId: session.sessionId }) },
      {
        onSuccess: (receipt) => {
          issueKey.reset();
          setIssued({ packageId: receipt.package.id, token: receipt.packageToken });
          setTokens((current) => ({ ...current, [receipt.package.id]: receipt.packageToken }));
        },
      },
    );
  };

  const submitRevoke = () => {
    if (!revokeTarget) return;
    const reason = revokeReason.trim();
    revoke.mutate(
      {
        packageId: revokeTarget.id,
        reason,
        operationKey: revokeKey.next({ packageId: revokeTarget.id, reason }),
      },
      {
        onSuccess: (result) => {
          revokeKey.reset();
          setRevokeConfirm(false);
          setRevokeTarget(null);
          setRevokeReason('');
          setIssued((current) => current?.packageId === result.id ? null : current);
          setTokens((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== result.id)));
        },
      },
    );
  };

  const fillDraft = async () => {
    if (!uploadPackage?.token || !draftMemberValue) return;
    setFilling(true);
    try {
      const next = await buildDemoOfflineDraft(
        {
          id: uploadPackage.id,
          nextExpectedSequence: uploadPackage.nextExpectedSequence,
          packageToken: uploadPackage.token,
        },
        draftMemberValue,
        uploadAction,
      );
      setSequence(String(next.sequence));
      setPriorHash(next.priorHash);
      setEventKey(next.eventKey);
      setDeviceTime(toDateTimeLocal(next.deviceTime));
      setMemberCredential(next.memberCredential);
      setSignature(next.signature);
      setDraft(next);
    } catch {
      toast.error('演示数据生成失败', '请重试，或手动填写上传内容。');
    } finally {
      setFilling(false);
    }
  };

  // 没手改过时，序号跟着离线包的「下一序号」走。
  const sequenceValue = sequence ?? (uploadPackage ? String(uploadPackage.nextExpectedSequence) : '');
  const sequenceNumber = Number(sequenceValue);
  // 演示签名绑定了全部字段（设备时间精确到毫秒）；任何一栏被改动后签名不再匹配。
  const draftIntact =
    draft !== null &&
    sequenceValue === String(draft.sequence) &&
    priorHash.trim() === draft.priorHash &&
    eventKey.trim() === draft.eventKey &&
    deviceTime === toDateTimeLocal(draft.deviceTime) &&
    memberCredential.trim() === draft.memberCredential &&
    signature.trim() === draft.signature;
  const uploadReady =
    !!uploadPackage?.token &&
    Number.isSafeInteger(sequenceNumber) &&
    sequenceNumber >= 1 &&
    priorHash.trim() !== '' &&
    eventKey.trim() !== '' &&
    deviceTime !== '' &&
    memberCredential.trim() !== '' &&
    signature.trim() !== '' &&
    (draft === null || draftIntact);

  const submitUpload = () => {
    if (!uploadPackage?.token) return;
    upload.mutate(
      {
        packageId: uploadPackage.id,
        packageToken: uploadPackage.token,
        sequence: sequenceNumber,
        priorHash: priorHash.trim(),
        eventKey: eventKey.trim(),
        actionCode: uploadAction,
        deviceTime: draftIntact ? draft.deviceTime : fromDateTimeLocal(deviceTime),
        memberCredential: memberCredential.trim(),
        signature: signature.trim(),
        location: draftIntact ? draft.location : location.position,
      },
      {
        onSuccess: () => {
          setSequence('');
          setPriorHash('');
          setEventKey('');
          setMemberCredential('');
          setSignature('');
          setDraft(null);
        },
      },
    );
  };

  const runResolve = (item: AppManagedOfflineReviewItemDto, action: 'approve' | 'reject') => {
    const reason = reviewReason.trim();
    resolve.mutate(
      {
        reviewItemId: item.id,
        action,
        reason,
        operationKey: resolveKey.next({ id: item.id, action, reason }),
      },
      {
        onSuccess: () => {
          resolveKey.reset();
          setReviewReason('');
          setRejectTarget(null);
        },
      },
    );
  };

  const reviewerName = (item: AppManagedOfflineReviewItemDto) =>
    participants.find((entry) => entry.participationIdentityId === item.participationIdentityId)?.name ??
    '队员信息暂不可用';

  return (
    <>
      <Card>
        <CardHeader title="签发离线包" subtitle="给现场没网的设备签发一份带名单与规则的离线包" />
        <Field
          className="mt-3"
          label="设备标识"
          htmlFor="offline-device"
          required
          hint="同一台设备同时只能有一个可用离线包"
        >
          <Input
            id="offline-device"
            value={deviceId}
            autoComplete="off"
            onChange={(event) => setDeviceId(event.target.value)}
            placeholder="例如：DEV-FRONT-01"
          />
        </Field>
        <Button
          className="mt-3"
          variant={packages.length === 0 ? 'primary' : 'secondary'}
          block
          loading={issue.isPending}
          disabled={!deviceId.trim()}
          onClick={submitIssue}
        >
          签发离线包
        </Button>
        {issued && (
          <div className="mt-3 rounded-control border border-hairline bg-surface-2 p-3">
            <p className="text-sm font-medium text-ink">离线包令牌</p>
            <p className="mt-1 text-sm text-ink-2">交给离线设备导入使用；页面关闭后无法再取回。</p>
            <code className="mt-2 block break-all text-xs text-ink-2 select-all">{issued.token}</code>
            <Button
              className="mt-2"
              size="sm"
              variant="secondary"
              icon={<Copy size={16} />}
              onClick={() => void copy(issued.token)}
            >
              {copied ? '已复制' : '复制令牌'}
            </Button>
          </div>
        )}
      </Card>

      <Card flush>
        <div className="p-4">
          <CardHeader title="本场次离线包" subtitle={demo.available ? `${packages.length} 个` : "本人签发"} />
        </div>
        {real && packageQuery.isError ? (
          <div className="border-t border-hairline px-4 py-4">
            <p className="text-sm text-danger-ink">离线包读取失败，请重试。</p>
            <Button className="mt-2" size="sm" variant="secondary" onClick={() => void packageQuery.refetch()}>
              重新读取
            </Button>
          </div>
        ) : real && packageQuery.isPending ? (
          <p className="border-t border-hairline px-4 py-4 text-sm text-ink-2">正在读取离线包…</p>
        ) : packages.length === 0 ? (
          <p className="border-t border-hairline px-4 py-4 text-sm text-ink-2">还没有离线包。</p>
        ) : (
          <List className="rounded-none border-0 border-t border-hairline">
            {packages.map((item) => (
              <div key={item.id} className="px-4 py-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-base font-medium text-ink">{item.deviceId}</p>
                    {real && (
                      <p className="mt-0.5 break-all text-xs text-ink-2">包编号 <span>{item.id}</span></p>
                    )}
                    <p className="mt-0.5 text-sm text-ink-2">
                      第 {item.packageVersion} 版 · 下一序号 {item.nextExpectedSequence} · 上传截止{' '}
                      {fmtDateTimeShort(item.uploadUntil)}
                    </p>
                  </div>
                  <StatusBadge tone={toneOf(PACKAGE_STATUS, item.statusCode)}>
                    {labelOf(PACKAGE_STATUS, item.statusCode)}
                  </StatusBadge>
                </div>
                {(item.statusCode === 'active' || item.statusCode === 'review_required') && (
                  <Button
                    className="mt-2"
                    size="sm"
                    variant="danger"
                    onClick={() => {
                      setRevokeTarget(item);
                      setRevokeReason('');
                    }}
                  >
                    作废
                  </Button>
                )}
              </div>
            ))}
          </List>
        )}
        {real && packageQuery.hasNextPage && !packageQuery.isError && (
          <div className="px-4 pb-3">
            <Button variant="secondary" size="sm" loading={packageQuery.isFetchingNextPage}
              onClick={() => void packageQuery.fetchNextPage()}>
              加载更多离线包
            </Button>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="上传离线事件" subtitle="离线设备恢复联网后，把攒下的打卡事件按顺序传回来" />
        {uploadable.length === 0 ? (
          <p className="mt-3 text-sm text-ink-2">
            {packages.some((item) => item.statusCode === 'active' || item.statusCode === 'review_required')
              ? '重新打开页面后可以查看和作废原包。上传事件所需的令牌只在签发时交付。'
              : '没有可上传的离线包：先签发一个，或等待复核的离线包处理完。'}
          </p>
        ) : (
          <>
            <Field className="mt-3" label="离线包" htmlFor="upload-package" required>
              <Select
                id="upload-package"
                value={uploadPackage?.id ?? ''}
                onChange={(event) => setUploadPackageId(event.target.value)}
              >
                {uploadable.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.deviceId}（第 {item.packageVersion} 版）
                  </option>
                ))}
              </Select>
            </Field>
            <Segmented
              className="mt-3"
              ariaLabel="离线事件动作"
              options={ACTION_OPTIONS}
              value={uploadAction}
              onChange={setUploadAction}
            />
            {demo.available && (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <Field className="min-w-[160px] flex-1" label="演示队员" htmlFor="draft-member">
                  <Select
                    id="draft-member"
                    value={draftMemberValue}
                    onChange={(event) => setDraftMember(event.target.value)}
                  >
                    {participants.map((item) => (
                      <option key={item.participationIdentityId} value={item.memberId}>
                        {item.name}（{labelOf(PARTICIPANT_STATE, item.state)}）
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button variant="secondary" loading={filling} onClick={() => void fillDraft()}>
                  填入演示数据
                </Button>
              </div>
            )}
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Field label="序号" htmlFor="upload-sequence" required>
                <Input
                  id="upload-sequence"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  value={sequenceValue}
                  onChange={(event) => setSequence(event.target.value)}
                />
              </Field>
              <Field label="设备时间" htmlFor="upload-device-time" required>
                <Input
                  id="upload-device-time"
                  type="datetime-local"
                  step={1}
                  value={deviceTime}
                  onChange={(event) => setDeviceTime(event.target.value)}
                />
              </Field>
            </div>
            <Field className="mt-3" label="事件键" htmlFor="upload-event-key" required>
              <Input
                id="upload-event-key"
                value={eventKey}
                autoComplete="off"
                onChange={(event) => setEventKey(event.target.value)}
              />
            </Field>
            <Field className="mt-3" label="前序哈希" htmlFor="upload-prior-hash" required>
              <Input
                id="upload-prior-hash"
                value={priorHash}
                autoComplete="off"
                onChange={(event) => setPriorHash(event.target.value)}
              />
            </Field>
            <Field className="mt-3" label="队员签到二维码" htmlFor="upload-member-credential" required>
              <Textarea
                id="upload-member-credential"
                rows={2}
                value={memberCredential}
                onChange={(event) => setMemberCredential(event.target.value)}
              />
            </Field>
            <Field className="mt-3" label="签名" htmlFor="upload-signature" required>
              <Input
                id="upload-signature"
                value={signature}
                autoComplete="off"
                onChange={(event) => setSignature(event.target.value)}
              />
            </Field>
            <Button
              className="mt-3"
              variant="secondary"
              block
              loading={upload.isPending}
              disabled={!uploadReady}
              onClick={submitUpload}
            >
              上传离线事件
            </Button>
            {draft && !draftIntact && (
              <p className="mt-2 text-sm text-warn">上传内容已改动，演示签名不再匹配。请重新填入演示数据。</p>
            )}
            {draft && draftIntact && (
              <p className="mt-2 text-sm text-ink-3">
                演示数据：设备时间按签名原文 {draft.deviceTime} 提交。
              </p>
            )}
            {upload.data && <ReceiptLine receipt={upload.data} />}
            <p className="mt-2 text-sm text-ink-3">有异常的事件不会直接入账，会转入下面的离线复核。</p>
          </>
        )}
      </Card>

      <Card id="offline-review" tabIndex={-1} className="scroll-mt-16">
        <CardHeader title="离线复核" subtitle="批准后按上传时的设备时间与定位补记打卡" />
        <HeroFigure
          className="mt-3"
          label={labelOf(REVIEW_STATUS, reviewStatus)}
          value={review.data?.pages[0]?.total ?? 0}
          unit="条"
        />
        <Segmented
          className="mt-3"
          ariaLabel="复核状态"
          options={REVIEW_FILTERS}
          value={reviewStatus}
          onChange={setReviewStatus}
        />
        <Field
          className="mt-3"
          label="复核意见"
          htmlFor="review-reason"
          required
          hint="批准或拒绝时都会记入操作记录"
        >
          <Textarea
            id="review-reason"
            rows={2}
            value={reviewReason}
            onChange={(event) => setReviewReason(event.target.value)}
            placeholder="例如：现场确认队员在场，设备时间偏差已知"
          />
        </Field>
        <div className="mt-3">
          <PageState
            loading={review.isPending}
            error={review.error}
            empty={reviewRows.length === 0}
            onRetry={() => void review.refetch()}
            skeleton={<SkeletonList rows={2} />}
            emptyState={
              <EmptyState title="没有需要处理的复核项" description="离线事件上传正常时不会产生复核项。" />
            }
          >
            <List>
              {reviewRows.map((item) => (
                <div key={item.id} className="px-4 py-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-base font-medium text-ink">
                        {reviewerName(item)}
                        {item.actionCode ? ` · ${labelOf(PUNCH_EVENT_TYPE, item.actionCode)}` : ''}
                      </p>
                      <p className="mt-0.5 text-sm text-ink-2">
                        {labelOf(OFFLINE_ANOMALY, item.anomalyCode)} · 序号 {item.sequence} · 设备时间{' '}
                        {fmtDateTimeShort(item.deviceTime)}
                      </p>
                    </div>
                    <StatusBadge tone={toneOf(REVIEW_STATUS, item.statusCode)}>
                      {labelOf(REVIEW_STATUS, item.statusCode)}
                    </StatusBadge>
                  </div>
                  {item.statusCode === 'pending' && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {item.approvalPolicyCode === 'approvable' ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={resolve.isPending}
                          disabled={!reviewReason.trim()}
                          onClick={() => runResolve(item, 'approve')}
                        >
                          批准并补记
                        </Button>
                      ) : (
                        <span className="text-sm text-ink-3">这类异常只能拒绝</span>
                      )}
                      <Button
                        size="sm"
                        variant="danger"
                        loading={resolve.isPending}
                        disabled={!reviewReason.trim()}
                        onClick={() => setRejectTarget(item)}
                      >
                        拒绝
                      </Button>
                    </div>
                  )}
                  {item.reviewReason && (
                    <p className="mt-2 text-sm text-ink-2">复核意见：{item.reviewReason}</p>
                  )}
                </div>
              ))}
            </List>
            <LoadMore
              loading={review.isFetchingNextPage}
              hasMore={!!review.hasNextPage}
              onClick={() => void review.fetchNextPage()}
            />
          </PageState>
        </div>
      </Card>

      <Sheet
        open={revokeTarget !== null}
        onClose={() => setRevokeTarget(null)}
        title="作废离线包"
        description="作废后这个离线包上传的事件不再入账，已经入账的打卡不受影响。"
        footer={
          <div className="flex gap-2">
            <Button variant="ghost" block onClick={() => setRevokeTarget(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              block
              disabled={!revokeReason.trim()}
              onClick={() => setRevokeConfirm(true)}
            >
              作废离线包
            </Button>
          </div>
        }
      >
        <Field label="作废原因" htmlFor="package-revoke-reason" required hint="会记入操作记录">
          <Textarea
            id="package-revoke-reason"
            rows={3}
            value={revokeReason}
            onChange={(event) => setRevokeReason(event.target.value)}
            placeholder="例如：设备遗失"
          />
        </Field>
      </Sheet>

      <ConfirmDialog
        open={revokeConfirm}
        title="确认作废离线包"
        description={`设备 ${revokeTarget?.deviceId ?? ''} 的离线包将不能再上传事件。`}
        confirmLabel="确认作废"
        danger
        loading={revoke.isPending}
        onConfirm={submitRevoke}
        onCancel={() => setRevokeConfirm(false)}
      />

      <ConfirmDialog
        open={rejectTarget !== null}
        title="拒绝这条离线事件"
        description="拒绝后这条事件不会入账。离线包还在待复核状态时会被一并作废。"
        confirmLabel="确认拒绝"
        danger
        loading={resolve.isPending}
        onConfirm={() => rejectTarget && runResolve(rejectTarget, 'reject')}
        onCancel={() => setRejectTarget(null)}
      />
    </>
  );
}

// ───────────────────────── 导入 ─────────────────────────

function ImportTab({
  activityId,
  session,
  sessions,
  demo,
}: TabProps & { sessions: AppManagedOnsiteSessionDto[] }) {
  const create = useCreateImportPreview(activityId, session.sessionId);
  const execute = useExecuteImportPreview(activityId);
  const createKey = useIntentKey();
  const executeKey = useIntentKey();
  const recovery = useImportScope(activityId, session.sessionId);
  const [file, setFile] = useState<File | null>(null);
  const [reason, setReason] = useState('');
  const inputRevision = useRef(0);
  const [selection, setSelection] = useState<{ jobId: string; inputRevision: number } | null>(null);
  const [needsPreview, setNeedsPreview] = useState(false);
  const [executed, setExecuted] = useState<string[]>([]);
  const [receipt, setReceipt] = useState<AppManagedOnsiteBatchJobReceiptDto | null>(null);
  const [checking, setChecking] = useState(false);
  const [lookupMessage, setLookupMessage] = useState('');
  const submitting = useRef(false);
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const pendingImport = recovery.pending?.kind === 'import' ? recovery.pending : null;
  const pendingPreviewKey = recovery.latest?.pendingPreviewKey;
  const previewId = pendingPreviewKey ? null : selection?.jobId ??
    (needsPreview ? null : pendingImport?.importPreviewId ?? recovery.latest?.previewId ?? null);
  const knownJob = recovery.latest?.jobId;
  const outcome = useImportJob(activityId, recovery.scope, knownJob);
  const preview = useImportPreview(activityId, previewId);
  const data = preview.data;
  const participants = demo.snapshot.participants;
  const busy = create.isPending || execute.isPending || checking;
  const inputsLocked = busy || recovery.pending !== null || !!pendingPreviewKey;
  const locked = inputsLocked || !recovery.ready;

  const invalidatePreview = () => {
    inputRevision.current += 1;
    if (previewId !== null) {
      setNeedsPreview(true);
      if (recovery.scope) void discardImportPreview(recovery.scope, previewId).catch(() => {
        if (active.current) setLookupMessage('上次预览暂不能清除，请重新打开页面核对。');
      });
    }
    setSelection(null);
    setReceipt(null);
  };

  const pickFile = (next: File) => {
    if (inputsLocked) return;
    invalidatePreview();
    setFile(next);
  };

  const changeReason = (next: string) => {
    if (inputsLocked) return;
    if (next.trim() !== reason.trim()) invalidatePreview();
    setReason(next);
  };

  const submitPreview = async () => {
    const trimmed = reason.trim();
    if (!file || !trimmed || locked || submitting.current) return;
    const submittedRevision = inputRevision.current;
    const version = authBridge.getIdentityVersion();
    const operationKey = createKey.next({ inputRevision: submittedRevision, sessionId: session.sessionId });
    const { scope } = recovery;
    let reserved = false;
    submitting.current = true;
    setLookupMessage('');
    try {
      if (scope) {
        reserved = await reserveImportPreview(scope, operationKey);
        if (!reserved) return;
        if (!active.current || authBridge.getIdentityVersion() !== version ||
            submittedRevision !== inputRevision.current) {
          await finishImportPreview(scope, operationKey);
          return;
        }
      }
      const result = await create.mutateAsync({ reason: trimmed, file, operationKey });
      if (authBridge.getIdentityVersion() !== version) return;
      if (reserved && ['pending', 'processing'].includes(result.statusCode)) return;
      if (reserved && !(await finishImportPreview(scope, operationKey, result.jobId))) return;
      if (!active.current || authBridge.getIdentityVersion() !== version) return;
      createKey.reset();
      setSelection({ jobId: result.jobId, inputRevision: submittedRevision });
      setNeedsPreview(false);
      setReceipt(null);
      setLookupMessage('');
    } catch (error) {
      const path = `/api/app/v1/my/managed-activities/${activityId}/onsite/sessions/${session.sessionId}/import-previews`;
      if (reserved && isApiError(error) && error.path === path && error.method === 'POST' &&
          typeof error.data === 'object' && error.data !== null && 'code' in error.data &&
          error.data.code === error.code && error.code === 40000 && error.status === 400) {
        await finishImportPreview(scope, operationKey).catch(() => {});
        createKey.reset();
      }
      if (active.current && !isApiError(error)) setLookupMessage('浏览器暂时无法保存预览，请重新打开页面核对。');
    } finally {
      submitting.current = false;
    }
  };

  const lookupPendingPreview = async () => {
    if (!pendingPreviewKey || !recovery.scope || busy || submitting.current) return;
    const { scope } = recovery;
    const version = authBridge.getIdentityVersion();
    const current = () => active.current && authBridge.getIdentityVersion() === version;
    submitting.current = true;
    setChecking(true);
    setLookupMessage('');
    try {
      const { data: result } = await api.app.AppManagedActivityOnsiteOperationsControllerLookupImportPreview(
        activityId, session.sessionId, { operationKey: pendingPreviewKey },
      );
      if (!current()) return;
      if (result.status === 'unknown') {
        setLookupMessage('暂时无法确认服务器是否收到这次预览，请稍后再查。');
      } else if (result.jobStatus === 'pending' || result.jobStatus === 'processing') {
        setLookupMessage('已找到这次预览，服务器尚未返回处理结果，请稍后再查。');
      } else if (result.previewId && result.jobStatus &&
          await finishImportPreview(scope, pendingPreviewKey, result.previewId) && current()) {
        createKey.reset();
        setSelection(null);
        setNeedsPreview(false);
        setReceipt(null);
        setLookupMessage('已找到这次预览。请核对下面的结果。');
      }
    } catch {
      if (current()) setLookupMessage('暂时无法读取这次预览，请稍后再查。');
    } finally {
      submitting.current = false;
      if (current()) setChecking(false);
    }
  };

  const fillSample = () => {
    const csv = buildDemoImportCsv(participants);
    if (csv.split('\n').length < 2) {
      toast.info('本场次没有未签到的队员', '示例文件里只有表头，换一个场次或先让队员签退。');
      return;
    }
    pickFile(new File([csv], 'attendance-import-demo.csv', { type: 'text/csv' }));
  };

  const isExecuted = !!data && (
    (recovery.latest?.previewId === data.jobId && !!knownJob) ||
    executed.includes(data.jobId) ||
    (demo.snapshot.previews.find((item) => item.jobId === data.jobId)?.executed ?? false)
  );
  const canExecute = !!data &&
    data.jobId === previewId &&
    data.statusCode === 'succeeded' &&
    data.parserVersion === IMPORT_PARSER_VERSION &&
    !isExecuted;

  const completeImport = async (scope: string, trackedPreview: string, jobId: string, operationKey: string) => {
    if (!(await rememberImportJob(scope, trackedPreview, jobId, operationKey))) return false;
    await releaseOnsiteWrite(scope, operationKey);
    return true;
  };

  const lookupPendingImport = async () => {
    if (!pendingImport?.importPreviewId || !recovery.scope || busy || submitting.current) return;
    const trackedPreview = pendingImport.importPreviewId;
    const { scope } = recovery;
    const version = authBridge.getIdentityVersion();
    submitting.current = true;
    setChecking(true);
    setLookupMessage('');
    try {
      const current = () => active.current && authBridge.getIdentityVersion() === version;
      const result = await findImportJob(activityId, trackedPreview);
      if (!current()) return;
      if (result.kind === 'found') {
        if (await completeImport(scope, trackedPreview, result.job.jobId, pendingImport.operationKey) && current()) {
          setLookupMessage('已找到同一预览的导入批次，请查看导入结果。');
        }
      } else {
        setLookupMessage(result.kind === 'ambiguous'
          ? '同一预览已有多个导入批次，需由活动负责人核对。'
          : '暂时查不到与本次预览对应的导入批次，请稍后再次核对。');
      }
    } catch {
      if (active.current) setLookupMessage('暂时无法读取导入批次，请稍后再查。');
    } finally {
      submitting.current = false;
      if (active.current) setChecking(false);
    }
  };

  const submitExecute = async () => {
    if (!data || !canExecute || locked || submitting.current || needsPreview ||
        (selection && selection.inputRevision !== inputRevision.current)) return;
    const operationKey = executeKey.next({ previewId: data.jobId });
    const payload = {
      previewId: data.jobId,
      fileDigest: data.fileDigest,
      parserVersion: IMPORT_PARSER_VERSION,
      previewHash: data.previewHash,
      operationKey,
    };
    const { scope } = recovery;
    const version = authBridge.getIdentityVersion();
    let reserved = false;
    submitting.current = true;
    setLookupMessage('');
    try {
      if (scope) {
        reserved = await reserveOnsiteWrite(scope, 'import', operationKey, payload, undefined, data.jobId);
        if (!reserved) return;
        const latest = readImportRecovery(scope);
        if (!active.current || authBridge.getIdentityVersion() !== version ||
            latest?.previewId !== data.jobId || latest.jobId) {
          await releaseOnsiteWrite(scope, operationKey);
          return;
        }
      }
      const result = await execute.mutateAsync(payload);
      if (reserved) await completeImport(scope, data.jobId, result.jobId, operationKey);
      if (!active.current || authBridge.getIdentityVersion() !== version) return;
      executeKey.reset();
      setExecuted((current) => [...current, data.jobId]);
      setReceipt(result);
    } catch (error) {
      const path = `/api/app/v1/my/managed-activities/${activityId}/onsite/import-previews/${data.jobId}/execute`;
      if (reserved && isApiError(error) && error.path === path && error.method === 'POST' &&
          typeof error.data === 'object' && error.data !== null && 'code' in error.data &&
          error.data.code === error.code && (
            (error.code === 40000 && error.status === 400) || (error.code === 22100 && error.status === 409)
          )) {
        await releaseOnsiteWrite(scope, operationKey).catch(() => {});
        if (active.current) invalidatePreview();
      } else if (active.current && !isApiError(error)) {
        setLookupMessage('本机操作状态暂时无法确认，请重新打开导入页核对。');
      }
    } finally {
      submitting.current = false;
    }
  };

  const displayedReceipt = outcome.data ?? receipt;
  const sessionLabel = (sessionId: string) => {
    const found = sessions.find((item) => item.sessionId === sessionId);
    return found ? found.name : '未知场次';
  };

  return (
    <>
      <Card>
        <CardHeader title="导入打卡" subtitle="先上传 CSV 生成预览，核对无误后再执行" />
        <div className="mt-3">
          <FilePicker
            accept=".csv,text/csv"
            onPick={pickFile}
            disabled={inputsLocked}
            label={file ? file.name : '选择 CSV 文件'}
          />
          <p className="mt-1 break-all text-xs text-ink-3">
            表头：participationIdentityId,actionCode,occurredAt,longitude,latitude,accuracy
          </p>
        </div>
        {demo.available && (
          <Button className="mt-2" size="sm" variant="ghost" onClick={fillSample} disabled={inputsLocked}>
            填入示例 CSV（本场次未签到的队员）
          </Button>
        )}
        <Field className="mt-3" label="导入原因" htmlFor="import-reason" required>
          <Textarea
            id="import-reason"
            rows={2}
            value={reason}
            onChange={(event) => changeReason(event.target.value)}
            disabled={inputsLocked}
            placeholder="例如：补录纸质签到表"
          />
        </Field>
        <Button
          className="mt-3"
          variant={canExecute ? 'secondary' : 'primary'}
          block
          loading={create.isPending}
          disabled={!file || !reason.trim() || locked}
          onClick={() => void submitPreview()}
        >
          生成预览
        </Button>
        {needsPreview && <p role="status" className="mt-2 text-sm text-ink-2">文件或导入原因已更改，请重新生成预览。</p>}
      </Card>

      {pendingPreviewKey && (
        <Card className="space-y-2">
          <CardHeader title="上次生成预览待核对" />
          <p className="text-sm text-ink-2">请查询这次上传的结果，再核对导入内容。</p>
          <Button variant="secondary" loading={checking} disabled={busy} onClick={() => void lookupPendingPreview()}>
            核对上次预览
          </Button>
        </Card>
      )}
      {pendingImport && (
        <Card className="space-y-2">
          <CardHeader title="上次导入待核对" />
          <p className="text-sm text-ink-2">请先读取这次的处理结果，避免重复导入。</p>
          <Button variant="secondary" loading={checking} disabled={busy} onClick={() => void lookupPendingImport()}>
            核对上次导入
          </Button>
        </Card>
      )}
      {!recovery.ready && (
        <p role="status" className="text-sm text-ink-2">暂时不能核对本机导入状态。若按钮持续不可用，请刷新页面或更换浏览器。</p>
      )}
      {lookupMessage && <p role="status" className="text-sm text-ink-2">{lookupMessage}</p>}
      {recovery.pending && !pendingImport && (
        <p role="status" className="text-sm text-ink-2">本场次还有其他现场操作待核对，处理后可继续导入。</p>
      )}

      {previewId && (
        <Card>
          <CardHeader title="导入预览" />
          {preview.isError ? (
            <ErrorState
              title="预览读取失败"
              error={preview.error}
              onRetry={() => void preview.refetch()}
              className="py-6"
            />
          ) : !data ? (
            <Skeleton className="mt-3 h-24 w-full" />
          ) : (
            <>
              <HeroFigure
                className="mt-3"
                label="预览行数"
                value={data.total}
                unit="行"
                caption={`合格 ${data.succeeded} 行，不合格 ${data.failed} 行`}
                action={
                  <StatusBadge tone={toneOf(PREVIEW_STATUS, data.statusCode)}>
                    {labelOf(PREVIEW_STATUS, data.statusCode)}
                  </StatusBadge>
                }
              />
              <Meter
                className="mt-3"
                value={data.succeeded}
                max={Math.max(data.total, 1)}
                tone={data.failed > 0 ? 'warn' : 'ok'}
                label="合格行"
                valueLabel={`${data.succeeded}/${data.total}`}
              />
              <List className="mt-3">
                {data.items.items.map((item) => (
                  <ListRow
                    key={item.line}
                    title={`第 ${item.line} 行`}
                    subtitle={
                      asText(item.safeMessage) ??
                      (item.statusCode === 'succeeded' ? '符合导入条件' : '不符合导入条件')
                    }
                    meta={
                      <StatusBadge tone={toneOf(ROW_STATUS, item.statusCode)}>
                        {labelOf(ROW_STATUS, item.statusCode)}
                      </StatusBadge>
                    }
                  />
                ))}
              </List>
              {data.items.total > data.items.items.length && (
                <p className="mt-2 text-sm text-ink-3">
                  只显示前 {data.items.items.length} 行，共 {data.items.total} 行。
                </p>
              )}
              {isExecuted ? (
                <p className="mt-3 text-sm text-ink-2">这份预览已提交导入，请查看批次结果。</p>
              ) : canExecute ? (
                <Button className="mt-3" block loading={execute.isPending} disabled={locked} onClick={() => void submitExecute()}>
                  执行导入
                </Button>
              ) : (
                <p className="mt-3 text-sm text-ink-2">
                  {data.statusCode === 'failed' && data.total === 0 && data.items.total === 0
                    ? '这次预览没有完成。请重新选择 CSV 文件，再生成预览。'
                    : '有不合格的行，预览不能执行。请修正文件后重新生成预览。'}
                </p>
              )}
            </>
          )}
        </Card>
      )}

      {knownJob && !displayedReceipt && (
        <Card>
          <CardHeader title="导入结果" />
          {outcome.isError ? (
            <ErrorState title="导入批次暂时读不到" error={outcome.error} onRetry={() => void outcome.refetch()} />
          ) : <Skeleton className="mt-3 h-12 w-full" />}
        </Card>
      )}
      {displayedReceipt && (
        <Card>
          <CardHeader
            title="导入结果"

            action={
              <StatusBadge tone={toneOf(BATCH_JOB_STATUS, displayedReceipt.statusCode)}>
                {labelOf(BATCH_JOB_STATUS, displayedReceipt.statusCode)}
              </StatusBadge>
            }
          />
          <KeyValue
            className="mt-2"
            items={[
              { label: '成功', value: displayedReceipt.succeeded },
              { label: '失败', value: displayedReceipt.failed },
              { label: '跳过', value: displayedReceipt.skipped },
            ]}
          />
          <JobFailureList kind="import_execute" jobId={displayedReceipt.jobId} failed={displayedReceipt.failed} />
        </Card>
      )}

      {demo.available && !file && !reason.trim() && demo.snapshot.previews.length > 0 && (
        <Card flush>
          <div className="p-4">
            <CardHeader title="已有预览" subtitle="演示库里已生成的导入预览" />
          </div>
          <List className="rounded-none border-0 border-t border-hairline">
            {demo.snapshot.previews.map((item, index) => (
              <ListRow
                key={item.jobId}
                onClick={busy ? undefined : () => {
                  setSelection({ jobId: item.jobId, inputRevision: inputRevision.current });
                  setNeedsPreview(false);
                  setReceipt(null);
                }}
                title={`导入预览 · 第 ${index + 1} 份`}
                subtitle={`${sessionLabel(item.sessionId)} · ${item.total} 行，${item.failed} 行不合格${item.executed ? ' · 已执行' : ''}`}
                meta={
                  <StatusBadge tone={toneOf(PREVIEW_STATUS, item.statusCode)}>
                    {labelOf(PREVIEW_STATUS, item.statusCode)}
                  </StatusBadge>
                }
              />
            ))}
          </List>
        </Card>
      )}
    </>
  );
}

// ───────────────────────── 页面 ─────────────────────────

export default function OnsitePage() {
  const { activityId = '' } = useParams();
  const detailBack = useDetailBack(activityId);
  const preparing = useIsMutating({ mutationKey: onsiteKeys.preparationWrite(activityId) }) > 0;
  const accountId = useSession((state) => state.me?.userId ?? '');
  const memberId = useSession((state) => state.me?.memberId);
  const source = useSettings((state) => state.source);
  const activity = useOnsiteActivity(activityId);
  const listBack=useManagementReturn(activityId);
  const [params] = useSearchParams();
  const now = useNow(30_000).getTime();
  const [tab, setTab] = useState<TabKey>(() => {
    const target = params.get('tab');
    return target === 'proxy' ? 'proxy' : target === 'review' ? 'offline' : target === 'records' ? 'records' : 'qr';
  });
  const sessionsQuery = useOnsiteSessions(activityId, tab === 'qr');
  // 临时断网时保留其他分区的未提交表单，停止展示无法确认的现场状态。
  const retryable = isApiError(sessionsQuery.error) && sessionsQuery.error.isRetryable;
  const sessions = sessionsQuery.isError && !retryable ? EMPTY_SESSIONS : sessionsQuery.data ?? EMPTY_SESSIONS;
  const [pickedSessionId, setPickedSessionId] = useState(() => params.get('sessionId') ?? '');
  const [unknownSessions, setUnknownSessions] = useState<Record<string, boolean>>({});
  // 分区第一次打开后保持挂载：切走再回来，表单与预览、任务进度都还在。
  const [visited, setVisited] = useState<Partial<Record<TabKey, boolean>>>(() => ({ [tab]: true }));
  // 仅在首次进入时按窗口推荐场次，过点不能自动切换未提交的表单。
  const [enteredAt] = useState(now);
  const session = pickedSessionId ? sessions.find((item) => item.sessionId === pickedSessionId) : sessions.find((item) => Date.parse(item.checkInOpenAt) <= enteredAt && enteredAt <= Date.parse(item.checkOutCloseAt)) ?? sessions[0];
  const sessionId = session?.sessionId ?? '';
  // 沿用代签分区原有的名单查询。只打开打卡记录不会另取名单。
  const roster = useSessionRoster(activityId, sessionId, !!visited.proxy && !!session && !sessionsQuery.isError);
  const visibleRoster = visited.proxy && roster.isSuccess && !roster.isFetching && roster.isFetchedAfterMount
    ? flattenPages(roster.data.pages)
    : [];
  const demo = useDemoSnapshot(activityId, sessionId);
  const checking=(activity.data?.activity?.statusCode==='terminated'||activity.data?.activity?.statusCode==='completed'||Date.parse(activity.data?.activity?.endAt??'')<now);
  const reviewEntry = useRef(params.get('tab') === 'review');
  useEffect(() => {
    if (!reviewEntry.current || !sessionId || tab !== 'offline') return;
    const panel = document.getElementById('offline-review');
    if (!panel) return;
    // 只有从收尾页主动进入复核时才展开。普通进入时保持收起。
    const tools = panel.closest('details');
    if (tools) tools.open = true;
    reviewEntry.current = false;
    panel.focus();
    panel.scrollIntoView?.({ block:'start' });
  }, [sessionId, tab]);

  return (
    <div className="space-y-2 pb-8">
      <TopBar
        title={checking?'核对考勤':'现场签到'}
        subtitle={activity.data?.activity.title}
        back={listBack ?? detailBack ?? `/manage/activities/${activityId}${managedReturnSearch(params)}`}
      />

      <div className="animate-rise space-y-2">
        <div className="px-4">
          {sessionsQuery.isPending ? (
            <Skeleton className="h-11 w-full" />
          ) : sessionsQuery.isError ? (
            <ErrorState
              title="场次读取失败"
              error={sessionsQuery.error}
              onRetry={() => void sessionsQuery.refetch()}
              className="py-8"
            />
          ) : sessions.length === 0 ? (
            <EmptyState
              title="这个活动还没有场次"
              description="请联系活动负责人核对场次安排。"
              action={activity.data?.myResponsibility?.responsibilityType === 'owner' &&
                <ButtonLink to={`/manage/activities/${activityId}/setup`} variant="secondary">
                  去活动设置
                </ButtonLink>
              }
            />
          ) : (
            <>
              <Field label="场次" htmlFor="onsite-session">
                <Select
                  id="onsite-session"
                  disabled={preparing}
                  value={sessionId}
                  onChange={(event) => {
                    const id = event.target.value;
                    setPickedSessionId(id);
                    const next = sessions.find((item) => item.sessionId === id);
                    if (tab === 'qr' && next && Date.parse(next.checkOutCloseAt) < now) {
                      setTab('proxy');
                      setVisited((current) => ({ ...current, proxy: true }));
                    }
                  }}
                >
                  {!session && <option value="">场次已变更，请重新选择</option>}
                  {sessions.map((item) => (
                    <option key={item.sessionId} value={item.sessionId}>
                      {item.name}
                    </option>
                  ))}
                </Select>
              </Field>
              {session&&<p className="mt-1 break-words text-sm text-ink-2">{fmtRange(session.startAt,session.endAt)}</p>}
              {session && <SessionBrief session={session} activityStatus={activity.data?.activity.statusCode} />}
            </>
          )}
        </div>

        {session && (
          <div className={sessionsQuery.isError ? 'hidden' : 'contents'}>
            <Tabs
              className="flex-wrap justify-around overflow-visible [&>button]:min-w-11 [&>button]:px-1 [&>button]:text-sm"
              options={checking?TABS.map(opt=>opt.value==='proxy'?{...opt,label:'核对名单'}:opt):TABS}
              value={tab}
              onChange={(next) => {
                if (next === 'qr' && tab !== next) void sessionsQuery.refetch();
                setTab(next);
                setVisited((current) => (current[next] ? current : { ...current, [next]: true }));
              }}
              ariaLabel="现场签到分区"
            />
            <div className="space-y-4 px-4">
              {visited.qr && (
                <div key={`qr-${session.sessionId}`} className="space-y-4" hidden={tab !== 'qr'}>
                  {!sessionsQuery.isError && (
                    <QrTab
                      activityId={activityId}
                      session={session}
                      demo={demo}
                      visible={tab === 'qr'}
                      canManageAttendance={activity.isSuccess && activity.data.myResponsibility?.canManageAttendance === true}
                      fallbackActivityStatus={activity.data?.activity.statusCode}
                      activityEndAt={activity.data?.activity.endAt}
                    />
                  )}
                </div>
              )}
              {visited.records && (
                <div key={JSON.stringify(['records', source, accountId, memberId, authBridge.getIdentityVersion(), activityId, sessionId])} className="space-y-4" hidden={tab !== 'records'}>
                  {source === 'real' && accountId && (
                    <PunchCorrectionPanel roster={visibleRoster} activityId={activityId} sessionId={sessionId} accountId={accountId}
                      ended={(session.activityStatusCode ?? activity.data?.activity.statusCode) === 'terminated' ||
                        now < Date.parse(session.checkInOpenAt) || now > Date.parse(session.checkOutCloseAt) ||
                        (!!activity.data?.activity.endAt && now > Date.parse(activity.data.activity.endAt))} />
                  )}
                  <RecordsTab activityId={activityId} sessions={sessions} demo={demo} />
                </div>
              )}
              {visited.proxy && (
                <div key={`proxy-${session.sessionId}`} className="space-y-4" hidden={tab !== 'proxy'}>
                  <ProxyBulkTab
                    roster={roster}
                    key={JSON.stringify([source, accountId, memberId, authBridge.getIdentityVersion(), activityId, sessionId])}
                    activityId={activityId}
                    session={session}
                    demo={demo}
                    unknownOutcome={!!unknownSessions[session.sessionId]}
                    onUnknown={() => setUnknownSessions((current) => ({ ...current, [session.sessionId]: true }))}
                  />
                </div>
              )}
              {visited.offline && (
                <div key={`offline-${session.sessionId}`} className="space-y-4" hidden={tab !== 'offline'}>
                  <details className="space-y-4">
                    <summary className="cursor-pointer px-4 py-3 font-medium">离线应急工具（一般活动无需使用）</summary>
                    <OfflineTab activityId={activityId} session={session} demo={demo} />
                  </details>
                </div>
              )}
              {visited.import && (
                <div key={JSON.stringify(['import', source, accountId, memberId, authBridge.getIdentityVersion(), activityId, sessionId])} className="space-y-4" hidden={tab !== 'import'}>
                  <ImportTab activityId={activityId} session={session} sessions={sessions} demo={demo} />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
