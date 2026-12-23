import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { errorMessage } from '@/api/errors';
import { useSettings } from '@/api/settings';
import { transport } from '@/api/transport';
import { routes } from '@/app/router';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const login = '/api/auth/v1/h5/login';

async function failure(path: string, text: string) {
  useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
  const request = vi.fn().mockResolvedValue(new Response(text, { status: 403 }));
  vi.stubGlobal('fetch', request);
  const result = await transport().json({ method: 'POST', path }).catch(errorMessage);
  expect(request).toHaveBeenCalledTimes(1);
  return result;
}

it.each(['<h1>Forbidden</h1>', '', '{"detail":"denied"}'])('An HTTP 403 without a business code is not an origin verdict (%s)', async text => {
  const message = await failure(login, text);
  expect(message).toContain('访问被拒绝');
  expect(message).toContain('网络');
  expect(message).not.toContain('同源');
});

it('Only a same-origin guard error should explain the HTTPS entry requirement', async () => {
  const body = JSON.stringify({ code: 40300, message: '当前账号无法使用队员端' });
  expect(await failure(login, body)).toBe('当前登录入口不可用，请从原来的安全链接重新打开。');
  expect(await failure('/api/app/v1/me', body)).toBe('当前账号无法使用队员端');
});

it('A failed route module provides a manual recovery action without the developer error or its details', async () => {
  const loginRoute = routes.find(r => r.path === '/login');
  expect(loginRoute).toBeDefined();
  const attempt = vi.fn().mockRejectedValue(new TypeError('Importing a module script failed.'));
  const router = createMemoryRouter([{ ...loginRoute, lazy: attempt }], { initialEntries: ['/login'] });
  try {
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole('button', { name: '重新加载' })).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('网络');
    expect(document.body).not.toHaveTextContent(/Unexpected Application Error|Importing a module/);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(routes.every(item => item.ErrorBoundary || item.errorElement)).toBe(true);
  } finally {
    router.dispose();
  }
});
