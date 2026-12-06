import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Filter, ScrollText } from 'lucide-react';
import type {
  AppParticipationLedgerEntryDto,
  AppParticipationTimeProofResponseDto,
} from '@/api/generated/app/types';
import { cn } from '@/lib/cn';
import { bj, fmtDecimal, todayBeijing } from '@/lib/format';
import {
  LEDGER_ENTRY_TYPE,
  SOURCE_CATEGORY,
  TIME_CATEGORY_COLOR,
  TIME_CATEGORY_ORDER,
  labelOf,
  toneOf,
} from '@/lib/labels';
import { asNumber } from '@/lib/nullable';
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  Field,
  HeroFigure,
  Input,
  List,
  LoadMore,
  PageHeader,
  Section,
  SegmentedBar,
  Select,
  Sheet,
  Skeleton,
  SkeletonList,
  Stat,
  StatusBadge,
  type BarSegment,
} from '@/ui';
import { useActivityTitles, useLedgerEntries, useParticipationSummary, useTimeProof } from './api';

const ENTRY_TYPES = [
  'service_credit',
  'contribution_credit',
  'service_reversal',
  'contribution_reversal',
] as const;
/** 图例顺序固定：四个分类在前，历史认定服务在最后；颜色跟着类别走。 */
const CATEGORY_KEYS = [...TIME_CATEGORY_ORDER, 'legacy_recognized_service'] as const;

interface Filters {
  type: string;
  from: string;
  to: string;
}

const NO_FILTERS: Filters = { type: '', from: '', to: '' };

/** 带符号的数值：冲销是负数，用真正的减号。 */
function signed(value: number): string {
  const text = fmtDecimal(Math.abs(value), 2);
  if (value > 0) return `+${text}`;
  if (value < 0) return `−${text}`;
  return text;
}

function categorySeconds(proof: AppParticipationTimeProofResponseDto): Record<string, number> {
  return {
    volunteer_service: proof.volunteerServiceSeconds,
    training: proof.trainingSeconds,
    organization: proof.organizationSeconds,
    non_creditable: proof.nonCreditableSeconds,
    legacy_recognized_service: proof.legacyRecognizedSeconds,
  };
}

function categorySegments(proof: AppParticipationTimeProofResponseDto): BarSegment[] {
  const seconds = categorySeconds(proof);
  return CATEGORY_KEYS.map((key) => ({
    key,
    label: labelOf(SOURCE_CATEGORY, key),
    value: seconds[key] / 3600,
    color: TIME_CATEGORY_COLOR[key],
  }));
}

