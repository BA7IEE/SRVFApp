import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import InsurancesPage from '@/features/ledger/InsurancesPage';

const { load, remove, refresh } = vi.hoisted(() => ({ load: vi.fn(), remove: vi.fn(), refresh: vi.fn() }));
vi.mock('@/features/ledger/api', () => ({
  useInsurances: load,
  useDeleteInsurance: () => ({ isPending: false, mutate: remove }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-06-09T16:05:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  load.mockReset();
  remove.mockReset();
  refresh.mockReset();
});

function showPolicy(coverageStart: string | null, coverageEnd: string, reviewStatusCode = 'verified') {
  load.mockReturnValue({ refetch: refresh, data: { pages: [{ total: 1, items: [{
    id: 'policy-1', insurerName: '合成保单', policyNumber: 'B08-１',
    coverageStart, coverageEnd, reviewStatusCode, version: 1,
  }] }] } });
  render(<MemoryRouter><InsurancesPage /></MemoryRouter>);
}

describe('自购保单的北京时间有效状态', () => {
  it.each(['2030-06-11', '2030-06-10T16:00:00.000Z'])(
    '核验通过但未来起保（%s），显示未生效', (coverageStart) => {
      showPolicy(coverageStart, '2030-12-31');
      expect(screen.getByText('未生效')).toBeVisible();
      expect(screen.getByText('2030-06-11 起保')).toBeVisible();
      expect(screen.queryByText('有效')).toBeNull();
    },
  );

  it.each(['2030-06-10', '2030-06-09T16:00:00.000Z', null])(
    '北京时间当天起保或无起保日期（%s），仍按到期日显示有效', (coverageStart) => {
      showPolicy(coverageStart, '2030-12-31');
      expect(screen.getByText('有效')).toBeVisible();
    },
  );

  it('审核中不代替当前活动的保险资格判断', () => {
    showPolicy('2030-06-01', '2031-06-30', 'pending');
    expect(screen.getByText('审核中')).toBeVisible();
    expect(screen.queryByText(/审核通过后才能用于报名/)).toBeNull();
    expect(screen.getByText('请在活动报名页查看保险是否符合要求')).toBeVisible();
  });

  it.each(['approved', 'unrecognized'])('不把非契约核验值 %s 当成有效保障', (state) => {
    showPolicy('2030-06-01', '2031-06-30', state);
    expect(screen.queryByText('有效')).toBeNull();
    expect(screen.getByText('核验状态待确认')).toBeVisible();
  });

  it('到期当天仍可用，前一天结束的已过期', () => {
    showPolicy('2030-06-01', '2030-06-10');
    expect(screen.getByText('即将到期')).toBeVisible();
    cleanup();
    showPolicy('2030-06-01', '2030-06-09');
    expect(screen.getByText('已过期')).toBeVisible();
  });

  it.each([['pending', '审核中'], ['rejected', '未通过']])('保留审核状态 %s', (state, label) => {
    showPolicy('2030-06-11', '2030-12-31', state);
    expect(screen.getByText(label)).toBeVisible();
  });
});

describe('本人保险删除确认绑定看到的那一版', () => {
  function attempt(code: number, status: number) {
    remove.mockImplementation((_input, handlers) => {
      handlers.onError?.(new ApiError({ code, status, message: '请核对当前保单' }));
    });
    showPolicy('2030-06-10', '2030-12-31');
    fireEvent.click(screen.getByRole('button', { name: '删除保单' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/合成保单/)).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: '删除保单' }));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0][0]).toEqual({ id: 'policy-1', expectedVersion: 1 });
  }

  it.each([[26011, 409], [26001, 404]])('原版本不可用（%i）后退出旧确认并重新读取', (code, status) => {
    attempt(code, status);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('删除这份保单？')).not.toBeInTheDocument();
    expect(screen.queryByText('保险已删除')).not.toBeInTheDocument();
  });

  it('其他拒绝不能冒充删除成功，也不能当成版本冲突', () => {
    attempt(30100, 403);
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByText('删除这份保单？')).toBeVisible();
    expect(screen.queryByText('保险已删除')).not.toBeInTheDocument();
  });
});
