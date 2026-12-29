import { FilterBar } from './FilterBar';
import { EffectiveAction } from './EffectiveAction';
import { isToday, managementTask } from './management-task';
import { useEffect, useMemo, useState, useRef } from 'react';
import { ManagementRefresh } from './ManagementRefresh';
import { useCapabilities, useSession } from '@/auth/session';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import type { AppManagedActivityDetailDto, AppManagedActivityListItemDto } from '@/api/generated/app/types';
import { fmtRange } from '@/lib/format';
import { useNow } from '@/lib/hooks';
import { ACTIVITY_STATUS, closureBadge, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import {
  Button,
  ButtonLink,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadMore,
  PageHeader,
  Skeleton,
  SkeletonList,
  StatusBadge,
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
  return (
    <article aria-label={item.title} className="rounded-card border border-hairline bg-surface px-3.5">
      <Link
        onClick={remember}
        to={{ pathname: base, search: listSearch }}
        state={state}
        className="block pt-3 active:bg-surface-2"
      >
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 break-words text-md font-semibold leading-snug text-ink">{item.title}</h3>
          {item.statusCode !== 'published' &&
            (item.statusCode !== 'draft' ||
              (closureStatus && closureStatus !== 'publish-review-pending')) && (
              <StatusBadge tone={toneOf(ACTIVITY_STATUS, item.statusCode)}>
                {labelOf(ACTIVITY_STATUS, item.statusCode)}
              </StatusBadge>
            )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {item.statusCode === 'published' && <PhaseBadge startAt={item.startAt} endAt={item.endAt} />}
          {badge ? (
            closureStatus !== item.statusCode &&
            !(item.statusCode === 'terminated' && closureStatus === 'cancelled') && (
              <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
            )
          ) : detailPending ? (
            <Skeleton className="h-5 w-20" />
          ) : null}
          <span className="text-sm text-ink-2">{RELATIONSHIP[item.relationship]}</span>
          {detail?.counts?.sessions != null && (
            <span className="text-sm text-ink-2">· {detail.counts.sessions} 个场次</span>
          )}
        </div>
        <p className="mt-1 text-sm text-ink-2 tabular">{fmtRange(item.startAt, item.endAt)}</p>
        {item.staleDraft && closureStatus && closureStatus !== 'publish-review-pending' && (
          <p className="mt-2 text-sm text-warn-ink">长期未处理的草稿，可以在详情页归档</p>
        )}
      </Link>
      <div className="flex flex-wrap items-center gap-x-2 text-sm">
        <span className="min-w-0 break-words text-ink-2">
          {canSeeQueue ? (
            <>
              待审报名 <strong className={item.pendingRegistrations ? 'text-warn-ink' : undefined}>{item.pendingRegistrations ?? '—'}</strong>
              {waitlisted > 0 && <> · 候补 <strong>{waitlisted}</strong></>}
            </>
          ) : null}
        </span>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3">
          {verify && (
            <Button
              variant="ghost"
              size="sm"
              className="min-w-11 px-1 text-navy"
              aria-label={`核对进度 · ${item.title}`}
              onClick={verify}
            >
              核对进度
            </Button>
          )}
          {(!verify || task) && (
            <Link
              className="flex min-h-11 min-w-11 items-center justify-end font-medium text-navy"
              state={state}
              onClick={remember}
              to={task ? base + '/' + task.path : base + listSearch}
            >
              {task?.label ??
                (item.statusCode === 'draft' && item.relationship === 'initiator' && closureStatus === 'draft'
                  ? '继续编辑'
                  : '管理详情')}{' '}
              ›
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
      <div className="space-y-2">
        <PageHeader title="活动管理" />
        <EmptyState
          title="暂时没有你负责的活动"
          description="要找活动或报名，请去「活动」。如果需要帮忙管报名或签到，请联系负责人把你加为协办。"
        />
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
    <div className="space-y-2">
      <PageHeader
        title="活动管理"
        subtitle="我发起、负责或协办"
        actions={
          !canCreate ? null : creationAvailability === 'unavailable' ? (
            <Button size="sm" disabled icon={<Plus size={16} />}>
              新建活动
            </Button>
          ) : (
            <ButtonLink to="/manage/activities/new" size="sm" icon={<Plus size={16} />}>
              新建活动
            </ButtonLink>
          )
        }
      />

      {canCreate && controlPlane.data && creationAvailability !== 'enabled' && (
        <div
          role="status"
          className="mx-4 rounded-card border border-hairline bg-warn-tint px-3.5 py-3 text-sm text-warn-ink"
        >
          {creationAvailability === 'unavailable'
            ? '暂时不能新建活动。你仍可以管理已有的活动。'
            : '活动新建处于试点状态：只有试点范围内的组织可以新建，遇到「暂未开放」提示请联系管理员。'}
        </div>
      )}

      <div className="px-4">
        <Input
          type="search"
          aria-label="搜索已加载的活动"
          placeholder="搜索已加载的活动名称"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
      </div>
      <FilterBar
        label="按状态筛选"
        options={MANAGED_ACTIVITY_FILTERS}
        value={tab}
        primary={['all', 'draft', 'published', 'ended']}
        onChange={(value) => setSearch(managedActivityFilterSearch(value), { replace: true })}
      />

      {source.isPending ? (
        <div className="space-y-4 px-4">
          <Card>
            <Skeleton className="h-4 w-28" />
            <Skeleton className="mt-2 h-12 w-24" />
          </Card>
          <SkeletonList rows={4} />
        </div>
      ) : source.isError && !source.data ? (
        <ErrorState title="读不到你管理的活动" error={source.error} onRetry={() => void source.refetch()} />
      ) : tab === 'all' && items.length === 0 && !source.hasNextPage ? (
        <EmptyState
          title="还没有管理的活动"
          description={
            canCreate && creationAvailability !== 'unavailable'
              ? '点右上角「新建活动」，或请负责人把你加为协办。想报名请去「活动」。'
              : '想报名请去「活动」。需要帮忙管理，请联系负责人把你加为协办。'
          }
        />
      ) : (
        <>
          {source.isError && !source.isFetchNextPageError && (
            <div className="px-4">
              <ErrorState
                title="活动列表暂未更新"
                description="已显示的活动可以继续查看。"
                error={source.error}
                onRetry={() => void source.refetch()}
              />
            </div>
          )}

          {unchecked.length > 0 && (
            <div className="space-y-2 px-4">
              <p>以下草稿的审核状态待核对，尚未计入筛选。</p>
              <div className="divide-y divide-hairline rounded-card bg-surface">
                {unchecked.map(({ item, query }) => (
                  <button
                    type="button"
                    key={item.activityId}
                    aria-label={`核对进度 · ${item.title}`}
                    className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm active:bg-surface-2"
                    onClick={() => void query.refetch()}
                  >
                    <span className="min-w-0 wrap-anywhere text-ink">{item.title}</span>
                    <span className="shrink-0 font-medium text-navy">核对进度</span>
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
              <EmptyState
                title={term.trim() ? '没有匹配的活动' : `没有${tabLabel}的活动`}
                description="换一个筛选看看。"
                className="py-8"
              />
            )
          ) : (
            <div className="space-y-2.5 px-4">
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
        <p className="px-4 text-sm text-ink-2">
          {tab === 'archived' ? '已归档' : '我管理的活动'} · 共 {source.data.pages[0]?.total ?? '—'} 场
        </p>
      )}
      <EffectiveAction />
      <OutcomeReportSearch key={tab === 'archived' ? 'archived' : 'active'} activities={items} />
    </div>
  );
}
