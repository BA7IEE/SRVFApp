import { useState } from 'react';
import { fmtRange } from '@/lib/format';
import type { AppSettlementPreparationDto } from '@/api/generated/app/types';
import { isRosterAccessDenied, useOnsiteSessions } from '@/features/manage-people/onsite-api';
import { OnsiteForm } from '@/features/manage-people/OnsiteForm';
import { PostEndRoster } from '@/features/manage-people/PostEndCheckout';
import { Button, Card, ErrorState, Field, Select, Skeleton } from '@/ui';

export function AttendancePreparation({
  activityId,
  access,
  onSaved,
  verifyOnly,
}: {
  verifyOnly?: string[];
  activityId: string;
  access?: AppSettlementPreparationDto;
  onSaved: () => void;
}) {
  const canRead = access?.canReadRoster || !!verifyOnly?.length;
  const sessions = useOnsiteSessions(canRead ? activityId : undefined);
  const [picked, setPicked] = useState('');
  const [adding, setAdding] = useState(false);
  const options = (sessions.data ?? []).filter(s => !verifyOnly || verifyOnly.includes(s.sessionId));
  const keepCached = sessions.isError && sessions.data && !isRosterAccessDenied(sessions.error);
  const session = options.find((s) => s.sessionId === picked) ?? options[0];
  const sessionId = session?.sessionId;
  const time = session?.startAt && session.endAt ? fmtRange(session.startAt, session.endAt) : null;
  return (
    <div id="attendance-preparation" className="scroll-mt-20 space-y-3 px-4" tabIndex={-1}>
      <Card className="space-y-3">
        <h2 className="text-base font-semibold">考勤整理</h2>
        {verifyOnly && <p className="text-sm text-ink-2">考勤已锁定，只能核对上次保存的结果。若记录不符，请联系结算负责人。</p>}
        {canRead ? (
          <>
            {sessions.isError && (
              <ErrorState
                title="场次读取失败"
                error={sessions.error}
                onRetry={() => void sessions.refetch()}
              />
            )}
            {sessions.isError && !keepCached ? null : sessions.isPending ? (
              <Skeleton className="h-16" />
            ) : sessionId ? (
              <fieldset className="min-w-0 space-y-3" disabled={sessions.isError}>
                <Field label="核对场次" htmlFor="checkout-session">
                  <Select
                    id="checkout-session"
                    aria-describedby={time ? 'checkout-session-time' : undefined}
                    value={sessionId}
                    onChange={(event) => {
                      setPicked(event.target.value);
                      setAdding(false);
                    }}
                  >
                    {options.map((s) => (
                      <option key={s.sessionId} value={s.sessionId}>
                        {s.name}
                        {options.some((other) => other !== s && other.name === s.name) &&
                          s.startAt && s.endAt && ' · ' + fmtRange(s.startAt, s.endAt)}
                      </option>
                    ))}
                  </Select>
                </Field>
                {time && (
                  <p id="checkout-session-time" className="text-sm tabular text-ink-2" aria-live="polite">
                    {time}
                  </p>
                )}
                <PostEndRoster
                  key={sessionId}
                  activityId={activityId}
                  sessionId={sessionId}
                  sessionsUnavailable={sessions.isError}
                  readOnly={!!verifyOnly}
                  onSaved={onSaved}
                />
              </fieldset>
            ) : (
              <p>没有可核对的场次。</p>
            )}
          </>
        ) : (
          <p className="text-sm text-ink-2">请让本场的考勤负责人核对未签退人员。</p>
        )}
        {access?.canReadRoster && !access.canAddOnsiteParticipation && (
          <p className="text-sm text-ink-2">
            没打卡的到场人员，锁定考勤前要录入实际到离时间。名单里缺人，请让报名负责人补录。
          </p>
        )}
        {access?.canAddOnsiteParticipation && (
          <>
            <p className="text-sm text-ink-2">
              名单外确实到场的队员，先核对资格再补录。补录占用名额，不会生成打卡记录。锁定前还需按依据核实到离时间。
            </p>
            <Button variant="secondary" block aria-expanded={adding} onClick={() => setAdding(!adding)}>
              {adding ? '收起补录表单' : '补录到场队员'}
            </Button>
            {adding && (
              <OnsiteForm
                activityId={activityId}
                initialSessionId={sessionId}
                onAdded={(id) => {
                  setPicked(id);
                  onSaved();
                }}
              />
            )}
          </>
        )}
      </Card>
    </div>
  );
}
