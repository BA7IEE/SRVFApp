/** 内容详情返回内容列表时保留来源的类型与关键词条件。 */
export function contentListReturnPath(state: unknown): string {
  if (!state || typeof state !== 'object' || !('contentListReturnTo' in state)) return '/contents';
  const value = (state as { contentListReturnTo?: unknown }).contentListReturnTo;
  return typeof value === 'string' && /^\/contents(?:\?[^#\s]*)?$/.test(value) ? value : '/contents';
}
