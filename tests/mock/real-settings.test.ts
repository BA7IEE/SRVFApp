import { afterEach, describe, expect, it, vi } from 'vitest';

describe('真实站点数据源', () => {
  afterEach(() => {
    localStorage.removeItem('srvfapp.settings');
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('忽略浏览器里旧的演示数据和自定义接口配置', async () => {
    vi.stubEnv('VITE_DATA_SOURCE', 'real');
    vi.stubEnv('VITE_SESSION_MODE', 'h5');
    vi.stubEnv('VITE_API_BASE_URL', '');
    localStorage.setItem('srvfapp.settings', JSON.stringify({ state: { source: 'mock', sessionMode: 'token', baseUrl: 'https://example.invalid' }, version: 1 }));
    vi.resetModules();
    const { getSettings } = await import('@/api/settings');
    expect(getSettings()).toMatchObject({ source: 'real', sessionMode: 'h5', baseUrl: '' });
    getSettings().setSource('mock');
    getSettings().setBaseUrl('https://example.invalid');
    getSettings().setSessionMode('token');
    expect(getSettings()).toMatchObject({ source: 'real', sessionMode: 'h5', baseUrl: '' });
  });
});
