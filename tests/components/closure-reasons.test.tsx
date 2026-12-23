import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SettlementPage from '@/features/settlement/SettlementPage';
import type { AppSettlementCloseResponseDto } from '@/api/generated/app/types';

const { close } = vi.hoisted(() => ({ close: vi.fn() }));
vi.mock('@/features/manage/api', () => ({
  useManagedActivity: (activityId?: string) => {
    if (activityId) throw new Error('关账前不应额外读取完结身份');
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
    isSuccess: true,
    data: { run: { statusCode: 'posted' }, posted: { id: 'v3', version: 3, statusCode: 'posted', postingBatchId: 'b3' } },
  }),
  useSettlementItems: () => ({ isSuccess: true, data: { pages: [{ items: [], total: 0 }] } }),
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
  ['settlement_incomplete', 20094, '当前结算版本未终审生效或未覆盖全部应结算人口', '请核对终审结果，逐人检查有无漏记或混入其他活动的人员。'],
  ['ledger_incomplete', 20096, '正式账本尚未全部生效，或存在日上限、重复入账、时间重叠、名额对账异常', '请逐日核对认定时长和贡献分与入账明细，并检查当日封顶分。'],
  ['execution_not_ended', 20090, '活动尚未结束', null],
] as const)('关账被 %s 拦住时保留完整原因，并只提示该项的核对方向', async (gapCode, bizCode, message, hint) => {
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
  fireEvent.click(screen.getByRole('button', { name: '关账' }));
  expect(screen.queryByRole('button', {name: '确认关账'})).toBeNull();
  const report = within(await screen.findByRole('dialog', { name: '关账检查' }));
  expect(report.getByRole('button', {name: gapCode === 'ledger_incomplete' ? '去查看时长明细' :
    gapCode === 'settlement_incomplete' ? '去逐人核对' : '去查看活动'})).toBeVisible();
  expect(report.getByText('1 项')).toBeVisible();
  expect(report.getByText(message)).toBeVisible();
  expect(report.getByText(message).closest('.line-clamp-3')).toBeNull();
  if (hint) expect(report.getByText(hint)).toBeVisible();
  expect(report.queryAllByText(/^请(核对终审结果|逐日核对)/)).toHaveLength(hint ? 1 : 0);
  expect(close).toHaveBeenCalledOnce();
  expect(close.mock.calls[0]?.[0]).toEqual({ expectedSettlementVersionId: 'v3', expectedPostingBatchId: 'b3' });
});
