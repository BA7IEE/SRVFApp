import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { api } from '@/api/client';
import TimeCorrectionsPage from '@/features/settlement/TimeCorrectionsPage';

const clients: QueryClient[] = [];
afterEach(() => { cleanup(); for (const c of clients) c.clear(); clients.length = 0; vi.restoreAllMocks(); });
const envelope = (data: unknown) => ({ code: 0, data, message: 'ok' }) as never;
const page = (items: unknown[], total = items.length, size = 50, number = 1) => ({ items, total, page: number, pageSize: size });
const hash = 'a'.repeat(64);
const noPostedVersion = { run: { statusCode: 'not_started' }, posted: null };
const noPostedVersionText = '活动还没有已入账的结算版本，现在不能发起更正。';
function roots(count: number) { return Array.from({ length: count }, (_, i) => ({
  id: `root-${String(i).padStart(3, '0')}`, bucketId: `bucket-${i}`, participationIdentityId: `person-${i}`,
  categoryCode: 'volunteer_service', recognizedSeconds: 3600,
})); }
function prepare(
  rootRows: ReturnType<typeof roots>, correctionRows: unknown[] = [], correctionTotal = 0,
  reviewRequest?: Record<string, unknown>, fault?: 'error' | 'drift',
  workbenchError?: ApiError,
) {
  const myResponsibility = workbenchError?.isForbidden ? null : { responsibilityType: 'owner' };
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(
    envelope({ activity: { id: 'synthetic', statusCode: 'published' }, myResponsibility }),
  );
  const workbench = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench').mockResolvedValue(
    envelope(workbenchError ? noPostedVersion : { run: { statusCode: 'posted' }, posted: { id: 'version-1' } }),
  );
  if (workbenchError?.isForbidden) workbench.mockRejectedValue(workbenchError);
  else if (workbenchError) workbench.mockRejectedValueOnce(workbenchError);
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({ latestRevision: { settlementVersionId: 'version-1', timeRevisionId: 'time-1' } }));
  const requests = vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionControllerList')
    .mockResolvedValue(envelope(page(reviewRequest ? [reviewRequest] : [])));
  if (reviewRequest) vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionControllerDetail').mockResolvedValue(envelope(reviewRequest));
  vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionJobsControllerList').mockResolvedValue(envelope(page([])));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockImplementation(async (_activity, query) => {
    const number = query?.page ?? 1;
    const size = query?.pageSize ?? 50;
    const items = rootRows.slice((number - 1) * size, number * size).map((row) => ({
      identityId: row.participationIdentityId,
      member: { label: row.participationIdentityId },
      session: { name: 'synthetic session' },
    }));
    return envelope(page(items, rootRows.length, size, number));
  });
  const ledger = vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerLedger')
    .mockImplementation(async (_activity, _revision, query) => {
      const n = query?.page ?? 1;
      if (n === 2 && fault === 'error') throw new Error('second page interrupted');
      return envelope({ contentHash: n === 2 && fault === 'drift' ? 'b'.repeat(64) : hash,
        timeRevisionId: 'time-1', manifestId: 'root-manifest', entryCount: rootRows.length,
        resultPage: page(rootRows.slice((n - 1) * 100, n * 100), rootRows.length, 100, n) });
    });
  const report = vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerCorrectionLedger')
    .mockImplementation(async (_activity, _version, query) => {
      if (!correctionTotal) throw new ApiError({ code: 20230, status: 404, message: 'root only' });
      const n = query?.page ?? 1;
      return envelope({ contentHash: hash, settlementVersionId: 'version-1', rootManifestId: 'root-manifest',
        resultPage: page(correctionRows.slice((n - 1) * 100, n * 100), correctionTotal, 100, n) });
    });
  const submit = vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionControllerSubmit').mockImplementation(() => new Promise(() => {}));
  const c = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  clients.push(c);
  const ui = render(React.createElement(QueryClientProvider, { client: c },
    React.createElement(MemoryRouter, { initialEntries: ['/manage/activities/synthetic/corrections'] },
      React.createElement(Routes, null, React.createElement(Route, { path: '/manage/activities/:activityId/corrections', element: React.createElement(TimeCorrectionsPage) })))));
  return { ui, ledger, report, submit, workbench, requests };
}
async function submitFirstEdit(ui: ReturnType<typeof render>, count: number) {
  const button = await ui.findByRole('button', { name: '更正时长或出席' });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
  const sheet = within(ui.getByRole('dialog', { name: '发起时长更正' }));
  const target = sheet.getByRole('combobox', { name: /更正目标/ }) as HTMLSelectElement;
  await waitFor(() => expect(Array.from(target.options, (option) => option.value)).toEqual([
    '', ...roots(count).map((row) => row.participationIdentityId),
  ]));
  fireEvent.change(sheet.getAllByLabelText('认定时长（分钟）')[0], { target: { value: '20' } });
  fireEvent.change(sheet.getByLabelText(/变更说明/), { target: { value: '正常更正第一人的现场记录' } });
  fireEvent.change(sheet.getByLabelText(/申请理由/), { target: { value: '现场记录已核对' } });
  const submit = sheet.getByRole('button', { name: '提交更正申请' });
  fireEvent.click(submit);
  await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'));
  expect(submit).toBeDisabled();
  expect(sheet.getByRole('button', { name: '取消' })).toBeDisabled();
  return sheet;
}

