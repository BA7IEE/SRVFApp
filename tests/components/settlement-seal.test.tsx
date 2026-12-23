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
    dialog.getByText(/封场不可撤销，未录时间的队员后续只能记缺席或 0 时长，实际到场的请先按纸质表录入/),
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
  expect(second.getByText(/封场不可撤销/)).toBeVisible();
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
