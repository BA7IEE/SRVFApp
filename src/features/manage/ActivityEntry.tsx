import { activityListReturnPath } from '../activities/navigation';
import { attendancePriority } from './attendance-priority';
import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, ClipboardList } from 'lucide-react';
import { useNow } from '@/lib/hooks';
import { useCapabilities, useMe } from '@/auth/session';
import { isApiError } from '@/api/errors';
import { Button, ButtonLink, Skeleton } from '@/ui';
import { useManagedActivity } from './api';

export function ManagementEntry() {
  const capabilities = useCapabilities();
  if (!capabilities?.managed.canViewManagedActivities) return null;
  return (
    <div className="mb-3 px-4">
      <Link to="/manage" className="flex min-h-11 items-center gap-2.5 rounded-control bg-surface px-3.5 py-3 active:bg-surface-2">
        <ClipboardList size={19} strokeWidth={1.8} className="shrink-0 text-navy" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold text-ink">管理活动</span>
          <span className="block text-sm text-ink-2">我的草稿、送审进度和负责的活动</span>
        </span>
        <ChevronRight size={17} strokeWidth={1.8} className="shrink-0 text-ink-2" aria-hidden />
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
      <Button variant="secondary" onClick={() => void detail.refetch()}>
        职责读取失败，重新核对
      </Button>
    );
  }
  if (!detail.isFetchedAfterMount || detail.isFetching) return <Skeleton className="mx-4 h-10" />;
  const data = detail.data;
  if (!data || data.activity.id !== activityId) return null;
  const duty = data.myResponsibility;
  if (!duty && (!me?.memberId || data.initiator?.id !== me.memberId)) return null;
  const pending =
    data.canReadRegistrations && data.activity.statusCode === 'published' && data.counts.pendingRegistrations;
  const priority = attendancePriority(data.activity, !!duty?.canManageAttendance, now, data.closure?.status === 'closed');
  const label = priority === 'live' ? '现场签到' : priority === 'check' ? '核对考勤' : pending
    ? `待审报名 ${pending} 人`
    : duty?.canManageAttendance && ['published', 'terminated', 'completed'].includes(data.activity.statusCode)
      ? '签到与考勤'
      : data.canReadRegistrations
        ? '报名与审核'
        : '';
  return (
    <div className="px-4">
      {!duty && (
        <p className="text-sm text-ink-2">
          发起活动不代表有报名或考勤权限。如需办理，请联系活动负责人分配职责。
        </p>
      )}
      <ButtonLink
        state={{ activityListReturnTo: activityListReturnPath(location.state) }}
        block
        variant="secondary"
        to={`/manage/activities/${encodeURIComponent(activityId)}?from=detail`}
      >
        {duty ? '管理本活动' : '查看发起的活动'}
        {label && ` · ${label}`}
      </ButtonLink>
    </div>
  );
}
