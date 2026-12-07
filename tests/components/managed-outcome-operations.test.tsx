import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import type { AppManagedActivityListItemDto } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ActivitySetupPage from '@/features/manage/ActivitySetupPage';
import ManageHomePage from '@/features/manage/ManageHomePage';
import { OutcomeReportSearch } from '@/features/outcomes/OutcomeReportSearch';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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

it('活动列表刷新后释放批查名额、清除旧结果且只提交仍可见的活动', async () => {
  const activities = Array.from({ length: 21 }, (_, index): AppManagedActivityListItemDto => ({
    activityId: 'synthetic-' + index,
    title: '合成活动 ' + index,
    statusCode: 'completed',
    startAt: '2026-12-01T01:00:00Z',
    endAt: '2026-12-01T02:00:00Z',
    relationship: 'owner',
    pendingRegistrations: 0,
    unresolvedAttendanceSheets: 0,
    staleDraft: false,
  }));
  const query = vi.spyOn(api.app, 'AppManagedActivitiesControllerQueryOutcomeReports')
    .mockImplementation(async ({ activityIds }) => ({
      code: 0,
      message: 'ok',
      data: {
        items: activityIds.map((activityId) => ({
          activityId,
          activityStatusCode: 'completed',
          metricRequirementCode: 'unconfigured',
          metricSelectionRevision: 0,
          formalStatus: 'not_confirmed',
          currentConfirmed: null,
        })),
      },
    }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrap = (items: AppManagedActivityListItemDto[]) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <OutcomeReportSearch activities={items} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(wrap(activities));
  fireEvent.click(screen.getByText('跨活动查成果'));
  screen.getAllByRole('checkbox').slice(0, 20).forEach((box) => fireEvent.click(box));
  const last = () => screen.getByRole<HTMLInputElement>('checkbox', { name: '合成活动 20' });
  expect(last().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '查询成果（20）' }));
  expect(await screen.findAllByText('未确认')).toHaveLength(20);

  view.rerender(wrap([activities[0], activities[20]]));
  expect(screen.queryByText('未确认')).toBeNull();
  expect(last().disabled).toBe(false);
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '合成活动 0' }).checked).toBe(true);
  expect(query).toHaveBeenCalledTimes(1);

  fireEvent.click(last());
  fireEvent.click(screen.getByRole('button', { name: '查询成果（2）' }));
  expect(await screen.findAllByText('未确认')).toHaveLength(2);
  expect(query).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenLastCalledWith({ activityIds: ['synthetic-0', 'synthetic-20'] });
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
