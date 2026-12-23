import { useEffect, useRef, useState } from 'react';
import { isApiError } from '@/api/errors';
import type {
  AppSettlementWorkbenchResponseDto,
  AppTimeSettlementSourceDto,
  AppTimeSettlementWorkbenchDto,
} from '@/api/generated/app/types';
import { useAllocateAllTime, usePrepareTimeSettlement, useTimeSettlementWorkbench } from './api';

type Progress = { done: number; total: number; current?: AppTimeSettlementSourceDto };

// 两个工作台可能跨过一次解锁、重新生成或送审。只用同一份封场、草稿和修订。
function matchDraft(main?: AppSettlementWorkbenchResponseDto, time?: AppTimeSettlementWorkbenchDto) {
  const draft = time?.draft;
  const seal = main?.seal;
  const version = main?.draft;
  if (
    !draft?.sealCurrent ||
    !seal?.id ||
    !version?.id ||
    !time?.run ||
    !main?.run ||
    !Number.isSafeInteger(draft.version) ||
    !Number.isSafeInteger(draft.evidenceRevision) ||
    !Number.isSafeInteger(draft.populationRevision) ||
    !Number.isSafeInteger(draft.workflowRevision) ||
    time.activityId !== main.activityId ||
    time.run.settlementRunId !== main.run.id ||
    time.run.statusCode !== 'drafting' ||
    main.run.statusCode !== 'drafting' ||
    draft.settlementVersionId !== version.id ||
    draft.version !== version.version ||
    draft.evidenceSealId !== seal.id ||
    version.evidenceSealId !== seal.id ||
    draft.evidenceRevision !== seal.evidenceRevision ||
    draft.populationRevision !== seal.populationRevision ||
    draft.workflowRevision !== seal.workflowRevision ||
    time.contributionProof?.regimeCode !== 'policy_v1'
  )
    return;
  return draft;
}

export function usePolicyCloseout(
  activityId: string,
  main: AppSettlementWorkbenchResponseDto | undefined,
  enabled: boolean,
  automatic: boolean,
) {
  const query = useTimeSettlementWorkbench(activityId, enabled);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [attempt, setAttempt] = useState(0);
  const allocate = useAllocateAllTime(activityId, (done, total, current) =>
    setProgress({ done, total, current }),
  );
  const prepare = usePrepareTimeSettlement(activityId);
  const time = enabled && main?.activityId === activityId && query.isSuccess ? query.data : undefined;
  const draft = matchDraft(main, time);
  const latest = time?.latestRevision;
  const blockers = time?.blockers ?? [];
  const manualBlockers = blockers.filter(
    ({ code }) => code !== 'allocation_required' && code !== 'contribution_pending',
  );
  const pending = blockers.find(({ code }) => code === 'allocation_required')?.count ?? 0;
  const prepared =
    draft &&
    latest?.kindCode === 'draft' &&
    latest.activityId === activityId &&
    latest.settlementRunId === time?.run?.settlementRunId &&
    latest.settlementVersionId === draft.settlementVersionId &&
    latest.evidenceSealId === draft.evidenceSealId &&
    latest.evidenceRevision === draft.evidenceRevision &&
    latest.populationRevision === draft.populationRevision &&
    latest.workflowRevision === draft.workflowRevision &&
    latest.timeRevisionId &&
    latest.bucketContentHash &&
    time?.contributionProof?.pending === false &&
    time.ready &&
    blockers.length === 0
      ? latest
      : undefined;
  // 送审会复制一份只读的分类时长，版本号随之改变。审核期间不能退回显示考勤草稿的时长。
  const submittedRevision =
    latest?.kindCode === 'submitted' &&
    latest.activityId === activityId &&
    time?.activityId === activityId &&
    main?.run?.id &&
    latest.settlementRunId === main.run.id &&
    time.run?.settlementRunId === main.run.id &&
    latest.settlementVersionId === main.submitted?.id &&
    time.contributionProof?.revisionId === main.contributionProof?.revisionId &&
    latest.evidenceSealId === main.seal?.id &&
    latest.timeRevisionId
      ? latest
      : undefined;
  const proof = time?.contributionProof;
  const revision =
    prepared &&
    proof?.revisionId &&
    proof.revisionId === main?.contributionProof?.revisionId &&
    main?.contributionProof?.pending === false &&
    proof.recognizedPointsTotal != null &&
    proof.recognizedPointsTotal === main.contributionProof.recognizedPointsTotal
      ? prepared
      : undefined;
  const writing = allocate.isPending || prepare.isPending;
  // 新封场或换版后，不把之前失败的服务段带到新草稿。
  const current = (vars?: { expectedDraftVersion: number; expectedEvidenceSealId: string }) =>
    !!draft &&
    vars?.expectedDraftVersion === draft.version &&
    vars.expectedEvidenceSealId === draft.evidenceSealId;
  const allocationError = current(allocate.variables) ? allocate.error : null;
  const error = allocationError ?? (current(prepare.variables) ? prepare.error : null);
  const target =
    pending > 0 && isApiError(allocationError) && [20218, 20222].includes(allocationError.code)
      ? progress?.current
      : undefined;
  const stage = pending > 0 ? 'allocate' : 'prepare';
  // 每次进入草稿最多各执行一次。失败、读回仍未推进时停住，由用户确认重试。
  const attempted = useRef(new Set<string>());
  const key = JSON.stringify([
    activityId,
    draft?.settlementVersionId,
    draft?.evidenceSealId,
    main?.submitted?.id,
    attempt,
    stage,
  ]);
  const needsWork =
    !!draft &&
    !prepared &&
    manualBlockers.length === 0 &&
    blockers.every(({ count }) => Number.isSafeInteger(count) && count > 0);
  const canRun = automatic && needsWork && !writing && !error && !query.isFetching;
  useEffect(() => {
    if (
      !canRun ||
      !draft?.evidenceSealId ||
      draft.evidenceRevision == null ||
      draft.populationRevision == null ||
      draft.workflowRevision == null ||
      attempted.current.has(key)
    )
      return;
    attempted.current.add(key);
    const expected = { expectedDraftVersion: draft.version, expectedEvidenceSealId: draft.evidenceSealId };
    if (stage === 'allocate') {
      allocate.mutate({
        ...expected,
        expectedEvidenceRevision: draft.evidenceRevision,
        expectedPopulationRevision: draft.populationRevision,
        expectedWorkflowRevision: draft.workflowRevision,
        expectedPendingCount: pending,
      });
    } else {
      prepare.mutate({ ...expected, expectedTimeRevision: latest?.revision ?? 0 });
    }
  }, [canRun, key, draft, stage, allocate, pending, prepare, latest?.revision]);

  const resume = () => {
    allocate.reset();
    prepare.reset();
    setProgress(null);
    setAttempt((value) => value + 1);
    if (enabled) void query.refetch();
  };
  const stalled =
    stage === 'allocate'
      ? current(allocate.variables) && allocate.isSuccess
      : current(prepare.variables) && prepare.isSuccess;
  return {
    draft,
    revision,
    submittedRevision,
    refetch: query.refetch,
    target,
    progress,
    writing,
    resume,
    manualBlockers,
    pointsTotal: proof?.recognizedPointsTotal,
    error: enabled ? (query.error ?? error) : null,
    reading: enabled && (query.isPending || query.isFetching),
    calculating: writing || (canRun && !stalled),
    needsWork,
    allocationFailed: !!allocationError,
  };
}
