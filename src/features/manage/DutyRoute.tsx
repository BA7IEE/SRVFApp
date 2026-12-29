import { Outlet, useParams } from 'react-router-dom';
import { isApiError } from '@/api/errors';
import { ButtonLink, ErrorState, Skeleton, TopBar } from '@/ui';
import { useManagedActivity } from './api';

export default function DutyRoute({ kind }: { kind: 'attendance' | 'registration' | 'settlement' }) {
  const { activityId = '' } = useParams();
  const query = useManagedActivity(activityId, true);
  const data = query.data;
  const denied = isApiError(query.error) && (query.error.isForbidden || query.error.isNotFound);
  const back = denied ? '/activities' : `/manage/activities/${encodeURIComponent(activityId)}`;
  if (query.isError && !denied)
    return (
      <>
        <TopBar title="核对活动职责" back="/activities" />
        <ErrorState title="职责读取失败" error={query.error} onRetry={() => void query.refetch()} />
      </>
    );
  if (!query.isError && !query.isFetchedAfterMount) return <Skeleton className="h-16" />;
  if (!query.isError && data?.activity.id === activityId) {
    const duty = data.myResponsibility;
    if (
      kind === 'registration'
        ? data.canReadRegistrations
        : duty?.canManageAttendance &&
          ['published', 'terminated', 'completed'].includes(data.activity.statusCode)
    )
      return <Outlet context={{ assisting: duty?.responsibilityType === 'collaborator' }} />;
  }
  return (
    <div className="space-y-4">
      <TopBar title="暂不能办理" back={back} />
      <p className="px-4">当前活动状态或你的职责不支持这项操作，请联系活动负责人核对。</p>
      <ButtonLink to={back}>{denied ? '返回活动列表' : '返回本活动'}</ButtonLink>
    </div>
  );
}
