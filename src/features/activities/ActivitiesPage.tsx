import { RegistrationStatusFilter } from './components/RegistrationStatusFilter';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CalendarX2, Search, SlidersHorizontal, Users, X } from 'lucide-react';
import { useDebouncedValue, useNow } from '@/lib/hooks';
import { asNumber, asText } from '@/lib/nullable';
import {
  ACTIVITY_TYPE_NAMES,
  ACTIVITY_TYPE_PARENT,
  ACTIVITY_TYPE_PARENT_OF,
  REGISTRATION_STATUS,
  activityStopLabel,
  labelOf,
  toneOf,
} from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import { cn } from '@/lib/cn';
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  LoadMore,
  PageHeader,
  Radio,
  Segmented,
  Sheet,
  Skeleton,
  StatusBadge,
} from '@/ui';
import { useAvailableActivities, useDirectoryActivities, useMyActivities } from './api';
import { ActivityCard } from './components/ActivityCard';
import { RegistrationDeadlineText } from './components/RegistrationDeadline';

type Tab = 'available' | 'mine' | 'all';

interface ActivityListItem {
  key: string;
  id: string;
  title: string;
  activityTypeCode: string;
  startAt: string;
  endAt: string;
  location: string;
  organizationName: string | null;
  coverImageUrl?: string | null;
  stopLabel?: string;
  registrationStatusCode?: string;
  feedbackPath?: string;
  capacity: number | null;
  deadline: string | null;
}

const TABS = [
  { value: 'available', label: '开放报名' },
  { value: 'mine', label: '我的' },
  { value: 'all', label: '全部' },
] as const;

const TYPE_GROUPS = Object.keys(ACTIVITY_TYPE_PARENT).map((parent) => ({
  parent,
  label: labelOf(ACTIVITY_TYPE_PARENT, parent),
  children: Object.entries(ACTIVITY_TYPE_PARENT_OF)
    .filter(([, parentCode]) => parentCode === parent)
    .map(([code]) => ({ code, label: labelOf(ACTIVITY_TYPE_NAMES, code) })),
}));

function CardSkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      {[0, 1, 2].map((index) => (
        <div key={index} className="rounded-card border border-hairline bg-surface p-4 shadow-card">
          <div className="flex gap-2">
            <Skeleton className="h-6 w-16 rounded-full" />
            <Skeleton className="h-6 w-20 rounded-full" />
          </div>
          <Skeleton className="mt-2.5 h-5 w-3/4" />
          <Skeleton className="mt-2.5 h-3.5 w-2/3" />
          <Skeleton className="mt-1.5 h-3.5 w-1/2" />
        </div>
      ))}
    </div>
  );
}

