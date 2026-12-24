import * as activityMedia from '@/features/manage/activity-media';
import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { toast } from '@/ui/Toast';
import { TimeSegments } from '@/features/settlement/TimeSegments';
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
  const ui = mount(segmentPage());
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

test.each(['pending_first_review', 'pending_final_review', 'posted', 'closed'])(
  'a valid seal remains valid after submission (%s)',
  async (statusCode) => {
    vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(
      envelope({
        run: { statusCode },
        draft,
        latestRevision: {
          timeRevisionId: 'time-2',
          kindCode: 'submitted',
          revision: 2,
          bucketCount: 0,
          sourceCount: 0,
        },
        ready: false,
        blockers: [{ code: 'stale', count: 1 }],
      }),
    );
    vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(
      envelope(page([settlementItem])),
    );
    vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerBuckets').mockResolvedValue(
      envelope(page([])),
    );
    const ui = mount(React.createElement(TimeSettlementPage));
    expect(await ui.findByText('已送审 第 2 版')).toBeTruthy();
    expect(
      ui.queryAllByText(/锁定考勤记录已过期|重新锁定考勤|先在.*生成草稿|需要结算草稿与有效锁定考勤记录/),
    ).toHaveLength(0);
    expect(ui.queryByRole('button', { name: '随结算送审' })).toBeNull();
    expect(ui.getByRole('link', { name: '回到活动收尾' })).toBeTruthy();
  },
);

test('a stale seal in a draft still tells the owner to reseal', async () => {
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(
    envelope({
      run: { statusCode: 'drafting' },
      draft: { ...draft, sealCurrent: false },
      latestRevision: null,
      ready: false,
      blockers: [{ code: 'stale', count: 1 }],
    }),
  );
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(
    envelope(page([settlementItem])),
  );
  const ui = mount(React.createElement(TimeSettlementPage));
  expect(await ui.findByText(/重新锁定考勤并重新生成草稿/)).toBeTruthy();
  expect(ui.queryByRole('button', { name: '准备分类时长' })).toBeNull();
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
  expect(ui.getByText('草稿 第 1 版，共 100 人次')).toBeTruthy();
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
  const posted = { ...submitted, statusCode: 'posted', postingBatchId:'posted-batch' };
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

  expect(await ui.findByText(/正在等初审/)).toBeInTheDocument();
  expect(ui.getByText('刷新结算状态')).not.toBeVisible();
  fireEvent.click(ui.getByText('查看结算版本'));
  fireEvent.click(ui.getByRole('button', { name: '刷新结算状态' }));
  expect(await ui.findByText(/正在等终审/)).toBeInTheDocument();
  fireEvent.click(ui.getByRole('button', { name: '刷新结算状态' }));
  expect(await ui.findByText(/终审已通过，正在入账/)).toBeInTheDocument();
  fireEvent.click(ui.getByRole('button', { name: '刷新结算状态' }));
  expect(await ui.findByText(/审核已通过。完成结算后/)).toBeInTheDocument();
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
    draft: workingDraft, submitted: stage === 'drafting' ? null : {id:'submitted',version:2}, posted: null, closure: null };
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
  if (gapCode === 'missing_contribution_rule') {
    expect(ui.getByText(/请管理员在后台「队务设置 → 贡献值规则」补齐活动类型和考勤角色对应的规则/)).toBeVisible();
    expect(ui.getByText(/再回到这里重新生成结算草稿，核对人工调整/)).toBeVisible();
    expect(ui.queryByText(/到「活动设置」为该岗位选择贡献分策略/)).not.toBeInTheDocument();
  }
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
  await waitFor(() => expect(ui.getByRole('button', { name: '提交审核' })).toBeEnabled());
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
    return envelope({ activityId:'synthetic', sealId: 'seal-2', sealRevision: 2 });
  });
  const readGeneration = Promise.withResolvers<void>();
  const generate = vi.spyOn(api.app, 'AppManagedActivitiesControllerGenerateSettlement').mockImplementation(async () => {
    await readGeneration.promise;
    stage = 'ready';
    return envelope({ outcome: 'draft', settlementVersionId: 'draft-2', settlementVersion: 2 });
  });
  const ui = mount(React.createElement(SettlementPage));
  const readForReseal = await ui.findByRole('button', { name: '确认锁定考勤并生成结算' });
  expect(ui.queryByRole('button', { name: '提交审核' })).toBeNull();
  expect(ui.queryByRole('button', { name: '重新生成结算草稿' })).toBeNull();
  fireEvent.click(readForReseal);
  await waitFor(() => expect(generate).toHaveBeenCalledOnce());
  expect(reseal).toHaveBeenCalledOnce();
  expect(reseal.mock.invocationCallOrder[0]).toBeLessThan(generate.mock.invocationCallOrder[0]);
  expect(ui.queryByRole('button', { name: '提交审核' })).toBeNull();
  expect(ui.queryByRole('button', { name: /锁定考勤并生成/ })).toBeNull();
  readGeneration.resolve();
  expect(await ui.findByRole('button', { name:'提交审核' })).toBeEnabled();
  expect(generate).toHaveBeenCalledOnce();
  expect(workbench.mock.calls.length).toBeGreaterThanOrEqual(3);
});

