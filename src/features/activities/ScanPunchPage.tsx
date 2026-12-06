import { useCallback, useEffect, useState, type ReactNode } from 'react';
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
import { useSettings } from '@/api/settings';
import { fmtDateTime, fmtRange, fmtTime } from '@/lib/format';
import { useGeolocation, useNow, type GeoPosition } from '@/lib/hooks';
import { createOperationKey } from '@/lib/operation-key';
import { cn } from '@/lib/cn';
import { toast } from '@/ui/Toast';
import {
  Button,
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
import { describePunchError, type PunchErrorInfo } from './components/punch-errors';
import { activityListReturnPath } from './navigation';

interface ProbeResult {
  pending: boolean;
  error: unknown;
  state?: AppActivityPunchStateDto;
}

type PunchSession = Pick<AppActivityDetailSessionDto, 'id' | 'name' | 'startAt' | 'endAt' | 'locationText' | 'locationRequired'> & {
  checkOutOpenAt?: string;
  checkOutCloseAt?: string;
};

function attendanceLabel(state: AppActivityPunchStateDto | undefined): string {
  if (state?.isPresent) return '已签到';
  if (state?.attendanceStatus === 'checked_out') return '已签退';
  if (state?.attendanceStatus === 'early_departed') return '提前离场';
  if (state?.attendanceStatus === 'not_checked_in') return '未签到';
  return '当前未在场';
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
    onResult(session.id, { pending: query.isPending, error: query.error, state: query.data });
  }, [session.id, query.isPending, query.error, query.data, onResult]);
  return null;
}

function StepTitle({ index, children }: { index: number; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <span
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-xs font-semibold text-ink-2"
      >
        {index}
      </span>
      <h4 className="text-sm font-medium text-ink">{children}</h4>
    </div>
  );
}

