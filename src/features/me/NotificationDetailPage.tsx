import { useNavigate, useParams } from 'react-router-dom';
import { BellOff } from 'lucide-react';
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
        <p key={index} className="text-base leading-relaxed whitespace-pre-line text-ink">
          {paragraph}
        </p>
      ))}
    </div>
  );
}

function NotificationBody({ data }: { data: NotificationReadDetailDto }) {
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <Tag>{labelOf(NOTIFICATION_TYPE, data.notificationTypeCode)}</Tag>
        {data.pinned && <Tag>置顶</Tag>}
        {data.read && <Tag>已读</Tag>}
      </div>
      <h2 className="mt-2 text-lg font-semibold tracking-tight text-ink">{data.title}</h2>
      <p className="mt-1 text-sm text-ink-2 tabular">
        {fmtDateTime(asText(data.publishedAt) ?? data.createdAt)} ·{' '}
        {fmtRelative(asText(data.publishedAt) ?? data.createdAt)}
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
    markRead.isError && markRead.variables === notificationId && !(markRead.error instanceof IdentityChangedError)
      ? errorMessage(markRead.error)
      : null;

  const notFound = detail.isError && isApiError(detail.error) && detail.error.isNotFound;

  return (
    <div className="space-y-5">
      <TopBar title="通知详情" back="/notifications" />

      <div className="px-4">
        {detail.isPending ? (
          <Card className="space-y-3">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-6 w-3/4" />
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
                  <Button variant="secondary" size="sm" onClick={() => navigate('/notifications', { replace: true })}>
                    返回通知列表
                  </Button>
                }
                className="py-8"
              />
            </Card>
          ) : (
            <ErrorState title="通知加载失败" error={detail.error} onRetry={() => void detail.refetch()} />
          )
        ) : data ? (
          <>
            <NotificationBody data={data} />
            {data.activityId && !detail.isFetching && (
              <ButtonLink
                className="mt-4 mr-3"
                variant="secondary"
                to={`/activities/${encodeURIComponent(data.activityId)}`}
                state={{ activityListReturnTo: `/notifications/${encodeURIComponent(data.id)}` }}
              >
                查看相关活动
              </ButtonLink>
            )}
            {!data.read && (
              <>
                <Button className="mt-4" loading={markRead.isPending} onClick={() => markRead.mutate(data.id)}>
                  标为已读
                </Button>
                {markReadError && (
                  <p role="alert" className="mt-2 text-sm text-warn-ink">
                    {markReadError}
                  </p>
                )}
              </>
            )}
          </>
        ) : null}
      </div>
    </div>
  );
}
