import { activityTypeLabel } from '@/lib/labels';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { AppActivityDetailSessionDto, AppActivityDetailSessionPositionDto } from '@/api/generated/app/types';
import { toNullable } from '@/lib/nullable';
import { buildPreferences, PreferencePicker, validatePreferences, type PreferenceValue } from '@/features/activities/components/PreferencePicker';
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
    id,
    code: id,
    name,
    positions,
    startAt: '2026-12-11T00:00:00Z',
    endAt: '2026-12-11T01:00:00Z',
    locationText: '合成场地',
    locationSupplement: null,
    locationRequired: false,
    capacity: toNullable(10),
    qualification: passed,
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


it('同一场显示真实志愿名次，重勾后更新顺序且不选入资格不符的岗位', () => {
  const barred = {
    ...position('barred', '受限岗位', 2, 2),
    qualification: { resultCode: 'fail' as const, unmetRules: [] },
  };
  const choices = [session('same', '同一场', [
    position('consult', '咨询岗位', 2, 2),
    position('guide', '引导岗位', 3, 3),
    barred,
  ])];
  const submitted = vi.fn();
  function Preview() {
    const [prefs, setPrefs] = useState<PreferenceValue>({ same: [] });
    return (
      <>
        <PreferencePicker sessions={choices} value={prefs} onChange={setPrefs} />
        <button type="button" onClick={() => submitted(buildPreferences(choices, prefs))}>核对志愿</button>
      </>
    );
  }
  render(<Preview />);
  expect(screen.getByText(/同一场次按勾选顺序/)).toBeVisible();
  const consult = screen.getByRole('checkbox', { name: /咨询岗位/ });
  const guide = screen.getByRole('checkbox', { name: /引导岗位/ });
  const blocked = screen.getByRole('checkbox', { name: /受限岗位/ });

  fireEvent.click(consult);
  fireEvent.click(guide);
  expect(consult).toHaveAccessibleName(/第 1 志愿/);
  expect(guide).toHaveAccessibleName(/第 2 志愿/);
  expect(blocked).toBeDisabled();
  expect(blocked).not.toHaveAccessibleName(/志愿/);

  fireEvent.click(consult);
  expect(guide).toHaveAccessibleName(/第 1 志愿/);
  expect(consult).not.toHaveAccessibleName(/志愿/);
  fireEvent.click(consult);
  expect(consult).toHaveAccessibleName(/第 2 志愿/);
  fireEvent.click(screen.getByRole('button', { name: '核对志愿' }));
  expect(submitted).toHaveBeenCalledWith([{ sessionId: 'same', positionIds: ['guide', 'consult'] }]);
});

it('不合格的场次不能误选，提示型场次仍可选择', () => {
  const change = vi.fn();
  const choices = [
    { ...sessions[0]!, qualification: { resultCode: 'fail' as const, unmetRules: [] } },
    { ...sessions[1]!, qualification: { resultCode: 'warn' as const, unmetRules: [] } },
  ];
  render(<PreferencePicker sessions={choices} value={{}} onChange={change} />);
  const bad = screen.getByRole('checkbox', { name: /第一场/ });
  expect(bad).toBeDisabled();
  fireEvent.click(bad);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox', { name: /第二场/ }));
  expect(change).toHaveBeenCalledWith({ evening: [] });
});

it('预选后资格失效须能移除，不把已拒绝的场次或岗位送出', () => {
  const change = vi.fn();
  const failed = { resultCode: 'fail' as const, unmetRules: [] };
  const invalid = [
    { ...sessions[0]!, qualification: failed },
    { ...sessions[1]!, positions: [{ ...sessions[1]!.positions[0]!, qualification: failed }] },
  ];
  const picked = { morning: ['first'], evening: ['second'] };
  render(<PreferencePicker sessions={invalid} value={picked} onChange={change} />);
  expect(validatePreferences(invalid, picked)).toContain('第一场');
  fireEvent.click(screen.getByRole('checkbox', { name: /第一场/ }));
  expect(change).toHaveBeenCalledWith({ evening: ['second'] });
  expect(validatePreferences(invalid, { evening: ['second'] })).toContain('协作岗位');
  const button = screen.getAllByRole('checkbox', { name: /协作岗位/ }).at(-1)!;
  expect(button).not.toBeDisabled();
  fireEvent.click(button);
  expect(change).toHaveBeenCalledWith({ morning: ['first'], evening: [] });
  expect(validatePreferences(sessions, picked)).toBeNull();
});

it('实际活动使用一级类型时显示中文名，子类保留父子关系，未知类型不冒充已知类型', () => {
  expect(activityTypeLabel('training')).toBe('训练');
  expect(activityTypeLabel('team_training')).toBe('训练 · 队伍训练');
  expect(activityTypeLabel('unknown_code')).toBe('unknown_code');
  expect(activityTypeLabel(null)).toBe('—');
});