function segmentPage() {
  return React.createElement(TimeSegments, {
    activityId:'synthetic',draft,
    identityInfo:new Map([['person-1',{label:settlementItem.member.label,session:settlementItem.session.name}]]),
    onSaved: () => {},
  });
}

const pendingProof = {regimeCode:'policy_v1',pending:true,revisionId:null,recognizedPointsTotal:null};
const timeBase = {activityId:'synthetic',run:{statusCode:'drafting',settlementRunId:'run'},
  draft, latestRevision:null, contributionProof:pendingProof};
function draftWorkbench() {
  return vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench').mockResolvedValue(envelope({
    activityId:'synthetic',run:{statusCode:'drafting',id:'run'},
    seal:{id:draft.evidenceSealId, evidenceRevision:1,populationRevision:1,workflowRevision:1},
    draft:{id:draft.settlementVersionId,version:draft.version,evidenceSealId:draft.evidenceSealId},
    contributionProof:pendingProof,gaps:[{gapCode:'contribution_pending',count:1}],
  }));
}

function autoAllocation(count: number, fault?: 'page' | 'write' | 'single' | 'manual') {
  draftWorkbench();
  const prepare = vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerPrepare').mockResolvedValue(envelope({}));
  const sources = Array.from({ length: count }, (_, index) => ({
    ...source, sourceSegmentId: `auto-source-${index+1}`,
  }));
  const committed = new Set<string>();
  let interrupted = false;
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockImplementation(async () => {
    const remaining = count - committed.size;
    return envelope({ ...timeBase, ready:false,
      blockers: remaining ? [{ code: 'allocation_required', count: remaining }] : [{code:'contribution_pending',count:1}] });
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
    if (fault === 'manual' && body.sourceSegmentId === 'auto-source-51' && !interrupted) {
      interrupted = true;
      throw new ApiError({ code: 20222, status: 400, method: 'POST', message: '请核对本段' });
    }
    if (fault === 'write' && body.sourceSegmentId === 'auto-source-2' && !interrupted) {
      interrupted = true;
      throw new ApiError({ code: -1, status: 0, method: 'POST', message: '连接中断' });
    }
    expect(committed.has(body.sourceSegmentId)).toBe(false);
    committed.add(body.sourceSegmentId);
    return envelope({});
  });
  const success = vi.spyOn(toast, 'success').mockImplementation(() => {});
  return { ui: mount(fault === 'single' ? segmentPage() : React.createElement(SettlementPage)), read, allocate, committed, success, prepare };
}

test('auto recognition gathers all source pages before its first allocation', async () => {
  const { ui, read, allocate, committed, success, prepare } = autoAllocation(51);
  expect(ui.queryByRole('button', {name:/一键自动认定/})).toBeNull();
  await waitFor(() => expect(allocate).toHaveBeenCalledTimes(51));
  const secondPageCall = read.mock.calls.findIndex(([, query]) => query?.page === 2);
  expect(secondPageCall).toBeGreaterThanOrEqual(0);
  expect(read.mock.invocationCallOrder[secondPageCall]).toBeLessThan(allocate.mock.invocationCallOrder[0]);
  expect(allocate.mock.calls[50][1].sourceSegmentId).toBe('auto-source-51');
  expect(committed.size).toBe(51);
  await waitFor(() => expect(prepare).toHaveBeenCalledTimes(1));
  expect(prepare.mock.invocationCallOrder[0]).toBeGreaterThan(allocate.mock.invocationCallOrder[50]);
  expect(success).not.toHaveBeenCalled();
});

