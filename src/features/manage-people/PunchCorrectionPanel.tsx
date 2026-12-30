import { useIndependentOnsiteTargets } from './use-independent-onsite-targets';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { errorMessage, isApiError } from '@/api/errors';
import type { AppManagedCorrectionReceiptDto, AppManagedPunchEventDto, AppManagedSessionRosterItemDto } from '@/api/generated/app/types';
import { getSettings } from '@/api/settings';
import { withSignal } from '@/api/transport';
import { useSession } from '@/auth/session';
import { fmtDateTime } from '@/lib/format';
import { flattenPages, useInfiniteList } from '@/lib/query';
import {
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  List,
  ListRow,
  LoadMore,
  PageState,
  Sheet,
  StatusBadge,
  Textarea,
} from '@/ui';
import { onsiteKeys, useIntentKey, useOnsiteRefresh } from './onsite-api';
import {
  ONSITE_WRITE_CHANGED,
  onsiteWriteScope,
  onsiteStorageChanged,
  readOnsitePendingWrite,
  releaseOnsiteWrite,
  reserveOnsiteWrite,
  type OnsitePendingWrite,
} from './onsite-write-guard';

type Action = 'void' | 'replace';
const ACTION = { void: '作废', replace: '替代' };
const EVENT = { check_in: '签到', check_out: '签退', early_departure_close: '历史提前离场（本段零工时、零贡献）' };
const STATE = { active: '有效', voided: '已作废', replaced: '已替代' };
const UNKNOWN = '暂未查到已提交的处理结果，操作可能仍在处理中。请稍后再次核查，不要重复提交。';
const TIMEOUT_MS = 15_000;

function matchesCorrectionReceipt(
  data: AppManagedCorrectionReceiptDto | null | undefined,
  target: NonNullable<OnsitePendingWrite['correction']>,
) {
  return (
    data?.status === 'committed' &&
    data.actionCode === target.actionCode &&
    data.targetEventId === target.targetEventId &&
    !!data.eventId &&
    data.eventId !== target.targetEventId &&
    !!data.participationIdentityId &&
    !!data.occurredAt &&
    Number.isFinite(Date.parse(data.occurredAt))
  );
}

function rejected(error: unknown, activityId: string, target: NonNullable<OnsitePendingWrite['correction']>) {
  if (
    !isApiError(error) ||
    error.method !== 'POST' ||
    error.path !==
      `/api/app/v1/my/managed-activities/${activityId}/onsite/punch-events/${target.targetEventId}/${target.actionCode}`
  )
    return false;
  const body = error.data as { code?: number } | null | undefined;
  const safe = new Map([
    [40000, 400],
    [30100, 403],
    [40300, 403],
    [20030, 409],
    [22096, 409],
  ]);
  return body?.code === error.code && safe.get(error.code) === error.status;
}

