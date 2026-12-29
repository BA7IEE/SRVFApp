import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AccountPage from '@/features/me/AccountPage';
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
          <Route path="/manage/activities/:activityId/time-corrections" element={<TimeCorrectionsPage />} />
          <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('账号先呈现登录入口，头像操作按需展开且不改动绑定状态', async () => {
  show('/me/account');
  const phone = await screen.findByRole('button', { name: /^手机号/ });
  const settings = screen.getByRole('button', { name: '管理头像' });
  const before = phone.textContent;
  expect(settings).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText('更换头像')).toBeNull();
  const wecom = screen.getByRole('button', { name: /^企业微信/ });
  expect(await within(wecom).findByText('已绑定')).toBeVisible();
  fireEvent.click(wecom);
  const panel = within(await screen.findByRole('dialog'));
  expect(panel.getByText(/当前账号已绑定企业微信（.+\*+.+）/)).toBeVisible();
  fireEvent.click(panel.getByRole('button', { name: '关闭' }));
  fireEvent.click(settings);
  expect(screen.getByText('更换头像')).toBeVisible();
  expect(settings).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(settings);
  expect(screen.queryByText('更换头像')).toBeNull();
  expect(phone.textContent).toBe(before);
  expect(phone.compareDocumentPosition(screen.getByText('最近登录')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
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
