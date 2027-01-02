import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import SettlementPage from '@/features/settlement/SettlementPage';
import { departureError } from '@/features/manage-people/PostEndCheckout';

const state = vi.hoisted(() => ({
  drafting: false,
  sealed: false,
  sessionReadFailed: false,
  waitingEnd: false,
  readFailed: false,
  recheck: vi.fn(),
  authorized: true,
  frozen: false,
  sealError: false,
  stale: '',
  resetSeal: vi.fn(),
  saveSeal: vi.fn(),
  workbenchFailed: false,
  verifyOnly: false,
  confirmRead: vi.fn(),
  checkout: vi.fn(),
  paperDeadline: undefined as string | undefined,
  paper: false,
  manual: vi.fn(),
  limits: false,
  known:false,
  save: vi.fn(),
  roster: vi.fn(),
  more: vi.fn(),
  pageDone: false,
}));

const session = {
  sessionId: 'one',
  name: '第一场',
  startAt: '2026-12-22T01:00:00.000Z',
  endAt: '2026-12-22T02:30:00.000Z',
};
const members = ['小林', '小叶', '小吴'];
const workbench = () => ({
  isFetchedAfterMount: true,
  refetch: state.recheck,
  isSuccess: !state.workbenchFailed,
  isError: state.workbenchFailed,
  error: state.workbenchFailed ? new ApiError({ method:'GET',code:-1,status:503,message:'连接不稳定' }) : null,
  data: {
    run: { statusCode: state.drafting ? 'drafting' : 'not_started' },
    ...(state.sealed || state.drafting
      ? { seal: { id: 'seal', sealRevision: 1 } }
      : {
          attendancePreparation: state.waitingEnd
            ? undefined
            : {
                canReadRoster: state.authorized,
                canAddOnsiteParticipation: state.authorized,
              },
        }),
    ...(state.drafting ? { draft: { id: 'draft', version: 3, statusCode: 'draft' } } : {}),
    gaps: state.stale ? [{ gapCode: state.stale, count: 1 }] : [],
    canEditDraftItems: state.drafting && state.authorized,
  },
});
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
  useSettlementWorkbench: () => workbench(),
  useSettlementItems: () => ({
    isFetchedAfterMount: true,
    isError: state.readFailed,
    refetch: state.recheck,
    error: state.readFailed
      ? new ApiError({ method: 'GET', code: -1, status: 0, message: '网络异常' })
      : null,
    isSuccess: !state.readFailed,
    hasNextPage: true,
    fetchNextPage: state.more,
    data: {
      pages: [
        {
          items: state.drafting
            ? members.map((label, i) => ({
                identityId: 'id' + i,
                adjustmentReason: i === 2 ? '核对了纸质表第三行' : null,
                decisionCode: state.pageDone || i === 2 ? 'determined' : 'pending',
                session: { ...session, id: session.sessionId },
                member: { id: 'member-' + i, label },
                calculatedContributionPoints: null,
                evidenceHoursLimit: state.known ? [5,6][i] : state.limits && i===0 ? 0.25 : null, recognizedContributionPoints:state.known?[0,3][i]:null,
              }))
            : [],
          total: 10,
        },
      ],
    },
  }),
  useSettlementVersion: () => ({}),
  useUnlockAttendance: () => ({}),
  useSealEvidence: () =>
    state.sealError
      ? {
          isError: true,
          reset: state.resetSeal,
          error: new ApiError({ code: 20041, status: 409, message: '未签退' }),
        }
      : { mutate: state.saveSeal, awaitingCheck: state.verifyOnly, pendingSessions: state.verifyOnly ? ['two'] : [] },
  useGenerateSettlement: () => ({}),
  useSubmitSettlement: () => ({}),
  useCloseSettlement: () => ({}),
  useUpdateDraftItem: () => ({}),
  useUpdateDraftItems: () => ({
    mutate: state.save,
    reset: vi.fn(),
    isError: state.readFailed,
    error: state.readFailed
      ? new ApiError({ method: 'PATCH', code: -1, status: 0, message: '响应丢失' })
      : null,
  }),
}));
vi.mock('@/features/manage-people/onsite-api', () => ({
  useIntentKey: () => ({ next: () => 'post-end-001', reset: vi.fn() }),
  isRosterAccessDenied: () => false,
  useSealAttendanceSummary: () => ({ data: { missing: [], open: 0 } }),
  useOnsiteSessions: () => ({
    isError: state.sessionReadFailed,
    error: state.sessionReadFailed
      ? new ApiError({ status: 0, code: -1, message: '暂时无法连接' })
      : undefined,
    refetch: state.recheck,
    data: [session, { ...session, sessionId: 'two', name: '第二场' }],
  }),
  usePreparationRoster: (id: string, sid: string) => {
    state.roster(id, sid);
    return {
      data: {
        checkOutDeadline: session.endAt,
        readStartedAt: 200,
        total: members.length,
        paperCheckInDeadline: state.paperDeadline,
        attendanceStartAt: session.startAt,
        canPostEndCheckout: !state.frozen,
        items: members.map((label, i) => ({
          participationIdentityId: sid + '-' + i,
          memberLabel: label,
          openCheckInAt: i === 2 || state.paper ? null : session.startAt,
          openCheckInEventId: 'start-' + i,
          state: i === 2 ? 'checked_out' : state.paper ? 'not_checked_in' : 'present',
        })),
      },
    };
  },
  useRecordManualAttendance: () => ({ mutate: state.manual, reset: vi.fn() }),
  usePostEndCheckouts: () => ({
    mutate: state.checkout,
    reset: vi.fn(),
    receipts:{ pending: state.verifyOnly ? [{sessionId:'two',since:100,marker:100}] : [], verified: state.confirmRead },
    refreshAfterCheck: vi.fn(),
  }),
}));
vi.mock('@/features/manage-people/api', () => ({
  useCreateOnsiteParticipation: () => ({ mutate: vi.fn() }),
  useManagedSessions: () => ({ data: [session] }),
  useMemberOptions: () => ({ data: [] }),
  useManagedSessionPositions: () => ({ data: [] }),
}));

