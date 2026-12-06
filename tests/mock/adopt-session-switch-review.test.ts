import { afterEach, expect, it, vi } from 'vitest';
import { authBridge } from '@/api/auth-bridge';
import { useSettings } from '@/api/settings';

vi.mock('@/auth/generation', () => ({
  readGeneration: vi.fn(async () => 'active:original'),
  writeGeneration: vi.fn(async () => undefined),
  onGenerationChanged: vi.fn(),
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); authBridge.setAccess(null); localStorage.clear(); });

it('does not adopt an old binding response after another account takes over while waiting for the lock', async () => {
  useSettings.setState({ source: 'real', sessionMode: 'token', baseUrl: '' });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const request = vi.fn((_name: string, _options: unknown, run: () => Promise<unknown>) => gate.then(run));
  vi.stubGlobal('navigator', { ...navigator, locks: { request } });
  const { api } = await import('@/api/client');
  vi.spyOn(api.app, 'AppMeControllerGetMe').mockResolvedValue({ code: 0, message: 'ok', data: { userId: 'old-bound-user', canUseApp: true } } as never);
  vi.spyOn(api.app, 'AppMeControllerGetMeCapabilities').mockResolvedValue({ code: 0, message: 'ok', data: {} } as never);
  const { useSession } = await import('@/auth/session');
  const adoption = useSession.getState().adoptSession({ accessToken: 'old-binding-access', refreshToken: 'old-binding-refresh', refreshExpiresAt: '', expiresIn: '15m' } as never);
  await Promise.resolve();
  expect(request).toHaveBeenCalledOnce();
  authBridge.invalidateIdentity();
  authBridge.setAccess('new-account-access');
  release();
  try {
    await adoption.catch(() => undefined);
    expect(authBridge.getAccess()).toBe('new-account-access');
  } finally { useSession.getState().reset(); }
});
