import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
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

vi.mock('@/features/ledger/api', () => ({
  useCertificates: () => ({
    data: { pages: [{ items: [certificate], total: 1 }] },
  }),
}));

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
