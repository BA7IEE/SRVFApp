import { cn } from '@/lib/cn';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  disabled?: boolean;
}

/** 分段控件：同一层级的互斥视图切换（列表的「开放报名 / 我的 / 全部」）。 */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        'grid auto-cols-fr grid-flow-col gap-1 rounded-[14px] border border-hairline bg-surface-3/85 p-1',
        className,
      )}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'min-h-11 min-w-0 rounded-[10px] px-2 py-1.5 text-sm leading-snug transition-all duration-150 disabled:opacity-40',
              selected
                ? 'bg-surface font-semibold text-ink shadow-[0_1px_3px_rgb(13_24_41/0.12),0_1px_1px_rgb(13_24_41/0.06)]'
                : 'font-medium text-ink-2 active:bg-surface/60',
            )}
          >
            {option.label}
            {option.count !== undefined && (
              <span className={cn('ml-1 text-xs tabular', selected ? 'text-navy' : 'text-ink-3')}>
                {option.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** 下划线标签页：详情页的多个面板，可横向滚动。 */
export function Tabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        'no-scrollbar flex overflow-x-auto border-b border-hairline bg-surface/60 px-1',
        className,
      )}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'relative min-h-11 shrink-0 px-4 py-3 text-base whitespace-nowrap transition-colors disabled:opacity-40',
              selected ? 'font-semibold text-navy' : 'font-medium text-ink-2 active:text-ink',
            )}
          >
            {option.label}
            {option.count !== undefined && (
              <span className={cn('ml-1 text-xs tabular', selected ? 'text-navy' : 'text-ink-3')}>
                {option.count}
              </span>
            )}
            <span
              aria-hidden
              className={cn(
                'absolute inset-x-3.5 bottom-0 h-[2.5px] rounded-full transition-colors',
                selected ? 'bg-brand' : 'bg-transparent',
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
