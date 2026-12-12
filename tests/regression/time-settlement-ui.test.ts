import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { toast } from '@/ui/Toast';
import TimeSettlementPage from '@/features/settlement/TimeSettlementPage';
import SettlementPage from '@/features/settlement/SettlementPage';

const clients: QueryClient[] = [];
afterEach(() => { cleanup(); for (const client of clients) client.clear(); clients.length = 0; vi.restoreAllMocks(); });
const envelope = (data: unknown) => ({ code: 0, data, message: 'ok' }) as never;
const page = (items: unknown[], total = items.length, pageSize = 50) => ({ items, total, page: 1, pageSize });
function mount(component: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(client);
  return render(React.createElement(QueryClientProvider, { client },
    React.createElement(MemoryRouter, { initialEntries: ['/manage/activities/synthetic/settlement'] },
      React.createElement(Routes, null, React.createElement(Route, { path: '/manage/activities/:activityId/settlement', element: component })))));
}
const source = { sourceSegmentId: 'source-1', participationIdentityId: 'person-1', resultCode: 'valid',
  checkInAt: '2026-12-06T01:00:12.345Z', checkOutAt: '2026-12-06T02:00:34.567Z',
  blockerCode: 'allocation_required', allocationRevisionId: null, allocationRevision: 0 };
const draft = { settlementVersionId: 'draft-1', version: 1, sealCurrent: true, evidenceSealId: 'seal-1',
  evidenceRevision: 1, populationRevision: 1, workflowRevision: 1 };
const settlementItem = { identityId: 'person-1', member: { label: 'synthetic member' }, session: { name: 'synthetic session' },
  decisionCode: 'determined', resultCode: 'present', recognizedServiceHours: 1, recognizedContributionPoints: 2 };

test('manual allocation retains exact source seconds and milliseconds', async () => {
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({ run: { statusCode: 'drafting' }, draft, latestRevision: null, blockers: [{ code: 'allocation_required', count: 1 }] }));
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerSources').mockResolvedValue(envelope(page([source])));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([settlementItem])));
  const allocate = vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerAllocate').mockResolvedValue(envelope({}));
  const ui = mount(React.createElement(TimeSettlementPage));
  fireEvent.click(await ui.findByRole('button', { name: /synthetic member.*待认定/ }));
  const sheet = within(ui.getByRole('dialog', { name: '时长认定' }));
  fireEvent.change(sheet.getByLabelText(/调整原因/), { target: { value: 'synthetic normal adjustment' } });
  fireEvent.click(sheet.getByRole('button', { name: '保存手工认定' }));
  await waitFor(() => expect(allocate).toHaveBeenCalledTimes(1));
  const body = allocate.mock.calls[0][1];
  expect(body.recognitionModeCode).toBe('manual');
  expect(body.slices?.[0].startAt).toBe(source.checkInAt);
  expect(body.slices?.[0].endAt).toBe(source.checkOutAt);
});

test('classified time chart tooltip converts seconds to hours', async () => {
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({ run: { statusCode: 'posted' }, draft: null,
    latestRevision: { timeRevisionId: 'time-1', settlementVersionId: 'version-1', kindCode: 'submitted', revision: 1, bucketCount: 1, sourceCount: 1, createdAt: '2026-12-06T03:00:00Z' }, blockers: [] }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([settlementItem])));
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerBuckets').mockResolvedValue(envelope(page([{ bucketId: 'bucket-1', participationIdentityId: 'person-1', categoryCode: 'volunteer_service', recognizedSeconds: 3600, calculatedSeconds: 3600 }], 1, 100)));
  const ui = mount(React.createElement(TimeSettlementPage));
  const tips = await ui.findAllByTitle('志愿服务 1 小时');
  expect(tips.length).toBe(2);
  expect(ui.getByText('已认定分类时长').parentElement?.textContent).toContain('1小时');
});

