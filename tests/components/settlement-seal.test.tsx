import { QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { useSession } from '@/auth/session';
import SettlementPage from '@/features/settlement/SettlementPage';

const originalSession = useSession.getState();
const envelope = (data: unknown) => ({ code: 0, message: 'ok', data }) as never;
const page = (items: unknown[], page = 1, total = items.length, pageSize = 100) =>
  envelope({ items, page, total, pageSize, canPostEndCheckout: true });
const member = (id: string, state = 'not_checked_in', manualAttendance?: string) => ({
  participationIdentityId: id,
  memberLabel: '队员' + id,
  state,
  manualAttendance,
});

let client: QueryClient;
beforeEach(() => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } },
  });
  useSession.setState({ status: 'authenticated', me: { userId: 'organizer' } as never });
});
afterEach(() => {
  cleanup();
  client.clear();
  useSession.setState(originalSession, true);
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
});

function mount(canReadRoster = true) {
  const workbench = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench')
    .mockResolvedValue(envelope({ gaps: [], attendancePreparation: { canReadRoster } }));
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems').mockResolvedValue(page([]));
  const sessions = vi
    .spyOn(api.app, 'AppManagedActivityAttendancesControllerListOnsiteSessions')
    .mockImplementation(async (_id, query) =>
      query?.page === 2
        ? page([{ sessionId: 'b', name: '下午场' }], 2, 2, 1)
        : page([{ sessionId: 'a', name: '上午场' }], 1, 2, 1),
    );
  const roster = vi
    .spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster')
    .mockImplementation(async (_id, session, query) => {
      if (session === 'a')
        return page([
          member('1'),
          member('2', 'present'),
          member('3', 'checked_out'),
          member('4', 'checked_out', 'paper'),
          member('5', 'checked_out', 'short'),
          member('8', 'not_checked_in', 'paper'),
        ]);
      return query?.page === 2 ? page([member('7')], 2, 2, 1) : page([member('6')], 1, 2, 1);
    });
  const seal = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal')
    .mockImplementation(async () => {
      workbench.mockResolvedValue(envelope({ gaps: [], seal: { id: 'sealed', sealRevision: 1 } }));
      return envelope({ sealId: 'sealed', sealRevision: 1 });
    });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/event/settlement']}>
        <Routes>
          <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { workbench, sessions, roster, seal };
}

async function openConfirmation() {
  fireEvent.click(await screen.findByRole('button', { name: '封场' }));
  return within(await screen.findByRole('dialog', { name: '确认封场' }));
}

it('封场前核对所有场次和名单分页，返回整理不写入，补录后重新统计再确认', async () => {
  const { roster, seal } = mount();
  await screen.findByLabelText('核对场次');
  expect(roster.mock.calls.some(([, session]) => session === 'b')).toBe(false);
  const dialog = await openConfirmation();
  expect(await dialog.findByText(/3 人次已报名/)).toBeVisible();
  expect(dialog.getByText(/上午场 1 人/)).toBeVisible();
  expect(dialog.getByText(/下午场 2 人/)).toBeVisible();
  expect(
    dialog.getByText(/封场后考勤会锁定，实际到场的队员请先按纸质表录入时间/),
  ).toBeVisible();
  expect(seal).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: '去考勤整理' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement?.id).toBe('attendance-preparation');
  expect(seal).not.toHaveBeenCalled();

  roster.mockResolvedValue(page([member('1', 'checked_out', 'paper')]));
  const second = await openConfirmation();
  const confirm = second.getByRole('button', { name: '已核对，确认封场' });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(second.queryByText(/人次已报名/)).toBeNull();
  expect(second.getByText(/送审后，只有审核退回才能解锁/)).toBeVisible();
  expect(seal).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  expect(await screen.findByRole('button', { name: '生成结算草稿' })).toBeEnabled();
  expect(seal).toHaveBeenCalledExactlyOnceWith('event');
});

it('其他设备已补录时，返回整理同步当前场次名单并保留仍有效的勾选', async () => {
  const { roster, seal } = mount();
  await screen.findByText('考勤整理');
  const panel = within(document.getElementById('attendance-preparation')!);
  const first = await panel.findByRole('checkbox', { name: /队员2/ });
  fireEvent.click(first);
  expect(first).toBeChecked();
  expect(panel.getByRole('button', { name: '按纸质表录入到离时间' })).toBeVisible();

  roster.mockImplementation(async (_id, session) =>
    session === 'a'
      ? page([member('1', 'checked_out', 'paper'), member('2', 'present')])
      : page([member('6')]),
  );
  const dialog = await openConfirmation();
  expect(await dialog.findByText(/下午场 1 人/)).toBeVisible();
  expect(dialog.queryByText(/上午场/)).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: '去考勤整理' }));
  await waitFor(() => expect(panel.queryByRole('button', { name: '按纸质表录入到离时间' })).toBeNull());
  expect(panel.getByRole('checkbox', { name: /队员2/ })).toBeChecked();
  expect(panel.getByLabelText('核对场次')).toHaveValue('a');
  expect(roster.mock.calls.filter(([, session]) => session === 'b')).toHaveLength(1);
  expect(seal).not.toHaveBeenCalled();
});

