import type { H5SessionResponseDto } from '@/api/generated/auth/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const shared = vi.hoisted(() => ({ marker: 'active:existing' }));
vi.mock('@/auth/generation', () => ({
  readGeneration: async () => shared.marker,
  writeGeneration: async (value: string) => { shared.marker = value; },
  onGenerationChanged: () => undefined,
}));

// vi.resetModules 会重新创建会话模块，但不会注销旧页面的频道。
// 同一用例内保留真实的跨页消息，结束后关闭所有频道，避免干扰下一次启动。
const tabChannels = new Set<BroadcastChannel>();
beforeEach(() => {
  if (typeof BroadcastChannel === 'undefined') return;
  const NativeChannel = BroadcastChannel;
  const scope = crypto.randomUUID();
  vi.stubGlobal('BroadcastChannel', class extends NativeChannel {
    constructor(name: string) {
      super(`${scope}:${name}`);
      tabChannels.add(this);
    }
  });
});

afterEach(() => {
  for (const channel of tabChannels) channel.close();
  tabChannels.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  localStorage.removeItem('srvf.auth.token');
  shared.marker = 'active:existing';
});

describe('连续重载与续登限流', () => {
  it('等待恢复身份期间暂停后台续登，不擅自轮换凭据', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (new URL(String(input)).pathname === '/api/auth/v1/h5/refresh') {
        refreshes += 1;
        return new Response(JSON.stringify({ code: 0, data: { tokenType: 'Bearer', accessToken: 'access', expiresIn: '15m' } }), { status: 200 });
      }
      throw new TypeError('offline');
    }));
    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    await useSession.getState().boot();
    expect(useSession.getState().bootRetryable).toBe(true);
    await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
    expect(refreshes).toBe(1);
    useSession.getState().reset();
  });
  it('续登成功后身份读取临时失败，仅重试身份读取而不再轮换凭证', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let unavailable = true;
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/auth/v1/h5/refresh') {
        refreshes += 1;
        return new Response(JSON.stringify({ code: 0, data: { tokenType: 'Bearer', accessToken: 'access', expiresIn: '15m' } }), { status: 200 });
      }
      if (path === '/api/app/v1/me' || path === '/api/app/v1/me/capabilities') {
        if (unavailable) throw new TypeError('offline');
        return new Response(JSON.stringify({ code: 0, data: { canUseApp: true } }), { status: 200 });
      }
      throw new Error(`unexpected request ${path}`);
    }));
    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    await useSession.getState().boot();
    expect(useSession.getState().status).toBe('anonymous');
    expect(useSession.getState().bootRetryable).toBe(true);
    expect(shared.marker).toBe('active:existing');
    unavailable = false;
    await useSession.getState().retryBoot();
    expect(useSession.getState().status).toBe('authenticated');
    expect(refreshes).toBe(1);
    expect(shared.marker).toBe('active:existing');
    useSession.getState().reset();
  });

  it('身份读取恢复期间收到 401，不重放续登并要求重新登录', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let status = 503;
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/auth/v1/h5/refresh') {
        refreshes += 1;
        return new Response(JSON.stringify({ code: 0, data: { tokenType: 'Bearer', accessToken: 'access', expiresIn: '15m' } }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: status === 401 ? 40100 : 50000, message: 'unavailable' }), { status });
    }));
    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    await useSession.getState().boot();
    expect(useSession.getState().bootRetryable).toBe(true);
    status = 401;
    await useSession.getState().retryBoot();
    expect(refreshes).toBe(1);
    expect(useSession.getState().status).toBe('anonymous');
    expect(useSession.getState().bootRetryable).toBe(false);
    useSession.getState().reset();
  });

  it('登录已成功但身份读取失败时只重试读取，不重放登录请求', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let unavailable = true;
    let logins = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/auth/v1/h5/login') {
        logins += 1;
        return new Response(JSON.stringify({ code: 0, data: { tokenType: 'Bearer', accessToken: 'access', expiresIn: '15m' } }), { status: 200 });
      }
      if (unavailable) throw new TypeError('offline');
      return new Response(JSON.stringify({ code: 0, data: { canUseApp: true } }), { status: 200 });
    }));
    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    await expect(useSession.getState().loginWithPassword('test', 'password')).rejects.toThrow();
    expect(useSession.getState().bootRetryable).toBe(true);
    expect(shared.marker).toMatch(/^active:/);
    unavailable = false;
    await useSession.getState().retryBoot();
    expect(useSession.getState().status).toBe('authenticated');
    expect(logins).toBe(1);
    useSession.getState().reset();
  });

  it('身份恢复前其他标签已退出或切换账号时，禁止接管原会话', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let identityRequests = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/auth/v1/h5/refresh') {
        return new Response(JSON.stringify({ code: 0, data: { tokenType: 'Bearer', accessToken: 'access', expiresIn: '15m' } }), { status: 200 });
      }
      identityRequests += 1;
      throw new TypeError('offline');
    }));
    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    await useSession.getState().boot();
    expect(useSession.getState().bootRetryable).toBe(true);
    const before = identityRequests;
    shared.marker = 'active:different-account';
    await useSession.getState().retryBoot();
    expect(identityRequests).toBe(before);
    expect(useSession.getState().status).toBe('anonymous');
    expect(useSession.getState().bootRetryable).toBe(false);
    useSession.getState().reset();
  });

  it('身份响应正文尚未解析时退出并切换账号，旧响应不能覆盖新会话', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    let identityRequests = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/auth/v1/h5/refresh') {
        return new Response(JSON.stringify({ code: 0, data: { tokenType: 'Bearer', accessToken: 'old-access', expiresIn: '15m' } }), { status: 200 });
      }
      identityRequests += 1;
      const response = new Response('', { status: 200 });
      response.text = async () => { await blocked; return JSON.stringify({ code: 0, data: { canUseApp: true } }); };
      return response;
    }));
    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    const { authBridge } = await import('@/api/auth-bridge');
    const boot = useSession.getState().boot();
    await vi.waitFor(() => expect(identityRequests).toBeGreaterThanOrEqual(2));
    useSession.getState().reset();
    authBridge.setAccess('new-access');
    useSession.setState({ status: 'authenticated', me: null });
    release();
    await boot;
    expect(useSession.getState().status).toBe('authenticated');
    expect(useSession.getState().me).toBeNull();
    expect(authBridge.getAccess()).toBe('new-access');
    useSession.getState().reset();
  });

  it('身份恢复完成瞬间切换账号，不能重新装回旧 access', async () => {
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    let unavailable = true;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/auth/v1/h5/refresh') {
        return new Response(JSON.stringify({ code: 0, data: { tokenType: 'Bearer', accessToken: 'old-access', expiresIn: '15m' } }), { status: 200 });
      }
      if (unavailable) throw new TypeError('offline');
      return new Response(JSON.stringify({ code: 0, data: { canUseApp: true } }), { status: 200 });
    }));
    vi.resetModules();
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    const { authBridge } = await import('@/api/auth-bridge');
    await useSession.getState().boot();
    expect(useSession.getState().bootRetryable).toBe(true);
    unavailable = false;
    let switched = false;
    const unsubscribe = useSession.subscribe((state) => {
      if (state.status === 'authenticated' && !switched) {
        switched = true;
        useSession.getState().reset();
        authBridge.setAccess('new-access');
        useSession.setState({ status: 'authenticated', me: null });
      }
    });
    await useSession.getState().retryBoot();
    unsubscribe();
    expect(switched).toBe(true);
    expect(authBridge.getAccess()).toBe('new-access');
    expect(useSession.getState().me).toBeNull();
    useSession.getState().reset();
  });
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

