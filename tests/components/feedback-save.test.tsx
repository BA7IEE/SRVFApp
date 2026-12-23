import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import type { AppActivityFeedbackResponseDto } from '@/api/generated/app/types';
import type * as ActivityApi from '@/features/activities/api';
import FeedbackPage from '@/features/activities/FeedbackPage';

vi.mock('@/features/activities/api', async (original) => ({
  ...await original<typeof ActivityApi>(),
  useMyActivity: () => ({ data: null }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderForm(initial: AppActivityFeedbackResponseDto['feedback'] = null) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  let feedback = initial;
  const response = () => ({
    code: 0, message: 'ok',
    data: { canSubmit: true, feedback, windowClosesAt: '2099-01-01T00:00:00Z' },
  });
  vi.spyOn(api.app, 'AppActivityFeedbacksControllerGetMine').mockImplementation(async () => response());
  const save = vi.spyOn(api.app, 'AppActivityFeedbacksControllerUpsertMine').mockImplementation(async (_, body) => {
    const now = new Date().toISOString();
    feedback = { rating: body.rating, comment: body.comment ?? null, createdAt: now, updatedAt: now, eligibilityCorrected: false };
    return response();
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/my/activities/demo/feedback']}>
        <Routes>
          <Route path="/my/activities/:activityId/feedback" element={<FeedbackPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return save;
}

it('提交后相同内容不能重复保存，修改评分或清空评语可以再次保存', async () => {
  const save = renderForm();
  const button = await screen.findByRole('button', { name: '提交评价' });
  fireEvent.click(screen.getByRole('radio', { name: /5 分/ }));
  const field = screen.getByRole('textbox');
  fireEvent.change(field, { target: { value: '  测试评价  ' } });
  fireEvent.click(button);
  fireEvent.click(button);
  const saved = await screen.findByRole('button', { name: '已保存' });
  expect(saved).toBeDisabled();
  fireEvent.click(saved);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith('demo', { rating: 5, comment: '测试评价' });
  fireEvent.change(field, { target: { value: '测试评价' } });
  expect(saved).toBeDisabled();
  fireEvent.click(screen.getByRole('radio', { name: /4 分/ }));
  expect(screen.getByRole('button', { name: '保存修改' })).toBeEnabled();
  fireEvent.click(screen.getByRole('radio', { name: /5 分/ }));
  expect(saved).toBeDisabled();
  fireEvent.change(field, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith('demo', { rating: 5, comment: null });
});

it('重新进入时已有评价不重复提交，保存失败仍允许手动重试', async () => {
  const now = new Date().toISOString();
  const save = renderForm({ rating: 4, comment: null, createdAt: now, updatedAt: now, eligibilityCorrected: false });
  const saved = await screen.findByRole('button', { name: '已保存' });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } });
  fireEvent.click(saved);
  expect(save).not.toHaveBeenCalled();
  save.mockRejectedValueOnce(new Error('未保存'));
  fireEvent.click(screen.getByRole('radio', { name: /5 分/ }));
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole('button', { name: '保存修改' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }));
  expect(await screen.findByRole('button', { name: '已保存' })).toBeDisabled();
  expect(save).toHaveBeenCalledTimes(2);
});
