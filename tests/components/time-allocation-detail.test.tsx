import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import type * as settlementApi from '@/features/settlement/api';
import { TimeSegments } from '@/features/settlement/TimeSegments';
import TimeSettlementPage from '@/features/settlement/TimeSettlementPage';

const { readAllocation, state } = vi.hoisted(() => ({
  readAllocation: vi.fn(),
  state: { sourcesDenied: false },
}));
vi.mock('@/api/client', () => ({
  api: { app: { AppManagedActivityTimeSettlementControllerAllocation: readAllocation } },
}));

const startAt = '2026-12-06T15:50:12Z';
const endAt = '2026-12-06T16:10:34Z';
vi.mock('@/features/settlement/api', async (original) => ({
  ...(await original<typeof settlementApi>()),
  useTimeSettlementWorkbench: () => ({
    data: {
      run: { statusCode: 'drafting' },
      draft: {
        version: 1,
        sealCurrent: true,
        evidenceSealId: 'seal',
        evidenceRevision: 1,
        populationRevision: 1,
        workflowRevision: 1,
      },
    },
  }),
  useTimeSources: () =>
    state.sourcesDenied
      ? { isError: true, error: new ApiError({ code: 30100, status: 403, message: '无权限' }) }
      : {
          isSuccess: true,
          data: {
            pages: [
              {
                items: ['a', 'b', 'c'].map((id, index) => ({
                  sourceSegmentId: id,
                  participationIdentityId: id,
                  resultCode: 'valid',
                  checkInAt: startAt,
                  checkOutAt: endAt,
                  blockerCode: index === 2 ? 'allocation_required' : null,
                  allocationRevisionId: index === 2 ? null : `rev-${id}`,
                  allocationRevision: index === 2 ? 0 : index + 1,
                })),
              },
            ],
          },
        },
  useSettlementItems: () => ({}),
  useTimeBuckets: () => ({}),
  useAllocateTime: () => ({}),
  useAllocateAllTime: () => ({}),
  usePrepareTimeSettlement: () => ({}),
}));

function EditableSegments() {
  const {activityId = ''} = useParams();
  return <TimeSegments key={activityId} activityId={activityId} onSaved={() => {}} identityInfo={new Map()}
    draft={{ version: 1, sealCurrent: true, settlementVersionId: 'draft', evidenceSealId: 'seal',
      evidenceRevision: 1, populationRevision: 1, workflowRevision: 1 }} />;
}

function mount(readOnly = false) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/manage/activities/one/time-settlement']}>
        <Link to="/manage/activities/two/time-settlement">切换活动</Link>
        <Routes>
          <Route path="/manage/activities/:activityId/time-settlement" element={readOnly ? <TimeSettlementPage /> : <EditableSegments />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function response(activityId: string, sourceSegmentId: 'a' | 'b', manual: boolean, empty = false) {
  return {
    data: {
      activityId,
      sourceSegmentId,
      allocationRevisionId: `rev-${sourceSegmentId}`,
      revision: sourceSegmentId === 'a' ? 1 : 2,
      recognitionModeCode: manual ? 'manual' : 'automatic',
      manualReason: manual ? '按现场记录补计培训' : null,
      evidence: manual ? [{ attachmentId: 'proof-a', ordinal: 1 }] : [],
      slices: empty ? [] : [{ categoryCode: 'training', startAt, endAt }],
    },
  };
}

function open(revision: number) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(`已认定 · 第 ${revision} 次`) }));
  return within(screen.getByRole('dialog', { name: '已锁定的时长认定明细' }));
}

afterEach(() => {
  cleanup();
  readAllocation.mockReset();
  state.sourcesDenied = false;
});

