import { useLocation, useNavigate } from 'react-router-dom';
import { activityListReturnPath } from '../activities/navigation';

export function useDetailBack(activityId: string) {
  const { state } = useLocation();
  const navigate = useNavigate();
  if (!activityId || state?.detailActivityId !== activityId) return undefined;
  return () => navigate(`/manage/activities/${encodeURIComponent(activityId)}?from=detail`, {
    replace: true,
    state: { activityListReturnTo: activityListReturnPath(state) },
  });
}
