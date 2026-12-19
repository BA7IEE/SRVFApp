import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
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

it.each([
  ['act-02', '活动结束后，随结算草稿一起处理'],
  ['act-07', '活动发布并结束后再处理'],
  ['act-06', '分类时长已随活动关账'],
])('%s 未到期、草稿或已闭环不额外读时长工作台', async (id, message) => {
  const read = watchTime();
  show(id);
  expect(await screen.findByText(message)).toBeVisible();
  expect(read).not.toHaveBeenCalled();
  expect(screen.queryByText('活动结算闭环后进行')).toBeNull();
});

it('已到期未封场，显示先准备、后送审', async () => {
  const read = watchTime();
  show('act-04');
  expect(await screen.findByText('封场并生成草稿后认定，随结算送审')).toBeVisible();
  expect(read).toHaveBeenCalledWith('act-04');
  expect(screen.queryByText('活动结算闭环后进行')).toBeNull();
});

it('待终审来自结算工作台，与活动本身的阶段分开', async () => {
  const read = watchTime();
  show('act-05');
  expect(await screen.findByText('结算待终审')).toBeVisible();
  expect(read).toHaveBeenCalledWith('act-05');
  expect(screen.queryByText('考勤终审中')).toBeNull();
});

const evidence = {
  evidenceSealId: 'seal', evidenceRevision: 1, populationRevision: 1, workflowRevision: 1,
};

it('草稿需匹配同一版时长修订才可提示已准备', async () => {
  watchTime().mockResolvedValue({ data: {
    activityId: 'act-04', ready: true, run: { settlementRunId: 'run', statusCode: 'drafting' },
    draft: { ...evidence, sealCurrent: true, settlementVersionId: 'current' },
    latestRevision: { ...evidence, activityId: 'act-04', kindCode: 'draft', settlementRunId: 'run', settlementVersionId: 'current' },
  }} as never);
  show('act-04');
  expect(await screen.findByText('分类时长已准备，随结算送审')).toBeVisible();
});

it.each([
  ['other', true, '认定各段时长并准备，随结算送审'],
  ['current', false, '请先更新封场凭证和结算草稿'],
])('草稿更换或凭证过期不沿用旧准备结果 %s', async (version, seal, expected) => {
  watchTime().mockResolvedValue({ data: {
    activityId: 'act-04', ready: true, run: { settlementRunId: 'run', statusCode: 'drafting' },
    draft: { ...evidence, sealCurrent: seal, settlementVersionId: 'current' },
    latestRevision: { ...evidence, activityId: 'act-04', kindCode: 'draft', settlementRunId: 'run', settlementVersionId: version },
  }} as never);
  show('act-04');
  expect(await screen.findByText(expected)).toBeVisible();
  expect(screen.queryByText('分类时长已准备，随结算送审')).toBeNull();
});

it('终止活动无需等到原结束时刻', async () => {
  getDb().activities.find(a => a.id === 'act-02')!.statusCode = 'terminated';
  const read = watchTime();
  show('act-02');
  expect(await screen.findByText('封场并生成草稿后认定，随结算送审')).toBeVisible();
  expect(read).toHaveBeenCalledWith('act-02');
});

it('读取失败不声称尚未开始或已经完成', async () => {
  const read = watchTime().mockRejectedValueOnce(new Error('offline'));
  show('act-04');
  expect(await screen.findByText('暂时读不到时长进度，点此重试')).toBeVisible();
  expect(screen.queryByText('封场并生成草稿后认定，随结算送审')).toBeNull();
  fireEvent.click(screen.getByText('暂时读不到时长进度，点此重试'));
  expect(await screen.findByText('封场并生成草稿后认定，随结算送审')).toBeVisible();
  expect(read).toHaveBeenCalledTimes(2);
});

it('同一草稿重新封场后不能沿用上次认定', async () => {
  watchTime().mockResolvedValue({ data: {
    activityId: 'act-04', ready: true, run: { settlementRunId: 'run', statusCode: 'drafting' },
    draft: { ...evidence, sealCurrent: true, settlementVersionId: 'version' },
    latestRevision: {
      ...evidence, activityId: 'act-04', kindCode: 'draft', settlementRunId: 'run',
      settlementVersionId: 'version', evidenceRevision: 0,
    },
  }} as never);
  show('act-04');
  expect(await screen.findByText('认定各段时长并准备，随结算送审')).toBeVisible();
  expect(screen.queryByText('分类时长已准备，随结算送审')).toBeNull();
});

it.each([
  ['posted', '已入账，待关账'],
  ['correction_open', '正在办理更正'],
  ['pending_first_review', '结算待初审'],
  ['unknown', '进度待核对，点此重试'],
])('已结束活动在 %s 时展示实际结算状态', async (statusCode, label) => {
  watchTime().mockResolvedValue({ data: {
    activityId: 'act-04', run: { statusCode }, latestRevision: null,
  }} as never);
  show('act-04');
  expect((await screen.findAllByText(label))[0]).toBeVisible();
  expect(screen.queryByText('活动结算闭环后进行')).toBeNull();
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
])('%s 收到回执就移除旧操作，详情慢读时不再允许二次提交', async (command, label, expected) => {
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

it.each(['refused', 'wrong-activity', 'wrong-status'])('%s 不把拒绝或不符的回执当作终止成功', async result => {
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
