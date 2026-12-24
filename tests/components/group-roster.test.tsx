import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { useSettings } from '@/api/settings';
import GroupRosterPage from '@/features/me/GroupRosterPage';

const calls = vi.hoisted(() => ({ options: vi.fn(), list: vi.fn() }));
vi.mock('@/api/client', () => ({
  api: { app: { AppGroupRosterControllerOptions: calls.options, AppGroupRosterControllerList: calls.list } },
}));
vi.mock('@/auth/session', () => ({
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
}
beforeEach(() => {
  useSettings.setState({ source: 'real' });
  calls.options.mockResolvedValue({ data: choices });
  calls.list.mockResolvedValue(page('合成甲', '0001', 11));
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  useSettings.setState({ source });
});

it('按组织标识切同名组，首屏和搜索只要求五项业务资料，保留完整编号', async () => {
  show();
  expect(await screen.findByText('合成甲')).toBeVisible();
  expect(calls.list).toHaveBeenCalledWith('a', { page: 1, pageSize: 10 });
  expect(screen.getByText('0001')).toBeVisible();
  expect(screen.getByText('水域部')).toBeVisible();
  expect(document.body.textContent).not.toMatch(/导出|编辑|电话|详情|审批|任命/);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '  0001 ' } });
  fireEvent.click(screen.getByRole('button', { name: '查询' }));
  await waitFor(() =>
    expect(calls.list).toHaveBeenLastCalledWith('a', { page: 1, pageSize: 10, keyword: '0001' }),
  );
  calls.list.mockResolvedValueOnce(page('合成乙', '0002'));
  fireEvent.change(screen.getByLabelText('切换小组'), { target: { value: 'b' } });
  expect(await screen.findByText('合成乙')).toBeVisible();
  expect(calls.list).toHaveBeenLastCalledWith('b', { page: 1, pageSize: 10 });
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(screen.queryByText('合成甲')).toBeNull();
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
  expect(await screen.findByText('暂无可查看的小组')).toBeVisible();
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
  expect(await screen.findByText('暂无可查看的小组')).toBeVisible();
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
  expect(await screen.findByText('暂无可查看的小组')).toBeVisible();
  expect(calls.options).not.toHaveBeenCalled();
  expect(calls.list).not.toHaveBeenCalled();
});
