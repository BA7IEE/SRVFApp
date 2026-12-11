import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { AppActivityDetailSessionDto, AppActivityDetailSessionPositionDto } from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import { PreferencePicker } from '@/features/activities/components/PreferencePicker';
import { SessionList } from '@/features/activities/components/SessionList';

const passed: AppActivityDetailSessionDto['qualification'] = { resultCode: 'pass', unmetRules: [] };

function position(
  id: string,
  name: string,
  capacity: number | null,
  remainingCapacity?: number,
): AppActivityDetailSessionPositionDto {
  return {
    id, code: id, name, attendanceRoleCode: 'service', capacity: toNullable(capacity), remainingCapacity,
    startAt: null, endAt: null, genderRequirementCode: null, description: null, equipmentNotes: null,
    sortOrder: 0, qualification: passed,
  };
}

function session(id: string, name: string, positions: AppActivityDetailSessionPositionDto[]): AppActivityDetailSessionDto {
  return {
    id, code: id, name, positions, startAt: '2026-12-11T00:00:00Z', endAt: '2026-12-11T01:00:00Z',
    locationText: '合成场地', locationRequired: false, capacity: toNullable(10), qualification: passed,
  };
}

const sessions = [
  session('morning', '第一场', [position('first', '协作岗位', 1, 0)]),
  session('evening', '第二场', [
    position('second', '协作岗位', 2, 1),
    position('unlimited', '不限岗位', null),
    position('unavailable', '未读取余量的岗位', 3),
  ]),
];

it('详情只显示本场次岗位的余量，区分已满、不限和只有上限', () => {
  render(<SessionList sessions={sessions} />);
  expect(screen.getByText('已满 1 人')).toBeInTheDocument();
  expect(screen.getByText('余 1 / 2 人')).toBeInTheDocument();
  expect(screen.getByText('不限名额')).toBeInTheDocument();
  expect(screen.getByText('上限 3 人')).toBeInTheDocument();
  expect(screen.getAllByText('场次名额 10 人')).toHaveLength(2);
});

it('报名匹配场次岗位本身，同名岗位余量不同且满员仍可选志愿', () => {
  const change = vi.fn();
  render(<PreferencePicker sessions={sessions} value={{ morning: [], evening: [] }} onChange={change} />);
  const full = screen.getByText('已满 1 人').closest('label')!;
  const room = screen.getByText('余 1 / 2 人').closest('label')!;
  expect(within(full).getByRole('checkbox')).toBeEnabled();
  expect(within(room).getByRole('checkbox')).toBeEnabled();
  expect(screen.getByText('不限名额')).toBeInTheDocument();
  expect(screen.getByText('上限 3 人')).toBeInTheDocument();
  fireEvent.click(within(room).getByRole('checkbox'));
  expect(change).toHaveBeenCalledWith({ morning: [], evening: ['second'] });
});
