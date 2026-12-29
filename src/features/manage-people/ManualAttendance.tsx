import { AttendanceFailure } from './AttendanceFailure';
import { useState } from 'react';
import { errorMessage } from '@/api/errors';
import type {
  AppManagedSessionRosterPageDto,
  ManualAttendanceDto,
  ManualAttendanceItemDto,
} from '@/api/generated/app/types';
import { fmtDateTime, fromDateTimeLocal, toDateTimeLocal } from '@/lib/format';
import { Button, Checkbox, Field, Input, Sheet, Textarea } from '@/ui';
import { useIntentKey, useRecordManualAttendance } from './onsite-api';

type Row = AppManagedSessionRosterPageDto['items'][number];
export type ManualTarget = { mode: 'paper' } | { mode: 'short'; row: Row; departure: string };
type Times = { arrival: string; leave: string };
const empty: Times = { arrival: '', leave: '' };
const maximum = 200;

function asIso(value: string) {
  try {
    return fromDateTimeLocal(value);
  } catch {
    return '';
  }
}

function validTimes(
  item: ManualAttendanceItemDto,
  start: string | undefined,
  deadline: string | undefined,
  short: boolean,
  lastArrival?: string,
) {
  const since = Date.parse(item.checkInAt);
  const until = Date.parse(item.checkOutAt);
  return (
    Number.isFinite(since) &&
    Number.isFinite(until) &&
    until > since &&
    until <= Date.parse(deadline ?? '') &&
    (short
      ? until - since < 30 * 60_000
      : since >= Date.parse(start ?? '') && since <= Date.parse(lastArrival ?? deadline ?? ''))
  );
}

function TimeFields({
  id,
  label,
  value,
  set,
  from,
  to,
  lastArrival,
}: {
  id: string;
  label: string;
  value: Times;
  set: (input: Times) => void;
  from?: string;
  to?: string;
  lastArrival?: string;
}) {
  return (
    <div className="min-w-0 space-y-2">
      {(['arrival', 'leave'] as const).map((key) => {
        const title = key === 'arrival' ? '到场时间' : '离开时间';
        const inputId = `paper-${id}-${key}`;
        return (
          <Field key={key} label={label + title} htmlFor={inputId}>
            <Input
              type="datetime-local"
              id={inputId}
              value={value[key]}
              min={toDateTimeLocal(from)}
              max={toDateTimeLocal(key === 'arrival' ? (lastArrival ?? to) : to)}
              onChange={(event) => set({ ...value, [key]: event.target.value })}
            />
          </Field>
        );
      })}
    </div>
  );
}

