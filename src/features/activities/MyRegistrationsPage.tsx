import { useSearchParams } from 'react-router-dom';
import { ClipboardList } from 'lucide-react';
import { fmtDateShort, fmtRange } from '@/lib/format';
import { REGISTRATION_STATUS, labelOf, toneOf } from '@/lib/labels';
import { flattenPages } from '@/lib/query';
import {
  ButtonLink,
  Chip,
  EmptyState,
  ErrorState,
  List,
  ListRow,
  LoadMore,
  SkeletonList,
  StatusBadge,
  TopBar,
} from '@/ui';
import { useMyRegistrations } from './api';

const STATUS_FILTERS = ['pending', 'pass', 'waitlisted', 'reject', 'cancelled'] as const;

export default function MyRegistrationsPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const list = useMyRegistrations(status || undefined);
  const items = flattenPages(list.data?.pages);

  const update = (next: string) => {
    const query = new URLSearchParams(params);
    if (next) query.set('status', next);
    else query.delete('status');
    setParams(query, { replace: true });
  };

  return (
    <div>
      <TopBar title="我的报名" back="/me" />

      <div className="no-scrollbar mt-3 flex gap-2 overflow-x-auto px-4">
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
              {items.map((item) => (
                <ListRow
                  key={item.id}
                  to={`/my/registrations/${item.id}`}
                  title={item.activityTitle}
                  subtitle={
                    <span className="tabular">
                      {fmtRange(item.activityStartAt, item.activityEndAt)}
                      <span className="block text-xs text-ink-3">报名于 {fmtDateShort(item.registeredAt)}</span>
                    </span>
                  }
                  trailing={
                    <span className="flex flex-col items-end gap-1">
                      <StatusBadge tone={toneOf(REGISTRATION_STATUS, item.statusCode)}>
                        报名{labelOf(REGISTRATION_STATUS, item.statusCode)}
                      </StatusBadge>
                      {item.statusCode === 'waitlisted' && item.waitlistPosition != null && (
                        <span className="text-xs text-ink-3">候补第 {item.waitlistPosition} 位</span>
                      )}
                    </span>
                  }
                />
              ))}
            </List>
            <LoadMore
              loading={list.isFetchingNextPage}
              hasMore={!!list.hasNextPage}
              onClick={() => void list.fetchNextPage()}
              endLabel="已显示全部报名"
            />
          </>
        )}
      </div>
    </div>
  );
}
