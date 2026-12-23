import { bj } from '@/lib/format';
import { rebuildLedger } from '../domain/ledger';
import { buildSegments } from '../domain/segments';
import { publishTimeLedger, settlementOf, versionById } from '../handlers/settlement';
import { correctionReportHash, requestHashOf } from '../handlers/time-corrections';
import {
  allocationHashOf,
  automaticBaseline,
  buildBuckets,
  createTimeRevision,
  ensureTimeState,
  readSourceSet,
  resolveTimePolicy,
  timeLedgerContentHash,
} from '../handlers/time-settlement';
import type {
  MockActivity,
  MockDb,
  MockTimeCorrection,
  MockTimeCorrectionEntry,
  MockTimeLedgerEntry,
} from '../types';

/**
 * 分类时长结算域种子：db.timeSettlement（按 activityId）与 db.timeCorrections。
 *
 * - act-05：8 条服务段自动认定；准备过一次（草稿修订）并随结算送审（已提交修订）。
 * - act-06：10 条服务段自动认定；根清单随 v2 入账，更正后 v3 沿用根分录，
 *   差额记在更正账本里（m-05 志愿服务 36000 → 32400 秒）。
 *   三张更正申请：已生效（tc-06-001）、待审核（tc-06-002）、已退回（tc-06-003）。
 *
 * 桶、桶来源与时长账本分录全部由 handler 的同一套纯函数推导，不手写。
 * 末尾调用 rebuildLedger(db)，让队员的时长与贡献明细、时长证明和结算及更正记录一致。
 */

