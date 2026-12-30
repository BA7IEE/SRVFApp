import { ChevronRight } from 'lucide-react';
import { bj, fromDateTimeLocal } from '@/lib/format';
import { Field, Input } from '@/ui';

// 原生选择器沿用系统无障碍操作。静止时使用统一的北京时间，避免窄屏裁掉 AM/PM。
export function ScheduleField({
  id,
  label,
  value,
  error,
  change,
  className,
  optional,
  max,
}: {
  id: string;
  label: string;
  value: string;
  className?: string;
  error?: string;
  optional?: boolean;
  max?: string;
  change: (value: string) => void;
}) {
  const date = value && bj(fromDateTimeLocal(value));
  return (
    <Field className={className} label={label} required={!optional} htmlFor={id} error={error}>
      <div className="relative min-h-11">
        <Input
          id={id}
          type="datetime-local"
          value={value}
          max={max}
          invalid={!!error}
          className="peer absolute inset-0 min-w-0 px-0! opacity-0 focus-visible:opacity-100"
          onClick={(event) => {
            try {
              event.currentTarget.showPicker?.();
            } catch {
              // 部分浏览器只允许自行弹出系统选择器，保留原生输入。
              event.currentTarget.focus();
            }
          }}
          onChange={(event) => change(event.target.value)}
        />
        <div
          aria-hidden
          className="pointer-events-none flex min-h-11 flex-wrap items-center gap-x-2 tabular-nums peer-focus-visible:invisible"
        >
          {date ? (
            <>
              <span className="text-ink-2">{date.format('YYYY/MM/DD')}</span>
              <span className="font-semibold">{date.format('HH:mm')}</span>
            </>
          ) : (
            <span className="text-ink-2">{optional ? '留空随活动结束' : '选择日期和时间'}</span>
          )}
          <ChevronRight className="ml-auto shrink-0 text-ink-3" size={17} />
        </div>
      </div>
    </Field>
  );
}
