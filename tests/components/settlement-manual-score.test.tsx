import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SettlementPage from '@/features/settlement/SettlementPage';

const { update, policy } = vi.hoisted(() => ({ update: vi.fn(), policy: { pending: false } }));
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
    data: { run: { statusCode: 'drafting' }, seal: { id: 'seal-1', sealRevision: 1 }, ...(policy.pending ? { contributionProof: { regimeCode: 'policy_v1', pending: true } } : {}), draft: { id: 'v3', version: 3, statusCode: 'draft' } },
  }),
  useSettlementItems: () => ({
    isSuccess: true,
    data: { pages: [{ items: [{
      identityId: 'row-one', resultCode: 'present', decisionCode: 'determined',
      session: { name: '合成场次' }, member: { label: '合成队员' },
      calculatedServiceHours: 0.82, recognizedServiceHours: 0.82,
      calculatedContributionPoints: policy.pending ? null : 2, recognizedContributionPoints: policy.pending ? null : 1.5,
      adjustmentReason: '原认定依据',
    }], total: 1 }] },
  }),
  useSettlementVersion: () => ({}),
  useUnlockAttendance: () => ({}),
  useSealEvidence: () => ({}),
  useGenerateSettlement: () => ({}),
  useSubmitSettlement: () => ({}),
  useCloseSettlement: () => ({}),
  useUpdateDraftItem: () => ({ mutate: update }),
}));

afterEach(() => { cleanup(); update.mockReset(); policy.pending = false; });

function openRow() {
  render(
    <MemoryRouter initialEntries={['/manage/activities/test/settlement']}>
      <Routes>
        <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: /合成队员/ }));
  const sheet = within(screen.getByRole('dialog'));
  return {
    sheet,
    hours: sheet.getByRole('spinbutton', { name: /认定服务时长/ }),
    points: sheet.getByRole('spinbutton', { name: /认定贡献分/ }),
    save: sheet.getByRole('button', { name: '保存认定' }),
  };
}

it.each(['points', 'hours'] as const)('到场认定清空 %s 不能当成零保存，明确填零才生效', (key) => {
  const form = openRow();
  expect(form.save).toBeEnabled();
  fireEvent.change(form[key], { target: { value: '' } });
  expect(form.save).toBeDisabled();
  fireEvent.click(form.save);
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(form[key], { target: { value: '0' } });
  expect(form.save).toBeEnabled();
  fireEvent.click(form.save);
  expect(update).toHaveBeenCalledOnce();
  expect(update.mock.calls[0]?.[0]).toEqual({
    identityId: 'row-one',
    body: {
      expectedDraftVersion: 3, resultCode: 'present', reason: '原认定依据',
      recognizedContributionPoints: key === 'points' ? 0 : 1.5,
      recognizedServiceHours: key === 'hours' ? 0 : 0.82,
    },
  });
});

it('展示建议分但沿用人工认定值，修改须填写依据，说明认定依据会给审核人查看', () => {
  const { points, sheet, save } = openRow();
  expect(points).toHaveValue(1.5);
  expect(sheet.getByText('系统建议贡献分')).toBeVisible();
  expect(sheet.getByText(/审核人会看到这段认定依据/)).toBeVisible();
  const reason = sheet.getByRole('textbox', { name: /认定依据/ });
  fireEvent.change(points, { target: { value: '1.25' } });
  fireEvent.change(reason, { target: { value: '  ' } });
  expect(save).toBeDisabled();
  fireEvent.change(reason, { target: { value: '  复核实际分工  ' } });
  fireEvent.click(save);
  expect(update.mock.calls[0]?.[0].body).toMatchObject({
    recognizedContributionPoints: 1.25, recognizedServiceHours: 0.82, reason: '复核实际分工',
  });
});

it('核定分与接口同为两位小数，最大 999.99，禁止静默舍入', () => {
  const { points, save } = openRow();
  for (const value of ['-1', '1000', '1.234']) {
    fireEvent.change(points, { target: { value } });
    expect(save).toBeDisabled();
  }
  fireEvent.change(points, { target: { value: '999.99' } });
  expect(save).toBeEnabled();
  fireEvent.click(save);
  expect(update.mock.calls[0]?.[0].body.recognizedContributionPoints).toBe(999.99);
});

it('非到场结果按原规则明确归零，恢复到场后仍须填写刚才清空的值', () => {
  const { points, hours, save, sheet } = openRow();
  const result = sheet.getByRole('combobox');
  fireEvent.change(points, { target: { value: '' } });
  fireEvent.change(result, { target: { value: 'absent' } });
  expect(points).toBeDisabled();
  expect(hours).toBeDisabled();
  expect(points).toHaveValue(0);
  expect(hours).toHaveValue(0);
  expect(save).toBeEnabled();
  fireEvent.change(result, { target: { value: 'present' } });
  expect(save).toBeDisabled();
  fireEvent.change(result, { target: { value: 'absent' } });
  fireEvent.click(save);
  expect(update.mock.calls[0]?.[0].body).toMatchObject({
    resultCode: 'absent', recognizedServiceHours: 0, recognizedContributionPoints: 0,
  });
});

it('待计算不预填人工零分，也不允许从普通送审入口绕过政策准备', () => {
  policy.pending = true;
  const { sheet, points, save } = openRow();
  expect((points as HTMLInputElement).value).toBe('');
  expect((save as HTMLButtonElement).disabled).toBe(true);
  expect((sheet.getByRole('button', {name:'按现场计算值填入'}) as HTMLButtonElement).disabled).toBe(true);
  expect(document.querySelector('a[href="/manage/activities/test/time-settlement"]')).toBeNull();
  expect(screen.getByText(/时长和人员结果还没对齐/)).toBeInTheDocument();
  expect(screen.queryByRole('button', {name: '提交审核'})).toBeNull();
});

it('跨日长场次逐人认定与批量认定使用同一时长范围，不自动舍入多余的小数', () => {
  const form = openRow();
  for (const value of ['1000', '24.001']) {
    fireEvent.change(form.hours, { target: { value } });
    expect(form.save).toBeDisabled();
  }
  fireEvent.change(form.hours, { target: { value: '25.25' } });
  expect(form.save).toBeEnabled();
  fireEvent.click(form.save);
  expect(update).toHaveBeenCalledOnce();
  expect(update.mock.calls[0]?.[0].body.recognizedServiceHours).toBe(25.25);
});
