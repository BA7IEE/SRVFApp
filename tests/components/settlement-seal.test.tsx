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
  vi.spyOn(api.app,'AppManagedActivitiesControllerDetail').mockResolvedValue(envelope({
    activity:{id:'event',statusCode:'published'},myResponsibility:{responsibilityType:'owner'},
  }));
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
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementVersionDetail')
    .mockResolvedValue(envelope({version:{id:'returned',returnReason:'下午场少了一次签退'}}));
  const generate = vi.spyOn(api.app, 'AppManagedActivitiesControllerGenerateSettlement').mockResolvedValue(envelope({outcome:'created'}));
  const seal = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal')
    .mockImplementation(async () => {
      workbench.mockResolvedValue(envelope({ gaps: [], seal: { id: 'sealed', sealRevision: 1 } }));
      return envelope({ activityId: 'event', sealId: 'sealed', sealRevision: 1 });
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
  return { workbench, sessions, roster, seal, generate };
}

async function openConfirmation() {
  fireEvent.click(await screen.findByRole('button', { name: '确认锁定考勤并生成结算' }));
  return within(await screen.findByRole('dialog', { name: '确认锁定考勤' }));
}

it('封场前核对所有场次和名单分页，返回整理不写入，补录后重新统计再确认', async () => {
  const { roster, seal, generate } = mount();
  await screen.findByLabelText('核对场次');
  expect(roster.mock.calls.some(([, session]) => session === 'b')).toBe(false);
  const dialog = await openConfirmation();
  expect(await dialog.findByText(/3 人次已报名/)).toBeVisible();
  expect(dialog.getByText(/上午场 1 人/)).toBeVisible();
  expect(dialog.getByText(/下午场 2 人/)).toBeVisible();
  expect(
    dialog.getByText(/锁定后不能直接修改考勤。请先按纸质表录入实际到场队员的时间/),
  ).toBeVisible();
  expect(seal).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: '去考勤整理' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement?.id).toBe('attendance-preparation');
  expect(seal).not.toHaveBeenCalled();

  roster.mockResolvedValue(page([member('1', 'checked_out', 'paper')]));
  const second = await openConfirmation();
  const confirm = second.getByRole('button', { name: '已核对，确认锁定考勤并生成结算' });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(second.queryByText(/人次已报名/)).toBeNull();
  expect(second.getByText(/送审后，只有审核退回才能解锁/)).toBeVisible();
  expect(seal).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(generate).toHaveBeenCalledExactlyOnceWith('event', {operationKey: expect.any(String)}));
  expect(seal).toHaveBeenCalledExactlyOnceWith('event');
});

