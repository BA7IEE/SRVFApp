import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ManagedActivityPage from '@/features/manage/ManagedActivityPage';
import { resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import { toast, ToastViewport } from '@/ui';

beforeEach(async () => {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});

afterEach(() => {
  document.querySelectorAll('[aria-live="polite"] button').forEach((button) => fireEvent.click(button));
  cleanup();
  vi.restoreAllMocks();
});

it.each(['retry', 'discard'])('基本信息保存失败后，%s 清除本次错误并保留无关提示', async (choice) => {
  const message = '场次时间范围无效';
  const update = vi.spyOn(api.app, 'AppManagedActivitiesControllerUpdate').mockRejectedValueOnce(
    new ApiError({
      status: 400, code: 20134, message, method: 'PATCH', path: '/api/app/v1/my/managed-activities/act-07',
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/act-07']}>
        <Routes>
          <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
        </Routes>
        <ToastViewport />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: '编辑活动' }));
  const panel = within(await screen.findByRole('dialog', { name: '编辑基本信息' }));
  const input = panel.getByLabelText(/活动说明/);
  const note = '核对后修改说明';
  fireEvent.change(input, { target: { value: note } });
  const other = '另一条提示' + choice;
  act(() => { toast.info(other); });
  fireEvent.click(panel.getByRole('button', { name: '保存' }));
  expect(await screen.findByText('请检查场次时间和签到签退时间')).toBeVisible();
  expect(input).toHaveValue(note);
  if (choice === 'retry') {
    fireEvent.change(input, { target: { value: note + '已确认' } });
    fireEvent.click(panel.getByRole('button', { name: '保存' }));
    expect(await screen.findByText('基本信息已保存')).toBeVisible();
  } else {
    fireEvent.click(panel.getByRole('button', { name: '取消' }));
    const discard = within(await screen.findByRole('dialog', { name: '放弃未保存的修改？' }));
    fireEvent.click(discard.getByRole('button', { name: '继续编辑' }));
    expect(input).toHaveValue(note);
    fireEvent.click(panel.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: '放弃修改' }));
  }
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑基本信息' })).toBeNull());
  expect(update).toHaveBeenCalledTimes(choice === 'retry' ? 2 : 1);
  expect(screen.queryByText('请检查场次时间和签到签退时间')).toBeNull();
  expect(screen.getByText(other)).toBeVisible();
});

it('保存设置后回到草稿，详情刷新完成前不能用旧版本打开编辑', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/act-07']}>
        <Routes>
          <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const edit = await screen.findByRole('button', { name: '编辑活动' });
  expect(edit).toBeEnabled();
  const read = api.app.AppManagedActivitiesControllerDetail.bind(api.app);
  const next = await read('act-07');
  expect(next.data.activity.statusCode).toBe('draft');
  const text = '变更后的活动说明';
  const version = '2026-12-13T18:28:18.682Z';
  next.data.activity = { ...next.data.activity, description: text, updatedAt: version };
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => { finish = resolve; });
  const detail = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockImplementationOnce(async () => {
    await gate;
    return next;
  });
  const refresh = client.invalidateQueries({ queryKey: ['manage', 'activity', 'act-07'] });
  await waitFor(() => expect(detail).toHaveBeenCalledOnce());
  try {
    await waitFor(() => expect(edit).toBeDisabled());
    fireEvent.click(edit);
    expect(screen.queryByRole('dialog', { name: '编辑基本信息' })).toBeNull();
  } finally {
    finish();
    await refresh;
  }
  await waitFor(() => expect(edit).toBeEnabled());
  fireEvent.click(edit);
  const panel = within(await screen.findByRole('dialog', { name: '编辑基本信息' }));
  expect(panel.getByLabelText(/活动说明/)).toHaveValue(text);
});

it.each(['丢失', '来自其他场次'])('保存回执%s时保留输入，重复点击只写一次，再次核对只读不重发', async (outcome) => {
  const patch = api.app.AppManagedActivitiesControllerUpdate.bind(api.app);
  const update = vi.spyOn(api.app, 'AppManagedActivitiesControllerUpdate').mockImplementation(async (id, body) => {
    const result = await patch(id, body);
    if (outcome === '来自其他场次') {
      return { ...result, data: { ...result.data, activity: { ...result.data.activity, id: 'other' } } };
    }
    throw new ApiError({ status: 0, code: -1, method: 'PATCH', message: '合成断网' });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/act-07']}>
        <Routes>
          <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: '编辑活动' }));
  const panel = within(await screen.findByRole('dialog', { name: '编辑基本信息' }));
  const description = panel.getByLabelText('活动说明');
  const note = '断开前已保留的内容';
  fireEvent.change(description, { target: { value: note } });
  const save = panel.getByRole('button', { name: '保存' });
  fireEvent.click(save);
  fireEvent.click(save);
  const check = await panel.findByRole('button', { name: '核对保存结果' });
  expect(description).toHaveValue(note);
  expect(update).toHaveBeenCalledOnce();
  fireEvent.click(check);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await screen.findByText(note)).toBeVisible();
  expect(update).toHaveBeenCalledOnce();
});
