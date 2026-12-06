import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AccountPage from '@/features/me/AccountPage';
import { api } from '@/api/client';

const state = vi.hoisted(() => ({
  binding: 'bound' as 'bound' | 'unbound' | 'error' | 'loading',
  retry: vi.fn(),
}));

vi.mock('@/features/me/api', () => ({
  meKeys: { avatar: ['avatar'], wecom: ['wecom'] },
  useMyAccount: () => ({ data: { username: '测试队员', status: 'ACTIVE', canUseApp: true } }),
  useMyAvatar: () => ({ data: { accessUrl: null } }),
  useMyWechat: () => ({ data: { bound: false } }),
  useMyWecom: () => ({
    isPending: state.binding === 'loading',
    isError: state.binding === 'error',
    data: state.binding === 'bound' ? { bound: true, wecomUserIdMasked: 'user****1234' } : { bound: false },
    refetch: state.retry,
  }),
}));

function openPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/me/account']}>
        <AccountPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /企业微信/ }));
  return within(screen.getByRole('dialog'));
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  state.retry.mockReset();
  state.binding = 'bound';
});

describe('企业微信绑定状态', () => {
  it('已绑定时先展示状态，更换需额外选择并提示影响', () => {
    const authorize = vi.spyOn(api.auth, 'AuthControllerAuthorizeWecomBindSelf');
    const panel = openPage();
    expect(panel.getByText(/当前账号已绑定企业微信/)).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: '发起企业微信授权' })).not.toBeInTheDocument();
    expect(authorize).not.toHaveBeenCalled();
    fireEvent.click(panel.getByRole('button', { name: '更换企业微信' }));
    expect(panel.getByText(/成功后其他设备会退出登录/)).toBeInTheDocument();
    expect(panel.getByRole('button', { name: '继续更换' })).toBeInTheDocument();
    expect(authorize).not.toHaveBeenCalled();
  });

  it('未绑定时提供授权入口', () => {
    state.binding = 'unbound';
    const panel = openPage();
    expect(panel.getByRole('button', { name: '发起企业微信授权' })).toBeInTheDocument();
  });

  it('读取失败时只允许重试，不能触发绑定或换绑', () => {
    state.binding = 'error';
    const panel = openPage();
    expect(panel.getByRole('alert')).toHaveTextContent('绑定状态读取失败');
    expect(
      panel.queryByRole('button', { name: /发起企业微信授权|继续更换|更换企业微信/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: '重新读取' }));
    expect(state.retry).toHaveBeenCalledOnce();
  });

  it('读取中不提供授权操作', () => {
    state.binding = 'loading';
    const panel = openPage();
    expect(panel.getByRole('status')).toHaveTextContent('正在读取绑定状态');
    expect(
      panel.queryByRole('button', { name: /发起企业微信授权|继续更换|更换企业微信/ }),
    ).not.toBeInTheDocument();
  });

  it('换绑授权回跳后继续验证身份', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter
          initialEntries={[
            { pathname: '/me/account', state: { wecomBind: { code: 'once', state: 'once' } } },
          ]}
        >
          <AccountPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const panel = within(screen.getByRole('dialog'));
    expect(panel.getByText(/先确认是本人/)).toBeInTheDocument();
    expect(panel.getByRole('button', { name: '验证身份' })).toBeInTheDocument();
  });
});