it('整理区首次读取比封场核对还慢，迟到的旧名单不能覆盖已补录的记录', async () => {
  const { roster, seal } = mount();
  let release!: () => void;
  const first = new Promise<void>((resolve) => {
    release = resolve;
  });
  roster
    .mockImplementationOnce(async () => {
      await first;
      return page([member('1')]);
    })
    .mockResolvedValue(page([member('1', 'checked_out', 'paper')]));
  await waitFor(() => expect(roster).toHaveBeenCalledTimes(1));
  const dialog = await openConfirmation();
  await waitFor(() => expect(dialog.getByRole('button', { name: '已核对，确认封场' })).toBeEnabled());
  fireEvent.click(dialog.getByRole('button', { name: '去考勤整理' }));
  await act(async () => {
    release();
    await first;
  });
  expect(await screen.findByText(/未签到 0 人/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '按纸质表录入到离时间' })).toBeNull();
  expect(seal).not.toHaveBeenCalled();
});

it('没有名单权限仍要明确确认，不查询场次和名单，也不虚报人数', async () => {
  const { seal, sessions, roster } = mount(false);
  const dialog = await openConfirmation();
  expect(dialog.getByText(/请.*考勤负责人/)).toBeVisible();
  expect(dialog.queryByText(/人次已报名/)).toBeNull();
  expect(sessions).not.toHaveBeenCalled();
  expect(roster).not.toHaveBeenCalled();
  expect(seal).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: '已核对，确认封场' }));
  await waitFor(() => expect(seal).toHaveBeenCalledOnce());
});

it('名单没读全时不拿已加载的人数确认，能直接回到考勤整理', async () => {
  const { roster, seal } = mount();
  await screen.findByLabelText('核对场次');
  roster.mockImplementation(async (_id, session, query) => {
    if (session === 'a') return page([member('1')]);
    return query?.page === 2 ? page([], 2, 2, 1) : page([member('2')], 1, 2, 1);
  });
  const dialog = await openConfirmation();
  expect(await dialog.findByText(/未能读全/)).toBeVisible();
  expect(dialog.queryByText(/人次已报名/)).toBeNull();
  expect(dialog.getByRole('button', { name: '已核对，确认封场' })).toBeDisabled();
  fireEvent.click(dialog.getByRole('button', { name: '去考勤整理' }));
  expect(document.activeElement?.id).toBe('attendance-preparation');
  expect(seal).not.toHaveBeenCalled();
});

