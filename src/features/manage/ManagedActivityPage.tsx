import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowRightLeft, Pencil, Trash2, UserPlus } from 'lucide-react';
import { api } from '@/api/client';
import type {
  AppActivityEndingNoticeDto,
  AppManagedActivityDetailDto,
  UpdateAppManagedActivityDto,
} from '@/api/generated/app/types';
import { useMe } from '@/auth/session';
import { fmtRange, fmtRelative, fromDateTimeLocal, toDateTimeLocal } from '@/lib/format';
import { useDebouncedValue, useNow } from '@/lib/hooks';
import {
  ACTIVITY_STATUS,
  ACTIVITY_TYPE,
  ACTIVITY_TYPE_PARENT,
  ACTIVITY_TYPE_PARENT_OF,
  ALLOCATION_MODE,
  CLOSURE_STATUS,
  REGISTRATION_MODE,
  VISIBILITY,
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
  HeroFigure,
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
  Stat,
  StatusBadge,
  Switch,
  Tag,
  Textarea,
  TopBar,
  toast,
} from '@/ui';
import { PhaseBadge } from '@/features/activities/components/ActivityCard';
import {
  useCollaboratorOptions,
  useCommandKey,
  useEndingWorkbench,
  useInvalidateManaged,
  useManagedActivity,
  useOrganizationOptions,
  useRegistrationCount,
  useResponsibilities,
  useSessionCount,
} from './api';
import { useTimePolicySelection } from './setup-api';
import { TimePolicyPublishWarning } from './TimePolicyPublishWarning';

type Detail = AppManagedActivityDetailDto;

/** 固定入口文案（AGENTS §7）；顺序即管理流程顺序。 */
const SUB_PAGES = [
  { label: '活动设置', path: 'setup' },
  { label: '报名与审核', path: 'registrations' },
  { label: '访客与邀请', path: 'guests' },
  { label: '分配', path: 'allocation' },
  { label: '现场作业', path: 'onsite' },
  { label: '活动结算', path: 'settlement' },
  { label: '分类时长结算', path: 'time-settlement' },
  { label: '时长更正', path: 'time-corrections' },
  { label: '成果', path: 'outcomes' },
] as const;

const REVIEW_STATUS: Record<string, string> = {
  pending: '待审核',
  approved: '已通过',
  returned: '已退回',
  withdrawn: '已撤回',
  cancelled: '已取消',
};

const NOTICE: Record<AppActivityEndingNoticeDto['code'], { text: string; path: string }> = {
  metric_selection_unconfigured: { text: '还没有配置成果指标', path: 'outcomes' },
  formal_outcome_missing: { text: '必须填报的成果还没有正式确认', path: 'outcomes' },
  initial_draft_pending: { text: '成果草稿还没有确认', path: 'outcomes' },
  correction_pending: { text: '成果更正草稿还没有确认', path: 'outcomes' },
};

const ATTENDANCE_CLOSURE = [
  'waiting-attendance-declaration',
  'attendance-first-review',
  'attendance-returned',
  'attendance-final-review',
];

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

type Action =
  | { kind: 'submit-review' }
  | { kind: 'withdraw-review' }
  | { kind: 'direct-publish' }
  | { kind: 'change-review'; description: string }
  | { kind: 'cancel'; reason: string }
  | { kind: 'terminate'; reason: string }
  | { kind: 'archive'; reason: string }
  | { kind: 'unarchive'; reason: string }
  | { kind: 'delete' }
  | { kind: 'edit'; patch: UpdateAppManagedActivityDto }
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

interface CountQuery {
  data?: number;
  isPending: boolean;
}

/** 数字位：加载中占位，读不到时显示「—」，不显示 0 冒充真实数据。 */
function CountValue({ query }: { query: CountQuery }) {
  if (query.isPending) return <Skeleton className="h-7 w-12" />;
  return <>{query.data ?? '—'}</>;
}

function activityTypeGroups() {
  return Object.keys(ACTIVITY_TYPE_PARENT).map((parent) => ({
    parent,
    label: labelOf(ACTIVITY_TYPE_PARENT, parent),
    codes: Object.keys(ACTIVITY_TYPE).filter((code) => ACTIVITY_TYPE_PARENT_OF[code] === parent),
  }));
}

function memberLine(member: { label: string; memberNo: string } | undefined): string {
  return member ? `${member.label}（${member.memberNo}）` : '未指定';
}

// ───────────────────────── 概览 ─────────────────────────

