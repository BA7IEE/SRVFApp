import { QualificationNotice } from '@/features/activities/components/QualificationNotice';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import { manageKeys } from '@/features/manage/api';
import ManagedActivityPage from '@/features/manage/ManagedActivityPage';
import { resetDb } from '@/mock/engine';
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

const draft = 'act-07';

function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/manage/activities/' + draft]}>
        <Link to="/manage/activities/act-02">换活动</Link>
        <Link to={'/manage/activities/' + draft}>回到草稿</Link>
        <Routes>
          <Route path="/manage/activities/:activityId" element={<ManagedActivityPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

function watchReads() {
  return {
    list: vi.spyOn(api.app, 'AppManagedActivityRegistrationsControllerList'),
    ending: vi.spyOn(api.app, 'AppManagedActivitiesControllerGetEndingWorkbench'),
  };
}

async function fixture() {
  const original = await api.app.AppManagedActivitiesControllerDetail(draft);
  const scope = (canReadRegistrations: boolean, canReadEndingWorkbench: boolean) => ({
    ...original,
    data: { ...original.data, canReadRegistrations, canReadEndingWorkbench },
  });
  return { scope, reads: watchReads(), detail: vi.spyOn(api.app, 'AppManagedActivitiesControllerDetail') };
}

it.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true],
])('草稿按本活动分别读取报名 %s、收尾 %s', async (registrations, workbench) => {
  const { scope, detail, reads } = await fixture();
  detail.mockResolvedValue(scope(registrations, workbench));
  // 同一份草稿，模拟后台分别允许两类读取。
  reads.list.mockResolvedValue({
    code: 0,
    message: 'ok',
    data: { items: [], page: 1, pageSize: 1, total: 13 },
  });
  const { client } = mount();
  await screen.findByText('基本信息');
  if (workbench) await screen.findByText('活动成果');
  if (registrations) await screen.findByText('已通过报名');
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(reads.list).toHaveBeenCalledTimes(registrations ? 2 : 0);
  if (registrations) {
    expect(reads.list).toHaveBeenCalledWith(draft, { page: 1, pageSize: 1, statusCode: undefined });
    expect(reads.list).toHaveBeenCalledWith(draft, { page: 1, pageSize: 1, statusCode: 'pass' });
    expect(await screen.findAllByText('13')).toHaveLength(2);
  }
  expect(reads.ending).toHaveBeenCalledTimes(workbench ? 1 : 0);
  expect(!!screen.queryByText('已通过报名')).toBe(registrations);
  expect(!!screen.queryByText('报名数')).toBe(registrations);
  expect(!!screen.queryByText('活动成果')).toBe(workbench);
  expect(screen.queryByText('重新加载')).toBeNull();
});

it('活动详情立即返回且仍有权时，刷新后读回新报名数和收尾信息', async () => {
  const { scope, detail, reads } = await fixture();
  detail.mockResolvedValue(scope(true, true));
  let total = 321;
  reads.list.mockImplementation(async () => ({
    code: 0,
    message: 'ok',
    data: { items: [], page: 1, pageSize: 1, total },
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  mount(client);
  expect(await screen.findAllByText('321')).toHaveLength(2);
  await screen.findByText('活动成果');
  total = 322;
  await act(async () => {
    await client.invalidateQueries({ queryKey: manageKeys.all });
  });
  expect(await screen.findAllByText('322')).toHaveLength(2);
  expect(screen.queryByText('321')).toBeNull();
  expect(detail).toHaveBeenCalledTimes(2);
  expect(reads.list).toHaveBeenCalledTimes(4);
  expect(reads.ending).toHaveBeenCalledTimes(2);
});

it('刷新等待期间不沿用旧权限，详情到达后只读取仍允许的报名数', async () => {
  const { scope, detail, reads } = await fixture();
  detail.mockResolvedValueOnce(scope(true, true));
  const { client } = mount();
  await screen.findByText('活动成果');
  await waitFor(() => expect(client.isFetching()).toBe(0));
  reads.list.mockClear();
  reads.ending.mockClear();
  let finish!: () => void;
  detail.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(scope(true, false));
      }),
  );
  let refreshed!: Promise<void>;
  await act(async () => {
    refreshed = client.invalidateQueries({ queryKey: manageKeys.all });
  });
  await waitFor(() => expect(screen.queryByText('活动成果')).toBeNull());
  expect(reads.ending).not.toHaveBeenCalled();
  expect(reads.list).not.toHaveBeenCalled();
  await act(async () => {
    finish();
    await refreshed;
  });
  await waitFor(() => expect(reads.list).toHaveBeenCalledTimes(2));
  expect(reads.ending).not.toHaveBeenCalled();
  expect(screen.queryByText('活动成果')).toBeNull();
});

