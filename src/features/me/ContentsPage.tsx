import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FileText, Search } from 'lucide-react';
import type { ContentReadListItemDto } from '@/api/generated/shared/types';
import { fmtDate, fmtNumber } from '@/lib/format';
import { useDebouncedValue } from '@/lib/hooks';
import { CONTENT_TYPE, labelOf, toneOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import {
  Card,
  Chip,
  EmptyState,
  ErrorState,
  Input,
  List,
  LoadMore,
  SkeletonList,
  StatusBadge,
  Tag,
  TopBar,
} from '@/ui';
import { useContents } from './feed-api';

const TYPE_FILTERS = ['', 'announcement', 'publicity', 'briefing', 'post'] as const;

function ContentRow({ item }: { item: ContentReadListItemDto }) {
  const summary = asText(item.summary);
  const publishedAt = asText(item.publishedAt);
  return (
    <Link to={`/contents/${item.id}`} className="flex items-start gap-3.5 px-4 py-4 transition-colors active:bg-surface-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge tone={toneOf(CONTENT_TYPE, item.contentTypeCode)}>
            {labelOf(CONTENT_TYPE, item.contentTypeCode)}
          </StatusBadge>
          {item.pinned && <Tag>置顶</Tag>}
        </div>
        <h3 className="mt-2 text-base font-semibold leading-snug text-ink">{item.title}</h3>
        {summary && <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-ink-2">{summary}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
          {publishedAt && <span className="tabular">{fmtDate(publishedAt)}</span>}
          <span className="tabular">阅读 {fmtNumber(item.viewCount)}</span>
          {item.tags.map((tag) => (
            <span key={tag} className="text-navy/80">#{tag}</span>
          ))}
        </div>
      </div>
      {item.coverImageUrl && (
        <img
          src={item.coverImageUrl}
          alt=""
          className="size-19 shrink-0 rounded-[12px] object-cover ring-1 ring-hairline"
        />
      )}
    </Link>
  );
}

export default function ContentsPage() {
  const [type, setType] = useState('');
  const [keyword, setKeyword] = useState('');
  const debounced = useDebouncedValue(keyword.trim(), 300);
  const params = useMemo(
    () => ({ ...(type ? { contentTypeCode: type } : {}), ...(debounced ? { keyword: debounced } : {}) }),
    [type, debounced],
  );
  const contents = useContents(params);
  const items = contents.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <div className="space-y-5">
      <TopBar title="内容" back="/me" />

      <div className="space-y-3 px-4">
        <div className="relative">
          <Search
            aria-hidden
            size={17}
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3"
          />
          <Input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索标题或正文"
            aria-label="搜索内容"
            maxLength={64}
            className="pl-10"
          />
        </div>
        <div className="no-scrollbar flex gap-2 overflow-x-auto">
          {TYPE_FILTERS.map((code) => (
            <Chip key={code || 'all'} selected={type === code} onClick={() => setType(code)}>
              {code ? labelOf(CONTENT_TYPE, code) : '全部'}
            </Chip>
          ))}
        </div>
      </div>

      <div className="px-4">
        {contents.isPending ? (
          <SkeletonList rows={4} />
        ) : contents.isError ? (
          <ErrorState title="内容加载失败" error={contents.error} onRetry={() => void contents.refetch()} />
        ) : items.length === 0 ? (
          <Card>
            {type || debounced ? (
              <EmptyState title="没有符合条件的内容" description="换个类型或关键词再试。" className="py-8" />
            ) : (
              <EmptyState
                icon={<FileText size={22} />}
                title="还没有内容"
                description="公告、公示、简报与推文发布后会出现在这里。"
                className="py-8"
              />
            )}
          </Card>
        ) : (
          <>
            <List>
              {items.map((item) => (
                <ContentRow key={item.id} item={item} />
              ))}
            </List>
            <LoadMore
              loading={contents.isFetchingNextPage}
              hasMore={contents.hasNextPage}
              onClick={() => void contents.fetchNextPage()}
              endLabel={`共 ${contents.data?.pages[0]?.total ?? items.length} 篇内容`}
            />
          </>
        )}
      </div>
    </div>
  );
}
