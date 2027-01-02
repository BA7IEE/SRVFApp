import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api, type AppMyActivityBatchJobDetailDto, type ApiEnvelope, type PageResultDto } from '@/api/client';
import { ApiError } from '@/api/errors';
import { routes } from '@/app/router';
import { toNullable } from '@/lib/nullable';

const job: AppMyActivityBatchJobDetailDto = {
  jobId: 'job-02', jobTypeCode: 'import_execute', activity: { id: 'act-01', title: '同名巡查', statusCode: 'published' },
  createdBy: null, statusCode: 'partial_failed', total: 3, succeeded: 1, failed: 1, skipped: 1,
  leaseStateText: '', retryStateText: '', createdAt: '2026-12-30T01:02:00Z', startedAt: null, completedAt: null,
  retryFailedAllowed: true, cancelAllowed: true,
};
const row = {
  itemId: 'r1', itemKey: 'preview:sample:line:12', statusCode: 'failed', attempts: 1,
  lastErrorCode: toNullable('internal-only'), safeMessage: toNullable('未找到对应队员，请核对编号'),
};
const ok = <T,>(data: T) => ({ code: 0, message: 'ok', data });
function page<T>(items: T[], number = 1, total = items.length) {
  return ok({ items, page: number, pageSize: Math.max(1, items.length), total }) as ApiEnvelope<PageResultDto & { items: T[] }>;
}
const denied = new ApiError({ code: 40300, status: 403, message: 'internal-only' });
const button = (name: string) => screen.getByRole('button', { name });
const dispose: Array<() => void> = [];
afterEach(() => {
  cleanup();
  dispose.splice(0).forEach(fn => fn());
  vi.restoreAllMocks();
});

// 直接取正式懒加载路由，仅隔离登录和外壳，保留页面查询、跳转、确认与返回。
function enter(path = '/manage/jobs/job-02') {
  const children = routes.flatMap(r => r.children ?? []).flatMap(r => r.children ?? []);
  const router = createMemoryRouter(children.filter(r => r.path?.startsWith('manage/jobs'))
    .map(r => ({ ...r, hydrateFallbackElement: <div /> })), { initialEntries: [path] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30000 } } });
  dispose.push(() => { router.dispose(); client.clear(); });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

it('同活动第二笔翻页断网仍保留第一笔，按原范围返回定位，再打开下一笔', async () => {
  const first = { ...job, jobId: 'job-01', statusCode: 'processing' as const, failed: 0, skipped: 0 };
  const list = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerList')
    .mockResolvedValueOnce(page([first], 1, 2)).mockRejectedValueOnce(new Error('internal-only'))
    .mockResolvedValue(page([job], 2, 2));
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerDetail').mockImplementation(async id => ok(id === job.jobId
    ? job : { ...first, cancelAllowed: true, retryFailedAllowed: false }));
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerListItems').mockResolvedValue(page([row]));
  const router = enter('/manage/jobs?activityId=act-01');
  expect(await screen.findByText('未完成 2')).toBeVisible();
  fireEvent.click(button('加载更多'));
  fireEvent.click(await screen.findByRole('button', { name: '重新加载更多' }));
  expect(await screen.findByText('任务号 job-02')).toBeVisible();
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, activityId: 'act-01' }));
  fireEvent.click(screen.getByText('任务号 job-02'));
  await screen.findByText('第 12 行');
  fireEvent.click(button('返回'));
  await waitFor(() => expect(screen.getByText('任务号 job-02').closest('a')).toHaveFocus());
  expect(router.state.location.search).toBe('?activityId=act-01');
  fireEvent.click(screen.getByText('任务号 job-01'));
  await screen.findByRole('heading', { name: '任务详情' });
  expect(await screen.findByText('任务号 job-01')).toBeVisible();
  expect(router.state.location.pathname).toBe('/manage/jobs/job-01');
});

it('不同活动同名，死信无失败项时不算排队、不宣称发送', async () => {
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerList').mockResolvedValue(page([
    job, { ...job, jobId: 'job-03', activity: { ...job.activity, id: 'act-02' }, statusCode: 'dead' as const, failed: 0 },
  ]));
  enter('/manage/jobs');
  expect(await screen.findByText('活动号 act-02')).toBeVisible();
  expect(screen.getByText('活动号 act-01')).toBeVisible();
  expect(screen.getByText('处理已停止')).toBeVisible();
  expect(document.body).not.toHaveTextContent(/发送|未完成/);
});

it('只查失败项，展示安全原因，明细失权收起整笔和操作', async () => {
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerDetail').mockResolvedValue(ok(job));
  const items = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerListItems')
    .mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([row])).mockRejectedValue(denied);
  enter();
  fireEvent.click(await screen.findByRole('button', { name: '查看失败原因' }));
  expect(await screen.findByText('未找到对应队员，请核对编号')).toBeVisible();
  expect(items).toHaveBeenLastCalledWith(job.jobId, expect.objectContaining({ status: 'failed' }));
  fireEvent.click(button('跳过'));
  await screen.findByText('当前无法查看任务');
  expect(document.body).not.toHaveTextContent(/同名巡查|重试失败项|internal-only/);
});

