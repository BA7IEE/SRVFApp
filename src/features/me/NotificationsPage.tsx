import { useEffect, useMemo, useState } from 'react';
import { Bell } from 'lucide-react';
import type { NotificationReadListItemDto } from '@/api/generated/app/types';
import { useUnreadCount } from '@/app/AppLayout';
import { cn } from '@/lib/cn';
import { fmtRelative } from '@/lib/format';
import { NOTIFICATION_TYPE, labelOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  List,
  ListRow,
  LoadMore,
  Segmented,
  Skeleton,
  SkeletonList,
  Tag,
  TopBar,
  toast,
} from '@/ui';
import {
  canRequestWechatSubscribe,
  requestWechatSubscribe,
  useAckSubscriptions,
  useNotifications,
  useSubscriptionStatus,
  wechatTemplates,
} from './feed-api';

function SubscriptionCard() {
  const templates = useMemo(() => wechatTemplates(), []);
  const templateIds = useMemo(() => templates.map((template) => template.templateId), [templates]);
  const status = useSubscriptionStatus(templateIds);
  const ack = useAckSubscriptions();
  const supported = canRequestWechatSubscribe();
  const [requesting, setRequesting] = useState(false);

  const authorize = async () => {
    setRequesting(true);
    try {
      const accepted = await requestWechatSubscribe(templateIds);
      if (accepted.length === 0) toast.error('没有获得授权', '需要在微信的授权弹窗里选择「允许」');
      else ack.mutate(accepted);
    } catch {
      toast.error('订阅授权失败', '请在微信内打开本页后重试');
    } finally {
      setRequesting(false);
    }
  };

  return (
    <Card>
      <h2 className="text-md font-semibold text-ink">微信订阅提醒</h2>
      {templates.length === 0 ? (
        <p className="mt-1 text-sm text-ink-2">微信订阅提醒暂未开通，站内通知不受影响。</p>
      ) : status.isPending ? (
        <div className="mt-2 space-y-2">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : status.isError ? (
        <div className="mt-1">
          <p className="text-sm text-ink-2">订阅状态读取失败。</p>
          <Button variant="ghost" size="sm" className="mt-1 -ml-3" onClick={() => void status.refetch()}>
            重新读取
          </Button>
        </div>
      ) : (
        <>
          <ul className="mt-2 divide-y divide-hairline">
            {templates.map((template) => {
              const count =
                status.data.quotas.find((quota) => quota.templateId === template.templateId)
                  ?.availableCount ?? 0;
              return (
                <li
                  key={template.templateId}
                  className="flex items-center justify-between gap-3 py-2 text-sm"
                >
                  <span className="min-w-0 truncate text-ink-2">{template.label}</span>
                  <span className={cn('shrink-0 tabular', count === 0 ? 'text-warn-ink' : 'text-ink')}>
                    {count === 0 ? '次数已用完' : `剩余 ${count} 次`}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-sm text-ink-2">
            {supported
              ? '每次授权补充一次可发送次数，次数用完后需要重新授权。'
              : '在微信内打开本页，才能补充订阅授权。'}
          </p>
          {supported && (
            <Button
              variant="secondary"
              size="sm"
              className="mt-3"
              loading={requesting || ack.isPending}
              onClick={() => void authorize()}
            >
              补充授权
            </Button>
          )}
        </>
      )}
    </Card>
  );
}

function NotificationRow({ item }: { item: NotificationReadListItemDto }) {
  return (
    <ListRow
      to={`/notifications/${item.id}`}
      className={cn(!item.read && 'bg-brand-tint/25')}
      leading={
        <span
          aria-hidden
          className={cn(
            'size-2.5 rounded-full',
            item.read ? 'border border-hairline-strong bg-transparent' : 'bg-danger ring-4 ring-danger-tint',
          )}
        />
      }
      title={
        <>
          {!item.read && <span className="sr-only">未读：</span>}
          <span className={cn(item.read ? 'font-normal text-ink-2' : 'font-semibold text-ink')}>{item.title}</span>
        </>
      }
      subtitle={
        <span className="mt-1 flex flex-wrap items-center gap-1.5">
          <Tag>{labelOf(NOTIFICATION_TYPE, item.notificationTypeCode)}</Tag>
          {item.pinned && <Tag>置顶</Tag>}
        </span>
      }
      meta={<span className="text-xs text-ink-3">{fmtRelative(asText(item.publishedAt))}</span>}
    />
  );
}

export default function NotificationsPage() {
  const unread = useUnreadCount();
  const notifications = useNotifications();
  const [onlyUnread, setOnlyUnread] = useState(false);
  const items = notifications.data?.pages.flatMap((page) => page.items) ?? [];
  const visible = onlyUnread ? items.filter((item) => !item.read) : items;

  // 只看未读要给出完整结果：把还没加载的分页都取回来。
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = notifications;
  useEffect(() => {
    if (onlyUnread && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [onlyUnread, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  const nextPageFailure = isFetchNextPageError && (
    <div className="py-4 text-center" role="alert">
      <p className="text-sm text-ink-2">其余通知加载失败，当前结果可能不完整。</p>
      <Button variant="secondary" size="sm" className="mt-2" onClick={() => void fetchNextPage()}>
        重试加载
      </Button>
    </div>
  );

  return (
    <div className="space-y-4 animate-rise">
      <TopBar
        title="通知"
        subtitle={unread === 0 ? '全部已读' : unread !== undefined && `${unread} 条未读`}
        back="/me"
      />

      <div className="px-4">
        <Segmented
          options={[
            { value: 'all', label: '全部' },
            { value: 'unread', label: '只看未读' },
          ]}
          value={onlyUnread ? 'unread' : 'all'}
          onChange={(value) => setOnlyUnread(value === 'unread')}
          ariaLabel="通知筛选"
        />
      </div>

      <div className="px-4">
        {notifications.isPending ? (
          <SkeletonList rows={5} />
        ) : notifications.isError && !notifications.data ? (
          <Card>
            <ErrorState
              title="通知加载失败"
              error={notifications.error}
              onRetry={() => void notifications.refetch()}
            />
          </Card>
        ) : visible.length === 0 ? (
          <Card>
            {onlyUnread && isFetchNextPageError ? (
              nextPageFailure
            ) : onlyUnread && hasNextPage ? (
              <p className="py-8 text-center text-sm text-ink-2" role="status">正在加载通知，请稍候</p>
            ) : onlyUnread ? (
              <EmptyState
                icon={<Bell size={22} />}
                title="没有未读通知"
                description="有新通知时会出现在这里。"
                className="py-8"
              />
            ) : (
              <EmptyState
                icon={<Bell size={22} />}
                title="还没有通知"
                description="活动提醒、报名结果与到期提醒会出现在这里。"
                className="py-8"
              />
            )}
          </Card>
        ) : (
          <>
            <List>
              {visible.map((item) => (
                <NotificationRow key={item.id} item={item} />
              ))}
            </List>
            {isFetchNextPageError ? (
              nextPageFailure
            ) : onlyUnread && hasNextPage ? (
              <p className="py-4 text-center text-xs text-ink-3">正在加载其余通知以完成筛选</p>
            ) : (
              <LoadMore
                loading={isFetchingNextPage}
                hasMore={hasNextPage}
                onClick={() => void fetchNextPage()}
                endLabel={onlyUnread ? `共 ${visible.length} 条未读通知` : '已显示全部通知'}
              />
            )}
          </>
        )}
      </div>

      <div className="px-4">
        <SubscriptionCard />
      </div>
    </div>
  );
}