export function PunchCorrectionPanel({
  activityId,
  sessionId,
  accountId,
  roster = [],
  ended = false,
}: {
  roster?: Pick<AppManagedSessionRosterItemDto, 'memberLabel' | 'participationIdentityId' | 'positionName'>[];
  ended?: boolean;
  activityId: string;
  sessionId: string;
  accountId: string;
}) {
  const [version] = useState(authBridge.getIdentityVersion);
  const [memberId] = useState(() => useSession.getState().me?.memberId);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const stillCurrent = () =>
    mounted.current &&
    useSession.getState().me?.userId === accountId &&
    useSession.getState().me?.memberId === memberId &&
    authBridge.getIdentityVersion() === version &&
    getSettings().source === 'real';
  const events = useInfiniteList(
    [...onsiteKeys.activity(activityId), 'punch-events', sessionId, accountId, memberId, version],
    async (page) => {
      if (!stillCurrent()) throw new Error('登录状态已变更，请重新进入。');
      return api.app
        .AppManagedPunchReviewControllerList(activityId, sessionId, { page, pageSize: 50 })
        .then(({ data }) => data);
    },
  );
  const rows = flattenPages(events.data?.pages);
  const refresh = useOnsiteRefresh(activityId);
  const key = useIntentKey();
  const [guard, setGuard] = useState<{ scope: string; pending: OnsitePendingWrite | null }>();
  const [guardError, setGuardError] = useState(false);
  const [selected, setSelected] = useState('');
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [message, setMessage] = useState('');
  const pendingCorrection = guard?.pending?.kind === 'correction' ? guard.pending : null;
  const positions = new Map<string, string>();
  for (const item of roster) {
    if (!item.participationIdentityId) continue;
    const key = JSON.stringify([item.participationIdentityId, item.memberLabel]);
    const position = item.positionName?.trim() ?? '';
    positions.set(key, positions.has(key) && positions.get(key) !== position ? '' : position);
  }
  const labels = new Map<string, string>();
  const groups = new Map<string, AppManagedPunchEventDto[]>();
  for (const row of rows) {
    const position = positions.get(JSON.stringify([row.participationIdentityId, row.memberLabel]));
    labels.set(row.eventId, position ? `${row.memberLabel} · ${position}` : row.memberLabel);
    const key = JSON.stringify([row.memberLabel, row.eventType, fmtDateTime(row.occurredAt)]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const unclear = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const names = new Set(group.map(row => labels.get(row.eventId)));
    if (names.size !== group.length || names.has(group[0].memberLabel)) {
      for (const row of group) unclear.add(row.eventId);
    }
  }
  // 接口按事件发生时间倒序分页。末行所在的展示分钟可能还有未加载的同名记录。
  const last = rows.at(-1);
  const pendingMinute = events.hasNextPage && last ? fmtDateTime(last.occurredAt) : null;
  const ambiguous = (row: AppManagedPunchEventDto) =>
    unclear.has(row.eventId) || (pendingMinute !== null && fmtDateTime(row.occurredAt) === pendingMinute);
  const selection = (row: AppManagedPunchEventDto) =>
    JSON.stringify([row.eventId, row.participationIdentityId, labels.get(row.eventId), row.eventType, row.occurredAt]);
  const event = rows.find((row) => selection(row) === selected && !ambiguous(row));
  const independent = useIndependentOnsiteTargets(guard?.pending, rows.map(row => row.participationIdentityId));
  const editable =
    event?.state === 'active' && independent(event.participationIdentityId) && event.canCorrect === true && !events.error && !events.isFetching;

  useEffect(() => {
    let active = true;
    let scope = '';
    const update = () => {
      if (!active || !scope) return;
      try {
        setGuard({ scope, pending: readOnsitePendingWrite(scope) });
        setGuardError(false);
      } catch {
        setGuardError(true);
      }
    };
    const onStorage = (change: StorageEvent) => {
      if (onsiteStorageChanged(scope, change.key)) update();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(ONSITE_WRITE_CHANGED, update);
    void onsiteWriteScope('real', accountId, activityId, sessionId)
      .then((value) => {
        scope = value;
        update();
      })
      .catch(() => {
        if (active) setGuardError(true);
      });
    return () => {
      active = false;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(ONSITE_WRITE_CHANGED, update);
    };
  }, [accountId, activityId, sessionId]);

  const finish = async (scope: string, pending: OnsitePendingWrite, occurredAt: string) => {
    const released = await releaseOnsiteWrite(scope, pending.operationKey, { ...pending, stillCurrent });
    if (!released || !stillCurrent() || !pending.correction) return;
    key.reset();
    setSelected('');
    setConfirm(null);
    setReason('');
    setMessage(`已确认${ACTION[pending.correction.actionCode]}操作于 ${fmtDateTime(occurredAt)} 提交。`);
    refresh();
  };

  const lookup = async (scope: string, pending: OnsitePendingWrite) => {
    const target = pending.correction;
    if (pending.kind !== 'correction' || !target || !stillCurrent()) return;
    const { data } = await withSignal(AbortSignal.timeout(TIMEOUT_MS), () =>
      api.app.AppManagedPunchReviewControllerReceipt(activityId, sessionId, {
        ...target,
        operationKey: pending.operationKey,
      }),
    );
    if (!stillCurrent()) return;
    if (matchesCorrectionReceipt(data, target) && data.occurredAt) {
      await finish(scope, pending, data.occurredAt);
    } else {
      setMessage(UNKNOWN);
    }
  };

  const run = async (work: () => Promise<void>) => {
    if (running.current || !stillCurrent()) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      await work();
    } catch {
      if (stillCurrent()) {
        setConfirm(null);
        setMessage('暂时无法核对操作状态，请稍后再查原操作。请勿重复提交。');
      }
    } finally {
      running.current = false;
      if (stillCurrent()) setBusy(false);
    }
  };

  const submit = () => {
    if (ended && confirm === 'replace') return;
    const trimmed = reason.trim();
    if (
      !guard ||
      guardError ||
      !independent(event?.participationIdentityId ?? '') ||
      !confirm ||
      !event ||
      !editable ||
      !trimmed ||
      trimmed.length > 500
    )
      return;
    const scope = guard.scope;
    const target = { targetEventId: event.eventId, actionCode: confirm };
    void run(async () => {
      const body = { reason: trimmed, operationKey: key.next({ ...target, reason: trimmed }) };
      if (!(await reserveOnsiteWrite(scope, 'correction', body.operationKey, { ...body, participationIdentityId: event.participationIdentityId }, target))) {
        if (stillCurrent()) {
          setConfirm(null);
          setMessage('本场次已有待核对操作，请先查询处理结果。');
        }
        return;
      }
      const pending = readOnsitePendingWrite(scope);
      if (!pending || pending.operationKey !== body.operationKey) throw new Error('待核对操作已变化。');
      if (!stillCurrent()) {
        await releaseOnsiteWrite(scope, body.operationKey);
        return;
      }
      const write =
        confirm === 'void'
          ? api.app.AppManagedActivityOnsitePunchesControllerVoidEvent
          : api.app.AppManagedActivityOnsitePunchesControllerReplaceEvent;
      let occurredAt: string | undefined;
      try {
        const { data } = await withSignal(AbortSignal.timeout(TIMEOUT_MS), () =>
          write(activityId, event.eventId, body),
        );
        if (
          data?.eventTypeCode === confirm &&
          data.eventId &&
          data.eventId !== event.eventId &&
          Number.isFinite(Date.parse(data.occurredAt))
        )
          occurredAt = data.occurredAt;
      } catch (error) {
        if (stillCurrent() && rejected(error, activityId, target)) {
          await releaseOnsiteWrite(scope, pending.operationKey, { ...pending, stillCurrent });
          if (stillCurrent()) {
            setMessage(errorMessage(error));
            setConfirm(null);
            refresh();
          }
          return;
        }
      }
      if (!stillCurrent()) return;
      setConfirm(null);
      setSelected('');
      setReason('');
      if (occurredAt) await finish(scope, pending, occurredAt);
      else await lookup(scope, pending);
    });
  };

  const open = (row: AppManagedPunchEventDto) => {
    setSelected(selection(row));
    setReason('');
    setConfirm(null);
    setMessage('');
  };

  return (
    <Card>
      <CardHeader title="本场次考勤事件" subtitle="选择原始签到或签退事件。已入账工时请走工时更正流程。" />
      {message && (
        <p role="status" className="mt-2 text-sm text-ink">
          {message}
        </p>
      )}
      {guardError && (
        <p role="alert" className="mt-2 text-sm text-warn">
          无法读取操作状态，暂不能更正。
        </p>
      )}
      {guard?.pending && (
        <div className="mt-2 space-y-2">
          <p className="text-sm text-warn">{guard.pending.kind === 'early' ? '原提前离场操作待核对，仅可更正其他队员的记录。' : '本场次有操作待核对，暂不能再次更正。'}</p>
          {pendingCorrection ? (
            <Button
              size="sm"
              variant="secondary"
              loading={busy}
              disabled={guardError}
              onClick={() => void run(() => lookup(guard.scope, pendingCorrection))}
            >
              查询更正结果
            </Button>
          ) : (
            <p className="text-sm text-ink-2">请到「代签与批量」查询处理结果。</p>
          )}
        </div>
      )}
      {unclear.size > 0 && (
        <p role="status" className="mt-2 text-sm text-warn">
          有同名同时间的记录暂时无法区分。请在「代签与批量」或「核对名单」查看本场次岗位，再回到「打卡记录」。同岗或信息不足时不能更正。
        </p>
      )}
      <PageState
        loading={events.isPending}
        error={!events.data ? events.error : undefined}
        empty={!rows.length && !events.error}
        onRetry={() => void events.refetch()}
        emptyState={<EmptyState title="本场次没有考勤事件" />}
      >
        <List className="mt-3">
          {rows.map((row) => (
            <ListRow
              key={row.eventId}
              title={labels.get(row.eventId) ?? row.memberLabel}
              className="[&_.line-clamp-3]:line-clamp-none"
              subtitle={`${EVENT[row.eventType]} · ${fmtDateTime(row.occurredAt)}`}
              meta={<StatusBadge tone="neutral">{row.eventType === 'early_departure_close' && row.state === 'active' ? '历史记录' : STATE[row.state]}</StatusBadge>}
              trailing={
                row.state === 'active' &&
                row.canCorrect && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={
                      !guard || ambiguous(row) || !independent(row.participationIdentityId) || guardError || !!events.error || events.isFetching || busy
                    }
                    onClick={() => open(row)}
                  >
                    更正
                  </Button>
                )
              }
            />
          ))}
        </List>
        {pendingMinute !== null && !events.error && (
          <p role="status" className="mt-2 text-sm text-warn">
            {pendingMinute} 的记录还没核对完，请点「加载更多」后再更正。
          </p>
        )}
        {events.error ? (
          <ErrorState
            title="事件加载失败"
            error={events.error}
            onRetry={() => void (events.isFetchNextPageError ? events.fetchNextPage() : events.refetch())}
          />
        ) : (
          <LoadMore
            loading={events.isFetchingNextPage}
            hasMore={!!events.hasNextPage}
            onClick={() => void events.fetchNextPage()}
          />
        )}
      </PageState>
      {event && (
        <Sheet
          open={confirm === null}
          onClose={() => {
            if (!busy) setSelected('');
          }}
          title={`更正 · ${labels.get(event.eventId)}`}
          description={`${EVENT[event.eventType]} · ${fmtDateTime(event.occurredAt)}。${ended ? '当前不在本场次打卡时间内，错误记录可作废后核对。' : '替代使用服务器当前时间，不能指定时间。'}`}
          footer={
            <div className="flex gap-2">
              {!ended && <Button
                block
                variant="secondary"
                disabled={!editable || !reason.trim() || !guard || guardError || busy}
                onClick={() => setConfirm('replace')}
              >
                替代
              </Button>}
              <Button
                block
                variant="danger"
                disabled={!editable || !reason.trim() || !guard || guardError || busy}
                onClick={() => setConfirm('void')}
              >
                作废
              </Button>
            </div>
          }
        >
          <Field label="更正原因" htmlFor="real-correction-reason" required>
            <Textarea
              id="real-correction-reason"
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(change) => setReason(change.target.value)}
            />
          </Field>
          {message && (
            <p role="status" className="mt-2 text-sm text-warn">
              {message}
            </p>
          )}
        </Sheet>
      )}
      <ConfirmDialog
        open={!!confirm && !!event && !(ended && confirm === 'replace')}
        title={confirm ? `确认${ACTION[confirm]}原始事件` : '确认更正'}
        description={
          event && confirm
            ? `${labels.get(event.eventId)} · ${EVENT[event.eventType]} · ${fmtDateTime(event.occurredAt)}。${confirm === 'replace' ? '替代将使用服务器当前时间。' : '作废后原事件不再计入考勤。'} 原始事件将保留，操作会记入审计。`
            : ''
        }
        confirmLabel={confirm ? `确认${ACTION[confirm]}` : '确认'}
        danger={confirm === 'void'}
        loading={busy}
        onConfirm={submit}
        onCancel={() => {
          if (!busy) setConfirm(null);
        }}
      />
    </Card>
  );
}
