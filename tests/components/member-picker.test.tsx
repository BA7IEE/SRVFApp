import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { managePeopleKeys } from '@/features/manage-people/api';
import GuestsPage from '@/features/manage-people/GuestsPage';
import { OnsiteForm } from '@/features/manage-people/OnsiteForm';

const envelope = (data: unknown) => ({ code: 0, message: 'ok', data }) as never;
const onePage = (items: unknown[]) => envelope({ items, total: items.length, page: 1, pageSize: 100 });
const change = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
let client: QueryClient;
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});

function setup(view: 'onsite' | 'guests' = 'onsite', total = 2061, invitation = false) {
  const mock = api.app;
  const members = vi
    .spyOn(mock, 'AppManagedActivityGuestsControllerListRegistrationMemberOptions')
    .mockImplementation(async (_, q) => {
      const page = q?.page ?? 1;
      const pageSize = q?.pageSize ?? 100;
      const offset = (page - 1) * pageSize;
      const items = Array.from({ length: Math.min(pageSize, total - offset) }, (_, i) => {
        const n = i + 1 + offset;
        return {
          id: 'internal-' + n,
          label: 'SZ' + String(n).padStart(4, '0') + ' · ' + (n === 105 ? '林小雨' : '合成队员' + n),
        };
      });
      return envelope({ items, total, page, pageSize });
    });
  vi.spyOn(mock, 'AppManagedActivitiesControllerListSessions').mockResolvedValue(
    onePage([{ sessionId: 's1', name: '合成场次' }]),
  );
  vi.spyOn(mock, 'AppManagedActivitiesControllerListSessionPositions').mockResolvedValue(onePage([]));
  vi.spyOn(mock, 'AppManagedActivityGuestsControllerListVisitors').mockResolvedValue(onePage([]));
  vi.spyOn(mock, 'AppManagedActivityGuestsControllerListInvitations').mockResolvedValue(
    onePage(
      invitation
        ? [
            {
              invitationId: 'invite1',
              memberId: 'internal-105',
              status: 'pending',
              scope: 'activity',
              expiresAt: '2099-10-15T00:00:00Z',
            },
          ]
        : [],
    ),
  );
  const onsite = vi
    .spyOn(mock, 'AppManagedActivityOnsiteParticipationsControllerCreate')
    .mockResolvedValue(envelope({}));
  const invite = vi
    .spyOn(mock, 'AppManagedActivityGuestsControllerCreateInvitation')
    .mockResolvedValue(envelope({}));
  const visit = vi
    .spyOn(mock, 'AppManagedActivityGuestsControllerCreateVisitor')
    .mockResolvedValue(envelope({}));
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/a1/guests']}>
        <Routes>
          <Route
            path="/manage/activities/:activityId/guests"
            element={view === 'guests' ? <GuestsPage /> : <OnsiteForm activityId="a1" />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { members, onsite, invite, visit };
}

it('两千人补录只读第一页，保留搜索词逐页找人，改搜时不沿用上次选择', async () => {
  const { members, onsite } = setup();
  const search = await screen.findByRole('searchbox', { name: '搜索队员姓名或编号' });
  const select = screen.getByRole('combobox', { name: /队员/ });
  const save = screen.getByRole('button', { name: '补录参与' });
  expect(members).toHaveBeenCalledExactlyOnceWith('a1', { page: 1, pageSize: 100 });
  expect(within(select).getAllByRole('option')).toHaveLength(101);
  change(screen.getByLabelText(/补录原因/), '现场支援');
  change(search, ' sz0001 ');
  expect(within(select).getAllByRole('option')).toHaveLength(2);
  change(select, 'internal-1');
  await waitFor(() => expect(save).toBeEnabled());
  change(search, '小雨');
  expect(select).toHaveValue('');
  expect(save).toBeDisabled();
  expect(screen.getByText(/已查 100 \/ 2061 人.*还可继续查找/)).toBeVisible();
  expect(members).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: '继续查找' }));
  expect(await within(select).findByRole('option', { name: /林小雨/ })).toBeInTheDocument();
  expect(members).toHaveBeenNthCalledWith(2, 'a1', { page: 2, pageSize: 100 });
  expect(search).toHaveValue('小雨');
  change(select, 'internal-105');
  fireEvent.click(save);
  await waitFor(() =>
    expect(onsite).toHaveBeenCalledExactlyOnceWith(
      'a1',
      expect.objectContaining({ memberId: 'internal-105', sessionId: 's1', reason: '现场支援' }),
    ),
  );
  expect(await screen.findByText(/已把 SZ0105 · 林小雨 加入名单/)).toBeVisible();
  expect(members).toHaveBeenCalledTimes(2);
  expect(select).toHaveValue('');
});

