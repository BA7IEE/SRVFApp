import { CheckCircle2 } from 'lucide-react';
import type { AppActivityPunchReceiptDto } from '@/api/generated/app/types';
import { fmtDateTime, fmtDistance } from '@/lib/format';
import { Card, KeyValue } from '@/ui';

/** 打卡回执：发生时间、距离、下一可用动作。服务端时间是唯一事实来源。 */
export function PunchReceiptCard({ receipt }: { receipt: AppActivityPunchReceiptDto }) {
  const isCheckIn = receipt.eventTypeCode === 'check_in';
  return (
    <Card className="border-hairline-strong">
      <div className="flex items-center gap-2 text-ok-ink">
        <CheckCircle2 aria-hidden size={18} />
        <h3 className="text-md font-semibold">{isCheckIn ? '签到已记录' : '签退已记录'}</h3>
      </div>
      <KeyValue
        className="mt-3 border-t border-hairline"
        items={[
          { label: '发生时间', value: <span className="tabular">{fmtDateTime(receipt.occurredAt)}</span> },
          {
            label: '距签到点',
            value: receipt.distanceMeters == null ? '未提供定位' : fmtDistance(receipt.distanceMeters),
          },
          { label: '定位核验', value: receipt.geoVerified ? '在范围内' : '未核验' },
          ...(receipt.lowAccuracy ? [{ label: '定位精度', value: '偏低，信号可能受遮挡' }] : []),
          { label: '下一步', value: receipt.nextAllowedAction === 'check_in' ? '签到' : '签退' },
        ]}
      />
    </Card>
  );
}
