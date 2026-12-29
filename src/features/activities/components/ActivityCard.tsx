import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ActivityFacts } from './ActivityFacts';
import { ACTIVITY_PHASE, ACTIVITY_TYPE_NAMES, labelOf, toneOf } from '@/lib/labels';
import { cn } from '@/lib/cn';
import { StatusBadge } from '@/ui';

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
 * 活动卡片：全宽标题、状态、时间和地点。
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
        'block rounded-card border border-hairline bg-surface p-3.5 transition-colors active:bg-surface-2',
        className,
      )}
    >
      <div className="flex items-start gap-3">
        {coverImageUrl && (
          <img src={coverImageUrl} alt="" loading="lazy" className="size-12 shrink-0 rounded-control object-cover" />
        )}
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
            {status ?? <PhaseBadge startAt={startAt} endAt={endAt} />}
            <span className="wrap-anywhere">{typeLabel}</span>
          </div>
          <h3 className="text-md font-semibold leading-snug text-ink wrap-anywhere">{title}</h3>
        </div>
      </div>
      <div className="mt-2">
        <ActivityFacts startAt={startAt} endAt={endAt} location={location} />
      </div>
      {footer && <div className="mt-2">{footer}</div>}
    </Link>
  );
}
