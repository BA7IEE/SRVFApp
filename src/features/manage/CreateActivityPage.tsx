import { useManagementReturn } from './useManagementReturn';
import { DraftIllustration, type Illustration } from './DraftIllustration';
import { DraftGallery } from './DraftGallery';
import { DraftMediaGuard } from './DraftMediaGuard';
import { DraftCover } from './DraftCover';
import { GradeLimit, gradeLabel } from './GradeLimit';
import { activityVisibility, activityVisibilityLabel } from '@/lib/activity-visibility';
import { ActivityBodyEditor } from './ActivityBodyEditor';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { CreateLeaveGuard } from './CreateLeaveGuard';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { ChevronDown, Eye, Plus, Trash2 } from 'lucide-react';
import { api } from '@/api/client';
import type {
  AppActivityMetricSelectionInputDto,
  AppEmergencyActivityCreationDto,
  AppProfessionalActivityCreationDto,
  AppQuickActivityCreationDto,
  CreateAppManagedActivityDto,
} from '@/api/generated/app/types';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { errorMessage, isApiError, isResultUnknown } from '@/api/errors';
import { useCapabilities, useMe } from '@/auth/session';
import { markdownContent } from '@/features/activities/ActivityMarkdown';
import { cn } from '@/lib/cn';
import { bj, fmtRange, toDateTimeLocal } from '@/lib/format';
import {
  ALLOCATION_MODE,
  ATTENDANCE_ROLE,
  GENDER_REQUIREMENT,
  REGISTRATION_MODE,
  metricSetLabel,
  labelOf,
} from '@/lib/labels';
import { asText } from '@/lib/nullable';
import { createOperationKey } from '@/lib/operation-key';
import { useAppMutation } from '@/lib/query';
import { toast } from '@/ui/Toast';
import {
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  KeyValue,
  Select,
  Skeleton,
  Switch,
  Textarea,
  TopBar,
  buttonClass,
} from '@/ui';
import {
  useActivityTypeOptions,
  useCommandKey,
  useContributionPolicyOptions,
  manageKeys,
  useMetricSetOptions,
  useTemplateVersionOptions,
  useTimePolicyOptions,
} from './api';
import { TimePolicySummary } from './TimePolicyPublishWarning';
import {
  clearQuickDraftKey,
  quickDraftStorageKey,
  readQuickDraftKey,
  readQuickDraftReceipt,
  reserveQuickDraftKey,
} from './quick-draft-recovery';
import { accessDenied, awaitingReview, ownDraft } from './managed-access';
import { verifyCreatedDraft, type VerifyCreatedDraft } from './created-draft';
import { clearQuickInput, createdStamp, currentCreator, markCreatedDraft, readQuickInput, saveQuickInput, type CreationScope } from './quick-activity-input';
import { useCreationAccess, type CreationAccess } from './useCreationAccess';
import { MapPlaceField } from './MapPlaceField';
import {
  locationError,
  resolveOrganization,
  lastOrganization,
  rememberOrganization,
  type LocationPoint as Coordinates,
} from '@/lib/activity-defaults';
import { RulesTab } from './ActivitySetupPage';
import { QuickCreationResult } from './QuickCreationResult';
import { QuickActivityFields, useCreationViewport } from './QuickActivityFields';
import { deadlineLabel, draftTime, fromDraftTime } from './registration-deadline';
import { creationSchedule, attendanceLimit, QuickActivityAudience, QuickActivityPreview, registrationLimits } from './QuickActivityPreview';
import { ScheduleField } from './ScheduleField';
import { QuickSettingGroup } from './QuickSettingGroup';
import { registrationLabel, recruitmentNotice } from './activity-recruitment';
import { ActivityTypeSelect } from './ActivityTypeSelect';

type Mode = 'quick' | 'professional' | 'template' | 'emergency';
type AllocationMode = CreateAppManagedActivityDto['allocationModeCode'];
type RegistrationMode = NonNullable<CreateAppManagedActivityDto['registrationModeCode']>;
type VisibilityCode = NonNullable<CreateAppManagedActivityDto['visibilityCode']>;
type PlaceVisibility = NonNullable<AppQuickActivityCreationDto['defaultPlaceVisibilityCode']>;

function radius(value: string): number | null {
  const number = value.trim() ? Number(value) : null;
  return number !== null && Number.isInteger(number) && number >= 50 && number <= 10_000 ? number : null;
}

const MODES = [
  { value: 'quick', title: '快速创建' },
  { value: 'professional', title: '专业创建' },
  { value: 'template', title: '从模板创建' },
  { value: 'emergency', title: '应急创建' },
] as const satisfies readonly { value: Mode; title: string }[];

// 步骤名要能在 360px 宽的四等分里完整显示（每格最多 4 个字）。
const STEPS = ['基本信息', '时间地点', '报名设置', '确认'] as const;

const PLACE_VISIBILITY: Record<PlaceVisibility, string> = {
  public: '公开',
  accepted: '报名通过后可见',
  staff: '工作人员可见',
  command: '指挥可见',
};

const METRIC_CHOICES = [
  { value: '', label: '暂不配置，创建后再定' },
  { value: 'not_required', label: '无需填报成果' },
  { value: 'required', label: '必须填报成果' },
] as const;

const MEMBERSHIP_TYPE: Record<string, string> = {
  PRIMARY: '主组织',
  SECONDARY: '第二组织',
  TEMPORARY: '临时',
  SUPPORT: '支援',
};

const SUBMIT_LABEL: Record<Mode, string> = {
  quick: '创建草稿',
  professional: '创建草稿',
  template: '从模板创建草稿',
  emergency: '提交紧急呼叫',
};

interface PositionDraft {
  key: string;
  name: string;
  code: string;
  attendanceRoleCode: string;
  capacity: string;
}

interface SessionDraft {
  key: string;
  name: string;
  code: string;
  startAt: string;
  endAt: string;
  locationText: string;
  locationSupplement: string;
  coordinates: Coordinates | null;
  locationRequired: boolean;
  radiusMeters: string;
  capacity: string;
  positions: PositionDraft[];
}

export interface FormState {
  title: string;
  organizationId: string;
  activityTypeCode: string;
  allocationModeCode: AllocationMode;
  description: string;
  registrationNotes: string;
  content: string;
  startAt: string;
  endAt: string;
  endEdited: boolean;
  location: string;
  isOnline: boolean;
  coarseLocation: string;
  locationSupplement: string;
  coordinates: Coordinates | null;
  defaultLocationRequired: boolean;
  defaultRadiusMeters: string;
  capacity: string;
  registrationDeadline: string;
  registrationModeCode: RegistrationMode;
  visibilityCode: VisibilityCode;
  requiresInsurance: boolean;
  genderRequirementCode: string;
  gradeCodes: string[];
  templateVersionId: string;
  templateVisibilityCode: VisibilityCode;
  templateGradeCodes: string[];
  placeVisibility: PlaceVisibility;
  callOrganizationIds: string[];
  metricChoice: string;
  metricSetId: string;
  timePolicyVersionId: string;
  contributionPolicyVersionId: string;
  sessions: SessionDraft[];
}

type Errors = Record<string, string>;

let keySequence = 0;
const nextKey = () => `draft-${(keySequence += 1)}`;

function initialForm(): FormState {
  const start = bj().add(1, 'day').hour(9).minute(0).second(0).millisecond(0);
  const end = bj().add(1, 'day').hour(17).minute(0).second(0).millisecond(0);
  return {
    title: '',
    organizationId: '',
    activityTypeCode: '',
    allocationModeCode: 'first_come',
    description: '',
    registrationNotes: '',
    content: '',
    startAt: toDateTimeLocal(start.toISOString()),
    endAt: toDateTimeLocal(end.toISOString()),
    endEdited: false,
    location: '',
    locationSupplement: '',
    coarseLocation: '',
    isOnline: false,
    coordinates: null,
    defaultLocationRequired: false,
    defaultRadiusMeters: '',
    capacity: '',
    registrationDeadline: '',
    registrationModeCode: 'open_apply',
    visibilityCode: 'internal',
    requiresInsurance: false,
    genderRequirementCode: '',
    gradeCodes: [],
    templateVersionId: '',
    templateVisibilityCode: 'internal',
    templateGradeCodes: [],
    placeVisibility: 'public',
    callOrganizationIds: [],
    metricChoice: '',
    metricSetId: '',
    timePolicyVersionId: '',
    contributionPolicyVersionId: '',
    sessions: [],
  };
}

function withInvitationMode(form: FormState): FormState {
  return form.visibilityCode === 'invitation' && form.registrationModeCode === 'open_apply'
    ? { ...form, registrationModeCode: 'invitation_only' }
    : form;
}

function defaultSession(form: FormState, index: number): SessionDraft {
  return {
    key: nextKey(),
    name: index === 0 ? '主场次' : `场次 ${index + 1}`,
    code: `S${index + 1}`,
    startAt: form.startAt,
    endAt: form.endAt,
    locationText: form.location,
    locationSupplement: form.locationSupplement,
    coordinates: form.coordinates,
    locationRequired: form.defaultLocationRequired,
    radiusMeters: form.defaultRadiusMeters,
    capacity: form.capacity,
    positions: [{ key: nextKey(), name: '队员', code: 'member', attendanceRoleCode: 'member', capacity: '' }],
  };
}

const time = (value: string) => (value ? Date.parse(fromDraftTime(value)) : NaN);
const optionalNumber = (value: string) => (value.trim() === '' ? null : Number(value));

function isPositiveInteger(value: string): boolean {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1;
}

