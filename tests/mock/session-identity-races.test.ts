import { afterEach, expect, it, vi } from 'vitest';

it.each([
  ['login', false],
  ['login', true],
  ['bind', false],
  ['bind', true],
] as const)('real token scan %s callback across documents (account changed=%s)', async (intent, changed) => {
  const { api, useSession } = await setup();
  // Tab A leaves the origin. Tab B may commit a different account while A receives no messages.
  const { readScanGeneration } = await import('@/auth/scan-generation');
  const tokenMarkerAtDeparture = await readScanGeneration();
  if (changed) {
    vi.spyOn(api.auth, 'AuthControllerLogin').mockResolvedValueOnce({ data: oldToken } as never);
    await useSession.getState().loginWithPassword('other-tab', 'synthetic');
  }
  vi.resetModules();
  const fresh = await setup();
  const scanFragment = '#v2.synthetic';
  const bindingOnly = intent === 'bind';
  const exchange = vi.spyOn(fresh.api.auth, 'AuthControllerLoginByWecom').mockResolvedValueOnce({
    data: { bindingRequired: bindingOnly, session: bindingOnly ? null : oldToken, returnPath: '/attendance/scan', scanFragment },
  } as never);
  const result = fresh.useSession.getState().loginWithWecom('synthetic', 'synthetic', tokenMarkerAtDeparture, bindingOnly);
  try {
    if (changed) {
      await expect(result).rejects.toThrow('登录状态已变化');
      expect(exchange).not.toHaveBeenCalled();
    } else {
      await expect(result).resolves.toMatchObject({ scanFragment });
      expect(exchange).toHaveBeenCalledOnce();
    }
  } finally {
    fresh.useSession.getState().reset();
  }
});

it('guarded scan requests recheck the account after an async transport guard', async () => {
  const { api, authBridge, useSession } = await setup();
  const { withRequestIdentity } = await import('@/api/transport');
  const { advanceTokenScanGeneration, matchesTokenScanGeneration, ScanIdentityChangedError } = await import('@/auth/scan-generation');
  const original = advanceTokenScanGeneration();
  const fetchRequest = vi.fn();
  vi.stubGlobal('fetch', fetchRequest);
  let release!: () => void;
  authBridge.setIdentityGuard(() => new Promise<void>((resolve) => { release = resolve; }));
  const pending = withRequestIdentity(() => matchesTokenScanGeneration(original), () =>
    api.app.AppActivityPunchesControllerCheckIn('activity', 'session', {
      qrToken: 'synthetic', eventKey: 'synthetic',
    }));
  advanceTokenScanGeneration();
  release();
  try {
    await expect(pending).rejects.toBeInstanceOf(ScanIdentityChangedError);
    expect(fetchRequest).not.toHaveBeenCalled();
  } finally {
    useSession.getState().reset();
  }
});

it('token rotation during ordinary refresh preserves the scan generation', async () => {
  const { api, useSession, authBridge } = await setup();
  const { readScanGeneration } = await import('@/auth/scan-generation');
  vi.spyOn(api.auth, 'AuthControllerLogin').mockResolvedValueOnce({ data: oldToken } as never);
  const refresh = vi.spyOn(api.auth, 'AuthControllerRefresh').mockResolvedValueOnce({
    data: { ...oldToken, refreshToken: 'rotated-refresh' },
  } as never);
  await useSession.getState().loginWithPassword('same-user', 'synthetic');
  const departure = await readScanGeneration();
  try {
    await expect(authBridge.refresh()).resolves.toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
    await expect(readScanGeneration()).resolves.toBe(departure);
  } finally {
    useSession.getState().reset();
  }
});

vi.mock('@/auth/generation', () => ({ readGeneration: vi.fn(async () => 'active:original'), writeGeneration: vi.fn(async () => undefined), onGenerationChanged: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); vi.resetModules(); });