test('第二页的服务段确需人工认定时直接打开该段，保存后从剩余段继续', async () => {
  const { ui, allocate, committed, prepare } = autoAllocation(52, 'manual');
  const sheet = within(await ui.findByRole('dialog', { name: '时长认定' }));
  expect(sheet.getByText(/请核对本段是否要求手工认定/)).toBeVisible();
  expect(allocate).toHaveBeenCalledTimes(51);
  expect(committed.size).toBe(50);
  expect(prepare).not.toHaveBeenCalled();
  fireEvent.change(sheet.getByLabelText(/调整原因/), { target: { value: '已按纸质表复核' } });
  fireEvent.click(sheet.getByRole('button', { name: '保存手工认定' }));
  await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  expect(allocate.mock.calls[51][1]).toMatchObject({sourceSegmentId:'auto-source-51',recognitionModeCode:'manual'});
  expect(allocate.mock.calls[52][1]).toMatchObject({sourceSegmentId:'auto-source-52',recognitionModeCode:'automatic'});
  expect(allocate).toHaveBeenCalledTimes(53);
  expect(committed.size).toBe(52);
});

test('unavailable later source page prevents all automatic writes', async () => {
  const { ui, allocate, success } = autoAllocation(51, 'page');
  expect(ui.queryByRole('button', {name:/一键自动认定/})).toBeNull();
  expect(await ui.findByText('无法读齐出勤时段，本次未开始认定。')).toBeVisible();
  expect(await ui.findByText('后页暂时无法读取')).toBeVisible();
  expect(allocate).not.toHaveBeenCalled();
  expect(success).not.toHaveBeenCalled();
  fireEvent.click(ui.getByRole('button', { name: '重新核对并计算' }));
  await waitFor(() => expect(allocate).toHaveBeenCalledTimes(51));
});

test('an interrupted allocation reports confirmed progress and retry skips what is already saved', async () => {
  const { ui, allocate, success } = autoAllocation(3, 'write');
  expect(await ui.findByText('已确认 1 / 3 条出勤时段认定成功。请核对剩余出勤时段后再继续。')).toBeVisible();
  expect(await ui.findByText('操作结果暂时无法确认，请先刷新页面核对，避免重复提交。')).toBeVisible();
  expect(ui.queryByText(/请打开待认定的出勤时段|请核对本段是否要求手工认定/)).toBeNull();
  expect(allocate).toHaveBeenCalledTimes(2);
  expect(success).not.toHaveBeenCalled();
  const retry = ui.getByRole('button', { name: '重新核对并计算' });
  await waitFor(() => expect(retry).toBeEnabled());
  fireEvent.click(retry);
  await waitFor(() => expect(allocate).toHaveBeenCalledTimes(4));
  const bodies = allocate.mock.calls.map(([, body]) => body);
  expect(bodies.map((body) => body.sourceSegmentId)).toEqual(['auto-source-1','auto-source-2','auto-source-2','auto-source-3']);
  expect(bodies[1].operationKey).toBe(bodies[2].operationKey);
});

test.each(['posted', 'closed', 'correction_open'])('settlement shows the current posted result, after correcting two members (%s)', async (statusCode) => {
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench').mockResolvedValue(envelope({
    run: { statusCode }, seal: { id: 'seal-1', sealRevision: 1 },
    draft: { id: 'draft-1', version: 1, statusCode: 'draft' }, submitted: null,
    posted: { id: 'posted-4', version: 4, statusCode: 'approved', postingBatchId: 'batch-4' }, closure: null, gaps: [],
  }));
  const items = [3540, 2640].map((seconds, index) => ({
    ...settlementItem, identityId: 'p' + index, recognizedServiceHours: seconds / 3600,
  }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page(items)));
  const ui = mount(React.createElement(SettlementPage));
  const label = await ui.findByText('已入账服务时长');
  expect(label.parentElement?.textContent).toContain('1.72小时');
  expect(label.parentElement?.textContent).toContain('认定贡献分合计 4');
  expect(ui.getByText('已入账 第 4 版，共 2 人次')).toBeTruthy();
  expect(ui.getByRole('link', { name: statusCode === 'correction_open' ? '去处理更正申请' : '时长与贡献分更正' }))
    .toHaveAttribute('href', '/manage/activities/synthetic/time-corrections');
  expect(ui.getByText(/认定 0.98 小时/)).toBeTruthy();
  expect(ui.getByText(/认定 0.73 小时/)).toBeTruthy();
  expect(ui.queryByText('草稿认定服务时长')).toBeNull();
  expect(clients[0].getQueryCache().getAll().some((item) => item.queryKey.includes('items') && item.queryKey.includes('posted-4'))).toBe(true);
});

