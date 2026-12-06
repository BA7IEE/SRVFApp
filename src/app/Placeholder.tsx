import type { ReactNode } from 'react';
import { TopBar } from '@/ui/Nav';

/** 尚未实现的页面占位：保持路由可运行，域名实现后整文件替换。 */
export function Placeholder({ title, hint }: { title: string; hint?: string }) {
  return (
    <div>
      <TopBar title={title} back="/" />
      <div className="px-4 py-10 text-center">
        <p className="text-md font-medium text-ink">{title}</p>
        <p className="mt-1 text-sm text-ink-2">{hint ?? '此页面尚未实现'}</p>
      </div>
    </div>
  );
}

export function PlaceholderPage({ title, hint }: { title: string; hint?: string }): ReactNode {
  return <Placeholder title={title} hint={hint} />;
}
