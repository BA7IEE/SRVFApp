import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import type { AppManagedActivityListItemDto } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import ActivitySetupPage from '@/features/manage/ActivitySetupPage';
import ManageHomePage from '@/features/manage/ManageHomePage';
import { OutcomeReportSearch } from '@/features/outcomes/OutcomeReportSearch';
import OutcomesPage from '@/features/outcomes/OutcomesPage';
import { getDb, resetDb } from '@/mock/engine';
import { DEMO_PASSWORD } from '@/mock/handlers/auth';

function mount(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/manage" element={<ManageHomePage />} />
          <Route path="/manage/activities/:activityId/setup" element={<ActivitySetupPage />} />
          <Route path="/manage/activities/:activityId/outcomes" element={<OutcomesPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  resetDb();
  useSettings.setState({ source: 'mock', mockLatency: 0 });
  await useSession.getState().loginWithPassword('chenlan', DEMO_PASSWORD);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('从工作台查询两场成果，分别显示确认状态', async () => {
  const first = (await api.app.AppManagedActivitiesControllerDetail('act-05')).data.activity.title;
  const second = (await api.app.AppManagedActivitiesControllerDetail('act-06')).data.activity.title;
  mount('/manage');
  fireEvent.click(screen.getByRole('button', { name: '更多' }));
  fireEvent.click(await screen.findByText('跨活动查成果'));
  fireEvent.click(await screen.findByRole('checkbox', { name: first }));
  fireEvent.click(screen.getByRole('checkbox', { name: second }));
  fireEvent.click(screen.getByRole('button', { name: '查询成果（2）' }));
  expect(await screen.findByText(/已确认 · 第/)).toBeTruthy();
  expect(screen.getByText('未确认')).toBeTruthy();
});

it('所选活动不可访问时提示组织成果读取权限，不显示批查结果', async () => {
  const title = (await api.app.AppManagedActivitiesControllerDetail('act-05')).data.activity.title;
  vi.spyOn(api.app, 'AppManagedActivitiesControllerQueryOutcomeReports').mockRejectedValueOnce(
    new ApiError({ code: 20188, status: 404, message: '活动成果引用不存在或不可访问' }),
  );
  mount('/manage');
  fireEvent.click(screen.getByRole('button', { name: '更多' }));
  fireEvent.click(await screen.findByText('跨活动查成果'));
  fireEvent.click(await screen.findByRole('checkbox', { name: title }));
  fireEvent.click(screen.getByRole('button', { name: '查询成果（1）' }));
  expect((await screen.findByRole('alert')).textContent).toContain('管理员核对你的成果读取权限');
  expect(screen.queryByText('未确认')).toBeNull();
});

it('活动列表刷新后释放批查名额、清除旧结果且只提交仍可见的活动', async () => {
  const activities = Array.from({ length: 21 }, (_, index): AppManagedActivityListItemDto => ({
    activityId: 'synthetic-' + index,
    title: '合成活动 ' + index,
    statusCode: 'completed',
    startAt: '2026-12-01T01:00:00Z',
    endAt: '2026-12-01T02:00:00Z',
    relationship: 'owner',
    pendingRegistrations: 0,
    staleDraft: false,
  }));
  const query = vi.spyOn(api.app, 'AppManagedActivitiesControllerQueryOutcomeReports')
    .mockImplementation(async ({ activityIds }) => ({
      code: 0,
      message: 'ok',
      data: {
        items: [...activityIds,'hidden-extra-id'].map((activityId) => ({
          activityId,
          activityStatusCode: 'completed',
          metricRequirementCode: 'unconfigured',
          metricSelectionRevision: 0,
          formalStatus: 'not_confirmed',
          currentConfirmed: null,
        })),
      },
    }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrap = (items: AppManagedActivityListItemDto[]) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <OutcomeReportSearch activities={items} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(wrap(activities));
  fireEvent.click(screen.getByText('跨活动查成果'));
  screen.getAllByRole('checkbox').slice(0, 20).forEach((box) => fireEvent.click(box));
  const last = () => screen.getByRole<HTMLInputElement>('checkbox', { name: '合成活动 20' });
  expect(last().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '查询成果（20）' }));
  expect(await screen.findAllByText('未确认')).toHaveLength(20);
  expect(JSON.stringify(client.getQueriesData({}))).not.toContain('hidden-extra-id');

  view.rerender(wrap([activities[0], activities[20]]));
  expect(screen.queryByText('未确认')).toBeNull();
  expect(last().disabled).toBe(false);
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '合成活动 0' }).checked).toBe(true);
  expect(query).toHaveBeenCalledTimes(1);

  fireEvent.click(last());
  fireEvent.click(screen.getByRole('button', { name: '查询成果（2）' }));
  expect(await screen.findAllByText('未确认')).toHaveLength(2);
  expect(query).toHaveBeenCalledTimes(2);
  expect(query).toHaveBeenLastCalledWith({ activityIds: ['synthetic-0', 'synthetic-20'] });
});

