import { activityListReturnPath } from '../activities/navigation';
import { attendancePriority } from './attendance-priority';
import { PublishedImages } from './PublishedImages';
import {
  recruitmentNotice,
  registrationConflict,
  registrationLabel,
  registrationName,
  registrationProblem,
} from './activity-recruitment';
import { DraftPublishCheck, useDraftPublishCheck } from './DraftPublishCheck';
import { EffectiveAction, PublicationCheck, usePublicationReceipt } from './EffectiveAction';
import { accessDenied, awaitingReview, DraftMismatch, ownDraft, readManagedDetail, useManagementScope } from './managed-access';
import { useManagementReturn } from './useManagementReturn';
import { managementRange } from './management-task';

import { GradeLimit, gradeLabel } from './GradeLimit';
import { activityVisibility, activityVisibilityLabel } from '@/lib/activity-visibility';
import { ActivityBodyEditor } from './ActivityBodyEditor';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import { CalendarDays, ChevronDown, MapPin, Pencil, RefreshCw, Trash2, UserPlus, Video } from 'lucide-react';
import { api } from '@/api/client';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import type {
  AppManagedActivityDetailDto,
  PatchAppManagedActivityDto,
} from '@/api/generated/app/types';
import { useMe } from '@/auth/session';
import { beijingDay, bj, fmtDateTime, fmtRange, fmtRelative, fromDateTimeLocal } from '@/lib/format';
import { useDebouncedValue, useNow } from '@/lib/hooks';
import {
  ACTIVITY_STATUS,
  ACTIVITY_TYPE_NAMES,
  ALLOCATION_MODE,
  closureBadge,
  GENDER_REQUIREMENT,
  labelOf,
  toneOf,
} from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { useAppMutation } from '@/lib/query';
import {
  Avatar,
  Button,
  ButtonLink,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,

  Input,
  KeyValue,
  List,
  ListRow,
  Modal,
  Radio,
  Select,
  Sheet,
  Skeleton,
  SkeletonList,

  StatusBadge,
  Switch,
  Tag,
  Textarea,
  TopBar,
  toast,
} from '@/ui';
import { PhaseBadge } from '@/features/activities/components/ActivityCard';
import { ActivityMarkdown, markdownBody, markdownContent } from '@/features/activities/ActivityMarkdown';
import { MapPlaceField } from './MapPlaceField';
import { locationError } from '@/lib/activity-defaults';
import { ActivityTypeSelect } from './ActivityTypeSelect';
import { ActivityImageInput, type ImageFeedback, uploadActivityImage } from './activity-media';
import {
  manageKeys,
  releaseManagedActivity,
  type TransferNotice,
  useActivityTypeOptions,
  useCollaboratorOptions,
  useCommandKey,
  useEndingWorkbench,
  useInvalidateManaged,
  useManagedActivity,
  useOrganizationOptions,
  useRegistrationCount,
  useResponsibilities,
} from './api';
import { useContributionPolicySelection, useTimePolicyReadiness } from './setup-api';
import { ChangeReviewForm, type ChangeProposal } from './ChangeReviewForm';
import { ReviewNotice, ReviewSummary, TimePolicyPublishDialog } from './TimePolicyPublishWarning';
import { useOwnReviews, type OwnReviews } from './own-reviews';
import { ownReviewsPath, ReviewConfirmation, ReviewEntry, ReviewFeedback } from './OwnReviews';
import { deadlineLabel, draftTime, fromDraftTime, publicationTimeIssue } from './registration-deadline';
import { sameReviewDraft, useInitialReview } from './initial-review';
import { assertReviewWritable, reviewKey } from './initial-review-record';
import { managedActivityFilterSearch, readManagedActivityFilter, managedReturnSearch } from './managed-activity-filter';

type Detail = AppManagedActivityDetailDto;

const CloseoutFlow = lazy(() => import('@/features/settlement/SettlementPage').then((module) => ({
  default: module.CloseoutFlow,
})));

const DAILY_PAGES = [
  { label: '报名与审核', path: 'registrations' },
  { label: '现场签到', path: 'onsite' },
  { label: '活动设置', path: 'setup' },
] as const;
const OTHER_TOOLS = [
  { label: '活动成果', path: 'outcomes' },
  { label: '时长与贡献分更正', path: 'time-corrections' },
  { label: '分类时长明细', path: 'time-settlement' },
  { label: '访客与邀请', path: 'guests' },
  { label: '分配', path: 'allocation' },
] as const;

function ManagementLinks({
  priority,
  pending,
  base,
  showRegistrations,
  showWorkbench,
  workbench,
  attendance,
  setup,
  owner,
  registrationViewOnly,
  stage,
  waiting,
}: {
  registrationViewOnly: boolean;
  stage: string;
  waiting: number;
  priority: ReturnType<typeof attendancePriority>;
  pending: number;
  base: string;
  showRegistrations: boolean;
  showWorkbench: boolean;
  workbench: ReturnType<typeof useEndingWorkbench>;
  attendance: boolean; setup: boolean; owner: boolean;
}) {
  const [filters] = useSearchParams();
  const trail = managedReturnSearch(filters);
  const location = useLocation();
  const { activityId } = useParams();
  const back = new URLSearchParams(location.search).get('from') === 'detail'
    ? { detailActivityId: activityId, activityListReturnTo: activityListReturnPath(location.state) }
    : undefined;
  const pages = priority ? [DAILY_PAGES[1], DAILY_PAGES[0], DAILY_PAGES[2]] : DAILY_PAGES;
  return (
    <section className="space-y-2" aria-label="活动管理">
      <List>
        {pages.filter((page) =>
          page.path === 'onsite' ? attendance : page.path === 'setup' ? setup && stage === 'draft' : showRegistrations,
        ).map((page) => (
          page.path === 'registrations' && pending > 0
            ? <ListRow key={page.path} state={back} title={registrationViewOnly ? `查看报名 · 待审 ${pending} 人` : `处理待审报名 · ${pending} 人`} to={`${base}/registrations${trail ? trail + '&' : '?'}status=pending`} />
            : page.path === 'onsite' && priority
              ? <ListRow key={page.path} state={back} title={priority==='live'?'现场考勤':'核对异常考勤'} to={`${base}/onsite${trail ? trail + '&' : '?'}tab=proxy`} />
              : <ListRow key={page.path} state={page.path === 'setup' ? { managedDetailId: activityId } : back} meta={stage!=='draft'&&page.path==='registrations'&&waiting>0?'待审 '+waiting+' 人':undefined} title={page.path === 'registrations' && registrationViewOnly ? '查看报名' : page.label} to={`${base}/${page.path}${page.path === 'setup' ? '' : trail}`} />
        ))}
      </List>
      {(owner || (setup && stage !== 'draft') || showWorkbench || showRegistrations) && <details>
        <summary className="min-h-11 cursor-pointer px-1 py-3 text-sm text-ink-2">{stage==='draft'?'其他工具（非必填）':'设置与其他工具'}</summary>
        <List>
          {setup && stage !== 'draft'&&<ListRow title="活动设置" state={{ managedDetailId: activityId }} to={base+'/setup'}/>}
          {OTHER_TOOLS.filter((page) => page.path === 'outcomes' ? showWorkbench : page.path === 'guests' || page.path === 'allocation' ? showRegistrations : owner).map((page) => (
            <ListRow key={page.path} title={page.label} to={`${base}/${page.path}`} />
          ))}
        </List>
        {showWorkbench && workbench.isError && (
          <ErrorState title="活动成果读取失败" error={workbench.error} onRetry={() => void workbench.refetch()} />
        )}
      </details>}
    </section>
  );
}

const REVIEW_STATUS: Record<string, string> = {
  pending: '待审核',
  approved: '已通过',
  returned: '已退回',
  withdrawn: '已撤回',
  cancelled: '已取消',
};

type DialogState =
  | { kind: 'none' }
  | { kind: 'submit-review'; draft: Detail }
  | { kind: 'change-review' }
  | { kind: 'cancel' }
  | { kind: 'terminate' }
  | { kind: 'archive' }
  | { kind: 'unarchive' }
  | { kind: 'delete' }
  | { kind: 'edit'; draftOnly?: boolean }
  | { kind: 'add-collaborator' }
  | { kind: 'transfer-owner' }
  | { kind: 'transfer-initiator' }
  | { kind: 'clone' }
  | { kind: 'clear-cover' }
  | { kind: 'clear-gallery' }
  | { kind: 'remove-collaborator'; assignmentId: string; name: string };

const DRAFT_EDIT_CONFLICT_CODES = [20032, 20255];

function isDraftEditConflict(error: unknown): boolean {
  return isApiError(error) && DRAFT_EDIT_CONFLICT_CODES.includes(error.code);
}

type Action =
  | { kind: 'change-review'; proposal: ChangeProposal }
  | { kind: 'cancel'; reason: string }
  | { kind: 'terminate'; reason: string }
  | { kind: 'archive'; reason: string }
  | { kind: 'unarchive'; reason: string }
  | { kind: 'delete' }
  | { kind: 'edit'; patch: PatchAppManagedActivityDto }
  | { kind: 'clear-cover' }
  | { kind: 'clear-gallery' }
  | {
      kind: 'add-collaborator';
      memberId: string;
      canManageRegistrations: boolean;
      canManageAttendance: boolean;
      reason: string;
    }
  | { kind: 'remove-collaborator'; assignmentId: string }
  | { kind: 'transfer-owner'; memberId: string; reason: string; retain: boolean }
  | { kind: 'transfer-initiator'; memberId: string; reason: string };

function readDenied(error: unknown) {
  return isApiError(error) && (error.isForbidden || error.isNotFound);
}

interface CountQuery {
  data?: number;
  isPending: boolean;
}

/** 数字位：加载中占位，读不到时显示「—」，不显示 0 冒充真实数据。 */
function CountValue({ query }: { query: CountQuery }) {
  if (query.isPending) return <span role="status" aria-label="正在读取人数" className="inline-block h-3 w-5 animate-pulse rounded bg-surface-3" />;
  return <>{query.data ?? '—'}</>;
}

function memberLine(member: { label: string; memberNo: string } | null | undefined): ReactNode {
  if (!member) return '未指定';
  const name = member.label?.trim();
  const number = member.memberNo?.trim();
  if (!name) return '姓名未提供';
  return number ? (
    <>
      {name}
      <span className="block text-sm tabular text-ink-2">{number}</span>
    </>
  ) : name;
}

// ───────────────────────── 概览 ─────────────────────────

function OverviewCard({
  detail,
  registrations,
  passed,
  schedule,
  justPublished,
}: {
  schedule?: ReactNode;
  justPublished: boolean;
  detail: Detail;
  registrations: CountQuery | undefined;
  passed: CountQuery | undefined;
}) {
  const { activity, closure, counts } = detail;
  const registrationSummary = registrations &&
    (activity.statusCode !== 'draft' || !!registrations.data || !!counts.waitlistedRegistrations) && (
      <p className="flex flex-wrap gap-x-3 text-sm text-ink-2">
        <span>
          <span>报名数</span>{' '}
          <strong>
            <CountValue query={registrations} />
          </strong>
        </span>
        {passed && (
          <span>
            <span>已通过报名</span>{' '}
            <strong>
              <CountValue query={passed} />
            </strong>
          </span>
        )}
        {!!counts.waitlistedRegistrations && <span>候补 {counts.waitlistedRegistrations}</span>}
      </p>
    );
  if (activity.statusCode === 'draft') {
    const { date, time } = managementRange(activity.startAt, activity.endAt);
    const PlaceIcon = activity.isOnline ? Video : MapPin;
    return (
      <section aria-label="活动概览" className="space-y-1.5 px-1">
        <h2 id="managed-draft-title" tabIndex={-1} className="mb-2 text-xl leading-snug font-semibold wrap-anywhere text-ink">{activity.title}</h2>
        <div className="flex items-start gap-2 text-sm tabular text-ink">
          <CalendarDays size={16} className="mt-0.5 shrink-0 text-ink-2" strokeWidth={1.8} aria-hidden />
          <span className="flex flex-wrap gap-x-2">
            <span>{date}</span>
            <span>{time}</span>
          </span>
        </div>
        <div className="flex items-start gap-2 text-sm wrap-anywhere text-ink">
          <PlaceIcon size={16} className="mt-0.5 shrink-0 text-ink-2" strokeWidth={1.8} aria-hidden />
          <span>
            {activity.isOnline
              ? activity.location
                ? '线上参与方式 · ' + activity.location
                : '线上活动'
              : activity.location || '地点待确认'}
            {activity.locationSupplement && <span> · {activity.locationSupplement}</span>}
          </span>
        </div>
        {registrationSummary}
      </section>
    );
  }
  const badge = closureBadge(activity.statusCode, closure.status);
  return (
    <section aria-label="活动概览" className="space-y-1 px-1">
      <h2 id="managed-activity-title" tabIndex={-1} className="text-xl leading-snug font-semibold wrap-anywhere text-balance text-ink">
        {activity.title}
      </h2>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span role="status" className="text-sm font-medium text-ok-ink empty:hidden">
          {justPublished && '活动已发布'}
        </span>
        {activity.statusCode === 'published' ? (
          <PhaseBadge startAt={activity.startAt} endAt={activity.endAt} />
        ) : (
          <StatusBadge tone={toneOf(ACTIVITY_STATUS, activity.statusCode)}>
            {labelOf(ACTIVITY_STATUS, activity.statusCode)}
          </StatusBadge>
        )}
        {closure.status !== String(activity.statusCode) &&
          !(activity.statusCode === 'terminated' && closure.status === 'cancelled') && (
            <span className="text-sm text-ink-2">{badge.label}</span>
          )}
        <span className="text-sm tabular">
          {!bj(activity.startAt).isSame(bj(), 'year') && bj(activity.startAt).format('YYYY年')}
          {fmtRange(activity.startAt, activity.endAt)}
        </span>
      </div>
      <p className="break-words text-sm text-ink-2">
        {activity.isOnline && activity.location && '线上参与方式 · '}
        {activity.location || (activity.isOnline ? '线上活动' : '地点待确认')}
        {counts.sessions != null && ' · ' + counts.sessions + ' 个场次'}
      </p>
      {registrationSummary}
      {schedule}
    </section>
  );
}

