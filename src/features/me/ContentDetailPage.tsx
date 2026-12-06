import { useNavigate, useParams } from 'react-router-dom';
import { FileText, Paperclip } from 'lucide-react';
import type { ContentReadDetailDto } from '@/api/generated/shared/types';
import { isApiError } from '@/api/errors';
import { fmtBytes, fmtDate, fmtNumber } from '@/lib/format';
import { CONTENT_TYPE, labelOf, toneOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  List,
  Skeleton,
  StatusBadge,
  Tag,
  TopBar,
  buttonClass,
} from '@/ui';
import { useContentDetail } from './feed-api';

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

function ContentBody({ data }: { data: ContentReadDetailDto }) {
  const summary = asText(data.summary);
  const publishedAt = asText(data.publishedAt);
  return (
    <div className="space-y-4">
      <Card flush className="overflow-hidden">
        {data.coverImageUrl && (
          <img src={data.coverImageUrl} alt="" className="aspect-[1200/630] w-full object-cover" />
        )}
        <div className="p-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge tone={toneOf(CONTENT_TYPE, data.contentTypeCode)}>
              {labelOf(CONTENT_TYPE, data.contentTypeCode)}
            </StatusBadge>
            {data.pinned && <Tag>置顶</Tag>}
          </div>
          <h2 className="mt-2 text-lg font-semibold tracking-tight text-ink">{data.title}</h2>
          <p className="mt-1 text-sm text-ink-2 tabular">
            {publishedAt ? fmtDate(publishedAt) : fmtDate(data.createdAt)} · 阅读 {fmtNumber(data.viewCount)}
          </p>
          {summary && <p className="mt-3 text-sm text-ink-2">{summary}</p>}
          <div className="mt-4 border-t border-hairline pt-4">
            <Paragraphs text={data.body} />
          </div>
          {data.tags.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {data.tags.map((tag) => (
                <Tag key={tag}>#{tag}</Tag>
              ))}
            </div>
          )}
        </div>
      </Card>

      {data.attachments.length > 0 && (
        <div>
          <h3 className="mb-2 px-1 text-sm font-medium text-ink-2">附件</h3>
          <List>
            {data.attachments.map((attachment) => (
              <div key={attachment.id} className="flex items-center gap-3 px-4 py-3.5">
                <Paperclip aria-hidden size={18} className="shrink-0 text-ink-3" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-base font-medium text-ink">{attachment.originalName}</div>
                  <div className="mt-0.5 truncate text-sm text-ink-2">
                    {attachment.kind === 'image' ? '图片' : '文件'} · {fmtBytes(attachment.size)}
                  </div>
                </div>
                {attachment.url ? (
                  <a
                    href={attachment.url}
                    target="_blank"
                    rel="noreferrer"
                    className={buttonClass('secondary', 'sm')}
                  >
                    打开
                  </a>
                ) : (
                  <span className="shrink-0 text-sm text-ink-3">暂不可下载</span>
                )}
              </div>
            ))}
          </List>
        </div>
      )}
    </div>
  );
}

export default function ContentDetailPage() {
  const { contentId = '' } = useParams();
  const navigate = useNavigate();
  const detail = useContentDetail(contentId);
  const data = detail.data;
  const notFound = detail.isError && isApiError(detail.error) && detail.error.isNotFound;

  return (
    <div className="space-y-5">
      <TopBar title="内容详情" back="/contents" />

      <div className="px-4">
        {detail.isPending ? (
          <Card className="space-y-3">
            <Skeleton className="aspect-[1200/630] w-full" />
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-6 w-3/4" />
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
                  <Button variant="secondary" size="sm" onClick={() => navigate('/contents', { replace: true })}>
                    返回内容列表
                  </Button>
                }
                className="py-8"
              />
            </Card>
          ) : (
            <ErrorState title="内容加载失败" error={detail.error} onRetry={() => void detail.refetch()} />
          )
        ) : data ? (
          <ContentBody data={data} />
        ) : null}
      </div>
    </div>
  );
}
