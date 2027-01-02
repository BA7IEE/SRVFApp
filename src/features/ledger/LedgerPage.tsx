import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronRight, Filter, ScrollText } from 'lucide-react';
import type {
  AppParticipationLedgerEntryDto,
  AppParticipationTimeProofResponseDto,
} from '@/api/generated/app/types';
import { useMe } from '@/auth/session';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError } from '@/api/errors';
import { useLedgerHistory } from './useLedgerHistory';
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
      <p className="text-sm text-ink-2">这段时间还没有认定时长。活动结算入账后，分类时长会出现在这里。</p>
    );
  }
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
        <span className="text-sm text-ink-2">{segments.filter((segment) => segment.value !== 0).length} 个类别有记录</span>
        <button
          type="button"
          onClick={() => setTable((value) => !value)}
          className="min-h-11 px-1 text-sm font-medium text-navy"
        >
          {table ? '返回图表' : '表格视图'}
        </button>
      </div>
      {table ? (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-hairline text-left text-ink-2">
              <th className="py-2 font-normal">类别</th>
              <th className="py-2 text-right font-normal">时长（小时）</th>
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
  const amountClass = cn('text-md font-semibold', negative ? 'text-danger-ink' : 'text-ink');
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-11 w-full items-center gap-2 px-3 py-3 text-left active:bg-surface-2"
    >
      <div className="min-w-0 flex-1">
        <div className="font-medium wrap-anywhere text-ink">{title}</div>
        {entry.sessionName && <div className="mt-0.5 text-sm text-ink-2 wrap-anywhere">{entry.sessionName}</div>}
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <StatusBadge tone={toneOf(LEDGER_ENTRY_TYPE, entry.entryTypeCode)}>
            {labelOf(LEDGER_ENTRY_TYPE, entry.entryTypeCode)}
          </StatusBadge>
          <span className="sr-only">{entry.ledgerDate}</span>
        </div>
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
      <ChevronRight size={18} className="shrink-0 text-ink-3" aria-hidden />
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
            <p className="text-sm text-ink-2">
              这里保留每次入账和扣回的原值。当前服务时长以更正后的认定结果为准，培训、组织和不计分时长单独统计。
            </p>
          )}
          {current.entryTypeCode === 'service_credit' && (
            <div>
              <h3 className="text-md font-semibold text-ink">出勤时间</h3>
              {segments.length ? (
                <>
                  {segments.map((segment, index) => (
                    <KeyValue
                      key={index}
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
                  ))}
                  <p className="mt-2 text-sm text-ink-2">这里保留原来的出勤时段和明细。更正后的认定时长请查看「时长明细」。</p>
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
      description="按入账类型和记录日期查找，开始和结束当天都算。"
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
        <div className="grid gap-3">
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
  const me = useMe();
  const owner = JSON.stringify([me?.userId, me?.memberId]);
  const { key } = useLocation();
  return <LedgerView key={owner + key} owner={owner} visit={key} />;
}

interface ReadingPosition {
  filters: Filters;
  top: number;
}

function LedgerView({ owner, visit }: { owner: string; visit: string }) {
  const summary = useParticipationSummary();
  const yearStart = `${bj().year()}-01-01`;
  const today = todayBeijing();
  const proof = useTimeProof(yearStart, today);
  const titles = useActivityTitles();

  // 只在本人本次历史条目内恢复。随会话缓存清空，不把筛选和位置写到链接里。
  const queryClient = useQueryClient();
  const [position] = useState(() => queryClient.getQueryData<ReadingPosition>(['ledger', 'visit', owner, visit]));
  const [filters, setFilters] = useState<Filters>(position?.filters ?? NO_FILTERS);
  useEffect(() => {
    if (!position?.top) return;
    const frame = window.requestAnimationFrame(() => window.scrollTo(0, position.top));
    return () => window.cancelAnimationFrame(frame);
  }, [position]);
  useEffect(() => {
    let top = window.scrollY;
    const remember = () => { top = window.scrollY; };
    window.addEventListener('scroll', remember, { passive: true });
    return () => {
      window.removeEventListener('scroll', remember);
      if (queryClient.getQueryState(['ledger', 'entries', owner])) {
        queryClient.setQueryData(['ledger', 'visit', owner, visit], { filters, top });
      }
    };
  }, [filters, owner, visit, queryClient]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [selected, setSelected] = useState<AppParticipationLedgerEntryDto>();
  const filtering = filters.type !== '' || filters.from !== '' || filters.to !== '';
  const activeCount = [filters.type, filters.from, filters.to].filter(Boolean).length;

  const entries = useLedgerHistory(owner, filtering);
  const { hasMore, isFetchNextPageError, fetchNextPage } = entries;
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

  if (isApiError(entries.error) && (entries.error.isForbidden || entries.error.isUnauthorized)) {
    return (
      <div>
        <PageHeader title="时长与贡献明细" />
        <ErrorState title="暂时无法查看本人记录" error={entries.error} onRetry={() => void entries.refetch()} />
      </div>
    );
  }

  const totals = summary.data?.ledgerTotals;
  const committedHours = asNumber(summary.data?.totalServiceHours);
  const committedPoints = asNumber(totals?.committedContributionPoints) ?? 0;
  const inFlightHours = asNumber(totals?.inFlightServiceHours) ?? 0;
  const inFlightPoints = asNumber(totals?.inFlightContributionPoints) ?? 0;
  const entriesLoading = entries.isPending || (!entries.isError && !entries.incomplete &&
    (entries.isCatchingUp || (filtering && hasMore)));
  const checking = entries.reconciling || (entries.isFetching && !entries.isFetchingNextPage);
  const recovery = entries.incomplete || entries.isRefetchError ? (
    checking ? <p role="status" className="py-4 text-sm text-ink-2">正在重新核对明细…</p> : (
      <ErrorState title="记录还没核全" description="没有读取到完整结果，请重试。"
        className="py-5" onRetry={() => void entries.refetch()} />
    )
  ) : null;

  return (
    <div className="space-y-3">
      <PageHeader title="时长与贡献明细" className="pb-0" />

      <div className="px-4">
        <Card className="border-navy/20">
          {summary.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-12 w-44" />
              <Skeleton className="h-3 w-56" />
            </div>
          ) : summary.isError ? (
            <ErrorState
              title="时长汇总加载失败"
              error={summary.error}
              onRetry={() => void summary.refetch()}
              className="py-6"
            />
          ) : (
            <section aria-label="服务时长与贡献分">
              <dl className="grid grid-cols-2 gap-x-3 gap-y-3">
                <div>
                  <dt className="text-sm text-ink-2">已入账服务时长</dt>
                  <dd className="text-2xl font-semibold tabular wrap-anywhere text-navy">
                    {committedHours == null ? '—' : fmtDecimal(committedHours)} <span className="text-sm font-normal">小时</span>
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-2">已入账贡献分</dt>
                  <dd className="text-2xl font-semibold tabular wrap-anywhere text-navy">{fmtDecimal(committedPoints)}</dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-2">审核中时长</dt>
                  <dd className="text-md font-medium tabular wrap-anywhere">{fmtDecimal(inFlightHours)} 小时</dd>
                </div>
                <div>
                  <dt className="text-sm text-ink-2">审核中贡献分</dt>
                  <dd className="text-md font-medium tabular wrap-anywhere">{fmtDecimal(inFlightPoints)}</dd>
                </div>
              </dl>
              <p className="mt-2 border-t border-hairline pt-2 text-sm text-ink-2">
                {summary.data.activityCount} 场活动 · 按天统计 {summary.data.recordCount} 条（含更正）
              </p>
            </section>
          )}
        </Card>
      </div>

      <div className="px-4">
        <Card className="py-1">
          <details>
            <summary className="cursor-pointer py-3 font-medium text-navy">本年分类时长构成</summary>
            <p className="mb-2 text-sm text-ink-2">{yearStart} 至 {today}</p>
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
          </details>
          <div className="flex flex-wrap items-center justify-between gap-x-2 border-t border-hairline">
            <ButtonLink to="/ledger/proof" variant="ghost" className="px-0 text-navy" icon={<ScrollText size={17} />}>
              查看时长明细
            </ButtonLink>
            <Link to="/ledger/proof" className="inline-flex min-h-11 min-w-11 items-center text-sm text-navy">
              其他范围<ChevronRight size={15} />
            </Link>
          </div>
        </Card>
      </div>

      <Section
        title="明细记录"
        hint="按日期从新到旧，点开核对场次和变动。"
        action={
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11 px-2 text-navy"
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
            <button type="button" onClick={() => setFilters(NO_FILTERS)} className="min-h-11 px-1 font-medium text-navy">
              清除筛选
            </button>
          </div>
        )}
        {recovery}
        {!recovery && !entries.isError && !entries.isPending && (
          <p role="status" className="mb-2 text-sm text-ink-2">
            {checking ? '正在核对最新记录…' : entriesLoading ? '正在读取记录…' :
              filtering ? '已按所选条件筛选' : `已读取 ${entries.items.length} 条，共 ${entries.total} 条入账和扣回记录`}
          </p>
        )}
        {(recovery || checking) && !groups.length && !entries.isPending ? null :
          isFetchNextPageError && (entries.isCatchingUp || filtering) ? (
          <ErrorState title="明细记录加载失败" description="没有读取到完整结果，请重试。" error={entries.error} onRetry={() => void fetchNextPage()} />
        ) : entriesLoading ? (
          <SkeletonList rows={4} />
        ) : entries.isError && !isFetchNextPageError && !recovery ? (
          <ErrorState title="明细记录加载失败" error={entries.error} onRetry={() => void entries.refetch()} />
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
            <div className="space-y-3">
              {groups.map(([date, items]) => (
                <div key={date}>
                  <h3 className="mb-1.5 px-1 text-sm font-medium text-ink-2 tabular">{date}</h3>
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
            {recovery || checking ? null : isFetchNextPageError ? (
              <ErrorState title="更多明细记录加载失败" error={entries.error} onRetry={() => void fetchNextPage()} />
            ) : (
              <LoadMore
                loading={entries.isFetching}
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
