import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { api } from '@/api/client';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ActivitySetupPage from '@/features/manage/ActivitySetupPage';
import ManageHomePage from '@/features/manage/ManageHomePage';
import OutcomesPage from '@/features/outcomes/OutcomesPage';
import { getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

function mount(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/manage" element={<ManageHomePage />} />
          <Route path="/manage/activities/:activityId/setup" element={<ActivitySetupPage />} />
          <Route path="/manage/activities/:activityId/outcomes" element={<OutcomesPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});
afterEach(cleanup);

it('从工作台查询两场成果，分别显示确认状态', async () => {
  const first = (await api.app.AppManagedActivitiesControllerDetail('act-05')).data.activity.title;
  const second = (await api.app.AppManagedActivitiesControllerDetail('act-06')).data.activity.title;
  mount('/manage');
  fireEvent.click(screen.getByText('跨活动查成果'));
  fireEvent.click(await screen.findByRole('checkbox', { name: first }));
  fireEvent.click(screen.getByRole('checkbox', { name: second }));
  fireEvent.click(screen.getByRole('button', { name: '查询成果（2）' }));
  expect(await screen.findByText(/已确认 · 第/)).toBeTruthy();
  expect(screen.getByText('未确认')).toBeTruthy();
});

it('活动设置保存草稿指标集，重新打开读到选择；已发布不可修改', async () => {
  // The seeded initiator predates the current organization options gate.
  const initiator = getDb().members.find(({ id }) => id === 'm-01');
  if (!initiator) throw new Error('Missing synthetic initiator');
  initiator.organizationIds.push('org-water');
  const draft = mount('/manage/activities/act-07/setup');
  fireEvent.click(await screen.findByRole('button', { name: '策略' }));
  const select = await screen.findByLabelText('草稿成果指标');
  await screen.findByRole('option', { name: /训练成果指标集/ });
  fireEvent.change(select, { target: { value: 'ms-02' } });
  fireEvent.click(screen.getByRole('button', { name: '保存成果指标' }));
  expect(await screen.findByText(/训练成果指标集 · 修订 1/)).toBeTruthy();
  draft.unmount();

  const reopened = mount('/manage/activities/act-07/setup');
  fireEvent.click(await screen.findByRole('button', { name: '策略' }));
  expect(await screen.findByText(/训练成果指标集 · 修订 1/)).toBeTruthy();
  reopened.unmount();

  mount('/manage/activities/act-01/setup');
  fireEvent.click(await screen.findByRole('button', { name: '策略' }));
  expect(await screen.findByText(/仅可修改未处于发布审核中的自有草稿/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '保存成果指标' })).toBeNull();
});

it('从成果页计算系统候选，通过链接重开并拒绝不属于本活动的编号', async () => {
  const path = '/manage/activities/act-05/outcomes';
  const first = mount(path);
  fireEvent.change(await screen.findByLabelText('规则绑定编号'), {
    target: {
      value: 'bind:md-count:actual_participant_count_v1,bind:md-hours:actual_participation_hours_v1',
    },
  });
  fireEvent.click(screen.getByRole('button', { name: '计算并保存候选' }));
  expect(await screen.findByText(/实际参与人数：/)).toBeTruthy();
  const id = screen.getByText(/^候选编号：/).textContent?.split('：')[1];
  expect(id).toBeTruthy();
  first.unmount();

  mount(path + '?candidate=' + encodeURIComponent(id ?? ''));
  expect(await screen.findByText('有效')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('候选编号'), { target: { value: 'invalid-candidate' } });
  fireEvent.click(screen.getByRole('button', { name: '查看候选' }));
  await waitFor(() => expect(screen.queryByText(/实际参与人数：/)).toBeNull());
  expect(await screen.findByText(/候选.*不存在/)).toBeTruthy();
});
