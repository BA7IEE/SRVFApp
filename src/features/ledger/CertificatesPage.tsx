import { useState } from 'react';
import { Award } from 'lucide-react';
import type { AppMyCertificateDto } from '@/api/generated/app/types';
import { bj, fmtDate } from '@/lib/format';
import { CERT_STATUS, CERT_TYPE, labelOf, toneOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import {
  Card,
  Chip,
  EmptyState,
  ErrorState,
  KeyValue,
  List,
  LoadMore,
  SkeletonList,
  StatusBadge,
  Tag,
  TopBar,
} from '@/ui';
import { useCertificates, type CertificateStatus } from './api';

const STATUS_FILTERS: { value: CertificateStatus | ''; label: string }[] = [
  { value: '', label: '全部' },
  { value: 'pending', label: labelOf(CERT_STATUS, 'pending') },
  { value: 'verified', label: labelOf(CERT_STATUS, 'verified') },
  { value: 'expired', label: labelOf(CERT_STATUS, 'expired') },
  { value: 'rejected', label: labelOf(CERT_STATUS, 'rejected') },
];

/** 到期提示：后端不会把过期证书实时改成已失效，这里按到期日给出提醒。 */
function expiryHint(certificate: AppMyCertificateDto): { text: string; className: string } | null {
  const expiredAt = asText(certificate.expiredAt);
  if (!expiredAt) return null;
  const days = bj(expiredAt).startOf('day').diff(bj().startOf('day'), 'day');
  if (days < 0) return { text: `已过期 ${-days} 天`, className: 'text-danger-ink' };
  if (days <= 60) return { text: `${days} 天后到期`, className: 'text-warn-ink' };
  return { text: `还有 ${days} 天到期`, className: 'text-ink-2' };
}

function CertificateRow({ certificate }: { certificate: AppMyCertificateDto }) {
  const number = asText(certificate.certNumber);
  const note = asText(certificate.verifyNote);
  const hint = expiryHint(certificate);
  const items = [
    { label: '类别', value: labelOf(CERT_TYPE, certificate.certCategoryCode) },
    { label: '发证机构', value: certificate.issuingOrg },
    { label: '证书编号', value: number ?? '未登记' },
    { label: '发证日期', value: fmtDate(certificate.issuedAt) },
    {
      label: '到期日期',
      value: (
        <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
          <span>{asText(certificate.expiredAt) ? fmtDate(asText(certificate.expiredAt)) : '长期有效'}</span>
          {hint && <span className={`text-sm ${hint.className}`}>{hint.text}</span>}
        </span>
      ),
    },
  ];
  if (note) items.push({ label: '核验意见', value: note });
  return (
    <div className="px-4 py-4">
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-[11px] bg-gold-tint text-gold-ink">
            <Award size={18} aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-base font-semibold text-ink">{certificate.standardName}</h3>
              {certificate.isInternal && <Tag>队内</Tag>}
            </div>
            {hint && <p className={`mt-0.5 text-xs font-medium ${hint.className}`}>{hint.text}</p>}
          </div>
        </div>
        <StatusBadge tone={toneOf(CERT_STATUS, certificate.certStatusCode)}>
          {labelOf(CERT_STATUS, certificate.certStatusCode)}
        </StatusBadge>
      </div>
      <KeyValue className="mt-3 border-t border-hairline pt-1" items={items} />
    </div>
  );
}

export default function CertificatesPage() {
  const [status, setStatus] = useState<CertificateStatus | ''>('');
  const certificates = useCertificates(status);
  const items = certificates.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="space-y-5">
      <TopBar title="我的证书" back="/me" />

      <div className="no-scrollbar flex gap-2 overflow-x-auto px-4">
        {STATUS_FILTERS.map((filter) => (
          <Chip
            key={filter.value || 'all'}
            selected={status === filter.value}
            onClick={() => setStatus(filter.value)}
          >
            {filter.label}
          </Chip>
        ))}
      </div>

      <div className="px-4">
        {certificates.isPending ? (
          <SkeletonList rows={3} />
        ) : certificates.isError && !certificates.isFetchNextPageError ? (
          <ErrorState
            title="证书加载失败"
            error={certificates.error}
            onRetry={() => void certificates.refetch()}
          />
        ) : items.length === 0 ? (
          <Card>
            {status === '' ? (
              <EmptyState
                icon={<Award size={22} />}
                title="还没有证书"
                description="证书由管理员录入并核验。已取得证书但这里没有显示，请联系管理员登记。"
                className="py-8"
              />
            ) : (
              <EmptyState
                title={`没有${labelOf(CERT_STATUS, status)}的证书`}
                description="切换到其他状态查看。"
                className="py-8"
              />
            )}
          </Card>
        ) : (
          <>
            <List>
              {items.map((certificate) => (
                <CertificateRow key={certificate.id} certificate={certificate} />
              ))}
            </List>
            {certificates.isFetchNextPageError ? (
              <ErrorState
                title="更多证书加载失败"
                description="已加载的证书仍可查看。"
                className="py-4"
                onRetry={() => void certificates.fetchNextPage()}
              />
            ) : (
              <LoadMore
                loading={certificates.isFetchingNextPage}
                hasMore={certificates.hasNextPage}
                onClick={() => void certificates.fetchNextPage()}
                endLabel={`共 ${certificates.data?.pages[0]?.total ?? items.length} 张证书`}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
