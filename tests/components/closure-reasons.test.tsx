import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SettlementPage from '@/features/settlement/SettlementPage';
import type { AppSettlementCloseResponseDto } from '@/api/generated/app/types';

const { close } = vi.hoisted(() => ({ close: vi.fn() }));
vi.mock('@/features/manage/api', () => ({
  useManagedActivity: (activityId?: string) => {
    if (activityId) throw new Error('完成结算前不应额外读取完结身份');
    return {};
  },
}));
vi.mock('@/features/settlement/api', () => ({
  useCompleteActivity: () => ({}),
  useTimeBuckets: () => ({}),
  useTimeSettlementWorkbench: () => ({}),
  useAllocateAllTime: () => ({}),
  usePrepareTimeSettlement: () => ({}),
  useSettlementWorkbench: () => ({
    isFetchedAfterMount: true,
    isSuccess: true,
    data: { run: { statusCode: 'posted' }, posted: { id: 'v3', version: 3, statusCode: 'posted', postingBatchId: 'b3' } },
  }),
  useSettlementItems: () => ({ isFetchedAfterMount: true, isSuccess: true, data: { pages: [{ items: [], total: 0 }] } }),
  useSettlementVersion: () => ({}),
  useUnlockAttendance: () => ({}),
  useSealEvidence: () => ({}),
  useGenerateSettlement: () => ({}),
  useSubmitSettlement: () => ({}),
  useCloseSettlement: () => ({ mutate: close }),
  useUpdateDraftItem: () => ({}),
}));

afterEach(() => {
  cleanup();
  close.mockReset();
});

it.each([
  ['settlement_incomplete', 20094, '当前结算版本未终审生效或未覆盖全部应结算人口', '请对照终审结果，逐人检查有没有漏记，或把其他活动的队员算了进来。'],
  ['ledger_incomplete', 20096, '正式账本尚未全部生效，或存在日上限、重复入账、时间重叠、名额对账异常', '请按天核对时长和贡献分的入账明细，注意每天的积分上限。'],
  ['execution_not_ended', 20090, '活动尚未结束', null],
  ['future_gap', 20999, 'internal_error: activityId', null],
] as const)('完成结算被 %s 拦住时显示对应的中文原因，并只提示该项的核对方向', async (gapCode, bizCode, message, hint) => {
  const blocked: AppSettlementCloseResponseDto = {
    outcome: 'blocked', activityId: 'a',
    checks: [{ gapCode, bizCode, count: 1, passed: false }, { gapCode: 'evidence_not_sealed', bizCode: 20091, count: 0, passed: true }],
    gaps: [{ gapCode, bizCode, message, count: 1 }],
  };
  close.mockImplementationOnce((_, handlers) => handlers.onSuccess(blocked));
  render(
    <MemoryRouter initialEntries={['/manage/activities/a/settlement']}>
      <Routes>
        <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: '完成结算' }));
  expect(screen.queryByRole('button', {name: '确认完成结算'})).toBeNull();
  const report = within(await screen.findByRole('dialog', { name: '结算前检查' }));
  expect(report.getByRole('button', {name: gapCode === 'ledger_incomplete' ? '去查看时长明细' :
    gapCode === 'settlement_incomplete' ? '去逐人核对' : '去查看活动'})).toBeVisible();
  expect(report.getByText('1 项')).toBeVisible();
  const reason = {
    settlement_incomplete: '结算名单和实际参加情况还没对上。',
    ledger_incomplete: '时长或贡献分的入账记录还没核对一致。',
    execution_not_ended: '活动还没有结束，请先核对活动状态。',
    future_gap: '这项检查还没通过，请刷新核对后再试。',
  }[gapCode];
  expect(report.queryByText(message)).toBeNull();
  expect(report.getByText(reason)).toBeVisible();
  expect(report.getByText(reason).closest('.line-clamp-3')).toBeNull();
  if (hint) expect(report.getByText(hint)).toBeVisible();
  expect(report.queryAllByText(/^请(对照终审结果|按天核对)/)).toHaveLength(hint ? 1 : 0);
  expect(close).toHaveBeenCalledOnce();
  expect(close.mock.calls[0]?.[0]).toEqual({ expectedSettlementVersionId: 'v3', expectedPostingBatchId: 'b3' });
});
