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

// 移动网络显示在线，缓存的页面能打开，但同源测试站不可达。
describe('从已缓存的页面恢复', () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  function cached() {
    Object.defineProperty(navigator, 'serviceWorker', { value: { controller: {} }, configurable: true });
    window.history.replaceState({}, '', '/#/activities/demo/scan');
    return vi.spyOn(window, 'fetch');
  }

  afterEach(() => {
    if (original) Object.defineProperty(navigator, 'serviceWorker', original);
    else Reflect.deleteProperty(navigator, 'serviceWorker');
  });

  it('只有设备在线时，站点仍不可达不挂载登录流程，重试后回到原页', async () => {
    const request = cached().mockRejectedValue(new TypeError('unavailable'));
    open(true);
    expect(await screen.findByText('暂时连不上队员端')).toBeInTheDocument();
    expect(testEnv.boot).not.toHaveBeenCalled();
    const [href, options] = request.mock.calls.at(-1)!;
    const url = new URL(String(href), window.location.origin);
    expect(url.origin).toBe(window.location.origin);
    expect(url.search + url.hash).toBe('');
    expect(url.pathname).not.toMatch(/^\/api\//);
    expect(options).toEqual(expect.objectContaining({
      method: 'HEAD', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    }));
    request.mockResolvedValue(new Response(null, { status: 200 }));
    fireEvent.click(screen.getByRole('button', { name: '重新检查网络' }));
    expect(await screen.findByLabelText('报名草稿')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/activities/demo/scan');
  });

  it('明确离线时不探测，恢复蜂窝网络仍连不上原站点时不急着续登', async () => {
    const request = cached().mockResolvedValue(new Response(null, { status: 403 }));
    open(false);
    expect(request).not.toHaveBeenCalled();
    online = true;
    act(() => window.dispatchEvent(new Event('online')));
    expect(await screen.findByText('暂时连不上队员端')).toBeInTheDocument();
    expect(testEnv.boot).not.toHaveBeenCalled();
    request.mockResolvedValue(new Response(null, { status: 200 }));
    act(() => window.dispatchEvent(new Event('online')));
    expect(await screen.findByLabelText('报名草稿')).toBeInTheDocument();
  });

  it('网络再次中断后迟到的成功响应不启动页面', async () => {
    let finish!: (res: Response) => void;
    const request = cached().mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }));
    open(true);
    expect(testEnv.boot).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalled();
    online = false;
    act(() => window.dispatchEvent(new Event('offline')));
    await act(async () => finish(new Response(null, { status: 200 })));
    expect(screen.getByText('网络已断开')).toBeInTheDocument();
    expect(testEnv.boot).not.toHaveBeenCalled();
  });

  it('探测超时不触发业务请求，重试时即使站点不允许 HEAD 也可以进入', async () => {
    vi.useFakeTimers();
    try {
      const request = cached().mockImplementation(() => new Promise<Response>(() => {}));
      open(true);
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(screen.getByText('暂时连不上队员端')).toBeInTheDocument();
      expect(testEnv.boot).not.toHaveBeenCalled();
      request.mockResolvedValue(new Response(null, { status: 405 }));
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '重新检查网络' })));
      expect(screen.getByLabelText('报名草稿')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('没有缓存托管的入口直接启动，之后断网不发检查或重置草稿', () => {
    const request = vi.spyOn(window, 'fetch');
    open(true);
    expect(screen.getByLabelText('报名草稿')).toBeInTheDocument();
    act(() => window.dispatchEvent(new Event('offline')));
    expect(request).not.toHaveBeenCalled();
  });
});
