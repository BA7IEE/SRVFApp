import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AppManagedActivityDetailDto } from '@/api/generated/app/types';
import { ChangeReviewForm, type ChangeProposal } from '@/features/manage/ChangeReviewForm';

vi.mock('@/features/manage/setup-api', () => ({
  useSetupSessions: () => ({ data: [session] }),
  useSetupSessionPositions: () => [{ data: [position] }],
  useLeaderOptions: () => ({ data: [] }),
  useInvalidateSetup: () => vi.fn(),
}));

const startAt = '2026-12-10T01:00:23.456Z';
const endAt = '2026-12-10T04:00:45.678Z';
const session = {
  sessionId: 'session-001',
  statusCode: 'scheduled',
  code: 'S1',
  name: '原场次',
  startAt,
  endAt,
  locationText: '  合成地点  ',
  meetingPoint: '  原集合点  ',
  locationRequired: false,
  checkInOpenAt: startAt,
  checkInCloseAt: startAt,
  checkOutOpenAt: endAt,
  checkOutCloseAt: endAt,
  lateGraceMinutes: 15,
  earlyLeaveThresholdMinutes: 15,
};
const position = {
  sessionId: session.sessionId,
  positionId: 'position-001',
  code: 'P1',
  name: '原岗位',
  attendanceRoleCode: 'member',
  startAt,
  endAt,
  description: '  原岗位说明  ',
  equipmentNotes: '  原装备说明  ',
  sortOrder: 0,
};
const detail = {
  activity: {
    id: 'activity-001',
    description: null,
    startAt,
    endAt,
    location: '合成地点',
    defaultLocationRequired: false,
  },
} as AppManagedActivityDetailDto;

function show(onSubmit: (proposal: ChangeProposal) => Promise<boolean>, onCancel = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChangeReviewForm detail={detail} busy={false} onCancel={onCancel} onSubmit={onSubmit} />
    </QueryClientProvider>,
  );
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label, { exact: false }), { target: { value } });
}

describe('已发布活动结构变更', () => {
  it('在同一申请暂存场次和岗位更新，只发送有差异的字段，连续点击不重复提交', async () => {
    let finish: (value: boolean) => void = () => {};
    const submit = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    const close = vi.fn();
    show(submit, close);

    click('编辑场次');
    fill('场次名称', '新场次名');
    click('保存到变更申请');
    click('编辑岗位');
    fill('岗位名称', '新岗位名');
    click('保存到变更申请');
    expect(screen.getByText('名称：原场次 → 新场次名')).toBeInTheDocument();
    expect(screen.getByText('名称：原岗位 → 新岗位名')).toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '提交审核' })).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox'));
    click('提交审核');
    click('提交审核');
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      activityPatch: {},
      sessions: { create: [], update: [{ sessionId: session.sessionId, name: '新场次名' }], cancel: [] },
      positions: {
        create: [],
        update: [{ sessionId: session.sessionId, positionId: position.positionId, name: '新岗位名' }],
        cancel: [],
      },
    });
    finish(true);
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
  });

  it('只提交有意修改的地点和岗位文本，重新打开保存也不引入其他字段', async () => {
    const submit = vi.fn(async (_proposal: ChangeProposal) => true);
    show(submit);

    click('编辑场次');
    fill('地点', '合成地点');
    fill('集合点', '');
    click('保存到变更申请');
    click('编辑场次');
    click('保存到变更申请');

    click('编辑岗位');
    fill('岗位说明', '  新岗位说明  ');
    click('保存到变更申请');
    click('编辑岗位');
    click('保存到变更申请');

    fireEvent.click(screen.getByRole('checkbox'));
    click('提交审核');
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      activityPatch: {},
      sessions: {
        create: [],
        update: [{ sessionId: session.sessionId, locationText: '合成地点', meetingPoint: null }],
        cancel: [],
      },
      positions: {
        create: [],
        update: [{ sessionId: session.sessionId, positionId: position.positionId, description: '新岗位说明' }],
        cancel: [],
      },
    });
  });

  it('把新岗位挂在新场次的本次申请引用上，取消旧场次不重复提交岗位取消', async () => {
    const submit = vi.fn(async (_proposal: ChangeProposal) => true);
    show(submit);
    click('新增场次');
    fill('场次名称', '合成新场次');
    fill('场次编码', 'S2');
    click('保存到变更申请');

    const newSession = screen.getByRole('heading', { name: '申请新增场次 · 合成新场次' }).closest('section')!;
    fireEvent.click(within(newSession).getByRole('button', { name: '新增岗位' }));
    fill('岗位名称', '合成新岗位');
    fill('岗位编码', 'P2');
    click('保存到变更申请');

    click('申请取消岗位');
    click('申请取消场次');
    expect(screen.getByText('随场次取消')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox'));
    click('提交审核');

    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    const proposal = submit.mock.calls[0]![0];
    expect(proposal.sessions.cancel).toEqual([{ sessionId: session.sessionId }]);
    expect(proposal.sessions.create).toEqual([
      expect.objectContaining({ code: 'S2', clientRef: expect.any(String) }),
    ]);
    expect(proposal.positions).toEqual({
      create: [expect.objectContaining({ code: 'P2', sessionId: proposal.sessions.create[0]!.clientRef })],
      update: [],
      cancel: [],
    });
  });
});