test('101 root rows produce a complete 101-row correction request', async () => {
  const { ui, ledger, report, submit } = prepare(roots(101));
  const sheet = await submitFirstEdit(ui, 101);
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const body = submit.mock.calls[0][1];
  const change = body.requestedChangeJson as { timeCorrection: { items: { rootEntryId: string }[] } };
  expect(sheet.getAllByLabelText('认定时长（分钟）')).toHaveLength(101);
  expect(change.timeCorrection.items).toHaveLength(101);
  expect(change.timeCorrection.items.some((x) => x.rootEntryId === 'root-100')).toBe(true);
  expect(ledger).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenCalledTimes(1);
  expect(ui.queryByRole('button', { name: /加载更多/ })).toBeNull();
});

test('a 120-entry correction report preserves each of the 59 unedited effective amounts', async () => {
  const rowSet = roots(60);
  const fullReport = rowSet.flatMap((root) => [
    { id: `${root.id}-reversal`, rootEntryId: root.id, entryTypeCode: 'reversal', secondsDelta: -3600 },
    { id: `${root.id}-credit`, rootEntryId: root.id, entryTypeCode: 'credit', secondsDelta: 1800 },
  ]);
  const { ui, ledger, report, submit } = prepare(rowSet, fullReport, 120);
  const sheet = await submitFirstEdit(ui, rowSet.length);
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const body = submit.mock.calls[0][1];
  const change = body.requestedChangeJson as { timeCorrection: { items: { rootEntryId: string; recognizedSeconds: number }[] } };
  expect(sheet.getAllByLabelText('认定时长（分钟）')).toHaveLength(60);
  expect(change.timeCorrection.items).toHaveLength(60);
  expect(change.timeCorrection.items.find((x) => x.rootEntryId === 'root-049')?.recognizedSeconds).toBe(1800);
  expect(change.timeCorrection.items.find((x) => x.rootEntryId === 'root-059')?.recognizedSeconds).toBe(1800);
  expect(fullReport.find((x) => x.id === 'root-059-credit')?.secondsDelta).toBe(1800);
  expect(ledger).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledTimes(2);
  expect(change.timeCorrection.items.filter((row) => row.recognizedSeconds === 1800)).toHaveLength(59);
});

// Independent root reviewer: check the same ordinary request as seen by its reviewer.
// This exercises the real page's difference display, without approving or applying a request.
test('review surfaces all differences against the complete effective report', async () => {
  const rowSet = roots(60);
  const fullReport = rowSet.flatMap((root) => [
    { id: `${root.id}-reversal`, rootEntryId: root.id, entryTypeCode: 'reversal', secondsDelta: -3600 },
    { id: `${root.id}-credit`, rootEntryId: root.id, entryTypeCode: 'credit', secondsDelta: 1800 },
  ]);
  const requestedItems = rowSet.map((root, index) => ({
    rootEntryId: root.id,
    recognizedSeconds: index === 0 ? 1200 : index < 50 ? 1800 : 3600,
  }));
  const request = {
    requestId: 'review-audit-0001', viewerAction: 'review', requestTypeCode: 'time', statusCode: 'pending',
    requestVersion: 1, baseSettlementVersionId: 'version-1', submittedAt: '2026-12-01T00:00:00.000Z',
    evidenceStatusCode: 'frozen', reason: '核对第一人现场记录',
    requestedChangeJson: { schemaVersion: 2, results: [], segments: [], timeCorrection: {
      baseSettlementVersionId: 'version-1', baseTimeLedgerHash: hash, reason: '只更正第一人', items: requestedItems,
    } },
  };
  const { ui } = prepare(rowSet, fullReport, 120, request);
  fireEvent.click(await ui.findByText(/结算更正申请 · 第/));
  const detail = within(await ui.findByRole('dialog', { name: '更正申请' }));
  await detail.findAllByText(/当前 0.5 小时/);
  expect(detail.getByText('只更正第一人')).toBeVisible();
  expect(detail.getByText('核对第一人现场记录')).toBeVisible();
  expect(detail.getAllByText(/当前 .* 小时 → 申请/)).toHaveLength(11);
  expect(detail.getAllByText(/当前 0.5 小时 → 申请 1 小时/)).toHaveLength(10);
  expect(detail.getByRole('button', { name: '通过' })).toBeEnabled();
  expect(requestedItems.filter((x) => x.recognizedSeconds === 3600)).toHaveLength(10);
  expect(fullReport.filter((x) => x.entryTypeCode === 'credit').every((x) => x.secondsDelta === 1800)).toBe(true);
});

