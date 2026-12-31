import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SettlementPage from '@/features/settlement/SettlementPage';

const { update, policy } = vi.hoisted(() => ({
  update: vi.fn(),
  policy: { pending: false, hours: 5 as number | null, points: 3 as number | null },
}));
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
    isFetchedAfterMount: true,
    isSuccess: true,
    data: {
      run: { statusCode: 'drafting' },
      seal: { id: 'seal-1', sealRevision: 1 },
      ...(policy.pending ? { contributionProof: { regimeCode: 'policy_v1', pending: true } } : {}),
      draft: { id: 'v3', version: 3, statusCode: 'draft' },
    },
  }),
  useSettlementItems: () => ({
    isFetchedAfterMount: true,
    isSuccess: true,
    data: {
      pages: [
        {
          items: [
            {
              identityId: 'row-one',
              resultCode: 'present',
              decisionCode: 'determined',
              session: { id: 'session-one', name: '合成场次' },
              member: { id: 'member-one', label: '合成队员' },
              calculatedServiceHours: 0.82,
              recognizedServiceHours: 0.82,
              evidenceHoursLimit: policy.hours,
              calculatedContributionPoints: policy.pending ? null : 2,
              recognizedContributionPoints: policy.pending ? null : policy.points,
              adjustmentReason: '原认定依据',
            },
          ],
          total: 1,
        },
      ],
    },
  }),
  useSettlementVersion: () => ({}),
  useUnlockAttendance: () => ({}),
  useSealEvidence: () => ({}),
  useGenerateSettlement: () => ({}),
  useSubmitSettlement: () => ({}),
  useCloseSettlement: () => ({}),
  useUpdateDraftItem: () => ({ mutate: update }),
}));

afterEach(() => {
  cleanup();
  update.mockReset();
  policy.pending = false;
  policy.hours = 5;
  policy.points = 3;
});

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
    save: sheet.getByRole('button', { name: '保存认定' }),
    reason: sheet.getByRole('textbox', { name: /认定依据/ }),
  };
}

it.each([
  [5, 0],
  [6, 3],
  [4, 1.25],
  [24.01, 999.99],
])('到离记录 %s 小时、贡献分 %s 只读，不拿旧稿或建议覆盖', (hours, points) => {
  Object.assign(policy, { hours, points });
  const { sheet, save, reason } = openRow();
  expect(sheet.queryByRole('spinbutton')).toBeNull();
  expect(sheet.getByText('当前认定时长').parentElement).toHaveTextContent('0.82 小时');
  expect(sheet.getByText(/认定时长与当前到离不一致/)).toBeVisible();
  expect(sheet.queryByText('按现场计算值填入')).toBeNull();
  expect(sheet.getByText(/上次依据/)).toHaveTextContent('原认定依据');
  expect(sheet.getByText(/审核人会看到/)).toBeVisible();
  expect(save).toBeDisabled();
  fireEvent.change(reason, { target: { value: ' 核对纸质表 ' } });
  fireEvent.click(save);
  expect(sheet.getByText('贡献分').parentElement).toHaveTextContent(points + ' 分');
  expect(update.mock.calls[0][0].body).not.toHaveProperty('recognizedContributionPoints');
  expect(update.mock.calls[0][0]).toEqual({
    identityId: 'row-one',
    body: {
      expectedDraftVersion: 3,
      resultCode: 'present',
      recognizedServiceHours: hours,
      reason: '核对纸质表',
    },
  });
});

it.each([
  [-1, 0],
  [1000, 1],
  [24.001, 2],
  [5, 1000],
  [5, 1.234],
  [5, -1],
])('不发送非法回显 %s 小时 %s 分，也不自行舍入', (hours, points) => {
  Object.assign(policy, { hours, points });
  const { save, reason } = openRow();
  fireEvent.change(reason, { target: { value: '核对' } });
  expect(save).toBeDisabled();
});

it.each(['leave', 'absent'])('有完整到离不能改成 %s 清零', (result) => {
  const { sheet, save, reason } = openRow();
  fireEvent.change(reason, { target: { value: '核对' } });
  fireEvent.change(sheet.getByRole('combobox'), { target: { value: result } });
  expect(save).toBeDisabled();
  expect(sheet.getByRole('link', { name: '查看打卡记录' })).toHaveAttribute(
    'href',
    '/manage/activities/test/onsite?tab=records',
  );
});
it.each(['leave', 'absent'])('无打卡不会默认缺席，明确选择 %s 后按未到场办理', (result) => {
  policy.hours = null;
  const { sheet, save, reason } = openRow();
  fireEvent.change(reason, { target: { value: '核对' } });
  expect(save).toBeDisabled();
  fireEvent.change(sheet.getByRole('combobox'), { target: { value: result } });
  fireEvent.click(save);
  expect(update.mock.calls[0][0].body).toMatchObject({
    resultCode: result,
    recognizedServiceHours: 0,
  });
  expect(update.mock.calls[0][0].body).not.toHaveProperty('recognizedContributionPoints');
});

it('待计算不预填人工零分，也不允许从普通送审入口绕过政策准备', () => {
  policy.pending = true;
  const { sheet, reason, save } = openRow();
  fireEvent.change(reason, { target: { value: '核对' } });
  expect(save).toBeDisabled();
  expect(sheet.queryByRole('spinbutton')).toBeNull();
  expect(document.querySelector('a[href="/manage/activities/test/time-settlement"]')).toBeNull();
  expect(screen.getByText(/时长和人员结果还没对齐/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '提交审核' })).toBeNull();
});

it('普通纸表只回传本人的有效到离，不以机算分代填待核分', () => {
  policy.points = null;
  const { sheet, save, reason } = openRow();
  expect(sheet.getByText('待核算')).toBeVisible();
  fireEvent.change(reason, { target: { value: '现场签到簿' } });
  fireEvent.click(save);
  expect(update.mock.calls[0][0].body).toStrictEqual({
    expectedDraftVersion: 3, reason: '现场签到簿', resultCode: 'present', recognizedServiceHours: 5,
  });
});