it.each([
  ['AppManagedActivityMetricsControllerGet', '无权查看当前成果统计项目'],
  ['AppManagedActivityMetricsControllerMetricSetOptions', '无权查看可选统计项目'],
] as const)('统计项目读取被拒时说明权限问题，不让用户反复刷新（%s）', async (method, title) => {
  const read = vi.spyOn(api.app, method).mockRejectedValueOnce(
    new ApiError({ code: 20020, status: 403, message: '无权为该组织发起活动' }),
  );
  mount('/manage/activities/act-09/setup?tab=policy');
  const message = await screen.findByText(title);
  const notice = message.closest('[role="alert"]');
  if (!notice) throw new Error('没有显示权限提示');
  expect(notice.textContent).toContain('请联系管理员核对你所属的组织和权限');
  expect(notice.querySelector('button')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
});

it('可选指标临时加载失败时仍可重试，恢复后显示选项', async () => {
  const read = vi.spyOn(api.app, 'AppManagedActivityMetricsControllerMetricSetOptions').mockRejectedValueOnce(
    new ApiError({ code: 50000, status: 500, message: '服务暂时不可用' }),
  );
  mount('/manage/activities/act-09/setup?tab=policy');
  const notice = (await screen.findByText('服务暂时不可用，请稍后再试')).closest<HTMLElement>('[role="alert"]');
  if (!notice) throw new Error('没有显示加载失败提示');
  fireEvent.click(within(notice).getByRole('button', { name: '重新加载' }));
  expect(await screen.findByRole('option', { name: /训练成果统计项目/ })).toBeTruthy();
  expect(screen.queryByText('服务暂时不可用，请稍后再试')).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});

it('活动设置保存草稿指标集，重新打开读到选择；已发布不可修改', async () => {
  // The seeded initiator predates the current organization options gate.
  const initiator = getDb().members.find(({ id }) => id === 'm-01');
  if (!initiator) throw new Error('Missing synthetic initiator');
  initiator.organizationIds.push('org-water');
  const draft = mount('/manage/activities/act-07/setup');
  fireEvent.click(await screen.findByRole('button', { name: '规则' }));
  const select = await screen.findByLabelText('草稿成果统计项目');
  await screen.findByRole('option', { name: /训练成果统计项目/ });
  fireEvent.change(select, { target: { value: 'ms-02' } });
  fireEvent.click(screen.getByRole('button', { name: '保存成果统计项目' }));
  expect(await screen.findByText(/训练成果统计项目 · 第 1 版/)).toBeTruthy();
  draft.unmount();

  const reopened = mount('/manage/activities/act-07/setup');
  fireEvent.click(await screen.findByRole('button', { name: '规则' }));
  expect(await screen.findByText(/训练成果统计项目 · 第 1 版/)).toBeTruthy();
  reopened.unmount();

  mount('/manage/activities/act-01/setup');
  fireEvent.click(await screen.findByRole('button', { name: '规则' }));
  expect(await screen.findByText(/仅可修改未处于发布审核中的自有草稿/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '保存成果统计项目' })).toBeNull();
});

