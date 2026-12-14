import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/app/App';

const testEnv = vi.hoisted(() => ({ source: 'real', boot: vi.fn() }));
vi.mock('@/api/settings', () => ({ getSettings: () => ({ source: testEnv.source }) }));
vi.mock('@/app/ThemeSync', () => ({ ThemeSync: () => null }));
vi.mock('@/ui/Toast', () => ({ ToastViewport: () => null }));
vi.mock('@/app/router', () => ({ router: {} }));
vi.mock('react-router-dom', () => ({
  RouterProvider: () => {
    testEnv.boot();
    return <input aria-label="报名草稿" />;
  },
}));

let online: boolean;
function open(connected: boolean) {
  online = connected;
  vi.spyOn(window.navigator, 'onLine', 'get').mockImplementation(() => online);
  return render(<StrictMode><App /></StrictMode>);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  testEnv.boot.mockClear();
  testEnv.source = 'real';
});

describe('首次加载时设备已明确离线', () => {
  it('联网前不挂载登录或业务路由，恢复后在原地址进入', () => {
    window.history.replaceState({}, '', '/#/activities/demo/scan');
    open(false);
    expect(screen.getByText('网络已断开')).toBeInTheDocument();
    expect(testEnv.boot).not.toHaveBeenCalled();
    act(() => window.dispatchEvent(new Event('online')));
    expect(testEnv.boot).not.toHaveBeenCalled();
    online = true;
    act(() => window.dispatchEvent(new Event('online')));
    expect(screen.getByLabelText('报名草稿')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/activities/demo/scan');
  });

  it('手动重试也要确认网络，遗漏联网事件时仍可恢复', () => {
    open(false);
    const retry = screen.getByRole('button', { name: '重新检查网络' });
    fireEvent.click(retry);
    expect(testEnv.boot).not.toHaveBeenCalled();
    expect(screen.getByText(/仍未连接/)).toBeInTheDocument();
    online = true;
    fireEvent.click(retry);
    expect(screen.getByLabelText('报名草稿')).toBeInTheDocument();
  });

  it('正常启动后断网不卸载当前内容', () => {
    open(true);
    const draft = screen.getByLabelText('报名草稿');
    fireEvent.change(draft, { target: { value: '甲' } });
    online = false;
    act(() => window.dispatchEvent(new Event('offline')));
    expect(screen.getByLabelText('报名草稿')).toHaveValue('甲');
  });

  it('本地演示不依赖网络', () => {
    testEnv.source = 'mock';
    open(false);
    expect(screen.getByLabelText('报名草稿')).toBeInTheDocument();
  });
});
