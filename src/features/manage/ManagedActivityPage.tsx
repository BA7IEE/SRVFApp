import { activityListReturnPath } from '../activities/navigation';
import { attendancePriority } from './attendance-priority';
import { PublishedImages } from './PublishedImages';
import {EffectiveAction} from './EffectiveAction';
import {useManagementReturn} from './useManagementReturn';

import { GradeLimit, gradeLabel } from './GradeLimit';
import { activityVisibility, activityVisibilityLabel } from '@/lib/activity-visibility';
import { ActivityBodyEditor } from './ActivityBodyEditor';
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowRightLeft,
  ChevronDown,
  ClipboardCheck,
  Clock,
  MapPin,
  Pencil,
  QrCode,
  Settings,
  Trash2,
  UserPlus,
} from 'lucide-react';
import { api } from '@/api/client';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import type {
  AppManagedActivityDetailDto,
  PatchAppManagedActivityDto,
} from '@/api/generated/app/types';
import { useMe } from '@/auth/session';
import { fmtDateTime, fmtRange, fmtRelative, fromDateTimeLocal, toDateTimeLocal } from '@/lib/format';
import { useDebouncedValue, useNow } from '@/lib/hooks';
import {
  ACTIVITY_STATUS,
  ACTIVITY_TYPE_NAMES,
  ALLOCATION_MODE,
  closureBadge,
  GENDER_REQUIREMENT,
  REGISTRATION_MODE,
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
import { TimePolicyPublishDialog } from './TimePolicyPublishWarning';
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
  const iconFor = (path: string) =>
    path === 'onsite' ? (
      <span className="flex size-9 items-center justify-center rounded-[11px] bg-ok-tint text-ok-ink">
        <QrCode size={18} aria-hidden />
      </span>
    ) : path === 'registrations' ? (
      <span className="flex size-9 items-center justify-center rounded-[11px] bg-brand-tint text-navy">
        <ClipboardCheck size={18} aria-hidden />
      </span>
    ) : (
      <span className="flex size-9 items-center justify-center rounded-[11px] bg-surface-2 text-ink-2">
        <Settings size={18} aria-hidden />
      </span>
    );
  return (
    <section className="space-y-2.5" aria-label="活动管理">
      {stage === 'draft' && <h2 className="px-1 text-base font-semibold text-ink">日常常用</h2>}
      <List>
        {pages
          .filter((page) =>
            page.path === 'onsite' ? attendance : page.path === 'setup' ? setup && stage === 'draft' : showRegistrations,
          )
          .map((page) =>
            page.path === 'registrations' && pending > 0 ? (
              <ListRow
                key={page.path}
                state={back}
                leading={iconFor(page.path)}
                title={registrationViewOnly ? `查看报名 · 待审 ${pending} 人` : `处理待审报名 · ${pending} 人`}
                trailing={
                  <span className="inline-flex h-6 items-center rounded-full bg-warn-tint px-2.5 text-xs font-bold text-warn-ink tabular">
                    {pending}
                  </span>
                }
                to={`${base}/registrations${trail ? trail + '&' : '?'}status=pending`}
              />
            ) : page.path === 'onsite' && priority ? (
              <ListRow
                key={page.path}
                state={back}
                leading={iconFor(page.path)}
                title={priority === 'live' ? '现场考勤' : '核对异常考勤'}
                to={`${base}/onsite${trail ? trail + '&' : '?'}tab=proxy`}
              />
            ) : (
              <ListRow
                key={page.path}
                state={back}
                leading={iconFor(page.path)}
                meta={
                  stage !== 'draft' && page.path === 'registrations' && waiting > 0 ? (
                    <span className="inline-flex h-6 items-center rounded-full bg-warn-tint px-2 text-xs font-semibold text-warn-ink tabular">
                      待审 {waiting} 人
                    </span>
                  ) : undefined
                }
                title={page.path === 'registrations' && registrationViewOnly ? '查看报名' : page.label}
                to={`${base}/${page.path}${page.path === 'setup' ? '' : trail}`}
              />
            ),
          )}
      </List>
      {(owner || (setup && stage !== 'draft') || showWorkbench || showRegistrations) && (
        <details className="group overflow-hidden rounded-card border border-hairline bg-surface shadow-card">
          <summary className="disclosure-summary flex min-h-12 cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold text-ink active:bg-surface-2">
            <span>{stage === 'draft' ? '其他工具（非必填）' : '设置与其他工具'}</span>
            <ChevronDown
              size={17}
              aria-hidden
              className="text-ink-3 transition-transform duration-200 group-open:rotate-180"
            />
          </summary>
          <div className="border-t border-hairline">
            <List className="rounded-none border-0 shadow-none">
              {setup && stage !== 'draft' && <ListRow title="活动设置" to={base + '/setup'} />}
              {OTHER_TOOLS.filter((page) =>
                page.path === 'outcomes'
                  ? showWorkbench
                  : page.path === 'guests' || page.path === 'allocation'
                    ? showRegistrations
                    : owner,
              ).map((page) => (
                <ListRow key={page.path} title={page.label} to={`${base}/${page.path}`} />
              ))}
            </List>
          </div>
          {showWorkbench && workbench.isError && (
            <ErrorState title="活动成果读取失败" error={workbench.error} onRetry={() => void workbench.refetch()} />
          )}
        </details>
      )}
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
  | { kind: 'submit-review' }
  | { kind: 'withdraw-review' }
  | { kind: 'change-review' }
  | { kind: 'cancel' }
  | { kind: 'terminate' }
  | { kind: 'archive' }
  | { kind: 'unarchive' }
  | { kind: 'delete' }
  | { kind: 'edit' }
  | { kind: 'add-collaborator' }
  | { kind: 'transfer-owner' }
  | { kind: 'transfer-initiator' }
  | { kind: 'clear-cover' }
  | { kind: 'clear-gallery' }
  | { kind: 'remove-collaborator'; assignmentId: string; name: string };

const DRAFT_EDIT_CONFLICT_CODES = [20032, 20255];

function isDraftEditConflict(error: unknown): boolean {
  return isApiError(error) && DRAFT_EDIT_CONFLICT_CODES.includes(error.code);
}

type Action =
  | { kind: 'withdraw-review' }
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
    <span className="inline-flex flex-wrap items-baseline justify-end gap-x-1">
      <span>{name}</span>
      <span className="whitespace-nowrap text-sm text-ink-2 tabular">（{number}）</span>
    </span>
  ) : (
    name
  );
}

