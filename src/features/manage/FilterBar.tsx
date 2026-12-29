import { useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

type Option<T extends string> = { value: T; label: string; count?: number | null };

export function FilterBar<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  primary,
  children,
}: {
  children?: ReactNode;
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
      {o.count != null && <span className="text-xs tabular">{o.count}</span>}
    </span>
  );
  function option(o: Option<T>) {
    const chosen = o.value === value;
    return (
      <button
        type="button"
        key={o.value}
        aria-label={o.value === '' ? o.label : undefined}
        aria-description={o.value === '' && o.count != null ? String(o.count) + ' 条报名' : undefined}
        disabled={disabled}
        aria-pressed={chosen}
        className={`min-h-11 min-w-11 border-b-2 text-sm disabled:opacity-50 ${chosen ? 'border-brand font-semibold text-navy' : 'border-transparent text-ink-2'}`}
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
      <div className="flex flex-wrap items-stretch justify-between gap-x-1 border-b border-hairline">
        {main.map(option)}
        <button
          type="button"
          ref={more}
          aria-expanded={open}
          disabled={disabled}
          className={`inline-flex min-h-11 min-w-11 items-center justify-center border-b-2 text-sm ${active ? 'border-brand font-semibold text-navy' : 'border-transparent text-ink-2'}`}
          onClick={() => setOpen(!open)}
        >
          {active ? content(active) : '更多'}
          <ChevronDown size={14} aria-hidden />
        </button>
      </div>
      {open && (
        <div className="rounded-control bg-surface">
          <div className="flex flex-wrap justify-around gap-x-3">{extra.map(option)}</div>
          {children}
        </div>
      )}
    </div>
  );
}
