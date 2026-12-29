import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { isApiError } from '@/api/errors';
import type { AppManagedActivityListItemDto } from '@/api/generated/app/types';
import { withSignal } from '@/api/transport';
import { ChevronDown } from 'lucide-react';
import { Button, ButtonLink, Card, ErrorState, Skeleton } from '@/ui';

export function OutcomeReportSearch({ activities }: { activities: AppManagedActivityListItemDto[] }) {
  const [selectedIds, setSelected] = useState<string[]>([]);
  const [requestedIds, setRequested] = useState<string[]>([]);
  const availableIds = new Set(activities.map(({ activityId }) => activityId));
  const selected = selectedIds.filter((id) => availableIds.has(id));
  const requested = requestedIds.every((id) => availableIds.has(id)) ? requestedIds : [];

  // Drop removed selections and invalidate the whole submitted batch, not just its removed rows.
  if (selected.length !== selectedIds.length) setSelected(selected);
  if (requested !== requestedIds) setRequested(requested);

  const reports = useQuery({
    queryKey: ['outcomes', 'report-batch', requested],
    enabled: requested.length > 0,
    queryFn: ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivitiesControllerQueryOutcomeReports({ activityIds: requested }),
      ).then(({ data }) => data.items),
  });
  const unavailable = isApiError(reports.error) && reports.error.code === 20188;

  return (
    <Card className="mx-4">
      <details className="group">
        <summary className="disclosure-summary flex min-h-11 cursor-pointer list-none items-center justify-between py-1 text-sm font-semibold text-ink">
          <span>跨活动查成果</span>
          <ChevronDown
            size={17}
            aria-hidden
            className="text-ink-3 transition-transform duration-200 group-open:rotate-180"
          />
        </summary>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!selected.length) return;
            if (requested.length) void reports.refetch();
            else setRequested([...selected].sort());
          }}
        >
          <p className="text-sm text-ink-2">
            从已加载的活动中选至多 20 场。每场均需有所在组织的成果读取权限。结果按活动展示，不合计。
          </p>
          <div className="max-h-60 overflow-y-auto">
            {activities.map(({ activityId, title }) => (
              <label key={activityId} className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={selected.includes(activityId)}
                  disabled={selected.length >= 20 && !selected.includes(activityId)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSelected((ids) =>
                      checked ? [...ids, activityId] : ids.filter((id) => id !== activityId),
                    );
                    setRequested([]);
                  }}
                />
                {title}
              </label>
            ))}
          </div>
          <Button type="submit" variant="secondary" disabled={!selected.length} loading={reports.isFetching}>
            查询成果（{selected.length}）
          </Button>
        </form>
        {!requested.length ? null : unavailable ? (
          <p role="alert" className="mt-3 text-sm text-ink-2">
            至少一场所选活动不存在或不可访问，本次未返回结果。请调整所选活动，或请组织管理员核对你的成果读取权限。
          </p>
        ) : reports.isError ? (
          <ErrorState error={reports.error} onRetry={() => void reports.refetch()} />
        ) : reports.isFetching ? (
          <Skeleton className="mt-3 h-16 rounded-card" />
        ) : (
          reports.data?.map((report) => (
            <div key={report.activityId} className="mt-3 border-t border-hairline pt-3">
              <ButtonLink to={'/manage/activities/' + report.activityId + '/outcomes'} variant="secondary">
                {activities.find((item) => item.activityId === report.activityId)?.title ?? '活动名称暂不可用'}
              </ButtonLink>
              <p className="mt-2 text-sm text-ink-2">
                {report.currentConfirmed
                  ? '已确认 · 第 ' + report.currentConfirmed.revision + ' 版'
                  : '未确认'}
              </p>
              {report.currentConfirmed?.metrics.map(({ valueRevisionId, definition, value }) => (
                <p key={valueRevisionId} className="text-sm text-ink">
                  {definition.name}：
                  {typeof value === 'boolean'
                    ? value
                      ? '是'
                      : '否'
                    : definition.configuration.kindCode === 'single_choice'
                      ? (definition.configuration.options.find(({ code }) => code === value)?.label ?? value)
                      : String(value) + (definition.configuration.unit ?? '')}
                </p>
              ))}
            </div>
          ))
        )}
      </details>
    </Card>
  );
}
