import type {
  AppMyActivityBatchJobCreatorDto,
  AppMyActivityBatchJobDetailDto,
  AppMyActivityBatchJobItemDto,
  AppMyActivityBatchJobListItemDto,
} from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import { MockError, findMember, isManager, requireMember, route, type RouteDef } from '../kit';
import type { MockActivity, MockBatchJob, MockDb, MockMember } from '../types';

/**
 * 我的批任务（后端 modules/activities/app-my-activity-batch-jobs.service.ts）。
 *
 * - 判权基准是 job 所属活动的当前责任范围，不是创建人；越权与「不存在」同码 40400。
 * - 列表按创建时间倒序；明细项按 itemKey 升序，可按状态过滤（pending / succeeded / failed / skipped）。
 * - 取消：进行中与失败态可取消，已完成 / 已取消 / 已死信不可取消（20030）。
 * - 重试失败项：只把 failed 项打回 pending，并同额扣减 job 的 failed 计数；没有失败项即 20030。
 */

const biz = {
  badRequest: () => new MockError(400, 40000, '请求参数错误'),
  notFound: () => new MockError(404, 40400, '资源不存在'),
  activityStatusInvalid: () => new MockError(409, 20030, '活动当前状态不允许此操作'),
} as const;

const RETRYABLE_JOB_STATUSES = new Set<MockBatchJob['statusCode']>(['partial_failed', 'failed', 'dead']);
const CANCELLABLE_JOB_STATUSES = new Set<MockBatchJob['statusCode']>([
  'pending',
  'processing',
  'partial_failed',
  'failed',
]);
const ITEM_STATUSES = new Set(['pending', 'succeeded', 'failed', 'skipped']);
const PAGE_SIZE_MAX = 100;

function paginate<T>(items: T[], query: Record<string, unknown>) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const pageSize = query.pageSize === undefined ? 20 : Number(query.pageSize);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > PAGE_SIZE_MAX
  ) {
    throw biz.badRequest();
  }
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), total: items.length, page, pageSize };
}

/** 活动在我当前责任范围内（发起人 / 负责人 / 在任协办），且未软删。 */
function managedActivity(db: MockDb, memberId: string, activityId: string): MockActivity | null {
  const activity = db.activities.find((item) => item.id === activityId && !item.deletedAt);
  return activity && isManager(db, activity, memberId) ? activity : null;
}

function jobInScope(db: MockDb, member: MockMember, jobId: string): MockBatchJob | null {
  const job = db.batchJobs.find((item) => item.jobId === jobId);
  return job && managedActivity(db, member.id, job.activityId) ? job : null;
}

/** 统一展示标签 `编号 · 姓名(外号)`；外号为空时不带括号（后端 formatMemberLabel）。 */
function creatorDto(db: MockDb, memberId: string): AppMyActivityBatchJobCreatorDto {
  const member = findMember(db, memberId);
  if (!member) {
    return { memberId, memberNo: '—', realName: '未知成员', nickname: null, label: '未知成员' };
  }
  const nickname = member.nickname?.trim() ? member.nickname.trim() : null;
  const base = `${member.memberNo} · ${member.realName}`;
  return {
    memberId: member.id,
    memberNo: member.memberNo,
    realName: member.realName,
    nickname,
    label: nickname ? `${base}(${nickname})` : base,
  };
}

function listItemDto(db: MockDb, job: MockBatchJob): AppMyActivityBatchJobListItemDto {
  const activity = db.activities.find((item) => item.id === job.activityId);
  return {
    jobId: job.jobId,
    jobTypeCode: job.jobTypeCode,
    activity: {
      id: job.activityId,
      title: activity?.title ?? '已删除的活动',
      statusCode: activity?.statusCode ?? 'archived',
    },
    createdBy: creatorDto(db, job.createdByMemberId),
    statusCode: job.statusCode,
    total: job.total,
    succeeded: job.succeeded,
    failed: job.failed,
    skipped: job.skipped,
    leaseStateText: job.leaseStateText,
    retryStateText: job.retryStateText,
    createdAt: job.createdAt,
    startedAt: toNullable(job.startedAt),
    completedAt: toNullable(job.completedAt),
  };
}

function detailDto(db: MockDb, job: MockBatchJob): AppMyActivityBatchJobDetailDto {
  return {
    ...listItemDto(db, job),
    retryFailedAllowed: job.failed > 0 && RETRYABLE_JOB_STATUSES.has(job.statusCode),
    cancelAllowed: CANCELLABLE_JOB_STATUSES.has(job.statusCode),
  };
}

