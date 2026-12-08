import { beforeEach, describe, expect, it } from 'vitest';
import { hasValidInsurance } from '@/mock/domain/qualification';
import { rebuildLedger } from '@/mock/domain/ledger';
import { dispatch, getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';
import type {
  MockDb,
  MockSettlementItem,
  MockSettlementState,
  MockSettlementVersion,
  MockTimeSettlementState,
} from '@/mock/types';

const call = (
  method: string,
  path: string,
  body?: Record<string, unknown>,
  query?: Record<string, unknown>,
) => dispatch({ method, path, body, query });

const login = (username: string) => call('POST', '/api/auth/v1/login', { username, password: DEMO_PASSWORD });

async function expectCode(promise: Promise<unknown>, code: number): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

type Row = Record<string, unknown>;
const page = async (path: string, query?: Record<string, unknown>) =>
  (await call('GET', path, undefined, query)).data as {
    items: Row[];
    total: number;
    page: number;
    pageSize: number;
  };

// ───────────────────────── 测试夹具（不依赖其他域的 seed） ─────────────────────────

const VERSION_ID = 'sv-t1';
const SESSION_ID = 's-act-t1';

function version(
  id: string,
  no: number,
  statusCode: MockSettlementVersion['statusCode'],
  postingBatchId: string | null,
): MockSettlementVersion {
  return {
    id,
    version: no,
    statusCode,
    evidenceSealId: 'seal-t1',
    submittedAt: '2026-03-11T02:00:00.000Z',
    contentHash: `hash-${id}`,
    evidenceRevision: 1,
    populationRevision: 1,
    workflowRevision: 1,
    personCount: 2,
    sessionParticipationCount: 2,
    serviceSegmentCount: 2,
    resultRowCount: 2,
    priorVersionId: null,
    returnFromStage: null,
    returnReason: null,
    postingBatchId,
    createdAt: '2026-03-11T00:00:00.000Z',
  };
}

function item(identityId: string, memberId: string, hours: number, points: number): MockSettlementItem {
  return {
    identityId,
    sessionId: SESSION_ID,
    memberId,
    decisionCode: 'determined',
    resultCode: 'present',
    recognizedServiceHours: hours,
    recognizedContributionPoints: points,
    calculatedServiceHours: hours,
    calculatedContributionPoints: points,
    adjustmentReason: null,
    lateFlag: false,
    earlyLeaveFlag: false,
  };
}

function settlement(
  versions: MockSettlementVersion[],
  items: Record<string, MockSettlementItem[]>,
): MockSettlementState {
  return {
    run: {
      id: 'run-t1',
      statusCode: 'posted',
      currentDraftVersion: null,
      currentSubmittedVersion: null,
      currentPostedVersion: 1,
      currentClosureRevision: null,
    },
    seals: [],
    versions,
    items,
    closure: null,
    gaps: [],
  };
}

function timeSettlement(correctionSeconds: number): MockTimeSettlementState {
  const revisionId = 'tr-t1';
  const identityId = 'pi-act-t1-m-01';
  return {
    run: {
      settlementRunId: 'run-t1',
      statusCode: 'submitted',
      currentDraftVersion: null,
      currentSubmittedVersion: 1,
    },
    revisions: [
      {
        timeRevisionId: revisionId,
        activityId: 'act-t1',
        settlementRunId: 'run-t1',
        settlementVersionId: VERSION_ID,
        settlementVersion: 1,
        revision: 1,
        kindCode: 'submitted',
        sourceDraftTimeRevisionId: null,
        evidenceSealId: 'seal-t1',
        evidenceRevision: 1,
        populationRevision: 1,
        workflowRevision: 1,
        bucketContentHash: 'bucket-hash',
        contentHash: 'time-hash',
        bucketCount: 1,
        sourceCount: 1,
        postingBatchId: 'pb-t1',
        manifestId: 'mf-root-t1',
        createdAt: '2026-03-11T03:00:00.000Z',
      },
    ],
    buckets: {
      [revisionId]: [
        {
          bucketId: 'bucket-t1',
          timeRevisionId: revisionId,
          participationIdentityId: identityId,
          categoryCode: 'volunteer_service',
          calculatedSeconds: 23_400,
          recognizedSeconds: 23_400,
          rawCalculatedMilliseconds: null,
          rawRecognizedMilliseconds: '23400000',
          timePolicyVersionId: null,
          definitionHash: null,
          evaluatorVersion: null,
          quantumSeconds: null,
          hasAdjustment: false,
          emptyReasonCode: null,
        },
      ],
    },
    bucketSources: {},
    allocations: [],
    ledger: {
      [revisionId]: [
        {
          id: 'tle-t1',
          bucketId: 'bucket-t1',
          participationIdentityId: identityId,
          categoryCode: 'volunteer_service',
          recognizedSeconds: 23_400,
        },
      ],
    },
    correctionLedgers: {
      [VERSION_ID]: {
        manifestId: 'mf-corr-t1',
        postingBatchId: 'pb-corr-t1',
        settlementVersionId: VERSION_ID,
        baseSettlementVersionId: VERSION_ID,
        rootManifestId: 'mf-root-t1',
        predecessorManifestId: null,
        contentHash: 'corr-hash',
        entries: [
          {
            id: 'tce-t1',
            rootEntryId: 'tle-t1',
            reversesCorrectionEntryId: null,
            participationIdentityId: identityId,
            categoryCode: 'volunteer_service',
            entryTypeCode: 'reversal',
            secondsDelta: correctionSeconds,
          },
        ],
        createdAt: '2026-03-12T00:00:00.000Z',
      },
    },
    shadow: {},
  };
}

/** 清空与本域相关的集合，搭一个独立的测试活动与两位参与人。 */
function scaffold(): MockDb {
  const db = getDb();
  db.settlement = {};
  db.timeSettlement = {};
  db.ledger = [];
  db.timeProof = [];
  db.notifications = [];
  db.notificationReads = {};
  db.contents = [];
  db.certificates = [];
  db.insurances = [];
  db.wechatSubscriptionQuotas = {};

  const templateActivity = db.activities.find((activity) => activity.id === 'act-06');
  const templateSession = db.sessions.find((session) => session.id === 's-06a');
  if (!templateActivity || !templateSession) throw new Error('缺少基础演示数据');
  db.activities.push({
    ...templateActivity,
    id: 'act-t1',
    code: 'A-TEST-01',
    title: '测试活动',
    statusCode: 'completed',
    closureStatus: 'closed',
    startAt: '2026-03-10T00:00:00.000Z',
    endAt: '2026-03-10T10:00:00.000Z',
  });
  db.sessions.push({
    ...templateSession,
    id: SESSION_ID,
    activityId: 'act-t1',
    startAt: '2026-03-10T00:00:00.000Z',
    endAt: '2026-03-10T10:00:00.000Z',
  });
  for (const memberId of ['m-01', 'm-02']) {
    db.participations.push({
      id: `pi-act-t1-${memberId}`,
      activityId: 'act-t1',
      sessionId: SESSION_ID,
      memberId,
      registrationId: `r-act-t1-${memberId}`,
      positionId: null,
      attendanceRoleCode: 'member',
      statusCode: 'active',
      revision: 1,
      createdAt: '2026-03-01T00:00:00.000Z',
    });
  }
  return db;
}

beforeEach(() => {
  resetDb();
});

// ───────────────────────── 账本与时长证明 ─────────────────────────

describe('参与账本', () => {
  it('汇总与分录由已入账的结算版本推导；未入账的送审版本计入在途', async () => {
    const db = scaffold();
    db.settlement['act-t1'] = settlement(
      [version(VERSION_ID, 1, 'posted', 'pb-t1'), version('sv-t2', 2, 'submitted', null)],
      {
        [VERSION_ID]: [item('pi-act-t1-m-01', 'm-01', 6.5, 2), item('pi-act-t1-m-02', 'm-02', 3, 1)],
        'sv-t2': [item('pi-act-t1-m-01', 'm-01', 8, 3)],
      },
    );
    rebuildLedger(db);

    await login('chenlan');
    const summary = (await call('GET', '/api/app/v1/my/participation-summary')).data as {
      totalServiceHours: string;
      activityCount: number;
      recordCount: number;
      contributionPoints: string;
      ledgerTotals: Record<string, string>;
    };
    expect(summary).toMatchObject({
      totalServiceHours: '6.5',
      activityCount: 1,
      recordCount: 1,
      contributionPoints: '2',
      ledgerTotals: {
        committedServiceHours: '6.5',
        committedContributionPoints: '2',
        inFlightServiceHours: '8',
        inFlightContributionPoints: '3',
      },
    });

    const ledger = await page('/api/app/v1/my/participation-ledger');
    expect(ledger.total).toBe(2);
    const serviceKey = ledger.items.find((entry) => entry.entryTypeCode === 'service_credit')?.entryKey;
    expect(typeof serviceKey).toBe('string');
    expect(ledger.items[1]).not.toHaveProperty('attendanceSegments');
    const detail = await page('/api/app/v1/my/participation-ledger', { entryKey: serviceKey });
    expect(detail.total).toBe(1);
    expect(detail.items[0]).toMatchObject({ entryKey: serviceKey, attendanceSegments: [] });
    const foreignKey = db.ledger.find((entry) => entry.memberId === 'm-02')?.entryKey;
    expect(foreignKey).toBeDefined();
    expect((await page('/api/app/v1/my/participation-ledger', { entryKey: foreignKey })).total).toBe(0);
    expect(ledger.items.map((entry) => entry.entryTypeCode)).toEqual([
      'contribution_credit',
      'service_credit',
    ]);
    expect(ledger.items[1]).toMatchObject({
      ledgerDate: '2026-03-10',
      serviceHoursDelta: 6.5,
      creditedPointsDelta: 0,
      activityId: 'act-t1',
      sessionId: SESSION_ID,
    });
    expect(ledger.items[0]).toMatchObject({
      recognizedPointsDelta: 2,
      creditedPointsDelta: 2,
      cappedOutPointsDelta: 0,
    });
    // 不返回 memberId 等内部字段。
    expect(ledger.items[0]).not.toHaveProperty('memberId');

    // 只看得到本人；按活动过滤。
    const other = await page('/api/app/v1/my/participation-ledger');
    expect(other.items.every((entry) => entry.participationIdentityId === 'pi-act-t1-m-01')).toBe(true);
    expect((await page('/api/app/v1/my/participation-ledger', { activityId: 'act-06' })).total).toBe(0);
  });

  it('分录按账本日升序分页', async () => {
    const db = scaffold();
    db.settlement['act-t1'] = settlement([version(VERSION_ID, 1, 'posted', 'pb-t1')], {
      [VERSION_ID]: [item('pi-act-t1-m-01', 'm-01', 6.5, 2), item('pi-act-t1-m-02', 'm-02', 3, 1)],
    });
    rebuildLedger(db);

    await login('chenlan');
    const first = await page('/api/app/v1/my/participation-ledger', { page: 1, pageSize: 1 });
    expect(first).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(first.items.map((entry) => entry.entryTypeCode)).toEqual(['contribution_credit']);
    const second = await page('/api/app/v1/my/participation-ledger', { page: 2, pageSize: 1 });
    expect(second.items.map((entry) => entry.entryTypeCode)).toEqual(['service_credit']);
    expect((await page('/api/app/v1/my/participation-ledger', { page: 3, pageSize: 1 })).items).toEqual([]);
  });

  it('更正账本：冲销为负值入账本，证明分项同步扣减', async () => {
    const db = scaffold();
    db.settlement['act-t1'] = settlement([version(VERSION_ID, 1, 'posted', 'pb-t1')], {
      [VERSION_ID]: [item('pi-act-t1-m-01', 'm-01', 6.5, 2), item('pi-act-t1-m-02', 'm-02', 3, 1)],
    });
    db.timeSettlement['act-t1'] = timeSettlement(-1_800);
    rebuildLedger(db);

    await login('chenlan');
    const ledger = await page('/api/app/v1/my/participation-ledger');
    const reversal = ledger.items.find((entry) => entry.entryTypeCode === 'service_reversal');
    expect(reversal).toMatchObject({
      serviceHoursDelta: -0.5,
      creditedPointsDelta: 0,
      ledgerDate: '2026-03-10',
    });

    const summary = (await call('GET', '/api/app/v1/my/participation-summary')).data as {
      ledgerTotals: Record<string, string>;
    };
    expect(summary.ledgerTotals.committedServiceHours).toBe('6');

    const proof = (
      await call('GET', '/api/app/v1/my/participation-time-proof', undefined, {
        dateFrom: '2026-01-01',
        dateTo: '2026-12-31',
      })
    ).data as {
      proofVersion: number;
      cutoverReceiptId: string;
      cutoverAt: string;
      legacyRecognizedSeconds: number;
      volunteerServiceSeconds: number;
      trainingSeconds: number;
      organizationSeconds: number;
      nonCreditableSeconds: number;
      eligibleServiceSeconds: number;
      proofSetHash: string;
      isPubliclyVerifiable: boolean;
      provenance: string;
      total: number;
      items: Row[];
    };
    expect(proof).toMatchObject({
      proofVersion: 1,
      cutoverAt: '2025-12-31T16:00:00.000Z',
      legacyRecognizedSeconds: 0,
      volunteerServiceSeconds: 21_600,
      trainingSeconds: 0,
      organizationSeconds: 0,
      nonCreditableSeconds: 0,
      eligibleServiceSeconds: 21_600,
      isPubliclyVerifiable: false,
      provenance: 'database_cutover_root_binding_v1',
      total: 2,
    });
    expect(proof.cutoverReceiptId).toBeTruthy();
    expect(proof.proofSetHash).toMatch(/^[a-f0-9]{64}$/u);
    // 更正分录没有根清单（null），排序时排在同日的根分录之前。
    expect(proof.items.map((row) => row.recognizedSeconds)).toEqual([-1_800, 23_400]);
    expect(proof.items[0]).toMatchObject({
      sourceCategoryCode: 'volunteer_service',
      sourceMode: 'classified_time_ledger',
      rootManifestId: null,
      latestCorrectionManifestId: 'mf-corr-t1',
      sourceEntryId: 'tce-t1',
    });
    expect(proof.items[1]).toMatchObject({
      rootManifestId: 'mf-root-t1',
      latestCorrectionManifestId: 'mf-corr-t1',
      sourceEntryId: 'tle-t1',
    });

    // 汇总的正式时长口径：志愿服务 + 历史认定服务。
    const summaryAfter = (await call('GET', '/api/app/v1/my/participation-summary')).data as {
      totalServiceHours: string;
    };
    expect(summaryAfter.totalServiceHours).toBe('6');
  });

  it('没有分类时长账本时，证明退回旧链的结算认定时长', async () => {
    const db = scaffold();
    db.settlement['act-t1'] = settlement([version(VERSION_ID, 1, 'posted', 'pb-t1')], {
      [VERSION_ID]: [item('pi-act-t1-m-01', 'm-01', 6.5, 2), item('pi-act-t1-m-02', 'm-02', 3, 1)],
    });
    rebuildLedger(db);

    await login('chenlan');
    const proof = (
      await call('GET', '/api/app/v1/my/participation-time-proof', undefined, {
        dateFrom: '2026-03-01',
        dateTo: '2026-03-31',
      })
    ).data as {
      legacyRecognizedSeconds: number;
      eligibleServiceSeconds: number;
      items: Row[];
    };
    expect(proof).toMatchObject({ legacyRecognizedSeconds: 23_400, eligibleServiceSeconds: 23_400 });
    expect(proof.items).toHaveLength(1);
    expect(proof.items[0]).toMatchObject({
      sourceCategoryCode: 'legacy_recognized_service',
      sourceMode: 'legacy_ledger',
      rootManifestId: null,
      recognizedSeconds: 23_400,
    });

    // 范围外没有分项。
    const outside = (
      await call('GET', '/api/app/v1/my/participation-time-proof', undefined, {
        dateFrom: '2026-04-01',
        dateTo: '2026-04-30',
      })
    ).data as { total: number; items: Row[] };
    expect(outside).toMatchObject({ total: 0, items: [] });
  });

  it('时长证明校验日期范围与分页，摘要随范围变化', async () => {
    const db = scaffold();
    db.settlement['act-t1'] = settlement([version(VERSION_ID, 1, 'posted', 'pb-t1')], {
      [VERSION_ID]: [item('pi-act-t1-m-01', 'm-01', 6.5, 2), item('pi-act-t1-m-02', 'm-02', 3, 1)],
    });
    rebuildLedger(db);
    await login('chenlan');

    const proof = (path: string, query: Record<string, unknown>) => call('GET', path, undefined, query);
    await expectCode(proof('/api/app/v1/my/participation-time-proof', { dateFrom: '2026-01-01' }), 20238);
    await expectCode(
      proof('/api/app/v1/my/participation-time-proof', { dateFrom: '2026-02-30', dateTo: '2026-03-31' }),
      20238,
    );
    await expectCode(
      proof('/api/app/v1/my/participation-time-proof', { dateFrom: '2026-03-31', dateTo: '2026-03-01' }),
      20238,
    );
    await expectCode(
      proof('/api/app/v1/my/participation-time-proof', { dateFrom: '2026-01-01', dateTo: '2027-01-02' }),
      20238,
    );
    await expectCode(
      proof('/api/app/v1/my/participation-time-proof', {
        dateFrom: '2026-01-01',
        dateTo: '2026-12-31',
        pageSize: 101,
      }),
      20238,
    );
    await expectCode(
      proof('/api/app/v1/my/participation-time-proof', {
        dateFrom: '2026-01-01',
        dateTo: '2026-12-31',
        page: 0,
      }),
      20238,
    );

    // 摘要跟的是集合本身：同一批分项在不同范围下相同，集合变了才变。
    const full = (
      await proof('/api/app/v1/my/participation-time-proof', { dateFrom: '2026-01-01', dateTo: '2026-12-31' })
    ).data as { proofSetHash: string };
    const narrow = (
      await proof('/api/app/v1/my/participation-time-proof', { dateFrom: '2026-03-01', dateTo: '2026-03-31' })
    ).data as { proofSetHash: string };
    const empty = (
      await proof('/api/app/v1/my/participation-time-proof', { dateFrom: '2026-04-01', dateTo: '2026-04-30' })
    ).data as { proofSetHash: string };
    expect(narrow.proofSetHash).toBe(full.proofSetHash);
    expect(empty.proofSetHash).not.toBe(full.proofSetHash);

    // 林海只看到自己的分项。
    await login('linhai');
    const other = (
      await proof('/api/app/v1/my/participation-time-proof', { dateFrom: '2026-01-01', dateTo: '2026-12-31' })
    ).data as { total: number; eligibleServiceSeconds: number };
    expect(other).toMatchObject({ total: 1, eligibleServiceSeconds: 10_800 });
  });

  it('未登录一律 40100', async () => {
    scaffold();
    await expectCode(call('GET', '/api/app/v1/my/participation-summary'), 40100);
    await expectCode(call('GET', '/api/app/v1/my/participation-ledger'), 40100);
    await expectCode(
      call('GET', '/api/app/v1/my/participation-time-proof', undefined, {
        dateFrom: '2026-01-01',
        dateTo: '2026-12-31',
      }),
      40100,
    );
  });
});

// ───────────────────────── 保险 ─────────────────────────

describe('自购保险', () => {
  const create = (body: Record<string, unknown>) => call('POST', '/api/app/v1/me/insurances', body);

  it('新增 → 改期（重置审核）→ 删除（软删），版本号与错误码按后端', async () => {
    scaffold();
    await login('zhoumo');

    const created = (
      await create({
        insurerName: ' 测试保险 ',
        policyNumber: 'T-0001',
        coverageStart: '2026-06-01',
        coverageEnd: '2027-05-31',
      })
    ).data as Row;
    expect(created).toMatchObject({
      insurerName: '测试保险',
      policyNumber: 'T-0001',
      coverageStart: '2026-06-01T00:00:00.000Z',
      coverageEnd: '2027-05-31T00:00:00.000Z',
      reviewStatusCode: 'pending',
      version: 0,
      reviewedAt: null,
    });
    const id = created.id as string;

    // 起保晚于到期 26010；必填缺失 40000。
    await expectCode(
      create({
        insurerName: '测试保险',
        policyNumber: 'T-0002',
        coverageStart: '2027-06-01',
        coverageEnd: '2027-05-31',
      }),
      26010,
    );
    await expectCode(create({ insurerName: '', policyNumber: 'T-0002', coverageEnd: '2027-05-31' }), 40000);
    await expectCode(create({ insurerName: '测试保险', policyNumber: 'T-0002' }), 40000);

    // 等值更新是空操作：版本与审核状态都不动。
    const noop = (
      await call('PATCH', `/api/app/v1/me/insurances/${id}`, {
        expectedVersion: 0,
        coverageEnd: '2027-05-31',
      })
    ).data as Row;
    expect(noop).toMatchObject({ version: 0, reviewStatusCode: 'pending' });

    // 旧版本 26011；实质变更后版本 +1、审核回到 pending。
    await expectCode(
      call('PATCH', `/api/app/v1/me/insurances/${id}`, { expectedVersion: 3, coverageEnd: '2027-06-30' }),
      26011,
    );
    await expectCode(call('PATCH', `/api/app/v1/me/insurances/${id}`, { coverageEnd: '2027-06-30' }), 40000);
    await expectCode(
      call('PATCH', `/api/app/v1/me/insurances/${id}`, { expectedVersion: 0, coverageStart: '2027-07-01' }),
      26010,
    );
    const updated = (
      await call('PATCH', `/api/app/v1/me/insurances/${id}`, {
        expectedVersion: 0,
        coverageEnd: '2027-06-30',
      })
    ).data as Row;
    expect(updated).toMatchObject({
      coverageEnd: '2027-06-30T00:00:00.000Z',
      version: 1,
      reviewStatusCode: 'pending',
    });

    // 删除：软删、版本 +1、保留审核结论；之后查不到（26001）。
    const deleted = (
      await call('DELETE', `/api/app/v1/me/insurances/${id}`, undefined, { expectedVersion: 1 })
    ).data as Row;
    expect(deleted).toMatchObject({ version: 2, reviewStatusCode: 'pending' });
    await expectCode(
      call('DELETE', `/api/app/v1/me/insurances/${id}`, undefined, { expectedVersion: 1 }),
      26001,
    );
    await expectCode(call('PATCH', `/api/app/v1/me/insurances/${id}`, { expectedVersion: 2 }), 26001);
    expect((await page('/api/app/v1/me/insurances')).items.some((row) => row.id === id)).toBe(false);
  });

  it('只读写本人记录；他人记录统一 26001', async () => {
    const db = scaffold();
    db.insurances.push({
      id: 'ins-other',
      memberId: 'm-01',
      insurerName: '他人保险',
      policyNumber: 'X-1',
      coverageStart: '2026-01-01',
      coverageEnd: '2026-12-31',
      createdAt: '2026-01-01T00:00:00.000Z',
      reviewStatusCode: 'approved',
      version: 1,
      reviewedAt: '2026-01-02T00:00:00.000Z',
      deletedAt: null,
    });
    await login('zhoumo');
    expect((await page('/api/app/v1/me/insurances')).total).toBe(0);
    await expectCode(
      call('PATCH', '/api/app/v1/me/insurances/ins-other', { expectedVersion: 1, insurerName: '改' }),
      26001,
    );
    await expectCode(
      call('DELETE', '/api/app/v1/me/insurances/ins-other', undefined, { expectedVersion: 1 }),
      26001,
    );
    await expectCode(call('PATCH', '/api/app/v1/me/insurances/ins-missing', { expectedVersion: 0 }), 26001);
  });

  it('演示数据与保险资格判定自洽', () => {
    const db = getDb();
    const activity = (id: string) => db.activities.find((candidate) => candidate.id === id)!;
    // 陈岚：覆盖全年的已审核保单。
    expect(hasValidInsurance(db, 'm-01', activity('act-02'))).toBe(true);
    // 林海：保单已审核，覆盖进行中的夜巡与三天后的赛事保障（演示账号能走通「上传附件后提交报名」）。
    expect(hasValidInsurance(db, 'm-02', activity('act-01'))).toBe(true);
    expect(hasValidInsurance(db, 'm-02', activity('act-02'))).toBe(true);
    // 周沫：只有待审核与已过期保单。
    expect(hasValidInsurance(db, 'm-03', activity('act-01'))).toBe(false);
    expect(hasValidInsurance(db, 'm-03', activity('act-02'))).toBe(false);
  });
});

// ───────────────────────── 证书 ─────────────────────────

describe('我的证书', () => {
  it('只返回本人证书，按创建时间倒序，可按状态过滤', async () => {
    const db = scaffold();
    const base = {
      standardId: 'std-first-aid',
      standardName: '救护员证',
      certCategoryCode: 'first_aid',
      issuingOrg: '测试机构',
      issuedAt: '2026-01-01T00:00:00.000Z',
      isInternal: false,
      verifyNote: null,
      verifiedAt: null,
    };
    db.certificates.push(
      {
        id: 'cert-a',
        memberId: 'm-01',
        ...base,
        certLevelCode: null,
        certNumber: 'A-1',
        expiredAt: null,
        certStatusCode: 'verified',
        createdAt: '2026-01-02T00:00:00.000Z',
      },
      {
        id: 'cert-b',
        memberId: 'm-01',
        ...base,
        certLevelCode: '中级',
        certNumber: null,
        expiredAt: '2026-02-01T00:00:00.000Z',
        certStatusCode: 'pending',
        createdAt: '2026-01-03T00:00:00.000Z',
      },
      {
        id: 'cert-c',
        memberId: 'm-02',
        ...base,
        certLevelCode: null,
        certNumber: 'C-1',
        expiredAt: null,
        certStatusCode: 'verified',
        createdAt: '2026-01-04T00:00:00.000Z',
      },
    );
    await login('chenlan');

    const all = await page('/api/app/v1/my/certificates');
    expect(all.items.map((row) => row.id)).toEqual(['cert-b', 'cert-a']);
    expect(all.items[0]).toMatchObject({
      certLevelCode: '中级',
      certNumber: null,
      expiredAt: '2026-02-01T00:00:00.000Z',
      certStatusCode: 'pending',
      isInternal: false,
    });
    expect(all.items[1]).toMatchObject({ certLevelCode: null, certNumber: 'A-1', expiredAt: null });
    expect(all.items[0]).not.toHaveProperty('memberId');

    expect(
      (await page('/api/app/v1/my/certificates', { certStatusCode: 'verified' })).items.map((row) => row.id),
    ).toEqual(['cert-a']);
    expect((await page('/api/app/v1/my/certificates', { certStatusCode: 'rejected' })).total).toBe(0);
    await expectCode(
      call('GET', '/api/app/v1/my/certificates', undefined, { certStatusCode: 'unknown' }),
      40000,
    );
  });
});

// ───────────────────────── 通知 ─────────────────────────

describe('通知', () => {
  function seedNotifications(db: MockDb): void {
    const base = { body: '正文', targetMemberId: null, visibleOrganizationIds: undefined };
    db.notifications.push(
      {
        id: 'n-member-old',
        ...base,
        title: '旧通知',
        notificationTypeCode: 'general',
        visibilityCode: 'member',
        pinned: false,
        publishedAt: '2026-03-01T00:00:00.000Z',
        createdAt: '2026-03-01T00:00:00.000Z',
      },
      {
        id: 'n-member-new',
        ...base,
        title: '新通知',
        notificationTypeCode: 'activity-reminder',
        visibilityCode: 'member',
        pinned: false,
        publishedAt: '2026-03-03T00:00:00.000Z',
        createdAt: '2026-03-03T00:00:00.000Z',
      },
      {
        id: 'n-member-pin',
        ...base,
        title: '置顶通知',
        notificationTypeCode: 'emergency',
        visibilityCode: 'member',
        pinned: true,
        publishedAt: '2026-03-02T00:00:00.000Z',
        createdAt: '2026-03-02T00:00:00.000Z',
      },
      {
        id: 'n-formal',
        ...base,
        title: '正式队员通知',
        notificationTypeCode: 'activity-published',
        visibilityCode: 'formal_member',
        pinned: false,
        publishedAt: '2026-03-04T00:00:00.000Z',
        createdAt: '2026-03-04T00:00:00.000Z',
      },
      {
        id: 'n-dept',
        ...base,
        title: '培训部通知',
        notificationTypeCode: 'general',
        visibilityCode: 'department',
        visibleOrganizationIds: ['org-training'],
        pinned: false,
        publishedAt: '2026-03-05T00:00:00.000Z',
        createdAt: '2026-03-05T00:00:00.000Z',
      },
      {
        id: 'n-mgmt',
        ...base,
        title: '管理层通知',
        notificationTypeCode: 'general',
        visibilityCode: 'management',
        pinned: false,
        publishedAt: '2026-03-06T00:00:00.000Z',
        createdAt: '2026-03-06T00:00:00.000Z',
      },
      {
        id: 'n-to-01',
        ...base,
        title: '给陈岚的定向通知',
        notificationTypeCode: 'registration-result',
        visibilityCode: 'member',
        pinned: false,
        publishedAt: '2026-03-07T00:00:00.000Z',
        createdAt: '2026-03-07T00:00:00.000Z',
        targetMemberId: 'm-01',
      },
      {
        id: 'n-to-02',
        ...base,
        title: '给林海的定向通知',
        notificationTypeCode: 'expiry-reminder',
        visibilityCode: 'member',
        pinned: false,
        publishedAt: '2026-03-08T00:00:00.000Z',
        createdAt: '2026-03-08T00:00:00.000Z',
        targetMemberId: 'm-02',
      },
    );
  }

  it('按可见档与定向过滤：正式队员兼培训部、志愿者、他人定向各不相同', async () => {
    const db = scaffold();
    seedNotifications(db);
    const ids = async () =>
      (await page('/api/app/v1/notifications', { pageSize: 50 })).items.map((row) => row.id);

    await login('chenlan'); // 正式队员，组织：城市队 + 培训部
    expect(await ids()).toEqual([
      'n-member-pin',
      'n-to-01',
      'n-dept',
      'n-formal',
      'n-member-new',
      'n-member-old',
    ]);

    await login('linhai'); // 正式队员，组织：山地队
    expect(await ids()).toEqual(['n-member-pin', 'n-to-02', 'n-formal', 'n-member-new', 'n-member-old']);

    await login('zhoumo'); // 志愿者
    expect(await ids()).toEqual(['n-member-pin', 'n-member-new', 'n-member-old']);

    // 详情与标记已读：不可见与不存在统一 31001。
    await expectCode(call('GET', '/api/app/v1/notifications/n-to-01'), 31001);
    await expectCode(call('POST', '/api/app/v1/notifications/n-to-01/read'), 31001);
    await expectCode(call('GET', '/api/app/v1/notifications/n-mgmt'), 31001);
    await expectCode(call('GET', '/api/app/v1/notifications/n-missing'), 31001);
  });

  it('置顶优先、其余按发布时间倒序；分页', async () => {
    const db = scaffold();
    seedNotifications(db);
    await login('zhoumo');
    const first = await page('/api/app/v1/notifications', { page: 1, pageSize: 2 });
    expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(first.items.map((row) => row.id)).toEqual(['n-member-pin', 'n-member-new']);
    const second = await page('/api/app/v1/notifications', { page: 2, pageSize: 2 });
    expect(second.items.map((row) => row.id)).toEqual(['n-member-old']);
  });

  it('未读数 = 可见 − 本人已读；标记已读幂等', async () => {
    const db = scaffold();
    seedNotifications(db);
    db.notificationReads['u-03'] = ['n-member-old'];
    await login('zhoumo');

    const unread = () =>
      call('GET', '/api/app/v1/notifications/unread-count').then(
        (result) => (result.data as { unreadCount: number }).unreadCount,
      );
    expect(await unread()).toBe(2);

    const list = await page('/api/app/v1/notifications');
    expect(list.items.find((row) => row.id === 'n-member-old')?.read).toBe(true);
    expect(list.items.find((row) => row.id === 'n-member-new')?.read).toBe(false);

    // 详情不自动已读。
    const detail = (await call('GET', '/api/app/v1/notifications/n-member-new')).data as Row;
    expect(detail).toMatchObject({
      id: 'n-member-new',
      body: '正文',
      visibilityCode: 'member',
      pinned: false,
      read: false,
      notificationTypeCode: 'activity-reminder',
    });
    expect(await unread()).toBe(2);

    expect((await call('POST', '/api/app/v1/notifications/n-member-new/read')).data).toEqual({ read: true });
    expect((await call('POST', '/api/app/v1/notifications/n-member-new/read')).data).toEqual({ read: true });
    expect(db.notificationReads['u-03']).toEqual(['n-member-old', 'n-member-new']);
    expect(await unread()).toBe(1);
    expect((await call('GET', '/api/app/v1/notifications/n-member-new')).data).toMatchObject({ read: true });

    // 别人的已读记录不影响我。
    await login('linhai');
    expect(await unread()).toBe(5);
  });

  it('微信订阅配额：查询为 0，授权累加并封顶 5', async () => {
    scaffold();
    await login('chenlan');
    const status = (ids: string[]) =>
      call('GET', '/api/app/v1/notifications/subscriptions/status', undefined, {
        templateIds: ids.join(','),
      }).then((result) => result.data as { quotas: { templateId: string; availableCount: number }[] });

    expect((await status(['tmpl-a', 'tmpl-b'])).quotas).toEqual([
      { templateId: 'tmpl-a', availableCount: 0 },
      { templateId: 'tmpl-b', availableCount: 0 },
    ]);
    const ack = (ids: unknown) =>
      call('POST', '/api/app/v1/notifications/subscriptions/ack', { templateIds: ids }).then(
        (result) => result.data as { quotas: { templateId: string; availableCount: number }[] },
      );
    // 同请求内重复模板只算一次授权。
    expect((await ack(['tmpl-a', 'tmpl-a'])).quotas).toEqual([{ templateId: 'tmpl-a', availableCount: 1 }]);
    for (let i = 0; i < 6; i += 1) await ack(['tmpl-a', 'tmpl-b']);
    expect((await status(['tmpl-a', 'tmpl-b'])).quotas).toEqual([
      { templateId: 'tmpl-a', availableCount: 5 },
      { templateId: 'tmpl-b', availableCount: 5 },
    ]);

    await expectCode(ack([]), 40000);
    await expectCode(ack('tmpl-a'), 40000);
    await expectCode(
      call('GET', '/api/app/v1/notifications/subscriptions/status', undefined, { templateIds: '' }),
      40000,
    );

    // 配额按队员隔离。
    await login('linhai');
    expect((await status(['tmpl-a'])).quotas).toEqual([{ templateId: 'tmpl-a', availableCount: 0 }]);
  });
});

// ───────────────────────── 内容 ─────────────────────────

describe('内容', () => {
  function seedContents(db: MockDb): void {
    const base = {
      body: '正文第一段。\n\n正文第二段。',
      tags: ['公示'],
      coverImageUrl: null,
      attachments: [],
      pinned: false,
      viewCount: 10,
    };
    db.contents.push(
      {
        id: 'c-public',
        ...base,
        title: '公开内容',
        summary: null,
        contentTypeCode: 'publicity',
        visibilityCode: 'public',
        publishedAt: '2026-03-01T00:00:00.000Z',
        createdAt: '2026-03-01T00:00:00.000Z',
      },
      {
        id: 'c-member',
        ...base,
        title: '队员内容',
        summary: '摘要',
        contentTypeCode: 'announcement',
        visibilityCode: 'member',
        tags: ['公告', '招募'],
        publishedAt: '2026-03-02T00:00:00.000Z',
        createdAt: '2026-03-02T00:00:00.000Z',
      },
      {
        id: 'c-formal',
        ...base,
        title: '正式队员内容',
        summary: null,
        contentTypeCode: 'briefing',
        visibilityCode: 'formal_member',
        tags: ['简报'],
        publishedAt: '2026-03-03T00:00:00.000Z',
        createdAt: '2026-03-03T00:00:00.000Z',
      },
      {
        id: 'c-dept',
        ...base,
        title: '培训部内容',
        summary: null,
        contentTypeCode: 'post',
        visibilityCode: 'department',
        visibleOrganizationIds: ['org-training'],
        tags: ['培训'],
        publishedAt: '2026-03-04T00:00:00.000Z',
        createdAt: '2026-03-04T00:00:00.000Z',
      },
      {
        id: 'c-mgmt',
        ...base,
        title: '管理层内容',
        summary: null,
        contentTypeCode: 'announcement',
        visibilityCode: 'management',
        tags: [],
        publishedAt: '2026-03-05T00:00:00.000Z',
        createdAt: '2026-03-05T00:00:00.000Z',
      },
      {
        id: 'c-pinned',
        ...base,
        title: '置顶内容',
        summary: null,
        contentTypeCode: 'publicity',
        visibilityCode: 'member',
        pinned: true,
        publishedAt: '2026-02-01T00:00:00.000Z',
        createdAt: '2026-02-01T00:00:00.000Z',
      },
    );
  }

  it('按 5 档可见性过滤，置顶优先、其余按发布时间倒序', async () => {
    const db = scaffold();
    seedContents(db);
    const ids = async () => (await page('/api/app/v1/contents', { pageSize: 50 })).items.map((row) => row.id);

    await login('chenlan');
    expect(await ids()).toEqual(['c-pinned', 'c-dept', 'c-formal', 'c-member', 'c-public']);
    await login('linhai');
    expect(await ids()).toEqual(['c-pinned', 'c-formal', 'c-member', 'c-public']);
    await login('zhoumo');
    expect(await ids()).toEqual(['c-pinned', 'c-member', 'c-public']);
  });

  it('类型、关键词、标签过滤不旁路可见性；分页', async () => {
    const db = scaffold();
    seedContents(db);
    await login('zhoumo');

    const byType = await page('/api/app/v1/contents', { contentTypeCode: 'publicity' });
    expect(byType.items.map((row) => row.id)).toEqual(['c-pinned', 'c-public']);
    // 关键词命中不可见内容的正文，也搜不到。
    expect(
      (await page('/api/app/v1/contents', { keyword: '正文第二段' })).items.map((row) => row.id),
    ).toEqual(['c-pinned', 'c-member', 'c-public']);
    expect((await page('/api/app/v1/contents', { keyword: '管理层' })).total).toBe(0);
    expect((await page('/api/app/v1/contents', { tags: ['招募'] })).items.map((row) => row.id)).toEqual([
      'c-member',
    ]);

    const first = await page('/api/app/v1/contents', { page: 1, pageSize: 2 });
    expect(first).toMatchObject({ total: 3, page: 1, pageSize: 2 });
    expect(first.items.map((row) => row.id)).toEqual(['c-pinned', 'c-member']);
    expect((await page('/api/app/v1/contents', { page: 2, pageSize: 2 })).items.map((row) => row.id)).toEqual(
      ['c-public'],
    );
    // 列表不带正文。
    expect(first.items[0]).not.toHaveProperty('body');
  });

  it('详情：不可见与不存在统一 29001；阅读量只在可见时自增；正文占位改写', async () => {
    const db = scaffold();
    seedContents(db);
    db.contents
      .find((row) => row.id === 'c-member')!
      .attachments.push({
        id: 'att1',
        kind: 'image',
        mime: 'image/png',
        originalName: '图.png',
        size: 1024,
        url: 'https://example.test/signed/att1',
      });
    db.contents.find((row) => row.id === 'c-member')!.body =
      '见下图。\n\n![图](attachment:att1)\n\n以及一张外来图 attachment:foreign';
    await login('zhoumo');

    const detail = (await call('GET', '/api/app/v1/contents/c-member')).data as Row;
    expect(detail).toMatchObject({
      id: 'c-member',
      viewCount: 11,
      visibilityCode: 'member',
      summary: '摘要',
      coverImageUrl: null,
    });
    expect(detail.body).toBe(
      '见下图。\n\n![图](https://example.test/signed/att1)\n\n以及一张外来图 attachment:foreign',
    );
    expect(detail.attachments).toEqual([
      {
        id: 'att1',
        kind: 'image',
        mime: 'image/png',
        originalName: '图.png',
        size: 1024,
        url: 'https://example.test/signed/att1',
      },
    ]);
    expect((await call('GET', '/api/app/v1/contents/c-member')).data).toMatchObject({ viewCount: 12 });

    await expectCode(call('GET', '/api/app/v1/contents/c-formal'), 29001);
    await expectCode(call('GET', '/api/app/v1/contents/c-missing'), 29001);
    expect(db.contents.find((row) => row.id === 'c-formal')!.viewCount).toBe(10);
  });
});

describe('演示数据', () => {
  it('通知、内容、证书与保险按账号可见，未读数与已读记录一致', async () => {
    const visible = async (path: string, username: string) => {
      await login(username);
      return (await page(path, { pageSize: 50 })).items;
    };

    const forChenlan = await visible('/api/app/v1/notifications', 'chenlan');
    const ids = forChenlan.map((row) => row.id);
    expect(ids).toContain('ntf-001'); // 队员可见 + 置顶
    expect(ids).toContain('ntf-003'); // 给陈岚的定向通知
    expect(ids).toContain('ntf-008'); // 培训部可见
    expect(ids).not.toContain('ntf-004'); // 给林海的定向通知
    expect(ids).not.toContain('ntf-010'); // 管理层可见
    const unread = (await call('GET', '/api/app/v1/notifications/unread-count')).data as {
      unreadCount: number;
    };
    expect(unread.unreadCount).toBe(forChenlan.filter((row) => row.read === false).length);

    const forZhoumo = await visible('/api/app/v1/notifications', 'zhoumo');
    expect(forZhoumo.map((row) => row.id)).toEqual(['ntf-001', 'ntf-002', 'ntf-005', 'ntf-009']);

    const contents = (await visible('/api/app/v1/contents', 'chenlan')).map((row) => row.id);
    // 置顶优先，其余按发布时间倒序。
    expect(contents).toEqual(['cnt-001', 'cnt-002', 'cnt-005', 'cnt-003', 'cnt-007', 'cnt-004', 'cnt-006']);
    expect((await visible('/api/app/v1/contents', 'zhoumo')).map((row) => row.id)).toEqual([
      'cnt-001',
      'cnt-002',
      'cnt-007',
      'cnt-004',
    ]);

    expect(
      (await visible('/api/app/v1/my/certificates', 'chenlan')).map((row) => row.certStatusCode),
    ).toEqual(['pending', 'verified', 'verified', 'expired']);
    expect((await visible('/api/app/v1/my/certificates', 'zhoumo')).map((row) => row.certStatusCode)).toEqual(
      ['pending', 'rejected'],
    );

    expect(
      (await visible('/api/app/v1/me/insurances', 'chenlan')).map((row) => row.reviewStatusCode),
    ).toEqual(['approved']);
    expect((await visible('/api/app/v1/me/insurances', 'zhoumo')).map((row) => row.reviewStatusCode)).toEqual(
      ['pending', 'approved'],
    );
  });
});

describe('队员端准入', () => {
  it('未关联队员的账号不能用队员端', async () => {
    scaffold();
    await login('admin');
    for (const path of [
      '/api/app/v1/my/certificates',
      '/api/app/v1/me/insurances',
      '/api/app/v1/notifications',
      '/api/app/v1/contents',
    ]) {
      // 后端 canUseApp=false 一律 BizCode.FORBIDDEN = 40300。
      await expectCode(call('GET', path), 40300);
    }
  });
});
