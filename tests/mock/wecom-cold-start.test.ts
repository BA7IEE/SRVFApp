import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const shared = vi.hoisted(() => ({ marker: 'active:existing', writes: [] as string[], messages: [] as unknown[] }));

vi.mock('@/auth/generation', () => ({
  readGeneration: async () => shared.marker,
  writeGeneration: async (value: string) => { shared.marker = value; shared.writes.push(value); },
  onGenerationChanged: () => undefined,
}));

beforeEach(() => { shared.marker = 'active:existing'; shared.writes = []; shared.messages = []; });

afterEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

async function setup() {
  vi.stubGlobal('navigator', {
    userAgent: 'Mozilla/5.0 wxwork',
    locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
  });
  vi.stubGlobal('BroadcastChannel', class {
    onmessage: ((event: MessageEvent) => void) | null = null;
    postMessage(value: unknown) { shared.messages.push(value); }
  });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/auth/v1/h5/refresh') {
      return new Response(JSON.stringify({ code: 10007, message: '续登凭证无效' }), { status: 401 });
    }
    if (path === '/api/auth/v1/h5/logout') {
      return new Response(JSON.stringify({ code: 0, data: null }), { status: 200 });
    }
    if (path === '/api/app/v1/me') {
      return new Response(JSON.stringify({ code: 40100, message: '登录状态已失效' }), { status: 401 });
    }
    throw new Error(`unexpected request ${path}`);
  }));
  const settings = await import('@/api/settings');
  settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
  const session = await import('@/auth/session');
  const wecom = await import('@/features/auth/wecom-flow');
  return { session, wecom };
}

describe('企业微信新标签续登', () => {
  it('明确 401/10007 时仍允许首次静默授权', async () => {
    const { session, wecom } = await setup();
    localStorage.setItem('srvf.auth.token', 'other-tab-token');
    await session.useSession.getState().boot();
    expect(session.useSession.getState().status).toBe('anonymous');
    expect(shared.marker).toBe('active:existing');
    expect(shared.writes).toEqual([]);
    expect(shared.messages).toEqual([]);
    expect(localStorage.getItem('srvf.auth.token')).toBe('other-tab-token');
    expect(sessionStorage.getItem('srvf.app.wecom.skip-auto-login')).toBeNull();
    expect(wecom.claimWecomAutoLogin()).toBe(true);
  });

  it('用户主动退出后仍抑制自动重登', async () => {
    const { session, wecom } = await setup();
    await session.useSession.getState().logout();
    expect(sessionStorage.getItem('srvf.app.wecom.skip-auto-login')).toBe('1');
    expect(shared.marker).toMatch(/^closed:/);
    expect(shared.messages).toContainEqual({ type: 'logout' });
    expect(wecom.claimWecomAutoLogin()).toBe(false);
  });

  it('受保护请求并发遇到 10007 时也不广播或清掉其他标签的凭证', async () => {
    const { session } = await setup();
    const { authBridge } = await import('@/api/auth-bridge');
    const { transport } = await import('@/api/transport');
    localStorage.setItem('srvf.auth.token', 'other-tab-token');
    authBridge.setAccess('stale-local-access');
    const results = await Promise.allSettled([
      transport().json({ method: 'GET', path: '/api/app/v1/me' }),
      transport().json({ method: 'GET', path: '/api/app/v1/me' }),
    ]);
    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    expect(session.useSession.getState().status).toBe('anonymous');
    expect(shared.writes).toEqual([]);
    expect(shared.messages).toEqual([]);
    expect(localStorage.getItem('srvf.auth.token')).toBe('other-tab-token');
  });

  it('其他标签建立新会话后，本标签可恢复而不重放旧凭证', async () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 wxwork',
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => run() },
    });
    const channels: Array<{ onmessage: ((event: MessageEvent) => void) | null }> = [];
    vi.stubGlobal('BroadcastChannel', class {
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor() { channels.push(this); }
      postMessage(value: unknown) { shared.messages.push(value); }
    });
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const endpoint = new URL(String(input)).pathname;
      if (endpoint === '/api/auth/v1/h5/refresh') {
        refreshes += 1;
        return refreshes === 1
          ? new Response(JSON.stringify({ code: 10007, message: '续登凭证无效' }), { status: 401 })
          : new Response(JSON.stringify({ code: 0, data: { tokenType: 'Bearer', accessToken: 'new-session-access', expiresIn: '15m' } }), { status: 200 });
      }
      if (endpoint === '/api/app/v1/me' || endpoint === '/api/app/v1/me/capabilities') {
        return new Response(JSON.stringify({ code: 0, data: { canUseApp: true } }), { status: 200 });
      }
      throw new Error(`unexpected request ${endpoint}`);
    }));
    const settings = await import('@/api/settings');
    settings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const { useSession } = await import('@/auth/session');
    await useSession.getState().boot();
    expect(useSession.getState().status).toBe('anonymous');
    shared.marker = 'active:new-login';
    channels[0]?.onmessage?.({ data: { type: 'login' } } as MessageEvent);
    await vi.waitFor(() => expect(useSession.getState().status).toBe('authenticated'));
    expect(refreshes).toBe(2);
    expect(shared.messages).not.toContainEqual({ type: 'logout' });
    useSession.getState().reset();
  });

  it('两个标签串行续登时，无 Cookie 标签的 10007 不关闭另一个标签的共享会话', async () => {
    let chain = Promise.resolve<unknown>(undefined);
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 wxwork',
      locks: { request: (_name: string, _options: unknown, run: () => Promise<unknown>) => {
        const next = chain.then(run);
        chain = next.catch(() => undefined);
        return next;
      } },
    });
    vi.stubGlobal('BroadcastChannel', class {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage(value: unknown) { shared.messages.push(value); }
    });
    let release!: () => void;
    let firstStarted!: () => void;
    const blocker = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { firstStarted = resolve; });
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const endpoint = new URL(String(input)).pathname;
      if (endpoint === '/api/auth/v1/h5/refresh') {
        refreshes += 1;
        if (refreshes === 1) {
          firstStarted();
          await blocker;
          return new Response(JSON.stringify({ code: 10007, message: '续登凭证无效' }), { status: 401 });
        }
        return new Response(JSON.stringify({ code: 0, data: { tokenType: 'Bearer', accessToken: 'other-tab-access', expiresIn: '15m' } }), { status: 200 });
      }
      if (endpoint === '/api/app/v1/me' || endpoint === '/api/app/v1/me/capabilities') {
        return new Response(JSON.stringify({ code: 0, data: { canUseApp: true } }), { status: 200 });
      }
      throw new Error(`unexpected request ${endpoint}`);
    }));
    const firstSettings = await import('@/api/settings');
    firstSettings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const first = await import('@/auth/session');
    vi.resetModules();
    const secondSettings = await import('@/api/settings');
    secondSettings.useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    const second = await import('@/auth/session');
    const firstBoot = first.useSession.getState().boot();
    await started;
    const secondBoot = second.useSession.getState().boot();
    await Promise.resolve();
    expect(refreshes).toBe(1);
    release();
    await Promise.all([firstBoot, secondBoot]);
    expect(refreshes).toBe(2);
    expect(first.useSession.getState().status).toBe('anonymous');
    expect(second.useSession.getState().status).toBe('authenticated');
    expect(shared.marker).toBe('active:existing');
    expect(shared.messages).not.toContainEqual({ type: 'logout' });
    first.useSession.getState().reset();
    second.useSession.getState().reset();
  });
});
