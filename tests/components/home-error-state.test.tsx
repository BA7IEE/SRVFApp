import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type * as ReactQuery from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomePage from '@/features/home/HomePage';

const mocks = vi.hoisted(() => ({ mineRetry: vi.fn(), availableRetry: vi.fn() }));

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...await importOriginal<typeof ReactQuery>(),
  useQuery: () => ({ isPending: false, isError: true }),
}));
vi.mock('@/auth/session', () => ({ useMe: () => null, useCapabilities: () => null }));
vi.mock('@/app/AppLayout', () => ({ useUnreadCount: () => 0 }));
vi.mock('@/features/activities/api', () => ({
  useMyActivities: () => ({ isError: true, data: undefined, refetch: mocks.mineRetry }),
  useAvailableActivities: () => ({ isPending: false, isError: true, data: undefined, refetch: mocks.availableRetry }),
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('首页活动数据加载失败', () => {
  it('不会把请求失败当成没有活动，并能分别重试', () => {
    render(<MemoryRouter><HomePage /></MemoryRouter>);
    expect(screen.queryByText('暂时没有开放报名的活动')).not.toBeInTheDocument();
    const mineError = screen.getByText('我的活动暂时加载失败').closest('[role="alert"]');
    const availableError = screen.getByText('开放报名活动暂时加载失败').closest('[role="alert"]');
    expect(mineError).not.toBeNull();
    expect(availableError).not.toBeNull();
    fireEvent.click(within(mineError as HTMLElement).getByRole('button', { name: '重新加载' }));
    fireEvent.click(within(availableError as HTMLElement).getByRole('button', { name: '重新加载' }));
    expect(mocks.mineRetry).toHaveBeenCalledOnce();
    expect(mocks.availableRetry).toHaveBeenCalledOnce();
  });
});
