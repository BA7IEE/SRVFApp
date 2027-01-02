import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ActivitiesPage from '@/features/activities/ActivitiesPage';

const state = vi.hoisted(() => ({ failNextPage: false, cancelled: false, terminated: false }));

vi.mock('@/features/activities/api', async () => {
  const { useState } = await import('react');
  const item = (title: string, index: number) => ({
    id: `activity-${index}`,
    activityId: `activity-${index}`,
    myRegistrationId: `registration-${index}`,
    myRegistrationStatusCode: index === 2 ? 'pending' : 'pass',
    statusCode: state.cancelled ? 'cancelled' : state.terminated ? 'terminated' : 'completed',
    title,
    organizationName: '南山区救援队',
    activityTypeCode: 'hiking',
    startAt: '2026-12-07T00:00:00Z',
    endAt: '2026-12-07T02:00:00Z',
    location: '深圳',
  });
  const usePaged = () => {
    const [pageCount, setPageCount] = useState(1);
    const [failed, setFailed] = useState(false);
    const pages = [{ items: [item('培训活动', 1)] }];
    if (pageCount > 1) pages.push({ items: [item('救援演练', 2)] });
    return {
      data: { pages },
      isPending: false,
      isError: failed,
      isFetchNextPageError: failed,
      isFetching: false,
      isFetchingNextPage: false,
      hasNextPage: pageCount === 1,
      fetchNextPage: () => {
        if (state.failNextPage) {
          state.failNextPage = false;
          setFailed(true);
        } else {
          setFailed(false);
          setPageCount(2);
        }
      },
      refetch: vi.fn(),
    };
  };
  return { useAvailableActivities: usePaged, useMyActivities: usePaged, useDirectoryActivities: usePaged };
});

afterEach(() => { cleanup(); state.failNextPage = false; state.cancelled = false; state.terminated = false; });

describe('活动搜索的分页', () => {
  it('我的栏目将活动已取消与本人报名通过分开', () => {
    state.cancelled = true;
    render(<MemoryRouter initialEntries={['/activities?tab=mine']}><ActivitiesPage /></MemoryRouter>);
    const item = screen.getByRole('link', { name: /培训活动/ });
    expect(screen.getByText('南山区救援队')).toBeInTheDocument();
    expect(item).toHaveTextContent('活动已取消');
    expect(item).toHaveTextContent('原报名已通过');
    expect(screen.queryByText('评价活动')).not.toBeInTheDocument();
  });

  it.each([
    ['开放报名', '/activities?q=%E6%95%91%E6%8F%B4'],
    ['我的', '/activities?tab=mine&q=%E6%95%91%E6%8F%B4'],
  ])('%s 首页无匹配时仍能加载并找到下一页', async (_tab, initialEntry) => {
    render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <ActivitiesPage />
      </MemoryRouter>,
    );
    expect(screen.getByText('已加载的活动中没有匹配项')).toBeInTheDocument();
    expect(screen.getByText('可以继续加载，查找更多活动。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(await screen.findByRole('link', { name: /救援演练/ })).toBeInTheDocument();
    expect(screen.queryByText('已加载的活动中没有匹配项')).not.toBeInTheDocument();
  });

  it('我的活动已完结且报名通过时提供独立的评价入口', async () => {
    render(<MemoryRouter initialEntries={['/activities?tab=mine']}><ActivitiesPage /></MemoryRouter>);
    const detail = screen.getByRole('link', { name: /培训活动/ });
    const feedback = screen.getByRole('link', { name: /^评价活动$/ });
    expect(detail).toHaveAttribute('href', '/activities/activity-1');
    expect(feedback).toHaveAttribute('href', '/my/activities/activity-1/feedback');
    expect(detail).not.toContainElement(feedback);
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(await screen.findByRole('link', { name: /救援演练/ })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^评价活动$/ })).toHaveLength(1);
  });

  it('加载下一页失败时保留已显示活动，可重试并继续加载', async () => {
    state.failNextPage = true;
    render(<MemoryRouter initialEntries={['/activities']}><ActivitiesPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: /培训活动/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(screen.getByRole('alert')).toHaveTextContent('更多活动加载失败');
    expect(screen.getByRole('link', { name: /培训活动/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试加载' }));
    expect(await screen.findByRole('link', { name: /救援演练/ })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

it('我的列表同时标识现场提前终止和历史录取，不能只显示通过', () => {
  state.terminated = true;
  render(<MemoryRouter initialEntries={['/activities?tab=mine']}><ActivitiesPage /></MemoryRouter>);
  const item = screen.getByRole('link', { name: /培训活动/ });
  expect(item).toHaveTextContent('活动已提前终止');
  expect(item).toHaveTextContent('原报名已通过');
});