test('settlement overview labels a loaded page as subtotal', async () => {
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench').mockResolvedValue(envelope({ run: { statusCode: 'drafting' }, seal: { id: 'seal-1', sealRevision: 1 }, draft: { id: 'draft-1', version: 1, statusCode: 'draft' }, submitted: null, posted: null, closure: null, gaps: [] }));
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({ run: { statusCode: 'drafting' }, draft, latestRevision: null, blockers: [] }));
  const items = Array.from({ length: 50 }, (_, index) => ({ ...settlementItem, identityId: `person-${index}` }));
  const read = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page(items, 100, 50)));
  const ui = mount(React.createElement(SettlementPage));
  const label = await ui.findByText('已加载人次时长小计');
  expect(label.parentElement?.textContent).toContain('50小时');
  expect(label.parentElement?.textContent).toContain('已认定 50 人次');
  expect(label.parentElement?.textContent).toContain('贡献分小计 100');
  expect(label.parentElement?.textContent).toContain('已加载 50 / 100 人次');
  expect(ui.queryByText('草稿认定服务时长')).toBeNull();
  expect(ui.getByText('草稿 v1，共 100 人次')).toBeTruthy();
  expect(ui.getByRole('button', { name: /加载更多/ })).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
});

test.each([1, 2])('settlement retries only the failed result page (%s)', async (failedPage) => {
  const workingDraft = { id: 'draft-1', version: 1, statusCode: 'draft' };
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench').mockResolvedValue(envelope({
    run: { statusCode: 'drafting' }, seal: { id: 'seal-1', sealRevision: 1 },
    draft: workingDraft, submitted: null, posted: null, closure: null, gaps: [],
  }));
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({
    run: { statusCode: 'drafting' }, draft, latestRevision: null, blockers: [],
  }));
  const firstPage = Array.from({ length: 50 }, (_, index) => ({
    ...settlementItem, identityId: `person-${index}`, member: { label: `第 ${index + 1} 位队员` },
  }));
  const last = { ...settlementItem, identityId: 'person-50', member: { label: '第 51 位队员' } };
  let failed = false;
  const read = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockImplementation(async (_, query) => {
    const number = query?.page ?? 1;
    if (number === failedPage && !failed) {
      failed = true;
      throw new Error('分页连接暂不可用');
    }
    const items = number === 1 ? firstPage : [last];
    return envelope({ ...page(items, 51), page: number });
  });

  const ui = mount(React.createElement(SettlementPage));
  if (failedPage === 2) {
    await ui.findByText('第 1 位队员');
    fireEvent.click(ui.getByRole('button', { name: '加载更多' }));
  }
  const failure = failedPage === 2 ? '更多逐人结果加载失败' : '逐人结果加载失败';
  const error = await ui.findByText(failure, { exact: true });
  if (failedPage === 2) {
    expect(ui.getByText('第 1 位队员')).toBeInTheDocument();
    expect(ui.getByText('已加载人次时长小计')).toBeInTheDocument();
  }
  fireEvent.click(within(error.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: '重新加载' }));
  if (failedPage === 1) {
    await ui.findByText('第 1 位队员');
    fireEvent.click(ui.getByRole('button', { name: '加载更多' }));
  }
  expect(await ui.findByText('第 51 位队员')).toBeInTheDocument();
  expect(ui.getAllByText('第 1 位队员')).toHaveLength(1);
  expect(ui.getByText('草稿认定服务时长').parentElement?.textContent).toContain('51小时');
  expect(read.mock.calls.map(([, query]) => query?.page)).toEqual(failedPage === 2 ? [1, 2, 2] : [1, 1, 2]);
});

