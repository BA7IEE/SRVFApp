import { afterEach, describe, expect, it, vi } from 'vitest';

const shared = vi.hoisted(() => ({ marker: 'active:existing' }));
vi.mock('@/auth/generation', () => ({
  readGeneration: async () => shared.marker,
  writeGeneration: async (value: string) => { shared.marker = value; },
  onGenerationChanged: () => undefined,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  localStorage.removeItem('srvf.auth.token');
  shared.marker = 'active:existing';
});

describe('连续重载与续登限流', () => {
  it('每次新页面使用共享会话，明确限流不关闭会话，等待后可恢复', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let refreshes = 0;
    let rateLimited = false;
    const requests = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/auth/v1/h5/refresh') {
        refreshes += 1;
        expect(init?.credentials).toBe('same-origin');
        const status = rateLimited ? 429 : 200;
        const body = rateLimited
          ? { code: 42900, message: '请求过于频繁，请稍后再试', data: null }
          : { code: 0, message: 'ok', data: { tokenType: 'Bearer', accessToken: `access-${refreshes}`, expiresIn: '15m' } };
        return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      }
      if (path === '/api/app/v1/me' || path === '/api/app/v1/me/capabilities') {
        return new Response(JSON.stringify({ code: 0, message: 'ok', data: { canUseApp: true } }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`unexpected request ${path}`);
    });
    vi.stubGlobal('fetch', requests);

    for (let count = 0; count < 3; count += 1) {
      vi.resetModules();
      const settings = await import('@/api/settings');
      settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
      const { useSession } = await import('@/auth/session');
      await useSession.getState().boot();
      expect(useSession.getState().status).toBe('authenticated');
      expect(shared.marker).toBe('active:existing');
      useSession.getState().reset(); // A new document loses its in-memory access token.
    }

    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    rateLimited = true;
    await useSession.getState().boot();
    expect(refreshes).toBe(4);
    expect(useSession.getState().status).toBe('anonymous');
    expect(useSession.getState().bootError).toBe('操作太频繁，请稍后再试');
    expect(shared.marker).toBe('active:existing');
    await useSession.getState().boot(); // Login page mount must not silently retry.
    expect(refreshes).toBe(4);
    rateLimited = false;
    await useSession.getState().retryBoot();
    expect(refreshes).toBe(5);
    expect(useSession.getState().status).toBe('authenticated');
    expect(shared.marker).toBe('active:existing');
    useSession.getState().reset();
  });

  it('无法确认来源的 429 仍关闭共享代次，不重放续登请求', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    const fetchMock = vi.fn(async () => new Response('unclassified gateway response', { status: 429 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    await useSession.getState().boot();
    expect(shared.marker).toMatch(/^closed:/);
    expect(useSession.getState().bootError).toContain('请重新登录');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await useSession.getState().retryBoot();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('Token 模式明确限流时保留旧续登凭据，随后可手动恢复', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let limited = true;
    const refreshBodies: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/auth/v1/refresh') {
        refreshBodies.push(JSON.parse(String(init?.body)));
        const data = limited ? null : {
          tokenType: 'Bearer', accessToken: 'new-access', expiresIn: '15m',
          refreshToken: 'new-refresh', refreshExpiresAt: '2027-01-01T00:00:00Z',
        };
        return new Response(JSON.stringify({ code: limited ? 42900 : 0, message: 'ok', data }), {
          status: limited ? 429 : 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ code: 0, message: 'ok', data: { canUseApp: true } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }));
    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'token', baseUrl: '' });
    localStorage.setItem('srvf.auth.token', JSON.stringify({ refreshToken: 'old-refresh', refreshExpiresAt: '' }));
    const { useSession } = await import('@/auth/session');
    await useSession.getState().boot();
    expect(useSession.getState().bootRetryable).toBe(true);
    expect(JSON.parse(localStorage.getItem('srvf.auth.token') ?? '{}').refreshToken).toBe('old-refresh');
    limited = false;
    await useSession.getState().retryBoot();
    expect(useSession.getState().status).toBe('authenticated');
    expect(refreshBodies).toEqual([{ refreshToken: 'old-refresh' }, { refreshToken: 'old-refresh' }]);
    expect(JSON.parse(localStorage.getItem('srvf.auth.token') ?? '{}').refreshToken).toBe('new-refresh');
    useSession.getState().reset();
  });
});
