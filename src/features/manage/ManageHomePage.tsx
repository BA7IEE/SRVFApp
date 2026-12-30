import { OwnReviewList } from './OwnReviews';
import { FilterBar } from './FilterBar';
import { activityGroup, ManagedActivityRow, progress } from './ManagedActivityRow';
import { isToday } from './management-task';
import { accessDenied, useManagementScope } from './managed-access';
import { useEffect, useMemo, useState, useRef, type MouseEvent } from 'react';
import { ManagementRefresh } from './ManagementRefresh';
import { useCapabilities } from '@/auth/session';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, FilePenLine, Plus, Search } from 'lucide-react';
import type { AppManagedActivityListItemDto } from '@/api/generated/app/types';
import { bj } from '@/lib/format';
import { useNow } from '@/lib/hooks';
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
} from '@/ui';
import { OutcomeReportSearch } from '@/features/outcomes/OutcomeReportSearch';
import { manageKeys, managedActivityQuery, useControlPlane, useManagedActivities, type TransferNotice } from './api';

import {
  MANAGED_ACTIVITY_FILTERS,
  managedActivityFilterSearch,
  readManagedActivityFilter,
  type ManagedActivityFilter,
} from './managed-activity-filter';

// 只在当前页面会话内记住最近一次列表，不把搜索内容写入链接或持久化。
type ListPosition = { key: string; term: string; y: number; linkId: string };

const GROUPS = ['今天', '待办报名', '结束后核对', '接下来的活动', '我的草稿', '已送审', '过往活动'];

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
      return false; // 本人申请单独分页，不从活动或负责人关系推断。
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

export default function ManageHomePage() {
  const capabilities = useCapabilities();
  const scope = useManagementScope();
  const [search] = useSearchParams();
  if (!capabilities?.managed.canViewManagedActivities && readManagedActivityFilter(search) === 'review')
    return <OwnReviewList key={scope.key} back="/me" />;
  if (!capabilities?.managed.canViewManagedActivities)
    return (
      <div className="space-y-2">
        <PageHeader title="管理活动" />
        <EmptyState
          title="暂时没有你负责的活动"
          description="要找活动或报名，请去「活动」。如果需要帮忙管报名或签到，请联系负责人把你加为协办。"
        />
        <ManagementRefresh />
        <div className="mx-4">
          <ButtonLink variant="secondary" block to="/activities">
            去看活动
          </ButtonLink>
        </div>
      </div>
    );
  return <ManagedList key={scope.key} canCreate={capabilities.activities.canInitiateActivity} />;
}
// 保留离开时的位置，只在原稿或焦点框被挡住时移动。超长行优先露出原入口。
function draftReturnY(link: HTMLElement, savedY: number) {
  const row = link.closest('article')?.getBoundingClientRect();
  if (!row?.height) return savedY;
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const nav = document.querySelector('nav[aria-label="主导航"]')?.getBoundingClientRect();
  const bottom = Math.min(top + (viewport?.height ?? window.innerHeight), nav?.height ? nav.top : window.innerHeight);
  if (bottom <= top) return savedY;

  const rect = link.getBoundingClientRect();
  const style = getComputedStyle(link);
  const outline = Math.max(0, (parseFloat(style.outlineWidth) || 0) + (parseFloat(style.outlineOffset) || 0));
  const start = Math.min(row.top, rect.top - outline);
  const end = Math.max(row.bottom, rect.bottom + outline);
  const fits = end - start <= bottom - top;
  const minY = window.scrollY + Math.ceil((fits ? end : rect.bottom + outline) - bottom);
  const maxY = window.scrollY + Math.floor((fits ? start : rect.top - outline) - top);
  return Math.min(maxY, Math.max(savedY, minY));
}

