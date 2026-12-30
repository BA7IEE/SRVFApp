import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { isApiError } from '@/api/errors';
import type {
  AppActivityMetricSetOptionDto,
  AppManagedActivityDetailDto,
  AppSelectActivityMetricSetDto,
} from '@/api/generated/app/types';
import { useMe } from '@/auth/session';
import { manageKeys } from '@/features/manage/api';
import { METRIC_REQUIREMENT, metricSetLabel, labelOf } from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { useOperationKey } from '@/lib/operation-key';
import { flattenPages, useAppMutation, useInfiniteList } from '@/lib/query';
import { Button, Card, ErrorState, Field, LoadMore, Section, Select, Skeleton } from '@/ui';
import { outcomeKeys, useMetricSelection } from './api';

function MetricReadError({ error, deniedTitle, retry }: { error: unknown; deniedTitle: string; retry: () => void }) {
  if (isApiError(error) && error.isForbidden) {
    return <ErrorState title={deniedTitle} description="请联系管理员核对你所属的组织和权限。" />;
  }
  return <ErrorState error={error} onRetry={retry} />;
}

export function SelectionEditor({
  activityId,
  organizationId,
  revision,
  current,
  firstDraft,
}: {
  activityId: string;
  organizationId: string;
  revision: number;
  current: string;
  firstDraft?: {
    suggestion?: AppSelectActivityMetricSetDto['metricSelection'];
    save: (body: AppSelectActivityMetricSetDto) => void;
    cancel: () => void;
    busy: boolean;
    offline: boolean;
    scope: string;
  };
}) {
  const [edited, setChoice] = useState<string>();
  const operation = useOperationKey();
  const queryClient = useQueryClient();
  const options = useInfiniteList<AppActivityMetricSetOptionDto>(
    ['outcomes', 'metric-set-options', organizationId, ...(firstDraft ? [firstDraft.scope] : [])],
    (page) =>
      api.app
        .AppManagedActivityMetricsControllerMetricSetOptions({ organizationId, page, pageSize: 100 })
        .then(({ data }) => data),
    !!organizationId,
  );
  const sets = flattenPages(options.data?.pages);
  const suggestion = firstDraft?.suggestion;
  const proposed = suggestion?.metricSetPointer;
  const matched = proposed && sets.find((item) =>
    item.id === proposed.id && item.code === proposed.code && item.version === proposed.version &&
    item.schemaVersion === proposed.schemaVersion && item.definitionHash === proposed.definitionHash,
  );
  const preselection = suggestion?.metricRequirementCode === 'not_required' ? 'not_required' : matched?.id;
  const choice = edited ?? preselection ?? current;
  const set = sets.find(({ id }) => id === choice);
  const canSave = !firstDraft?.offline && choice !== current && (!!set || choice === 'not_required');
  const save = useAppMutation({
    mutationFn: (body: AppSelectActivityMetricSetDto) =>
      api.app.AppManagedActivityMetricsControllerSelect(activityId, body).then(({ data }) => data),
    successMessage: '成果统计项目已保存',
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: outcomeKeys.all }),
        queryClient.invalidateQueries({ queryKey: manageKeys.detail(activityId) }),
      ]);
    },
  });

  return (
    <form
      className={firstDraft ? 'space-y-4' : 'mt-3 space-y-3'}
      onSubmit={(event) => {
        event.preventDefault();
        if (save.isPending || firstDraft?.busy || !canSave) return;
        const pointer = set && {
          id: set.id,
          code: set.code,
          version: set.version,
          schemaVersion: set.schemaVersion,
          definitionHash: set.definitionHash,
        };
        const submit = firstDraft ? firstDraft.save : save.mutate;
        submit({
          operationKey: operation.key,
          expectedRevision: revision,
          metricSelection: {
            metricRequirementCode: pointer ? 'required' : 'not_required',
            // Runtime contract requires explicit null for not_required.
            metricSetPointer: (pointer ??
              null) as AppSelectActivityMetricSetDto['metricSelection']['metricSetPointer'],
          },
        });
      }}
    >
      <Field label={firstDraft ? '成果要求' : '草稿成果统计项目'} htmlFor="draft-metric-set">
        <Select
          id="draft-metric-set"
          value={choice}
          disabled={firstDraft?.busy ?? save.isPending}
          onChange={(event) => {
            setChoice(event.target.value);
            operation.rotate();
          }}
        >
          <option value="">{firstDraft ? '请选择是否需要填报成果' : '未选择'}</option>
          {current && current !== 'not_required' && !sets.some(({ id }) => id === current) && (
            <option value={current}>保留当前成果统计项目</option>
          )}
          <option value="not_required">无需填报</option>
          {sets.map((item) => (
            <option key={item.id} value={item.id}>
              {metricSetLabel(item.name)}{item.version > 0 && ' · 第 ' + item.version + ' 版'}
            </option>
          ))}
        </Select>
      </Field>
      {firstDraft && (
        <p role="status" className="text-sm wrap-anywhere text-ink-2">
          {set
            ? '必须填报 · ' + metricSetLabel(set.name) + (set.version > 0 ? ' · 第 ' + set.version + ' 版' : '')
            : choice === 'not_required'
              ? '保存后无需填报成果。'
              : proposed && !options.isFetching && !matched
                ? '未核对到原预选版本，请重新选择。'
                : '选定统计项目后必须填报成果。'}
        </p>
      )}
      {options.isError ? (
        <MetricReadError
          error={options.error}
          deniedTitle="无权查看可选统计项目"
          retry={() => void options.refetch()}
        />
      ) : options.isPending ? (
        <Skeleton className="h-5 w-40" />
      ) : options.hasNextPage ? (
        <LoadMore
          hasMore={!!options.hasNextPage}
          loading={options.isFetchingNextPage}
          onClick={() => void options.fetchNextPage()}
        />
      ) : null}
      {firstDraft ? (
        <>
          {firstDraft.offline && <p role="alert" className="text-sm text-warn-ink">当前离线。联网后再保存成果要求。</p>}
          <div className="flex gap-2">
            <Button type="button" block variant="secondary" disabled={firstDraft.busy} onClick={firstDraft.cancel}>取消</Button>
            <Button type="submit" block loading={firstDraft.busy} disabled={!canSave}>保存成果要求</Button>
          </div>
        </>
      ) : (
        <Button type="submit" variant="secondary" loading={save.isPending} disabled={!canSave}>
          保存成果统计项目
        </Button>
      )}
      {isApiError(save.error) && save.error.isForbidden && (
        <p role="alert" className="text-sm text-warn-ink">
          你没有设置成果要求的权限。请联系管理员核对权限后再试。
        </p>
      )}
      {save.isError && (
        <Button
          type="button"
          variant="secondary"
          onClick={() =>
            void queryClient.invalidateQueries({
              queryKey: outcomeKeys.selection(activityId),
            })
          }
        >
          重新读取当前选择
        </Button>
      )}
    </form>
  );
}