test('生成草稿未收到回执，先核对状态，再由用户点「可以再试一次」复用同一次操作', async () => {
  const read = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench').mockResolvedValue(envelope({
    run: null, seal: { id: 'seal-1', sealRevision: 1 }, draft: null,
    submitted: null, posted: null, closure: null, gaps: [{ gapCode: 'draft_missing', count: 1 }],
  }));
  const generate = vi.spyOn(api.app, 'AppManagedActivitiesControllerGenerateSettlement')
    .mockRejectedValueOnce(new ApiError({ status: 0, code: 0, message: '响应中断', method: 'POST' }))
    .mockResolvedValue(envelope({ outcome: 'created' }));
  const ui = mount(React.createElement(SettlementPage));
  fireEvent.click(await ui.findByRole('button', { name: '重试生成结算草稿' }));
  expect(await ui.findByText('还没查到新草稿，可以再试一次。')).toBeVisible();
  expect(read.mock.calls.length).toBeGreaterThan(1);
  expect(generate).toHaveBeenCalledTimes(1);
  fireEvent.click(ui.getByRole('button', { name: '可以再试一次' }));
  await waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
  expect(generate.mock.calls[1]).toEqual(generate.mock.calls[0]);
});

test.each([true, false])('工作台只在没有锁定考勤记录时指引先锁定考勤，有凭证 %s', async (sealed) => {
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench').mockResolvedValue(envelope({
    run: null, seal: sealed ? { id: 'seal-1', sealRevision: 1 } : null, draft: null,
    submitted: null, posted: null, closure: null,
    gaps: [{ gapCode: 'settlement_run_missing', count: 1 }, { gapCode: 'draft_missing', count: 1 }],
  }));
  const ui = mount(React.createElement(SettlementPage));
  await ui.findByRole('button', { name: sealed ? '重试生成结算草稿' : '确认锁定考勤并生成结算' });
  if (sealed) {
    expect(ui.queryAllByText(/先锁定考勤/)).toHaveLength(0);
    expect(ui.getByText('考勤已锁定，结算草稿还没生成，不用再锁定考勤。')).toBeTruthy();
    expect(ui.queryByRole('button', { name: /锁定考勤并生成/ })).toBeNull();
  } else {
    expect(ui.getByText('请核对签到和签退，确认锁定后将不能直接修改考勤。')).toBeTruthy();
    expect(ui.queryByRole('button', { name: '重试生成结算草稿' })).toBeNull();
  }
});

