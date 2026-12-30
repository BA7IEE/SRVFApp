import { managementRange } from './management-task';
import { accessDenied, awaitingReview } from './managed-access';
import { useNeedsReviewCheck } from './initial-review';
import { ReviewCheckLink } from './TimePolicyPublishWarning';
import { GradeLimit } from './GradeLimit';
import { useId, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { MapPlaceField } from './MapPlaceField';
import { locationError } from '@/lib/activity-defaults';
import { MetricSelectionSection } from '@/features/outcomes/MetricSelectionSection';
import { ArrowDown, ArrowUp, Lock, Pencil, Plus, Trash2 } from 'lucide-react';
import { api } from '@/api/client';
import { IdentityChangedError } from '@/api/auth-bridge';
import { errorMessage, isApiError } from '@/api/errors';
import type {
  ActivityTemplateResolutionResponseDto,
  AppActivityContributionPolicyOptionDto,
  AppActivityContributionPolicyPointerDto,
  AppActivityContributionPolicySelectionResponseDto,
  AppActivityContributionPolicySelectionValueDto,
  AppActivityInitiationOrganizationOptionDto,
  AppActivityQualificationRuleDto,
  AppActivityQualificationRuleInputDto,
  AppActivityQualificationRuleSetDto,
  AppActivityTimePolicyOptionDto,
  AppActivityTimePolicyPointerDto,
  AppActivityTimePolicySelectionResponseDto,
  AppActivityTimePolicySelectionValueDto,
  AppManagedActivityPositionDto,
  AppManagedActivityProjectionDto,
  AppManagedActivitySessionDto,
  AppManagedActivitySessionPositionDto,
  AppManagedRegistrationFormFieldDto,
  AppManagedRegistrationFormDto,
  ManagedRegistrationFormFieldInputDto,
  ChangeReviewSessionCreateDto,
  CreateAppManagedActivitySessionDto,
  ChangeReviewSessionPositionCreateDto,
} from '@/api/generated/app/types';
import { cn } from '@/lib/cn';
import { ScheduleField } from './ScheduleField';
import { fmtDateTime, fmtRange, fromDateTimeLocal, toDateTimeLocal } from '@/lib/format';
import {
  ACTIVITY_STATUS,
  ATTENDANCE_ROLE,
  FORM_FIELD_TYPE,
  GENDER,
  GENDER_REQUIREMENT,
  MEMBER_GRADE,
  REGISTRATION_MODE,
  labelOf,
  toneOf,
  type Dict,
} from '@/lib/labels';
import { asNumber, asText } from '@/lib/nullable';
import { useAppMutation } from '@/lib/query';
import {
  Button,
  Card,
  CardHeader,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  HeroFigure,
  IconButton,
  Input,
  KeyValue,
  List,
  Radio,
  Section,
  Select,
  Sheet,
  SkeletonList,
  StatusBadge,
  Switch,
  Tag,
  Tabs,
  Textarea,
  TopBar,
} from '@/ui';
import {
  useContributionPolicyOptions,
  useContributionPolicySelection,
  useInvalidateSetup,
  useLeaderOptions,
  useOrganizationOptions,
  useQualificationRules,
  useRegistrationForm,
  useSetupActivity,
  useSetupCommandKey,
  useSetupPositions,
  useSetupSessionPositions,
  useSetupSessions,
  useTemplateResolution,
  useTimePolicyOptions,
  useTimePolicySelection,
} from './setup-api';

/**
 * 管理端·活动设置：场次与岗位、报名表单、资格条件、时长规则、贡献分规则与模板解析。
 * 写操作只对草稿开放；已发布或已有待处理审核时页面只读，并说明原因。
 */

type TabKey = 'structure' | 'form' | 'rules' | 'policy';
type Session = AppManagedActivitySessionDto;
type SessionPosition = AppManagedActivitySessionPositionDto;
type ActivityPosition = AppManagedActivityPositionDto;
type FormField = AppManagedRegistrationFormFieldDto;
type Rule = AppActivityQualificationRuleDto;
type RuleSet = AppActivityQualificationRuleSetDto;
type FieldType = FormField['typeCode'];
type Visibility = FormField['visibilityCode'];
type PurposeCode = NonNullable<FormField['governance']>['purposeCode'];
type RuleType = Rule['ruleTypeCode'];
type PolicyKind = 'time' | 'contribution';

const TAB_OPTIONS: { value: TabKey; label: string }[] = [
  { value: 'structure', label: '场次与岗位' },
  { value: 'form', label: '报名表单' },
  { value: 'rules', label: '资格条件' },
  { value: 'policy', label: '规则' },
];

const VISIBILITY_LABELS: Record<Visibility, string> = {
  self_and_registration_staff: '本人与报名工作人员',
  self_and_owner: '本人与活动负责人',
  self_only: '仅本人',
};

const PURPOSE_LABELS: Record<PurposeCode, string> = {
  transport_logistics: '交通安排',
  accommodation_logistics: '住宿安排',
  dietary_accommodation: '餐饮需求',
  equipment_clothing: '装备与服装',
  activity_specific_note: '活动相关说明',
  file_confirmation: '附件确认',
};

const RULE_TYPE_LABELS: Record<RuleType, string> = {
  grade: '队员等级限制',
  gender: '性别限制',
  organization: '所属组织',
  certificate: '证书',
  training: '培训',
  age: '年龄',
  insurance: '保险',
};

const RULE_OPERATOR_LABELS: Record<Rule['operator'], string> = {
  in: '属于',
  in_subtree: '属于组织及下级',
  has_any: '持有任意一项',
  between: '介于',
  covers_activity: '覆盖活动日期',
};

const ENFORCEMENT: Dict = {
  block: { label: '必须符合', tone: 'danger' },
  warn: { label: '提醒', tone: 'warn' },
};

const SESSION_STATUS: Dict = {
  scheduled: { label: '已排期', tone: 'navy' },
  in_progress: { label: '进行中', tone: 'brand' },
  completed: { label: '已结束', tone: 'neutral' },
  cancelled: { label: '已取消', tone: 'neutral' },
};

const RESOLUTION_SOURCE: Dict = {
  template: { label: '模板默认', tone: 'navy' },
  activity: { label: '活动设置', tone: 'ok' },
  'system-default': { label: '系统默认', tone: 'neutral' },
};

const FIELD_CODE_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;

// ───────────────────────── 小工具 ─────────────────────────

function num(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function isCount(value: string): boolean {
  const parsed = num(value);
  return parsed !== null && Number.isInteger(parsed) && parsed >= 1;
}

function textOrNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function capacityText(capacity: number | null | undefined): string {
  return capacity === null || capacity === undefined ? '不限名额' : `${capacity} 人`;
}

// 保存失败只跟随当前表单，重试或放弃修改时不影响其他操作的提示。
function SaveFeedback({ error }: { error: unknown }) {
  if (error == null || error instanceof IdentityChangedError) return null;
  return (
    <p role="alert" className="px-4 text-sm text-danger-ink">
      {errorMessage(error)}
    </p>
  );
}

function Notice({ tone = 'neutral', children }: { tone?: 'neutral' | 'warn'; children: ReactNode }) {
  return (
    <div
      className={cn(
        'flex items-start gap-2 rounded-card border border-hairline px-3.5 py-3 text-sm',
        tone === 'warn' ? 'bg-warn-tint text-warn-ink' : 'bg-surface-2 text-ink-2',
      )}
    >
      {tone === 'warn' && <Lock size={16} className="mt-0.5 shrink-0" aria-hidden />}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function DateTimeInput({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string | null;
  onChange: (iso: string | null) => void;
}) {
  return (
    <Input
      id={id}
      type="datetime-local"
      value={toDateTimeLocal(value)}
      onChange={(event) => onChange(event.target.value ? fromDateTimeLocal(event.target.value) : null)}
    />
  );
}

function SheetFooter({
  onClose,
  onSubmit,
  submitLabel,
  loading,
  disabled,
}: {
  onClose: () => void;
  onSubmit: () => void;
  submitLabel: string;
  loading: boolean;
  disabled?: boolean;
}) {
  return (
    <div className="flex gap-2">
      <Button variant="secondary" block onClick={onClose} disabled={loading}>
        取消
      </Button>
      <Button variant="primary" block onClick={onSubmit} loading={loading} disabled={disabled}>
        {submitLabel}
      </Button>
    </div>
  );
}

// ───────────────────────── 场次与岗位 ─────────────────────────

interface SessionFormState {
  code: string;
  name: string;
  startAt: string | null;
  endAt: string | null;
  locationText: string;
  locationSupplement: string;
  longitude: number | null;
  latitude: number | null;
  meetingPoint: string;
  executionPoint: string;
  evacuationPoint: string;
  capacity: string;
  preparationStartAt: string | null;
  locationRequired: boolean;
  radiusMeters: string;
  lateGraceMinutes: string;
  earlyLeaveThresholdMinutes: string;
}

function defaultSessionForm(activity: AppManagedActivityProjectionDto, wholeActivity: boolean): SessionFormState {
  const start = Date.parse(activity.startAt);
  const end = wholeActivity ? Date.parse(activity.endAt) : Math.min(Date.parse(activity.endAt), start + 3 * 60 * 60_000);
  const at = (base: number, minutes: number) => new Date(base + minutes * 60_000).toISOString();
  return {
    code: '',
    name: '',
    startAt: at(start, 0),
    endAt: at(end, 0),
    locationText: activity.location,
    locationSupplement: activity.locationSupplement ?? '',
    longitude: activity.locationLongitude ?? null,
    latitude: activity.locationLatitude ?? null,
    meetingPoint: '',
    executionPoint: '',
    evacuationPoint: '',
    capacity: '',
    preparationStartAt: null,
    locationRequired: activity.defaultLocationRequired ?? false,
    radiusMeters:
      activity.defaultCheckInRadiusMeters == null ? '' : String(activity.defaultCheckInRadiusMeters),
    lateGraceMinutes: '15',
    earlyLeaveThresholdMinutes: '15',
  };
}

function sessionFormOf(session: ChangeReviewSessionCreateDto): SessionFormState {
  return {
    code: session.code,
    name: session.name,
    startAt: session.startAt,
    endAt: session.endAt,
    locationText: session.locationText,
    locationSupplement: session.locationSupplement ?? '',
    longitude: session.longitude ?? null,
    latitude: session.latitude ?? null,
    meetingPoint: session.meetingPoint ?? '',
    executionPoint: session.executionPoint ?? '',
    evacuationPoint: session.evacuationPoint ?? '',
    capacity: session.capacity === null || session.capacity === undefined ? '' : String(session.capacity),
    preparationStartAt: session.preparationStartAt ?? null,
    locationRequired: session.locationRequired,
    radiusMeters:
      session.radiusMeters === null || session.radiusMeters === undefined ? '' : String(session.radiusMeters),
    lateGraceMinutes: String(session.lateGraceMinutes ?? 15),
    earlyLeaveThresholdMinutes: String(session.earlyLeaveThresholdMinutes ?? 15),
  };
}

function stageEditedFields<T extends object>(
  original: T | null,
  normalized: T,
  before: Partial<Record<keyof T, unknown>>,
  after: Partial<Record<keyof T, unknown>>,
): T {
  if (!original) return normalized;
  const staged = { ...normalized };
  // Compare editor inputs, but carry forward the exact stored values for untouched fields.
  for (const key of Object.keys(staged) as (keyof T)[]) {
    if (before[key] === after[key]) staged[key] = original[key];
  }
  return staged;
}

function validateSessionForm(
  form: SessionFormState,
  activity: AppManagedActivityProjectionDto,
): string | null {
  if (!form.name.trim()) return '请填写场次名称';
  if (!form.code.trim()) return '请填写场次编号';
  const issue = locationError(
    activity.isOnline,
    form.locationText,
    form.longitude !== null && form.latitude !== null
      ? { longitude: form.longitude, latitude: form.latitude }
      : null,
  );
  if (issue) return issue;
  if (!form.startAt || !form.endAt) return '请填写场次的开始与结束时间';
  if (Date.parse(form.startAt) >= Date.parse(form.endAt)) return '场次结束时间必须晚于开始时间';
  if (
    Date.parse(form.startAt) < Date.parse(activity.startAt) ||
    Date.parse(form.endAt) > Date.parse(activity.endAt)
  ) {
    return `场次时间必须在活动时间内（${fmtRange(activity.startAt, activity.endAt)}）`;
  }
  if (form.preparationStartAt && Date.parse(form.preparationStartAt) > Date.parse(form.startAt))
    return '准备开始时间不能晚于场次开始时间';
  if (form.capacity.trim() !== '' && !isCount(form.capacity)) return '容量必须是不小于 1 的整数';
  if (form.locationRequired && form.radiusMeters.trim()) {
    const radius = num(form.radiusMeters);
    if (radius === null || !Number.isInteger(radius) || radius < 50 || radius > 10000)
      return '要求定位时，签到半径须为 50–10000 米的整数';
  }
  for (const [label, value] of [
    ['迟到宽限', form.lateGraceMinutes],
    ['早退阈值', form.earlyLeaveThresholdMinutes],
  ] as const) {
    const minutes = num(value);
    if (minutes === null || !Number.isInteger(minutes) || minutes < 0 || minutes > 60)
      return `${label}须为 0–60 分钟的整数`;
  }
  return null;
}

type PositionInput = Omit<ChangeReviewSessionPositionCreateDto, 'sessionId' | 'clientRef'>;
type SessionWindow = Pick<
  Session,
  'sessionId' | 'name' | 'startAt' | 'endAt' | 'locationRequired' | 'radiusMeters'
>;

function StructureEditorFrame({
  inline,
  children,
  ...props
}: Parameters<typeof Sheet>[0] & { inline: boolean }) {
  if (!inline) return <Sheet {...props}>{children}</Sheet>;
  return (
    <div className="space-y-4">
      <h3 className="font-semibold">{props.title}</h3>
      <p className="text-sm text-ink-2">{props.description}</p>
      {children}
      {props.footer}
    </div>
  );
}

export function SessionSheet({
  activityId,
  activity,
  session,
  firstSession = false,
  firstDraft,
  onClose,
  onStage,
}: {
  activityId: string;
  activity: AppManagedActivityProjectionDto;
  session: (ChangeReviewSessionCreateDto & { sessionId: string }) | null;
  firstSession?: boolean;
  firstDraft?: {
    save: (body: CreateAppManagedActivitySessionDto) => void;
    busy: boolean;
    offline: boolean;
  };
  onClose: () => void;
  onStage?: (input: ChangeReviewSessionCreateDto) => void;
}) {
  const id = useId();
  const invalidate = useInvalidateSetup(activityId);
  const [initialForm] = useState(() =>
    session ? sessionFormOf(session) : {
      ...defaultSessionForm(activity, firstSession),
      ...(firstDraft && { code: 'S1', name: activity.title, capacity: String(activity.capacity ?? '') }),
    },
  );
  const [form, setForm] = useState(initialForm);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof SessionFormState>(key: K, value: SessionFormState[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const base = {
    name: form.name.trim(),
    startAt: form.startAt ?? '',
    endAt: form.endAt ?? '',
    locationText: form.locationText.trim(),
    locationSupplement: form.locationSupplement.trim(),
    ...(form.longitude === null || form.latitude === null
      ? {}
      : { longitude: form.longitude, latitude: form.latitude }),
    meetingPoint: textOrNull(form.meetingPoint),
    executionPoint: textOrNull(form.executionPoint),
    evacuationPoint: textOrNull(form.evacuationPoint),
    capacity: num(form.capacity),
    preparationStartAt: form.preparationStartAt,
    locationRequired: form.locationRequired,
    radiusMeters: form.locationRequired ? (num(form.radiusMeters) ?? undefined) : null,
    lateGraceMinutes: num(form.lateGraceMinutes) ?? 15,
    earlyLeaveThresholdMinutes: num(form.earlyLeaveThresholdMinutes) ?? 15,
  };

  // Initialize the legacy columns only for new sessions.
  const punchTimes = {
    checkInOpenAt: session?.checkInOpenAt ?? activity.startAt,
    checkInCloseAt: session?.checkInCloseAt ?? activity.endAt,
    checkOutOpenAt: session?.checkOutOpenAt ?? activity.startAt,
    checkOutCloseAt: session?.checkOutCloseAt ?? activity.endAt,
  };

  const mutation = useAppMutation({
    mutationFn: async () => {
      if (session)
        return (
          await api.app.AppManagedActivitiesControllerUpdateSession(activityId, session.sessionId, base)
        ).data;
      return (
        await api.app.AppManagedActivitiesControllerCreateSession(activityId, {
          ...base,
          ...punchTimes,
          code: form.code.trim(),
        })
      ).data;
    },
    showErrorToast: false,
    successMessage: session ? '场次已更新' : '场次已新增',
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });

  const submit = () => {
    const message = validateSessionForm(form, activity);
    setError(message);
    if (message) return;
    if (firstDraft) {
      firstDraft.save({ ...base, ...punchTimes, code: form.code });
      return;
    }
    if (onStage) {
      onStage(
        stageEditedFields<ChangeReviewSessionCreateDto>(
          session,
          { ...base, ...punchTimes, code: form.code.trim() },
          { ...initialForm, radiusMeters: initialForm.locationRequired ? initialForm.radiusMeters : null },
          { ...form, radiusMeters: form.locationRequired ? form.radiusMeters : null },
        ),
      );
      onClose();
    } else {
      mutation.mutate();
    }
  };

  const capacityField = (
        <Field label={firstDraft ? '名额' : '容量'} htmlFor={`${id}-capacity`} hint={firstDraft && activity.capacity != null ? undefined : '留空表示不限'}>
          <Input
            id={`${id}-capacity`}
            inputMode="numeric"
            value={form.capacity}
            onChange={(event) => set('capacity', event.target.value)}
            placeholder="不限"
          />
        </Field>
  );
  const codeField = (
    <Field
    label="场次编号"
    htmlFor={`${id}-code`}
    required
    hint={session ? '编号创建后不可修改' : '同一活动内不能重复'}
  >
    <Input
      id={`${id}-code`}
      value={form.code}
      disabled={!!session}
      onChange={(event) => set('code', event.target.value)}
      placeholder="填写场次编号"
    />
  </Field>
  );
  return (
    <StructureEditorFrame
      inline={!!onStage}
      open
      onClose={onClose}
      title={firstDraft ? '按整场安排' : session ? '编辑场次' : '新增场次'}
      description={firstDraft ? undefined : `场次时间必须在活动时间内：${fmtRange(activity.startAt, activity.endAt)}`}
      footer={
        <div className="space-y-2">
          {firstDraft?.offline && <p role="alert" className="text-sm text-warn-ink">当前离线。联网后再保存场次。</p>}
          {firstDraft && error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : !error && <SaveFeedback error={mutation.error} />}
          <SheetFooter
            onClose={onClose}
            onSubmit={submit}
            disabled={firstDraft?.offline}
            submitLabel={firstDraft ? '保存场次' : onStage ? '保存到变更申请' : session ? '保存场次修改' : '新增场次'}
            loading={firstDraft?.busy ?? mutation.isPending}
          />
        </div>
      }
    >
      <fieldset className={firstDraft ? 'min-w-0 space-y-2' : 'min-w-0 space-y-4'} disabled={firstDraft?.busy}>
        {!firstDraft && error && <Notice tone="warn">{error}</Notice>}
        <Field label="场次名称" htmlFor={`${id}-name`} required>
          <Input
            id={`${id}-name`}
            value={form.name}
            onChange={(event) => set('name', event.target.value)}
            placeholder="例如：上午演练"
          />
        </Field>
        {firstDraft ? null : session ? (
          <details className="group">
            <summary className="min-h-11 cursor-pointer py-3 text-sm text-ink-2">技术详情（仅排查用）</summary>
            {codeField}
          </details>
        ) : codeField}
        {firstSession && !session ? (
          <div className="divide-y divide-hairline">
            {(['startAt', 'endAt'] as const).map((field) => (
              <ScheduleField
                key={field}
                id={id + (field === 'startAt' ? '-start' : '-end')}
                label={field === 'startAt' ? '开始时间' : '结束时间'}
                value={toDateTimeLocal(form[field])}
                className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-center gap-x-1 space-y-0! py-1"
                change={(value) => set(field, value ? fromDateTimeLocal(value) : null)}
              />
            ))}
          </div>
        ) : <div className="grid gap-3 sm:grid-cols-2">
          <Field label="开始时间" htmlFor={`${id}-start`} required>
            <DateTimeInput
              id={`${id}-start`}
              value={form.startAt}
              onChange={(value) => set('startAt', value)}
            />
          </Field>
          <Field label="结束时间" htmlFor={`${id}-end`} required>
            <DateTimeInput id={`${id}-end`} value={form.endAt} onChange={(value) => set('endAt', value)} />
          </Field>
        </div>}

        <MapPlaceField
          compact={firstSession && !session}
          online={activity.isOnline}
          address={form.locationText}
          supplement={form.locationSupplement}
          point={
            form.longitude !== null && form.latitude !== null
              ? { longitude: form.longitude, latitude: form.latitude }
              : null
          }
          onPlace={(locationText, point, locationSupplement) =>
            setForm((current) => ({
              ...current,
              locationText,
              longitude: point?.longitude ?? null,
              latitude: point?.latitude ?? null,
              locationSupplement,
            }))
          }
          onSupplement={(value) => set('locationSupplement', value)}
        />
        {firstDraft && capacityField}
        <details className={firstDraft ? 'space-y-3 border-t border-hairline' : 'contents'} open={firstDraft ? undefined : true}>
          <summary className={firstDraft ? 'min-h-11 cursor-pointer py-3 text-sm text-ink-2' : 'hidden'}>
            集合与考勤设置
          </summary>
        <div className="grid grid-cols-1 gap-3">
          <Field label="工作人员集合点" htmlFor={`${id}-meeting`} hint="选填">
            <Input
              id={`${id}-meeting`}
              value={form.meetingPoint}
              onChange={(event) => set('meetingPoint', event.target.value)}
            />
          </Field>
          <Field label="执行点" htmlFor={`${id}-execution`} hint="选填">
            <Input
              id={`${id}-execution`}
              value={form.executionPoint}
              onChange={(event) => set('executionPoint', event.target.value)}
            />
          </Field>
          <Field label="撤离点" htmlFor={`${id}-evacuation`} hint="选填">
            <Input
              id={`${id}-evacuation`}
              value={form.evacuationPoint}
              onChange={(event) => set('evacuationPoint', event.target.value)}
            />
          </Field>
        </div>
        {!firstDraft && capacityField}

        <Field label="准备开始时间" htmlFor={`${id}-prep`} hint="选填，装备准备或集结开始，不得晚于场次开始">
          <DateTimeInput
            id={`${id}-prep`}
            value={form.preparationStartAt}
            onChange={(value) => set('preparationStartAt', value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="迟到宽限（分钟）" htmlFor={`${id}-late`} required>
            <Input
              id={`${id}-late`}
              inputMode="numeric"
              value={form.lateGraceMinutes}
              onChange={(event) => set('lateGraceMinutes', event.target.value)}
            />
          </Field>
          <Field label="早退阈值（分钟）" htmlFor={`${id}-early`} required>
            <Input
              id={`${id}-early`}
              inputMode="numeric"
              value={form.earlyLeaveThresholdMinutes}
              onChange={(event) => set('earlyLeaveThresholdMinutes', event.target.value)}
            />
          </Field>
        </div>

        {!activity.isOnline && (
          <>
            <p className="pt-1 text-sm font-medium text-ink">定位</p>
            <Switch
              checked={form.locationRequired}
              onChange={(checked) => set('locationRequired', checked)}
              label="要求定位签到"
              description="关闭后本场次不做地理围栏校验"
            />
            {form.locationRequired && (
              <Field
                label="签到半径（米）"
                htmlFor={`${id}-radius`}
                hint="留空沿用活动或系统规则，填写时为 50–10000 米"
              >
                <Input
                  id={`${id}-radius`}
                  inputMode="numeric"
                  value={form.radiusMeters}
                  onChange={(event) => set('radiusMeters', event.target.value)}
                />
              </Field>
            )}
          </>
        )}
        </details>
      </fieldset>
    </StructureEditorFrame>
  );
}

interface PositionFormState {
  code: string;
  name: string;
  attendanceRoleCode: string;
  capacity: string;
  genderRequirementCode: string;
  locationMode: 'inherit' | 'required' | 'off';
  radiusMeters: string;
  leaderMemberId: string;
  startAt: string | null;
  endAt: string | null;
  description: string;
  equipmentNotes: string;
}

const ATTENDANCE_ROLE_OPTIONS = [
  'member',
  'instructor',
  'assistant',
  'coach',
  'front_command',
  'back_command',
  'info',
];
const GENDER_OPTIONS = ['', 'male', 'female'];

function positionFormOf(
  position: PositionInput | ActivityPosition | null,
  session: SessionWindow | null,
): PositionFormState {
  const sessionLevel = session !== null;
  const level = sessionLevel ? (position as PositionInput | null) : null;
  return {
    code: level?.code ?? '',
    name: position?.name ?? '',
    attendanceRoleCode: position?.attendanceRoleCode ?? 'member',
    capacity:
      position?.capacity === null || position?.capacity === undefined ? '' : String(position.capacity),
    genderRequirementCode: position?.genderRequirementCode ?? '',
    locationMode:
      !sessionLevel || !level || level.locationRequired === null || level.locationRequired === undefined
        ? 'inherit'
        : level.locationRequired
          ? 'required'
          : 'off',
    radiusMeters:
      level?.radiusMeters === null || level?.radiusMeters === undefined ? '' : String(level.radiusMeters),
    leaderMemberId: level?.leaderMemberId ?? '',
    startAt: position?.startAt ?? null,
    endAt: position?.endAt ?? null,
    description: position?.description ?? '',
    equipmentNotes: level?.equipmentNotes ?? '',
  };
}

function validatePositionForm(
  form: PositionFormState,
  session: SessionWindow | null,
  window: { startAt: string; endAt: string },
): string | null {
  if (!form.name.trim()) return '请填写岗位名称';
  if (session && !form.code.trim()) return '请填写岗位编号';
  if (form.capacity.trim() !== '' && !isCount(form.capacity)) return '容量必须是不小于 1 的整数';
  if ((form.startAt === null) !== (form.endAt === null)) return '起止时间需要同时填写或同时留空';
  if (form.startAt && form.endAt) {
    if (Date.parse(form.startAt) >= Date.parse(form.endAt)) return '结束时间必须晚于开始时间';
    if (
      Date.parse(form.startAt) < Date.parse(window.startAt) ||
      Date.parse(form.endAt) > Date.parse(window.endAt)
    ) {
      return `岗位时间必须在${session ? '场次' : '活动'}时间内（${fmtRange(window.startAt, window.endAt)}）`;
    }
  }
  if (session && form.locationMode === 'required') {
    const radius = num(form.radiusMeters);
    if (radius === null || !Number.isInteger(radius) || radius < 50 || radius > 10000)
      return '要求定位时，签到半径须为 50–10000 米的整数';
  }
  return null;
}

export function PositionSheet({
  activityId,
  activity,
  session,
  position,
  onClose,
  onStage,
}: {
  activityId: string;
  activity: AppManagedActivityProjectionDto;
  session: SessionWindow | null;
  position: (PositionInput & { positionId: string }) | ActivityPosition | null;
  onClose: () => void;
  onStage?: (input: PositionInput) => void;
}) {
  const id = useId();
  const invalidate = useInvalidateSetup(activityId);
  const leaders = useLeaderOptions(activityId);
  const [initialForm] = useState(() => positionFormOf(position, session));
  const [form, setForm] = useState(initialForm);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof PositionFormState>(key: K, value: PositionFormState[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  const window = session
    ? { startAt: session.startAt, endAt: session.endAt }
    : { startAt: activity.startAt, endAt: activity.endAt };
  const leaderOptions = leaders.data ?? [];
  const currentLeaderMissing =
    form.leaderMemberId !== '' && !leaderOptions.some((option) => option.id === form.leaderMemberId);

  const base = {
    name: form.name.trim(),
    attendanceRoleCode: form.attendanceRoleCode,
    capacity: num(form.capacity),
    startAt: form.startAt,
    endAt: form.endAt,
    genderRequirementCode: textOrNull(form.genderRequirementCode),
    description: textOrNull(form.description),
    sortOrder: position?.sortOrder ?? 0,
  };
  const sessionLevel = {
    ...base,
    locationRequired: form.locationMode === 'inherit' ? null : form.locationMode === 'required',
    radiusMeters: form.locationMode === 'required' ? num(form.radiusMeters) : null,
    leaderMemberId: textOrNull(form.leaderMemberId),
    equipmentNotes: textOrNull(form.equipmentNotes),
  };

  const mutation = useAppMutation({
    mutationFn: async () => {
      if (!session) {
        if (position)
          return (
            await api.app.AppManagedActivityPositionsControllerUpdate(
              activityId,
              (position as ActivityPosition).activityPositionId,
              base,
            )
          ).data;
        return (await api.app.AppManagedActivityPositionsControllerCreate(activityId, base)).data;
      }
      if (position)
        return (
          await api.app.AppManagedActivitiesControllerUpdateSessionPosition(
            activityId,
            session.sessionId,
            (position as SessionPosition).positionId,
            sessionLevel,
          )
        ).data;
      return (
        await api.app.AppManagedActivitiesControllerCreateSessionPosition(activityId, session.sessionId, {
          ...sessionLevel,
          code: form.code.trim(),
        })
      ).data;
    },
    showErrorToast: false,
    successMessage: position ? '岗位已更新' : '岗位已新增',
    onSuccess: () => {
      void invalidate();
      onClose();
    },
  });

  const submit = () => {
    const message = validatePositionForm(form, session, window);
    setError(message);
    if (message) return;
    if (onStage) {
      onStage(
        stageEditedFields<PositionInput>(
          position && 'positionId' in position ? position : null,
          { ...sessionLevel, code: form.code.trim() },
          {
            ...initialForm,
            locationRequired: initialForm.locationMode,
            radiusMeters: initialForm.locationMode === 'required' ? initialForm.radiusMeters : null,
          },
          {
            ...form,
            locationRequired: form.locationMode,
            radiusMeters: form.locationMode === 'required' ? form.radiusMeters : null,
          },
        ),
      );
      onClose();
    } else {
      mutation.mutate();
    }
  };

  return (
    <StructureEditorFrame
      inline={!!onStage}
      open
      onClose={onClose}
      title={position ? '编辑岗位' : '新增岗位'}
      description={session ? `所属场次：${session.name}` : '活动级岗位：不属于任何场次'}
      footer={
        <div className="space-y-2">
          {!error && <SaveFeedback error={mutation.error} />}
          <SheetFooter
            onClose={onClose}
            onSubmit={submit}
            submitLabel={onStage ? '保存到变更申请' : position ? '保存岗位修改' : '新增岗位'}
            loading={mutation.isPending}
          />
        </div>
      }
    >
      <div className="space-y-4">
        {error && <Notice tone="warn">{error}</Notice>}
        <Field label="岗位名称" htmlFor={`${id}-name`} required>
          <Input
            id={`${id}-name`}
            value={form.name}
            onChange={(event) => set('name', event.target.value)}
            placeholder={session ? '例如：安全员' : '例如：后勤'}
          />
        </Field>
        {session && (
          <details open={!position} className="group">
            <summary className="cursor-pointer py-2 text-sm text-ink-2">{position ? '技术详情（仅排查用）' : '岗位编号（必填）'}</summary>
            <Field
            label="岗位编号"
            htmlFor={`${id}-code`}
            required
            hint={position ? '编号创建后不可修改' : '同一场次内不能重复'}
          >
            <Input
              id={`${id}-code`}
              value={form.code}
              disabled={!!position}
              onChange={(event) => set('code', event.target.value)}
              placeholder="填写岗位编号"
            />
          </Field>
          </details>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="考勤角色" htmlFor={`${id}-role`} required>
            <Select
              id={`${id}-role`}
              value={form.attendanceRoleCode}
              onChange={(event) => set('attendanceRoleCode', event.target.value)}
            >
              {ATTENDANCE_ROLE_OPTIONS.map((code) => (
                <option key={code} value={code}>
                  {labelOf(ATTENDANCE_ROLE, code)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="容量" htmlFor={`${id}-capacity`} hint="留空表示不限">
            <Input
              id={`${id}-capacity`}
              inputMode="numeric"
              value={form.capacity}
              onChange={(event) => set('capacity', event.target.value)}
              placeholder="不限"
            />
          </Field>
        </div>
        <Field label="性别限制" htmlFor={`${id}-gender`}>
          <Select
            id={`${id}-gender`}
            value={form.genderRequirementCode}
            onChange={(event) => set('genderRequirementCode', event.target.value)}
          >
            {GENDER_OPTIONS.map((code) => (
              <option key={code || 'any'} value={code}>
                {code ? labelOf(GENDER_REQUIREMENT, code) : '不限'}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="开始时间" htmlFor={`${id}-start`} hint="选填">
            <DateTimeInput
              id={`${id}-start`}
              value={form.startAt}
              onChange={(value) => set('startAt', value)}
            />
          </Field>
          <Field label="结束时间" htmlFor={`${id}-end`} hint="选填">
            <DateTimeInput id={`${id}-end`} value={form.endAt} onChange={(value) => set('endAt', value)} />
          </Field>
        </div>
        {session && (
          <>
            <Field
              label="负责人"
              htmlFor={`${id}-leader`}
              hint={leaders.isError ? '暂时读不到候选成员，可稍后再试' : '候选来自到场者与活动组织成员'}
            >
              <Select
                id={`${id}-leader`}
                value={form.leaderMemberId}
                onChange={(event) => set('leaderMemberId', event.target.value)}
              >
                <option value="">不指定</option>
                {currentLeaderMissing && (
                  <option value={form.leaderMemberId}>当前负责人（{form.leaderMemberId}）</option>
                )}
                {leaderOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </Field>
            {!activity.isOnline && (
              <>
                <Field
                  label="定位要求"
                  htmlFor={`${id}-location`}
                  hint={`场次当前：${session.locationRequired ? `要求定位，${session.radiusMeters ?? '未设'} 米` : '不要求定位'}`}
                >
                  <Select
                    id={`${id}-location`}
                    value={form.locationMode}
                    onChange={(event) =>
                      set('locationMode', event.target.value as PositionFormState['locationMode'])
                    }
                  >
                    <option value="inherit">跟随场次</option>
                    <option value="required">要求定位</option>
                    <option value="off">不要求定位</option>
                  </Select>
                </Field>
                {form.locationMode === 'required' && (
                  <Field label="签到半径（米）" htmlFor={`${id}-radius`} required hint="50–10000 米">
                    <Input
                      id={`${id}-radius`}
                      inputMode="numeric"
                      value={form.radiusMeters}
                      onChange={(event) => set('radiusMeters', event.target.value)}
                    />
                  </Field>
                )}
              </>
            )}
            <Field label="装备说明" htmlFor={`${id}-equipment`} hint="选填">
              <Textarea
                id={`${id}-equipment`}
                rows={2}
                value={form.equipmentNotes}
                onChange={(event) => set('equipmentNotes', event.target.value)}
              />
            </Field>
          </>
        )}
        <Field label="岗位说明" htmlFor={`${id}-description`} hint="选填">
          <Textarea
            id={`${id}-description`}
            rows={2}
            value={form.description}
            onChange={(event) => set('description', event.target.value)}
          />
        </Field>
      </div>
    </StructureEditorFrame>
  );
}

function StructureTab({
  activityId,
  activity,
  canEdit,
  canEditActivityPositions,
}: {
  activityId: string;
  activity: AppManagedActivityProjectionDto;
  canEdit: boolean;
  canEditActivityPositions: boolean;
}) {
  const invalidate = useInvalidateSetup(activityId);
  const sessions = useSetupSessions(activityId);
  const positions = useSetupPositions(activityId);
  const sessionList = sessions.data ?? [];
  const positionResults = useSetupSessionPositions(
    activityId,
    sessionList.map((session) => session.sessionId),
  );
  const [editingSession, setEditingSession] = useState<Session | 'new' | null>(null);
  const [editingPosition, setEditingPosition] = useState<{
    session: Session | null;
    position: SessionPosition | ActivityPosition | null;
  } | null>(null);
  const [deletingSession, setDeletingSession] = useState<Session | null>(null);
  const [deletingPosition, setDeletingPosition] = useState<{
    session: Session | null;
    position: SessionPosition | ActivityPosition;
  } | null>(null);

  const positionsOf = (index: number) => positionResults[index]?.data ?? [];
  const loading =
    sessions.isPending || positions.isPending || positionResults.some((result) => result.isPending);
  const error = sessions.error ?? positions.error ?? positionResults.find((result) => result.isError)?.error;
  const retry = () => {
    void sessions.refetch();
    void positions.refetch();
    for (const result of positionResults) void result.refetch();
  };

  const deleteSession = useAppMutation({
    mutationFn: async (session: Session) =>
      (await api.app.AppManagedActivitiesControllerDeleteSession(activityId, session.sessionId)).data,
    successMessage: '场次已删除',
    onSuccess: () => {
      setDeletingSession(null);
      void invalidate();
    },
  });
  const deletePosition = useAppMutation({
    mutationFn: async (target: { session: Session | null; position: SessionPosition | ActivityPosition }) => {
      if (target.session) {
        return (
          await api.app.AppManagedActivitiesControllerDeleteSessionPosition(
            activityId,
            target.session.sessionId,
            (target.position as SessionPosition).positionId,
          )
        ).data;
      }
      return (
        await api.app.AppManagedActivityPositionsControllerSoftDelete(
          activityId,
          (target.position as ActivityPosition).activityPositionId,
        )
      ).data;
    },
    successMessage: '岗位已删除',
    onSuccess: () => {
      setDeletingPosition(null);
      void invalidate();
    },
  });

  if (loading) return <SkeletonList rows={4} />;
  if (error) return <ErrorState title="场次与岗位加载失败" error={error} onRetry={retry} />;

  const activityPositions = positions.data ?? [];
  const positionCount =
    activityPositions.length + positionResults.reduce((sum, result) => sum + (result.data?.length ?? 0), 0);
  const capacityTotal =
    activityPositions.reduce((sum, position) => sum + (position.capacity ?? 0), 0) +
    positionResults.reduce(
      (sum, result) =>
        sum + (result.data ?? []).reduce((inner, position) => inner + (position.capacity ?? 0), 0),
      0,
    );
  const unlimited = [...activityPositions, ...positionResults.flatMap((result) => result.data ?? [])].some(
    (position) => position.capacity === null || position.capacity === undefined,
  );

  return (
    <div className="space-y-6">
      {positionCount > 0 && <div className="px-4">
        <Card>
          <HeroFigure
            label="岗位名额合计"
            value={capacityTotal}
            unit="人"
            caption={`${sessionList.length} 个场次 · ${positionCount} 个岗位${unlimited ? ' · 含不限名额的岗位' : ''}`}
          />
        </Card>
      </div>}

      <Section
        title="场次"
        hint="签到和签退按各场次的起止时间开放，定位可分场设置"
        action={
          canEdit && sessionList.length > 0 && (
            <Button
              variant="primary"
              size="sm"
              icon={<Plus size={16} />}
              onClick={() => setEditingSession('new')}
            >
              新增场次
            </Button>
          )
        }
      >
        {sessionList.length === 0 ? (
          <Card>
            <EmptyState
              title="还没有场次"
              description={canEdit ? '新增时会带入整场的时间和地点，请核对后保存。' : '当前没有可查看的场次。'}
              className="py-8"
              action={
                canEdit && (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Plus size={16} />}
                    onClick={() => setEditingSession('new')}
                  >
                    新增场次
                  </Button>
                )
              }
            />
          </Card>
        ) : (
          <div className="space-y-3">
            {sessionList.map((session, index) => {
              const sessionPositions = positionsOf(index);
              return (
                <Card key={session.sessionId} flush>
                  <div className="p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-md font-semibold text-ink">{session.name}</h3>

                          <StatusBadge tone={toneOf(SESSION_STATUS, session.statusCode)}>
                            {labelOf(SESSION_STATUS, session.statusCode)}
                          </StatusBadge>
                        </div>
                        <p className="mt-1 text-sm text-ink-2 tabular">
                          {fmtRange(session.startAt, session.endAt)}
                        </p>
                      </div>
                      {canEdit && (
                        <div className="flex shrink-0">
                          <IconButton
                            label={`编辑场次「${session.name}」`}
                            size="sm"
                            onClick={() => setEditingSession(session)}
                          >
                            <Pencil size={16} />
                          </IconButton>
                          <IconButton
                            label={`删除场次「${session.name}」`}
                            size="sm"
                            className="text-danger"
                            onClick={() => setDeletingSession(session)}
                          >
                            <Trash2 size={16} />
                          </IconButton>
                        </div>
                      )}
                    </div>
                    <KeyValue
                      className="mt-2"
                      items={[
                        { label: activity.isOnline ? '线上参与方式' : '地点', value: session.locationText },
                        ...(session.locationSupplement
                          ? [{ label: '具体集合点', value: session.locationSupplement }]
                          : []),
                        ...(session.meetingPoint ? [{ label: '集合点', value: session.meetingPoint }] : []),
                        ...(session.executionPoint
                          ? [{ label: '执行点', value: session.executionPoint }]
                          : []),
                        ...(session.evacuationPoint
                          ? [{ label: '撤离点', value: session.evacuationPoint }]
                          : []),
                        {
                          label: '定位',
                          value: session.locationRequired
                            ? `要求定位 · ${session.radiusMeters ?? '未设'} 米`
                            : '不要求定位',
                        },
                        { label: '容量', value: capacityText(session.capacity) },
                        {
                          label: '迟到宽限 / 早退阈值',
                          value: `${session.lateGraceMinutes} 分钟 / ${session.earlyLeaveThresholdMinutes} 分钟`,
                        },
                      ]}
                    />
                  </div>
                  <div className="border-t border-hairline">
                    <p className="px-4 pt-3 text-sm font-medium text-ink-2">
                      岗位（{sessionPositions.length}）
                    </p>
                    {sessionPositions.length === 0 ? (
                      <p className="px-4 py-3 text-sm text-ink-2">
                        还没有岗位。{canEdit ? '新增岗位后队员才能报名这个场次。' : ''}
                      </p>
                    ) : (
                      <div className="divide-y divide-hairline">
                        {sessionPositions.map((position) => (
                          <div key={position.positionId} className="flex items-center gap-3 px-4 py-3">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-base font-medium text-ink">{position.name}</span>
                                <Tag>{labelOf(ATTENDANCE_ROLE, position.attendanceRoleCode)}</Tag>
                                {position.genderRequirementCode && (
                                  <Tag>{labelOf(GENDER_REQUIREMENT, position.genderRequirementCode)}</Tag>
                                )}
                              </div>
                              <p className="mt-0.5 text-sm text-ink-2">
                                {capacityText(position.capacity)}
                                {position.startAt && position.endAt
                                  ? ` · ${fmtRange(position.startAt, position.endAt)}`
                                  : ''}
                                {position.equipmentNotes ? ` · ${position.equipmentNotes}` : ''}
                              </p>
                            </div>
                            {canEdit && (
                              <div className="flex shrink-0">
                                <IconButton
                                  label={`编辑岗位「${position.name}」`}
                                  size="sm"
                                  onClick={() => setEditingPosition({ session, position })}
                                >
                                  <Pencil size={16} />
                                </IconButton>
                                <IconButton
                                  label={`删除岗位「${position.name}」`}
                                  size="sm"
                                  className="text-danger"
                                  onClick={() => setDeletingPosition({ session, position })}
                                >
                                  <Trash2 size={16} />
                                </IconButton>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {canEdit && (
                      <div className="px-4 py-2.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Plus size={16} />}
                          className="-ml-3"
                          onClick={() => setEditingPosition({ session, position: null })}
                        >
                          新增场次岗位
                        </Button>
                      </div>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </Section>

      <Section
        title="活动级岗位"
        hint="不属于任何场次，作用于整场活动"
        action={
          canEditActivityPositions && (
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus size={16} />}
              onClick={() => setEditingPosition({ session: null, position: null })}
            >
              新增活动级岗位
            </Button>
          )
        }
      >
        {activityPositions.length === 0 ? (
          <Card>
            <EmptyState
              title="没有活动级岗位"
              description="需要跨场次的岗位（如后勤、摄影）可以放在这里。"
              className="py-8"
            />
          </Card>
        ) : (
          <List>
            {activityPositions.map((position) => (
              <div key={position.activityPositionId} className="flex items-center gap-3 px-4 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-medium text-ink">{position.name}</span>
                    <Tag>{labelOf(ATTENDANCE_ROLE, position.attendanceRoleCode)}</Tag>
                    {position.genderRequirementCode && (
                      <Tag>{labelOf(GENDER_REQUIREMENT, position.genderRequirementCode)}</Tag>
                    )}
                  </div>
                  <p className="mt-0.5 text-sm text-ink-2">
                    {capacityText(position.capacity)}
                    {position.startAt && position.endAt
                      ? ` · ${fmtRange(position.startAt, position.endAt)}`
                      : ''}
                    {position.description ? ` · ${position.description}` : ''}
                  </p>
                </div>
                {canEditActivityPositions && (
                  <div className="flex shrink-0">
                    <IconButton
                      label={`编辑岗位「${position.name}」`}
                      size="sm"
                      onClick={() => setEditingPosition({ session: null, position })}
                    >
                      <Pencil size={16} />
                    </IconButton>
                    <IconButton
                      label={`删除岗位「${position.name}」`}
                      size="sm"
                      className="text-danger"
                      onClick={() => setDeletingPosition({ session: null, position })}
                    >
                      <Trash2 size={16} />
                    </IconButton>
                  </div>
                )}
              </div>
            ))}
          </List>
        )}
      </Section>

      {editingSession && (
        <SessionSheet
          activityId={activityId}
          firstSession={sessionList.length === 0 && activity.statusCode === 'draft'}
          activity={activity}
          session={
            editingSession === 'new'
              ? null
              : { ...editingSession, locationSupplement: editingSession.locationSupplement ?? undefined }
          }
          onClose={() => setEditingSession(null)}
        />
      )}
      {editingPosition && (
        <PositionSheet
          activityId={activityId}
          activity={activity}
          session={editingPosition.session}
          position={editingPosition.position}
          onClose={() => setEditingPosition(null)}
        />
      )}
      <ConfirmDialog
        open={deletingSession !== null}
        title={deletingSession ? `删除场次「${deletingSession.name}」` : '删除场次'}
        description="场次下的岗位会一并删除。已有报名或考勤记录的场次不能删除，需要先处理这些记录。"
        confirmLabel="删除场次"
        danger
        loading={deleteSession.isPending}
        onConfirm={() => deletingSession && deleteSession.mutate(deletingSession)}
        onCancel={() => setDeletingSession(null)}
      />
      <ConfirmDialog
        open={deletingPosition !== null}
        title={deletingPosition ? `删除岗位「${deletingPosition.position.name}」` : '删除岗位'}
        description="已有参与身份或活跃报名的岗位不能删除。删除后新报名不再看到该岗位。"
        confirmLabel="删除岗位"
        danger
        loading={deletePosition.isPending}
        onConfirm={() => deletingPosition && deletePosition.mutate(deletingPosition)}
        onCancel={() => setDeletingPosition(null)}
      />
    </div>
  );
}

// ───────────────────────── 报名表单 ─────────────────────────

interface FieldDraft {
  fieldCode: string;
  typeCode: FieldType;
  label: string;
  helpText: string;
  required: boolean;
  visibilityCode: Visibility;
  exportable: boolean;
  minValue: string;
  maxValue: string;
  minLength: string;
  maxLength: string;
  maxSelections: string;
  options: { value: string; label: string }[];
  governed: boolean;
  purposeCode: PurposeCode;
}

const FIELD_TYPES: FieldType[] = [
  'short_text',
  'long_text',
  'number',
  'date',
  'single_choice',
  'multi_choice',
  'file',
  'confirmation',
];
const VISIBILITIES = Object.keys(VISIBILITY_LABELS) as Visibility[];
const PURPOSES = Object.keys(PURPOSE_LABELS) as PurposeCode[];

function isTextType(type: FieldType): boolean {
  return type === 'short_text' || type === 'long_text';
}

function isChoiceType(type: FieldType): boolean {
  return type === 'single_choice' || type === 'multi_choice';
}

function toFieldDraft(field: FormField): FieldDraft {
  return {
    fieldCode: field.fieldCode,
    typeCode: field.typeCode,
    label: field.label,
    helpText: field.helpText ?? '',
    required: field.required,
    visibilityCode: field.visibilityCode,
    exportable: field.exportable,
    minValue: field.minValue ?? '',
    maxValue: field.maxValue ?? '',
    minLength: field.minLength === null || field.minLength === undefined ? '' : String(field.minLength),
    maxLength: field.maxLength === null || field.maxLength === undefined ? '' : String(field.maxLength),
    maxSelections:
      field.maxSelections === null || field.maxSelections === undefined ? '' : String(field.maxSelections),
    options: field.options?.map((option) => ({ value: option.value, label: option.label })) ?? [],
    governed: field.governance !== undefined,
    purposeCode: field.governance?.purposeCode ?? 'activity_specific_note',
  };
}

function newFieldDraft(governed: boolean): FieldDraft {
  return {
    fieldCode: '',
    typeCode: 'short_text',
    label: '',
    helpText: '',
    required: false,
    visibilityCode: 'self_and_registration_staff',
    exportable: false,
    minValue: '',
    maxValue: '',
    minLength: '',
    maxLength: '',
    maxSelections: '',
    options: [],
    governed,
    purposeCode: 'activity_specific_note',
  };
}

function fromFieldDraft(draft: FieldDraft, sortOrder: number): ManagedRegistrationFormFieldInputDto {
  const isText = isTextType(draft.typeCode);
  const isNumber = draft.typeCode === 'number';
  const isSingle = draft.typeCode === 'single_choice';
  const isMulti = draft.typeCode === 'multi_choice';
  const field: ManagedRegistrationFormFieldInputDto = {
    fieldCode: draft.fieldCode.trim(),
    typeCode: draft.typeCode,
    label: draft.label.trim(),
    helpText: textOrNull(draft.helpText),
    required: draft.required,
    visibilityCode: draft.visibilityCode,
    exportable: draft.governed ? false : draft.exportable,
    sortOrder,
    minValue: isNumber ? num(draft.minValue) : null,
    maxValue: isNumber ? num(draft.maxValue) : null,
    minLength: isText ? num(draft.minLength) : null,
    maxLength: isText ? num(draft.maxLength) : null,
    maxSelections: isMulti ? num(draft.maxSelections) : null,
    options:
      isSingle || isMulti
        ? draft.options.map((option) => ({ value: option.value.trim(), label: option.label.trim() }))
        : null,
  };
  if (draft.governed) {
    field.governance = {
      purposeCode: draft.purposeCode,
      dataClassCode: 'ordinary',
      retentionPolicyCode: 'activity_lifecycle',
      maskingPolicyCode: 'none',
      prefillSourceCode: null,
    };
  }
  return field;
}

function isUint(value: string): boolean {
  const parsed = num(value);
  return parsed !== null && Number.isInteger(parsed) && parsed >= 0;
}

function validateFieldDraft(draft: FieldDraft, others: FieldDraft[]): string | null {
  if (!draft.label.trim()) return '请填写题目名称';
  const code = draft.fieldCode.trim();
  if (!FIELD_CODE_PATTERN.test(code))
    return '题目编号须以小写字母开头，只含小写字母、数字和下划线，长度 2–40 位';
  if (others.some((other) => other.fieldCode.trim() === code)) return '题目编号已被使用，请换一个';
  if (isTextType(draft.typeCode)) {
    for (const [label, value] of [
      ['最小长度', draft.minLength],
      ['最大长度', draft.maxLength],
    ] as const) {
      if (value.trim() !== '' && !isUint(value)) return `${label}须为非负整数`;
    }
    const min = num(draft.minLength);
    const max = num(draft.maxLength);
    if (min !== null && max !== null && min > max) return '最小长度不能大于最大长度';
  }
  if (draft.typeCode === 'number') {
    for (const [label, value] of [
      ['最小值', draft.minValue],
      ['最大值', draft.maxValue],
    ] as const) {
      if (value.trim() !== '' && num(value) === null) return `${label}须为数字`;
    }
    const min = num(draft.minValue);
    const max = num(draft.maxValue);
    if (min !== null && max !== null && min > max) return '最小值不能大于最大值';
  }
  if (isChoiceType(draft.typeCode)) {
    if (draft.options.length === 0) return '请至少添加一个选项';
    const values = new Set<string>();
    for (const option of draft.options) {
      if (!option.value.trim() || !option.label.trim()) return '选项的取值和名称都要填写';
      if (values.has(option.value.trim())) return `选项取值「${option.value.trim()}」重复`;
      values.add(option.value.trim());
    }
    if (draft.typeCode === 'multi_choice' && draft.maxSelections.trim() !== '') {
      const max = num(draft.maxSelections);
      if (max === null || !Number.isInteger(max) || max < 1) return '最多可选数须为大于 0 的整数';
      if (max > draft.options.length) return '最多可选数超过了选项数量';
    }
  }
  if (draft.governed && draft.exportable) return '已填写用途和保留期限的项目不能设为可导出';
  return null;
}

function fieldConstraintText(draft: FieldDraft): string {
  switch (draft.typeCode) {
    case 'short_text':
    case 'long_text':
      return `长度 ${draft.minLength.trim() || '不限'}–${draft.maxLength.trim() || '不限'}`;
    case 'number':
      return `范围 ${draft.minValue.trim() || '不限'}–${draft.maxValue.trim() || '不限'}`;
    case 'single_choice':
      return `${draft.options.length} 个选项`;
    case 'multi_choice':
      return `${draft.options.length} 个选项 · 最多选 ${draft.maxSelections.trim() || draft.options.length}`;
    case 'date':
      return '日期选择';
    case 'file':
      return '附件上传';
    default:
      return '确认勾选';
  }
}

function FieldSheet({
  draft,
  isNew,
  others,
  onSave,
  onClose,
}: {
  draft: FieldDraft;
  isNew: boolean;
  others: FieldDraft[];
  onSave: (draft: FieldDraft) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [form, setForm] = useState<FieldDraft>(draft);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof FieldDraft>(key: K, value: FieldDraft[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  const isText = isTextType(form.typeCode);
  const isNumber = form.typeCode === 'number';
  const isMulti = form.typeCode === 'multi_choice';
  const isChoice = isChoiceType(form.typeCode);

  const updateOption = (index: number, key: 'value' | 'label', value: string) =>
    setForm((current) => ({
      ...current,
      options: current.options.map((option, position) =>
        position === index ? { ...option, [key]: value } : option,
      ),
    }));
  const removeOption = (index: number) =>
    setForm((current) => ({
      ...current,
      options: current.options.filter((_, position) => position !== index),
    }));
  const addOption = () =>
    setForm((current) => ({ ...current, options: [...current.options, { value: '', label: '' }] }));

  const submit = () => {
    const message = validateFieldDraft(form, others);
    setError(message);
    if (!message) onSave(form);
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={isNew ? '新增题目' : '编辑题目'}
      description={isNew ? '题目编号保存后不可修改' : undefined}
      footer={
        <SheetFooter
          onClose={onClose}
          onSubmit={submit}
          submitLabel={isNew ? '添加题目' : '应用修改'}
          loading={false}
        />
      }
    >
      <div className="space-y-4">
        {error && <Notice tone="warn">{error}</Notice>}
        <Field label="题目名称" htmlFor={`${id}-label`} required>
          <Input
            id={`${id}-label`}
            value={form.label}
            onChange={(event) => set('label', event.target.value)}
            placeholder="例如：紧急联系人"
          />
        </Field>
        <details open={isNew} className="group">
            <summary className="cursor-pointer py-2 text-sm text-ink-2">{!isNew ? '技术详情（仅排查用）' : '题目编号（必填）'}</summary>
            <Field
          label="题目编号"
          htmlFor={`${id}-code`}
          required
          hint={isNew ? '小写字母开头，只含小写字母、数字和下划线' : '编号保存后不可修改'}
        >
          <Input
            id={`${id}-code`}
            value={form.fieldCode}
            disabled={!isNew}
            onChange={(event) => set('fieldCode', event.target.value)}
            placeholder="填写题目编号"
          />
        </Field>
          </details>
        <div className="grid grid-cols-2 gap-3">
          <Field label="题目类型" htmlFor={`${id}-type`} required>
            <Select
              id={`${id}-type`}
              value={form.typeCode}
              onChange={(event) => set('typeCode', event.target.value as FieldType)}
            >
              {FIELD_TYPES.map((type) => (
                <option key={type} value={type}>
                  {labelOf(FORM_FIELD_TYPE, type)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="可见范围" htmlFor={`${id}-visibility`} required>
            <Select
              id={`${id}-visibility`}
              value={form.visibilityCode}
              onChange={(event) => set('visibilityCode', event.target.value as Visibility)}
            >
              {VISIBILITIES.map((code) => (
                <option key={code} value={code}>
                  {VISIBILITY_LABELS[code]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="填写说明" htmlFor={`${id}-help`} hint="选填，展示在题目下方">
          <Input
            id={`${id}-help`}
            value={form.helpText}
            onChange={(event) => set('helpText', event.target.value)}
          />
        </Field>

        {isText && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="最小长度" htmlFor={`${id}-min-length`} hint="选填">
              <Input
                id={`${id}-min-length`}
                inputMode="numeric"
                value={form.minLength}
                onChange={(event) => set('minLength', event.target.value)}
                placeholder="不限"
              />
            </Field>
            <Field label="最大长度" htmlFor={`${id}-max-length`} hint="选填">
              <Input
                id={`${id}-max-length`}
                inputMode="numeric"
                value={form.maxLength}
                onChange={(event) => set('maxLength', event.target.value)}
                placeholder="不限"
              />
            </Field>
          </div>
        )}
        {isNumber && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="最小值" htmlFor={`${id}-min-value`} hint="选填">
              <Input
                id={`${id}-min-value`}
                inputMode="decimal"
                value={form.minValue}
                onChange={(event) => set('minValue', event.target.value)}
                placeholder="不限"
              />
            </Field>
            <Field label="最大值" htmlFor={`${id}-max-value`} hint="选填">
              <Input
                id={`${id}-max-value`}
                inputMode="decimal"
                value={form.maxValue}
                onChange={(event) => set('maxValue', event.target.value)}
                placeholder="不限"
              />
            </Field>
          </div>
        )}
        {isChoice && (
          <div className="space-y-2">
            <p className="text-sm font-medium text-ink">选项</p>
            {form.options.map((option, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  className="min-w-0 flex-[2]"
                  value={option.value}
                  aria-label={`选项 ${index + 1} 的取值`}
                  placeholder="取值"
                  onChange={(event) => updateOption(index, 'value', event.target.value)}
                />
                <Input
                  className="min-w-0 flex-[3]"
                  value={option.label}
                  aria-label={`选项 ${index + 1} 的名称`}
                  placeholder="显示名称"
                  onChange={(event) => updateOption(index, 'label', event.target.value)}
                />
                <IconButton
                  label={`删除选项 ${index + 1}`}
                  size="sm"
                  className="text-danger"
                  onClick={() => removeOption(index)}
                >
                  <Trash2 size={16} />
                </IconButton>
              </div>
            ))}
            <Button variant="ghost" size="sm" icon={<Plus size={16} />} className="-ml-3" onClick={addOption}>
              添加选项
            </Button>
          </div>
        )}
        {isMulti && (
          <Field label="最多可选数" htmlFor={`${id}-max-selections`} hint="选填，不能超过选项数量">
            <Input
              id={`${id}-max-selections`}
              inputMode="numeric"
              value={form.maxSelections}
              onChange={(event) => set('maxSelections', event.target.value)}
              placeholder="不限"
            />
          </Field>
        )}

        <Switch
          checked={form.required}
          onChange={(checked) => set('required', checked)}
          label="必填"
          description="队员不填就不能提交报名"
        />
        <Switch
          checked={form.governed ? false : form.exportable}
          onChange={(checked) => set('exportable', checked)}
          disabled={form.governed}
          label="允许导出"
          description={form.governed ? '已填写用途和保留期限的项目不可导出' : '导出报名名单时包含这一列'}
        />
        <Switch
          checked={form.governed}
          onChange={(checked) => set('governed', checked)}
          label="填写收集用途和保留期限"
          description="说明这个题目收集用途与保留期限。整张表要么都记录，要么都不记录。"
        />
        {form.governed && (
          <Field label="收集用途" htmlFor={`${id}-purpose`} required>
            <Select
              id={`${id}-purpose`}
              value={form.purposeCode}
              onChange={(event) => set('purposeCode', event.target.value as PurposeCode)}
            >
              {PURPOSES.map((code) => (
                <option key={code} value={code}>
                  {PURPOSE_LABELS[code]}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Sheet>
  );
}

function useSetupDraft<T>(
  server: T[],
  submitted: (drafts: T[]) => T[] = (drafts) => drafts,
  keepEditingRows = false,
) {
  const revision = JSON.stringify(server);
  const [local, setLocal] = useState<{ revision: string; drafts: T[] } | null>(null);
  // 比较本次实际会保存的内容。服务器版本改变后，若双方编辑结果相同，
  // 后续编辑从新版本继续；否则保留输入并明确提示冲突。
  const editBase = (previous: typeof local) => {
    if (
      previous &&
      (previous.revision === revision || JSON.stringify(submitted(previous.drafts)) !== revision)
    ) {
      return previous;
    }
    // 正在编辑的行仍按原来的位置回填。重连后即使两端同时删空，
    // 也要保留弹窗对应的空组，直到用户确认或取消。
    return { revision, drafts: keepEditingRows && previous ? previous.drafts : server };
  };
  const base = editBase(local);
  const drafts = base.drafts;
  const dirty = JSON.stringify(drafts) !== revision;
  return {
    drafts,
    dirty,
    conflict: base.revision !== revision && dirty,
    preserve: () => setLocal(editBase),
    release: () => setLocal((previous) =>
      previous && JSON.stringify(previous.drafts) !== previous.revision ? previous : null),
    update: (change: (drafts: T[]) => T[]) =>
      setLocal((previous) => {
        const current = editBase(previous);
        return { revision: current.revision, drafts: change(current.drafts) };
      }),
    clear: () => setLocal(null),
  };
}

function FormEditor({
  activityId,
  form,
  canEdit,
}: {
  activityId: string;
  form: AppManagedRegistrationFormDto | null;
  canEdit: boolean;
}) {
  const invalidate = useInvalidateSetup(activityId);
  const { drafts, dirty, conflict, preserve, release, update: setDrafts, clear: clearDraft } =
    useSetupDraft((form?.fields ?? []).map(toFieldDraft));
  const [editing, changeEditing] = useState<{ index: number; draft: FieldDraft } | null>(null);
  const [deleting, changeDeleting] = useState<number | null>(null);
  const setEditing = (next: typeof editing) => {
    if (next) preserve();
    else release();
    changeEditing(next);
  };
  const setDeleting = (next: number | null) => {
    if (next !== null) preserve();
    else release();
    changeDeleting(next);
  };
  const [error, setError] = useState<string | null>(null);

  const governedCount = drafts.filter((draft) => draft.governed).length;
  const mixed = governedCount > 0 && governedCount < drafts.length;
  const requiredCount = drafts.filter((draft) => draft.required).length;

  const save = useAppMutation({
    mutationFn: async () =>
      (
        await api.app.AppManagedActivitiesControllerPutRegistrationForm(activityId, {
          form: { fields: drafts.map((draft, index) => fromFieldDraft(draft, index)) },
        })
      ).data,
    showErrorToast: false,
    successMessage: '报名表已保存',
    onSuccess: async () => {
      await invalidate();
      clearDraft();
    },
  });

  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= drafts.length) return;
    setDrafts((current) => {
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const apply = (draft: FieldDraft) => {
    if (!editing) return;
    const index = editing.index;
    setDrafts((current) =>
      index === -1
        ? [...current, draft]
        : current.map((item, position) => (position === index ? draft : item)),
    );
    setEditing(null);
    setError(null);
  };

  const submit = () => {
    if (conflict) return;
    if (drafts.length === 0) {
      setError('报名表至少需要一个题目');
      return;
    }
    for (let index = 0; index < drafts.length; index += 1) {
      const message = validateFieldDraft(
        drafts[index],
        drafts.filter((_, position) => position !== index),
      );
      if (message) {
        setError(`题目「${drafts[index].label || `第 ${index + 1} 题`}」：${message}`);
        return;
      }
    }
    if (mixed) {
      setError('收集用途和保留期限要么每项都填，要么全部不填。');
      return;
    }
    setError(null);
    save.mutate();
  };

  const deletingDraft = deleting === null ? null : (drafts[deleting] ?? null);

  return (
    <div className="space-y-6">
      {conflict && (
        <p role="alert" className="px-4 text-sm text-warn-ink">
          服务器上的报名表已更新，你的修改已保留。核对后可用「放弃修改」重新载入最新版本。
        </p>
      )}
      <div className="px-4">
        <Card>
          <HeroFigure
            label="报名表版本"
            value={form?.version ?? 0}
            unit="版"
            caption={`${drafts.length} 个题目 · 必填 ${requiredCount} 个${drafts.length > 0 && governedCount === drafts.length ? ' · 已填写用途和保留期限' : ''}`}
          />
          <p className="mt-3 text-sm text-ink-2">保存后版本 +1，已提交的报名不受影响。</p>
        </Card>
      </div>

      {mixed && (
        <div className="px-4">
          <Notice tone="warn">
            请统一设置收集用途和保留期限。{drafts.length} 个题目中有 {governedCount} 个已填写。
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  setDrafts((current) =>
                    current.map((draft) => ({ ...draft, governed: true, exportable: false })),
                  )
                }
              >
                全部补齐
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  setDrafts((current) => current.map((draft) => ({ ...draft, governed: false })))
                }
              >
                全部移除
              </Button>
            </div>
          </Notice>
        </div>
      )}
      {error && (
        <div className="px-4">
          <Notice tone="warn">{error}</Notice>
        </div>
      )}

      <Section
        title="题目"
        hint={canEdit ? '按从上到下的顺序展示给队员' : undefined}
        action={
          canEdit && (
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus size={16} />}
              onClick={() =>
                setEditing({
                  index: -1,
                  draft: newFieldDraft(drafts.length > 0 && drafts.every((draft) => draft.governed)),
                })
              }
            >
              新增题目
            </Button>
          )
        }
      >
        {drafts.length === 0 ? (
          <Card>
            <EmptyState
              title="还没有报名表"
              description="新增第一个题目后，队员报名时会看到这张表。"
              className="py-8"
              action={
                canEdit && (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Plus size={16} />}
                    onClick={() => setEditing({ index: -1, draft: newFieldDraft(false) })}
                  >
                    新增第一个题目
                  </Button>
                )
              }
            />
          </Card>
        ) : (
          <List>
            {drafts.map((draft, index) => (
              <div key={draft.fieldCode} className="flex items-start gap-3 px-4 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-medium text-ink">{draft.label}</span>
                    <Tag>{labelOf(FORM_FIELD_TYPE, draft.typeCode)}</Tag>
                    {draft.required && <Tag>必填</Tag>}
                    {draft.exportable && <Tag>可导出</Tag>}
                    {draft.governed && <Tag>用途：{PURPOSE_LABELS[draft.purposeCode]}</Tag>}
                  </div>
                  <p className="mt-0.5 text-sm text-ink-2">
                    {fieldConstraintText(draft)} · {VISIBILITY_LABELS[draft.visibilityCode]}
                    {draft.helpText ? ` · ${draft.helpText}` : ''}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex shrink-0">
                    <IconButton
                      label={`上移「${draft.label}」`}
                      size="sm"
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp size={16} />
                    </IconButton>
                    <IconButton
                      label={`下移「${draft.label}」`}
                      size="sm"
                      disabled={index === drafts.length - 1}
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown size={16} />
                    </IconButton>
                    <IconButton
                      label={`编辑「${draft.label}」`}
                      size="sm"
                      onClick={() => setEditing({ index, draft })}
                    >
                      <Pencil size={16} />
                    </IconButton>
                    <IconButton
                      label={`删除「${draft.label}」`}
                      size="sm"
                      className="text-danger"
                      onClick={() => setDeleting(index)}
                    >
                      <Trash2 size={16} />
                    </IconButton>
                  </div>
                )}
              </div>
            ))}
          </List>
        )}
      </Section>

      {canEdit && <SaveFeedback error={save.error} />}
      {canEdit && (
        <div className="flex gap-2 px-4">
          <Button
            variant="secondary"
            block
            disabled={!dirty || save.isPending}
            onClick={() => {
              save.reset();
              clearDraft();
              setEditing(null);
              setDeleting(null);
              setError(null);
            }}
          >
            放弃修改
          </Button>
          <Button variant="primary" block loading={save.isPending} disabled={!dirty || conflict} onClick={submit}>
            保存报名表
          </Button>
        </div>
      )}

      {canEdit && editing && (
        <FieldSheet
          draft={editing.draft}
          isNew={editing.index === -1}
          others={drafts.filter((_, position) => position !== editing.index)}
          onSave={apply}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmDialog
        open={canEdit && deletingDraft !== null}
        title={deletingDraft ? `删除题目「${deletingDraft.label}」` : '删除题目'}
        description="删除后保存，新报名不再看到该题目。已提交的报名仍保留原来的填写内容。"
        confirmLabel="删除题目"
        danger
        onConfirm={() => {
          setDrafts((current) => current.filter((_, position) => position !== deleting));
          setDeleting(null);
        }}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

function FormTab({ activityId, canEdit }: { activityId: string; canEdit: boolean }) {
  const form = useRegistrationForm(activityId);
  if (form.isPending) return <SkeletonList rows={4} />;
  if (form.isError && form.data === undefined)
    return <ErrorState title="报名表单加载失败" error={form.error} onRetry={() => void form.refetch()} />;
  return (
    <FormEditor
      key={activityId}
      activityId={activityId}
      form={form.data ?? null}
      canEdit={canEdit}
    />
  );
}

// ───────────────────────── 资格条件 ─────────────────────────

interface RuleDraft {
  id: string;
  ruleTypeCode: RuleType;
  enforcementCode: 'block' | 'warn';
  codes: string[];
  organizationIds: string[];
  standardIds: string;
  minYears: string;
  maxYears: string;
  warnScore: string;
  message: string;
}

interface RuleSetDraft {
  sessionId: string | null;
  positionId: string | null;
  version: number;
  rules: RuleDraft[];
}

const RULE_TYPES = Object.keys(RULE_TYPE_LABELS) as RuleType[];
const RULE_OPERATORS: Record<RuleType, Rule['operator']> = {
  grade: 'in',
  gender: 'in',
  organization: 'in_subtree',
  certificate: 'has_any',
  training: 'has_any',
  age: 'between',
  insurance: 'covers_activity',
};
const GENDER_CODES = Object.keys(GENDER);

let ruleSequence = 0;
function nextRuleId(): string {
  ruleSequence += 1;
  return `rule-${ruleSequence}`;
}

function parseStandards(value: string): string[] {
  return value
    .split(/[,，\s]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function toRuleDraft(rule: Rule, id: string): RuleDraft {
  return {
    id,
    ruleTypeCode: rule.ruleTypeCode,
    enforcementCode: rule.enforcementCode,
    codes: rule.codes ?? [],
    organizationIds: rule.organizationIds ?? [],
    standardIds: (rule.standardIds ?? []).join(', '),
    minYears: rule.minYears === null || rule.minYears === undefined ? '' : String(rule.minYears),
    maxYears: rule.maxYears === null || rule.maxYears === undefined ? '' : String(rule.maxYears),
    warnScore: rule.warnScore === null || rule.warnScore === undefined ? '' : String(rule.warnScore),
    message: rule.message ?? '',
  };
}

function newRuleDraft(): RuleDraft {
  return {
    id: nextRuleId(),
    ruleTypeCode: 'grade',
    enforcementCode: 'block',
    codes: [],
    organizationIds: [],
    standardIds: '',
    minYears: '',
    maxYears: '',
    warnScore: '10',
    message: '',
  };
}

function toRuleSetDraft(set: RuleSet): RuleSetDraft {
  return {
    sessionId: set.scope.sessionId,
    positionId: set.scope.positionId,
    version: set.version,
    rules: set.rules.map((rule, index) => toRuleDraft(rule,
      `stored:${set.scope.sessionId ?? ''}:${set.scope.positionId ?? ''}:${index}`)),
  };
}

function fromRuleDraft(draft: RuleDraft, sortOrder: number): AppActivityQualificationRuleInputDto {
  const base = {
    ruleTypeCode: draft.ruleTypeCode,
    enforcementCode: draft.enforcementCode,
    operator: RULE_OPERATORS[draft.ruleTypeCode],
    message: textOrNull(draft.message),
    sortOrder,
  };
  const warn = draft.enforcementCode === 'warn' ? { warnScore: num(draft.warnScore) ?? 0 } : {};
  switch (draft.ruleTypeCode) {
    case 'grade':
    case 'gender':
      return { ...base, ...warn, codes: [...new Set(draft.codes)].sort() };
    case 'organization':
      return { ...base, ...warn, organizationIds: [...new Set(draft.organizationIds)].sort() };
    case 'certificate':
    case 'training':
      return { ...base, ...warn, standardIds: parseStandards(draft.standardIds) };
    case 'age':
      return { ...base, ...warn, minYears: num(draft.minYears), maxYears: num(draft.maxYears) };
    default:
      return { ...base, ...warn };
  }
}

function validateRuleDraft(draft: RuleDraft): string | null {
  switch (draft.ruleTypeCode) {
    case 'grade':
    case 'gender':
      if (draft.codes.length === 0) return '请至少选一项';
      break;
    case 'organization':
      if (draft.organizationIds.length === 0) return '请至少选择一个组织';
      break;
    case 'certificate':
    case 'training':
      if (parseStandards(draft.standardIds).length === 0) return '请至少填写一个标准编号';
      break;
    case 'age': {
      for (const [label, value] of [
        ['最小周岁', draft.minYears],
        ['最大周岁', draft.maxYears],
      ] as const) {
        if (value.trim() !== '' && !isUint(value)) return `${label}须为非负整数`;
      }
      const min = num(draft.minYears);
      const max = num(draft.maxYears);
      if (min === null && max === null) return '请至少填写最小或最大周岁';
      if (min !== null && max !== null && min > max) return '最小周岁不能大于最大周岁';
      break;
    }
    default:
      break;
  }
  if (draft.enforcementCode === 'warn') {
    const score = num(draft.warnScore);
    if (score === null || !Number.isInteger(score) || score < 0 || score > 100)
      return '提醒分须为 0–100 的整数';
  }
  return null;
}

function scopeLabel(
  set: RuleSetDraft,
  sessions: Session[],
  sessionPositions: Record<string, SessionPosition[]>,
): string {
  if (set.sessionId === null) return '活动级';
  const session = sessions.find((candidate) => candidate.sessionId === set.sessionId);
  if (set.positionId === null) return `场次 · ${session?.name ?? '场次名称暂不可用'}`;
  const position = (sessionPositions[set.sessionId] ?? []).find(
    (candidate) => candidate.positionId === set.positionId,
  );
  return `岗位 · ${session?.name ?? '场次名称暂不可用'} / ${position?.name ?? '岗位名称暂不可用'}`;
}

function ruleSummary(draft: RuleDraft, organizations: AppActivityInitiationOrganizationOptionDto[]): string {
  switch (draft.ruleTypeCode) {
    case 'grade':
      return draft.codes.map((code) => labelOf(MEMBER_GRADE, code)).join('、');
    case 'gender':
      return draft.codes.map((code) => labelOf(GENDER, code)).join('、');
    case 'organization':
      return draft.organizationIds
        .map((id) => organizations.find((option) => option.organizationId === id)?.name ?? '组织名称暂不可用')
        .join('、');
    case 'certificate':
    case 'training':
      return `符合 ${parseStandards(draft.standardIds).length} 项标准中的任意一项`;
    case 'age':
      return `${draft.minYears.trim() || '不限'}–${draft.maxYears.trim() || '不限'} 周岁`;
    default:
      return '保险覆盖活动日期';
  }
}

function RuleSheet({
  draft,
  isNew,
  organizations,
  onSave,
  onClose,
}: {
  draft: RuleDraft;
  isNew: boolean;
  organizations: AppActivityInitiationOrganizationOptionDto[];
  onSave: (draft: RuleDraft) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [form, setForm] = useState<RuleDraft>(draft);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof RuleDraft>(key: K, value: RuleDraft[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  const toggle = (key: 'codes' | 'organizationIds', value: string) =>
    setForm((current) => ({
      ...current,
      [key]: current[key].includes(value)
        ? current[key].filter((item) => item !== value)
        : [...current[key], value],
    }));
  const knownOrganizations = new Set(organizations.map((option) => option.organizationId));
  const unknownOrganizations = form.organizationIds.filter((value) => !knownOrganizations.has(value));
  const isWarn = form.enforcementCode === 'warn';

  const submit = () => {
    const message = validateRuleDraft(form);
    setError(message);
    if (!message) onSave(form);
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={isNew ? '添加条件' : '编辑条件'}
      description="选“必须符合”时，不符合就不能报名。选“提醒”时可以报名，系统会提示并计入提醒分。"
      footer={
        <SheetFooter
          onClose={onClose}
          onSubmit={submit}
          submitLabel={isNew ? '添加条件' : '应用修改'}
          loading={false}
        />
      }
    >
      <div className="space-y-4">
        {error && <Notice tone="warn">{error}</Notice>}
        <Field label="条件类型" htmlFor={`${id}-type`} required>
          <Select
            id={`${id}-type`}
            value={form.ruleTypeCode}
            onChange={(event) => {
              const ruleTypeCode = event.target.value as RuleType;
              setError(null);
              // 不把等级码带入性别条件，也不沿用另一类证书的编号。
              setForm(current => ({
                ...current, ruleTypeCode, codes: [], organizationIds: [], standardIds: '', minYears: '', maxYears: '',
              }));
            }}
          >
            {RULE_TYPES.map((type) => (
              <option key={type} value={type}>
                {RULE_TYPE_LABELS[type]}
              </option>
            ))}
          </Select>
        </Field>
        <p className="text-sm text-ink-2">
          需要符合：{RULE_OPERATOR_LABELS[RULE_OPERATORS[form.ruleTypeCode]]}
        </p>

        {form.ruleTypeCode === 'grade' && (
          <GradeLimit value={form.codes} required onChange={codes => set('codes', codes)} />
        )}
        {form.ruleTypeCode === 'gender' && (
          <div className="space-y-2">
            <p className="text-sm font-medium text-ink">符合的性别</p>
            {GENDER_CODES.map((code) => (
              <Checkbox
                key={code}
                checked={form.codes.includes(code)}
                onChange={() => toggle('codes', code)}
                label={labelOf(GENDER, code)}
              />
            ))}
          </div>
        )}
        {form.ruleTypeCode === 'organization' && (
          <div className="space-y-2">
            <p className="text-sm font-medium text-ink">符合的组织（含下级）</p>
            {organizations.length === 0 && <p className="text-sm text-ink-2">暂时读不到可选组织。</p>}
            {organizations.map((option) => (
              <Checkbox
                key={option.organizationId}
                checked={form.organizationIds.includes(option.organizationId)}
                onChange={() => toggle('organizationIds', option.organizationId)}
                label={option.name}
                description={option.pathLabel}
              />
            ))}
            {unknownOrganizations.map((value, index) => (
              <Checkbox
                key={value}
                checked
                onChange={() => toggle('organizationIds', value)}
                label={`已不在可选列表的组织（第 ${index + 1} 个）`}
                description="取消勾选可移除"
              />
            ))}
          </div>
        )}
        {(form.ruleTypeCode === 'certificate' || form.ruleTypeCode === 'training') && (
          <details open={isNew || !form.standardIds} className="space-y-2">
            <summary className="cursor-pointer py-2">{isNew || !form.standardIds ? '填写标准编号（必填）' : '技术详情（仅排查用）'}</summary>
          <Field
            label="标准编号"
            htmlFor={`${id}-standards`}
            required
            hint="多个编号用逗号分隔，持有任意一项即可"
          >
            <Input
              id={`${id}-standards`}
              value={form.standardIds}
              onChange={(event) => set('standardIds', event.target.value)}
              placeholder="填写适用的标准编号"
            />
          </Field>
          </details>
        )}
        {form.ruleTypeCode === 'age' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="最小周岁" htmlFor={`${id}-min-age`} hint="选填">
              <Input
                id={`${id}-min-age`}
                inputMode="numeric"
                value={form.minYears}
                onChange={(event) => set('minYears', event.target.value)}
                placeholder="不限"
              />
            </Field>
            <Field label="最大周岁" htmlFor={`${id}-max-age`} hint="选填">
              <Input
                id={`${id}-max-age`}
                inputMode="numeric"
                value={form.maxYears}
                onChange={(event) => set('maxYears', event.target.value)}
                placeholder="不限"
              />
            </Field>
          </div>
        )}
        {form.ruleTypeCode === 'insurance' && (
          <p className="text-sm text-ink-2">将自动核对队员保险是否覆盖活动日期。</p>
        )}

        <div className="space-y-2">
          <p className="text-sm font-medium text-ink">强制方式</p>
          <Radio
            name={`${id}-enforcement`}
            value="block"
            checked={!isWarn}
            onChange={() => set('enforcementCode', 'block')}
            label="必须符合"
            description="不符合就不能提交报名"
          />
          <Radio
            name={`${id}-enforcement`}
            value="warn"
            checked={isWarn}
            onChange={() => set('enforcementCode', 'warn')}
            label="提醒"
            description="可以报名，提示后计入提醒分"
          />
        </div>
        {isWarn && (
          <Field label="提醒分" htmlFor={`${id}-score`} required hint="0–100 的整数">
            <Input
              id={`${id}-score`}
              inputMode="numeric"
              value={form.warnScore}
              onChange={(event) => set('warnScore', event.target.value)}
            />
          </Field>
        )}
        <Field label="给报名人的提示" htmlFor={`${id}-message`} hint="选填，给队员看的原因说明">
          <Textarea
            id={`${id}-message`}
            rows={2}
            value={form.message}
            onChange={(event) => set('message', event.target.value)}
          />
        </Field>
      </div>
    </Sheet>
  );
}

function RuleSetSheet({
  sessions,
  sessionPositions,
  existing,
  onCreate,
  onClose,
}: {
  sessions: Session[];
  sessionPositions: Record<string, SessionPosition[]>;
  existing: RuleSetDraft[];
  onCreate: (scope: { sessionId: string | null; positionId: string | null }) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [level, setLevel] = useState<'activity' | 'session' | 'position'>('activity');
  const [sessionId, setSessionId] = useState(sessions[0]?.sessionId ?? '');
  const [positionId, setPositionId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const positions = sessionPositions[sessionId] ?? [];

  const submit = () => {
    if (level !== 'activity' && !sessionId) {
      setError('请选择场次');
      return;
    }
    if (level === 'position' && !positionId) {
      setError('请选择岗位');
      return;
    }
    const scope = {
      sessionId: level === 'activity' ? null : sessionId,
      positionId: level === 'position' ? positionId : null,
    };
    if (existing.some((set) => set.sessionId === scope.sessionId && set.positionId === scope.positionId)) {
      setError('这里已经设置过条件，请直接点“添加条件”');
      return;
    }
    setError(null);
    onCreate(scope);
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title="添加一组条件"
      description="为整场活动、单个场次或岗位加条件。标为“必须符合”的条件需要全部满足。"
      footer={<SheetFooter onClose={onClose} onSubmit={submit} submitLabel="确定范围" loading={false} />}
    >
      <div className="space-y-4">
        {error && <Notice tone="warn">{error}</Notice>}
        <Field label="适用范围" htmlFor={`${id}-level`} required>
          <Select
            id={`${id}-level`}
            value={level}
            onChange={(event) => {
              setLevel(event.target.value as 'activity' | 'session' | 'position');
              setPositionId('');
            }}
          >
            <option value="activity">活动级</option>
            <option value="session">场次</option>
            <option value="position">场次岗位</option>
          </Select>
        </Field>
        {level !== 'activity' && (
          <Field label="场次" htmlFor={`${id}-session`} required>
            <Select
              id={`${id}-session`}
              value={sessionId}
              onChange={(event) => {
                setSessionId(event.target.value);
                setPositionId('');
              }}
            >
              {sessions.map((session) => (
                <option key={session.sessionId} value={session.sessionId}>
                  {session.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {level === 'position' && (
          <Field
            label="岗位"
            htmlFor={`${id}-position`}
            required
            hint={positions.length === 0 ? '这个场次还没有岗位' : undefined}
          >
            <Select
              id={`${id}-position`}
              value={positionId}
              onChange={(event) => setPositionId(event.target.value)}
            >
              <option value="">请选择岗位</option>
              {positions.map((position) => (
                <option key={position.positionId} value={position.positionId}>
                  {position.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Sheet>
  );
}

function submittedRuleSets(drafts: RuleSetDraft[]) {
  return drafts.filter((set) => set.rules.length > 0);
}

function RulesEditor({
  readCurrent,
  checking,
  activityId,
  ruleSets,
  sessions,
  sessionPositions,
  organizations,
  canEdit,
}: {
  activityId: string;
  ruleSets: RuleSet[];
  readCurrent: () => Promise<RuleSet[]>;
  checking: boolean;
  sessions: Session[];
  sessionPositions: Record<string, SessionPosition[]>;
  organizations: AppActivityInitiationOrganizationOptionDto[];
  canEdit: boolean;
}) {
  const invalidate = useInvalidateSetup(activityId);
  const [editingRule, changeEditingRule] = useState<{
    setIndex: number;
    ruleIndex: number;
    draft: RuleDraft;
  } | null>(null);
  const [deletingSet, changeDeletingSet] = useState<number | null>(null);
  const [addingSet, changeAddingSet] = useState(false);
  const { drafts, dirty, conflict, preserve, release, update: setDrafts, clear: clearDraft } =
    useSetupDraft(
      ruleSets.map(toRuleSetDraft),
      submittedRuleSets,
      addingSet || editingRule !== null || deletingSet !== null,
    );
  const setEditingRule = (next: typeof editingRule) => {
    if (next) startEdit();
    else release();
    changeEditingRule(next);
  };
  const setDeletingSet = (next: number | null) => {
    if (next !== null) startEdit();
    else release();
    changeDeletingSet(next);
  };
  const setAddingSet = (next: boolean) => {
    if (next) startEdit();
    else release();
    changeAddingSet(next);
  };
  const [error, setError] = useState<string | null>(null);

  const ruleCount = drafts.reduce((sum, set) => sum + set.rules.length, 0);
  const blockCount = drafts.reduce(
    (sum, set) => sum + set.rules.filter((rule) => rule.enforcementCode === 'block').length,
    0,
  );

  const save = useAppMutation({
    mutationFn: async () => {
      // 全量替换前再次比较版本，避免另一端保存的等级限制被旧表单清空。
      const current = await readCurrent();
      if (JSON.stringify(current) !== JSON.stringify(ruleSets))
        throw new Error('资格条件已经变化，请核对后重新保存。');
      const sets = submittedRuleSets(drafts).map((set) => ({
        scope: { sessionId: set.sessionId, positionId: set.positionId },
        rules: set.rules.map((rule, index) => fromRuleDraft(rule, index)),
      }));
      return (
        await api.app.AppManagedActivitiesControllerPutQualificationRules(activityId, {
          // 包括已从表单移除的范围，保存时也要核对另一端是否刚改过。
          expectedVersions: ruleSets.map(({ scope, version }) => ({ scope, version })),
          ruleSets: sets,
        })
      ).data;
    },
    showErrorToast: false,
    successMessage: '资格条件已保存',
    onError: async (cause) => {
      if (isApiError(cause) && cause.code === 20255) {
        // 只刷新比较基准。useSetupDraft 保留输入，要求用户核对后自行放弃修改。
        await readCurrent().catch(() => undefined);
      }
    },
    onSuccess: async () => {
      await invalidate();
      clearDraft();
    },
  });

  const checkingRules = checking || save.isPending;

  function startEdit() {
    // 如果两端的改动已经一致，下一次编辑不再展示上一次的保存错误。
    if (!dirty && save.isError) save.reset();
    preserve();
  }

  const applyRule = (draft: RuleDraft) => {
    if (!editingRule) return;
    const { setIndex, ruleIndex } = editingRule;
    setDrafts((current) =>
      current.map((set, index) => {
        if (index !== setIndex) return set;
        const rules =
          ruleIndex === -1
            ? [...set.rules, draft]
            : set.rules.map((rule, position) => (position === ruleIndex ? draft : rule));
        return { ...set, rules };
      }),
    );
    setEditingRule(null);
    setError(null);
  };

  const createSet = (scope: { sessionId: string | null; positionId: string | null }) => {
    const index = drafts.length;
    setDrafts((current) => [...current, { ...scope, version: 0, rules: [] }]);
    setAddingSet(false);
    setEditingRule({ setIndex: index, ruleIndex: -1, draft: newRuleDraft() });
  };

  const submit = () => {
    if (conflict || checkingRules) return;
    for (const set of drafts) {
      if (set.rules.length === 0) continue;
      for (const rule of set.rules) {
        const message = validateRuleDraft(rule);
        if (message) {
          setError(`${scopeLabel(set, sessions, sessionPositions)}：${message}`);
          return;
        }
      }
    }
    setError(null);
    save.mutate();
  };

  const deleting = deletingSet === null ? null : (drafts[deletingSet] ?? null);

  return (
    <div className="space-y-6">
      {conflict && (
        <p role="alert" className="px-4 text-sm text-warn-ink">
          这份资格条件刚被别人修改，你的修改已保留。核对后可用「放弃修改」重新载入最新版本。
        </p>
      )}
      <div className="px-4">
        <Card>
          <HeroFigure
            label="资格条件"
            value={ruleCount}
            unit="条"
            caption={`${drafts.length} 组 · 必须符合 ${blockCount} 条 · 提醒 ${ruleCount - blockCount} 条`}
          />
        </Card>
      </div>
      {error && (
        <div className="px-4">
          <Notice tone="warn">{error}</Notice>
        </div>
      )}

      <Section
        title="适用范围"
        hint="整场活动的条件适用于所有报名。选了场次或岗位，还要符合对应的条件。"
        action={
          canEdit && drafts.length>0 && (
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus size={16} />}
              disabled={checkingRules}
              onClick={() => setAddingSet(true)}
            >
              添加一组条件
            </Button>
          )
        }
      >
        {drafts.length === 0 ? (
          <Card>
            <EmptyState
              title="还没有资格条件"
              description="可按队员等级、证书、年龄等设置报名条件。活动原有的报名方式和其他限制照常生效。"
              className="py-8"
              action={
                canEdit && (
                  <Button
                    variant="primary"
                    size="sm"
                    icon={<Plus size={16} />}
                    disabled={checkingRules}
                    onClick={() => setAddingSet(true)}
                  >
                    添加一组条件
                  </Button>
                )
              }
            />
          </Card>
        ) : (
          <div className="space-y-3">
            {drafts.map((set, setIndex) => (
              <Card key={`${set.sessionId ?? 'activity'}:${set.positionId ?? ''}`} flush>
                <div className="p-4">
                  <CardHeader
                    title={scopeLabel(set, sessions, sessionPositions)}
                    subtitle={set.version > 0 ? `版本 ${set.version}` : '本次新增，尚未保存'}
                    action={
                      canEdit && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="text-danger"
                          disabled={checkingRules}
                          onClick={() => setDeletingSet(setIndex)}
                        >
                          移除这组条件
                        </Button>
                      )
                    }
                  />
                </div>
                <div className="border-t border-hairline">
                  {set.rules.length === 0 ? (
                    <p className="px-4 py-3 text-sm text-ink-2">
                      请加一条条件。留空并保存会去掉这组限制。
                    </p>
                  ) : (
                    <div className="divide-y divide-hairline">
                      {set.rules.map((rule, ruleIndex) => (
                        <div key={rule.id} className="flex items-start gap-3 px-4 py-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-base font-medium text-ink">
                                {RULE_TYPE_LABELS[rule.ruleTypeCode]}
                              </span>
                              <StatusBadge tone={toneOf(ENFORCEMENT, rule.enforcementCode)}>
                                {labelOf(ENFORCEMENT, rule.enforcementCode)}
                              </StatusBadge>
                              {rule.enforcementCode === 'warn' && <Tag>提醒分 {rule.warnScore}</Tag>}
                            </div>
                            <p className="mt-0.5 text-sm text-ink-2">
                              {RULE_OPERATOR_LABELS[RULE_OPERATORS[rule.ruleTypeCode]]}：
                              {ruleSummary(rule, organizations)}
                            </p>
                            {rule.message && (
                              <p className="mt-0.5 text-sm text-ink-2">提示：{rule.message}</p>
                            )}
                          </div>
                          {canEdit && (
                            <div className="flex shrink-0">
                              <IconButton
                                label={`编辑${RULE_TYPE_LABELS[rule.ruleTypeCode]}`}
                                size="sm"
                                disabled={checkingRules}
                                onClick={() => setEditingRule({ setIndex, ruleIndex, draft: rule })}
                              >
                                <Pencil size={16} />
                              </IconButton>
                              <IconButton
                                label={`删除${RULE_TYPE_LABELS[rule.ruleTypeCode]}`}
                                size="sm"
                                className="text-danger"
                                disabled={checkingRules}
                                onClick={() =>
                                  setDrafts((current) =>
                                    current.map((candidate, index) =>
                                      index === setIndex
                                        ? {
                                            ...candidate,
                                            rules: candidate.rules.filter(
                                              (_, position) => position !== ruleIndex,
                                            ),
                                          }
                                        : candidate,
                                    ),
                                  )
                                }
                              >
                                <Trash2 size={16} />
                              </IconButton>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {canEdit && (
                    <div className="px-4 py-2.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Plus size={16} />}
                        className="-ml-3"
                        disabled={checkingRules}
                        onClick={() => setEditingRule({ setIndex, ruleIndex: -1, draft: newRuleDraft() })}
                      >
                        添加条件
                      </Button>
                    </div>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}
      </Section>

      {/* 已同步一致时无需重试。仍有冲突时，保留上方核对提示和未保存的输入。 */}
      {canEdit && dirty && !conflict && (
        <SaveFeedback error={save.error} />
      )}
      {canEdit && (
        <div className="flex gap-2 px-4">
          <Button
            variant="secondary"
            block
            disabled={!dirty || checkingRules}
            onClick={() => {
              save.reset();
              clearDraft();
              setEditingRule(null);
              setDeletingSet(null);
              setAddingSet(false);
              setError(null);
            }}
          >
            放弃修改
          </Button>
          <Button variant="primary" block loading={save.isPending} disabled={!dirty || conflict || checkingRules} onClick={submit}>
            保存资格条件
          </Button>
        </div>
      )}

      {addingSet && (
        <RuleSetSheet
          sessions={sessions}
          sessionPositions={sessionPositions}
          existing={drafts}
          onCreate={createSet}
          onClose={() => setAddingSet(false)}
        />
      )}
      {editingRule && (
        <RuleSheet
          draft={editingRule.draft}
          isNew={editingRule.ruleIndex === -1}
          organizations={organizations}
          onSave={applyRule}
          onClose={() => setEditingRule(null)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? `移除这组条件「${scopeLabel(deleting, sessions, sessionPositions)}」` : '移除这组条件'}
        description="保存后只移除这组条件，其他报名限制仍生效。"
        confirmLabel="移除这组条件"
        danger
        onConfirm={() => {
          setDrafts((current) => current.filter((_, index) => index !== deletingSet));
          setDeletingSet(null);
        }}
        onCancel={() => setDeletingSet(null)}
      />
    </div>
  );
}

export function RulesTab({ activityId, canEdit }: { activityId: string; canEdit: boolean }) {
  const rules = useQualificationRules(activityId);
  const sessions = useSetupSessions(activityId);
  const organizations = useOrganizationOptions(canEdit);
  const sessionList = sessions.data ?? [];
  const positionResults = useSetupSessionPositions(
    activityId,
    sessionList.map((session) => session.sessionId),
  );

  if (
    !rules.isFetchedAfterMount ||
    rules.isPending ||
    sessions.isPending ||
    positionResults.some((result) => result.isPending)
  )
    return <SkeletonList rows={4} />;
  const retry = rules.isError ? (
    <ErrorState title="资格条件加载失败" error={rules.error} onRetry={() => void rules.refetch()} />
  ) : null;
  if (!rules.data) return retry;

  const sessionPositions: Record<string, SessionPosition[]> = {};
  sessionList.forEach((session, index) => {
    sessionPositions[session.sessionId] = positionResults[index]?.data ?? [];
  });

  return (
    <>
      {retry}
      {/* 断网重读失败时保留编辑中的内容，但不展示或提交旧条件。 */}
      <div hidden={rules.isError}>
        <RulesEditor
          key={activityId}
          activityId={activityId}
          checking={rules.isFetching || rules.isError}
          readCurrent={async () => {
            const latest = await rules.refetch({ throwOnError: true });
            if (!latest.data) throw new Error('未能读取最新资格条件');
            return latest.data.ruleSets;
          }}
          ruleSets={rules.data.ruleSets}
          sessions={sessionList}
          sessionPositions={sessionPositions}
          organizations={organizations.data ?? []}
          canEdit={canEdit}
        />
      </div>
    </>
  );
}

// ───────────────────────── 规则与模板解析 ─────────────────────────

interface PolicyScopeTarget {
  layerCode: 'activity' | 'session' | 'position';
  sessionId: string | null;
  positionId: string | null;
  label: string;
}

interface PolicyOptionView {
  policyId: string;
  versionId: string;
  definitionHash: string;
  policyName: string;
  policyCode: string;
  effectiveFrom: string;
  effectiveUntil: string | null;
  evaluatorVersion?: number;
}

interface PolicyItemView {
  layerCode: PolicyScopeTarget['layerCode'] | 'template';
  sessionId: string | null;
  positionId: string | null;
  mode: 'inherit' | 'explicit';
  pointer: { policyId: string; versionId: string; definitionHash: string } | null;
}

function toOptionView(
  option: AppActivityTimePolicyOptionDto | AppActivityContributionPolicyOptionDto,
): PolicyOptionView {
  return {
    policyId: option.policyId,
    versionId: option.versionId,
    definitionHash: option.definitionHash,
    policyName: option.policyName,
    policyCode: option.policyCode,
    effectiveFrom: option.effectiveFrom,
    effectiveUntil: option.effectiveUntil,
    evaluatorVersion: 'evaluatorVersion' in option ? option.evaluatorVersion : undefined,
  };
}

function timeItems(selection: AppActivityTimePolicySelectionResponseDto | undefined): PolicyItemView[] {
  return (selection?.items ?? []).map((item) => ({
    layerCode: item.scope.layerCode,
    sessionId: asText(item.scope.sessionId),
    positionId: asText(item.scope.positionId),
    mode: item.selection.mode,
    pointer: item.selection.mode === 'explicit' && item.selection.pointer ? item.selection.pointer : null,
  }));
}

function contributionItems(
  selection: AppActivityContributionPolicySelectionResponseDto | undefined,
): PolicyItemView[] {
  return (selection?.items ?? []).map((item) => ({
    layerCode: item.scope.layerCode,
    sessionId: item.scope.sessionId,
    positionId: item.scope.positionId,
    mode: item.selection.mode,
    pointer: item.selection.mode === 'explicit' && item.selection.pointer ? item.selection.pointer : null,
  }));
}

function sameScope(item: PolicyItemView, target: PolicyScopeTarget): boolean {
  return (
    item.layerCode === target.layerCode &&
    item.sessionId === target.sessionId &&
    item.positionId === target.positionId
  );
}

function resolveTimePolicy(items: PolicyItemView[], targets: PolicyScopeTarget[], target: PolicyScopeTarget) {
  const activity = target.layerCode !== 'activity'
    ? targets.find((candidate) => candidate.layerCode === 'activity')
    : undefined;
  const session = target.layerCode === 'position'
    ? targets.find((candidate) => candidate.layerCode === 'session' && candidate.sessionId === target.sessionId)
    : undefined;
  for (const scope of [target, session, activity]) {
    if (!scope) continue;
    const pointer = items.find((item) => sameScope(item, scope))?.pointer;
    if (pointer) return { versionId: pointer.versionId, sourceLabel: scope.label };
  }
  const template = items.find((item) => item.layerCode === 'template')?.pointer;
  return template ? { versionId: template.versionId, sourceLabel: '模板默认' } : null;
}

function readResolvedContributionPolicy(
  selection: AppActivityContributionPolicySelectionResponseDto | undefined,
  target: PolicyScopeTarget,
) {
  for (const row of selection?.resolved ?? []) {
    const entry = asRecord(row);
    const scope = asRecord(entry?.scope);
    if (scope?.layerCode !== target.layerCode || scope.sessionId !== target.sessionId || scope.positionId !== target.positionId)
      continue;
    if (entry?.pointer === null) return null;
    const versionId = asText(asRecord(entry?.pointer)?.versionId);
    const source = entry?.sourceLayerCode;
    if (!versionId) return undefined;
    if (source === 'template') return { versionId, sourceLabel: '模板默认' };
    if (source === 'activity') return { versionId, sourceLabel: '活动' };
    if (source === 'position') return { versionId, sourceLabel: target.label };
    return undefined;
  }
  return undefined;
}

function policyOptionLabel(option: PolicyOptionView) {
  const until = option.effectiveUntil ? ` – ${fmtDateTime(option.effectiveUntil)}` : ' 起';
  return `${option.policyName} · ${fmtDateTime(option.effectiveFrom)}${until}`;
}

function PolicyScopeSheet({
  kind,
  activityId,
  target,
  current,
  revision,
  options,
  optionsLoading,
  optionsError,
  onRetryOptions,
  onClose,
}: {
  kind: PolicyKind;
  activityId: string;
  target: PolicyScopeTarget;
  current: PolicyItemView | null;
  revision: number;
  options: PolicyOptionView[];
  optionsLoading: boolean;
  optionsError: unknown;
  onRetryOptions: () => void;
  onClose: () => void;
}) {
  const id = useId();
  const invalidate = useInvalidateSetup(activityId);
  const commandKey = useSetupCommandKey();
  const allowInherit = !(kind === 'contribution' && target.layerCode === 'activity');
  const [mode, setMode] = useState<'inherit' | 'explicit'>(
    current?.mode ?? (allowInherit ? 'inherit' : 'explicit'),
  );
  const [versionId, setVersionId] = useState(current?.pointer?.versionId ?? '');
  const [error, setError] = useState<string | null>(null);
  const selectedOption = options.find((option) => option.versionId === versionId);
  const currentPointer = current?.pointer ?? null;
  const currentMissing =
    currentPointer !== null && !options.some((option) => option.versionId === currentPointer.versionId);

  const mutation = useAppMutation({
    mutationFn: async () => {
      const selected = options.find((option) => option.versionId === versionId) ?? null;
      const intent = `${kind}:${target.layerCode}:${target.sessionId ?? ''}:${target.positionId ?? ''}:${mode}:${versionId}:${revision}`;
      const operationKey = commandKey.next(intent);
      if (kind === 'time') {
        const selection: AppActivityTimePolicySelectionValueDto =
          mode === 'explicit' && selected
            ? {
                mode: 'explicit',
                pointer: {
                  policyId: selected.policyId,
                  versionId: selected.versionId,
                  definitionHash: selected.definitionHash,
                },
              }
            : { mode: 'inherit', pointer: null as unknown as AppActivityTimePolicyPointerDto };
        const scope = {
          layerCode: target.layerCode,
          sessionId: target.sessionId as unknown as Record<string, unknown> | null,
          positionId: target.positionId as unknown as Record<string, unknown> | null,
        };
        return (
          await api.app.AppManagedActivityTimePolicySelectionControllerPatch(activityId, {
            operationKey,
            expectedRevision: revision,
            changes: [{ scope, selection }],
          })
        ).data;
      }
      const selection: AppActivityContributionPolicySelectionValueDto =
        mode === 'explicit' && selected
          ? {
              mode: 'explicit',
              pointer: {
                policyId: selected.policyId,
                versionId: selected.versionId,
                definitionHash: selected.definitionHash,
                evaluatorVersion: selected.evaluatorVersion ?? 0,
              },
            }
          : { mode: 'inherit', pointer: null as unknown as AppActivityContributionPolicyPointerDto };
      const scope = {
        layerCode: target.layerCode === 'activity' ? ('activity' as const) : ('position' as const),
        sessionId: target.sessionId,
        positionId: target.positionId,
      };
      return (
        await api.app.AppManagedActivityContributionPolicySelectionControllerPatch(activityId, {
          operationKey,
          expectedRevision: revision,
          changes: [{ scope, selection }],
        })
      ).data;
    },
    successMessage: '规则已保存',
    onSuccess: () => {
      commandKey.reset();
      void invalidate();
      onClose();
    },
    onError: () => {
      void invalidate();
    },
  });

  const submit = () => {
    if (mode === 'explicit') {
      const selected = options.find((option) => option.versionId === versionId);
      if (!selected) {
        setError('请选择一条规则');
        return;
      }
      if (kind === 'contribution' && selected.evaluatorVersion === undefined) {
        setError('这条贡献分规则的信息不完整，请选择其他规则');
        return;
      }
    }
    setError(null);
    mutation.mutate();
  };

  const inheritDescription =
    target.layerCode === 'position'
      ? kind === 'time'
        ? '沿用场次规则。场次未单独设置时，沿用活动规则'
        : '沿用活动的贡献分规则'
      : target.layerCode === 'session'
        ? '沿用活动规则'
        : '沿用活动模板中的规则';

  return (
    <Sheet
      open
      onClose={onClose}
      title={`设置${kind === 'time' ? '时长' : '贡献分'}规则`}
      description={`${target.label} · 按第 ${revision} 版保存`}
      footer={
        <SheetFooter
          onClose={onClose}
          onSubmit={submit}
          submitLabel="保存规则"
          loading={mutation.isPending}
        />
      }
    >
      <div className="space-y-4">
        {error && <Notice tone="warn">{error}</Notice>}
        {Boolean(optionsError) && (
          <Notice tone="warn">
            暂时读不到可选规则。
            <div className="mt-2">
              <Button variant="secondary" size="sm" onClick={onRetryOptions}>
                重新加载
              </Button>
            </div>
          </Notice>
        )}
        <div className="space-y-2">
          <Radio
            name={`${id}-mode`}
            value="inherit"
            checked={mode === 'inherit'}
            disabled={!allowInherit}
            onChange={() => setMode('inherit')}
            label="沿用默认规则"
            description={allowInherit ? inheritDescription : '请为活动单独选择贡献分规则'}
          />
          <Radio
            name={`${id}-mode`}
            value="explicit"
            checked={mode === 'explicit'}
            onChange={() => setMode('explicit')}
            label="指定规则"
            description="为这个范围单独设置规则"
          />
        </div>
        {mode === 'explicit' && (
          <Field
            label={kind === 'time' ? '时长规则' : '贡献分规则'}
            htmlFor={`${id}-version`}
            required
            hint={
              optionsLoading ? '正在读取可选规则…' : selectedOption ? (
                <span className="break-words">已选：{policyOptionLabel(selectedOption)}</span>
              ) : '只列出活动期间生效的规则'
            }
          >
            <Select
              id={`${id}-version`}
              value={versionId}
              onChange={(event) => setVersionId(event.target.value)}
            >
              <option value="">请选择规则</option>
              {currentMissing && currentPointer && (
                <option value={currentPointer.versionId}>
                  保留当前选择
                </option>
              )}
              {options.map((option) => (
                <option key={option.versionId} value={option.versionId}>
                  {policyOptionLabel(option)}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Sheet>
  );
}

function PolicyCard({
  kind,
  activityId,
  activity,
  timeSelection,
  contributionSelection,
  loading,
  error,
  onRetry,
  targets,
  canEdit,
}: {
  kind: PolicyKind;
  activityId: string;
  activity: AppManagedActivityProjectionDto;
  timeSelection: AppActivityTimePolicySelectionResponseDto | undefined;
  contributionSelection: AppActivityContributionPolicySelectionResponseDto | undefined;
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  targets: PolicyScopeTarget[];
  canEdit: boolean;
}) {
  const [editing, setEditing] = useState<PolicyScopeTarget | null>(null);
  const timeOptionsQuery = useTimePolicyOptions(
    kind === 'time' ? activity.organizationId : undefined,
    activity.startAt,
    activity.endAt,
  );
  const contributionOptionsQuery = useContributionPolicyOptions(
    kind === 'contribution' ? activity.organizationId : undefined,
    activity.startAt,
    activity.endAt,
  );
  const optionsQuery = kind === 'time' ? timeOptionsQuery : contributionOptionsQuery;
  const options: PolicyOptionView[] = [];
  if (kind === 'time') options.push(...(timeOptionsQuery.data ?? []).map(toOptionView));
  else options.push(...(contributionOptionsQuery.data ?? []).map(toOptionView));

  if (loading) return <SkeletonList rows={3} />;
  if (error)
    return (
      <ErrorState
        title={`${kind === 'time' ? '时长' : '贡献分'}规则加载失败`}
        error={error}
        onRetry={onRetry}
      />
    );

  const selection = kind === 'time' ? timeSelection : contributionSelection;
  const items = kind === 'time' ? timeItems(timeSelection) : contributionItems(contributionSelection);
  const summary = selection?.resolutionSummary ?? {};
  const targetCount = asNumber(summary.targetCount) ?? 0;
  const resolvedCount = asNumber(summary.resolvedTargetCount) ?? 0;
  const optionName = (versionId: string) =>
    options.find((option) => option.versionId === versionId)?.policyName ?? '规则名称暂不可用';

  return (
    <Card flush>
      <div className="p-4">
        <CardHeader
          title={kind === 'time' ? '时长规则' : '贡献分规则'}
          subtitle={`已确认适用规则 ${resolvedCount} / ${targetCount} 个范围`}
        />
      </div>
      {items.length === 0 ? (
        <div className="border-t border-hairline">
          <EmptyState
            title={kind === 'time' ? '还没有选择时长规则' : '还没有选择贡献分规则'}
            description="先为活动选择规则，场次和岗位可以沿用。"
            className="py-8"
            action={
              canEdit && (
                <Button variant="primary" size="sm" onClick={() => setEditing(targets[0])}>
                  设置活动规则
                </Button>
              )
            }
          />
        </div>
      ) : (
        <div className="divide-y divide-hairline border-t border-hairline">
          {targets.map((target) => {
            const item = items.find((candidate) => sameScope(candidate, target)) ?? null;
            const resolved = kind === 'time'
              ? resolveTimePolicy(items, targets, target)
              : readResolvedContributionPolicy(contributionSelection, target);
            // 保存「沿用默认规则」时会移除本级覆盖行。仅有实际解析结果时，缺行才代表有效继承。
            const unset = item === null && !resolved;
            return (
              <div
                key={`${target.layerCode}:${target.sessionId ?? ''}:${target.positionId ?? ''}`}
                className="flex items-start gap-3 px-4 py-3.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-medium text-ink">{target.label}</span>
                    <Tag>{unset ? '未设置' : item?.mode === 'explicit' ? '指定规则' : '沿用默认规则'}</Tag>
                  </div>
                  <p className="mt-0.5 text-sm text-ink-2">
                    {item?.mode === 'explicit' && item.pointer
                      ? optionName(item.pointer.versionId)
                      : unset
                        ? '还没有选择'
                        : '这个范围不单独指定规则'}
                  </p>
                  <p className="mt-0.5 text-sm text-ink-2">
                    {resolved
                      ? `生效：${optionName(resolved.versionId)}（来源：${resolved.sourceLabel}）`
                      : resolved === null
                        ? '还没有适用的规则'
                        : '暂时无法核对这里生效的规则'}
                  </p>
                </div>
                {canEdit && (
                  <Button variant="secondary" size="sm" onClick={() => setEditing(target)}>
                    修改
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {editing && (
        <PolicyScopeSheet
          key={`${kind}:${editing.layerCode}:${editing.sessionId ?? ''}:${editing.positionId ?? ''}`}
          kind={kind}
          activityId={activityId}
          target={editing}
          current={items.find((candidate) => sameScope(candidate, editing)) ?? null}
          revision={selection?.revision ?? 0}
          options={options}
          optionsLoading={optionsQuery.isPending}
          optionsError={optionsQuery.error}
          onRetryOptions={() => void optionsQuery.refetch()}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  );
}

interface ResolutionField {
  key: string;
  label: string;
}

const ACTIVITY_RESOLUTION_FIELDS: ResolutionField[] = [
  { key: 'registrationModeCode', label: '报名方式' },
  { key: 'locationRequired', label: '定位要求' },
  { key: 'checkInRadiusMeters', label: '签到半径' },
  { key: 'archiveWaitingDays', label: '归档等待' },
];
const SESSION_RESOLUTION_FIELDS: ResolutionField[] = [
  { key: 'locationRequired', label: '定位要求' },
  { key: 'radiusMeters', label: '签到半径' },
  { key: 'lateGraceMinutes', label: '迟到宽限' },
  { key: 'earlyLeaveThresholdMinutes', label: '早退阈值' },
];
const POSITION_RESOLUTION_FIELDS: ResolutionField[] = [
  { key: 'locationRequired', label: '定位要求' },
  { key: 'radiusMeters', label: '签到半径' },
];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function resolutionValue(value: unknown, key: string): string {
  switch (key) {
    case 'registrationModeCode':
      return labelOf(REGISTRATION_MODE, value);
    case 'locationRequired':
      return value === true ? '要求' : value === false ? '不要求' : '—';
    case 'checkInRadiusMeters':
    case 'radiusMeters':
      return typeof value === 'number' ? `${value} 米` : '不设半径';
    case 'archiveWaitingDays':
      return typeof value === 'number' ? `${value} 天` : '—';
    case 'lateGraceMinutes':
    case 'earlyLeaveThresholdMinutes':
      return typeof value === 'number' ? `${value} 分钟` : '—';
    default:
      return typeof value === 'string' ? fmtDateTime(value) : '—';
  }
}

function ResolutionRows({
  record,
  fields,
  className,
}: {
  record: Record<string, unknown>;
  fields: ResolutionField[];
  className?: string;
}) {
  const items = fields.flatMap((field) => {
    const entry = asRecord(record[field.key]);
    if (!entry) return [];
    const source = typeof entry.source === 'string' ? entry.source : '';
    return [
      {
        label: field.label,
        value: (
          <span className="inline-flex flex-wrap items-center justify-end gap-2">
            {resolutionValue(entry.value, field.key)}
            <StatusBadge tone={toneOf(RESOLUTION_SOURCE, source)}>
              {labelOf(RESOLUTION_SOURCE, source)}
            </StatusBadge>
          </span>
        ),
      },
    ];
  });
  if (items.length === 0) return <p className="text-sm text-ink-2">没有可展示的默认值。</p>;
  return <KeyValue items={items} className={className} />;
}

function TemplateSection({
  query,
  sessionList,
  positionsBySession,
}: {
  query: ReturnType<typeof useTemplateResolution>;
  sessionList: Session[];
  positionsBySession: Map<string, SessionPosition[]>;
}) {
  if (query.isPending) {
    return (
      <Section title="模板解析" hint="最终生效的默认值与来源，只读">
        <SkeletonList rows={3} />
      </Section>
    );
  }
  if (query.isError) {
    return (
      <Section title="模板解析" hint="最终生效的默认值与来源，只读">
        <ErrorState title="模板解析加载失败" error={query.error} onRetry={() => void query.refetch()} />
      </Section>
    );
  }
  const data: ActivityTemplateResolutionResponseDto | undefined = query.data;
  const sessions = data?.sessions ?? [];
  return (
    <Section title="模板解析" hint="最终生效的默认值与来源，只读">
      <div className="space-y-3">
        <Card>
          <CardHeader
            title="活动级"
            subtitle={data?.templateVersionId ? '已使用活动模板' : '未使用模板'}
          />
          <ResolutionRows
            className="mt-2"
            record={data?.activity ?? {}}
            fields={ACTIVITY_RESOLUTION_FIELDS}
          />
        </Card>
        {sessions.length === 0 ? (
          <Card>
            <EmptyState
              title="没有场次"
              description="新增场次后，这里会显示每个场次与岗位的默认值来源。"
              className="py-8"
            />
          </Card>
        ) : (
          sessions.map((session, index) => {
            const sessionId = asText(session.sessionId);
            const liveSession = sessionList.find((row) => row.sessionId === sessionId);
            const positions = Array.isArray(session.positions) ? session.positions : [];
            const livePositions = sessionId ? positionsBySession.get(sessionId) ?? [] : [];
            return (
              <Card key={sessionId ?? index} flush>
                <div className="p-4">
                  <CardHeader
                    title={`场次 · ${liveSession?.name ?? asText(session.name) ?? '未命名场次'}`}
                    subtitle={fmtRange(liveSession?.startAt ?? asText(session.startAt), liveSession?.endAt ?? asText(session.endAt))}
                  />
                  <ResolutionRows
                    className="mt-2"
                    record={asRecord(session.resolution) ?? {}}
                    fields={SESSION_RESOLUTION_FIELDS}
                  />
                </div>
                {positions.length > 0 && (
                  <div className="border-t border-hairline px-4 py-3">
                    <p className="text-sm font-medium text-ink-2">岗位</p>
                    <div className="divide-y divide-hairline">
                      {positions.map((raw, positionIndex) => {
                        const position = asRecord(raw);
                        if (!position) return null;
                        const positionId = asText(position.positionId);
                        const livePosition = livePositions.find((row) => row.positionId === positionId);
                        return (
                          <div key={positionId ?? positionIndex} className="py-2.5">
                            <p className="text-base font-medium text-ink">
                              {livePosition?.name ?? asText(position.name) ?? '未命名岗位'}
                            </p>
                            <ResolutionRows
                              record={asRecord(position.resolution) ?? {}}
                              fields={POSITION_RESOLUTION_FIELDS}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </Card>
            );
          })
        )}
      </div>
    </Section>
  );
}

function PolicyTab({
  activityId,
  activity,
  canEdit,
}: {
  activityId: string;
  activity: AppManagedActivityProjectionDto;
  canEdit: boolean;
}) {
  const sessions = useSetupSessions(activityId);
  const sessionList = sessions.data ?? [];
  const positionResults = useSetupSessionPositions(
    activityId,
    sessionList.map((session) => session.sessionId),
  );
  const time = useTimePolicySelection(activityId);
  const contribution = useContributionPolicySelection(activityId);
  const template = useTemplateResolution(activityId);

  const targets: PolicyScopeTarget[] = [
    { layerCode: 'activity', sessionId: null, positionId: null, label: '活动' },
  ];
  const positionsBySession = new Map<string, SessionPosition[]>();
  sessionList.forEach((session, index) => {
    const positions = positionResults[index]?.data ?? [];
    positionsBySession.set(session.sessionId, positions);
    targets.push({
      layerCode: 'session',
      sessionId: session.sessionId,
      positionId: null,
      label: `场次 · ${session.name}`,
    });
    for (const position of positions) {
      targets.push({
        layerCode: 'position',
        sessionId: session.sessionId,
        positionId: position.positionId,
        label: `岗位 · ${session.name} / ${position.name}`,
      });
    }
  });
  const contributionTargets = targets.filter((target) => target.layerCode !== 'session');

  return (
    <div className="space-y-6">
      {(!!time.data?.revision || !!contribution.data?.revision) && <div className="px-4">
        <Card>
          <HeroFigure
            label="时长规则"
            value={time.data?.revision ?? 0}
            unit="版"
            caption={`贡献分规则第 ${contribution.data?.revision ?? 0} 版 · 时长 ${targets.length} 个范围 · 贡献 ${contributionTargets.length} 个范围`}
          />
        </Card>
      </div>}
      <div className="px-4">
        <PolicyCard
          kind="time"
          activityId={activityId}
          activity={activity}
          timeSelection={time.data}
          contributionSelection={contribution.data}
          loading={time.isPending}
          error={time.error}
          onRetry={() => void time.refetch()}
          targets={targets}
          canEdit={canEdit}
        />
      </div>
      <div className="px-4">
        <PolicyCard
          kind="contribution"
          activityId={activityId}
          activity={activity}
          timeSelection={time.data}
          contributionSelection={contribution.data}
          loading={contribution.isPending}
          error={contribution.error}
          onRetry={() => void contribution.refetch()}
          targets={contributionTargets}
          canEdit={canEdit}
        />
      </div>
      <TemplateSection query={template} sessionList={sessionList} positionsBySession={positionsBySession} />
    </div>
  );
}

// ───────────────────────── 页面 ─────────────────────────

export default function ActivitySetupPage() {
  const { activityId } = useParams<{ activityId: string }>();
  const [search, setSearch] = useSearchParams();
  const { state } = useLocation();
  const navigate = useNavigate();
  const back = activityId && state?.managedDetailId === activityId
    ? () => navigate(-1)
    : `/manage/activities/${activityId ?? ''}`;
  const tab = TAB_OPTIONS.find(({ value }) => value === search.get('tab'))?.value ?? 'structure';
  const setTab = (value: TabKey) =>
    setSearch(
      (current) => {
        const next = new URLSearchParams(current);
        next.set('tab', value);
        return next;
      },
      { replace: true, state },
    );
  const detail = useSetupActivity(activityId);
  const activity = detail.isSuccess && detail.isFetchedAfterMount ? detail.data.activity : undefined;
  const pendingReview = !!detail.data && awaitingReview(detail.data);
  const draftRange = activity?.statusCode === 'draft' ? managementRange(activity.startAt, activity.endAt) : null;
  const canEdit = activity?.statusCode === 'draft' && !pendingReview;
  const needsCheck = useNeedsReviewCheck(activityId ?? '');
  if (activityId && needsCheck && !accessDenied(detail.error)) return <ReviewCheckLink activityId={activityId} />;

  return (
    <div className="pb-8">
      <TopBar title="活动设置" subtitle={activity?.title} back={back} />
      {detail.isPending || (detail.isSuccess && !detail.isFetchedAfterMount) ? (
        <div className="px-4 pt-4">
          <SkeletonList rows={5} />
        </div>
      ) : detail.isError || !activity || !activityId ? (
        <div className="px-4 pt-4">
          <ErrorState title="活动设置加载失败" error={detail.error} onRetry={() => void detail.refetch()} />
        </div>
      ) : (
        <div className="animate-rise pt-3">
          <div className="space-y-2 px-4">
            <div className="flex flex-wrap items-center gap-2">
              {draftRange && pendingReview ? (
                <StatusBadge tone="navy">发布审核中</StatusBadge>
              ) : (
                <StatusBadge tone={toneOf(ACTIVITY_STATUS, activity.statusCode)}>
                  {labelOf(ACTIVITY_STATUS, activity.statusCode)}
                </StatusBadge>
              )}
              <span className="text-sm text-ink-2 tabular">
                {draftRange ? draftRange.date + ' ' + draftRange.time : fmtRange(activity.startAt, activity.endAt)}
              </span>
            </div>
            {activity.statusCode !== 'draft' && (
              <Notice tone="warn">
                这里只能编辑草稿。已发布活动请回到活动管理，按权限调整安排。
                {activity.statusCode === 'published' &&
                  detail.data?.myResponsibility?.responsibilityType === 'owner' && (
                    <>
                      {' '}
                      <Link
                        className="underline"
                        to={`/manage/activities/${activityId}`}
                      >
                        {pendingReview ? '查看审核状态' : '返回活动管理'}
                      </Link>
                    </>
                  )}
              </Notice>
            )}
            {activity.statusCode === 'draft' && pendingReview && (
              <Notice tone="warn">
                审核期间只能查看。要修改报名表、场次、岗位或资格条件，请由提交人先撤回申请，修改后重新送审。
              </Notice>
            )}
          </div>
          <Tabs
            className="mt-3 px-4"
            options={TAB_OPTIONS}
            value={tab}
            onChange={setTab}
            ariaLabel="活动设置的分区"
          />
          <div className="mt-4">
            {tab === 'structure' && (
              <StructureTab
                activityId={activityId}
                activity={activity}
                canEdit={canEdit}
                canEditActivityPositions={canEdit}
              />
            )}
            {tab === 'form' && <FormTab activityId={activityId} canEdit={canEdit} />}
            {tab === 'rules' && <RulesTab activityId={activityId} canEdit={canEdit} />}
            {tab === 'policy' && (
              <>
                {detail.data && <MetricSelectionSection activityId={activityId} detail={detail.data} />}
                <PolicyTab activityId={activityId} activity={activity} canEdit={canEdit} />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