function ui() {
  return (
    <MemoryRouter initialEntries={['/manage/activities/test/settlement']}>
      <Routes>
        <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />
      </Routes>
    </MemoryRouter>
  );
}
function open() {
  return render(ui());
}
function change(el: HTMLElement, value: string) {
  fireEvent.change(el, { target: { value } });
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  state.pageDone = false;
  state.sessionReadFailed = false;
  state.waitingEnd = false;
  state.workbenchFailed = false;
  state.verifyOnly = false;
  state.readFailed = false;
  Object.assign(state, {
    limits: false,
  known:false,
    paperDeadline: undefined,
    paper: false,
    stale: '',
    drafting: false,
    sealed: false,
    authorized: true,
    frozen: false,
    sealError: false,
  });
});

it('封场被 20041 拦下可直达整理，按场次勾选未签退人员、改实际时间、填原因，只发一批', () => {
  state.sealError = true;
  open();
  fireEvent.click(screen.getByRole('button', { name: '去核对考勤' }));
  expect(document.activeElement?.id).toBe('attendance-preparation');
  fireEvent.click(screen.getByLabelText('全选未签退人员'));
  expect(screen.queryByLabelText(/小吴的离开时间/)).toBeNull();
  const time = screen.getByLabelText(/小林的离开时间/);
  expect(time).toHaveValue('');
  const submit = screen.getByRole('button', { name: '为 2 人补签退' });
  expect(submit).toBeDisabled();
  change(screen.getByLabelText(/补签退原因/), '  现场核实  ');
  expect(submit).toBeDisabled();
  change(screen.getByLabelText(/统一填写空白离开时间/), '2026-12-22T10:20');
  fireEvent.click(screen.getByRole('button', { name: '填入空白时间' }));
  expect(time).toHaveValue('2026-12-22T10:20');
  change(time, '2026-12-22T09:29');
  expect(screen.getByText(/改用结算手工认定/)).toBeVisible();
  expect(submit).toBeDisabled();
  change(time, '2026-12-22T10:31');
  expect(submit).toBeDisabled();
  change(time, '2026-12-22T09:30');
  fireEvent.click(submit);
  expect(state.checkout).toHaveBeenCalledTimes(1);
  expect(state.checkout.mock.calls[0][0]).toEqual({
    operationKey: 'post-end-001',
    reason: '现场核实',
    items: [
      {
        participationIdentityId: 'one-0',
        sourceCheckInEventId: 'start-0',
        checkOutAt: '2026-12-22T01:30:00.000Z',
      },
      { participationIdentityId: 'one-1', sourceCheckInEventId: 'start-1', checkOutAt: '2026-12-22T02:20:00.000Z' },
    ],
  });
  act(() => state.checkout.mock.calls[0][1].onSuccess());
  expect(state.resetSeal).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByLabelText('全选未签退人员'));
  change(screen.getByLabelText(/补签退原因/), '第二组');
  change(screen.getByLabelText('核对场次'), 'two');
  expect(state.roster).toHaveBeenLastCalledWith('test', 'two');
  expect(screen.getByLabelText(/补签退原因/)).toHaveValue('');
  expect(screen.getByLabelText('全选未签退人员')).not.toBeChecked();
});

