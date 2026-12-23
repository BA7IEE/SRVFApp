import { useMemo } from 'react';
import type { AppTimeSettlementRevisionDto } from '@/api/generated/app/types';
import type { PageResult } from '@/api/generated/shared/types';
import { flattenPages } from '@/lib/query';
import { useTimeBuckets } from './api';
import { useReadRemainingPages } from './correction-snapshot';

export function validPages<T>(pages: PageResult<T>[] | undefined) {
  const first = pages?.[0];
  return (
    !!first &&
    Number.isSafeInteger(first.pageSize) &&
    first.pageSize > 0 &&
    Number.isSafeInteger(first.total) &&
    first.total >= 0 &&
    pages.every(
      (page, index) =>
        page.page === index + 1 &&
        page.total === first.total &&
        page.pageSize === first.pageSize &&
        page.items.length === Math.min(page.pageSize, first.total - index * page.pageSize),
    )
  );
}

export function completeRows<T>(pages: PageResult<T>[] | undefined, key: (row: T) => string) {
  if (!pages || !validPages(pages)) return null;
  const rows = flattenPages(pages);
  if (
    rows.length !== pages[0].total ||
    rows.some((row) => !key(row)) ||
    new Set(rows.map(key)).size !== rows.length
  )
    return null;
  return rows;
}

// 草稿的考勤认定时数可能与分类计算结果不同。逐人核对和提交确认必须使用同一版、同一套秒数。
export function useRevisionHours(activityId: string, revision?: AppTimeSettlementRevisionDto) {
  const buckets = useTimeBuckets(activityId, revision?.timeRevisionId, !!revision);
  const pages = buckets.data?.pages;
  const next = !!revision && buckets.hasNextPage && validPages(pages);
  useReadRemainingPages({ ...buckets, hasNextPage: next });
  const summary = useMemo(() => {
    if (!revision || !buckets.isSuccess) return null;
    const rows = completeRows(pages, (row) => row.bucketId);
    if (rows?.length !== revision.bucketCount) return null;
    const byPerson = new Map<string, number>();
    let total = 0;
    let volunteerSeconds = 0;
    for (const row of rows) {
      const { participationIdentityId: id, recognizedSeconds: seconds } = row;
      if (
        row.timeRevisionId !== revision.timeRevisionId ||
        !id ||
        !Number.isSafeInteger(seconds) ||
        seconds < 0
      )
        return null;
      byPerson.set(id, (byPerson.get(id) ?? 0) + seconds);
      total += seconds;
      if (row.categoryCode === 'volunteer_service') volunteerSeconds += seconds;
    }
    return Number.isSafeInteger(total) ? { byPerson, total, volunteerSeconds } : null;
  }, [revision, buckets.isSuccess, pages]);
  return {
    summary,
    reading: !!revision && (buckets.isFetching || next || buckets.isPending),
    error: !!revision && buckets.isError,
    refetch: buckets.refetch,
  };
}