/** 每一步的就地校验：只拦后端也会拒绝的输入，错误挂在对应字段上。 */
function validateStep(step: number, form: FormState, mode: Mode): Errors {
  const errors: Errors = {};
  if (step === 0) {
    if (!form.title.trim()) errors.title = '请填写活动标题';
    else if ([...form.title.trim()].length > 100) errors.title = '活动标题不能超过 100 字';
    if (!form.organizationId) errors.organizationId = mode === 'quick' ? '请选择承办部门' : '请选择活动组织';
    if (mode === 'template' && !form.templateVersionId) errors.templateVersionId = '请选择模板版本';
    if (mode !== 'template' && !form.activityTypeCode) errors.activityTypeCode = '请选择活动类型';
  }
  if (step === 1) {
    const start = time(form.startAt);
    const end = time(form.endAt);
    const deadline = time(form.registrationDeadline);
    if (!form.startAt) errors.startAt = '请选择开始时间';
    if (!form.endAt) errors.endAt = '请选择结束时间';
    if (!Number.isNaN(start) && !Number.isNaN(end) && start >= end) errors.endAt = '结束时间必须晚于开始时间';
    const placeError = locationError(form.isOnline, form.location, form.coordinates);
    if (placeError) errors.location = placeError;
    if (mode === 'emergency' && !form.coarseLocation.trim())
      errors.coarseLocation = '请填写通知中显示的大致区域';
    if (mode !== 'emergency' && mode !== 'template' && form.capacity && !isPositiveInteger(form.capacity))
      errors.capacity = '名额必须是大于 0 的整数';
    if (mode !== 'emergency' && !Number.isNaN(deadline) && !Number.isNaN(end) && deadline > end)
      errors.registrationDeadline = '报名截止时间不能晚于活动结束时间';
    if (mode === 'professional') {
      if (form.sessions.length === 0) errors.sessions = '至少需要一个场次';
      form.sessions.forEach((session, index) => {
        const prefix = `sessions.${index}`;
        if (!session.name.trim()) errors[`${prefix}.name`] = '请填写场次名称';
        if (!session.code.trim()) errors[`${prefix}.code`] = '请填写场次编号';
        const placeError = locationError(form.isOnline, session.locationText, session.coordinates);
        if (placeError) errors[`${prefix}.locationText`] = placeError;
        if (session.locationRequired && session.radiusMeters.trim() && radius(session.radiusMeters) === null)
          errors[`${prefix}.radiusMeters`] = '请输入 50–10000 米之间的整数';
        const sessionStart = time(session.startAt);
        const sessionEnd = time(session.endAt);
        if (Number.isNaN(sessionStart) || Number.isNaN(sessionEnd))
          errors[`${prefix}.time`] = '请选择场次起止时间';
        else if (sessionStart >= sessionEnd) errors[`${prefix}.time`] = '场次结束时间必须晚于开始时间';
        else if (!Number.isNaN(start) && !Number.isNaN(end) && (sessionStart < start || sessionEnd > end))
          errors[`${prefix}.time`] = '场次时间必须落在活动时间内';
        if (session.capacity && !isPositiveInteger(session.capacity))
          errors[`${prefix}.capacity`] = '名额必须是大于 0 的整数';
        if (session.positions.length === 0) errors[`${prefix}.positions`] = '至少需要一个岗位';
        session.positions.forEach((position, positionIndex) => {
          const positionKey = `${prefix}.positions.${positionIndex}`;
          if (!position.name.trim()) errors[`${positionKey}.name`] = '请填写岗位名称';
          if (!position.code.trim()) errors[`${positionKey}.code`] = '请填写岗位编号';
          if (position.capacity && !isPositiveInteger(position.capacity))
            errors[`${positionKey}.capacity`] = '名额必须是大于 0 的整数';
        });
      });
    }
  }
  if (step === 2 && (mode === 'quick' || mode === 'professional')) {
    if (form.defaultLocationRequired && form.defaultRadiusMeters && radius(form.defaultRadiusMeters) === null)
      errors.defaultRadiusMeters = '请输入 50–10000 米之间的整数';
    if (form.metricChoice === 'required' && !form.metricSetId) errors.metricSetId = '请选择成果统计项目';
  }
  if (step === 2 && mode === 'emergency' && form.callOrganizationIds.length === 0) {
    errors.callOrganizationIds = '请至少选择一个呼叫组织';
  }
  return errors;
}

type Payload =
  | { mode: 'quick'; body: CreateAppManagedActivityDto; metricSelection?: AppActivityMetricSelectionInputDto }
  | { mode: 'professional'; body: AppProfessionalActivityCreationDto }
  | { mode: 'template'; body: AppQuickActivityCreationDto }
  | { mode: 'emergency'; body: AppEmergencyActivityCreationDto };

interface Catalog {
  metricSets: {
    id: string;
    code: string;
    version: number;
    schemaVersion: 1;
    definitionHash: string;
    name: string;
  }[];
  timePolicies: { policyId: string; versionId: string; definitionHash: string; policyName: string }[];
  contributionPolicies: {
    policyId: string;
    versionId: string;
    definitionHash: string;
    evaluatorVersion: number;
    policyName: string;
  }[];
}

function metricSelection(form: FormState, catalog: Catalog): AppActivityMetricSelectionInputDto | undefined {
  if (form.metricChoice === 'not_required') {
    return {
      metricRequirementCode: 'not_required',
      metricSetPointer: null as unknown as AppActivityMetricSelectionInputDto['metricSetPointer'],
    };
  }
  const set = catalog.metricSets.find((candidate) => candidate.id === form.metricSetId);
  if (form.metricChoice !== 'required' || !set) return undefined;
  return {
    metricRequirementCode: 'required',
    metricSetPointer: {
      id: set.id,
      code: set.code,
      version: set.version,
      schemaVersion: set.schemaVersion,
      definitionHash: set.definitionHash,
    },
  };
}

function buildPayload(
  mode: Mode,
  form: FormState,
  operationKey: string,
  memberId: string,
  catalog: Catalog,
): Payload {
  const startAt = fromDraftTime(form.startAt);
  const endAt = fromDraftTime(form.endAt);
  const capacity = optionalNumber(form.capacity);
  const registrationDeadline = form.registrationDeadline
    ? fromDraftTime(form.registrationDeadline)
    : null;
  const activityPoint = {
    isOnline: form.isOnline,
    locationSupplement: form.locationSupplement.trim() || undefined,
    ...(!form.isOnline && form.coordinates
      ? { locationLongitude: form.coordinates.longitude, locationLatitude: form.coordinates.latitude }
      : {}),
  };
  const content = form.content.trim() ? markdownContent(form.content) : undefined;
  const radiusMeters = radius(form.defaultRadiusMeters);
  const locationDefaults = {
    defaultLocationRequired: form.defaultLocationRequired,
    ...(form.defaultLocationRequired && radiusMeters !== null
      ? { defaultCheckInRadiusMeters: radiusMeters }
      : {}),
  };
  if (mode === 'template') {
    return {
      mode,
      body: {
        operationKey,
        title: form.title.trim(),
        organizationId: form.organizationId,
        startAt,
        endAt,
        location: form.location.trim(),
        isOnline: form.isOnline,
        useActivityLocationForUnmappedSessions: true,
        templateVersionId: form.templateVersionId,
        gradeCodes: form.gradeCodes,
        visibilityCode: form.visibilityCode,
        useActivityScheduleForSimpleTemplate: true,
        registrationDeadline,
        defaultPlaceVisibilityCode: form.placeVisibility,
        ...(form.coordinates
          ? {
              places: [
                {
                  roleCode: 'primary',
                  visibilityCode: form.placeVisibility,
                  inline: {
                    name: form.location.trim(),
                    addressText: form.location.trim(),
                    instruction: form.locationSupplement.trim() || undefined,
                    checkInEligible: false,
                    coordinate: {
                      longitude: form.coordinates.longitude,
                      latitude: form.coordinates.latitude,
                      coordinateSystemCode: 'wgs84',
                    },
                  },
                },
              ],
            }
          : {}),
      },
    };
  }
  if (mode === 'emergency') {
    return {
      mode,
      body: {
        operationKey,
        title: form.title.trim(),
        organizationId: form.organizationId,
        startAt,
        endAt,
        location: form.location.trim(),
        ...activityPoint,
        coarseLocation: form.coarseLocation.trim(),
        initiatorMemberId: memberId,
        activityTypeCode: form.activityTypeCode,
        allocationModeCode: form.allocationModeCode,
        organizationIds: form.callOrganizationIds,
      },
    };
  }
  if (mode === 'quick') {
    return {
      mode,
      metricSelection: metricSelection(form, catalog),
      body: {
        title: form.title.trim(),
        activityTypeCode: form.activityTypeCode,
        allocationModeCode: form.allocationModeCode,
        organizationId: form.organizationId,
        startAt,
        endAt,
        location: form.location.trim(),
        description: form.description.trim() || undefined,
        registrationNotes: form.registrationNotes.trim() || undefined,
        content,
        ...activityPoint,
        ...locationDefaults,
        capacity: capacity ?? undefined,
        genderRequirementCode: form.genderRequirementCode || undefined,
        gradeCodes: form.gradeCodes,
        registrationDeadline,
        isPublicRegistration: form.registrationModeCode === 'open_apply',
        requiresInsurance: form.requiresInsurance,
        registrationModeCode: form.registrationModeCode,
        visibilityCode: form.visibilityCode,
      },
    };
  }
  const timePolicy = catalog.timePolicies.find((policy) => policy.versionId === form.timePolicyVersionId);
  const contributionPolicy = catalog.contributionPolicies.find(
    (policy) => policy.versionId === form.contributionPolicyVersionId,
  );
  return {
    mode,
    body: {
      operationKey,
      title: form.title.trim(),
      organizationId: form.organizationId,
      startAt,
      endAt,
      location: form.location.trim(),
      activityTypeCode: form.activityTypeCode,
      allocationModeCode: form.allocationModeCode,
      description: form.description.trim() || undefined,
      registrationNotes: form.registrationNotes.trim() || undefined,
      ...activityPoint,
      ...(content ? { content } : {}),
      ...locationDefaults,
      capacity,
      genderRequirementCode: form.genderRequirementCode || undefined,
      ...(form.gradeCodes.length
        ? {
            qualificationRuleSets: [
              {
                rules: [
                  {
                    ruleTypeCode: 'grade' as const,
                    enforcementCode: 'block' as const,
                    operator: 'in' as const,
                    codes: form.gradeCodes,
                    sortOrder: 0,
                  },
                ],
              },
            ],
          }
        : {}),
      registrationDeadline,
      isPublicRegistration: form.registrationModeCode === 'open_apply',
      requiresInsurance: form.requiresInsurance,
      registrationModeCode: form.registrationModeCode,
      visibilityCode: form.visibilityCode,
      sessions: form.sessions.map((session, index) => {
        const sessionStart = fromDraftTime(session.startAt);
        const sessionEnd = fromDraftTime(session.endAt);
        return {
          session: {
            code: session.code.trim(),
            name: session.name.trim(),
            startAt: sessionStart,
            endAt: sessionEnd,
            locationText: session.locationText.trim(),
            locationSupplement: session.locationSupplement.trim() || undefined,
            capacity: optionalNumber(session.capacity),
            checkInOpenAt: startAt,
            checkInCloseAt: endAt,
            checkOutOpenAt: startAt,
            checkOutCloseAt: endAt,
            longitude: session.coordinates?.longitude,
            latitude: session.coordinates?.latitude,
            locationRequired: session.locationRequired,
            radiusMeters: session.locationRequired ? (radius(session.radiusMeters) ?? undefined) : null,
            sortOrder: index,
          },
          positions: session.positions.map((position, positionIndex) => ({
            code: position.code.trim(),
            name: position.name.trim(),
            attendanceRoleCode: position.attendanceRoleCode,
            capacity: optionalNumber(position.capacity),
            sortOrder: positionIndex,
          })),
        };
      }),
      metricSelection: metricSelection(form, catalog),
      timePolicySelection: timePolicy
        ? {
            activity: {
              mode: 'explicit',
              pointer: {
                policyId: timePolicy.policyId,
                versionId: timePolicy.versionId,
                definitionHash: timePolicy.definitionHash,
              },
            },
            sessionOverrides: [],
            positionOverrides: [],
          }
        : undefined,
      contributionPolicySelection: contributionPolicy
        ? {
            activity: {
              mode: 'explicit',
              pointer: {
                policyId: contributionPolicy.policyId,
                versionId: contributionPolicy.versionId,
                definitionHash: contributionPolicy.definitionHash,
                evaluatorVersion: contributionPolicy.evaluatorVersion,
              },
            },
            positionOverrides: [],
          }
        : undefined,
    },
  };
}

async function submitPayload(payload: Exclude<Payload, { mode: 'quick' }>): Promise<string | null> {
  if (payload.mode === 'template') {
    return (await api.app.AppManagedActivityCreationControllerQuick(payload.body)).data.activity.activityId;
  }
  if (payload.mode === 'professional') {
    return (await api.app.AppManagedActivityCreationControllerProfessional(payload.body)).data.activity
      .activityId;
  }
  return (await api.app.AppManagedActivityCreationControllerEmergency(payload.body)).data.activity.activityId;
}