export default function ActivitiesPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((item) => item.value === params.get('tab'))?.value ?? 'available') as Tab;
  const q = params.get('q') ?? '';
  const type = params.get('type') ?? '';
  const date = params.get('date') ?? '';
  const status = params.get('status') ?? '';
  const [search, setSearch] = useState(q);
  const debounced = useDebouncedValue(search, 300);
  const [filterOpen, setFilterOpen] = useState(false);
  const now = useNow(1000);

  const update = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (!value) next.delete(key);
      else next.set(key, value);
    }
    setParams(next, { replace: true });
  };

  useEffect(() => {
    if (debounced !== q) update({ q: debounced || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const available = useAvailableActivities(tab === 'available');
  const directory = useDirectoryActivities(
    { q: q || undefined, type: type || undefined, date: date || undefined },
    tab === 'all',
  );
  const mine = useMyActivities(status || undefined, tab === 'mine');
  const active = tab === 'available' ? available : tab === 'mine' ? mine : directory;
  const partiallyFiltered = tab !== 'all' && !!(q.trim() || type);

  // 三个接口的 DTO 不同，统一成卡片需要的形状。
  const items = useMemo<ActivityListItem[]>(() => {
    const keyword = q.trim().toLowerCase();
    const matches = (item: { title: string; activityTypeCode: string }) =>
      (tab === 'all' || !type || item.activityTypeCode === type) &&
      (tab === 'all' || !keyword || item.title.toLowerCase().includes(keyword));
    if (tab === 'mine') {
      return flattenPages(mine.data?.pages)
        .filter(matches)
        .map((item) => ({
          key: item.myRegistrationId,
          id: item.activityId,
          title: item.title,
          activityTypeCode: item.activityTypeCode,
          startAt: item.startAt,
          endAt: item.endAt,
          location: item.location,
          organizationName: asText(item.organizationName),
          coverImageUrl: asText(item.coverImageUrl),
          stopLabel: activityStopLabel(item.statusCode),
          registrationStatusCode: item.myRegistrationStatusCode,
          ...(item.myRegistrationStatusCode === 'pass' && item.statusCode === 'completed'
            ? { feedbackPath: `/my/activities/${item.activityId}/feedback` }
            : {}),
          capacity: null,
          deadline: null,
        }));
    }
    if (tab === 'available') {
      // 「开放报名」「我的」两个接口没有筛选参数：类型与关键词只在已加载的数据里筛。
      return flattenPages(available.data?.pages)
        .filter(matches)
        .map((item) => ({
          key: item.id,
          id: item.id,
          title: item.title,
          activityTypeCode: item.activityTypeCode,
          startAt: item.startAt,
          endAt: item.endAt,
          location: item.location,
          organizationName: asText(item.organizationName),
          coverImageUrl: asText(item.coverImageUrl),
          capacity: asNumber(item.capacity),
          deadline: asText(item.registrationDeadline),
        }));
    }
    return flattenPages(directory.data?.pages).map((item) => ({
      key: item.id,
      id: item.id,
      title: item.title,
      activityTypeCode: item.activityTypeCode,
      startAt: item.startAt,
      endAt: item.endAt,
      location: item.location,
      organizationName: asText(item.organizationName),
      coverImageUrl: asText(item.coverImageUrl),
      capacity: null,
      deadline: null,
    }));
  }, [tab, type, q, mine.data, available.data, directory.data]);

  const filterCount = (type ? 1 : 0) + (date && tab === 'all' ? 1 : 0);
  const hasQuery = !!(q.trim() || type || (tab === 'all' && date) || (tab === 'mine' && status));
  const clearQuery = () => {
    setSearch('');
    update({
      q: undefined,
      type: undefined,
      ...(tab === 'all' && { date: undefined }),
      ...(tab === 'mine' && { status: undefined }),
    });
  };
  const emptyTitle = hasQuery
    ? '没有符合条件的活动'
    : tab === 'available'
      ? '暂时没有开放报名的活动'
      : tab === 'mine'
        ? '还没有报名记录'
        : '没有符合条件的活动';
  const emptyDescription = hasQuery
    ? '换个关键词或类型再试试。'
    : tab === 'mine'
      ? '去「开放报名」看看有什么活动。'
      : '有新活动发布后会出现在这里。';

  return (
    <div className="animate-rise">
      <PageHeader
        title="活动"
        actions={
          <Button
            variant="secondary"
            size="sm"
            aria-label="筛选"
            icon={<SlidersHorizontal size={16} className={filterCount > 0 ? 'text-brand' : 'text-ink-2'} />}
            onClick={() => setFilterOpen(true)}
            className={cn(
              'rounded-full px-3.5',
              filterCount > 0 && 'border-brand/35 bg-brand-tint/70 text-navy',
            )}
          >
            筛选
            {filterCount > 0 && (
              <span className="flex size-5 items-center justify-center rounded-full bg-brand text-[11px] font-bold text-white tabular">
                {filterCount}
              </span>
            )}
          </Button>
        }
      />

      <div className="space-y-3 px-4">
        <Segmented
          options={TABS}
          value={tab}
          onChange={(value) => update({ tab: value === 'available' ? undefined : value })}
          ariaLabel="活动列表视图"
        />

        <div className="relative">
          <Search
            aria-hidden
            size={17}
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3"
          />
          <Input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索活动名称"
            aria-label="搜索活动名称"
            className="rounded-full bg-surface pr-10 pl-10 shadow-card [&::-webkit-search-cancel-button]:appearance-none"
          />
          {search && (
            <IconButton
              label="清除搜索"
              size="sm"
              onClick={() => setSearch('')}
              className="absolute top-1/2 right-1 -translate-y-1/2"
            >
              <X size={16} />
            </IconButton>
          )}
        </div>

        {tab === 'mine' && (
          <RegistrationStatusFilter
            value={status}
            onChange={(next) => update({ status: next || undefined })}
          />
        )}

        {(type || (tab === 'all' && date)) && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {type && (
              <Button
                variant="secondary"
                size="sm"
                className="rounded-full border-brand/25 bg-brand-tint/60 px-3 text-navy"
                iconRight={<X size={14} />}
                aria-label="清除类型筛选"
                onClick={() => update({ type: undefined })}
              >
                {labelOf(ACTIVITY_TYPE_NAMES, type)}
              </Button>
            )}
            {tab === 'all' && date && (
              <Button
                variant="secondary"
                size="sm"
                className="rounded-full border-brand/25 bg-brand-tint/60 px-3 text-navy"
                iconRight={<X size={14} />}
                aria-label="清除日期筛选"
                onClick={() => update({ date: undefined })}
              >
                {date}
              </Button>
            )}
          </div>
        )}
      </div>

      <div className="mt-3.5 px-4">
        {active.isPending ? (
          <CardSkeleton />
        ) : active.isError && !active.data ? (
          <Card>
            <ErrorState error={active.error} onRetry={() => void active.refetch()} />
          </Card>
        ) : (
          <div
            className={cn(
              'space-y-3 transition-opacity',
              active.isFetching && !active.isFetchingNextPage && 'opacity-70',
            )}
          >
            {partiallyFiltered && active.hasNextPage && items.length > 0 && (
              <p className="rounded-control bg-surface-2 px-3 py-2 text-xs text-ink-2">
                当前仅筛选已加载的活动，可点击底部继续加载更多。
              </p>
            )}
            {items.length === 0 && (
              <Card>
                <EmptyState
                  icon={<CalendarX2 size={22} />}
                  action={
                    hasQuery && (
                      <Button variant="secondary" size="sm" onClick={clearQuery}>
                        清除查询条件
                      </Button>
                    )
                  }
                  title={partiallyFiltered && active.hasNextPage ? '已加载的活动中没有匹配项' : emptyTitle}
                  description={
                    partiallyFiltered && active.hasNextPage
                      ? '可以继续加载，查找更多活动。'
                      : emptyDescription
                  }
                />
              </Card>
            )}
            {items.map((item) => (
              <div
                key={item.key}
                className={
                  item.feedbackPath
                    ? 'overflow-hidden rounded-card border border-hairline bg-surface shadow-card'
                    : undefined
                }
              >
                <ActivityCard
                  className={item.feedbackPath ? 'rounded-none border-0 shadow-none' : undefined}
                  id={item.id}
                  title={item.title}
                  activityTypeCode={item.activityTypeCode}
                  startAt={item.startAt}
                  endAt={item.endAt}
                  location={item.location}
                  organizationName={item.organizationName}
                  coverImageUrl={item.coverImageUrl}
                  status={
                    item.stopLabel ? (
                      <StatusBadge tone="neutral">{item.stopLabel}</StatusBadge>
                    ) : item.registrationStatusCode ? (
                      <StatusBadge tone={toneOf(REGISTRATION_STATUS, item.registrationStatusCode)}>
                        {labelOf(REGISTRATION_STATUS, item.registrationStatusCode)}
                      </StatusBadge>
                    ) : undefined
                  }
                  footer={
                    item.stopLabel && item.registrationStatusCode ? (
                      <span className="text-xs text-ink-2">
                        原报名{labelOf(REGISTRATION_STATUS, item.registrationStatusCode)}
                      </span>
                    ) : tab === 'available' && (item.capacity !== null || item.deadline) ? (
                      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-ink-2">
                        {item.capacity !== null ? (
                          <span className="inline-flex items-center gap-1 font-medium text-ink">
                            <Users aria-hidden size={13} className="text-navy" />
                            名额 {item.capacity} 人
                          </span>
                        ) : null}
                        {item.deadline ? (
                          <RegistrationDeadlineText deadline={item.deadline} now={now} icon />
                        ) : null}
                      </div>
                    ) : undefined
                  }
                />
                {item.feedbackPath && (
                  <div className="flex items-center justify-between border-t border-hairline bg-surface-2/60 px-4 py-2">
                    <span className="text-xs text-ink-2">活动已完结，欢迎反馈体验</span>
                    <ButtonLink
                      to={item.feedbackPath}
                      state={{ activityListReturnTo: `/activities?${params.toString()}` }}
                      variant="secondary"
                      size="sm"
                    >
                      评价活动
                    </ButtonLink>
                  </div>
                )}
              </div>
            ))}
            {active.isFetchNextPageError ? (
              <div
                role="alert"
                className="rounded-card bg-warn-tint px-4 py-3 text-center text-sm text-warn-ink"
              >
                <p>更多活动加载失败，已加载的活动仍可查看。</p>
                <button
                  type="button"
                  disabled={active.isFetchingNextPage}
                  onClick={() => void active.fetchNextPage()}
                  className="mt-1 min-h-11 min-w-11 font-semibold underline disabled:opacity-50"
                >
                  {active.isFetchingNextPage ? '加载中' : '重试加载'}
                </button>
              </div>
            ) : (
              (items.length > 0 || active.hasNextPage) && (
                <LoadMore
                  loading={active.isFetchingNextPage}
                  hasMore={!!active.hasNextPage}
                  onClick={() => void active.fetchNextPage()}
                  endLabel={tab === 'all' ? '已显示全部活动' : '没有更多了'}
                />
              )
            )}
          </div>
        )}
      </div>

      <Sheet
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        title="筛选活动"
        description={tab === 'all' ? '搜索全部活动。' : '「开放报名」「我的」列表在已加载的数据里筛选。'}
        footer={
          <div className="flex gap-2.5">
            <Button variant="secondary" block onClick={() => update({ type: undefined, date: undefined })}>
              重置
            </Button>
            <Button variant="primary" block onClick={() => setFilterOpen(false)}>
              完成
            </Button>
          </div>
        }
      >
        <div className="space-y-5">
          <Field
            label="日期"
            hint={
              tab === 'all'
                ? '按北京时间筛选当天早上 8 点到次日早上 8 点期间的活动。'
                : '仅「全部」列表支持按日期筛选。'
            }
          >
            <Input
              type="date"
              value={date}
              disabled={tab !== 'all'}
              onChange={(event) => update({ date: event.target.value || undefined })}
            />
          </Field>

          <div className="space-y-3.5">
            <p className="text-sm font-semibold text-ink">活动类型</p>
            <Radio checked={!type} onChange={() => update({ type: undefined })} label="全部类型" />
            {TYPE_GROUPS.map((group) => (
              <div key={group.parent} className="space-y-2 rounded-[14px] bg-surface-2/70 p-3">
                <p className="text-xs font-semibold text-ink-2">{group.label}</p>
                <div className="space-y-2.5">
                  {group.children.map((child) => (
                    <Radio
                      key={child.code}
                      checked={type === child.code}
                      onChange={() => update({ type: child.code })}
                      label={child.label}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </Sheet>
    </div>
  );
}
