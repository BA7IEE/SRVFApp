import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import LedgerPage from '@/features/ledger/LedgerPage';
import type * as ledgerApi from '@/features/ledger/api';

vi.mock('@/features/ledger/api', async (original) => ({
  ...(await original<typeof ledgerApi>()),
  useParticipationSummary: () => ({ isPending: true }),
  useTimeProof: () => ({ isPending: true }),
  useActivityTitles: () => ({ data: [] }),
}));

const entry = {
  entryKey: 'one', activityId: 'activity', sessionId: 'session', activityTitle: '救援训练',
  sessionName: '上午场', participationIdentityId: 'member', ledgerDate: '2026-12-05',
  entryTypeCode: 'service_credit', serviceHoursDelta: 1, recognizedPointsDelta: 0,
  creditedPointsDelta: 0, cappedOutPointsDelta: 0,
};

function renderLedger() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><LedgerPage /></MemoryRouter></QueryClientProvider>);
  return client;
}

function response(page: number, items: typeof entry[]) {
  return { code: 0, message: 'ok', data: { page, pageSize: 100, total: 250, items } } as never;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('参与账本分页失败恢复', () => {
  it('最新一页失败时停止自动重试，展示错误，用户可手动恢复', async () => {
    let failures = true;
    const fetch = vi.spyOn(api.app, 'AppMyParticipationLedgerControllerList').mockImplementation(async (query) => {
      if (query?.page === 1) return response(1, [entry]);
      if (failures) throw new Error('网络中断');
      return response(3, [{ ...entry, entryKey: 'latest', activityTitle: '最新活动' }]);
    });
    renderLedger();
    expect(await screen.findByText('没有读取到完整结果，请重试。')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fetch).toHaveBeenCalledTimes(2);
    failures = false;
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByText('最新活动')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('筛选时中间页失败不误报没有记录，手动重试后展示结果', async () => {
    let failures = true;
    const fetch = vi.spyOn(api.app, 'AppMyParticipationLedgerControllerList').mockImplementation(async (query) => {
      if (query?.page === 1) return response(1, []);
      if (query?.page === 3) return response(3, [{ ...entry, entryTypeCode: 'contribution_credit' }]);
      if (failures) throw new Error('网络中断');
      return response(2, [entry]);
    });
    renderLedger();
    await screen.findByText('救援训练');
    fireEvent.click(screen.getByRole('button', { name: '筛选' }));
    const panel = within(screen.getByRole('dialog', { name: '筛选分录' }));
    fireEvent.change(panel.getByLabelText('分录类型'), { target: { value: 'service_credit' } });
    fireEvent.click(panel.getByRole('button', { name: '应用筛选' }));
    expect(await screen.findByText('没有读取到完整结果，请重试。')).toBeInTheDocument();
    expect(screen.queryByText('没有符合筛选条件的分录')).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(fetch).toHaveBeenCalledTimes(3);
    failures = false;
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    await waitFor(() => expect(screen.getByText('救援训练')).toBeInTheDocument());
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('加载更多失败时保留已读到的分录并允许重试', async () => {
    let failures = true;
    vi.spyOn(api.app, 'AppMyParticipationLedgerControllerList').mockImplementation(async (query) => {
      if (query?.page === 1) return response(1, []);
      if (query?.page === 3) return response(3, [entry]);
      if (failures) throw new Error('网络中断');
      return response(2, [{ ...entry, entryKey: 'earlier', activityTitle: '前一场活动' }]);
    });
    renderLedger();
    await screen.findByText('救援训练');
    fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
    expect(await screen.findByText('更多分录加载失败')).toBeInTheDocument();
    expect(screen.getByText('救援训练')).toBeInTheDocument();
    failures = false;
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(await screen.findByText('前一场活动')).toBeInTheDocument();
  });
});
