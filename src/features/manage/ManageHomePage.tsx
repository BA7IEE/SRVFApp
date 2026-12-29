import { FilterBar } from './FilterBar';
import { EffectiveAction } from './EffectiveAction';
import { isToday, managementTask } from './management-task';
import { useEffect, useMemo, useState, useRef } from 'react';
import { ManagementRefresh } from './ManagementRefresh';
import { useCapabilities, useSession } from '@/auth/session';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { ChevronRight, Clock, Plus, RefreshCw, Search, X } from 'lucide-react';
import type { AppManagedActivityDetailDto, AppManagedActivityListItemDto } from '@/api/generated/app/types';
import { fmtRange } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { ACTIVITY_STATUS, closureBadge, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import { cn } from '@/lib/cn';
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  LoadMore,
  PageHeader,
  Skeleton,
  SkeletonList,
  StatusBadge,
  Tag,
} from '@/ui';
import { PhaseBadge } from '@/features/activities/components/ActivityCard';
import { OutcomeReportSearch } from '@/features/outcomes/OutcomeReportSearch';
import {
  managedActivityQuery,
  useArchivedManagedActivities,
  useControlPlane,
  useManagedActivities,
} from './api';

import {
  MANAGED_ACTIVITY_FILTERS,
  managedActivityFilterSearch,
  readManagedActivityFilter,
  type ManagedActivityFilter,
} from './managed-activity-filter';

// 只在当前页面会话内记住最近一次列表，不把搜索内容写入链接或持久化。
let lastList: { key: string; account: string; term: string; y: number } | undefined;

const RELATIONSHIP: Record<AppManagedActivityListItemDto['relationship'], string> = {
  initiator: '发起人',
  owner: '负责人',
  collaborator: '协办',
};

/**
 * 「已结束」按阶段判断：活动结束后在结算闭环前仍是 published，闭环并完结后才是 completed；
 * 提前终止的活动同样算已结束。已取消的活动归「已取消」。
 */
function inTab(
  tab: ManagedActivityFilter,
  item: AppManagedActivityListItemDto,
  closureStatus: string | undefined,
  now: Date,
): boolean {
  const ended = Date.parse(item.endAt) < now.getTime();
  switch (tab) {
    case 'all':
    case 'archived':
      return true;
    case 'draft':
      return item.statusCode === 'draft' && !!closureStatus && closureStatus !== 'publish-review-pending';
    case 'review':
      return item.statusCode === 'draft' && closureStatus === 'publish-review-pending';
    case 'published':
      return item.statusCode === 'published' && !ended;
    case 'ended':
      return (
        item.statusCode === 'terminated' ||
        item.statusCode === 'completed' ||
        (ended && item.statusCode === 'published')
      );
    case 'cancelled':
      return item.statusCode === 'cancelled';
  }
}