test('the organizer can refresh settlement through both backend review stages and posting', async () => {
  const submitted = { id: 'submitted-1', version: 1, statusCode: 'submitted' };
  const posted = { ...submitted, statusCode: 'posted' };
  const base = { seal: { id: 'seal-1', sealRevision: 1 }, draft: null, closure: null, gaps: [] };
  const workbench = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench')
    .mockResolvedValueOnce(envelope({ ...base, run: { statusCode: 'pending_first_review' }, submitted, posted: null }))
    .mockResolvedValueOnce(envelope({ ...base, run: { statusCode: 'pending_final_review' }, submitted, posted: null }))
    .mockResolvedValueOnce(envelope({ ...base, run: { statusCode: 'posting' }, submitted, posted: null }))
    .mockResolvedValue(envelope({ ...base, run: { statusCode: 'posted' }, submitted: null, posted }));
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({
    draft: null, latestRevision: null, blockers: [],
  }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([])));
  const submission = vi.spyOn(api.app, 'AppManagedActivitiesControllerSubmitSettlement');
  const ui = mount(React.createElement(SettlementPage));

  expect(await ui.findByText(/已提交，等待初审/)).toBeInTheDocument();
  fireEvent.click(ui.getByRole('button', { name: '刷新结算状态' }));
  expect(await ui.findByText(/已通过初审，等待终审/)).toBeInTheDocument();
  fireEvent.click(ui.getByRole('button', { name: '刷新结算状态' }));
  expect(await ui.findByText(/终审已通过，正在入账/)).toBeInTheDocument();
  fireEvent.click(ui.getByRole('button', { name: '刷新结算状态' }));
  expect(await ui.findByText(/^已入账。关账后/)).toBeInTheDocument();
  expect(ui.queryByRole('button', { name: '刷新结算状态' })).not.toBeInTheDocument();
  expect(workbench).toHaveBeenCalledTimes(4);
  expect(submission).not.toHaveBeenCalled();
});

test.each([
  { stage: 'drafting', gapCode: 'missing_contribution_rule', recoverable: true },
  { stage: 'drafting', gapCode: 'pending_result', recoverable: false },
  { stage: 'drafting', gapCode: 'posting_preparation_failed', recoverable: true },
  { stage: 'posting', gapCode: 'posting_preparation_failed', recoverable: false },
  { stage: 'pending_first_review', gapCode: 'missing_contribution_rule', recoverable: false },
] as const)('settlement regeneration is gated by draft status and recovery reason ($stage, $gapCode)', async ({ stage, gapCode, recoverable }) => {
  const workingDraft = { id: 'draft-1', version: 1, statusCode: 'draft' };
  const setup = { run: { statusCode: stage }, seal: { id: 'seal-1', sealRevision: 1 },
    draft: workingDraft, submitted: null, posted: null, closure: null };
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench')
    .mockResolvedValueOnce(envelope({ ...setup, gaps: [{ gapCode, count: 1 }] }))
    .mockResolvedValue(envelope({ ...setup, draft: { ...workingDraft, id: 'draft-2', version: 2 }, gaps: [] }));
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({
    draft: null, latestRevision: null, blockers: [],
  }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([settlementItem])));
  const generate = vi.spyOn(api.app, 'AppManagedActivitiesControllerGenerateSettlement').mockResolvedValue(envelope({
    outcome: 'draft', settlementVersionId: 'draft-2', settlementVersion: 2,
  }));
  const ui = mount(React.createElement(SettlementPage));
  await ui.findByText('synthetic member');
  if (!recoverable) {
    expect(ui.queryByRole('button', { name: '重新生成结算草稿' })).not.toBeInTheDocument();
    expect(generate).not.toHaveBeenCalled();
    return;
  }

  const retry = ui.getByRole('button', { name: '重新生成结算草稿' });
  fireEvent.click(retry);
  let confirmation = within(ui.getByRole('dialog', { name: '重新生成结算草稿' }));
  expect(confirmation.getByText(/替换当前未送审草稿及其人工调整/)).toBeInTheDocument();
  if (gapCode === 'posting_preparation_failed') {
    expect(confirmation.getByText(/上次入账准备未完成/)).toBeInTheDocument();
  }
  fireEvent.click(confirmation.getByRole('button', { name: '取消' }));
  expect(generate).not.toHaveBeenCalled();
  fireEvent.click(retry);
  confirmation = within(ui.getByRole('dialog', { name: '重新生成结算草稿' }));
  fireEvent.click(confirmation.getByRole('button', { name: '确认重新生成' }));
  await waitFor(() => expect(generate).toHaveBeenCalledOnce());
  expect(generate).toHaveBeenCalledWith('synthetic', { operationKey: expect.any(String) });
  await waitFor(() => expect(ui.getByRole('button', { name: '提交送审' })).toBeEnabled());
  expect(ui.queryByRole('button', { name: '重新生成结算草稿' })).not.toBeInTheDocument();
});

