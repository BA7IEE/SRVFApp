import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import NotificationDetailPage from '@/features/me/NotificationDetailPage';

const state = vi.hoisted(() => ({ mark: vi.fn() }));
vi.mock('@/features/me/feed-api', () => ({
  useNotificationDetail: () => ({
    data: {
      id: 'notice-1',
      notificationTypeCode: 'general',
      title: '测试通知',
      body: '内容',
      read: false,
      pinned: false,
      createdAt: '2026-12-05T05:00:00Z',
    },
    isPending: false,
    isError: false,
  }),
  useMarkNotificationRead: () => ({ mutate: state.mark, isPending: false }),
}));
afterEach(() => {
  cleanup();
  state.mark.mockReset();
});
it('查看通知不自动标记，点击后才写入已读', () => {
  render(
    <MemoryRouter initialEntries={['/notifications/notice-1']}>
      <Routes>
        <Route path="/notifications/:notificationId" element={<NotificationDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(screen.getByText('测试通知')).toBeInTheDocument();
  expect(state.mark).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '标为已读' }));
  expect(state.mark).toHaveBeenCalledOnce();
  expect(state.mark).toHaveBeenCalledWith('notice-1');
});
