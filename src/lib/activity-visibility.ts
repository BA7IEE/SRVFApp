import type { AppActivityDetailDto } from '@/api/generated/app/types';

export type ActivityVisibility = AppActivityDetailDto['visibilityCode'];

export const activityVisibility = {
  internal: '全队可见',
  department: '仅本部门可见',
  invitation: '仅受邀人可见',
} as const satisfies Record<ActivityVisibility, string>;

export function activityVisibilityLabel(code?: ActivityVisibility | null) {
  return activityVisibility[code ?? 'internal'] ?? '无法识别';
}
