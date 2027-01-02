import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type * as ReactQuery from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomePage from '@/features/home/HomePage';

const state = vi.hoisted(() => ({ ongoing: true, unread: 4, inFlight: '9.07' }));

function myActivity() {
  const start = new Date();
  const end = new Date();
  if (state.ongoing) {
    start.setHours(start.getHours() - 1);
    end.setHours(end.getHours() + 2);
  } else {
    start.setDate(start.getDate() + 2);
    end.setDate(end.getDate() + 2);
    end.setHours(end.getHours() + 2);
  }
  return {
    activityId: 'act-01',
    title: '梧桐山夜巡备勤',
    statusCode: 'published',
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    location: '梧桐山北门广场',
  };
}

const available = [
  {
    id: 'act-02',
    title: '城市搜救队月度例会',
    startAt: '2099-01-07T11:30:00Z',
    endAt: '2099-01-07T13:30:00Z',
    location: '队部二楼会议室',
  },
  {
    id: 'act-03',
    title: '山地队体能训练',
    startAt: '2099-01-12T11:00:00Z',
    endAt: '2099-01-12T13:00:00Z',
    location: '笔架山公园',
  },
  {
    id: 'act-04',
    title: '第三项不应挤入首页',
    startAt: '2099-01-13T11:00:00Z',
    endAt: '2099-01-13T13:00:00Z',
    location: '市民中心广场',
  },
];

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactQuery>()),
  useQuery: () => ({
    isPending: false,
    isError: false,
    data: {
      totalServiceHours: '10',
      ledgerTotals: { inFlightServiceHours: state.inFlight },
    },
  }),
}));
vi.mock('@/auth/session', () => ({ useMe: () => null, useCapabilities: () => null }));
vi.mock('@/app/AppLayout', () => ({ useUnreadCount: () => state.unread }));
vi.mock('@/features/activities/api', () => ({
  useMyActivities: () => ({
    isPending: false,
    isError: false,
    hasNextPage: false,
    data: { pages: [{ items: [myActivity()] }] },
  }),
  useAvailableActivities: () => ({
    isPending: false,
    isError: false,
    data: { pages: [{ items: available }] },
  }),
}));

afterEach(() => {
  cleanup();
  state.ongoing = true;
  state.unread = 4;
  state.inFlight = '9.07';
});

describe('首页工作台办事顺序', () => {
  it('先办当前活动，再列高频入口、真实待办和两项近期活动', () => {
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    const scan = screen.getByRole('link', { name: '扫码考勤' });
    const quick = screen.getByRole('navigation', { name: '常用' });
    expect(scan.compareDocumentPosition(quick) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(
      within(quick)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['找活动', '我的报名', '出示签到码', '时长明细']);
    expect(screen.queryByRole('link', { name: '证书' })).toBeNull();
    expect(screen.queryByRole('link', { name: '保险' })).toBeNull();

    expect(screen.getByRole('link', { name: /有未读通知/ })).toHaveAttribute('href', '/notifications');
    expect(screen.getByRole('link', { name: /有时长正在审核/ })).toHaveAttribute('href', '/ledger');
    expect(screen.getByRole('link', { name: /累计服务时长/ })).toHaveAttribute('href', '/ledger');

    const recent = screen.getByRole('heading', { name: '近期活动' }).closest('section') as HTMLElement;
    const activityLinks = within(recent)
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href')?.startsWith('/activities/act-'));
    expect(activityLinks).toHaveLength(2);
    expect(screen.queryByText('第三项不应挤入首页')).not.toBeInTheDocument();
    expect(recent.querySelector('a a, a button, button a')).toBeNull();
  });

  it('下一场不冒充现场扫码，没有未读和审核事项时明确显示暂无待办', () => {
    state.ongoing = false;
    state.unread = 0;
    state.inFlight = '0';
    render(
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: '我的下一场' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '扫码考勤' })).toBeNull();
    expect(screen.getByText('暂无待办')).toBeInTheDocument();
    expect(screen.queryByText('全部已读')).not.toBeInTheDocument();
  });
});
