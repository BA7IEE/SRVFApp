import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render as mount, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import LedgerPage from '@/features/ledger/LedgerPage';

function render(page: React.ReactElement) {
  return mount(<QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>);
}

const entry = {
  entryKey: 'ledger-one',
  activityId: 'activity-one',
  sessionId: 'session-one',
  activityTitle: '救援演练',
  sessionName: '上午场',
  participationIdentityId: 'identity-one',
  ledgerDate: '2026-12-05',
  entryTypeCode: 'service_credit',
  serviceHoursDelta: 0.52,
  recognizedPointsDelta: 0,
  creditedPointsDelta: 0,
  cappedOutPointsDelta: 0,
};
const { detail } = vi.hoisted(() => ({
  detail: {
    segments: [] as Array<{ checkInAt: string; checkOutAt: string; closeKind: 'check_out' | 'adjusted' }>,
    activityAvailable: true,
  },
}));
vi.mock('@/features/ledger/api', () => ({
  useParticipationSummary: () => ({ isPending: true }),
  useTimeProof: () => ({ isPending: true }),
  useActivityTitles: () => ({ data: [{ activityId: 'activity-one', activityTitle: '救援演练' }] }),
  useLedgerEntry: () => ({ data: { ...entry, attendanceSegments: detail.segments }, isPending: false }),
}));
vi.mock('@/features/ledger/useLedgerHistory', () => ({
  useLedgerHistory: () => ({
    items: [entry],
    total: 1,
    isPending: false,
    isCatchingUp: false,
    isError: false,
    hasMore: false,
    isFetchingNextPage: false,
  }),
}));
vi.mock('@/features/activities/api', () => ({
  useActivityDetail: () => ({
    data: detail.activityAvailable ? { id: 'activity-one', title: '救援演练', sessions: [{ id: 'session-one', name: '上午场' }] } : undefined,
  }),
}));

afterEach(() => {
  cleanup();
  detail.segments = [];
  detail.activityAvailable = true;
});

describe('参与记录详情', () => {
  it('历史活动详情无法访问时仍显示本人记录的活动和场次', () => {
    detail.activityAvailable = false;
    render(<MemoryRouter><LedgerPage /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /救援演练/ }));
    const panel = within(screen.getByRole('dialog', { name: '参与记录详情' }));
    expect(panel.getByText('救援演练')).toBeInTheDocument();
    expect(panel.getByText('上午场')).toBeInTheDocument();
  });
  it('点击工时后显示活动、场次、签到签退、间隔和本笔变动，明确更正后口径', () => {
    detail.segments = [
      {
        checkInAt: '2026-12-05T05:09:38.419Z',
        checkOutAt: '2026-12-05T05:40:40.167Z',
        closeKind: 'check_out',
      },
    ];
    render(
      <MemoryRouter>
        <LedgerPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /救援演练/ }));
    const panel = within(screen.getByRole('dialog', { name: '参与记录详情' }));
    expect(panel.getByText('救援演练')).toBeInTheDocument();
    expect(panel.getByText('上午场')).toBeInTheDocument();
    expect(panel.getByText('签到时间')).toBeInTheDocument();
    expect(panel.getByText('2026-12-05 13:09:38')).toBeInTheDocument();
    expect(panel.getByText('签退时间')).toBeInTheDocument();
    expect(panel.getByText('2026-12-05 13:40:40')).toBeInTheDocument();
    expect(panel.getByText('31 分 1 秒')).toBeInTheDocument();
    expect(panel.getByText('本笔时长变动')).toBeInTheDocument();
    expect(panel.getByText('+0.52 小时')).toBeInTheDocument();
    expect(panel.getByText(/当前服务时长以更正后的认定结果为准/)).toBeInTheDocument();
    expect(panel.queryByText('正式时长')).toBeNull();
    expect(panel.getByRole('link', { name: '查看活动详情' })).toHaveAttribute(
      'href',
      '/activities/activity-one',
    );
  });

  it('没有可靠的打卡时间时显示空态', () => {
    render(
      <MemoryRouter>
        <LedgerPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /救援演练/ }));
    expect(screen.getByText('这笔工时暂无可核对的签到、签退时间。')).toBeInTheDocument();
  });

  it('多段出勤逐段显示，人工更正的结束时间不冒充签退', () => {
    detail.segments = [
      { checkInAt: '2026-12-05T05:00:00Z', checkOutAt: '2026-12-05T05:30:00Z', closeKind: 'check_out' },
      { checkInAt: '2026-12-05T06:00:00Z', checkOutAt: '2026-12-05T06:30:00Z', closeKind: 'adjusted' },
    ];
    render(
      <MemoryRouter>
        <LedgerPage />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /救援演练/ }));
    const panel = within(screen.getByRole('dialog', { name: '参与记录详情' }));
    expect(panel.getAllByText('30 分 0 秒')).toHaveLength(2);
    expect(panel.getByText('签到时间')).toBeInTheDocument();
    expect(panel.getByText('签退时间')).toBeInTheDocument();
    expect(panel.getByText('结算开始时间')).toBeInTheDocument();
    expect(panel.getByText('结算结束时间')).toBeInTheDocument();
  });
});