test('现场证据更新时先重封再用新凭证生成草稿，两个阶段都阻止旧草稿送审', async () => {
  let stage: 'stale-seal' | 'stale-draft' | 'ready' = 'stale-seal';
  const workbench = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench')
    .mockImplementation(async () => envelope({
      run: { statusCode: 'drafting' },
      seal: { id: stage === 'stale-seal' ? 'seal-1' : 'seal-2', sealRevision: stage === 'stale-seal' ? 1 : 2 },
      draft: {
        id: stage === 'ready' ? 'draft-2' : 'draft-1',
        version: stage === 'ready' ? 2 : 1,
        statusCode: 'draft',
        evidenceSealId: stage === 'ready' ? 'seal-2' : 'seal-1',
      },
      gaps: [
        ...(stage === 'stale-seal' ? [{ gapCode: 'evidence_seal_stale', count: 1 }] : []),
        ...(stage !== 'ready' ? [{ gapCode: 'draft_version_stale', count: 1 }] : []),
      ],
    }));
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({
    draft: null, latestRevision: null, blockers: [],
  }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([])));
  const reseal = vi.spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal').mockImplementation(async () => {
    stage = 'stale-draft';
    return envelope({ sealId: 'seal-2', sealRevision: 2 });
  });
  const generate = vi.spyOn(api.app, 'AppManagedActivitiesControllerGenerateSettlement').mockImplementation(async () => {
    stage = 'ready';
    return envelope({ outcome: 'draft', settlementVersionId: 'draft-2', settlementVersion: 2 });
  });
  const ui = mount(React.createElement(SettlementPage));
  const readForReseal = await ui.findByRole('button', { name: '重新封场' });
  const submit = ui.getByRole('button', { name: '提交送审' });
  expect(submit).toBeDisabled();
  expect(ui.queryByRole('button', { name: '重新生成结算草稿' })).not.toBeInTheDocument();
  fireEvent.click(readForReseal);
  const retryDraft = await ui.findByRole('button', { name: '重新生成结算草稿' });
  expect(reseal).toHaveBeenCalledOnce();
  expect(submit).toBeDisabled();
  expect(ui.queryByRole('button', { name: '重新封场' })).not.toBeInTheDocument();
  expect(generate).not.toHaveBeenCalled();

  fireEvent.click(retryDraft);
  const dialog = within(ui.getByRole('dialog', { name: '重新生成结算草稿' }));
  expect(dialog.getByText(/使用最新封场凭证/)).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: '确认重新生成' }));
  await waitFor(() => expect(submit).toBeEnabled());
  expect(generate).toHaveBeenCalledOnce();
  expect(workbench.mock.calls.length).toBeGreaterThanOrEqual(3);
});

