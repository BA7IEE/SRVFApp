import type { AppMyActivityBatchJobListItemDto } from '@/api/client';
import { isApiError } from '@/api/errors';
import { fmtDateTime } from '@/lib/format';
import { BATCH_JOB_STATUS, batchJobTypeLabel, labelOf, toneOf } from '@/lib/labels';
import { Button, LoadMore, StatusBadge } from '@/ui';

export function accessLost(error: unknown) {
  return isApiError(error) && [401, 403, 404].includes(error.status);
}

export function BatchJobSummary({ job, compact = false }: { job: AppMyActivityBatchJobListItemDto; compact?: boolean }) {
  const state = job.statusCode;
  const active = state === 'pending' || state === 'processing';
  const remaining = job.total - job.succeeded - job.failed - job.skipped;
  return (
    <div className="space-y-1.5 wrap-anywhere">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <strong>{batchJobTypeLabel(job.jobTypeCode, job.isSettlementDraftGeneration)}</strong>
        <StatusBadge tone={toneOf(BATCH_JOB_STATUS, state)}>
          {state === 'dead' ? '处理已停止' : labelOf(BATCH_JOB_STATUS, state)}
        </StatusBadge>
      </div>
      <p className="text-sm text-ink-2">{fmtDateTime(job.createdAt)} 创建</p>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm tabular">
        <span>共 {job.total} 项</span>
        {active && remaining > 0 && <span className="text-navy">未完成 {remaining}</span>}
        {state === 'cancelled' && remaining > 0 && <span>未执行 {remaining}</span>}
        <span className={job.failed ? 'font-medium text-danger-ink' : undefined}>失败 {job.failed}</span>
        <span>成功 {job.succeeded}</span>
        {job.skipped > 0 && <span>跳过 {job.skipped}</span>}
      </div>
      <p className={compact ? 'line-clamp-2' : undefined}>{job.activity.title}</p>
      <div className="text-sm text-ink-2">
        <p>活动号 {job.activity.id}</p>
        <p>任务号 {job.jobId}</p>
      </div>
    </div>
  );
}

export function JobPages({ query }: { query: {
  isFetchNextPageError: boolean;
  hasNextPage: boolean;
  isFetching: boolean;
  fetchNextPage: (options: { cancelRefetch: boolean }) => Promise<unknown>;
} }) {
  const more = () => void query.fetchNextPage({ cancelRefetch: false });
  return query.isFetchNextPageError ? (
    <div className="space-y-2 p-3">
      <p role="alert" className="text-sm text-warn-ink">下一页没能加载，已读内容仍在。</p>
      <Button variant="secondary" block disabled={query.isFetching} onClick={more}>重新加载更多</Button>
    </div>
  ) : <LoadMore hasMore={query.hasNextPage} loading={query.isFetching} onClick={more} />;
}
