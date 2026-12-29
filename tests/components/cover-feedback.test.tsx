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

it('草稿封面上传失败保留原图，重试校验版本，绑定结果未知时核对不重发', async () => {
  const detail = await api.app.AppManagedActivitiesControllerDetail('act-07');
  const file = new File(['photo'], 'cover.png', { type: 'image/png' });
  const upload = vi.spyOn(media, 'uploadActivityImage')
    .mockRejectedValueOnce(new Error('图片未上传成功，请重新选择文件'))
    .mockResolvedValueOnce('attachment');
  const bind = vi.spyOn(api.app, 'AppManagedActivitiesControllerSetCover')
    .mockRejectedValueOnce(new TypeError('断开'));
  const revoke = vi.fn();
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL = () => 'blob:local';
    static override revokeObjectURL = revoke;
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  try {
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/manage/activities/act-07']}>
          <Routes>
            <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.change(await screen.findByLabelText(/^(上传|更换)封面$/), { target: { files: [file] } });
    expect(await screen.findByAltText('本次选择的封面')).toHaveAttribute('src', 'blob:local');
    expect(bind).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByText('核对并重试'));
    const check = await screen.findByText('核对当前封面');
    expect(upload.mock.calls[1][1]).toBe(file);
    expect(bind).toHaveBeenCalledWith('act-07', { attachmentId: 'attachment', expectedUpdatedAt: detail.data.activity.updatedAt });
    fireEvent.click(check);
    expect(await screen.findByText(/本次没有重传/)).toBeVisible();
    expect(bind).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByText('放弃选择'));
    expect(screen.queryByAltText('本次选择的封面')).toBeNull();
    expect(revoke).toHaveBeenCalledWith('blob:local');
  } finally {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
  }
});
