import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import LoginPage from '@/features/auth/LoginPage';

const state = vi.hoisted(() => ({
  boot: vi.fn(), retryBoot: vi.fn(), loginWithPassword: vi.fn(), loginWithSms: vi.fn(),
  claim: vi.fn(() => true), authorize: vi.fn(),
}));
vi.mock('@/auth/session', () => ({
  useSession: Object.assign(
    (select: (value: unknown) => unknown) => select({ status: 'anonymous', bootError: '操作太频繁，请稍后再试',
      bootRetryable: true, boot: state.boot, retryBoot: state.retryBoot,
      loginWithPassword: state.loginWithPassword, loginWithSms: state.loginWithSms }),
    { getState: () => ({ status: 'anonymous' }) },
  ),
}));
vi.mock('@/features/auth/wecom-flow', () => ({
  claimWecomAutoLogin: state.claim, openWecom: vi.fn(), safeWecomPath: () => '/',
}));
vi.mock('@/api/client', () => ({ api: { auth: { AuthControllerAuthorizeWecomLogin: state.authorize } } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('续登限流显示恢复入口，不自动反复发起企微授权', () => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>);
  expect(screen.getByRole('alert')).toHaveTextContent('操作太频繁，请稍后再试');
  expect(screen.getByRole('alert')).toHaveTextContent('请稍等片刻，再点击“恢复登录”。');
  expect(state.boot).toHaveBeenCalledOnce();
  expect(state.claim).not.toHaveBeenCalled();
  expect(state.authorize).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '恢复登录' }));
  expect(state.retryBoot).toHaveBeenCalledOnce();
  expect(state.authorize).not.toHaveBeenCalled();
});
