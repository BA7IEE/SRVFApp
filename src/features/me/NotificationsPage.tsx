import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  Bell,
  BellRing,
  CalendarClock,
  ClipboardCheck,
  Megaphone,
  Pin,
  RefreshCw,
  ShieldAlert,
  UserPlus,
} from 'lucide-react';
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
  Sheet,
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

/** 类型图标只帮助扫读，类型本身用中性 Tag 展示，不占用状态色。 */
function typeIcon(code: string) {
  const props = { size: 18, strokeWidth: 1.9, 'aria-hidden': true } as const;
  switch (code) {
    case 'emergency':
      return <AlertTriangle {...props} />;
    case 'activity-reminder':
      return <CalendarClock {...props} />;
    case 'registration-result':
      return <ClipboardCheck {...props} />;
    case 'expiry-reminder':
      return <ShieldAlert {...props} />;
    case 'attendance-result':
      return <BadgeCheck {...props} />;
    case 'activity-published':
      return <Megaphone {...props} />;
    case 'activity-changed':
      return <RefreshCw {...props} />;
    case 'recruitment':
      return <UserPlus {...props} />;
    default:
      return <Bell {...props} />;
  }
}

/**
 * 微信订阅提醒是低频设置，收进顶部「提醒设置」底部抽屉；
 * 通知列表首屏只保留筛选与通知本身。抽屉只在打开时挂载，关闭即丢弃状态。
 */
function SubscriptionSheet({ onClose }: { onClose: () => void }) {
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
    <Sheet
      open
      onClose={onClose}
      title="提醒设置"
      description="微信服务通知可按需补充授权；站内通知不受影响。"
    >
      {templates.length === 0 ? (
        <p className="text-sm leading-relaxed text-ink-2">微信订阅提醒暂未开通，站内通知不受影响。</p>
      ) : status.isPending ? (
        <div className="space-y-2" aria-hidden>
          <Skeleton className="h-12 w-full rounded-control" />
          <Skeleton className="h-12 w-full rounded-control" />
        </div>
      ) : status.isError ? (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-ink-2">
            订阅状态读取失败，请重新读取。
          </p>
          <Button variant="secondary" block onClick={() => void status.refetch()}>
            重新读取
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <ul className="divide-y divide-hairline overflow-hidden rounded-control border border-hairline">
            {templates.map((template) => {
              const count =
                status.data.quotas.find((quota) => quota.templateId === template.templateId)
                  ?.availableCount ?? 0;
              return (
                <li
                  key={template.templateId}
                  className="flex items-center justify-between gap-3 px-3 py-3 text-sm"
                >
                  <span className="min-w-0 break-words text-ink">{template.label}</span>
                  <span
                    className={cn(
                      'shrink-0 tabular',
                      count === 0 ? 'font-medium text-warn-ink' : 'font-medium text-ink',
                    )}
                  >
                    {count === 0 ? '次数已用完' : `剩余 ${count} 次`}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="text-sm leading-relaxed text-ink-2">
            {supported
              ? '每次授权补充一次可发送次数，次数用完后需要重新授权。'
              : '在微信内打开本页，才能补充订阅授权。'}
          </p>
          {supported && (
            <Button
              variant="primary"
              block
              loading={requesting || ack.isPending}
              onClick={() => void authorize()}
            >
              补充授权
            </Button>
          )}
        </div>
      )}
    </Sheet>
  );
}

function NotificationRow({ item }: { item: NotificationReadListItemDto }) {
  return (
    <ListRow
      to={`/notifications/${item.id}`}
      leading={
        <span
          className={cn(
            'relative flex size-10 items-center justify-center rounded-[13px]',
            item.read ? 'bg-surface-2 text-ink-3' : 'bg-brand-tint text-navy',
          )}
        >
          {typeIcon(item.notificationTypeCode)}
          {!item.read && (
            <span
              aria-hidden
              className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-brand ring-2 ring-surface"
            />
          )}
        </span>
      }
      title={
        <>
          {!item.read && <span className="sr-only">未读：</span>}
          <span
            className={cn('wrap-anywhere', item.read ? 'font-normal text-ink-2' : 'font-semibold text-ink')}
          >
            {item.title}
          </span>
        </>
      }
      subtitle={
        <span className="flex flex-wrap items-center gap-1.5">
          <Tag>{labelOf(NOTIFICATION_TYPE, item.notificationTypeCode)}</Tag>
          {item.pinned && (
            <Tag className="gap-1">
              <Pin aria-hidden size={11} />
              置顶
            </Tag>
          )}
        </span>
      }
      meta={
        <span className="text-xs whitespace-nowrap text-ink-3 tabular">
          {fmtRelative(asText(item.publishedAt))}
        </span>
      }
    />
  );
}

export default function NotificationsPage() {
  const unread = useUnreadCount();
  const notifications = useNotifications();
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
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
    <div className="animate-rise space-y-4 pb-6">
      <TopBar
        title="通知"
        subtitle={unread === 0 ? '全部已读' : unread !== undefined && `${unread} 条未读`}
        back="/me"
        actions={
          <Button
            variant="secondary"
            size="sm"
            className="rounded-full px-3 text-navy"
            icon={<BellRing aria-hidden size={15} />}
            onClick={() => setSettingsOpen(true)}
          >
            提醒设置
          </Button>
        }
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
              <p className="py-8 text-center text-sm text-ink-2" role="status">
                正在加载通知，请稍候
              </p>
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

      {settingsOpen && <SubscriptionSheet onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
