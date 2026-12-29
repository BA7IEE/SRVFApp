import { Clock, MapPin } from 'lucide-react';
import { bj, fmtRange, fmtWeekday } from '@/lib/format';

/** 同一个活动只报一次日期。遇到跨年活动，把两端年份都写清楚。 */
export function activityWhen(startAt: string, endAt: string): string {
  const start = bj(startAt);
  const end = bj(endAt);
  if (!start.isValid() || !end.isValid()) return fmtRange(startAt, endAt);
  if (start.year() !== end.year()) {
    return `${start.format('YYYY年M月D日 HH:mm')} – ${end.format('YYYY年M月D日 HH:mm')}`;
  }
  const year = start.year() !== bj().year() ? `${start.year()}年` : '';
  return year + fmtRange(startAt, endAt);
}

export function ActivityFacts({
  startAt,
  endAt,
  location,
}: {
  startAt: string;
  endAt: string;
  location: string;
}) {
  return (
    <div className="space-y-1.5 text-sm text-ink-2">
      <div className="flex items-start gap-2">
        <Clock aria-hidden size={15} className="mt-0.5 shrink-0 text-ink-3" />
        <span className="min-w-0 tabular wrap-anywhere">
          {activityWhen(startAt, endAt)}{' '}
          <span className="inline-block text-ink-3">{fmtWeekday(startAt)}</span>
        </span>
      </div>
      <div className="flex items-start gap-2">
        <MapPin aria-hidden size={15} className="mt-0.5 shrink-0 text-ink-3" />
        <span className="min-w-0 wrap-anywhere">{location || '地点待定'}</span>
      </div>
    </div>
  );
}
