import { useEffect, useState } from 'react';
import { getSettings } from '@/api/settings';
import { Button } from '@/ui/Button';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router-dom';
import { queryClient } from '@/api/query';
import { ToastViewport } from '@/ui/Toast';
import { ErrorBoundary } from './ErrorBoundary';
import { router } from './router';
import { ThemeSync } from './ThemeSync';

type Startup = 'ready' | 'offline' | 'checking' | 'unreachable';

function initialStartup(): Startup {
  if (getSettings().source !== 'real') return 'ready';
  if (!navigator.onLine) return 'offline';
  return navigator.serviceWorker?.controller ? 'checking' : 'ready';
}

function StartupRouter() {
  // 缓存页可能在蜂窝网络下打开，而原站点仅在 Wi-Fi 可达。开始续登前先确认页面来源。
  const [phase, setPhase] = useState<Startup>(initialStartup);
  const [checked, setChecked] = useState(false);
  const waiting = phase !== 'ready';

  useEffect(() => {
    if (!waiting) return;
    const resume = () => setPhase(initialStartup());
    const offline = () => setPhase('offline');
    window.addEventListener('online', resume);
    window.addEventListener('offline', offline);
    resume();
    return () => {
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', offline);
    };
  }, [waiting]);

  useEffect(() => {
    if (phase !== 'checking') return;
    const controller = new AbortController();
    let current = true;
    const done = (reachable: boolean) => {
      if (!current) return;
      current = false;
      window.clearTimeout(timeout);
      setPhase(!navigator.onLine ? 'offline' : reachable ? 'ready' : 'unreachable');
    };
    const timeout = window.setTimeout(() => {
      controller.abort();
      done(false);
    }, 5000);
    // HEAD 仅访问本应用静态入口，不带回调参数、扫码片段或身份信息。业务请求仍走原客户端。
    const entry = new URL(import.meta.env.BASE_URL, window.location.origin);
    void fetch(entry, {
      method: 'HEAD', mode: 'same-origin', cache: 'no-store', credentials: 'omit',
      referrerPolicy: 'no-referrer', redirect: 'error', signal: controller.signal,
    }).then((response) => done(response.ok || response.status === 405), () => done(false));
    return () => {
      current = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [phase]);

  // 只在启动前等待。已打开的表单不卸载，已发出的请求不重放。
  if (!waiting) return <RouterProvider router={router} />;
  if (phase === 'checking') {
    return <main role="status" className="grid min-h-dvh place-items-center text-sm text-ink-2">正在连接队员端…</main>;
  }
  const offline = phase === 'offline';
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-lg font-semibold text-ink">{offline ? '网络已断开' : '暂时连不上队员端'}</h1>
      <p className="max-w-[28em] text-sm text-ink-2" role="status">
        {!offline ? '请检查网络，恢复后点下方按钮继续。已提交的操作请先核对结果。'
          : checked ? '仍未连接，请检查网络设置。' : '连接网络后会自动继续。已提交的操作请先核对结果。'}
      </p>
      <Button
        variant="primary"
        onClick={() => {
          setChecked(true);
          setPhase(initialStartup());
        }}
      >
        重新检查网络
      </Button>
    </main>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ThemeSync />
        <ToastViewport />
        <StartupRouter />
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
