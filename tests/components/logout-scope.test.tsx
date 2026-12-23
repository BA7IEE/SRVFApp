import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SettingsPage from '@/features/me/SettingsPage';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';
import { wecomAuthorizeBody, rememberWecomScanReturn } from '@/features/auth/wecom-flow';

const originalLogout = useSession.getState().logout;
afterEach(() => {
  cleanup();
  useSession.setState({ logout: originalLogout });
  useSettings.setState({ source: 'mock', sessionMode: 'h5' });
});

it('H5 不展示不能执行的退出全部设备操作', () => {
  useSettings.setState({ sessionMode: 'h5' });
  render(<MemoryRouter><SettingsPage /></MemoryRouter>);
  expect(screen.getByRole('button', { name: '退出登录' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '退出全部设备' })).not.toBeInTheDocument();
  expect(screen.getByText('退出登录只影响当前设备。')).toBeInTheDocument();
});

it('H5 退出请求未获服务端确认时不报告成功', async () => {
  useSettings.setState({ sessionMode: 'h5' });
  useSession.setState({ logout: vi.fn().mockResolvedValue(false) });
  await expect(useSession.getState().logoutAll()).rejects.toThrow('暂时无法确认其他设备的登录状态');
});

it('退出时清除当前标签待恢复的扫码目标', async () => {
  const expiry = Math.floor((Date.now() + 300_000) / 1000).toString(36);
  rememberWecomScanReturn(`/attendance/scan#v2.cmx1234567890123456789012.${expiry}.${'A'.repeat(22)}`);
  sessionStorage.setItem('srvf.app.wecom.intent', JSON.stringify({ returnTo: 'synthetic' }));
  expect(wecomAuthorizeBody('/attendance/scan').scanFragment).toBeDefined();
  useSession.setState({ logout: originalLogout });
  await useSession.getState().logout();
  expect(wecomAuthorizeBody('/attendance/scan').scanFragment).toBeUndefined();
  expect(sessionStorage.getItem('srvf.app.wecom.intent')).toBeNull();
});