async function createQuickDraft(payload: Extract<Payload, { mode: 'quick' }>, memberId?: string) {
  const { data } = await api.app.AppManagedActivitiesControllerCreate(payload.body);
  if (!memberId || !data?.activity?.id || !ownDraft(data, memberId) || awaitingReview(data) ||
      data.activity.organizationId !== payload.body.organizationId || data.activity.title !== payload.body.title ||
      Date.parse(data.activity.startAt) !== Date.parse(payload.body.startAt) ||
      Date.parse(data.activity.endAt) !== Date.parse(payload.body.endAt)) return null;
  return { id: data.activity.id, stamp: createdStamp(data.activity) };
}

function ModeSelector({
  mode,
  onChange,
  canCall,
}: {
  mode: Mode;
  canCall: boolean;
  onChange: (mode: Mode) => void;
}) {
  return (
    <details className="mx-4 text-sm text-ink-2">
      <summary className="min-h-11 cursor-pointer py-3">更多创建方式{mode === 'quick' ? '' : ' · ' + MODES.find((entry) => entry.value === mode)?.title}</summary>
      <div
      role="radiogroup"
      aria-label="创建方式"
      className="grid grid-cols-2 gap-1 rounded-control bg-surface-2 p-1"
    >
      {MODES.filter((entry) => canCall || entry.value !== 'emergency').map((entry) => (
        <button
          key={entry.value}
          type="button"
          role="radio"
          aria-checked={mode === entry.value}
          className={cn(
            'min-h-11 flex-1 rounded-control text-sm',
            mode === entry.value ? 'bg-surface font-semibold text-brand shadow-sm' : 'text-ink-2',
          )}
          onClick={() => onChange(entry.value)}
        >
          {entry.title}
        </button>
      ))}
    </div>
    </details>
  );
}
function Stepper({ step }: { step: number }) {
  return (
    <ol className="grid grid-cols-4 gap-1.5 px-4" aria-label="创建步骤">
      {STEPS.map((label, index) => {
        const current = index === step;
        const reached = index <= step;
        return (
          <li key={label} aria-current={current ? 'step' : undefined} className="min-w-0">
            <div className={cn('h-1 rounded-full', reached ? 'bg-ink' : 'bg-surface-3')} />
            <p className={cn('mt-1.5 truncate text-xs', current ? 'font-medium text-ink' : 'text-ink-3')}>
              {index + 1}. {label}
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function SessionEditor({
  form,
  errors,
  onChange,
}: {
  form: FormState;
  errors: Errors;
  onChange: (sessions: SessionDraft[]) => void;
}) {
  const update = (index: number, patch: Partial<SessionDraft>) => {
    onChange(
      form.sessions.map((session, current) => (current === index ? { ...session, ...patch } : session)),
    );
  };
  const updatePosition = (sessionIndex: number, positionIndex: number, patch: Partial<PositionDraft>) => {
    onChange(
      form.sessions.map((session, current) =>
        current === sessionIndex
          ? {
              ...session,
              positions: session.positions.map((position, index) =>
                index === positionIndex ? { ...position, ...patch } : position,
              ),
            }
          : session,
      ),
    );
  };
  return (
    <div className="space-y-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-ink">场次与岗位</h2>
        </div>
      </div>
      {errors.sessions && <p className="text-sm text-danger-ink">{errors.sessions}</p>}
      {form.sessions.map((session, index) => {
        const prefix = `sessions.${index}`;
        return (
          <Card key={session.key} className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-md font-semibold text-ink">场次 {index + 1}</h3>
              <Button
                variant="ghost"
                size="sm"
                icon={<Trash2 size={15} />}
                onClick={() => onChange(form.sessions.filter((_, current) => current !== index))}
                disabled={form.sessions.length === 1}
              >
                删除场次
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="名称" required htmlFor={`${prefix}.name`} error={errors[`${prefix}.name`]}>
                <Input
                  id={`${prefix}.name`}
                  value={session.name}
                  onChange={(event) => update(index, { name: event.target.value })}
                  invalid={!!errors[`${prefix}.name`]}
                />
              </Field>
              <Field
                label="场次编号"
                required
                htmlFor={`${prefix}.code`}
                error={errors[`${prefix}.code`]}
                hint="同一活动内不能重复"
              >
                <Input
                  id={`${prefix}.code`}
                  value={session.code}
                  onChange={(event) => update(index, { code: event.target.value })}
                  invalid={!!errors[`${prefix}.code`]}
                />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="开始" required htmlFor={`${prefix}.startAt`} error={errors[`${prefix}.time`]}>
                <Input
                  id={`${prefix}.startAt`}
                  type="datetime-local"
                  value={session.startAt}
                  onChange={(event) => update(index, { startAt: event.target.value })}
                  invalid={!!errors[`${prefix}.time`]}
                />
              </Field>
              <Field label="结束" required htmlFor={`${prefix}.endAt`}>
                <Input
                  id={`${prefix}.endAt`}
                  type="datetime-local"
                  value={session.endAt}
                  onChange={(event) => update(index, { endAt: event.target.value })}
                  invalid={!!errors[`${prefix}.time`]}
                />
              </Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-full">
                <MapPlaceField
                  online={form.isOnline}
                  address={session.locationText}
                  point={session.coordinates}
                  supplement={session.locationSupplement}
                  error={errors[`${prefix}.locationText`]}
                  onPlace={(locationText, coordinates, locationSupplement) =>
                    update(index, { locationText, coordinates, locationSupplement })
                  }
                  onSupplement={(locationSupplement) => update(index, { locationSupplement })}
                />
              </div>
              {!form.isOnline && (
                <div className="col-span-2 space-y-3">
                  <Switch
                    checked={session.locationRequired}
                    onChange={(checked) => update(index, { locationRequired: checked })}
                    label="本场次要求定位签到"
                  />
                  {session.locationRequired && (
                    <Field
                      label="本场次允许距离（米）"
                      htmlFor={`${prefix}.radiusMeters`}
                      hint="留空沿用活动或系统规则"
                      error={errors[`${prefix}.radiusMeters`]}
                    >
                      <Input
                        id={`${prefix}.radiusMeters`}
                        type="number"
                        min={50}
                        max={10000}
                        value={session.radiusMeters}
                        onChange={(event) => update(index, { radiusMeters: event.target.value })}
                      />
                    </Field>
                  )}
                </div>
              )}
              <Field
                label="名额"
                htmlFor={`${prefix}.capacity`}
                error={errors[`${prefix}.capacity`]}
                hint="留空为不限"
              >
                <Input
                  id={`${prefix}.capacity`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  value={session.capacity}
                  onChange={(event) => update(index, { capacity: event.target.value })}
                  invalid={!!errors[`${prefix}.capacity`]}
                />
              </Field>
            </div>
            <div className="space-y-2 border-t border-hairline pt-3">
              <p className="text-sm font-medium text-ink">岗位</p>
              {errors[`${prefix}.positions`] && (
                <p className="text-sm text-danger-ink">{errors[`${prefix}.positions`]}</p>
              )}
              {session.positions.map((position, positionIndex) => {
                const positionKey = `${prefix}.positions.${positionIndex}`;
                return (
                  <div key={position.key} className="grid grid-cols-12 items-start gap-2">
                    <div className="col-span-4">
                      <Input
                        aria-label={`场次 ${index + 1} 岗位 ${positionIndex + 1} 名称`}
                        placeholder="岗位名称"
                        value={position.name}
                        onChange={(event) =>
                          updatePosition(index, positionIndex, { name: event.target.value })
                        }
                        invalid={!!errors[`${positionKey}.name`]}
                      />
                      {errors[`${positionKey}.name`] && (
                        <p className="mt-1 text-sm text-danger-ink">{errors[`${positionKey}.name`]}</p>
                      )}
                    </div>
                    <div className="col-span-3">
                      <Input
                        aria-label={`场次 ${index + 1} 岗位 ${positionIndex + 1} 编号`}
                        placeholder="岗位编号"
                        value={position.code}
                        onChange={(event) =>
                          updatePosition(index, positionIndex, { code: event.target.value })
                        }
                        invalid={!!errors[`${positionKey}.code`]}
                      />
                      {errors[`${positionKey}.code`] && (
                        <p className="mt-1 text-sm text-danger-ink">{errors[`${positionKey}.code`]}</p>
                      )}
                    </div>
                    <div className="col-span-3">
                      <Select
                        aria-label={`场次 ${index + 1} 岗位 ${positionIndex + 1} 考勤角色`}
                        value={position.attendanceRoleCode}
                        onChange={(event) =>
                          updatePosition(index, positionIndex, { attendanceRoleCode: event.target.value })
                        }
                      >
                        {Object.keys(ATTENDANCE_ROLE).map((role) => (
                          <option key={role} value={role}>
                            {labelOf(ATTENDANCE_ROLE, role)}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="col-span-2">
                      <Input
                        aria-label={`场次 ${index + 1} 岗位 ${positionIndex + 1} 名额`}
                        placeholder="名额"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        value={position.capacity}
                        onChange={(event) =>
                          updatePosition(index, positionIndex, { capacity: event.target.value })
                        }
                        invalid={!!errors[`${positionKey}.capacity`]}
                      />
                      {errors[`${positionKey}.capacity`] && (
                        <p className="mt-1 text-sm text-danger-ink">{errors[`${positionKey}.capacity`]}</p>
                      )}
                    </div>
                    {session.positions.length > 1 && (
                      <div className="col-span-12 -mt-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Trash2 size={14} />}
                          onClick={() =>
                            update(index, {
                              positions: session.positions.filter((_, current) => current !== positionIndex),
                            })
                          }
                        >
                          删除岗位
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
              <Button
                variant="secondary"
                size="sm"
                icon={<Plus size={15} />}
                onClick={() =>
                  update(index, {
                    positions: [
                      ...session.positions,
                      { key: nextKey(), name: '', code: '', attendanceRoleCode: 'member', capacity: '' },
                    ],
                  })
                }
              >
                添加岗位
              </Button>
            </div>
          </Card>
        );
      })}
      <Button
        variant="secondary"
        block
        icon={<Plus size={16} />}
        onClick={() => onChange([...form.sessions, defaultSession(form, form.sessions.length)])}
      >
        添加场次
      </Button>
    </div>
  );
}

export default function CreateActivityPage() {
  const { scope, eligible, online, access } = useCreationAccess();
  const capabilities = useCapabilities();
  const returnToList = useManagementReturn('new');
  const [revision, reset] = useState(0);
  const [unavailable, setUnavailable] = useState<string>();
  const top = <TopBar title="新建活动" back={returnToList ?? '/manage'} />;
  if (!eligible || !capabilities?.activities.canInitiateActivity) return (
    <>{top}<p className="p-4 text-ink-2">只有正式队员可以发起活动。想参加活动，请回到「活动」报名。</p></>
  );
  if (!access.data && !online) return (
    <>{top}<p role="status" className="p-4 text-ink-2">当前离线。联网后会先核对身份和发起权限，再恢复填写。</p></>
  );
  if (access.isError && (!access.data || accessDenied(access.error))) return (
    <>{top}<ErrorState title="暂时无法核对发起权限" error={access.error} onRetry={() => void access.refetch()} /></>
  );
  if (!access.data || !access.isFetchedAfterMount) return (
    <>{top}<div className="space-y-3 p-4" role="status" aria-label="正在核对发起权限">
      <Skeleton className="h-11 rounded-control" /><Skeleton className="h-24 rounded-control" />
    </div></>
  );
  const { allowed, organizations, owner } = access.data;
  if (!allowed) return <>{top}<p role="status" className="p-4 text-ink-2">暂时不能新建活动，请稍后再试或联系管理员。</p></>;
  if (!organizations.length) return (
    <>{top}<EmptyState title="你还没有可以发起活动的组织" description="需要成为正式队员并加入一个非根组织，才能发起活动。" /></>
  );
  if (unavailable === scope.key) return (
    <>
      {top}
      <section className="space-y-3 p-4">
        <h2 className="text-lg font-semibold">无法继续这份草稿</h2>
        <p role="alert" className="text-ink-2">草稿状态或权限已变化。本页已清除未保存的内容，请先在管理活动中核对。</p>
        <Link className={buttonClass('primary', 'md')} to="/manage">查看管理活动</Link>
        <Button variant="ghost" onClick={() => setUnavailable(undefined)}>重新填写</Button>
      </section>
    </>
  );
  return <ActivityCreationForm
    onUnavailable={() => setUnavailable(scope.key)}
    key={JSON.stringify([scope.key, owner, organizations.map((org) => org.organizationId).sort(), revision])}
    scope={scope}
    access={access.data}
    online={online}
    checking={access.isFetching}
    checkFailed={access.isError}
    verify={async () => (await access.refetch({ cancelRefetch: false, throwOnError: true })).data}
    startOver={() => { clearQuickInput(); reset((value) => value + 1); }}
  />;
}

function ActivityCreationForm({ scope, access, online, checking, checkFailed, verify, startOver, onUnavailable }: {
  onUnavailable: () => void;
  scope: CreationScope;
  access: CreationAccess;
  online: boolean;
  checking: boolean;
  checkFailed: boolean;
  verify: () => Promise<CreationAccess | undefined>;
  startOver: () => void;
}) {
  const client = useQueryClient();
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const current = () => active.current && currentCreator(scope);
  const navigate = useNavigate();
  const returnToList = useManagementReturn('new');
  const me = useMe();
  const canCall = me?.role === 'SUPER_ADMIN';
  const memberId = asText(me?.memberId) ?? '';
  const [mode, setMode] = useState<Mode>('quick');
  const [step, setStep] = useState(0);
  const viewportForm = useRef<HTMLDivElement>(null);
  const viewportActions = useRef<HTMLDivElement>(null);
  useCreationViewport(viewportForm, viewportActions);
  const [expanded, setExpanded] = useState(false);
  const [original] = useState(initialForm);
  const [discard, setDiscard] = useState(false);
  const [preview, setPreview] = useState(false);
  const saved = useRef(false);
  const submitting = useRef(false);
  const [errors, setErrors] = useState<Errors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const createStorageKey = me?.userId && memberId ? quickDraftStorageKey(me.userId, memberId) : null;
  const commandStorage = createStorageKey && createStorageKey + ':structured';
  const [unresolved, setUnresolved] = useState<string | null>(() => commandStorage && readQuickDraftKey(commandStorage));
  const [originalCommand, setOriginalCommand] = useState<Payload | null>(null);
  const storedKey = useMemo(
    () => (createStorageKey ? readQuickDraftKey(createStorageKey) : null),
    [createStorageKey],
  );
  const [attemptOverride, setAttemptOverride] = useState<{
    key: string;
    operationKey: string | null;
    metric?: AppActivityMetricSelectionInputDto;
    qualification?: boolean;
  } | null>(null);
  const attempt = createStorageKey && attemptOverride?.key === createStorageKey ? attemptOverride : null;
  const pendingKey = attempt ? attempt.operationKey : storedKey;
  const [draftForm, setForm] = useState<FormState>(() => {
    if (storedKey || unresolved) {
      clearQuickInput();
      return original;
    }
    const restored = readQuickInput(access.owner, access.organizations);
    if (!restored) return original;
    const next = { ...original, ...restored };
    return withInvitationMode(next);
  });
  const [checkpoint, setCheckpoint] = useState<'empty' | 'restored' | 'saved' | 'failed'>(
    draftForm === original ? 'empty' : 'restored',
  );
  const abandon = () => {
    if (!current()) return;
    clearQuickInput();
    if (createStorageKey && pendingKey) clearQuickDraftKey(createStorageKey, pendingKey);
    onUnavailable();
  };
  const receipt = useQuery({
    queryKey: ['manage', 'quick-draft-receipt', scope.key, pendingKey],
    queryFn: async ({signal}) => {
      let id: string | null;
      try {
        id = await readQuickDraftReceipt(pendingKey!);
      } catch (error) {
        // 查不到仍继续核对，明确失权则销毁操作号和本次未上传的媒体。
        if (accessDenied(error) && !signal.aborted) abandon();
        throw error;
      }
      if (!id || !current() || signal.aborted) return null;
      const detail = await verifyCreatedDraft(id, scope, current, abandon, undefined, signal);
      if (attempt && (detail.activity.title !== draftForm.title.trim() ||
          detail.activity.organizationId !== form.organizationId ||
          Date.parse(detail.activity.startAt) !== time(form.startAt) ||
          Date.parse(detail.activity.endAt) !== time(form.endAt))) return null;
      return id;
    },
    enabled: !!pendingKey && online && !checkFailed,
    retry: false,
    refetchOnMount: 'always',
    gcTime: 0,
  });
  const commandKey = useCommandKey();
  const [illustration, setIllustration] = useState<Illustration | null>(null);
  const [gallery, setGallery] = useState<File[]>([]);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [gallerySaved, setGallerySaved] = useState(false);
  const [coverSaved, setCoverSaved] = useState(false);
  const [cover, setCover] = useState<File | null>(null);
  const [draft, setDraft] = useState<{
    id: string;
    qualification: boolean;
    quick: boolean;
  } | null>(null);

  const organizations = access.organizations;
  const organizationKey = createStorageKey ? `${createStorageKey}:organization` : null;
  const previousOrganization = useMemo(() => lastOrganization(organizationKey), [organizationKey]);
  const form = {
    ...draftForm,
    // 模板的范围只属于本次套用。切回快建时恢复之前明确选择的范围。
    visibilityCode: mode === 'template' ? draftForm.templateVisibilityCode : draftForm.visibilityCode,
    gradeCodes: mode === 'template' ? draftForm.templateGradeCodes : draftForm.gradeCodes,
    organizationId: resolveOrganization(
      organizations,
      draftForm.organizationId,
      previousOrganization,
    ),
  };
  const activityTypes = useActivityTypeOptions(mode !== 'template' && !draft);
  const templates = useTemplateVersionOptions(mode === 'template' ? form.organizationId : '');
  const plannedFrom = Number.isNaN(time(form.startAt)) ? '' : fromDraftTime(form.startAt);
  const plannedUntil = Number.isNaN(time(form.endAt)) ? '' : fromDraftTime(form.endAt);
  const metricSets = useMetricSetOptions(
    mode === 'professional' || mode === 'quick' ? form.organizationId : '',
  );
  const timePolicies = useTimePolicyOptions(
    mode === 'professional' ? form.organizationId : '',
    plannedFrom,
    plannedUntil,
  );
  const contributionPolicies = useContributionPolicyOptions(
    mode === 'professional' ? form.organizationId : '',
    plannedFrom,
    plannedUntil,
  );

  const catalog = useMemo<Catalog>(
    () => ({
      metricSets: metricSets.data ?? [],
      timePolicies: timePolicies.data ?? [],
      contributionPolicies: contributionPolicies.data ?? [],
    }),
    [metricSets.data, timePolicies.data, contributionPolicies.data],
  );

  const organizationName =
    organizations.find((organization) => organization.organizationId === form.organizationId)?.name ??
    '—';
  // 同名同版的模板按本次列表顺序区分，提交时仍使用原来的版本编号。
  const templateLabels = useMemo(() => {
    const labels = new Map<string, string>();
    const totals = new Map<string, number>();
    for (const item of templates.data ?? []) {
      const name = `${item.family.name} · ${item.name}（第 ${item.version} 版）`;
      const nth = (totals.get(name) ?? 0) + 1;
      totals.set(name, nth);
      labels.set(item.id, nth === 1 ? name : `${name} · 同名模板 ${nth}`);
    }
    return labels;
  }, [templates.data]);
  const chosenTemplate = templates.data?.find((template) => template.id === form.templateVersionId);
  const templateName = chosenTemplate ? templateLabels.get(chosenTemplate.id) : '—';
  const creationUnavailable = !online || checking || checkFailed;
  const verifyDraft: VerifyCreatedDraft = async (known) => {
    if (!draft) throw new IdentityChangedError();
    return verifyCreatedDraft(draft.id, scope, current, abandon, known);
  };
  const checkFollowUp = useEffectEvent(() => {
    if (draft && !creationUnavailable) void verifyDraft().catch(() => undefined);
  });
  useEffect(() => {
    if (!checking && online && !checkFailed) checkFollowUp();
  }, [checking, online, checkFailed]);

  /**
   * 场次里没单独改过的项跟随活动：场次时间、地点、名额留空或与活动旧值相同时，
   * 活动改了它们就一起改；场次自己改过之后不再跟随。
   */
  const updateForm = (current: FormState, values: Partial<FormState>) => {
      const next = withInvitationMode({ ...current, ...values });
      if (values.organizationId !== undefined && values.organizationId !== form.organizationId) {
        next.metricSetId = '';
        next.metricChoice = '';
        next.timePolicyVersionId = '';
        next.contributionPolicyVersionId = '';
        next.templateVersionId = '';
        next.templateGradeCodes = [];
        next.templateVisibilityCode = 'internal';
      }
      if (values.sessions || current.sessions.length === 0) return next;
      const follows = (sessionValue: string, activityValue: string) =>
        sessionValue === '' || sessionValue === activityValue;
      const followsActivityLocation = (session: SessionDraft) =>
        session.coordinates === current.coordinates && follows(session.locationText, current.location);
      next.sessions = current.sessions.map((session) => ({
        ...session,
        startAt:
          values.startAt !== undefined && follows(session.startAt, current.startAt)
            ? values.startAt
            : session.startAt,
        endAt:
          values.endAt !== undefined && follows(session.endAt, current.endAt) ? values.endAt : session.endAt,
        locationText:
          values.location !== undefined && followsActivityLocation(session)
            ? values.location
            : session.locationText,
        locationSupplement:
          values.locationSupplement !== undefined &&
          followsActivityLocation(session) &&
          follows(session.locationSupplement, current.locationSupplement)
            ? values.locationSupplement
            : session.locationSupplement,
        coordinates:
          values.coordinates !== undefined && followsActivityLocation(session)
            ? values.coordinates
            : session.coordinates,
        locationRequired:
          values.defaultLocationRequired !== undefined &&
          session.locationRequired === current.defaultLocationRequired
            ? values.defaultLocationRequired
            : session.locationRequired,
        radiusMeters:
          values.defaultRadiusMeters !== undefined && session.radiusMeters === current.defaultRadiusMeters
            ? values.defaultRadiusMeters
            : session.radiusMeters,
        capacity:
          values.capacity !== undefined && follows(session.capacity, current.capacity)
            ? values.capacity
            : session.capacity,
      }));
      return next;
    };

  const patch = (values: Partial<FormState>) => {
    if (!current() || submitting.current || saved.current || pendingKey) return;
    if (mode !== 'quick') {
      setForm((previous) => updateForm(previous, values));
      if ('endAt' in values || 'registrationDeadline' in values) {
        const { registrationDeadline } = validateStep(1, { ...form, ...values }, mode);
        setErrors((old) => {
          const remaining = { ...old };
          if (registrationDeadline) remaining.registrationDeadline = registrationDeadline;
          else delete remaining.registrationDeadline;
          return remaining;
        });
      }
      return;
    }
    const next = updateForm({ ...draftForm, organizationId: form.organizationId }, values);
    // 只有系统带入的结束时间才跟随开始时间，手动选定后跨年、刷新也不覆盖。
    if (values.endAt !== undefined) next.endEdited = true;
    if (values.startAt && !next.endEdited) {
      const duration = time(form.endAt) - time(form.startAt);
      const start = time(values.startAt);
      if (Number.isFinite(start)) {
        next.endAt = draftTime(new Date(start + (duration > 0 ? duration : 8 * 60 * 60_000)).toISOString());
      }
    }
    setForm(next);
    setCheckpoint(saveQuickInput(access.owner, next) ? 'saved' : 'failed');
    setErrors((old) => {
      const remaining = Object.fromEntries(Object.entries(old).filter(([key]) => !(key in values)));
      if ('startAt' in values || 'endAt' in values || 'registrationDeadline' in values) {
        const schedule = validateStep(1, next, 'quick');
        for (const key of ['endAt', 'registrationDeadline']) {
          if (schedule[key]) remaining[key] = schedule[key];
          else delete remaining[key];
        }
      }
      return remaining;
    });
    setSubmitError(null);
  };

  const changeOnline = (isOnline: boolean) => {
    if (
      form.sessions.some(
        (item) =>
          item.locationText &&
          (item.coordinates !== form.coordinates ||
            item.locationText !== form.location ||
            item.locationSupplement !== form.locationSupplement),
      ) &&
      !window.confirm('切换活动形式会清除各场次单独设置的地点和定位要求，继续吗？')
    )
      return;
    patch({
      isOnline,
      location: '',
      coordinates: null,
      locationSupplement: '',
      defaultLocationRequired: false,
      defaultRadiusMeters: '',
      sessions: form.sessions.map((item) => ({
        ...item,
        locationText: '',
        coordinates: null,
        locationSupplement: '',
        locationRequired: false,
        radiusMeters: '',
      })),
    });
    setErrors({});
  };
  const changeMode = (next: Mode) => {
    if (mode === next || create.isPending) return;
    if (cover || gallery.length || illustration) {
      setSubmitError('切换创建方式前，请先移除已选择的图片。');
      return;
    }
    setStep(0);
    setExpanded(false);
    setMode(next);
    // 其他创建方式的字段不会写进普通输入，也不留下切换前的过期副本。
    clearQuickInput();
    setCheckpoint(next === 'quick'
      ? saveQuickInput(access.owner, { ...draftForm, organizationId: form.organizationId }) ? 'saved' : 'failed'
      : 'empty');

    setErrors({});
    setSubmitError(null);
    setForm((current) => {
      const withTemplate = next === 'template' ? current : { ...current, templateVersionId: '' };
      if (next === 'professional' && withTemplate.sessions.length === 0)
        return { ...withTemplate, sessions: [defaultSession(withTemplate, 0)] };
      return next === 'professional' ? withTemplate : { ...withTemplate, sessions: [] };
    });
  };

  const openDraft = (
    activityId: string,
    qualification: boolean,
    quick: boolean,
  ) => {
    saved.current = true;
    clearQuickInput();
    void client.invalidateQueries({ queryKey: manageKeys.list() });
    if (qualification || cover || gallery.length || illustration) setDraft({ id: activityId, qualification, quick });
    else navigate(`/manage/activities/${activityId}`, {
      replace: true,
      state: {
        createdDraftId: activityId,
        quickCreatedVersion: quick ? scope.version : undefined,
        // 只在替换了列表打开的新建页时，才可退回原筛选、搜索和键盘焦点。
        managementListId: quick && returnToList ? activityId : undefined,
      },
    });
  };
  const clearAttempt = () => {
    if (!current() || !createStorageKey || !pendingKey) return false;
    clearQuickDraftKey(createStorageKey, pendingKey);
    const remaining = readQuickDraftKey(createStorageKey);
    if (remaining) {
      setAttemptOverride({ key: createStorageKey, operationKey: remaining });
      toast.info('还有创建记录需要核对，请先查看我的草稿。');
      return false;
    }
    setAttemptOverride({ key: createStorageKey, operationKey: null });
    return true;
  };
  const create = useAppMutation({
    showErrorToast: false,
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async (payload: Payload) => {
      if (!current() || !navigator.onLine) throw new IdentityChangedError();
      if ((payload.mode === 'template' || payload.mode === 'professional') && commandStorage) {
        const key = payload.body.operationKey;
        const reserved = await reserveQuickDraftKey(commandStorage, key);
        if (reserved !== key) {
          setUnresolved(reserved);
          setOriginalCommand(null);
          return { id: null, pending: null };
        }
        try {
          const id = await submitPayload(payload);
          if (id) {
            clearQuickDraftKey(commandStorage, key);
            setUnresolved(null);
            setOriginalCommand(null);
            return { id, pending: null };
          }
        } catch (error) {
          if (error instanceof IdentityChangedError) throw error;
          // A later rejection cannot disprove an earlier successful write.
          if (!unresolved && isApiError(error) && error.status >= 400 && error.status < 500 &&
              error.status !== 408 && !isResultUnknown(error)) {
            clearQuickDraftKey(commandStorage, key);
            throw error;
          }
        }
        setOriginalCommand(payload);
        setUnresolved(key);
        return { id: null, pending: null };
      }
      if (payload.mode !== 'quick') return { id: await submitPayload(payload), pending: null };
      if (!createStorageKey) throw new IdentityChangedError();
      const latest = await verify();
      if (!current() || !navigator.onLine || !latest?.allowed || latest.owner !== access.owner ||
          !latest.organizations.some(({ organizationId }) => organizationId === payload.body.organizationId)) {
        throw new IdentityChangedError();
      }
      const operationKey = createOperationKey();
      const reserved = await reserveQuickDraftKey(createStorageKey, operationKey);
      // 另一标签页在本页填写期间开始了创建。保留本页输入，不能把图片接到另一份上。
      if (reserved !== operationKey) return { id: null, pending: null, another: true };
      if (!current() || !navigator.onLine) {
        clearQuickDraftKey(createStorageKey, operationKey);
        throw new IdentityChangedError();
      }
      clearQuickInput();
      try {
        const created = await createQuickDraft({ ...payload, body: { ...payload.body, operationKey } }, memberId);
        await authBridge.validateIdentity();
        if (!current()) throw new IdentityChangedError();
        if (created) {
          clearQuickDraftKey(createStorageKey, operationKey);
          return { ...created, pending: null };
        }
      } catch (error) {
        if (error instanceof IdentityChangedError) throw error;
        if (isApiError(error) && error.status >= 400 && error.status < 500 &&
            error.status !== 408 && !isResultUnknown(error)) {
          clearQuickDraftKey(createStorageKey, operationKey);
          if (current() && !accessDenied(error)) {
            setCheckpoint(saveQuickInput(access.owner, form) ? 'saved' : 'failed');
          }
          throw error;
        }
      }
      return {
        id: null,
        pending: {
          operationKey,
          metric: payload.metricSelection,
          qualification: payload.body.allocationModeCode === 'qualification_rank',
        },
      };
    },
    onSuccess: (result, payload) => {
      if (!current()) return;
      const { id, pending, another } = result;
      if (another) {
        setSubmitError('还有一次创建正在核对。已保留当前填写，请先在原页面核对结果。');
        return;
      }
      if (pending && createStorageKey) {
        setAttemptOverride({ key: createStorageKey, ...pending });
        return;
      }
      if (!id) return;
      if (payload.mode === 'quick') markCreatedDraft(id, access.owner, 'stamp' in result ? result.stamp : undefined, payload.metricSelection);
      rememberOrganization(organizationKey, payload.body.organizationId);
      if (payload.mode !== 'quick') {
        toast.success(payload.mode === 'emergency' ? '草稿已创建，紧急呼叫已提交' : '草稿已创建');
      }
      commandKey.reset();
      openDraft(
        id,
        (payload.mode === 'quick' || payload.mode === 'professional') &&
          payload.body.allocationModeCode === 'qualification_rank',
        payload.mode === 'quick',
      );
    },
    onError: (error, payload) => {
      if (!current()) return;
      if (payload.mode === 'quick' && accessDenied(error)) {
        clearQuickInput();
        startOver();
        void verify().catch(() => undefined);
        toast.info('当前权限已变化，请重新核对发起资格。');
        return;
      }
      if (payload.mode === 'template' && isApiError(error) && error.isForbidden) {
        setSubmitError(
          error.code === 30100
            ? '无法用此模板创建活动。请管理员核对全局活动创建权限和所选组织的发起资格。'
            : '无法用此模板创建活动。请管理员核对所选组织的发起资格，以及时长和贡献分规则选择权限。',
        );
        return;
      }
      setSubmitError(errorMessage(error));
    },
  });

  const validateCurrentStep = (index: number) => {
    const found = validateStep(index, form, mode);
    if (
      index === 0 &&
      mode !== 'template' &&
      form.activityTypeCode &&
      (!activityTypes.isSuccess || !activityTypes.data.some(({ code }) => code === form.activityTypeCode))
    ) {
      found.activityTypeCode = '请从当前活动类型中重新选择';
    }
    return found;
  };

  const goNext = () => {
    const found = validateCurrentStep(step);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setSubmitError(null);
    setStep((current) => Math.min(STEPS.length - 1, current + 1));
  };

  const checkQuickFields = () => {
    const found = { ...validateCurrentStep(0), ...validateCurrentStep(1), ...validateCurrentStep(2) };
    setErrors(found);
    setSubmitError(null);
    if (!Object.keys(found).length) return true;
    if (found.registrationDeadline || found.defaultRadiusMeters || found.metricSetId) setExpanded(true);
    const target = [
      'title', 'activityTypeCode', 'organizationId', 'startAt', 'endAt', 'location',
      'capacity', 'registrationDeadline', 'defaultRadiusMeters', 'metricSetId',
    ].find((key) => found[key]);
    requestAnimationFrame(() => {
      if (!current() || !target) return;
      const field = target === 'location'
        ? document.querySelector<HTMLElement>('[aria-label="活动地点"], [aria-invalid="true"]')
        : document.getElementById(target);
      const group = field?.closest('details');
      if (group) group.open = true;
      field?.focus({ preventScroll: true });
      field?.scrollIntoView?.({ block: 'center' });
    });
    return false;
  };

  const submit = () => {
    if (pendingKey || create.isPending || submitting.current || creationUnavailable || !current()) return;
    if (mode === 'emergency' && !canCall) {
      setSubmitError('当前账号不能发起紧急呼叫，请换一种创建方式');
      return;
    }
    if (mode === 'quick') {
      if (!checkQuickFields()) return;
    } else
      for (let index = 0; index < STEPS.length - 1; index += 1) {
        const found = validateCurrentStep(index);
        if (Object.keys(found).length > 0) {
          setErrors(found);
          setStep(index);
          return;
        }
      }
    if (illustration && illustration.original !== form.content) {
      setSubmitError('正文已修改，请移除插图并重新选择位置。');
      setStep(0);
      return;
    }
    if (!memberId) {
      setSubmitError('当前账号没有关联队员，无法发起活动');
      return;
    }
    setErrors({});
    setSubmitError(null);
    const payload = buildPayload(mode, form, '', memberId, catalog);
    if (payload.mode !== 'quick') payload.body.operationKey = commandKey.next(JSON.stringify(payload.body));
    submitting.current = true;
    create.mutate(payload, { onSettled: () => { submitting.current = false; } });
  };

  if (unresolved && commandStorage && !pendingKey) {
    return (
      <>
        <TopBar title="核对草稿" back={returnToList ?? '/manage'} />
        <CreateLeaveGuard dirty={!!originalCommand} busy={create.isPending} saved={saved} />
        <div className="space-y-4 p-4">
          <Card>
            <p role="alert">操作结果暂时无法确认。请先核对已创建的活动，避免重复建稿。</p>
            {originalCommand && <p className="mt-2 break-words">{form.title}</p>}
          </Card>
          {originalCommand && (
            <Button block loading={create.isPending} onClick={() => {
              if (submitting.current || create.isPending) return;
              submitting.current = true;
              create.mutate(originalCommand, { onSettled: () => { submitting.current = false; } });
            }}>按原内容继续确认</Button>
          )}
          <Link className={buttonClass('secondary', 'md')} to="/manage">查看我管理的活动</Link>
          {!originalCommand && <Button block variant="ghost" onClick={() => {
            clearQuickDraftKey(commandStorage, unresolved);
            setUnresolved(readQuickDraftKey(commandStorage));
          }}>已核对，仍要另建活动</Button>}
        </div>
      </>
    );
  }

  if (pendingKey) {
    const busy = checking || receipt.isFetching;
    const found = online && !busy && !checkFailed && receipt.isSuccess && receipt.data;
    return (
      <QuickCreationResult online={online} busy={busy} failed={receipt.isError || checkFailed}
        found={!!found} hasFiles={!!cover || !!gallery.length || !!illustration}
        temporary={!createStorageKey || !readQuickDraftKey(createStorageKey)}
        recheck={() => {
          if (checkFailed) void verify().then(() => receipt.refetch()).catch(() => undefined);
          else void receipt.refetch({ cancelRefetch: false });
        }}
        open={async () => {
          if (!found || submitting.current || !current()) return;
          submitting.current = true;
          try {
            // 上次核对后可能已移交、送审或换人。只有最新仍为本人的草稿才能接收本次图片。
            const latest = await receipt.refetch();
            if (latest.isSuccess && latest.data === found && clearAttempt()) {
              markCreatedDraft(found, access.owner);
              if (attempt?.metric) toast.info('请在草稿中重新核对并选择成果要求。');
              openDraft(found, attempt?.qualification ?? false, true);
            }
          } finally {
            submitting.current = false;
          }
        }}
        startOver={() => { if (clearAttempt()) startOver(); }}
      />
    );
  }

  if (draft) {
    const pendingGallery = gallery.length > 0 && !gallerySaved;
    return (
      <>
        <TopBar
          title={draft.quick ? <span role="status">草稿已创建</span> : '完善活动草稿'}
          back={`/manage/activities/${draft.id}`}
        />
        <div className="space-y-3 px-4 py-4">
          {((cover && !coverSaved) || pendingGallery || illustration) && <DraftMediaGuard busy={mediaBusy} />}
          {cover && <DraftCover activityId={draft.id} file={cover} onChange={setCover} verifyDraft={verifyDraft} disabled={creationUnavailable || mediaBusy || pendingGallery}
            onBusy={setMediaBusy} onSaved={() => setCoverSaved(true)} />}
          {gallery.length > 0 && <DraftGallery activityId={draft.id} files={gallery} change={setGallery} verifyDraft={verifyDraft}
            disabled={creationUnavailable || mediaBusy} onBusy={setMediaBusy} onSaved={() => setGallerySaved(true)} />}
          {pendingGallery && (cover || illustration) && <p className="text-sm text-ink-2">请先保存相册或移除相册图片，再处理其他图片。</p>}
          {illustration && <DraftIllustration activityId={draft.id} image={illustration} change={setIllustration} verifyDraft={verifyDraft}
            body={form.content} disabled={creationUnavailable || mediaBusy || pendingGallery} onBusy={setMediaBusy} onSaved={() => {
              setIllustration(null);
              toast.success('正文插图已保存');
            }} />}
          {draft.qualification && <h2 className="text-lg font-medium">资格条件</h2>}
        </div>
        {draft.qualification && <RulesTab activityId={draft.id} canEdit />}
        <div className="flex flex-wrap gap-2 px-4 py-4">
          <Link
            className={buttonClass('secondary', 'md')}
            to={`/manage/activities/${draft.id}/setup?tab=form`}
          >
            编辑报名题目
          </Link>
          <Link className={buttonClass('primary', 'md')} to={`/manage/activities/${draft.id}`}>
            打开草稿
          </Link>
        </div>
      </>
    );
  }
  const images = mode !== 'emergency' && (
    <>
      <DraftCover file={cover} onChange={setCover} disabled={create.isPending} />
      <DraftGallery files={gallery} change={setGallery} disabled={create.isPending} />
    </>
  );
  const basic = (
    <>
      <Field label="活动标题" required htmlFor="title" error={errors.title}>
        <Input
          id="title"
          value={form.title}
          onChange={(event) => patch({ title: [...event.target.value].slice(0, 100).join('') })}
          placeholder="例如：12 月水域救援演练"
          invalid={!!errors.title}
        />
      </Field>
      <Field
        label="活动组织"
        required
        htmlFor="organizationId"
        error={errors.organizationId}
        hint={
          MEMBERSHIP_TYPE[
            organizations.find((item) => item.organizationId === form.organizationId)?.membershipType ??
              ''
          ]
        }
      >
        <Select
          id="organizationId"
          value={form.organizationId}
          onChange={(event) => patch({ organizationId: event.target.value, templateVersionId: '' })}
          invalid={!!errors.organizationId}
        >
          {!form.organizationId && <option value="">请选择</option>}
          {organizations.map((organization) => (
            <option key={organization.organizationId} value={organization.organizationId}>
              {organization.pathLabel}
            </option>
          ))}
        </Select>
      </Field>
      {mode === 'template' ? (
        <Field
          label="模板版本"
          required
          htmlFor="templateVersionId"
          error={errors.templateVersionId}
          hint={form.organizationId ? '模板决定活动类型、场次与岗位结构' : '先选择活动组织'}
        >
          <Select
            id="templateVersionId"
            value={form.templateVersionId}
            onChange={(event) => {
              const templateVersionId = event.target.value;
              const selected = templates.data?.find((template) => template.id === templateVersionId);
              patch({
                templateVersionId,
                templateVisibilityCode: selected?.visibilityCode ?? 'internal',
                templateGradeCodes: [],
              });
            }}
            disabled={!form.organizationId || templates.isPending}
            invalid={!!errors.templateVersionId}
          >
            <option value="">{templates.isPending ? '正在读取模板' : '请选择'}</option>
            {templates.data?.map((template) => (
              <option key={template.id} value={template.id}>
                {templateLabels.get(template.id)}
              </option>
            ))}
          </Select>
          {templates.data?.length === 0 && (
            <p className="text-sm text-ink-2">这个组织暂无可用模板，可以切回「快速创建」。</p>
          )}
          {form.templateVersionId && (
            <p className="text-sm text-ink-2">
              从模板创建需要全局活动创建权限和所选组织的发起资格。使用时长或贡献分规则还需对应的选择权限。
            </p>
          )}
          {templates.isError && (
            <p className="text-sm text-danger-ink">读不到模板列表：{errorMessage(templates.error)}</p>
          )}
        </Field>
      ) : (
        <ActivityTypeSelect
          id="activityTypeCode"
          options={activityTypes}
          value={form.activityTypeCode}
          onChange={(activityTypeCode) => patch({ activityTypeCode })}
          error={errors.activityTypeCode}
          required
        />
      )}
    </>
  );
  const allocation = (
    <>
      <Field label="录取方式" htmlFor="allocationModeCode">
        <Select
          id="allocationModeCode"
          value={form.allocationModeCode}
          onChange={(event) => patch({ allocationModeCode: event.target.value as AllocationMode })}
        >
          {Object.keys(ALLOCATION_MODE).map((code) => (
            <option key={code} value={code}>
              {labelOf(ALLOCATION_MODE, code)}
            </option>
          ))}
        </Select>
      </Field>
    </>
  );
  const description = (
    <>
      {mode !== 'template' && mode !== 'emergency' && (
        <Field label="活动说明" htmlFor="description" hint="列表上显示的简短说明">
          <Textarea
            id="description"
            rows={2}
            value={form.description}
            onChange={(event) => patch({ description: event.target.value })}
            placeholder="简单介绍这场活动"
          />
        </Field>
      )}
    </>
  );
  const registrationNotes = (
          <Field label="报名说明" htmlFor="registrationNotes">
            <Textarea
              id="registrationNotes"
              value={form.registrationNotes}
              onChange={(event) => patch({ registrationNotes: event.target.value })}
            />
          </Field>
  );
  const details = (
    <>
      {(mode === 'quick' || mode === 'professional') && (
        <>
          {mode === 'professional' && registrationNotes}
          <Field label="详情正文" htmlFor="content" hint="支持 Markdown。可先选一张插图，创建草稿后确认保存。">
            <ActivityBodyEditor
              id="content"
              disabled={create.isPending}
              value={form.content}
              onChange={(content) => patch({ content })}
            />
            <DraftIllustration body={form.content} image={illustration} change={setIllustration} disabled={create.isPending} />
            {illustration && illustration.original !== form.content && <p role="alert" className="text-sm text-danger">正文已修改，请移除插图并重新选择位置。</p>}
          </Field>
        </>
      )}
    </>
  );
  const schedule = (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="开始时间" required htmlFor="startAt" error={errors.startAt}>
          <Input
            id="startAt"
            type="datetime-local"
            value={form.startAt}
            onChange={(event) => patch({ startAt: event.target.value })}
            invalid={!!errors.startAt}
          />
        </Field>
        <Field label="结束时间" required htmlFor="endAt" error={errors.endAt}>
          <Input
            id="endAt"
            type="datetime-local"
            value={form.endAt}
            onChange={(event) => patch({ endAt: event.target.value })}
            invalid={!!errors.endAt}
          />
        </Field>
      </div>

      <Switch label="线上活动" checked={form.isOnline} onChange={changeOnline} />
      <MapPlaceField
        key={String(form.isOnline)}
        online={form.isOnline}
        address={form.location}
        point={form.coordinates}
        supplement={form.locationSupplement}
        error={errors.location}
        onPlace={(location, coordinates, locationSupplement) => {
          patch({ location, coordinates, locationSupplement });
          setErrors((old) => ({ ...old, location: '' }));
          setSubmitError(null);
        }}
        onSupplement={(locationSupplement) => patch({ locationSupplement })}
      />
      {mode === 'emergency' && (
        <Field
          label="通知中显示的大致区域"
          required
          htmlFor="coarseLocation"
          error={errors.coarseLocation}
          hint="只写片区，别把精确地点或会议链接发给所有人。"
        >
          <Input
            id="coarseLocation"
            maxLength={200}
            value={form.coarseLocation}
            onChange={(event) => patch({ coarseLocation: event.target.value })}
          />
        </Field>
      )}
      {mode === 'template' && (
        <p className="text-sm text-ink-2">模板中未单独选点的场次会使用这里的地点，请在创建后核对。</p>
      )}
    </>
  );
  const limits = (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {mode === 'professional' && (
          <Field label="名额" htmlFor="capacity" error={errors.capacity} hint="留空为不限">
            <Input
              id="capacity"
              type="number"
              inputMode="numeric"
              min={1}
              value={form.capacity}
              onChange={(event) => patch({ capacity: event.target.value })}
              invalid={!!errors.capacity}
            />
          </Field>
        )}
        {mode === 'quick' ? (
          <ScheduleField id="registrationDeadline" label="报名截止" value={form.registrationDeadline}
            max={form.endAt || undefined} change={(registrationDeadline) => patch({ registrationDeadline })}
            optional error={errors.registrationDeadline} />
        ) : mode !== 'emergency' && (
          <Field
            label="报名截止"
            htmlFor="registrationDeadline"
            error={errors.registrationDeadline}
            hint="留空随活动结束，最晚可选结束时间"
          >
            <Input
              id="registrationDeadline"
              type="datetime-local"
              step="any"
              value={form.registrationDeadline}
              max={form.endAt || undefined}
              onChange={(event) => patch({ registrationDeadline: event.target.value })}
              invalid={!!errors.registrationDeadline}
            />
          </Field>
        )}
      </div>
    </>
  );
  const attendance = (
    <>
      {!form.isOnline && (mode === 'quick' || mode === 'professional') && (
        <Card className="space-y-3">
          <Switch
            checked={form.defaultLocationRequired}
            onChange={(checked) => patch({ defaultLocationRequired: checked })}
            label="要求定位签到"
            description="用于新建场次，关闭后仍可在考勤时间内扫码"
          />
          {form.defaultLocationRequired && (
            <Field
              label="默认允许距离（米）"
              htmlFor="defaultRadiusMeters"
              hint="留空沿用系统规则，可在场次单独设置"
              error={errors.defaultRadiusMeters}
            >
              <Input
                id="defaultRadiusMeters"
                type="number"
                min={50}
                max={10000}
                value={form.defaultRadiusMeters}
                onChange={(event) => patch({ defaultRadiusMeters: event.target.value })}
              />
            </Field>
          )}
        </Card>
      )}
    </>
  );
  const visibilityField = (
    <Field
      label="活动可见范围"
      htmlFor="visibilityCode"
      hint={
        form.visibilityCode === 'department' ? '本部门在册成员、发起人和有权限的管理审核人员可查看。报名仍要满足活动条件。' : undefined
      }
    >
      <Select
        id="visibilityCode"
        value={form.visibilityCode}
        onChange={(event) => {
          const visibilityCode = event.target.value as VisibilityCode;
          patch(mode === 'template' ? { templateVisibilityCode: visibilityCode } : { visibilityCode });
        }}
      >
        {Object.entries(activityVisibility).map(([code, label]) => (
          <option key={code} value={code}>
            {label}
          </option>
        ))}
      </Select>
    </Field>
  );
  const registration = (
      <Field label="报名方式" htmlFor="registrationModeCode">
        <Select
          id="registrationModeCode"
          value={form.registrationModeCode}
          onChange={(event) => patch({ registrationModeCode: event.target.value as RegistrationMode })}
        >
          {Object.keys(REGISTRATION_MODE).map((code) => (
            <option key={code} value={code} disabled={form.visibilityCode === 'invitation' && code === 'open_apply'}>
              {mode === 'quick' ? registrationLabel[code as RegistrationMode] : labelOf(REGISTRATION_MODE, code)}
            </option>
          ))}
        </Select>
      </Field>
  );
  const conditions = (
    <>
      <Card className="space-y-4">
        <Switch
          checked={form.requiresInsurance}
          onChange={(checked) => patch({ requiresInsurance: checked })}
          label="要求有效保险"
          description="报名时会校验保险是否覆盖活动日期"
        />
      </Card>
      <Field label="性别限制" htmlFor="genderRequirementCode">
        <Select
          id="genderRequirementCode"
          value={form.genderRequirementCode}
          onChange={(event) => patch({ genderRequirementCode: event.target.value })}
        >
          <option value="">不限</option>
          {Object.keys(GENDER_REQUIREMENT)
            .filter((code) => code !== 'any')
            .map((code) => (
              <option key={code} value={code}>
                {labelOf(GENDER_REQUIREMENT, code)}
              </option>
            ))}
        </Select>
      </Field>
      <GradeLimit value={form.gradeCodes} onChange={(gradeCodes) => patch({ gradeCodes })} />
    </>
  );
  const metrics = (
    <>
      <Field label="成果统计项目" htmlFor="metricChoice">
        <Select
          id="metricChoice"
          value={form.metricChoice}
          onChange={(event) => patch({ metricChoice: event.target.value })}
        >
          {METRIC_CHOICES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </Select>
      </Field>
      {form.metricChoice === 'required' && (
        <Field label="成果统计项目" htmlFor="metricSetId" error={errors.metricSetId}>
          <Select
            id="metricSetId"
            value={form.metricSetId}
            disabled={metricSets.isPending}
            onChange={(event) => patch({ metricSetId: event.target.value })}
          >
            <option value="">请选择</option>
            {metricSets.data?.map((set) => (
              <option key={set.id} value={set.id}>
                {metricSetLabel(set.name)}{set.version > 0 && ' · 第 ' + set.version + ' 版'}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </>
  );
  const settings = (
    <>
      {registration}
      {visibilityField}
      {conditions}
      {metrics}
      {mode === 'professional' && (
        <>
          <div className="border-t border-hairline pt-4">
            <h2 className="text-lg font-semibold tracking-tight text-ink">结算与成果策略</h2>
            <p className="mt-0.5 text-sm text-ink-2">留空则沿用组织默认策略，创建后可在活动设置里调整。</p>
          </div>
          <Field
            label="时长规则"
            htmlFor="timePolicy"
            hint={plannedFrom && plannedUntil ? undefined : '先填好起止时间'}
          >
            <Select
              id="timePolicy"
              value={form.timePolicyVersionId}
              onChange={(event) => patch({ timePolicyVersionId: event.target.value })}
              disabled={!plannedFrom || !plannedUntil || timePolicies.isPending}
            >
              <option value="">暂不选择</option>
              {timePolicies.data?.map((policy) => (
                <option key={policy.versionId} value={policy.versionId}>
                  {policy.policyName}
                </option>
              ))}
            </Select>
            <p className="mt-1 text-sm text-ink-2">
              未选择时不会自动配置时长规则，可能导致活动结束后无法完成分类时长结算。
            </p>
          </Field>
          <Field
            label="贡献分规则"
            htmlFor="contributionPolicy"
            hint={plannedFrom && plannedUntil ? undefined : '先填好起止时间'}
          >
            <Select
              id="contributionPolicy"
              value={form.contributionPolicyVersionId}
              onChange={(event) => patch({ contributionPolicyVersionId: event.target.value })}
              disabled={!plannedFrom || !plannedUntil || contributionPolicies.isPending}
            >
              <option value="">沿用默认</option>
              {contributionPolicies.data?.map((policy) => (
                <option key={policy.versionId} value={policy.versionId}>
                  {policy.policyName}
                </option>
              ))}
            </Select>
          </Field>
        </>
      )}
    </>
  );
  const attachments = !!cover || gallery.length > 0 || !!illustration;
  const participation = form.isOnline && !!form.location;
  const unsaved = checkpoint === 'failed' || checkpoint === 'empty' ? undefined
    : attachments || participation
      ? [attachments && '图片',participation && '线上参与方式'].filter(Boolean).join('和') + '未暂存，离开后需要重新填写或选择。其他内容已暂存到本标签页。'
      : undefined;
  const status = checkpoint === 'failed' ? '无法暂存，请勿离开或刷新此页'
    : checkpoint === 'empty' ? ''
    : '仅本机暂存 · 创建后可在我的草稿中续填';
  const quick = mode === 'quick';
  const dirty = draftForm !== original;
  const leaveGuard = attachments || (dirty && (!quick || checkpoint === 'failed' || participation || checkpoint === 'empty'));
  return (
    <div ref={viewportForm} className={quick ? 'min-w-0 [&_input]:scroll-my-24 [&_textarea]:scroll-my-24 [&_select]:scroll-my-24' : 'pb-8'}>
      <CreateLeaveGuard dirty={leaveGuard} busy={create.isPending} saved={saved} unsaved={quick ? unsaved : undefined}
        onBack={preview ? () => setPreview(false) : discard ? () => setDiscard(false) : undefined} />
      <TopBar title="新建活动" subtitle={quick && checkpoint === 'restored' ? '已恢复本标签页的填写' : undefined} back={returnToList ?? '/manage'} actions={quick && (dirty || attachments) && (
        <Button size="sm" variant="ghost" className="px-1!" disabled={create.isPending} onClick={() => setDiscard(true)}>另起一份</Button>
      )} />
      {preview && <QuickActivityPreview form={form} organization={organizationName}
        activityType={activityTypes.data?.find(({code})=>code===form.activityTypeCode)?.label}
        cover={cover} gallery={gallery} illustration={illustration} close={() => setPreview(false)} />}
      <ConfirmDialog open={discard} title="放弃这份填写？" danger
        description="将清除本页已填内容和所选图片。已保存的活动草稿不受影响。"
        confirmLabel="放弃并新建" cancelLabel="继续填写"
        onConfirm={() => { startOver(); if (window.scrollY) window.scrollTo(0,0); }}
        onCancel={() => setDiscard(false)} />
      <div className={quick ? 'space-y-2' : 'space-y-5 pt-4'}>
        {!quick && <ModeSelector canCall={canCall} mode={mode} onChange={changeMode} />}

        {!online && <p role="status" className="mx-4 text-sm text-warn-ink">当前离线。已填内容仍在，联网后再创建草稿。</p>}
        {checkFailed && online && (
          <div className="mx-4 flex items-center gap-2 text-sm" role="alert">
            <p>暂时无法核对发起权限。请保留此页，稍后重试。</p>
            <Button size="sm" variant="secondary" disabled={checking} onClick={() => void verify().catch(() => undefined)}>重新核对</Button>
          </div>
        )}
        {mode !== 'quick' && <Stepper step={step} />}

          <fieldset className={quick ? 'min-w-0 space-y-2' : 'min-w-0 space-y-4 px-4'} disabled={create.isPending}>
            {mode === 'quick' ? (
              <>
                <QuickActivityFields form={form} errors={errors} patch={patch} changeOnline={changeOnline}
                  organizations={organizations} activityTypes={activityTypes} />
                <section aria-label="活动介绍" className="space-y-3 bg-surface px-4 py-4">
                  {description}
                  <details open={!!cover || gallery.length > 0 || undefined}>
                    <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-base font-medium">
                      封面与相册
                      <ChevronDown size={18} className="text-ink-2" aria-hidden />
                    </summary>
                    <div className="space-y-3">{images}</div>
                  </details>
                </section>
                <section className="space-y-3 bg-surface px-4 pt-3 pb-1" aria-label="报名设置">
                  <Field label="名额" htmlFor="capacity" error={errors.capacity} className="grid grid-cols-[5.25rem_minmax(0,1fr)] items-center space-y-0! [&>label]:text-base! [&>label]:font-semibold! [&>p]:col-span-full">
                    <Input id="capacity" type="number" inputMode="numeric" min={1} placeholder="留空不限人数"
                      value={form.capacity} onChange={(event) => patch({ capacity: event.target.value })} invalid={!!errors.capacity} />
                  </Field>
                  <QuickActivityAudience form={form} />
                  <p className="pb-1 text-sm text-ink-2">创建草稿不发招募通知。</p>
                  <div className="border-t border-hairline">
                    <button type="button" className="flex min-h-12 w-full items-center justify-between py-3 text-left font-medium"
                      aria-expanded={expanded} aria-controls="more-settings" onClick={() => setExpanded(!expanded)}>
                      更多设置（选填）
                      <span aria-hidden="true" className="text-sm font-normal text-brand">{expanded ? '收起' : '展开'}</span>
                    </button>
                    {!expanded && <p className="pb-3 text-sm text-ink-2">图文详情、报名条件、可见范围与考勤</p>}
                    <div id="more-settings" hidden={!expanded}>
                      {expanded && (
                        <>
                          <QuickSettingGroup label="图文详情" summary={form.content.trim() ? '已填写正文' : undefined}>
                            {details}
                          </QuickSettingGroup>
                          <QuickSettingGroup label="报名与录取" summary={registrationLabel[form.registrationModeCode]}>
                            {registration}
                            {form.visibilityCode === 'invitation' && (
                              <p className="text-sm text-ink-2">仅受邀人可见时，不能开放队员申请。</p>
                            )}
                            {limits}
                            {allocation}
                            {form.allocationModeCode === 'first_come' && form.registrationModeCode === 'open_apply' && (
                              <p className="text-sm text-ink-2">符合条件的队员可能直接录取或进入候补。</p>
                            )}
                            {registrationNotes}
                          </QuickSettingGroup>
                          <QuickSettingGroup label="报名条件" summary={registrationLimits(form) || '等级、性别与保险'}>
                            {conditions}
                          </QuickSettingGroup>
                          <QuickSettingGroup label="可见范围与通知" summary={activityVisibilityLabel(form.visibilityCode)}>
                            {visibilityField}
                            <p className="text-sm text-ink-2">
                              {form.visibilityCode === 'invitation' && '已关闭队员自主申请。'}
                              {recruitmentNotice(form.visibilityCode, form.registrationModeCode === 'open_apply', form.registrationModeCode)}。
                              此处不能单独选择招募对象。报名结果和活动变更提醒另按规则处理。
                            </p>
                          </QuickSettingGroup>
                          {!form.isOnline && (
                            <QuickSettingGroup label="考勤" summary={attendanceLimit(form) || '定位签到与允许距离'}>
                              {attendance}
                            </QuickSettingGroup>
                          )}
                          <QuickSettingGroup label="成果统计" summary={METRIC_CHOICES.find(({ value }) => value === form.metricChoice)?.label}>
                            {metrics}
                          </QuickSettingGroup>
                        </>
                      )}
                    </div>
                  </div>
                </section>
                <ModeSelector canCall={canCall} mode={mode} onChange={changeMode} />
                <p className="px-4 pb-4 text-sm leading-relaxed text-ink-2">
                  本标签页只暂存一份填写，最长 24 小时。图片和线上参与方式不暂存。创建草稿后，可从「我的草稿」继续补充场次和成果要求。
                </p>
              </>
            ) : (
              <>
                {step === 0 && (
                  <>
                    {basic}
                    {images}
                    {mode !== 'template' && allocation}
                    {description}
                    {details}
                  </>
                )}
                {step === 1 && (
                  <>
                    {schedule}
                    {limits}
                    {attendance}
                    {mode === 'professional' && (
                      <SessionEditor
                        form={form}
                        errors={errors}
                        onChange={(sessions) => patch({ sessions })}
                      />
                    )}
                  </>
                )}

                {step === 2 && mode === 'template' && (
                  <>
                    <Card className="text-sm text-ink-2">
                      名额、报名方式和保险要求沿用模板。修改可见范围只影响这次活动。
                    </Card>
                    {visibilityField}
                    <GradeLimit value={form.gradeCodes} onChange={(templateGradeCodes) => patch({templateGradeCodes})} />
                    <details className="text-sm text-ink-2">
                      <summary className="py-3">
                        地点设置（选填） · {PLACE_VISIBILITY[form.placeVisibility]}
                      </summary>
                      <Field
                        label="地点可见范围"
                        htmlFor="placeVisibility"
                        hint="决定哪些人能看到标准地址和集合点"
                      >
                        <Select
                          id="placeVisibility"
                          value={form.placeVisibility}
                          onChange={(event) =>
                            patch({ placeVisibility: event.target.value as PlaceVisibility })
                          }
                        >
                          {(Object.keys(PLACE_VISIBILITY) as PlaceVisibility[]).map((code) => (
                            <option key={code} value={code}>
                              {PLACE_VISIBILITY[code]}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    </details>
                  </>
                )}

                {step === 2 && mode === 'emergency' && (
                  <>
                    <div>
                      <h2 className="text-lg font-semibold tracking-tight text-ink">呼叫范围</h2>
                      <p className="mt-0.5 text-sm text-ink-2">
                        系统会安排向所选组织的队员发送站内通知。呼叫不占用名额，应急草稿不能发布。
                      </p>
                    </div>
                    {errors.callOrganizationIds && (
                      <p className="text-sm text-danger-ink">{errors.callOrganizationIds}</p>
                    )}
                    <Card className="space-y-3">
                      {organizations.map((organization) => (
                        <Checkbox
                          key={organization.organizationId}
                          checked={form.callOrganizationIds.includes(organization.organizationId)}
                          onChange={(checked) =>
                            patch({
                              callOrganizationIds: checked
                                ? [...form.callOrganizationIds, organization.organizationId]
                                : form.callOrganizationIds.filter((id) => id !== organization.organizationId),
                            })
                          }
                          label={organization.name}
                          description={organization.pathLabel}
                        />
                      ))}
                    </Card>
                  </>
                )}

                {step === 2 && mode === 'professional' && settings}
                {step === 3 && (
                  <>
                    <Card>
                      <KeyValue
                        items={[
                          { label: '创建方式', value: MODES.find((entry) => entry.value === mode)?.title },
                          { label: '标题', value: form.title },
                          { label: '组织', value: organizationName },
                          ...(mode !== 'emergency' ? [{label: '队员等级限制', value: gradeLabel(form.gradeCodes)}] : []),
                          ...(mode === 'template'
                            ? [{ label: '模板', value: templateName }]
                            : [
                                {
                                  label: '类型',
                                  value:
                                    activityTypes.data?.find(({ code }) => code === form.activityTypeCode)
                                      ?.label ?? '活动类型暂不可用',
                                },
                              ]),
                          {
                            label: '时间',
                            value: form.startAt.length > 16 || form.endAt.length > 16
                              ? creationSchedule(form.startAt, form.endAt)
                              : fmtRange(fromDraftTime(form.startAt), fromDraftTime(form.endAt)),
                          },
                          { label: form.isOnline ? '线上参与方式' : '地图标准地址', value: form.location },
                          ...(form.locationSupplement
                            ? [{ label: '具体集合点', value: form.locationSupplement }]
                            : []),
                          ...(mode === 'emergency'
                            ? [{ label: '通知区域', value: form.coarseLocation }]
                            : []),
                          {
                            label: '名额',
                            value:
                              mode === 'template'
                                ? '沿用模板'
                                : form.capacity
                                  ? `${form.capacity} 人`
                                  : '不限',
                          },
                          ...(mode === 'professional'
                            ? [
                                {
                                  label: '报名截止',
                                  value: deadlineLabel(fromDraftTime(form.registrationDeadline)),
                                },
                                {
                                  label: '报名方式',
                                  value: labelOf(REGISTRATION_MODE, form.registrationModeCode),
                                },
                                { label: '保险', value: form.requiresInsurance ? '要求有效保险' : '不要求' },
                              ]
                            : []),
                          ...(mode === 'professional'
                            ? [
                                {
                                  label: '场次',
                                  value: `${form.sessions.length} 个，共 ${form.sessions.reduce((sum, session) => sum + session.positions.length, 0)} 个岗位`,
                                },
                                {
                                  label: '成果统计项目',
                                  value:
                                    METRIC_CHOICES.find((choice) => choice.value === form.metricChoice)
                                      ?.label ??
                                    metricSetLabel(metricSets.data?.find((set) => set.id === form.metricSetId)?.name),
                                },
                                {
                                  label: '时长规则',
                                  value: (
                                    <TimePolicySummary
                                      policyName={
                                        timePolicies.data?.find(
                                          (policy) => policy.versionId === form.timePolicyVersionId,
                                        )?.policyName
                                      }
                                    />
                                  ),
                                },
                                {
                                  label: '贡献分规则',
                                  value:
                                    contributionPolicies.data?.find(
                                      (policy) => policy.versionId === form.contributionPolicyVersionId,
                                    )?.policyName ?? '沿用默认',
                                },
                              ]
                            : []),
                          ...(mode !== 'emergency'
                            ? [{ label: '活动可见范围', value: activityVisibilityLabel(form.visibilityCode) }]
                            : []),
                          ...(mode === 'template'
                            ? [{ label: '地点可见范围', value: PLACE_VISIBILITY[form.placeVisibility] }]
                            : []),
                          ...(mode === 'emergency'
                            ? [
                                {
                                  label: '呼叫组织',
                                  value: form.callOrganizationIds
                                    .map(
                                      (id) =>
                                        organizations.find((item) => item.organizationId === id)
                                          ?.name ?? '组织名称暂不可用',
                                    )
                                    .join('、'),
                                },
                              ]
                            : []),
                        ]}
                      />
                    </Card>
                    <p className="text-sm text-ink-2">
                      {mode === 'emergency'
                        ? '提交后生成应急草稿，站内通知会排队发送。补齐信息后仍不能发布。'
                        : '保存后只有你能看到草稿。补齐信息后，可按权限提交审核或确认发布。'}
                    </p>
                  </>
                )}
              </>
            )}
            {submitError && !quick && (
              <p
                role="alert"
                className="rounded-control border border-hairline bg-danger-tint px-3.5 py-2.5 text-sm text-danger-ink"
              >
                {submitError}
              </p>
            )}

            {quick ? (
              <div ref={viewportActions} className="sticky bottom-0 z-20 border-t border-hairline bg-surface px-4 pt-2.5 pb-[calc(0.625rem+var(--safe-bottom))]">
                {submitError && <p role="alert" className="mb-2 text-sm text-danger-ink">{submitError}</p>}
                {(unsaved || status || !online) && (
                  <p role="status" className={cn('mb-2 text-balance text-sm', checkpoint === 'failed' ? 'text-danger-ink' : 'text-ink-2')}>
                    {!online && '已离线 · '}{unsaved ? unsaved.split('，')[0] : status || '联网后可创建草稿'}
                  </p>
                )}
                <div className="grid grid-cols-[2fr_3fr] gap-3">
                  <Button variant="secondary" className="px-2!" aria-label="预览活动" icon={<Eye size={18} aria-hidden />} disabled={create.isPending} onClick={() => { if (checkQuickFields()) setPreview(true); }}>预览</Button>
                  <Button onClick={submit} loading={create.isPending} disabled={creationUnavailable}>{SUBMIT_LABEL.quick}</Button>
                </div>
              </div>
            ) : (
            <div className="flex gap-2 pt-1">
              <Button
                variant="secondary"
                block
                onClick={() => (step === 0 ? (returnToList ? returnToList() : navigate('/manage')) : setStep((current) => current - 1))}
                disabled={create.isPending}
              >
                {step === 0 ? '取消' : '上一步'}
              </Button>
              {step < STEPS.length - 1 ? (
                <Button block onClick={goNext}>
                  下一步
                </Button>
              ) : (
                <Button block onClick={submit} loading={create.isPending} disabled={creationUnavailable}>
                  {SUBMIT_LABEL[mode]}
                </Button>
              )}
            </div>
            )}
          </fieldset>
      </div>
    </div>
  );
}
