import { ChevronRight, MapPin } from 'lucide-react';
import type { MouseEventHandler } from 'react';
import { Link } from 'react-router-dom';
import type { AppManagedActivityDetailDto as Detail } from '@/api/generated/app/types';
import { bj, fmtRange } from '@/lib/format';
import { ACTIVITY_STATUS, closureBadge, labelOf } from '@/lib/labels';
import { Button } from '@/ui';
import { awaitingReview, type ManagedItem } from './managed-access';
import { isToday, managementTask } from './management-task';
import { useNeedsReviewCheck } from './initial-review';

const RELATIONSHIP = { initiator: '发起人', owner: '负责人', collaborator: '协办' };

export function progress(item: ManagedItem, detail?: Detail) {
  if (detail)
    return item.statusCode === 'draft' && awaitingReview(detail)
      ? 'publish-review-pending'
      : detail.closure.status;
  if (item.closureStatus) return item.closureStatus;
  if (item.statusCode !== 'draft') return;
  // 旧列表只有下一步文案。仅用于分组，进详情后再按真实状态决定能否写入。
  if (item.nextAction === '等待发布审核') return 'publish-review-pending';
  if (item.nextAction === '提交发布审核' || item.nextAction === '完善应急草稿（不可发布）') return 'draft';
}

export function activityGroup(item: ManagedItem, status: string | undefined, now: Date) {
  if (item.statusCode === 'draft') return status === 'publish-review-pending' ? '已送审' : '我的草稿';
  if (item.statusCode === 'published') {
    if (isToday(item.startAt, item.endAt, now)) return '今天';
    if (Date.parse(item.endAt) < now.getTime()) return status === 'closed' ? '过往活动' : '结束后核对';
    return item.pendingRegistrations > 0 && item.relationship === 'owner' ? '待办报名' : '接下来的活动';
  }
  if (item.statusCode === 'terminated' && status !== 'closed') return '结束后核对';
  return '过往活动';
}

function ActivityTime({ item, now }: { item: ManagedItem; now: Date }) {
  const start = bj(item.startAt);
  const end = bj(item.endAt);
  const today = start.isSame(bj(now), 'day');
  const focus = item.statusCode === 'published' && today && end.valueOf() >= now.getTime();
  const acrossYear = !start.isSame(bj(now), 'year');
  return (
    <span className="flex flex-col gap-0.5 text-sm tabular text-ink-2">
      <time
        dateTime={item.startAt}
        className={
          focus
            ? 'text-xl leading-tight font-semibold tracking-tight text-navy'
            : 'text-lg leading-tight font-semibold text-ink'
        }
      >
        {start.format(today ? 'HH:mm' : 'M/D')}
      </time>
      <span>
        {today
          ? start.isSame(end, 'day')
            ? '至 ' + end.format('HH:mm')
            : '开始'
          : start.format(acrossYear ? 'YYYY年' : 'ddd')}
      </span>
    </span>
  );
}

