import { useSearchParams } from 'react-router-dom';
import { ListChecks } from 'lucide-react';
import { fmtRelative } from '@/lib/format';
import { BATCH_JOB_STATUS, batchJobTypeLabel, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import {
  Card,
  EmptyState,
  ErrorState,
  List,
  ListRow,
  LoadMore,
  Meter,
  SkeletonList,
  StatusBadge,
  TopBar,
} from '@/ui';
import { useBatchJobs } from './api';

/** 我责任范围内的后台批任务：谁在跑、跑到哪、要不要人工介入。 */
export default function BatchJobsPage() {
  const [params] = useSearchParams();
  const activityId = params.get('activityId') ?? undefined;
  const jobs = useBatchJobs(activityId);
  const items = flattenPages(jobs.data?.pages);

  return (
    <div>
      <TopBar title="批任务" subtitle={activityId ? '只看这个活动' : '我负责的活动'} back="/manage" />
      {jobs.isPending ? (
        <div className="px-4 pt-4">
          <SkeletonList rows={5} />
        </div>
      ) : jobs.isError ? (
        <ErrorState error={jobs.error} onRetry={() => void jobs.refetch()} className="pt-16" />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<ListChecks size={22} />}
          title="没有批任务"
          description="结算准备、批量代签、导入导出这类后台任务开始后，会出现在这里。"
          className="pt-16"
        />
      ) : (
        <div className="px-4 pt-4 pb-8">
          <Card flush>
            <List>
              {items.map((job) => (
                <ListRow
                  key={job.jobId}
                  to={`/manage/jobs/${job.jobId}`}
                  title={batchJobTypeLabel(job.jobTypeCode, job.isSettlementDraftGeneration)}
                  subtitle={
                    <>
                      <span className="block truncate">{job.activity.title}</span>
                      <span className="mt-1 block text-xs text-ink-3">{fmtRelative(job.createdAt)}</span>
                      {/* 进度条占满一行：活动名和进度都不必让位给右侧的徽标。 */}
                      <span className="mt-1.5 block">
                        <Meter
                          value={job.succeeded}
                          max={job.total}
                          size="sm"
                          tone={job.failed > 0 ? 'warn' : job.statusCode === 'succeeded' ? 'ok' : 'navy'}
                          label={
                            <span className="text-xs">
                              {job.succeeded}/{job.total}
                            </span>
                          }
                        />
                      </span>
                    </>
                  }
                  meta={
                    <StatusBadge tone={toneOf(BATCH_JOB_STATUS, job.statusCode)}>
                      {labelOf(BATCH_JOB_STATUS, job.statusCode)}
                    </StatusBadge>
                  }
                />
              ))}
            </List>
            <LoadMore
              loading={jobs.isFetchingNextPage}
              hasMore={!!jobs.hasNextPage}
              onClick={() => void jobs.fetchNextPage()}
            />
          </Card>
        </div>
      )}
    </div>
  );
}
