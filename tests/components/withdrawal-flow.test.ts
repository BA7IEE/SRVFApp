import { expect, it } from 'vitest';
import { withdrawnDraft, offeredVersion, matchReceipt, type Target } from '@/features/settlement/withdrawal-guard';
import type { AppSettlementWorkbenchResponseDto } from '@/api/generated/app/types';

const target: Target = {
  identity: 1, activityId: 'a', runId: 'r', versionId: 'v', versionNumber: 2,
  title: '社区服务日', submittedAt: null, evidence: { evidenceSealId: 's',
    evidenceRevision: 0, populationRevision: 1, workflowRevision: 2, contentHash: 'a'.repeat(64) },
};
const board: AppSettlementWorkbenchResponseDto = {
  activityId: 'a', activityStatusCode: 'published', canUnlockAttendance: false, gaps: [],
  run: { id: 'r', statusCode: 'drafting', currentSubmittedVersion: 2 },
  draft: { id: 'd', version: 1, statusCode: 'draft', evidenceSealId: 's' },
  submitted: { id: 'v', version: 2, statusCode: 'voided', evidenceSealId: 's' },
  withdrawnVersionId: 'v',
};

it('两个标识互斥，作废本身不能当成撤回', () => {
  expect(offeredVersion('v', 'v', undefined)).toBe(true);
  expect(offeredVersion('v', 'v', 'old')).toBe(false);
  expect(withdrawnDraft(board, 'a')).toBe(true);
  for (const id of [undefined, 'other', '']) {
    expect(offeredVersion('v', id, undefined)).toBe(false);
    expect(withdrawnDraft({ ...board, withdrawnVersionId: id }, 'a')).toBe(false);
  }
  expect(withdrawnDraft({ ...board, withdrawableVersionId: 'v' }, 'a')).toBe(false);
  expect(withdrawnDraft(board, 'wrong')).toBe(false);
  expect(withdrawnDraft({ ...board, draft: null }, 'a')).toBe(false);
});

it('旧回执不能确认另一轮、另一版或另一活动', () => {
  const receipt = { activityId: 'a', settlementRunId: 'r', settlementVersionId: 'v',
    withdrawnAt: '2026-12-31T03:00:00Z', replayed: true };
  expect(matchReceipt(target, receipt)).toBe('matched');
  for (const change of [{ activityId: 'b' }, { settlementRunId: 'old' },
    { settlementVersionId: 'old' }, { withdrawnAt: '' }]) {
    expect(matchReceipt(target, { ...receipt, ...change })).toBe('unknown');
  }
});