it('已结束的纸质名单可以补录，截止前不允许补签退', () => {
  state.frozen = true;
  open();
  expect(screen.getByLabelText('全选未签退人员')).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '补录到场队员' }));
  expect(screen.getByText(/不会代人打卡/)).toBeVisible();
  expect(departureError(session.startAt, session.endAt, session.startAt)).toMatch(/晚于签到/);
});
it('无考勤权限不读取名单，不展示补录操作', () => {
  state.authorized = false;
  open();
  expect(state.roster).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: '补录到场队员' })).toBeNull();
});
it('封场后隐藏整理入口，保留生成草稿', () => {
  state.sealed = true;
  open();
  expect(screen.queryByText('考勤整理')).toBeNull();
  expect(screen.getByRole('button', { name: '重试生成结算草稿' })).toBeEnabled();
});
it('只读本次名单的到离与原分，不填计划时间或统一分值', () => {
  state.drafting = true;
  state.known = true;
  open();
  fireEvent.click(screen.getByRole('button', { name: '批量认定到场' }));
  const form = within(screen.getByRole('dialog'));
  expect(form.queryByText('小吴')).toBeNull();
  fireEvent.click(form.getByLabelText('全选下列待认定人员'));
  expect(form.queryByLabelText(/认定时长|认定贡献分|统一填写/)).toBeNull();
  const save = form.getByRole('button', { name: '保存 2 人次' });
  expect(save).toBeDisabled();
  change(form.getByLabelText(/认定依据/), '签字确认');
  fireEvent.click(save);
  expect(state.save.mock.calls[0][0]).toStrictEqual({expectedDraftVersion:3,reason:'签字确认',items:[
    {identityId:'id0',resultCode:'present',recognizedServiceHours:5},
    {identityId:'id1',resultCode:'present',recognizedServiceHours:6}
  ]});
});
it('明确缺席只传零时长，由服务核分，不勾选不改动，空白依据不能保存', () => {
  state.drafting = true;
  open();
  fireEvent.click(screen.getByRole('button', { name: '批量标记缺席' }));
  const form = within(screen.getByRole('dialog'));
  fireEvent.click(form.getByRole('checkbox', { name: /小叶/ }));
  const save = form.getByRole('button', { name: '保存 1 人次' });
  expect(save).toBeDisabled();
  change(form.getByLabelText(/认定依据/), '  现场未到  ');
  fireEvent.click(save);
  expect(state.save.mock.calls[0][0]).toStrictEqual({
    expectedDraftVersion: 3,
    reason: '现场未到',
    items: [
      { identityId: 'id1', resultCode: 'absent', recognizedServiceHours: 0 },
    ],
  });
});
it('无认定权限时保留名单但不可批改', () => {
  state.drafting = true;
  state.authorized = false;
  open();
  expect(screen.queryByText('批量认定到场')).toBeNull();
  expect(screen.getByText('小林')).toBeVisible();
  expect(screen.getByText(/核对了纸质表第三行/)).toBeVisible();
});