it('按需读取选定版本，展示手工原因、跨日分类时段，并保留编辑入口', async () => {
  readAllocation.mockResolvedValue(response('one', 'a', true));
  mount();
  expect(readAllocation).not.toHaveBeenCalled();
  const sheet = open(1);
  expect(readAllocation).toHaveBeenCalledExactlyOnceWith('one', 'rev-a');
  expect(await sheet.findByText('手工认定')).toBeInTheDocument();
  expect(sheet.getByText('按现场记录补计培训')).toBeInTheDocument();
  expect(sheet.getByText('培训')).toBeInTheDocument();
  expect(sheet.getByText('2026-12-06 23:50:12 至 2026-12-07 00:10:34')).toBeInTheDocument();
  expect(sheet.getByText('共 1 份')).toBeInTheDocument();
  fireEvent.click(sheet.getByRole('button', { name: '调整认定' }));
  expect(screen.getByRole('dialog', { name: '时长认定' })).toBeInTheDocument();
  expect(screen.getByText('原证明照片 1')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  fireEvent.click(screen.getByRole('button', { name: /队员信息暂不可用.*待认定/ }));
  expect(screen.queryByText('原证明照片 1')).toBeNull();
});

it('显示自动认定原因及无分类时段空态', async () => {
  readAllocation.mockResolvedValue(response('one', 'b', false, true));
  mount();
  const sheet = open(2);
  expect(await sheet.findByText('按政策自动认定')).toBeInTheDocument();
  expect(sheet.getByText('按当时的时长规则计算')).toBeInTheDocument();
  expect(sheet.getByText('这一版没有分类时段')).toBeInTheDocument();
});

it('拒绝详情读取时隐藏明细、重试和编辑入口', async () => {
  const pending = Promise.withResolvers<ReturnType<typeof response>>();
  readAllocation.mockReturnValue(pending.promise);
  mount();
  const sheet = open(1);
  expect(sheet.queryByRole('button', { name: '调整认定' })).not.toBeInTheDocument();
  await act(async () => pending.reject(new ApiError({ code: 30100, status: 403, message: '无权限' })));
  expect(await sheet.findByText('无权查看认定明细')).toBeInTheDocument();
  expect(sheet.queryByText('认定方式')).not.toBeInTheDocument();
  expect(sheet.queryByRole('button', { name: '调整认定' })).not.toBeInTheDocument();
  expect(sheet.queryByRole('button', { name: '重新加载' })).not.toBeInTheDocument();
});

it('无法读取管理服务段时不调用明细接口', () => {
  state.sourcesDenied = true;
  mount();
  expect(screen.getByText('出勤时段加载失败')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /已认定 · 第/ })).not.toBeInTheDocument();
  expect(readAllocation).not.toHaveBeenCalled();
});

it('临时失败重试仍读取原活动与原版本', async () => {
  readAllocation
    .mockRejectedValueOnce(new ApiError({ code: 0, status: 0, message: '网络失败' }))
    .mockResolvedValueOnce(response('one', 'a', true));
  mount();
  const sheet = open(1);
  expect(await sheet.findByText('认定明细加载失败')).toBeInTheDocument();
  expect(sheet.queryByRole('button', { name: '调整认定' })).not.toBeInTheDocument();
  fireEvent.click(sheet.getByRole('button', { name: '重新加载' }));
  expect(await sheet.findByText('手工认定')).toBeInTheDocument();
  expect(readAllocation.mock.calls).toEqual([['one', 'rev-a'], ['one', 'rev-a']]);
});

it('未认定的服务段直接编辑，不读取认定明细', () => {
  mount();
  fireEvent.click(screen.getByRole('button', { name: /队员信息暂不可用.*待认定/ }));
  expect(screen.getByRole('dialog', { name: '时长认定' })).toBeInTheDocument();
  expect(readAllocation).not.toHaveBeenCalled();
});

it.each(['记录', '活动'])('切换%s后，旧请求晚到不覆盖当前明细', async (scope) => {
  const switchActivity = scope === '活动';
  const old = Promise.withResolvers<ReturnType<typeof response>>();
  readAllocation
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(switchActivity ? response('two', 'a', false) : response('one', 'b', false));
  mount();
  const firstSheet = open(1);
  fireEvent.click(
    switchActivity
      ? screen.getByRole('link', { name: '切换活动' })
      : firstSheet.getByRole('button', { name: '关闭' }),
  );
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  const sheet = open(switchActivity ? 1 : 2);
  expect(readAllocation.mock.calls).toEqual([
    ['one', 'rev-a'],
    switchActivity ? ['two', 'rev-a'] : ['one', 'rev-b'],
  ]);
  expect(await sheet.findByText('按政策自动认定')).toBeInTheDocument();
  await act(async () => old.resolve(response('one', 'a', true)));
  expect(sheet.queryByText('手工认定')).not.toBeInTheDocument();
});

it('不渲染与选择不一致的返回版本', async () => {
  readAllocation.mockResolvedValue(response('one', 'b', true));
  mount();
  const sheet = open(1);
  expect(await sheet.findByText('返回记录与所选认定版本不一致。')).toBeInTheDocument();
  expect(sheet.queryByRole('button', { name: '调整认定' })).not.toBeInTheDocument();
  expect(sheet.queryByText('按现场记录补计培训')).not.toBeInTheDocument();
});

it('明细页保留已认定的时段详情，不提供调整、认定、准备或提交按钮', async () => {
  readAllocation.mockResolvedValue(response('one', 'a', true));
  mount(true);
  expect(screen.queryByRole('button', {name: /身份 c|提交审核|准备分类|自动认定/})).toBeNull();
  const sheet = open(1);
  expect(await sheet.findByText('手工认定')).toBeInTheDocument();
  expect(sheet.queryByRole('button', {name: '调整认定'})).toBeNull();
});
