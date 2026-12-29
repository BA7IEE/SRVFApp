import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AppManagedActivityDetailDto } from '@/api/generated/app/types';
import { ChangeReviewForm, type ChangeProposal } from '@/features/manage/ChangeReviewForm';
import * as activityMedia from '@/features/manage/activity-media';

vi.mock('@/features/manage/setup-api', () => ({
  useSetupSessions: () => ({ data: [session] }),
  useSetupSessionPositions: () => [{ data: [position] }],
  useLeaderOptions: () => ({ data: [] }),
  useInvalidateSetup: () => vi.fn(),
}));

vi.mock('@/features/manage/MapLocationPicker', () => ({
  MapLocationPicker: ({
    onSelect,
  }: {
    onSelect: (point: { address: string; longitude: number; latitude: number }) => void;
  }) => (
    <button
      type="button"
      onClick={() => onSelect({ address: '合成演练场', longitude: 114.21345, latitude: 22.60321 })}
    >
      地图选点
    </button>
  ),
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
  longitude: 114.2,
  latitude: 22.5,
  meetingPoint: '  原集合点  ',
  locationRequired: false,
  checkInOpenAt: '2026-12-10T00:30:00.000Z',
  checkInCloseAt: '2026-12-10T01:30:00.000Z',
  checkOutOpenAt: '2026-12-10T03:30:00.000Z',
  checkOutCloseAt: '2026-12-10T04:30:00.000Z',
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
    locationLongitude: 114.2,
    locationLatitude: 22.5,
    isOnline: false,
    workflowRevision: 7,
    defaultLocationRequired: false,
  },
} as AppManagedActivityDetailDto;

function show(
  onSubmit: (proposal: ChangeProposal) => Promise<boolean>,
  onCancel = vi.fn(),
  canUploadImage = false,
  { reviewExpired = false, onRefresh = vi.fn() } = {},
) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChangeReviewForm
        detail={detail}
        busy={false}
        canUploadImage={canUploadImage}
        reviewExpired={reviewExpired}
        onRefresh={onRefresh}
        onCancel={onCancel}
        onSubmit={onSubmit}
      />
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
  it('活动版本已过期时要求重读，原表单不再提交', () => {
    const submit = vi.fn(async () => true);
    const refresh = vi.fn();
    show(submit, vi.fn(), false, { reviewExpired: true, onRefresh: refresh });
    expect(screen.getByRole('alert')).toHaveTextContent('活动已更新');
    expect(screen.queryByRole('button', { name: '提交审核' })).not.toBeInTheDocument();
    click('重新加载');
    expect(refresh).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
  });

  it('把正文图片作为审核提案中的附件占位符，重新确认后才提交', async () => {
    let confirmUpload: (attachmentId: string) => void = () => {};
    const upload = vi.spyOn(activityMedia, 'uploadActivityImage').mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          confirmUpload = resolve;
        }),
    );
    const submit = vi.fn(async () => true);
    try {
      show(submit, vi.fn(), true);
      fill('变更后的详情正文', '# 修订正文');
      fireEvent.click(screen.getByRole('checkbox'));
      expect(screen.getByRole('button', { name: '提交审核' })).not.toBeDisabled();
      const file = new File(['synthetic image'], 'sample.png', { type: 'image/png' });
      fireEvent.change(screen.getByLabelText('插入正文图片'), { target: { files: [file] } });
      await waitFor(() => expect(upload).toHaveBeenCalledExactlyOnceWith('activity-001', file));
      expect(submit).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '提交审核' })).toBeDisabled();

      await act(async () => { confirmUpload('att-synthetic'); });
      await waitFor(() =>
        expect(screen.getByLabelText(/变更后的详情正文/)).toHaveValue(
          '# 修订正文\n\n![](attachment:att-synthetic)',
        ),
      );
      expect(screen.getByRole('button', { name: '提交审核' })).toBeDisabled();
      fireEvent.click(screen.getByRole('checkbox'));
      await act(async () => { click('提交审核'); });
      expect(submit).toHaveBeenCalledExactlyOnceWith({
        expectedWorkflowRevision: 7,
        activityPatch: {
          content: { format: 'markdown', body: '# 修订正文\n\n![](attachment:att-synthetic)' },
        },
        sessions: { create: [], update: [], cancel: [] },
        positions: { create: [], update: [], cancel: [] },
      });
    } finally {
      upload.mockRestore();
    }
  });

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
    expect(screen.queryByRole('button', { name: '插入正文图片' })).not.toBeInTheDocument();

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
      expectedWorkflowRevision: 7,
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
    click('地图选点');
    fill('工作人员集合点', '');
    click('保存到变更申请');
    click('编辑场次');
    click('保存到变更申请');

    click('编辑岗位');
    fill('岗位说明', '  新岗位说明  ');
    click('保存到变更申请');
    click('编辑岗位');
    click('保存到变更申请');

    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => { click('提交审核'); });
    expect(submit).toHaveBeenCalledExactlyOnceWith({
      expectedWorkflowRevision: 7,
      activityPatch: {},
      sessions: {
        create: [],
        update: [
          {
            sessionId: session.sessionId,
            locationText: '合成演练场',
            longitude: 114.21345,
            latitude: 22.60321,
            meetingPoint: null,
          },
        ],
        cancel: [],
      },
      positions: {
        create: [],
        update: [
          { sessionId: session.sessionId, positionId: position.positionId, description: '新岗位说明' },
        ],
        cancel: [],
      },
    });
  });

  it('取消最后一场不能提交，新增场次后恢复，移除新场次后须重新确认', () => {
    const submit = vi.fn(async () => true);
    show(submit);
    click('申请取消场次');
    expect(screen.getByRole('alert')).toHaveTextContent('变更后至少需要保留一个有效场次');
    expect(screen.getByRole('checkbox')).toBeDisabled();
    expect(screen.getByRole('button', { name: '提交审核' })).toBeDisabled();
    click('新增场次');
    fill('场次名称', '合成替换场次');
    fill('场次编号', 'S2');
    click('保存到变更申请');
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: '提交审核' })).toBeEnabled();
    click('移除新增场次');
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(screen.getByRole('button', { name: '提交审核' })).toBeDisabled();
    click('撤销场次改动');
    expect(screen.queryByText(/变更后至少需要保留一个有效场次/)).not.toBeInTheDocument();
    expect(submit).not.toHaveBeenCalled();
  });

  it('把新岗位挂在新场次的本次申请引用上，取消旧场次不重复提交岗位取消', async () => {
    const submit = vi.fn(async (_proposal: ChangeProposal) => true);
    show(submit);
    click('新增场次');
    fill('场次名称', '合成新场次');
    fill('场次编号', 'S2');
    click('保存到变更申请');

    const newSession = screen.getByRole('heading', { name: '申请新增场次 · 合成新场次' }).closest('section')!;
    fireEvent.click(within(newSession).getByRole('button', { name: '新增岗位' }));
    fill('岗位名称', '合成新岗位');
    fill('岗位编号', 'P2');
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
      expect.objectContaining({
        code: 'S2',
        clientRef: expect.any(String),
        checkInOpenAt: startAt,
        checkInCloseAt: endAt,
        checkOutOpenAt: startAt,
        checkOutCloseAt: endAt,
      }),
    ]);
    expect(proposal.positions).toEqual({
      create: [expect.objectContaining({ code: 'P2', sessionId: proposal.sessions.create[0]!.clientRef })],
      update: [],
      cancel: [],
    });
  });
});
