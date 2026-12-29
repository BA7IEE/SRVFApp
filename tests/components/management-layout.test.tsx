import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { AppManagedActivityDetailDto as Detail } from '@/api/generated/app/types';
import { FilterBar } from '@/features/manage/FilterBar';
import { isToday, managementTask } from '@/features/manage/management-task';

afterEach(cleanup);
const now = new Date(2026, 11, 29, 10, 30);
const live = {
  statusCode: 'published',
  startAt: new Date(2026, 11, 29, 8).toISOString(),
  endAt: new Date(2026, 11, 29, 12).toISOString(),
};
const detail = {
  activity: live,
  closure: { status: 'published' },
  counts: { sessions: 2, pendingRegistrations: 3 },
  canReadRegistrations: true,
  myResponsibility: {
    responsibilityType: 'collaborator',
    canManageAttendance: true,
    canManageRegistrations: false,
  },
} as Detail;

test('跨午夜仍为今天，过期、无效时段不优先', () => {
  expect(isToday(new Date(2026, 11, 28, 21).toISOString(), live.endAt, now)).toBe(true);
  expect(isToday('invalid', live.endAt, now)).toBe(false);
  expect(isToday(live.endAt, live.startAt, now)).toBe(false);
});
test('协办按实际分工，发起人、缺详情和缺场次都不推定考勤权', () => {
  expect(managementTask(detail, now)?.path).toBe('onsite?tab=proxy');
  expect(managementTask(undefined, now)).toBeNull();
  expect(managementTask({ ...detail, myResponsibility: null }, now)).toBeNull();
  expect(managementTask({ ...detail, counts: { ...detail.counts, sessions: 0 } }, now)).toBeNull();
  expect(
    managementTask(
      {
        ...detail,
        myResponsibility: {
          responsibilityType: 'collaborator',
          canManageRegistrations: true,
          canManageAttendance: false,
        },
      },
      now,
    )?.path,
  ).toBe('registrations');
});
test('活动结束只引导核对，已完成只查记录', () => {
  expect(managementTask(detail, new Date(2026, 11, 29, 15))?.label).toBe('核对考勤');
  expect(
    managementTask({ ...detail, activity: { ...detail.activity, statusCode: 'completed' } }, now)?.path,
  ).toBe('onsite?tab=records');
});
test('更多可按 Escape 返回原按钮，不改变筛选', () => {
  const change = vi.fn();
  render(
    <FilterBar
      label="筛选"
      options={[
        { value: 'all', label: '全部' },
        { value: 'done', label: '已结束' },
      ]}
      primary={['all']}
      value="all"
      onChange={change}
    />,
  );
  const button = screen.getByRole('button', { name: '更多' });
  fireEvent.click(button);
  fireEvent.keyDown(screen.getByRole('button', { name: '已结束' }), { key: 'Escape' });
  expect(button).toHaveFocus();
  expect(change).not.toHaveBeenCalled();
  expect(button).toHaveAttribute('aria-expanded', 'false');
});

test('今天以北京时间为界，隔夜未结束保留，次日开始不提前出现', () => {
  const midnight = new Date('2026-12-29T16:00:00.000Z');
  expect(isToday('2026-12-29T15:30:00Z', '2026-12-29T15:59:59Z', midnight)).toBe(false);
  expect(isToday('2026-12-29T15:30:00Z', '2026-12-29T16:20:00Z', midnight)).toBe(true);
  expect(isToday('2026-12-30T16:00:00Z', '2026-12-30T18:00:00Z', midnight)).toBe(false);
});