it('名单尚未读完不能确认，返回考勤后迟到的结果不会重新打开弹窗', async () => {
  const { roster, seal } = mount();
  await screen.findByLabelText('核对场次');
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  roster.mockImplementation(async () => {
    await waiting;
    return page([member('late')]);
  });
  const dialog = await openConfirmation();
  expect(dialog.getByRole('button', { name: '已核对，确认封场' })).toBeDisabled();
  fireEvent.click(dialog.getByRole('button', { name: '去考勤整理' }));
  await act(async () => {
    release();
    await waiting;
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement?.id).toBe('attendance-preparation');
  expect(seal).not.toHaveBeenCalled();
});

it('确认期间掉线，重连后必须重新核对，不能沿用上次的确认', async () => {
  const { seal } = mount();
  const dialog = await openConfirmation();
  await dialog.findByText(/3 人次已报名/);
  act(() => onlineManager.setOnline(false));
  expect(screen.queryByRole('dialog')).toBeNull();
  await act(async () => onlineManager.setOnline(true));
  await waitFor(() => expect(screen.getByRole('button', { name: '封场' })).toBeEnabled());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(seal).not.toHaveBeenCalled();
});

it('确认期间切回页面看到其他设备已封场，旧确认失效', async () => {
  const { workbench, seal } = mount();
  const dialog = await openConfirmation();
  await dialog.findByText(/3 人次已报名/);
  workbench.mockResolvedValue(envelope({ gaps: [], seal: { id: 'other', sealRevision: 1 } }));
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  expect(await screen.findByRole('button', { name: '生成结算草稿' })).toBeEnabled();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(seal).not.toHaveBeenCalled();
});

const returned = {
  activityId: 'event', activityStatusCode: 'published', gaps: [], canUnlockAttendance: true,
  seal: { id: 'sealed-2', sealRevision: 2 }, run: { statusCode: 'drafting' },
  draft: { id: 'draft', version: 1 }, submitted: { id: 'returned', version: 2, statusCode: 'returned' },
};

it('退回后确认解锁指定凭证，补录期间不能送审，重封后提示刷新草稿', async () => {
  const { workbench } = mount();
  const unlock = vi.spyOn(api.app, 'AppManagedActivitiesControllerUnlockAttendance').mockImplementation(async () => {
    workbench.mockResolvedValue(envelope({ ...returned, seal: null, canUnlockAttendance: false,
      attendancePreparation: { canReadRoster: true }, gaps: [{ gapCode: 'pending_result', count: 1 }] }));
    return envelope({ activityId: 'event', supersededSealId: 'sealed-2' });
  });
  await screen.findByRole('button', {name:'封场'});
  const show = async (data: unknown) => {
    workbench.mockResolvedValue(envelope(data));
    await act(async () => { await client.invalidateQueries({queryKey:['settlement','event','workbench']}); });
  };
  await show(returned);
  const button = await screen.findByRole('button', {name:'审核退回后补充或修改考勤'});
  fireEvent.click(button);
  const dialog = within(await screen.findByRole('dialog',{name:'确认解锁考勤'}));
  expect(dialog.getByText(/当前封场凭证会失效/)).toBeVisible();
  fireEvent.click(dialog.getByRole('button',{name:'取消'}));
  expect(unlock).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('button',{name:'确认解锁'}));
  expect(await screen.findByRole('button',{name:'重新封场'})).toBeEnabled();
  expect(unlock).toHaveBeenCalledWith('event', {expectedSealId:'sealed-2'});
  expect(unlock).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('link',{name:'去现场考勤核对或更正打卡'})).toHaveAttribute('href','/manage/activities/event/onsite?tab=records');
  expect(screen.getByRole('button',{name:'重新提交送审'})).toBeDisabled();
  expect(screen.getByText(/重新封场并生成草稿，再逐人认定/)).toBeVisible();
  await show({...returned, seal:{id:'sealed-3',sealRevision:3},gaps:[{gapCode:'draft_version_stale',count:1}]});
  expect(await screen.findByRole('button',{name:'重新生成结算草稿'})).toBeEnabled();
  expect(screen.getByRole('button',{name:'重新提交送审'})).toBeDisabled();
});

it('旧确认不能解锁其他设备的新凭证，审核中不显示解锁', async () => {
  const { workbench } = mount();
  const unlock = vi.spyOn(api.app, 'AppManagedActivitiesControllerUnlockAttendance');
  await screen.findByRole('button',{name:'封场'});
  const show = async (data: unknown) => {
    workbench.mockResolvedValue(envelope(data));
    await act(async () => { await client.invalidateQueries({queryKey:['settlement','event','workbench']}); });
  };
  await show({ ...returned, submitted: null });
  fireEvent.click(await screen.findByRole('button',{name:'解锁考勤'}));
  await screen.findByRole('dialog',{name:'确认解锁考勤'});
  await show({ ...returned, seal:{id:'new',sealRevision:3} });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await show({ ...returned, run:{statusCode:'pending_final_review'},canUnlockAttendance:false });
  await screen.findByText(/已通过初审，等待终审/);
  expect(screen.queryByRole('button',{name:/解锁考勤|补充或修改考勤/})).toBeNull();
  expect(unlock).not.toHaveBeenCalled();
});

it.each(['published','terminated','completed'])('关账后按 %s 判断是否提醒管理员完结', async activityStatusCode => {
  const { workbench } = mount();
  await screen.findByRole('button',{name:'封场'});
  workbench.mockResolvedValue(envelope({ gaps:[], activityStatusCode, run:{statusCode:'closed'} }));
  await act(async () => { await client.invalidateQueries({queryKey:['settlement','event','workbench']}); });
  await screen.findByRole('link',{name:'发起时长更正'});
  const hint = screen.queryByText('已完成关账。如需开放队员评价，请由管理员在电脑后台点击「完结」。');
  if (activityStatusCode === 'published') expect(hint).toBeVisible();
  else expect(hint).toBeNull();
});

it('确认解锁至读到新状态前，旧版本不能抢先送审或编辑', async () => {
  const {workbench} = mount();
  vi.spyOn(api.app, 'AppManagedActivitiesControllerUnlockAttendance').mockImplementation(() => new Promise(() => {}));
  await screen.findByRole('button',{ name:'封场' });
  workbench.mockResolvedValue(envelope(returned));
  await act(async () => { await client.invalidateQueries({queryKey:['settlement','event','workbench']}); });
  expect(await screen.findByRole('button',{name:'重新提交送审'})).toBeEnabled();
  fireEvent.click(screen.getByRole('button',{name:'审核退回后补充或修改考勤'}));
  fireEvent.click(await screen.findByRole('button',{name:'确认解锁'}));
  await waitFor(() => expect(screen.getByRole('button',{name:'重新提交送审'})).toBeDisabled());
  expect(screen.queryByRole('link',{name:'分类时长结算'})).toBeNull();
});
