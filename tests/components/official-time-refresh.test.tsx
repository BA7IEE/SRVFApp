import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { qk } from '@/api/query';
import { useParticipationSummary, ledgerKeys } from '@/features/ledger/api';
import { ApiError } from '@/api/errors';
import { toast } from '@/ui/Toast';
import { useCommitCorrection, useInvalidateFacts, usePrepareCorrection } from '@/features/settlement/api';

it('更正后同时刷新已缓存的个人汇总、分录与证明，跨账号操作后重进仍重读', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30000 } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const proof = ledgerKeys.proof('2020-03-01', '2020-03-02');
  client.setQueryData(proof, {});
  client.setQueryData(ledgerKeys.entries(), {});
  let hours = '1';
  const spy = vi.spyOn(api.app, 'AppMyParticipationSummaryControllerParticipationSummary')
    .mockImplementation(async () => ({ data: { totalServiceHours: hours, ledgerTotals: { committedServiceHours: '1' } } }) as never);
  try {
    const { result, unmount } = renderHook(() => ({ summary: useParticipationSummary(), refresh: useInvalidateFacts('test') }), { wrapper });
    await waitFor(() => expect(result.current.summary.data?.totalServiceHours).toBe('1'));
    hours = '0.98';
    act(() => result.current.refresh());
    expect(client.getQueryState(proof)?.isInvalidated).toBe(true);
    expect(client.getQueryState(ledgerKeys.entries())?.isInvalidated).toBe(true);
    await waitFor(() => expect(result.current.summary.data?.totalServiceHours).toBe('0.98'));
    unmount();
    client.setQueryData(qk.participationSummary, { totalServiceHours: '1' });
    const next = renderHook(() => useParticipationSummary(), { wrapper });
    await waitFor(() => expect(next.result.current.data?.totalServiceHours).toBe('0.98'));
    next.unmount();
  } finally {
    spy.mockRestore();
    client.clear();
  }
});

it('准备和过期结果只留在当前更正，生效时不叠加旧提示，其他错误仍告知', async () => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const error = vi.spyOn(toast, 'error').mockImplementation(() => {});
  const success = vi.spyOn(toast, 'success').mockImplementation(() => {});
  const stale = new ApiError({ code: 20084, status: 409, message: '入账基线已变' });
  const other = new ApiError({ code: 50000, status: 500, message: '处理失败' });
  vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionControllerPrepare').mockResolvedValue({ data: {} } as never);
  vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionControllerCommit')
    .mockRejectedValueOnce(stale).mockResolvedValueOnce({ data: {} } as never).mockRejectedValueOnce(other);
  const { result, unmount } = renderHook(() => ({ prep: usePrepareCorrection('act'), commit: useCommitCorrection('act') }), { wrapper });
  const vars = { requestId: 'req', expectedBaseSettlementVersionId: 'settled' };
  const old = { ...vars, correctionApplicationId: 'old', postingBatchId: 'old-batch' };
  try {
    await act(async () => { await result.current.prep.mutateAsync(vars); });
    await act(async () => { await expect(result.current.commit.mutateAsync(old)).rejects.toBe(stale); });
    expect(error).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    await act(async () => { await result.current.prep.mutateAsync(vars); });
    await act(async () => { await result.current.commit.mutateAsync({ ...old, correctionApplicationId: 'new', postingBatchId: 'new-batch' }); });
    expect(success.mock.calls).toEqual([['更正已生效']]);
    await act(async () => { await expect(result.current.commit.mutateAsync({ ...old, requestId: 'other' })).rejects.toBe(other); });
    expect(error).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    vi.restoreAllMocks();
    client.clear();
  }
});
