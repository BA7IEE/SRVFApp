export const REGISTRATION_FILTERS = ['pending', 'pass', 'waitlisted', 'reject', 'cancelled'] as const;

/** 只传报名状态，不允许外部路径或任意查询参数影响返回目标。 */
export function registrationFilterQuery(value: string | null, key: 'status' | 'fromStatus'): string {
  return REGISTRATION_FILTERS.some((item) => item === value) ? `?${key}=${value}` : '';
}

/** 「我的活动」列表的返回目标：只带已知的报名状态筛选。 */
export function myActivitiesReturnPath(status: string | null): string {
  return '/my/activities' + registrationFilterQuery(status, 'status');
}

const MY_ACTIVITIES_PATHS = ['', ...REGISTRATION_FILTERS].map((item) => myActivitiesReturnPath(item));

/** 活动返回只允许站内活动列表（含筛选条件）、我的活动（含报名状态筛选）或单条站内通知。 */
export function activityListReturnPath(state: unknown, fallback = '/activities'): string {
  if (!state || typeof state !== 'object' || !('activityListReturnTo' in state)) return fallback;
  const value = state.activityListReturnTo;
  if (typeof value !== 'string') return fallback;
  if (/^\/notifications\/[a-zA-Z0-9_-]+$/.test(value)) return value;
  if (/^\/activities(?:\?[^#]*)?$/.test(value)) return value;
  return MY_ACTIVITIES_PATHS.includes(value) ? value : fallback;
}
