import React from 'react';
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { api } from '@/api/client';
import TimeCorrectionsPage from '@/features/settlement/TimeCorrectionsPage';

let client: QueryClient;
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});
const envelope = (data: unknown) => ({ code: 0, data, message: 'ok' }) as never;
const page = (items: unknown[]) => ({ items, total: items.length, page: 1, pageSize: 50 });
const hash = 'b'.repeat(64);
const slots = ['甲上午', '甲下午', '乙上午'];
const sections = ['volunteer_service', 'organization', 'training', 'non_creditable'];
const roots = slots.flatMap((id, i) =>
  sections.map((categoryCode, j) => ({
    id: id + categoryCode,
    participationIdentityId: id,
    categoryCode,
    recognizedSeconds: j === 0 ? 2457 + i : j === 1 ? 61 : 0,
  })),
);
const absence = {
  participationIdentityId: slots[0],
  resultCode: 'absent',
  recognizedServiceHours: '0.00',
  recognizedContributionPoints: '0.00',
  lateFlag: true,
  earlyLeaveFlag: false,
  adjustmentReason: '现场核对缺席',
};
const corrected = (id: string) =>
  roots.map((r) => ({
    rootEntryId: r.id,
    recognizedSeconds: r.participationIdentityId === id ? 0 : r.recognizedSeconds,
  }));
function request(statusCode = 'pending') {
  return {
    requestId: 'pending-original',
    requestTypeCode: 'result',
    statusCode,
    requestVersion: 1,
    baseSettlementVersionId: 'version-1',
    submittedAt: '2026-12-01T00:00:00Z',
    viewerAction: statusCode === 'returned' ? 'resubmit' : 'review',
    reason: '组长核对',
    participationIdentityId: slots[0],
    requestedChangeJson: {
      schemaVersion: 2,
      results: [{ ...absence }],
      segments: [],
      timeCorrection: {
        baseSettlementVersionId: 'version-1',
        baseTimeLedgerHash: hash,
        reason: absence.adjustmentReason,
        items: corrected(slots[0]),
      },
    },
  };
}

const pointsReason = '按现场核实的任务补计贡献分';
function pointsRequest(state = 'pending') {
  const doc = request(state);
  doc.requestTypeCode = 'points';
  doc.reason = pointsReason;
  doc.requestedChangeJson.results = [{
    ...absence,
    resultCode: 'present',
    recognizedServiceHours: '1.25',
    recognizedContributionPoints: '2.50',
    adjustmentReason: pointsReason,
  }];
  doc.requestedChangeJson.timeCorrection.reason = pointsReason;
  doc.requestedChangeJson.timeCorrection.items = corrected('');
  return doc;
}

function segmentRequest(state = 'pending') {
  const doc = request(state);
  const checkInAt = '2026-12-01T01:00:00Z';
  const checkOutAt = '2026-12-01T01:40:00Z';
  const key = { participationIdentityId: slots[0], segmentKey: 'morning' };
  return {
    ...doc,
    requestTypeCode: 'time',
    requestedChangeJson: {
      ...doc.requestedChangeJson,
      schemaVersion: 3,
      results: [],
      segments: [{ ...key, checkInAt, checkOutAt, resultCode: 'valid', serviceHours: '0.67' }],
      allocations: [{
        ...key, baseSegmentRevisionId: 'rev', baseAllocationRevisionId: 'allocation',
        recognitionModeCode: 'manual', manualReason: '核实结束时间', evidenceAttachmentIds: [],
        slices: [{ categoryCode: 'volunteer_service', intervalKindCode: 'service_segment',
          startAt: checkInAt, endAt: checkOutAt }],
      }],
      timeCorrection: {
        ...doc.requestedChangeJson.timeCorrection,
        items: roots.map((r) => ({
          rootEntryId: r.id,
          recognizedSeconds: r.participationIdentityId === slots[0]
            ? r.categoryCode === 'volunteer_service' ? 2400 : 0
            : r.recognizedSeconds,
        })),
      },
    },
  };
}

