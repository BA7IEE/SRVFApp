import { useState, type ReactNode } from 'react';
import { TrendingDown, TrendingUp } from 'lucide-react';
import { cn } from '@/lib/cn';

// ───────────────────────── 键值 ─────────────────────────

export interface KeyValueItem {
  label: ReactNode;
  value: ReactNode;
}

/** 详情页的属性表：标签在左、值在右，值右对齐。 */
export function KeyValue({ items, className }: { items: KeyValueItem[]; className?: string }) {
  return (
    <dl className={cn('divide-y divide-hairline', className)}>
      {items.map((item, index) => (
        <div key={index} className="flex items-start justify-between gap-4 py-2.5">
          <dt className="shrink-0 text-sm text-ink-2">{item.label}</dt>
          <dd className="min-w-0 text-right text-base font-medium wrap-anywhere text-ink">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

// ───────────────────────── 数字 ─────────────────────────

export interface StatDelta {
  text: string;
  /** 上升是好事（绿色）还是坏事（红色）。不传则用中性色。 */
  good?: boolean;
  direction?: 'up' | 'down';
}

/** 指标块：标签 · 数值 · 可选变化。大号数字用比例字宽，不加 tabular。 */
export function Stat({
  label,
  value,
  unit,
  delta,
  deltaLabel,
  hint,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  delta?: StatDelta;
  deltaLabel?: string;
  hint?: ReactNode;
  className?: string;
}) {
  const deltaTone = delta?.good === undefined ? 'text-ink-2' : delta.good ? 'text-ok-ink' : 'text-danger-ink';
  const DeltaIcon = delta?.direction === 'down' ? TrendingDown : TrendingUp;
  return (
    <div className={cn('min-w-0', className)}>
      <div className="text-sm text-ink-2">{label}</div>
      <div className="mt-1 flex items-baseline gap-1">
        <span className="text-2xl font-bold tracking-tight text-ink">{value}</span>
        {unit && <span className="text-sm font-medium text-ink-2">{unit}</span>}
      </div>
      {delta && (
        <div className={cn('mt-1 flex items-center gap-1 text-xs font-medium', deltaTone)}>
          <DeltaIcon size={13} />
          <span>{delta.text}</span>
          {deltaLabel && <span className="font-normal text-ink-3">{deltaLabel}</span>}
        </div>
      )}
      {hint && <div className="mt-1 text-xs text-ink-3">{hint}</div>}
    </div>
  );
}

/** 主数字：每个视图只能有一个。 */
export function HeroFigure({
  label,
  value,
  unit,
  caption,
  action,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  caption?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('min-w-0', className)}>
      <div className="text-sm font-medium text-ink-2">{label}</div>
      <div className="mt-1 flex items-baseline gap-1.5">
        <span className="text-hero font-bold tracking-tight text-ink">{value}</span>
        {unit && <span className="text-md font-medium text-ink-2">{unit}</span>}
      </div>
      {caption && <div className="mt-2 text-sm leading-relaxed text-ink-2">{caption}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

// ───────────────────────── 进度 ─────────────────────────

export type MeterTone = 'navy' | 'brand' | 'ok' | 'warn' | 'danger';

const METER_FILL: Record<MeterTone, string> = {
  navy: 'bg-navy',
  brand: 'bg-brand',
  ok: 'bg-ok',
  warn: 'bg-warn',
  danger: 'bg-danger',
};

/** 轨道是同一色系的浅一档，整条都读得出状态。 */
const METER_TRACK: Record<MeterTone, string> = {
  navy: 'bg-navy-tint',
  brand: 'bg-brand-tint',
  ok: 'bg-ok-tint',
  warn: 'bg-warn-tint',
  danger: 'bg-danger-tint',
};

/** 单一比值对上限：名额占用、审核进度。 */
export function Meter({
  value,
  max,
  tone = 'navy',
  label,
  valueLabel,
  size = 'md',
  className,
}: {
  value: number;
  max: number;
  tone?: MeterTone;
  label?: ReactNode;
  valueLabel?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const ratio = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <div className={cn('min-w-0', className)}>
      {(label || valueLabel) && (
        <div className="mb-1.5 flex items-baseline justify-between gap-2">
          <span className="text-sm text-ink-2">{label}</span>
          <span className="text-sm font-semibold text-ink tabular">{valueLabel}</span>
        </div>
      )}
      <div
        role="meter"
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-label={typeof label === 'string' ? label : undefined}
        className={cn(
          'w-full overflow-hidden rounded-full',
          size === 'sm' ? 'h-1.5' : 'h-2',
          METER_TRACK[tone],
        )}
      >
        <div
          className={cn('h-full rounded-full transition-[width] duration-300', METER_FILL[tone])}
          style={{ width: `${ratio * 100}%` }}
        />
      </div>
    </div>
  );
}

// ───────────────────────── 分段条 ─────────────────────────

export interface BarSegment {
  key: string;
  label: string;
  value: number;
  /** CSS 颜色（通常来自 --series-*）。 */
  color: string;
  /** 段内文字颜色；默认白。 */
  ink?: string;
}

/**
 * 一个整体拆成若干部分。
 * - thin：8px、无文字，旁边的列表已经给出每部分的名称和数值。
 * - tall：26px 圆润分段条，段内印占比，下方附清晰带数值的图例。
 */
export function SegmentedBar({
  segments,
  variant = 'thin',
  formatValue,
  ariaLabel,
  className,
}: {
  segments: BarSegment[];
  variant?: 'thin' | 'tall';
  formatValue?: (value: number) => string;
  ariaLabel?: string;
  className?: string;
}) {
  const total = segments.reduce((sum, segment) => sum + Math.max(0, segment.value), 0);
  if (total <= 0) return null;
  const visible = segments.filter((segment) => segment.value > 0);
  const describe = (segment: BarSegment) =>
    `${segment.label} ${formatValue ? formatValue(segment.value) : segment.value}`;
  const summary = ariaLabel ?? visible.map(describe).join('，');

  if (variant === 'thin') {
    return (
      <div
        role="img"
        aria-label={summary}
        className={cn('flex h-2.5 w-full gap-[2px] overflow-hidden rounded-full', className)}
      >
        {visible.map((segment) => (
          <div
            key={segment.key}
            title={describe(segment)}
            style={{ width: `${(segment.value / total) * 100}%`, background: segment.color }}
            className="first:rounded-l-full last:rounded-r-full"
          />
        ))}
      </div>
    );
  }

  return (
    <div className={className}>
      <div
        role="img"
        aria-label={summary}
        className="flex h-7 w-full gap-[3px] overflow-hidden rounded-[9px]"
      >
        {visible.map((segment) => {
          const share = segment.value / total;
          const text = share >= 0.16 ? `${Math.round(share * 100)}%` : null;
          return (
            <div
              key={segment.key}
              tabIndex={0}
              title={describe(segment)}
              style={{ width: `${share * 100}%`, background: segment.color, color: segment.ink ?? '#ffffff' }}
              className="flex items-center px-2.5 text-xs font-semibold first:rounded-l-[9px] last:rounded-r-[9px]"
            >
              {text}
            </div>
          );
        })}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5">
        {segments.map((segment) => (
          <li key={segment.key} className="flex items-center gap-1.5 text-sm text-ink-2">
            <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: segment.color }} />
            <span>{segment.label}</span>
            {formatValue && (
              <span className="font-medium text-ink tabular">{formatValue(segment.value)}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ───────────────────────── 柱状图 ─────────────────────────

export interface ColumnPoint {
  key: string;
  label: string;
  value: number;
  /** 强调项（通常是当前月）：用主色，其余用灰。 */
  emphasis?: boolean;
}

function niceMax(max: number, ticks: number): { max: number; step: number } {
  if (max <= 0) return { max: ticks, step: 1 };
  const raw = max / ticks;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const normalized = raw / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  return { max: Math.ceil(max / step) * step, step };
}

export function ColumnChart({
  data,
  unit = '',
  height = 168,
  ticks = 3,
  formatValue = (value) => String(value),
  ariaLabel,
  className,
}: {
  data: ColumnPoint[];
  unit?: string;
  height?: number;
  ticks?: number;
  formatValue?: (value: number) => string;
  ariaLabel?: string;
  className?: string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const peak = Math.max(0, ...data.map((point) => point.value));
  const scale = niceMax(peak, ticks);
  const tickValues = Array.from({ length: ticks + 1 }, (_, index) => index * scale.step);
  const dense = data.length > 8;

  if (table) {
    return (
      <div className={cn('min-w-0', className)}>
        <div className="mb-2 flex justify-end">
          <button
            type="button"
            onClick={() => setTable(false)}
            className="min-h-11 px-1 text-sm font-medium text-navy"
          >
            返回图表
          </button>
        </div>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-hairline text-left text-ink-2">
              <th className="py-2 font-normal">时间</th>
              <th className="py-2 text-right font-normal">数值{unit ? `（${unit}）` : ''}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-hairline">
            {data.map((point) => (
              <tr key={point.key}>
                <td className="py-2 text-ink">{point.label}</td>
                <td className="py-2 text-right text-ink tabular">{formatValue(point.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className={cn('min-w-0', className)}>
      <div className="mb-1 flex justify-end">
        <button
          type="button"
          onClick={() => setTable(true)}
          className="min-h-11 px-1 text-sm font-medium text-navy"
        >
          表格视图
        </button>
      </div>
      <div className="flex">
        <div
          aria-hidden
          className="relative w-8 shrink-0 text-right text-[11px] text-ink-3 tabular"
          style={{ height }}
        >
          {tickValues.map((tick) => (
            <span
              key={tick}
              className="absolute right-1.5 -translate-y-1/2"
              style={{ bottom: `${(tick / scale.max) * 100}%` }}
            >
              {formatValue(tick)}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1" style={{ height }}>
          {tickValues.map((tick) => (
            <span
              key={tick}
              aria-hidden
              className={cn('absolute inset-x-0 h-px', tick === 0 ? 'bg-chart-axis' : 'bg-chart-grid')}
              style={{ bottom: `${(tick / scale.max) * 100}%` }}
            />
          ))}
          <div className="absolute inset-0 flex items-end gap-[2px]">
            {data.map((point, index) => {
              const ratio = scale.max > 0 ? point.value / scale.max : 0;
              const isActive = active === index;
              return (
                <button
                  key={point.key}
                  type="button"
                  aria-label={`${point.label} ${formatValue(point.value)}${unit ? ` ${unit}` : ''}`}
                  onPointerEnter={() => setActive(index)}
                  onPointerLeave={() => setActive(null)}
                  onFocus={() => setActive(index)}
                  onBlur={() => setActive(null)}
                  className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end focus-visible:outline-none"
                >
                  {isActive && (
                    <span className="pointer-events-none absolute bottom-full z-10 mb-1 flex -translate-y-1 items-baseline gap-1 rounded-[8px] bg-ink px-2.5 py-1 text-xs whitespace-nowrap text-surface shadow-pop">
                      <strong className="font-semibold">{formatValue(point.value)}</strong>
                      <span className="text-surface/75">
                        {unit ? `${unit} · ` : ''}
                        {point.label}
                      </span>
                    </span>
                  )}
                  {point.emphasis && point.value > 0 && !isActive && (
                    <span className="mb-1 text-xs font-semibold text-ink">{formatValue(point.value)}</span>
                  )}
                  <span
                    className={cn(
                      'w-full max-w-[24px] rounded-t-[5px] transition-opacity',
                      point.emphasis ? 'bg-series-1' : 'bg-series-other',
                      active !== null && !isActive && 'opacity-60',
                    )}
                    style={{ height: `${Math.max(ratio * 100, point.value > 0 ? 2 : 0)}%` }}
                  />
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <div className="mt-1.5 flex gap-[2px] pl-8">
        {data.map((point, index) => (
          <span
            key={point.key}
            className={cn(
              'min-w-0 flex-1 text-center text-[11px] text-ink-2 tabular',
              dense && index % 2 === 1 && 'invisible',
            )}
          >
            {point.label}
          </span>
        ))}
      </div>
      <span className="sr-only">{ariaLabel}</span>
    </div>
  );
}
