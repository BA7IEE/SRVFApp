import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import GroupRosterPage from '@/features/me/GroupRosterPage';

const calls = vi.hoisted(() => ({
  options: vi.fn(),
  list: vi.fn(),
  contact: vi.fn(),
  supervised: vi.fn(),
  members: vi.fn(),
  supervisedContact: vi.fn(),
}));
vi.mock('@/api/client', () => ({
  api: {
    app: {
      AppGroupRosterControllerOptions: calls.options,
      AppGroupRosterControllerList: calls.list,
      AppGroupRosterControllerContact: calls.contact,
      AppSupervisedRosterControllerOptions: calls.supervised,
      AppSupervisedRosterControllerList: calls.members,
      AppSupervisedRosterControllerContact: calls.supervisedContact,
    },
  },
}));
vi.mock('@/auth/session', () => ({
  useSession: { subscribe: () => () => undefined },
  useMe: () => ({ userId: 'me', memberId: 'member', canUseApp: true }),
}));

const source = useSettings.getState().source;
const choices = [
  { groupId: 'a', departmentName: '山地部', groupName: '通信组' },
  { groupId: 'b', departmentName: '水域部', groupName: '通信组' },
];
const page = (name: string, memberNo: string, total = 1) => ({
  data: {
    page: 1,
    pageSize: 10,
    total,
    items: [{ realName: name, memberNo, gradeLabel: '一级', departmentName: '水域部', groupName: '通信组' }],
  },
});
function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GroupRosterPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}
beforeEach(() => {
  useSettings.setState({ source: 'real' });
  calls.options.mockResolvedValue({ data: choices });
  calls.supervised.mockResolvedValue({ data: [] });
  calls.contact.mockResolvedValue({ data: { mobile: '00000000001' } });
  calls.supervisedContact.mockResolvedValue({ data: { mobile: null } });
  calls.members.mockResolvedValue(page('合成丙', '0003'));
  calls.list.mockResolvedValue(page('合成甲', '0001', 11));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  useSettings.setState({ source });
});

it('按组织标识切同名组，首屏和搜索只要求五项业务资料，保留完整编号', async () => {
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  expect(calls.list).toHaveBeenCalledWith('a', { page: 1, pageSize: 10 });
  expect(screen.getByText('0001')).toBeVisible();
  expect(screen.getByText('水域部')).toBeVisible();
  expect(document.body.textContent).not.toMatch(/导出|编辑|00000000001|详情|审批|任命/);
  expect(calls.contact).not.toHaveBeenCalled();
  expect(calls.supervisedContact).not.toHaveBeenCalled();
  // 没有「查询」按钮：输入停顿后自己查。
  expect(screen.queryByRole('button', { name: '查询' })).toBeNull();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '  0001 ' } });
  await waitFor(() =>
    expect(calls.list).toHaveBeenLastCalledWith('a', { page: 1, pageSize: 10, keyword: '0001' }),
  );
  calls.list.mockResolvedValueOnce(page('合成乙', '0002'));
  fireEvent.change(screen.getByLabelText('切换小组'), { target: { value: 'group:b' } });
  expect(await screen.findByText('合成乙')).toBeVisible();
  expect(calls.list).toHaveBeenLastCalledWith('b', { page: 1, pageSize: 10 });
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(screen.queryByText('合成甲')).toBeNull();
});

it('即输即查：连续输入只在停手后查一次，回车立即查，清除后回到全部', async () => {
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  const box = screen.getByRole('searchbox');
  fireEvent.change(box, { target: { value: '合' } });
  fireEvent.change(box, { target: { value: '合成' } });
  fireEvent.change(box, { target: { value: '合成甲' } });
  expect(calls.list).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(calls.list).toHaveBeenCalledTimes(2));
  expect(calls.list).toHaveBeenLastCalledWith('a', { page: 1, pageSize: 10, keyword: '合成甲' });

  fireEvent.change(box, { target: { value: '0001' } });
  fireEvent.submit(box.closest('form')!);
  await waitFor(() =>
    expect(calls.list).toHaveBeenLastCalledWith('a', { page: 1, pageSize: 10, keyword: '0001' }),
  );

  fireEvent.click(screen.getByRole('button', { name: '清除搜索' }));
  await waitFor(() => expect(calls.list).toHaveBeenLastCalledWith('a', { page: 1, pageSize: 10 }));
  expect(box).toHaveValue('');
});

