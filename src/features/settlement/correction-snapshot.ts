import { useEffect } from 'react';
import { flattenPages } from '@/lib/query';

export function useReadRemainingPages({ hasNextPage, isFetching, isError, fetchNextPage }: {
  hasNextPage: boolean;
  isFetching: boolean;
  isError: boolean;
  fetchNextPage: () => Promise<unknown>;
}) {
  useEffect(() => {
    if (hasNextPage && !isFetching && !isError) void fetchNextPage();
  }, [hasNextPage, isFetching, isError, fetchNextPage]);
}

export function completeSnapshot<T extends { id: string }, R extends { contentHash: string }>(
  pages: { report: R; page: number; pageSize: number; total: number; items: T[] }[] | undefined,
) {
  const first = pages?.[0];
  if (!first || !/^[a-f0-9]{64}$/.test(first.report.contentHash)) return null;
  if (pages.some((page, index) => page.page !== index + 1 || page.pageSize !== first.pageSize ||
      page.total !== first.total || page.report.contentHash !== first.report.contentHash)) return null;
  const rows = flattenPages(pages);
  if (rows.length !== first.total || new Set(rows.map((row) => row.id)).size !== first.total) return null;
  return { head: first.report, rows };
}
