import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppMeResponseDto } from '@/api/generated/app/types';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import GroupRosterPage from '@/features/me/GroupRosterPage';
import MePage from '@/features/me/MePage';

vi.mock('@/features/me/api', () => ({ useMyAvatar: () => ({}) }));
vi.mock('@/app/AppLayout', () => ({ useUnreadCount: () => undefined }));

const actor: AppMeResponseDto = {
  userId: 'viewer',
  username: 'synthetic',
  role: 'USER',
  email: null,
  nickname: null,
  memberLabel: null,
  gradeCode: null,
  status: 'ACTIVE',
  memberId: 'viewer-member',
  memberNo: 'R000',
  memberStatus: 'ACTIVE',
  realName: '合成查看人',
  canUseApp: true,
  appAccessReason: null,
};
const mobile = '00000000007';
const roster = { organizationId: 'unit', organizationName: '合成部门', includeDescendants: true };
const item = {
  memberNo: '0008',
  realName: '合成丁',
  gradeLabel: null,
  departmentName: '合成部门',
  groupName: null,
};
const ok = (data: unknown) => Response.json({ code: 0, message: 'ok', data });
const contact = vi.fn(() => Promise.resolve(ok({ mobile })));
const request = vi.fn(async (input: string, init: RequestInit) => {
  const path = new URL(input).pathname;
  if (path === '/api/app/v1/my/group-rosters') return ok([]);
  if (path === '/api/app/v1/my/supervised-rosters') return ok([roster]);
  if (path === '/api/app/v1/my/supervised-rosters/unit/members')
    return ok({ items: [item], page: 1, pageSize: 10, total: 1 });
  if (path === '/api/app/v1/my/supervised-rosters/unit/contact' && init.method === 'POST') return contact();
  throw new Error('意外的接口调用');
});

const source = useSettings.getState().source;
beforeEach(() => {
  vi.stubGlobal('fetch', request);
  useSettings.setState({ source: 'real' });
  useSession.setState({ status: 'authenticated', me: actor });
});
afterEach(() => {
  cleanup();
  useSession.getState().reset();
  useSettings.setState({ source });
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function show(path = '/my/group-rosters') {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/me" element={<MePage />} />
          <Route path="/my/group-rosters" element={<GroupRosterPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it('只有分管也显示我的入口，生成客户端只在点击后提交完整编号，号码不落地或进链接', async () => {
  show('/me');
  fireEvent.click(await screen.findByRole('link', { name: /分管名册/ }));
  expect(await screen.findByText('合成丁')).toBeVisible();
  expect(contact).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('查看电话'));
  expect(await screen.findByText(mobile)).toBeVisible();
  expect(contact).toHaveBeenCalledTimes(1);
  const post = request.mock.calls.filter(([, init]) => init.method === 'POST');
  expect(post).toHaveLength(1);
  const [url, init] = post[0];
  expect(new URL(url).search).toBe('');
  expect(init.cache).toBe('no-store');
  expect(init.body).toBe(JSON.stringify({ memberNo: '0008' }));
  expect(request.mock.calls.some(([url]) => url.includes(mobile))).toBe(false);
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(mobile);
  expect(document.querySelector('a[href^="tel:"]')).toBeNull();
  fireEvent.click(screen.getByLabelText('返回'));
  expect(await screen.findByRole('link', { name: /分管名册/ })).toBeVisible();
  expect(screen.queryByText(mobile)).toBeNull();
});

it.each(['退出', '角色变化', '跨标签换人', '路由切换'])(
  '%s 会中止读取，已在途的返回不能使电话重新可见',
  async (action) => {
    const wait = Promise.withResolvers<Response>();
    contact.mockReturnValueOnce(wait.promise);
    show();
    fireEvent.click(await screen.findByText('查看电话'));
    await waitFor(() => expect(contact).toHaveBeenCalledTimes(1));
    const signal = request.mock.calls.find(([, init]) => init.method === 'POST')![1].signal;
    expect(signal?.aborted).toBe(false);
    if (action === '退出') act(() => useSession.getState().reset());
    else if (action === '角色变化') act(() => useSession.setState({ me: { ...actor, role: 'ADMIN' } }));
    else if (action === '跨标签换人')
      act(() => useSession.setState({ me: { ...actor, userId: 'other', memberId: 'other-member' } }));
    else fireEvent.click(screen.getByLabelText('返回'));
    await waitFor(() => expect(signal?.aborted).toBe(true));
    await act(async () => wait.resolve(ok({ mobile })));
    expect(screen.queryByText(mobile)).toBeNull();
  },
);
