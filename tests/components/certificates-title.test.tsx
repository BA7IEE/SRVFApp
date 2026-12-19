import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { AppMyCertificateDto } from '@/api/generated/app/types';
import CertificatesPage from '@/features/ledger/CertificatesPage';
import { toNullable } from '@/lib/nullable';

const standardName = '业余无线电台操作技术能力验证证书(A 类)';
const certificate: AppMyCertificateDto = {
  id: 'certificate-a',
  standardId: 'radio-standard-a',
  standardName,
  certCategoryCode: 'comm',
  certLevelCode: 'amateur_radio_a',
  certStatusCode: 'verified',
  certNumber: toNullable('SYNTHETIC-A-010'),
  issuingOrg: '合成发证机构',
  issuedAt: '2026-11-25T00:00:00Z',
  expiredAt: toNullable('2027-04-20T00:00:00Z'),
  createdAt: '2026-11-27T00:00:00Z',
  verifyNote: toNullable('已核对合成资料'),
  isInternal: false,
};

const paging = vi.hoisted(() => ({
  error: null as 'first' | 'next' | null,
  loadedNextPage: false,
  refetch: vi.fn(),
  fetchNextPage: vi.fn(),
}));

vi.mock('@/features/ledger/api', () => ({
  useCertificates: () => ({
    data: paging.error === 'first' ? undefined : {
      pages: paging.loadedNextPage
        ? [{ items: [certificate], total: 2 }, { items: [{ ...certificate, id: 'certificate-b', certNumber: toNullable('SYNTHETIC-A-011') }], total: 2 }]
        : [{ items: [certificate], total: 2 }],
    },
    isError: paging.error !== null,
    isFetchNextPageError: paging.error === 'next',
    isFetchingNextPage: false,
    hasNextPage: !paging.loadedNextPage,
    refetch: paging.refetch,
    fetchNextPage: paging.fetchNextPage,
  }),
}));

afterEach(() => {
  cleanup();
  paging.error = null;
  paging.loadedNextPage = false;
  vi.clearAllMocks();
});

it('用标准名作证书标题，保留证号、日期、核验状态和意见', () => {
  render(<MemoryRouter><CertificatesPage /></MemoryRouter>);

  const heading = screen.getByRole('heading', { level: 3, name: standardName });
  expect(heading).toBeVisible();
  expect(screen.queryByText('amateur_radio_a', { exact: false })).not.toBeInTheDocument();
  expect(screen.getByText('SYNTHETIC-A-010')).toBeVisible();
  expect(screen.getByText('2026-11-25')).toBeVisible();
  expect(screen.getByText('2027-04-20')).toBeVisible();
  expect(screen.getAllByText('已核验', { exact: true })).toHaveLength(2);
  expect(screen.getByText('已核对合成资料')).toBeVisible();
});

it('首屏失败仍提示证书加载失败，并重新请求首屏', () => {
  paging.error = 'first';
  render(<MemoryRouter><CertificatesPage /></MemoryRouter>);

  expect(screen.getByRole('alert')).toHaveTextContent('证书加载失败');
  expect(screen.queryByText('SYNTHETIC-A-010')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  expect(paging.refetch).toHaveBeenCalledTimes(1);
  expect(paging.fetchNextPage).not.toHaveBeenCalled();
});

it('续页失败保留已有证书，重试仅请求失败的续页', () => {
  paging.error = 'next';
  const view = render(<MemoryRouter><CertificatesPage /></MemoryRouter>);

  expect(screen.getByRole('alert')).toHaveTextContent('更多证书加载失败');
  expect(screen.getByText('SYNTHETIC-A-010')).toBeVisible();
  expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '重新加载' }));
  expect(paging.fetchNextPage).toHaveBeenCalledTimes(1);
  expect(paging.refetch).not.toHaveBeenCalled();

  paging.error = null;
  paging.loadedNextPage = true;
  view.rerender(<MemoryRouter><CertificatesPage /></MemoryRouter>);
  expect(screen.getAllByText('SYNTHETIC-A-010')).toHaveLength(1);
  expect(screen.getAllByText('SYNTHETIC-A-011')).toHaveLength(1);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
