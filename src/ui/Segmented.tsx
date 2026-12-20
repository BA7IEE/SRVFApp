import { cn } from '@/lib/cn';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  disabled?: boolean;
}

/** 分段控件：同一层级的互斥视图切换（列表的「可报名 / 我的 / 全部」）。 */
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
    <div role="radiogroup" aria-label={ariaLabel} className={cn('grid auto-cols-fr grid-flow-col gap-1 rounded-[12px] bg-surface-3 p-1', className)}>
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
              'min-h-11 min-w-0 rounded-[9px] px-1.5 py-1.5 text-sm leading-snug font-medium transition-colors disabled:opacity-40',
              selected ? 'bg-surface text-ink shadow-[0_1px_2px_rgb(10_20_38/0.12)]' : 'text-ink-2 active:bg-surface-2',
            )}
          >
            {option.label}
            {option.count !== undefined && <span className={cn('ml-1 text-xs tabular', selected ? 'text-ink-2' : 'text-ink-3')}>{option.count}</span>}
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
    <div role="group" aria-label={ariaLabel} className={cn('no-scrollbar flex overflow-x-auto border-b border-hairline', className)}>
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
              'relative min-h-11 shrink-0 px-4 py-3 text-base font-medium whitespace-nowrap transition-colors disabled:opacity-40',
              selected ? 'text-ink' : 'text-ink-2',
            )}
          >
            {option.label}
            {option.count !== undefined && <span className="ml-1 text-xs text-ink-3 tabular">{option.count}</span>}
            <span aria-hidden className={cn('absolute inset-x-3 bottom-0 h-[2px] rounded-full', selected ? 'bg-brand' : 'bg-transparent')} />
          </button>
        );
      })}
    </div>
  );
}
