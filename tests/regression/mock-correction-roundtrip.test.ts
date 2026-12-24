import { expect, test } from 'vitest';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/demo';
import { parseChangeSet } from '@/mock/handlers/time-corrections';
import { pointsResult } from '@/features/settlement/correction-absence';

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

test('入账后单人改分，从提交、终审到入账都保留前次更正后的每一秒及其他人的结果', async () => {
  resetDb();
  await login('chenlan');
  const db = getDb();
  // 让另一个已绑定的演示用户担任发起人，模拟有名单读取权的独立审核人。
  db.activities.find((activity) => activity.id === 'act-06')!.initiatorMemberId = 'm-02';
  const settlement = db.settlement['act-06'];
  const clock = db.timeSettlement['act-06'];
  const base = db.timeCorrections.find((r) => r.requestId === 'tc-06-002')!.baseSettlementVersionId;
  const before = structuredClone(settlement.items[base]);
  // 演示队员 m-05 之前从 10 小时更正为 9 小时。手机取入账明细，后台保留原始结果。
  const prior = before.find((item) => item.memberId === 'm-05')!;
  const readItem = async () => {
    const response = await call('GET', '/api/app/v1/my/managed-activities/act-06/settlement/items');
    const { items } = response.data as { items: typeof before };
    return items.find((item) => item.identityId === prior.identityId)!;
  };
  const displayed = await readItem();
  expect(prior.recognizedServiceHours).toBe(10);
  expect(displayed.recognizedServiceHours).toBe(9);
  const reason = '现场补记贡献分';
  const score = prior.recognizedContributionPoints === 3.25 ? '3.50' : '3.25';
  const row = pointsResult(prior.identityId, {
    serviceHours: displayed.recognizedServiceHours!.toFixed(2),
    points: displayed.recognizedContributionPoints!,
    lateFlag: displayed.lateFlag!,
    earlyLeaveFlag: displayed.earlyLeaveFlag!,
  }, score, reason);
  const report = clock.correctionLedgers[base];
  const credits = (version: string) => clock.correctionLedgers[version].manifestEntries!
    .filter((entry) => entry.entryTypeCode === 'credit')
    .map(({ rootEntryId, secondsDelta }) => ({ rootEntryId, recognizedSeconds: secondsDelta }))
    .sort((a, b) => a.rootEntryId.localeCompare(b.rootEntryId));
  const items = credits(base);
  const requestedChangeJson = {
    schemaVersion: 2, results: [row], segments: [],
    timeCorrection: { baseSettlementVersionId: base, baseTimeLedgerHash: report.contentHash, items, reason },
  };
  const url = '/api/app/v1/my/managed-activities/act-06/time-corrections';
  const response = await call('POST', url, {
    operationKey: 'points-only-submit', requestTypeCode: 'points',
    participationIdentityId: prior.identityId, reason, requestedChangeJson,
  });
  const created = response.data as { requestId: string; requestVersion: number };
  expect(response.data).toMatchObject({ statusCode: 'pending' });
  const path = url + '/' + created.requestId;
  await login('linhai');
  const detail = await call('GET', path);
  expect(detail.data).toMatchObject({ viewerAction: 'review', requestTypeCode: 'points', requestedChangeJson });
  const review = await call('POST', path + '/review', {
    actionCode: 'approve', expectedRequestVersion: created.requestVersion, note: '已核对',
  });
  expect(review.data).toMatchObject({ statusCode: 'approved' });
  const prepared = await call('POST', path + '/prepare', {
    operationKey: 'points-only-prepare', expectedBaseSettlementVersionId: base,
  });
  const application = prepared.data as { applicationId: string; postingBatchId: string; settlementVersionId: string };
  const commit = await call('POST', path + '/commit', {
    expectedBaseSettlementVersionId: base, operationKey: 'points-only-commit',
    correctionApplicationId: application.applicationId, postingBatchId: application.postingBatchId,
  });
  expect(commit.data).toMatchObject({ correctionStatus: 'applied' });
  expect(settlement.items[base]).toEqual(before);
  expect(settlement.items[application.settlementVersionId]).toEqual(before.map((item) =>
    item.identityId === prior.identityId
      ? { ...item, recognizedContributionPoints: Number(score), adjustmentReason: reason }
      : item));
  expect(credits(application.settlementVersionId)).toEqual(items);
  expect(await readItem()).toMatchObject({
    recognizedServiceHours: 9, recognizedContributionPoints: Number(score), resultCode: 'present',
  });
});
