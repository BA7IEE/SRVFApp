import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { transport } from '@/api/transport';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ManageHomePage from '@/features/manage/ManageHomePage';
import DutyRoute from '@/features/manage/DutyRoute';
import ManagedActivityPage from '@/features/manage/ManagedActivityPage';
import SettlementPage from '@/features/settlement/SettlementPage';
import { settlementKeys } from '@/features/settlement/api';
import { resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

const id = 'act-04';
const base = '/manage/activities/' + id;
const envelope = (data: unknown) => ({ code: 0, data, message: 'ok' }) as never;
const page = (items: unknown[], page = 1, total = items.length, pageSize = 50) =>
  envelope({ items, page, total, pageSize });
const sealLabel = '确认锁定考勤并生成结算';
const completeLabel = '完结活动（开放队员评价）';
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
});

beforeEach(async () => {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
});

function mount(start = base, viaList = false) {
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[start]}>
          <Routes>
            <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
            <Route path="/manage" element={<ManageHomePage />} />
            {viaList ? <Route path="/manage/activities/:activityId/settlement" element={<DutyRoute kind="settlement" />}>
              <Route index element={<SettlementPage />} />
            </Route> : <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />}
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
}
async function click(label: string) {
  const button = await screen.findByRole('button', { name: label });
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => {
    fireEvent.click(button);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function workflow(initial = 'not_started') {
  let status = initial;
  let sealed = status !== 'not_started';
  let allocated = false;
  let prepared = false;
  let completed = false;
  const evidence = { evidenceRevision: 1, populationRevision: 1, workflowRevision: 1 };
  const proof = () => ({
    regimeCode: 'policy_v1',
    pending: !prepared,
    revisionId: prepared ? 'points' : null,
    recognizedPointsTotal: prepared ? '4.45' : null,
  });
  const draft = { id: 'draft', version: 1, statusCode: 'draft', evidenceSealId: 'seal' };
  const time = {
    activityId: id,
    timeRevisionId: 'time',
    kindCode: 'draft',
    revision: 1,
    ...evidence,
    settlementVersionId: 'draft',
    settlementRunId: 'run',
    evidenceSealId: 'seal',
    bucketCount: 2,
    bucketContentHash: 'h'.repeat(64),
  };
  const main = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench')
    .mockImplementation(async () =>
      envelope({
        activityId: id,
        activityStatusCode: completed ? 'completed' : 'published',
        gaps: [],
        ...(sealed
          ? { seal: { id: 'seal', ...evidence } }
          : { attendancePreparation: { canReadRoster: true } }),
        ...(status !== 'not_started'
          ? { draft, run: { id: 'run', statusCode: status }, contributionProof: proof() }
          : {}),
        ...(['pending_first_review', 'pending_final_review', 'posting'].includes(status)
          ? { submitted: { id: 'submitted', statusCode: 'submitted', version: 2 } }
          : {}),
        ...(['posted', 'closed'].includes(status)
          ? { posted: { id: 'posted', version: 2, postingBatchId: 'batch' } }
          : {}),
      }),
    );
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListOnsiteSessions').mockResolvedValue(
    page([{ sessionId: 's', name: '上午场' }]),
  );
  vi.spyOn(api.app, 'AppManagedActivityAttendancesControllerListSessionRoster').mockResolvedValue(
    page([{ participationIdentityId: 'person-1', memberLabel: '合成队员', state: 'checked_out' }]),
  );
  const seal = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerEvidenceSeal')
    .mockImplementation(async (activityId) => {
      sealed = true;
      return envelope({
        activityId,
        sealId: 'seal',
        ...evidence,
        openSegmentCount: 0,
        manualReviewPendingCount: 0,
      });
    });
  const generate = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerGenerateSettlement')
    .mockImplementation(async () => {
      status = 'drafting';
      return envelope({ outcome: 'draft', settlementVersionId: 'draft', settlementVersion: 1 });
    });
  // 一名队员跨两个场次，分页的总人数、总时长、总分和单页小计必须区分。
  const items = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerSettlementItems')
    .mockImplementation(async (_, query) => {
      const n = query?.page ?? 1;
      return page(
        [
          {
            identityId: 'person-' + n,
            member: { id: 'same', label: '合成队员' },
            session: { name: '场次' + n },
            resultCode: 'present',
            decisionCode: 'determined',
            recognizedServiceHours: 1,
            recognizedContributionPoints: n === 1 ? 2.1 : 2.35,
          },
        ],
        n,
        2,
        1,
      );
    });
  const workbench = vi
    .spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench')
    .mockImplementation(async () =>
      envelope({
        activityId: id,
        run: { settlementRunId: 'run', statusCode: status },
        contributionProof: proof(),
        ready: prepared,
        draft: {
          settlementVersionId: 'draft',
          version: 1,
          sealCurrent: true,
          evidenceSealId: 'seal',
          ...evidence,
        },
        latestRevision: ['pending_first_review', 'pending_final_review', 'posting'].includes(status)
          ? {
              ...time,
              kindCode: 'submitted',
              settlementVersionId: 'submitted',
              timeRevisionId: 'submitted-time',
            }
          : prepared
            ? time
            : null,
        blockers: prepared
          ? []
          : [
              ...(!allocated ? [{ code: 'allocation_required', count: 1 }] : []),
              { code: 'contribution_pending', count: 1 },
            ],
      }),
    );
  vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerSources').mockResolvedValue(
    page([
      {
        sourceSegmentId: 'segment',
        participationIdentityId: 'person-1',
        sessionId: 's',
        allocationRevision: 0,
        checkInAt: '2026-12-06T01:00:00Z',
        checkOutAt: '2026-12-06T02:00:00Z',
        resultCode: 'valid',
        blockerCode: 'allocation_required',
      },
    ]),
  );
  const allocate = vi
    .spyOn(api.app, 'AppManagedActivityTimeSettlementControllerAllocate')
    .mockImplementation(async () => {
      allocated = true;
      return envelope({});
    });
  const prepare = vi
    .spyOn(api.app, 'AppManagedActivityTimeSettlementControllerPrepare')
    .mockImplementation(async () => {
      prepared = true;
      return envelope({});
    });
  const buckets = vi
    .spyOn(api.app, 'AppManagedActivityTimeSettlementControllerBuckets')
    .mockImplementation(async (_, revisionId, query) => {
      const n = query?.page ?? 1;
      return page(
        [
          {
            bucketId: 'b' + n,
            participationIdentityId: 'person-' + n,
            timeRevisionId: revisionId,
            categoryCode: n === 1 ? 'volunteer_service' : 'training',
            recognizedSeconds: n === 1 ? 3600 : 5400,
          },
        ],
        n,
        2,
        1,
      );
    });
  const legacy = vi.spyOn(api.app, 'AppManagedActivitiesControllerSubmitSettlement');
  const submit = vi
    .spyOn(api.app, 'AppManagedActivityTimeSettlementControllerSubmit')
    .mockImplementation(async () => {
      status = 'pending_first_review';
      return envelope({});
    });
  const close = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerCloseSettlement')
    .mockImplementation(async () => {
      status = 'closed';
      return envelope({ activityId: id, outcome: 'closed', checks: [], gaps: [] });
    });
  const complete = vi
    .spyOn(api.app, 'AppManagedActivitiesControllerComplete')
    .mockImplementation(async (activityId) => {
      completed = true;
      return envelope({ activityId, statusCode: 'completed' });
    });
  const advance = async (next: string) => {
    status = next;
    await act(async () => {
      await client.invalidateQueries({ queryKey: settlementKeys.workbench(id) });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  return {
    seal,
    generate,
    main,
    workbench,
    items,
    allocate,
    prepare,
    buckets,
    legacy,
    submit,
    close,
    complete,
    advance,
  };
}

it('从详情开始只点五次，弹窗计入次数，草稿、时段和审核都不需额外切页', async () => {
  const ops = workflow();
  const clicks: string[] = [];
  const record = (event: MouseEvent) => {
    const button = (event.target as Element).closest('button,a');
    if (button) clicks.push(button.textContent ?? '');
  };
  document.addEventListener('click', record, true);
  try {
    mount();
    await click(sealLabel);
    await click('提交审核');
    const confirm = within(await screen.findByRole('dialog', { name: '核对后提交审核' }));
    expect(await confirm.findByText('1 人（2 人次）')).toBeVisible();
    expect(confirm.getByText('2.5 小时')).toBeVisible();
    expect(confirm.getByText('其中志愿服务')).toBeVisible();
    expect(confirm.getByText('1 小时')).toBeVisible();
    expect(confirm.getByText('4.45 分')).toBeVisible();
    expect(ops.items.mock.calls.some(([, query]) => query?.page === 2)).toBe(true);
    expect(ops.buckets.mock.calls.some(([, , query]) => query?.page === 2)).toBe(true);
    expect(ops.submit).not.toHaveBeenCalled();
    await click('确认提交审核');
    expect(ops.legacy).not.toHaveBeenCalled();
    await screen.findByText(/正在等初审/);
    await waitFor(() =>
      expect(ops.buckets.mock.calls.some(([, version]) => version === 'submitted-time')).toBe(true),
    );
    const summary = await screen.findByText('送审总时长');
    expect(summary.parentElement).toHaveTextContent('2.5小时');
    expect(summary.parentElement).toHaveTextContent('共 2 人次 · 贡献分合计 4.45');
    expect(screen.queryByText('送审版认定服务时长')).toBeNull();
    expect(ops.submit).toHaveBeenCalledExactlyOnceWith(id, {
      operationKey: expect.any(String),
      expectedDraftVersion: 1,
      expectedEvidenceSealId: 'seal',
      timeRevisionId: 'time',
      expectedBucketContentHash: 'h'.repeat(64),
    });
    expect(ops.legacy).not.toHaveBeenCalled();
    expect(ops.close).not.toHaveBeenCalled();
    await ops.advance('pending_final_review');
    await screen.findByText(/正在等终审/);
    await ops.advance('posting');
    await screen.findByText(/正在入账/);
    expect(screen.queryByRole('button', { name: '完成结算' })).toBeNull();
    await ops.advance('posted');
    await click('完成结算');
    expect(ops.close).toHaveBeenCalledExactlyOnceWith(id, {
      expectedSettlementVersionId: 'posted',
      expectedPostingBatchId: 'batch',
      operationKey: expect.any(String),
    });
    await click(completeLabel);
    expect(await screen.findByText('收尾已完成')).toBeVisible();
    expect(screen.getByText(/队员可以评价了/)).toBeVisible();
    expect(ops.complete).toHaveBeenCalledExactlyOnceWith(id);
    const order = [
      ops.seal,
      ops.generate,
      ops.allocate,
      ops.prepare,
      ops.submit,
      ops.close,
      ops.complete,
    ].map((command) => {
      expect(command).toHaveBeenCalledOnce();
      return command.mock.invocationCallOrder[0];
    });
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(clicks).toEqual([sealLabel, '提交审核', '确认提交审核', '完成结算', completeLabel]);
  } finally {
    document.removeEventListener('click', record, true);
  }
});

it('封场成功后生成失败只重试草稿，不重复封场', async () => {
  const ops = workflow();
  ops.generate.mockRejectedValueOnce(
    new ApiError({ code: 20042, status: 409, method: 'POST', message: '生成未完成' }),
  );
  mount();
  await click(sealLabel);
  await click('重试生成结算草稿');
  expect(await screen.findByRole('button', { name: '提交审核' })).toBeEnabled();
  expect(ops.seal).toHaveBeenCalledOnce();
  expect(ops.generate).toHaveBeenCalledTimes(2);
  expect(ops.generate.mock.calls[0][1]).toEqual(ops.generate.mock.calls[1][1]);
});

it('时长分页返回重号时不显示错误的合计，不允许送审', async () => {
  const ops = workflow('drafting');
  ops.buckets.mockImplementation(async (_, __, query) =>
    page(
      [
        {
          bucketId: 'same',
          timeRevisionId: 'time',
          participationIdentityId: 'person-1',
          recognizedSeconds: 1800,
        },
      ],
      query?.page,
      2,
      1,
    ),
  );
  mount(base + '/settlement');
  await click('提交审核');
  expect(await screen.findByText(/人员结果或时长还没对齐/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '确认提交审核' })).toBeNull();
  expect(ops.submit).not.toHaveBeenCalled();
  expect(ops.legacy).not.toHaveBeenCalled();
});

it('时长读取权限不足时停在引导卡，不自动认定或绕回旧送审接口', async () => {
  const ops = workflow('drafting');
  ops.workbench.mockRejectedValue(new ApiError({ code: 20219, status: 404, message: '无法处理' }));
  mount(base + '/settlement');
  expect(await screen.findByText(/请联系管理员核对活动和时长权限/)).toBeVisible();
  expect(screen.queryByRole('button', { name: '提交审核' })).toBeNull();
  for (const write of [ops.allocate, ops.prepare, ops.submit, ops.legacy])
    expect(write).not.toHaveBeenCalled();
});

it('核对弹窗打开后状态变化，旧确认不能提交，也不会在状态恢复后重新打开', async () => {
  const ops = workflow('drafting');
  mount(base + '/settlement');
  await click('提交审核');
  await screen.findByText('4.45 分');
  await ops.advance('pending_first_review');
  await screen.findByText(/正在等初审/);
  expect(screen.queryByRole('dialog')).toBeNull();
  await ops.advance('drafting');
  expect(await screen.findByRole('button', { name: '提交审核' })).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(ops.submit).not.toHaveBeenCalled();
  expect(ops.legacy).not.toHaveBeenCalled();
});

it('从详情去核对退回的结果只对当次有效，再被退回要再次看到原因和处理按钮', async () => {
  const ops = workflow('drafting');
  let returnedId = 'r1';
  ops.main.mockImplementation(async () =>
    envelope({
      activityId: id,
      activityStatusCode: 'published',
      gaps: [],
      canUnlockAttendance: false,
      seal: { id: 'seal' },
      draft: { id: 'draft', version: 1, statusCode: 'draft', evidenceSealId: 'seal' },
      run: { id: 'run', statusCode: 'drafting' },
      submitted: { id: returnedId, statusCode: 'returned', version: 2 },
    }),
  );
  vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementVersionDetail').mockImplementation(
    async (_, versionId) =>
      envelope({
        version: {
          id: versionId,
          returnReason: versionId === 'r1' ? '请核对张队员的贡献分' : '请核对李队员的服务时长',
        },
      }),
  );
  mount();
  expect(await screen.findByText('请核对张队员的贡献分')).toBeVisible();
  await click('去逐人核对');
  expect(await screen.findByRole('button', { name: '提交审核' })).toBeVisible();
  expect(document.activeElement?.id).toBe('results');
  returnedId = 'r2';
  await ops.advance('drafting');
  expect(await screen.findByText('请核对李队员的服务时长')).toBeVisible();
  expect(screen.getByRole('button', { name: '去逐人核对' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: '提交审核' })).toBeNull();
  expect(ops.submit).not.toHaveBeenCalled();
});

it('其他人刚补录队员导致锁定失败时，去核对到离时间，不能误导为离线打卡', async () => {
  const ops = workflow();
  const message = '还有结束后补录的到场队员没填到离时间。请先在「考勤整理」按纸质表核实并录入。';
  ops.seal.mockRejectedValueOnce(new ApiError({
    code: 20042, status: 409, method: 'POST', message,
    path: '/api/app/v1/my/managed-activities/' + id + '/evidence-seals',
  }));
  mount();
  await click(sealLabel);
  expect(await screen.findByText(message)).toBeVisible();
  expect(screen.getByRole('button', { name: '去核对考勤' })).toBeEnabled();
  expect(screen.queryByRole('link', { name: '去复核考勤' })).toBeNull();
  expect(ops.generate).not.toHaveBeenCalled();
});

it('收到离线考勤复核提示后直接去复核，不会继续生成草稿', async () => {
  const ops = workflow();
  ops.seal.mockRejectedValueOnce(
    new ApiError({ code: 20042, status: 409, method: 'POST', message: '需复核' }),
  );
  mount();
  await click(sealLabel);
  expect(await screen.findByRole('link', { name: '去复核考勤' })).toHaveAttribute(
    'href',
    base + '/onsite?tab=review',
  );
  expect(ops.generate).not.toHaveBeenCalled();
});

it.each([base, base + '/settlement'])('协办能看收尾进度，不能代负责人完结 %s', async (start) => {
  const ops = workflow('closed');
  const detail = await api.app.AppManagedActivitiesControllerDetail(id);
  vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockResolvedValue(
    envelope({
      ...detail.data,
      owner: { id: 'another-owner' },
      myResponsibility: {
        responsibilityType: 'collaborator',
        canManageAttendance: true,
        canManageRegistrations: false,
      },
    }),
  );
  mount(start);
  expect(await screen.findByText(/等活动负责人完结后/)).toBeVisible();
  expect(screen.queryByRole('button', { name: completeLabel })).toBeNull();
  expect(ops.complete).not.toHaveBeenCalled();
  expect(ops.workbench).not.toHaveBeenCalled();
});

it('送审弹窗先加总精确秒数，半个百分之一小时按正式规则进位', async () => {
  const ops = workflow('drafting');
  ops.buckets.mockImplementation(async (_, revision, query) => {
    const n = query?.page ?? 1;
    return page(
      [
        {
          bucketId: 'b' + n,
          participationIdentityId: 'person-' + n,
          timeRevisionId: revision,
          categoryCode: 'volunteer_service',
          recognizedSeconds: 1809,
        },
      ],
      n,
      2,
      1,
    );
  });
  mount(base + '/settlement');
  await click('提交审核');
  const dialog = within(await screen.findByRole('dialog', { name: '核对后提交审核' }));
  expect(await dialog.findByText('1.01 小时')).toBeVisible();
  expect(dialog.queryByText('其中志愿服务')).toBeNull();
});

it('有人待认定时只定位到对应名单，不发起时段认定或准备', async () => {
  const ops = workflow('drafting');
  ops.main.mockResolvedValue(
    envelope({
      activityId: id,
      activityStatusCode: 'published',
      gaps: [{ gapCode: 'pending_result', count: 1 }],
      canEditDraftItems: true,
      seal: { id: 'seal' },
      draft: { id: 'draft', version: 1, evidenceSealId: 'seal' },
      run: { id: 'run', statusCode: 'drafting' },
      contributionProof: { regimeCode: 'policy_v1', pending: true },
    }),
  );
  ops.items.mockImplementation(async (_, params) => {
    const n = params?.page ?? 1;
    return page(
      [
        {
          identityId: 'person-' + n,
          member: { id: 'm' + n, label: '合成队员' + n },
          session: { name: '第一场' },
          decisionCode: n === 1 ? 'determined' : 'pending',
          resultCode: n === 1 ? 'present' : null,
          recognizedServiceHours: 1,
        },
      ],
      n,
      2,
      1,
    );
  });
  mount(base + '/settlement');
  await click('去逐人核对');
  expect(await screen.findByText('合成队员2')).toBeVisible();
  expect(screen.queryByText('合成队员1')).toBeNull();
  expect(document.activeElement?.id).toBe('results');
  expect(ops.workbench).not.toHaveBeenCalled();
  expect(ops.allocate).not.toHaveBeenCalled();
  expect(ops.prepare).not.toHaveBeenCalled();
  expect(ops.submit).not.toHaveBeenCalled();
});

function paperList(
  mode: 'none' | 'zero' | 'partial' | 'changed' | 'roster' | 'duplicate' | 'error' | 'ready' | 'stale',
  autoMount = true,
) {
  const ops = workflow('drafting');
  let version = 1;
  let populationRevision = 1;
  const short = mode === 'none' || mode === 'zero';
  const rows = Array.from({ length: short ? 3 : 51 }, (_, i) => {
    const pending = mode === 'none' || (mode === 'partial' && i === 50);
    const present = mode !== 'zero' && [0, 1, 50].includes(i);
    return {
      identityId: 'entry-' + (mode === 'duplicate' && i === 50 ? 0 : i),
      member: { id: 'm-' + i, label: i === 0 ? '甲' : i === 1 ? '乙' : i === 50 ? '丙' : '队员' + i },
      session: { name: '跨夜值守' },
      decisionCode: pending ? 'pending' : 'determined',
      resultCode: pending ? null : present ? 'present' : 'leave',
      calculatedServiceHours: pending ? null : 0,
      evidenceHoursLimit: pending && i === 2 ? 4 : present ? (i === 0 ? 6 : i === 1 ? 5 : 4) : null,
      recognizedServiceHours: pending
        ? null
        : present
          ? i === 0 && mode !== 'stale'
            ? 6
            : i === 50
              ? 4
              : 5
          : 0,
      recognizedContributionPoints: pending ? null : i === 1 && present ? 2 : i === 50 ? 3 : 0,
    };
  });
  ops.main.mockImplementation(async () =>
    envelope({
      activityId: id,
      activityStatusCode: 'published',
      run: { id: 'run', statusCode: 'drafting' },
      seal: { id: 'seal', populationRevision },
      draft: { id: 'draft-' + version, version, statusCode: 'draft', evidenceSealId: 'seal' },
      gaps:
        mode === 'partial' || mode === 'none' ? [{ gapCode: 'pending_result', count: short ? 3 : 1 }] : [],
    }),
  );
  ops.items.mockImplementation(async (_, query) => {
    const n = query?.page ?? 1;
    const filtered = query?.q ? rows.filter((r) => r.member.label === query.q) : rows;
    if (n === 2 && mode === 'changed') version = 2;
    if (n === 2 && mode === 'roster') populationRevision = 2;
    if (n === 2 && mode === 'error') throw new Error('第二页断网');
    return page(filtered.slice((n - 1) * 50, n * 50), n, filtered.length);
  });
  if (autoMount) mount(base + '/settlement');
  return { ...ops, rows };
}

it('全待确认不显示已确认零小时', async () => {
  const ops = paperList('none');
  expect(await screen.findByText('暂无已确认记录')).toBeVisible();
  expect(screen.queryByText('已认定人次时长小计')).toBeNull();
  expect(ops.legacy).not.toHaveBeenCalled();
});
it('明确请假的真零仍显示已确认人次和零小时', async () => {
  paperList('zero');
  const label = await screen.findByText('草稿认定服务时长');
  expect(label.parentElement).toHaveTextContent(/0\s*小时/);
  expect(label.parentElement).toHaveTextContent('已认定 3 人次');
});
it('只搜到乙仍提示末页缺项，不用搜索小计送审', async () => {
  const ops = paperList('partial');
  expect(await screen.findByText('全稿仍有 1 人次待确认')).toBeVisible();
  expect(screen.getByText('已加载人次时长小计').parentElement).toHaveTextContent(/11\s*小时/);
  fireEvent.change(screen.getByPlaceholderText('姓名或队员编号'), { target: { value: '乙' } });
  const label = await screen.findByText('已加载搜索人次时长小计');
  await waitFor(() => expect(label.parentElement).toHaveTextContent(/5\s*小时/));
  expect(screen.getByText('全稿仍有 1 人次待确认')).toBeVisible();
  expect(screen.queryByRole('button', { name: '提交审核' })).toBeNull();
  expect(ops.legacy).not.toHaveBeenCalled();
});
// 逐人结果仍用旧分页。送审仅使用版本详情中的完整快照。
function wholePaper(again: boolean, size = 51, viaList = false, withdrawn = false) {
  const ops = paperList('ready', false);
  while (ops.rows.length < size) {
    const i = ops.rows.length;
    ops.rows.push({ ...ops.rows[2], identityId: 'entry-' + i, member: {id:'m-' + i, label:'队员' + i} });
  }
  const root = '/api/app/v1/my/managed-activities/' + id + '/settlement';
  const draft = { id: 'draft-01', version: 1, statusCode: 'draft', evidenceSealId: 'seal-0001' };
  let returned = again ? { id: 'return-3', version: 3, statusCode: 'returned' } : null;
  let returnReason = again ? '复核两端的到离说明' : null;
  const path = () => root + (returned ? '/versions/' + returned.id + '/resubmit' : '/submit');
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const reads: string[] = [];
  const issues: string[] = [];
  const accepted = new Map<string, string>();
  // 模拟不同的行修订号。改回原值也换条件，人数和时分始终不变。
  let revision = 0;
  let first = '甲原核纸表';
  let last = '丙末行初核';
  let absent = false;
  const revisions = { evidenceRevision: 1, populationRevision: 1, workflowRevision: 1 };
  const seal = { ...revisions, id: draft.evidenceSealId, sealRevision: 1,
    statusCode: 'sealed', manualReviewPendingCount: 0, sealedAt: '2026-12-29T01:00:00.000Z' };
  const detail = {
    diff: { priorVersionId: null, addedItemCount: 51, removedItemCount: 0, changedItemCount: 0 },
    sealRevisions: [seal],
  };
  const header = { ...draft, ...revisions, sessionParticipationCount: size, personCount: size,
    serviceSegmentCount: 3, contentHash: 'e'.repeat(64) };
  let invalid = '';
  let moved = '';

  let pause: Promise<void> | undefined;
  let lose = false;
  let blocked = false;
  let conflict = false;
  let forbidden = false;
  let corrected = false;
  let zero = false;
  let holdPost: Promise<void> | undefined;
  let published = false;
  const hash = () => ['a', 'b', 'c', 'd'][revision].repeat(64);
  const list = ops.items.getMockImplementation()!;
  ops.items.mockImplementation(async (activity, q) => {
    const old = (await list(activity, q)) as unknown as { data: { items: typeof ops.rows } };
    return envelope({ ...old.data, items: old.data.items.map(r => ({
      ...r, adjustmentReason: '旧分页说明' + r.identityId,
    })) });
  });
  const main = ops.main.getMockImplementation()!;
  ops.main.mockImplementation(async (...args) => {
    if (blocked) throw new ApiError({ status: 403, code: 30100, message: '已移交' });
    const old = (await main(...args)) as unknown as { data: Record<string, unknown> };
    return envelope({
      ...old.data,
      seal: moved === 'roster' ? {...seal,populationRevision:2} : seal,
      draft: published ? null : moved === 'changed' ? {...draft,id:'draft-02',version:2} : draft,
      canUnlockAttendance: false,
      ...(published ? {
        run: { id: 'run', statusCode: 'pending_first_review' },
        submitted: { id: 'sent', version: again ? 4 : 2, statusCode: 'submitted' },
      } : withdrawn ? {
        run: { id: 'run', statusCode: 'drafting', currentDraftVersion: 1, currentSubmittedVersion: 3 },
        submitted: { id: 'old', version: 3, statusCode: 'voided', evidenceSealId: seal.id },
        withdrawnVersionId: 'old',
      } : { submitted: returned }),
    });
  });
  const snapshot = () => ({
    hash: hash(), returnedVersionId: returned?.id ?? null, returnReason,
    items: ops.rows.map((row, i) => {
      const { evidenceHoursLimit, ...item } = row;
      // 到离上限是原分页的字段，整稿只使用本次认定。
      void evidenceHoursLimit;
      return {
        ...item,
        member: { ...row.member, realName: row.member.label, memberNo: 'M' + i, nickname: null },
        session: { id: 'night', code: 'night', name: '跨夜值守',
          startAt: '2026-12-28T12:00:00.000Z', endAt: '2026-12-28T18:00:00.000Z' },
        recognizedServiceHours: i === 1 && corrected ? 6 : item.recognizedServiceHours,
        recognizedContributionPoints: i === 1 && zero ? 0 : item.recognizedContributionPoints,
        resultCode: i === 2 && absent ? 'absent' : row.resultCode,
        adjustmentReason: i === 0 ? first
          : i === size - 1 ? last : '第' + i + '人说明',
        calculatedContributionPoints: i === 1 ? 9 : 0, lateFlag: false, earlyLeaveFlag: false,
      };
    }),
  });
  const io = transport();
  const original = io.json.bind(io);
  vi.spyOn(io, 'json').mockImplementation(async req => {
    if (req.method === 'GET' && returned && req.path === root + '/versions/' + returned.id) {
      return envelope({ ...detail, version: { ...header, ...returned, returnReason } });
    }
    if (req.method === 'GET' && req.path === root + '/versions/' + draft.id) {
      if (String(req.query?.includeDraftConfirmation) !== 'true') return envelope({ ...detail, version: header });
      const snap = snapshot();
      reads.push(snap.hash);
      await pause;
      if (invalid === '移交') throw new ApiError({ status: 403, code: 30100, message: '已移交' });
      if (invalid === '缺失') return envelope({ ...detail, version: header });
      if (invalid === '空值') snap.hash = '';
      if (invalid === '错轮次') snap.returnedVersionId = 'other-return';
      if (invalid === '缺原因') snap.returnReason = null;
      if (invalid === '空名单') snap.items = [];
      if (invalid === '部分') snap.items[size-1].decisionCode = 'pending';
      if (invalid === '缺分') snap.items[size-1].recognizedContributionPoints = null;
      if (invalid === '错修订') header.evidenceRevision++;
      if (invalid === '断网') throw new ApiError({status:0, code:-1, method:'GET', message:'读取中断'});
      if (invalid === '漏人') snap.items.pop();
      if (invalid === '畸形') snap.hash = 'Z'.repeat(64);
      if (invalid === '重复身份') snap.items[50].identityId = snap.items[0].identityId;
      return envelope({
        ...detail, version: { ...header, id: invalid === '错稿' ? 'wrong' : draft.id,
          evidenceSealId: invalid === '错封场' ? 'wrong' : draft.evidenceSealId,
          version: invalid === '错版' ? 2 : 1 },
        draftConfirmation: snap,
      });
    }
    if (req.method !== 'POST') return original(req);
    const body = JSON.parse(JSON.stringify(req.body ?? {})) as Record<string, unknown>;
    posts.push({ path: req.path, body });
    const key = String(body.operationKey);
    const prior = accepted.get(key);
    if (forbidden) throw new ApiError({status:403,code:30100,method:'POST',message:'已移交'});
    if (req.path !== path()) throw new ApiError({status:409,code:20129,method:'POST',message:'退回已变化'});
    if (!body.operationKey || body.confirmation !== true ||
        body.expectedDraftVersion !== 1 || body.evidenceSealId !== 'seal-0001' || !body.expectedDraftHash) {
      issues.push('路径、操作号或核对条件缺失');
      throw new ApiError({ status: 400, code: 40000, message: '请求不符' });
    }
    if (conflict) throw new ApiError({ status: 409, code: 20061, message: '原号内容冲突' });
    if (prior && prior !== JSON.stringify(body)) {
      issues.push('原号异体');
      throw new ApiError({ status: 409, code: 20061, message: '操作冲突' });
    }
    if (!prior && body.expectedDraftHash !== hash()) {
      throw new ApiError({ status: 409, code: 20114, message: '工作稿已变化，请重新核对' });
    }
    if (!prior) accepted.set(key, JSON.stringify(body));
    if (lose) {
      lose = false;
      blocked = true;
      throw new ApiError({ status: 0, code: -1, method: 'POST', message: '回包丢失' });
    }
    await holdPost;
    published = true;
    return envelope({ activityId: id, settlementRunId: 'run', settlementVersionId: 'sent',
      priorVersionId: returned?.id ?? null, draftVersionId: draft.id, evidenceSealId: 'seal-0001',
      settlementVersion: again ? 4 : 2, replayed: !!prior, resultRowCount: size,
      personCount: size, sessionParticipationCount: size, serviceSegmentCount: 3,
      evidenceRevision: 1, populationRevision: 1, workflowRevision: 1, sealRevision: 1,
      contentHash: 'f'.repeat(64) });
  });
  mount(viaList ? '/manage' : base + '/settlement', viaList);
  return {
    posts, reads, issues, accepted, get path(){return path()}, ops,
    nextRound: () => {
      returned = {id:'return-5',version:5,statusCode:'returned'};
      returnReason = '再次退回，请复核乙的签到';
      revision++;
    },
    zeroScore: (changed: boolean) => { zero = true; corrected = changed; revision++; },
    deny: () => {forbidden=true},
    hold: () => {
      let release!: () => void;
      holdPost = new Promise<void>(resolve => { release = resolve; });
      return release;
    },
    note: (value: string) => { first = value; revision++; },
    tail: () => { last = '丙末行已改'; revision++; },
    toggle: () => { absent = !absent; revision++; },
    move: (kind:string) => { moved = kind; },
    breakDetail: (kind: string) => { invalid = kind; },
    delay: () => {
      let resume!: () => void;
      pause = new Promise<void>(resolve => { resume = resolve; });
      return resume;
    },
    loseReply: () => { lose = true; },
    restore: () => { blocked = false; },
    conflict: () => { conflict = true; },
    open: async () => {
      const count = reads.length;
      if (again) {
        await screen.findByText('复核两端的到离说明');
        await click('去逐人核对');
      }
      fireEvent.change(await screen.findByPlaceholderText('姓名或队员编号'), { target: { value: '乙' } });
      const label = await screen.findByText('已加载搜索人次时长小计');
      await waitFor(() => expect(label.parentElement).toHaveTextContent(/5\s*小时/));
      await click('提交审核');
      await waitFor(() => expect(reads.length).toBeGreaterThan(count));
    },
  };
}

const approvePaper = '确认提交审核';
async function reviewPaper(first: string, last: string, decision: string) {
  const dialog = await screen.findByRole('dialog', { name: '核对后提交审核' });
  const confirm = within(dialog).getByRole;
  await waitFor(() => expect(confirm('button', { name: approvePaper })).toBeEnabled());
  expect(dialog).toHaveTextContent(/51\s*人次/);
  expect(dialog).toHaveTextContent(/15\s*小时/);
  expect(dialog).toHaveTextContent(/5\s*分/);
  expect(dialog).not.toHaveTextContent('旧分页说明');
  // 逐条检查所在行，防止只对总数、只对姓名，或把说明配给另一人。
  const rows = Array.from(dialog.querySelectorAll('li,tr,article,[role="row"]')).filter(
    el => !el.querySelector('li,tr,article,[role="row"]'),
  );
  for (let i = 0; i < 51; i++) {
    const reason = i === 0 ? first : i === 50 ? last : '第' + i + '人说明';
    const name = i === 0 ? '甲' : i === 1 ? '乙' : i === 50 ? '丙' : '队员' + i;
    const row = rows.find(element => element.textContent?.includes(reason));
    expect(row).toBeVisible();
    expect(row).toHaveTextContent(name);
    if (i === 0 || i === 1 || i === 50) {
      const hours = i === 0 ? 6 : i === 1 ? 5 : 4;
      expect(row).toHaveTextContent(new RegExp(hours + '\\s*小时'));
    }
    expect(row).toHaveTextContent('跨夜值守');
    expect(rows.filter(element => element.textContent?.includes(reason))).toHaveLength(1);
    expect(row).toHaveTextContent(i === 2 ? decision : [0, 1, 50].includes(i) ? '到场' : '请假');
  }
}


type Whole = ReturnType<typeof wholePaper>;
function expectNoWrite(f: Whole) {
  expect(f.posts).toEqual([]);
  expect(f.accepted.size).toBe(0);
  expect(f.ops.submit).not.toHaveBeenCalled();
}
function command(f: Whole, digest: string) {
  return { path: f.path, body: {
    operationKey: expect.any(String), confirmation: true, expectedDraftVersion: 1,
    evidenceSealId: 'seal-0001', expectedDraftHash: digest.repeat(64),
  } };
}
async function stalePaper(f: Whole, digest: string) {
  expectNoWrite(f);
  await click(approvePaper);
  expect(await screen.findByText(/草稿或退回记录已变化/)).toBeVisible();
  expect(f.posts).toEqual([command(f, digest)]);
  expect(f.accepted.size).toBe(0);
  expect(f.issues).toEqual([]);
  expect(screen.queryByRole('button', { name: approvePaper })).toBeNull();
}
async function rereadPaper(f: Whole, first: string, last: string, decision: string, digest: string) {
  const count = f.reads.length;
  await click(screen.queryByRole('button', { name: '重新读取' }) ? '重新读取' : '提交审核');
  await waitFor(() => expect(f.reads.length).toBeGreaterThan(count));
  await reviewPaper(first, last, decision);
  expect(f.posts).toHaveLength(1);
  expect(f.accepted.size).toBe(0);
  await click(approvePaper);
  await screen.findByText(/已提交，正在等初审/);
  expect(f.posts).toHaveLength(2);
  expect(f.posts[1]).toEqual(command(f, digest));
  expect(f.posts[1].body.operationKey).not.toBe(f.posts[0].body.operationKey);
  expect(f.accepted.size).toBe(1);
  expect(f.issues).toEqual([]);
  expect(f.ops.submit).not.toHaveBeenCalled();
}

it.each([false, true])('筛选乙后核对首行新说明，末行再改只拒绝旧确认，重提=%s', async again => {
  const f = wholePaper(again);
  f.note('甲新核纸表');
  await f.open();
  await reviewPaper('甲新核纸表', '丙末行初核', '请假');
  f.tail();
  await stalePaper(f, 'b');
  await rereadPaper(f, '甲新核纸表', '丙末行已改', '请假', 'c');
});

it.each([false, true])('同人数同总时分，仅读取期间请假变缺席，重提=%s', async again => {
  const f = wholePaper(again);
  const release = f.delay();
  await f.open();
  expect(screen.queryByRole('button', { name: approvePaper })?.matches(':enabled') ?? false).toBe(false);
  expectNoWrite(f);
  f.toggle();
  await act(async () => release());
  await reviewPaper('甲原核纸表', '丙末行初核', '请假');
  await stalePaper(f, 'a');
  await rereadPaper(f, '甲原核纸表', '丙末行初核', '缺席', 'b');
});

it.each([false, true])('看完后只改说明再改回，原确认仍失效，重提=%s', async again => {
  const f = wholePaper(again);
  await f.open();
  await reviewPaper('甲原核纸表', '丙末行初核', '请假');
  f.note('另一位协办补充');
  f.note('甲原核纸表');
  await stalePaper(f, 'a');
  await rereadPaper(f, '甲原核纸表', '丙末行初核', '请假', 'c');
});

it.each(['缺失', '缺原因','空名单','部分','缺分','错修订','断网','空值', '畸形', '漏人', '重复身份', '错稿', '错版', '错封场', '错轮次'])(
  '工作台有权但整稿%s，不允许从分页凑单或无条件提交', async kind => {
    const f = wholePaper(kind === '错轮次' || kind === '缺原因');
    f.breakDetail(kind);
    await f.open();
    await screen.findByRole('button', { name: '重新读取' });
    expect(screen.queryByRole('button', { name: approvePaper })).toBeNull();
    expectNoWrite(f);
  },
);

it('工作台允许但整稿拒绝，同一缓存重新进入必须主动重读', async () => {
  const f = wholePaper(false);
  f.breakDetail('移交');
  await f.open();
  await screen.findByText(/无权|权限|无法查看|未能读全/);
  expect(screen.queryByRole('button', { name: approvePaper })).toBeNull();
  expect(screen.queryByText(/甲原核纸表/)).toBeNull();
  expectNoWrite(f);
  cleanup();
  f.breakDetail('');
  f.note('甲新核纸表');
  mount(base + '/settlement');
  await f.open();
  await reviewPaper('甲新核纸表', '丙末行初核', '请假');
  expectNoWrite(f);
});

it('同账号换绑后迟回不得显示原整稿或提交', async () => {
  const prior = useSession.getState();
  const generation = vi.spyOn(authBridge, 'getIdentityVersion').mockReturnValue(101);
  const f = wholePaper(false);
  const resume = f.delay();
  try {
    await f.open();
    generation.mockReturnValue(102);
    await act(async () => {
      useSession.setState({ me: { ...prior.me!, memberId: 'other-binding' } });
      resume();
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    await f.ops.advance('drafting');
    expect(screen.queryByRole('button', { name: approvePaper })).toBeNull();
    expect(document.body).not.toHaveTextContent(/甲原核纸表|丙末行初核/);
    expectNoWrite(f);
  } finally {
    cleanup();
    useSession.setState(prior, true);
  }
});

it.each([false, true])('合成受理后回包丢失，读取暂不可用，人工恢复只用原号原体，重提=%s', async again => {
  const f = wholePaper(again);
  await f.open();
  await reviewPaper('甲原核纸表', '丙末行初核', '请假');
  expectNoWrite(f);
  f.loseReply();
  await click(approvePaper);
  await screen.findByText(/暂时无法确认是否已送审|当前无法查看/);
  expect(f.posts).toEqual([command(f, 'a')]);
  expect(f.accepted.size).toBe(1);
  f.restore();
  await f.ops.advance('drafting');
  // 模拟读副本暂时仍指向旧稿。不得从新的可见内容拼接旧操作号。
  f.tail();
  await click('查询送审状态');
  const retry = await screen.findByRole('button', { name: '可以再试一次' });
  expect(f.posts).toHaveLength(1);
  fireEvent.click(retry);
  await screen.findByText(/已提交，正在等初审/);
  expect(f.posts).toHaveLength(2);
  expect(f.posts[1]).toStrictEqual(f.posts[0]);
  expect(f.accepted.size).toBe(1);
  expect(f.issues).toEqual([]);
});

it('原号异体冲突不得自动改号、改条件或退回旧格式', async () => {
  const f = wholePaper(true);
  await f.open();
  await reviewPaper('甲原核纸表', '丙末行初核', '请假');
  expectNoWrite(f);
  f.conflict();
  await click(approvePaper);
  expect(await screen.findByText(/与上次送审内容冲突/)).toBeVisible();
  expect(f.posts).toEqual([command(f, 'a')]);
  expect(f.accepted.size).toBe(0);
  expect(f.issues).toEqual([]);
});

// 旧客户端仅验证原四字段经生成客户端发出的 JSON。HTTP 历史摘要与实际副本由后端 PG16 用例核对。
// 不通过页面创建旧格式新单，不给新客户端增加条件缺失时的后备路径。
it.each([false, true])('旧版成功回执只按原请求找回，重提=%s', async again => {
  const original = { operationKey: again ? 'old-return' : 'old-first', expectedDraftVersion: 1,
    evidenceSealId: 'seal-0001', confirmation: true };
  const oldPath = '/api/app/v1/my/managed-activities/' + id + '/settlement' +
    (again ? '/versions/return-3/resubmit' : '/submit');
  const wire = vi.spyOn(transport(), 'json').mockImplementation(async req => {
    expect(req.method).toBe('POST');
    expect(req.path).toBe(oldPath);
    expect(JSON.parse(JSON.stringify(req.body))).toStrictEqual(original);
    return envelope({ replayed: true, settlementVersionId: 'old-success' });
  });
  const result = again
    ? await api.app.AppManagedActivitiesControllerResubmitSettlement(id, 'return-3', { ...original })
    : await api.app.AppManagedActivitiesControllerSubmitSettlement(id, { ...original });
  expect(wire).toHaveBeenCalledOnce();
  expect(result.data).toMatchObject({ replayed: true, settlementVersionId: 'old-success' });
});

it('工作台刷新失败不把旧名单报成空，主动重读后恢复逐人结果', async () => {
  const ops = paperList('ready');
  expect(await screen.findByText('乙')).toBeVisible();
  ops.main.mockRejectedValueOnce(new ApiError({ status: 500, code: 50000, message: '暂时失败' }));
  await ops.advance('drafting');
  expect(await screen.findByText(/结算状态未能更新/)).toBeVisible();
  expect(screen.queryByText('乙')).toBeNull();
  expect(screen.queryByText('没有匹配的人员结果')).toBeNull();
  expect(screen.queryByText('全部')).toBeNull();
  expect(screen.queryByRole('button', { name: '提交审核' })).toBeNull();
  await click('重新读取');
  expect(await screen.findByText('乙')).toBeVisible();
  expect(screen.queryByText(/结算状态未能更新/)).toBeNull();
  fireEvent.change(screen.getByPlaceholderText('姓名或队员编号'), { target: { value: '不存在' } });
  expect(await screen.findByText('没有匹配的人员结果')).toBeVisible();
  expect(ops.legacy).not.toHaveBeenCalled();
  expect(ops.submit).not.toHaveBeenCalled();
});

it('工作台可读且名单确为空时仍显示空结果', async () => {
  const ops = paperList('ready');
  await screen.findByText('乙');
  ops.items.mockImplementation(async () => page([], 1, 0));
  await act(async () => {
    await client.invalidateQueries({ queryKey: ['settlement', id] });
  });
  expect(await screen.findByText('没有匹配的人员结果')).toBeVisible();
  expect(screen.queryByText(/结算状态未能更新/)).toBeNull();
  expect(ops.legacy).not.toHaveBeenCalled();
});

it.each([false,true])('管理活动列表进详情，打开逐人结果，取消还焦，双击只提交一次，重提=%s', async again=>{
  const f=wholePaper(again,51,true);
  await waitFor(()=>expect(document.getElementById('managed-detail-'+id)).toBeVisible());
  fireEvent.click(document.getElementById('managed-detail-'+id)!);
  fireEvent.click(await screen.findByRole('link',{name:'查看逐人结果'}));
  await f.open();
  await reviewPaper('甲原核纸表','丙末行初核','请假');
  await click('返回核对');
  expectNoWrite(f);
  const trigger=screen.getByRole('button',{name:'提交审核'});
  trigger.focus();
  fireEvent.click(trigger);
  await reviewPaper('甲原核纸表','丙末行初核','请假');
  fireEvent.keyDown(window,{key:'Escape'});
  await waitFor(()=>expect(trigger).toHaveFocus());
  expectNoWrite(f);
  await click('提交审核');
  const send=await screen.findByRole('button',{name:approvePaper});
  const release=f.hold();
  fireEvent.click(send);
  fireEvent.click(send);
  await waitFor(()=>expect(f.accepted.size).toBe(1));
  expect(f.posts).toEqual([command(f,'a')]);
  expect(screen.queryByText(/正在等初审/)).toBeNull();
  await act(async()=>release());
  await screen.findByText(/已提交，正在等初审/);
  expect(f.posts).toHaveLength(1);
});

it('第1000人改变，拒绝旧摘要，重新读取并再次确认才写入',async()=>{
  const f=wholePaper(false,1000);
  await f.open();
  const before=await screen.findByText('丙末行初核');
  expect(before.closest('li')).toHaveTextContent('队员999');
  expect(screen.getByRole('list',{name:'全部送审人次'}).children).toHaveLength(1000);
  f.tail();
  await stalePaper(f,'a');
  await click('提交审核');
  expect((await screen.findByText('丙末行已改')).closest('li')).toHaveTextContent('队员999');
  expect(f.posts).toHaveLength(1);
  await click(approvePaper);
  await screen.findByText(/已提交，正在等初审/);
  expect(f.posts[1]).toEqual(command(f,'b'));
  expect(f.accepted.size).toBe(1);
});

it('旧轮次被拒后重新核对最新退回原因和路径',async()=>{
  const f=wholePaper(true);
  await f.open();
  await reviewPaper('甲原核纸表','丙末行初核','请假');
  expect(screen.getByRole('dialog')).toHaveTextContent('复核两端的到离说明');
  const old=command(f,'a');
  f.nextRound();
  await click(approvePaper);
  await screen.findByText(/草稿或退回记录已变化/);
  expect(f.posts).toEqual([old]);
  expect(f.accepted.size).toBe(0);
  await screen.findByText('再次退回，请复核乙的签到');
  await click('去逐人核对');
  expect(screen.getByPlaceholderText('姓名或队员编号')).toHaveValue('乙');
  await click('提交审核');
  await reviewPaper('甲原核纸表','丙末行初核','请假');
  expect(screen.getByRole('dialog')).toHaveTextContent('再次退回，请复核乙的签到');
  expect(f.posts).toHaveLength(1);
  await click(approvePaper);
  await screen.findByText(/正在等初审/);
  expect(f.posts[1]).toEqual(command(f,'b'));
  expect(f.posts[1].path).toMatch(/return-5\/resubmit$/);
  expect(f.accepted.size).toBe(1);
});

it.each([false,true])('退回后核定零分不回填参考分，乙签到已更正=%s',async changed=>{
  const f=wholePaper(true);
  f.zeroScore(changed);
  await f.open();
  const row=(await screen.findByText('第1人说明')).closest('li');
  expect(row).toHaveTextContent(changed?'6 小时':'5 小时');
  expect(row).toHaveTextContent('0 分');
  expect(row).not.toHaveTextContent('9 分');
  expect(within(screen.getByRole('dialog')).queryByRole('spinbutton')).toBeNull();
  await click(approvePaper);
  await screen.findByText(/正在等初审/);
  expect(f.posts).toEqual([command(f,'b')]);
  expect(f.accepted.size).toBe(1);
  expect(f.ops.submit).not.toHaveBeenCalled();
});

it.each(['冲突','失权'])('已受理断包后再遇%s，上次仍未知',async kind=>{
  const f=wholePaper(false);
  await f.open();
  f.loseReply();
  await click(approvePaper);
  await screen.findByText(/当前无法查看/);
  f.restore();
  await f.ops.advance('drafting');
  await click('查询送审状态');
  if(kind==='失权') f.deny(); else f.conflict();
  await click('可以再试一次');
  await screen.findByText(/上次送审结果仍不确定/);
  expect(f.posts).toHaveLength(2);
  expect(f.posts[1]).toStrictEqual(f.posts[0]);
  expect(f.accepted.size).toBe(1);
  expect(screen.queryByRole('button',{name:'提交审核'})).toBeNull();
});

it('送审已生效后换绑，迟到的回执不向新身份报成功',async()=>{
  const generation=vi.spyOn(authBridge,'getIdentityVersion').mockReturnValue(21);
  const f=wholePaper(false);
  const resume=f.hold();
  await f.open();
  await click(approvePaper);
  await waitFor(()=>expect(f.accepted.size).toBe(1));
  const previous = useSession.getState();
  try {
    generation.mockReturnValue(22);
    act(() => useSession.setState({ me: { ...previous.me!, memberId: 'new-binding' } }));
    expect(screen.queryByText('甲原核纸表')).toBeNull();
    await act(async () => { resume(); });
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(f.posts).toHaveLength(1);
    expect(screen.queryByText(/正在等初审/)).toBeNull();
    expect(screen.queryByText('甲原核纸表')).toBeNull();
  } finally {
    cleanup();
    useSession.setState(previous, true);
  }
});

it.each(['changed','roster'])('整稿读取中工作台切换 %s，丢弃迟回且不自动送审',async mode=>{
  const f=wholePaper(false);
  const resume=f.delay();
  await f.open();
  f.move(mode);
  await f.ops.advance('drafting');
  await act(async()=>resume());
  await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
  expect(f.ops.main.mock.calls.length).toBeGreaterThan(1);
  expect(screen.queryByText('甲原核纸表')).toBeNull();
  expectNoWrite(f);
});

it('整稿读取断网，重读工作台不会自行确认',async()=>{
  const f=wholePaper(false);
  f.breakDetail('断网');
  await f.open();
  await screen.findByText(/未能读全/);
  f.breakDetail('');
  await click('重新读取');
  await screen.findByText(/重新打开整份名单/);
  expectNoWrite(f);
  await click('提交审核');
  await reviewPaper('甲原核纸表','丙末行初核','请假');
  expectNoWrite(f);
});

it('换人后人数和总时长不变，必须读到新队员后手动重提', async () => {
  const f = wholePaper(false);
  await f.open();
  await reviewPaper('甲原核纸表', '丙末行初核', '请假');
  f.ops.rows[50] = { ...f.ops.rows[50], identityId: 'new-identity', member: { id: 'new-member', label: '丁' } };
  f.note('甲原核纸表');
  await stalePaper(f, 'a');
  await click('提交审核');
  const row = (await screen.findByText('丙末行初核')).closest('li');
  expect(row).toHaveTextContent('丁');
  expect(screen.getByRole('dialog')).toHaveTextContent('15 小时');
  expect(f.posts).toHaveLength(1);
  expect(f.accepted.size).toBe(0);
  await click(approvePaper);
  await screen.findByText(/正在等初审/);
  expect(f.posts[1]).toEqual(command(f,'b'));
  expect(f.accepted.size).toBe(1);
});

it('撤回稿重新核对整稿，保留核零和原说明，主动提交走普通送审', async () => {
  const f = wholePaper(false, 51, false, true);
  f.zeroScore(true);
  await screen.findByText(/已撤回，可继续核对/);
  await f.open();
  const row = (await screen.findByText('第1人说明')).closest('li');
  expect(row).toHaveTextContent('6 小时');
  expect(row).toHaveTextContent('0 分');
  expect(row).not.toHaveTextContent('9 分');
  expect(f.posts).toHaveLength(0);
  await click(approvePaper);
  await screen.findByText(/正在等初审/);
  expect(f.posts).toEqual([command(f, 'b')]);
  expect(f.posts[0].path).toMatch(/settlement\/submit$/);
});

it.each(['成功', '先撤再断包', '先断包再撤', '身份检查挂起', '续期挂起'] as const)(
  '从活动管理进入待一审单，先取消再确认，按本版撤回并读回草稿：%s', async mode => {
  const generation = vi.spyOn(authBridge, 'getIdentityVersion').mockReturnValue(
    500 + ['成功', '先撤再断包', '先断包再撤', '身份检查挂起', '续期挂起'].indexOf(mode),
  );
  const ops = paperList('ready', false);
  const revisions = { evidenceRevision: 1, populationRevision: 2, workflowRevision: 3 };
  const seal = { id: 'active-seal', statusCode: 'active', sealRevision: 1, manualReviewPendingCount: 0, ...revisions };
  const submitted = { id: 'v3', version: 3, evidenceSealId: seal.id, submittedAt: '2026-12-30T20:05:00Z' };
  let withdrawn = false;
  ops.main.mockImplementation(async () => envelope({
    activityId: id, activityStatusCode: 'published', seal, gaps: [], canUnlockAttendance: false,
    run: { id: 'run', currentDraftVersion: 1, currentSubmittedVersion: 3,
      statusCode: withdrawn ? 'drafting' : 'pending_first_review' },
    submitted: { ...submitted, statusCode: withdrawn ? 'voided' : 'submitted' },
    draft: { id: 'draft', version: 1, statusCode: 'draft', evidenceSealId: seal.id },
    ...(withdrawn ? { withdrawnVersionId: 'v3' } : { withdrawableVersionId: 'v3' }),
  }));
  const evidence = { ...revisions, evidenceSealId: seal.id, contentHash: 'e'.repeat(64) };
  const read = vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementVersionDetail')
    .mockResolvedValue(envelope({ version: { ...submitted, ...evidence, statusCode: 'submitted' } }));
  const nativePost = api.app.AppManagedActivitiesControllerWithdrawSettlement;
  const write = vi.spyOn(api.app, 'AppManagedActivitiesControllerWithdrawSettlement')
    .mockImplementation(async () => {
      withdrawn = mode !== '先断包再撤';
      if (mode !== '成功') throw new ApiError({ status: 0, code: -1, method: 'POST', message: '断包' });
      return envelope({ activityId: id, settlementRunId: 'run', settlementVersionId: 'v3',
        withdrawnAt: '2026-12-31T01:00:00Z', replayed: false });
    });
  mount('/manage', true);
  await waitFor(() => expect(document.getElementById('managed-detail-' + id)).toBeVisible());
  fireEvent.click(document.getElementById('managed-detail-' + id)!);
  fireEvent.click(await screen.findByRole('link', { name: '查看逐人结果' }));
  const button = await screen.findByRole('button', { name: '撤回送审' });
  button.focus();
  fireEvent.click(button);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }));
  expect(button).toHaveFocus();
  expect(write).not.toHaveBeenCalled();
  if (mode === '身份检查挂起' || mode === '续期挂起') {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const pending = vi.fn(() => gate);
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ code: 40100 }), { status: 401 }));
    const renewal = vi.spyOn(authBridge, 'refresh').mockImplementation(async () => {
      await pending();
      return true;
    });
    write.mockImplementation((...args) => {
      if (mode === '身份检查挂起') vi.spyOn(authBridge, 'validateIdentity').mockImplementationOnce(pending);
      // 只为本次生成客户端选择 fetch。切换全局数据源会清空当前登录态。
      const settings = useSettings.getState();
      vi.spyOn(useSettings, 'getState').mockReturnValueOnce({ ...settings, source: 'real' });
      return nativePost(...args);
    });
    fireEvent.click(button);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '撤回送审' }));
    try {
      await waitFor(() => expect(pending).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: '停止等待并核对状态' }));
    } finally {
      await act(async () => { release(); await gate; });
    }
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(fetcher).toHaveBeenCalledTimes(mode === '续期挂起' ? 1 : 0);
    expect(renewal).toHaveBeenCalledTimes(mode === '续期挂起' ? 1 : 0);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
    return;
  }
  fireEvent.click(button);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '撤回送审' }));
  if (mode === '先断包再撤') {
    await screen.findByRole('button', { name: '继续办理撤回' });
    cleanup();
    mount(base + '/settlement', true);
    const readOnly = await screen.findByRole('button', { name: '重新读取' });
    expect(screen.queryByRole('button', { name: /撤回/ })).toBeNull();
    withdrawn = true;
    fireEvent.click(readOnly);
  }
  await screen.findByText('该版已撤回，可继续核对。');
  expect(read.mock.calls.filter(([activity, version]) => activity === id && version === 'v3').length).toBeGreaterThanOrEqual(2);
  expect(write).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledWith(id, 'v3', { ...evidence, operationKey: expect.any(String) });
  expect(ops.legacy).not.toHaveBeenCalled();
  if (mode === '成功') expect(screen.queryByText(/回执未确认/)).toBeNull();
  else {
    await screen.findByText(/原操作结果待核.*回执未确认/);
    cleanup();
    mount(base + '/settlement', true);
    await screen.findByText(/原操作结果待核.*回执未确认/);
    generation.mockReturnValue(999);
    cleanup();
    mount(base + '/settlement', true);
    await screen.findByText('该版已撤回，可继续核对。');
    expect(screen.queryByText(/回执未确认/)).toBeNull();
    expect(write).toHaveBeenCalledTimes(1);
  }
});