it('重试须确认，连点只写一次，断包后先读回资格', async () => {
  const detail = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerDetail').mockResolvedValueOnce(ok(job))
    .mockResolvedValue(ok({ ...job, retryFailedAllowed: false, cancelAllowed: false }));
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerListItems').mockResolvedValue(page([row]));
  const retry = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerRetryFailed').mockRejectedValue(new Error('internal-only'));
  enter();
  await screen.findByText('第 12 行');
  fireEvent.click(button('重试失败项'));
  expect(retry).not.toHaveBeenCalled();
  const confirm = within(await screen.findByRole('dialog')).getByRole('button', { name: '确认重试' });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await screen.findByText(/操作结果未确认/);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(document.body).not.toHaveTextContent('internal-only');
  fireEvent.click(button('刷新进度'));
  await waitFor(() => expect(detail).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByText(/操作结果未确认/)).toBeNull());
  expect(screen.queryByText('重试失败项')).toBeNull();
});

it('旧任务迟回不串到新任务，取消后未执行不显示为排队', async () => {
  let finish!: (value: ApiEnvelope<typeof job>) => void;
  const detail = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerDetail')
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue(ok({ ...job, jobId: 'job-04', statusCode: 'cancelled', retryFailedAllowed: false, cancelAllowed: false }));
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerListItems').mockResolvedValue(page([{ ...row, statusCode: 'pending', safeMessage: null }]));
  const router = enter();
  await waitFor(() => expect(detail).toHaveBeenCalled());
  await act(async () => { await router.navigate('/manage/jobs/job-04'); });
  await screen.findByText('未执行');
  await act(async () => finish(ok(job)));
  expect(screen.getByText('任务号 job-04')).toBeVisible();
  expect(document.body).not.toHaveTextContent(/job-02|重试失败项|排队/);
});

it('许可来自详情，放弃取消不写，确认后失权不再展示旧任务', async () => {
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerDetail').mockResolvedValue(ok({ ...job, retryFailedAllowed: false }));
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerListItems').mockResolvedValue(page([row]));
  const cancel = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerCancel').mockRejectedValue(denied);
  enter();
  await screen.findByText('第 12 行');
  expect(screen.queryByRole('button', { name: '重试失败项' })).toBeNull();
  fireEvent.click(button('取消任务'));
  expect(screen.getByRole('dialog')).toHaveTextContent('job-02');
  fireEvent.click(button('暂不操作'));
  expect(cancel).not.toHaveBeenCalled();
  fireEvent.click(button('取消任务'));
  fireEvent.click(button('确认取消任务'));
  await screen.findByText('当前无法查看任务');
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledWith(job.jobId);
  expect(document.body).not.toHaveTextContent(/internal-only|同名巡查|取消任务/);
});

it('重试回执只触发读回，未完成时不把原失败原因当成当前结果', async () => {
  const queued = { ...job, statusCode: 'pending' as const, failed: 0, retryFailedAllowed: false };
  const detail = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerDetail')
    .mockResolvedValueOnce(ok(job)).mockResolvedValue(ok(queued));
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerListItems')
    .mockResolvedValueOnce(page([row])).mockResolvedValue(page([{ ...row, safeMessage: null, statusCode: 'pending' }]));
  const retry = vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerRetryFailed').mockResolvedValue(ok(queued));
  enter();
  await screen.findByText('第 12 行');
  fireEvent.click(button('重试失败项'));
  fireEvent.click(button('确认重试'));
  await screen.findByText('未完成 1');
  await waitFor(() => expect(screen.queryByText(/未找到对应队员/)).toBeNull());
  expect(detail).toHaveBeenCalledTimes(2);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledWith(job.jobId);
  expect(document.body).not.toHaveTextContent(/已完成|已入账|已发出/);
});

it('列表翻页失权后再遇断网，不重新露出已撤销范围的缓存', async () => {
  vi.spyOn(api.app, 'AppMyActivityBatchJobsControllerList')
    .mockResolvedValueOnce(page([job], 1, 2)).mockRejectedValueOnce(denied)
    .mockRejectedValueOnce(new Error('internal-only')).mockResolvedValue(page([]));
  enter('/manage/jobs');
  await screen.findByText('任务号 job-02');
  fireEvent.click(button('加载更多'));
  await screen.findByText('当前无法查看任务');
  expect(document.body).not.toHaveTextContent(/同名巡查|job-02|internal-only/);
  fireEvent.click(button('刷新列表'));
  await screen.findByText(/联网后请刷新列表/);
  expect(document.body).not.toHaveTextContent(/同名巡查|job-02|internal-only/);
  fireEvent.click(button('刷新列表'));
  await screen.findByText('暂无批任务');
});