it('未选择指标的草稿不能说成无需填报', async () => {
  mount('/manage/activities/act-07/outcomes');
  expect(await screen.findByText('未配置统计项目')).toBeTruthy();
  expect(screen.queryByText('本活动不要求填报成果统计项目。')).toBeNull();
  expect(screen.getByText('还未选择是否填报成果。请在活动设置中选择。')).toBeTruthy();
  expect(screen.queryByText('可否继续录入')).toBeNull();
  expect(screen.queryByRole('button', { name: '录入草稿' })).toBeNull();
  expect(screen.getByRole('link', { name: '打开活动设置' }).getAttribute('href')).toBe('/manage/activities/act-07/setup?tab=policy');
});

it('明确无需填报是有效选择，不表示可以继续录入', async () => {
  mount('/manage/activities/act-01/outcomes');
  expect(await screen.findByText('本活动不要求填报成果统计项目。')).toBeTruthy();
  expect(screen.queryByText('可否继续录入')).toBeNull();
  expect(screen.queryByRole('button', { name: '录入草稿' })).toBeNull();
});

it('必须填报且目录可选，读取录入条件被拒时不能说可以录入', async () => {
  const saved = await api.app.AppManagedActivityMetricsControllerGet('act-05');
  expect(saved.data.selectable).toBe(true);
  vi.spyOn(api.app, 'AppManagedActivityOutcomesControllerEntryContext').mockRejectedValue(new ApiError({ code: 30100, status: 403, message: '无权录入' }));
  mount('/manage/activities/act-05/outcomes');
  expect(await screen.findByText('可否继续录入')).toBeTruthy();
  expect((await screen.findByText('暂不可用')).parentElement?.textContent).toContain('可否继续录入');
  expect(screen.queryByRole('button', { name: '录入草稿' })).toBeNull();
});

it('按业务名称计算系统候选，重开页面后从版本列表读取', async () => {
  const path = '/manage/activities/act-05/outcomes';
  const first = mount(path);
  const selectCount = () => screen.findByRole('checkbox', { name: /实际参与人数/ });
  fireEvent.click(await selectCount());
  fireEvent.click(screen.getByRole('button', { name: '计算并保存试算结果' }));
  expect(await screen.findByText(/实际参与人数：/)).toBeTruthy();
  first.unmount();

  mount(path);
  const candidates = (await screen.findByText('系统试算结果')).closest('section');
  if (!candidates) throw new Error('Missing candidate section');
  fireEvent.click(await within(candidates).findByRole('button', { name: /第 1 版/ }));
  expect(await within(candidates).findByText('有效')).toBeTruthy();
});

it('目录和候选详情沿用活动责任权限，未配置时区分原因', async () => {
  const directory = (id: string) => api.app.AppManagedActivityMetricCandidatesControllerList(id);
  await expect(directory('act-07')).resolves.toMatchObject({ data: { calculationStatus: 'unconfigured' } });
  await expect(directory('act-01')).resolves.toMatchObject({ data: { calculationStatus: 'not_required' } });
  const { data } = await directory('act-05');
  expect(data.calculationStatus).toBe('ready');
  expect(data.rules.map(({ name }) => name)).toContain('实际参与人数');
  await useSession.getState().loginWithPassword('linhai', DEMO_PASSWORD);
  await expect(directory('act-05')).rejects.toMatchObject({ code: 20188 });
  await expect(
    api.app.AppManagedActivityMetricCandidatesControllerGet('act-05', 'unknown'),
  ).rejects.toMatchObject({ code: 20188 });
});