// ───────────────────────── 概览 ─────────────────────────

function OverviewCard({
  detail,
  registrations,
  passed,
  schedule,
}: {
  schedule?: ReactNode;
  detail: Detail;
  registrations: CountQuery | undefined;
  passed: CountQuery | undefined;
}) {
  const { activity, closure, counts } = detail;
  const badge = closureBadge(activity.statusCode, closure.status);
  return (
    <Card aria-label="活动概览" role="region" className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {activity.statusCode === 'published' ? (
          <PhaseBadge startAt={activity.startAt} endAt={activity.endAt} />
        ) : (
          <StatusBadge tone={toneOf(ACTIVITY_STATUS, activity.statusCode)}>
            {labelOf(ACTIVITY_STATUS, activity.statusCode)}
          </StatusBadge>
        )}
        {closure.status !== String(activity.statusCode) &&
          !(activity.statusCode === 'terminated' && closure.status === 'cancelled') && (
            <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
          )}
        {counts.sessions != null && <Tag>{counts.sessions} 个场次</Tag>}
      </div>

      <div className="space-y-1.5 text-sm text-ink-2">
        <p className="flex items-start gap-2 tabular">
          <Clock size={15} aria-hidden className="mt-0.5 shrink-0 text-ink-3" />
          <span className="min-w-0 wrap-anywhere">{fmtRange(activity.startAt, activity.endAt)}</span>
        </p>
        <p className="flex items-start gap-2">
          <MapPin size={15} aria-hidden className="mt-0.5 shrink-0 text-ink-3" />
          <span className="min-w-0 break-words">
            {activity.isOnline && activity.location && '线上参与方式 · '}
            {activity.location || (activity.isOnline ? '线上活动' : '地点待确认')}
          </span>
        </p>
      </div>

      {registrations && (
        <dl className="grid grid-cols-3 divide-x divide-hairline rounded-[14px] bg-surface-2/85 py-2.5 text-center ring-1 ring-inset ring-hairline">
          <div className="px-2">
            <dt className="text-xs text-ink-2">报名数</dt>
            <dd className="mt-0.5 text-lg font-bold text-ink tabular">
              <CountValue query={registrations} />
            </dd>
          </div>
          {passed ? (
            <div className="px-2">
              <dt className="text-xs text-ink-2">已通过报名</dt>
              <dd className="mt-0.5 text-lg font-bold text-ok-ink tabular">
                <CountValue query={passed} />
              </dd>
            </div>
          ) : (
            <div className="px-2">
              <dt className="text-xs text-ink-2">场次数</dt>
              <dd className="mt-0.5 text-lg font-bold text-ink tabular">{counts.sessions ?? '—'}</dd>
            </div>
          )}
          <div className="px-2">
            <dt className="text-xs text-ink-2">候补</dt>
            <dd className="mt-0.5 text-lg font-bold text-navy tabular">{counts.waitlistedRegistrations ?? 0}</dd>
          </div>
        </dl>
      )}
      {schedule}
    </Card>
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
  meId,
  ownerMemberId,
  canReadRegistrations,
  canArchive,
  now,
  busy,
  onOpen,
  onClone,
  onRefreshReview,
  refreshingReview,
}: {
  detail: Detail;
  meId: string;
  ownerMemberId: string | undefined;
  canReadRegistrations: boolean;
  canArchive: boolean;
  now: Date;
  busy: boolean;
  onOpen: (dialog: DialogState) => void;
  onClone: () => void;
  onRefreshReview: () => void;
  refreshingReview: boolean;
}) {
  const { activity, closure, publishReview } = detail;
  const status = activity.statusCode;
  const reviewPending = publishReview.status === 'pending';
  const isInitiator = !!detail.initiator && detail.initiator.id === meId;
  const isOwner = !!meId && ownerMemberId === meId;
  const started = Date.parse(activity.startAt) <= now.getTime();
  const settlementDue = needsSettlement(detail, now);
  const reviewDue = canReadRegistrations && status === 'published' && detail.counts.pendingRegistrations > 0;

  const canClone = status === 'draft' ? isInitiator : isOwner;
  const reviewText =
    publishReview.status && publishReview.requestType && publishReview.status!=='approved'
      ? `${publishReview.requestType === 'initial' ? '发布审核' : '变更审核'}：${REVIEW_STATUS[publishReview.status] ?? publishReview.status}`
      : null;

  return (
    <div className="space-y-3">
      {status==='draft' && !settlementDue && !reviewDue && <CardHeader title="下一步" subtitle={status==='draft'&&!reviewPending&&!publishReview.emergencyDraft?'保存草稿后，由本组织有发布权限的人核对并发布。':closure.nextAction ?? '当前没有待办'} />}
      {reviewText && (
        <div className="rounded-control bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
          <p className="text-ink">{reviewText}</p>
          {publishReview.requestType === 'change' && (
            <p className="mt-1">
              {publishReview.status === 'approved'
                ? '变更已应用，可在活动设置查看当前场次和岗位。'
                : '本次申请未改动原活动。'}
            </p>
          )}
          {publishReview.reviewNote && <p className="mt-1">审核意见：{publishReview.reviewNote}</p>}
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
        {status === 'draft' && isInitiator && reviewPending && (
          <Button variant="secondary" onClick={() => onOpen({ kind: 'withdraw-review' })} disabled={busy}>
            撤回审核
          </Button>
        )}
        {status === 'published' && isOwner && reviewPending && (
          <Button variant="secondary" onClick={() => onOpen({ kind: 'withdraw-review' })} disabled={busy}>
            撤回变更审核
          </Button>
        )}

      </div>
      {(canArchive || canClone || isOwner || isInitiator) && (
        <details open={status !== 'draft' || undefined} className="group">
          <summary className="disclosure-summary flex min-h-11 cursor-pointer list-none items-center justify-between py-2 text-sm font-semibold text-navy">
            <span>{status === 'draft' ? '更多管理操作' : '复用、归档与结束'}</span>
            <ChevronDown
              size={16}
              aria-hidden
              className="transition-transform duration-200 group-open:rotate-180"
            />
          </summary>
          <div className="mt-1 flex flex-wrap gap-2">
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
          <Button variant="secondary" onClick={onClone} disabled={busy}>
            克隆为新草稿
          </Button>
        )}

        {status === 'draft' && isInitiator && (
          <Button variant="danger" onClick={() => onOpen({ kind: 'cancel' })} disabled={busy}>
            取消活动
          </Button>
        )}
        {status === 'draft' && isInitiator && !publishReview.latestRequestId && (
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
    ...(activity.location && activity.locationSupplement
      ? [{ label: '具体集合点', value: activity.locationSupplement }]
      : []),
    { label: '类型', value: labelOf(ACTIVITY_TYPE_NAMES, activity.activityTypeCode) },
    ...(organizationName ? [{ label: '组织', value: organizationName }] : []),
    ...(detail.initiator?.id && detail.initiator.id === detail.owner?.id
      ? [{ label: '发起人兼负责人', value: memberLine(detail.initiator) }]
      : [
          { label: '发起人', value: memberLine(detail.initiator) },
          { label: '负责人', value: memberLine(detail.owner) },
        ]),
    { label: '我的职责', value: duty },
    { label: '最近更新', value: fmtRelative(activity.updatedAt) },
  ];
  return (
    <Card className="space-y-3">
      <CardHeader
        title="基本信息"
        subtitle={canEdit && refreshingDraft ? '正在更新草稿，请稍后编辑' : editHint}
        action={
          canEdit ? (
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
  const conflict = isDraftEditConflict(error);
  const [activity] = useState(detail.activity);
  const published = activity.statusCode === 'published';
  const activityTypes = useActivityTypeOptions(!published);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [title, setTitle] = useState(activity.title);
  const [activityTypeCode, setActivityTypeCode] = useState(activity.activityTypeCode);
  const [allocationModeCode, setAllocationModeCode] = useState(activity.allocationModeCode);
  const [startAt, setStartAt] = useState(toDateTimeLocal(activity.startAt));
  const [endAt, setEndAt] = useState(toDateTimeLocal(activity.endAt));
  const [location, setLocation] = useState(activity.location);
  const [isOnline, setOnline] = useState(activity.isOnline);
  const [supplement, setSupplement] = useState(activity.locationSupplement ?? '');
  const [capacity, setCapacity] = useState(activity.capacity ? String(activity.capacity) : '');
  const [description, setDescription] = useState(activity.description ?? '');
  const [registrationModeCode, setRegistrationModeCode] = useState(
    activity.registrationModeCode ?? 'open_apply',
  );
  const [visibilityCode, setVisibilityCode] = useState(activity.visibilityCode ?? 'internal');
  const [requiresInsurance, setRequiresInsurance] = useState(activity.requiresInsurance);
  const [registrationNotes, setRegistrationNotes] = useState(activity.registrationNotes ?? '');
  const [registrationDeadline, setRegistrationDeadline] = useState(
    activity.registrationDeadline ? toDateTimeLocal(activity.registrationDeadline) : '',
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

  const submit = async () => {
    if (conflict) return;
    const found: Record<string, string> = {};
    if (
      !published &&
      activityTypeCode !== activity.activityTypeCode &&
      (!activityTypes.isSuccess || !activityTypes.data.some(({ code }) => code === activityTypeCode))
    )
      found.activityType = '请从当前活动类型中重新选择';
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
    const start = Date.parse(fromDateTimeLocal(startAt));
    const end = Date.parse(fromDateTimeLocal(endAt));
    if (Number.isNaN(start) || Number.isNaN(end)) found.time = '请选择起止时间';
    else if (start >= end) found.time = '结束时间必须晚于开始时间';
    const startChanged = startAt !== toDateTimeLocal(activity.startAt);
    const savedDeadline = activity.registrationDeadline ? toDateTimeLocal(activity.registrationDeadline) : '';
    const deadlineChanged = registrationDeadline !== savedDeadline;
    const deadline = registrationDeadline ? fromDateTimeLocal(registrationDeadline) : null;
    if (!published && (deadlineChanged || startChanged) && deadline && Date.parse(deadline) > start)
      found.deadline = '报名截止时间不能晚于活动开始时间';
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
      if (startChanged) patch.startAt = fromDateTimeLocal(startAt);
      if (endAt !== toDateTimeLocal(activity.endAt)) patch.endAt = fromDateTimeLocal(endAt);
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
      if (registrationModeCode !== (activity.registrationModeCode ?? 'open_apply'))
        patch.registrationModeCode = registrationModeCode;
      if (visibilityCode !== (activity.visibilityCode ?? 'internal'))
        patch.visibilityCode = visibilityCode;
      if (requiresInsurance !== activity.requiresInsurance) patch.requiresInsurance = requiresInsurance;
      if (Object.keys(patch).length === 0) {
        onCancel();
        return;
      }
      patch.expectedUpdatedAt = activity.updatedAt;
    }
    if (await onSubmit(patch)) onCancel();
  };

  return (
    <>
      <div className="space-y-4">
        {published && (
          <p className="rounded-control bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
            此处只保存活动说明。调整安排请返回活动管理。
          </p>
        )}
        <Field label="活动说明" htmlFor="edit-description" hint="列表上的简短说明，用纯文本">
          <Textarea
            id="edit-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="集合安排、装备要求、注意事项"
          />
        </Field>
        {!published && (
          <>
            <Field label="报名说明" htmlFor="edit-registration-notes">
              <Textarea
                id="edit-registration-notes"
                value={registrationNotes}
                onChange={(event) => setRegistrationNotes(event.target.value)}
              />
            </Field>
            <Field label="详情正文" htmlFor="edit-content" hint="支持 Markdown">
              <ActivityBodyEditor
                id="edit-content"
                value={content}
                onChange={setContent}
                activityId={activity.id}
                imageUrls={activity.contentImageUrls}
                onUploadStateChange={setUploadingImage}
                disabled={busy}
              />
            </Field>
            <Field label="活动标题" required htmlFor="edit-title" error={errors.title}>
              <Input
                id="edit-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                invalid={!!errors.title}
              />
            </Field>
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
                  type="datetime-local"
                  value={startAt}
                  onChange={(event) => setStartAt(event.target.value)}
                  invalid={!!errors.time}
                />
              </Field>
              <Field label="结束时间" required htmlFor="edit-end">
                <Input
                  id="edit-end"
                  type="datetime-local"
                  value={endAt}
                  onChange={(event) => setEndAt(event.target.value)}
                  invalid={!!errors.time}
                />
              </Field>
            </div>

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
            <Field
              label="报名截止"
              htmlFor="edit-registration-deadline"
              error={errors.deadline}
              hint="最晚可到活动开始，留空为不限"
            >
              <Input
                type="datetime-local"
                id="edit-registration-deadline"
                value={registrationDeadline}
                max={startAt || undefined}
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
                      event.target.value as NonNullable<PatchAppManagedActivityDto['allocationModeCode']>,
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
            <Field label="报名方式" htmlFor="edit-registration-mode">
              <Select
                id="edit-registration-mode"
                value={registrationModeCode}
                onChange={(event) =>
                  setRegistrationModeCode(
                    event.target.value as NonNullable<PatchAppManagedActivityDto['registrationModeCode']>,
                  )
                }
              >
                {Object.keys(REGISTRATION_MODE).map((code) => (
                  <option key={code} value={code}>
                    {labelOf(REGISTRATION_MODE, code)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="活动可见范围" htmlFor="edit-visibility">
              <Select
                id="edit-visibility"
                value={visibilityCode}
                onChange={(event) =>
                  setVisibilityCode(
                    event.target.value as NonNullable<PatchAppManagedActivityDto['visibilityCode']>,
                  )
                }
              >
                {Object.entries(activityVisibility).map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="性别限制" htmlFor="edit-gender">
              <Select id="edit-gender" value={gender} onChange={(event) => setGender(event.target.value)}>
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
          </>
        )}
      </div>
      {!!error && !(error instanceof IdentityChangedError) && (
        <p role="alert" className="mt-5 text-sm text-danger-ink">
          {conflict
            ? '草稿已更新或正在审核，这次没有保存。你填写的内容仍在这里。请先复制要保留的文字，再关闭编辑查看最新状态。'
            : errorMessage(error)}
        </p>
      )}
      <div className="mt-5 flex gap-2">
        <Button variant="secondary" block onClick={onCancel} disabled={busy}>
          取消
        </Button>
        <Button block onClick={() => void submit()} disabled={uploadingImage || conflict} loading={busy}>
          保存
        </Button>
      </div>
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

function CandidatePicker({
  activityId,
  forInitiator = false,
  value,
  onChange,
}: {
  activityId: string;
  forInitiator?: boolean;
  value: string;
  onChange: (memberId: string) => void;
}) {
  const [keyword, setKeyword] = useState('');
  const debounced = useDebouncedValue(keyword, 300);
  const options = useCollaboratorOptions(activityId, debounced);
  return (
    <div className="space-y-3">
      <Field label="搜索队员" htmlFor="candidate-keyword" hint="按姓名或队员编号搜索">
        <Input
          id="candidate-keyword"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="输入姓名或队员编号"
        />
      </Field>
      {options.isPending ? (
        <SkeletonList rows={3} />
      ) : options.isError ? (
        <p className="text-sm text-ink-2">{forInitiator ? '读不到可接手草稿的正式队员。请返回活动查看当前状态。' : '读不到候选名单：只有活动负责人可以查询可协办人员。'}</p>
      ) : options.data.length === 0 ? (
        <EmptyState
          title="没有符合条件的队员"
          description={forInitiator ? '候选人须是本活动组织内的其他有效正式队员。' : '候选人须为本活动报名通过者或活动组织成员，且尚未承担责任。'}
          className="py-6"
        />
      ) : (
        <div role="radiogroup" aria-label="候选队员" className="space-y-1">
          {options.data.map((candidate) => (
            <Radio
              key={candidate.id}
              name="candidate"
              value={candidate.id}
              checked={value === candidate.id}
              onChange={() => onChange(candidate.id)}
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
  const [memberId, setMemberId] = useState('');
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
        <CandidatePicker activityId={activityId} value={memberId} onChange={setMemberId} />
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
        <Button block onClick={() => void submit()} loading={busy}>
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
  roleLabel: string;
  showRetain: boolean;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (value: { memberId: string; reason: string; retain: boolean }) => Promise<boolean>;
}) {
  const [memberId, setMemberId] = useState('');
  const [reason, setReason] = useState('');
  const [retain, setRetain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!memberId) {
      setError('请选择一位队员');
      return;
    }
    if (!reason.trim()) {
      setError('请填写移交原因');
      return;
    }
    setError(null);
    if (await onSubmit({ memberId, reason: reason.trim(), retain })) onCancel();
  };
  return (
    <>
      <div className="space-y-4">
        <CandidatePicker activityId={activityId} forInitiator={roleLabel === '发起人'} value={memberId} onChange={setMemberId} />
        <Field label="移交原因" required htmlFor="transfer-reason" error={error}>
          <Textarea
            id="transfer-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="例如：负责人调整分工"
            invalid={!!error}
          />
        </Field>
        {showRetain && (
          <Checkbox
            checked={retain}
            onChange={setRetain}
            label="保留原负责人为协办"
            description="保留后原负责人仍可管理报名与考勤"
          />
        )}
      </div>
      <div className="mt-5 flex gap-2">
        <Button variant="secondary" block onClick={onCancel} disabled={busy}>
          取消
        </Button>
        <Button block onClick={() => void submit()} loading={busy}>
          移交{roleLabel}
        </Button>
      </div>
    </>
  );
}

function roleSubtitle(role: string, memberNo?: string) {
  if (!memberNo) return role;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <span>{role}</span>
      <span aria-hidden className="text-ink-3">
        ·
      </span>
      <span className="whitespace-nowrap tabular">{memberNo}</span>
    </span>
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
  const canTransferInitiator = isInitiator && status === 'draft' && !reviewPending && (!data?.owner || isOwner);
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
          <List className="bg-surface-2/40 shadow-none">
            <ListRow
              className="px-3.5 py-3"
              title={data.initiator?.label ?? '未指定'}
              subtitle={roleSubtitle('发起人', data.initiator?.memberNo)}
              leading={<Avatar name={data.initiator?.label ?? '？'} />}
              chevron={false}
              trailing={
                canTransferInitiator ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<ArrowRightLeft size={15} />}
                    onClick={() => onOpen({ kind: 'transfer-initiator' })}
                  >
                    移交
                  </Button>
                ) : undefined
              }
            />
            <ListRow
              className="px-3.5 py-3"
              title={data.owner?.member.label ?? '未指定'}
              subtitle={roleSubtitle('负责人', data.owner?.member.memberNo)}
              leading={<Avatar name={data.owner?.member.label ?? '？'} />}
              chevron={false}
              trailing={
                isOwner && data.owner ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<ArrowRightLeft size={15} />}
                    onClick={() => onOpen({ kind: 'transfer-owner' })}
                  >
                    移交
                  </Button>
                ) : undefined
              }
            />
            {data.collaborators.map((collaborator) => {
              const hasPerms = collaborator.canManageRegistrations || collaborator.canManageAttendance;
              return (
                <div key={collaborator.id} className="space-y-2 px-3.5 py-3">
                  <div className="flex items-center gap-3">
                    <div className="shrink-0">
                      <Avatar name={collaborator.member.label} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="line-clamp-2 text-base font-medium wrap-anywhere text-ink">
                        {collaborator.member.label}
                      </div>
                      <div className="mt-0.5 text-sm text-ink-2">
                        {roleSubtitle('协办', collaborator.member.memberNo)}
                      </div>
                    </div>
                    {isOwner && (
                      <div className="shrink-0">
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
                      </div>
                    )}
                  </div>
                  {hasPerms && (
                    <div className="flex flex-wrap gap-1.5 pl-[52px]">
                      {collaborator.canManageRegistrations && <Tag>报名管理</Tag>}
                      {collaborator.canManageAttendance && <Tag>考勤管理</Tag>}
                    </div>
                  )}
                </div>
              );
            })}
          </List>
          {data.collaborators.length === 0 && (
            <p className="text-sm text-ink-2">还没有协办人；负责人可以添加协办人来分担报名与考勤。</p>
          )}
          {data.legacyUnassigned && <p className="text-sm text-ink-2">这是历史活动，尚未指定负责人。</p>}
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

interface FirstReviewAttempt {
  activityId: string;
  previousRequestId: string | null;
  operationKey: string;
  identityVersion: number;
}

// ───────────────────────── 页面 ─────────────────────────

export default function ManagedActivityPage() {
  const { hash, state } = useLocation();
  const { activityId } = useParams<{ activityId: string }>();
  const navigate = useNavigate();
  const me = useMe();
  const meId = asText(me?.memberId) ?? '';
  const now = useNow(60_000);
  const [search, setSearch] = useSearchParams();
  const returnToManagement=useManagementReturn(activityId??'');
  const listBack = search.get('from') === 'detail' && activityId ? () => navigate(`/activities/${encodeURIComponent(activityId)}`, {
    replace: true, state: { activityListReturnTo: activityListReturnPath(state) },
  }) : returnToManagement?? `/manage${managedActivityFilterSearch(readManagedActivityFilter(search))}`;
  const [dialog, setDialog] = useState<DialogState>(() => ({
    kind: 'none',
  }));
  const commandKey = useCommandKey();
  const invalidate = useInvalidateManaged();
  const queryClient = useQueryClient();
  const [unconfirmedReview, setUnconfirmedReview] = useState<FirstReviewAttempt | null>(null);
  const recovery = unconfirmedReview?.activityId === activityId &&
    unconfirmedReview?.identityVersion === authBridge.getIdentityVersion() ? unconfirmedReview : null;

  const detail = useManagedActivity(activityId, true);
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
  const responsibilities = useResponsibilities(activityId);
  // 只信本次进入后取回的当前活动详情，不从发起人身份或别的活动推断权限。
  const scope =
    detail.isSuccess && detail.isFetchedAfterMount && !detail.isFetching && detail.data.activity.id === activityId
      ? detail.data
      : undefined;
  const readRegistrations = scope?.canReadRegistrations === true;
  const readWorkbench = scope?.canReadEndingWorkbench === true;
  const workbench = useEndingWorkbench(activityId, readWorkbench);
  const organizations = useOrganizationOptions();
  const registrations = useRegistrationCount(activityId, readRegistrations);
  const passed = useRegistrationCount(activityId, readRegistrations, 'pass');
  const timePolicy = useTimePolicyReadiness(dialog.kind === 'submit-review' ? activityId : undefined);
  const reviewActivityId = dialog.kind === 'submit-review' && !recovery ? activityId : undefined;
  const contributionPolicy = useContributionPolicySelection(reviewActivityId, true);
  let contributionReview: 'checking' | 'unknown' | 'position-override' | undefined;
  if (contributionPolicy.isFetching) {
    contributionReview = 'checking';
  } else if (!contributionPolicy.data || contributionPolicy.isError || contributionPolicy.data.activityId !== reviewActivityId) {
    contributionReview = 'unknown';
  } else if (contributionPolicy.data.resolved.some((entry) => entry.sourceLayerCode === 'position')) {
    contributionReview = 'position-override';
  }

  const command = useAppMutation({
    showErrorToast: dialog.kind !== 'edit',
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => void invalidate(),
    onError: (error) => {
      if (dialog.kind === 'edit' && isDraftEditConflict(error)) void detail.refetch();
    },
  });
  const firstReview = useAppMutation({
    mutationFn: async ({ attempt, checkOnly }: { attempt: FirstReviewAttempt; checkOnly: boolean }) => {
      if (attempt.identityVersion !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
      if (!checkOnly) {
        try {
          await api.app.AppManagedActivitiesControllerCreatePublishReview(attempt.activityId, {
            operationKey: attempt.operationKey,
            confirmation: true,
          });
          return 'submitted';
        } catch (error) {
          if (!isResultUnknown(error)) throw error;
        }
      }
      if (attempt.identityVersion !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
      try {
        const { data: current } = await api.app.AppManagedActivitiesControllerDetail(attempt.activityId);
        if (attempt.identityVersion !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
        const review = current.publishReview;
        const requestId = asText(review.latestRequestId);
        if (current.activity.id !== attempt.activityId) return 'unknown';
        queryClient.setQueryData(manageKeys.detail(attempt.activityId), current);
        if (review.requestType === 'initial' && requestId && requestId !== attempt.previousRequestId && review.status) {
          return 'observed';
        }
      } catch (error) {
        if (error instanceof IdentityChangedError) throw error;
      }
      return 'unknown';
    },
  });
  const busy = command.isPending || firstReview.isPending;
  const close = () => {
    if (dialog.kind === 'change-review') command.reset();
    setDialog({ kind: 'none' });
    if (search.has('changeReview')) {
      const next = new URLSearchParams(search);
      next.delete('changeReview');
      setSearch(next, { replace: true });
    }
  };

  const run = async (action: () => Promise<unknown>, success?: string): Promise<boolean> => {
    try {
      await command.mutateAsync(action);
      if (success) toast.success(success);
      return true;
    } catch {
      // 基本信息保存失败时在表单内提示，其他操作沿用浮层。
      return false;
    }
  };

  const submitFirstReview = async () => {
    if (!activityId || !detail.data || busy) return;
    if (!recovery && (contributionReview === 'checking' || contributionReview === 'position-override')) return;
    const attempt = recovery ?? {
      activityId,
      previousRequestId: asText(detail.data.publishReview.latestRequestId),
      operationKey: commandKey.next(`submit-review:${activityId}`),
      identityVersion: authBridge.getIdentityVersion(),
    };
    try {
      const outcome = await firstReview.mutateAsync({ attempt, checkOnly: recovery !== null });
      if (attempt.identityVersion !== authBridge.getIdentityVersion()) return;
      if (outcome === 'unknown') {
        setUnconfirmedReview(attempt);
        return;
      }
      setUnconfirmedReview(null);
      commandKey.reset();
      if (outcome === 'submitted') {
        toast.success('已提交发布审核');
        void invalidate();
      } else {
        toast.success('已核对发布审核状态');
      }
      close();
    } catch {
      // useAppMutation reports a definite rejection, or ignores a changed identity.
    }
  };

  const perform = async (action: Action): Promise<boolean> => {
    const id = activityId;
    if (!id) return false;
    switch (action.kind) {
      case 'withdraw-review':
        return run(() => api.app.AppManagedActivitiesControllerWithdrawPublishReview(id), '已撤回审核');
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
          const key = manageKeys.detail(id);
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
        return run(() => api.app.AppManagedActivitiesControllerUpdate(id, action.patch), '基本信息已保存');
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
        return run(
          () =>
            api.app.AppManagedActivityResponsibilitiesControllerTransferOwner(id, {
              newOwnerMemberId: action.memberId,
              reason: action.reason,
              retainPreviousOwnerAsCollaborator: action.retain,
            }),
          '负责人已移交',
        );
      case 'transfer-initiator':
        return run(
          () =>
            api.app.AppManagedActivityResponsibilitiesControllerTransferInitiator(id, {
              newInitiatorMemberId: action.memberId,
              reason: action.reason,
            }),
          '发起人已移交',
        );
    }
  };

  const clone = async () => {
    if (!activityId) return;
    const operationKey = commandKey.next(`clone:${activityId}`);
    const ok = await run(async () => {
      const result = await api.app.AppManagedActivitiesControllerClone(activityId, { operationKey });
      navigate(`/manage/activities/${result.data.activityId}`);
    }, '已克隆为新草稿');
    if (ok) commandKey.reset();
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

  if (detail.isPending || (detail.isSuccess && !detail.isFetchedAfterMount)) {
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

  if (detail.isError || !detail.data || detail.data.activity.id !== activityId) {
    return (
      <div>
        <TopBar title="活动详情" back={listBack} />
        <div className="px-4 pt-4">
          <ErrorState
            title="读不到这个活动"
            description="活动可能已被删除，或者你不是它的发起人、负责人或协办人。"
            error={detail.error}
            onRetry={readDenied(detail.error) ? undefined : () => void detail.refetch()}
          />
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
  const reviewPending = data.publishReview.status === 'pending';
  const changeReviewOpen =
    dialog.kind === 'change-review' && isOwner && activity.statusCode === 'published' && !reviewPending;
  const editable = activity.statusCode === 'draft' || activity.statusCode === 'published';
  const canEdit = isInitiator && editable && !(activity.statusCode === 'draft' && reviewPending);
  const editHint = !isInitiator
    ? undefined
    : activity.statusCode === 'draft' && reviewPending
      ? '审核中，撤回审核后才能修改'
      : activity.statusCode === 'published'
        ? '此处只修改活动说明'
        : undefined;
  const duty = isInitiator
    ? '发起人'
    : isOwner
      ? '负责人'
      : data.myResponsibility?.responsibilityType === 'collaborator'
        ? `协办 · ${[data.myResponsibility.canManageRegistrations && '报名管理', data.myResponsibility.canManageAttendance && '考勤管理'].filter(Boolean).join('、')}`
        : '—';
  const organizationName = organizations.data?.find(
    (organization) => organization.organizationId === activity.organizationId,
  )?.name;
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
      meId={meId}
      ownerMemberId={ownerMemberId}
      canReadRegistrations={showRegistrations}
      canArchive={canArchive}
      now={now}
      busy={busy}
      onOpen={setDialog}
      onClone={() => void clone()}
      onRefreshReview={() => void invalidate()}
      refreshingReview={detail.isFetching}
    />
  );

  return (
    <div className="pb-8">
      <TopBar title={activity.title} back={listBack} />
      <div className="space-y-3 px-4 pt-3">

        {isInitiator && !isOwner && !data.myResponsibility && activity.statusCode !== 'draft' && <p>你是发起人。报名和考勤由负责人或对应协办办理，请联系负责人分配职责。</p>}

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
        <OverviewCard
          detail={data}
          registrations={showRegistrations ? registrations : undefined}
          passed={showRegistrations ? passed : undefined}
          schedule={editable && !reviewPending && !ended ? <EffectiveAction key={activityId} id={activityId} /> : undefined}
        />

        <div className="space-y-3">
          {links}
          {ended && (isOwner || attendanceAssistant) && (
            <p className="rounded-[12px] bg-surface-2 px-3 py-2 text-xs leading-relaxed text-ink-2">
              锁定考勤后核对逐人结果。送审、审核和入账是不同步骤，结算写入受开放范围限制，请以实际回执为准。
            </p>
          )}

          {ended || (activity.statusCode !== 'draft' && !reviewPending && (isOwner || canArchive)) ? (
            <details
              id="activity-actions"
              className="group scroll-mt-16 overflow-hidden rounded-card border border-hairline bg-surface shadow-card [@media(min-height:640px)]:scroll-mt-[23rem]"
              open={hash === '#activity-actions' || undefined}
              tabIndex={-1}
            >
              <summary className="disclosure-summary flex min-h-12 cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold text-ink active:bg-surface-2">
                <span>{ended ? '更多操作' : '变更与管理'}</span>
                <ChevronDown
                  size={17}
                  aria-hidden
                  className="text-ink-3 transition-transform duration-200 group-open:rotate-180"
                />
              </summary>
              <div className="border-t border-hairline p-4">{actions}</div>
            </details>
          ) : activity.statusCode === 'draft' || reviewPending ? (
            actions
          ) : null}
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

        {(isOwner || isInitiator) && <ResponsibilitiesCard
          responsibilities={responsibilities}
          meId={meId}
          status={activity.statusCode}
          reviewPending={reviewPending}
          onOpen={setDialog}
        />}

        {activity.statusCode === 'published' && canEdit ? (
          <PublishedImages key={activity.id} detail={data} refresh={invalidate} />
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
    { label: '报名方式', value: activity.registrationModeCode ? labelOf(REGISTRATION_MODE, activity.registrationModeCode) : '未设置' },
    { label: '自主报名', value: activity.isPublicRegistration ? '开放' : '关闭' },
    { label: '活动可见范围', value: activityVisibilityLabel(activity.visibilityCode) },
    { label: '保险', value: activity.requiresInsurance ? '要求有效保险' : '不要求' },
            {label:'性别限制',value:labelOf(GENDER_REQUIREMENT,activity.genderRequirementCode ?? 'any')},
            ...(data.gradeCodes ? [{label:'队员等级限制',value:gradeLabel(data.gradeCodes)}] : []),
            ...(activity.registrationDeadline ? [{label:'报名截止',value:fmtDateTime(activity.registrationDeadline)}] : []),
          ]} />
          {activity.registrationNotes && <div><p className="text-sm text-ink-2">报名说明</p>
            <p className="mt-1 whitespace-pre-line text-ink">{activity.registrationNotes}</p></div>}
        {canEdit && activity.statusCode === 'draft' && (
          <div className="flex flex-wrap gap-2">
            <ButtonLink to={`/manage/activities/${activity.id}/setup?tab=form`} variant="secondary">
              编辑报名题目
            </ButtonLink>
            <ButtonLink to={`/manage/activities/${activity.id}/setup?tab=rules`} variant="secondary">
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
        visibilityCode={activity.visibilityCode}
        open={dialog.kind === 'submit-review'}
        checking={timePolicy.isFetching}
        error={timePolicy.isError}
        revision={timePolicy.data?.revision}
        issueCodes={timePolicy.data?.issueCodes}
        contributionReview={contributionReview}
        setupPath={`${base}/setup${contributionReview === 'position-override' ? '?tab=policy' : ''}`}
        busy={busy}
        awaitingReceipt={recovery !== null}
        onConfirm={() => void submitFirstReview()}
        onClose={close}
      />
      <ConfirmDialog
        open={dialog.kind === 'withdraw-review'}
        title="撤回审核"
        description="撤回后审核请求作废。草稿可继续修改；已发布的活动不会被改动。"
        confirmLabel="确认撤回审核"
        loading={busy}
        onConfirm={() => void perform({ kind: 'withdraw-review' }).then((ok) => ok && close())}
        onCancel={close}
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

      <Sheet
        open={dialog.kind === 'edit'}
        onClose={close}
        title="编辑基本信息"
        description={
          activity.statusCode === 'published' ? '这里只保存活动说明' : '修改后立即保存到草稿'
        }
      >
        {dialog.kind === 'edit' && (
          <EditForm
            detail={data}
            busy={busy}
            error={command.error}
            onCancel={close}
            onSubmit={(patch) => perform({ kind: 'edit', patch })}
          />
        )}
      </Sheet>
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
        open={dialog.kind === 'add-collaborator'}
        onClose={close}
        title="添加协办"
        description="协办人可以帮助管理报名或考勤"
      >
        {dialog.kind === 'add-collaborator' && (
          <AddCollaboratorForm
            activityId={activityId}
            busy={busy}
            onCancel={close}
            onSubmit={(value) => perform({ kind: 'add-collaborator', ...value })}
          />
        )}
      </Sheet>
      <Sheet
        open={dialog.kind === 'transfer-owner'}
        onClose={close}
        title="移交负责人"
        description="移交后由新负责人管理这个活动"
      >
        {dialog.kind === 'transfer-owner' && (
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
        open={dialog.kind === 'transfer-initiator'}
        onClose={close}
        title="移交发起人"
        description={data.publishReview.emergencyDraft ? '移交后由新发起人继续完善应急草稿，仍不能发布' : '移交后由新发起人继续完善草稿，由本组织有发布权限的人发布'}
      >
        {dialog.kind === 'transfer-initiator' && (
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
