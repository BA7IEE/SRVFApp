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

function StartupRouter() {
  // 只拦截离线冷启动。已打开的页面断网时保留表单，也不重试已经发出的请求。
  const [waiting, setWaiting] = useState(() => getSettings().source === 'real' && navigator.onLine === false);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    if (!waiting) return;
    const resume = () => {
      if (navigator.onLine) setWaiting(false);
    };
    window.addEventListener('online', resume);
    resume();
    return () => window.removeEventListener('online', resume);
  }, [waiting]);

  if (!waiting) return <RouterProvider router={router} />;
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-lg font-semibold text-ink">网络已断开</h1>
      <p className="max-w-[28em] text-sm text-ink-2" role="status">
        {checked ? '仍未连接，请检查网络设置。' : '连接网络后会自动继续。已提交的操作请先核对结果。'}
      </p>
      <Button
        variant="primary"
        onClick={() => {
          if (navigator.onLine) setWaiting(false);
          else setChecked(true);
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