describe('换网后跨标签同步排队', () => {
  function refreshResponse() {
    const tokenType: H5SessionResponseDto['tokenType'] = 'Bearer';
    const data: H5SessionResponseDto = { tokenType, accessToken: crypto.randomUUID(), expiresIn: '15m' };
    return new Response(JSON.stringify({ code: 0, data }));
  }

  async function setup() {
    vi.useFakeTimers();
    const { useSettings } = await import('@/api/settings');
    useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    const refresh = vi.fn(() => Promise.resolve(refreshResponse()));
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/auth/v1/h5/refresh') return refresh();
      if (path === '/api/app/v1/me' || path === '/api/app/v1/me/capabilities') {
        return Promise.resolve(new Response(JSON.stringify({ code: 0, data: { canUseApp: true } })));
      }
      throw new Error('意外的业务请求');
    }));
    return { useSession, refresh };
  }

  it.each([true, false])('启动排队超时可显式重试，过期的回调不发续登请求，支持中止=%s', async (supportsAbort) => {
    let wait = true;
    let delayed!: () => Promise<unknown>;
    let signal: AbortSignal | undefined;
    const request = vi.fn((_key: string, options: LockOptions, run: () => Promise<unknown>) => {
      if (!wait) return run();
      signal = options.signal ?? undefined;
      return new Promise((resolve, reject) => {
        delayed = async () => { await run().then(resolve, reject); };
        if (supportsAbort) signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    vi.stubGlobal('navigator', { ...navigator, locks: { request } });
    const { useSession, refresh } = await setup();
    const boot = useSession.getState().boot();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(useSession.getState().status).toBe('anonymous');
    await boot;
    expect(signal?.aborted).toBe(true);
    expect(useSession.getState().bootRetryable).toBe(true);
    expect(useSession.getState().bootError).toContain('其他队员端页面');
    expect(shared.marker).toBe('active:existing');
    expect(refresh).not.toHaveBeenCalled();
    wait = false;
    await Promise.all([useSession.getState().retryBoot(), useSession.getState().retryBoot()]);
    await delayed();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(2);
    expect(useSession.getState().status).toBe('authenticated');
    expect(useSession.getState().bootError).toBeNull();
    expect(shared.marker).toBe('active:existing');
    useSession.getState().reset();
  });

  it('超时后另一页已退出，点恢复不能重新启用已结束的会话', async () => {
    let wait = true;
    vi.stubGlobal('navigator', {
      ...navigator, locks: { request: (_key: string, options: LockOptions, run: () => Promise<unknown>) =>
        wait ? new Promise((_, reject) => options.signal?.addEventListener('abort', () => reject(new Error('cancelled')))) : run() },
    });
    const { useSession, refresh } = await setup();
    const boot = useSession.getState().boot();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(useSession.getState().bootSyncBlocked).toBe(true);
    await boot;
    shared.marker = 'closed:another-tab';
    wait = false;
    await useSession.getState().retryBoot();
    expect(useSession.getState().status).toBe('anonymous');
    expect(useSession.getState().bootSyncBlocked).toBe(false);
    expect(useSession.getState().bootRetryable).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(shared.marker).toBe('closed:another-tab');
    useSession.getState().reset();
  });

  it('已经开始的续登不受排队计时影响，不取消、不并发重放', async () => {
    vi.stubGlobal('navigator', {
      ...navigator, locks: { request: (_key: string, _options: LockOptions, run: () => Promise<unknown>) => run() },
    });
    const { useSession, refresh } = await setup();
    let finish!: (response: Response) => void;
    refresh.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const boot = useSession.getState().boot();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(useSession.getState().status).toBe('booting');
    expect(useSession.getState().bootRetryable).toBe(false);
    await useSession.getState().retryBoot();
    expect(refresh).toHaveBeenCalledTimes(1);
    finish(refreshResponse());
    await boot;
    expect(useSession.getState().status).toBe('authenticated');
    expect(refresh).toHaveBeenCalledTimes(1);
    useSession.getState().reset();
  });
});
