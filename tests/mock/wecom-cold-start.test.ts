import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/auth/generation', () => ({
  readGeneration: async () => 'active:existing',
  writeGeneration: async () => undefined,
  onGenerationChanged: () => undefined,
}));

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
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input)).pathname;
    if (path === '/api/auth/v1/h5/refresh') {
      return new Response(JSON.stringify({ code: 10007, message: '续登凭证无效' }), { status: 401 });
    }
    if (path === '/api/auth/v1/h5/logout') {
      return new Response(JSON.stringify({ code: 0, data: null }), { status: 200 });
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
    await session.useSession.getState().boot();
    expect(session.useSession.getState().status).toBe('anonymous');
    expect(sessionStorage.getItem('srvf.app.wecom.skip-auto-login')).toBeNull();
    expect(wecom.claimWecomAutoLogin()).toBe(true);
  });

  it('用户主动退出后仍抑制自动重登', async () => {
    const { session, wecom } = await setup();
    await session.useSession.getState().logout();
    expect(sessionStorage.getItem('srvf.app.wecom.skip-auto-login')).toBe('1');
    expect(wecom.claimWecomAutoLogin()).toBe(false);
  });
});
