import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import type { AppMyRegistrationListItemDto } from '@/api/generated/app/types';
import { useActivityTitles } from '@/features/ledger/api';

afterEach(() => vi.restoreAllMocks());

describe('账本活动名称', () => {
  it('读取所有报名分页，包含第 101 条活动', async () => {
    const rows = Array.from({ length: 101 }, (_, index) => ({
      activityId: `activity-${index + 1}`,
      activityTitle: `活动 ${index + 1}`,
    })) as AppMyRegistrationListItemDto[];
    const list = vi.spyOn(api.app, 'AppMyRegistrationsControllerListMy').mockImplementation(
      async (query) =>
        ({
          code: 0,
          message: 'ok',
          requestId: 'test',
          data: {
            items: rows.slice(((query?.page ?? 1) - 1) * 100, (query?.page ?? 1) * 100),
            page: query?.page ?? 1,
            pageSize: 100,
            total: rows.length,
          },
        }) as unknown as Awaited<ReturnType<typeof api.app.AppMyRegistrationsControllerListMy>>,
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useActivityTitles(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toContainEqual(expect.objectContaining({ activityTitle: '活动 101' }));
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenLastCalledWith({ page: 2, pageSize: 100 });
  });
});
