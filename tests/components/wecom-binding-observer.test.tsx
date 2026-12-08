import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import AccountPage from '@/features/me/AccountPage';
import { api } from '@/api/client';

vi.mock('@/features/me/api', () => ({
  meKeys: { avatar: ['avatar'], wecom: ['wecom'] },
  useMyAccount: () => ({ data: { username: '测试队员', status: 'ACTIVE', canUseApp: true } }),
  useMyAvatar: () => ({ data: { accessUrl: null } }),
  useMyWechat: () => ({ data: { bound: false } }),
  useMyWecom: () => ({ isPending: false, isError: false, data: { bound: true }, refetch: vi.fn() }),
}));

// Hold each mutation observer's first options to reproduce a click before the observer effect updates.
vi.mock('@/lib/query', async () => {
  const { useRef } = await import('react');
  return {
    useAppMutation: (options: {
      mutationFn: (value: unknown) => Promise<unknown>;
      onSuccess?: (value: unknown) => void;
      onError?: (error: unknown) => void;
    }) => {
      const firstOptions = useRef(options);
      return {
        isPending: false,
        mutate: (value: unknown) => {
          void firstOptions.current.mutationFn(value).then(
            (result) => firstOptions.current.onSuccess?.(result),
            (error: unknown) => firstOptions.current.onError?.(error),
          );
        },
      };
    },
  };
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('身份验证刚完成时，即使 mutation observer 仍是旧闭包也提交当前授权', async () => {
  vi.spyOn(api.auth, 'AuthControllerStepUpWithPassword').mockResolvedValue({
    code: 0, message: 'ok', data: { stepUpToken: 'fresh-step-token', expiresAt: '2027-01-01T00:00:00Z' },
  });
  const bind = vi.spyOn(api.app, 'AppMeControllerBindMyWecom').mockResolvedValue({
    code: 0, message: 'ok', data: { bound: true },
  });
  vi.spyOn(api.app, 'AppMeControllerGetMyWecom').mockRejectedValue(new Error('读取失败'));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[{ pathname: '/me/account', state: { wecomBind: { code: 'once', state: 'state' } } }]}>
        <AccountPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const panel = within(screen.getByRole('dialog'));
  fireEvent.change(panel.getByLabelText('当前密码'), { target: { value: 'secret123' } });
  fireEvent.click(panel.getByRole('button', { name: '验证身份' }));
  fireEvent.click(await panel.findByRole('button', { name: '确认绑定企业微信' }));
  expect(await panel.findByRole('alert')).toHaveTextContent('本次绑定结果尚未确认');
  expect(bind).toHaveBeenCalledOnce();
  expect(bind).toHaveBeenCalledWith({ code: 'once', state: 'state', stepUpToken: 'fresh-step-token' });
});
