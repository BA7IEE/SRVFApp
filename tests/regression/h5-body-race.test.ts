import { afterEach, expect, it, vi } from 'vitest';

// Replace only the browser's shared IndexedDB backing store. The session identity guard,
// real login/logout/refresh implementation and transport remain the checked-in code.
const shared = vi.hoisted(() => ({ marker: '' }));
vi.mock('@/auth/generation', () => ({
  readGeneration: vi.fn(async () => shared.marker),
  writeGeneration: vi.fn(async (marker: string) => { shared.marker = marker; }),
  onGenerationChanged: vi.fn(),
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); vi.resetModules(); shared.marker = ''; });

it('real H5 session guard drops stale response body after logout and another login', async () => {
  vi.stubGlobal('navigator', { userAgent: 'synthetic-audit-browser', locks: { request: (_name: string, _opt: unknown, run: () => unknown) => run() } });
  class Channel { onmessage = null; postMessage() {} close() {} }
  vi.stubGlobal('BroadcastChannel', Channel);
  const React = await import('react');
  const { renderHook, act } = await import('@testing-library/react');
  const { QueryClientProvider } = await import('@tanstack/react-query');
  const { useSettings } = await import('@/api/settings');
  useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
  const { api } = await import('@/api/client');
  const { authBridge } = await import('@/api/auth-bridge');
  const { queryClient } = await import('@/api/query');
  const { useSession } = await import('@/auth/session');
  let who = 'synthetic-A';
  vi.spyOn(api.auth, 'AuthControllerLoginH5').mockImplementation(async () => ({ code: 0, message: 'ok', data: { accessToken: who + '-access', tokenType: 'Bearer', expiresIn: '15m' } }) as never);
  vi.spyOn(api.auth, 'AuthControllerLogoutH5').mockResolvedValue({ code: 0, message: 'ok', data: {} } as never);
  vi.spyOn(api.app, 'AppMeControllerGetMe').mockImplementation(async () => ({ code: 0, message: 'ok', data: { userId: who, canUseApp: true } }) as never);
  vi.spyOn(api.app, 'AppMeControllerGetMeCapabilities').mockResolvedValue({ code: 0, message: 'ok', data: {} } as never);
  await useSession.getState().loginWithPassword('synthetic-A', 'synthetic');
  const markerA = shared.marker;
  await expect(authBridge.validateIdentity()).resolves.toBeUndefined();
  const { useUpsertFeedback, activityKeys } = await import('@/features/activities/api');
  let finishBody!: (body: string) => void;
  const read = vi.fn(() => new Promise<string>(resolve => { finishBody = resolve; }));
  vi.stubGlobal('fetch', vi.fn(async () => ({ status: 200, ok: true, text: read })));
  const hook = renderHook(() => useUpsertFeedback('synthetic-activity'), {
    wrapper: ({ children }) => React.createElement(QueryClientProvider, { client: queryClient }, children),
  });
  let pending!: Promise<unknown>;
  act(() => { pending = hook.result.current.mutateAsync({ rating: 5, comment: 'synthetic-A-private-comment' } as never); });
  const result = pending.catch((error: unknown) => error);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  hook.unmount();
  expect(await useSession.getState().logout()).toBe(true);
  who = 'synthetic-B';
  await useSession.getState().loginWithPassword('synthetic-B', 'synthetic');
  expect(shared.marker).not.toBe(markerA);
  expect(useSession.getState().me?.userId).toBe('synthetic-B');
  expect(queryClient.getQueryData(activityKeys.feedback('synthetic-activity'))).toBeUndefined();
  await expect(authBridge.validateIdentity()).resolves.toBeUndefined();
  const privateResponse = { memberId: 'synthetic-A', comment: 'synthetic-A-private-comment' };
  finishBody(JSON.stringify({ code: 0, message: 'ok', data: privateResponse }));
  expect(await result).toBeInstanceOf(Error);
  expect(authBridge.getAccess()).toBe('synthetic-B-access');
  expect(useSession.getState().me?.userId).toBe('synthetic-B');
  expect(queryClient.getQueryData(activityKeys.feedback('synthetic-activity'))).toBeUndefined();
  useSession.getState().reset();
});
