import { afterEach, describe, expect, it, vi } from 'vitest';
import { authBridge } from '@/api/auth-bridge';
import { useSettings } from '@/api/settings';
import { transport } from '@/api/transport';

vi.mock('@/auth/generation', () => ({
  readGeneration: vi.fn(async () => 'active:original'),
  writeGeneration: vi.fn(async () => undefined),
  onGenerationChanged: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  authBridge.setAccess(null);
  authBridge.setIdentityGuard(null);
  authBridge.setRefreshHandler(null);
});

describe('跨身份请求保护', () => {
  it('旧身份的写请求收到 401 后若身份切换，不得用新身份重放', async () => {
    useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    authBridge.setAccess('old-access');
    authBridge.setIdentityGuard(async () => undefined);
    authBridge.setRefreshHandler(async () => {
      authBridge.invalidateIdentity();
      authBridge.setAccess('new-access');
      return true;
    });
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(JSON.stringify({ code: 40100 }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      transport().json({ method: 'POST', path: '/api/app/v1/activities/test/registrations', body: {} }),
    ).rejects.toThrow('登录状态已变更');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer old-access');
  });

  it('同页并发续登只调用一次，且等待旧端持有的共享锁', async () => {
    useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    let releaseOld!: () => void;
    const oldLock = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    let tail = oldLock;
    const request = vi.fn((_name: string, _options: unknown, run: () => Promise<unknown>) => {
      const next = tail.then(run);
      tail = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    });
    vi.stubGlobal('navigator', { ...navigator, locks: { request } });
    const { api } = await import('@/api/client');
    const refresh = vi.spyOn(api.auth, 'AuthControllerRefreshH5').mockResolvedValue({
      code: 0,
      message: 'ok',
      data: { accessToken: 'refreshed', tokenType: 'Bearer', expiresIn: '15m' },
    });
    const { refreshSession, useSession } = await import('@/auth/session');
    const first = refreshSession();
    const second = refreshSession();
    expect(first).toBe(second);
    await Promise.resolve();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe('srvf:h5:session');
    expect(refresh).not.toHaveBeenCalled();
    releaseOld();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(refresh).toHaveBeenCalledTimes(1);
    useSession.getState().reset();
  });

  it('续登响应丢失后关闭共享代次，不再重放可能已轮换的 Cookie', async () => {
    useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let marker = 'active:original';
    const generation = await import('@/auth/generation');
    vi.mocked(generation.readGeneration).mockImplementation(async () => marker);
    vi.mocked(generation.writeGeneration).mockImplementation(async (value) => { marker = value; });
    const { api } = await import('@/api/client');
    const refresh = vi.spyOn(api.auth, 'AuthControllerRefreshH5').mockRejectedValue(new Error('响应丢失'));
    const { refreshSession, useSession } = await import('@/auth/session');
    authBridge.setAccess('old-access');

    await expect(refreshSession()).rejects.toThrow('请重新登录');
    expect(marker).toMatch(/^closed:/);
    expect(authBridge.getAccess()).toBeNull();
    expect(useSession.getState().status).toBe('anonymous');
    await expect(refreshSession()).resolves.toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
