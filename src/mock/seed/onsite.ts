import { bj } from '@/lib/format';
import { hash, mockToken } from '../kit';
import type {
  MockDb,
  MockImportPreview,
  MockOfflinePackage,
  MockOfflineReviewItem,
  MockOnsiteState,
  MockQrCredential,
} from '../types';

/**
 * 管理端·现场作业的演示数据：签到码、离线包、离线复核项、导入预览、批任务。
 * 只写自己负责的集合（qrCredentials / onsite / batchJobs 中与现场相关的部分），
 * 不要改 base 的集合。
 *
 * 现场数据集中在进行中的 act-01（梧桐山夜巡备勤）与已结束的 act-04（季度训练）：
 * - act-01 场次 s-01a：签到码有效；一个可用离线包、一个待复核离线包；两份导入预览。
 * - act-04：签到码已过期或已作废，只能看历史。
 */

const rel = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const at = (day: number, hour: number, minute = 0) =>
  bj().add(day, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate().toISOString();
const DAY_MS = 24 * 60 * 60_000;
/** 演示签到点附近（深圳），距签到点约 30 米。 */
const VENUE = { longitude: 114.0581, latitude: 22.5433, accuracy: 14 };

function addQr(db: MockDb, input: Omit<MockQrCredential, 'token'>): MockQrCredential {
  const credential: MockQrCredential = { ...input, token: '' };
  credential.token = mockToken({
    v: 1,
    credentialId: credential.credentialId,
    activityId: credential.activityId,
    sessionId: credential.sessionId,
    actionCode: credential.actionCode,
    credentialVersion: credential.credentialVersion,
    validFrom: credential.validFrom,
    validUntil: credential.validUntil,
  });
  db.qrCredentials.push(credential);
  return credential;
}

function offlinePackage(
  input: Omit<MockOfflinePackage, 'packageToken' | 'ruleSnapshotHash' | 'participantSnapshotHash'> & {
    participantIds: string[];
  },
): MockOfflinePackage {
  const { participantIds, ...rest } = input;
  const pkg: MockOfflinePackage = {
    ...rest,
    ruleSnapshotHash: hash('rule-snapshot', rest.activityId, rest.workflowRevision),
    participantSnapshotHash: hash('participant-snapshot', ...participantIds),
    packageToken: '',
  };
  pkg.packageToken = mockToken({
    v: 1,
    purpose: 'attendance-offline-package',
    packageId: pkg.id,
    activityId: pkg.activityId,
    sessionId: pkg.sessionId,
    operatorMemberId: 'm-01',
    deviceId: pkg.deviceId,
    packageVersion: pkg.packageVersion,
    packageKeyVersion: 0,
    validFrom: pkg.validFrom,
    validUntil: pkg.validUntil,
    uploadUntil: pkg.uploadUntil,
    sequenceStart: pkg.sequenceStart,
    ruleSnapshotHash: pkg.ruleSnapshotHash,
    workflowRevision: pkg.workflowRevision,
    participantSnapshotHash: pkg.participantSnapshotHash,
  });
  return pkg;
}

interface SeedImportRow {
  line: number;
  identity: string | null;
  action: 'check_in' | 'check_out' | null;
  occurredAt: string | null;
}

function seedImportPreview(
  db: MockDb,
  state: MockOnsiteState,
  input: {
    jobId: string;
    sessionId: string;
    reason: string;
    rows: SeedImportRow[];
  },
): void {
  const rows = input.rows.map((row) => ({
    line: row.line,
    participationIdentityId: row.identity,
    actionCode: row.action,
    occurredAt: row.occurredAt,
    longitude: row.identity ? VENUE.longitude : null,
    latitude: row.identity ? VENUE.latitude : null,
    accuracy: row.identity ? VENUE.accuracy : null,
    rowHash: hash('import-row', row.line, row.identity, row.action, row.occurredAt),
    valid: row.identity !== null,
  }));
  const succeeded = rows.filter((row) => row.valid).length;
  const failed = rows.length - succeeded;
  const statusCode = failed === 0 ? 'succeeded' : 'partial_failed';
  const fileDigest = hash('import-file', input.jobId);
  const previewHash = hash(
    'import-preview',
    input.sessionId,
    input.reason,
    fileDigest,
    ...rows.map((row) => row.rowHash),
  );
  const rowError = (valid: boolean) =>
    valid
      ? { lastErrorCode: null, safeMessage: null }
      : { lastErrorCode: 'BizException:40000', safeMessage: 'CSV 行不符合受控导入预览条件' };

  const preview: MockImportPreview = {
    jobId: input.jobId,
    activityId: 'act-01',
    sessionId: input.sessionId,
    statusCode,
    total: rows.length,
    succeeded,
    failed,
    skipped: 0,
    fileDigest,
    parserVersion: 'attendance-import-csv/v1',
    previewHash,
    executed: false,
    items: rows.map((row) => ({
      line: row.line,
      statusCode: row.valid ? 'succeeded' : 'failed',
      ...rowError(row.valid),
    })),
  };
  state.importPreviews.push(preview);

  // 种子预览只进本域的 onsite.importPreviews，不往 db.batchJobs 里加记录：
  // 批任务列表由成果与批任务域负责，演示库里的任务总数以它的种子为准。
  // 执行导入时要按冻结的 CSV 行重放，行内容随创建预览的操作键记录保存。
  db.opKeys[`onsite.import.preview:act-01:seed-${input.jobId}`] = {
    fingerprint: JSON.stringify({
      sessionId: input.sessionId,
      reason: input.reason,
      fileDigest,
      previewHash,
      rows,
    }),
    result: input.jobId,
  };
}

export function seedOnsite(db: MockDb): void {
  // ───────── 签到码：act-04 已结束，保留过期与作废的历史 ─────────
  addQr(db, {
    credentialId: 'qr-04a-in-v1',
    activityId: 'act-04',
    sessionId: 's-04a',
    actionCode: 'check_in',
    credentialVersion: 1,
    statusCode: 'revoked',
    validFrom: at(-2, 8, 30),
    validUntil: at(-2, 9, 30),
    issuedAt: at(-4, 10, 0),
    revokedAt: at(-2, 8, 5),
  });
  addQr(db, {
    credentialId: 'qr-04a-in-v2',
    activityId: 'act-04',
    sessionId: 's-04a',
    actionCode: 'check_in',
    credentialVersion: 2,
    statusCode: 'active',
    validFrom: at(-2, 8, 30),
    validUntil: at(-2, 9, 30),
    issuedAt: at(-2, 8, 5),
    revokedAt: null,
  });
  addQr(db, {
    credentialId: 'qr-04a-out-v1',
    activityId: 'act-04',
    sessionId: 's-04a',
    actionCode: 'check_out',
    credentialVersion: 1,
    statusCode: 'active',
    validFrom: at(-2, 11, 30),
    validUntil: at(-2, 12, 30),
    issuedAt: at(-4, 10, 0),
    revokedAt: null,
  });
  addQr(db, {
    credentialId: 'qr-04b-in-v1',
    activityId: 'act-04',
    sessionId: 's-04b',
    actionCode: 'check_in',
    credentialVersion: 1,
    statusCode: 'active',
    validFrom: at(-2, 13, 0),
    validUntil: at(-2, 14, 0),
    issuedAt: at(-4, 10, 0),
    revokedAt: null,
  });
  addQr(db, {
    credentialId: 'qr-04b-out-v1',
    activityId: 'act-04',
    sessionId: 's-04b',
    actionCode: 'check_out',
    credentialVersion: 1,
    statusCode: 'active',
    validFrom: at(-2, 17, 0),
    validUntil: at(-2, 18, 0),
    issuedAt: at(-4, 10, 0),
    revokedAt: null,
  });

  // ───────── 离线包与复核项：act-01 集结签到 ─────────
  const state: MockOnsiteState = { offlinePackages: [], reviewItems: [], importPreviews: [] };
  db.onsite['act-01'] = state;
  const uploadUntil = new Date(Date.now() + 270 * 60_000 + DAY_MS).toISOString();
  const roster = [
    'm-01',
    'm-02',
    'm-04',
    'm-05',
    'm-06',
    'm-07',
    'm-08',
    'm-09',
    'm-10',
    'm-11',
    'm-12',
    'm-13',
  ];
  const identityOf = (memberId: string) =>
    db.participations.find((item) => item.memberId === memberId && item.sessionId === 's-01a')?.id ?? null;

  state.offlinePackages.push(
    offlinePackage({
      id: 'op-01a-front',
      activityId: 'act-01',
      sessionId: 's-01a',
      deviceId: 'DEV-FRONT-01',
      packageVersion: 1,
      statusCode: 'active',
      validFrom: rel(-100),
      validUntil: rel(270),
      uploadUntil,
      sequenceStart: 1,
      nextExpectedSequence: 1,
      workflowRevision: 1,
      participantIds: roster.map(identityOf).filter((id): id is string => id !== null),
    }),
    offlinePackage({
      id: 'op-01a-info',
      activityId: 'act-01',
      sessionId: 's-01a',
      deviceId: 'DEV-INFO-02',
      packageVersion: 1,
      statusCode: 'review_required',
      validFrom: rel(-100),
      validUntil: rel(270),
      uploadUntil,
      sequenceStart: 1,
      nextExpectedSequence: 2,
      workflowRevision: 1,
      participantIds: roster.map(identityOf).filter((id): id is string => id !== null),
    }),
  );

  const reviewItems: MockOfflineReviewItem[] = [
    {
      id: 'rv-01a-01',
      packageId: 'op-01a-info',
      activityId: 'act-01',
      sessionId: 's-01a',
      sequence: 2,
      eventKey: 'seed-offline-01a-02',
      statusCode: 'pending',
      anomalyCode: 'time_out_of_window',
      approvalPolicyCode: 'approvable',
      participationIdentityId: identityOf('m-02'),
      actionCode: 'check_in',
      deviceTime: rel(-30),
      stagedAt: rel(-25),
      reviewedAt: null,
      reviewReason: null,
      formalPunchEventId: null,
    },
    {
      id: 'rv-01a-02',
      packageId: 'op-01a-info',
      activityId: 'act-01',
      sessionId: 's-01a',
      sequence: 3,
      eventKey: 'seed-offline-01a-03',
      statusCode: 'pending',
      anomalyCode: 'sequence_gap',
      approvalPolicyCode: 'reject_only',
      participationIdentityId: identityOf('m-12'),
      actionCode: 'check_in',
      deviceTime: rel(-20),
      stagedAt: rel(-18),
      reviewedAt: null,
      reviewReason: null,
      formalPunchEventId: null,
    },
  ];
  state.reviewItems.push(...reviewItems);
  for (const item of reviewItems) {
    // 批准复核时要按上传时的定位重放；复核项形状里没有坐标，随操作键记录保存。
    db.opKeys[`onsite.offline.review:${item.id}`] = { fingerprint: JSON.stringify(VENUE), result: item.id };
  }

  // ───────── 导入预览 ─────────
  seedImportPreview(db, state, {
    jobId: 'job-seed-onsite-import-01',
    sessionId: 's-01a',
    reason: '补录纸质签到表',
    rows: [
      { line: 2, identity: identityOf('m-02'), action: 'check_in', occurredAt: rel(-15) },
      { line: 3, identity: identityOf('m-11'), action: 'check_in', occurredAt: rel(-8) },
    ],
  });
  seedImportPreview(db, state, {
    jobId: 'job-seed-onsite-import-02',
    sessionId: 's-01b',
    reason: '巡线值守补录',
    rows: [
      {
        line: 2,
        identity:
          db.participations.find((item) => item.memberId === 'm-02' && item.sessionId === 's-01b')?.id ??
          null,
        action: 'check_in',
        occurredAt: rel(-20),
      },
      { line: 3, identity: null, action: 'check_in', occurredAt: rel(-20) },
      { line: 4, identity: null, action: null, occurredAt: null },
    ],
  });
}
