import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SettlementPage from '@/features/settlement/SettlementPage';

const { update } = vi.hoisted(() => ({ update: vi.fn() }));
vi.mock('@/features/settlement/api', () => ({
  useSettlementWorkbench: () => ({
    isSuccess: true,
    data: { run: { statusCode: 'drafting' }, draft: { id: 'v3', version: 3, statusCode: 'draft' } },
  }),
  useSettlementItems: () => ({
    isSuccess: true,
    data: { pages: [{ items: [{
      identityId: 'row-one', resultCode: 'present', decisionCode: 'determined',
      session: { name: '合成场次' }, member: { label: '合成队员' },
      calculatedServiceHours: 0.82, recognizedServiceHours: 0.82,
      calculatedContributionPoints: 2, recognizedContributionPoints: 1.5,
      adjustmentReason: '原认定依据',
    }], total: 1 }] },
  }),
  useSettlementVersion: () => ({}),
  useSealEvidence: () => ({}),
  useGenerateSettlement: () => ({}),
  useSubmitSettlement: () => ({}),
  useCloseSettlement: () => ({}),
  useUpdateDraftItem: () => ({ mutate: update }),
}));

afterEach(() => { cleanup(); update.mockReset(); });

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

it('展示建议分但沿用人工认定值，修改须填写依据，不能承诺向审核人展示原文', () => {
  const { points, sheet, save } = openRow();
  expect(points).toHaveValue(1.5);
  expect(sheet.getByText('系统建议贡献分')).toBeVisible();
  expect(sheet.queryByText(/审核人会看到/)).toBeNull();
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
