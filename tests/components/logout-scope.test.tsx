import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import SettingsPage from '@/features/me/SettingsPage';
import { useSettings } from '@/api/settings';
import { useSession } from '@/auth/session';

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
  await expect(useSession.getState().logoutAll()).rejects.toThrow('服务端没有确认退出');
});
