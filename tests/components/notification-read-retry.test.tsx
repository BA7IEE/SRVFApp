import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError, errorMessage } from '@/api/errors';
import NotificationDetailPage from '@/features/me/NotificationDetailPage';
import { toast, ToastViewport } from '@/ui';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('通知已读断线可以重试，成功后清除本次失败提示而保留其他提示', async () => {
  const notificationId = 'notice-retry';
  const failure = new ApiError({
    status: 0,
    code: -1,
    message: '网络中断',
    method: 'POST',
    path: '/api/app/v1/notifications/notice-retry/read',
  });
  let read = false;
  vi.spyOn(api.app, 'NotificationAppControllerDetail').mockImplementation(async () => ({
    code: 0,
    message: 'ok',
    data: {
      id: notificationId,
      title: '合成通知读取',
      body: '合成正文',
      notificationTypeCode: 'general',
      visibilityCode: 'member',
      pinned: false,
      createdAt: '2026-12-05T05:00:00Z',
      read,
    },
  }));
  const mark = vi.spyOn(api.app, 'NotificationAppControllerMarkRead')
    .mockRejectedValueOnce(failure)
    .mockImplementationOnce(async () => {
      read = true;
      return { code: 0, message: 'ok', data: { read: true } };
    });
  const scopedQueries = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={scopedQueries}>
      <MemoryRouter initialEntries={['/notifications/' + notificationId]}>
        <Routes>
          <Route path="/notifications/:notificationId" element={<NotificationDetailPage />} />
        </Routes>
      </MemoryRouter>
      <ToastViewport />
    </QueryClientProvider>,
  );
  act(() => toast.info('另一项操作的提示'));
  const untouchedToast = screen.getByText('另一项操作的提示');
  fireEvent.click(await screen.findByRole('button', { name: '标为已读' }));
  const failureText = errorMessage(failure);
  expect(await screen.findByText(failureText)).toBeInTheDocument();
  expect(screen.queryByText('已读', { exact: true })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '标为已读' }));
  expect(await screen.findByText('已读', { exact: true })).toBeInTheDocument();
  expect(screen.queryByText(failureText)).not.toBeInTheDocument();
  expect(untouchedToast).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '标为已读' })).not.toBeInTheDocument();
  expect(mark.mock.calls).toEqual([[notificationId], [notificationId]]);
});