it('下一页失败可原页重试，已查完后才显示没有匹配，翻看已加载页不会重复请求', async () => {
  const { members } = setup('onsite', 105);
  const search = await screen.findByRole('searchbox');
  const select = screen.getByRole('combobox', { name: /队员/ });
  members.mockRejectedValueOnce(new Error('网络中断'));
  change(search, '名单外');
  fireEvent.click(screen.getByRole('button', { name: '继续查找' }));
  fireEvent.click(await screen.findByRole('button', { name: '重试加载下一页' }));
  expect(await screen.findByText('没有匹配的队员')).toBeVisible();
  expect(members.mock.calls.map(([, q]) => q?.page)).toEqual([1, 2, 2]);
  change(search, '');
  expect(within(select).getAllByRole('option')).toHaveLength(101);
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  expect(within(select).getAllByRole('option')).toHaveLength(6);
  change(select, 'internal-105');
  fireEvent.click(screen.getByRole('button', { name: '上一页' }));
  expect(select).toHaveValue('');
  expect(members).toHaveBeenCalledTimes(3);
});

it('后续页权限被收回时不再显示已查到的队员', async () => {
  const { members } = setup();
  await screen.findByRole('searchbox');
  members.mockRejectedValueOnce(new ApiError({ status: 403, code: 403, message: '无权限' }));
  fireEvent.click(screen.getByRole('button', { name: '加载下一页' }));
  expect(await screen.findByText('暂时读不到场次或队员')).toBeVisible();
  expect(screen.queryByText(/合成队员1/)).toBeNull();
});