it('发起人没有收尾读取权时，满足闲置条件的草稿仍可进入归档确认', async () => {
  const { scope, detail, reads } = await fixture();
  const row = scope(false, false);
  row.data.staleDraft = true;
  detail.mockResolvedValue(row);
  mount();
  fireEvent.click(await screen.findByRole('button', { name: '归档' }));
  expect(await screen.findByRole('dialog')).toBeVisible();
  expect(reads.ending).not.toHaveBeenCalled();
  expect(reads.list).not.toHaveBeenCalled();
});

it('旧响应缺少许可时不探测两个接口，仍能使用草稿', async () => {
  const { scope, detail, reads } = await fixture();
  const old = scope(true, true);
  Reflect.deleteProperty(old.data, 'canReadRegistrations');
  Reflect.deleteProperty(old.data, 'canReadEndingWorkbench');
  detail.mockResolvedValue(old);
  const { client } = mount();
  await screen.findByText('基本信息');
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(reads.list).not.toHaveBeenCalled();
  expect(reads.ending).not.toHaveBeenCalled();
  expect(screen.queryByText('重新加载')).toBeNull();
});

it('同一标签内切换活动再回到缓存中的草稿，重新确认许可并显示仍可读的收尾', async () => {
  const { scope, detail, reads } = await fixture();
  // 另一场响应也包含自己的活动编号。三次导航共用同一个页面组件。
  const other = scope(false, false);
  other.data = { ...other.data, activity: { ...other.data.activity, id: 'act-02' } };
  detail
    .mockResolvedValueOnce(scope(false, true))
    .mockResolvedValueOnce(other)
    .mockResolvedValueOnce(scope(false, true));
  mount(new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }));
  await screen.findByText('活动成果');
  fireEvent.click(screen.getByText('换活动'));
  await waitFor(() => expect(detail).toHaveBeenCalledWith('act-02'));
  await waitFor(() => expect(screen.queryByText('活动成果')).toBeNull());
  fireEvent.click(screen.getByText('回到草稿'));
  await waitFor(() => expect(detail).toHaveBeenCalledTimes(3));
  await screen.findByText('活动成果');
  expect(reads.ending).toHaveBeenCalledTimes(2);
  expect(reads.list).not.toHaveBeenCalled();
});

it('缓存里仍有旧授权，重新进页先等本次详情，拒绝后不显示旧数、不发送请求', async () => {
  const { scope, detail, reads } = await fixture();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  client.setQueryData(manageKeys.detail(draft), scope(true, true).data);
  client.setQueryData([...manageKeys.registrationCount(draft, 'pass'), 1], 321);
  let finish!: () => void;
  detail.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(scope(false, false));
      }),
  );
  mount(client);
  await waitFor(() => expect(detail).toHaveBeenCalledOnce());
  expect(screen.queryByText('321')).toBeNull();
  expect(reads.list).not.toHaveBeenCalled();
  expect(reads.ending).not.toHaveBeenCalled();
  await act(async () => finish());
  await waitFor(() => expect(client.isFetching()).toBe(0));
  expect(reads.list).not.toHaveBeenCalled();
  expect(reads.ending).not.toHaveBeenCalled();
  expect(screen.queryByText('321')).toBeNull();
});

it('刷新活动时重新判权，不和新详情并发读取旧范围', async () => {
  const { scope, detail, reads } = await fixture();
  detail.mockResolvedValueOnce(scope(true, true)).mockResolvedValue(scope(false, false));
  const { client } = mount();
  await screen.findByText('活动成果');
  await waitFor(() => expect(client.isFetching()).toBe(0));
  reads.list.mockClear();
  reads.ending.mockClear();
  await act(async () => {
    await client.invalidateQueries({ queryKey: manageKeys.all });
  });
  await waitFor(() => expect(screen.queryByText('活动成果')).toBeNull());
  expect(detail).toHaveBeenCalledTimes(2);
  expect(reads.list).not.toHaveBeenCalled();
  expect(reads.ending).not.toHaveBeenCalled();
});