it('翻页失权时不再渲染先前成员、组名和总数，刷新重新核对选项', async () => {
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  calls.list.mockRejectedValueOnce(new ApiError({ code: 30100, status: 403, message: '无权' }));
  fireEvent.click(screen.getByRole('button', { name: '加载更多' }));
  expect(await screen.findByText('当前小组已不可查看')).toBeVisible();
  expect(calls.list).toHaveBeenLastCalledWith('a', { page: 2, pageSize: 10 });
  expect(document.body.textContent).not.toMatch(/合成甲|在组成员|通信组/);
  calls.options.mockResolvedValueOnce({ data: [] });
  fireEvent.click(screen.getByRole('button', { name: '刷新名册' }));
  expect(await screen.findByText('暂无可查看的名册')).toBeVisible();
  expect(calls.list).toHaveBeenCalledTimes(2);
});

it('页面隐藏后再返回，离开期间迟到的旧请求不能使名册重新显示', async () => {
  let complete!: (value: ReturnType<typeof page>) => void;
  calls.list.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  show();
  await waitFor(() => expect(calls.list).toHaveBeenCalledTimes(1));
  fireEvent(window, new Event('pagehide'));
  calls.options.mockResolvedValueOnce({ data: [] });
  fireEvent(window, new Event('pageshow'));
  expect(await screen.findByText('暂无可查看的名册')).toBeVisible();
  await act(async () => {
    complete(page('旧姓名', '0009'));
  });
  expect(document.body.textContent).not.toMatch(/旧姓名|通信组/);
});

it('同部门下同名子组选项可区分，只有已授权组织出现在选项里', async () => {
  calls.options.mockResolvedValueOnce({ data: [choices[0], { ...choices[0], groupId: 'c' }] });
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
    '山地部 · 通信组（1）',
    '山地部 · 通信组（2）',
  ]);
});
it('无组或演示模式不会读取任何组员数据', async () => {
  useSettings.setState({ source: 'mock' });
  show();
  expect(await screen.findByText('暂无可查看的名册')).toBeVisible();
  expect(calls.options).not.toHaveBeenCalled();
  expect(calls.supervised).not.toHaveBeenCalled();
  expect(calls.list).not.toHaveBeenCalled();
});

const department = { organizationId: 'a', organizationName: '山地部', includeDescendants: true };
const reveal = () => fireEvent.click(screen.getAllByRole('button', { name: '查看电话' })[0]);

it('只有分管也能按授权范围读取，含下级和仅本级分开，不把分管组织当小组', async () => {
  calls.options.mockResolvedValue({ data: [] });
  calls.supervised.mockResolvedValue({
    data: [department, { ...department, organizationId: 'b', includeDescendants: false }],
  });
  show();
  expect(await screen.findByText('合成丙')).toBeVisible();
  expect(screen.getByRole('heading', { name: '分管名册' })).toBeVisible();
  expect(screen.getAllByRole('option').map((item) => item.textContent)).toEqual([
    '分管 · 山地部（含下级）',
    '分管 · 山地部（仅本级）',
  ]);
  expect(calls.members).toHaveBeenCalledWith('a', { page: 1, pageSize: 10 });
  expect(calls.supervisedContact).not.toHaveBeenCalled();
  reveal();
  expect(await screen.findByText('未登记联系电话')).toBeVisible();
  expect(calls.supervisedContact).toHaveBeenCalledWith('a', { memberNo: '0003' });
  fireEvent.change(screen.getByLabelText('切换名册范围'), { target: { value: 'supervised:b' } });
  expect(screen.queryByText('未登记联系电话')).toBeNull();
  await waitFor(() => expect(calls.members).toHaveBeenLastCalledWith('b', { page: 1, pageSize: 10 }));
  expect(calls.list).not.toHaveBeenCalled();
  expect(calls.contact).not.toHaveBeenCalled();
});

