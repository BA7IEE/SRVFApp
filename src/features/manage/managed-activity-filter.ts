export const MANAGED_ACTIVITY_FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'draft', label: '我的草稿' },
  { value: 'review', label: '已送审' },
  { value: 'published', label: '已发布' },
  { value: 'ended', label: '已结束' },
  { value: 'cancelled', label: '已取消' },
  { value: 'archived', label: '已归档' },
] as const;

export type ManagedActivityFilter = (typeof MANAGED_ACTIVITY_FILTERS)[number]['value'];

const QUERY_KEY = 'listStatus';

export function readManagedActivityFilter(search: URLSearchParams): ManagedActivityFilter {
  const value = search.get(QUERY_KEY);
  return MANAGED_ACTIVITY_FILTERS.find((filter) => filter.value === value)?.value ?? 'all';
}

export function managedActivityFilterSearch(filter: ManagedActivityFilter): string {
  return filter === 'all' ? '' : `?${QUERY_KEY}=${filter}`;
}

/** 子页只带回经过核对的管理列表筛选，不透传其他业务参数。 */
export function managedReturnSearch(search: URLSearchParams) {
  return managedActivityFilterSearch(readManagedActivityFilter(search));
}
