import { useEffect, useRef } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight, ListChecks } from 'lucide-react';
import { flattenPages } from '@/lib/query';
import { Button, EmptyState, List, SkeletonList, TopBar } from '@/ui';
import { batchJobKeys, useBatchJobs } from './api';
import { accessLost, BatchJobSummary, JobPages } from './BatchJobSummary';

export default function BatchJobsPage() {
  const [params] = useSearchParams();
  const activityId = params.get('activityId') || undefined;
  const { key } = useLocation();
  const client = useQueryClient();
  const jobs = useBatchJobs(activityId);
  const blocked = accessLost(jobs.error);
  const rows = flattenPages(jobs.data?.pages);
  const unique = new Map(rows.map(job => [job.jobId, job]));
  const links = useRef(new Map<string, HTMLAnchorElement>());

  // 翻页被拒后，后续断网不能让缓存中的旧范围重新可见。
  useEffect(() => {
    if (!blocked) return;
    const queryKey = batchJobKeys.list(activityId);
    const query = client.getQueryCache().find({ queryKey, exact: true });
    if (query && accessLost(query.state.error)) {
      query.setState({ data: undefined, dataUpdatedAt: 0 });
      client.removeQueries({ queryKey: batchJobKeys.all, type: 'inactive' });
    }
  }, [activityId, blocked, client]);

  // 外壳切页会滚到页首。按历史条目找回原任务，翻页顺序改变也不会跳到另一笔。
  useEffect(() => {
    const anchor = ['job-position', key];
    const id = client.getQueryData<string>(anchor);
    if (!id || blocked || jobs.isFetching) return;
    const link = links.current.get(id);
    if (!link) return;
    const frame = requestAnimationFrame(() => {
      link.focus({ preventScroll: true });
      link.scrollIntoView?.({ block: 'center' });
      client.removeQueries({ queryKey: anchor, exact: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [blocked, client, key, jobs.isFetching, jobs.data]);

  return (
    <div>
      <TopBar title="批任务" back="/manage" subtitle={activityId ? '当前活动' : '我负责的活动'}
        actions={<Button variant="ghost" disabled={jobs.isFetching}
          onClick={() => void jobs.refetch({ cancelRefetch: false })}>刷新列表</Button>} />
      <div className="space-y-3 px-4 pt-3 pb-10">
        {blocked ? <p role="alert">当前无法查看任务</p> : (
          <>
            {activityId && <p className="text-sm wrap-anywhere text-ink-2">当前活动号 {activityId}</p>}
            {jobs.isPaused || (jobs.isError && !jobs.isFetchNextPageError) ? (
              <p role="alert" className="text-warn-ink">
                {rows.length ? '下方是上次读取的任务。' : '暂时无法读取任务。'}联网后请刷新列表。
              </p>
            ) : jobs.isPending ? <SkeletonList rows={4} /> : !rows.length ? (
              <EmptyState icon={<ListChecks size={22} />} title="暂无批任务"
                description="当前范围内还没有可查看的任务。" />
            ) : null}
            {rows.length > 0 && (
              <List>
                {Array.from(unique.values(), job => (
                  <Link key={job.jobId} to={`/manage/jobs/${encodeURIComponent(job.jobId)}`}
                    state={{ fromJobList: true }}
                    ref={node => {
                      if (node) links.current.set(job.jobId, node);
                      else links.current.delete(job.jobId);
                    }}
                    onClick={() => client.setQueryData(['job-position', key], job.jobId)}
                    className="flex min-h-11 scroll-mt-20 items-center gap-2 px-4 py-3 focus-visible:ring-2 focus-visible:ring-inset active:bg-surface-2">
                    <div className="min-w-0 flex-1"><BatchJobSummary job={job} compact /></div>
                    <ChevronRight size={18} aria-hidden className="shrink-0 text-ink-3" />
                  </Link>
                ))}
                {!jobs.isPaused && (!jobs.isError || jobs.isFetchNextPageError) && <JobPages query={jobs} />}
              </List>
            )}
          </>
        )}
      </div>
    </div>
  );
}
