import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/cn';

type Option<T extends string> = { value: T; label: string; count?: number | null };

export function FilterBar<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  primary,
}: {
  label: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  primary: readonly T[];
}) {
  const [open, setOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const main = primary.map((key) => options.find((o) => o.value === key)).filter((o) => o !== undefined);
  const extra = options.filter((o) => !primary.includes(o.value));
  const active = extra.find((o) => o.value === value);
  const content = (o: Option<T>) => (
    <span className="inline-flex flex-wrap items-center justify-center gap-x-1">
      <span className="whitespace-nowrap">{o.label}</span>
      {o.count != null && <span className="text-xs opacity-75 tabular">{o.count}</span>}
    </span>
  );

  function option(o: Option<T>, inMenu = false) {
    const chosen = o.value === value;
    return (
      <button
        type="button"
        key={o.value}
        aria-label={o.value === '' ? o.label : undefined}
        aria-description={o.value === '' && o.count != null ? String(o.count) + ' 条报名' : undefined}
        disabled={disabled}
        aria-pressed={chosen}
        className={cn(
          'relative min-h-11 min-w-11 px-2 text-sm transition-colors disabled:opacity-50',
          inMenu
            ? cn(
                'rounded-[10px] px-3',
                chosen ? 'bg-brand-tint font-semibold text-navy' : 'text-ink-2 active:bg-surface-2',
              )
            : cn(
                'border-b-2',
                chosen ? 'border-brand font-semibold text-navy' : 'border-transparent font-medium text-ink-2',
              ),
        )}
        onClick={() => {
          if (!primary.includes(o.value)) more.current?.focus();
          setOpen(false);
          onChange(o.value);
        }}
      >
        {content(o)}
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-label={label}
      className="px-4"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          setOpen(false);
          more.current?.focus();
        }
      }}
    >
      <div className="flex items-stretch justify-between gap-x-1 border-b border-hairline">
        {main.map((item) => option(item, false))}
        <button
          type="button"
          ref={more}
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            'inline-flex min-h-11 min-w-11 items-center justify-center gap-0.5 border-b-2 px-1.5 text-sm transition-colors',
            active ? 'border-brand font-semibold text-navy' : 'border-transparent font-medium text-ink-2',
          )}
          onClick={() => setOpen(!open)}
        >
          {active ? content(active) : '更多'}
          <ChevronDown
            size={14}
            aria-hidden
            className={cn('transition-transform duration-150', open && 'rotate-180')}
          />
        </button>
      </div>
      {open && (
        <div className="mt-2 flex flex-wrap gap-1.5 rounded-card border border-hairline bg-surface p-2 shadow-elevated">
          {extra.map((item) => option(item, true))}
        </div>
      )}
    </div>
  );
}
