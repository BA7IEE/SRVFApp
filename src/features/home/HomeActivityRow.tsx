import type { AppAvailableActivityListItemDto } from '@/api/generated/app/types';
import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ActivityFacts } from '@/features/activities/components/ActivityFacts';
import { PhaseBadge } from '@/features/activities/components/ActivityCard';

/** 首页近期活动只保留判断所需的信息，整行只进入活动详情。 */
export function HomeActivityRow({ activity }: { activity: AppAvailableActivityListItemDto }) {
  return (
    <Link
      to={`/activities/${activity.id}`}
      className="block px-4 py-3.5 transition-colors active:bg-surface-2"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <PhaseBadge startAt={activity.startAt} endAt={activity.endAt} />
          <h3 className="mt-2 line-clamp-2 text-base font-semibold leading-snug text-ink wrap-anywhere">
            {activity.title}
          </h3>
        </div>
        <ChevronRight aria-hidden size={17} className="mt-1 shrink-0 text-ink-3" />
      </div>
      <div className="mt-2.5">
        <ActivityFacts startAt={activity.startAt} endAt={activity.endAt} location={activity.location} />
      </div>
    </Link>
  );
}
