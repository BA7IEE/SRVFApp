import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

export type CardVariant = 'default' | 'tinted' | 'hero' | 'live';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** 去掉内边距，用于自己排版的列表 / 表格 / 封面卡片。 */
  flush?: boolean;
  /** 卡片视觉层级：default 白底微投影 · tinted 轻底面 · hero 盾标蓝强调卡 · live 现场进行中任务卡。 */
  variant?: CardVariant;
}

const CARD_VARIANT: Record<CardVariant, string> = {
  default: 'border border-hairline bg-surface shadow-card',
  tinted: 'border border-hairline bg-surface-2',
  hero: 'srvf-hero-surface border border-white/10 text-white',
  live: 'srvf-live-surface border border-danger/22',
};

/** 卡片：柔和微投影 + 半透明发丝边，兼顾现代触感与户外可读性。 */
export function Card({ flush = false, variant = 'default', className, children, ...rest }: CardProps) {
  return (
    <div
      className={cn('rounded-card', CARD_VARIANT[variant], !flush && 'p-4', className)}
      {...rest}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  title,
  subtitle,
  action,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-3', className)}>
      <div className="min-w-0">
        <h3 className="text-md font-semibold tracking-tight text-ink">{title}</h3>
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
        <div className="mb-2.5 flex items-center justify-between gap-3">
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
