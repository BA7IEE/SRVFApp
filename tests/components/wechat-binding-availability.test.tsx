import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSettings } from '@/api/settings';
import BindPage from '@/features/auth/BindPage';
import AccountPage from '@/features/me/AccountPage';

const fixture = vi.hoisted(() => ({ bound: false }));
const fetchBlocked = vi.fn(() => Promise.reject(new Error('External requests are disabled')));

vi.mock('@/features/me/api', () => ({
  useMyAccount: () => ({ data: { username: '合成队员', status: 'ACTIVE', canUseApp: true } }),
  useMyAvatar: () => ({ data: { accessUrl: null } }),
  useMyWechat: () => ({ data: { bound: fixture.bound, openidMasked: fixture.bound ? 'wx****1234' : null } }),
  useMyWecom: () => ({ data: { bound: false } }),
}));

beforeEach(() => {
  useSettings.setState({ source: 'real' });
  fetchBlocked.mockClear();
  vi.stubGlobal('fetch', fetchBlocked);
});

afterEach(() => {
  cleanup();
  useSettings.setState(useSettings.getInitialState(), true);
  vi.unstubAllGlobals();
});

function mount(page: ReactNode, state?: { mode: 'wechat' }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const entry = state ? { pathname: '/auth/bind', search: '?code=synthetic-web-code', state } : '/me/account';
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>{page}</MemoryRouter>
    </QueryClientProvider>,
  );
}

it('登录前提示普通微信不可用，不接收网页回跳码，并保留企业微信授权入口', () => {
  mount(<BindPage />, { mode: 'wechat' });

  expect(screen.getByRole('heading', { name: '网页版暂不支持绑定普通微信' })).toBeVisible();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '获取验证码' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '绑定微信' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: '返回登录' })).toHaveAttribute('href', '/login');

  fireEvent.click(screen.getByText('企业微信绑定', { selector: 'button' }));
  expect(screen.getByRole('button', { name: '发起企业微信授权' })).toBeEnabled();
  expect(fetchBlocked).not.toHaveBeenCalled();
});

it.each([false, true])('账号页只读展示绑定状态，不发起身份验证（已绑定=%s）', (bound) => {
  fixture.bound = bound;
  mount(<AccountPage />);

  const notice = screen.getByText('网页版暂不支持绑定或换绑，可使用手机号或企业微信登录。');
  expect(notice).toBeVisible();
  const row = notice.closest('.flex.w-full') as HTMLElement;
  expect(within(row).getByText(bound ? 'wx****1234' : '未绑定')).toBeVisible();
  expect(screen.queryByRole('button', { name: /^微信/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /登录密码/ })).toBeEnabled();
  expect(screen.getByRole('button', { name: /企业微信/ })).toBeEnabled();
  expect(fetchBlocked).not.toHaveBeenCalled();
});

it('演示模式仍可输入合成微信授权码', () => {
  useSettings.setState({ source: 'mock' });
  mount(<BindPage />, { mode: 'wechat' });
  expect(screen.getByLabelText('微信授权码')).toBeVisible();
  expect(fetchBlocked).not.toHaveBeenCalled();
});
