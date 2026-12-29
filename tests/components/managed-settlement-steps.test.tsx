import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { manageKeys } from '@/features/manage/api';
import { setupKeys, useInvalidateSetup } from '@/features/manage/setup-api';
import { api } from '@/api/client';
import { toast } from '@/ui/Toast';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ManagedActivityPage from '@/features/manage/ManagedActivityPage';
import { getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

beforeEach(async () => {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function show(id: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/' + id]}>
        <Routes>
          <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const watchTime = () => vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerWorkbench');

const watchMain = () => vi.spyOn(api.app, 'AppManagedActivitiesControllerSettlementWorkbench');
const guide = async () => within(await screen.findByRole('region', {name: '活动收尾'}));

it.each(['act-02', 'act-07'])('%s 未到期或草稿不额外读结算工作台，也不展示收尾入口', async id => {
  const read = watchTime();
  const main = watchMain();
  show(id);
  await screen.findByText('基本信息');
  expect(screen.queryByRole('region', { name: '活动收尾' })).toBeNull();
  expect(main).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it('已关账的活动按有效状态展示更正进度，不额外读时长工作台', async () => {
  const read = watchTime();
  show('act-06');
  expect(await (await guide()).findByRole('link',{name:'去处理更正申请'})).toBeVisible();
  expect(read).not.toHaveBeenCalled();
});

it('已到期未封场，五步引导置顶，次要操作默认收起', async () => {
  const read = watchTime();
  const main = watchMain();
  show('act-04');
  const card = await guide();
  expect(card.getAllByRole('listitem')).toHaveLength(5);
  expect(card.getByText('第 1 / 5 步')).toBeVisible();
  expect(card.getByRole('button',{name:/去核对考勤|确认锁定考勤/})).toBeVisible();
  expect(main).toHaveBeenCalledWith('act-04');
  expect(read).not.toHaveBeenCalled();
  const more = screen.getByText('更多操作').closest('details')!;
  expect(more).not.toHaveAttribute('open');
  expect(screen.getByText('设置与其他工具').closest('details')).not.toHaveAttribute('open');
  expect(screen.queryByText('提交变更审核')).toBeNull();
  for (const text of ['终止活动','克隆为新草稿']) expect(within(more).getByText(text)).not.toBeVisible();
  expect(document.querySelector('#closeout-guide')?.parentElement?.parentElement?.firstElementChild?.contains(
    screen.getByRole('region', {name:'活动收尾'}))).toBe(true);
});

it('待终审来自结算工作台，与活动本身的阶段分开', async () => {
  const read = watchMain();
  show('act-05');
  expect((await guide()).getByText(/正在等终审/)).toBeVisible();
  expect(read).toHaveBeenCalledWith('act-05');
  expect(screen.queryByText('考勤终审中')).toBeNull();
});

const evidence = {
  evidenceSealId: 'seal', evidenceRevision: 1, populationRevision: 1, workflowRevision: 1,
};

function policyDraft(version = 'current', sealCurrent = true, evidenceRevision = 1) {
  const contributionProof = {regimeCode: 'policy_v1', revisionId: 'scores', pending: false, recognizedPointsTotal: '12.00'};
  watchMain().mockResolvedValue({data:{
    activityId:'act-04', run:{id:'run',statusCode:'drafting'},gaps:[], contributionProof,
    seal:{id:'seal', ...evidence},draft:{id:'current',version:2,evidenceSealId:'seal'},
  }} as never);
  const prepare = vi.spyOn(api.app, 'AppManagedActivityTimeSettlementControllerPrepare');
  watchTime().mockResolvedValue({ data: {
    activityId: 'act-04', ready: true, run: { settlementRunId: 'run', statusCode: 'drafting' },
    draft: { ...evidence, version:2, sealCurrent, settlementVersionId: 'current' },
    latestRevision: { ...evidence, evidenceRevision, activityId: 'act-04', kindCode: 'draft', settlementRunId: 'run',
      timeRevisionId:'time',bucketContentHash:'hash', settlementVersionId: version },
    contributionProof, blockers: [],
  }} as never);
  show('act-04');
  return prepare;
}

it('草稿需匹配同一版时长和贡献分才允许进入提交确认', async () => {
  const prepare = policyDraft();
  expect(await (await guide()).findByRole('button',{name:'提交审核'})).toBeEnabled();
  expect(prepare).not.toHaveBeenCalled();
});

it.each([
  ['other', true, 1, '去逐人核对'],
  ['current', false, 1, '重新读取'],
  ['current', true, 0, '去逐人核对'],
] as const)('草稿更换、凭证过期或重新锁定考勤不沿用旧准备结果 %s %s %s', async (version, seal, revision, expected) => {
  const prepare = policyDraft(version, seal, revision);
  const card = await guide();
  expect(await card.findByRole(expected === '去逐人核对' ? 'link' : 'button',{name: expected})).toBeVisible();
  expect(card.queryByRole('button',{name:'提交审核'})).toBeNull();
  expect(prepare).not.toHaveBeenCalled();
});

it('终止活动无需等到原结束时刻', async () => {
  getDb().activities.find(a => a.id === 'act-02')!.statusCode = 'terminated';
  const read = watchMain();
  show('act-02');
  expect((await guide()).getByText('第 1 / 5 步')).toBeVisible();
  expect(read).toHaveBeenCalledWith('act-02');
});

it('读取失败不声称尚未开始或已经完成', async () => {
  const read = watchMain().mockRejectedValueOnce(new Error('offline'));
  show('act-04');
  expect(await screen.findByText('活动收尾加载失败')).toBeVisible();
  expect(screen.queryByText('收尾已完成')).toBeNull();
  fireEvent.click(screen.getByText('重新加载'));
  expect((await guide()).getByText('第 1 / 5 步')).toBeVisible();
  expect(read).toHaveBeenCalledTimes(2);
});

it.each([
  ['posted', /审核已通过。完成结算后/],
  ['correction_open', /有结算更正正在处理/],
  ['pending_first_review', /正在等初审/],
  ['unknown', /进度暂时无法确认/],
] as const)('已结束活动在 %s 时展示实际结算状态', async (statusCode, label) => {
  watchMain().mockResolvedValue({ data: {
    activityId: 'act-04', run: { statusCode }, gaps: [], posted: {id:'version', postingBatchId:'batch'},
  }} as never);
  show('act-04');
  expect((await guide()).getByText(label)).toBeVisible();
  expect(screen.queryByText('活动结算闭环后进行')).toBeNull();
});

it.each(['published','completed','terminated'])('完成结算后的 %s 活动准确引导完结和必填成果', async activityStatusCode => {
  const main = watchMain().mockResolvedValue({data:{
    activityId:'act-04',run:{statusCode:'closed'},gaps:[],activityStatusCode,
  }} as never);
  vi.spyOn(api.app,'AppManagedActivitiesControllerGetEndingWorkbench').mockResolvedValue({data:{
    activityId:'act-04',metricRequirementCode:'required',currentConfirmed:null,
  }} as never);
  const complete = vi.spyOn(api.app,'AppManagedActivitiesControllerComplete').mockImplementation(async id => {
    main.mockResolvedValue({data:{activityId:id,run:{statusCode:'closed'},gaps:[],activityStatusCode:'completed'}} as never);
    return {data:{activityId:id,statusCode:'completed'}} as never;
  });
  show('act-04');
  const card = await guide();
  expect(screen.queryByText('这个活动现在没有需要你处理的事')).toBeNull();
  if (activityStatusCode === 'published') {
    expect(card.queryByText(/还有成果/)).toBeNull();
    fireEvent.click(card.getByRole('button',{name:'完结活动（开放队员评价）'}));
    await waitFor(() => expect(complete).toHaveBeenCalledExactlyOnceWith('act-04'));
  } else {
    expect(card.queryByRole('button',{name:/完结活动/})).toBeNull();
    expect(complete).not.toHaveBeenCalled();
  }
  expect(await card.findByText('收尾已完成')).toBeVisible();
  if (activityStatusCode === 'terminated') expect(card.queryByText(/还有成果/)).toBeNull();
  else expect(await card.findByRole('link',{name:/还有成果/})).toHaveAttribute('href','/manage/activities/act-04/outcomes');
});

it('报名表和资格条件保存后重读当前详情与管理列表，其他活动不变', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });
  const id = 'act-07';
  const changed = [setupKeys.form(id), setupKeys.rules(id), manageKeys.detail(id), manageKeys.list()];
  const other = manageKeys.detail('act-02');
  for (const key of [...changed, other]) client.setQueryData(key, { staleDraft: true });
  const { result } = renderHook(() => useInvalidateSetup(id), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  await result.current();
  for (const key of changed) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
  expect(client.getQueryState(other)?.isInvalidated).toBe(false);
});

it('终止前讲明通知范围和签退时限，未确认不提交', async () => {
  const item = getDb().activities.find(a => a.id === 'act-02')!;
  item.startAt = new Date(Date.now() - 5 * 60_000).toISOString();
  const send = vi.spyOn(api.app, 'AppManagedActivitiesControllerTerminate');
  show(item.id);
  fireEvent.click(await screen.findByRole('button', { name: '终止活动' }));
  expect(await screen.findByText(/未结束场次.*30 分钟/)).toBeVisible();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '场地临时关闭' } });
  fireEvent.click(screen.getByRole('button', { name: '确认终止活动' }));
  expect(await screen.findByText('请先勾选确认')).toBeVisible();
  expect(screen.getByText(/通知.*相关人员/)).toBeVisible();
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ['cancel', '取消活动', '已取消'],
  ['terminate', '终止活动', '已终止'],
])('%s 收到处理结果就移除旧操作，详情慢读时不再允许二次提交', async (command, label, expected) => {
  const item = getDb().activities.find(a => a.id === 'act-02')!;
  const start = new Date(Date.now() + (command === 'cancel' ? 1 : -1) * 300_000).toISOString();
  item.startAt = start;
  for (const session of getDb().sessions.filter(s => s.activityId === item.id)) session.startAt = start;
  const send = vi.spyOn(api.app, command === 'cancel' ? 'AppManagedActivitiesControllerCancel' : 'AppManagedActivitiesControllerTerminate');
  const notices: { message: string; sameStatus: boolean; priorAction: boolean }[] = [];
  vi.spyOn(toast, 'success').mockImplementation(message => {
    notices.push({
      message,
      sameStatus: screen.queryAllByText(expected).length > 0 && !screen.queryByText('已发布'),
      priorAction: !!screen.queryByRole('button', { name: label }),
    });
  });
  show(item.id);
  fireEvent.click(await screen.findByRole('button', { name: label }));
  const read = api.app.AppManagedActivitiesControllerDetail.bind(api.app);
  let resume!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; });
  const reread = vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail').mockImplementation(async id => {
    await held;
    return read(id);
  });
  try {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '天气原因' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '确认' + label }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(reread).toHaveBeenCalledWith(item.id);
    expect(send).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(notices).toEqual([
      { message: '活动' + expected, sameStatus: true, priorAction: false },
    ]));
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    expect(screen.getAllByText(expected)[0]).toBeVisible();
    expect(screen.queryByText('已发布')).toBeNull();
  } finally {
    resume();
  }
});

it.each(['refused', 'wrong-activity', 'wrong-status'])('%s 不把拒绝或不符的处理结果当作终止成功', async result => {
  const item = getDb().activities.find(a => a.id === 'act-02')!;
  item.startAt = new Date(Date.now() - 5 * 60_000).toISOString();
  const send = vi.spyOn(api.app, 'AppManagedActivitiesControllerTerminate');
  if (result === 'refused') send.mockRejectedValueOnce(new Error('拒绝操作'));
  else send.mockResolvedValueOnce({ code: 0, message: 'ok', data: {
    activityId: result === 'wrong-activity' ? 'act-04' : item.id,
    statusCode: result === 'wrong-status' ? 'cancelled' : 'terminated', occurredAt: new Date().toISOString(),
  } });
  const ok = vi.spyOn(toast, 'success');
  const error = vi.spyOn(toast, 'error');
  show(item.id);
  fireEvent.click(await screen.findByRole('button', { name: '终止活动' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '天气原因' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: '确认终止活动' }));
  await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveValue('天气原因');
  expect(screen.queryByText('已终止')).toBeNull();
  expect(screen.queryByText('已取消')).toBeNull();
  expect(ok).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});
