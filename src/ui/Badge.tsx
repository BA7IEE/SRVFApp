import type { ButtonHTMLAttributes, HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';
import type { Tone } from '@/lib/labels';

const TONE_CLASS: Record<Tone, string> = {
  neutral: 'bg-surface-3/90 text-ink-2',
  brand: 'bg-danger-tint text-danger-ink',
  navy: 'bg-navy-tint text-navy',
  ok: 'bg-ok-tint text-ok-ink',
  warn: 'bg-warn-tint text-warn-ink',
  danger: 'bg-danger-tint text-danger-ink',
  gold: 'bg-gold-tint text-gold-ink',
};

/** 每种语气一个固定形状：状态不靠颜色单独表意。 */
function Glyph({ tone }: { tone: Tone }) {
  const base = 'shrink-0';
  switch (tone) {
    case 'ok':
      return <span aria-hidden className={cn(base, 'size-1.5 rounded-full bg-current')} />;
    case 'warn':
    case 'gold':
      return <span aria-hidden className={cn(base, 'size-1.5 rounded-full border-[1.5px] border-current')} />;
    case 'brand':
      return <span aria-hidden className={cn(base, 'size-1.5 rounded-full bg-current animate-live-dot')} />;
    case 'danger':
      return <span aria-hidden className={cn(base, 'size-1.5 rounded-[1.5px] bg-current')} />;
    case 'navy':
      return <span aria-hidden className={cn(base, 'size-1.5 rotate-45 rounded-[1px] bg-current')} />;
    default:
      return <span aria-hidden className={cn(base, 'h-[1.5px] w-2 rounded-full bg-current')} />;
  }
}

export function StatusBadge({
  tone = 'neutral',
  size = 'sm',
  children,
  className,
}: {
  tone?: Tone;
  size?: 'sm' | 'md';
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full font-semibold whitespace-nowrap',
        size === 'sm' ? 'h-6 px-2.5 text-xs' : 'h-7 px-3 text-sm',
        TONE_CLASS[tone],
        className,
      )}
    >
      <Glyph tone={tone} />
      {children}
    </span>
  );
}

/** 中性小标签：类型、角色等非状态信息。 */
export function Tag({ children, className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center rounded-full bg-surface-2 px-2.5 text-xs font-medium text-ink-2 ring-1 ring-inset ring-hairline whitespace-nowrap',
        className,
      )}
      {...rest}
    >
      {children}
    </span>
  );
}

export interface ChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
  count?: number;
}

/** 筛选胶囊：选中用品牌深蓝清晰反馈，保持 44px 触控高度。 */
export function Chip({ selected = false, count, className, children, type = 'button', ...rest }: ChipProps) {
  return (
    <button
      type={type}
      aria-pressed={selected}
      className={cn(
        'inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium whitespace-nowrap transition-all duration-150',
        selected
          ? 'border-brand bg-brand text-white shadow-xs'
          : 'border-hairline bg-surface text-ink-2 shadow-[0_1px_2px_rgb(13_24_41/0.03)] active:bg-surface-2',
        className,
      )}
      {...rest}
    >
      {children}
      {count !== undefined && (
        <span className={cn('text-xs tabular', selected ? 'text-white/80' : 'text-ink-3')}>{count}</span>
      )}
    </button>
  );
}

/** 行内状态点：配合文字使用。 */
export function Dot({ tone = 'neutral', className }: { tone?: Tone; className?: string }) {
  const color: Record<Tone, string> = {
    neutral: 'bg-ink-3',
    brand: 'bg-brand',
    navy: 'bg-navy',
    ok: 'bg-ok',
    warn: 'bg-warn',
    danger: 'bg-danger',
    gold: 'bg-gold',
  };
  return (
    <span aria-hidden className={cn('inline-block size-1.5 shrink-0 rounded-full', color[tone], className)} />
  );
}