it('旧服务未提供分管接口仍能显示本组名单，不尝试查看电话', async () => {
  calls.supervised.mockRejectedValue(new ApiError({ status: 404, code: 40400, message: '不存在' }));
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  expect(screen.queryByText('查看电话')).toBeNull();
  expect(calls.contact).not.toHaveBeenCalled();
});

it('同一组织标识按本组与分管隔离，切换后丢弃慢响应，再切回来也不会恢复', async () => {
  calls.supervised.mockResolvedValue({ data: [department] });
  const slow = Promise.withResolvers<{ data: { mobile: string } }>();
  calls.contact.mockReturnValueOnce(slow.promise);
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  expect(screen.getByRole('option', { name: '本组 · 山地部 · 通信组' })).toBeInTheDocument();
  reveal();
  const scope = screen.getByLabelText('切换名册范围');
  fireEvent.change(scope, { target: { value: 'supervised:a' } });
  expect(await screen.findByText('合成丙')).toBeVisible();
  await act(async () => slow.resolve({ data: { mobile: '00000000001' } }));
  fireEvent.change(screen.getByLabelText('切换名册范围'), { target: { value: 'group:a' } });
  expect(await screen.findByText('合成甲')).toBeVisible();
  expect(screen.queryByText('00000000001')).toBeNull();
  expect(calls.contact).toHaveBeenCalledTimes(1);
});

it('每次只查看一人，点按、收起和再次查看均不写入查询与变更缓存', async () => {
  const client = show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  reveal();
  expect(await screen.findByText('00000000001')).toBeVisible();
  expect(calls.contact).toHaveBeenCalledWith('a', { memberNo: '0001' });
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((q) => [q.queryKey, q.state]),
    ),
  ).not.toContain('00000000001');
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
  fireEvent.click(screen.getByText('收起电话'));
  expect(screen.queryByText('00000000001')).toBeNull();
  calls.contact.mockResolvedValueOnce({ data: { mobile: null } });
  reveal();
  expect(await screen.findByText('未登记联系电话')).toBeVisible();
  expect(calls.contact).toHaveBeenCalledTimes(2);
});

it('切换人员立即丢弃旧响应，同一人的重复点击只发一次请求', async () => {
  const result = page('合成甲', '0001', 2);
  result.data.items.push(page('合成乙', '0002').data.items[0]);
  calls.list.mockResolvedValue(result);
  const slow = Promise.withResolvers<{ data: { mobile: string } }>();
  calls.contact.mockReturnValueOnce(slow.promise);
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  const [first, second] = screen.getAllByRole('button', { name: '查看电话' });
  fireEvent.click(first);
  fireEvent.click(first);
  expect(calls.contact).toHaveBeenCalledTimes(1);
  fireEvent.click(second);
  expect(await screen.findByText('00000000001')).toBeVisible();
  expect(calls.contact).toHaveBeenLastCalledWith('a', { memberNo: '0002' });
  await act(async () => slow.resolve({ data: { mobile: '00000000009' } }));
  expect(screen.queryByText('00000000009')).toBeNull();
  expect(screen.getByText('00000000001')).toBeVisible();
  calls.contact.mockResolvedValueOnce({ data: { mobile: null } });
  fireEvent.click(first);
  expect(screen.queryByText('00000000001')).toBeNull();
  expect(await screen.findByText('未登记联系电话')).toBeVisible();
});

it.each([401, 403])('读取电话收到 %i 后撤下成员及旧范围，重新加载要核对权限', async (status) => {
  calls.contact.mockRejectedValueOnce(
    new ApiError({ status, code: status === 403 ? 30100 : 40100, message: '00000000009' }),
  );
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  reveal();
  expect(await screen.findByText('暂时无法查看该队员的电话')).toBeVisible();
  expect(document.body.textContent).not.toMatch(/合成甲|在组成员|通信组|00000000009/);
  calls.options.mockResolvedValueOnce({ data: [] });
  fireEvent.click(screen.getByText('重新加载'));
  expect(await screen.findByText('暂无可查看的名册')).toBeVisible();
  expect(calls.contact).toHaveBeenCalledTimes(1);
});

