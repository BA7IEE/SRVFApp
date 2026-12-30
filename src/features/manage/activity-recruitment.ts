import type { AppManagedActivityProjectionDto } from '@/api/generated/app/types';
import { ALLOCATION_MODE, labelOf } from '@/lib/labels';

// 现行普通新建会按报名模式写入 isPublicRegistration。读历史记录时两者可能不一致。
// 首发预览的 recipientCount 只涉及变更影响人数，不能证明招募人数或触达结果。
export function recruitmentNotice(
  visibility: string | null | undefined,
  enabled?: boolean,
  mode?: string | null,
) {
  if (enabled === false && (mode === 'paused' || mode === 'admin_only' || mode === 'invitation_only')) {
    return '发布后不发招募通知';
  }
  if (visibility === 'department') return '发布时可能通知承办部门内的队员';
  return '发布时可能通知可见范围内的队员';
}

export const registrationLabel = {
  open_apply: '队员可申请',
  invitation_only: '仅邀请',
  admin_only: '由管理员安排',
  paused: '暂停报名',
};

// 录取方式来自本场详情。直发对象和预览均不含这个字段。
export function registrationSummary(activity: AppManagedActivityProjectionDto) {
  const registration = activity.registrationModeCode && registrationLabel[activity.registrationModeCode];
  const allocation = labelOf(ALLOCATION_MODE, activity.allocationModeCode);
  return (registration || '报名方式待核对') + ' · ' + allocation;
}

export function admissionNote(activity: AppManagedActivityProjectionDto) {
  if (activity.registrationModeCode === 'open_apply' && activity.allocationModeCode === 'first_come')
    return '符合条件的队员可能直接录取或进入候补。';
}
