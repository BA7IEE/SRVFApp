import type { ReactNode } from 'react';
import { AlertTriangle, Inbox, RefreshCw } from 'lucide-react';
import { errorMessage } from '@/api/errors';
import { cn } from '@/lib/cn';

export function Spinner({ size = 18, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={cn('animate-spin', className)}
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.22" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden className={cn('animate-pulse rounded-[10px] bg-surface-3/90', className)} />;
}

/** 列表骨架：行高与真实 ListRow 一致，避免加载完成后跳动。 */
export function SkeletonList({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div
      className={cn(
        'divide-y divide-hairline overflow-hidden rounded-card border border-hairline bg-surface shadow-card',
        className,
      )}
      aria-hidden
    >
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 px-4 py-3.5">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-10 text-center', className)}>
      <div className="mb-3.5 flex size-14 items-center justify-center rounded-2xl bg-surface-2 text-ink-3 ring-1 ring-hairline">
        {icon ?? <Inbox size={24} />}
      </div>
      <p className="text-md font-semibold text-ink">{title}</p>
      {description && <p className="mt-1.5 max-w-[26em] text-sm leading-relaxed text-ink-2">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title = '加载失败',
  description,
  error,
  onRetry,
  className,
}: {
  title?: string;
  description?: string;
  error?: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center px-6 py-10 text-center', className)} role="alert">
      <div className="mb-3.5 flex size-14 items-center justify-center rounded-2xl bg-danger-tint text-danger ring-1 ring-danger/15">
        <AlertTriangle size={24} />
      </div>
      <p className="text-md font-semibold text-ink">{title}</p>
      <p className="mt-1.5 max-w-[26em] text-sm leading-relaxed text-ink-2">{description ?? errorMessage(error)}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 inline-flex min-h-11 items-center gap-1.5 rounded-control border border-hairline-strong bg-surface px-4 text-sm font-semibold text-ink shadow-xs transition-all active:scale-[0.985] active:bg-surface-2"
        >
          <RefreshCw size={15} />
          重新加载
        </button>
      )}
    </div>
  );
}

/** 加载 / 错误 / 空 三态的统一包装。 */
export function PageState({
  loading,
  error,
  empty,
  onRetry,
  skeleton,
  emptyState,
  children,
}: {
  loading: boolean;
  error?: unknown;
  empty?: boolean;
  onRetry?: () => void;
  skeleton?: ReactNode;
  emptyState?: ReactNode;
  children: ReactNode;
}) {
  if (loading) return <>{skeleton ?? <SkeletonList />}</>;
  if (error) return <ErrorState error={error} onRetry={onRetry} />;
  if (empty) return <>{emptyState ?? <EmptyState title="暂无内容" />}</>;
  return <>{children}</>;
}

/** 分页列表底部的「加载更多」。 */
export function LoadMore({
  loading,
  hasMore,
  onClick,
  endLabel = '没有更多了',
  className,
}: {
  loading: boolean;
  hasMore: boolean;
  onClick: () => void;
  endLabel?: string;
  className?: string;
}) {
  if (!hasMore) {
    return (
      <p className={cn('py-5 text-center text-xs text-ink-3', className)}>
        {endLabel}
      </p>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={loading}
      className={cn(
        'mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-control border border-hairline bg-surface/80 py-2.5 text-sm font-medium text-navy transition-colors active:bg-surface-2 disabled:opacity-60',
        className,
      )}
    >
      {loading && <Spinner size={15} />}
      {loading ? '加载中' : '加载更多'}
    </button>
  );
}
