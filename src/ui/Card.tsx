import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** 去掉内边距，用于自己排版的列表 / 表格。 */
  flush?: boolean;
}

/** 卡片只是「表面 + 发丝边」，不靠阴影分层。 */
export function Card({ flush = false, className, children, ...rest }: CardProps) {
  return (
    <div className={cn('rounded-card border border-hairline bg-surface', !flush && 'p-4', className)} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, action, className }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <h3 className="text-md font-semibold text-ink">{title}</h3>
        {subtitle && <p className="mt-0.5 text-sm text-ink-2">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** 页面分区：标题 + 可选说明 + 右侧动作。 */
export function Section({
  title,
  hint,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('px-4', className)}>
      {(title || action) && (
        <div className="mb-2.5 flex items-end justify-between gap-3">
          <div className="min-w-0">
            {title && <h2 className="text-lg font-semibold tracking-tight text-ink">{title}</h2>}
            {hint && <p className="mt-0.5 text-sm text-ink-2">{hint}</p>}
          </div>
          {action && <div className="shrink-0 text-sm">{action}</div>}
        </div>
      )}
      {children}
    </section>
  );
}
