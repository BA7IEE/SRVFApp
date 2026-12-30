import type { EffectiveTargetDto } from '@/api/client';
import type { AppManagedActivityProjectionDto } from '@/api/generated/app/types';
import { ALLOCATION_MODE, labelOf } from '@/lib/labels';

// 现行普通新建会按报名模式写入 isPublicRegistration。读历史记录时两者可能不一致。
// 首发预览的 recipientCount 只涉及变更影响人数，不能证明招募人数或触达结果。
export function recruitmentNotice(
  visibility: string | null | undefined,
  enabled?: boolean,
  mode?: string | null,
) {
  if (enabled === false) return '发布后不发招募通知';
  if (enabled !== true || mode !== 'open_apply' || visibility === 'invitation') return '招募通知待核对';
  if (visibility === 'department') return '发布时可能通知承办部门内的队员';
  return '发布时可能通知可见范围内的队员';
}

export const registrationLabel = {
  open_apply: '队员可申请',
  invitation_only: '仅邀请',
  admin_only: '由管理员安排',
  paused: '暂停报名',
};

type RegistrationSettings = {
  visibilityCode?: string | null;
  registrationModeCode?: string | null;
  isPublicRegistration?: boolean;
};

// 判断同一份数据内部是否自洽。不同读数相等，不能证明设置本身有效。
export function registrationConflict(settings: RegistrationSettings) {
  const { visibilityCode, registrationModeCode: mode, isPublicRegistration: enabled } = settings;
  if (typeof enabled !== 'boolean') return false;
  if (visibilityCode === 'invitation' && (enabled || !mode || mode === 'open_apply')) return true;
  return !!mode && Object.hasOwn(registrationLabel, mode) && (mode === 'open_apply') !== enabled;
}

export function registrationProblem(settings: RegistrationSettings) {
  const { registrationModeCode: mode, isPublicRegistration: enabled } = settings;
  if (typeof enabled !== 'boolean' || (mode && !Object.hasOwn(registrationLabel, mode)))
    return '暂时无法核对报名设置，请刷新后再试。';
  if (!registrationConflict(settings)) return;
  if (settings.visibilityCode === 'invitation')
    return mode ? '仅受邀人可见，不能开放申请。' : '仅受邀人可见，请先明确报名方式。';
  return enabled ? '报名方式与自主报名设置不一致。' : '自主报名已关闭，与报名方式不一致。';
}

export function registrationName(activity: AppManagedActivityProjectionDto) {
  const mode = activity.registrationModeCode;
  return !registrationProblem(activity) && mode ? registrationLabel[mode] : '报名方式待核对';
}

// 录取方式来自本场详情。直发对象和预览均不含这个字段。
export function registrationSummary(activity: AppManagedActivityProjectionDto) {
  return registrationName(activity) + ' · ' + labelOf(ALLOCATION_MODE, activity.allocationModeCode);
}

export function admissionNote(activity: AppManagedActivityProjectionDto) {
  if (!registrationProblem(activity) && activity.registrationModeCode === 'open_apply' && activity.allocationModeCode === 'first_come')
    return '符合条件的队员可能直接录取或进入候补。';
}

// 首发详情只带部门编号。名称由同一编号的部门选项核对，不用预览值填补上一步缺项。
export function sameInitialPublication(
  activity: AppManagedActivityProjectionDto | EffectiveTargetDto,
  organizationName: string | undefined,
  next: EffectiveTargetDto,
) {
  const activityId = 'id' in activity ? activity.id : activity.activityId;
  return (
    activity.statusCode === 'draft' &&
    next.statusCode === 'draft' &&
    !!activityId && activityId === next.activityId &&
    !!activity.title && activity.title === next.title &&
    !!activity.organizationId && activity.organizationId === next.organizationId &&
    !!organizationName?.trim() && organizationName === next.organizationName &&
    ['internal', 'department', 'invitation'].includes(next.visibilityCode) &&
    activity.visibilityCode === next.visibilityCode &&
    Object.hasOwn(registrationLabel, next.registrationModeCode) &&
    activity.registrationModeCode === next.registrationModeCode &&
    !registrationProblem(next) && activity.isPublicRegistration === next.isPublicRegistration &&
    typeof next.isOnline === 'boolean' && activity.isOnline === next.isOnline &&
    typeof next.requiresInsurance === 'boolean' && activity.requiresInsurance === next.requiresInsurance
  );
}

export function audience(t: EffectiveTargetDto, activity: AppManagedActivityProjectionDto) {
  const audience =
    (
      {
        department: '仅承办部门可见 · ' + t.organizationName,
        internal: '队内可见',
        invitation: '仅受邀者',
      } as Record<string, string>
    )[t.visibilityCode] ?? '请核对可见范围';
  const notify = recruitmentNotice(t.visibilityCode, t.isPublicRegistration, t.registrationModeCode);
  const note = admissionNote(activity);
  return [
    audience,
    '招募 · ' + notify,
    registrationSummary(activity),
    ...(note ? [note] : []),
    ...(t.requiresInsurance ? ['参加须有有效保险'] : []),
  ];
}