function itemDto(item: MockBatchJob['items'][number]): AppMyActivityBatchJobItemDto {
  return {
    itemId: item.itemId,
    itemKey: item.itemKey,
    statusCode: item.statusCode,
    attempts: item.attempts,
    lastErrorCode: toNullable(item.lastErrorCode),
    safeMessage: toNullable(item.safeMessage),
  };
}

export const batchJobRoutes: RouteDef[] = [
  route('GET', '/api/app/v1/my/activity-batch-jobs', (ctx) => {
    const member = requireMember(ctx);
    const activityId =
      typeof ctx.query.activityId === 'string' && ctx.query.activityId ? ctx.query.activityId : undefined;
    const rows = ctx.db.batchJobs
      .filter((job) => managedActivity(ctx.db, member.id, job.activityId) !== null)
      .filter((job) => activityId === undefined || job.activityId === activityId)
      .sort(
        (a, b) =>
          Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
          (a.jobId < b.jobId ? 1 : a.jobId > b.jobId ? -1 : 0),
      );
    return paginate(
      rows.map((job) => listItemDto(ctx.db, job)),
      ctx.query,
    );
  }),

  route('GET', '/api/app/v1/my/activity-batch-jobs/:jobId', (ctx) => {
    const member = requireMember(ctx);
    const job = jobInScope(ctx.db, member, ctx.params.jobId);
    if (!job) throw biz.notFound();
    return detailDto(ctx.db, job);
  }),

  route('GET', '/api/app/v1/my/activity-batch-jobs/:jobId/items', (ctx) => {
    const member = requireMember(ctx);
    // 先确认 job 在责任范围内，否则越权会得到空页，等于泄露任务是否存在。
    const job = jobInScope(ctx.db, member, ctx.params.jobId);
    if (!job) throw biz.notFound();
    const status = typeof ctx.query.status === 'string' && ctx.query.status ? ctx.query.status : undefined;
    if (status !== undefined && !ITEM_STATUSES.has(status)) throw biz.badRequest();
    const rows = job.items
      .filter((item) => status === undefined || item.statusCode === status)
      .sort((a, b) =>
        a.itemKey < b.itemKey
          ? -1
          : a.itemKey > b.itemKey
            ? 1
            : a.itemId < b.itemId
              ? -1
              : a.itemId > b.itemId
                ? 1
                : 0,
      );
    return paginate(rows.map(itemDto), ctx.query);
  }),

  route('POST', '/api/app/v1/my/activity-batch-jobs/:jobId/cancel', (ctx) => {
    const member = requireMember(ctx);
    const job = jobInScope(ctx.db, member, ctx.params.jobId);
    if (!job) throw biz.notFound();
    // 终态不可取消：已完成 / 已取消 / 已死信再取消等于伪造一个从未发生的结局。
    if (!CANCELLABLE_JOB_STATUSES.has(job.statusCode)) throw biz.activityStatusInvalid();
    job.statusCode = 'cancelled';
    job.completedAt = ctx.now.toISOString();
    job.leaseStateText = '当前没有执行中的占用';
    job.retryStateText = '已取消，不再自动重试';
    return detailDto(ctx.db, job);
  }),

  route('POST', '/api/app/v1/my/activity-batch-jobs/:jobId/retry-failed', (ctx) => {
    const member = requireMember(ctx);
    const job = jobInScope(ctx.db, member, ctx.params.jobId);
    if (!job) throw biz.notFound();
    if (!RETRYABLE_JOB_STATUSES.has(job.statusCode)) throw biz.activityStatusInvalid();
    const failed = job.items.filter((item) => item.statusCode === 'failed');
    if (failed.length === 0) throw biz.activityStatusInvalid();
    for (const item of failed) {
      item.statusCode = 'pending';
      item.lastErrorCode = null;
      item.safeMessage = null;
    }
    // 计数同额扣减（worker 会核对 succeeded + failed + skipped === total）；成功项与跳过项不动。
    job.failed -= failed.length;
    job.statusCode = 'pending';
    job.completedAt = null;
    job.leaseStateText = '排队中，等待系统领取';
    job.retryStateText = '尚未发生重试';
    return detailDto(ctx.db, job);
  }),
];