test.each(['manual', 'automatic'] as const)(
  'one segment accepts its own evidence for %s recognition and changes the key only for a changed intent',
  async (mode) => {
    vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(
      envelope({ run: { statusCode: 'drafting' }, draft, latestRevision: null, blockers: [{ code: 'allocation_required', count: 1 }] }),
    );
    vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerSources').mockResolvedValue(envelope(page([source])));
    vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([settlementItem])));
    const failNotice = vi.spyOn(toast, 'error');
    const reject = new ApiError({ status: 400, code: 20218, message: '活动分类结算请求无效', method: 'POST' });
    const allocate = vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerAllocate')
      .mockRejectedValueOnce(reject).mockRejectedValueOnce(reject).mockResolvedValue(envelope({}));
    const upload = vi.spyOn(activityMedia, 'uploadActivityImage');
    const ui = mount(segmentPage());
    fireEvent.click(await ui.findByRole('button', { name: /synthetic member.*待认定/ }));
    const sheet = within(ui.getByRole('dialog', { name: '时长认定' }));
    if (mode === 'manual') fireEvent.change(sheet.getByLabelText(/调整原因/), { target: { value: '审核现场记录' } });
    const submit = sheet.getByRole('button', { name: mode === 'manual' ? '保存手工认定' : '按政策自动认定' });
    const file = new File(['synthetic'], '在岗记录.png', { type: 'image/png' });
    const pick = () => fireEvent.change(sheet.getByLabelText('上传证明照片'), { target: { files: [file] } });
    let complete!: (id: string) => void;
    upload.mockReturnValueOnce(new Promise<string>((resolve) => { complete = resolve; }));
    pick();
    await waitFor(() => expect(upload).toHaveBeenCalledWith('synthetic', file));
    expect(sheet.getByRole('button', { name: '按政策自动认定' })).toBeDisabled();
    expect(sheet.getByRole('button', { name: '保存手工认定' })).toBeDisabled();
    expect(allocate).not.toHaveBeenCalled();
    complete('owned-image-1');
    await sheet.findByText('在岗记录.png');
    for (let attempt = 1; attempt <= 2; attempt++) {
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(submit);
      await waitFor(() => expect(allocate).toHaveBeenCalledTimes(attempt));
      expect(await sheet.findByText(/请核对时段和分类/)).toBeVisible();
      expect(failNotice).not.toHaveBeenCalled();
    }
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(sheet.getByRole('button', { name: '移除在岗记录.png' }));
    expect(sheet.queryByText('在岗记录.png')).toBeNull();
    upload.mockResolvedValueOnce('owned-image-2');
    pick();
    await sheet.findByText('在岗记录.png');
    expect(sheet.queryByText(/请核对时段和分类/)).toBeNull();
    fireEvent.click(submit);
    await waitFor(() => expect(allocate).toHaveBeenCalledTimes(3));
    const [initial, retry, revised] = allocate.mock.calls.map(([, body]) => body);
    expect(initial).toMatchObject({ recognitionModeCode: mode, evidenceAttachmentIds: ['owned-image-1'], sourceSegmentId: source.sourceSegmentId });
    expect(initial.operationKey).toBeTruthy();
    expect(retry).toEqual(initial);
    expect(revised.evidenceAttachmentIds).toEqual(['owned-image-2']);
    expect(initial.operationKey).not.toBe(revised.operationKey);
    await waitFor(() => expect(ui.queryByRole('dialog', { name: '时长认定' })).not.toBeInTheDocument());
    fireEvent.click(ui.getByRole('button', { name: /synthetic member.*待认定/ }));
    expect(ui.queryByText('在岗记录.png')).toBeNull();
  },
);

test('a rejected batch directs the owner to add evidence per segment, with no silent allocation after upload failure', async () => {
  const { ui, allocate, success } = autoAllocation(1);
  allocate.mockRejectedValueOnce(new ApiError({ status: 400, code: 20218, message: '活动分类结算请求无效', method: 'POST' }));
  expect(await ui.findByText(/这个时段需要你手工核对/)).toBeVisible();
  expect(success).not.toHaveBeenCalled();
  const image = new File(['synthetic'], '补证.png', { type: 'image/png' });
  vi.spyOn(activityMedia, 'uploadActivityImage').mockRejectedValueOnce(new Error('图片格式不支持'));
  const sheet = within(await ui.findByRole('dialog', { name: '时长认定' }));
  expect(sheet.getByText(/请核对时段和分类/)).toBeVisible();
  fireEvent.change(sheet.getByLabelText(/调整原因/), { target: { value: '按值勤名单认定' } });
  fireEvent.change(sheet.getByLabelText('上传证明照片'), { target: { files: [image] } });
  expect(await sheet.findByText(/图片格式不支持/)).toBeVisible();
  expect(sheet.getByRole('button', { name: '按政策自动认定' })).toBeDisabled();
  expect(sheet.getByRole('button', { name: '保存手工认定' })).toBeDisabled();
  expect(allocate).toHaveBeenCalledTimes(1);
  fireEvent.click(sheet.getByRole('button', { name: '放弃这次上传' }));
  expect(sheet.getByRole('button', { name: '保存手工认定' })).toBeEnabled();
  expect(allocate).toHaveBeenCalledTimes(1);
});