export function ManagedActivityRow({
  item,
  detail,
  failed,
  pending,
  verify,
  now,
  remember,
  listSearch,
}: {
  item: ManagedItem;
  detail?: Detail;
  failed: boolean;
  pending: boolean;
  verify?: () => void;
  now: Date;
  remember: MouseEventHandler<HTMLAnchorElement>;
  listSearch: string;
}) {
  const status = progress(item, detail);
  const review = detail?.publishReview ?? item.review;
  const draft = item.statusCode === 'draft';
  const published = item.statusCode === 'published';
  const past = Date.parse(item.endAt) < now.getTime();
  const started = Date.parse(item.startAt) <= now.getTime();
  const live = published && started && !past;
  const checkReview = useNeedsReviewCheck(draft ? item.activityId : '');
  const waiting = status === 'publish-review-pending';
  const returned = draft && !checkReview && !waiting && review?.status === 'returned';
  const canResume = draft && !checkReview && status === 'draft' && !failed && !pending;
  const badge = status && status !== item.statusCode ? closureBadge(item.statusCode, status) : null;
  const waitlisted = detail?.counts?.waitlistedRegistrations ?? 0;
  const canSeeQueue = detail ? detail.canReadRegistrations : item.relationship === 'owner';
  // 当前列表明确标为负责人的场次可直接前往考勤，进入后仍要重新核对职责与可办范围。
  const ownerTask =
    item.relationship !== 'owner'
      ? null
      : item.statusCode === 'completed'
        ? { path: 'onsite?tab=records', label: '查看记录' }
        : item.statusCode === 'terminated' || (published && past)
          ? { path: 'onsite?tab=proxy', label: '核对考勤' }
          : published && started
            ? { path: 'onsite?tab=proxy', label: '现场考勤' }
            : published
              ? { path: 'registrations', label: item.pendingRegistrations ? '审核报名' : '查看报名' }
              : null;
  const task = detail ? managementTask(detail, now) : failed ? null : ownerTask;
  const base = '/manage/activities/' + encodeURIComponent(item.activityId);
  const state = { managementListId: item.activityId };
  const stage = published
    ? past
      ? '已结束'
      : live
        ? '进行中'
        : '未开始'
    : returned
      ? '已退回'
      : draft && review?.status === 'withdrawn'
        ? '已撤回'
        : draft && !status
          ? '进度待核对'
          : labelOf(ACTIVITY_STATUS, item.statusCode);
  const start = bj(item.startAt);
  const end = bj(item.endAt);
  const today = start.isSame(bj(now), 'day');
  const sameDay = start.isSame(end, 'day');
  const time = sameDay
    ? start.format('HH:mm') + ' – ' + end.format('HH:mm')
    : fmtRange(item.startAt, item.endAt);
  const place = published && detail?.activity.statusCode === 'published' ? detail.activity : undefined;
  const pendingCount = detail?.counts?.pendingRegistrations ?? item.pendingRegistrations;
  const reviewRegistration = !detail || detail.myResponsibility?.canManageRegistrations;
  const queueLink = published && !past && canSeeQueue && pendingCount > 0;
  const quick = task && !(queueLink && task.path === 'registrations') ? task : null;
  const actionClass = 'flex min-h-11 min-w-11 items-center justify-end gap-0.5 font-medium text-navy';
  return (
    <article aria-label={item.title} className="px-3.5 py-0.5">
      <Link
        id={`managed-detail-${item.activityId}`}
        onClick={remember}
        to={base + listSearch}
        state={state}
        className="grid min-h-11 grid-cols-[4.25rem_minmax(0,1fr)] items-baseline gap-2 pt-3.5 active:bg-surface-2"
      >
        <ActivityTime item={item} now={now} />
        <div className="min-w-0">
          <h3 className="text-md leading-snug font-semibold wrap-anywhere text-ink">{item.title}</h3>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-ink-2">
            {!waiting && (
              <span
                className={
                  live
                    ? 'inline-flex items-center gap-1 font-medium text-ok-ink'
                    : returned
                      ? 'font-medium text-warn-ink'
                      : undefined
                }
              >
                {live && <span aria-hidden className="size-1.5 rounded-full bg-ok" />}
                {checkReview ? '送审结果待核对' : stage}
              </span>
            )}
            {badge && !(item.statusCode === 'terminated' && status === 'cancelled') && (
              <span className="text-navy">{badge.label}</span>
            )}
            {!draft && item.relationship !== 'owner' && <span>{RELATIONSHIP[item.relationship]}</span>}
            {!draft && !place && detail?.counts?.sessions != null && (
              <span>{detail.counts.sessions} 个场次</span>
            )}
            {!draft && (!today || !sameDay) && <span className="tabular wrap-anywhere">{time}</span>}
          </div>
          {place?.location && (
            <p className="mt-1 flex items-start gap-1 text-sm wrap-anywhere text-ink">
              {!place.isOnline && (
                <MapPin size={14} strokeWidth={1.8} className="mt-0.5 shrink-0" aria-hidden />
              )}
              <span>
                {place.isOnline
                  ? '线上活动'
                  : [place.location, place.locationSupplement].filter(Boolean).join(' · ')}
              </span>
            </p>
          )}
          {returned && review?.reviewNote && (
            <p className="mt-1 text-sm wrap-anywhere text-ink-2">{review.reviewNote}</p>
          )}
          {item.staleDraft && canResume && (
            <p className="mt-1.5 text-sm text-ink-2">长期未处理，可在详情归档</p>
          )}
        </div>
      </Link>
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 text-sm">
        {draft && (!today || !sameDay) && <span className="tabular text-ink-2">{time}</span>}
        {queueLink ? (
          <Link
            id={`managed-queue-${item.activityId}`}
            className="flex min-h-11 min-w-11 items-center gap-1 font-medium text-navy"
            state={state}
            to={base + '/registrations?status=pending'}
            onClick={remember}
          >
            {reviewRegistration ? '审核报名' : '查看报名'} · {pendingCount}
            <ChevronRight size={15} strokeWidth={1.8} aria-hidden />
          </Link>
        ) : canSeeQueue && (!!pendingCount || waitlisted > 0) ? (
          <span className="text-ink-2">
            待审报名 <strong>{pendingCount ?? '—'}</strong>
            {waitlisted > 0 && (
              <>
                {' '}
                · 候补 <strong>{waitlisted}</strong>
              </>
            )}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-3">
          {verify && !checkReview && (
            <Button
              variant="ghost"
              size="sm"
              className="min-w-11 px-1"
              aria-label={`${quick ? '查结算进度' : '核对进度'} · ${item.title}`}
              onClick={verify}
            >
              {quick ? '查结算进度' : '核对进度'}
            </Button>
          )}
          {(checkReview || quick || (!verify && !queueLink)) && (
            <Link
              id={`managed-task-${item.activityId}`}
              className={actionClass}
              state={canResume ? { ...state, resumeDraft: true } : state}
              onClick={remember}
              to={quick ? base + '/' + quick.path : base + listSearch}
            >
              {checkReview ? '核对审核状态' : quick?.label ?? (canResume ? '继续编辑' : waiting ? '查看申请' : '管理详情')}
              <ChevronRight size={15} strokeWidth={1.8} aria-hidden />
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}
