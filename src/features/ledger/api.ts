import { useEffect } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AppMyCertificateDto,
  AppMyInsuranceDto,
  AppMyRegistrationListItemDto,
  AppParticipationLedgerEntryDto,
  CreateAppMeInsuranceDto,
  UpdateAppMeInsuranceDto,
} from '@/api/generated/app/types';
import { api } from '@/api/client';
import { qk } from '@/api/query';
import { withSignal } from '@/api/transport';
import { useAppMutation, useInfiniteList } from '@/lib/query';

/**
 * 账本域的查询键与 hooks：参与汇总、账本分录、时长证明、证书、自购保险。
 * 参与汇总沿用共享键 qk.participationSummary（首页也在读），其余键以 ['ledger', ...] 开头。
 */
export const ledgerKeys = {
  entries: () => ['ledger', 'entries'] as const,
  proof: (dateFrom: string, dateTo: string) => ['ledger', 'proof', dateFrom, dateTo] as const,
  certificates: (certStatusCode: string) => ['ledger', 'certificates', certStatusCode] as const,
  insurances: () => ['ledger', 'insurances'] as const,
  /** 活动 id → 活动名称（账本分录与证明分项只带活动 id）。 */
  activityTitles: () => ['ledger', 'activity-titles'] as const,
};

/** 后端分页上限 100；账本分录一次取满，减少来回。 */
const LEDGER_PAGE_SIZE = 100;
const PROOF_PAGE_SIZE = 50;
const LIST_PAGE_SIZE = 50;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/u;

/** 时长证明的日期范围：起 ≤ 止，且不超过 366 天（后端 20238）。 */
export function isValidProofRange(dateFrom: string, dateTo: string): boolean {
  if (!DATE_SHAPE.test(dateFrom) || !DATE_SHAPE.test(dateTo)) return false;
  const from = Date.parse(`${dateFrom}T00:00:00.000Z`);
  const to = Date.parse(`${dateTo}T00:00:00.000Z`);
  return Number.isFinite(from) && Number.isFinite(to) && from <= to && (to - from) / DAY_MS + 1 <= 366;
}

export function useParticipationSummary() {
  return useQuery({
    queryKey: qk.participationSummary,
    queryFn: async () => (await api.app.AppMyParticipationSummaryControllerParticipationSummary()).data,
  });
}

/**
 * 已生效的账本分录。
 *
 * 后端只按账本日升序分页（没有倒序与日期过滤），所以这里先取第 1 页拿到 total；
 * 有多页时，下一页直接跳到最新一页，再逐页往回翻。展示时由调用方按账本日倒序排列。
 * 第 1 页只有在往回翻到第 2 页后才参与展示，中间没翻到的页不参与，避免跳序。
 */
export function useLedgerEntries() {
  const query = useInfiniteQuery({
    queryKey: ledgerKeys.entries(),
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) =>
      withSignal(signal, () =>
        api.app
          .AppMyParticipationLedgerControllerList({ page: pageParam, pageSize: LEDGER_PAGE_SIZE })
          .then((response) => response.data),
      ),
    getNextPageParam: (last) => {
      const lastPage = Math.max(1, Math.ceil(last.total / last.pageSize));
      if (lastPage === 1) return undefined;
      if (last.page === 1) return lastPage;
      return last.page > 2 ? last.page - 1 : undefined;
    },
  });
  const pages = query.data?.pages ?? [];
  const { fetchNextPage, hasNextPage, isFetchingNextPage } = query;

  // 第一页是较早的一段：有多页时立刻把最新一页取回来，首屏就是最新的分录。
  useEffect(() => {
    if (pages.length === 1 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [pages.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  const run = pages.slice(1);
  const contiguous = run.length === 0 ? pages[0]?.page === 1 : run[run.length - 1]?.page === 2;
  const items: AppParticipationLedgerEntryDto[] = (contiguous ? pages : run).flatMap((page) => page.items);
  return {
    ...query,
    items,
    total: pages[0]?.total ?? 0,
    hasMore: hasNextPage,
    /** 最新一页还没取回来（只影响首屏）。 */
    isCatchingUp: pages.length === 1 && hasNextPage,
  };
}

/**
 * 正式参与时长证明：汇总（各分类秒数、摘要）在每一页都带着，分项按页加载。
 * 响应不是通用的 PageResult 形状，所以直接用 useInfiniteQuery。
 */
export function useTimeProof(dateFrom: string, dateTo: string) {
  return useInfiniteQuery({
    queryKey: ledgerKeys.proof(dateFrom, dateTo),
    initialPageParam: 1,
    enabled: isValidProofRange(dateFrom, dateTo),
    queryFn: ({ pageParam, signal }) =>
      withSignal(signal, () =>
        api.app
          .AppMyParticipationLedgerControllerProof({
            page: pageParam,
            pageSize: PROOF_PAGE_SIZE,
            dateFrom,
            dateTo,
          })
          .then((response) => response.data),
      ),
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
  });
}

export type CertificateStatus = 'pending' | 'verified' | 'expired' | 'rejected';

export function useCertificates(certStatusCode: CertificateStatus | '') {
  return useInfiniteList<AppMyCertificateDto>(ledgerKeys.certificates(certStatusCode), (page) =>
    api.app
      .AppMyCertificatesControllerListMyCertificates({
        page,
        pageSize: LIST_PAGE_SIZE,
        ...(certStatusCode ? { certStatusCode } : {}),
      })
      .then((response) => response.data),
  );
}

export function useInsurances() {
  return useInfiniteList<AppMyInsuranceDto>(ledgerKeys.insurances(), (page) =>
    api.app
      .AppMeInsurancesControllerList({ page, pageSize: LIST_PAGE_SIZE })
      .then((response) => response.data),
  );
}

/** 活动名称只作展示：取不到时调用方回退到活动 id，不阻塞账本。 */
export function useActivityTitles() {
  return useQuery({
    queryKey: ledgerKeys.activityTitles(),
    queryFn: async () => {
      const { data } = await api.app.AppMyRegistrationsControllerListMy({ page: 1, pageSize: 100 });
      const rows: AppMyRegistrationListItemDto[] = data.items;
      return rows;
    },
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** 保险变化会影响报名资格：连带刷新活动的保险资格查询。 */
function invalidateInsurance(queryClient: ReturnType<typeof useQueryClient>): void {
  void queryClient.invalidateQueries({ queryKey: ledgerKeys.insurances() });
  void queryClient.invalidateQueries({ queryKey: ['activities', 'insurance'] });
}

export function useCreateInsurance() {
  const queryClient = useQueryClient();
  return useAppMutation({
    mutationFn: (body: CreateAppMeInsuranceDto) =>
      api.app.AppMeInsurancesControllerCreate(body).then((response) => response.data),
    successMessage: '保险已提交，审核通过后才能用于报名',
    onSuccess: () => invalidateInsurance(queryClient),
  });
}

export function useUpdateInsurance() {
  const queryClient = useQueryClient();
  return useAppMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateAppMeInsuranceDto }) =>
      api.app.AppMeInsurancesControllerUpdate(id, body).then((response) => response.data),
    successMessage: '保险信息已更新，等待重新审核',
    onSuccess: () => invalidateInsurance(queryClient),
  });
}

export function useDeleteInsurance() {
  const queryClient = useQueryClient();
  return useAppMutation({
    mutationFn: ({ id, expectedVersion }: { id: string; expectedVersion: number }) =>
      api.app.AppMeInsurancesControllerSoftDelete(id, { expectedVersion }).then((response) => response.data),
    successMessage: '保险已删除',
    onSuccess: () => invalidateInsurance(queryClient),
  });
}
