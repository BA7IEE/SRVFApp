import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { api, type AppMyActivityBatchJobDetailDto } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { fmtDateTime } from '@/lib/format';
import { batchJobItemLabel } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { flattenPages, useAppMutation } from '@/lib/query';
import { Button, Card, Chip, ConfirmDialog, KeyValue, List, Section, SkeletonList, StatusBadge, TopBar } from '@/ui';
import { batchJobKeys, useBatchJob, useBatchJobItems } from './api';
import { accessLost, BatchJobSummary, JobPages } from './BatchJobSummary';

const filters = [
  [undefined, '全部'], ['failed', '失败'], ['pending', '排队'], ['succeeded', '成功'], ['skipped', '跳过'],
] as const;
type Filter = (typeof filters)[number][0];
type Action = 'retry' | 'cancel';
const itemStatus = new Map([
  ['pending', '排队中'], ['processing', '执行中'], ['succeeded', '成功'], ['failed', '失败'], ['skipped', '已跳过'],
]);

export default function BatchJobDetailPage() {
  const { jobId = '' } = useParams();
  return <JobDetail key={jobId} jobId={jobId} />;
}

function JobDetail({ jobId }: { jobId: string }) {
  const { state } = useLocation();
  const client = useQueryClient();
  const job = useBatchJob(jobId);
  const { isFetchedAfterMount, refetch } = job;
  // 重新进入时必须读回当前资格，不能用缓存中的许可直接操作。
  useEffect(() => {
    if (!isFetchedAfterMount) void refetch({ cancelRefetch: false });
  }, [isFetchedAfterMount, refetch]);
  useEffect(() => {
    // 明细可能含可见人员名，重新进来不能沿用上次的名单或原因。
    client.removeQueries({ queryKey: [...batchJobKeys.all, 'items', jobId], type: 'inactive' });
  }, [client, jobId]);
  const data = isFetchedAfterMount && job.isSuccess && job.data.jobId === jobId ? job.data : undefined;
  const cancelled = data?.statusCode === 'cancelled';
  const [filter, setFilter] = useState<Filter>();
  const current = cancelled && filter === 'pending' ? undefined : filter;
  const items = useBatchJobItems(data ? jobId : undefined, current);
  const rows = flattenPages(items.data?.pages);
  const results = useRef<HTMLDivElement>(null);
  const [intent, setIntent] = useState<{ action: Action; snapshot: AppMyActivityBatchJobDetailDto }>();
  const lock = useRef(false);
  const mutationKey = ['batch-job-action', jobId];
  const busy = useIsMutating({ mutationKey }) > 0;
  const command = useAppMutation({
    mutationKey,
    showErrorToast: false,
    retry: false,
    networkMode: 'always',
    mutationFn: async ({ action }: { action: Action; identity: number }) => {
      const response = action === 'retry'
        ? await api.app.AppMyActivityBatchJobsControllerRetryFailed(jobId)
        : await api.app.AppMyActivityBatchJobsControllerCancel(jobId);
      return response.data;
    },
    onSettled: (result, error, request) => {
      lock.current = false;
      if (authBridge.getIdentityVersion() !== request.identity) return;
      setIntent(undefined);
      // 断包只标记旧结果失效。用户主动核对前不补写，也不提示成功。
      void client.invalidateQueries({
        queryKey: batchJobKeys.all,
        refetchType: !error && result?.jobId === jobId ? 'active' : 'none',
      });
    },
  });
  const blocked = accessLost(job.error) || accessLost(items.error) || accessLost(command.error);
  useEffect(() => {
    if (blocked) {
      client.removeQueries({ queryKey: batchJobKeys.all, type: 'inactive' });
      void client.invalidateQueries({ queryKey: batchJobKeys.all, refetchType: 'none' });
    }
  }, [blocked, client]);
  const refreshing = job.isFetching || items.isFetching;
  const uncertain = command.isError || (command.isSuccess && command.data.jobId !== jobId);
  const refresh = async () => {
    if (busy || command.isPending || refreshing) return;
    setIntent(undefined);
    const updated = await job.refetch({ cancelRefetch: false });
    if (!updated.isSuccess || updated.data.jobId !== jobId) return;
    command.reset();
    if (data) {
      await client.invalidateQueries({ queryKey: [...batchJobKeys.all, 'items', jobId] });
    }
  };
  const header = (
    <TopBar title="任务详情" back={state?.fromJobList === true ? true : '/manage/jobs'}
      actions={!blocked && (
        <Button variant="ghost" disabled={busy || command.isPending || refreshing} onClick={() => void refresh()}>刷新进度</Button>
      )} />
  );

  if (blocked) return <div>{header}<p role="alert" className="p-4">当前无法查看任务</p></div>;
  if (!data) {
    return (
      <div>{header}
        <div className="p-4">
          {job.isError || job.isPaused || isFetchedAfterMount
            ? <p role="alert">暂时无法核对这笔任务，请联网后刷新进度。</p>
            : <SkeletonList rows={3} />}
        </div>
      </div>
    );
  }

  const stale = job.isPaused || items.isError || items.isPaused;
  const ready = !stale && !uncertain && !refreshing && !busy && !command.isPending && !items.isPending;
  const retry = intent?.action === 'retry';
  const allowed = retry ? data.retryFailedAllowed : data.cancelAllowed;
  const confirm = () => {
    if (!intent || intent.snapshot !== data || !allowed || !ready || lock.current) return;
    if (client.isMutating({ mutationKey }) || client.getQueryData(batchJobKeys.detail(jobId)) !== data) return;
    lock.current = true;
    command.mutate({ action: intent.action, identity: authBridge.getIdentityVersion() });
  };
  const inspectFailures = () => {
    setFilter('failed');
    results.current?.focus({ preventScroll: true });
    results.current?.scrollIntoView?.({ block: 'start' });
  };

  return (
    <div>
      {header}
      <div className="space-y-5 pt-3 pb-10 wrap-anywhere">
        <Section>
          <Card>
            <BatchJobSummary job={data} />
            {uncertain && <p className="mt-3 text-warn-ink" role="alert">操作结果未确认，请先刷新进度，勿重复提交。</p>}
            {stale && <p className="mt-3 text-warn-ink" role="alert">进度或明细未能更新，请联网后刷新进度再操作。</p>}
            {command.isSuccess && !uncertain && (
              <p role="status" className="mt-3 text-sm">{command.variables.action === 'retry' ? '已提交重试请求' : '已提交取消请求'}</p>
            )}
            {data.failed > 0 && (
              <Button className="mt-3" block onClick={inspectFailures}>查看失败原因</Button>
            )}
            <div className="mt-3 space-y-1 text-sm text-ink-2">
              {(data.statusCode === 'processing' || data.statusCode === 'pending' || data.jobTypeCode === 'reconciliation') &&
                <p>{data.leaseStateText}</p>}
              {(data.statusCode === 'dead' || data.retryFailedAllowed || (!data.failed && data.statusCode !== 'succeeded')) &&
                <p>{data.retryStateText}</p>}
              {data.jobTypeCode === 'notification_expand' && <p>这里只显示通知展开进度，送达情况请另行核对。</p>}
              {(data.jobTypeCode === 'settlement_prepare' || data.jobTypeCode === 'reconciliation') &&
                <p>实际入账情况请到结算记录核对。</p>}
            </div>
          </Card>
        </Section>
        {(data.retryFailedAllowed || data.cancelAllowed) && (
          <Section title="处理任务">
            <div className="flex flex-wrap gap-2">
              {data.retryFailedAllowed && <Button variant="secondary" disabled={!ready}
                onClick={() => setIntent({ action: 'retry', snapshot: data })}>重试失败项</Button>}
              {data.cancelAllowed && <Button variant="danger" disabled={!ready}
                onClick={() => setIntent({ action: 'cancel', snapshot: data })}>取消任务</Button>}
            </div>
          </Section>
        )}
        <div ref={results} tabIndex={-1} aria-label="逐项结果" role="region" className="scroll-mt-20">
          <Section title="逐项结果" hint={items.data ? `共 ${items.data.pages[0].total} 项` : undefined}>
            <div className="mb-3 flex flex-wrap gap-2">
              {filters.filter(([value]) => !cancelled || value !== 'pending').map(([value, label]) => (
                <Chip key={label} selected={current === value} onClick={() => setFilter(value)}>{label}</Chip>
              ))}
            </div>
            {items.isPaused || (items.isError && !items.isFetchNextPageError) ? (
              <Button variant="secondary" block disabled={refreshing || busy} onClick={() => void refresh()}>重新读取明细</Button>
            ) : items.isPending ? <SkeletonList rows={3} /> : !rows.length ? (
              <p role="status" className="py-3 text-sm text-ink-2">
                {current === 'failed' && data.failed > 0 ? '没有查到失败明细，请刷新进度核对。' : current ? '没有这类明细。' : '暂无逐项记录。'}
              </p>
            ) : null}
            {rows.length > 0 && (
              <List>
                {Array.from(new Map(rows.map(row => [row.itemId, row])).values(), row => {
                  const stopped = cancelled && ['pending', 'processing'].includes(row.statusCode);
                  const failed = row.statusCode === 'failed';
                  const reason = asText(row.safeMessage)?.trim();
                  const label = data.isSettlementDraftGeneration && row.itemKey === 'generate'
                    ? '生成结算草稿' : batchJobItemLabel(data.jobTypeCode, row.itemKey, row.memberLabel);
                  return (
                    <div key={row.itemId} className="space-y-1.5 px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 font-medium">{label}</span>
                        <StatusBadge tone={failed ? 'danger' : 'neutral'}>
                          {stopped ? '未执行' : itemStatus.get(row.statusCode) ?? '状态待核对'}
                        </StatusBadge>
                      </div>
                      {(reason || failed) && <p className={failed ? 'text-danger-ink' : 'text-ink-2'}>
                        {reason || '未提供失败原因，请凭任务号联系管理员核对。'}
                      </p>}
                      <p className="text-sm text-ink-2">已尝试 {row.attempts} 次</p>
                    </div>
                  );
                })}
                {(!items.isError || items.isFetchNextPageError) && !items.isPaused && <JobPages query={items} />}
              </List>
            )}
          </Section>
        </div>
        <Section title="任务信息">
          <Card>
            <KeyValue items={[
              { label: '活动', value: <Link className="inline-flex min-h-11 items-center text-navy wrap-anywhere"
                to={`/manage/activities/${data.activity.id}`}>{data.activity.title}</Link> },
              { label: '发起人', value: data.createdBy?.label ?? '—' },
              { label: '开始时间', value: asText(data.startedAt) ? fmtDateTime(asText(data.startedAt)) : '暂无记录' },
              { label: '结束时间', value: asText(data.completedAt) ? fmtDateTime(asText(data.completedAt)) : '暂无记录' },
            ]} />
          </Card>
        </Section>
      </div>
      <ConfirmDialog open={!!intent && intent.snapshot === data && allowed && (ready || command.isPending)}
        title={retry ? '重试失败项' : '取消任务'} danger={!retry}
        description={<span className="wrap-anywhere">{data.activity.title} · 任务号 {jobId}。
          {retry ? `仅重新排队 ${data.failed} 个失败项，成功项不会重复执行。` : '已成功的项目保留，未处理的项目将停止执行。'}
        </span>}
        confirmLabel={retry ? '确认重试' : '确认取消任务'} cancelLabel="暂不操作"
        loading={command.isPending} onConfirm={confirm} onCancel={() => setIntent(undefined)} />
    </div>
  );
}