test.each(['error', 'drift'] as const)('incomplete or mixed-version pages block mutation: %s', async (fault) => {
  const { ui, ledger, submit } = prepare(roots(101), [], 0, undefined, fault);
  await waitFor(() => expect(ledger).toHaveBeenCalledTimes(2));
  expect(await ui.findByText(/无法核对完整入账记录/)).toBeVisible();
  expect(ui.getByRole('button', { name: '更正时长或出席' })).toBeDisabled();
  expect(submit).not.toHaveBeenCalled();
});

test('a denied workbench shows the permission failure without claiming that no version was posted', async () => {
  const forbidden = new ApiError({ code: 30100, status: 403, message: '无权执行此操作' });
  const { ui, requests, ledger, report } = prepare([], [], 0, undefined, undefined, forbidden);

  const alert = within(await ui.findByRole('alert'));
  expect(alert.getByText('没有权限读取结算状态')).toBeDefined();
  expect(alert.queryByRole('button', { name: '重新加载' })).toBeNull();
  expect(ui.queryByText(noPostedVersionText)).toBeNull();
  expect(ui.queryByRole('button', { name: '更正时长或出席' })).toBeNull();
  expect(requests).not.toHaveBeenCalled();
  expect(ledger).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});

test('a temporary workbench failure shows a retry and only a successful null version shows the empty state', async () => {
  const unavailable = new ApiError({ code: 50300, status: 503, message: '服务暂时不可用' });
  const { ui, workbench, requests } = prepare([], [], 0, undefined, undefined, unavailable);

  const alert = within(await ui.findByRole('alert'));
  expect(alert.getByText('暂时读不到结算状态')).toBeDefined();
  expect(ui.queryByText(noPostedVersionText)).toBeNull();
  expect(requests).not.toHaveBeenCalled();

  fireEvent.click(alert.getByRole('button', { name: '重新加载' }));
  expect(await ui.findByText(noPostedVersionText)).toBeDefined();
  expect(ui.queryByRole('alert')).toBeNull();
  expect(ui.queryByRole('button', { name: '更正时长或出席' })).toBeNull();
  expect(workbench).toHaveBeenCalledTimes(2);
});

test.each(['applied', 'pending'] as const)('an old correction baseline is shown according to request state %s', async (statusCode) => {
  const [root] = roots(1);
  const request = {
    requestId: 'history-old-baseline', viewerAction: statusCode === 'pending' ? 'review' : null, requestTypeCode: 'time', statusCode,
    requestVersion: 1, baseSettlementVersionId: 'version-previous', submittedAt: '2026-12-01T00:00:00.000Z',
    evidenceStatusCode: 'frozen', reason: '原申请说明',
    requestedChangeJson: { schemaVersion: 2, results: [], segments: [], timeCorrection: {
      baseSettlementVersionId: 'version-previous', baseTimeLedgerHash: hash, reason: '核对分类时长',
      items: [{ rootEntryId: root.id, recognizedSeconds: 1800 }],
    } },
  };
  const review = vi.spyOn(api.app, 'AppManagedActivityTimeCorrectionControllerReview');
  const { ui } = prepare([root], [], 0, request);
  const create = await ui.findByRole('button', { name: '更正时长或出席' });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(await ui.findByText(/结算更正申请 · 第/));
  const detail = within(await ui.findByRole('dialog', { name: '更正申请' }));
  expect(await detail.findByText('原申请说明')).toBeVisible();
  if (statusCode === 'applied') {
    expect(detail.getByText('已生效', { exact: true })).toBeVisible();
    expect(detail.queryByText(/暂不可通过/)).toBeNull();
    expect(detail.getByText('这是已生效的历史申请。可在「活动收尾」查看当前入账版本。')).toBeVisible();
    expect(detail.queryByRole('button', { name: '通过' })).toBeNull();
  } else {
    expect(detail.getByText(/当前已入账版本已经变化/)).toBeVisible();
    expect(detail.getByText(/暂不可通过/)).toBeVisible();
    expect(detail.getByRole('button', { name: '通过' })).toBeDisabled();
  }
  expect(review).not.toHaveBeenCalled();
});