it('邀请页按队员编号跨页筛选，选择后改词不能错发给原来的人', async () => {
  const { members, invite } = setup('guests');
  fireEvent.click(await screen.findByText('邀请'));
  fireEvent.click((await screen.findAllByRole('button', { name: '发出邀请' }))[0]);
  const dialog = within(await screen.findByRole('dialog', { name: '发出邀请' }));
  const search = await dialog.findByRole('searchbox');
  const save = dialog.getByRole('button', { name: '发出邀请' });
  const select = dialog.getByRole('combobox', { name: /受邀队员/ });
  change(search, 'Ｓｚ０１０５');
  fireEvent.click(await dialog.findByRole('button', { name: '继续查找' }));
  expect(await dialog.findByRole('option', { name: /林小雨/ })).toBeInTheDocument();
  change(select, 'internal-105');
  expect(save).toBeEnabled();
  change(search, '队员1');
  expect(save).toBeDisabled();
  change(search, '小雨');
  change(select, 'internal-105');
  fireEvent.click(save);
  await waitFor(() =>
    expect(invite).toHaveBeenCalledExactlyOnceWith(
      'a1',
      expect.objectContaining({ memberId: 'internal-105' }),
    ),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(members).toHaveBeenCalledTimes(2);
});

it('访客邀请人选填，同样可以按姓名跨页选择', async () => {
  const { visit, members } = setup('guests');
  fireEvent.click((await screen.findAllByRole('button', { name: '登记访客' }))[0]);
  const dialog = within(await screen.findByRole('dialog', { name: '登记访客' }));
  change(dialog.getByLabelText(/访客姓名/), '合成访客');
  const save = dialog.getByRole('button', { name: '登记访客' });
  await waitFor(() => expect(save).toBeEnabled());
  change(dialog.getByRole('searchbox'), '林小雨');
  fireEvent.click(await dialog.findByRole('button', { name: '继续查找' }));
  await dialog.findByRole('option', { name: /林小雨/ });
  change(dialog.getByRole('combobox', { name: '邀请人' }), 'internal-105');
  fireEvent.click(save);
  await waitFor(() =>
    expect(visit).toHaveBeenCalledExactlyOnceWith(
      'a1',
      expect.objectContaining({ invitedByMemberId: 'internal-105' }),
    ),
  );
  expect(members).toHaveBeenCalledTimes(2);
});

it('访客重名返回修改时仍显示第 105 位邀请人，再次提交与选择一致', async () => {
  const { visit, members } = setup('guests');
  visit.mockRejectedValueOnce(new ApiError({ status: 409, code: 21042, message: '访客重名' }));
  fireEvent.click((await screen.findAllByRole('button', { name: '登记访客' }))[0]);
  const dialog = within(await screen.findByRole('dialog', { name: '登记访客' }));
  change(dialog.getByLabelText(/访客姓名/), '重名访客');
  change(dialog.getByRole('searchbox'), '林小雨');
  fireEvent.click(await dialog.findByRole('button', { name: '继续查找' }));
  await dialog.findByRole('option', { name: /林小雨/ });
  change(dialog.getByRole('combobox', { name: '邀请人' }), 'internal-105');
  fireEvent.click(dialog.getByRole('button', { name: '登记访客' }));
  fireEvent.click(await screen.findByRole('button', { name: '返回修改' }));
  const edit = within(await screen.findByRole('dialog', { name: '登记访客' }));
  expect(edit.getByRole('combobox', { name: '邀请人' })).toHaveDisplayValue(/林小雨/);
  change(edit.getByLabelText(/访客姓名/), '修改后访客');
  fireEvent.click(edit.getByRole('button', { name: '登记访客' }));
  await waitFor(() => expect(visit).toHaveBeenNthCalledWith(2, 'a1',
    expect.objectContaining({ name: '修改后访客', invitedByMemberId: 'internal-105' })));
  expect(members).toHaveBeenCalledTimes(2);
});

it('刷新后旧邀请人不在名单时，须主动改选或清空才可登记', async () => {
  const { visit, members } = setup('guests');
  fireEvent.click((await screen.findAllByRole('button', { name: '登记访客' }))[0]);
  const dialog = within(await screen.findByRole('dialog', { name: '登记访客' }));
  change(dialog.getByLabelText(/访客姓名/), '合成访客');
  await dialog.findByRole('option', { name: /SZ0001/ });
  const select = dialog.getByRole('combobox', { name: '邀请人' });
  const save = dialog.getByRole('button', { name: '登记访客' });
  change(select, 'internal-1');
  members.mockResolvedValueOnce(onePage([]));
  await act(async () => { await client.refetchQueries({ queryKey: managePeopleKeys.memberOptions('a1') }); });
  await waitFor(() => expect(save).toBeDisabled());
  expect(select).toHaveDisplayValue(/请重新选择/);
  fireEvent.click(save);
  expect(visit).not.toHaveBeenCalled();
  expect(select).toBeEnabled();
  change(select, '');
  fireEvent.click(save);
  await waitFor(() => expect(visit).toHaveBeenCalledExactlyOnceWith(
    'a1', expect.objectContaining({ invitedByMemberId: null })));
});

it('邀请名单未查到姓名时不给出内部编号，补查下一页后再确认撤回对象', async () => {
  const { members } = setup('guests', 105, true);
  fireEvent.click(await screen.findByText('邀请'));
  expect(await screen.findByText('姓名待查')).toBeVisible();
  expect(screen.queryByText(/internal-105/)).toBeNull();
  expect(screen.getByRole('button', { name: '撤回' })).toBeDisabled();
  fireEvent.click(await screen.findByRole('button', { name: /继续查找队员姓名/ }));
  expect(await screen.findByText('SZ0105 · 林小雨')).toBeVisible();
  expect(screen.getByRole('button', { name: '撤回' })).toBeEnabled();
  expect(members).toHaveBeenCalledTimes(2);
});
