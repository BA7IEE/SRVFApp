import { useEffect, useRef } from 'react';
import { useSealAttendanceSummary } from '@/features/manage-people/onsite-api';
import { Button, Modal } from '@/ui';

export function SealConfirmation({
  activityId,
  allowDirect,
  canReadRoster,
  onClose,
  onPrepare,
  onConfirm,
}: {
  activityId: string;
  canReadRoster: boolean;
  allowDirect: boolean;
  onClose: () => void;
  onPrepare: () => void;
  onConfirm: () => void;
}) {
  const summary = useSealAttendanceSummary(activityId, canReadRoster);
  const checking = summary.isPending || summary.isFetching;
  const missing = summary.data?.missing ?? [];
  const open = summary.data?.open ?? 0;
  const sent = useRef(false);
  // 用户已经点过完整的封场确认。仅名单完整、到离齐全时省掉第二次确认。
  const direct =
    allowDirect &&
    canReadRoster &&
    !checking &&
    summary.isSuccess &&
    summary.isFetchedAfterMount &&
    summary.data.sessions > 0 &&
    summary.data.total > 0 &&
    !missing.length &&
    !open;
  useEffect(() => {
    if (direct && !sent.current) {
      sent.current = true;
      onConfirm();
    }
  }, [direct, onConfirm]);
  if (direct) return null;
  const total = missing.reduce((sum, session) => sum + session.count, 0);
  return (
    <Modal
      open
      title="确认锁定考勤"
      onClose={onClose}
      footer={
        <div className="grid w-full gap-2">
          <Button variant="secondary" autoFocus onClick={onPrepare}>
            去考勤整理
          </Button>
          <Button
            variant="danger"
            disabled={canReadRoster && (checking || summary.isError || open > 0)}
            onClick={onConfirm}
          >
            已核对，确认锁定考勤并生成结算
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
          <p role="alert" className="text-danger">
            未能读全各场次名单，请返回考勤整理，核对后重试。
          </p>
        ) : total > 0 ? (
          <div className="space-y-1 rounded-control bg-warn-tint p-3 text-warn-ink" role="status">
            <p className="font-medium">还有 {total} 人次已报名，但没有打卡或纸质到离记录。</p>
            {missing.map(({ sessionId, name, count }) => (
              <p key={sessionId} className="wrap-anywhere text-sm">
                {name} {count} 人
              </p>
            ))}
          </div>
        ) : null}
        {open > 0 && (
          <p role="alert" className="text-danger">
            还有 {open} 人次没有签退，请先核对离开时间。
          </p>
        )}
        <p className="text-balance">
          锁定后不能直接修改考勤。请先按纸质表录入实际到场队员的时间。送审后，只有审核退回才能解锁。
        </p>
      </div>
    </Modal>
  );
}
