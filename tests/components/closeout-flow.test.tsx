import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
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

function mount(start = base) {
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[start]}>
          <Routes>
            <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
            <Route path="/manage/activities/:activityId/settlement" element={<SettlementPage />} />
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
      draft: { id: 'draft', version: 1, evidenceSealId: 'seal' },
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
  mount(base + '/settlement');
  return ops;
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
it.each(['changed', 'roster', 'duplicate', 'error', 'stale', 'ready'] as const)(
  '普通稿跨页读取 %s',
  async (mode) => {
    const ops = paperList(mode);
    if (mode === 'ready') {
      fireEvent.change(await screen.findByPlaceholderText('姓名或队员编号'), { target: { value: '乙' } });
      await screen.findByText('已加载搜索人次时长小计');
    }
    await click('提交审核');
    await waitFor(() => expect(ops.items.mock.calls.some(([, q]) => q?.page === 2 && !q.q)).toBe(true));
    if (mode === 'ready') {
      await waitFor(() => expect(screen.getByRole('button', { name: '确认提交审核' })).toBeEnabled());
      expect(screen.getByRole('dialog')).toHaveTextContent('15 小时');
      expect(screen.getByRole('dialog')).toHaveTextContent('5 分');
    } else if (mode === 'changed' || mode === 'roster') {
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(ops.main.mock.calls.length).toBeGreaterThan(1);
    } else {
      await waitFor(() => expect(screen.queryByText('正在核对全部人员和时长…')).toBeNull());
      expect(screen.queryByRole('button', { name: '确认提交审核' })).toBeNull();
      expect(screen.getByRole('button', { name: '重新读取' })).toBeEnabled();
    }
    expect(ops.legacy).not.toHaveBeenCalled();
    expect(ops.submit).not.toHaveBeenCalled();
  },
);
