import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { createHashRouter, RouterProvider } from 'react-router-dom';
import { NotFoundPage } from '@/app/AppLayout';

const marker = 'v2.cmx1234567890123456789012.abcdef.' + 'A'.repeat(22);
const base = '/h5/srvfapp/';
let router: ReturnType<typeof createHashRouter> | undefined;

function begin(path = base, hashRouter = true) {
  vi.stubEnv('BASE_URL', base);
  vi.stubEnv('VITE_HASH_ROUTER', String(hashRouter));
  window.history.replaceState({}, '', path + '#/home');
  router = createHashRouter([
    { path: '/home', element: <span>原页面</span> },
    { path: '/attendance/scan', element: <span>扫码入口</span> },
    { path: '*', element: <NotFoundPage /> },
  ]);
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(() => {
  cleanup();
  router?.dispose();
  vi.unstubAllEnvs();
  window.history.replaceState({}, '', '/');
});

describe('已打开的标签页收到新扫码链接', () => {
  it.each(['%23', '%2523'])('应用已启动时识别 %s，原位进入扫码入口', async (separator) => {
    const app = begin();
    expect(screen.getByText('原页面')).toBeTruthy();
    const before = window.history.length;
    await act(async () => { window.location.hash = '#/attendance/scan' + separator + marker; });
    await waitFor(() => expect(app.state.location.pathname).toBe('/attendance/scan'));
    expect(screen.getByText('扫码入口')).toBeTruthy();
    expect(app.state.location.hash).toBe('#' + marker);
    expect(app.state.location.state).toBeNull();
    expect(window.history.length).toBe(before + 1);
    expect(window.location.hash).toBe('#/attendance/scan#' + marker);
  });

  it.each([
    [base, true, '/other%23' + marker],
    [base, true, '/attendance/scan%23' + marker + '?x=1'],
    [base, true, '/attendance/scan%23' + marker + '#extra'],
    [base, true, '/attendance/scan%23v2.short.abc.bad'],
    [base, true, '/attendance/scan%252523' + marker],
    ['/other/', true, '/attendance/scan%23' + marker],
    [base, false, '/attendance/scan%23' + marker],
  ] as const)('不改变不匹配的地址 %s %s %#', async (path, enabled, destination) => {
    const app = begin(path, enabled);
    await act(async () => { await app.navigate(destination); });
    expect(screen.getByText('找不到这个页面')).toBeTruthy();
    expect(window.location.hash).toBe('#' + destination);
  });
});