const at = (day: number, hour: number, minute = 0) =>
  bj().add(day, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate().toISOString();

function activityOf(db: MockDb, id: string): MockActivity {
  const activity = db.activities.find((candidate) => candidate.id === id);
  if (!activity) throw new Error(`seed: 缺少活动 ${id}`);
  return activity;
}

/** 每条有效服务段一条自动认定（角色映射到分类）。 */
function seedAllocations(db: MockDb, activity: MockActivity, prefix: string, createdAt: string): void {
  const state = ensureTimeState(db, activity);
  const policy = resolveTimePolicy(db, activity);
  const segments = buildSegments(db, activity.id).filter(
    (segment) => segment.status === 'closed_valid' && segment.checkOutAt !== null,
  );
  state.allocations = segments.map((segment, index) => {
    const slices = automaticBaseline(
      policy.definition,
      segment.attendanceRoleCode,
      segment.checkInAt,
      segment.checkOutAt!,
    );
    if (!slices) throw new Error(`seed: ${activity.id} 的时长政策不允许自动认定`);
    return {
      allocationRevisionId: `${prefix}-${String(index + 1).padStart(3, '0')}`,
      activityId: activity.id,
      sourceSegmentId: segment.id,
      sourceSegmentRevision: segment.revision,
      revision: 1,
      recognitionModeCode: 'automatic',
      allocationHash: allocationHashOf(slices),
      participationIdentityId: segment.participationIdentityId,
      manualReason: null,
      evidenceAttachmentIds: [],
      slices,
      policyVersionId: policy.versionId,
      definitionHash: policy.definitionHash,
      evaluatorVersion: policy.evaluatorVersion,
      createdAt,
    };
  });
}

function mirrorRun(db: MockDb, activity: MockActivity): void {
  const settlement = settlementOf(db, activity.id);
  const state = ensureTimeState(db, activity);
  state.run = {
    settlementRunId: settlement?.run.id ?? `run-${activity.id}`,
    statusCode: settlement?.run.statusCode ?? 'not_started',
    currentDraftVersion: settlement?.run.currentDraftVersion ?? null,
    currentSubmittedVersion: settlement?.run.currentSubmittedVersion ?? null,
  };
}

/** act-05：草稿修订 + 已提交修订（随结算 v2 送审）。 */
function seedSubmittedTime(db: MockDb): void {
  const activity = activityOf(db, 'act-05');
  const settlement = settlementOf(db, activity.id);
  const draftVersion = settlement ? versionById(settlement, 'sv-05-1') : undefined;
  const submittedVersion = settlement ? versionById(settlement, 'sv-05-2') : undefined;
  const seal = settlement?.seals[0];
  if (!settlement || !draftVersion || !submittedVersion || !seal)
    throw new Error('seed: act-05 的结算种子缺失');
  seedAllocations(db, activity, 'tal-05', at(-4, 9, 10));
  const built = buildBuckets(readSourceSet(db, activity, { state: settlement, draft: draftVersion, seal }));
  const prepared = createTimeRevision(db, activity, {
    timeRevisionId: 'tr-05-1',
    revision: 1,
    kindCode: 'draft',
    settlementVersionId: draftVersion.id,
    settlementVersion: draftVersion.version,
    settlementRunId: settlement.run.id,
    sourceDraftTimeRevisionId: null,
    seal,
    contentHash: draftVersion.contentHash,
    built,
    postingBatchId: null,
    manifestId: null,
    createdAt: at(-4, 9, 20),
  });
  createTimeRevision(db, activity, {
    timeRevisionId: 'tr-05-2',
    revision: 2,
    kindCode: 'submitted',
    settlementVersionId: submittedVersion.id,
    settlementVersion: submittedVersion.version,
    settlementRunId: settlement.run.id,
    sourceDraftTimeRevisionId: prepared.timeRevisionId,
    seal,
    contentHash: submittedVersion.contentHash,
    built,
    postingBatchId: null,
    manifestId: null,
    createdAt: at(-4, 10, 0),
  });
  mirrorRun(db, activity);
}

/** act-06：根清单随 v2 入账；v3 沿用根分录，更正差额记在更正账本。 */
function seedClosedTime(db: MockDb): void {
  const activity = activityOf(db, 'act-06');
  const settlement = settlementOf(db, activity.id);
  const draftVersion = settlement ? versionById(settlement, 'sv-06-1') : undefined;
  const postedVersion = settlement ? versionById(settlement, 'sv-06-2') : undefined;
  const correctedVersion = settlement ? versionById(settlement, 'sv-06-3') : undefined;
  const seal = settlement?.seals[0];
  if (!settlement || !draftVersion || !postedVersion || !correctedVersion || !seal) {
    throw new Error('seed: act-06 的结算种子缺失');
  }
  seedAllocations(db, activity, 'tal-06', at(-20, 9, 10));
  const state = ensureTimeState(db, activity);
  const built = buildBuckets(readSourceSet(db, activity, { state: settlement, draft: draftVersion, seal }));

  const root = createTimeRevision(db, activity, {
    timeRevisionId: 'tr-06-1',
    revision: 1,
    kindCode: 'submitted',
    settlementVersionId: postedVersion.id,
    settlementVersion: postedVersion.version,
    settlementRunId: settlement.run.id,
    sourceDraftTimeRevisionId: null,
    seal,
    contentHash: postedVersion.contentHash,
    built,
    postingBatchId: null,
    manifestId: null,
    createdAt: at(-20, 10, 0),
  });
  publishTimeLedger(db, activity, postedVersion);
  const rootManifestId = root.manifestId;
  const rootEntries = state.ledger[root.timeRevisionId] ?? [];
  if (!rootManifestId || rootEntries.length === 0) throw new Error('seed: act-06 的时长根清单缺失');

  const corrected = createTimeRevision(db, activity, {
    timeRevisionId: 'tr-06-2',
    revision: 2,
    kindCode: 'submitted',
    settlementVersionId: correctedVersion.id,
    settlementVersion: correctedVersion.version,
    settlementRunId: settlement.run.id,
    sourceDraftTimeRevisionId: null,
    seal,
    contentHash: correctedVersion.contentHash,
    built,
    postingBatchId: null,
    // 更正不改写根分录：修订仍挂根清单。
    manifestId: rootManifestId,
    createdAt: at(-18, 11, 0),
  });
  const rootBuckets = state.buckets[root.timeRevisionId] ?? [];
  const correctedBuckets = state.buckets[corrected.timeRevisionId] ?? [];
  const bucketIdMap = new Map(
    rootBuckets.map((bucket, index) => [
      bucket.bucketId,
      correctedBuckets[index]?.bucketId ?? bucket.bucketId,
    ]),
  );
  state.ledger[corrected.timeRevisionId] = rootEntries.map((entry) => ({
    ...entry,
    bucketId: bucketIdMap.get(entry.bucketId) ?? entry.bucketId,
  }));
  publishTimeLedger(db, activity, correctedVersion);

  const identityOf = (memberId: string) =>
    db.participations.find(
      (participation) => participation.activityId === activity.id && participation.memberId === memberId,
    )?.id ?? '';
  const entryOf = (memberId: string): MockTimeLedgerEntry => {
    const entry = rootEntries.find(
      (candidate) =>
        candidate.participationIdentityId === identityOf(memberId) &&
        candidate.categoryCode === 'volunteer_service',
    );
    if (!entry) throw new Error(`seed: act-06 缺少 ${memberId} 的志愿服务时长分录`);
    return entry;
  };
  // 变更集要覆盖全部根分录；未改动的分录填「当前有效金额」（已更正过的取补记值），
  // 否则后端会把上一笔更正悄悄改回根金额。
  const changeSet = (
    baseVersionId: string,
    baseHash: string,
    reason: string,
    overrides: Record<string, number>,
  ) => {
    const effective = new Map(rootEntries.map((entry) => [entry.id, entry.recognizedSeconds]));
    for (const entry of own) {
      if (entry.entryTypeCode === 'credit') effective.set(entry.rootEntryId, entry.secondsDelta);
    }
    return {
      schemaVersion: 2,
      results: [],
      segments: [],
      timeCorrection: {
        baseSettlementVersionId: baseVersionId,
        baseTimeLedgerHash: baseHash,
        reason,
        items: rootEntries.map((entry) => ({
          rootEntryId: entry.id,
          recognizedSeconds: overrides[entry.id] ?? effective.get(entry.id) ?? entry.recognizedSeconds,
        })),
      },
    };
  };

  // 已生效的更正：m-05 志愿服务 36000 → 32400 秒。
  const appliedEntry = entryOf('m-05');
  const manifestId = 'tlm-corr-06-1';
  const own: MockTimeCorrectionEntry[] = [
    {
      id: `${manifestId}:${appliedEntry.id}:reversal`,
      rootEntryId: appliedEntry.id,
      reversesCorrectionEntryId: null,
      participationIdentityId: appliedEntry.participationIdentityId,
      categoryCode: appliedEntry.categoryCode,
      entryTypeCode: 'reversal',
      secondsDelta: -appliedEntry.recognizedSeconds,
    },
    {
      id: `${manifestId}:${appliedEntry.id}:credit`,
      rootEntryId: appliedEntry.id,
      reversesCorrectionEntryId: null,
      participationIdentityId: appliedEntry.participationIdentityId,
      categoryCode: appliedEntry.categoryCode,
      entryTypeCode: 'credit',
      secondsDelta: 32400,
    },
  ];
  const manifestEntries: MockTimeCorrectionEntry[] = rootEntries.flatMap((rootEntry) =>
    (['reversal', 'credit'] as const).map((entryTypeCode) => ({
      id: `${manifestId}:${rootEntry.id}:${entryTypeCode}`,
      rootEntryId: rootEntry.id,
      reversesCorrectionEntryId: null,
      participationIdentityId: rootEntry.participationIdentityId,
      categoryCode: rootEntry.categoryCode,
      entryTypeCode,
      secondsDelta: entryTypeCode === 'reversal'
        ? -rootEntry.recognizedSeconds
        : rootEntry.id === appliedEntry.id ? 32400 : rootEntry.recognizedSeconds,
    })),
  );
  const report = {
    manifestId,
    postingBatchId: 'pb-06-3',
    settlementVersionId: correctedVersion.id,
    baseSettlementVersionId: postedVersion.id,
    rootManifestId,
    predecessorManifestId: null,
    contentHash: correctionReportHash(manifestId, manifestEntries),
    manifestEntries,
    entries: own,
    createdAt: at(-18, 11, 30),
  };
  state.correctionLedgers[correctedVersion.id] = report;

  const baseHash = timeLedgerContentHash(rootManifestId, rootEntries);
  const applied: MockTimeCorrection = {
    requestId: 'tc-06-001',
    activityId: activity.id,
    requestVersion: 1,
    baseSettlementVersionId: postedVersion.id,
    baseClosureRevision: 0,
    statusCode: 'applied',
    requestTypeCode: 'time',
    participationIdentityId: appliedEntry.participationIdentityId,
    requestedChangeJson: changeSet(
      postedVersion.id,
      baseHash,
      '现场记录显示该队员提前一小时离场，志愿服务时长按 9 小时认定',
      {
        [appliedEntry.id]: 32400,
      },
    ),
    reason: '队员提前离场，分类时长需要按现场记录更正。',
    attachmentIds: [],
    submittedByUserId: 'u-07',
    submittedByMemberId: 'm-07',
    submittedAt: at(-19, 10, 0),
    reviewedByUserId: 'u-01',
    reviewedAt: at(-19, 14, 0),
    reviewNote: '已核对现场签退记录，同意更正。',
    evidenceStatusCode: 'frozen',
    resubmittedFromRequestId: null,
    resubmittedSuccessorRequestId: null,
    application: {
      applicationId: 'ca-06-001',
      postingBatchId: 'pb-06-3',
      settlementVersionId: correctedVersion.id,
      requestHash: '',
      preparedByUserId: 'u-01',
      preparedAt: at(-18, 11, 0),
      committedAt: at(-18, 11, 30),
    },
    job: null,
  };
  applied.application!.requestHash = requestHashOf(applied);

  const pendingEntry = entryOf('m-13');
  const pending: MockTimeCorrection = {
    requestId: 'tc-06-002',
    activityId: activity.id,
    requestVersion: 1,
    baseSettlementVersionId: correctedVersion.id,
    baseClosureRevision: 1,
    statusCode: 'pending',
    requestTypeCode: 'time',
    participationIdentityId: pendingEntry.participationIdentityId,
    requestedChangeJson: changeSet(
      correctedVersion.id,
      report.contentHash,
      '该队员末段提前离场，志愿服务时长按 10 小时认定',
      {
        [pendingEntry.id]: 36000,
      },
    ),
    reason: '末段签退时间与现场记录不一致，申请更正分类时长。',
    attachmentIds: [],
    submittedByUserId: 'u-07',
    submittedByMemberId: 'm-07',
    submittedAt: at(-2, 9, 30),
    reviewedByUserId: null,
    reviewedAt: null,
    reviewNote: null,
    evidenceStatusCode: 'not_frozen',
    resubmittedFromRequestId: null,
    resubmittedSuccessorRequestId: null,
    application: null,
    job: null,
  };

  const returnedEntry = entryOf('m-14');
  const returned: MockTimeCorrection = {
    requestId: 'tc-06-003',
    activityId: activity.id,
    requestVersion: 1,
    baseSettlementVersionId: correctedVersion.id,
    baseClosureRevision: 1,
    statusCode: 'returned',
    requestTypeCode: 'time',
    participationIdentityId: returnedEntry.participationIdentityId,
    requestedChangeJson: changeSet(
      correctedVersion.id,
      report.contentHash,
      '该队员全程在岗，志愿服务时长按 10 小时认定',
      {
        [returnedEntry.id]: 36000,
      },
    ),
    reason: '签退记录显示提前一分钟离场，申请按全程在岗更正。',
    attachmentIds: [],
    submittedByUserId: 'u-01',
    submittedByMemberId: 'm-01',
    submittedAt: at(-3, 15, 0),
    reviewedByUserId: 'u-09',
    reviewedAt: at(-2, 11, 0),
    reviewNote: '请补充该队员末段在岗的现场说明后再提交。',
    evidenceStatusCode: 'not_frozen',
    resubmittedFromRequestId: null,
    resubmittedSuccessorRequestId: null,
    application: null,
    job: null,
  };
  db.timeCorrections.push(applied, pending, returned);
  mirrorRun(db, activity);
}

export function seedTime(db: MockDb): void {
  seedSubmittedTime(db);
  seedClosedTime(db);
  rebuildLedger(db);
}
