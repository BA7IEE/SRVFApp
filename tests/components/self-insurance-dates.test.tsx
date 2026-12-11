import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import InsurancesPage from '@/features/ledger/InsurancesPage';

const { load } = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('@/features/ledger/api', () => ({
  useInsurances: load,
  useDeleteInsurance: () => ({ isPending: false }),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2030-06-09T16:05:00Z'));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  load.mockReset();
});

function showPolicy(coverageStart: string | null, coverageEnd: string, reviewStatusCode = 'verified') {
  load.mockReturnValue({ data: { pages: [{ total: 1, items: [{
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