function setup(current?: ReturnType<typeof request> | ReturnType<typeof segmentRequest>, mode = 'regular') {
  const mock = api.app;
  vi.spyOn(mock, 'AppManagedActivitiesControllerDetail').mockResolvedValue(
    envelope({
      activity: { id: 'example', statusCode: mode === 'posted' ? 'published' : 'completed' },
      myResponsibility: { responsibilityType: 'owner' },
    }),
  );
  vi.spyOn(mock, 'AppManagedActivitiesControllerSettlementWorkbench').mockResolvedValue(
    envelope({
      run: { statusCode: mode === 'posted' ? 'posted' : 'closed' },
      posted: { id: 'version-1' },
      ...(mode === 'native' ? { contributionProof: { regimeCode: 'policy_v1' } } : {}),
    }),
  );
  vi.spyOn(mock, 'AppManagedActivitiesControllerSettlementVersionDetail').mockResolvedValue(
    envelope({
      version: { id: mode === 'stale' ? 'version-0' : 'version-1' },
      ...(mode === 'native' ? { contributionProof: { regimeCode: 'policy_v1' } } : {}),
    }),
  );
  vi.spyOn(mock, 'AppManagedActivityTimeSettlementControllerWorkbench').mockResolvedValue(
    envelope({ ...(mode==='review-only'?{run:{statusCode:'correction_open',viewerIsOwner:false,currentPostedVersionId:'version-1',correctionBackgroundDisabled:true}}:{}),
      latestRevision: { settlementVersionId: 'version-1', timeRevisionId: 'time-1' } }),
  );
  vi.spyOn(mock, 'AppManagedActivityTimeCorrectionControllerList').mockResolvedValue(
    envelope(
      page(
        current
          ? [
              {
                requestId: current.requestId,
                requestVersion: current.requestVersion,
                baseSettlementVersionId: current.baseSettlementVersionId,
                statusCode: current.statusCode,
                submittedAt: current.submittedAt,
              },
            ]
          : [],
      ),
    ),
  );
  vi.spyOn(mock, 'AppManagedActivityTimeCorrectionControllerSources').mockResolvedValue(envelope(page([])));
  vi.spyOn(mock, 'AppManagedActivityTimeCorrectionControllerDetail').mockResolvedValue(envelope(current));
  vi.spyOn(mock, 'AppManagedActivityTimeCorrectionJobsControllerList').mockResolvedValue(envelope(page([])));
  const results = slots.map((identityId, i) => ({
    identityId,
    member: { label: identityId.slice(0, 1) },
    session: { name: identityId.slice(1) },
    decisionCode: 'determined',
    resultCode: mode === 'absent' ? 'absent' : 'present',
    lateFlag: i === 0,
    earlyLeaveFlag: false,
    recognizedServiceHours: mode === 'missing-hours' ? null : 1.25,
    recognizedContributionPoints: 2,
  }));
  vi.spyOn(mock, 'AppManagedActivitiesControllerSettlementItems').mockImplementation(async (_id, q) => {
    const n = q?.page ?? 1;
    if (mode === 'page2' && n === 2) throw new Error('第二页未返回');
    return envelope({ items: results.slice((n - 1) * 2, n * 2), total: 3, page: n, pageSize: 2 });
  });
  const entries = mode === 'zero' ? roots.map((r) => ({ ...r, recognizedSeconds: 0 })) : roots;
  vi.spyOn(mock, 'AppManagedActivityTimeSettlementControllerLedger').mockResolvedValue(
    envelope({
      contentHash: hash,
      timeRevisionId: 'time-1',
      manifestId: 'manifest',
      entryCount: entries.length,
      resultPage: page(entries),
    }),
  );
  vi.spyOn(mock, 'AppManagedActivityTimeSettlementControllerCorrectionLedger').mockRejectedValue(
    new ApiError({ code: 20230, status: 404, message: 'root only' }),
  );
  const submit = vi
    .spyOn(mock, 'AppManagedActivityTimeCorrectionControllerSubmit')
    .mockImplementation(() => new Promise(() => {}));
  const resubmit = vi
    .spyOn(mock, 'AppManagedActivityTimeCorrectionControllerResubmit')
    .mockImplementation(() => new Promise(() => {}));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const ui = render(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/manage/activities/example/corrections'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: '/manage/activities/:activityId/corrections',
            element: React.createElement(TimeCorrectionsPage),
          }),
        ),
      ),
    ),
  );
  return { ui, submit, resubmit };
}
const open = async (ui: ReturnType<typeof render>) => {
  const button = await ui.findByRole('button', { name: '更正时长或出席' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  return within(ui.getByRole('dialog', { name: '发起时长更正' }));
};
const tick = /改为缺席/;
const openPoints = async (ui: ReturnType<typeof render>) => {
  const button = await ui.findByRole('button', { name: '单独更正贡献分' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  return within(ui.getByRole('dialog', { name: '单独更正贡献分' }));
};
const openRequest = async (ui: ReturnType<typeof render>) => {
  fireEvent.click(await ui.findByText(/结算更正申请 · 第/));
  return within(await ui.findByRole('dialog', { name: '更正申请' }));
};

test('M28 已按贡献政策入账时，在填写前说明需要逐段分摊，不再发起 V2 申请', async () => {
  const { ui, submit } = setup(undefined, 'native');
  expect(await ui.findByText(/更正需要核对原始打卡时段和分配记录/)).toBeVisible();
  expect(ui.queryByRole('button', { name: '更正时长或出席' })).toBeNull();
  expect(ui.queryByText(/此处只支持修改分类时长|在这里发起更正/)).toBeNull();
  expect(submit).not.toHaveBeenCalled();
});

test('M28 即使原结算允许普通更正，已退回的逐段申请也不能用 V2 表单重提', async () => {
  const doc = segmentRequest('returned');
  const { ui, resubmit } = setup(doc);
  const detail = await openRequest(ui);
  expect(await detail.findByText(/不能用普通表单重新提交/)).toBeVisible();
  expect(detail.queryByRole('button', { name: '重新提交' })).toBeNull();
  expect(resubmit).not.toHaveBeenCalled();
});

test('M28 逐段更正不能只凭合计时长通过，保留退回核对能力', async () => {
  const doc = segmentRequest();
  const { ui } = setup(doc, 'native');
  const detail = await openRequest(ui);
  expect(await detail.findByText(/无法逐段核对.*暂不可通过/)).toBeVisible();
  expect(detail.getByRole('button', { name: '通过' })).toBeDisabled();
  expect(detail.getByRole('button', { name: '退回' })).toBeEnabled();
});

test.each(['posted', 'closed'])('入账后只改一人一场的贡献分，保留出勤标记和所有分类的精确秒数 %s', async (mode) => {
  const { ui, submit } = setup(undefined, mode);
  const sheet = await openPoints(ui);
  await sheet.findByRole('option', { name: '乙 · 上午' });
  expect(sheet.queryByRole('option', { name: '整场活动' })).toBeNull();
  const save = sheet.getByRole('button', { name: '提交更正申请' });
  const target = sheet.getByLabelText(/更正目标/);
  const reason = sheet.getByLabelText(/申请理由/);
  expect(save).toBeDisabled();
  fireEvent.change(target, { target: { value: slots[0] } });
  expect(sheet.queryByRole('checkbox', { name: tick })).toBeNull();
  expect(sheet.queryByLabelText(/认定时长/)).toBeNull();
  const score = sheet.getByLabelText(/更正后的贡献分/);
  expect(reason).toHaveAttribute('maxlength', '500');
  fireEvent.change(reason, { target: { value: pointsReason } });
  for (const invalid of ['', '-0.01', '999.01', '001', '2.005', '1e2', '.5', '2.00', 'NaN']) {
    fireEvent.change(score, { target: { value: invalid } });
    expect(save).toBeDisabled();
  }
  for (const valid of ['0', '999.00', '2.5']) {
    fireEvent.change(score, { target: { value: valid } });
    expect(save).toBeEnabled();
  }
  fireEvent.change(target, { target: { value: slots[1] } });
  expect(score).toHaveValue('');
  expect(reason).toHaveValue('');
  expect(save).toBeDisabled();
  fireEvent.change(target, { target: { value: slots[0] } });
  fireEvent.change(score, { target: { value: '2.5' } });
  expect(sheet.getByText(/认定贡献分从 2 分改为 2.5 分/)).toBeVisible();
  fireEvent.change(reason, { target: { value: '  ' } });
  expect(save).toBeDisabled();
  fireEvent.change(reason, { target: { value: '  ' + pointsReason + '  ' } });
  fireEvent.click(save);
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const payload = submit.mock.calls[0][1];
  expect(payload).toMatchObject({ requestTypeCode: 'points', participationIdentityId: slots[0], reason: pointsReason });
  expect(payload.requestedChangeJson).toEqual(pointsRequest().requestedChangeJson);
});

test.each(['missing-hours', 'absent', 'page2', 'stale'])('原始入账数据不适合改分时不允许提交 %s', async (mode) => {
  const { ui } = setup(undefined, mode);
  const sheet = await openPoints(ui);
  await sheet.findByText(/暂无可单独更正|到场结果还未核实/);
  expect(sheet.queryByRole('option', { name: '甲 · 上午' })).toBeNull();
  expect(sheet.getByRole('button', { name: '提交更正申请' })).toBeDisabled();
});

test('已退回的改分申请锁定队员和场次，可改为零分且不标缺席', async () => {
  const { ui, resubmit } = setup(pointsRequest('returned'));
  const detail = await openRequest(ui);
  fireEvent.click(await detail.findByRole('button', { name: '重新提交' }));
  const sheet = within(ui.getByRole('dialog', { name: '重新提交更正' }));
  const score = await sheet.findByLabelText(/更正后的贡献分/);
  expect(score).toHaveValue('2.50');
  expect(sheet.queryByRole('combobox')).toBeNull();
  expect(sheet.queryByRole('checkbox')).toBeNull();
  fireEvent.change(score, { target: { value: '0' } });
  fireEvent.click(sheet.getByRole('button', { name: '重新提交' }));
  await waitFor(() => expect(resubmit).toHaveBeenCalledTimes(1));
  const expected = pointsRequest();
  expected.requestedChangeJson.results[0].recognizedContributionPoints = '0.00';
  expect(resubmit.mock.calls[0][2]).toMatchObject({
    requestTypeCode: 'points', participationIdentityId: slots[0], requestedChangeJson: expected.requestedChangeJson,
  });
});

test('审核单人改分时可核对队员、场次和分数变化', async () => {
  const { ui } = setup(pointsRequest());
  const detail = await openRequest(ui);
  expect(await detail.findByText(/认定贡献分从 2 分改为 2.5 分/)).toBeVisible();
  expect(detail.getByText('甲 · 上午')).toBeVisible();
  expect(detail.getByText(pointsReason)).toBeVisible();
  expect(detail.getByRole('button', { name: '通过' })).toBeEnabled();
});

test.each(['native', 'flag', 'time', 'points', 'identity', 'other', 'duplicate', 'blank', 'empty', 'hash'])(
  '改分申请混入其他变更、超出范围或无法核实时不得通过 %s', async (mode) => {
    const doc = pointsRequest();
    const row = doc.requestedChangeJson.results[0];
    const time = doc.requestedChangeJson.timeCorrection;
    if (mode === 'flag') row.lateFlag = false;
    if (mode === 'time') row.recognizedServiceHours = '1.26';
    if (mode === 'points') row.recognizedContributionPoints = '999.01';
    if (mode === 'identity') doc.participationIdentityId = slots[1];
    if (mode === 'other') time.items.at(-1)!.recognizedSeconds++;
    if (mode === 'duplicate') doc.requestedChangeJson.results.push({ ...row });
    if (mode === 'blank') row.adjustmentReason = '  ';
    if (mode === 'empty') doc.requestedChangeJson.results = [];
    if (mode === 'hash') time.baseTimeLedgerHash = 'a'.repeat(64);
    const { ui } = setup(doc, mode);
    const detail = await openRequest(ui);
    expect(await detail.findByText(/暂不可通过/)).toBeVisible();
    expect(detail.getByRole('button', { name: '通过' })).toBeDisabled();
    expect(detail.getByRole('button', { name: '退回' })).toBeEnabled();
  },
);

test.each(['ok', 'missing-label', 'mixed', 'time', 'empty-reason'])(
  '独立终审人只读本申请的身份和完整时长，列出申请中的出勤标记，不读取负责人名单 %s',
  async (mode) => {
    const doc = { ...pointsRequest(), reviewTargetLabel: mode === 'missing-label' ? '' : '甲 · 上午场' };
    const row = doc.requestedChangeJson.results[0];
    row.recognizedServiceHours = mode === 'time' ? '1.25' : (2457 / 3600).toFixed(2);
    if (mode === 'mixed') doc.requestedChangeJson.timeCorrection.items[0].recognizedSeconds++;
    if (mode === 'empty-reason') doc.reason = '  ';
    const { ui } = setup(doc, 'review-only');
    const detail = await openRequest(ui);
    if (mode === 'ok') {
      expect(await detail.findByText(/甲 · 上午场/)).toBeVisible();
      expect(detail.getByText(/申请改为 2.5 分，志愿服务 0.68 小时/)).toBeVisible();
      expect(detail.getByText(/申请记录为到场、迟到、未早退/)).toBeVisible();
      expect(detail.getByRole('button', { name: '通过' })).toBeEnabled();
    } else {
      expect(await detail.findByText(/暂不可通过/)).toBeVisible();
      expect(detail.getByRole('button', { name: '通过' })).toBeDisabled();
      expect(detail.getByRole('button', { name: '退回' })).toBeEnabled();
    }
    expect(ui.queryByRole('button', { name: '单独更正贡献分' })).toBeNull();
    expect(api.app.AppManagedActivitiesControllerSettlementVersionDetail).not.toHaveBeenCalled();
    expect(api.app.AppManagedActivitiesControllerSettlementItems).not.toHaveBeenCalled();
    expect(api.app.AppManagedActivitiesControllerSettlementWorkbench).not.toHaveBeenCalled();
  },
);

test('M35 负责人必须先选身份，明确确认后只更正该人该场，保留其他认定到秒', async () => {
  const { ui, submit } = setup();
  const sheet = await open(ui);
  expect(sheet.queryByRole('checkbox', { name: tick })).toBeNull();
  await sheet.findByRole('option', { name: '乙 · 上午' });
  const target = sheet.getByLabelText('更正目标');
  fireEvent.change(target, { target: { value: slots[2] } });
  fireEvent.click(await sheet.findByRole('checkbox', { name: tick }));
  fireEvent.change(target, { target: { value: slots[0] } });
  const confirmed = await sheet.findByRole('checkbox', { name: tick });
  expect(confirmed).not.toBeChecked();
  fireEvent.click(confirmed);
  expect(sheet.getByText(/认定贡献.*2 分.*0 分/)).toBeVisible();
  fireEvent.change(sheet.getByLabelText(/变更说明/), { target: { value: '现场核对缺席' } });
  fireEvent.change(sheet.getByLabelText(/申请理由/), { target: { value: '组长核对' } });
  fireEvent.click(sheet.getByRole('button', { name: '提交更正申请' }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  const payload = submit.mock.calls[0][1];
  expect(payload).toMatchObject({ requestTypeCode: 'result', participationIdentityId: slots[0] });
  expect(payload.requestedChangeJson).toEqual(request().requestedChangeJson);
});

test('M35 仅把认定调为零，仍是时长申请，不代改出席和积分', async () => {
  const { ui, submit } = setup();
  const sheet = await open(ui);
  fireEvent.change(sheet.getByLabelText('更正目标'), { target: { value: slots[0] } });
  await sheet.findByRole('checkbox', { name: tick });
  for (const input of sheet.getAllByLabelText('认定时长（分钟）').slice(0, 4)) {
    fireEvent.change(input, { target: { value: '0' } });
  }
  fireEvent.change(sheet.getByLabelText(/变更说明/), { target: { value: '不计时长' } });
  fireEvent.change(sheet.getByLabelText(/申请理由/), { target: { value: '组长核对' } });
  fireEvent.click(sheet.getByRole('button', { name: '提交更正申请' }));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit.mock.calls[0][1]).toMatchObject({
    requestTypeCode: 'time',
    requestedChangeJson: {
      results: [],
      segments: [],
      timeCorrection: { items: corrected(slots[0]) },
    },
  });
});

test('M35 已认定零秒仍能明确纠正人的到场结果', async () => {
  const { ui } = setup(undefined, 'zero');
  const sheet = await open(ui);
  fireEvent.change(sheet.getByLabelText('更正目标'), { target: { value: slots[0] } });
  fireEvent.click(await sheet.findByRole('checkbox', { name: tick }));
  fireEvent.change(sheet.getByLabelText(/变更说明/), { target: { value: '出席登记有误' } });
  fireEvent.change(sheet.getByLabelText(/申请理由/), { target: { value: '复查名单' } });
  expect(sheet.getByRole('button', { name: '提交更正申请' })).toBeEnabled();
});
test('M35 退回后仍锁定原人原场，重提不丢结果', async () => {
  const { ui, resubmit } = setup(request('returned'));
  const detail = await openRequest(ui);
  const redo = await detail.findByRole('button', { name: '重新提交' });
  await waitFor(() => expect(redo).toBeEnabled());
  fireEvent.click(redo);
  const sheet = within(ui.getByRole('dialog', { name: '重新提交更正' }));
  expect(await sheet.findByRole('checkbox', { name: tick })).toBeChecked();
  expect(sheet.queryByLabelText('更正目标')).toBeNull();
  fireEvent.change(sheet.getByLabelText(/申请理由/), { target: { value: '再次确认' } });
  fireEvent.click(sheet.getByRole('button', { name: '重新提交' }));
  await waitFor(() => expect(resubmit).toHaveBeenCalledTimes(1));
  expect(resubmit.mock.calls[0][2]).toMatchObject({
    requestTypeCode: 'result',
    participationIdentityId: slots[0],
    requestedChangeJson: request().requestedChangeJson,
  });
});
test('M35 终审人看到身份、缺席结果和认定贡献变化', async () => {
  const { ui } = setup(request());
  const detail = await openRequest(ui);
  expect(await detail.findByText(/甲 · 上午.*到场.*缺席/)).toBeVisible();
  expect(detail.getByText(/认定贡献.*2 分.*0 分/)).toBeVisible();
  expect(detail.getByText('现场核对缺席')).toBeVisible();
  expect(detail.getByRole('button', { name: '通过' })).toBeEnabled();
});
test.each(['native', 'stale', 'page2', 'absent', 'wrong-target', 'wrong-amount', 'extra'])(
  'M35 无法核对的缺席申请不允许通过，保留退回操作 %s',
  async (mode) => {
    const doc = request();
    if (mode === 'wrong-target') doc.participationIdentityId = slots[1];
    if (mode === 'wrong-amount') doc.requestedChangeJson.timeCorrection.items.at(-1)!.recognizedSeconds += 5;
    if (mode === 'extra')
      doc.requestedChangeJson.results.push({ ...absence, participationIdentityId: slots[1] });
    const { ui } = setup(doc, mode);
    const detail = await openRequest(ui);
    expect(await detail.findByText(/暂不可通过/)).toBeVisible();
    expect(detail.getByRole('button', { name: '通过' })).toBeDisabled();
    expect(detail.getByRole('button', { name: '退回' })).toBeEnabled();
  },
);

test('M35 无类型的列表不冒称分类时长，打开详情才能展示服务端结算结果类型', async () => {
  const { ui } = setup(request());
  const item = await ui.findByRole('button', { name: /结算更正申请 · 第/ });
  expect(item).not.toHaveTextContent('分类时长');
  expect(item).toHaveTextContent('结算更正申请 · 第');
  fireEvent.click(item);
  const detail = within(await ui.findByRole('dialog', { name: '更正申请' }));
  expect((await detail.findAllByText(/^结算结果$/)).length).toBe(2);
  expect(detail.queryByText(/pending-/)).toBeNull();
  expect(await detail.findByText(/甲 · 上午.*到场.*缺席/)).toBeVisible();
});

const segmentStart = '2026-12-01T01:00:00.000Z';
const segmentEnd = '2026-12-01T01:40:57.000Z';
const endAfterReturn = '2026-12-01T01:40:00.000Z';
const facts = [
  { key: 'morning', categoryCode: 'volunteer_service', startAt: segmentStart, endAt: segmentEnd },
  { key: 'afternoon', categoryCode: 'organization', startAt: '2026-12-01T05:00:00.000Z', endAt: '2026-12-01T05:01:01.000Z' },
].map(({key,categoryCode,startAt,endAt}) => ({
  baseSettlementVersionId: 'version-1', segmentKey: key, checkInAt: startAt, checkOutAt: endAt,
  allocation: {
    sourceSegmentId: 'seg-' + key, sourceSegmentRevision: 1, allocationRevisionId: 'allocation-' + key, revision: 1,
    participationIdentityId: slots[0], activityId: 'example', recognitionModeCode: 'automatic', manualReason: null,
    sliceCount: 1, slices: [{categoryCode, startAt, endAt, intervalKindCode: 'service_segment'}],
    evidence: [{ordinal: 0, attachmentId: 'attachment-'+key}], policyVersionId: 'policy',
    policy: {allowSplit:false,rounding:{mode:'floor',quantumSeconds:1}},
    effectiveFrom:'2026-01-01T00:00:00.000Z',effectiveUntil:null,
  },
}));
function twoPages() {
  return vi.mocked(api.app.AppManagedActivityTimeCorrectionControllerSources).mockImplementation(async (_k,q) => {
    const n = q.page ?? 1;
    return envelope({page:n,pageSize:1,total:2,items:[facts[n-1]]});
  });
}
function fullRequest(status = 'pending') {
  const doc = segmentRequest(status);
  return Object.assign(doc, {
    attachmentIds:['request-proof'],
    requestedChangeJson: {
      ...doc.requestedChangeJson,
      segments: [{...doc.requestedChangeJson.segments[0],checkInAt:segmentStart,checkOutAt:endAfterReturn}],
      allocations: [{...doc.requestedChangeJson.allocations[0],baseSegmentRevisionId:'seg-morning',
        baseAllocationRevisionId:'allocation-morning',recognitionModeCode:'automatic',manualReason:null,
        evidenceAttachmentIds:['attachment-morning'],slices:[]}],
      timeCorrection:{
        ...doc.requestedChangeJson.timeCorrection,
        items: roots.map(r => ({rootEntryId:r.id,recognizedSeconds:r.id===roots[0].id ? 2400:r.recognizedSeconds}))
          .sort((a,b)=>a.rootEntryId<b.rootEntryId?-1:1),
      },
    },
  });
}

test('M28 逐段发起会读完另一页时段，只改目标的志愿时长并带齐原凭证', async () => {
  const { ui, submit } = setup(undefined,'native');
  const sources = twoPages();
  const button=await ui.findByRole('button',{name:'发起逐段更正'});
  await waitFor(()=>expect(button).toBeEnabled());
  fireEvent.click(button);
  const form = within(await ui.findByRole('dialog',{name:'发起逐段更正'}));
  await form.findByText('乙 · 上午');
  fireEvent.change(form.getByLabelText('队员和场次'),{target:{value:slots[0]}});
  const [end] = await form.findAllByLabelText('更正后签退');
  expect(sources).toHaveBeenLastCalledWith('example', expect.objectContaining({
    participationIdentityId:slots[0],baseSettlementVersionId:'version-1',page:2,
  }));
  fireEvent.change(end,{target:{value:'2026-12-01T09:40'}});
  fireEvent.change(form.getByLabelText('时段更正依据'),{target:{value:'核对原记录'}});
  fireEvent.change(form.getByLabelText('申请说明'),{target:{value:'缩短第一段'}});
  expect(form.getByText(/2457 秒 → 2400 秒/)).toBeVisible();
  fireEvent.click(form.getByRole('button',{name:'提交逐段更正'}));
  await waitFor(()=>expect(submit).toHaveBeenCalledTimes(1));
  const sent = submit.mock.calls[0][1];
  const ref = fullRequest().requestedChangeJson;
  expect(sent.requestedChangeJson).toEqual({...ref,timeCorrection:{...ref.timeCorrection,reason:'核对原记录'}});
  expect(sent.participationIdentityId).toBe(slots[0]);
});

test('M28 逐段退回重提保留目标、证据及未变时段，沿用首次申请的来源',async()=>{
  const {ui,resubmit}=setup(fullRequest('returned'),'native');
  twoPages();
  const detail=await openRequest(ui);
  fireEvent.click(await detail.findByRole('button',{name:'修改逐段更正'}));
  const form=within(await ui.findByRole('dialog',{name:'重新提交逐段更正'}));
  expect(form.getByLabelText('队员和场次')).toBeDisabled();
  fireEvent.change(form.getAllByLabelText('更正后签退')[0],{target:{value:'2026-12-01T09:39'}});
  fireEvent.click(form.getByRole('button',{name:'确认重新提交'}));
  await waitFor(()=>expect(resubmit).toHaveBeenCalledTimes(1));
  expect(resubmit.mock.calls[0][1]).toBe(request('returned').requestId);
  expect(resubmit.mock.calls[0][2]).toMatchObject({attachmentIds:['request-proof'],requestedChangeJson:{
    schemaVersion:3,segments:[{serviceHours:'0.65',checkOutAt:'2026-12-01T01:39:00.000Z'}],
    allocations:[{baseSegmentRevisionId:'seg-morning',evidenceAttachmentIds:['attachment-morning']}],
  }});
});

test('M28 逐段审核独立核对来源与各分类时长后显示前后时段，允许通过',async()=>{
  const {ui}=setup(fullRequest(),'native');
  twoPages();
  const detail=await openRequest(ui);
  expect(await detail.findByText(/更正后 2026-12-01 09:00:00 至 2026-12-01 09:40:00/)).toBeVisible();
  expect(detail.getByText(/原时段 2026-12-01 09:00:00 至 2026-12-01 09:40:57/)).toBeVisible();
  expect(detail.getByRole('button',{name:'通过'})).toBeEnabled();
});

test('M28 逐段审核不能放过同一账本中其他人的秒数变化', async()=>{
  const doc=fullRequest();
  doc.requestedChangeJson.timeCorrection.items.find(r=>r.rootEntryId===roots[8].id)!.recognizedSeconds+=1;
  const {ui}=setup(doc,'native');
  const reads=twoPages();
  const detail=await openRequest(ui);
  await waitFor(()=>expect(reads).toHaveBeenCalledTimes(2));
  expect(await detail.findByText(/无法逐段核对.*暂不可通过/)).toBeVisible();
  expect(detail.getByRole('button',{name:'通过'})).toBeDisabled();
  expect(detail.getByRole('button',{name:'退回'})).toBeEnabled();
});

test('M28 无生成草稿权限的终审人通过已入账版本核对逐段申请，不请求负责人工作台',async()=>{
  const {ui}=setup({...fullRequest(),reviewTargetLabel:'甲 · 上午场'} as ReturnType<typeof fullRequest>,'review-only');
  twoPages();
  const detail=await openRequest(ui);
  expect(await detail.findByText(/更正后 2026-12-01 09:00:00 至 2026-12-01 09:40:00/)).toBeVisible();
  expect(detail.getByRole('button',{name:'通过'})).toBeEnabled();
  expect(detail.getAllByText(/甲 · 上午场/).length).toBeGreaterThan(0);
  expect(api.app.AppManagedActivitiesControllerSettlementWorkbench).not.toHaveBeenCalled();
  expect(api.app.AppManagedActivitiesControllerDetail).not.toHaveBeenCalled();
  expect(api.app.AppManagedActivitiesControllerSettlementItems).not.toHaveBeenCalled();
  expect(api.app.AppManagedActivityTimeCorrectionJobsControllerList).not.toHaveBeenCalled();
  expect(api.app.AppManagedActivityTimeCorrectionControllerList).toHaveBeenCalledWith('example',
    expect.objectContaining({baseSettlementVersionId:'version-1'}));
  expect(ui.queryByRole('button',{name:'发起逐段更正'})).toBeNull();
});

test('M28 独立审核人缺少目标信息时不猜测身份，不能批准但可退回',async()=>{
  const {ui}=setup(fullRequest(),'review-only');
  const reads=twoPages();
  const detail=await openRequest(ui);
  await waitFor(()=>expect(reads).toHaveBeenCalledTimes(2));
  expect(await detail.findByText(/无法逐段核对.*暂不可通过/)).toBeVisible();
  expect(detail.getByRole('button',{name:'通过'})).toBeDisabled();
  expect(detail.getByRole('button',{name:'退回'})).toBeEnabled();
  expect(api.app.AppManagedActivitiesControllerSettlementItems).not.toHaveBeenCalled();
});
