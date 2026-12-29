import { CheckCircle2 } from 'lucide-react';
import type { AppActivityPunchReceiptDto } from '@/api/generated/app/types';
import { fmtDateTime, fmtDistance } from '@/lib/format';
import { Card, KeyValue } from '@/ui';

/** 打卡回执：以服务端回执展示实际发生的操作，不推测下一步可用性。 */
export function PunchReceiptCard({ receipt }: { receipt: AppActivityPunchReceiptDto }) {
  const isCheckIn = receipt.eventTypeCode === 'check_in';
  return (
    <Card className="border-ok/30 bg-ok-tint/35">
      <div className="flex items-center gap-2.5 text-ok-ink">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ok text-white">
          <CheckCircle2 aria-hidden size={18} />
        </span>
        <div>
          <h3 className="text-md font-bold">{isCheckIn ? '签到已记录' : '签退已记录'}</h3>
          <p className="text-xs text-ok-ink/80">服务端已确认本次出勤回执</p>
        </div>
      </div>
      <KeyValue
        className="mt-3 border-t border-ok/15"
        items={[
          { label: '发生时间', value: <span className="tabular">{fmtDateTime(receipt.occurredAt)}</span> },
          {
            label: '距签到点',
            value: receipt.distanceMeters == null ? '未提供定位' : fmtDistance(receipt.distanceMeters),
          },
          { label: '定位核验', value: receipt.geoVerified ? '在范围内' : '未核验' },
          ...(receipt.lowAccuracy ? [{ label: '定位精度', value: '偏低，信号可能受遮挡' }] : []),
        ]}
      />
    </Card>
  );
}
