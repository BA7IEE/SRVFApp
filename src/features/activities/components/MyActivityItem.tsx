import { Link } from 'react-router-dom';
import { Clock, MapPin } from 'lucide-react';
import type { AppMyActivityListItemDto } from '@/api/generated/app/types';
import { fmtRange } from '@/lib/format';
import { REGISTRATION_STATUS, activityStopLabel, labelOf, toneOf } from '@/lib/labels';
import { ButtonLink, Card, StatusBadge } from '@/ui';
import { PhaseBadge } from './ActivityCard';

/** 「我的活动」的一行：活动信息可点进详情，下方是与本人相关的操作。 */
export function MyActivityItem({
  item,
  returnTo,
}: {
  item: AppMyActivityListItemDto;
  /** 详情与考勤页的返回目标；不传则沿用默认的活动列表。 */
  returnTo?: string;
}) {
  const stopLabel = activityStopLabel(item.statusCode);
  const passed = item.myRegistrationStatusCode === 'pass';
  const canViewAttendance = passed && item.statusCode === 'published';
  const completed = passed && item.statusCode === 'completed';
  const state = returnTo ? { activityListReturnTo: returnTo } : undefined;
  return (
    <Card>
      <Link to={`/activities/${item.activityId}`} state={state} className="block rounded-[8px]">
        <div className="flex items-start justify-between gap-2">
          <h3 className="line-clamp-2 text-base font-medium leading-snug text-ink">{item.title}</h3>
          {stopLabel ? (
            <StatusBadge tone="neutral">{stopLabel}</StatusBadge>
          ) : (
            <PhaseBadge startAt={item.startAt} endAt={item.endAt} />
          )}
        </div>
        <div className="mt-1.5">
          <StatusBadge tone={stopLabel ? 'neutral' : toneOf(REGISTRATION_STATUS, item.myRegistrationStatusCode)}>
            {stopLabel && '原报名'}
            {labelOf(REGISTRATION_STATUS, item.myRegistrationStatusCode)}
          </StatusBadge>
        </div>
        <div className="mt-2 space-y-1 text-sm text-ink-2">
          <div className="flex items-center gap-1.5">
            <Clock aria-hidden size={14} className="shrink-0 text-ink-3" />
            <span className="truncate tabular">{fmtRange(item.startAt, item.endAt)}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <MapPin aria-hidden size={14} className="shrink-0 text-ink-3" />
            <span className="truncate">{item.location || '地点待定'}</span>
          </div>
        </div>
      </Link>
      {(canViewAttendance || completed) && (
        <div className="mt-3 flex gap-2 border-t border-hairline pt-3">
          {canViewAttendance && (
            <ButtonLink
              to={`/activities/${item.activityId}/scan`}
              state={state}
              variant="primary"
              size="sm"
              block
            >
              查看场次与考勤
            </ButtonLink>
          )}
          {completed && (
            <>
              <ButtonLink to="/ledger" variant="primary" size="sm" block>
                查看参与与工时记录
              </ButtonLink>
              <ButtonLink to={`/my/activities/${item.activityId}/feedback`} variant="secondary" size="sm" block>
                评价活动
              </ButtonLink>
            </>
          )}
        </div>
      )}
    </Card>
  );
}
