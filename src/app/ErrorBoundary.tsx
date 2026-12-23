import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/ui/Button';

// 路由懒加载失败时，路由器会先处理异常。手动重新载入可让浏览器重取失败的模块。
export function RouteFailure() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center" role="alert">
      <h1 className="text-lg font-semibold text-ink">页面未能加载</h1>
      <p className="max-w-[28em] text-sm text-ink-2">
        请检查网络后重新加载。如果刚才提交过，请先核对结果。
      </p>
      <div className="mt-2 flex gap-2">
        <Button variant="secondary" onClick={() => window.location.assign(import.meta.env.BASE_URL)}>回到首页</Button>
        <Button variant="primary" onClick={() => window.location.reload()}>重新加载</Button>
      </div>
    </main>
  );
}

/** 渲染错误的最后一道防线：不白屏，给出可恢复的动作。 */
export class ErrorBoundary extends Component<
  { children: ReactNode; fallback?: (error: Error, reset: () => void) => ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    if (import.meta.env.DEV) console.error('[SRVF] 未捕获的渲染错误', error.name, info.componentStack);
  }

  private reset = () => this.setState({ error: null });

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.reset);
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 px-6 text-center" role="alert">
        <h1 className="text-lg font-semibold text-ink">页面出了点问题</h1>
        <p className="max-w-[28em] text-sm text-ink-2">请重试或回到首页。如果刚提交过，请先核对结果。</p>
        {error.message && (
          <details className="max-w-[28em] text-sm text-ink-2">
            <summary className="cursor-pointer py-2">技术详情（仅排查用）</summary>
            <p className="wrap-anywhere">{/https?:|token|password|authorization|cookie|[A-Za-z0-9_-]{32,}/i.test(error.message) ? '错误信息可能包含隐私内容，已隐藏。' : error.message}</p>
          </details>
        )}
        <div className="mt-2 flex gap-2">
          <Button variant="secondary" onClick={this.reset}>
            重试
          </Button>
          <Button variant="primary" onClick={() => window.location.assign('/')}>
            回到首页
          </Button>
        </div>
      </div>
    );
  }
}
