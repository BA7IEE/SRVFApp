import { useSearchParams } from 'react-router-dom';
import { CalendarX2 } from 'lucide-react';
import { REGISTRATION_STATUS, labelOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import { ButtonLink, Chip, EmptyState, ErrorState, LoadMore, SkeletonList, TopBar } from '@/ui';
import { useMyActivities } from './api';
import { MyActivityItem } from './components/MyActivityItem';

const STATUS_FILTERS = ['pass', 'pending', 'waitlisted', 'reject', 'cancelled'] as const;

export default function MyActivitiesPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const list = useMyActivities(status || undefined);
  const items = flattenPages(list.data?.pages);

  const update = (next: string) => {
    const query = new URLSearchParams(params);
    if (next) query.set('status', next);
    else query.delete('status');
    setParams(query, { replace: true });
  };

  return (
    <div>
      <TopBar title="我的活动" back="/activities?tab=mine" />

      <div className="no-scrollbar mt-3 -mx-4 flex gap-2 overflow-x-auto px-4">
        <Chip selected={!status} onClick={() => update('')}>
          全部
        </Chip>
        {STATUS_FILTERS.map((code) => (
          <Chip key={code} selected={status === code} onClick={() => update(code)}>
            {labelOf(REGISTRATION_STATUS, code)}
          </Chip>
        ))}
      </div>

      <div className="mt-3 px-4">
        {list.isPending ? (
          <SkeletonList rows={4} />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<CalendarX2 size={22} />}
            title={status ? `没有${labelOf(REGISTRATION_STATUS, status)}的活动` : '还没有参加过的活动'}
            description={status ? '换一个状态看看。' : '报名通过后，活动会出现在这里。'}
            action={
              status ? (
                <ButtonLink to="/my/activities" variant="secondary">
                  查看全部
                </ButtonLink>
              ) : (
                <ButtonLink to="/activities?tab=available" variant="primary">
                  看看可报名的活动
                </ButtonLink>
              )
            }
          />
        ) : (
          <>
            <div className="space-y-2.5">
              {items.map((item) => (
                <MyActivityItem key={item.myRegistrationId} item={item} />
              ))}
            </div>
            <LoadMore
              loading={list.isFetchingNextPage}
              hasMore={!!list.hasNextPage}
              onClick={() => void list.fetchNextPage()}
              endLabel="已显示全部活动"
            />
          </>
        )}
      </div>
    </div>
  );
}
