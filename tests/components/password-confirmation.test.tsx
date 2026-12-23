import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ResetPasswordPage from '@/features/auth/ResetPasswordPage';
import AccountPage from '@/features/me/AccountPage';
import { api } from '@/api/client';

vi.mock('@/features/me/api', () => ({
  meKeys: { avatar: ['avatar'], wecom: ['wecom'] },
  useMyAccount: () => ({ data: { username: '测试队员', status: 'ACTIVE', canUseApp: true } }),
  useMyAvatar: () => ({ data: { accessUrl: null } }),
  useMyWechat: () => ({ data: { bound: false } }),
  useMyWecom: () => ({ data: { bound: false } }),
}));

function mount(page: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{page}</MemoryRouter></QueryClientProvider>);
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('找回密码发送验证码后用秒显示倒计时', async () => {
  const send = vi.spyOn(api.auth, 'AuthControllerSendPasswordResetCode').mockResolvedValue({
    code: 0, message: 'ok', data: { expiresInSeconds: 300 },
  });
  mount(<ResetPasswordPage />);
  fireEvent.change(screen.getByLabelText('手机号'), { target: { value: '13900000000' } });
  fireEvent.click(screen.getByRole('button', { name: '获取验证码' }));
  expect(await screen.findByRole('button', { name: '60 秒' })).toBeDisabled();
  expect(send).toHaveBeenCalledWith({ phone: '13900000000' });
});

it('找回密码必须填写一致的确认密码才能提交', () => {
  mount(<ResetPasswordPage />);
  fireEvent.change(screen.getByLabelText('手机号'), { target: { value: '13900000000' } });
  fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '123456' } });
  fireEvent.change(screen.getByLabelText('新密码'), { target: { value: 'abc12345' } });
  const submit = screen.getByRole('button', { name: '重置密码' });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'abc12346' } });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText('确认新密码'), { target: { value: 'abc12345' } });
  expect(submit).toBeEnabled();
});

it('修改密码必须填写一致的确认密码才能提交', () => {
  mount(<AccountPage />);
  fireEvent.click(screen.getByRole('button', { name: /登录密码/ }));
  const panel = within(screen.getByRole('dialog'));
  fireEvent.change(panel.getByLabelText('当前密码'), { target: { value: 'oldpass123' } });
  fireEvent.change(panel.getByLabelText('新密码'), { target: { value: 'abc12345' } });
  const submit = panel.getByRole('button', { name: '修改密码' });
  expect(submit).toBeDisabled();
  fireEvent.change(panel.getByLabelText('确认新密码'), { target: { value: 'abc12346' } });
  expect(submit).toBeDisabled();
  fireEvent.change(panel.getByLabelText('确认新密码'), { target: { value: 'abc12345' } });
  expect(submit).toBeEnabled();
});