function OverviewCard({
  detail,
  registrations,
  passed,
  sessions,
}: {
  detail: Detail;
  registrations: CountQuery;
  passed: CountQuery;
  sessions: CountQuery;
}) {
  const { activity, closure, counts } = detail;
  return (
    <Card className="space-y-4">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusBadge tone={toneOf(ACTIVITY_STATUS, activity.statusCode)}>
          {labelOf(ACTIVITY_STATUS, activity.statusCode)}
        </StatusBadge>
        <PhaseBadge startAt={activity.startAt} endAt={activity.endAt} />
        {/* 收尾状态与活动状态同名时不重复展示（例如都叫「已发布」）。 */}
        {closure.status !== String(activity.statusCode) && (
          <StatusBadge tone={toneOf(CLOSURE_STATUS, closure.status)}>
            {labelOf(CLOSURE_STATUS, closure.status)}
          </StatusBadge>
        )}
      </div>
      <HeroFigure
        label="已通过报名"
        value={<CountValue query={passed} />}
        unit="人"
        caption={closure.nextAction ?? '暂无待办'}
      />
      <div className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-hairline pt-3">
        <Stat label="报名数" value={<CountValue query={registrations} />} unit="人" />
        <Stat label="待审报名" value={counts.pendingRegistrations} unit="人" />
        <Stat label="候补" value={counts.waitlistedRegistrations} unit="人" />
        <Stat label="场次" value={<CountValue query={sessions} />} unit="个" />
      </div>
    </Card>
  );
}

// ───────────────────────── 下一步 ─────────────────────────

