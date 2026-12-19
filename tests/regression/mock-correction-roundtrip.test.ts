import { expect, test } from 'vitest';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/demo';
import { parseChangeSet } from '@/mock/handlers/time-corrections';

const call = (method: string, path: string, body?: Record<string, unknown>) => dispatch({ method, path, body });
const login = (username: string) => call('POST', '/api/auth/v1/login', { username, password: DEMO_PASSWORD });

test('a new mock time correction can be approved and prepared', async () => {
  resetDb();
  await login('chenlan');
  const template = getDb().timeCorrections.find((r) => r.requestId === 'tc-06-002')!;
  const change = JSON.parse(JSON.stringify(template.requestedChangeJson));
  change.timeCorrection.items[0].recognizedSeconds -= 60;
  expect(change.segments).toEqual([]);
  const parsed = parseChangeSet(change);
  expect(parsed.segments).toEqual([]);
  expect(parseChangeSet(parsed)).toEqual(parsed);
  const response = await call('POST', '/api/app/v1/my/managed-activities/act-06/time-corrections', {
    operationKey: 'audit-normal-correction-submit', requestTypeCode: 'time', participationIdentityId: null,
    reason: '核对现场记录后更正整场活动时长', requestedChangeJson: change,
  });
  const created = response.data as { requestId: string; requestVersion: number; baseSettlementVersionId: string; statusCode: string };
  expect(created.statusCode).toBe('pending');
  const stored = getDb().timeCorrections.find((r) => r.requestId === created.requestId)!;
  expect(stored.requestedChangeJson).toHaveProperty('segments', []);
  await login('admin');
  const approved = await call('POST', `/api/app/v1/my/managed-activities/act-06/time-corrections/${created.requestId}/review`, {
    actionCode: 'approve', expectedRequestVersion: created.requestVersion, note: '已核对，同意',
  });
  expect(approved.data).toMatchObject({ statusCode: 'approved' });
  const prepared = await call('POST', `/api/app/v1/my/managed-activities/act-06/time-corrections/${created.requestId}/prepare`, {
    operationKey: 'audit-normal-correction-prepare', expectedBaseSettlementVersionId: created.baseSettlementVersionId,
  });
  const application = prepared.data as { applicationId: string; postingBatchId: string };
  expect(stored.statusCode).toBe('applying');
  expect(stored.application).not.toBeNull();
  const commit = await call('POST', `/api/app/v1/my/managed-activities/act-06/time-corrections/${created.requestId}/commit`, {
    expectedBaseSettlementVersionId: created.baseSettlementVersionId,
    operationKey: 'audit-normal-correction-commit',
    correctionApplicationId: application.applicationId,
    postingBatchId: application.postingBatchId,
  });
  expect(commit.data).toMatchObject({ correctionStatus: 'applied' });
});
