import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type * as ReactQuery from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomePage from '@/features/home/HomePage';

const state = vi.hoisted(() => ({ hasMore: true }));
vi.mock('@tanstack/react-query', async (original) => ({ ...await original<typeof ReactQuery>(), useQuery: () => ({ isPending: true }) }));
vi.mock('@/auth/session', () => ({ useMe: () => null }));
vi.mock('@/app/AppLayout', () => ({ useUnreadCount: () => 0 }));
vi.mock('@/features/activities/api', () => ({
  useMyActivities: () => ({
    hasNextPage: state.hasMore,
    data: { pages: [{ items: [{ activityId: 'a', title: '队员活动', startAt: '2099-01-01T00:00:00Z', endAt: '2099-01-01T02:00:00Z', location: '深圳' }] }] },
  }),
  useAvailableActivities: () => ({ isPending: false, data: { pages: [{ items: [] }] } }),
}));

afterEach(() => { cleanup(); state.hasMore = true; });

describe('首页活动完整性', () => {
  it('还有未读取的报名时不把第一页结果当作全部活动的下一场', () => {
    render(<MemoryRouter><HomePage /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: '我的活动' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '我的下一场' })).not.toBeInTheDocument();
    expect(screen.getByText('还有其他活动，点“全部”查看。')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: '全部' }).some((link) => link.getAttribute('href') === '/activities?tab=mine')).toBe(true);
  });

  it('全部报名均已读取时仍可显示下一场', () => {
    state.hasMore = false;
    render(<MemoryRouter><HomePage /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: '我的下一场' })).toBeInTheDocument();
    expect(screen.queryByText('还有其他活动，点“全部”查看。')).not.toBeInTheDocument();
  });
});
