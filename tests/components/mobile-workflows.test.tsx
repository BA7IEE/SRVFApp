import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AccountPage from '@/features/me/AccountPage';
import ProfilePage from '@/features/me/ProfilePage';
import TimeCorrectionsPage from '@/features/settlement/TimeCorrectionsPage';
import SettlementPage from '@/features/settlement/SettlementPage';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import { resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/demo';

let client: QueryClient;
beforeEach(async () => {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});

function show(path: string) {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/me/account" element={<AccountPage />} />
          <Route path="/me/profile" element={<ProfilePage />} />
          <Route path="/manage/activities/:activityId/time-corrections" element={<TimeCorrectionsPage />} />
          <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('头像在个人资料首行，底部菜单里直接选图，删除仍需确认且不改动绑定状态', async () => {
  show('/me/profile');
  const row = await screen.findByRole('button', { name: /^头像/ });
  const nickname = screen.getByRole('button', { name: /^昵称/ });
  // 头像就是要办的第一件事：排在昵称之前，且没有 PC 式上传框。
  expect(row.compareDocumentPosition(nickname) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText('图片，10 MB 以内')).toBeNull();
  const input = screen.getByLabelText('头像图片文件');
  const openPicker = vi.spyOn(HTMLInputElement.prototype, 'click');
  expect(input).toHaveAttribute('type', 'file');

  fireEvent.click(row);
  const menu = within(await screen.findByRole('dialog', { name: '头像' }));
  expect(menu.queryByRole('button', { name: '删除头像' })).toBeNull();
  fireEvent.click(menu.getByRole('button', { name: '更换头像' }));
  expect(openPicker).toHaveBeenCalledTimes(1);
  fireEvent.change(input, {
    target: { files: [new File(['avatar'], 'avatar.png', { type: 'image/png' })] },
  });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '头像' })).toBeNull());

  fireEvent.click(await screen.findByRole('button', { name: /点击更换或删除/ }));
  const again = within(await screen.findByRole('dialog', { name: '头像' }));
  fireEvent.click(again.getByRole('button', { name: '删除头像' }));
  const confirmation = within(await screen.findByRole('dialog', { name: '删除头像' }));
  fireEvent.click(confirmation.getByRole('button', { name: '删除头像' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: '删除头像' })).toBeNull());
  expect(await screen.findByRole('button', { name: /点击设置头像/ })).toBeVisible();
});

it('账号与安全不再重复头像入口，登录与绑定仍排在账号资料之前', async () => {
  show('/me/account');
  const phone = await screen.findByRole('button', { name: /^手机号/ });
  expect(screen.queryByLabelText('头像图片文件')).toBeNull();
  expect(screen.queryByRole('button', { name: /更换头像/ })).toBeNull();
  expect(screen.getByText('头像和昵称在「个人资料」里修改。')).toBeVisible();
  const wecom = screen.getByRole('button', { name: /^企业微信/ });
  expect(await within(wecom).findByText('已绑定')).toBeVisible();
  fireEvent.click(wecom);
  const panel = within(await screen.findByRole('dialog'));
  expect(panel.getByText(/当前账号已绑定企业微信（.+\*+.+）/)).toBeVisible();
  fireEvent.click(panel.getByRole('button', { name: '关闭' }));
  expect(
    phone.compareDocumentPosition(screen.getByText('最近登录')) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it('昵称从列表行打开底部抽屉，保存后刷新身份且不常驻表单', async () => {
  show('/me/profile');
  const row = await screen.findByRole('button', { name: /^昵称/ });
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(row);
  const dialog = within(await screen.findByRole('dialog', { name: '修改昵称' }));
  const input = dialog.getByRole('textbox', { name: '昵称' });
  fireEvent.change(input, { target: { value: '新昵称' } });
  fireEvent.click(dialog.getByRole('button', { name: '保存昵称' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '修改昵称' })).toBeNull());
  await waitFor(() => expect(useSession.getState().me?.nickname).toBe('新昵称'));
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('没有已入账版本时只说明限制，不展示空的后台任务或发起入口', async () => {
  show('/manage/activities/act-04/time-corrections');
  expect(await screen.findByText('活动还没有已入账的结算版本，现在不能发起更正。')).toBeVisible();
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(screen.queryByText('我提交的后台更正任务')).toBeNull();
  expect(screen.queryByRole('button', { name: '更正时长或出席' })).toBeNull();
  expect(screen.getByText('还没有更正申请')).toBeVisible();
});

it('已入账后能按内容挑选更正方式，保留待审与已处理的申请', async () => {
  show('/manage/activities/act-06/time-corrections');
  const choices = within(await screen.findByRole('group', { name: '选择更正内容' }));
  await waitFor(() => expect(choices.getByRole('button', { name: '单独更正贡献分' })).toBeEnabled());
  expect(choices.getByRole('button', { name: '更正时长或出席' })).toBeEnabled();
  expect(choices.getByRole('button', { name: '发起逐段更正' })).toBeEnabled();
  for (const state of ['待审核', '已退回', '已生效']) expect(await screen.findByText(state)).toBeVisible();
  expect(screen.queryByText('还没有后台更正任务')).toBeNull();
  fireEvent.click(choices.getByRole('button', { name: '单独更正贡献分' }));
  const dialog = await screen.findByRole('dialog', { name: '单独更正贡献分' });
  expect(within(dialog).getByRole('button', { name: '提交更正申请' })).toBeDisabled();
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
  expect(dialog).not.toBeInTheDocument();
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  expect(screen.getByText('待审核')).toBeVisible();
});

it('切换核对场次后，完整时段跟随已选场次变更', async () => {
  show('/manage/activities/act-04/settlement');
  const picker = await screen.findByLabelText('核对场次');
  const options = within(picker).getAllByRole('option') as HTMLOptionElement[];
  expect(options.length).toBeGreaterThan(1);
  expect(picker).toHaveAccessibleDescription(/09:00.*12:00/);
  fireEvent.change(picker, { target: { value: options[1].value } });
  expect(picker).toHaveAccessibleDescription(/13:.*17:30/);
  expect(picker).toHaveValue(options[1].value);
});

it('送审态保留版本和合计含义，也不显示已入账结果', async () => {
  show('/manage/activities/act-05/settlement');
  const region = await screen.findByRole('region', { name: '活动收尾' });
  expect(within(region).getAllByRole('listitem')).toHaveLength(5);
  expect(region.querySelector('[aria-current="step"]')).toHaveAccessibleName(/提交审核/);
  expect(await screen.findByText('送审版认定服务时长')).toBeVisible();
  expect(screen.queryByText('已入账服务时长')).toBeNull();
  expect(screen.getByText(/送审版 第 2 版/)).toBeVisible();
});
