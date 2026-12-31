import { useInfiniteQuery, useMutation, type QueryKey, type UseMutationOptions } from '@tanstack/react-query';
import { errorMessage } from '@/api/errors';
import { IdentityChangedError } from '@/api/auth-bridge';
import { withSignal } from '@/api/transport';
import type { PageResult } from '@/api/generated/shared/types';
import { toast } from '@/ui/Toast';

/** 分页列表：返回的 data.pages 可用 flattenPages 摊平。 */
export function useInfiniteList<T>(
  queryKey: QueryKey,
  fetchPage: (page: number, signal?: AbortSignal) => Promise<PageResult<T>>,
  enabled = true,
  options: { gcTime?: number; staleTime?: number } = {},
) {
  return useInfiniteQuery({
    ...options,
    queryKey,
    enabled,
    initialPageParam: 1,
    queryFn: ({ pageParam, signal }) => withSignal(signal, () => fetchPage(pageParam, signal)),
    getNextPageParam: (last) => (last.page * last.pageSize < last.total ? last.page + 1 : undefined),
  });
}

export function flattenPages<T>(pages: PageResult<T>[] | undefined): T[] {
  return pages?.flatMap((page) => page.items) ?? [];
}

type AppMutationOptions<TData, TVars> = UseMutationOptions<TData, unknown, TVars> & {
  /** 成功时的提示；不传则不提示。 */
  successMessage?: string;
  /** 失败时的补充说明；默认只显示服务端消息。 */
  errorHint?: string;
  /** 页面已行内处理失败反馈时，可以只关闭这个操作的浮层。 */
  showErrorToast?: boolean;
};

/** 写操作：失败默认弹提示，成功按需提示。 */
export function useAppMutation<TData, TVars>(options: AppMutationOptions<TData, TVars>) {
  const { successMessage, errorHint, showErrorToast = true, onSuccess, onError, ...rest } = options;
  return useMutation<TData, unknown, TVars>({
    ...rest,
    onSuccess: (data, variables, onMutateResult, context) => {
      if (successMessage) toast.success(successMessage);
      void onSuccess?.(data, variables, onMutateResult, context);
    },
    onError: (error, variables, onMutateResult, context) => {
      if (error instanceof IdentityChangedError) return;
      if (showErrorToast) toast.error(errorMessage(error), errorHint);
      void onError?.(error, variables, onMutateResult, context);
    },
  });
}