export function MetricSelectionSection({
  activityId,
  detail,
}: {
  activityId: string;
  detail: AppManagedActivityDetailDto;
}) {
  const selection = useMetricSelection(activityId);
  const me = useMe();
  const isInitiator = !!detail.initiator && detail.initiator.id === asText(me?.memberId);
  const writable =
    (isInitiator || me?.role === 'SUPER_ADMIN') &&
    detail.activity.statusCode === 'draft' &&
    detail.publishReview?.status !== 'pending';
  const value = selection.data;
  return (
    <Section title="成果统计项目">
      <Card>
        {selection.isPending ? (
          <Skeleton className="h-12" />
        ) : selection.isError || !value ? (
          <MetricReadError
            error={selection.error}
            deniedTitle="无权查看当前成果统计项目"
            retry={() => void selection.refetch()}
          />
        ) : (
          <>
            <p className="text-sm text-ink">
              {labelOf(METRIC_REQUIREMENT, value.metricRequirementCode)}
              {value.metricSetName ? ' · ' + metricSetLabel(value.metricSetName) : ''}
              {value.metricSetPointer?.version ? ' · 第 ' + value.metricSetPointer.version + ' 版' : ''}
            </p>
            {writable ? (
              <SelectionEditor
                key={activityId + ':' + value.metricSelectionRevision}
                activityId={activityId}
                organizationId={detail.activity.organizationId}
                revision={value.metricSelectionRevision}
                current={
                  value.metricSetPointer?.id ??
                  (value.metricRequirementCode === 'not_required' ? 'not_required' : '')
                }
              />
            ) : (
              <p className="mt-2 text-sm text-ink-2">仅可修改未处于发布审核中的自有草稿。</p>
            )}
          </>
        )}
      </Card>
    </Section>
  );
}