it('计算遇到版本冲突时重新读取，不自动提交，下一次使用当前修订', async () => {
  const activityId = 'act-05';
  mount('/manage/activities/act-05/outcomes');
  fireEvent.click(await screen.findByRole('checkbox', { name: /实际参与人数/ }));
  const { data } = await api.app.AppManagedActivityMetricCandidatesControllerList(activityId);
  if (!data.metricSetVersionId || !data.metricSetDefinitionHash) throw new Error('Missing configured set');
  await api.app.AppManagedActivityMetricCandidatesControllerCalculate(activityId, {
    schemaVersion: 1,
    operationKey: 'concurrent-synthetic-operator',
    expectedCandidateRevision: data.latestCandidateRevision,
    expectedOutcomeRevision: data.latestOutcomeRevision,
    metricSetVersionId: data.metricSetVersionId,
    metricSetDefinitionHash: data.metricSetDefinitionHash,
    bindingIds: [data.rules[0].bindingId],
  });

  fireEvent.click(screen.getByRole('button', { name: '计算并保存试算结果' }));
  await screen.findByRole('button', { name: /第 1 版 ·/ });
  expect(getDb().outcomes[activityId].candidates).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: '计算并保存试算结果' }));
  expect(await screen.findByRole('button', { name: /第 2 版 ·/ })).toBeTruthy();
  expect(getDb().outcomes[activityId].candidates).toHaveLength(2);
});


it.each([false, undefined])('保留正式成果读取，缺少更正许可时不给更正入口（%s）', async (permission) => {
  const original = await api.app.AppManagedActivitiesControllerGetOutcomeReport('act-06');
  expect(original.data.currentConfirmed?.revision).toBe(2);
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetOutcomeReport').mockResolvedValue({
    ...original,
    data: { ...original.data, actions: permission === undefined ? undefined : { canCorrect: permission, canConfirm: true } },
  });
  mount('/manage/activities/act-06/outcomes');
  expect(await screen.findByText(permission === false ? /当前无法更正正式成果/ : /暂时无法核实本活动的成果更正权限/)).toBeTruthy();
  expect(screen.getByText('正式成果')).toBeTruthy();
  expect(screen.getByText('可否更正成果').parentElement?.textContent).toContain('暂不可用');
  expect(screen.queryByText('可否继续录入')).toBeNull();
  expect(screen.queryByRole('button', { name: '发起更正' })).toBeNull();
});

it('成果更正与确认分别取服务端许可，有权可以打开带旧证据的更正编辑', async () => {
  const original = await api.app.AppManagedActivitiesControllerGetOutcomeReport('act-06');
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetOutcomeReport').mockResolvedValue({
    ...original,
    data: { ...original.data, actions: { canCorrect: true, canConfirm: false } },
  });
  mount('/manage/activities/act-06/outcomes');
  fireEvent.click(await screen.findByRole('button', {name: '发起更正'}));
  const sheet = await screen.findByRole('dialog', {name: '修改更正'});
  expect(within(sheet).getByRole('button', {name: '保存更正草稿'})).toBeTruthy();
  expect(within(sheet).getAllByText(/证据 [12] 份/).length).toBeGreaterThan(0);
  expect(within(sheet).getAllByRole('button', {name:/^添加.+证据图片$/}).length).toBeGreaterThan(0);
  expect(screen.queryByRole('button', {name: '确认更正'})).toBeNull();
});

it.each(['completed','terminated'] as const)('现场结束 %s，仍可为重录的每个统计项目补活动证据', async (activityStatusCode) => {
  const original = await api.app.AppManagedActivitiesControllerGetOutcomeReport('act-05');
  vi.spyOn(api.app, 'AppManagedActivitiesControllerGetOutcomeReport').mockResolvedValue({
    ...original,
    data: { ...original.data, activityStatusCode },
  });
  mount('/manage/activities/act-05/outcomes');
  const edit = await screen.findByRole('button', { name:'重新录入' });
  await waitFor(() => expect(edit.hasAttribute('disabled')).toBe(false));
  fireEvent.click(edit);
  const sheet = await screen.findByRole('dialog', { name:'重新录入' });
  const counts = within(sheet).getAllByText(/^证据 .* 份$/);
  expect(counts.length).toBeGreaterThan(0);
  expect(within(sheet).getAllByRole('button', { name:/^添加.+证据图片$/ })).toHaveLength(counts.length);
});
