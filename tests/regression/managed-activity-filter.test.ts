import { expect, test } from 'vitest';
import {
  MANAGED_ACTIVITY_FILTERS,
  managedReturnSearch,
  managedActivityFilterSearch,
  readManagedActivityFilter,
} from '@/features/manage/managed-activity-filter';

test.each(MANAGED_ACTIVITY_FILTERS.map(({ value }) => value))(
  'round-trips the supported management filter %s from the URL',
  (filter) => {
    const search = managedActivityFilterSearch(filter);
    expect(readManagedActivityFilter(new URLSearchParams(search))).toBe(filter);
    expect(search).toBe(filter === 'all' ? '' : `?listStatus=${filter}`);
  },
);

test.each(['', '?changeReview=1', '?listStatus=missing', '?listStatus=%2Fmy'])(
  'returns to the unfiltered list for a direct or invalid URL %s',
  (search) => {
    const filter = readManagedActivityFilter(new URLSearchParams(search));
    expect(filter).toBe('all');
    expect(managedActivityFilterSearch(filter)).toBe('');
  },
);

test('现场与报名返回仅保留当前管理筛选', () => {
  expect(managedReturnSearch(new URLSearchParams('listStatus=published&sessionId=x&changeReview=1'))).toBe('?listStatus=published');
  expect(managedReturnSearch(new URLSearchParams('listStatus=//outside&next=/login'))).toBe('');
});
