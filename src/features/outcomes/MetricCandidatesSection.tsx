import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '@/api/client';
import { isApiError } from '@/api/errors';
import type {
  AppActivityMetricCandidateDirectoryDto,
  AppCalculateActivityMetricCandidateDto,
} from '@/api/generated/app/types';
import { withSignal } from '@/api/transport';
import { fmtDateTime } from '@/lib/format';
import { useOperationKey } from '@/lib/operation-key';
import { useAppMutation } from '@/lib/query';
import { Button, ButtonLink, Card, ErrorState, Section, Skeleton, StatusBadge } from '@/ui';
import { outcomeKeys } from './api';

const FRESHNESS = {
  fresh: { label: '有效', tone: 'ok' },
  stale: { label: '已过期', tone: 'warn' },
  unavailable: { label: '不可用', tone: 'danger' },
} as const;

const RULE_NAMES = {
  actual_participant_count_v1: '实际参与人数',
  actual_participation_hours_v1: '实际参与时长',
};

const STATUS_MESSAGES: Record<
  Exclude<AppActivityMetricCandidateDirectoryDto['calculationStatus'], 'ready'>,
  string
> = {
  not_required: '本活动不要求填报统计项目，无需试算。',
  unconfigured: '尚未设置成果统计项目。请在活动设置中选择必填成果统计项目。',
  set_unavailable: '所选成果统计项目已不可用于计算，请联系后台管理员核对各项设置是否有效。',
  no_rules: '此成果统计项目没有可用的系统规则，请联系后台管理员为统计项目配置计算规则。',
  read_only: '当前活动状态或权限仅允许查看已保存的试算结果。',
};