export function ManualAttendance({
  activityId,
  sessionId,
  page,
  target,
  refreshing,
  hidden,
  close,
  finish,
}: {
  activityId: string;
  sessionId: string;
  page: AppManagedSessionRosterPageDto;
  target: ManualTarget;
  refreshing: boolean;
  hidden?: boolean;
  close: () => void;
  finish: () => void;
}) {
  const save = useRecordManualAttendance(activityId, sessionId);
  const keys = useIntentKey(save.receipts?.pending);
  const [initial] = useState(page);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [common, setCommon] = useState(empty);
  const [edits, setEdits] = useState<Record<string, Times>>({});
  const [filter,setFilter]=useState('');
  const [selected, setSelected] = useState<string[]>([]);
  if (hidden) {
    return save.isError ? (
      <p role="alert" className="text-danger">
        {errorMessage(save.error)}
      </p>
    ) : null;
  }
  const lastArrival = initial.paperCheckInDeadline;
  const paper = target.mode === 'paper';
  const rows = initial.items.filter((row) => row.state === 'not_checked_in');
  const { attendanceStartAt: from, checkOutDeadline: to } = initial;
  const prepared = (id: string): ManualAttendanceItemDto => {
    const values = edits[id] ?? common;
    return { participationIdentityId: id, checkInAt: asIso(values.arrival), checkOutAt: asIso(values.leave) };
  };
  const items =
    target.mode === 'short'
      ? [
          {
            participationIdentityId: target.row.participationIdentityId,
            sourceCheckInEventId: target.row.openCheckInEventId ?? undefined,
            checkInAt: target.row.openCheckInAt ?? '',
            checkOutAt: target.departure,
          },
        ]
      : rows
          .filter((row) => selected.includes(row.participationIdentityId))
          .map((row) => prepared(row.participationIdentityId));
  const current = new Map(page.items.map((row) => [row.participationIdentityId, row]));
  const changed =
    !page.canPostEndCheckout ||
    from !== page.attendanceStartAt ||
    lastArrival !== page.paperCheckInDeadline ||
    to !== page.checkOutDeadline ||
    items.some((item) => {
      const row = current.get(item.participationIdentityId);
      return target.mode === 'paper'
        ? row?.state !== 'not_checked_in'
        : !row?.openCheckInEventId ||
            row.openCheckInEventId !== target.row.openCheckInEventId ||
            row.openCheckInAt !== target.row.openCheckInAt;
    });
  const shortPaper =
    paper &&
    items.some((item) => {
      const elapsed = Date.parse(item.checkOutAt) - Date.parse(item.checkInAt);
      return elapsed > 0 && elapsed < 30 * 60_000;
    });
  const invalid =
    (shortPaper && items.length > 1) ||
    !items.length ||
    items.length > maximum ||
    !confirmed ||
    !reason.trim() ||
    changed ||
    refreshing ||
    items.some((item) => !validTimes(item, from, to, !paper, lastArrival));
  const reset = () => {
    setConfirmed(false);
    save.reset();
  };
  const choose = (next: string[]) => {
    reset();
    setSelected(next);
  };
  const submit = () => {
    if (invalid || save.isPending) return;
    const data: Omit<ManualAttendanceDto, 'operationKey'> = {
      mode: target.mode,
      items,
      reason: reason.trim(),
      confirmed: true,
    };
    save.mutate({ ...data, operationKey: keys.next([activityId, sessionId, data]) }, { onSuccess: finish });
  };
  return (
    <Sheet
      open
      title={paper ? '补录到场和离开（需纸质表）' : '转手工认定'}
      description="只记录实际时间。锁定考勤后，仍要由负责人认定时长和贡献分。"
      onClose={() => {
        if (!save.isPending) close();
      }}
      footer={
        <div className="grid w-full grid-cols-2 gap-3">
          <Button block variant="secondary" disabled={save.isPending} onClick={close}>
            取消
          </Button>
          <Button block variant="primary" loading={save.isPending} disabled={invalid} onClick={submit}>
            {paper ? `确认录入 ${items.length} 人` : '确认转手工认定'}
          </Button>
        </div>
      }
    >
      <fieldset disabled={save.isPending} className="min-w-0 space-y-4">
        {target.mode === 'short' ? (
          <div className="space-y-2">
            <p className="font-semibold">{target.row.memberLabel}</p>
            <p>
              签到 {fmtDateTime(target.row.openCheckInAt)}，离开 {fmtDateTime(target.departure)}。
            </p>
            <p>
              实际参加不足 30
              分钟。确认后，原签到记录会保留，普通签到会追加作废记录，更正过的签到沿用更正时间。这段时间需要手工认定，不会自动记零。
            </p>
          </div>
        ) : (
          <>
            <p>只勾选没有打卡、且已按纸质表核实到场和离开时间的人。未到或依据不足的不要勾选。每次最多 200 人。</p>
            <p className="text-sm text-ink-2">
              多人时间相同可先填在这里，再逐人调整。个人时间优先，不会被覆盖。
              {lastArrival && lastArrival !== to && (
                <>活动已提前终止，到场时间不能晚于 {fmtDateTime(lastArrival)}。</>
              )}
            </p>
            <TimeFields
              id="common"
              label="统一"
              value={common}
              from={from}
              to={to}
              lastArrival={lastArrival}
              set={(v) => {
                reset();
                setCommon(v);
              }}
            />
            <Input type="search" aria-label="搜索未打卡人员" value={filter} onChange={e=>setFilter(e.target.value)} placeholder="搜索未打卡人员"/>
            <p className="text-sm text-ink-2">已选 {selected.length} 人 · {filter.trim()?'包含搜索范围外的选择':'仅记录已核实到场者'}</p>
            {!filter.trim() && rows.length > 1 && rows.length <= maximum && (
              <Checkbox
                label="全选以下未打卡人员"
                checked={selected.length === rows.length}
                onChange={(on) => choose(on ? rows.map((r) => r.participationIdentityId) : [])}
              />
            )}
            {rows.filter(row=>row.memberLabel.toLowerCase().includes(filter.trim().toLowerCase())).map((row) => {
              const id = row.participationIdentityId;
              const checked = selected.includes(id);
              const times = edits[id] ?? common;
              return (
                <div key={id} className="min-w-0 space-y-2 border-t border-hairline pt-3">
                  <Checkbox
                    label={row.memberLabel}
                    description={row.positionName ?? undefined}
                    checked={checked}
                    disabled={!checked && selected.length >= maximum}
                    onChange={(on) => choose(on ? [...selected, id] : selected.filter((k) => k !== id))}
                  />
                  {checked && (
                    <details>
                      <summary className="min-h-11 cursor-pointer py-2 text-sm text-navy">{edits[id]?'个人时间 · '+times.arrival+' 至 '+times.leave:'使用统一时间 · 单独调整'}</summary>
                      <TimeFields
                        id={id}
                        label={row.memberLabel + '的'}
                        value={times}
                        from={from}
                        to={to}
                        lastArrival={lastArrival}
                        set={(v) => {
                          reset();
                          setEdits({ ...edits, [id]: v });
                        }}
                      />
                      {edits[id] && (
                        <Button
                          variant="secondary"
                          onClick={() => {
                            reset();
                            const next = { ...edits };
                            delete next[id];
                            setEdits(next);
                          }}
                        >
                          改用统一时间
                        </Button>
                      )}
                      {!validTimes(prepared(id), from, to, false, lastArrival) && (
                        <p className="text-danger text-sm">
                          请核对到场时间（{fmtDateTime(from)} 至 {fmtDateTime(lastArrival ?? to)}
                          ）。离开要晚于到场，且不能晚于 {fmtDateTime(to)}。
                        </p>
                      )}
                    </details>
                  )}
                </div>
              );
            })}
          </>
        )}
        <Field label={paper ? '录入依据' : '转手工认定原因'} htmlFor="attendance-basis" required>
          <Textarea
            rows={2}
            id="attendance-basis"
            maxLength={500}
            value={reason}
            onChange={(e) => {
              reset();
              setReason(e.target.value);
            }}
            placeholder={paper ? '如：核对了当日纸质签到表第 1 至 3 行' : '说明实际离开时间和核实方式'}
          />
        </Field>
        {shortPaper && (
          <p role="alert" className="text-danger">
            {items.length > 1
              ? '有人到场不足 30 分钟。请单独勾选这位队员，核实后再录入。'
              : '这位队员到场不足 30 分钟。将保留纸质表到离时间，锁定考勤后请单独认定时长和贡献分。'}
          </p>
        )}
        <Checkbox
          checked={confirmed}
          label={
            shortPaper && items.length === 1
              ? '我已核实这位队员的实际到离时间，同意转手工认定'
              : paper
                ? '我已按纸质表核对每个人的到场和离开时间'
                : '我已核实离开时间，同意保留原签到并转手工认定'
          }
          onChange={setConfirmed}
        />
        {changed && (
          <p role="alert" className="text-danger">
            考勤已变化，请关闭后重新核对。
          </p>
        )}
        {save.isError && (
          <AttendanceFailure error={save.error} submitted={save.variables?.items} rows={changed ? [] : page.items} form={target.mode} />
        )}
      </fieldset>
    </Sheet>
  );
}
