import { QueryClient } from '@tanstack/react-query';
import { isApiError } from './errors';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => isApiError(error) && error.isRetryable && failureCount < 2,
    },
    mutations: { retry: false },
  },
});

/** 跨 feature 共用的查询键。feature 自己的键请在各自 api.ts 里定义，保持前缀一致。 */
export const qk = {
  me: ['me'] as const,
  capabilities: ['me', 'capabilities'] as const,
  profile: ['me', 'profile'] as const,
  unreadCount: ['notifications', 'unread-count'] as const,
  participationSummary: ['my', 'participation-summary'] as const,
};

export function pageParams(page: number, pageSize: number) {
  return { page, pageSize };
}
