import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/cn';

/** 列表容器：精致圆角卡片 + 微投影 + 行间柔和发丝线。 */
export function List({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'divide-y divide-hairline overflow-hidden rounded-card border border-hairline bg-surface shadow-card',
        className,
      )}
    >
      {children}
    </div>
  );
}

export interface ListRowProps {
  title: ReactNode;
  subtitle?: ReactNode;
  /** 左侧：图标、头像等。 */
  leading?: ReactNode;
  /** 右侧：时间、状态徽标等。 */
  meta?: ReactNode;
  /** 右侧：补充信息（在箭头之前）。 */
  trailing?: ReactNode;
  to?: string;
  state?: unknown;
  onClick?: () => void;
  chevron?: boolean;
  disabled?: boolean;
  className?: string;
}

/** 标准列表行：左图标与信息、右状态与箭头，整行触控反馈流畅。 */
export function ListRow({
  title,
  subtitle,
  leading,
  meta,
  trailing,
  to,
  state,
  onClick,
  chevron,
  disabled,
  className,
}: ListRowProps) {
  const base = cn(
    'flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors',
    !disabled && (to || onClick) && 'active:bg-surface-2',
    disabled && 'opacity-50',
    className,
  );
  const showChevron = chevron ?? (!!to || !!onClick);
  const body = (
    <>
      {leading && <div className="shrink-0">{leading}</div>}
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-base font-medium wrap-anywhere text-ink">{title}</div>
        {subtitle && <div className="mt-0.5 line-clamp-3 text-sm wrap-anywhere text-ink-2">{subtitle}</div>}
      </div>
      {meta && <div className="shrink-0 text-right text-sm text-ink-2">{meta}</div>}
      {trailing && <div className="shrink-0">{trailing}</div>}
      {showChevron && <ChevronRight aria-hidden size={17} className="shrink-0 text-ink-3" />}
    </>
  );

  if (to && !disabled) {
    return (
      <Link to={to} state={state} className={base}>
        {body}
      </Link>
    );
  }
  if (onClick && !disabled) {
    return (
      <button type="button" onClick={onClick} className={base}>
        {body}
      </button>
    );
  }
  return <div className={base}>{body}</div>;
}
