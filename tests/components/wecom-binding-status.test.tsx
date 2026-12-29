import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AccountPage from '@/features/me/AccountPage';
import { api } from '@/api/client';
import { useSettings } from '@/api/settings';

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

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/me/account']}>
        <AccountPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function openPage() {
  renderPage();
  fireEvent.click(screen.getByRole('button', { name: /企业微信/ }));
  return within(screen.getByRole('dialog'));
}

function openPendingPage(client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[{ pathname: '/me/account', state: { wecomBind: { code: 'once', state: 'once' } } }]}>
        <AccountPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return within(screen.getByRole('dialog'));
}

async function verifyPassword(panel: ReturnType<typeof within>) {
  fireEvent.change(panel.getByLabelText('当前密码'), { target: { value: 'secret123' } });
  fireEvent.click(panel.getByRole('button', { name: '验证身份' }));
  return panel.findByRole('button', { name: '确认绑定企业微信' });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  state.retry.mockReset();
  state.binding = 'bound';
  useSettings.setState({ sessionMode: 'h5' });
});

describe('企业微信绑定状态', () => {
  it.each([
    ['bound', '可用企业微信登录'],
    ['unbound', '绑定后可用企业微信登录'],
    ['error', '企业微信登录'],
    ['loading', '企业微信登录'],
  ] as const)('状态 %s 显示对应说明', (binding, expected) => {
    state.binding = binding;
    renderPage();
    const row = within(screen.getByRole('button', { name: /企业微信/ }));
    expect(row.getByText(expected)).toBeInTheDocument();
  });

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

  it('绑定成功但读回失败时只能重新读取，不能重放一次性授权', async () => {
    vi.spyOn(api.auth, 'AuthControllerStepUpWithPassword').mockResolvedValue({
      code: 0, message: 'ok', data: { stepUpToken: 'step-token', expiresAt: '2027-01-01T00:00:00Z' },
    });
    const bind = vi.spyOn(api.app, 'AppMeControllerBindMyWecom').mockResolvedValue({
      code: 0, message: 'ok', data: { bound: true },
    });
    vi.spyOn(api.app, 'AppMeControllerGetMyWecom').mockRejectedValue(new Error('读取失败'));
    const panel = openPendingPage();
    fireEvent.click(await verifyPassword(panel));
    expect(await panel.findByRole('alert')).toHaveTextContent('本次绑定结果尚未确认');
    expect(bind).toHaveBeenCalledOnce();
    expect(bind).toHaveBeenCalledWith({ code: 'once', state: 'once', stepUpToken: 'step-token' });
    expect(panel.queryByRole('button', { name: '确认绑定企业微信' })).not.toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: '重新读取绑定状态' }));
    expect(state.retry).toHaveBeenCalledOnce();
    expect(bind).toHaveBeenCalledOnce();
  });

  it('提交响应丢失后禁止再次提交原授权', async () => {
    vi.spyOn(api.auth, 'AuthControllerStepUpWithPassword').mockResolvedValue({
      code: 0, message: 'ok', data: { stepUpToken: 'step-token', expiresAt: '2027-01-01T00:00:00Z' },
    });
    const bind = vi.spyOn(api.app, 'AppMeControllerBindMyWecom').mockRejectedValue(new Error('响应丢失'));
    const panel = openPendingPage();
    fireEvent.click(await verifyPassword(panel));
    expect(await panel.findByRole('alert')).toHaveTextContent('本次绑定结果尚未确认');
    expect(panel.queryByRole('button', { name: '确认绑定企业微信' })).not.toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: '重新读取绑定状态' }));
    expect(bind).toHaveBeenCalledOnce();
    expect(state.retry).toHaveBeenCalledOnce();
  });

  it('绑定请求结束后清理 mutation 缓存中的一次性授权参数', async () => {
    vi.spyOn(api.auth, 'AuthControllerStepUpWithPassword').mockResolvedValue({
      code: 0, message: 'ok', data: { stepUpToken: 'step-token', expiresAt: '2027-01-01T00:00:00Z' },
    });
    vi.spyOn(api.app, 'AppMeControllerBindMyWecom').mockRejectedValue(new Error('响应丢失'));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const panel = openPendingPage(client);
    fireEvent.click(await verifyPassword(panel));
    expect(await panel.findByRole('alert')).toHaveTextContent('本次绑定结果尚未确认');
    await waitFor(() => {
      expect(client.getMutationCache().getAll().some((mutation) => {
        const variables = mutation.state.variables;
        return !!variables && typeof variables === 'object' && 'stepUpToken' in variables;
      })).toBe(false);
    });
  });

  it('回调经身份验证后按同一授权提交并读回绑定状态', async () => {
    useSettings.setState({ sessionMode: 'token' });
    const step = vi.spyOn(api.auth, 'AuthControllerStepUpWithPassword').mockResolvedValue({
      code: 0, message: 'ok', data: { stepUpToken: 'step-token', expiresAt: '2027-01-01T00:00:00Z' },
    });
    const bind = vi.spyOn(api.app, 'AppMeControllerBindMyWecom').mockResolvedValue({
      code: 0, message: 'ok', data: { bound: true },
    });
    const read = vi.spyOn(api.app, 'AppMeControllerGetMyWecom').mockResolvedValue({
      code: 0, message: 'ok', data: { bound: true },
    });
    const panel = openPendingPage();
    fireEvent.click(await verifyPassword(panel));
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    expect(step).toHaveBeenCalledWith({ action: 'WECOM_BIND', password: 'secret123' });
    expect(bind).toHaveBeenCalledWith({ code: 'once', state: 'once', stepUpToken: 'step-token' });
  });
});
