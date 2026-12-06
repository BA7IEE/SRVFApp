import { bj } from '@/lib/format';
import type { MockBatchJob, MockDb } from '../types';

/** 后台批任务种子：db.batchJobs（跨活动、跨类型、覆盖各状态）。 */
const at = (day: number, hour: number, minute = 0) =>
  bj().add(day, 'day').hour(hour).minute(minute).second(0).millisecond(0).toDate().toISOString();
const rel = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

type Item = MockBatchJob['items'][number];
type ItemRow = { status: string; error?: [code: string, message: string] };

const repeat = (status: string, count: number): ItemRow[] =>
  Array.from({ length: count }, () => ({ status }));

function buildItems(jobId: string, keyPrefix: string, rows: ItemRow[]): Item[] {
  return rows.map((row, index) => ({
    itemId: `${jobId}-i${String(index + 1).padStart(2, '0')}`,
    itemKey: `${keyPrefix}${String(index + 1).padStart(3, '0')}`,
    statusCode: row.status,
    attempts: row.status === 'pending' ? 0 : row.status === 'failed' ? 3 : 1,
    lastErrorCode: row.error?.[0] ?? null,
    safeMessage: row.error?.[1] ?? null,
  }));
}

export function seedJobs(db: MockDb): void {
  const job = (input: Omit<MockBatchJob, 'items'> & { items: Item[] }): MockBatchJob => input;

  db.batchJobs.push(
    // 结算准备：全部成功。
    job({
      jobId: 'job-seed-01',
      jobTypeCode: 'settlement_prepare',
      activityId: 'act-04',
      createdByMemberId: 'm-01',
      statusCode: 'succeeded',
      total: 12,
      succeeded: 12,
      failed: 0,
      skipped: 0,
      leaseStateText: '当前没有执行中的占用',
      retryStateText: '已全部成功，无需重试',
      createdAt: at(-2, 19, 30),
      startedAt: at(-2, 19, 31),
      completedAt: at(-2, 19, 33),
      items: buildItems('job-seed-01', 'identity:pi-r-04-', repeat('succeeded', 12)),
    }),
    // 批量代签：正在执行（进行中的活动）。
    job({
      jobId: 'job-seed-02',
      jobTypeCode: 'bulk_proxy',
      activityId: 'act-01',
      createdByMemberId: 'm-01',
      statusCode: 'processing',
      total: 6,
      succeeded: 3,
      failed: 0,
      skipped: 0,
      leaseStateText: '正在执行中',
      retryStateText: '尚未发生重试',
      createdAt: rel(-32),
      startedAt: rel(-30),
      completedAt: null,
      items: buildItems('job-seed-02', 'identity:pi-r-01-', [
        ...repeat('succeeded', 3),
        ...repeat('pending', 3),
      ]),
    }),
    // 导入预览：部分失败，可重试失败项。
    job({
      jobId: 'job-seed-03',
      jobTypeCode: 'import_preview',
      activityId: 'act-02',
      createdByMemberId: 'm-02',
      statusCode: 'partial_failed',
      total: 8,
      succeeded: 6,
      failed: 2,
      skipped: 0,
      leaseStateText: '当前没有执行中的占用',
      retryStateText: '有 2 项失败，可重试失败项',
      createdAt: at(-1, 16, 20),
      startedAt: at(-1, 16, 21),
      completedAt: at(-1, 16, 24),
      items: buildItems('job-seed-03', 'line:', [
        { status: 'succeeded' },
        { status: 'succeeded' },
        { status: 'failed', error: ['IMPORT_ROW_INVALID', '第 3 行：手机号格式不正确'] },
        { status: 'succeeded' },
        { status: 'succeeded' },
        { status: 'failed', error: ['IMPORT_ROW_DUPLICATE', '第 6 行：与第 2 行重复'] },
        { status: 'succeeded' },
        { status: 'succeeded' },
      ]),
    }),
    // 导出：全部失败。
    job({
      jobId: 'job-seed-04',
      jobTypeCode: 'export',
      activityId: 'act-06',
      createdByMemberId: 'm-07',
      statusCode: 'failed',
      total: 3,
      succeeded: 0,
      failed: 3,
      skipped: 0,
      leaseStateText: '当前没有执行中的占用',
      retryStateText: '有 3 项失败，可重试失败项',
      createdAt: at(-20, 10, 5),
      startedAt: at(-20, 10, 6),
      completedAt: at(-20, 10, 9),
      items: buildItems('job-seed-04', 'activity:', [
        { status: 'failed', error: ['EXPORT_SOURCE_EMPTY', '该活动没有可导出的结算结果'] },
        { status: 'failed', error: ['EXPORT_SOURCE_EMPTY', '该活动没有可导出的结算结果'] },
        { status: 'failed', error: ['EXPORT_TIMEOUT', '生成超时，请重试'] },
      ]),
    }),
    // 通知展开：排队中。
    job({
      jobId: 'job-seed-05',
      jobTypeCode: 'notification_expand',
      activityId: 'act-05',
      createdByMemberId: 'm-08',
      statusCode: 'pending',
      total: 24,
      succeeded: 0,
      failed: 0,
      skipped: 0,
      leaseStateText: '排队中，等待系统领取',
      retryStateText: '尚未发生重试',
      createdAt: rel(-12),
      startedAt: null,
      completedAt: null,
      items: buildItems('job-seed-05', 'member:m-', repeat('pending', 24)),
    }),
    // 对账：已用尽自动重试（死信），需人工重试失败项。
    job({
      jobId: 'job-seed-06',
      jobTypeCode: 'reconciliation',
      activityId: 'act-06',
      createdByMemberId: 'm-01',
      statusCode: 'dead',
      total: 5,
      succeeded: 2,
      failed: 3,
      skipped: 0,
      leaseStateText: '当前没有执行中的占用',
      retryStateText: '已用尽自动重试次数，需人工重试失败项',
      createdAt: at(-19, 11, 0),
      startedAt: at(-19, 11, 1),
      completedAt: at(-19, 11, 40),
      items: buildItems('job-seed-06', 'identity:pi-r-06-', [
        { status: 'succeeded' },
        { status: 'failed', error: ['RECONCILE_MISMATCH', '账本分录与结算结果不一致'] },
        { status: 'succeeded' },
        { status: 'failed', error: ['RECONCILE_MISMATCH', '账本分录与结算结果不一致'] },
        { status: 'failed', error: ['RECONCILE_LOCK_TIMEOUT', '等待行锁超时'] },
      ]),
    }),
    // 导入执行：已取消。
    job({
      jobId: 'job-seed-07',
      jobTypeCode: 'import_execute',
      activityId: 'act-02',
      createdByMemberId: 'm-01',
      statusCode: 'cancelled',
      total: 4,
      succeeded: 1,
      failed: 0,
      skipped: 3,
      leaseStateText: '当前没有执行中的占用',
      retryStateText: '已取消，不再自动重试',
      createdAt: at(-1, 17, 0),
      startedAt: at(-1, 17, 1),
      completedAt: at(-1, 17, 4),
      items: buildItems('job-seed-07', 'line:', [{ status: 'succeeded' }, ...repeat('skipped', 3)]),
    }),
    // 林海自己的活动上的任务：其他负责人看不到。
    job({
      jobId: 'job-seed-08',
      jobTypeCode: 'bulk_proxy',
      activityId: 'act-13',
      createdByMemberId: 'm-02',
      statusCode: 'succeeded',
      total: 6,
      succeeded: 6,
      failed: 0,
      skipped: 0,
      leaseStateText: '当前没有执行中的占用',
      retryStateText: '已全部成功，无需重试',
      createdAt: at(-2, 21, 10),
      startedAt: at(-2, 21, 11),
      completedAt: at(-2, 21, 12),
      items: buildItems('job-seed-08', 'identity:pi-r-13-', repeat('succeeded', 6)),
    }),
  );
}
