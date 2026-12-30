import { registrationFilterQuery } from './navigation';
import { RegistrationStatusFilter } from './components/RegistrationStatusFilter';
import { useRegistrationFocus, useRegistrationPosition } from './registration-reading';
import { isApiError } from '@/api/errors';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronRight, ClipboardList } from 'lucide-react';
import { fmtDateShort, fmtRange } from '@/lib/format';
import { REGISTRATION_STATUS, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import {
  Button,
  ButtonLink,
  EmptyState,
  ErrorState,
  List,
  LoadMore,
  SkeletonList,
  StatusBadge,
  TopBar,
} from '@/ui';
import { useMyRegistrations } from './api';

function rowId(id: string) {
  return 'my-registration-' + id;
}

export default function MyRegistrationsPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const list = useMyRegistrations(status || undefined);
  const items = flattenPages(list.data?.pages);

  const position = useRegistrationPosition();
  const focusAfterRead = useRegistrationFocus(list.isFetching, position.selected && rowId(position.selected));
  const moreFailed = list.isFetchNextPageError && items.length > 0 && isApiError(list.error) && list.error.isRetryable;
  const loadMore = () => {
    focusAfterRead(items.length);
    void list.fetchNextPage();
  };

  const update = (next: string) => {
    const query = new URLSearchParams(params);
    if (next) query.set('status', next);
    else query.delete('status');
    setParams(query, { replace: true });
  };

  return (
    <div>
      <TopBar title="我的报名" back="/me" />

      <div className="mt-3 px-4" data-registration-filters>
        <RegistrationStatusFilter value={status} onChange={update} />
      </div>

      <div className="mt-3 px-4">
        {list.isPending ? (
          <div role="status"><span className="sr-only">正在读取报名记录</span><SkeletonList rows={4} /></div>
        ) : list.isError && !moreFailed ? (
          <div data-registration-error>
            <ErrorState title="暂时无法查看报名记录" error={list.error} onRetry={() => {
              focusAfterRead(0);
              void list.refetch();
            }} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<ClipboardList size={22} />}
            title={status ? `没有${labelOf(REGISTRATION_STATUS, status)}的报名` : '还没有报名记录'}
            description={status ? '换一个状态看看。' : '报名提交后会出现在这里。'}
            action={
              status ? (
                <ButtonLink to="/my/registrations" variant="secondary">
                  查看全部报名
                </ButtonLink>
              ) : (
                <ButtonLink to="/activities?tab=available" variant="primary">
                  看看开放报名的活动
                </ButtonLink>
              )
            }
          />
        ) : (
          <>
            <List>
              {items.map((item, index) => (
                <Link
                  key={item.id}
                  id={rowId(item.id)}
                  data-registration-index={index}
                  to={`/my/registrations/${item.id}${registrationFilterQuery(status, 'fromStatus')}`}
                  state={{ registrationListKey: position.key }}
                  onClick={(event) => {
                    if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey && event.button === 0) {
                      position.remember(item.id);
                    }
                  }}
                  className="block scroll-mt-16 px-4 py-4 focus-visible:ring-2 focus-visible:ring-navy focus-visible:ring-inset active:bg-surface-2"
                >
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <StatusBadge tone={toneOf(REGISTRATION_STATUS, item.statusCode)}>
                      报名{labelOf(REGISTRATION_STATUS, item.statusCode)}
                    </StatusBadge>
                    {item.statusCode === 'waitlisted' && item.waitlistPosition != null && (
                      <span className="text-sm font-medium text-navy">候补第 {item.waitlistPosition} 位</span>
                    )}
                    <span className="ml-auto text-xs text-ink-2">报名于 {fmtDateShort(item.registeredAt)}</span>
                    <ChevronRight size={16} aria-hidden className="shrink-0 text-ink-2" />
                  </div>
                  <h2 className="mt-2 text-md font-semibold leading-snug wrap-anywhere text-ink">{item.activityTitle}</h2>
                  <p className="mt-1 text-sm text-ink-2 tabular">{fmtRange(item.activityStartAt, item.activityEndAt)}</p>
                </Link>
              ))}
            </List>
            {moreFailed ? (
              <div className="py-4 text-center" data-registration-error>
                <p role="alert" className="mb-2 text-sm text-ink-2">后面的报名记录没加载出来</p>
                <Button variant="secondary" onClick={loadMore}>重试加载更多</Button>
              </div>
            ) : (
              <LoadMore
                loading={list.isFetchingNextPage}
                hasMore={!!list.hasNextPage}
                onClick={loadMore}
                endLabel="已显示全部报名"
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
