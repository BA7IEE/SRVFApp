import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from '@/api/client';
import type {
  AppActivityMetricSetPointerDto,
  AppCalculateActivityMetricCandidateDto,
} from '@/api/generated/app/types';
import { withSignal } from '@/api/transport';
import { fmtDateTime } from '@/lib/format';
import { useOperationKey } from '@/lib/operation-key';
import { useAppMutation } from '@/lib/query';
import { Button, Card, ErrorState, Field, Input, Section, Skeleton, StatusBadge } from '@/ui';

const FRESHNESS = {
  fresh: { label: '有效', tone: 'ok' },
  stale: { label: '已过期', tone: 'warn' },
  unavailable: { label: '不可用', tone: 'danger' },
} as const;

export function MetricCandidatesSection({
  activityId,
  pointer,
  outcomeRevision,
}: {
  activityId: string;
  pointer: AppActivityMetricSetPointerDto | null;
  outcomeRevision: number | undefined;
}) {
  const [params, setParams] = useSearchParams();
  const candidateId = params.get('candidate') ?? '';
  const [lookup, setLookup] = useState(candidateId);
  const [bindings, setBindings] = useState('');
  const [revision, setRevision] = useState('0');
  const operation = useOperationKey();
  const detail = useQuery({
    queryKey: ['outcomes', 'candidate', activityId, candidateId],
    enabled: !!candidateId,
    staleTime: 0,
    queryFn: ({ signal }) =>
      withSignal(signal, () =>
        api.app.AppManagedActivityMetricCandidatesControllerGet(activityId, candidateId),
      ).then(({ data }) => data),
  });
  const open = (id: string) => {
    setLookup(id);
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
    successMessage: '指标候选已保存，未确认成果',
    onSuccess: (result) => {
      setRevision(String(result.revision));
      operation.rotate();
      open(result.candidateId);
    },
  });
  const bindingIds = bindings
    .trim()
    .split(/[\s,，]+/)
    .filter(Boolean);
  const canCalculate =
    /^\d+$/.test(revision) &&
    Number(revision) <= 2147483647 &&
    bindingIds.length > 0 &&
    bindingIds.length <= 100 &&
    new Set(bindingIds).size === bindingIds.length;

  return (
    <Section title="系统指标候选">
      <Card className="space-y-4">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (lookup.trim()) open(lookup.trim());
          }}
        >
          <Field label="候选编号" htmlFor="metric-candidate-id">
            <Input
              id="metric-candidate-id"
              value={lookup}
              onChange={(event) => setLookup(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="secondary" disabled={!lookup.trim()} loading={detail.isFetching}>
            查看候选
          </Button>
        </form>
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
                <StatusBadge tone={FRESHNESS[detail.data.freshness].tone}>
                  {FRESHNESS[detail.data.freshness].label}
                </StatusBadge>
                <p className="break-all">候选编号：{detail.data.candidateId}</p>
                {detail.data.values.map((value) => (
                  <p key={value.metricDefinitionId} className="break-all">
                    {value.ruleCode === 'actual_participant_count_v1' ? '实际参与人数' : '实际参与时长'}：
                    {value.value} {value.unitCode === 'count' ? '人' : '小时'}（{value.metricDefinitionId}）
                  </p>
                ))}
              </div>
            )
          ))}
        {pointer && outcomeRevision !== undefined && (
          <form
            className="space-y-3 border-t border-hairline pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canCalculate || calculate.isPending) return;
              calculate.mutate({
                schemaVersion: 1,
                operationKey: operation.key,
                expectedCandidateRevision: Number(revision),
                expectedOutcomeRevision: outcomeRevision,
                metricSetVersionId: pointer.id,
                metricSetDefinitionHash: pointer.definitionHash,
                bindingIds,
              });
            }}
          >
            <Field
              label="规则绑定编号"
              htmlFor="metric-rule-bindings"
              hint="填写配置方提供的编号，多个编号用逗号分隔。"
            >
              <Input
                id="metric-rule-bindings"
                value={bindings}
                disabled={calculate.isPending}
                onChange={(event) => {
                  setBindings(event.target.value);
                  operation.rotate();
                }}
              />
            </Field>
            <Field
              label="最新候选修订号"
              htmlFor="metric-candidate-revision"
              hint="首次计算填 0；否则填已知的最新修订号。"
            >
              <Input
                id="metric-candidate-revision"
                inputMode="numeric"
                value={revision}
                disabled={calculate.isPending}
                onChange={(event) => {
                  setRevision(event.target.value);
                  operation.rotate();
                }}
              />
            </Field>
            <Button type="submit" variant="secondary" disabled={!canCalculate} loading={calculate.isPending}>
              计算并保存候选
            </Button>
          </form>
        )}
      </Card>
    </Section>
  );
}