function ManagedList({ canCreate }: { canCreate: boolean }) {
  const scope = useManagementScope();
  const account = scope.key;
  const { key } = useLocation();
  const client = useQueryClient();
  const lastList = client.getQueryData<ListPosition>(manageKeys.listPosition(account));
  const saved = lastList?.key === key ? lastList : undefined;
  const [term, setTerm] = useState(saved?.term ?? '');
  const restore = useRef(saved);
  const remember = (event: MouseEvent<HTMLAnchorElement>) => {
    client.setQueryData<ListPosition>(manageKeys.listPosition(account), {
      key, term, y: window.scrollY, linkId: event.currentTarget.id,
    });
  };
  const [notice, setNotice] = useState(() => client.getQueryData<TransferNotice>(manageKeys.transferNotice(account)));
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!notice) return;
    client.removeQueries({ queryKey: manageKeys.transferNotice(account) });
    message.current?.focus({ preventScroll: true });
  }, [account, client, notice]);
  const [search, setSearch] = useSearchParams();
  const tab = readManagedActivityFilter(search);
  const listSearch = managedActivityFilterSearch(tab);
  const now = useNow(60_000);
  const reviewing = tab === 'review';
  const controlPlane = useControlPlane(canCreate);
  const needsClosure = tab === 'draft';
  const active = useManagedActivities(undefined, !reviewing);
  const archived = useManagedActivities('archived', tab === 'archived');
  const activeEntries = useMemo(() => flattenPages(active.data?.pages), [active.data]);
  // 已经完整载入时，共用普通列表和单场核对结果。否则直接按草稿分页，避免翻遍所有正式活动。
  const useDraftPages =
    needsClosure &&
    (active.hasNextPage ||
      active.isError ||
      activeEntries.some((row) => 'notice' in row && row.notice === 'more'));
  const drafts = useManagedActivities('draft', useDraftPages);
  const source = tab === 'archived' ? archived : useDraftPages ? drafts : active;
  const denied = accessDenied(source.error);
  const fresh = source.isFetchedAfterMount;
  const { refetch, isFetching, isSuccess } = source;
  useEffect(() => {
    if (!reviewing && !fresh && !isFetching && isSuccess) void refetch();
  }, [reviewing, fresh, isFetching, isSuccess, refetch]);
  const entries = useMemo(
    () => (fresh && !reviewing && !denied ? flattenPages(source.data?.pages) : []),
    [denied, fresh, reviewing, source.data],
  );
  const items = useMemo(() => {
    const byId = new Map(
      entries.flatMap((row) => ('item' in row ? [[row.item.activityId, row.item] as const] : [])),
    );
    return [...byId.values()];
  }, [entries]);
  const partial = entries.some((row) => 'notice' in row && row.notice === 'retry');
  const moreDrafts = entries.some((row) => 'notice' in row && row.notice === 'more');
  // 失权的首项被移除后不顺次探查下一场，避免自动补读退化为逐行请求。
  const lostAccess = entries.some((row) => 'notice' in row && row.notice === 'lost-access');
  // 列表契约没有地点。只补今天正在进行或即将开始的第一场，不随搜索逐场补读。
  const nextToday =
    !lostAccess && (tab === 'all' || tab === 'published')
      ? items
          .filter(
            (item) =>
              item.statusCode === 'published' &&
              isToday(item.startAt, item.endAt, now) &&
              Date.parse(item.endAt) >= now.getTime(),
          )
          .sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt))[0]
      : undefined;
  // 普通初稿没有负责人。只在进入草稿页时核对最近一份可编辑的稿件，搜索不会触发逐行读取。
  const recentDraft =
    !lostAccess && tab === 'draft'
      ? items.find(
          (item) =>
            item.statusCode === 'draft' &&
            item.relationship === 'initiator' &&
            !item.review &&
            item.nextAction === '提交发布审核',
        )
      : undefined;
  const details = useQueries({
    queries: items.map((item) => ({
      ...managedActivityQuery(item.activityId, scope),
      enabled: item.activityId === nextToday?.activityId || item.activityId === recentDraft?.activityId,
    })),
  });
  const rows = items.flatMap((item, index) => {
    const query = details[index];
    if (accessDenied(query.error)) return [];
    const detail = query.isError ? undefined : query.data;
    const status = progress(item, detail);
    return [{ item, query, detail, status, group: activityGroup(item, status, now) }];
  });
  const matches = rows.filter(({ item }) => item.title.toLowerCase().includes(term.trim().toLowerCase()));
  const filtered = matches.filter(({ item, status }) => inTab(tab, item, status, now));
  const groups = GROUPS.map((name) => {
    const group = filtered.filter((row) => row.group === name);
    if (name === '今天' || name === '接下来的活动') {
      group.sort((a, b) => {
        const ended = (item: AppManagedActivityListItemDto) => Number(Date.parse(item.endAt) < now.getTime());
        return ended(a.item) - ended(b.item) || Date.parse(a.item.startAt) - Date.parse(b.item.startAt);
      });
    }
    return { name, group };
  }).filter(({ group }) => group.length);
  // 地点或退回意见会改变行高。等这次补读完成再定位，用户已操作时不抢回滚动位置。
  const loadingDetails = details.some((query) => query.isFetching);
  useEffect(() => {
    if (restore.current == null) return;
    const cancel = () => {
      restore.current = undefined;
    };
    window.addEventListener('pointerdown', cancel);
    window.addEventListener('wheel', cancel);
    window.addEventListener('touchstart', cancel);
    window.addEventListener('keydown', cancel);
    if (tab === 'draft') window.addEventListener('focusin', cancel);
    const frame =
      !loadingDetails && fresh && !isFetching
        ? requestAnimationFrame(() => {
            const position = restore.current;
            if (!position) return;
            const link = document.getElementById(position.linkId);
            const fallback = document.querySelector<HTMLElement>('[aria-label="按状态筛选"] [aria-pressed="true"]');
            (link ?? fallback)?.focus({ preventScroll: true });
            const y = !link ? 0 : tab === 'draft' ? draftReturnY(link, position.y) : position.y;
            if (window.scrollY !== y) window.scrollTo(0, y);
            cancel();
          })
        : undefined;
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.removeEventListener('pointerdown', cancel);
      window.removeEventListener('wheel', cancel);
      window.removeEventListener('touchstart', cancel);
      window.removeEventListener('keydown', cancel);
      window.removeEventListener('focusin', cancel);
    };
  }, [fresh, isFetching, loadingDetails, tab]);
  const reviewCandidates = needsClosure ? matches.filter(({ item }) => item.statusCode === 'draft') : [];
  const failedDetails = (needsClosure ? reviewCandidates : filtered).filter(({ query }) => query.isError);
  const closurePending = reviewCandidates.some(({ query }) => query.isFetching);
  const unchecked = reviewCandidates.filter(
    ({ query, status }) => !status && query.isPending && !query.isFetching,
  );
  const closureIncomplete =
    partial ||
    moreDrafts ||
    unchecked.length > 0 ||
    closurePending ||
    (needsClosure && failedDetails.length > 0);
  const creationAvailability = controlPlane.data?.creationAvailability;
  const tabLabel = MANAGED_ACTIVITY_FILTERS.find((entry) => entry.value === tab)?.label ?? '';

  const header = (
      <div className="bg-surface">
        <PageHeader
          className="items-center! pt-[calc(0.5rem+var(--safe-top))]! pb-0! [&_h1]:text-xl"
          title="管理活动"
          actions={
            !canCreate ? null : creationAvailability === 'unavailable' ? (
              <Button
                size="sm"
                variant="ghost"
                disabled
                icon={<Plus size={17} strokeWidth={1.8} aria-hidden />}
              >
                新建活动
              </Button>
            ) : (
              <ButtonLink
                id="managed-create"
                to="/manage/activities/new"
                state={{ managementListId: 'new' }}
                variant="ghost"
                size="sm"
                className="pr-0! text-base! text-navy!"
                onClick={remember}
                icon={<Plus size={17} strokeWidth={1.8} aria-hidden />}
              >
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

        <FilterBar
          label="按状态筛选"
          options={MANAGED_ACTIVITY_FILTERS}
          value={tab}
          primary={['all', 'draft', 'review', 'published']}
          onChange={(value) => {
            setNotice(undefined);
            setSearch(managedActivityFilterSearch(value), { replace: true });
          }}
        >
          {rows.length > 0 && (
            <OutcomeReportSearch
              key={tab === 'archived' ? 'archived' : 'active'}
              account={scope.key}
              activities={rows.map(({ item }) => item)}
            />
          )}
        </FilterBar>
        {!reviewing && <div className="relative mx-4 py-2.5">
          <Search
            size={17}
            strokeWidth={1.8}
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-2"
            aria-hidden
          />
          <Input
            className="border-transparent bg-surface-2 pl-9 text-base"
            type="search"
            autoComplete="off"
            aria-label="搜索已加载的活动"
            placeholder="搜索已加载的活动"
            value={term}
            onChange={(e) => setTerm(e.target.value)}
          />
        </div>}
      </div>
  );

  if (reviewing) return <div>{header}<OwnReviewList /></div>;

  return (
    <div className="space-y-2">
      {header}
      {notice && (
        <p ref={message} tabIndex={-1} role="status" className="mx-4 rounded-control bg-surface px-3.5 py-3 text-sm font-medium text-ink">
          {notice === 'draft' ? (
            <strong>发起人已移交</strong>
          ) : notice === 'draft-unknown' ? (
            '未能确认移交结果，请先在我的草稿中核对。'
          ) : notice === 'unknown' ? (
            '移交结果尚未确认，请核对当前负责人后再操作。'
          ) : (
            <>
              <strong>负责人已移交</strong>
              <span className="ml-2 font-normal text-ink-2">
                {notice === 'left' ? '你已退出本场管理。' : '暂时无法核对你的管理权限，请刷新列表。'}
              </span>
            </>
          )}
        </p>
      )}

      {source.isPending || (!source.isError && !fresh) ? (
        <div className="space-y-4 px-4">
          <Card>
            <Skeleton className="h-4 w-28" />
            <Skeleton className="mt-2 h-12 w-24" />
          </Card>
          <SkeletonList rows={4} />
        </div>
      ) : source.isError && (!source.data || denied) ? (
        <ErrorState title="读不到你管理的活动" error={source.error} onRetry={() => void source.refetch()} />
      ) : tab === 'all' && rows.length === 0 && !source.hasNextPage && !closureIncomplete ? (
        <EmptyState
          icon={<CalendarDays size={24} strokeWidth={1.8} className="text-navy" aria-hidden />}
          title="还没有管理的活动"
          description={
            canCreate && creationAvailability !== 'unavailable'
              ? '新建活动后，草稿和送审进度都在这里。担任负责人或协办的活动也会显示。'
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

          {partial && (
            <div role="status" className="px-4 pt-3 text-sm text-ink-2">
              部分草稿暂时无法核对。
              <Button
                size="sm"
                variant="ghost"
                className="text-navy"
                loading={source.isFetching}
                onClick={() => void source.refetch()}
              >
                重新核对
              </Button>
            </div>
          )}
          {moreDrafts && !needsClosure && (
            <Button
              variant="ghost"
              size="sm"
              className="ml-1 text-navy"
              onClick={() => setSearch(managedActivityFilterSearch('draft'), { replace: true })}
            >
              去我的草稿继续查找
            </Button>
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
                {needsClosure ? '暂时读不到部分活动的最新审核进度。' : '部分活动详情暂不可用。'}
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
                icon={
                  term.trim() ? (
                    <Search size={22} strokeWidth={1.8} />
                  ) : (
                    <FilePenLine size={22} strokeWidth={1.8} />
                  )
                }
                title={
                  term.trim()
                    ? '没有匹配的活动'
                    : tab === 'draft'
                      ? '没有待编辑的草稿'
                      : `没有${tabLabel}的活动`
                }
                description={
                  term.trim()
                    ? '试试活动名称里的其他字。'
                    : tab === 'draft'
                      ? '保存后可以从这里接着写。已提交的活动在「已送审」里。'
                      : '换一个筛选看看。'
                }
                action={
                  term.trim() ? (
                    <Button variant="secondary" onClick={() => setTerm('')}>
                      清空搜索
                    </Button>
                  ) : undefined
                }
                className="py-10"
              />
            )
          ) : (
            <div className="space-y-4 px-4 pt-2">
              {groups.map(({ name, group }) => (
                <section key={name}>
                  {(!needsClosure || groups.length > 1) && (
                    <h2 className="mb-2 flex flex-wrap items-baseline gap-x-2 text-md font-semibold text-ink">
                      {name}
                      {name === '今天' && (
                        <span className="text-sm font-normal tabular text-ink-2">
                          {bj(now).format('M月D日  dddd')}
                        </span>
                      )}
                    </h2>
                  )}
                  <div className="divide-y divide-hairline rounded-card bg-surface">
                    {group.map(({ item, detail, query, status }) => (
                      <ManagedActivityRow
                        key={item.activityId}
                        item={item}
                        detail={detail}
                        failed={query.isError}
                        now={now}
                        remember={remember}
                        pending={query.isFetching}
                        listSearch={listSearch}
                        verify={
                          query.isPending &&
                          !query.isFetching &&
                          ((item.statusCode === 'draft' && !status) ||
                            ['terminated', 'completed'].includes(item.statusCode) ||
                            (item.statusCode === 'published' && Date.parse(item.endAt) < now.getTime()))
                            ? () => void query.refetch()
                            : undefined
                        }
                      />
                    ))}
                  </div>
                </section>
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
    </div>
  );
}