function LifecycleCard({
  detail,
  meId,
  ownerMemberId,
  now,
  busy,
  onOpen,
  onClone,
  onDirectPublish,
}: {
  detail: Detail;
  meId: string;
  ownerMemberId: string | undefined;
  now: Date;
  busy: boolean;
  onOpen: (dialog: DialogState) => void;
  onClone: () => void;
  onDirectPublish: () => void;
}) {
  const { activity, closure, publishReview } = detail;
  const status = activity.statusCode;
  const reviewPending = publishReview.status === 'pending';
  const isInitiator = !!detail.initiator && detail.initiator.id === meId;
  const isOwner = ownerMemberId === meId;
  const started = Date.parse(activity.startAt) <= now.getTime();
  const ended = Date.parse(activity.endAt) < now.getTime();
  const settlementDue = status === 'published' && ended && closure.status !== 'closed';
  const reviewDue = status === 'published' && detail.counts.pendingRegistrations > 0;
  // 「下一步」说的是哪件事，主按钮就是哪件事：先结算，再审核报名，其余才是提交变更审核。
  const primaryStep = settlementDue ? 'settlement' : reviewDue ? 'registrations' : 'review';
  const canClone = status === 'draft' ? isInitiator : isOwner;
  const reviewText =
    publishReview.status && publishReview.requestType
      ? `${publishReview.requestType === 'initial' ? '发布审核' : '变更审核'}：${REVIEW_STATUS[publishReview.status] ?? publishReview.status}`
      : null;

  return (
    <Card className="space-y-3">
      <CardHeader title="下一步" subtitle={closure.nextAction ?? '这个活动现在没有需要你处理的事'} />
      {reviewText && (
        <div className="rounded-control bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
          <p className="text-ink">{reviewText}</p>
          {publishReview.reviewNote && <p className="mt-1">审核意见：{publishReview.reviewNote}</p>}
        </div>
      )}

      {status === 'draft' && !isInitiator && (
        <p className="text-sm text-ink-2">
          草稿由发起人推进；发起人提交发布审核后，你可以在「报名与审核」里处理报名。
        </p>
      )}
      {status !== 'draft' && !isOwner && !isInitiator && (
        <p className="text-sm text-ink-2">你是协办人：可以进入下面的报名、分配与现场作业页面。</p>
      )}

      <div className="flex flex-wrap gap-2">
        {status === 'draft' && isInitiator && !reviewPending && (
          <Button onClick={() => onOpen({ kind: 'submit-review' })} disabled={busy}>
            提交发布审核
          </Button>
        )}
        {status === 'draft' && isInitiator && reviewPending && (
          <Button variant="secondary" onClick={() => onOpen({ kind: 'withdraw-review' })} disabled={busy}>
            撤回审核
          </Button>
        )}
        {status === 'draft' && isInitiator && publishReview.canDirectPublish && (
          <Button variant="secondary" onClick={onDirectPublish} disabled={busy}>
            直接发布
          </Button>
        )}

        {settlementDue && (
          <ButtonLink
            to={`/manage/activities/${activity.id}/settlement`}
            variant={isOwner && primaryStep === 'settlement' ? 'primary' : 'secondary'}
          >
            处理活动结算
          </ButtonLink>
        )}
        {reviewDue && (
          <ButtonLink
            to={`/manage/activities/${activity.id}/registrations`}
            variant={primaryStep === 'registrations' ? 'primary' : 'secondary'}
          >
            审核报名
          </ButtonLink>
        )}
        {status === 'published' && isOwner && !reviewPending && (
          <Button
            variant={primaryStep === 'review' ? 'primary' : 'secondary'}
            onClick={() => onOpen({ kind: 'change-review' })}
            disabled={busy}
          >
            提交变更审核
          </Button>
        )}
        {status === 'published' && isOwner && reviewPending && (
          <Button variant="secondary" onClick={() => onOpen({ kind: 'withdraw-review' })} disabled={busy}>
            撤回变更审核
          </Button>
        )}

        {isOwner &&
          (status === 'published' || status === 'completed' || status === 'terminated') &&
          closure.status === 'closed' && (
            <Button variant="secondary" onClick={() => onOpen({ kind: 'archive' })} disabled={busy}>
              归档
            </Button>
          )}
        {status === 'archived' && (isOwner || isInitiator) && (
          <Button variant="secondary" onClick={() => onOpen({ kind: 'unarchive' })} disabled={busy}>
            反归档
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

      {isOwner &&
        ['published', 'completed', 'terminated'].includes(status) &&
        closure.status !== 'closed' && (
          <p className="text-sm text-ink-2">结算闭环并过归档等待期后才能归档。</p>
        )}
      {status === 'cancelled' && (
        <p className="text-sm text-ink-2">已取消的活动不能归档；需要复用配置时可以克隆为新草稿。</p>
      )}
    </Card>
  );
}

// ───────────────────────── 基本信息 ─────────────────────────

function BasicInfoCard({
  detail,
  organizationName,
  duty,
  canEdit,
  editHint,
  onEdit,
}: {
  detail: Detail;
  organizationName?: string;
  duty: string;
  canEdit: boolean;
  editHint?: string;
  onEdit: () => void;
}) {
  const { activity } = detail;
  const items = [
    { label: '时间', value: fmtRange(activity.startAt, activity.endAt) },
    { label: '地点', value: activity.location },
    { label: '类型', value: labelOf(ACTIVITY_TYPE, activity.activityTypeCode) },
    { label: '分配方式', value: labelOf(ALLOCATION_MODE, activity.allocationModeCode) },
    { label: '名额', value: activity.capacity ? `${activity.capacity} 人` : '不限' },
    { label: '报名方式', value: labelOf(REGISTRATION_MODE, activity.registrationModeCode) },
    { label: '可见范围', value: labelOf(VISIBILITY, activity.visibilityCode) },
    { label: '公开报名', value: activity.isPublicRegistration ? '是' : '否' },
    { label: '保险', value: activity.requiresInsurance ? '要求有效保险' : '不要求' },
    ...(organizationName ? [{ label: '组织', value: organizationName }] : []),
    { label: '发起人', value: memberLine(detail.initiator) },
    { label: '负责人', value: memberLine(detail.owner) },
    { label: '我的职责', value: duty },
    { label: '最近更新', value: fmtRelative(activity.updatedAt) },
  ];
  return (
    <Card className="space-y-3">
      <CardHeader
        title="基本信息"
        subtitle={editHint}
        action={
          canEdit ? (
            <Button variant="secondary" size="sm" icon={<Pencil size={15} />} onClick={onEdit}>
              编辑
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
  onCancel,
  onSubmit,
}: {
  detail: Detail;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (patch: UpdateAppManagedActivityDto) => Promise<boolean>;
}) {
  const { activity } = detail;
  const published = activity.statusCode === 'published';
  const [title, setTitle] = useState(activity.title);
  const [activityTypeCode, setActivityTypeCode] = useState(activity.activityTypeCode);
  const [allocationModeCode, setAllocationModeCode] = useState(activity.allocationModeCode);
  const [startAt, setStartAt] = useState(toDateTimeLocal(activity.startAt));
  const [endAt, setEndAt] = useState(toDateTimeLocal(activity.endAt));
  const [location, setLocation] = useState(activity.location);
  const [capacity, setCapacity] = useState(activity.capacity ? String(activity.capacity) : '');
  const [description, setDescription] = useState(activity.description ?? '');
  const [registrationModeCode, setRegistrationModeCode] = useState(
    activity.registrationModeCode ?? 'open_apply',
  );
  const [visibilityCode, setVisibilityCode] = useState(activity.visibilityCode ?? 'internal');
  const [isPublicRegistration, setIsPublicRegistration] = useState(activity.isPublicRegistration);
  const [requiresInsurance, setRequiresInsurance] = useState(activity.requiresInsurance);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const submit = async () => {
    const found: Record<string, string> = {};
    if (!title.trim()) found.title = '请填写活动标题';
    if (!location.trim()) found.location = '请填写活动地点';
    const start = Date.parse(fromDateTimeLocal(startAt));
    const end = Date.parse(fromDateTimeLocal(endAt));
    if (Number.isNaN(start) || Number.isNaN(end)) found.time = '请选择起止时间';
    else if (start >= end) found.time = '结束时间必须晚于开始时间';
    if (capacity && (!Number.isInteger(Number(capacity)) || Number(capacity) < 1))
      found.capacity = '名额必须是大于 0 的整数';
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const patch: UpdateAppManagedActivityDto = { description: description.trim() };
    if (!published) {
      patch.title = title.trim();
      patch.activityTypeCode = activityTypeCode;
      patch.allocationModeCode = allocationModeCode;
      patch.startAt = fromDateTimeLocal(startAt);
      patch.endAt = fromDateTimeLocal(endAt);
      patch.location = location.trim();
      patch.capacity = capacity ? Number(capacity) : null;
      patch.registrationModeCode = registrationModeCode;
      patch.visibilityCode = visibilityCode;
      patch.isPublicRegistration = isPublicRegistration;
      patch.requiresInsurance = requiresInsurance;
    }
    if (await onSubmit(patch)) onCancel();
  };

  return (
    <>
      <div className="space-y-4">
        {published && (
          <p className="rounded-control bg-surface-2 px-3 py-2.5 text-sm text-ink-2">
            已发布的活动只能直接改活动说明；时间、地点、名额等改动需要负责人提交变更审核。
          </p>
        )}
        <Field label="活动说明" htmlFor="edit-description" hint="队员在活动详情里看到的内容">
          <Textarea
            id="edit-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="集合安排、装备要求、注意事项"
          />
        </Field>
        {!published && (
          <>
            <Field label="活动标题" required htmlFor="edit-title" error={errors.title}>
              <Input
                id="edit-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                invalid={!!errors.title}
                maxLength={200}
              />
            </Field>
            <Field label="活动类型" htmlFor="edit-type">
              <Select
                id="edit-type"
                value={activityTypeCode}
                onChange={(event) => setActivityTypeCode(event.target.value)}
              >
                {activityTypeGroups().map((group) => (
                  <optgroup key={group.parent} label={group.label}>
                    {group.codes.map((code) => (
                      <option key={code} value={code}>
                        {labelOf(ACTIVITY_TYPE, code)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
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
            <Field label="活动地点" required htmlFor="edit-location" error={errors.location}>
              <Input
                id="edit-location"
                value={location}
                onChange={(event) => setLocation(event.target.value)}
                invalid={!!errors.location}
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
              <Field label="分配方式" htmlFor="edit-allocation">
                <Select
                  id="edit-allocation"
                  value={allocationModeCode}
                  onChange={(event) =>
                    setAllocationModeCode(
                      event.target.value as NonNullable<UpdateAppManagedActivityDto['allocationModeCode']>,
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
                    event.target.value as NonNullable<UpdateAppManagedActivityDto['registrationModeCode']>,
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
            <Field label="可见范围" htmlFor="edit-visibility">
              <Select
                id="edit-visibility"
                value={visibilityCode}
                onChange={(event) =>
                  setVisibilityCode(
                    event.target.value as NonNullable<UpdateAppManagedActivityDto['visibilityCode']>,
                  )
                }
              >
                <option value="internal">内部</option>
                <option value="invitation">邀请制</option>
              </Select>
            </Field>
            <Switch
              checked={isPublicRegistration}
              onChange={setIsPublicRegistration}
              label="公开报名"
              description="关闭后队员不能自助报名，只能由负责人录入"
            />
            <Switch
              checked={requiresInsurance}
              onChange={setRequiresInsurance}
              label="要求有效保险"
              description="报名时会校验保险是否覆盖活动日期"
            />
          </>
        )}
      </div>
      <div className="mt-5 flex gap-2">
        <Button variant="secondary" block onClick={onCancel} disabled={busy}>
          取消
        </Button>
        <Button block onClick={() => void submit()} loading={busy}>
          保存
        </Button>
      </div>
    </>
  );
}

// ───────────────────────── 变更审核 ─────────────────────────

function ChangeReviewForm({
  detail,
  busy,
  onCancel,
  onSubmit,
}: {
  detail: Detail;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (description: string) => Promise<boolean>;
}) {
  const [description, setDescription] = useState(detail.activity.description ?? '');
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!confirmed) {
      setError('请先勾选确认');
      return;
    }
    setError(null);
    if (await onSubmit(description.trim())) onCancel();
  };
  return (
    <>
      <div className="space-y-4">
        <p className="text-sm text-ink-2">变更审核批准前，活动保持原样；批准后才会应用新的活动说明。</p>
        <Field label="变更后的活动说明" htmlFor="change-description" error={error}>
          <Textarea
            id="change-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            invalid={!!error}
          />
        </Field>
        <Checkbox
          checked={confirmed}
          onChange={setConfirmed}
          label="我确认提交变更审核"
          description="审核期间不能再提交新的变更"
        />
      </div>
      <div className="mt-5 flex gap-2">
        <Button variant="secondary" block onClick={onCancel} disabled={busy}>
          取消
        </Button>
        <Button block onClick={() => void submit()} loading={busy}>
          提交审核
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
  value,
  onChange,
}: {
  activityId: string;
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
        <p className="text-sm text-ink-2">读不到候选名单：只有活动负责人可以查询可协办人员。</p>
      ) : options.data.length === 0 ? (
        <EmptyState
          title="没有符合条件的队员"
          description="候选人须为本活动报名通过者或活动组织成员，且尚未承担责任。"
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
            description="现场签到签退、补录与更正"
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
  const [retain, setRetain] = useState(true);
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
        <CandidatePicker activityId={activityId} value={memberId} onChange={setMemberId} />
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

function ResponsibilitiesCard({
  responsibilities,
  meId,
  status,
  reviewPending,
  canSeeCandidates,
  onOpen,
}: {
  responsibilities: ReturnType<typeof useResponsibilities>;
  meId: string;
  status: string;
  reviewPending: boolean;
  canSeeCandidates: boolean;
  onOpen: (dialog: DialogState) => void;
}) {
  const data = responsibilities.data;
  const isInitiator = !!data?.initiator && data.initiator.id === meId;
  const isOwner = data?.owner?.memberId === meId;
  const canTransferInitiator = isInitiator && status === 'draft' && !reviewPending && canSeeCandidates;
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
              subtitle={`发起人${data.initiator ? ` · ${data.initiator.memberNo}` : ''}`}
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
              title={data.owner?.member.label ?? '未指定'}
              subtitle={`负责人${data.owner ? ` · ${data.owner.member.memberNo}` : ''}`}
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
          {data.collaborators.length === 0 && (
            <p className="text-sm text-ink-2">还没有协办人；负责人可以添加协办人来分担报名与考勤。</p>
          )}
          {data.legacyUnassigned && <p className="text-sm text-ink-2">这是历史活动，尚未指定负责人。</p>}
          {isInitiator && status === 'draft' && !reviewPending && !canSeeCandidates && (
            <p className="text-sm text-ink-2">移交发起人需要先由负责人指定候选名单。</p>
          )}
        </>
      )}
    </Card>
  );
}

// ───────────────────────── 封面与相册 ─────────────────────────

function MediaCard({
  detail,
  canManage,
  onOpen,
}: {
  detail: Detail;
  canManage: boolean;
  onOpen: (dialog: DialogState) => void;
}) {
  const { coverImageUrl, galleryImageUrls } = detail.activity;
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
      {canManage && (coverImageUrl || galleryImageUrls.length > 0) && (
        <div className="flex flex-wrap gap-2">
          {coverImageUrl && (
            <Button
              variant="ghost"
              size="sm"
              icon={<Trash2 size={15} />}
              onClick={() => onOpen({ kind: 'clear-cover' })}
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
      <p className="text-sm text-ink-2">App 端没有图片上传入口，需要更换图片时请在管理后台操作。</p>
    </Card>
  );
}

// ───────────────────────── 收尾工作台 ─────────────────────────

type StepState = 'done' | 'doing' | 'todo';

const STEP_TONE: Record<StepState, 'ok' | 'warn' | 'neutral'> = {
  done: 'ok',
  doing: 'warn',
  todo: 'neutral',
};
const STEP_LABEL: Record<StepState, string> = { done: '已完成', doing: '进行中', todo: '未开始' };

function WorkbenchCard({
  activityId,
  detail,
  workbench,
  canView,
  canArchive,
  onArchive,
}: {
  activityId: string;
  detail: Detail;
  workbench: ReturnType<typeof useEndingWorkbench>;
  canView: boolean;
  canArchive: boolean;
  onArchive: () => void;
}) {
  const { activity, closure } = detail;
  const status = activity.statusCode;
  const base = `/manage/activities/${activityId}`;
  const closed = closure.status === 'closed';
  const data = workbench.data;

  const settlement: { state: StepState; note: string } =
    status === 'cancelled'
      ? { state: 'todo', note: '活动已取消' }
      : status === 'draft'
        ? { state: 'todo', note: '活动发布后再开始' }
        : closed || status === 'archived'
          ? { state: 'done', note: '结算已闭环' }
          : ATTENDANCE_CLOSURE.includes(closure.status)
            ? { state: 'doing', note: labelOf(CLOSURE_STATUS, closure.status) }
            : { state: 'todo', note: '活动结束后处理考勤与结算' };

  const timeSettlement: { state: StepState; note: string } =
    closed || status === 'archived'
      ? { state: 'done', note: '时长已结算' }
      : { state: 'todo', note: '活动结算闭环后进行' };

  const outcome: { state: StepState; note: string } = !data
    ? { state: 'todo', note: '—' }
    : data.metricRequirementCode === 'not_required'
      ? { state: 'done', note: '无需填报成果' }
      : data.metricRequirementCode === 'unconfigured'
        ? { state: 'doing', note: '还没有配置成果指标' }
        : data.pendingDraft
          ? { state: 'doing', note: `${data.pendingDraft.kind === 'correction' ? '更正' : '成果'}草稿待确认` }
          : data.currentConfirmed
            ? {
                state: 'done',
                note: `已确认第 ${data.currentConfirmed.revision} 版，共 ${data.currentConfirmed.valueCount} 项`,
              }
            : { state: 'doing', note: '必须填报的成果还没有确认' };

  const archive: { state: StepState; note: string } =
    status === 'archived'
      ? { state: 'done', note: '已归档' }
      : status === 'cancelled'
        ? { state: 'todo', note: '已取消的活动不能归档' }
        : status === 'draft'
          ? { state: 'todo', note: '长期未处理的草稿才可归档' }
          : closed
            ? { state: 'todo', note: canArchive ? '已闭环，可以归档' : '归档等待期结束后由负责人归档' }
            : { state: 'todo', note: '结算闭环并过归档等待期后可归档' };

  const steps = [
    { label: '活动结算', to: `${base}/settlement`, ...settlement },
    { label: '分类时长结算', to: `${base}/time-settlement`, ...timeSettlement },
    { label: '成果', to: `${base}/outcomes`, ...outcome },
  ];

  return (
    <Card className="space-y-3">
      <CardHeader title="收尾工作台" subtitle="结算、时长、成果与归档的进度" />
      {!canView ? (
        <p className="text-sm text-ink-2">
          {status === 'draft' ? '收尾工作台在草稿阶段只对发起人开放。' : '收尾工作台只对活动负责人开放。'}
        </p>
      ) : workbench.isPending ? (
        <SkeletonList rows={4} />
      ) : workbench.isError ? (
        <ErrorState
          title="读不到收尾工作台"
          error={workbench.error}
          onRetry={() => void workbench.refetch()}
          className="py-6"
        />
      ) : (
        <>
          <List>
            {steps.map((step) => (
              <ListRow
                key={step.label}
                title={step.label}
                subtitle={step.note}
                to={step.to}
                meta={<StatusBadge tone={STEP_TONE[step.state]}>{STEP_LABEL[step.state]}</StatusBadge>}
              />
            ))}
            <ListRow
              title="归档"
              subtitle={archive.note}
              onClick={canArchive ? onArchive : undefined}
              disabled={!canArchive}
              meta={<StatusBadge tone={STEP_TONE[archive.state]}>{STEP_LABEL[archive.state]}</StatusBadge>}
            />
          </List>
          {data && data.notices.length > 0 && (
            <ul className="space-y-1.5">
              {data.notices.map((notice) => (
                <li key={notice.code}>
                  <Link
                    to={`${base}/${NOTICE[notice.code].path}`}
                    className="text-sm text-warn-ink underline underline-offset-2"
                  >
                    {NOTICE[notice.code].text}，去处理
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

// ───────────────────────── 页面 ─────────────────────────

export default function ManagedActivityPage() {
  const { activityId } = useParams<{ activityId: string }>();
  const navigate = useNavigate();
  const me = useMe();
  const meId = asText(me?.memberId) ?? '';
  const now = useNow(60_000);
  const [dialog, setDialog] = useState<DialogState>({ kind: 'none' });
  const commandKey = useCommandKey();
  const invalidate = useInvalidateManaged();

  const detail = useManagedActivity(activityId);
  const responsibilities = useResponsibilities(activityId);
  const workbench = useEndingWorkbench(activityId, !!detail.data);
  const organizations = useOrganizationOptions();
  const registrations = useRegistrationCount(activityId);
  const passed = useRegistrationCount(activityId, 'pass');
  const sessions = useSessionCount(activityId);
  const timePolicy = useTimePolicySelection(dialog.kind === 'submit-review' ? activityId : undefined);

  const command = useAppMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => void invalidate(),
  });
  const busy = command.isPending;
  const close = () => setDialog({ kind: 'none' });

  const run = async (action: () => Promise<unknown>, success: string): Promise<boolean> => {
    try {
      await command.mutateAsync(action);
      toast.success(success);
      return true;
    } catch {
      // useAppMutation 已经弹出服务端消息。
      return false;
    }
  };

  const perform = async (action: Action): Promise<boolean> => {
    const id = activityId;
    if (!id) return false;
    switch (action.kind) {
      case 'submit-review': {
        const operationKey = commandKey.next(`submit-review:${id}`);
        const ok = await run(
          () =>
            api.app.AppManagedActivitiesControllerCreatePublishReview(id, {
              operationKey,
              confirmation: true,
            }),
          '已提交发布审核',
        );
        if (ok) commandKey.reset();
        return ok;
      }
      case 'withdraw-review':
        return run(() => api.app.AppManagedActivitiesControllerWithdrawPublishReview(id), '已撤回审核');
      case 'direct-publish':
        return run(() => api.app.AppManagedActivitiesControllerDirectPublish(id), '已提交发布审核');
      case 'change-review': {
        const operationKey = commandKey.next(`change-review:${id}:${action.description}`);
        const ok = await run(
          () =>
            api.app.AppManagedActivitiesControllerCreateChangeReview(id, {
              operationKey,
              confirmation: true,
              activityPatch: { description: action.description },
              sessions: { create: [], update: [], cancel: [] },
              positions: { create: [], update: [], cancel: [] },
            }),
          '已提交变更审核',
        );
        if (ok) commandKey.reset();
        return ok;
      }
      case 'cancel': {
        const operationKey = commandKey.next(`cancel:${id}:${action.reason}`);
        const ok = await run(
          () =>
            api.app.AppManagedActivitiesControllerCancel(id, {
              reason: action.reason,
              strongConfirmed: true,
              operationKey,
            }),
          '活动已取消',
        );
        if (ok) commandKey.reset();
        return ok;
      }
      case 'terminate': {
        const operationKey = commandKey.next(`terminate:${id}:${action.reason}`);
        const ok = await run(
          () => api.app.AppManagedActivitiesControllerTerminate(id, { reason: action.reason, operationKey }),
          '活动已终止',
        );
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
    await run(async () => {
      const result = await api.app.AppManagedActivitiesControllerClone(activityId, {});
      navigate(`/manage/activities/${result.data.activityId}`);
    }, '已克隆为新草稿');
  };

  if (!activityId) {
    return (
      <div>
        <TopBar title="活动详情" back="/manage" />
        <div className="px-4 pt-4">
          <EmptyState title="没有指定活动" description="从活动管理列表进入一个活动。" />
        </div>
      </div>
    );
  }

  if (detail.isPending) {
    return (
      <div>
        <TopBar title="活动详情" back="/manage" />
        <div className="space-y-4 px-4 pt-4">
          <Skeleton className="h-44 rounded-card" />
          <SkeletonList rows={4} />
          <SkeletonList rows={3} />
        </div>
      </div>
    );
  }

  if (detail.isError || !detail.data) {
    return (
      <div>
        <TopBar title="活动详情" back="/manage" />
        <div className="px-4 pt-4">
          <ErrorState
            title="读不到这个活动"
            description="活动可能已被删除，或者你不是它的发起人、负责人或协办人。"
            error={detail.error}
            onRetry={() => void detail.refetch()}
          />
        </div>
      </div>
    );
  }

  const data = detail.data;
  const activity = data.activity;
  const ownerMemberId = responsibilities.data?.owner?.memberId ?? data.owner?.id;
  const isInitiator = !!data.initiator && data.initiator.id === meId;
  const isOwner = ownerMemberId === meId;
  const reviewPending = data.publishReview.status === 'pending';
  const editable = activity.statusCode === 'draft' || activity.statusCode === 'published';
  const canEdit = isInitiator && editable && !(activity.statusCode === 'draft' && reviewPending);
  const editHint = !isInitiator
    ? undefined
    : activity.statusCode === 'draft' && reviewPending
      ? '审核中，撤回审核后才能修改'
      : activity.statusCode === 'published'
        ? '已发布：只能直接改活动说明'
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
  const canSeeCandidates = !!responsibilities.data?.owner && responsibilities.data.owner.memberId === meId;
  const canViewWorkbench = activity.statusCode === 'draft' ? isInitiator : isOwner;
  const canArchive =
    isOwner &&
    data.closure.status === 'closed' &&
    ['published', 'completed', 'terminated'].includes(activity.statusCode);
  const base = `/manage/activities/${activityId}`;

  return (
    <div className="pb-8">
      <TopBar title={activity.title} back="/manage" />
      <div className="space-y-4 px-4 pt-4">
        <OverviewCard detail={data} registrations={registrations} passed={passed} sessions={sessions} />

        <LifecycleCard
          detail={data}
          meId={meId}
          ownerMemberId={ownerMemberId}
          now={now}
          busy={busy}
          onOpen={setDialog}
          onClone={() => void clone()}
          onDirectPublish={() => void perform({ kind: 'direct-publish' })}
        />

        <BasicInfoCard
          detail={data}
          organizationName={organizationName}
          duty={duty}
          canEdit={canEdit}
          editHint={editHint}
          onEdit={() => setDialog({ kind: 'edit' })}
        />

        <ResponsibilitiesCard
          responsibilities={responsibilities}
          meId={meId}
          status={activity.statusCode}
          reviewPending={reviewPending}
          canSeeCandidates={canSeeCandidates}
          onOpen={setDialog}
        />

        <MediaCard detail={data} canManage={isInitiator && editable} onOpen={setDialog} />

        <WorkbenchCard
          activityId={activityId}
          detail={data}
          workbench={workbench}
          canView={canViewWorkbench}
          canArchive={canArchive}
          onArchive={() => setDialog({ kind: 'archive' })}
        />

        <section className="space-y-2">
          <h2 className="px-1 text-lg font-semibold tracking-tight text-ink">活动管理</h2>
          <List>
            {SUB_PAGES.map((page) => (
              <ListRow key={page.path} title={page.label} to={`${base}/${page.path}`} />
            ))}
          </List>
        </section>
      </div>

      <ConfirmDialog
        open={dialog.kind === 'submit-review'}
        title="提交发布审核"
        description={
          <span className="space-y-2">
            <span className="block">提交后活动进入待审核，审核期间不能再修改活动信息；审核通过后活动才会公开。</span>
            <TimePolicyPublishWarning
              checking={timePolicy.isFetching}
              error={timePolicy.isError}
              revision={timePolicy.data?.revision}
              setupPath={`${base}/setup`}
              onClose={close}
            />
          </span>
        }
        confirmLabel="确认提交审核"
        loading={busy}
        onConfirm={() => void perform({ kind: 'submit-review' }).then((ok) => ok && close())}
        onCancel={close}
      />
      <ConfirmDialog
        open={dialog.kind === 'withdraw-review'}
        title="撤回审核"
        description="撤回后审核请求作废。草稿可以继续修改后再提交；已发布的活动回到原样。"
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
          activity.statusCode === 'published' ? '已发布的活动只能直接改活动说明' : '修改后立即保存到草稿'
        }
      >
        {dialog.kind === 'edit' && (
          <EditForm
            detail={data}
            busy={busy}
            onCancel={close}
            onSubmit={(patch) => perform({ kind: 'edit', patch })}
          />
        )}
      </Sheet>
      <Sheet
        open={dialog.kind === 'change-review'}
        onClose={close}
        title="提交变更审核"
        description="由审核人批准后才会应用"
      >
        {dialog.kind === 'change-review' && (
          <ChangeReviewForm
            detail={data}
            busy={busy}
            onCancel={close}
            onSubmit={(description) => perform({ kind: 'change-review', description })}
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
        description="移交后由新发起人继续完善草稿并提交审核"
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
        description="终止后活动立即结束，未结束场次的签到码作废；这个操作不能撤销。"
      >
        {dialog.kind === 'terminate' && (
          <ReasonForm
            label="终止原因"
            placeholder="例如：现场安全风险"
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
        description="归档后活动从管理列表移到「已归档」，仍可反归档恢复。"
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
        title="反归档"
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