// ───────────────────────── 下一步 ─────────────────────────

function closedArchiveHint(readiness: Detail['settledArchiveReadiness']): string {
  if (readiness === 'waiting') return '归档等待期尚未结束';
  if (readiness === 'not_closed') return '请先完成结算，再归档';
  return '暂时无法确认归档条件，请刷新后重试';
}

function LifecycleCard({
  detail,
  organizationName,
  meId,
  ownerMemberId,
  canReadRegistrations,
  canArchive,
  now,
  busy,
  onOpen,
  draftTools,
  publishCheck,
  receipt,
  onPublished,
  onRefreshReview,
  refreshingReview,
  reviews,
}: {
  detail: Detail;
  meId: string;
  ownerMemberId: string | undefined;
  canReadRegistrations: boolean;
  canArchive: boolean;
  now: Date;
  busy: boolean;
  onOpen: (dialog: DialogState) => void;
  draftTools: ReactNode;
  publishCheck: ReturnType<typeof useDraftPublishCheck>;
  receipt: ReturnType<typeof usePublicationReceipt>;
  onPublished: () => void;
  organizationName?: string;
  onRefreshReview: () => void;
  refreshingReview: boolean;
  reviews: OwnReviews;
}) {
  const { activity, closure, publishReview } = detail;
  const status = activity.statusCode;
  const reviewPending = awaitingReview(detail);
  const isInitiator = !!detail.initiator && detail.initiator.id === meId;
  const isOwner = !!meId && ownerMemberId === meId;
  const started = Date.parse(activity.startAt) <= now.getTime();
  if (status === 'draft' && reviewPending) {
    return (
      <section aria-label="审核进度">
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <h2 className="flex items-center gap-2 font-semibold text-ink">
            <span className="size-2 rounded-full bg-brand" aria-hidden />
            发布审核中
          </h2>
          <Button
            variant="ghost"
            size="sm"
            className="px-1!"
            icon={<RefreshCw size={15} strokeWidth={1.8} aria-hidden />}
            onClick={onRefreshReview}
            loading={refreshingReview}
            disabled={busy}
          >
            刷新进度
          </Button>
        </div>
        {reviews.match && (
          <p className="text-sm text-ink-2">如需修改，请先撤回申请。</p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1">
          <ButtonLink
            to={`/manage/activities/${activity.id}/setup`}
            state={{ managedDetailId: activity.id }}
            variant="ghost"
            size="sm"
            className="px-2! text-navy!"
          >
            查看活动设置
          </ButtonLink>
          <ReviewEntry model={reviews} disabled={busy || refreshingReview} />
        </div>
      </section>
    );
  }

  const canClone = status === 'draft' ? isInitiator && !reviewPending : isOwner;
  const returned = status === 'draft' && publishReview.status === 'returned';
  const canCheck = !publishReview.emergencyDraft && !refreshingReview;
  const ready = canCheck && publishCheck.ready;
  const prerequisites = canCheck && <DraftPublishCheck detail={detail} check={publishCheck} />;
  // 本页已按原申请显示结果。重读详情的状态不能充当本次撤回回执。
  const shownWithdrawal = publishReview.status === 'withdrawn' && reviews.result && 'item' in reviews.result &&
    (!publishReview.latestRequestId || reviews.result.item.id === publishReview.latestRequestId);
  const reviewText =
    !shownWithdrawal && publishReview.status && publishReview.requestType && publishReview.status !== 'approved'
      ? `${publishReview.requestType === 'initial' ? '发布审核' : '变更审核'}：${REVIEW_STATUS[publishReview.status] ?? publishReview.status}`
      : null;

  return (
    <div className="space-y-3">
      {reviewText && (
        <div className="space-y-1 text-sm wrap-anywhere text-ink-2">
          <p className={returned ? 'font-semibold text-warn-ink' : 'font-medium text-ink'}>
            {returned ? '已退回' : reviewText}
          </p>
          {publishReview.requestType === 'change' && (
            <p className="mt-1">
              {publishReview.status === 'approved'
                ? '变更已应用，可在活动设置查看当前场次和岗位。'
                : '本次申请未改动原活动。'}
            </p>
          )}
          {publishReview.reviewNote && <p className="text-base text-ink">{publishReview.reviewNote}</p>}
          {publishReview.requestType === 'change' && reviewPending && (
            <Button
              className="mt-2"
              variant="secondary"
              disabled={busy}
              loading={refreshingReview}
              onClick={onRefreshReview}
            >
              刷新审核状态
            </Button>
          )}
        </div>
      )}

      {status === 'draft' && publishReview.emergencyDraft && (
        <p className="text-sm text-ink-2">紧急呼叫只用于通知。可以补充场次和岗位，本草稿不能发布。</p>
      )}
      {status !== 'draft' && !isOwner && !isInitiator && (
        <p className="text-sm text-ink-2">
          {canReadRegistrations ? '报名信息可在上方的报名入口查看。' : '请在上方选择你负责的工作。'}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {status === 'draft' && isInitiator && !reviewPending && (
          <>
            {ready && prerequisites}
            {/* 条件返回和详情重读都保留编辑按钮，重读期间原地禁用，不能沿用旧稿编辑。 */}
            <div
              className={ready
                ? 'flex w-full flex-wrap items-center gap-2 [&>button]:grow [&>button]:px-2'
                : 'flex w-full flex-wrap items-center gap-2'}
              onClickCapture={publishCheck.acknowledge}
            >
              <Button
                variant={returned ? 'primary' : 'secondary'}
                disabled={busy || refreshingReview}
                onClick={() => onOpen({ kind: 'edit' })}
              >
                编辑活动
              </Button>
              {ready && (
                <EffectiveAction
                  receipt={receipt}
                  onPublished={onPublished}
                  id={activity.id}
                  draft={detail}
                  organizationName={organizationName}
                  metricLabel={publishCheck.result?.metrics.label}
                  wholeSession={publishCheck.result?.wholeSession}
                  recheckFocus={publishCheck.recheckFocus}
                  busy={busy}
                  onSubmitReview={() => onOpen({ kind: 'submit-review', draft: detail })}
                />
              )}
            </div>
            {!ready && prerequisites}
            {!ready && !publishReview.emergencyDraft && (refreshingReview || !publishCheck.result) && (
              <PublicationCheck
                receipt={receipt}
                retry={publishCheck.failed && !refreshingReview ? publishCheck.retry : undefined}
                label="重新核对场次和成果"
              />
            )}
          </>
        )}
        {status === 'published' && reviewPending && (
          <ReviewEntry model={reviews} disabled={busy || refreshingReview} />
        )}
      </div>
      {!(status === 'draft' && reviewPending) && (canArchive || canClone || isOwner || isInitiator) && (
        <details open={status !== 'draft' || undefined}>
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between py-2 text-sm font-medium text-ink-2">
            {status === 'draft' ? '场次、报名与草稿操作' : '复用、归档与结束'}
            <ChevronDown size={16} strokeWidth={1.8} aria-hidden className="in-open:rotate-180" />
          </summary>
          {draftTools}
          <div className="mt-2 flex flex-wrap gap-2">
            {canArchive && (
              <Button variant="secondary" onClick={() => onOpen({ kind: 'archive' })} disabled={busy}>
                归档
              </Button>
            )}
            {status === 'archived' && (isOwner || isInitiator) && (
              <Button variant="secondary" onClick={() => onOpen({ kind: 'unarchive' })} disabled={busy}>
                取消归档
              </Button>
            )}
            {canClone && (
              <Button variant="secondary" onClick={() => onOpen({ kind: 'clone' })} disabled={busy}>
                克隆为新草稿
              </Button>
            )}

            {status === 'draft' && isInitiator && !reviewPending && (
              <Button variant="danger" onClick={() => onOpen({ kind: 'cancel' })} disabled={busy}>
                取消活动
              </Button>
            )}
            {status === 'draft' && isInitiator && !reviewPending && !publishReview.latestRequestId && (
              <Button variant="danger" onClick={() => onOpen({ kind: 'delete' })} disabled={busy}>
                删除草稿
              </Button>
            )}
            {status === 'published' && isOwner && !started && (
              <Button variant="danger" onClick={() => onOpen({ kind: 'cancel' })} disabled={busy}>
                取消活动
              </Button>
            )}
            {status === 'published' && isOwner && started && (
              <Button variant="danger" onClick={() => onOpen({ kind: 'terminate' })} disabled={busy}>
                终止活动
              </Button>
            )}
          </div>

          {isOwner && ['published', 'completed', 'terminated'].includes(status) && !canArchive && (
            <p className="text-sm text-ink-2">
              {closure.status === 'closed'
                ? closedArchiveHint(detail.settledArchiveReadiness)
                : '结算闭环并过归档等待期后才能归档。'}
            </p>
          )}
          {status === 'cancelled' && (
            <p className="text-sm text-ink-2">已取消的活动不能归档；需要复用配置时可以克隆为新草稿。</p>
          )}
        </details>
      )}
    </div>
  );
}

// ───────────────────────── 基本信息 ─────────────────────────

function BasicInfoCard({
  detail,
  organizationName,
  duty,
  canEdit,
  refreshingDraft,
  editHint,
  onEdit,
}: {
  detail: Detail;
  organizationName?: string;
  duty: string;
  canEdit: boolean;
  refreshingDraft: boolean;
  editHint?: string;
  onEdit: () => void;
}) {
  const { activity } = detail;
  const items = [
    ...(activity.statusCode !== 'draft' && activity.location && activity.locationSupplement
      ? [{ label: '具体集合点', value: activity.locationSupplement }]
      : []),
    { label: '类型', value: labelOf(ACTIVITY_TYPE_NAMES, activity.activityTypeCode) },
    ...(organizationName ? [{ label: '组织', value: organizationName }] : []),
    ...(detail.initiator?.id && detail.initiator.id === detail.owner?.id
      ? [{ label: '发起人兼负责人', value: memberLine(detail.initiator) }]
      : [
          { label: '发起人', value: memberLine(detail.initiator) },
          ...(activity.statusCode === 'draft' && !detail.owner && detail.initiator ? [] : [
            { label: '负责人', value: memberLine(detail.owner) },
          ]),
        ]),
    ...(activity.statusCode === 'draft' ? [] : [{ label: '我的职责', value: duty }]),
    { label: '最近更新', value: fmtRelative(activity.updatedAt) },
  ];
  return (
    <Card className="space-y-3">
      <CardHeader
        title="基本信息"
        subtitle={canEdit && refreshingDraft ? '正在更新草稿，请稍后编辑' : editHint}
        action={
          canEdit && activity.statusCode !== 'draft' ? (
            <Button
              variant="ghost"
              size="sm"
              className="px-1 text-navy"
              icon={<Pencil size={15} />}
              loading={refreshingDraft}
              onClick={onEdit}
            >
              {activity.statusCode === 'published' ? '编辑说明' : '编辑活动'}
            </Button>
          ) : undefined
        }
      />
      <KeyValue items={items} />
      {activity.description && (
        <div className="border-t border-hairline pt-3">
          <p className="text-sm text-ink-2">活动说明</p>
          <p className="mt-1 text-base leading-relaxed whitespace-pre-line text-ink">
            {activity.description}
          </p>
        </div>
      )}
    </Card>
  );
}

class UnconfirmedSave extends Error {}

/** 只有在可编辑时已打开的表单才能保留输入。直接打开待审稿不会创建编辑器。 */
function StartedEdit(props: React.ComponentProps<typeof EditForm>) {
  const [started] = useState(() => props.detail.activity.statusCode !== 'draft' || !awaitingReview(props.detail));
  return started ? <EditForm {...props} /> : null;
}

function EditForm({
  detail,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  detail: Detail;
  busy: boolean;
  error: unknown;
  onCancel: () => void;
  onSubmit: (patch: PatchAppManagedActivityDto) => Promise<boolean>;
}) {
  const [activity] = useState(detail.activity);
  const conflict = isDraftEditConflict(error) || (activity.statusCode === 'draft' && awaitingReview(detail));
  const published = activity.statusCode === 'published';
  const activityTypes = useActivityTypeOptions(!published);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [title, setTitle] = useState(activity.title);
  const [activityTypeCode, setActivityTypeCode] = useState(activity.activityTypeCode);
  const [allocationModeCode, setAllocationModeCode] = useState(activity.allocationModeCode);
  const [startAt, setStartAt] = useState(draftTime(activity.startAt));
  const [endAt, setEndAt] = useState(draftTime(activity.endAt));
  const [location, setLocation] = useState(activity.location);
  const [isOnline, setOnline] = useState(activity.isOnline);
  const [supplement, setSupplement] = useState(activity.locationSupplement ?? '');
  const [capacity, setCapacity] = useState(activity.capacity ? String(activity.capacity) : '');
  const [description, setDescription] = useState(activity.description ?? '');
  const conflicting = registrationConflict(activity);
  // 旧稿可能只保留开关或两值互相矛盾。未明确选定前，保存其他字段不重发原方式。
  const originalMode = registrationProblem(activity) ? '' : activity.registrationModeCode ?? '';
  const [registrationModeCode, setRegistrationModeCode] = useState<keyof typeof registrationLabel | ''>(originalMode);
  const [visibilityCode, setVisibilityCode] = useState(activity.visibilityCode ?? 'internal');
  const [requiresInsurance, setRequiresInsurance] = useState(activity.requiresInsurance);
  const [registrationNotes, setRegistrationNotes] = useState(activity.registrationNotes ?? '');
  const [registrationDeadline, setRegistrationDeadline] = useState(
    draftTime(activity.registrationDeadline),
  );
  const [gender, setGender] = useState(activity.genderRequirementCode ?? 'any');
  const [initialGrades] = useState(detail.gradeCodes);
  const [grades, setGrades] = useState(initialGrades ?? []);
  const [content, setContent] = useState(markdownBody(activity.content));
  const [coordinates, setCoordinates] = useState<{ longitude: number; latitude: number } | null>(
    activity.locationLongitude != null && activity.locationLatitude != null
      ? { longitude: activity.locationLongitude, latitude: activity.locationLatitude }
      : null,
  );
  const [defaultLocationRequired, setDefaultLocationRequired] = useState(
    activity.defaultLocationRequired ?? false,
  );
  const [defaultRadius, setDefaultRadius] = useState(
    activity.defaultCheckInRadiusMeters == null ? '' : String(activity.defaultCheckInRadiusMeters),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [discarding, setDiscarding] = useState(false);
  const [showBody, setShowBody] = useState(false);
  const [checking, setChecking] = useState(false);
  const [verification, setVerification] = useState<'unchanged' | 'changed' | 'offline'>();
  const [lastPatch, setLastPatch] = useState<PatchAppManagedActivityDto>();
  const viewer = useManagementScope();
  const invalidate = useInvalidateManaged();
  const uncertain = !published && (isResultUnknown(error) || error instanceof UnconfirmedSave) && !!lastPatch;
  const needsCheck = uncertain && verification !== 'unchanged';
  const pending = busy || checking || uploadingImage;
  const fields = JSON.stringify([
    title,
    activityTypeCode,
    allocationModeCode,
    startAt,
    endAt,
    location,
    isOnline,
    supplement,
    capacity,
    description,
    registrationModeCode,
    visibilityCode,
    requiresInsurance,
    registrationNotes,
    registrationDeadline,
    gender,
    grades,
    content,
    coordinates,
    defaultLocationRequired,
    defaultRadius,
  ]);
  const [original] = useState(fields);
  const dirty = original !== fields;
  const form = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (!conflicting || published) return;
    const mode = form.current?.querySelector<HTMLSelectElement>('#edit-registration-mode');
    mode?.focus({ preventScroll: true });
    mode?.scrollIntoView?.({ block: 'center' });
  }, [conflicting, published]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => {
    const name = Object.keys(errors).find((key) => errors[key]);
    if (!name || !form.current) return;
    const ids: Record<string, string> = {
      time: 'start',
      deadline: 'registration-deadline',
      activityType: 'type',
      registration: 'registration-mode',
    };
    const target = form.current.querySelector<HTMLElement>(
      name === 'location' ? '[aria-label="活动地点"] button' : '#edit-' + (ids[name] ?? name),
    );
    const section = target?.closest('details');
    if (section) section.open = true;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
  }, [errors]);

  const dismiss = () => {
    if (pending) return;
    if (dirty) setDiscarding(true);
    else onCancel();
  };

  const checkSave = async () => {
    if (pending || !lastPatch) return;
    setChecking(true);
    try {
      const current = await readManagedDetail(activity.id, viewer);
      if (ownDraft(current, viewer.memberId) && !awaitingReview(current)) {
        const matches = Object.entries(lastPatch).every(([key, value]) => {
          if (key === 'expectedUpdatedAt') return true;
          const actual = key === 'gradeCodes' ? current.gradeCodes : Reflect.get(current.activity, key);
          if (['startAt', 'endAt', 'registrationDeadline'].includes(key) && typeof value === 'string') {
            return Date.parse(actual) === Date.parse(value);
          }
          return JSON.stringify(actual) === JSON.stringify(value);
        });
        if (matches) {
          toast.success('已核对，草稿与本次修改一致');
          onCancel();
          void invalidate();
          return;
        }
        if (current.activity.updatedAt === activity.updatedAt) {
          setVerification('unchanged');
          return;
        }
      }
      setVerification('changed');
    } catch (reason) {
      if (readDenied(reason)) {
        onCancel();
        void invalidate();
      } else if (!(reason instanceof IdentityChangedError)) setVerification('offline');
    } finally {
      setChecking(false);
    }
  };

  const submit = async () => {
    if (conflict || pending || needsCheck) return;
    const found: Record<string, string> = {};
    if (
      !published &&
      activityTypeCode !== activity.activityTypeCode &&
      (!activityTypes.isSuccess || !activityTypes.data.some(({ code }) => code === activityTypeCode))
    )
      found.activityType = '请从当前活动类型中重新选择';
    if (!published && activity.visibilityCode === 'invitation' && visibilityCode !== 'invitation' &&
        activity.isPublicRegistration && !registrationModeCode)
      found.registration = '扩大可见范围前，请明确选择报名方式';
    if (!title.trim()) found.title = '请填写活动标题';
    if (title.trim() !== activity.title && [...title.trim()].length > 100)
      found.title = '活动标题不能超过 100 字';
    const moved =
      location.trim() !== activity.location.trim() ||
      isOnline !== activity.isOnline ||
      (coordinates?.longitude ?? null) !== (activity.locationLongitude ?? null) ||
      (coordinates?.latitude ?? null) !== (activity.locationLatitude ?? null);
    const noteChanged = supplement.trim() !== (activity.locationSupplement ?? '');
    const issue = locationError(isOnline, location, coordinates);
    if (
      !published &&
      (moved || noteChanged || (defaultLocationRequired && !activity.defaultLocationRequired)) &&
      issue
    )
      found.location = issue;
    const start = Date.parse(fromDraftTime(startAt));
    const end = Date.parse(fromDraftTime(endAt));
    if (Number.isNaN(start) || Number.isNaN(end)) found.time = '请选择起止时间';
    else if (start >= end) found.time = '结束时间必须晚于开始时间';
    const startChanged = startAt !== draftTime(activity.startAt);
    const endChanged = endAt !== draftTime(activity.endAt);
    const savedDeadline = draftTime(activity.registrationDeadline);
    const deadlineChanged = registrationDeadline !== savedDeadline;
    const deadline = registrationDeadline ? fromDraftTime(registrationDeadline) : null;
    if (!published && (deadlineChanged || startChanged || endChanged) && deadline && Date.parse(deadline) > end)
      found.deadline = '报名截止时间不能晚于活动结束时间';
    const numericRadius = defaultRadius.trim() ? Number(defaultRadius) : null;
    if (
      defaultLocationRequired &&
      numericRadius !== null &&
      !(Number.isInteger(numericRadius) && numericRadius >= 50 && numericRadius <= 10000)
    )
      found.radius = '请输入 50–10000 米之间的整数';
    if (capacity && (!Number.isInteger(Number(capacity)) || Number(capacity) < 1))
      found.capacity = '名额必须是大于 0 的整数';
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const patch: PatchAppManagedActivityDto = {};
    if (published || description !== (activity.description ?? '')) patch.description = description.trim();
    if (!published) {
      if (title.trim() !== activity.title) patch.title = title.trim();
      if (activityTypeCode !== activity.activityTypeCode) patch.activityTypeCode = activityTypeCode;
      if (allocationModeCode !== activity.allocationModeCode) patch.allocationModeCode = allocationModeCode;
      if (startChanged) patch.startAt = fromDraftTime(startAt);
      if (endChanged) patch.endAt = fromDraftTime(endAt);
      if (isOnline !== activity.isOnline) patch.isOnline = isOnline;
      if (moved) patch.location = location.trim();
      if (moved || noteChanged) patch.locationSupplement = supplement.trim();
      if (moved && coordinates) {
        patch.locationLongitude = coordinates.longitude;
        patch.locationLatitude = coordinates.latitude;
      }
      if (deadlineChanged) patch.registrationDeadline = deadline;
      if (registrationNotes !== (activity.registrationNotes ?? ''))
        patch.registrationNotes = registrationNotes.trim();
      if (content !== markdownBody(activity.content)) patch.content = markdownContent(content);
      if (gender !== (activity.genderRequirementCode ?? 'any')) patch.genderRequirementCode = gender;
      if (
        initialGrades &&
        (initialGrades.length !== grades.length || grades.some((code) => !initialGrades.includes(code)))
      )
        patch.gradeCodes = grades;
      if (defaultLocationRequired !== (activity.defaultLocationRequired ?? false))
        patch.defaultLocationRequired = defaultLocationRequired;
      if (defaultLocationRequired && numericRadius !== (activity.defaultCheckInRadiusMeters ?? null))
        patch.defaultCheckInRadiusMeters = numericRadius;
      if (capacity !== (activity.capacity ? String(activity.capacity) : ''))
        patch.capacity = capacity ? Number(capacity) : null;
      if (registrationModeCode && registrationModeCode !== originalMode) {
        patch.registrationModeCode = registrationModeCode;
        patch.isPublicRegistration = registrationModeCode === 'open_apply';
      }
      if (visibilityCode !== (activity.visibilityCode ?? 'internal')) patch.visibilityCode = visibilityCode;
      if (requiresInsurance !== activity.requiresInsurance) patch.requiresInsurance = requiresInsurance;
      if (Object.keys(patch).length === 0) {
        onCancel();
        return;
      }
      patch.expectedUpdatedAt = activity.updatedAt;
    }
    setLastPatch(patch);
    setVerification(undefined);
    if (await onSubmit(patch)) onCancel();
  };

  const readOnly = conflict || verification === 'changed';
  const copy = useRef<HTMLDivElement>(null);
  const issueMessage = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!readOnly || discarding) return;
    const target = copy.current ?? issueMessage.current;
    target?.focus({preventScroll:true});
    target?.scrollIntoView?.({block:'start'});
  }, [readOnly, discarding]);
  const unsavedText = readOnly ? [
    title !== activity.title && title,
    location !== activity.location && location,
    supplement !== (activity.locationSupplement ?? '') && supplement,
    description !== (activity.description ?? '') && description,
    registrationNotes !== (activity.registrationNotes ?? '') && registrationNotes,
    content !== markdownBody(activity.content) && content,
  ].filter(Boolean).join('\n') : '';
  const issue = conflict
    ? awaitingReview(detail) || (isApiError(error) && error.code === 20032)
      ? '这场活动已在审核中，本次修改没有保存。请先复制要保留的文字，再关闭编辑。'
      : '草稿已有更新，这次没有保存。请先复制要保留的文字，再关闭编辑查看最新状态。'
    : uncertain
      ? verification === 'changed'
        ? '草稿已有其他改动。请先复制要保留的文字，再返回查看。'
        : verification === 'unchanged'
          ? '草稿还没有更新。修改已保留，可再次保存。'
          : verification === 'offline'
            ? '仍未能核对结果。请联网后再核对，输入已保留。'
            : '没有收到保存结果，请先核对。输入已保留。'
      : error && !(error instanceof IdentityChangedError)
        ? errorMessage(error)
        : '';
  return (
    <>
      <Sheet
        open
        onClose={dismiss}
        title="编辑基本信息"
        description={conflict ? '本次修改只保留在这里' : published ? '这里只保存活动说明' : '保存到我的草稿，不会提交审核'}
        footer={
          <>
            {issue && (
              <p ref={issueMessage} tabIndex={-1} role="alert" className="mb-2 text-sm text-danger-ink">
                {issue}
              </p>
            )}
            <div className="flex gap-2">
              <Button variant="secondary" block onClick={dismiss} disabled={pending}>
                取消
              </Button>
              {needsCheck ? (
                <Button
                  block
                  onClick={() => void checkSave()}
                  disabled={pending || verification === 'changed'}
                  loading={checking}
                >
                  核对保存结果
                </Button>
              ) : (
                <Button block onClick={() => void submit()} disabled={pending || conflict} loading={busy}>
                  保存
                </Button>
              )}
            </div>
          </>
        }
      >
        {unsavedText && (
          <div ref={copy} tabIndex={-1} role="group" aria-label="未保存的文字" className="mb-4 space-y-1 rounded-control bg-surface-2 p-3">
            <p className="text-sm text-ink-2">长按复制未保存的文字</p>
            <p className="whitespace-pre-wrap wrap-anywhere select-text">{unsavedText}</p>
          </div>
        )}
        <fieldset ref={form} disabled={busy || checking || needsCheck || conflict} className="min-w-0 space-y-4">
          {published ? (
            <Field label="活动说明" htmlFor="edit-description" hint="列表上的简短说明，用纯文本">
              <Textarea
                id="edit-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="集合安排、装备要求、注意事项"
              />
            </Field>
          ) : (
            <>
              {detail.publishReview.status === 'returned' && detail.publishReview.reviewNote && (
                <p className="rounded-control bg-warn-tint px-3 py-2 text-sm wrap-anywhere text-warn-ink">
                  <strong className="mr-2">退回意见</strong>
                  {detail.publishReview.reviewNote}
                </p>
              )}
              <Field label="活动标题" required htmlFor="edit-title" error={errors.title}>
                <Input
                  id="edit-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  invalid={!!errors.title}
                />
              </Field>
              <MapPlaceField
                key={String(isOnline)}
                online={isOnline}
                address={location}
                point={coordinates}
                supplement={supplement}
                error={errors.location}
                onPlace={(address, point, note) => {
                  setLocation(address);
                  setCoordinates(point);
                  setSupplement(note);
                  setErrors((old) => ({ ...old, location: '' }));
                }}
                onSupplement={setSupplement}
              />
              <Switch
                label="线上活动"
                checked={isOnline}
                disabled={(detail.counts.sessions ?? 0) > 0}
                description={
                  (detail.counts.sessions ?? 0) > 0 ? '已有场次，活动和场次须使用同一种参与方式。' : undefined
                }
                onChange={(value) => {
                  setOnline(value);
                  setLocation('');
                  setSupplement('');
                  setCoordinates(null);
                  setDefaultLocationRequired(false);
                  setDefaultRadius('');
                }}
              />
              <details className="border-t border-hairline">
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between py-3 font-medium text-ink">
                  活动时间与类型
                  <ChevronDown size={16} strokeWidth={1.8} aria-hidden className="in-open:rotate-180" />
                </summary>
                <div className="space-y-3">
                  <ActivityTypeSelect
                    id="edit-type"
                    options={activityTypes}
                    value={activityTypeCode}
                    existing={{
                      code: activity.activityTypeCode,
                      label: labelOf(ACTIVITY_TYPE_NAMES, activity.activityTypeCode),
                    }}
                    onChange={setActivityTypeCode}
                    error={errors.activityType}
                  />
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="开始时间" required htmlFor="edit-start" error={errors.time}>
                      <Input
                        id="edit-start"
                        step="any"
                        type="datetime-local"
                        value={startAt}
                        onChange={(event) => setStartAt(event.target.value)}
                        invalid={!!errors.time}
                      />
                    </Field>
                    <Field label="结束时间" required htmlFor="edit-end">
                      <Input
                        id="edit-end"
                        step="any"
                        type="datetime-local"
                        value={endAt}
                        onChange={(event) => setEndAt(event.target.value)}
                        invalid={!!errors.time}
                      />
                    </Field>
                  </div>
                </div>
              </details>
              <details className="border-t border-hairline" open={conflicting || undefined}>
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between py-3 font-medium text-ink">
                  报名、名额与签到要求
                  <ChevronDown size={16} strokeWidth={1.8} aria-hidden className="in-open:rotate-180" />
                </summary>
                <div className="space-y-3">
                  <Field
                    label="报名截止"
                    htmlFor="edit-registration-deadline"
                    error={errors.deadline}
                    hint="留空随活动结束，最晚可选结束时间"
                  >
                    <Input
                      type="datetime-local"
                      id="edit-registration-deadline"
                      step="any"
                      value={registrationDeadline}
                      max={endAt || undefined}
                      onChange={(event) => setRegistrationDeadline(event.target.value)}
                    />
                  </Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="名额" htmlFor="edit-capacity" error={errors.capacity} hint="留空为不限">
                      <Input
                        id="edit-capacity"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        value={capacity}
                        onChange={(event) => setCapacity(event.target.value)}
                        invalid={!!errors.capacity}
                      />
                    </Field>
                    <Field label="录取方式" htmlFor="edit-allocation">
                      <Select
                        id="edit-allocation"
                        value={allocationModeCode}
                        onChange={(event) =>
                          setAllocationModeCode(
                            event.target.value as NonNullable<
                              PatchAppManagedActivityDto['allocationModeCode']
                            >,
                          )
                        }
                      >
                        {Object.keys(ALLOCATION_MODE).map((code) => (
                          <option key={code} value={code}>
                            {labelOf(ALLOCATION_MODE, code)}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </div>
                  <Field
                    label="报名方式"
                    htmlFor="edit-registration-mode"
                    error={errors.registration}
                    hint={visibilityCode === 'invitation' ? '仅受邀人可见时，不能开放队员申请。' :
                      !registrationModeCode ? registrationProblem(activity) : undefined}
                  >
                    <Select
                      id="edit-registration-mode"
                      value={registrationModeCode}
                      onChange={(event) => {
                        setRegistrationModeCode(event.target.value as keyof typeof registrationLabel);
                        setErrors((old) => ({ ...old, registration: '' }));
                      }}
                    >
                      {!originalMode && <option value="" disabled>{conflicting ? '请重新选择' : '未设置'}</option>}
                      {Object.entries(registrationLabel).map(([code, label]) => (
                        <option key={code} value={code} disabled={visibilityCode === 'invitation' && code === 'open_apply'}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="活动可见范围" htmlFor="edit-visibility">
                    <Select
                      id="edit-visibility"
                      value={visibilityCode}
                      onChange={(event) => {
                        const next = event.target.value as NonNullable<PatchAppManagedActivityDto['visibilityCode']>;
                        setVisibilityCode(next);
                        if (next === 'invitation' && (!registrationModeCode || registrationModeCode === 'open_apply')) {
                          const previous = registrationModeCode || activity.registrationModeCode;
                          setRegistrationModeCode(previous === 'paused' || previous === 'admin_only' ? previous : 'invitation_only');
                        }
                      }}
                    >
                      {Object.entries(activityVisibility).map(([code, label]) => (
                        <option key={code} value={code}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="性别限制" htmlFor="edit-gender">
                    <Select
                      id="edit-gender"
                      value={gender}
                      onChange={(event) => setGender(event.target.value)}
                    >
                      {Object.keys(GENDER_REQUIREMENT).map((code) => (
                        <option key={code} value={code}>
                          {labelOf(GENDER_REQUIREMENT, code)}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {initialGrades ? (
                    <GradeLimit value={grades} onChange={setGrades} />
                  ) : (
                    <p className="text-sm text-ink-2">队员等级限制请在「报名 → 编辑资格条件」查看和修改。</p>
                  )}
                  {!isOnline && (
                    <>
                      <Switch
                        checked={defaultLocationRequired}
                        onChange={setDefaultLocationRequired}
                        label="要求定位签到"
                        description="用于新建场次，已有场次可分别调整"
                      />
                      {defaultLocationRequired && (
                        <Field label="默认允许距离（米）" htmlFor="edit-radius" error={errors.radius}>
                          <Input
                            id="edit-radius"
                            type="number"
                            min={50}
                            max={10000}
                            value={defaultRadius}
                            onChange={(event) => setDefaultRadius(event.target.value)}
                          />
                        </Field>
                      )}
                    </>
                  )}
                  <Switch
                    checked={requiresInsurance}
                    onChange={setRequiresInsurance}
                    label="要求有效保险"
                    description="报名时会校验保险是否覆盖活动日期"
                  />
                </div>
              </details>
              <details
                className="border-t border-hairline"
                onToggle={(e) => {
                  if (e.currentTarget.open) setShowBody(true);
                }}
              >
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between py-3 font-medium text-ink">
                  活动说明、报名说明与正文
                  <ChevronDown size={16} strokeWidth={1.8} aria-hidden className="in-open:rotate-180" />
                </summary>
                <div className="space-y-3">
                  <Field label="活动说明" htmlFor="edit-description" hint="列表上的简短说明，用纯文本">
                    <Textarea
                      id="edit-description"
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      placeholder="集合安排、装备要求、注意事项"
                    />
                  </Field>
                  <Field label="报名说明" htmlFor="edit-registration-notes">
                    <Textarea
                      id="edit-registration-notes"
                      value={registrationNotes}
                      onChange={(event) => setRegistrationNotes(event.target.value)}
                    />
                  </Field>
                  {showBody && (
                    <Field label="详情正文" htmlFor="edit-content" hint="支持 Markdown">
                      <ActivityBodyEditor
                        id="edit-content"
                        value={content}
                        onChange={setContent}
                        activityId={activity.id}
                        imageUrls={activity.contentImageUrls}
                        onUploadStateChange={setUploadingImage}
                        disabled={busy || conflict}
                      />
                    </Field>
                  )}
                </div>
              </details>
            </>
          )}
        </fieldset>
      </Sheet>
      <ConfirmDialog
        open={discarding}
        title="放弃未保存的修改？"
        description="放弃后将丢失这次填写的内容。"
        cancelLabel={readOnly ? '返回查看' : '继续编辑'}
        confirmLabel="放弃修改"
        danger
        onConfirm={onCancel}
        onCancel={() => setDiscarding(false)}
      />
    </>
  );
}

// ───────────────────────── 需要原因的操作 ─────────────────────────

function ReasonForm({
  label,
  placeholder,
  reasonRequired,
  acknowledge,
  confirmLabel,
  danger,
  busy,
  onCancel,
  onConfirm,
}: {
  label: string;
  placeholder?: string;
  reasonRequired: boolean;
  acknowledge?: string;
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => Promise<boolean>;
}) {
  const [reason, setReason] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (reasonRequired && !reason.trim()) {
      setError(`请填写${label}`);
      return;
    }
    if (acknowledge && !acknowledged) {
      setError('请先勾选确认');
      return;
    }
    setError(null);
    if (await onConfirm(reason.trim())) onCancel();
  };
  return (
    <>
      <div className="space-y-3">
        <Field label={label} required={reasonRequired} htmlFor="lifecycle-reason" error={error}>
          <Textarea
            id="lifecycle-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder={placeholder}
            invalid={!!error}
          />
        </Field>
        {acknowledge && <Checkbox checked={acknowledged} onChange={setAcknowledged} label={acknowledge} />}
      </div>
      <div className="mt-5 flex gap-2">
        <Button variant="secondary" block onClick={onCancel} disabled={busy}>
          取消
        </Button>
        <Button variant={danger ? 'danger' : 'primary'} block onClick={() => void submit()} loading={busy}>
          {confirmLabel}
        </Button>
      </div>
    </>
  );
}

// ───────────────────────── 责任关系 ─────────────────────────

function useCandidatePicker(activityId: string) {
  const [keyword, setKeyword] = useState('');
  const [memberId, setMemberId] = useState('');
  const query = keyword.trim();
  const debounced = useDebouncedValue(query, 300);
  const options = useCollaboratorOptions(activityId, debounced);
  // 保留原选择，只允许提交与当前搜索词匹配、仍在这份名单中的队员。
  const loading = query !== debounced || options.isFetching || options.isPending;
  const candidates = loading || options.isError ? [] : options.data;
  const selected = candidates.find((candidate) => candidate.id === memberId);
  return { keyword, setKeyword, setMemberId, loading, options, candidates, selected };
}

function CandidatePicker({
  picker,
  forInitiator = false,
}: {
  picker: ReturnType<typeof useCandidatePicker>;
  forInitiator?: boolean;
}) {
  const { keyword, setKeyword, setMemberId, loading, options, candidates, selected } = picker;
  const searching = !!keyword.trim();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-3">
      {(searching || loading || candidates.length > 0) && (
        <Field label="搜索队员" htmlFor="candidate-keyword">
          <Input
            ref={input}
            id="candidate-keyword"
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="输入姓名或队员编号"
          />
        </Field>
      )}
      {loading ? (
        <SkeletonList rows={3} />
      ) : options.isError ? (
        <ErrorState
          title="暂时读不到候选名单"
          error={options.error}
          onRetry={readDenied(options.error) ? undefined : () => void options.refetch()}
          className="py-4"
        />
      ) : candidates.length === 0 ? (
        <EmptyState
          title={searching ? '没有匹配的队员' : forInitiator ? '暂时没有可接手的队员' : '暂时没有符合条件的队员'}
          description={searching
            ? '换个姓名或队员编号试试。'
            : forInitiator
              ? '接手人须是本组织其他有效正式队员。'
              : '候选人须为本活动报名通过者或活动组织成员，且尚未承担责任。'}
          action={searching ? (
            <Button variant="secondary" onClick={() => { setKeyword(''); input.current?.focus(); }}>
              清空搜索
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => void options.refetch()}>重新加载</Button>
          )}
          className="px-1! py-4!"
        />
      ) : (
        <div role="radiogroup" aria-label="候选队员" className="space-y-1">
          {candidates.map((candidate) => (
            <Radio
              key={candidate.id}
              name="candidate"
              className="min-h-11"
              value={candidate.id}
              checked={selected?.id === candidate.id}
              onChange={() => setMemberId(candidate.id)}
              label={candidate.label}
              description={`${candidate.memberNo} · ${candidate.eligibilitySource === 'participant' ? '本活动报名通过者' : '活动组织成员'}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function AddCollaboratorForm({
  activityId,
  busy,
  onCancel,
  onSubmit,
}: {
  activityId: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (value: {
    memberId: string;
    canManageRegistrations: boolean;
    canManageAttendance: boolean;
    reason: string;
  }) => Promise<boolean>;
}) {
  const picker = useCandidatePicker(activityId);
  const memberId = picker.selected?.id;
  const [canManageRegistrations, setCanManageRegistrations] = useState(true);
  const [canManageAttendance, setCanManageAttendance] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!memberId) {
      setError('请选择一位队员');
      return;
    }
    if (!canManageRegistrations && !canManageAttendance) {
      setError('协办人至少需要一项权限');
      return;
    }
    setError(null);
    if (await onSubmit({ memberId, canManageRegistrations, canManageAttendance, reason: reason.trim() }))
      onCancel();
  };
  return (
    <>
      <div className="space-y-4">
        <CandidatePicker picker={picker} />
        <div className="space-y-3 border-t border-hairline pt-3">
          <p className="text-sm font-medium text-ink">协办权限</p>
          <Checkbox
            checked={canManageRegistrations}
            onChange={setCanManageRegistrations}
            label="报名管理"
            description="审核报名、候补与取消"
          />
          <Checkbox
            checked={canManageAttendance}
            onChange={setCanManageAttendance}
            label="考勤管理"
            description="现场签到签退、登记到离时间与考勤更正"
          />
        </div>
        <Field label="添加原因" htmlFor="collaborator-reason" error={error} hint="选填，记录在责任变更历史里">
          <Input
            id="collaborator-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：现场负责人临时无法到场"
            invalid={!!error}
          />
        </Field>
      </div>
      <div className="mt-5 flex gap-2">
        <Button variant="secondary" block onClick={onCancel} disabled={busy}>
          取消
        </Button>
        <Button block onClick={() => void submit()} disabled={!memberId} loading={busy}>
          添加协办
        </Button>
      </div>
    </>
  );
}

function TransferForm({
  activityId,
  roleLabel,
  showRetain,
  busy,
  onCancel,
  onSubmit,
}: {
  activityId: string;
  roleLabel: '发起人' | '负责人';
  showRetain: boolean;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (value: { memberId: string; reason: string; retain: boolean }) => Promise<boolean>;
}) {
  const picker = useCandidatePicker(activityId);
  const { candidates, selected } = picker;
  const [reason, setReason] = useState('');
  const [retain, setRetain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!selected || busy) return;
    if (!reason.trim()) {
      setError('请填写移交原因');
      return;
    }
    setError(null);
    if (await onSubmit({ memberId: selected.id, reason: reason.trim(), retain })) onCancel();
  };
  return (
    <>
      <div className="space-y-4">
        <CandidatePicker picker={picker} forInitiator={!showRetain} />
        {(candidates.length > 0 || reason || retain) && (
          <>
            <Field label="移交原因" required htmlFor="transfer-reason" error={error}>
              <Textarea
                id="transfer-reason"
                rows={2}
                value={reason}
                onChange={(event) => { setReason(event.target.value); setError(null); }}
                placeholder="如本周临时调班"
                invalid={!!error}
              />
            </Field>
            {showRetain && (
              <Checkbox
                checked={retain}
                onChange={setRetain}
                className="min-h-11"
                label="保留原负责人为协办"
                description="勾选后可继续管理报名和考勤。"
              />
            )}
          </>
        )}
      </div>
      {selected && (
        <div role="status" className="mt-4 border-t border-hairline pt-3 text-sm wrap-anywhere text-ink-2">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span>新{roleLabel}</span>
            <strong className="text-base text-ink">{selected.label}</strong>
            <span className="tabular">{selected.memberNo}</span>
          </p>
          <p>{showRetain
            ? retain ? '你将保留协办身份。' : '你将不再担任负责人，不保留协办身份。'
            : '移交后你将无法查看这份草稿。'}</p>
        </div>
      )}
      <div className="mt-4 flex gap-2">
        <Button variant="secondary" block onClick={onCancel} disabled={busy}>
          取消
        </Button>
        {candidates.length > 0 && (
          <Button block onClick={() => void submit()} disabled={!selected} loading={busy}>
            移交{roleLabel}
          </Button>
        )}
      </div>
    </>
  );
}

function ResponsibilitiesCard({
  responsibilities,
  meId,
  status,
  reviewPending,
  onOpen,
}: {
  responsibilities: ReturnType<typeof useResponsibilities>;
  meId: string;
  status: string;
  reviewPending: boolean;
  onOpen: (dialog: DialogState) => void;
}) {
  const data = responsibilities.data;
  const isInitiator = !!data?.initiator && data.initiator.id === meId;
  const isOwner = data?.owner?.memberId === meId;
  const ownerOnPublish = status === 'draft' && !data?.owner && !!data?.initiator && !data.legacyUnassigned;
  const canTransferInitiator =
    isInitiator && status === 'draft' && !reviewPending && (!data?.owner || isOwner);
  return (
    <Card className="space-y-3">
      <CardHeader
        title="责任关系"
        subtitle="发起人、负责人与协办人"
        action={
          isOwner ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<UserPlus size={15} />}
              onClick={() => onOpen({ kind: 'add-collaborator' })}
            >
              添加协办
            </Button>
          ) : undefined
        }
      />
      {responsibilities.isPending ? (
        <SkeletonList rows={2} />
      ) : responsibilities.isError || !data ? (
        <ErrorState
          title="读不到责任关系"
          error={responsibilities.error}
          onRetry={() => void responsibilities.refetch()}
          className="py-6"
        />
      ) : (
        <>
          <List>
            <ListRow
              title={data.initiator?.label ?? '未指定'}
              subtitle={
                <>
                  发起人{data.initiator && <span className="block tabular">{data.initiator.memberNo}</span>}
                </>
              }
              leading={<Avatar name={data.initiator?.label ?? '？'} />}
              chevron={false}
              trailing={
                canTransferInitiator ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="px-1! text-navy!"
                    onClick={() => onOpen({ kind: 'transfer-initiator' })}
                  >
                    移交发起人
                  </Button>
                ) : undefined
              }
            />
            {data.owner && <ListRow
              title={data.owner.member.label}
              subtitle={
                <>负责人<span className="block tabular">{data.owner.member.memberNo}</span></>
              }
              leading={<Avatar name={data.owner.member.label} />}
              chevron={false}
              trailing={
                isOwner ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="px-1! text-navy!"
                    onClick={() => onOpen({ kind: 'transfer-owner' })}
                  >
                    移交负责人
                  </Button>
                ) : undefined
              }
            />}
            {data.collaborators.map((collaborator) => (
              <ListRow
                key={collaborator.id}
                title={collaborator.member.label}
                subtitle={`协办 · ${collaborator.member.memberNo}`}
                leading={<Avatar name={collaborator.member.label} />}
                chevron={false}
                meta={
                  <span className="flex flex-wrap justify-end gap-1">
                    {collaborator.canManageRegistrations && <Tag>报名管理</Tag>}
                    {collaborator.canManageAttendance && <Tag>考勤管理</Tag>}
                  </span>
                }
                trailing={
                  isOwner ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 size={15} />}
                      onClick={() =>
                        onOpen({
                          kind: 'remove-collaborator',
                          assignmentId: collaborator.id,
                          name: collaborator.member.label,
                        })
                      }
                    >
                      移除
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </List>
          {ownerOnPublish && <p className="text-sm text-ink-2">发布时如仍未指定负责人，由发起人担任负责人。发起活动不会自动报名。</p>}
          {data.owner && data.collaborators.length === 0 && (
            <p className="text-sm text-ink-2">还没有协办人；负责人可以添加协办人来分担报名与考勤。</p>
          )}
          {!data.owner && !ownerOnPublish && (
            <p className="text-sm text-ink-2">
              {status === 'draft' && !data.initiator
                ? '当前没有发起人，请联系管理员核对活动职责。'
                : '请联系管理员核对负责人。'}
            </p>
          )}
        </>
      )}
    </Card>
  );
}

// ───────────────────────── 封面与相册 ─────────────────────────

function coverError(error: unknown): string {
  if (isApiError(error)) {
    if (error.code === 13012) return '封面仅支持 JPG、PNG、GIF 或 WebP 图片，请重新选择。';
    if (error.code === 13013) return '封面图片过大，请压缩后重新选择。';
    if (isResultUnknown(error)) {
      return error.path.endsWith('/cover')
        ? '未收到封面保存结果，请刷新核对后再操作。'
        : '图片上传结果未确认，尚未设置封面。请先刷新核对。';
    }
  }
  if (error instanceof TypeError) return '图片传输中断，请检查网络后重试。';
  if (error instanceof Error && error.message.startsWith('图片未上传成功')) return '封面上传失败，已保留所选图片。';
  return errorMessage(error);
}

interface CoverAttempt {
  activityId: string;
  identity: number;
  version: string;
  file: File;
  bindingStarted: boolean;
}

function MediaCard({
  detail,
  canManage,
  refresh,
  onOpen,
}: {
  detail: Detail;
  canManage: boolean;
  refresh: () => Promise<void>;
  onOpen: (dialog: DialogState) => void;
}) {
  const { coverImageUrl, galleryImageUrls } = detail.activity;
  const [feedback, setFeedback] = useState<ImageFeedback | null>(null);
  const [pending, setPending] = useState<CoverAttempt | null>(null);
  const preview = useRef<HTMLImageElement>(null);
  const lock = useRef(false);
  const mounted = useRef(false);
  const id = detail.activity.id;
  const version = detail.activity.updatedAt;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!pending || !preview.current || !canManage) return;
    const url = URL.createObjectURL(pending.file);
    preview.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [pending, canManage]);
  async function saveCover(file: File, previous?: CoverAttempt) {
    if (lock.current || !canManage) return;
    lock.current = true;
    const attempt = previous ?? {
      file, version, activityId: id, identity: authBridge.getIdentityVersion(), bindingStarted: false,
    };
    const checkIdentity = () => {
      if (!mounted.current || attempt.activityId !== id || attempt.identity !== authBridge.getIdentityVersion())
        throw new IdentityChangedError();
    };
    try {
      checkIdentity();
      if (previous) {
        const { data } = await api.app.AppManagedActivitiesControllerDetail(id);
        checkIdentity();
        // 草稿没有可读的封面附件编号。绑定回执不明时只刷新展示，不用签名 URL 猜测或重发。
        if (attempt.bindingStarted || !attempt.version || data.activity.id !== id ||
          data.activity.statusCode !== 'draft' || data.activity.updatedAt !== attempt.version) {
          await refresh();
          throw new Error('请核对当前草稿和封面。为避免覆盖或重复保存，本次没有重传。');
        }
      }
      const attachmentId = await uploadActivityImage(id, file);
      checkIdentity();
      attempt.bindingStarted = true;
      await api.app.AppManagedActivitiesControllerSetCover(id, {
        attachmentId, ...(previous ? { expectedUpdatedAt: attempt.version } : {}),
      });
      await refresh();
      setPending(null);
    } catch (error) {
      const invalid = isApiError(error) && [13012, 13013].includes(error.code);
      setPending(invalid || error instanceof IdentityChangedError ? null : attempt);
      throw error;
    } finally {
      lock.current = false;
    }
  }
  async function retryCover(attempt: CoverAttempt) {
    if (lock.current) return;
    setFeedback({ state: 'uploading' });
    try {
      await saveCover(attempt.file, attempt);
      setFeedback({ state: 'saved' });
    } catch (error) {
      setFeedback({ state: 'error', error });
    }
  }
  return (
    <Card className="space-y-3">
      <CardHeader title="封面与相册" subtitle="队员在活动详情里看到的图片" />
      {coverImageUrl ? (
        <img
          src={coverImageUrl}
          alt="活动封面"
          className="aspect-[16/9] w-full rounded-control bg-surface-2 object-cover"
        />
      ) : (
        <div className="flex aspect-[16/9] items-center justify-center rounded-control bg-surface-2 text-sm text-ink-3">
          还没有封面
        </div>
      )}
      {galleryImageUrls.length > 0 ? (
        <div className="grid grid-cols-3 gap-2">
          {galleryImageUrls.map((url) => (
            <img
              key={url}
              src={url}
              alt="活动相册图片"
              className="aspect-square w-full rounded-control bg-surface-2 object-cover"
            />
          ))}
        </div>
      ) : (
        <p className="text-sm text-ink-2">相册里还没有图片。</p>
      )}
      {canManage && pending && (
        <div className="space-y-2">
          <p className="text-sm text-ink-2">本次选择 · 仅本机预览</p>
          <img ref={preview} alt="本次选择的封面" className="max-h-36 w-full rounded-control object-contain" />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={feedback?.state === 'uploading'}
              onClick={() => { setPending(null); setFeedback(null); }}>放弃选择</Button>
            <Button size="sm" loading={feedback?.state === 'uploading'} onClick={() => void retryCover(pending)}>
              {pending.bindingStarted ? '核对当前封面' : '核对并重试'}
            </Button>
          </div>
        </div>
      )}
      {canManage && !pending && (
        <ActivityImageInput
          label={coverImageUrl ? '更换封面' : '上传封面'}
          upload={(file) => saveCover(file)}
          onFeedback={setFeedback}
        />
      )}
      {canManage && feedback?.state === 'error' && (
        <p role="alert" className="text-sm text-danger">
          {pending?.bindingStarted && (feedback.error instanceof TypeError || isResultUnknown(feedback.error))
            ? '未收到保存结果，请核对当前封面，无需重复上传。'
            : coverError(feedback.error)}
        </p>
      )}
      {canManage && feedback?.state === 'saved' && (
        <p role="status" className="text-sm text-ink-2">封面已保存</p>
      )}
      {canManage && !pending && (coverImageUrl || galleryImageUrls.length > 0) && (
        <div className="flex flex-wrap gap-2">
          {coverImageUrl && (
            <Button
              variant="ghost"
              size="sm"
              icon={<Trash2 size={15} />}
              disabled={feedback?.state === 'uploading'}
              onClick={() => {
                setFeedback(null);
                onOpen({ kind: 'clear-cover' });
              }}
            >
              移除封面
            </Button>
          )}
          {galleryImageUrls.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              icon={<Trash2 size={15} />}
              onClick={() => onOpen({ kind: 'clear-gallery' })}
            >
              清空相册
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

// ───────────────────────── 收尾工作台 ─────────────────────────

function needsSettlement({ activity, closure }: Detail, now: Date) {
  return activity.statusCode === 'terminated' || activity.statusCode === 'completed' ||
    (activity.statusCode === 'published' && (closure.status === 'closed' || Date.parse(activity.endAt) < now.getTime()));
}

// ───────────────────────── 页面 ─────────────────────────

export default function ManagedActivityPage() {
  const { activityId } = useParams();
  const viewer = useManagementScope();
  return <ManagedActivity key={viewer.key + activityId} />;
}

function ManagedActivity() {
  const location = useLocation();
  const { hash, state } = location;
  const viewer = useManagementScope();
  const { activityId } = useParams<{ activityId: string }>();
  const navigate = useNavigate();
  const me = useMe();
  const meId = asText(me?.memberId) ?? '';
  const now = useNow(60_000);
  const [search, setSearch] = useSearchParams();
  const returnToManagement = useManagementReturn(activityId ?? '');
  // 成功提示只属于这次进入的页面和当前身份。刷新、历史返回或换人不重播。
  const navigation = useNavigationType();
  const [feedback, setFeedback] = useState<'created' | 'published' | null>(() =>
    navigation === 'REPLACE' && state?.createdDraftId === activityId && state?.quickCreatedVersion === viewer.version
      ? 'created'
      : null,
  );
  const [leaving, setLeaving] = useState<TransferNotice | null>(null);
  const [checkingOwner, setCheckingOwner] = useState(false);
  const queryClient = useQueryClient();
  const returnedAfterTransfer = useRef(false);
  useEffect(() => {
    // 浏览器后退是异步的。写请求结束与缓存更新可能让本页多次渲染，只退一级。
    if (!leaving || returnedAfterTransfer.current || viewer.version !== authBridge.getIdentityVersion()) return;
    returnedAfterTransfer.current = true;
    // 移交结果只交给本身份返回的管理列表。退出、重登后不沿用原来的提示。
    queryClient.setQueryData(manageKeys.transferNotice(viewer.key), leaving);
    const draft = leaving === 'draft' || leaving === 'draft-unknown';
    if (returnToManagement) returnToManagement();
    else navigate('/manage' + (draft ? '?listStatus=draft' : managedReturnSearch(search)), { replace: true });
  }, [leaving, navigate, queryClient, returnToManagement, search, viewer.key, viewer.version]);
  const listBack = search.get('from') === 'detail' && activityId ? () => navigate(`/activities/${encodeURIComponent(activityId)}`, {
    replace: true, state: { activityListReturnTo: activityListReturnPath(state) },
  }) : returnToManagement?? `/manage${managedActivityFilterSearch(readManagedActivityFilter(search))}`;
  const resumeDraft = state?.resumeDraft === true && state.managementListId === activityId;
  const [dialog, setDialog] = useState<DialogState>(() =>
    resumeDraft ? { kind: 'edit', draftOnly: true } : { kind: 'none' },
  );
  const [cloneDate, setCloneDate] = useState('');
  const [cloneError, setCloneError] = useState<string | undefined>(undefined);
  const commandKey = useCommandKey();
  const invalidate = useInvalidateManaged();
  const detail = useManagedActivity(activityId, true);
  const focusOverview = useRef(false);
  const firstReview = useInitialReview(activityId ?? '', detail, () => {
    focusOverview.current = true;
    setDialog({ kind: 'none' });
  }, dialog.kind === 'submit-review' ? dialog : undefined);
  useEffect(() => {
    if (hash === '#activity-actions' && detail.isSuccess) {
      const panel = document.getElementById('activity-actions');
      panel?.focus();
      panel?.scrollIntoView?.({ block: 'start' });
    }
  }, [hash, detail.isSuccess]);
  // 详情缓存通知晚于写回执。等本页实际显示对应状态后再提示，避免新提示与旧操作同屏。
  const endingNotice = useRef<{ id: string; status: 'cancelled' | 'terminated'; version: number } | null>(null);
  useEffect(() => {
    const notice = endingNotice.current;
    if (!notice) return;
    if (notice.id !== activityId || notice.version !== authBridge.getIdentityVersion() || detail.isError) {
      endingNotice.current = null;
      return;
    }
    if (detail.data?.activity.id === notice.id && detail.data.activity.statusCode === notice.status) {
      endingNotice.current = null;
      toast.success(notice.status === 'cancelled' ? '活动已取消' : '活动已终止');
    }
  }, [activityId, detail.data, detail.isError]);
  // 只信本次进入后取回的当前活动详情，不从发起人身份或别的活动推断权限。
  const scope =
    !firstReview.locked && !firstReview.stopReason && detail.isSuccess && detail.isFetchedAfterMount && !detail.isFetching && detail.data.activity.id === activityId
      ? detail.data
      : undefined;
  const reviews = useOwnReviews(!!scope && awaitingReview(scope), scope);
  const pageRoot = useRef<HTMLDivElement>(null);
  const stopped = (firstReview.stopReason && !accessDenied(detail.error)) || detail.error instanceof DraftMismatch;
  const reviewDenial = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!stopped) return;
    reviewDenial.current?.scrollIntoView?.({ block: 'start' });
    reviewDenial.current?.focus({ preventScroll: true });
  }, [stopped]);
  useEffect(() => {
    if (!focusOverview.current || dialog.kind !== 'none' || !scope) return;
    const title = pageRoot.current?.querySelector<HTMLElement>('#managed-draft-title, #managed-activity-title');
    if (title) {
      focusOverview.current = false;
      title.focus({preventScroll: true});
      title.scrollIntoView?.({block:'center'});
    }
  }, [dialog.kind,scope]);
  const lastStatus = useRef<string | undefined>(undefined);
  // 本页按活动和身份重挂。仅在刚建稿或重读证实已发布时，把焦点交给当前标题。
  useEffect(() => {
    if (!scope) return;
    const created = lastStatus.current === undefined && state?.createdDraftId === scope.activity.id && ownDraft(scope, meId);
    const published = lastStatus.current === 'draft' && scope.activity.statusCode === 'published';
    if (created || published) {
      const heading = pageRoot.current?.querySelector(created ? '#managed-draft-title' : '#managed-activity-title');
      if (heading instanceof HTMLElement) {
        pageRoot.current?.scrollIntoView?.({ block: 'start' });
        heading.focus({ preventScroll: true });
      }
    }
    lastStatus.current = scope.activity.statusCode;
  }, [scope, meId, state?.createdDraftId]);
  const currentOwner = !!meId && scope?.myResponsibility?.responsibilityType === 'owner' && scope.owner?.id === meId;
  const showResponsibilities = !!scope && (currentOwner || (!!meId && scope.initiator?.id === meId)) &&
    !(scope.activity.statusCode === 'draft' && awaitingReview(scope));
  const responsibilities = useResponsibilities(showResponsibilities ? activityId : undefined);
  const ownerTools = currentOwner && showResponsibilities;
  const readyToEdit = !!scope && ownDraft(scope, meId) && !awaitingReview(scope) && !reviews.checkingDraft;
  useEffect(() => {
    if (resumeDraft) navigate(location, { replace: true, state: { ...state, resumeDraft: false } });
  }, [location, navigate, resumeDraft, state]);
  const sentDraft = scope?.activity.statusCode === 'draft' && awaitingReview(scope);
  const readRegistrations = !sentDraft && scope?.canReadRegistrations === true;
  const readWorkbench = !sentDraft && scope?.canReadEndingWorkbench === true;
  const workbench = useEndingWorkbench(activityId, readWorkbench);
  const organizations = useOrganizationOptions();
  const registrations = useRegistrationCount(activityId, readRegistrations);
  const passed = useRegistrationCount(activityId, readRegistrations, 'pass');
  const publishCheck = useDraftPublishCheck(readyToEdit && !scope.publishReview.emergencyDraft ? scope : undefined);
  const receipt = usePublicationReceipt(
    firstReview.locked || accessDenied(detail.error) ||
    (!!scope && (!readyToEdit || scope.publishReview.emergencyDraft)) ||
    (!!publishCheck.result && !publishCheck.ready),
  );
  // 断网重读时原发布入口会卸载。弹层没有可归还的焦点时，读当前标题或拒绝原因。
  const awaitingPublication = useRef(false);
  const unavailable = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const closed = awaitingPublication.current && !receipt.pending;
    awaitingPublication.current = !!receipt.pending;
    if (!closed || document.activeElement !== document.body) return;
    const heading = pageRoot.current?.querySelector<HTMLElement>('#managed-draft-title');
    (heading ?? unavailable.current)?.focus();
  }, [receipt.pending]);
  const changedWhileOpen = dialog.kind === 'submit-review' && scope && !sameReviewDraft(dialog.draft, scope);
  // 后台刷新不能把已打开的确认窗换成另一版草稿。
  if (changedWhileOpen && !firstReview.busy) setDialog({ kind: 'none' });
  const reviewOpen = dialog.kind === 'submit-review' && !changedWhileOpen && readyToEdit && publishCheck.ready &&
    !registrationProblem(scope.activity);
  const reviewActivityId = reviewOpen ? activityId : undefined;
  const timePolicy = useTimePolicyReadiness(reviewActivityId);
  const contributionPolicy = useContributionPolicySelection(reviewActivityId, true);
  let contributionReview: 'checking' | 'unknown' | 'position-override' | undefined;
  if (contributionPolicy.isFetching) {
    contributionReview = 'checking';
  } else if (!contributionPolicy.data || contributionPolicy.isError || contributionPolicy.data.activityId !== reviewActivityId) {
    contributionReview = 'unknown';
  } else if (contributionPolicy.data.resolved.some((entry) => entry.sourceLayerCode === 'position')) {
    contributionReview = 'position-override';
  }

  const writeLock = useRef(false);
  const command = useAppMutation({
    networkMode: 'always',
    showErrorToast: dialog.kind !== 'edit',
    mutationFn: (run: () => Promise<unknown>) => {
      if (!navigator.onLine) throw new Error('网络已断开，请联网后再试。');
      if (activityId && scope?.activity.statusCode === 'draft') {
        assertReviewWritable(reviewKey(activityId, viewer.userId, viewer.memberId));
      }
      return run();
    },
    onError: (error) => {
      if (readDenied(error) || (dialog.kind === 'edit' && isDraftEditConflict(error))) void detail.refetch();
    },
  });
  const busy = command.isPending || firstReview.busy || reviews.busy;
  const close = () => {
    if (dialog.kind === 'change-review') command.reset();
    if (dialog.kind === 'edit' && (isDraftEditConflict(command.error) || sentDraft)) focusOverview.current = true;
    setDialog({ kind: 'none' });
    if (search.has('changeReview')) {
      const next = new URLSearchParams(search);
      next.delete('changeReview');
      setSearch(next, { replace: true });
    }
  };

  const run = async (
    action: () => Promise<unknown>,
    success?: string,
    refresh: 'all' | 'rechecked' = 'all',
  ): Promise<boolean> => {
    if (writeLock.current || busy || !scope) return false;
    writeLock.current = true;
    try {
      await command.mutateAsync(action);
      if (viewer.version !== authBridge.getIdentityVersion()) return false;
      if (refresh === 'all') void invalidate();
      if (success) toast.success(success);
      return true;
    } catch {
      // 基本信息保存失败时在表单内提示，其他操作沿用浮层。
      return false;
    } finally {
      writeLock.current = false;
    }
  };

  const submitFirstReview = () => {
    if (busy || !firstReview.snapshot || !reviewOpen || writeLock.current || timePolicy.isFetching ||
      contributionReview === 'checking' || contributionReview === 'position-override') return;
    void firstReview.run();
  };

  const perform = async (action: Action): Promise<boolean> => {
    const id = activityId;
    if (!id) return false;
    switch (action.kind) {
      case 'change-review': {
        const operationKey = commandKey.next(`change-review:${id}:${JSON.stringify(action.proposal)}`);
        const ok = await run(async () => {
          await api.app.AppManagedActivitiesControllerCreateChangeReview(id, {
            operationKey,
            confirmation: true,
            ...action.proposal,
          });
          await invalidate();
        }, '已提交变更审核');
        if (ok) commandKey.reset();
        return ok;
      }
      case 'cancel':
      case 'terminate': {
        const cancelling = action.kind === 'cancel';
        const operationKey = commandKey.next(`${action.kind}:${id}:${action.reason}`);
        const version = authBridge.getIdentityVersion();
        const ok = await run(async () => {
          const body = { reason: action.reason, operationKey };
          const { data: receipt } = cancelling
            ? await api.app.AppManagedActivitiesControllerCancel(id, { ...body, strongConfirmed: true })
            : await api.app.AppManagedActivitiesControllerTerminate(id, body);
          if (version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
          if (receipt.activityId !== id || receipt.statusCode !== (cancelling ? 'cancelled' : 'terminated')) {
            void invalidate();
            throw new Error('活动状态无法确认，请刷新详情核对。');
          }
          // 先用已确认的回执关闭原操作，取消旧读请求，再由统一的成功处理重读完整详情。
          const key = [...manageKeys.detail(id), viewer.key];
          await queryClient.cancelQueries({ queryKey: key, exact: true });
          if (version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
          endingNotice.current = { id, status: cancelling ? 'cancelled' : 'terminated', version };
          queryClient.setQueryData<Detail>(key, current => {
            if (!current || current.activity.id !== id || !['draft', 'published'].includes(current.activity.statusCode)) return current;
            return {
              ...current,
              activity: { ...current.activity, statusCode: receipt.statusCode },
              // 取消同时结束收尾，提前终止仍按服务端返回的收尾进度办理结算。
              closure: receipt.statusCode === 'cancelled' ? { status: 'cancelled', nextAction: null } : current.closure,
            };
          });
        });
        if (ok) commandKey.reset();
        return ok;
      }
      case 'archive': {
        const operationKey = commandKey.next(`archive:${id}:${action.reason}`);
        const ok = await run(
          () =>
            api.app.AppManagedActivitiesControllerArchive(id, {
              reason: action.reason || undefined,
              operationKey,
            }),
          '活动已归档',
        );
        if (ok) commandKey.reset();
        return ok;
      }
      case 'unarchive': {
        const operationKey = commandKey.next(`unarchive:${id}:${action.reason}`);
        const ok = await run(
          () =>
            api.app.AppManagedActivitiesControllerUnarchive(id, {
              reason: action.reason || undefined,
              operationKey,
            }),
          '活动已恢复',
        );
        if (ok) commandKey.reset();
        return ok;
      }
      case 'delete': {
        const ok = await run(() => api.app.AppManagedActivitiesControllerSoftDelete(id), '草稿已删除');
        if (ok) navigate('/manage');
        return ok;
      }
      case 'edit':
        return run(async () => {
          const { data: saved } = await api.app.AppManagedActivitiesControllerUpdate(id, action.patch);
          if (viewer.version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
          if (saved?.activity?.id !== id) throw new UnconfirmedSave('未能确认保存结果，请刷新活动核对。');
          if (scope?.activity.statusCode === 'draft' && (!ownDraft(saved, meId) || awaitingReview(saved))) {
            void detail.refetch();
            throw new UnconfirmedSave('活动状态已变化，请核对当前草稿。');
          }
        }, '基本信息已保存');
      case 'clear-cover':
        return run(
          () => api.app.AppManagedActivitiesControllerSetCover(id, { attachmentId: null }),
          '封面已移除',
        );
      case 'clear-gallery':
        return run(
          () => api.app.AppManagedActivitiesControllerSetGallery(id, { attachmentIds: [] }),
          '相册已清空',
        );
      case 'add-collaborator':
        return run(
          () =>
            api.app.AppManagedActivityResponsibilitiesControllerAddCollaborator(id, {
              memberId: action.memberId,
              canManageRegistrations: action.canManageRegistrations,
              canManageAttendance: action.canManageAttendance,
              reason: action.reason || undefined,
            }),
          '协办人已添加',
        );
      case 'remove-collaborator':
        return run(
          () => api.app.AppManagedActivityResponsibilitiesControllerEndCollaborator(id, action.assignmentId),
          '协办人已移除',
        );
      case 'transfer-owner':
        if (!ownerTools || action.memberId === meId) return false;
        return run(async () => {
          let confirmed = false;
          try {
            const { data: receipt } = await api.app.AppManagedActivityResponsibilitiesControllerTransferOwner(id, {
              newOwnerMemberId: action.memberId,
              reason: action.reason,
              retainPreviousOwnerAsCollaborator: action.retain,
            });
            const owner = receipt?.owner;
            confirmed = receipt?.activityId === id && owner?.activityId === id &&
              owner.memberId === action.memberId && owner.member?.id === action.memberId &&
              owner.responsibilityType === 'owner' && owner.status === 'active';
          } catch (error) {
            if (!isResultUnknown(error)) throw error;
          }
          if (viewer.version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
          close();
          setCheckingOwner(true);
          const current = await releaseManagedActivity(queryClient, viewer, id, 'owner');
          if (viewer.version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
          const data = current?.data;
          if (data && (!confirmed || data.owner?.id === action.memberId) &&
              (data.myResponsibility || data.initiator?.id === meId)) {
            setCheckingOwner(false);
            if (!confirmed) throw new Error('未能确认负责人移交结果，请先核对当前责任关系。');
            toast.success('负责人已移交');
          } else {
            setLeaving(!confirmed ? 'unknown' : readDenied(current?.error) ? 'left' : 'unverified');
          }
        }, undefined, 'rechecked');
      case 'transfer-initiator':
        if (!readyToEdit || action.memberId === meId) return false;
        return run(async () => {
          let confirmed = false;
          try {
            const { data: receipt } = await api.app.AppManagedActivityResponsibilitiesControllerTransferInitiator(id, {
              newInitiatorMemberId: action.memberId,
              reason: action.reason,
            });
            confirmed = receipt?.activityId === id && receipt.initiator?.id === action.memberId;
          } catch (error) {
            if (!isResultUnknown(error)) throw error;
          }
          if (viewer.version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
          await releaseManagedActivity(queryClient, viewer, id, 'initiator');
          if (viewer.version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
          setLeaving(confirmed ? 'draft' : 'draft-unknown');
        });
    }
  };

  const submitClone = async () => {
    if (!activityId) return;
    const source = detail.data?.activity;
    if (!source) return;
    const raw = cloneDate.trim();
    const midnight = Date.parse(`${raw}T00:00:00.000Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(raw) ||
      !Number.isFinite(midnight) ||
      new Date(midnight).toISOString().slice(0, 10) !== raw
    ) {
      setCloneError('请选择有效的新开始日期');
      return;
    }
    const changed = raw !== beijingDay(source.startAt);
    if (changed) {
      const shiftedStart = fromDateTimeLocal(`${raw}T${bj(source.startAt).format('HH:mm')}`);
      if (!shiftedStart || Date.parse(shiftedStart) <= Date.now()) {
        setCloneError('新开始时间必须晚于当前时间，请选择更晚的日期');
        return;
      }
    }
    setCloneError(undefined);
    const newDate = changed ? raw : undefined;
    const operationKey = commandKey.next(`clone:${activityId}:${newDate ?? ''}`);
    const ok = await run(async () => {
      const result = await api.app.AppManagedActivitiesControllerClone(activityId, {
        operationKey,
        ...(newDate ? { newDate } : {}),
      });
      navigate(`/manage/activities/${result.data.activityId}`);
    }, '已克隆为新草稿');
    if (ok) {
      commandKey.reset();
      close();
    }
  };

  if (!activityId) {
    return (
      <div>
        <TopBar title="活动详情" back={listBack} />
        <div className="px-4 pt-4">
          <EmptyState title="没有指定活动" description="从活动管理列表进入一个活动。" />
        </div>
      </div>
    );
  }

  if (stopped) {
    const denied = firstReview.stopReason === 'denied';
    const timeIssue = typeof firstReview.stopReason === 'number' && publicationTimeIssue(firstReview.stopReason);
    const reason = timeIssue || (denied ? '本次没有送审权限。' : '未能核实当前活动与草稿信息。请重新读取后再决定。');
    return (
      <div ref={reviewDenial} tabIndex={-1} className="min-h-dvh" role="region" aria-labelledby="review-denied-title">
        <TopBar title="送审进度" back={listBack} />
        <Card className="mx-4 mt-4 space-y-3">
          <h2 id="review-denied-title" className="text-lg font-semibold text-ink">{denied || timeIssue ? '本次送审被拒绝' : '请重新核对活动'}</h2>
          <p role="status" className="text-sm text-ink-2">
            {denied && !firstReview.locked
              ? '请联系管理员核实送审权限。重新核对只会读取草稿，不会自动送审。'
              : reason}
            {firstReview.locked && '上一次送审结果仍待核对。'}
          </p>
          {detail.isError && !(detail.error instanceof DraftMismatch) && <p role="alert" className="text-sm text-danger-ink">暂时读不到最新进度，请稍后再试。</p>}
          <Button
            block
            variant="secondary"
            loading={firstReview.busy || detail.isFetching}
            onClick={() => {
              if (firstReview.stopReason || firstReview.locked) void firstReview.run();
              else {
                focusOverview.current = true;
                void detail.refetch();
              }
            }}
          >
            {firstReview.locked ? '核对审核状态' : '重新核对草稿'}
          </Button>
        </Card>
      </div>
    );
  }

  // 回执未核实时只保留核对和离开，编辑器、图片上传、移交和再次送审均不挂载。
  if (firstReview.locked && !accessDenied(detail.error)) {
    const modal = dialog.kind === 'submit-review';
    const checking = firstReview.busy || detail.isFetching;
    const checkedDraft = detail.data && ((detail.isSuccess && detail.isFetchedAfterMount) || firstReview.startedHere) &&
      ownDraft(detail.data, meId) ? detail.data.activity : undefined;
    return (
      <div>
        <TopBar title="送审进度" back={listBack} />
        <div className="space-y-4 px-4 pt-3">
          {checkedDraft && <ReviewSummary activity={checkedDraft} organizationName={organizations.data?.find((org) => org.organizationId === checkedDraft.organizationId)?.name} />}
          {modal ? (
            <TimePolicyPublishDialog open awaitingReceipt activity={checkedDraft} received={firstReview.received} busy={checking}
              checking={false} error={false} revision={undefined} setupPath={`/manage/activities/${activityId}/setup?tab=policy`}
              onConfirm={() => void firstReview.run()} onClose={close} />
          ) : (
            <>
              <ReviewNotice busy={checking} received={firstReview.received} activity={checkedDraft} />
              <Button block loading={checking} onClick={() => void firstReview.run()}>核对审核状态</Button>
            </>
          )}
        </div>
      </div>
    );
  }

  if (leaving || checkingOwner || detail.isPending || (detail.isSuccess && !detail.isFetchedAfterMount)) {
    return (
      <div>
        <TopBar title="活动详情" back={listBack} />
        <div className="space-y-4 px-4 pt-4">
          <Skeleton className="h-44 rounded-card" />
          <SkeletonList rows={4} />
          <SkeletonList rows={3} />
        </div>
      </div>
    );
  }

  // 已打开编辑时收到版本冲突，随后重读断网也要让本人能复制输入。失权或换人仍立即退出。
  const keepConflict = dialog.kind === 'edit' && isDraftEditConflict(command.error) &&
    detail.isRefetchError && !accessDenied(detail.error) && ownDraft(detail.data, meId);
  if ((detail.isError && !keepConflict) || !detail.data || detail.data.activity.id !== activityId) {
    return (
      <div>
        <TopBar title="活动详情" back={listBack} />
        <div ref={unavailable} tabIndex={-1} className="px-4 pt-4">
          {!accessDenied(detail.error) && (
            <PublicationCheck receipt={receipt} retry={detail.isFetching ? undefined : () => void detail.refetch()} />
          )}
          <ErrorState
            title="读不到这个活动"
            description="活动可能已被删除，或者你不是它的发起人、负责人或协办人。"
            error={detail.error}
            onRetry={readDenied(detail.error) ? undefined : () => void detail.refetch()}
          />
          {readDenied(detail.error) && (
            <ButtonLink to={ownReviewsPath} variant="secondary" block>我送审的活动</ButtonLink>
          )}
        </div>
      </div>
    );
  }

  const data = detail.data;
  const activity = data.activity;
  const displayBody = markdownBody(activity.content).replace(
    /attachment:([a-z0-9]+)/giu,
    (placeholder, id: string) => {
      const url = activity.contentImageUrls?.[id];
      return typeof url === 'string' ? url : placeholder;
    },
  );
  const ownerMemberId = data.myResponsibility?.responsibilityType === 'owner' ? data.owner?.id : undefined;
  const isInitiator = !!data.initiator && data.initiator.id === meId;
  const isOwner = !!meId && ownerMemberId === meId;
  const reviewPending = awaitingReview(data);
  const changeReviewOpen =
    dialog.kind === 'change-review' && isOwner && activity.statusCode === 'published' && !reviewPending;
  const editable = activity.statusCode === 'draft' || activity.statusCode === 'published';
  const canEdit = isInitiator && editable && !reviews.checkingDraft && !(activity.statusCode === 'draft' && reviewPending);
  const editHint = isInitiator && activity.statusCode === 'published' ? '此处只修改活动说明' : undefined;
  const assignment = isOwner
    ? '负责人'
    : data.myResponsibility?.responsibilityType === 'collaborator'
      ? ['协办', data.myResponsibility.canManageRegistrations && '报名管理', data.myResponsibility.canManageAttendance && '考勤管理'].filter(Boolean).join(' · ')
      : '';
  const duty = [isInitiator && '发起人', assignment].filter(Boolean).join('、') || '—';
  const matches = organizations.isSuccess
    ? organizations.data.filter((organization) => organization.organizationId === activity.organizationId)
    : [];
  const organizationName = matches.length === 1 ? matches[0].name : undefined;
  const showRegistrations = readRegistrations && !readDenied(registrations.error) && !readDenied(passed.error);
  const showWorkbench = readWorkbench && !readDenied(workbench.error);
  const attendanceOnly =
    !isInitiator &&
    !isOwner &&
    !showRegistrations &&
    data.myResponsibility?.responsibilityType === 'collaborator' &&
    data.myResponsibility.canManageAttendance &&
    !data.myResponsibility.canManageRegistrations;
  const canArchive =
    activity.statusCode === 'draft'
      ? isInitiator && data.staleDraft === true
      : isOwner &&
        data.closure.status === 'closed' &&
        ['published', 'completed', 'terminated'].includes(activity.statusCode) &&
        data.settledArchiveReadiness === 'ready';
  const base = `/manage/activities/${activityId}`;
  const ended = needsSettlement(data, now);
  const attendanceAssistant = data.myResponsibility?.responsibilityType === 'collaborator' &&
    data.myResponsibility.canManageAttendance;
  const outcomeDue = showWorkbench && workbench.isSuccess && workbench.data.activityId === activityId &&
    workbench.data.metricRequirementCode === 'required' &&
    (!workbench.data.currentConfirmed || !!workbench.data.pendingDraft);

  const links = scope && (
    <ManagementLinks
      priority={attendancePriority(activity, !!scope?.myResponsibility?.canManageAttendance, now, ended)}
      pending={!ended && activity.statusCode === 'published' ? data.counts.pendingRegistrations : 0}
      base={base}
      showRegistrations={showRegistrations}
      showWorkbench={showWorkbench}
      workbench={workbench}
      stage={activity.statusCode}
      waiting={data.counts.pendingRegistrations}
      attendance={scope.myResponsibility?.canManageAttendance === true && ['published','terminated','completed'].includes(activity.statusCode)}
      owner={isOwner}
      setup={isOwner || isInitiator}
      registrationViewOnly={!isOwner && data.myResponsibility?.responsibilityType === 'collaborator' && !data.myResponsibility.canManageRegistrations}
    />
  );
  const actions = (
    <LifecycleCard
      detail={data}
      organizationName={organizationName}
      meId={meId}
      ownerMemberId={ownerMemberId}
      canReadRegistrations={showRegistrations}
      canArchive={canArchive}
      now={now}
      busy={busy}
      onOpen={(next) => {
        if (next.kind === 'edit') command.reset();
        if (next.kind === 'clone') {
          command.reset();
          setCloneDate(beijingDay(activity.startAt));
          setCloneError(undefined);
        }
        setDialog(next);
      }}
      draftTools={activity.statusCode === 'draft' ? links : null}
      publishCheck={publishCheck}
      receipt={receipt}
      onPublished={() => setFeedback('published')}
      reviews={reviews}
      onRefreshReview={() => {
        void reviews.refresh();
        void invalidate();
      }}
      refreshingReview={detail.isFetching}
    />
  );

  return (
    <div
      ref={pageRoot}
      className="pb-8"
      onClickCapture={(event) => {
        if (feedback && event.target instanceof Element && event.target.closest('button, a, summary')) {
          setFeedback(null);
        }
      }}
    >
      <TopBar
        title={activity.statusCode === 'draft' ? (
          reviewPending ? '送审进度' : feedback === 'created' && readyToEdit ? <span role="status">草稿已创建</span> : '我的草稿'
        ) : '管理活动'}
        back={listBack}
      />
      <div className="space-y-3 px-4 pt-3">

        {isInitiator && data.owner && !isOwner && !data.myResponsibility && activity.statusCode !== 'draft' && <p>你是发起人。报名和考勤由负责人或对应协办办理，请联系负责人分配职责。</p>}

        {ended && scope && (isOwner || attendanceAssistant) && detail.isFetchedAfterMount && data.activity.id === activityId && (
          <Suspense fallback={<Card><SkeletonList rows={3} /></Card>}>
            <CloseoutFlow
              key={activityId}
              activityId={activityId}
              overview
              assisting={attendanceAssistant}
              outcomeDue={outcomeDue}
            />
          </Suspense>
        )}
        {firstReview.retry && ownDraft(data, meId) && (
          <p role="status" className="px-1 text-sm text-ink-2">目前仍是草稿。再次送审前请核对内容。</p>
        )}
        <OverviewCard
          detail={data}
          justPublished={feedback === 'published' && scope?.activity.statusCode === 'published'}
          registrations={showRegistrations ? registrations : undefined}
          passed={showRegistrations ? passed : undefined}
          schedule={activity.statusCode === 'published' && !reviewPending && !ended ? <EffectiveAction key={activityId} id={activityId} /> : undefined}
        />

        <ReviewFeedback model={reviews} />
        {activity.statusCode === 'draft' && (
          <Card>
            {reviews.checkingDraft ? (
              <div className="flex items-center gap-3">
                <p className="flex-1 text-sm text-pretty text-ink-2">核对原申请后再编辑或送审。</p>
                <Button variant="secondary" disabled>编辑活动</Button>
              </div>
            ) : actions}
          </Card>
        )}
        <div>
        {activity.statusCode !== 'draft' && links}
        {ended && (isOwner || attendanceAssistant) && <p className="text-sm text-ink-2">锁定考勤后核对逐人结果。送审、审核和入账是不同步骤，结算写入受开放范围限制，请以实际回执为准。</p>}


        {ended || (activity.statusCode!=='draft'&&!reviewPending&&(isOwner||canArchive)) ? (
          <details id="activity-actions" className="scroll-mt-16 [@media(min-height:640px)]:scroll-mt-[23rem]"
            open={hash === '#activity-actions' || undefined} tabIndex={-1}>
            <summary className="min-h-11 cursor-pointer px-1 py-3 text-sm text-ink-2">{ended?'更多操作':'变更与管理'}</summary>
            {actions}
          </details>
        ) : activity.statusCode !== 'draft' && reviewPending ? actions : null}

        </div>

        <BasicInfoCard
          detail={data}
          organizationName={organizationName}
          duty={duty}
          canEdit={canEdit}
          refreshingDraft={activity.statusCode === 'draft' && detail.fetchStatus !== 'idle'}
          editHint={editHint}
          onEdit={() => {
            command.reset();
            setDialog({ kind: 'edit' });
          }}
        />

        {showResponsibilities && <ResponsibilitiesCard
          responsibilities={responsibilities}
          meId={meId}
          status={activity.statusCode}
          reviewPending={reviewPending}
          onOpen={setDialog}
        />}

        {activity.statusCode === 'published' && canEdit ? (
          <PublishedImages
            key={activity.id}
            detail={data}
            refresh={invalidate}
            reload={() => detail.refetch({ cancelRefetch: false })}
          />
        ) : <MediaCard
          key={[activity.id, canEdit, authBridge.getIdentityVersion()].join(':')}
          detail={data}
          canManage={canEdit}
          onOpen={setDialog}
          refresh={invalidate}
        />}
        {(displayBody || (isOwner && !ended && activity.statusCode === 'published' && !reviewPending)) && (
          <Card className="space-y-3">
            <CardHeader title="详情正文" />
            {displayBody && <ActivityMarkdown body={displayBody} />}
            {isOwner && !ended && activity.statusCode === 'published' && !reviewPending && (
              <Button variant="secondary" disabled={busy} onClick={() => setDialog({ kind: 'change-review' })}>
                正文、场次增减与岗位调整（需审核）
              </Button>
            )}
          </Card>
        )}
        <Card className="space-y-3">
          <CardHeader title="报名" />
          <KeyValue items={[
    { label: '录取方式', value: labelOf(ALLOCATION_MODE, activity.allocationModeCode) },
    { label: '名额', value: activity.capacity ? `${activity.capacity} 人` : '不限' },
    { label: '报名方式', value: activity.statusCode === 'draft' ? registrationName(activity) : activity.registrationModeCode ? registrationLabel[activity.registrationModeCode] : '未设置' },
    { label: '自主报名', value: activity.statusCode === 'draft' && activity.isPublicRegistration !== false && registrationProblem(activity) ? '待核对' : activity.isPublicRegistration ? '开放' : '关闭' },
    ...(activity.statusCode === 'draft' ? [{ label: '招募通知', value: recruitmentNotice(activity.visibilityCode, activity.isPublicRegistration, activity.registrationModeCode) }] : []),
    { label: '活动可见范围', value: activityVisibilityLabel(activity.visibilityCode) },
    { label: '保险', value: activity.requiresInsurance ? '要求有效保险' : '不要求' },
            {label:'性别限制',value:labelOf(GENDER_REQUIREMENT,activity.genderRequirementCode ?? 'any')},
            ...(data.gradeCodes ? [{label:'队员等级限制',value:gradeLabel(data.gradeCodes)}] : []),
            ...(activity.registrationDeadline || activity.statusCode === 'draft' ? [{label:'报名截止',value:deadlineLabel(activity.registrationDeadline)}] : []),
          ]} />
          {activity.registrationNotes && <div><p className="text-sm text-ink-2">报名说明</p>
            <p className="mt-1 whitespace-pre-line text-ink">{activity.registrationNotes}</p></div>}
        {canEdit && activity.statusCode === 'draft' && (
          <div className="flex flex-wrap gap-2">
            <ButtonLink state={{ managedDetailId: activity.id }} to={`/manage/activities/${activity.id}/setup?tab=form`} variant="secondary">
              编辑报名题目
            </ButtonLink>
            <ButtonLink state={{ managedDetailId: activity.id }} to={`/manage/activities/${activity.id}/setup?tab=rules`} variant="secondary">
              编辑资格条件
            </ButtonLink>
          </div>
        )}
        </Card>
        <Card className="space-y-3">
          <CardHeader title="签到与考勤" />
          <KeyValue items={[
            {label:'场次',value:data.counts.sessions == null ? (attendanceOnly ? '查看现场签到' : '查看活动设置') : `${data.counts.sessions} 个`},
            {label:'默认定位签到',value:activity.defaultLocationRequired == null ? '按场次设置' : activity.defaultLocationRequired ? '需要' : '不需要'},
            ...(activity.defaultLocationRequired && activity.defaultCheckInRadiusMeters ? [{label:'签到范围',value:`${activity.defaultCheckInRadiusMeters} 米`}] : []),
          ]} />
          <p className="text-sm text-ink-2">{attendanceOnly ? '请在「现场签到」选择场次，查看签到和签退时间。具体地点请向活动负责人确认。' : '各场次的签到时间和地点以「活动设置」里的安排为准。'}</p>
        </Card>


      </div>

      <TimePolicyPublishDialog
        organizationName={organizationName}
        metricLabel={publishCheck.result?.metrics.label}
        activity={firstReview.snapshot?.activity}
        draftSnapshot={firstReview.snapshot}
        snapshotPending={firstReview.loadingSnapshot}
        visibilityCode={firstReview.snapshot?.activity.visibilityCode}
        open={reviewOpen || (dialog.kind === 'submit-review' && firstReview.busy && detail.isFetching)}
        checking={timePolicy.isFetching}
        error={timePolicy.isError}
        revision={timePolicy.data?.revision}
        issueCodes={timePolicy.data?.issueCodes}
        contributionReview={contributionReview}
        setupPath={`${base}/setup?tab=policy`}
        busy={busy}
        onConfirm={submitFirstReview}
        onClose={close}
      />
      <ReviewConfirmation
        model={reviews}
        fallback={() => pageRoot.current?.querySelector<HTMLElement>('#managed-draft-title, #managed-activity-title')}
      />
      <ConfirmDialog
        open={dialog.kind === 'delete'}
        title="删除草稿"
        description="删除后草稿不再出现在管理列表里，也不能恢复。"
        confirmLabel="确认删除草稿"
        danger
        loading={busy}
        onConfirm={() => void perform({ kind: 'delete' })}
        onCancel={close}
      />
      <ConfirmDialog
        open={dialog.kind === 'clear-cover'}
        title="移除封面"
        description="移除后队员看到的是没有封面的活动详情。"
        confirmLabel="确认移除封面"
        danger
        loading={busy}
        onConfirm={() => void perform({ kind: 'clear-cover' }).then((ok) => ok && close())}
        onCancel={close}
      />
      <ConfirmDialog
        open={dialog.kind === 'clear-gallery'}
        title="清空相册"
        description="清空后相册里的图片全部移除，不能恢复。"
        confirmLabel="确认清空相册"
        danger
        loading={busy}
        onConfirm={() => void perform({ kind: 'clear-gallery' }).then((ok) => ok && close())}
        onCancel={close}
      />
      <ConfirmDialog
        open={dialog.kind === 'remove-collaborator'}
        title="移除协办"
        description={
          dialog.kind === 'remove-collaborator'
            ? `移除后，${dialog.name}不能再管理这个活动的报名与考勤。`
            : undefined
        }
        confirmLabel="确认移除协办"
        danger
        loading={busy}
        onConfirm={() =>
          void perform({
            kind: 'remove-collaborator',
            assignmentId: dialog.kind === 'remove-collaborator' ? dialog.assignmentId : '',
          }).then((ok) => ok && close())
        }
        onCancel={close}
      />

      {dialog.kind === 'edit' && isInitiator && editable && (!dialog.draftOnly || activity.statusCode === 'draft') && (
        <StartedEdit
          detail={data}
          busy={busy || detail.isFetching}
          error={command.error}
          onCancel={close}
          onSubmit={(patch) => canEdit ? perform({ kind: 'edit', patch }) : Promise.resolve(false)}
        />
      )}
      <Sheet
        open={changeReviewOpen}
        onClose={() => {
          if (!busy) close();
        }}
        title="正文、场次增减与岗位调整"
        description="由审核人批准后才会应用"
      >
        {changeReviewOpen && (
          <ChangeReviewForm
            separateSchedule
            detail={data}
            busy={busy}
            canUploadImage={isInitiator}
            reviewExpired={isApiError(command.error) && command.error.code === 20022}
            onRefresh={() => void invalidate().then(close)}
            onCancel={close}
            onSubmit={(proposal) => perform({ kind: 'change-review', proposal })}
          />
        )}
      </Sheet>
      <Sheet
        open={ownerTools && dialog.kind === 'add-collaborator'}
        onClose={close}
        title="添加协办"
        description="协办人可以帮助管理报名或考勤"
      >
        {ownerTools && dialog.kind === 'add-collaborator' && (
          <AddCollaboratorForm
            activityId={activityId}
            busy={busy}
            onCancel={close}
            onSubmit={(value) => perform({ kind: 'add-collaborator', ...value })}
          />
        )}
      </Sheet>
      <Sheet
        open={ownerTools && dialog.kind === 'transfer-owner'}
        onClose={close}
        title="移交负责人"
        description={activity.statusCode === 'draft'
          ? '新负责人接手活动管理职责。草稿仍归原发起人，新负责人不能据此查看草稿。'
          : '新负责人接手活动管理，发起人不变。'}
      >
        {ownerTools && dialog.kind === 'transfer-owner' && (
          <TransferForm
            activityId={activityId}
            roleLabel="负责人"
            showRetain
            busy={busy}
            onCancel={close}
            onSubmit={(value) => perform({ kind: 'transfer-owner', ...value })}
          />
        )}
      </Sheet>
      <Sheet
        open={readyToEdit && dialog.kind === 'transfer-initiator'}
        onClose={close}
        title="移交发起人"
        description={
          <>
            移交后你将无法查看这份草稿。{data.owner && '负责人不变。'}
            {data.publishReview.emergencyDraft
              ? '新发起人可继续完善应急草稿，仍不能发布。'
              : '新发起人可继续编辑，发布仍需核对权限。'}
          </>
        }
      >
        {readyToEdit && dialog.kind === 'transfer-initiator' && (
          <TransferForm
            activityId={activityId}
            roleLabel="发起人"
            showRetain={false}
            busy={busy}
            onCancel={close}
            onSubmit={({ memberId, reason }) => perform({ kind: 'transfer-initiator', memberId, reason })}
          />
        )}
      </Sheet>

      <Modal
        open={dialog.kind === 'cancel'}
        onClose={close}
        title="取消活动"
        description="取消后活动不再接受报名，待处理的审核一并作废；这个操作不能撤销。"
      >
        {dialog.kind === 'cancel' && (
          <ReasonForm
            label="取消原因"
            placeholder="例如：天气原因改期"
            reasonRequired
            acknowledge="我确认取消活动，并已通知已报名队员"
            confirmLabel="确认取消活动"
            danger
            busy={busy}
            onCancel={close}
            onConfirm={(reason) => perform({ kind: 'cancel', reason })}
          />
        )}
      </Modal>
      <Modal
        open={dialog.kind === 'terminate'}
        onClose={close}
        title="终止活动"
        description="活动将立即终止，无法撤销。未结束场次停止签到，已在场队员还有 30 分钟签退。"
      >
        {dialog.kind === 'terminate' && (
          <ReasonForm
            label="终止原因"
            placeholder="例如：场地临时关闭。请勿填写个人隐私。"
            acknowledge="确认终止，并通过站内信将原因通知相关人员"
            reasonRequired
            confirmLabel="确认终止活动"
            danger
            busy={busy}
            onCancel={close}
            onConfirm={(reason) => perform({ kind: 'terminate', reason })}
          />
        )}
      </Modal>
      <Modal
        open={dialog.kind === 'archive'}
        onClose={close}
        title="归档活动"
        description="归档后请到「已归档」里查看。需要继续处理时，可以取消归档。"
      >
        {dialog.kind === 'archive' && (
          <ReasonForm
            label="归档说明"
            placeholder="选填"
            reasonRequired={false}
            confirmLabel="确认归档"
            busy={busy}
            onCancel={close}
            onConfirm={(reason) => perform({ kind: 'archive', reason })}
          />
        )}
      </Modal>
      <Modal
        open={dialog.kind === 'clone'}
        onClose={busy ? undefined : close}
        title="克隆为新草稿"
        description="复制活动配置、场次岗位和正文图片为新草稿；不复制封面、相册及报名、考勤记录。"
        footer={
          <>
            <Button variant="secondary" block onClick={close} disabled={busy}>
              返回
            </Button>
            <Button
              variant="primary"
              block
              loading={busy}
              disabled={!cloneDate || busy}
              onClick={() => void submitClone()}
            >
              确认克隆
            </Button>
          </>
        }
      >
        {dialog.kind === 'clone' && (
          <div className="space-y-3">
            <Field
              label="新活动开始日期"
              htmlFor="clone-new-date"
              error={cloneError}
              hint={`原开始时间：${fmtDateTime(activity.startAt)}（北京时间）。修改日期会保留原时刻，并同步平移场次和岗位时间；不修改则沿用原时间。`}
            >
              <Input
                id="clone-new-date"
                type="date"
                value={cloneDate}
                onChange={(event) => {
                  setCloneDate(event.target.value);
                  setCloneError(undefined);
                  if (command.error) command.reset();
                }}
              />
            </Field>
            {command.error ? (
              <p role="alert" className="text-sm text-danger-ink">
                {errorMessage(command.error)}
              </p>
            ) : null}
          </div>
        )}
      </Modal>
      <Modal
        open={dialog.kind === 'unarchive'}
        onClose={close}
        title="取消归档"
        description="恢复后活动回到归档前的状态，可以继续管理。"
      >
        {dialog.kind === 'unarchive' && (
          <ReasonForm
            label="恢复说明"
            placeholder="选填"
            reasonRequired={false}
            confirmLabel="确认恢复活动"
            busy={busy}
            onCancel={close}
            onConfirm={(reason) => perform({ kind: 'unarchive', reason })}
          />
        )}
      </Modal>
    </div>
  );
}
