import * as media from '@/features/manage/activity-media';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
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

it('封面从格式错误到大小超限再到重试成功只保留本次结果，其他业务提示仍在', async () => {
  const detail = await api.app.AppManagedActivitiesControllerDetail('act-07');
  const failure = (code: number) =>
    new ApiError({ status: 400, code, message: '服务返回上传限制', method: 'POST' });
  const upload = vi
    .spyOn(media, 'uploadActivityImage')
    .mockRejectedValueOnce(failure(13012))
    .mockRejectedValueOnce(failure(13013))
    .mockResolvedValueOnce('cover123');
  const save = vi.spyOn(api.app, 'AppManagedActivitiesControllerSetCover').mockResolvedValue(detail);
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
  const field = await screen.findByLabelText(/^(上传|更换)封面$/);
  const choose = () => fireEvent.change(field, { target: { files: [new File(['test'], 'cover.png')] } });
  choose();
  expect(await screen.findByText(/封面仅支持/)).toBeVisible();
  choose();
  expect(await screen.findByText(/封面图片过大/)).toBeVisible();
  expect(screen.queryByText(/封面仅支持/)).toBeNull();
  expect(save).not.toHaveBeenCalled();
  act(() => {
    toast.info('另一条业务提醒');
  });
  choose();
  expect(await screen.findByText('封面已保存')).toBeVisible();
  expect(screen.queryByText(/封面图片过大/)).toBeNull();
  expect(screen.getByText('另一条业务提醒')).toBeVisible();
  expect(upload).toHaveBeenCalledTimes(3);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith('act-07', { attachmentId: 'cover123' });
  client.clear();
});