test('closing the sheet after a failed attempt preserves the same intent when reopening the segment', async () => {
  const { ui, allocate } = autoAllocation(1, 'single');
  allocate.mockRejectedValueOnce(new Error('连接中断'));
  const open = async () => {
    fireEvent.click(await ui.findByRole('button', { name: /synthetic member.*待认定/ }));
    return within(ui.getByRole('dialog', { name: '时长认定' }));
  };
  const first = await open();
  fireEvent.click(first.getByRole('button', { name: '按政策自动认定' }));
  await waitFor(() => expect(allocate).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(first.getByRole('button', { name: '取消' })).toBeEnabled());
  fireEvent.click(first.getByRole('button', { name: '取消' }));
  const second = await open();
  fireEvent.click(second.getByRole('button', { name: '按政策自动认定' }));
  await waitFor(() => expect(allocate).toHaveBeenCalledTimes(2));
  expect(allocate.mock.calls[1][1]).toEqual(allocate.mock.calls[0][1]);
});

test('a successful single allocation clears the stale failed batch notice', async () => {
  const failNotice = vi.spyOn(toast, 'error');
  const { ui, allocate, committed } = autoAllocation(1);
  allocate.mockRejectedValueOnce(new ApiError({ status: 400, code: 20218, message: '活动分类结算请求无效', method: 'POST' }));
  expect(await ui.findByRole('dialog', { name: '时长认定' })).toBeVisible();
  const single = within(ui.getByRole('dialog', { name: '时长认定' }));
  fireEvent.click(single.getByRole('button', { name: '按政策自动认定' }));
  await waitFor(() => expect(committed.size).toBe(1));
  await waitFor(() => expect(ui.queryByRole('dialog', { name: '时长认定' })).not.toBeInTheDocument());
  expect(ui.queryByText(/请核对剩余出勤时段|本次未开始认定/)).toBeNull();
  expect(ui.queryByText(/这个时段需要你手工核对/)).toBeNull();
  expect(failNotice).not.toHaveBeenCalled();
});


test('an unconfirmed individual write keeps an inline warning until the user checks the result', async () => {
  const { ui, allocate, success } = autoAllocation(1, 'single');
  const failNotice = vi.spyOn(toast, 'error');
  allocate.mockRejectedValueOnce(new ApiError({ code: -1, status: 0, method: 'POST', message: '连接中断' }));
  fireEvent.click(await ui.findByRole('button', { name: /synthetic member.*待认定/ }));
  const single = within(ui.getByRole('dialog', { name: '时长认定' }));
  fireEvent.click(single.getByRole('button', { name: '按政策自动认定' }));
  expect(await single.findByText('操作结果暂时无法确认，请先刷新页面核对，避免重复提交。')).toBeVisible();
  expect(single.queryByText(/请核对时段和分类/)).toBeNull();
  expect(allocate).toHaveBeenCalledTimes(1);
  expect(failNotice).not.toHaveBeenCalled();
  expect(success).not.toHaveBeenCalled();
});

test.each([true,false])('待计算时自动准备，其他缺口阻止准备，计算完成之前不能送审（有缺口 %s）', async blocked => {
  draftWorkbench();
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(
    envelope({...timeBase, ready:false, blockers:[{code:'contribution_pending',count:1},
      ...(blocked ? [{code:'open_segment',count:1}] : [])]}),
  );
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([settlementItem])));
  const prepare=vi.spyOn(api.app,'AppManagedActivityTimeSettlementControllerPrepare').mockResolvedValue(envelope({}));
  const ui = mount(React.createElement(SettlementPage));
  if (blocked) {
    await ui.findByText('时段待核对');
    expect(prepare).not.toHaveBeenCalled();
  } else {
    await waitFor(() => expect(prepare).toHaveBeenCalledExactlyOnceWith('synthetic',{
      operationKey:expect.any(String),expectedDraftVersion:1,expectedEvidenceSealId:'seal-1',expectedTimeRevision:0,
    }));
    expect(await ui.findByRole('button',{name:'重新读取'})).toBeVisible();
    expect(prepare).toHaveBeenCalledTimes(1);
  }
  expect(ui.queryByRole('button',{name:'提交审核'})).toBeNull();
});