function autoAllocation(count: number, fault?: 'page' | 'write') {
  const sources = Array.from({ length: count }, (_, index) => ({
    ...source, sourceSegmentId: `auto-source-${index+1}`,
  }));
  const committed = new Set<string>();
  let interrupted = false;
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockImplementation(async () => {
    const remaining = count - committed.size;
    return envelope({ run: { statusCode: 'drafting' }, draft, latestRevision: null,
      blockers: remaining ? [{ code: 'allocation_required', count: remaining }] : [] });
  });
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([settlementItem])));
  const read = vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerSources').mockImplementation(async (_, query) => {
    const number = query?.page ?? 1;
    if (fault === 'page' && number === 2 && !interrupted) {
      interrupted = true;
      throw new Error('后页暂时无法读取');
    }
    const items = sources.slice((number-1)*50, number*50).map((row) =>
      committed.has(row.sourceSegmentId)
        ? { ...row, blockerCode: null, allocationRevision: 1, allocationRevisionId: `allocation-${row.sourceSegmentId}` }
        : row);
    return envelope({ ...page(items, count), page: number });
  });
  const allocate = vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerAllocate').mockImplementation(async (_, body) => {
    if (fault === 'write' && body.sourceSegmentId === 'auto-source-2' && !interrupted) {
      interrupted = true;
      throw new ApiError({ code: -1, status: 0, method: 'POST', message: '连接中断' });
    }
    expect(committed.has(body.sourceSegmentId)).toBe(false);
    committed.add(body.sourceSegmentId);
    return envelope({});
  });
  const success = vi.spyOn(toast, 'success').mockImplementation(() => {});
  return { ui: mount(React.createElement(TimeSettlementPage)), read, allocate, committed, success };
}

test('auto recognition gathers all source pages before its first allocation', async () => {
  const { ui, read, allocate, committed, success } = autoAllocation(51);
  const button = await ui.findByRole('button', { name: '一键自动认定 51 条服务段' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  await waitFor(() => expect(allocate).toHaveBeenCalledTimes(51));
  const secondPageCall = read.mock.calls.findIndex(([, query]) => query?.page === 2);
  expect(secondPageCall).toBeGreaterThanOrEqual(0);
  expect(read.mock.invocationCallOrder[secondPageCall]).toBeLessThan(allocate.mock.invocationCallOrder[0]);
  expect(allocate.mock.calls[50][1].sourceSegmentId).toBe('auto-source-51');
  expect(committed.size).toBe(51);
  expect(success).toHaveBeenCalledWith('全部服务段已自动认定');
});

test('unavailable later source page prevents all automatic writes', async () => {
  const { ui, allocate, success } = autoAllocation(51, 'page');
  const button = await ui.findByRole('button', { name: '一键自动认定 51 条服务段' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(await ui.findByText('无法读齐服务段，本次未开始认定。')).toBeVisible();
  expect(allocate).not.toHaveBeenCalled();
  expect(success).not.toHaveBeenCalled();
  fireEvent.click(ui.getByRole('button', { name: '一键自动认定 51 条服务段' }));
  await waitFor(() => expect(allocate).toHaveBeenCalledTimes(51));
});

test('an interrupted allocation reports confirmed progress and retry skips what is already saved', async () => {
  const { ui, allocate, success } = autoAllocation(3, 'write');
  const button = await ui.findByRole('button', { name: '一键自动认定 3 条服务段' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  expect(await ui.findByText('已确认 1 / 3 条服务段认定成功。请核对剩余服务段后再继续。')).toBeVisible();
  expect(allocate).toHaveBeenCalledTimes(2);
  expect(success).not.toHaveBeenCalled();
  const retry = ui.getByRole('button', { name: '一键自动认定 2 条服务段' });
  await waitFor(() => expect(retry).toBeEnabled());
  fireEvent.click(retry);
  await waitFor(() => expect(allocate).toHaveBeenCalledTimes(4));
  const bodies = allocate.mock.calls.map(([, body]) => body);
  expect(bodies.map((body) => body.sourceSegmentId)).toEqual(['auto-source-1','auto-source-2','auto-source-2','auto-source-3']);
  expect(bodies[1].operationKey).toBe(bodies[2].operationKey);
});