it.each([429, 500])('读取电话收到 %i 不回显原始错误，保留合法五字段名册且不自动重试', async (status) => {
  calls.contact.mockRejectedValueOnce(
    new ApiError({ status, code: status * 100, message: '00000000009', data: { mobile: '00000000001' } }),
  );
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  reveal();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    status === 429 ? '查看次数较多' : '暂时无法读取',
  );
  expect(screen.getByText('合成甲')).toBeVisible();
  expect(document.body.textContent).not.toMatch(/00000000009|00000000001/);
  expect(calls.contact).toHaveBeenCalledTimes(1);
});

it.each([
  'blur',
  'pagehide',
  'popstate',
  'hashchange',
  'visibilitychange',
  'storage',
  'search',
  'loadMore',
  'refresh',
])('离开、切换或查询时立即收起，事件 %s', async (event) => {
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  reveal();
  expect(await screen.findByText('00000000001')).toBeVisible();
  if (event === 'storage') fireEvent(window, new StorageEvent(event, { key: 'srvf.auth.token-generation' }));
  else if (event === 'search') fireEvent.change(screen.getByRole('searchbox'), { target: { value: '合' } });
  else if (event === 'loadMore') {
    calls.list.mockResolvedValueOnce(page('第二页', '0002', 2));
    fireEvent.click(screen.getByText('加载更多'));
  } else if (event === 'refresh') fireEvent.click(screen.getByLabelText('刷新名册'));
  else fireEvent(event === 'visibilitychange' ? document : window, new Event(event));
  expect(screen.queryByText('00000000001')).toBeNull();
});

it('到期自动隐藏且不重新读取，即便慢响应到达也不再展示', async () => {
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  vi.useFakeTimers();
  await act(async () => {
    reveal();
  });
  expect(screen.getByText('00000000001')).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000);
  });
  expect(screen.queryByText('00000000001')).toBeNull();
  const slow = Promise.withResolvers<{ data: { mobile: string } }>();
  calls.contact.mockReturnValueOnce(slow.promise);
  reveal();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000);
    slow.resolve({ data: { mobile: '00000000009' } });
  });
  expect(screen.queryByText('00000000009')).toBeNull();
  expect(calls.contact).toHaveBeenCalledTimes(2);
});

it('两次分页之间有成员变动，同一完整编号只保留一个查看入口', async () => {
  const second = page('合成甲', '0001', 11);
  second.data.page = 2;
  second.data.items.push(page('合成乙', '0002').data.items[0]);
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  calls.list.mockResolvedValueOnce(second);
  fireEvent.click(screen.getByText('加载更多'));
  expect(await screen.findByText('合成乙')).toBeVisible();
  expect(screen.getAllByRole('button', { name: '查看电话' })).toHaveLength(2);
  reveal();
  expect(await screen.findByText('00000000001')).toBeVisible();
});

it('空名册不显示查看入口，不读取任何电话', async () => {
  calls.list.mockResolvedValue({ data: { page: 1, pageSize: 10, total: 0, items: [] } });
  show();
  expect(await screen.findByText('本组暂无有效成员')).toBeVisible();
  expect(screen.queryByText('查看电话')).toBeNull();
  expect(calls.contact).not.toHaveBeenCalled();
  expect(calls.supervisedContact).not.toHaveBeenCalled();
});

it('分管选项核对出错不会沿用上次名单或伪装成旧服务', async () => {
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  reveal();
  expect(await screen.findByText('00000000001')).toBeVisible();
  calls.supervised.mockRejectedValueOnce(new ApiError({ status: 403, code: 30100, message: '无权' }));
  fireEvent.click(screen.getByLabelText('刷新名册'));
  expect(await screen.findByText('暂时无法核对名册范围')).toBeVisible();
  expect(document.body.textContent).not.toMatch(/合成甲|00000000001|通信组/);
});