async function setup() {
  vi.stubGlobal('navigator', { ...navigator, locks: { request: (_name: string, _opt: unknown, run: () => Promise<unknown>) => run() } });
  const { useSettings } = await import('@/api/settings');
  useSettings.setState({ source: 'real', sessionMode: 'token', baseUrl: '' });
  const { api } = await import('@/api/client');
  const { authBridge } = await import('@/api/auth-bridge');
  const { useSession } = await import('@/auth/session');
  vi.spyOn(api.app, 'AppMeControllerGetMe').mockResolvedValue({ code: 0, message: 'ok', data: { userId: 'old-user', canUseApp: true } } as never);
  vi.spyOn(api.app, 'AppMeControllerGetMeCapabilities').mockResolvedValue({ code: 0, message: 'ok', data: {} } as never);
  return { api, authBridge, useSession };
}
const oldToken = { accessToken: 'old-access', refreshToken: 'old-refresh', refreshExpiresAt: '', expiresIn: '15m' };
it.each(['password', 'wecom', 'refresh', 'logout'] as const)('%s cannot overwrite a newer account after delayed response', async (kind) => {
  const { api, authBridge, useSession } = await setup();
  let finish!: (value: unknown) => void;
  const delayed = new Promise((resolve) => { finish = resolve; });
  let pending: Promise<unknown>;
  if (kind === 'password') {
    vi.spyOn(api.auth, 'AuthControllerLogin').mockReturnValueOnce(delayed as never);
    pending = useSession.getState().loginWithPassword('old-user', 'synthetic');
  } else if (kind === 'wecom') {
    vi.spyOn(api.auth, 'AuthControllerLoginByWecom').mockReturnValueOnce(delayed as never);
    pending = useSession.getState().loginWithWecom('synthetic', 'synthetic');
  } else if (kind === 'refresh') {
    localStorage.setItem('srvf.auth.token', JSON.stringify({ refreshToken: 'old-refresh', refreshExpiresAt: '' }));
    vi.spyOn(api.auth, 'AuthControllerRefresh').mockReturnValueOnce(delayed as never);
    pending = authBridge.refresh();
  } else {
    localStorage.setItem('srvf.auth.token', JSON.stringify({ refreshToken: 'old-refresh', refreshExpiresAt: '' }));
    vi.spyOn(api.auth, 'AuthControllerLogout').mockReturnValueOnce(delayed as never);
    pending = useSession.getState().logout();
  }
  await vi.waitFor(() => expect(kind === 'password' ? api.auth.AuthControllerLogin : kind === 'wecom' ? api.auth.AuthControllerLoginByWecom : kind === 'refresh' ? api.auth.AuthControllerRefresh : api.auth.AuthControllerLogout).toHaveBeenCalledOnce());
  authBridge.invalidateIdentity(); authBridge.setAccess('new-account-access');
  finish(kind === 'wecom' ? { data: { bindingRequired: false, session: oldToken, returnPath: '/' } } : { data: oldToken });
  await pending.catch(() => undefined);
  try { expect(authBridge.getAccess()).toBe('new-account-access'); }
  finally { useSession.getState().reset(); }
});
it.each(['h5', 'token'] as const)('real %s mode refuses sign in when Web Locks are unavailable', async (mode) => {
  vi.stubGlobal('navigator', { userAgent: 'synthetic' });
  const { useSettings } = await import('@/api/settings');
  useSettings.setState({ source: 'real', sessionMode: mode, baseUrl: '' });
  const { api } = await import('@/api/client');
  const send = mode === 'h5' ? vi.spyOn(api.auth, 'AuthControllerLoginH5') : vi.spyOn(api.auth, 'AuthControllerLogin');
  const { useSession } = await import('@/auth/session');
  await expect(useSession.getState().loginWithPassword('old-user', 'synthetic')).rejects.toThrow('当前浏览器无法同步登录状态，请更新浏览器后重试。');
  expect(send).not.toHaveBeenCalled();
  useSession.getState().reset();
});
it('refresh failure from an old identity does not notify unauthorized for the new account', async () => {
  const { authBridge, useSession } = await setup();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 40100, message: 'expired' }), { status: 401 })));
  let finish!: (value: boolean) => void;
  const refresh = vi.spyOn(authBridge, 'refresh').mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  vi.spyOn(authBridge, 'validateIdentity').mockResolvedValue(undefined);
  const unauthorized = vi.spyOn(authBridge, 'notifyUnauthorized');
  const { transport } = await import('@/api/transport');
  const pending = transport().json({ method: 'GET', path: '/api/app/v1/me' });
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  authBridge.invalidateIdentity(); authBridge.setAccess('new-account-access');
  finish(false);
  await expect(pending).rejects.toThrow('登录状态已变更');
  expect(unauthorized).not.toHaveBeenCalled();
  expect(authBridge.getAccess()).toBe('new-account-access');
  useSession.getState().reset();
});
it.each(['password', 'wecom', 'refresh', 'logout'] as const)('H5 %s delayed response preserves a newer identity', async (kind) => {
  const { api, authBridge, useSession } = await setup();
  const { useSettings } = await import('@/api/settings');
  useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
  let finish!: (value: unknown) => void;
  const delayed = new Promise((resolve) => { finish = resolve; });
  let pending: Promise<unknown>;
  let spy: ReturnType<typeof vi.spyOn>;
  if (kind === 'password') {
    spy = vi.spyOn(api.auth, 'AuthControllerLoginH5').mockReturnValueOnce(delayed as never);
    pending = useSession.getState().loginWithPassword('old-user', 'synthetic');
  } else if (kind === 'wecom') {
    spy = vi.spyOn(api.auth, 'AuthControllerLoginH5ByWecom').mockReturnValueOnce(delayed as never);
    pending = useSession.getState().loginWithWecom('synthetic', 'synthetic');
  } else if (kind === 'refresh') {
    spy = vi.spyOn(api.auth, 'AuthControllerRefreshH5').mockReturnValueOnce(delayed as never);
    pending = authBridge.refresh();
  } else {
    spy = vi.spyOn(api.auth, 'AuthControllerLogoutH5').mockReturnValueOnce(delayed as never);
    pending = useSession.getState().logout();
  }
  await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
  authBridge.invalidateIdentity(); authBridge.setAccess('new-account-access');
  finish(kind === 'wecom' ? { data: { bindingRequired: false, session: oldToken, returnPath: '/' } } : { data: { ...oldToken, tokenType: 'Bearer' } });
  await pending.catch(() => undefined);
  try { expect(authBridge.getAccess()).toBe('new-account-access'); }
  finally { useSession.getState().reset(); }
});
it('logout all response for an older account cannot clear a newer account', async () => {
  const { api, authBridge, useSession } = await setup();
  let finish!: (value: unknown) => void;
  const delayed = new Promise((resolve) => { finish = resolve; });
  const logout = vi.spyOn(api.auth, 'AuthControllerLogoutAll').mockReturnValueOnce(delayed as never);
  const pending = useSession.getState().logoutAll();
  await vi.waitFor(() => expect(logout).toHaveBeenCalledOnce());
  authBridge.invalidateIdentity(); authBridge.setAccess('new-account-access');
  finish({ data: { revokedCount: 1 } });
  await pending;
  expect(authBridge.getAccess()).toBe('new-account-access');
  useSession.getState().reset();
});
it('does not exchange a scan OAuth callback after another tab changed the H5 account', async () => {
  const { api, useSession } = await setup();
  const { useSettings } = await import('@/api/settings');
  const generation = await import('@/auth/generation');
  useSettings.setState({ source: 'real', sessionMode: 'h5', baseUrl: '' });
  vi.mocked(generation.readGeneration).mockResolvedValueOnce('active:other-tab');
  const exchange = vi.spyOn(api.auth, 'AuthControllerLoginH5ByWecom');
  await expect(useSession.getState().loginWithWecom('synthetic', 'synthetic', 'closed:scan-start'))
    .rejects.toThrow('登录状态已变化');
  expect(exchange).not.toHaveBeenCalled();
  expect(generation.writeGeneration).not.toHaveBeenCalled();
});
it('new identity sharing an old in-flight refresh is not logged out', async () => {
  const { api, authBridge, useSession } = await setup();
  localStorage.setItem('srvf.auth.token', JSON.stringify({ refreshToken: 'old-refresh', refreshExpiresAt: '' }));
  let finish!: (value: unknown) => void;
  const oldResponse = new Promise((resolve) => { finish = resolve; });
  const refresh = vi.spyOn(api.auth, 'AuthControllerRefresh').mockReturnValueOnce(oldResponse as never);
  const oldPending = authBridge.refresh();
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  authBridge.invalidateIdentity(); authBridge.setAccess('new-account-access');
  const unauthorized = vi.spyOn(authBridge, 'notifyUnauthorized');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 40100, message: 'expired' }), { status: 401 })));
  const { transport } = await import('@/api/transport');
  const newRequest = transport().json({ method: 'GET', path: '/api/app/v1/me' });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  finish({ data: oldToken });
  await oldPending.catch(() => undefined);
  await expect(newRequest).rejects.toThrow('登录状态已变化');
  expect(unauthorized).not.toHaveBeenCalled();
  expect(authBridge.getAccess()).toBe('new-account-access');
  useSession.getState().reset();
});
