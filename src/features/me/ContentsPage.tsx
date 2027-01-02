import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Eye, FileText, Pin, Search, X } from 'lucide-react';
import type { ContentReadListItemDto } from '@/api/generated/shared/types';
import { fmtDate, fmtNumber } from '@/lib/format';
import { cn } from '@/lib/cn';
import { useDebouncedValue } from '@/lib/hooks';
import { CONTENT_TYPE, labelOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  List,
  LoadMore,
  Segmented,
  SkeletonList,
  Tag,
  TopBar,
} from '@/ui';
import { contentTypePillClass } from './content-type';
import { useContents } from './feed-api';

const TYPE_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: '全部' },
  { value: 'announcement', label: labelOf(CONTENT_TYPE, 'announcement') },
  { value: 'publicity', label: labelOf(CONTENT_TYPE, 'publicity') },
  { value: 'briefing', label: labelOf(CONTENT_TYPE, 'briefing') },
  { value: 'post', label: labelOf(CONTENT_TYPE, 'post') },
];

function ContentRow({ item }: { item: ContentReadListItemDto }) {
  const location = useLocation();
  const summary = asText(item.summary);
  const publishedAt = asText(item.publishedAt);
  return (
    <Link
      to={`/contents/${item.id}`}
      state={{ contentListReturnTo: location.pathname + location.search }}
      className="block px-4 py-3.5 active:bg-surface-2"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={cn(
                'inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium whitespace-nowrap',
                contentTypePillClass(item.contentTypeCode),
              )}
            >
              {labelOf(CONTENT_TYPE, item.contentTypeCode)}
            </span>
            {item.pinned && (
              <Tag className="gap-1">
                <Pin aria-hidden size={11} />
                置顶
              </Tag>
            )}
          </div>
          <h3 className="mt-2 text-base font-semibold leading-snug text-ink wrap-anywhere">{item.title}</h3>
          {summary && (
            <p className="mt-1 line-clamp-2 text-sm leading-relaxed text-ink-2 wrap-anywhere">{summary}</p>
          )}
        </div>
        {item.coverImageUrl && (
          <img
            src={item.coverImageUrl}
            alt=""
            loading="lazy"
            className="h-20 w-24 shrink-0 rounded-[12px] object-cover ring-1 ring-hairline"
          />
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
        <span className="tabular">{publishedAt ? fmtDate(publishedAt) : '未发布'}</span>
        <span className="inline-flex items-center gap-1 tabular">
          <Eye aria-hidden size={12} />
          阅读 {fmtNumber(item.viewCount)}
        </span>
        {item.tags.map((tag) => (
          <span key={tag} className="wrap-anywhere">
            #{tag}
          </span>
        ))}
      </div>
    </Link>
  );
}

export default function ContentsPage() {
  const [params, setParams] = useSearchParams();
  const type = params.get('type') ?? '';
  const appliedKeyword = params.get('q') ?? '';
  const [keyword, setKeyword] = useState(appliedKeyword);
  const debounced = useDebouncedValue(keyword.trim(), 300);

  const update = (patch: { type?: string; q?: string | undefined }) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) {
      if (!value) next.delete(key);
      else next.set(key, value);
    }
    setParams(next, { replace: true });
  };

  // 类型和关键词写进地址栏：从内容详情返回时保留来源条件。
  useEffect(() => {
    if (debounced !== appliedKeyword) update({ q: debounced || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);

  const query = useMemo(
    () => ({
      ...(type ? { contentTypeCode: type } : {}),
      ...(appliedKeyword ? { keyword: appliedKeyword } : {}),
    }),
    [type, appliedKeyword],
  );
  const contents = useContents(query);
  const items = contents.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = type !== '' || appliedKeyword !== '';
  const clearQuery = () => {
    setKeyword('');
    update({ type: undefined, q: undefined });
  };

  return (
    <div className="animate-rise space-y-4 pb-6">
      <TopBar title="公告与内容" back="/me" />

      <div className="space-y-3 px-4">
        <div className="relative">
          <Search
            aria-hidden
            size={17}
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3"
          />
          <Input
            type="search"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="搜索标题或正文"
            aria-label="搜索内容"
            maxLength={64}
            className="rounded-full bg-surface pr-10 pl-10 shadow-card [&::-webkit-search-cancel-button]:appearance-none"
          />
          {keyword && (
            <IconButton
              label="清除搜索"
              size="sm"
              onClick={() => {
                setKeyword('');
                update({ q: undefined });
              }}
              className="absolute top-1/2 right-1 -translate-y-1/2"
            >
              <X size={16} />
            </IconButton>
          )}
        </div>
        <Segmented
          options={TYPE_OPTIONS}
          value={type}
          onChange={(value) => update({ type: value || undefined })}
          ariaLabel="内容类型"
        />
      </div>

      <div className="px-4">
        {contents.isPending ? (
          <SkeletonList rows={4} />
        ) : contents.isError && !contents.data ? (
          <Card>
            <ErrorState title="内容加载失败" error={contents.error} onRetry={() => void contents.refetch()} />
          </Card>
        ) : items.length === 0 ? (
          <Card>
            {filtered ? (
              <EmptyState
                title="没有符合条件的内容"
                description="换个类型或关键词再试。"
                action={
                  <Button variant="secondary" size="sm" onClick={clearQuery}>
                    清除筛选
                  </Button>
                }
                className="py-8"
              />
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
            {contents.isFetchNextPageError ? (
              <div role="alert" className="py-4 text-center">
                <p className="text-sm text-ink-2">其余内容加载失败，当前结果可能不完整。</p>
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  onClick={() => void contents.fetchNextPage()}
                >
                  重试加载
                </Button>
              </div>
            ) : (
              <LoadMore
                loading={contents.isFetchingNextPage}
                hasMore={!!contents.hasNextPage}
                onClick={() => void contents.fetchNextPage()}
                endLabel={`共 ${contents.data?.pages[0]?.total ?? items.length} 篇内容`}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
