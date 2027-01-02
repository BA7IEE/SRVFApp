import { activityListReturnPath } from '../activities/navigation';
import { attendancePriority } from './attendance-priority';
import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, ClipboardList, Shield } from 'lucide-react';
import { useNow } from '@/lib/hooks';
import { useCapabilities, useMe } from '@/auth/session';
import { isApiError } from '@/api/errors';
import { Button, Skeleton } from '@/ui';
import { useManagedActivity } from './api';

export function ManagementEntry() {
  const capabilities = useCapabilities();
  if (!capabilities?.managed.canViewManagedActivities) return null;
  return (
    <div className="px-4">
      <Link
        to="/manage"
        className="flex min-h-12 items-center gap-3 rounded-card border border-brand/15 bg-brand-tint/65 px-3.5 py-2.5 text-sm font-semibold text-navy transition-colors active:bg-brand-tint"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-brand text-white shadow-xs">
          <ClipboardList size={16} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1 truncate">我负责或协办的活动</span>
        <ChevronRight size={17} aria-hidden="true" className="shrink-0 text-navy/70" />
      </Link>
    </div>
  );
}

export function ActivityEntry({ activityId }: { activityId: string }) {
  const location = useLocation();
  const now = useNow(30_000);
  const me = useMe();
  const enabled = useCapabilities()?.managed.canViewManagedActivities;
  const detail = useManagedActivity(enabled ? activityId : undefined, true);
  if (!enabled) return null;
  if (detail.isError) {
    if (isApiError(detail.error) && (detail.error.isForbidden || detail.error.isNotFound)) return null;
    return (
      <div className="px-4 pt-3">
        <Button variant="secondary" block onClick={() => void detail.refetch()}>
          职责读取失败，重新核对
        </Button>
      </div>
    );
  }
  if (!detail.isFetchedAfterMount || detail.isFetching)
    return <Skeleton className="mx-4 mt-3 h-10 rounded-card" />;
  const data = detail.data;
  if (!data || data.activity.id !== activityId) return null;
  const duty = data.myResponsibility;
  if (!duty && (!me?.memberId || data.initiator?.id !== me.memberId)) return null;
  const pending =
    data.canReadRegistrations && data.activity.statusCode === 'published' && data.counts.pendingRegistrations;
  const priority = attendancePriority(
    data.activity,
    !!duty?.canManageAttendance,
    now,
    data.closure?.status === 'closed',
  );
  const label =
    priority === 'live'
      ? '现场签到'
      : priority === 'check'
        ? '核对考勤'
        : pending
          ? `待审报名 ${pending} 人`
          : duty?.canManageAttendance &&
              ['published', 'terminated', 'completed'].includes(data.activity.statusCode)
            ? '签到与考勤'
            : data.canReadRegistrations
              ? '报名与审核'
              : '';
  return (
    <div className="space-y-2 px-4 pt-3">
      {!duty && (
        <p className="rounded-control bg-surface-2 px-3 py-2 text-xs text-ink-2">
          发起活动不代表有报名或考勤权限。如需办理，请联系活动负责人分配职责。
        </p>
      )}
      <Link
        state={{ activityListReturnTo: activityListReturnPath(location.state) }}
        to={`/manage/activities/${encodeURIComponent(activityId)}?from=detail`}
        className="flex min-h-12 w-full items-center gap-3 rounded-card border border-brand/20 bg-brand-tint/75 px-3.5 py-2.5 text-sm font-semibold text-navy shadow-xs transition-colors active:bg-brand-tint"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-brand text-white">
          <Shield size={15} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          {duty ? '管理本活动' : '查看发起的活动'}
          {label && ` · ${label}`}
        </span>
        <ChevronRight size={17} aria-hidden className="shrink-0 text-navy/70" />
      </Link>
    </div>
  );
}
