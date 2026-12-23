import { isApiError } from '@/api/errors';
import { bj } from '@/lib/format';
import { labelOf, TIME_CATEGORY } from '@/lib/labels';
import { Button, Card, EmptyState, ErrorState, KeyValue, List, Sheet, SkeletonList } from '@/ui';
import { useTimeAllocation } from './api';

export function AllocationDetailSheet({
  activityId,
  allocationRevisionId,
  sourceSegmentId,
  revision,
  onClose,
  onEdit,
}: {
  activityId: string;
  allocationRevisionId: string;
  sourceSegmentId: string;
  revision: number;
  onClose: () => void;
  onEdit?: (attachmentIds: string[]) => void;
}) {
  const query = useTimeAllocation(activityId, allocationRevisionId);
  const detail = query.data;
  const matches =
    detail?.activityId === activityId &&
    detail.allocationRevisionId === allocationRevisionId &&
    detail.sourceSegmentId === sourceSegmentId &&
    detail.revision === revision;
  const denied = isApiError(query.error) && (query.error.isForbidden || query.error.isUnauthorized);
  return (
    <Sheet
      open
      onClose={onClose}
      title="已锁定的时长认定明细"
      description={`第 ${revision} 版`}
      footer={
        query.isSuccess &&
        matches &&
        onEdit && (
          <Button variant="secondary" block onClick={() => onEdit(detail.evidence.map((item) => item.attachmentId))}>
            调整认定
          </Button>
        )
      }
    >
      {query.isPending ? (
        <SkeletonList rows={3} />
      ) : query.isError ? (
        <ErrorState
          title={denied ? '无权查看认定明细' : '认定明细加载失败'}
          error={query.error}
          onRetry={denied ? undefined : () => void query.refetch()}
        />
      ) : !matches ? (
        <ErrorState title="无法显示认定明细" description="返回记录与所选认定版本不一致。" />
      ) : (
        <div className="space-y-3">
          <Card className="bg-surface-2">
            <KeyValue
              items={[
                {
                  label: '认定方式',
                  value: detail.recognitionModeCode === 'manual' ? '手工认定' : '按政策自动认定',
                },
                {
                  label: '证明照片',
                  value: detail.evidence.length ? '共 ' + detail.evidence.length + ' 份' : '无附件',
                },
                {
                  label: '认定原因',
                  value:
                    detail.recognitionModeCode === 'manual' ? (
                      <span className="whitespace-pre-wrap break-words">
                        {detail.manualReason?.trim() || '未记录手工原因'}
                      </span>
                    ) : (
                      '按当时的时长规则计算'
                    ),
                },
              ]}
            />
          </Card>
          {detail.slices.length === 0 ? (
            <EmptyState title="这一版没有分类时段" className="py-8" />
          ) : (
            <List>
              {detail.slices.map((slice) => (
                <div key={slice.startAt} className="px-4 py-3">
                  <p className="font-medium text-ink">{labelOf(TIME_CATEGORY, slice.categoryCode)}</p>
                  <p className="text-sm text-ink-2">
                    {bj(slice.startAt).format('YYYY-MM-DD HH:mm:ss')} 至{' '}
                    {bj(slice.endAt).format('YYYY-MM-DD HH:mm:ss')}
                  </p>
                </div>
              ))}
            </List>
          )}
        </div>
      )}
    </Sheet>
  );
}
