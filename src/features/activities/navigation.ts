/** 返回活动列表时只允许站内列表和筛选参数。 */
export function activityListReturnPath(state: unknown): string {
  if (!state || typeof state !== 'object' || !('activityListReturnTo' in state)) return '/activities';
  const value = state.activityListReturnTo;
  return typeof value === 'string' && /^\/activities(?:\?[^#]*)?$/.test(value) ? value : '/activities';
}