it.each([
  [403, 30100],
  [404, 20188],
])('权限临时失效 HTTP %i 不显示重新加载', async (status, code) => {
  const { scope, detail, reads } = await fixture();
  detail.mockResolvedValue(scope(true, true));
  const denied = new ApiError({ status, code, message: '无权访问' });
  reads.ending.mockRejectedValue(denied);
  reads.list.mockRejectedValue(denied);
  const { client } = mount();
  await screen.findByText('基本信息');
  await waitFor(() => expect(reads.ending).toHaveBeenCalledOnce());
  await waitFor(() => expect(client.isFetching()).toBe(0));
  await waitFor(() => expect(screen.queryByText('活动成果')).toBeNull());
  expect(screen.queryByText('重新加载')).toBeNull();
  expect(screen.queryByText('已通过报名')).toBeNull();
});

it('有权读取时，服务临时失败仍能手动重试', async () => {
  const { scope, detail, reads } = await fixture();
  detail.mockResolvedValue(scope(false, true));
  reads.ending.mockRejectedValueOnce(new ApiError({ status: 503, code: 50000, message: '服务暂不可用' }));
  mount();
  fireEvent.click(await screen.findByText('重新加载'));
  await screen.findByText('活动成果');
  expect(reads.ending).toHaveBeenCalledTimes(2);
  expect(reads.list).not.toHaveBeenCalled();
});

it('先到先得可直接修改资格，日常和其他工具指向当前活动，草稿不展示收尾，其他工具默认不展开', async () => {
  const { scope, detail } = await fixture();
  const item = scope(true, true);
  detail.mockResolvedValue({
    ...item,
    data: { ...item.data, activity: { ...item.data.activity, allocationModeCode: 'first_come' } },
  } as never);
  mount();
  const base = '/manage/activities/' + draft;
  const tools = await screen.findByText('场次、报名与草稿操作');
  expect(tools.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(tools);
  const section = within(await screen.findByRole('region', { name: '活动管理' }));
  expect(section.queryByText('日常常用')).toBeNull();
  expect(tools).toBeVisible();
  expect(section.queryByRole('link', { name: '现场签到' })).toBeNull();
  for (const [name, path] of [
    ['报名与审核', 'registrations'],

    ['活动设置', 'setup'],
  ]) {
    expect(section.getByRole('link', { name })).toHaveAttribute('href', base + '/' + path);
  }
  expect(screen.queryByRole('region', {name:'活动收尾'})).toBeNull();
  expect(document.querySelector(`a[href="${base}/settlement"]`)).toBeNull();
  const toggle = section.getByText('其他工具（非必填）');
  expect(toggle.closest('details')).not.toHaveAttribute('open');
  fireEvent.click(toggle);
  for (const [name, path] of [
    ['访客与邀请', 'guests'],
    ['分配', 'allocation'],
    ['分类时长明细', 'time-settlement'],
    ['时长与贡献分更正', 'time-corrections'],
    ['活动成果', 'outcomes'],
  ]) {
    expect(section.getByRole('link', { name })).toHaveAttribute('href', base + '/' + path);
  }
  expect(screen.getByRole('link', { name: '编辑资格条件' })).toHaveAttribute(
    'href',
    base + '/setup?tab=rules',
  );
});

it.each([
  ['open_apply', false, '关闭'],
  ['paused', true, '开放'],
] as const)(
  '只负责考勤的协办看现场签到提示，保留实际自主报名开关 %s / %s',
  async (registrationModeCode, isPublicRegistration, expected) => {
    const { scope, detail, reads } = await fixture();
    const item = scope(false, false);
    vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerList').mockResolvedValue({
      code: 0,
      data: { owner: null, collaborators: [] },
      message: 'ok',
    } as never);
    detail.mockResolvedValue({
      ...item,
      data: {
        ...item.data,
        initiator: { id: 'another-member' },
        owner: { id: 'another-owner' },
        myResponsibility: {
          responsibilityType: 'collaborator',
          canManageAttendance: true,
          canManageRegistrations: false,
        },
        activity: { ...item.data.activity, statusCode: 'published', registrationModeCode, isPublicRegistration },
      },
    } as never);
    mount();
    expect(await screen.findByText(/请在「现场签到」选择场次/)).toBeVisible();
    expect(screen.getByText('自主报名').parentElement).toHaveTextContent(expected);
    expect(screen.getByText(/请在「现场签到」选择场次/)).toHaveTextContent('具体地点请向活动负责人确认');
    expect(screen.queryByRole('link', { name: '活动设置' })).toBeNull();
    expect(screen.getByRole('link', { name: '现场签到' })).toHaveAttribute(
      'href',
      '/manage/activities/' + draft + '/onsite',
    );
    expect(reads.list).not.toHaveBeenCalled();
  },
);

