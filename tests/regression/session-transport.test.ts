import { afterEach, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); vi.resetModules(); });

it('same-account refresh works while a changed shared identity blocks a stale tab without a broadcast', async () => {
  const channels: Array<{ name: string; onmessage: ((event: { data: unknown }) => void) | null }> = [];
  class Channel {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor(public name: string) { channels.push(this); }
    postMessage() {}
    close() {}
  }
  vi.stubGlobal('BroadcastChannel', Channel);
  vi.stubGlobal('navigator', { locks: { request: (_name: string, _opt: unknown, run: () => unknown) => run() } });
  const { useSettings } = await import('@/api/settings');
  useSettings.setState({ source: 'real', sessionMode: 'token', baseUrl: '' });
  const { api } = await import('@/api/client');
  const { authBridge } = await import('@/api/auth-bridge');
  const { queryClient } = await import('@/api/query');
  const { useSession, refreshSession } = await import('@/auth/session');
  const tokenA = { accessToken: 'synthetic-A-access', refreshToken: 'synthetic-A-refresh', refreshExpiresAt: '2099-01-01', expiresIn: '15m' };
  const rotated = { ...tokenA, accessToken: 'synthetic-A-rotated' };
  vi.spyOn(api.auth, 'AuthControllerLogin').mockResolvedValue({ code: 0, message: 'ok', data: tokenA } as never);
  const me = vi.spyOn(api.app, 'AppMeControllerGetMe').mockResolvedValue({ code: 0, message: 'ok', data: { userId: 'synthetic-A', canUseApp: true } } as never);
  vi.spyOn(api.app, 'AppMeControllerGetMeCapabilities').mockResolvedValue({ code: 0, message: 'ok', data: { canManageActivities: false } } as never);
  await useSession.getState().loginWithPassword('synthetic-A', 'synthetic');
  queryClient.setQueryData(['my', 'private-data'], 'synthetic-A-private-data');

  const refresh = vi.spyOn(api.auth, 'AuthControllerRefresh').mockResolvedValue({ code: 0, message: 'ok', data: rotated } as never);
  await expect(refreshSession()).resolves.toBe(true);
  expect(refresh).toHaveBeenCalledWith({ refreshToken: 'synthetic-A-refresh' });
  expect(authBridge.getAccess()).toBe('synthetic-A-rotated');
  expect(useSession.getState().me?.userId).toBe('synthetic-A');
  expect(me).toHaveBeenCalledTimes(1);

  // The storage event and broadcast can arrive after the next request; validate shared storage at send.
  const replacement = JSON.stringify({ refreshToken: 'synthetic-B-refresh', refreshExpiresAt: '2099-01-01' });
  localStorage.setItem('srvf.auth.token', replacement);
  localStorage.setItem('srvf.auth.token-generation', 'synthetic-B-epoch');
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  const { transport } = await import('@/api/transport');
  await expect(transport().json({ method: 'POST', path: '/api/app/v1/synthetic-audit-action', body: {} }))
    .rejects.toThrow('登录状态已变化');
  expect(request).not.toHaveBeenCalled();
  expect(authBridge.getAccess()).toBeNull();
  expect(useSession.getState().me).toBeNull();
  expect(queryClient.getQueryData(['my', 'private-data'])).toBeUndefined();
  expect(localStorage.getItem('srvf.auth.token')).toBe(replacement);

  channels.find(channel => channel.name === 'srvf.auth')?.onmessage?.({ data: { type: 'login' } });
  await expect(refreshSession()).resolves.toBe(false);
  expect(refresh).toHaveBeenCalledTimes(1);
  const logout = vi.spyOn(api.auth, 'AuthControllerLogout');
  await expect(useSession.getState().logout()).resolves.toBe(false);
  expect(logout).not.toHaveBeenCalled();
  expect(localStorage.getItem('srvf.auth.token')).toBe(replacement);
  useSession.getState().reset();
});

it('response stream interruption and incomplete responses classify write outcomes without retry', async () => {
  const { useSettings } = await import('@/api/settings');
  useSettings.setState({ source: 'real', sessionMode: 'token', baseUrl: '' });
  const { authBridge } = await import('@/api/auth-bridge');
  authBridge.setAccess(null); authBridge.setIdentityGuard(null);
  const response = { status: 200, ok: true, text: async () => { throw new TypeError('synthetic response body stream terminated'); } };
  vi.stubGlobal('fetch', vi.fn(async () => response));
  const { transport } = await import('@/api/transport');
  const { isResultUnknown, isApiError } = await import('@/api/errors');
  let observed: unknown;
  try { await transport().json({ method: 'POST', path: '/api/app/v1/synthetic-audit-action', body: {} }); }
  catch (error) { observed = error; }
  expect(isApiError(observed)).toBe(true);
  expect(isResultUnknown(observed)).toBe(true);
  expect(observed).toMatchObject({ status: 0, method: 'POST', path: '/api/app/v1/synthetic-audit-action' });

  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"code":', { status: 200 })));
  const request = { method: 'POST', path: '/api/app/v1/synthetic-audit-action' } as const;
  const malformed: unknown = await transport().json(request).catch((error: unknown) => error);
  expect(isResultUnknown(malformed)).toBe(true);
  const readError: unknown = await transport().json({ ...request, method: 'GET' }).catch((error: unknown) => error);
  expect(isResultUnknown(readError)).toBe(false);

  const cancelled = new DOMException('cancelled', 'AbortError');
  vi.stubGlobal('fetch', vi.fn(async () => ({ ...response, text: async () => { throw cancelled; } })));
  await expect(transport().json(request)).rejects.toBe(cancelled);
});

it('token response from the previous identity cannot repopulate feedback cache', async () => {
  const React = await import('react');
  const { renderHook, act } = await import('@testing-library/react');
  const { QueryClientProvider } = await import('@tanstack/react-query');
  const { useSettings } = await import('@/api/settings');
  useSettings.setState({ source: 'real', sessionMode: 'token', baseUrl: '' });
  const { authBridge } = await import('@/api/auth-bridge');
  authBridge.setIdentityGuard(null);
  authBridge.setAccess('synthetic-A-access');
  const { queryClient } = await import('@/api/query');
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
  await act(async () => {
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  });
  hook.unmount();
  authBridge.invalidateIdentity();
  authBridge.setAccess('synthetic-B-access');
  queryClient.clear();
  const privateResponse = { memberId: 'synthetic-A', comment: 'synthetic-A-private-comment' };
  finishBody(JSON.stringify({ code: 0, message: 'ok', data: privateResponse }));
  expect(await result).toBeInstanceOf(Error);
  expect(authBridge.getAccess()).toBe('synthetic-B-access');
  expect(queryClient.getQueryData(activityKeys.feedback('synthetic-activity'))).toBeUndefined();
  queryClient.clear(); authBridge.setAccess(null);
});
