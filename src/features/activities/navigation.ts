/** 活动返回只允许站内活动列表（含筛选条件）或单条站内通知。 */
export function activityListReturnPath(state: unknown, fallback = '/activities'): string {
  if (!state || typeof state !== 'object' || !('activityListReturnTo' in state)) return fallback;
  const value = state.activityListReturnTo;
  if (typeof value === 'string' && /^\/notifications\/[a-zA-Z0-9_-]+$/.test(value)) return value;
  return typeof value === 'string' && /^\/activities(?:\?[^#]*)?$/.test(value) ? value : fallback;
}
