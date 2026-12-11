import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ApiError } from '@/api/errors';
import TimeCorrectionsPage from '@/features/settlement/TimeCorrectionsPage';
import type * as SettlementApi from '@/features/settlement/api';

const state = vi.hoisted(() => ({
  statusCode: 'approved',
  runStatus: 'correction_open',
  detailFetching: false,
  backgroundDisabled: false,
  jobsUnavailable: false,
  error: null as unknown,
  variables: undefined as { requestId: string } | undefined,
  prepare: vi.fn(),
  commit: vi.fn(),
  reset: vi.fn(),
  changeSet: null as Record<string, unknown> | null,
}));

vi.mock('@/features/settlement/api', async (importOriginal) => {
  const original = await importOriginal<typeof SettlementApi>();
  const refetch = vi.fn();
  const empty = { data: { pages: [{ items: [] }] }, isSuccess: true, refetch };
  const idle = { isPending: false, mutate: vi.fn() };
  const request = () => ({
    requestId: 'correction-request-test',
    requestTypeCode: 'time',
    statusCode: state.statusCode,
    baseSettlementVersionId: 'settlement-base',
    submittedAt: '2026-12-11T09:00:00Z',
    evidenceStatusCode: 'frozen',
    requestedChangeJson: state.changeSet,
  });
  return {
    ...original,
    useSettlementActivity: () => ({ data: { myResponsibility: { responsibilityType: 'owner' } } }),
    useSettlementWorkbench: () => ({ data: {
      posted: { id: 'settlement-base' }, run: { statusCode: state.runStatus },
      gaps: state.backgroundDisabled ? [{ gapCode: 'human_correction_background_disabled', count: 1 }] : [],
    } }),
    useTimeSettlementWorkbench: () => ({ data: { latestRevision: null } }),
    useTimeCorrections: () => ({ ...empty, data: { pages: [{ items: [request()] }] } }),
    useTimeCorrection: (_activityId: string, requestId?: string) => ({
      isFetching: state.detailFetching, data: requestId ? request() : undefined, refetch,
    }),
    useTimeLedger: () => ({ isSuccess: false, refetch }),
    useCorrectionLedger: () => ({ isSuccess: false, refetch }),
    useCorrectionJobs: (_activityId: string, _requestId: string | undefined, enabled: boolean) => {
      if (!enabled) return { refetch, isPending: true, isFetching: false };
      if (state.jobsUnavailable) return { refetch, isError: true, isSuccess: false };
      return empty;
    },
    useSettlementItems: () => empty,
    useSubmitCorrection: () => idle,
    useResubmitCorrection: () => idle,
    useReviewCorrection: () => idle,
    useEnqueueCommitJob: () => idle,
    usePrepareCorrection: () => ({ ...idle, mutate: state.prepare }),
    useCommitCorrection: () => ({ ...idle, variables: state.variables, error: state.error, reset: state.reset, mutate: state.commit }),
  };
});

afterEach(() => {
  cleanup();
  state.statusCode = 'approved';
  state.runStatus = 'correction_open';
  state.detailFetching = false;
  state.backgroundDisabled = false;
  state.jobsUnavailable = false;
  state.error = null;
  state.variables = undefined;
  state.changeSet = null;
  vi.clearAllMocks();
});

it.each([false, true])('更正 20084 恢复后只生效新批次，后台功能关闭为 %s', (disabled) => {
  state.backgroundDisabled = disabled;
  const fixture = (suffix: string) => ({
    applicationId: 'application-' + suffix,
    postingBatchId: 'batch-' + suffix,
    settlementVersionId: 'version-' + suffix,
  });
  state.prepare
    .mockImplementationOnce((_vars, callbacks) => {
      state.statusCode = 'applying';
      state.runStatus = 'posting';
      callbacks.onSuccess(fixture('old'));
    })
    .mockImplementationOnce((_vars, callbacks) => {
      state.statusCode = 'applying';
      callbacks.onSuccess(fixture('fresh'));
    });
  state.commit.mockImplementationOnce((vars, callbacks) => {
    state.error = new ApiError({ code: 20084, status: 409, message: '入账基线变化' });
    state.variables = vars;
    state.detailFetching = true;
    callbacks.onError(state.error);
  });
  state.reset.mockImplementation(() => {
    state.error = null;
    state.variables = undefined;
  });

  const page = () => (
    <MemoryRouter initialEntries={['/manage/activities/activity-one/time-corrections']}>
      <Routes>
        <Route path="/manage/activities/:activityId/time-corrections" element={<TimeCorrectionsPage />} />
      </Routes>
    </MemoryRouter>
  );
  const view = render(page());
  fireEvent.click(screen.getByRole('button', { name: /分类时长 ·/ }));
  fireEvent.click(screen.getByRole('button', { name: '准备生效' }));
  expect(screen.queryAllByRole('button', { name: '后台生效' })).toHaveLength(disabled ? 0 : 1);
  expect(screen.getByText('活动已有入账记录，当前更正还在处理中。')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '发起更正' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '立即生效' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: '立即生效' })).getByRole('button', { name: '确认生效' }));
  expect(screen.queryByRole('button', { name: '立即生效' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '准备生效' })).not.toBeInTheDocument();
  expect(screen.getByText('入账基线已经变化，正在核对更正申请。')).toBeInTheDocument();

  state.detailFetching = false;
  view.rerender(page());
  expect(screen.getByRole('button', { name: '重新读取申请' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '准备生效' })).not.toBeInTheDocument();

  state.statusCode = 'approved';
  view.rerender(page());
  expect(screen.getByText('入账基线已经变化。原入账仍有效，请重新准备更正。')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '准备生效' }));
  fireEvent.click(screen.getByRole('button', { name: '立即生效' }));
  fireEvent.click(within(screen.getByRole('dialog', { name: '立即生效' })).getByRole('button', { name: '确认生效' }));
  expect(state.commit.mock.calls.map(([vars]) => [vars.correctionApplicationId, vars.postingBatchId]))
    .toEqual([['application-old', 'batch-old'], ['application-fresh', 'batch-fresh']]);
});

it('后台功能没有明确关闭时，读后台任务失败仍拦同步应用', () => {
  state.jobsUnavailable = true;
  state.prepare.mockImplementationOnce((_vars, callbacks) => {
    state.statusCode = 'applying';
    callbacks.onSuccess({ applicationId: 'app', postingBatchId: 'batch', settlementVersionId: 'version' });
  });
  render(
    <MemoryRouter initialEntries={['/manage/activities/activity-one/time-corrections']}>
      <Routes>
        <Route path="/manage/activities/:activityId/time-corrections" element={<TimeCorrectionsPage />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: /分类时长 ·/ }));
  fireEvent.click(screen.getByRole('button', { name: '准备生效' }));
  expect(screen.getByText('无法确认是否已有任务')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '立即生效' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '后台生效' })).not.toBeInTheDocument();
});

it('退回详情缺原目标时，即使存在变更内容也不能猜测重提', () => {
  state.statusCode = 'returned';
  state.changeSet = { timeCorrection: { items: [{ rootEntryId: 'entry', recognizedSeconds: 3540 }] } };
  render(
    <MemoryRouter initialEntries={['/manage/activities/activity-one/time-corrections']}>
      <Routes>
        <Route path="/manage/activities/:activityId/time-corrections" element={<TimeCorrectionsPage />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: /分类时长 ·/ }));
  expect(screen.getByText('无法核对原申请的更正目标，暂不能重新提交。')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '重新提交' })).not.toBeInTheDocument();
});