it('有提醒也有未通过条件时，缺少文案的必备条件仍有独立原因', () => {
  render(
    <QualificationNotice
      qualification={{
        resultCode: 'fail',
        unmetRules: [
          { ruleId: '1', enforcementCode: 'block', resultCode: 'fail', message: null, warnScore: null },
          {
            ruleId: '2',
            enforcementCode: 'warn',
            resultCode: 'warn',
            message: '队员等级与建议不符。',
            warnScore: 1,
          },
        ],
      }}
    />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('你未满足一项必备条件');
  expect(screen.getByRole('alert')).not.toHaveTextContent('队员等级与建议不符');
  expect(screen.getByText('报名资格提示')).toBeVisible();
  expect(screen.getByText('队员等级与建议不符。')).toBeVisible();
});

it('只读报名的协办可查看名单，人员只返回标识时不展示内部字段', async () => {
  const { scope, detail, reads } = await fixture();
  const record = scope(true, false);
  reads.list.mockResolvedValue({
    code: 0,
    message: 'ok',
    data: { items: [], page: 1, pageSize: 1, total: 2 },
  });
  vi.spyOn(api.app, 'AppManagedActivityResponsibilitiesControllerList').mockResolvedValue({
    code: 0,
    message: 'ok',
    data: { owner: null, collaborators: [] },
  } as never);
  detail.mockResolvedValue({
    ...record,
    data: {
      ...record.data,
      activity: { ...record.data.activity, statusCode: 'published', startAt: '2099-01-01T01:00:00Z', endAt: '2099-01-01T06:00:00Z' },
      counts: { ...record.data.counts, pendingRegistrations: 2 },
      initiator: { id: 'private-member' },
      owner: { id: 'private-member' },
      myResponsibility: { responsibilityType: 'collaborator', canManageAttendance: true, canManageRegistrations: false },
    },
  } as never);
  const { client } = mount();
  await screen.findByText('基本信息');
  await waitFor(() => expect(client.isFetching()).toBe(0));
  const links = within(screen.getByRole('region', { name: '活动管理' }));
  expect(document.body).not.toHaveTextContent(/undefined|private-member/);
  expect(links.getByRole('link', { name: /查看报名/ }).getAttribute('href')).toContain('/registrations');
  expect(links.queryByText(/处理待审报名|报名与审核|审核报名/)).toBeNull();
  expect(reads.list).toHaveBeenCalledTimes(2);
});

it('只有发起人身份时说明如何分工，不展示报名和考勤入口', async () => {
  const { scope, detail, reads } = await fixture();
  const item = scope(false, false);
  detail.mockResolvedValue({
    ...item,
    data: {
      ...item.data,
      owner: { id: 'another-owner' },
      myResponsibility: null,
      activity: { ...item.data.activity, statusCode: 'published' },
    },
  } as never);
  mount();
  expect(await screen.findByText(/报名和考勤由负责人或对应协办办理/)).toBeVisible();
  const tools = await screen.findByRole('region', { name: '活动管理' });
  expect(tools.querySelector('a[href*="/registrations"],a[href*="/onsite"]')).toBeNull();
  expect(reads.list).not.toHaveBeenCalled();
  expect(reads.ending).not.toHaveBeenCalled();
});
