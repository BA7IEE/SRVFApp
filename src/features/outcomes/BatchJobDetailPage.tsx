import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ListChecks } from 'lucide-react';
import { api } from '@/api/client';
import { isApiError } from '@/api/errors';
import { fmtDateTime } from '@/lib/format';
import { BATCH_JOB_STATUS, batchJobTypeLabel, labelOf, toneOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { flattenPages, useAppMutation } from '@/lib/query';
import {
  Button,
  Card,
  Chip,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  KeyValue,
  List,
  ListRow,
  LoadMore,
  Meter,
  Section,
  Skeleton,
  SkeletonList,
  StatusBadge,
  TopBar,
} from '@/ui';
import { batchJobKeys, useBatchJob, useBatchJobItems } from './api';

const ITEM_FILTERS = [
  { value: undefined, label: '全部' },
  { value: 'failed', label: '失败' },
  { value: 'pending', label: '排队' },
  { value: 'succeeded', label: '成功' },
  { value: 'skipped', label: '跳过' },
] as const;

type ItemFilter = (typeof ITEM_FILTERS)[number]['value'];

function jobItemTitle(jobType: string, key: string) {
  const pattern =
    jobType === 'import_preview'
      ? /^line:([1-9][0-9]{0,8})$/
      : jobType === 'import_execute'
        ? /^preview:[^:]+:line:([1-9][0-9]{0,8})$/
        : undefined;
  const line = pattern?.exec(key)?.[1];
  return line ? `第 ${line} 行` : key;
}

/** 单个批任务：进度、逐项结果，以及「重试失败项 / 取消」两个人工动作。 */
export default function BatchJobDetailPage() {
  const { jobId = '' } = useParams();
  const queryClient = useQueryClient();
  const job = useBatchJob(jobId);
  const [filter, setFilter] = useState<ItemFilter>(undefined);
  const cancelled = job.data?.statusCode === 'cancelled';
  const activeFilter = cancelled && filter === 'pending' ? undefined : filter;
  const items = useBatchJobItems(jobId, activeFilter);
  const rows = flattenPages(items.data?.pages);
  const [retryOpen, setRetryOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: batchJobKeys.all });

  const retry = useAppMutation({
    mutationFn: () =>
      api.app.AppMyActivityBatchJobsControllerRetryFailed(jobId).then((response) => response.data),
    successMessage: '失败项已重新排队',
    onSuccess: () => {
      void invalidate();
      setRetryOpen(false);
    },
  });
  const cancel = useAppMutation({
    mutationFn: () => api.app.AppMyActivityBatchJobsControllerCancel(jobId).then((response) => response.data),
    successMessage: '任务已取消',
    onSuccess: () => {
      void invalidate();
      setCancelOpen(false);
    },
  });

  const header = <TopBar title="任务详情" back="/manage/jobs" />;

  if (job.isPending) {
    return (
      <div>
        {header}
        <div className="space-y-4 px-4 pt-4" aria-hidden>
          <Skeleton className="h-36 rounded-card" />
          <SkeletonList rows={4} />
        </div>
      </div>
    );
  }

  if (job.isError || !job.data) {
    const missing = isApiError(job.error) && job.error.isNotFound;
    return (
      <div>
        {header}
        {missing ? (
          <EmptyState
            icon={<ListChecks size={22} />}
            title="找不到这个任务"
            description="它可能已被删除，或者不在你负责的活动范围内。"
            className="pt-16"
          />
        ) : (
          <ErrorState error={job.error} onRetry={() => void job.refetch()} className="pt-16" />
        )}
      </div>
    );
  }

  const data = job.data;
  const tone = data.failed > 0 ? 'warn' : data.statusCode === 'succeeded' ? 'ok' : 'navy';

  return (
    <div>
      {header}
      <div className="space-y-6 pt-4 pb-8">
        <Section>
          <Card>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-medium text-ink-2">
                  {batchJobTypeLabel(data.jobTypeCode, data.isSettlementDraftGeneration)}
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-hero font-semibold tracking-tight text-ink">{data.succeeded}</span>
                  <span className="text-md font-medium text-ink-2">/ {data.total} 项成功</span>
                </div>
              </div>
              <StatusBadge tone={toneOf(BATCH_JOB_STATUS, data.statusCode)} size="md">
                {labelOf(BATCH_JOB_STATUS, data.statusCode)}
              </StatusBadge>
            </div>
            <Meter
              className="mt-3"
              value={data.succeeded}
              max={data.total}
              tone={tone}
              label="成功进度"
              valueLabel={`${data.succeeded}/${data.total}`}
            />
            <p className="mt-3 text-sm text-ink-2">{data.leaseStateText}</p>
            <p className="mt-1 text-sm text-ink-2">{data.retryStateText}</p>
            {(data.retryFailedAllowed || data.cancelAllowed) && (
              <div className="mt-4 flex flex-wrap gap-2">
                {data.retryFailedAllowed && (
                  <Button variant="primary" onClick={() => setRetryOpen(true)}>
                    重试失败项
                  </Button>
                )}
                {data.cancelAllowed && (
                  <Button
                    variant={data.retryFailedAllowed ? 'danger' : 'primary'}
                    onClick={() => setCancelOpen(true)}
                  >
                    取消任务
                  </Button>
                )}
              </div>
            )}
          </Card>
        </Section>

        <Section title="任务信息">
          <Card>
            <KeyValue
              items={[
                {
                  label: '活动',
                  value: (
                    <Link
                      to={`/manage/activities/${data.activity.id}`}
                      className="text-navy underline-offset-2 hover:underline"
                    >
                      {data.activity.title}
                    </Link>
                  ),
                },
                { label: '发起人', value: data.createdBy?.label ?? '—' },
                { label: '失败', value: data.failed },
                { label: '跳过', value: data.skipped },
                { label: '创建时间', value: fmtDateTime(data.createdAt) },
                {
                  label: '开始时间',
                  value: asText(data.startedAt) ? fmtDateTime(asText(data.startedAt)) : '尚未开始',
                },
                {
                  label: '结束时间',
                  value: asText(data.completedAt) ? fmtDateTime(asText(data.completedAt)) : '尚未结束',
                },
              ]}
            />
          </Card>
        </Section>

        <Section
          title="逐项结果"
          hint={items.data?.pages[0] ? `共 ${items.data.pages[0].total} 项` : undefined}
        >
          <div className="mb-2.5 flex gap-2 overflow-x-auto pb-1">
            {ITEM_FILTERS.filter((option) => !cancelled || option.value !== 'pending').map((option) => (
              <Chip
                key={option.label}
                selected={activeFilter === option.value}
                onClick={() => setFilter(option.value)}
              >
                {option.label}
              </Chip>
            ))}
          </div>
          {items.isPending ? (
            <SkeletonList rows={4} />
          ) : items.isError ? (
            <ErrorState error={items.error} onRetry={() => void items.refetch()} />
          ) : rows.length === 0 ? (
            <Card>
              <p className="text-sm text-ink-2">
                {activeFilter ? '这个状态下没有项目。' : '这个任务没有逐项记录。'}
              </p>
            </Card>
          ) : (
            <Card flush>
              <List>
                {rows.map((item) => {
                  const message = asText(item.safeMessage);
                  const unprocessed = cancelled && (item.statusCode === 'pending' || item.statusCode === 'processing');
                  return (
                    <ListRow
                      key={item.itemId}
                      title={
                        data.isSettlementDraftGeneration && item.itemKey === 'generate'
                          ? '生成结算草稿'
                          : jobItemTitle(data.jobTypeCode, item.itemKey)
                      }
                      subtitle={
                        <>
                          <span className="block">已尝试 {item.attempts} 次</span>
                          {message && <span className="mt-0.5 block text-danger-ink">{message}</span>}
                        </>
                      }
                      meta={
                        <StatusBadge tone={unprocessed ? 'neutral' : toneOf(BATCH_JOB_STATUS, item.statusCode)}>
                          {unprocessed ? '未执行' : labelOf(BATCH_JOB_STATUS, item.statusCode)}
                        </StatusBadge>
                      }
                      chevron={false}
                    />
                  );
                })}
              </List>
              <LoadMore
                loading={items.isFetchingNextPage}
                hasMore={!!items.hasNextPage}
                onClick={() => void items.fetchNextPage()}
              />
            </Card>
          )}
        </Section>
      </div>

      <ConfirmDialog
        open={retryOpen}
        title="重试失败项"
        description={`${data.failed} 个失败项会重新排队，已成功的 ${data.succeeded} 项不会重复执行。`}
        confirmLabel="重试失败项"
        loading={retry.isPending}
        onConfirm={() => retry.mutate()}
        onCancel={() => setRetryOpen(false)}
      />

      <ConfirmDialog
        open={cancelOpen}
        title="取消任务"
        description="任务会停止，已成功的项目保留，未处理的项目不再执行。"
        confirmLabel="取消任务"
        danger
        loading={cancel.isPending}
        onConfirm={() => cancel.mutate()}
        onCancel={() => setCancelOpen(false)}
      />
    </div>
  );
}
