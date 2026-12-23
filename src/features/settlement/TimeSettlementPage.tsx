import { useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { TimeSegments } from './TimeSegments';
import {
  fmtDateTime,
  fmtDecimal,
  fmtHoursFromSeconds,
  shortId,
} from '@/lib/format';
import { TIME_CATEGORY, TIME_CATEGORY_COLOR, TIME_CATEGORY_ORDER, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import { completeSnapshot, useReadRemainingPages } from './correction-snapshot';
import {
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  HeroFigure,
  KeyValue,
  List,
  ListRow,
  LoadMore,
  Section,
  SegmentedBar,
  Skeleton,
  SkeletonList,
  StatusBadge,
  Tabs,
  Tag,
  TopBar,
  type BarSegment,
} from '@/ui';
import {
  useCorrectionLedger,
  useSettlementItems,
  useTimeBucketSources,
  useTimeBuckets,
  useTimeLedger,
  useTimeSettlementWorkbench,
  useTimeShadow,
} from './api';
import {
  CORRECTION_ENTRY_TYPE,
  SETTLEMENT_RUN_STATUS,
  SHADOW_REASON,
  SHADOW_STATUS,
  TIME_BLOCKER,
  TIME_BLOCKER_NEXT,
  SEALED_OPEN_GUIDE,
  TIME_REVISION_KIND,
} from './dict';

type DetailTab = 'buckets' | 'sources' | 'ledger' | 'shadow' | 'corrections';

interface IdentityInfo {
  label: string;
  session: string;
}

function categorySegments(seconds: Record<string, number>): BarSegment[] {
  return TIME_CATEGORY_ORDER.map((key) => ({
    key,
    label: labelOf(TIME_CATEGORY, key),
    value: seconds[key] ?? 0,
    color: TIME_CATEGORY_COLOR[key],
  }));
}

/** 修订详情：分类记录、时长来源、时长账本、时长对照、更正账本。 */
function RevisionDetail({
  activityId,
  timeRevisionId,
  settlementVersionId,
  identityInfo,
}: {
  activityId: string;
  timeRevisionId: string;
  settlementVersionId: string;
  identityInfo: Map<string, IdentityInfo>;
}) {
  const [tab, setTab] = useState<DetailTab>('buckets');
  const buckets = useTimeBuckets(activityId, timeRevisionId, tab === 'buckets');
  const sources = useTimeBucketSources(activityId, timeRevisionId, tab === 'sources');
  const ledger = useTimeLedger(activityId, timeRevisionId, tab === 'ledger');
  const shadow = useTimeShadow(activityId, timeRevisionId, tab === 'shadow');
  const corrections = useCorrectionLedger(activityId, settlementVersionId, tab === 'corrections');

  const labelOfIdentity = (identityId: string) =>
    identityInfo.get(identityId)?.label ?? `身份 ${shortId(identityId, 6, 4)}`;
  const bucketRows = flattenPages(buckets.data?.pages);
  const sourceRows = flattenPages(sources.data?.pages);
  const ledgerRows = flattenPages(ledger.data?.pages);
  const shadowRows = flattenPages(shadow.data?.pages);
  const correctionRows = flattenPages(corrections.data?.pages);
  const ledgerReport = ledger.data?.pages[0]?.report;
  const shadowReport = shadow.data?.pages[0]?.report;
  const correctionReport = corrections.data?.pages[0]?.report;

  return (
    <div className="space-y-3">
      <Tabs<DetailTab>
        ariaLabel="修订明细"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'buckets', label: '分类记录' },
          { value: 'sources', label: '来源' },
          { value: 'ledger', label: '账本' },
          { value: 'shadow', label: '时长对照' },
          { value: 'corrections', label: '更正账本' },
        ]}
      />

      {tab === 'buckets' &&
        (buckets.isPending ? (
          <SkeletonList rows={4} />
        ) : buckets.isError ? (
          <Card>
            <ErrorState title="暂时看不到分类记录" error={buckets.error} onRetry={() => void buckets.refetch()} />
          </Card>
        ) : bucketRows.length === 0 ? (
          <Card>
            <EmptyState
              title="这次还没有分类记录"
              description="准备好时长后，每人每类各有一条记录。"
              className="py-8"
            />
          </Card>
        ) : (
          <>
            <List>
              {bucketRows.map((bucket) => (
                <ListRow
                  key={bucket.bucketId}
                  title={`${labelOfIdentity(bucket.participationIdentityId)} · ${labelOf(TIME_CATEGORY, bucket.categoryCode)}`}
                  subtitle={
                    bucket.emptyReasonCode
                      ? '没有有效服务段'
                      : `计算 ${fmtHoursFromSeconds(bucket.calculatedSeconds)} 小时 · 认定 ${fmtHoursFromSeconds(bucket.recognizedSeconds)} 小时`
                  }
                  meta={
                    <div className="flex flex-col items-end gap-1">
                      <span className="text-sm text-ink tabular">
                        {fmtHoursFromSeconds(bucket.recognizedSeconds)} 小时
                      </span>
                      {bucket.hasAdjustment && <Tag>已调整</Tag>}
                    </div>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={buckets.isFetchingNextPage}
              hasMore={buckets.hasNextPage}
              onClick={() => void buckets.fetchNextPage()}
              endLabel={`共 ${buckets.data?.pages[0]?.total ?? bucketRows.length} 条分类记录`}
            />
          </>
        ))}

      {tab === 'sources' &&
        (sources.isPending ? (
          <SkeletonList rows={4} />
        ) : sources.isError ? (
          <Card>
            <ErrorState title="暂时看不到时长来源" error={sources.error} onRetry={() => void sources.refetch()} />
          </Card>
        ) : sourceRows.length === 0 ? (
          <Card>
            <EmptyState
              title="这一版没有来源"
              description="确认每段服务后，可以查看它的原始时长。"
              className="py-8"
            />
          </Card>
        ) : (
          <>
            <List>
              {sourceRows.map((row) => (
                <ListRow
                  key={row.sourceId}
                  title={`服务段 ${shortId(row.sourceSegmentId, 8, 4)}`}
                  subtitle={`认定 ${shortId(row.allocationRevisionId, 8, 4)} · 第 ${row.sourceSegmentRevision} 版`}
                  meta={
                    <span className="text-sm text-ink tabular">
                      {fmtDecimal(Number(row.rawRecognizedMilliseconds) / 3_600_000)} 小时
                    </span>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={sources.isFetchingNextPage}
              hasMore={sources.hasNextPage}
              onClick={() => void sources.fetchNextPage()}
              endLabel={`共 ${sources.data?.pages[0]?.total ?? sourceRows.length} 条来源`}
            />
          </>
        ))}

      {tab === 'ledger' &&
        (ledger.isPending ? (
          <SkeletonList rows={4} />
        ) : ledger.isError ? (
          <Card>
            <ErrorState title="时长账本加载失败" error={ledger.error} onRetry={() => void ledger.refetch()} />
          </Card>
        ) : !ledgerReport ? (
          <Card>
            <EmptyState
              title="这一版还没有时长账本"
              description="入账后才会生成时长账本。"
              className="py-8"
            />
          </Card>
        ) : (
          <div className="space-y-3">
            <Card className="bg-surface-2">
              <KeyValue
                items={[
                  { label: '入账批次', value: shortId(ledgerReport.postingBatchId) },
                  { label: '清单', value: shortId(ledgerReport.manifestId) },
                  { label: '内容摘要', value: shortId(ledgerReport.contentHash, 8, 6) },
                  { label: '分录数', value: ledgerReport.entryCount },
                  {
                    label: '认定合计',
                    value: `${fmtDecimal(Number(ledgerReport.recognizedSecondsTotal) / 3600)} 小时`,
                  },
                ]}
              />
            </Card>
            <List>
              {ledgerRows.map((entry) => (
                <ListRow
                  key={entry.id}
                  title={`${labelOfIdentity(entry.participationIdentityId)} · ${labelOf(TIME_CATEGORY, entry.categoryCode)}`}
                  subtitle={`分录 ${shortId(entry.id, 10, 4)}`}
                  meta={
                    <span className="text-sm text-ink tabular">
                      {fmtHoursFromSeconds(entry.recognizedSeconds)} 小时
                    </span>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={ledger.isFetchingNextPage}
              hasMore={ledger.hasNextPage}
              onClick={() => void ledger.fetchNextPage()}
              endLabel={`共 ${ledgerReport.entryCount} 条分录`}
            />
          </div>
        ))}

      {tab === 'shadow' &&
        (shadow.isPending ? (
          <SkeletonList rows={4} />
        ) : shadow.isError ? (
          <Card>
            <ErrorState title="时长对照加载失败" error={shadow.error} onRetry={() => void shadow.refetch()} />
          </Card>
        ) : !shadowReport ? (
          <Card>
            <EmptyState
              title="没有时长对照报告"
              description="提交后可以逐人查看原认定时长与本次分类时长的差别。"
              className="py-8"
            />
          </Card>
        ) : (
          <div className="space-y-3">
            <Card className="bg-surface-2">
              <KeyValue
                items={[
                  { label: '一致', value: shadowReport.summary.matched },
                  { label: '有差异', value: shadowReport.summary.different },
                  { label: '不可比', value: shadowReport.summary.notComparable },
                  { label: '原认定记录校验码', value: shortId(shadowReport.legacyContentHash, 8, 6) },
                  { label: '本次记录校验码', value: shortId(shadowReport.draftContentHash, 8, 6) },
                ]}
              />
            </Card>
            <List>
              {shadowRows.map((item) => (
                <ListRow
                  key={item.participationIdentityId}
                  title={labelOfIdentity(item.participationIdentityId)}
                  subtitle={
                    item.reasons.length > 0
                      ? item.reasons.map((reason) => labelOf(SHADOW_REASON, reason)).join(' · ')
                      : `原认定 ${fmtHoursFromSeconds(item.legacyRecognizedSeconds)} 小时 · 本次分类 ${fmtHoursFromSeconds(
                          item.categories.reduce((sum, row) => sum + row.recognizedSeconds, 0),
                        )} 小时`
                  }
                  meta={
                    <StatusBadge tone={toneOf(SHADOW_STATUS, item.status)}>
                      {labelOf(SHADOW_STATUS, item.status)}
                    </StatusBadge>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={shadow.isFetchingNextPage}
              hasMore={shadow.hasNextPage}
              onClick={() => void shadow.fetchNextPage()}
              endLabel={`共 ${shadowReport.summary.total} 人`}
            />
          </div>
        ))}

      {tab === 'corrections' &&
        (corrections.isPending ? (
          <SkeletonList rows={3} />
        ) : corrections.isError ? (
          <Card>
            <ErrorState
              title="更正账本加载失败"
              description="这一版还没有更正账本，或者它不是已入账版本。"
              error={corrections.error}
              onRetry={() => void corrections.refetch()}
            />
          </Card>
        ) : !correctionReport ? (
          <Card>
            <EmptyState
              title="这一版没有更正账本"
              description="只有更正生效过的已入账版本才有更正账本。"
              className="py-8"
            />
          </Card>
        ) : (
          <div className="space-y-3">
            <Card className="bg-surface-2">
              <KeyValue
                items={[
                  { label: '更正清单', value: shortId(correctionReport.manifestId) },
                  {
                    label: '冲销合计',
                    value: `${fmtDecimal(Number(correctionReport.reversalSecondsTotal) / 3600)} 小时`,
                  },
                  {
                    label: '补记合计',
                    value: `${fmtDecimal(Number(correctionReport.replacementSecondsTotal) / 3600)} 小时`,
                  },
                  {
                    label: '净变化',
                    value: `${fmtDecimal(Number(correctionReport.netSecondsDelta) / 3600)} 小时`,
                  },
                ]}
              />
            </Card>
            <List>
              {correctionRows.map((entry) => (
                <ListRow
                  key={entry.id}
                  title={`${labelOfIdentity(entry.participationIdentityId)} · ${labelOf(TIME_CATEGORY, entry.categoryCode)}`}
                  subtitle={`${labelOf(CORRECTION_ENTRY_TYPE, entry.entryTypeCode)} · 根分录 ${shortId(entry.rootEntryId, 10, 4)}`}
                  meta={
                    <span
                      className={
                        entry.secondsDelta < 0
                          ? 'text-sm text-danger-ink tabular'
                          : 'text-sm text-ink tabular'
                      }
                    >
                      {entry.secondsDelta < 0 ? '−' : '+'}
                      {fmtDecimal(Math.abs(entry.secondsDelta) / 3600)} 小时
                    </span>
                  }
                  className="cursor-default"
                />
              ))}
            </List>
            <LoadMore
              loading={corrections.isFetchingNextPage}
              hasMore={corrections.hasNextPage}
              onClick={() => void corrections.fetchNextPage()}
              endLabel={`共 ${corrections.data?.pages[0]?.total ?? correctionRows.length} 条分录`}
            />
          </div>
        ))}
    </div>
  );
}

export default function TimeSettlementPage() {
  const { activityId = '' } = useParams<{ activityId: string }>();
  return <ActivityTimeSettlement key={activityId} activityId={activityId} />;
}

function ActivityTimeSettlement({ activityId }: { activityId: string }) {
  const workbench = useTimeSettlementWorkbench(activityId);
  const data = workbench.data;
  const run = data?.run;
  const draft = data?.draft ?? null;
  const latest = data?.latestRevision ?? null;
  const status = run?.statusCode ?? 'not_started';
  const blockers = data?.blockers ?? [];
  const submittedReadOnly = status !== 'drafting' && latest?.kindCode === 'submitted';
  // The draft guard also returns stale once a submission is read-only.
  const visibleBlockers =
    submittedReadOnly && draft?.sealCurrent
      ? blockers.filter((blocker) => blocker.code !== 'stale')
      : blockers;
  const itemsQuery = useSettlementItems(activityId, {});
  const identityInfo = useMemo(() => {
    const map = new Map<string, IdentityInfo>();
    for (const item of flattenPages(itemsQuery.data?.pages)) {
      map.set(item.identityId, { label: item.member.label, session: item.session.name });
    }
    return map;
  }, [itemsQuery.data]);

  const posted = run?.currentPostedVersionId;
  const corrected = submittedReadOnly && !!posted && posted !== latest?.settlementVersionId;
  const original = useTimeBuckets(activityId, latest?.timeRevisionId, !corrected);
  const current = useCorrectionLedger(activityId, posted, corrected);
  // 冲销与补记可在不同页。读取完整、同一版的补记后再汇总，不能混入首次送审的时长。
  useReadRemainingPages(current);
  const active = useMemo(() => {
    if (!corrected || !current.isSuccess || current.hasNextPage) return null;
    const report = completeSnapshot(current.data?.pages);
    if (!report || report.head.settlementVersionId !== posted ||
        current.data?.pages.some(p => p.report.settlementVersionId !== posted)) return null;
    const credits = report.rows.filter(row => row.entryTypeCode === 'credit');
    if (credits.length !== latest?.bucketCount ||
        new Set(credits.map(row => row.rootEntryId)).size !== credits.length ||
        credits.some(row => !Number.isSafeInteger(row.secondsDelta) || row.secondsDelta < 0) ||
        String(credits.reduce((sum,row) => sum + row.secondsDelta, 0)) !== report.head.replacementSecondsTotal) return null;
    return credits.map(row => ({participationIdentityId: row.participationIdentityId,
      categoryCode: row.categoryCode, recognizedSeconds: row.secondsDelta}));
  }, [corrected, current.isSuccess, current.hasNextPage, current.data, posted, latest?.bucketCount]);
  const bucketsQuery = corrected ? current : original;
  const buckets = useMemo(() => corrected ? active ?? [] : flattenPages(original.data?.pages),
    [corrected, active, original.data]);
  const bucketTotal = (corrected ? latest?.bucketCount : original.data?.pages[0]?.total) ?? latest?.bucketCount ?? 0;
  const canShowBucketTotal = bucketsQuery.isSuccess && !bucketsQuery.hasNextPage && buckets.length === bucketTotal;

  const byCategory = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const bucket of buckets)
      totals[bucket.categoryCode] = (totals[bucket.categoryCode] ?? 0) + bucket.recognizedSeconds;
    return totals;
  }, [buckets]);
  const byIdentity = useMemo(() => {
    const map = new Map<string, Record<string, number>>();
    for (const bucket of buckets) {
      const row = map.get(bucket.participationIdentityId) ?? {};
      row[bucket.categoryCode] = (row[bucket.categoryCode] ?? 0) + bucket.recognizedSeconds;
      map.set(bucket.participationIdentityId, row);
    }
    return [...map.entries()].sort((left, right) => {
      const sum = (row: Record<string, number>) =>
        Object.values(row).reduce((total, value) => total + value, 0);
      return sum(right[1]) - sum(left[1]);
    });
  }, [buckets]);
  const recognizedTotal = Object.values(byCategory).reduce((sum, value) => sum + value, 0);

  if (workbench.isPending) {
    return (
      <div className="space-y-6">
        <TopBar title="分类时长明细" back={`/manage/activities/${activityId}`} />
        <Section>
          <Card className="space-y-3">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-12 w-44" />
            <Skeleton className="h-3 w-2/3" />
          </Card>
        </Section>
        <Section title="服务时段">
          <SkeletonList rows={5} />
        </Section>
      </div>
    );
  }
  if (workbench.isError) {
    return (
      <div className="space-y-6">
        <TopBar title="分类时长明细" back={`/manage/activities/${activityId}`} />
        <Section>
          <Card>
            <ErrorState
              title="分类时长明细加载失败"
              error={workbench.error}
              onRetry={() => void workbench.refetch()}
            />
          </Card>
        </Section>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-8">
      <TopBar title="分类时长明细" back={`/manage/activities/${activityId}`} />

      <Section title="当前状态">
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={toneOf(SETTLEMENT_RUN_STATUS, status)} size="md">
              {labelOf(SETTLEMENT_RUN_STATUS, status)}
            </StatusBadge>
            {draft && (
              <Tag>
                {submittedReadOnly ? '送审依据' : '结算草稿'} v{draft.version}
              </Tag>
            )}
            {draft && !draft.sealCurrent && <Tag>封场凭证已过期</Tag>}
            {latest && <Tag>{`${labelOf(TIME_REVISION_KIND, latest.kindCode)} r${latest.revision}`}</Tag>}
          </div>
          <p className="text-sm text-ink-2">
            {corrected
              ? '更正已经入账。分类汇总按生效后的时长计算。'
              : submittedReadOnly
              ? '分类时长已随结算送审，可在活动收尾查看审核和入账进度。'
              : '这里仅供查看，核对和提交都在活动收尾页完成。'}
          </p>
          {data?.contributionProof?.recognizedPointsTotal != null && !data.contributionProof.pending && (
            <p className="text-sm text-ink">
              认定贡献分合计 {fmtDecimal(data.contributionProof.recognizedPointsTotal)} 分，入账时按日封顶。
            </p>
          )}
          {latest && buckets.length > 0 && (
            <HeroFigure
              label={canShowBucketTotal ? '已认定分类时长' : '已加载分类时长小计'}
              value={fmtHoursFromSeconds(recognizedTotal)}
              unit="小时"
              caption={`${corrected ? "更正已入账" : `修订 r${latest.revision}`} · ${canShowBucketTotal ? `${bucketTotal} 条分类记录` : `已加载 ${buckets.length} / ${bucketTotal} 条分类记录`} · ${latest.sourceCount} 条来源`}
            />
          )}

          {visibleBlockers.length > 0 && (
            <List>
              {visibleBlockers.map((blocker) => (
                // 指引要能完整显示（ListRow 的副标题只占一行，会把「下一步怎么做」截掉）。
                <div key={blocker.code} className="flex items-start justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0">
                    <p className="text-base font-medium text-ink">{labelOf(TIME_BLOCKER, blocker.code)}</p>
                    <p className="mt-0.5 text-sm text-ink-2">{blocker.code === 'open_segment' && draft?.evidenceSealId ? SEALED_OPEN_GUIDE : TIME_BLOCKER_NEXT[blocker.code]}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <StatusBadge tone={toneOf(TIME_BLOCKER, blocker.code)}>{blocker.count} 项</StatusBadge>
                    <ButtonLink variant="secondary" to={`/manage/activities/${activityId}/settlement${
                      blocker.code === 'pending_result' ? '#pending' :
                      ['allocation_required','invalid','policy_mixed'].includes(blocker.code) ? '#segments' : ''
                    }`}>去核对</ButtonLink>
                  </div>
                </div>
              ))}
            </List>
          )}

          <ButtonLink variant="secondary" block to={`/manage/activities/${activityId}/settlement`}>
            回到活动收尾
          </ButtonLink>
        </Card>
      </Section>

      {status === 'drafting' && draft?.sealCurrent && (
        <TimeSegments activityId={activityId} draft={draft} identityInfo={identityInfo} />
      )}

      <Section title="分类汇总" hint={corrected ? '按最新生效的更正汇总' : latest ? `修订 r${latest.revision} 的认定结果` : '准备后才有分类汇总'}>
        {!latest ? (
          <Card>
            <EmptyState
              title="还没有分类时长修订"
              description="收尾页计算完成后，这里会按人、按分类汇总。"
              className="py-8"
            />
          </Card>
        ) : bucketsQuery.isPending || (corrected && current.hasNextPage && !current.isError) ? (
          <SkeletonList rows={4} />
        ) : bucketsQuery.isError ? (
          <Card>
            <ErrorState
              title="分类汇总加载失败"
              error={bucketsQuery.error}
              onRetry={() => void bucketsQuery.refetch()}
            />
          </Card>
        ) : corrected && !active ? (
          <Card>
            <ErrorState title="更正账本与当前入账版本不一致" description="请重新核对后再查看分类汇总。"
              onRetry={() => { void workbench.refetch(); void current.refetch(); }} />
          </Card>
        ) : buckets.length === 0 ? (
          <Card>
            <EmptyState title="这次还没有分类记录" description="请到活动收尾页核对计算结果。" className="py-8" />
          </Card>
        ) : (
          <div className="space-y-3">
            <Card>
              <SegmentedBar
                segments={categorySegments(byCategory)}
                variant="tall"
                formatValue={(value) => `${fmtHoursFromSeconds(value)} 小时`}
                ariaLabel="分类时长构成"
              />
            </Card>
            <List>
              {byIdentity.map(([identityId, row]) => (
                <div key={identityId} className="px-4 py-3.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-base font-medium text-ink">
                      {identityInfo.get(identityId)?.label ?? `身份 ${shortId(identityId, 6, 4)}`}
                    </span>
                    <span className="shrink-0 text-sm text-ink tabular">
                      {fmtDecimal(Object.values(row).reduce((sum, value) => sum + value, 0) / 3600)} 小时
                    </span>
                  </div>
                  <SegmentedBar
                    className="mt-2"
                    segments={categorySegments(row)}
                    formatValue={(value) => `${fmtHoursFromSeconds(value)} 小时`}
                    ariaLabel={`${identityInfo.get(identityId)?.label ?? identityId} 的分类时长`}
                  />
                </div>
              ))}
            </List>
            <LoadMore loading={bucketsQuery.isFetchingNextPage} hasMore={bucketsQuery.hasNextPage}
              onClick={() => void bucketsQuery.fetchNextPage()} endLabel={`共 ${bucketTotal} 条分类记录`} />
          </div>
        )}
      </Section>

      {latest && (
        <Section title={corrected ? '原始修订与更正账本' : '修订明细'} hint={`修订 r${latest.revision} · ${fmtDateTime(latest.createdAt)}`}>
          {corrected && <p className="text-sm text-ink-2">原始记录用于追溯。当前认定时长请看分类汇总和更正账本。</p>}
          <RevisionDetail
            activityId={activityId}
            timeRevisionId={latest.timeRevisionId}
            settlementVersionId={corrected ? posted : latest.settlementVersionId}
            identityInfo={identityInfo}
          />
        </Section>
      )}

      <div className="space-y-2 px-4">
        <p className="text-sm text-ink-2">
          队员会看到志愿服务、培训、组织和不计分四类时长。入账后如需修改，请走时长更正。
        </p>
        <ButtonLink to={`/manage/activities/${activityId}/time-corrections`} variant="secondary" size="sm" block>
          时长更正
        </ButtonLink>
      </div>
    </div>
  );
}
