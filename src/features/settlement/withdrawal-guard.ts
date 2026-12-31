import type {
  AppCapabilityManagedDto, AppManagedActivityDetailDto, AppSettlementWorkbenchResponseDto,
  AppSettlementVersionDetailHeaderDto, AppSettlementVersionDetailResponseDto, AppSettlementWithdrawCommandDto, AppSettlementWithdrawResponseDto,
} from '@/api/generated/app/types';


type Board = AppSettlementWorkbenchResponseDto;
export type Command = Readonly<AppSettlementWithdrawCommandDto>;
export type Port = {
  identity: () => number;
  key: () => string;
  uncertain: (e: unknown) => boolean;
  rights: (activityId: string) => Promise<{
    capability: Pick<AppCapabilityManagedDto, 'canSubmitManagedAttendance'>;
    activity: Pick<AppManagedActivityDetailDto, 'myResponsibility'> & {
      activity: Pick<AppManagedActivityDetailDto['activity'], 'id' | 'title'>;
    };
  }>;
  board: (activityId: string, live: () => boolean) => Promise<Board>;
  detail: (activityId: string, versionId: string) => Promise<AppSettlementVersionDetailResponseDto['version']>;
  reserve?: (target: Target) => boolean;
  pendingReceipt?: boolean;
  reconcile?: (unconfirmed: boolean) => void;
  post: (body: Command, target: Target, signal: AbortSignal) => Promise<Receipt | null>;
};
export function projection(board: Board) {
  return { work: board, offered: board.withdrawableVersionId, withdrawn: board.withdrawnVersionId };
}
export function revisionAtPage(board: Board | undefined, activityId: string) {
  if (!board?.run?.id || !board.submitted?.id || board.activityId !== activityId) return;
  return { activityId, runId: board.run.id, versionId: board.submitted.id, versionNumber: board.submitted.version };
}

type Receipt = AppSettlementWithdrawResponseDto;
export function matchReceipt(target: Target, receipt: Receipt | null | undefined) {
  return receipt?.activityId === target.activityId && receipt.settlementRunId === target.runId &&
    receipt.settlementVersionId === target.versionId && typeof receipt.replayed === 'boolean' &&
    typeof receipt.withdrawnAt === 'string' && Number.isFinite(Date.parse(receipt.withdrawnAt))
    ? 'matched' : 'unknown';
}

type Rights = Awaited<ReturnType<Port['rights']>>;
export function offeredVersion(id: string, offered: string | null | undefined,
  withdrawn: string | null | undefined) {
  return !!id && offered === id && withdrawn == null;
}

export function isolateWithdrawal(code: number) {
  return code === 40300 || code === 30100 || code === 40100;
}

export function withdrawalTarget(
  activityId: string,
  identity: number,
  capability: Rights['capability'],
  activity: Rights['activity'],
  work: AppSettlementWorkbenchResponseDto,
  version: AppSettlementVersionDetailHeaderDto,
  withdrawableVersionId: string | null | undefined,
  withdrawnVersionId: string | null | undefined,
) {
  const duty = activity.myResponsibility;
  const { run, submitted } = work;
  const { evidenceSealId, evidenceRevision, populationRevision, workflowRevision, contentHash } = version;
  if (
    !activityId || activity.activity.id !== activityId || work.activityId !== activityId ||
    capability.canSubmitManagedAttendance !== true ||
    duty?.responsibilityType !== 'owner' || duty.canManageAttendance !== true ||
    run?.statusCode !== 'pending_first_review' || !run.id ||
    !submitted?.id || submitted.statusCode !== 'submitted' || version.statusCode !== 'submitted' ||
    !offeredVersion(submitted.id, withdrawableVersionId, withdrawnVersionId) ||
    !work.seal || work.seal.id !== evidenceSealId || work.seal.evidenceRevision !== evidenceRevision ||
    work.seal.populationRevision !== populationRevision || work.seal.workflowRevision !== workflowRevision ||
    run.currentSubmittedVersion !== submitted.version || submitted.version !== version.version ||
    version.id !== submitted.id || !evidenceSealId || submitted.evidenceSealId !== evidenceSealId ||
    work.gaps.some(gap => gap.gapCode === 'evidence_seal_stale') ||
    !contentHash?.trim() ||
    ![evidenceRevision, populationRevision, workflowRevision].every(n => Number.isSafeInteger(n))
  ) return null;
  return {
    identity, activityId, runId: run.id, versionId: version.id, versionNumber: version.version,
    title: activity.activity.title, submittedAt: version.submittedAt ?? submitted.submittedAt ?? null,
    evidence: { evidenceSealId, evidenceRevision, populationRevision, workflowRevision, contentHash },
  };
}

export type Target = NonNullable<ReturnType<typeof withdrawalTarget>>;

export function mayContinueWithdrawal(original: Target, fresh: Target | null, explicit: boolean) {
  return explicit && !!fresh && original.identity === fresh.identity &&
    original.activityId === fresh.activityId && original.runId === fresh.runId &&
    original.versionId === fresh.versionId && original.versionNumber === fresh.versionNumber &&
    original.title === fresh.title &&
    original.evidence.evidenceSealId === fresh.evidence.evidenceSealId &&
    original.evidence.evidenceRevision === fresh.evidence.evidenceRevision &&
    original.evidence.populationRevision === fresh.evidence.populationRevision &&
    original.evidence.workflowRevision === fresh.evidence.workflowRevision &&
    original.evidence.contentHash === fresh.evidence.contentHash;
}

// 仅表明这一版已撤回，不认领原操作。
export function withdrawnVersion(work: AppSettlementWorkbenchResponseDto,
  withdrawableVersionId: string | null | undefined,
  withdrawnVersionId: string | null | undefined, target: Pick<Target, 'activityId' | 'runId' | 'versionId' | 'versionNumber'>) {
  return withdrawableVersionId == null && !!target.versionId && work.activityId === target.activityId &&
    work.run?.id === target.runId && work.run.statusCode === 'drafting' &&
    work.submitted?.statusCode === 'voided' && work.submitted.id === target.versionId &&
    work.run.currentSubmittedVersion === work.submitted.version && work.submitted.version === target.versionNumber &&
    withdrawnVersionId === target.versionId;
}


export function withdrawnDraft(work: AppSettlementWorkbenchResponseDto | undefined, activityId: string) {
  const ref = revisionAtPage(work, activityId);
  if (!work || !ref || !work.draft?.id || work.draft.statusCode !== 'draft') return false;
  const { offered, withdrawn } = projection(work);
  return withdrawnVersion(work, offered, withdrawn, ref);
}
