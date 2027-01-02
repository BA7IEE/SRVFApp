import { useNavigate, useParams } from 'react-router-dom';
import { BellOff, Pin } from 'lucide-react';
import type { NotificationReadDetailDto } from '@/api/generated/app/types';
import { IdentityChangedError } from '@/api/auth-bridge';
import { errorMessage, isApiError } from '@/api/errors';
import { fmtDateTime, fmtRelative } from '@/lib/format';
import { NOTIFICATION_TYPE, labelOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { Button, ButtonLink, Card, EmptyState, ErrorState, Skeleton, Tag, TopBar } from '@/ui';
import { useMarkNotificationRead, useNotificationDetail } from './feed-api';

/** 纯文本正文：按空行分段，段内换行保留；不解析 HTML。 */
function Paragraphs({ text }: { text: string }) {
  const paragraphs = text
    .split(/\n{2,}/u)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  return (
    <div className="space-y-3">
      {paragraphs.map((paragraph, index) => (
        <p key={index} className="text-base leading-7 whitespace-pre-line text-ink wrap-anywhere">
          {paragraph}
        </p>
      ))}
    </div>
  );
}

function NotificationBody({ data }: { data: NotificationReadDetailDto }) {
  const publishedAt = asText(data.publishedAt) ?? data.createdAt;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-1.5">
        <Tag>{labelOf(NOTIFICATION_TYPE, data.notificationTypeCode)}</Tag>
        {data.pinned && (
          <Tag className="gap-1">
            <Pin aria-hidden size={11} />
            置顶
          </Tag>
        )}
        {data.read && <Tag>已读</Tag>}
      </div>
      <h2 className="mt-2.5 text-xl font-bold leading-snug tracking-tight text-ink wrap-anywhere">
        {data.title}
      </h2>
      <p className="mt-1.5 text-sm text-ink-2 tabular">
        {fmtDateTime(publishedAt)} · {fmtRelative(publishedAt)}
      </p>
      <div className="mt-4 border-t border-hairline pt-4">
        <Paragraphs text={data.body} />
      </div>
    </Card>
  );
}

export default function NotificationDetailPage() {
  const { notificationId = '' } = useParams();
  const navigate = useNavigate();
  const detail = useNotificationDetail(notificationId);
  const markRead = useMarkNotificationRead();
  const data = detail.data;
  const markReadError =
    markRead.isError &&
    markRead.variables === notificationId &&
    !(markRead.error instanceof IdentityChangedError)
      ? errorMessage(markRead.error)
      : null;

  const notFound = detail.isError && isApiError(detail.error) && detail.error.isNotFound;
  const hasActivity = !!data?.activityId && !detail.isFetching;

  return (
    <div className="animate-rise space-y-4 pb-8">
      <TopBar title="通知详情" back="/notifications" />

      <div className="px-4">
        {detail.isPending ? (
          <Card className="space-y-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-7 w-3/4" />
            <Skeleton className="h-3 w-40" />
            <Skeleton className="h-24 w-full" />
          </Card>
        ) : detail.isError ? (
          notFound ? (
            <Card>
              <EmptyState
                icon={<BellOff size={22} />}
                title="通知不存在或已不可见"
                description="它可能已被撤回，或不属于你。"
                action={
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => navigate('/notifications', { replace: true })}
                  >
                    返回通知列表
                  </Button>
                }
                className="py-8"
              />
            </Card>
          ) : (
            <Card>
              <ErrorState title="通知加载失败" error={detail.error} onRetry={() => void detail.refetch()} />
            </Card>
          )
        ) : data ? (
          <>
            <NotificationBody data={data} />
            {(hasActivity || !data.read) && (
              <div className="mt-4 space-y-2.5">
                {hasActivity && (
                  <ButtonLink
                    variant="primary"
                    block
                    to={`/activities/${encodeURIComponent(data.activityId as string)}`}
                    state={{
                      activityListReturnTo: `/notifications/${encodeURIComponent(data.id)}`,
                    }}
                  >
                    查看相关活动
                  </ButtonLink>
                )}
                {!data.read && (
                  <Button
                    variant={hasActivity ? 'secondary' : 'primary'}
                    block
                    loading={markRead.isPending}
                    onClick={() => markRead.mutate(data.id)}
                  >
                    标为已读
                  </Button>
                )}
                {markReadError && (
                  <p role="alert" className="pt-1 text-sm text-warn-ink">
                    {markReadError}
                  </p>
                )}
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