function ManagedActivityCard({
  item,
  detail,
  failed,
  detailPending,
  verify,
  now,
  remember,
  listSearch,
}: {
  item: AppManagedActivityListItemDto;
  detail: AppManagedActivityDetailDto | undefined;
  failed: boolean;
  detailPending: boolean;
  verify?: () => void;
  now: Date;
  remember: () => void;
  listSearch: string;
}) {
  const closureStatus = detail?.closure.status;
  const badge = closureStatus ? closureBadge(item.statusCode, closureStatus) : null;
  const waitlisted = detail?.counts.waitlistedRegistrations ?? 0;
  const task =
    managementTask(detail, now) ??
    (!detail && !detailPending && !failed && item.relationship === 'owner' && item.statusCode === 'published'
      ? Date.parse(item.startAt) <= now.getTime()
        ? {
            path: 'onsite?tab=proxy',
            label: Date.parse(item.endAt) < now.getTime() ? '核对考勤' : '现场考勤',
          }
        : { path: 'registrations', label: item.pendingRegistrations ? '审核报名' : '查看报名' }
      : null);
  const base = '/manage/activities/' + item.activityId;
  const state = { managementListId: item.activityId };
  const canSeeQueue = item.relationship === 'owner' || detail?.canReadRegistrations;
  const hasPending = (item.pendingRegistrations ?? 0) > 0;
  const liveToday = item.statusCode === 'published' && isToday(item.startAt, item.endAt, now);

  return (
    <article
      aria-label={item.title}
      className={cn(
        'overflow-hidden rounded-card border bg-surface shadow-card transition-colors',
        liveToday ? 'border-brand/30' : 'border-hairline',
      )}
    >
      <Link
        onClick={remember}
        to={{ pathname: base, search: listSearch }}
        state={state}
        className="block px-4 pt-3.5 pb-3 transition-colors active:bg-surface-2"
      >
        {/* 统一卡头规范：左侧稳定展示状态与收尾徽标，右侧固定展示本人职责 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {item.statusCode === 'published' ? (
              <PhaseBadge startAt={item.startAt} endAt={item.endAt} />
            ) : item.statusCode !== 'draft' || closureStatus !== 'publish-review-pending' ? (
              <StatusBadge tone={toneOf(ACTIVITY_STATUS, item.statusCode)}>
                {labelOf(ACTIVITY_STATUS, item.statusCode)}
              </StatusBadge>
            ) : null}
            {badge ? (
              closureStatus !== item.statusCode &&
              !(item.statusCode === 'terminated' && closureStatus === 'cancelled') && (
                <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
              )
            ) : detailPending ? (
              <Skeleton className="h-6 w-16 rounded-full" />
            ) : null}
          </div>
          <Tag>{RELATIONSHIP[item.relationship]}</Tag>
        </div>

        <h3 className="mt-2 break-words text-md font-bold leading-snug tracking-tight text-ink">
          {item.title}
        </h3>

        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-2">
          <span className="inline-flex items-center gap-1.5 tabular">
            <Clock size={13} aria-hidden className="shrink-0 text-ink-3" />
            {fmtRange(item.startAt, item.endAt)}
          </span>
          {detail?.counts?.sessions != null && (
            <span className="text-ink-3">· {detail.counts.sessions} 个场次</span>
          )}
        </div>

        {item.staleDraft && closureStatus && closureStatus !== 'publish-review-pending' && (
          <p className="mt-2 rounded-control bg-warn-tint px-2.5 py-1.5 text-xs font-medium text-warn-ink">
            长期未处理的草稿，可以在详情页归档
          </p>
        )}
      </Link>

      {/* 底部统一操作条：左待办队列，右规范操作入口 */}
      <div className="flex flex-wrap items-center gap-2 border-t border-hairline bg-surface-2/45 px-4 py-1.5 text-sm">
        <span className="min-w-0 break-words text-xs text-ink-2">
          {canSeeQueue ? (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2.5 py-1',
                hasPending ? 'bg-warn-tint font-semibold text-warn-ink' : 'text-ink-2',
              )}
            >
              待审报名 <strong className="tabular">{item.pendingRegistrations ?? '—'}</strong>
              {waitlisted > 0 && (
                <>
                  {' '}
                  · 候补 <strong className="tabular">{waitlisted}</strong>
                </>
              )}
            </span>
          ) : null}
        </span>

        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          {verify && (
            <Button
              variant="ghost"
              size="sm"
              className="min-w-11 px-2 text-xs text-ink-2"
              icon={<RefreshCw size={13} />}
              aria-label={`核对进度 · ${item.title}`}
              onClick={verify}
            >
              核对进度
            </Button>
          )}
          {(!verify || task) && (
            <Link
              className={cn(
                'inline-flex min-h-11 min-w-11 items-center justify-end gap-0.5 rounded-control px-2.5 text-sm font-semibold transition-colors active:bg-brand-tint',
                task ? 'text-navy' : 'text-ink-2',
              )}
              state={state}
              onClick={remember}
              to={task ? base + '/' + task.path : base + listSearch}
            >
              <span>
                {task?.label ??
                  (item.statusCode === 'draft' && item.relationship === 'initiator' && closureStatus === 'draft'
                    ? '继续编辑'
                    : '管理详情')}
              </span>
              <ChevronRight size={15} aria-hidden />
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}

export default function ManageHomePage() {
  const capabilities = useCapabilities();
  if (!capabilities?.managed.canViewManagedActivities)
    return (
      <div className="space-y-3 animate-rise">
        <PageHeader title="活动管理" />
        <div className="px-4">
          <Card>
            <EmptyState
              title="暂时没有你负责的活动"
              description="要找活动或报名，请去「活动」。如果需要帮忙管报名或签到，请联系负责人把你加为协办。"
              className="py-6"
            />
          </Card>
        </div>
        <EffectiveAction />
        <ManagementRefresh />
        <div className="mx-4">
          <ButtonLink variant="secondary" block to="/activities">
            去看活动
          </ButtonLink>
        </div>
      </div>
    );
  return <ManagedList canCreate={capabilities.activities.canInitiateActivity} />;
}

function ManagedList({ canCreate }: { canCreate: boolean }) {
  const account = useSession((x) => x.me?.userId ?? '');
  const { key } = useLocation();
  const saved = lastList?.key === key && lastList.account === account ? lastList : undefined;
  const [term, setTerm] = useState(saved?.term ?? '');
  const restore = useRef(saved?.y);
  const remember = () => {
    lastList = { key, term, account, y: window.scrollY };
  };
  const [search, setSearch] = useSearchParams();
  const tab = readManagedActivityFilter(search);
  const listSearch = managedActivityFilterSearch(tab);
  const now = useNow(60_000);
  const controlPlane = useControlPlane(canCreate);
  const active = useManagedActivities();
  const archived = useArchivedManagedActivities(tab === 'archived');
  const source = tab === 'archived' ? archived : active;
  const items = useMemo(() => flattenPages(source.data?.pages), [source.data]);

  // 列表不逐项请求详情。只在用户主动核对某一场时读取，复用已有缓存。
  const details = useQueries({
    queries: items.map((item) => ({ ...managedActivityQuery(item.activityId), enabled: false })),
  });
  const needsClosure = tab === 'draft' || tab === 'review';
  const rows = items.map((item, index) => ({
    item,
    query: details[index],
    detail: details[index].isError ? undefined : details[index].data,
  }));
  const filtered = rows
    .filter(
      ({ item, detail }) =>
        inTab(tab, item, detail?.closure.status, now) &&
        item.title.toLowerCase().includes(term.trim().toLowerCase()),
    )
    .sort(
      (x, y) =>
        Number(isToday(y.item.startAt, y.item.endAt, now)) -
        Number(isToday(x.item.startAt, x.item.endAt, now)),
    );
  useEffect(() => {
    if (restore.current == null || !filtered.length) return;
    const frame = requestAnimationFrame(() => {
      window.scrollTo(0, restore.current ?? 0);
      restore.current = undefined;
    });
    return () => cancelAnimationFrame(frame);
  }, [filtered.length]);
  const reviewCandidates = needsClosure ? rows.filter(({ item }) => item.statusCode === 'draft') : [];
  const failedDetails = (needsClosure ? reviewCandidates : filtered).filter(({ query }) => query.isError);
  const closurePending = reviewCandidates.some(({ query }) => query.isFetching);
  const unchecked = reviewCandidates.filter(({ query }) => query.isPending && !query.isFetching);
  const closureIncomplete =
    unchecked.length > 0 || closurePending || (needsClosure && failedDetails.length > 0);
  const creationAvailability = controlPlane.data?.creationAvailability;
  const tabLabel = MANAGED_ACTIVITY_FILTERS.find((entry) => entry.value === tab)?.label ?? '';

  return (
    <div className="space-y-3 animate-rise">
      <PageHeader
        title="活动管理"
        subtitle="我发起、负责或协办"
        actions={
          !canCreate ? null : creationAvailability === 'unavailable' ? (
            <Button size="sm" disabled icon={<Plus size={16} />} className="rounded-full px-3.5">
              新建活动
            </Button>
          ) : (
            <ButtonLink to="/manage/activities/new" size="sm" icon={<Plus size={16} />} className="rounded-full px-3.5">
              新建活动
            </ButtonLink>
          )
        }
      />

      {canCreate && controlPlane.data && creationAvailability !== 'enabled' && (
        <div
          role="status"
          className="mx-4 rounded-card border border-warn/25 bg-warn-tint px-3.5 py-3 text-sm text-warn-ink"
        >
          {creationAvailability === 'unavailable'
            ? '暂时不能新建活动。你仍可以管理已有的活动。'
            : '活动新建处于试点状态：只有试点范围内的组织可以新建，遇到「暂未开放」提示请联系管理员。'}
        </div>
      )}

      <div className="px-4">
        <div className="relative">
          <Search
            aria-hidden
            size={17}
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3"
          />
          <Input
            type="search"
            aria-label="搜索已加载的活动"
            placeholder="搜索活动名称（当前已加载）"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
            className="rounded-full bg-surface pr-10 pl-10 shadow-card [&::-webkit-search-cancel-button]:appearance-none"
          />
          {term && (
            <IconButton
              label="清除搜索"
              size="sm"
              onClick={() => setTerm('')}
              className="absolute top-1/2 right-1 -translate-y-1/2"
            >
              <X size={16} />
            </IconButton>
          )}
        </div>
      </div>

      <FilterBar
        label="按状态筛选"
        options={MANAGED_ACTIVITY_FILTERS}
        value={tab}
        primary={['all', 'draft', 'published', 'ended']}
        onChange={(value) => setSearch(managedActivityFilterSearch(value), { replace: true })}
      />

      {source.isPending ? (
        <div className="space-y-3 px-4">
          <Skeleton className="h-28 rounded-card" />
          <SkeletonList rows={4} />
        </div>
      ) : source.isError && !source.data ? (
        <div className="px-4">
          <Card>
            <ErrorState title="读不到你管理的活动" error={source.error} onRetry={() => void source.refetch()} />
          </Card>
        </div>
      ) : tab === 'all' && items.length === 0 && !source.hasNextPage ? (
        <div className="px-4">
          <Card>
            <EmptyState
              title="还没有管理的活动"
              description={
                canCreate && creationAvailability !== 'unavailable'
                  ? '点右上角「新建活动」，或请负责人把你加为协办。想报名请去「活动」。'
                  : '想报名请去「活动」。需要帮忙管理，请联系负责人把你加为协办。'
              }
            />
          </Card>
        </div>
      ) : (
        <>
          {source.isError && !source.isFetchNextPageError && (
            <div className="px-4">
              <Card>
                <ErrorState
                  title="活动列表暂未更新"
                  description="已显示的活动可以继续查看。"
                  error={source.error}
                  onRetry={() => void source.refetch()}
                />
              </Card>
            </div>
          )}

          {unchecked.length > 0 && (
            <div className="space-y-2 px-4">
              <p className="text-xs font-medium text-ink-2">以下草稿的审核状态待核对，尚未计入筛选：</p>
              <div className="divide-y divide-hairline overflow-hidden rounded-card border border-hairline bg-surface shadow-card">
                {unchecked.map(({ item, query }) => (
                  <button
                    type="button"
                    key={item.activityId}
                    aria-label={`核对进度 · ${item.title}`}
                    className="flex min-h-11 w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-sm transition-colors active:bg-surface-2"
                    onClick={() => void query.refetch()}
                  >
                    <span className="min-w-0 font-medium wrap-anywhere text-ink">{item.title}</span>
                    <span className="shrink-0 font-semibold text-navy">核对进度</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {failedDetails.length > 0 && (
            <div className="space-y-2 px-4" role="status">
              <p className="text-sm text-ink-2">
                {needsClosure ? '部分活动的审核状态暂不可用，未计入此筛选。' : '部分活动详情暂不可用。'}
              </p>
              <Button
                size="sm"
                variant="secondary"
                disabled={failedDetails.every(({ query }) => query.isFetching)}
                onClick={() => {
                  failedDetails.forEach(({ query }) => {
                    if (!query.isFetching) void query.refetch();
                  });
                }}
              >
                重试加载活动详情
              </Button>
            </div>
          )}

          {filtered.length === 0 && closurePending ? (
            <div className="px-4">
              <SkeletonList rows={2} />
            </div>
          ) : filtered.length === 0 ? (
            source.hasNextPage ? (
              <p className="px-4 text-sm text-ink-2">
                {closureIncomplete
                  ? '继续加载更多活动。'
                  : `已加载的活动里没有${tabLabel}的，继续加载更多看看。`}
              </p>
            ) : closureIncomplete ? null : (
              <div className="px-4">
                <Card>
                  <EmptyState
                    title={term.trim() ? '没有匹配的活动' : `没有${tabLabel}的活动`}
                    description="换一个筛选看看。"
                    className="py-8"
                  />
                </Card>
              </div>
            )
          ) : (
            <div className="space-y-3 px-4">
              {filtered.map(({ item, detail, query }) => (
                <ManagedActivityCard
                  key={item.activityId}
                  item={item}
                  detail={detail}
                  failed={query.isError}
                  now={now}
                  remember={remember}
                  detailPending={query.isFetching}
                  listSearch={listSearch}
                  verify={
                    query.isPending &&
                    !query.isFetching &&
                    (['draft', 'terminated', 'completed'].includes(item.statusCode) ||
                      (item.statusCode === 'published' && Date.parse(item.endAt) < now.getTime()))
                      ? () => void query.refetch()
                      : undefined
                  }
                />
              ))}
            </div>
          )}

          {source.isFetchNextPageError ? (
            <div className="space-y-2 px-4 pb-4" role="alert">
              <p className="text-sm text-ink-2">下一页活动暂未加载，已显示的活动可以继续查看。</p>
              <Button
                variant="secondary"
                size="sm"
                disabled={source.isFetchingNextPage}
                onClick={() => void source.fetchNextPage()}
              >
                重试加载更多
              </Button>
            </div>
          ) : (
            (source.hasNextPage || source.isFetchingNextPage) && (
              <div className="px-4">
                <LoadMore
                  loading={source.isFetchingNextPage}
                  hasMore={source.hasNextPage}
                  onClick={() => void source.fetchNextPage()}
                />
              </div>
            )
          )}
        </>
      )}
      {source.data && (
        <p className="px-4 text-center text-xs text-ink-3 tabular">
          {tab === 'archived' ? '已归档' : '我管理的活动'} · 共 {source.data.pages[0]?.total ?? '—'} 场
        </p>
      )}
      <EffectiveAction />
      <OutcomeReportSearch key={tab === 'archived' ? 'archived' : 'active'} activities={items} />
    </div>
  );
}