function CategoryComposition({ proof }: { proof: AppParticipationTimeProofResponseDto }) {
  const [table, setTable] = useState(false);
  const segments = categorySegments(proof);
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  if (total <= 0) {
    return (
      <p className="text-sm text-ink-2">这段时间还没有认定时长。活动结算入账后，分类时长会出现在这里。</p>
    );
  }
  return (
    <div>
      <div className="mb-2 flex justify-end">
        <button
          type="button"
          onClick={() => setTable((value) => !value)}
          className="text-xs font-medium text-navy"
        >
          {table ? '返回图表' : '表格视图'}
        </button>
      </div>
      {table ? (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-hairline text-left text-ink-2">
              <th className="py-2 font-normal">类别</th>
              <th className="py-2 text-right font-normal">认定时长（小时）</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {segments.map((segment) => (
              <tr key={segment.key}>
                <td className="py-2 text-ink">{segment.label}</td>
                <td className="py-2 text-right text-ink tabular">{fmtDecimal(segment.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <SegmentedBar
          segments={segments}
          variant="tall"
          formatValue={(value) => `${fmtDecimal(value)} 小时`}
          ariaLabel="分类时长构成"
        />
      )}
    </div>
  );
}

function EntryRow({ entry, title }: { entry: AppParticipationLedgerEntryDto; title: string }) {
  const negative = entry.serviceHoursDelta < 0 || entry.creditedPointsDelta < 0;
  const amountClass = cn('text-md font-semibold', negative ? 'text-danger-ink' : 'text-ink');
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={toneOf(LEDGER_ENTRY_TYPE, entry.entryTypeCode)}>
            {labelOf(LEDGER_ENTRY_TYPE, entry.entryTypeCode)}
          </StatusBadge>
          <span className="text-sm text-ink-2 tabular">{entry.ledgerDate}</span>
        </div>
        <div className="mt-1 truncate text-base text-ink">{title}</div>
        {entry.cappedOutPointsDelta !== 0 && (
          <div className="mt-0.5 text-xs text-ink-3">
            另有 {fmtDecimal(entry.cappedOutPointsDelta)} 分因每日封顶未计入
          </div>
        )}
      </div>
      <div className="shrink-0 text-right tabular">
        {entry.serviceHoursDelta !== 0 && (
          <div className={amountClass}>{signed(entry.serviceHoursDelta)} 小时</div>
        )}
        {entry.creditedPointsDelta !== 0 && (
          <div className={amountClass}>{signed(entry.creditedPointsDelta)} 分</div>
        )}
      </div>
    </div>
  );
}

/** 只在打开时挂载：草稿初值来自当前筛选，关闭即丢弃。 */
function FilterSheet({
  filters,
  onApply,
  onClose,
}: {
  filters: Filters;
  onApply: (filters: Filters) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(filters);
  const invalid = draft.from !== '' && draft.to !== '' && draft.from > draft.to;
  const apply = () => {
    if (invalid) return;
    onApply(draft);
    onClose();
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title="筛选分录"
      description="筛选作用于全部已入账分录。"
      footer={
        <div className="flex gap-2">
          <Button variant="secondary" block onClick={() => setDraft(NO_FILTERS)}>
            重置
          </Button>
          <Button variant="primary" block onClick={apply} disabled={invalid}>
            应用筛选
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="分录类型" htmlFor="ledger-filter-type">
          <Select
            id="ledger-filter-type"
            value={draft.type}
            onChange={(event) => setDraft((value) => ({ ...value, type: event.target.value }))}
          >
            <option value="">全部类型</option>
            {ENTRY_TYPES.map((type) => (
              <option key={type} value={type}>
                {labelOf(LEDGER_ENTRY_TYPE, type)}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="起始账本日" htmlFor="ledger-filter-from">
            <Input
              id="ledger-filter-from"
              type="date"
              value={draft.from}
              onChange={(event) => setDraft((value) => ({ ...value, from: event.target.value }))}
            />
          </Field>
          <Field
            label="结束账本日"
            htmlFor="ledger-filter-to"
            error={invalid ? '起始日期不能晚于结束日期' : undefined}
          >
            <Input
              id="ledger-filter-to"
              type="date"
              value={draft.to}
              invalid={invalid}
              onChange={(event) => setDraft((value) => ({ ...value, to: event.target.value }))}
            />
          </Field>
        </div>
      </div>
    </Sheet>
  );
}

export default function LedgerPage() {
  const summary = useParticipationSummary();
  const yearStart = `${bj().year()}-01-01`;
  const today = todayBeijing();
  const proof = useTimeProof(yearStart, today);
  const entries = useLedgerEntries();
  const titles = useActivityTitles();

  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);
  const filtering = filters.type !== '' || filters.from !== '' || filters.to !== '';
  const activeCount = [filters.type, filters.from, filters.to].filter(Boolean).length;

  // 筛选要给出完整结果：有筛选时把还没翻到的分页都取回来。
  const { hasMore, isFetchingNextPage, fetchNextPage } = entries;
  useEffect(() => {
    if (filtering && hasMore && !isFetchingNextPage) void fetchNextPage();
  }, [filtering, hasMore, isFetchingNextPage, fetchNextPage]);

  const titleOf = useMemo(
    () => new Map((titles.data ?? []).map((item) => [item.activityId, item.activityTitle])),
    [titles.data],
  );
  const groups = useMemo(() => {
    const visible = entries.items
      .filter((entry) => !filters.type || entry.entryTypeCode === filters.type)
      .filter((entry) => !filters.from || entry.ledgerDate >= filters.from)
      .filter((entry) => !filters.to || entry.ledgerDate <= filters.to)
      .sort(
        (left, right) =>
          right.ledgerDate.localeCompare(left.ledgerDate) ||
          left.activityId.localeCompare(right.activityId) ||
          left.entryTypeCode.localeCompare(right.entryTypeCode) ||
          left.entryKey.localeCompare(right.entryKey),
      );
    const byDate = new Map<string, AppParticipationLedgerEntryDto[]>();
    for (const entry of visible) {
      const group = byDate.get(entry.ledgerDate);
      if (group) group.push(entry);
      else byDate.set(entry.ledgerDate, [entry]);
    }
    return [...byDate.entries()];
  }, [entries.items, filters]);

  const totals = summary.data?.ledgerTotals;
  const committedHours = asNumber(totals?.committedServiceHours) ?? 0;
  const committedPoints = asNumber(totals?.committedContributionPoints) ?? 0;
  const inFlightHours = asNumber(totals?.inFlightServiceHours) ?? 0;
  const inFlightPoints = asNumber(totals?.inFlightContributionPoints) ?? 0;
  const entriesLoading = entries.isPending || entries.isCatchingUp;

  return (
    <div className="space-y-6">
      <PageHeader title="参与账本" subtitle="已入账的服务时长与贡献分" />

      <div className="px-4">
        <Card>
          {summary.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-12 w-44" />
              <Skeleton className="h-3 w-56" />
            </div>
          ) : summary.isError ? (
            <ErrorState
              title="账本汇总加载失败"
              error={summary.error}
              onRetry={() => void summary.refetch()}
              className="py-6"
            />
          ) : (
            <>
              <HeroFigure
                label="已入账服务时长"
                value={fmtDecimal(committedHours)}
                unit="小时"
                caption={`来自 ${summary.data.activityCount} 场活动，共 ${summary.data.recordCount} 条服务记录`}
              />
              <div className="mt-4 grid grid-cols-3 gap-3 border-t border-hairline pt-4">
                <Stat label="贡献分" value={fmtDecimal(committedPoints)} />
                <Stat label="在途时长" value={fmtDecimal(inFlightHours)} unit="小时" hint="已送审待入账" />
                <Stat label="在途贡献分" value={fmtDecimal(inFlightPoints)} hint="已送审待入账" />
              </div>
            </>
          )}
        </Card>
      </div>

      <Section
        title="分类时长构成"
        hint={`本年（${yearStart} 至 ${today}）`}
        action={
          <Link to="/ledger/proof" className="inline-flex items-center gap-0.5 font-medium text-navy">
            其他范围
            <ChevronRight size={15} />
          </Link>
        }
      >
        <Card>
          {proof.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-7 w-full" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          ) : proof.isError ? (
            <ErrorState
              title="分类时长加载失败"
              error={proof.error}
              onRetry={() => void proof.refetch()}
              className="py-6"
            />
          ) : (
            <CategoryComposition proof={proof.data.pages[0]} />
          )}
        </Card>
      </Section>

      <Section
        title="分录"
        hint="按账本日倒序；冲销为负值"
        action={
          <Button
            variant="secondary"
            size="sm"
            icon={<Filter size={15} />}
            onClick={() => setFilterOpen(true)}
          >
            筛选{activeCount > 0 ? `（${activeCount}）` : ''}
          </Button>
        }
      >
        {filtering && (
          <div className="mb-2.5 flex flex-wrap items-center gap-2 text-sm text-ink-2">
            <span>
              {filters.type ? labelOf(LEDGER_ENTRY_TYPE, filters.type) : '全部类型'}
              {filters.from || filters.to ? ` · ${filters.from || '最早'} 至 ${filters.to || '最新'}` : ''}
            </span>
            <button type="button" onClick={() => setFilters(NO_FILTERS)} className="font-medium text-navy">
              清除筛选
            </button>
          </div>
        )}
        {entriesLoading ? (
          <SkeletonList rows={4} />
        ) : entries.isError ? (
          <ErrorState title="分录加载失败" error={entries.error} onRetry={() => void entries.refetch()} />
        ) : groups.length === 0 ? (
          <Card>
            {filtering ? (
              <EmptyState
                title="没有符合筛选条件的分录"
                description="换个类型或日期范围再试。"
                action={
                  <Button variant="secondary" size="sm" onClick={() => setFilters(NO_FILTERS)}>
                    清除筛选
                  </Button>
                }
                className="py-8"
              />
            ) : (
              <EmptyState
                icon={<ScrollText size={22} />}
                title="还没有已入账的分录"
                description="活动结算入账后，服务时长与贡献分会出现在这里。"
                action={
                  <ButtonLink to="/activities" variant="secondary" size="sm">
                    去看看活动
                  </ButtonLink>
                }
                className="py-8"
              />
            )}
          </Card>
        ) : (
          <>
            <div className="space-y-3">
              {groups.map(([date, items]) => (
                <div key={date}>
                  <h3 className="mb-1.5 px-1 text-xs font-medium text-ink-3 tabular">{date}</h3>
                  <List>
                    {items.map((entry) => (
                      <EntryRow
                        key={entry.entryKey}
                        entry={entry}
                        title={titleOf.get(entry.activityId) ?? `活动 ${entry.activityId}`}
                      />
                    ))}
                  </List>
                </div>
              ))}
            </div>
            {filtering && hasMore ? (
              <p className="py-4 text-center text-xs text-ink-3">正在加载其余分录以完成筛选</p>
            ) : (
              <LoadMore
                loading={isFetchingNextPage}
                hasMore={hasMore}
                onClick={() => void fetchNextPage()}
                endLabel={
                  filtering
                    ? `共 ${groups.reduce((sum, [, items]) => sum + items.length, 0)} 条符合条件的分录`
                    : '已显示全部已入账分录'
                }
              />
            )}
          </>
        )}
      </Section>

      <div className="px-4">
        <ButtonLink to="/ledger/proof" variant="secondary" block icon={<ScrollText size={17} />}>
          查看时长证明
        </ButtonLink>
      </div>

      {filterOpen && (
        <FilterSheet filters={filters} onApply={setFilters} onClose={() => setFilterOpen(false)} />
      )}
    </div>
  );
}