it('结束后到场补录缺纸质时间时明确提示，不允许直接封场', () => {
  state.stale = 'onsite_times_missing';
  open();
  expect(screen.queryByRole('button', { name: /锁定考勤并生成/ })).toBeNull();
  expect(screen.getByText(/还有 1 人次缺到离时间/)).toBeVisible();
  expect(screen.queryByText(/onsite_times_missing/)).toBeNull();
});

it('结算页提前打开可以刷新，若此时有整理权限先核对名单再封场', async () => {
  state.waitingEnd = true;
  state.recheck.mockResolvedValueOnce({
    isSuccess: true,
    data: { attendancePreparation: { canReadRoster: true }, gaps: [] },
  });
  open();
  expect(screen.queryByText('考勤整理')).toBeNull();
  expect(screen.getByRole('button', { name: '刷新结算状态' })).toBeVisible();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '确认锁定考勤并生成结算' }));
  });
  expect(state.recheck).toHaveBeenCalledTimes(1);
});

it.each(['draft_version_stale', 'evidence_seal_stale'])('出现 %s 后，旧草稿不允许批量或逐人编辑', (stale) => {
  Object.assign(state, { drafting: true, stale });
  open();
  expect(screen.queryByText('批量认定到场')).toBeNull();
  expect(screen.queryByRole('button', { name: /小林/ })).toBeNull();
  expect(screen.getByText('小林')).toBeInTheDocument();
});

it('批量认定没有收到回执且读回失败时保留表单，让操作人先核对结果', () => {
  state.drafting = true;
  const page = () => (
    <MemoryRouter initialEntries={['/manage/activities/test/settlement']}>
      <Routes>
        <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />
      </Routes>
    </MemoryRouter>
  );
  const view = render(page());
  fireEvent.click(screen.getByRole('button', { name: '批量标记缺席' }));
  const form = within(screen.getByRole('dialog'));
  fireEvent.click(form.getByRole('checkbox', { name: /小林/ }));
  fireEvent.click(form.getByRole('checkbox', { name: /小叶/ }));
  change(form.getByLabelText(/认定依据/), '负责人已在电话中核对');
  fireEvent.click(form.getByRole('button', { name: '保存 2 人次' }));
  expect(state.save).toHaveBeenCalledTimes(1);
  state.readFailed = true;
  view.rerender(page());
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(form.getByText(/保存结果暂时无法确认/)).toBeVisible();
  expect(form.getByLabelText(/认定依据/)).toHaveValue('负责人已在电话中核对');
  expect(form.getByRole('button', { name: '保存 2 人次' })).toBeDisabled();
  fireEvent.click(form.getByRole('button', { name: '重新读取待认定名单' }));
  expect(state.recheck).toHaveBeenCalledTimes(1);
  expect(state.save).toHaveBeenCalledTimes(1);
});

it('封场后有未签退记录时提示核对原记录，不指向已不可用的考勤整理', () => {
  Object.assign(state, { sealed: true, stale: 'open_segment' });
  open();
  expect(screen.getByText(/已有锁定考勤记录。未送审或审核退回后/)).toBeVisible();
  expect(screen.queryByText(/到「考勤整理」核对/)).toBeNull();
});

it('重新封场返回 20041 时说明错误，不诱导绕过原封场', () => {
  Object.assign(state, { sealed: true, sealError: true, stale: 'evidence_seal_stale' });
  open();
  expect(screen.getByText(/重新锁定考勤失败，仍有人未签退/)).toBeInTheDocument();
  expect(screen.queryByText('去考勤整理')).toBeNull();
  expect(screen.queryByText('补录到场队员')).toBeNull();
});

