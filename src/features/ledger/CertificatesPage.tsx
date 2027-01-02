import { useState } from 'react';
import { Award } from 'lucide-react';
import type { AppMyCertificateDto } from '@/api/generated/app/types';
import { bj, fmtDate } from '@/lib/format';
import { CERT_STATUS, CERT_TYPE, labelOf, toneOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  List,
  LoadMore,
  Segmented,
  SkeletonList,
  StatusBadge,
  Tag,
  TopBar,
} from '@/ui';
import { useCertificates, type CertificateStatus } from './api';

const STATUS_OPTIONS: { value: CertificateStatus | ''; label: string }[] = [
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
  const expiredAt = asText(certificate.expiredAt);
  return (
    <div className="px-4 py-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold leading-snug text-ink wrap-anywhere">
            {certificate.standardName}
          </h3>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
            <span>{labelOf(CERT_TYPE, certificate.certCategoryCode)}</span>
            <span aria-hidden>·</span>
            <span className="wrap-anywhere">{certificate.issuingOrg}</span>
            {certificate.isInternal && <Tag>队内</Tag>}
          </p>
        </div>
        <StatusBadge tone={toneOf(CERT_STATUS, certificate.certStatusCode)}>
          {labelOf(CERT_STATUS, certificate.certStatusCode)}
        </StatusBadge>
      </div>

      <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
        <div className="min-w-0">
          <dt className="text-xs text-ink-3">证书编号</dt>
          <dd className="mt-0.5 font-medium text-ink tabular wrap-anywhere">{number ?? '未登记'}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-ink-3">发证日期</dt>
          <dd className="mt-0.5 font-medium text-ink tabular">{fmtDate(certificate.issuedAt)}</dd>
        </div>
        <div className="col-span-2 min-w-0">
          <dt className="text-xs text-ink-3">到期日期</dt>
          <dd className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-ink">
            <span className="tabular">{expiredAt ? fmtDate(expiredAt) : '长期有效'}</span>
            {hint && <span className={`text-sm font-medium ${hint.className}`}>{hint.text}</span>}
          </dd>
        </div>
      </dl>

      {note && (
        <div className="mt-2.5 flex gap-1.5 rounded-control bg-surface-2 px-3 py-2 text-sm">
          <span className="shrink-0 text-ink-3">核验意见</span>
          <span className="min-w-0 whitespace-pre-line text-ink-2 wrap-anywhere">{note}</span>
        </div>
      )}
    </div>
  );
}

export default function CertificatesPage() {
  const [status, setStatus] = useState<CertificateStatus | ''>('');
  const certificates = useCertificates(status);
  const items = certificates.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="animate-rise space-y-4 pb-6">
      <TopBar title="我的证书" back="/me" />

      <div className="px-4">
        <Segmented options={STATUS_OPTIONS} value={status} onChange={setStatus} ariaLabel="证书状态" />
      </div>

      <div className="px-4">
        {certificates.isPending ? (
          <SkeletonList rows={3} />
        ) : certificates.isError && !certificates.isFetchNextPageError ? (
          <Card>
            <ErrorState
              title="证书加载失败"
              error={certificates.error}
              onRetry={() => void certificates.refetch()}
            />
          </Card>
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
                action={
                  <Button variant="secondary" size="sm" onClick={() => setStatus('')}>
                    查看全部证书
                  </Button>
                }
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
                hasMore={!!certificates.hasNextPage}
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
