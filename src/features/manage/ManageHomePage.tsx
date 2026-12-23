import { ManagementRefresh } from './ManagementRefresh';
import { useCapabilities } from '@/auth/session';
import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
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
  Chip,
  EmptyState,
  ErrorState,
  HeroFigure,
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
      return item.statusCode === 'terminated' || item.statusCode === 'completed' || (ended && item.statusCode === 'published');
    case 'cancelled':
      return item.statusCode === 'cancelled';
  }
}

function ManagedActivityCard({
  item,
  detail,
  detailPending,
  listSearch,
}: {
  item: AppManagedActivityListItemDto;
  detail: AppManagedActivityDetailDto | undefined;
  detailPending: boolean;
  listSearch: string;
}) {
  const closureStatus = detail?.closure.status;
  const badge = closureStatus ? closureBadge(item.statusCode, closureStatus) : null;
  const waitlisted = detail?.counts.waitlistedRegistrations ?? 0;
  const nextAction = closureStatus === 'closed' && item.statusCode === 'published'
    ? '待完结，开放队员评价'
    : item.nextAction === '处理活动结算' ? '活动收尾' : item.nextAction;
  return (
    <Link
      to={{ pathname: `/manage/activities/${item.activityId}`, search: listSearch }}
      className="block rounded-card border border-hairline bg-surface p-3.5 transition-colors active:bg-surface-2"
    >
      {detail?.activity?.coverImageUrl && (
        <img
          src={detail.activity.coverImageUrl}
          alt=""
          loading="lazy"
          className="mb-3 aspect-[16/9] w-full rounded-control object-cover"
        />
      )}
      <div className="flex items-start justify-between gap-2">
        <h3 className="line-clamp-2 text-base font-medium leading-snug text-ink">{item.title}</h3>
        {(item.statusCode !== 'draft' || (closureStatus && closureStatus !== 'publish-review-pending')) && (
          <StatusBadge tone={toneOf(ACTIVITY_STATUS, item.statusCode)}>
            {labelOf(ACTIVITY_STATUS, item.statusCode)}
          </StatusBadge>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {(item.statusCode === 'published' || item.statusCode === 'draft') && (
          <PhaseBadge startAt={item.startAt} endAt={item.endAt} />
        )}
        {badge ? (
          closureStatus !== item.statusCode && (
            <StatusBadge tone={badge.tone}>
              {badge.label}
            </StatusBadge>
          )
        ) : detailPending ? (
          <Skeleton className="h-5 w-20" />
        ) : (
          <Tag>详情状态暂不可用</Tag>
        )}
        <Tag>{RELATIONSHIP[item.relationship]}</Tag>
      </div>
      <p className="mt-2 text-sm text-ink-2 tabular">{fmtRange(item.startAt, item.endAt)}</p>
      <div className="mt-3 flex items-center justify-between gap-3 border-t border-hairline pt-2.5">
        <span className="min-w-0 truncate text-sm text-ink-2">{nextAction ?? '暂无待办'}</span>
        <span className="shrink-0 text-sm text-ink-2">
          待审报名 <strong className="font-semibold text-ink tabular">{item.pendingRegistrations}</strong>
          {waitlisted > 0 && (
            <>
              {' · '}候补 <strong className="font-semibold text-ink tabular">{waitlisted}</strong>
            </>
          )}
        </span>
      </div>
      {item.staleDraft && closureStatus && closureStatus !== 'publish-review-pending' && (
        <p className="mt-2 text-sm text-warn-ink">长期未处理的草稿，可以在详情页归档</p>
      )}
    </Link>
  );
}

export default function ManageHomePage() {
  const capabilities = useCapabilities();
  if (!capabilities?.managed.canViewManagedActivities) return (
    <div className="space-y-5">
      <PageHeader title="活动管理" />
      <EmptyState title="暂时没有你负责的活动" description="要找活动或报名，请去「活动」。如果需要帮忙管报名或签到，请联系负责人把你加为协办。" />
      <ManagementRefresh />
      <div className="mx-4"><ButtonLink variant="secondary" block to="/activities">去看活动</ButtonLink></div>
    </div>
  );
  return <ManagedList canCreate={capabilities.activities.canInitiateActivity} />;
}
function ManagedList({canCreate}:{canCreate:boolean}) {
  const [search, setSearch] = useSearchParams();
  const tab = readManagedActivityFilter(search);
  const listSearch = managedActivityFilterSearch(tab);
  const now = useNow(60_000);
  const controlPlane = useControlPlane(canCreate);
  const active = useManagedActivities();
  const archived = useArchivedManagedActivities(tab === 'archived');
  const source = tab === 'archived' ? archived : active;
  const items = useMemo(() => flattenPages(source.data?.pages), [source.data]);

  // 列表项不带责任闭环状态与候补数：按活动读详情，同一活动在详情页复用同一份缓存。
  const details = useQueries({
    queries: items.map((item) => managedActivityQuery(item.activityId)),
  });
  const needsClosure = tab === 'draft' || tab === 'review';
  const rows = items.map((item, index) => ({
    item,
    query: details[index],
    detail: details[index].isError ? undefined : details[index].data,
  }));
  const filtered = rows.filter(({ item, detail }) => inTab(tab, item, detail?.closure.status, now));
  const reviewCandidates = needsClosure ? rows.filter(({ item }) => item.statusCode === 'draft') : [];
  const failedDetails = (needsClosure ? reviewCandidates : filtered).filter(({ query }) => query.isError);
  const closurePending = reviewCandidates.some(({ query }) => query.isPending);
  const closureIncomplete = closurePending || (needsClosure && failedDetails.length > 0);
  const creationAvailability = controlPlane.data?.creationAvailability;
  const tabLabel = MANAGED_ACTIVITY_FILTERS.find((entry) => entry.value === tab)?.label ?? '';

  return (
    <div className="space-y-5">
      <PageHeader
        title="活动管理"
        subtitle="我发起、负责或协办的活动"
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

      <div className="no-scrollbar flex gap-2 overflow-x-auto px-4" role="group" aria-label="按状态筛选">
        {MANAGED_ACTIVITY_FILTERS.map((entry) => (
          <Chip
            key={entry.value}
            selected={entry.value === tab}
            onClick={() => setSearch(managedActivityFilterSearch(entry.value), { replace: true })}
          >
            {entry.label}
          </Chip>
        ))}
      </div>

      <OutcomeReportSearch key={tab === 'archived' ? 'archived' : 'active'} activities={items} />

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
        <EmptyState title="还没有管理的活动" description={canCreate && creationAvailability !== "unavailable" ? "点右上角「新建活动」，或请负责人把你加为协办。想报名请去「活动」。" : "想报名请去「活动」。需要帮忙管理，请联系负责人把你加为协办。"} />
      ) : (
        <>
          {tab === 'all' && (
            <div className="px-4">
              <Card>
                <HeroFigure
                  label="我管理的活动"
                  value={active.data?.pages[0]?.total ?? items.length}
                  unit="场"
                  caption="按最近更新排序；已归档的活动在「已归档」里。"
                />
              </Card>
            </div>
          )}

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
              <EmptyState title={`没有${tabLabel}的活动`} description="换一个筛选看看。" className="py-8" />
            )
          ) : (
            <div className="space-y-2.5 px-4">
              {filtered.map(({ item, detail, query }) => (
                <ManagedActivityCard
                  key={item.activityId}
                  item={item}
                  detail={detail}
                  detailPending={query.isPending}
                  listSearch={listSearch}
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
          ) : (source.hasNextPage || source.isFetchingNextPage) && (
            <div className="px-4">
              <LoadMore
                loading={source.isFetchingNextPage}
                hasMore={source.hasNextPage}
                onClick={() => void source.fetchNextPage()}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