test('M28 更正后的分类汇总和更正账本使用生效版本，原时长分录仍属于首次修订',async()=>{
  vi.spyOn(api.app,'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({
    run:{statusCode:'posted',currentPostedVersionId:'corrected-version',viewerIsOwner:true},draft:null,
    latestRevision:{timeRevisionId:'time-1',settlementVersionId:'version-1',kindCode:'submitted',revision:1,
      bucketCount:1,sourceCount:1,createdAt:'2026-12-06T03:00:00Z'},blockers:[]}));
  vi.spyOn(api.app,'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([settlementItem])));
  vi.spyOn(api.app,'AppManagedActivityTimeSettlementControllerBuckets').mockResolvedValue(envelope(page([
    {bucketId:'b1',participationIdentityId:'person-1',categoryCode:'volunteer_service',recognizedSeconds:3600,calculatedSeconds:3600},
  ])));
  const rows=['reversal','credit'].map((entryTypeCode,i)=>({id:'item'+i,entryTypeCode,
    secondsDelta:i===1?3540:-3600,rootEntryId:'root1',participationIdentityId:'person-1',categoryCode:'volunteer_service'}));
  const current=vi.spyOn(api.app,'AppManagedActivityTimeSettlementControllerCorrectionLedger').mockResolvedValue(envelope({
    manifestId:'manifest2',settlementVersionId:'corrected-version',replacementSecondsTotal:'3540',
    reversalSecondsTotal:'-3600',netSecondsDelta:'-60',contentHash:'a'.repeat(64),resultPage:page(rows),
  }));
  const ui=mount(React.createElement(TimeSettlementPage));
  expect((await ui.findByText('已认定分类时长')).parentElement?.textContent).toContain('0.98小时');
  expect(current).toHaveBeenCalledWith('synthetic','corrected-version',expect.anything());
  expect((await ui.findAllByTitle('志愿服务 0.98 小时')).length).toBe(2);
  expect(ui.getByText(/原结算结果/)).toBeVisible();
  expect(ui.getByText('按最新生效的更正汇总')).toBeVisible();
  expect(ui.queryByText(/第 1 版 的认定结果|可在本页查看已送审的分类汇总/)).toBeNull();
});

test.each(['current','changed','unbalanced'])('M28 分页扣回后读取完整补记，版本和合计必须吻合 %s', async mode=>{
  vi.spyOn(api.app,'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(envelope({
    run:{statusCode:'posted',currentPostedVersionId:'v3',viewerIsOwner:true},draft:null,
    latestRevision:{timeRevisionId:'time-1',settlementVersionId:'v1',kindCode:'submitted',revision:1,
      bucketCount:1,sourceCount:1,createdAt:'2026-12-06T03:00:00Z'},blockers:[]}));
  vi.spyOn(api.app,'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(envelope(page([settlementItem])));
  const original=vi.spyOn(api.app,'AppManagedActivityTimeSettlementControllerBuckets').mockResolvedValue(envelope(page([])));
  const current=vi.spyOn(api.app,'AppManagedActivityTimeSettlementControllerCorrectionLedger')
    .mockImplementation(async(_activity,_version,q)=>{
      const first=q?.page===1;
      const row={id:first?'reversal-1':'new-1',entryTypeCode:first?'reversal':'credit',rootEntryId:'root',
        categoryCode:'volunteer_service',secondsDelta:first?-3600:3540,participationIdentityId:'person-1'};
      return envelope({contentHash:'f'.repeat(64),settlementVersionId:mode==='changed'&&!first?'v2':'v3',
        replacementSecondsTotal:mode==='unbalanced'?'3600':'3540',resultPage:{...page([row],2,1),page:q?.page}});
    });
  const ui=mount(React.createElement(TimeSettlementPage));
  if(mode==='current'){
    expect((await ui.findByText('已认定分类时长')).parentElement?.textContent).toContain('0.98小时');
  }else{
    expect(await ui.findByText('更正明细与当前入账版本不一致')).toBeVisible();
    expect(ui.queryByText('已认定分类时长')).toBeNull();
  }
  expect(current).toHaveBeenCalledTimes(2);
  // 只允许展开原始修订时读取原桶，分类合计不能尝试从原桶兜底。
  expect(original.mock.calls.every(([,revision])=>revision==='time-1')).toBe(true);
});
