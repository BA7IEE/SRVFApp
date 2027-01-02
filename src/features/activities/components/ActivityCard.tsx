import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ActivityFacts } from './ActivityFacts';
import { ACTIVITY_PHASE, ACTIVITY_TYPE_NAMES, ACTIVITY_TYPE_PARENT_OF, labelOf, toneOf } from '@/lib/labels';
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

function categoryPillClass(activityTypeCode: string): string {
  const parent = ACTIVITY_TYPE_PARENT_OF[activityTypeCode] ?? activityTypeCode;
  switch (parent) {
    case 'rescue':
      return 'bg-danger-tint/85 text-danger-ink';
    case 'support':
      return 'bg-brand-tint text-navy';
    case 'training':
    case 'joint_drill':
      return 'bg-ok-tint text-ok-ink';
    case 'duty_rotation':
      return 'bg-warn-tint text-warn-ink';
    default:
      return 'bg-surface-2 text-ink-2 ring-1 ring-inset ring-hairline';
  }
}

export interface ActivityCardProps {
  id: string;
  title: string;
  activityTypeCode: string;
  startAt: string;
  endAt: string;
  location: string;
  organizationName?: string | null;
  coverImageUrl?: string | null;
  /** 状态徽标（报名状态等）；不传则显示活动阶段。 */
  status?: ReactNode;
  /** 底部补充：名额、报名截止等。 */
  footer?: ReactNode;
  className?: string;
}

/**
 * 活动卡片：分类色调标签、状态、全宽标题、时间与地点。
 * 列表、首页、搜索结果共用；整卡单链接，不含嵌套点击控件。
 */
export function ActivityCard({
  id,
  title,
  activityTypeCode,
  startAt,
  endAt,
  location,
  organizationName,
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
        'block rounded-card border border-hairline bg-surface p-4 shadow-card transition-all duration-150 active:scale-[0.99] active:bg-surface-2',
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {status ?? <PhaseBadge startAt={startAt} endAt={endAt} />}
            <span
              className={cn(
                'inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium wrap-anywhere',
                categoryPillClass(activityTypeCode),
              )}
            >
              {typeLabel}
            </span>
            {organizationName && (
              <span
                className="ml-auto max-w-[48%] truncate text-xs font-medium text-ink-2"
                title={organizationName}
              >
                {organizationName}
              </span>
            )}
          </div>
          <h3 className="text-md font-bold leading-snug tracking-tight text-ink wrap-anywhere">{title}</h3>
        </div>
        {coverImageUrl && (
          <img
            src={coverImageUrl}
            alt=""
            loading="lazy"
            className="size-16 shrink-0 rounded-[12px] object-cover ring-1 ring-hairline"
          />
        )}
      </div>
      <div className="mt-2.5">
        <ActivityFacts startAt={startAt} endAt={endAt} location={location} />
      </div>
      {footer && <div className="mt-3 border-t border-hairline pt-2.5">{footer}</div>}
    </Link>
  );
}
