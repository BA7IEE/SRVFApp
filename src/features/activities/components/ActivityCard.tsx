import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Clock, MapPin } from 'lucide-react';
import { bj, fmtRange, fmtWeekday } from '@/lib/format';
import { ACTIVITY_PHASE, ACTIVITY_TYPE_NAMES, labelOf, toneOf } from '@/lib/labels';
import { cn } from '@/lib/cn';
import { StatusBadge, Tag } from '@/ui';

export type ActivityPhase = 'upcoming' | 'ongoing' | 'ended';

export function phaseOf(startAt: string, endAt: string, now = new Date()): ActivityPhase {
  const t = now.getTime();
  if (t < Date.parse(startAt)) return 'upcoming';
  if (t > Date.parse(endAt)) return 'ended';
  return 'ongoing';
}

export function PhaseBadge({ startAt, endAt }: { startAt: string; endAt: string }) {
  const phase = phaseOf(startAt, endAt);
  return <StatusBadge tone={toneOf(ACTIVITY_PHASE, phase)}>{labelOf(ACTIVITY_PHASE, phase)}</StatusBadge>;
}

export interface ActivityCardProps {
  id: string;
  title: string;
  activityTypeCode: string;
  startAt: string;
  endAt: string;
  location: string;
  coverImageUrl?: string | null;
  /** 右侧状态（报名状态等）；不传则显示活动阶段。 */
  status?: ReactNode;
  /** 底部补充：名额进度、报名截止等。 */
  footer?: ReactNode;
  className?: string;
}

/**
 * 活动卡片：左侧日期块，右侧标题与要点。
 * 列表、首页、搜索结果共用；不要在这里塞业务判断。
 */
export function ActivityCard({
  id,
  title,
  activityTypeCode,
  startAt,
  endAt,
  location,
  coverImageUrl,
  status,
  footer,
  className,
}: ActivityCardProps) {
  const locationState = useLocation();
  const start = bj(startAt);
  const typeLabel = labelOf(ACTIVITY_TYPE_NAMES, activityTypeCode);
  return (
    <Link
      to={`/activities/${id}`}
      state={
        locationState.pathname === '/activities'
          ? { activityListReturnTo: locationState.pathname + locationState.search }
          : undefined
      }
      className={cn(
        'flex gap-3.5 rounded-card border border-hairline bg-surface p-3.5 transition-colors active:bg-surface-2',
        className,
      )}
    >
      {coverImageUrl ? (
        <img
          src={coverImageUrl}
          alt=""
          loading="lazy"
          className="size-14 shrink-0 rounded-control object-cover"
        />
      ) : (
        <div className="w-12 shrink-0 text-center">
          <div className="text-2xl font-semibold leading-none text-ink">{start.date()}</div>
          <div className="mt-1 text-xs text-ink-2">{start.month() + 1}月</div>
          <div className="mt-0.5 text-xs text-ink-3">{fmtWeekday(startAt)}</div>
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <h3 className="line-clamp-2 text-base font-medium leading-snug text-ink">{title}</h3>
          {status ?? <PhaseBadge startAt={startAt} endAt={endAt} />}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Tag title={typeLabel}>{typeLabel}</Tag>
        </div>
        <div className="mt-2 space-y-1 text-sm text-ink-2">
          <div className="flex items-center gap-1.5">
            <Clock aria-hidden size={14} className="shrink-0 text-ink-3" />
            <span className="truncate tabular">{fmtRange(startAt, endAt)}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <MapPin aria-hidden size={14} className="shrink-0 text-ink-3" />
            <span className="truncate">{location || '地点待定'}</span>
          </div>
        </div>
        {footer && <div className="mt-2.5">{footer}</div>}
      </div>
    </Link>
  );
}
