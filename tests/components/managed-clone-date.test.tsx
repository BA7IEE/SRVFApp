import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ManagedActivityPage from '@/features/manage/ManagedActivityPage';
import { getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import { beijingDay } from '@/lib/format';

const SOURCE_ID = 'act-02';

beforeEach(async () => {
  resetDb();
  // 演示活动 act-02 属 org-support；给发起人补上目标部门归属，才可按原组织复制。
  getDb().members.find((member) => member.id === 'm-01')!.organizationIds.push('org-support');
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(id: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/' + id]}>
        <Routes>
          <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openClone() {
  show(SOURCE_ID);
  await screen.findByText('基本信息');
  let button = screen.queryByRole('button', { name: '克隆为新草稿' });
  if (!button) {
    fireEvent.click(screen.getByText('变更与管理'));
    button = await screen.findByRole('button', { name: '克隆为新草稿' });
  }
  fireEvent.click(button);
  return screen.findByRole('dialog', { name: '克隆为新草稿' });
}

it('复制草稿可改开始日期，提交新日期并保留原时刻', async () => {
  const source = getDb().activities.find((activity) => activity.id === SOURCE_ID)!;
  const sourceStart = Date.parse(source.startAt);
  const sourceDay = Math.floor((sourceStart + 8 * 3600_000) / 86_400_000) * 86_400_000;
  const targetDay = sourceDay + 5 * 86_400_000;
  const targetDate = new Date(targetDay).toISOString().slice(0, 10);
  const originalClone = api.app.AppManagedActivitiesControllerClone;
  const cloneApi = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerClone')
    .mockImplementation((activityId, body) => originalClone(activityId, body));
  const dialog = await openClone();
  const input = within(dialog).getByLabelText('新活动开始日期') as HTMLInputElement;
  expect(input.value).toBe(beijingDay(source.startAt));
  fireEvent.change(input, { target: { value: targetDate } });
  fireEvent.click(within(dialog).getByRole('button', { name: '确认克隆' }));
  await waitFor(() => expect(cloneApi).toHaveBeenCalledTimes(1));
  expect(cloneApi).toHaveBeenCalledWith(SOURCE_ID, {
    operationKey: expect.any(String),
    newDate: targetDate,
  });
  await waitFor(() => {
    const clones = getDb().activities.filter(
      (activity) => activity.id !== SOURCE_ID && activity.organizationId === source.organizationId &&
        activity.title === source.title,
    );
    expect(clones).toHaveLength(1);
    expect(Date.parse(clones[0].startAt)).toBe(sourceStart + 5 * 86_400_000);
  });
});

it('不修改日期时沿用原时间，不提交 newDate；过期日期在原处提示且不写入', async () => {
  const originalClone = api.app.AppManagedActivitiesControllerClone;
  const cloneApi = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerClone')
    .mockImplementation((activityId, body) => originalClone(activityId, body));
  const dialog = await openClone();
  const input = within(dialog).getByLabelText('新活动开始日期') as HTMLInputElement;
  fireEvent.change(input, { target: { value: '2020-01-01' } });
  fireEvent.click(within(dialog).getByRole('button', { name: '确认克隆' }));
  expect(await within(dialog).findByText('新开始时间必须晚于当前时间，请选择更晚的日期')).toBeVisible();
  expect(cloneApi).not.toHaveBeenCalled();
  fireEvent.change(input, {
    target: { value: beijingDay(getDb().activities.find((activity) => activity.id === SOURCE_ID)!.startAt) },
  });
  fireEvent.click(within(dialog).getByRole('button', { name: '确认克隆' }));
  await waitFor(() => expect(cloneApi).toHaveBeenCalledTimes(1));
  expect(cloneApi).toHaveBeenCalledWith(SOURCE_ID, { operationKey: expect.any(String) });
  expect(cloneApi.mock.calls[0][1]).not.toHaveProperty('newDate');
});
