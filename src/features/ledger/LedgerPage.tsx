import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Calendar, ChevronRight, Clock, Filter, ScrollText, Sparkles } from 'lucide-react';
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
import { useActivityDetail } from '@/features/activities/api';
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Input,
  KeyValue,
  List,
  LoadMore,
  PageHeader,
  Section,
  SegmentedBar,
  Select,
  Sheet,
  Skeleton,
  SkeletonList,
  StatusBadge,
  type BarSegment,
} from '@/ui';
import {
  useActivityTitles,
  useLedgerEntries,
  useLedgerEntry,
  useParticipationSummary,
  useTimeProof,
} from './api';

const ENTRY_TYPES = [
  'service_credit',
  'contribution_credit',
  'service_reversal',
  'contribution_reversal',
] as const;
/** 图例顺序固定：四个分类在前，常规认定服务在最后；颜色跟着类别走。 */
const CATEGORY_KEYS = [...TIME_CATEGORY_ORDER, 'legacy_recognized_service'] as const;

interface Filters {
  type: string;
  from: string;
  to: string;
}

const NO_FILTERS: Filters = { type: '', from: '', to: '' };

/** 带符号的数值：扣回是负数，用真正的减号。 */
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
      <p className="text-sm leading-relaxed text-ink-2">
        这段时间还没有认定时长。活动结算入账后，分类时长会出现在这里。
      </p>
    );
  }
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
        <span className="text-xs font-medium text-ink-2">
          {segments.filter((segment) => segment.value !== 0).length} 个类别有记录
        </span>
        <button
          type="button"
          onClick={() => setTable((value) => !value)}
          className="min-h-11 px-1 text-sm font-semibold text-navy"
        >
          {table ? '返回图表' : '表格视图'}
        </button>
      </div>
      {table ? (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-hairline text-left text-ink-2">
              <th className="py-2 font-medium">类别</th>
              <th className="py-2 text-right font-medium">时长（小时）</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {segments.map((segment) => (
              <tr key={segment.key}>
                <td className="py-2.5 text-ink">{segment.label}</td>
                <td className="py-2.5 text-right font-medium text-ink tabular">{fmtDecimal(segment.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <SegmentedBar
          segments={segments.filter((segment) => segment.value !== 0)}
          variant="tall"
          formatValue={(value) => `${fmtDecimal(value)} 小时`}
          ariaLabel="分类时长构成"
        />
      )}
    </div>
  );
}

function EntryRow({
  entry,
  title,
  onOpen,
}: {
  entry: AppParticipationLedgerEntryDto;
  title: string;
  onOpen: () => void;
}) {
  const pointsEntry = entry.entryTypeCode === 'contribution_credit' || entry.entryTypeCode === 'contribution_reversal';
  const negative = entry.serviceHoursDelta < 0 || entry.creditedPointsDelta < 0;
  const amountClass = cn('text-md font-bold', negative ? 'text-danger-ink' : 'text-ok-ink');
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-11 w-full items-center gap-3 px-4 py-3.5 text-left transition-colors active:bg-surface-2"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone={toneOf(LEDGER_ENTRY_TYPE, entry.entryTypeCode)}>
            {labelOf(LEDGER_ENTRY_TYPE, entry.entryTypeCode)}
          </StatusBadge>
        </div>
        <div className="mt-1.5 truncate text-base font-medium text-ink">{title}</div>
        {entry.cappedOutPointsDelta !== 0 && (
          <div className="mt-0.5 text-xs text-ink-3">
            {entry.cappedOutPointsDelta < 0
              ? `同步扣回原先因每日封顶未计入的 ${fmtDecimal(-entry.cappedOutPointsDelta)} 分`
              : `另有 ${fmtDecimal(entry.cappedOutPointsDelta)} 分因每日封顶未计入`}
          </div>
        )}
      </div>
      <div className="max-w-[45%] shrink-0 text-right tabular wrap-anywhere">
        {entry.serviceHoursDelta !== 0 && (
          <div className={amountClass}>{signed(entry.serviceHoursDelta)} 小时</div>
        )}
        {(pointsEntry || entry.creditedPointsDelta !== 0) && (
          <div className={amountClass}>{signed(entry.creditedPointsDelta)} 分</div>
        )}
      </div>
      <ChevronRight size={17} className="shrink-0 text-ink-3" aria-hidden />
    </button>
  );
}

function elapsedTime(start: string, end: string): string {
  const seconds = Math.floor((Date.parse(end) - Date.parse(start)) / 1000);
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

function EntryDetail({
  entry,
  title,
  onClose,
}: {
  entry: AppParticipationLedgerEntryDto;
  title: string;
  onClose: () => void;
}) {
  const detail = useLedgerEntry(entry.activityId, entry.entryKey);
  const activity = useActivityDetail(entry.activityId);
  const current = detail.data;
  const session = activity.data?.sessions.find((item) => item.id === entry.sessionId);
  const segments = current?.attendanceSegments ?? [];

  return (
    <Sheet open onClose={onClose} title="参与记录详情">
      {detail.isPending ? (
        <SkeletonList rows={4} />
      ) : detail.isError ? (
        <ErrorState title="参与记录加载失败" error={detail.error} onRetry={() => void detail.refetch()} />
      ) : current ? (
        <div className="space-y-4">
          <KeyValue
            items={[
              { label: '活动', value: current.activityTitle ?? activity.data?.title ?? title },
              { label: '场次', value: current.sessionName ?? session?.name ?? '场次名称暂不可用' },
              { label: '记录日期', value: current.ledgerDate },
              { label: '类型', value: labelOf(LEDGER_ENTRY_TYPE, current.entryTypeCode) },
              ...(current.entryTypeCode.startsWith('service_')
                ? [{ label: '本笔时长变动', value: `${signed(current.serviceHoursDelta)} 小时` }]
                : [{ label: '贡献分', value: `${fmtDecimal(current.creditedPointsDelta)} 分` }]),
            ]}
          />
          {current.entryTypeCode.startsWith('service_') && (
            <p className="rounded-control bg-surface-2 px-3 py-2.5 text-xs leading-relaxed text-ink-2">
              这里保留每次入账和扣回的原值。当前服务时长以更正后的认定结果为准，培训、组织和不计分时长单独统计。
            </p>
          )}
          {current.entryTypeCode === 'service_credit' && (
            <div>
              <h3 className="mb-1.5 text-sm font-semibold text-ink">出勤时间</h3>
              {segments.length ? (
                <>
                  {segments.map((segment, index) => (
                    <div key={index} className="mb-2 rounded-[14px] bg-surface-2/80 px-3.5 py-1 ring-1 ring-hairline">
                      <KeyValue
                        items={[
                          {
                            label: segment.closeKind === 'adjusted' ? '结算开始时间' : '签到时间',
                            value: bj(segment.checkInAt).format('YYYY-MM-DD HH:mm:ss'),
                          },
                          {
                            label:
                              segment.closeKind === 'adjusted'
                                ? '结算结束时间'
                                : segment.closeKind === 'early_departure_close'
                                  ? '提前结束'
                                  : '签退时间',
                            value: bj(segment.checkOutAt).format('YYYY-MM-DD HH:mm:ss'),
                          },
                          { label: '出勤间隔', value: elapsedTime(segment.checkInAt, segment.checkOutAt) },
                        ]}
                      />
                    </div>
                  ))}
                  <p className="mt-2 text-xs text-ink-2">这里保留原来的出勤时段和明细。更正后的认定时长请查看「时长明细」。</p>
                </>
              ) : (
                <p className="mt-2 text-sm text-ink-2">这笔工时暂无可核对的签到、签退时间。</p>
              )}
            </div>
          )}
          {activity.data && (
            <ButtonLink to={`/activities/${entry.activityId}`} variant="secondary" block>
              查看活动详情
            </ButtonLink>
          )}
        </div>
      ) : null}
    </Sheet>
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
      title="筛选明细记录"
      description="从所有已入账的记录中筛选。"
      footer={
        <div className="flex gap-2.5">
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
        <Field label="明细记录类型" htmlFor="ledger-filter-type">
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
          <Field label="开始日期" htmlFor="ledger-filter-from">
            <Input
              id="ledger-filter-from"
              type="date"
              value={draft.from}
              onChange={(event) => setDraft((value) => ({ ...value, from: event.target.value }))}
            />
          </Field>
          <Field
            label="结束日期"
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
  const [selected, setSelected] = useState<AppParticipationLedgerEntryDto>();
  const filtering = filters.type !== '' || filters.from !== '' || filters.to !== '';
  const activeCount = [filters.type, filters.from, filters.to].filter(Boolean).length;

  // 筛选要给出完整结果：有筛选时把还没翻到的分页都取回来。
  const { hasMore, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = entries;
  useEffect(() => {
    if (filtering && hasMore && !entries.isCatchingUp && !isFetchingNextPage && !isFetchNextPageError)
      void fetchNextPage();
  }, [filtering, hasMore, entries.isCatchingUp, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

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
  const committedHours = asNumber(summary.data?.totalServiceHours);
  const committedPoints = asNumber(totals?.committedContributionPoints) ?? 0;
  const inFlightHours = asNumber(totals?.inFlightServiceHours) ?? 0;
  const inFlightPoints = asNumber(totals?.inFlightContributionPoints) ?? 0;
  const entriesLoading =
    entries.isPending || (!isFetchNextPageError && (entries.isCatchingUp || (filtering && hasMore)));

  return (
    <div className="space-y-5 animate-rise">
      <PageHeader
        title="时长与贡献"
        className="pb-0"
        actions={
          <ButtonLink
            to="/ledger/proof"
            variant="secondary"
            size="sm"
            icon={<ScrollText size={15} className="text-navy" />}
            className="rounded-full px-3.5"
          >
            时长明细
          </ButtonLink>
        }
      />

      {/* 盾标深蓝官方时长汇总卡：清晰区分已入账与审核中 */}
      <div className="px-4">
        {summary.isPending ? (
          <Card>
            <div className="space-y-3">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-10 w-44" />
              <Skeleton className="h-14 w-full rounded-[12px]" />
            </div>
          </Card>
        ) : summary.isError ? (
          <Card>
            <ErrorState
              title="时长汇总加载失败"
              error={summary.error}
              onRetry={() => void summary.refetch()}
              className="py-6"
            />
          </Card>
        ) : (
          <Card variant="hero" className="relative overflow-hidden">
            <section aria-label="服务时长与贡献分">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="flex items-center gap-1.5 text-xs font-medium text-white/75">
                    <Sparkles size={13} aria-hidden className="text-[#f2d280]" />
                    <span>已入账服务时长</span>
                  </p>
                  <p className="mt-1.5 flex items-baseline gap-1 tabular wrap-anywhere">
                    <strong className="text-3xl font-bold tracking-tight text-white">
                      {committedHours == null ? '—' : fmtDecimal(committedHours)}
                    </strong>
                    <span className="text-sm font-medium text-white/80">小时</span>
                  </p>
                </div>
                <div>
                  <p className="text-xs font-medium text-white/75">已入账贡献分</p>
                  <p className="mt-1.5 flex items-baseline gap-1 tabular wrap-anywhere">
                    <strong className="text-3xl font-bold tracking-tight text-white">
                      {fmtDecimal(committedPoints)}
                    </strong>
                    <span className="text-sm font-medium text-white/80">分</span>
                  </p>
                </div>
              </div>

              <dl className="mt-4 grid grid-cols-2 divide-x divide-white/15 rounded-[14px] bg-white/10 py-2.5 backdrop-blur-xs">
                <div className="px-3">
                  <dt className="flex items-center gap-1 text-[11px] text-white/72">
                    <Clock size={12} aria-hidden />
                    <span>审核中时长</span>
                  </dt>
                  <dd className="mt-0.5 text-base font-semibold text-white tabular wrap-anywhere">
                    {fmtDecimal(inFlightHours)} 小时
                  </dd>
                </div>
                <div className="px-3">
                  <dt className="text-[11px] text-white/72">审核中贡献分</dt>
                  <dd className="mt-0.5 text-base font-semibold text-white tabular wrap-anywhere">
                    {fmtDecimal(inFlightPoints)}
                  </dd>
                </div>
              </dl>

              <p className="mt-3 text-xs text-white/75">
                来自 {summary.data.activityCount} 场活动 · 共 {summary.data.recordCount} 条按天汇总记录（含更正）
              </p>
            </section>
          </Card>
        )}
      </div>

      <Section
        title="分类时长构成"
        hint={`本年（${yearStart} 至 ${today}）`}
        action={
          <Link
            to="/ledger/proof"
            className="inline-flex min-h-11 min-w-11 items-center justify-end gap-0.5 font-medium text-navy"
          >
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
        title="明细记录"
        hint="含每次入账与扣回变动，点开可核对出勤时段。"
        action={
          <Button
            variant="secondary"
            size="sm"
            className={cn(
              'rounded-full px-3',
              activeCount > 0 && 'border-brand/35 bg-brand-tint/70 text-navy',
            )}
            icon={<Filter size={14} />}
            onClick={() => setFilterOpen(true)}
          >
            筛选{activeCount > 0 ? `（${activeCount}）` : ''}
          </Button>
        }
      >
        {filtering && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-control bg-brand-tint/55 px-3 py-1.5 text-sm text-navy">
            <span>
              {filters.type ? labelOf(LEDGER_ENTRY_TYPE, filters.type) : '全部类型'}
              {filters.from || filters.to ? ` · ${filters.from || '最早'} 至 ${filters.to || '最新'}` : ''}
            </span>
            <button type="button" onClick={() => setFilters(NO_FILTERS)} className="min-h-11 px-1 font-semibold">
              清除筛选
            </button>
          </div>
        )}
        {isFetchNextPageError && (entries.isCatchingUp || filtering) ? (
          <Card>
            <ErrorState
              title="明细记录加载失败"
              description="没有读取到完整结果，请重试。"
              error={entries.error}
              onRetry={() => void fetchNextPage()}
            />
          </Card>
        ) : entriesLoading ? (
          <SkeletonList rows={4} />
        ) : entries.isError && !isFetchNextPageError ? (
          <Card>
            <ErrorState title="明细记录加载失败" error={entries.error} onRetry={() => void entries.refetch()} />
          </Card>
        ) : groups.length === 0 ? (
          <Card>
            {filtering ? (
              <EmptyState
                title="没有符合筛选条件的明细记录"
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
                title="还没有已入账的明细记录"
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
            <div className="space-y-3.5">
              {groups.map(([date, items]) => (
                <div key={date}>
                  <h3 className="mb-1.5 flex items-center gap-1.5 px-1 text-xs font-semibold text-ink-2 tabular">
                    <Calendar size={13} aria-hidden className="text-ink-3" />
                    {date}
                  </h3>
                  <List>
                    {items.map((entry) => (
                      <EntryRow
                        key={entry.entryKey}
                        entry={entry}
                        title={entry.activityTitle ?? titleOf.get(entry.activityId) ?? '活动名称暂不可用'}
                        onOpen={() => setSelected(entry)}
                      />
                    ))}
                  </List>
                </div>
              ))}
            </div>
            {isFetchNextPageError ? (
              <ErrorState title="更多明细记录加载失败" error={entries.error} onRetry={() => void fetchNextPage()} />
            ) : filtering && hasMore ? (
              <p className="py-4 text-center text-xs text-ink-3">正在加载其余明细记录以完成筛选</p>
            ) : (
              <LoadMore
                loading={isFetchingNextPage}
                hasMore={hasMore}
                onClick={() => void fetchNextPage()}
                endLabel={
                  filtering
                    ? `共 ${groups.reduce((sum, [, items]) => sum + items.length, 0)} 条符合条件的明细记录`
                    : '已显示全部已入账的明细记录'
                }
              />
            )}
          </>
        )}
      </Section>

      {filterOpen && (
        <FilterSheet filters={filters} onApply={setFilters} onClose={() => setFilterOpen(false)} />
      )}
      {selected && (
        <EntryDetail
          entry={selected}
          title={selected.activityTitle ?? titleOf.get(selected.activityId) ?? '活动名称暂不可用'}
          onClose={() => setSelected(undefined)}
        />
      )}
    </div>
  );
}
