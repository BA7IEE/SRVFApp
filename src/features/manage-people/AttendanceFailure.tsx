import { useEffect, useRef } from 'react';
import { attendanceItemFailures, errorMessage } from '@/api/errors';
import { Button } from '@/ui';

type Identity = { participationIdentityId: string };

export function AttendanceFailure({ error, submitted, rows, form }: {
  error: unknown;
  submitted?: readonly Identity[];
  rows: readonly (Identity & { memberLabel: string })[];
  form: 'checkout' | 'paper' | 'short';
}) {
  const summary = useRef<HTMLDivElement>(null);
  const failures = attendanceItemFailures(error);
  // 回执按提交项次编号，当前名单可能已重新排序。姓名只从本场最新有权名单取。
  const lines = failures?.map(({ position, reason }) => {
    const id = submitted?.[position - 1]?.participationIdentityId;
    const person = rows.find((row) => row.participationIdentityId === id);
    return { position, reason, person };
  });
  useEffect(() => {
    summary.current?.focus({ preventScroll: true });
    summary.current?.scrollIntoView?.({ block: 'center' });
  }, [error]);
  return (
    <div ref={summary} tabIndex={-1} role="alert" className="space-y-2 text-sm text-danger">
      {!lines?.length || lines.some((line) => !line.person) ? errorMessage(error) : (
        <>
          <p className="font-semibold">整批未保存，请核对以下记录</p>
          {lines.map(({ position, person, reason }, index) => {
            const id = person!.participationIdentityId;
            const field = form === 'checkout' ? `checkout-${id}` : `paper-${id}-arrival`;
            return (
              <div key={index} className="space-y-1">
                <p>第{position}项 · {person!.memberLabel}</p>
                <p>{reason}</p>
                {form !== 'short' && (
                  <Button variant="secondary" size="sm" onClick={() => {
                    const input = document.getElementById(field);
                    input?.focus({ preventScroll: true });
                    input?.scrollIntoView?.({ block: 'center' });
                  }}>核对{form === 'checkout' ? '离开' : '到离'}时间</Button>
                )}
              </div>
            );
          })}
          {lines.some(({ reason }) => reason.includes('重叠')) && (
            <p>请在打卡记录中核对本活动各场次。原记录有误时请负责人按权限更正，不要改动真实时间来避开重叠。</p>
          )}
        </>
      )}
    </div>
  );
}