function PunchPanel({
  activityId,
  session,
  state,
  isMock,
  terminated,
}: {
  activityId: string;
  session: PunchSession;
  state: AppActivityPunchStateDto;
  isMock: boolean;
  terminated: boolean;
}) {
  const queryClient = useQueryClient();
  const { checkIn, checkOut } = usePunch(activityId, session.id);
  const { state: geoState, position: geoPosition, error: geoError, request: requestGeo } = useGeolocation();
  const [demoPosition, setDemoPosition] = useState<GeoPosition | null>(null);
  const [qrToken, setQrToken] = useState<string | null>(null);
  const [eventKey, setEventKey] = useState(createOperationKey);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [receipt, setReceipt] = useState<AppActivityPunchReceiptDto | null>(null);
  const [failure, setFailure] = useState<PunchErrorInfo | null>(null);
  const now = useNow(1000).getTime();
  const locationRequired = state.locationRequired ?? session.locationRequired;
  const openAt = session.checkOutOpenAt ? Date.parse(session.checkOutOpenAt) : NaN;
  const closeAt = session.checkOutCloseAt ? Date.parse(session.checkOutCloseAt) : NaN;
  const minimumAt = state.checkOutAllowedAt ? Date.parse(state.checkOutAllowedAt) : NaN;
  const readyAt = Math.max(openAt, minimumAt);
  const terminatedBlocked = terminated && (!state.isPresent || !Number.isFinite(readyAt) || !Number.isFinite(closeAt) || now < readyAt || now > closeAt);

  useEffect(() => {
    if (locationRequired) requestGeo();
  }, [requestGeo, locationRequired]);

  const position = geoPosition ?? demoPosition;
  const action = terminated ? 'check_out' : state.nextAllowedAction;
  const actionLabel = action === 'check_in' ? '签到' : '签退';
  const mutation = action === 'check_in' ? checkIn : checkOut;
  const locationMissing = locationRequired && !position;
  const canSubmit = !!qrToken && !locationMissing && !mutation.isPending && !terminatedBlocked;

  const refreshState = () =>
    void queryClient.invalidateQueries({ queryKey: activityKeys.punchState(activityId, session.id) });

  const onScan = (text: string) => {
    setScannerOpen(false);
    setQrToken(text);
    // 新的二维码 = 新的一次意图：换防重键。重试不改内容，沿用同一个键。
    setEventKey(createOperationKey());
    setFailure(null);
    setReceipt(null);
  };

  const fillDemoQr = async () => {
    setDemoBusy(true);
    try {
      const token = await readDemoQrToken(activityId, session.id, action);
      if (token) onScan(token);
      else toast.error('这个场次现在没有可用的演示二维码', '请换一个场次，或稍后再试。');
    } finally {
      setDemoBusy(false);
    }
  };

  const fillDemoGeo = async () => {
    const demo = await readDemoPosition();
    if (demo) setDemoPosition(demo);
  };

  const submit = () => {
    if (!qrToken || !canSubmit) return;
    setFailure(null);
    const body: AppActivityPunchDto = { qrToken, eventKey };
    if (locationRequired && position) {
      if (!Number.isFinite(position.longitude) || Math.abs(position.longitude) > 180 ||
          !Number.isFinite(position.latitude) || Math.abs(position.latitude) > 90 ||
          !Number.isFinite(position.accuracy) || position.accuracy < 0 || position.accuracy > 99999999.99) {
        toast.error('定位信息无效', '请重新定位后再试。');
        return;
      }
      body.longitude = Number(position.longitude.toFixed(7));
      body.latitude = Number(position.latitude.toFixed(7));
      body.accuracy = Number(position.accuracy.toFixed(2));
    }
    mutation.mutate(body, {
      onSuccess: (data) => {
        setReceipt(data);
        setQrToken(null);
        setEventKey(createOperationKey());
      },
      onError: (error) => {
        const info = describePunchError(error);
        setFailure(info);
        if (info.rescan || info.relocate) {
          // 换了二维码或换了坐标就是新的请求：换防重键。结果未知（网络失败）时不动，下一次重试沿用原键。
          if (info.rescan) setQrToken(null);
          setEventKey(createOperationKey());
        }
        if (info.refresh) refreshState();
      },
    });
  };

  return (
    <div className="space-y-3">
      <Card>
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-base font-medium text-ink">{session.name}</h3>
          <Tag>{locationRequired ? '需定位' : '无需定位'}</Tag>
        </div>
        <p className="mt-1.5 text-sm text-ink-2 tabular">{fmtRange(session.startAt, session.endAt)}</p>
        <p className="mt-1 text-sm text-ink-2">{session.locationText || '地点待定'}</p>
        <HeroFigure
          className="mt-4 border-t border-hairline pt-4"
          label="当前状态"
          value={attendanceLabel(state)}
          caption={
            state.isPresent
              ? `签到时间 ${fmtDateTime(state.checkInAt)}。${state.checkOutAllowedAt ? `最早可于 ${fmtTime(state.checkOutAllowedAt)} 签退，具体以场次考勤时间为准。` : '离开前请签退。'}`
              : state.attendanceStatus === 'checked_out'
                ? `签到时间 ${fmtDateTime(state.lastCheckInAt)}，签退时间 ${fmtDateTime(state.lastCheckOutAt)}。`
                : state.attendanceStatus === 'early_departed'
                  ? `签到时间 ${fmtDateTime(state.lastCheckInAt)}，离场时间 ${fmtDateTime(state.lastEndedAt)}。`
                : '到达现场后，扫描负责人展示的签到二维码。'
          }
        />
      </Card>

      {terminated && terminatedBlocked && <p role="status" className="text-sm text-ink-2">{!state.isPresent ? (state.attendanceStatus === 'checked_out' ? '已完成签退。' : '当前没有待签退记录。') : Number.isFinite(closeAt) && now > closeAt ? '签退时间已过，请联系负责人处理。' : Number.isFinite(readyAt) ? `最早可于 ${fmtDateTime(new Date(readyAt).toISOString())} 签退。` : '暂时无法确认签退时间，请稍后重试。'}</p>}

      {receipt && <PunchReceiptCard receipt={receipt} />}

      {failure && (
        <div role="alert" className="rounded-control bg-danger-tint px-3 py-2.5 text-sm text-danger-ink">
          <p className="font-medium">{failure.message}</p>
          <p className="mt-1">{failure.next}</p>
          <div className="mt-2 flex flex-wrap gap-2">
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
                onClick={() => setScannerOpen(true)}
                disabled={terminatedBlocked}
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

      <Card className="space-y-5">
        <div>
          <StepTitle index={1}>定位</StepTitle>
          <p className="mt-1.5 pl-7 text-sm text-ink-2">
            {position
              ? `已获取位置，精度约 ${Math.round(position.accuracy)} 米。`
              : geoState === 'locating'
                ? '正在获取位置…'
                : geoState === 'denied' || geoState === 'unavailable'
                  ? geoError
                  : locationRequired
                    ? '本场次要求定位签到。'
                    : '本场次不要求定位，可以跳过。'}
          </p>
          {locationRequired && (
            <div className="mt-2 flex flex-wrap gap-2 pl-7">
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
          <p className="mt-1.5 pl-7 text-sm text-ink-2">
            {qrToken ? `已识别${actionLabel}二维码。` : `请扫描现场负责人展示的${actionLabel}二维码。`}
          </p>
          <div className="mt-2 pl-7">
            <Button
              variant="secondary"
              size="sm"
              icon={<ScanLine size={15} />}
              onClick={() => setScannerOpen(true)}
              disabled={terminatedBlocked}
            >
              {qrToken ? '重新扫码' : `扫码${actionLabel}`}
            </Button>
          </div>
        </div>

        <div className="border-t border-hairline pt-4">
          <StepTitle index={3}>提交</StepTitle>
          <p className="mt-1.5 pl-7 text-sm text-ink-2">
            {locationMissing
              ? '先完成定位，再提交。'
              : qrToken
                ? `确认${actionLabel}后提交，提交成功会显示回执。`
                : '先扫码，再提交。'}
          </p>
          <Button
            variant="primary"
            block
            className="mt-3"
            loading={mutation.isPending}
            disabled={!canSubmit}
            onClick={submit}
          >
            提交{actionLabel}
          </Button>
        </div>
      </Card>

      <QrScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onResult={onScan}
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
    navigate(`/activities/${activityId}`, { replace: true, state: { activityListReturnTo: activityListReturnPath(location.state) } });
  };
  const source = useSettings((settings) => settings.source);
  const queryClient = useQueryClient();
  const detail = useActivityDetail(activityId);
  const gone = isApiError(detail.error) && detail.error.isNotFound;
  const terminated = useTerminatedCheckout(activityId, gone);
  const terminatedAvailable = gone && terminated.isSuccess && !terminated.isFetching && !terminated.isError;
  const activity = gone ? (terminatedAvailable ? terminated.data : undefined) : detail.isError ? undefined : detail.data;
  const sessions = activity?.sessions ?? [];
  const [probes, setProbes] = useState<Record<string, ProbeResult>>({});
  const [selected, setSelected] = useState<string | null>(null);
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
  const current = mySessions.find((session) => session.id === selected) ?? mySessions[0];
  const currentState = current ? probes[current.id]?.state : undefined;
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
            title="你没有这个活动的参与身份"
            description="报名通过后，才能在这里签到。"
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
                        onClick={() => setSelected(session.id)}
                        className={cn(
                          'flex w-full items-center justify-between gap-3 rounded-card border px-4 py-3 text-left transition-colors',
                          active ? 'border-ink bg-surface' : 'border-hairline bg-surface active:bg-surface-2',
                        )}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-base font-medium text-ink">
                            {session.name}
                          </span>
                          <span className="mt-0.5 block truncate text-sm text-ink-2 tabular">
                            {fmtRange(session.startAt, session.endAt)}
                          </span>
                        </span>
                        <Tag>{attendanceLabel(state)}</Tag>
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
                  terminated={terminatedAvailable}
                />
              </Section>
            )}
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
