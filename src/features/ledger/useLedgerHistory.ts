import { useEffect, useRef, useState } from 'react';
import type { AppParticipationLedgerEntryDto } from '@/api/generated/app/types';
import { useInfiniteQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { withSignal } from '@/api/transport';
import { ledgerKeys } from './api';

const pageSize = 100;

// 第一页只用于定位末页。按 1、末页、末页 - 1 … 2 读，直到中间连续才展示第一页。
export function useLedgerHistory(owner: string, filtering: boolean) {
  const query = useInfiniteQuery({
    queryKey: [...ledgerKeys.entries(), owner],
    initialPageParam: 1,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async ({ pageParam, signal }) => {
      const { data } = await withSignal(signal, () =>
        api.app.AppMyParticipationLedgerControllerList({ page: pageParam, pageSize }),
      );
      if (data.page !== pageParam || data.pageSize !== pageSize || !Number.isSafeInteger(data.total) || data.total < 0) {
        throw new Error('明细页码或条数不符');
      }
      const items: AppParticipationLedgerEntryDto[] = data.items;
      return { ...data, items };
    },
    getNextPageParam: (last) => {
      if (last.page > 1) return last.page > 2 ? last.page - 1 : undefined;
      return last.total > pageSize ? Math.ceil(last.total / pageSize) : undefined;
    },
  });
  const pages = query.data?.pages ?? [];
  const total = pages[0]?.total ?? 0;
  const { isFetching, isError, hasNextPage, fetchNextPage, refetch } = query;
  const isCatchingUp = pages.length === 1 && hasNextPage;
  const loaded = pages.flatMap((page) => page.items);
  const unique = new Set(loaded.map((entry) => entry.entryKey));
  const changed = pages.some((page) => page.total !== total);
  const short = pages.some((page) => page.items.length !== Math.min(pageSize, total - (page.page - 1) * pageSize));
  const duplicate = unique.size !== loaded.length;
  const missingTail = pages.length > 1 && pages[1].items.length === 0;
  const incomplete = changed || missingTail || duplicate || (!hasNextPage && (short || unique.size !== total));
  // 总数变化可能影响任何已读页。让无限查询从 1 重新定位并覆盖已读深度。
  // 同一轮只自动纠偏一次，持续变化、残页或失败交给本人决定何时重试。
  const attempted = useRef(false);
  const [checked, setChecked] = useState(false);
  const reconcile = changed || missingTail || (duplicate && !short);
  useEffect(() => {
    if (isFetching || isError) return;
    if (reconcile) {
      if (!attempted.current) {
        attempted.current = true;
        void refetch({ cancelRefetch: false }).then(() => setChecked(true));
      }
      return;
    }
    if (incomplete) return;
    if (isCatchingUp || (filtering && hasNextPage)) void fetchNextPage({ cancelRefetch: false });
  }, [pages.length, isFetching, isError, reconcile, incomplete, isCatchingUp, filtering, hasNextPage, fetchNextPage, refetch]);

  const visible = hasNextPage ? pages.slice(1).flatMap((page) => page.items) : loaded;
  return {
    ...query,
    items: [...new Map(visible.map((entry) => [entry.entryKey, entry])).values()],
    total,
    incomplete,
    reconciling: reconcile && !checked && !isError,
    isCatchingUp,
    hasMore: hasNextPage,
    fetchNextPage: () => {
      if (!isFetching) {
        attempted.current = false;
        setChecked(false);
      }
      return fetchNextPage({ cancelRefetch: false });
    },
    refetch: () => {
      if (!isFetching) {
        attempted.current = false;
        setChecked(false);
      }
      return refetch({ cancelRefetch: false });
    },
  };
}
