import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, errorMessage } from '@/api/errors';
import type * as ledgerApi from '@/features/ledger/api';
import type * as hooks from '@/lib/hooks';
import TimeProofPage from '@/features/ledger/TimeProofPage';

const copy = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('@/auth/session', () => ({ useMe: () => ({ realName: '测试队员', memberNo: 'T001' }) }));
vi.mock('@/lib/hooks', async (original) => ({ ...await original<typeof hooks>(), useCopyToClipboard: () => ({ copied: false, copy }) }));
vi.mock('@/features/ledger/api', async (original) => ({
  ...await original<typeof ledgerApi>(),
  useActivityTitles: () => ({ data: [] }),
  useTimeProof: () => ({
    isPending: false,
    isError: false,
    data: { pages: [{
      dateFrom: '2026-01-01', dateTo: '2026-12-06', eligibleServiceSeconds: 3600,
      volunteerServiceSeconds: 3600, trainingSeconds: 0, organizationSeconds: 0,
      nonCreditableSeconds: 0, legacyRecognizedSeconds: 0, total: 1, items: [],
      proofSetHash: '123456789abcdef0', asOf: '2026-12-06T00:00:00Z',
      cutoverAt: '2026-01-01T00:00:00Z', cutoverReceiptId: 'internal-receipt', proofVersion: 1,
    }] },
  }),
}));

afterEach(() => { cleanup(); copy.mockClear(); });

describe('时长明细', () => {
  it.each([20235, 20236])('读取失败时仍用时长明细称呼此页（%s）', (code) => {
    const message = errorMessage(new ApiError({ status: 409, code, message: '时长证明不可用' }));
    expect(message).toContain('时长明细');
    expect(message).not.toContain('证明');
  });

  it('提供可复制的汇总，并说明它不是对外凭证', async () => {
    render(<MemoryRouter><TimeProofPage /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: '时长明细' })).toBeInTheDocument();
    expect(screen.getByText('仅供核对，不作为对外证明')).toBeInTheDocument();
    expect(screen.queryByText('可下载的正式证明')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '复制文字汇总' }));
    await waitFor(() => expect(copy).toHaveBeenCalledOnce());
    expect(copy.mock.calls[0]?.[0]).toContain('时长明细（汇总）');
    expect(copy.mock.calls[0]?.[0]).toContain('常规认定服务');
    expect(copy.mock.calls[0]?.[0]).not.toMatch(/原结算|历史认定服务/);
    expect(screen.getByText(/未分类结算按「常规认定服务」计入/)).toBeInTheDocument();
    expect(copy.mock.calls[0]?.[0]).toContain('本汇总仅供核对，不作为对外证明');
    const technical = /核对用技术信息|复制完整摘要|12345678|internal-receipt|数据摘要|数据版本|启用记录|内部编号/;
    expect(copy.mock.calls[0]?.[0]).not.toMatch(technical);
    expect(document.body).not.toHaveTextContent(technical);
  });
});
