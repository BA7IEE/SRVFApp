import { describe, expect, it } from 'vitest';
import type { AppActivityPunchStateDto } from '@/api/generated/app/types';
import { punchAvailability } from '@/features/activities/punch-availability';

const state = (status: 'not_checked_in' | 'present' | 'checked_out' | 'early_departed', availabilityStatus: 'open' | 'closed') => {
  const action = status === 'present' ? 'check_out' : 'check_in';
  return { locationRequired: false, isPresent: status === 'present', attendanceStatus: status, nextAllowedAction: action, serverTime: '2026-12-06T15:51:36.000Z', actionAvailability: { action, status: availabilityStatus, opensAt: '2026-12-06T14:00:00.000Z', closesAt: '2026-12-06T15:55:00.000Z', reason: availabilityStatus === 'open' ? null : 'window_closed' } } as AppActivityPunchStateDto;
};
describe('本人考勤动作窗口', () => {
  it.each(['not_checked_in', 'present', 'checked_out', 'early_departed'] as const)('%s 允许服务端确认开放的动作', (status) => {
    expect(punchAvailability(state(status, 'open'), 0).kind).toBe('open');
  });
  it.each(['not_checked_in', 'present', 'checked_out', 'early_departed'] as const)('%s 关闭时不假定可操作', (status) => {
    expect(punchAvailability(state(status, 'closed'), 0).kind).toBe('closed');
  });
  it('开放快照到期后失效，只有重新读取到新窗口才能开放', () => {
    expect(punchAvailability(state('checked_out', 'open'), 205_000).kind).toBe('closed');
    const renewed = state('checked_out', 'open');
    renewed.actionAvailability.closesAt = '2026-12-06T16:55:00.000Z';
    expect(punchAvailability(renewed, 205_000).kind).toBe('open');
  });
  it('界面时钟最多滞后一拍时不误报异常；较大的倒退仍需重读', () => {
    expect(punchAvailability(state('present', 'open'), -500).kind).toBe('open');
    expect(punchAvailability(state('present', 'open'), -1001).kind).toBe('invalid');
  });
  it('缺少动作许可、状态、定位要求或字段冲突时均不可操作', () => {
    const legacy = state('checked_out', 'open');
    delete (legacy as Partial<AppActivityPunchStateDto>).actionAvailability;
    expect(punchAvailability(legacy, 0).kind).toBe('invalid');
    for (const key of ['locationRequired', 'attendanceStatus', 'nextAllowedAction', 'isPresent', 'serverTime'] as const) {
      const incomplete = state('not_checked_in', 'open');
      delete (incomplete as Partial<AppActivityPunchStateDto>)[key];
      expect(punchAvailability(incomplete, 0).kind).toBe('invalid');
    }
    const invalid = state('present', 'open');
    invalid.actionAvailability.action = 'check_in';
    expect(punchAvailability(invalid, 0).kind).toBe('invalid');
  });
});
