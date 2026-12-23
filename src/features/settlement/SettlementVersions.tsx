import { useState } from 'react';
import type { AppSettlementWorkbenchResponseDto } from '@/api/generated/app/types';
import { fmtDateTime, shortId } from '@/lib/format';
import { SETTLEMENT_VERSION_STATUS, labelOf, toneOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import {
  Button,
  Card,
  ErrorState,
  KeyValue,
  List,
  ListRow,
  Section,
  Sheet,
  SkeletonList,
  StatusBadge,
} from '@/ui';
import { useSettlementVersion } from './api';

type Props = Pick<
  AppSettlementWorkbenchResponseDto,
  'activityId' | 'draft' | 'submitted' | 'posted' | 'closure'
> & {
  refresh?: () => void;
  refreshing: boolean;
};

export function SettlementVersions({
  activityId,
  draft,
  submitted,
  posted,
  closure,
  refresh,
  refreshing,
}: Props) {
  const [versionId, setVersionId] = useState<string | null>(null);
  const version = useSettlementVersion(activityId, versionId ?? undefined, !!versionId);
  const pointers = [
    { key: 'draft', label: '草稿', pointer: draft },
    { key: 'submitted', label: '送审', pointer: submitted },
    { key: 'posted', label: '已入账', pointer: posted },
  ];

  return (
    <>
      <details>
        <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-medium text-navy">
          查看结算版本
        </summary>
        {refresh && (
          <Section>
            <Button variant="ghost" block loading={refreshing} onClick={refresh}>
              刷新结算状态
            </Button>
          </Section>
        )}
        <Section title="版本" hint="点开看这一版的封场凭证与差异">
          <List>
            {pointers.map(({ key, label, pointer }) =>
              pointer ? (
                <ListRow
                  key={key}
                  title={`${label} v${pointer.version}`}
                  subtitle={pointer.submittedAt ? `提交于 ${fmtDateTime(pointer.submittedAt)}` : '尚未提交'}
                  meta={
                    <StatusBadge tone={toneOf(SETTLEMENT_VERSION_STATUS, pointer.statusCode)}>
                      {labelOf(SETTLEMENT_VERSION_STATUS, pointer.statusCode)}
                    </StatusBadge>
                  }
                  onClick={() => setVersionId(pointer.id)}
                />
              ) : (
                <ListRow key={key} title={`${label} —`} subtitle="还没有这一版" className="cursor-default" />
              ),
            )}
            {closure && (
              <ListRow
                title={`关账第 ${closure.revision} 版`}
                subtitle={`${fmtDateTime(closure.closedAt)} · 批次 ${shortId(closure.postingBatchId)}`}
                meta={<StatusBadge tone="ok">已生效</StatusBadge>}
                className="cursor-default"
              />
            )}
          </List>
        </Section>
      </details>
      <Sheet
        open={!!versionId}
        onClose={() => setVersionId(null)}
        title={version.data ? `结算版本 v${version.data.version.version}` : '版本详情'}
        description={
          version.data ? labelOf(SETTLEMENT_VERSION_STATUS, version.data.version.statusCode) : undefined
        }
      >
        {version.isPending ? (
          <SkeletonList rows={4} />
        ) : version.isError ? (
          <ErrorState title="版本详情加载失败" error={version.error} onRetry={() => void version.refetch()} />
        ) : version.data ? (
          <div className="space-y-4">
            <Card className="bg-surface-2">
              <KeyValue
                items={[
                  {
                    label: '状态',
                    value: labelOf(SETTLEMENT_VERSION_STATUS, version.data.version.statusCode),
                  },
                  { label: '提交时间', value: fmtDateTime(version.data.version.submittedAt) },
                  {
                    label: '人数 / 人次 / 服务段',
                    value: `${version.data.version.personCount} / ${version.data.version.sessionParticipationCount} / ${version.data.version.serviceSegmentCount}`,
                  },
                  { label: '内容摘要', value: shortId(version.data.version.contentHash, 8, 6) },
                  {
                    label: '证据 / 人口 / 流程修订',
                    value: `${version.data.version.evidenceRevision} / ${version.data.version.populationRevision} / ${version.data.version.workflowRevision}`,
                  },
                  ...(version.data.version.returnReason
                    ? [{ label: '退回原因', value: asText(version.data.version.returnReason) ?? '—' }]
                    : []),
                  ...(version.data.diff.priorVersionId
                    ? [
                        {
                          label: '与上一版差异',
                          value: `新增 ${version.data.diff.addedItemCount} · 移除 ${version.data.diff.removedItemCount} · 变更 ${version.data.diff.changedItemCount}`,
                        },
                      ]
                    : []),
                ]}
              />
            </Card>
            <div>
              <h3 className="mb-2 text-sm font-medium text-ink-2">封场凭证</h3>
              <List>
                {version.data.sealRevisions.map((sealRevision) => (
                  <ListRow
                    key={sealRevision.id}
                    title={`第 ${sealRevision.sealRevision} 版`}
                    subtitle={`${fmtDateTime(sealRevision.sealedAt)} · 证据修订 ${sealRevision.evidenceRevision}`}
                    meta={
                      <StatusBadge
                        tone={['active', 'current'].includes(sealRevision.statusCode) ? 'ok' : 'neutral'}
                      >
                        {['active', 'current'].includes(sealRevision.statusCode) ? '当前' : '已替代'}
                      </StatusBadge>
                    }
                    className="cursor-default"
                  />
                ))}
              </List>
            </div>
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