it('不足半小时只允许单人明确确认转手工，取消不写，不能误用代签', () => {
  open();
  fireEvent.click(screen.getByLabelText('全选未签退人员'));
  change(screen.getByLabelText(/小林的离开时间/), '2026-12-22T09:15');
  fireEvent.click(screen.getByRole('button', { name: '转手工认定' }));
  expect(screen.getByText(/不会自动记零/)).toBeVisible();
  expect(screen.getByRole('button', { name: '确认转手工认定' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(state.manual).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '转手工认定' }));
  change(screen.getByLabelText(/转手工认定原因/), '核实本人离开');
  fireEvent.click(screen.getByLabelText(/我已核实离开时间/));
  fireEvent.click(screen.getByRole('button', { name: '确认转手工认定' }));
  expect(state.manual.mock.calls[0][0]).toEqual({
    mode: 'short',
    confirmed: true,
    reason: '核实本人离开',
    operationKey: 'post-end-001',
    items: [
      {
        participationIdentityId: 'one-0',
        checkInAt: session.startAt,
        sourceCheckInEventId: 'start-0',
        checkOutAt: '2026-12-22T01:15:00.000Z',
      },
    ],
  });
  expect(state.checkout).not.toHaveBeenCalled();
});

it('提前终止的活动在签退宽限期内不能补记新到场，改到终止前才能确认', () => {
  state.paper = true;
  state.paperDeadline = '2026-12-22T02:00:00.000Z';
  open();
  fireEvent.click(screen.getByRole('button', { name: '补录到场和离开（需纸质表）' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByLabelText(/全选以下未打卡人员/));
  const arrival = dialog.getByLabelText(/统一到场时间/);
  expect(arrival).toHaveAttribute('max', '2026-12-22T10:00');
  expect(dialog.getByLabelText(/统一离开时间/)).toHaveAttribute('max', '2026-12-22T10:30');
  change(arrival, '2026-12-22T10:01');
  change(dialog.getByLabelText(/统一离开时间/), '2026-12-22T10:29');
  change(dialog.getByLabelText(/录入依据/), '纸质签到表');
  const confirm = dialog.getByLabelText(/我已按纸质表核对/);
  fireEvent.click(confirm);
  const save = dialog.getByRole('button', { name: '确认录入 2 人' });
  expect(save).toBeDisabled();
  expect(dialog.getByText(/到场时间不能晚于/)).toBeVisible();
  change(arrival, '2026-12-22T09:55');
  expect(save).toBeDisabled();
  fireEvent.click(confirm);
  expect(save).toBeEnabled();
});

it('纸质表不假定实际时间，负责人可以统一填写后单人调整，改动后重新确认', () => {
  state.paper = true;
  open();
  expect(screen.getByText(/请假.*待核实/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '补录到场和离开（需纸质表）' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByLabelText(/全选以下未打卡人员/));
  expect(dialog.queryByLabelText(/小吴的到场时间/)).toBeNull();
  expect(dialog.getByLabelText(/小林的到场时间/)).toHaveValue('');
  const save = dialog.getByRole('button', { name: '确认录入 2 人' });
  expect(save).toBeDisabled();
  change(dialog.getByLabelText(/统一到场时间/), '2026-12-22T09:00');
  change(dialog.getByLabelText(/统一离开时间/), '2026-12-22T10:30');
  change(dialog.getByLabelText(/录入依据/), '  表第3页  ');
  const confirm = dialog.getByLabelText(/我已按纸质表核对/);
  fireEvent.click(confirm);
  expect(save).toBeEnabled();
  change(dialog.getByLabelText(/小叶的离开时间/), '2026-12-22T10:45');
  expect(confirm).not.toBeChecked();
  fireEvent.click(confirm);
  expect(save).toBeDisabled();
  change(dialog.getByLabelText(/小叶的离开时间/), '2026-12-22T10:15');
  expect(save).toBeDisabled();
  fireEvent.click(confirm);
  fireEvent.click(save);
  expect(state.manual.mock.calls[0][0]).toEqual({
    mode: 'paper',
    confirmed: true,
    reason: '表第3页',
    operationKey: 'post-end-001',
    items: [
      { participationIdentityId: 'one-0', checkInAt: session.startAt, checkOutAt: session.endAt },
      {
        participationIdentityId: 'one-1',
        checkInAt: session.startAt,
        checkOutAt: '2026-12-22T02:15:00.000Z',
      },
    ],
  });
});

it('待认定时长不超过已确认的到离时间，缺时间的可以标记缺席', () => {
  state.drafting = true;
  state.limits = true;
  open();
  fireEvent.click(screen.getByRole('button', { name: '批量认定到场' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByLabelText(/全选下列待认定人员/));
  expect(dialog.queryByLabelText(/认定时长/)).toBeNull();
  expect(dialog.getByText(/贡献分待核算/)).toBeVisible();
  expect(dialog.getByRole('checkbox', { name: /小叶/ })).toBeDisabled();
  expect(dialog.getByRole('checkbox', { name: /小林/ })).toBeChecked();
  expect(dialog.getByRole('button', { name: '保存 1 人次' })).toBeDisabled();
  fireEvent.click(dialog.getByRole('button', { name: '取消' }));
  fireEvent.click(screen.getByRole('button', { name: '批量标记缺席' }));
  expect(screen.queryByLabelText(/全选下列待认定人员/)).toBeNull();
  fireEvent.click(screen.getByRole('checkbox', { name: /小叶/ }));
  expect(screen.getByRole('button', { name: '保存 1 人次' })).toBeVisible();
});

it('本页认定完后停在待认定筛选也能继续处理下一页', () => {
  Object.assign(state, { drafting: true, pageDone: true });
  open();
  fireEvent.click(screen.getByRole('radio', { name: /待认定/ }));
  expect(screen.queryByText('批量认定到场')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
  expect(state.more).toHaveBeenCalledTimes(1);
});

it('纸质表不足半小时要单独核对，不能混在其他人中一起确认', () => {
  state.paper = true;
  open();
  fireEvent.click(screen.getByRole('button', { name: '补录到场和离开（需纸质表）' }));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByLabelText(/全选以下未打卡人员/));
  change(dialog.getByLabelText(/统一到场时间/), '2026-12-22T09:00');
  change(dialog.getByLabelText(/统一离开时间/), '2026-12-22T10:30');
  change(dialog.getByLabelText(/小林的离开时间/), '2026-12-22T09:29');
  change(dialog.getByLabelText(/录入依据/), '纸质签到第1页');
  fireEvent.click(dialog.getByLabelText(/我已按纸质表核对/));
  expect(dialog.getByText(/请单独勾选/)).toBeVisible();
  expect(dialog.getByRole('button', { name: '确认录入 2 人' })).toBeDisabled();
  fireEvent.click(dialog.getByRole('checkbox', { name: /小叶/ }));
  expect(dialog.getByRole('button', { name: '确认录入 1 人' })).toBeDisabled();
  fireEvent.click(dialog.getByLabelText(/同意转手工认定/));
  fireEvent.click(dialog.getByRole('button', { name: '确认录入 1 人' }));
  expect(state.manual.mock.calls[0][0].items).toEqual([
    {
      participationIdentityId: 'one-0',
      checkInAt: session.startAt,
      checkOutAt: '2026-12-22T01:29:00.000Z',
    },
  ]);
});

it('重读场次失败保留原勾选和离开时间，重读成功才允许继续提交', () => {
  const page = open();
  fireEvent.click(screen.getByLabelText('全选未签退人员'));
  change(screen.getByLabelText(/补签退原因/), '纸质签退记录');
  change(screen.getByLabelText(/小叶的离开时间/), '2026-12-22T10:30');
  change(screen.getByLabelText(/小林的离开时间/), '2026-12-22T09:45');
  state.sessionReadFailed = true;
  page.rerender(ui());
  expect(screen.getByText('场次读取失败')).toBeVisible();
  expect(screen.getByRole('button', { name: '为 2 人补签退' })).toBeDisabled();
  state.sessionReadFailed = false;
  page.rerender(ui());
  expect(screen.getByLabelText(/小林的离开时间/)).toHaveValue('2026-12-22T09:45');
  expect(screen.getByLabelText(/补签退原因/)).toHaveValue('纸质签退记录');
  expect(screen.getByRole('button', { name: '为 2 人补签退' })).toBeEnabled();
});


it('其他设备已封场时仅能核对遗留记录，不能恢复考勤写入', () => {
  Object.assign(state,{sealed:true,verifyOnly:true,stale:'evidence_seal_stale'});
  open();
  expect(state.roster).toHaveBeenCalledWith('test','two');
  expect(screen.getByText(/考勤已锁定，只能核对/)).toBeVisible();
  expect(screen.queryByRole('button',{name:/锁定考勤并生成/})).toBeNull();
  expect(screen.queryByText('补录到场队员')).toBeNull();
  expect(screen.queryByLabelText('全选未签退人员')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'已核对这场的考勤'}));
  expect(state.confirmRead).toHaveBeenCalledWith('two',200);
  expect(state.checkout).not.toHaveBeenCalled();
  expect(state.saveSeal).not.toHaveBeenCalled();
});

it('名单读回成功，工作台失败，必须先重新核对草稿状态才可以批量认定', () => {
  Object.assign(state,{drafting:true,workbenchFailed:true});
  open();
  expect(screen.getByText(/结算状态未能更新/)).toBeVisible();
  expect(screen.queryByText('批量认定到场')).toBeNull();
  expect(screen.queryByRole('button',{ name:/小林/ })).toBeNull();
  expect(state.save).not.toHaveBeenCalled();
});

it('提前打开的结算页在离线点击或查询中途断网后都不能自动封场', async () => {
  state.waitingEnd=true;
  open();
  const seal=screen.getByRole('button',{name:'确认锁定考勤并生成结算'});
  let finish!:()=>void;
  const pending = new Promise<void>(resolve => {finish=resolve;});
  state.recheck.mockImplementationOnce(async()=>{
    await pending;
    return {isSuccess:true,data:{gaps:[]}};
  });
  try {
    onlineManager.setOnline(false);
    fireEvent.click(seal);
    expect(state.recheck).not.toHaveBeenCalled();
    onlineManager.setOnline(true);
    fireEvent.click(seal);
    expect(state.recheck).toHaveBeenCalledTimes(1);
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await act(async()=>{ finish(); await pending; });
    expect(state.saveSeal).not.toHaveBeenCalled();
    state.recheck.mockResolvedValueOnce({isSuccess:true,data:{gaps:[]}});
    await act(async()=>{ fireEvent.click(seal); });
    expect(state.saveSeal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '已核对，确认锁定考勤并生成结算' }));
    expect(state.saveSeal).toHaveBeenCalledTimes(1);
  } finally {
    finish();
    onlineManager.setOnline(true);
  }
});

it('补录的队员未打卡且签退尚未截止，显示截止时间，刷新后按名单回执开放纸质表', () => {
  state.paper = true;
  state.frozen = true;
  state.paperDeadline = '2026-12-22T02:00:00.000Z';
  const page = open();
  expect(screen.getByText(/签退截止.*10:30.*刷新名单/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '补录到场和离开（需纸质表）' })).toBeNull();
  state.frozen = false;
  page.rerender(ui());
  expect(screen.queryByText(/签退截止.*刷新名单/)).toBeNull();
  expect(screen.getByRole('button', { name: '补录到场和离开（需纸质表）' })).toBeEnabled();
});

it.each(['open_segment', 'manual_review_pending', 'onsite_times_missing'])(
  '%s 尚未处理时不能将没有有效闭合段的人员批量清零', (stale) => {
    Object.assign(state, { drafting: true, stale });
    open();
    fireEvent.click(screen.getByRole('button', { name: '批量标记缺席' }));
    const form = within(screen.getByRole('dialog'));
    expect(form.getByRole('checkbox', { name: /小叶/ })).toBeDisabled();
    expect(form.getByRole('link', { name: '查看打卡记录' })).toBeVisible();
    expect(state.save).not.toHaveBeenCalled();
  },
);