it('其他设备已补录时，返回整理同步当前场次名单并保留仍有效的勾选', async () => {
  const { roster, seal } = mount();
  await screen.findByText('考勤整理');
  const panel = within(document.getElementById('attendance-preparation')!);
  const first = await panel.findByRole('checkbox', { name: /队员2/ });
  fireEvent.click(first);
  expect(first).toBeChecked();
  expect(panel.getByRole('button', { name: '补录到场和离开（需纸质表）' })).toBeVisible();

  roster.mockImplementation(async (_id, session) =>
    session === 'a'
      ? page([member('1', 'checked_out', 'paper'), member('2', 'present')])
      : page([member('6')]),
  );
  const dialog = await openConfirmation();
  expect(await dialog.findByText(/下午场 1 人/)).toBeVisible();
  expect(dialog.queryByText(/上午场/)).toBeNull();
  fireEvent.click(dialog.getByRole('button', { name: '去考勤整理' }));
  await waitFor(() => expect(panel.queryByRole('button', { name: '补录到场和离开（需纸质表）' })).toBeNull());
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
    .mockImplementation(async (_id, session) => session==='b' ? page([member('2')]) : page([member('1', 'checked_out', 'paper')]));
  await waitFor(() => expect(roster).toHaveBeenCalledTimes(1));
  const dialog = await openConfirmation();
  await waitFor(() => expect(dialog.getByRole('button', { name: '已核对，确认锁定考勤并生成结算' })).toBeEnabled());
  fireEvent.click(dialog.getByRole('button', { name: '去考勤整理' }));
  await act(async () => {
    release();
    await first;
  });
  expect(await screen.findByText(/未签到 0 人/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '补录到场和离开（需纸质表）' })).toBeNull();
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
  fireEvent.click(dialog.getByRole('button', { name: '已核对，确认锁定考勤并生成结算' }));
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
  expect(dialog.getByRole('button', { name: '已核对，确认锁定考勤并生成结算' })).toBeDisabled();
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
  expect(dialog.getByRole('button', { name: '已核对，确认锁定考勤并生成结算' })).toBeDisabled();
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
  await waitFor(() => expect(screen.getByRole('button', { name: '确认锁定考勤并生成结算' })).toBeEnabled());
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
  expect(await screen.findByRole('button', { name: '重试生成结算草稿' })).toBeEnabled();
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
  await screen.findByRole('button', {name:'确认锁定考勤并生成结算'});
  const show = async (data: unknown) => {
    workbench.mockResolvedValue(envelope(data));
    await act(async () => { await client.invalidateQueries({queryKey:['settlement','event','workbench']}); });
  };
  await show(returned);
  expect(await screen.findByText('下午场少了一次签退')).toBeVisible();
  const button = await screen.findByRole('button', {name:'解锁考勤'});
  fireEvent.click(button);
  const dialog = within(await screen.findByRole('dialog',{name:'确认解锁考勤'}));
  expect(dialog.getByText(/当前锁定考勤记录会失效/)).toBeVisible();
  fireEvent.click(dialog.getByRole('button',{name:'取消'}));
  expect(unlock).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('button',{name:'确认解锁'}));
  expect(await screen.findByRole('button',{name:'确认锁定考勤并生成结算'})).toBeEnabled();
  expect(unlock).toHaveBeenCalledWith('event', {expectedSealId:'sealed-2'});
  expect(unlock).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('link',{name:'去现场考勤核对或更正打卡'})).toHaveAttribute('href','/manage/activities/event/onsite?tab=records');
  expect(screen.queryByRole('button',{name:'提交审核'})).toBeNull();
  expect(screen.getByText(/重新锁定考勤并生成草稿，再逐人认定/)).toBeVisible();
  await show({...returned, seal:{id:'sealed-3',sealRevision:3},gaps:[{gapCode:'draft_version_stale',count:1}]});
  expect(await screen.findByRole('button',{name:'重新生成结算草稿'})).toBeEnabled();
  expect(screen.queryByRole('button',{name:'提交审核'})).toBeNull();
});

it('旧确认不能解锁其他设备的新凭证，审核中不显示解锁', async () => {
  const { workbench } = mount();
  const unlock = vi.spyOn(api.app, 'AppManagedActivitiesControllerUnlockAttendance');
  await screen.findByRole('button',{name:'确认锁定考勤并生成结算'});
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
  await screen.findByText(/正在等终审/);
  expect(screen.queryByRole('button',{name:/解锁考勤|补充或修改考勤/})).toBeNull();
  expect(unlock).not.toHaveBeenCalled();
});

it.each(['published','terminated','completed'])('完成结算后按 %s 判断是否由负责人在手机上完结', async activityStatusCode => {
  const { workbench } = mount();
  await screen.findByRole('button',{name:'确认锁定考勤并生成结算'});
  workbench.mockResolvedValue(envelope({ gaps:[], activityStatusCode, run:{statusCode:'closed'} }));
  await act(async () => { await client.invalidateQueries({queryKey:['settlement','event','workbench']}); });
  await screen.findByText(activityStatusCode === 'published' ? /点完结后队员/ : '收尾已完成');
  const action = screen.queryByRole('button',{name:'完结活动（开放队员评价）'});
  if (activityStatusCode === 'published') expect(action).toBeEnabled();
  else expect(action).toBeNull();
  if (activityStatusCode === 'terminated') expect(screen.getByText(/无需完结/)).toBeVisible();
  expect(screen.queryByText(/管理员在电脑后台/)).toBeNull();
});

it('确认解锁至读到新状态前，旧版本不能抢先送审或编辑', async () => {
  const {workbench} = mount();
  vi.spyOn(api.app, 'AppManagedActivitiesControllerUnlockAttendance').mockImplementation(() => new Promise(() => {}));
  await screen.findByRole('button',{ name:'确认锁定考勤并生成结算' });
  workbench.mockResolvedValue(envelope(returned));
  await act(async () => { await client.invalidateQueries({queryKey:['settlement','event','workbench']}); });
  fireEvent.click(await screen.findByRole('button',{name:'只改结果，去逐人核对'}));
  expect(await screen.findByRole('button',{name:'提交审核'})).toBeEnabled();
  fireEvent.click(screen.getByRole('button',{name:'解锁考勤'}));
  fireEvent.click(await screen.findByRole('button',{name:'确认解锁'}));
  await waitFor(() => expect(screen.queryByRole('button',{name:'提交审核'})).toBeNull());
  expect(screen.queryByRole('link',{name:'分类时长结算'})).toBeNull();
});