export function MetricCandidatesSection({ activityId, isDraft }: { activityId: string; isDraft: boolean }) {
  const [params, setParams] = useSearchParams();
  const candidateId = params.get('candidate') ?? '';
  const [beforeRevision, setBeforeRevision] = useState<number>();
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [unconfirmed, setUnconfirmed] = useState<AppCalculateActivityMetricCandidateDto>();
  const operation = useOperationKey();
  const queryClient = useQueryClient();
  const directoryKey = ['outcomes', 'candidate-directory', activityId] as const;
  const detailKey = ['outcomes', 'candidate', activityId] as const;
  const directory = useQuery({
    queryKey: [...directoryKey, beforeRevision],
    queryFn: ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityMetricCandidatesControllerList(
          activityId,
          beforeRevision === undefined ? {} : { beforeRevision },
        ),
      ).then(({ data }) => data),
  });
  const detail = useQuery({
    queryKey: [...detailKey, candidateId],
    enabled: !!candidateId,
    staleTime: 0,
    queryFn: ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityMetricCandidatesControllerGet(activityId, candidateId),
      ).then(({ data }) => data),
  });

  const open = (id: string) => {
    if (candidateId === id) {
      void detail.refetch();
      return;
    }
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      next.set('candidate', id);
      return next;
    });
  };
  const calculate = useAppMutation({
    mutationFn: (body: AppCalculateActivityMetricCandidateDto) =>
      api.app
        .AppManagedActivityMetricCandidatesControllerCalculate(activityId, body)
        .then(({ data }) => data),
    successMessage: '已保存试算结果，尚未确认成果',
    onSuccess: (result) => {
      setUnconfirmed(undefined);
      operation.rotate();
      setBeforeRevision(undefined);
      void queryClient.invalidateQueries({ queryKey: outcomeKeys.all });
      open(result.candidateId);
    },
    onError: (error, body) => {
      if (!isApiError(error) || error.isNetwork || error.status >= 500) {
        setUnconfirmed(body);
        void queryClient.invalidateQueries({ queryKey: directoryKey });
        return;
      }
      setUnconfirmed(undefined);
      operation.rotate();
      if (error.isConflict || error.isNotFound || error.isForbidden)
        void queryClient.invalidateQueries({ queryKey: outcomeKeys.all });
    },
  });
  const data = directory.data;
  const rules = data?.rules ?? [];
  const bindingIds = rules
    .filter((rule) => selected[rule.metricDefinitionId] === rule.bindingId)
    .map((rule) => rule.bindingId);
  const canCalculate =
    data?.calculationStatus === 'ready' &&
    !directory.isFetching &&
    bindingIds.length > 0 &&
    data.latestCandidateRevision < 2147483647 &&
    data.latestOutcomeRevision < 2147483647;

  return (
    <Section title="系统试算结果">
      <Card className="space-y-4">
        {directory.isError ? (
          <ErrorState error={directory.error} onRetry={() => void directory.refetch()} />
        ) : !data ? (
          <Skeleton className="h-16" />
        ) : (
          <div className="space-y-2">
            {data.candidates.length === 0 && <p className="text-sm text-ink-2">尚无已保存的试算结果。</p>}
            {data.candidates.map((candidate) => (
              <Button
                key={candidate.candidateId}
                variant="secondary"
                aria-pressed={candidateId === candidate.candidateId}
                onClick={() => open(candidate.candidateId)}
              >
                第 {candidate.revision} 版 · {fmtDateTime(candidate.createdAt)}
              </Button>
            ))}
            {beforeRevision !== undefined && (
              <Button variant="secondary" onClick={() => setBeforeRevision(undefined)}>
                返回最新版本
              </Button>
            )}
            {data.nextBeforeRevision !== undefined && (
              <Button variant="secondary" onClick={() => setBeforeRevision(data.nextBeforeRevision)}>
                查看更早版本
              </Button>
            )}
          </div>
        )}
        {candidateId &&
          (detail.isError ? (
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          ) : detail.isFetching ? (
            <Skeleton className="h-16" />
          ) : (
            detail.data && (
              <div className="space-y-2 text-sm">
                <p>
                  第 {detail.data.revision} 版 · {fmtDateTime(detail.data.createdAt)}
                </p>
                <StatusBadge tone={FRESHNESS[detail.data.freshness]?.tone ?? 'neutral'}>
                  {FRESHNESS[detail.data.freshness]?.label ?? '状态待确认'}
                </StatusBadge>
                {detail.data.values.map((value) => (
                  <p key={value.metricDefinitionId}>
                    {rules.find((rule) => rule.metricDefinitionId === value.metricDefinitionId)?.name ??
                      RULE_NAMES[value.ruleCode]}
                    ：{value.value} {value.unitCode === 'count' ? '人' : '小时'}
                  </p>
                ))}
              </div>
            )
          ))}
        {unconfirmed ? (
          <div className="space-y-2 border-t border-hairline pt-3">
            <p role="status">未收到保存结果。可先查看试算结果列表；再次提交会核对上次的结果，不会重复生成。</p>
            <Button
              variant="secondary"
              loading={calculate.isPending}
              onClick={() => calculate.mutate(unconfirmed)}
            >
              核对原计算结果
            </Button>
          </div>
        ) : (
          data &&
          !directory.isError &&
          (data.calculationStatus === 'ready' ? (
            <form
              className="space-y-3 border-t border-hairline pt-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (
                  !canCalculate ||
                  calculate.isPending ||
                  !data.metricSetVersionId ||
                  !data.metricSetDefinitionHash
                )
                  return;
                calculate.mutate({
                  schemaVersion: 1,
                  operationKey: operation.key,
                  expectedCandidateRevision: data.latestCandidateRevision,
                  expectedOutcomeRevision: data.latestOutcomeRevision,
                  metricSetVersionId: data.metricSetVersionId,
                  metricSetDefinitionHash: data.metricSetDefinitionHash,
                  bindingIds,
                });
              }}
            >
              <fieldset disabled={calculate.isPending} className="space-y-2">
                <legend className="text-sm font-semibold">选择要计算的统计项目</legend>
                {rules.map((rule) => (
                  <label key={rule.bindingId} className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selected[rule.metricDefinitionId] === rule.bindingId}
                      onChange={(event) => {
                        const bindingId = event.target.checked ? rule.bindingId : '';
                        setSelected((current) => ({ ...current, [rule.metricDefinitionId]: bindingId }));
                        operation.rotate();
                      }}
                    />
                    {rule.name === RULE_NAMES[rule.ruleCode]
                      ? rule.name
                      : `${rule.name} · ${RULE_NAMES[rule.ruleCode]}`}
                  </label>
                ))}
              </fieldset>
              <Button
                type="submit"
                variant="secondary"
                disabled={!canCalculate}
                loading={calculate.isPending}
              >
                计算并保存试算结果
              </Button>
            </form>
          ) : (
            <div className="space-y-2 border-t border-hairline pt-3">
              <p className="text-sm text-ink-2">
                {data.calculationStatus === 'unconfigured' && !isDraft
                  ? '本活动未配置成果统计项目，离开草稿后不能在此补配。请联系后台管理员核对活动配置。'
                  : STATUS_MESSAGES[data.calculationStatus]}
              </p>
              {data.calculationStatus === 'unconfigured' && isDraft && (
                <ButtonLink to={`/manage/activities/${activityId}/setup`} variant="secondary">
                  打开活动设置
                </ButtonLink>
              )}
            </div>
          ))
        )}
      </Card>
    </Section>
  );
}
