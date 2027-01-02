import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { FileText, Paperclip, Pin } from 'lucide-react';
import type { ContentReadDetailDto } from '@/api/generated/shared/types';
import { isApiError } from '@/api/errors';
import { fmtBytes, fmtDate, fmtNumber } from '@/lib/format';
import { cn } from '@/lib/cn';
import { CONTENT_TYPE, labelOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  List,
  ListRow,
  Section,
  Skeleton,
  Tag,
  TopBar,
  buttonClass,
} from '@/ui';
import { ActivityMarkdown } from '@/features/activities/ActivityMarkdown';
import { contentTypePillClass } from './content-type';
import { contentListReturnPath } from './content-navigation';
import { useContentDetail } from './feed-api';

function ContentBody({ data }: { data: ContentReadDetailDto }) {
  // 正文与附件使用同一份读者响应的临时地址，不额外请求文外资源。
  const imageUrls = new Set(
    data.attachments.flatMap((item) => (item.kind === 'image' && item.url ? [item.url] : [])),
  );
  const summary = asText(data.summary);
  const publishedAt = asText(data.publishedAt);
  return (
    <div className="space-y-4">
      <Card flush className="overflow-hidden">
        {data.coverImageUrl && (
          <img src={data.coverImageUrl} alt="" className="aspect-[1200/630] w-full object-cover" />
        )}
        <div className="p-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                'inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium whitespace-nowrap',
                contentTypePillClass(data.contentTypeCode),
              )}
            >
              {labelOf(CONTENT_TYPE, data.contentTypeCode)}
            </span>
            {data.pinned && (
              <Tag className="gap-1">
                <Pin aria-hidden size={11} />
                置顶
              </Tag>
            )}
          </div>
          <h2 className="mt-2.5 text-xl font-bold leading-snug tracking-tight text-ink wrap-anywhere">
            {data.title}
          </h2>
          <p className="mt-1.5 text-sm text-ink-2 tabular">
            {publishedAt ? fmtDate(publishedAt) : fmtDate(data.createdAt)} · 阅读 {fmtNumber(data.viewCount)}
          </p>
          {summary && (
            <p className="mt-3 rounded-control bg-surface-2 px-3 py-2.5 text-sm leading-relaxed text-ink-2 wrap-anywhere">
              {summary}
            </p>
          )}
          <div className="mt-4 border-t border-hairline pt-4">
            <ActivityMarkdown body={data.body} imageUrls={imageUrls} />
          </div>
          {data.tags.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5 border-t border-hairline pt-3">
              {data.tags.map((tag) => (
                <Tag key={tag}>#{tag}</Tag>
              ))}
            </div>
          )}
        </div>
      </Card>

      {data.attachments.length > 0 && (
        <Section title={`附件（${data.attachments.length}）`} hint="点「打开」查看原文件。">
          <List>
            {data.attachments.map((attachment) => (
              <ListRow
                key={attachment.id}
                leading={
                  <span className="flex size-10 items-center justify-center rounded-[13px] bg-surface-2 text-ink-2">
                    <Paperclip aria-hidden size={18} />
                  </span>
                }
                title={attachment.originalName}
                subtitle={`${attachment.kind === 'image' ? '图片' : '文件'} · ${fmtBytes(attachment.size)}`}
                trailing={
                  attachment.url ? (
                    <a
                      href={attachment.url}
                      target="_blank"
                      rel="noreferrer"
                      className={buttonClass('secondary', 'sm')}
                    >
                      打开
                    </a>
                  ) : (
                    <span className="text-sm text-ink-3">暂不可下载</span>
                  )
                }
              />
            ))}
          </List>
        </Section>
      )}
    </div>
  );
}

export default function ContentDetailPage() {
  const { contentId = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const backPath = contentListReturnPath(location.state);
  const detail = useContentDetail(contentId);
  const data = detail.data;
  const notFound = detail.isError && isApiError(detail.error) && detail.error.isNotFound;

  return (
    <div className="animate-rise space-y-4 pb-8">
      <TopBar title="内容详情" back={backPath} />

      <div className="px-4">
        {detail.isPending ? (
          <Card className="space-y-3">
            <Skeleton className="aspect-[1200/630] w-full rounded-card" />
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-7 w-3/4" />
            <Skeleton className="h-24 w-full" />
          </Card>
        ) : detail.isError ? (
          notFound ? (
            <Card>
              <EmptyState
                icon={<FileText size={22} />}
                title="内容不存在或已不可见"
                description="它可能已下线，或可见范围不包含你。"
                action={
                  <Button variant="secondary" size="sm" onClick={() => navigate(backPath, { replace: true })}>
                    返回内容列表
                  </Button>
                }
                className="py-8"
              />
            </Card>
          ) : (
            <Card>
              <ErrorState title="内容加载失败" error={detail.error} onRetry={() => void detail.refetch()} />
            </Card>
          )
        ) : data ? (
          <ContentBody data={data} />
        ) : null}
      </div>
    </div>
  );
}
