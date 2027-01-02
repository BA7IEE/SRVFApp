import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { Check, ChevronDown, Upload } from 'lucide-react';
import { cn } from '@/lib/cn';

const CONTROL =
  'w-full rounded-control border bg-surface-2/55 px-3.5 text-base text-ink placeholder:text-ink-3 transition-all duration-150 focus:bg-surface focus:outline-none focus:ring-3 disabled:border-hairline disabled:bg-surface-3/75 disabled:text-ink-3 disabled:opacity-75';

export function Field({
  label,
  hint,
  error,
  required,
  htmlFor,
  children,
  className,
}: {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('space-y-1.5', className)}>
      {label && (
        <label htmlFor={htmlFor} className="block text-sm font-semibold text-ink">
          {label}
          {required && <span className="ml-0.5 text-danger">*</span>}
        </label>
      )}
      {children}
      {error ? (
        <p className="text-sm font-medium text-danger-ink">{error}</p>
      ) : hint ? (
        <p className="text-sm text-ink-2">{hint}</p>
      ) : null}
    </div>
  );
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { invalid, className, ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      aria-invalid={invalid || undefined}
      className={cn(
        CONTROL,
        'h-11',
        invalid
          ? 'border-danger focus:border-danger focus:ring-danger/15'
          : 'border-hairline-strong focus:border-brand focus:ring-brand/15',
        className,
      )}
      {...rest}
    />
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { invalid, className, rows = 4, ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      rows={rows}
      aria-invalid={invalid || undefined}
      className={cn(
        CONTROL,
        'resize-y py-2.5',
        invalid
          ? 'border-danger focus:border-danger focus:ring-danger/15'
          : 'border-hairline-strong focus:border-brand focus:ring-brand/15',
        className,
      )}
      {...rest}
    />
  );
});

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
}

/** 原生 select：移动端体验最好，样式与 Input 对齐。 */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { invalid, className, children, ...rest },
  ref,
) {
  return (
    <div className="relative">
      <select
        ref={ref}
        aria-invalid={invalid || undefined}
        className={cn(
          CONTROL,
          'h-11 appearance-none pr-9',
          invalid
            ? 'border-danger focus:border-danger focus:ring-danger/15'
            : 'border-hairline-strong focus:border-brand focus:ring-brand/15',
          className,
        )}
        {...rest}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        size={18}
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-ink-3"
      />
    </div>
  );
});

export interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function Checkbox({ checked, onChange, label, description, disabled, className }: CheckboxProps) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-3',
        disabled && 'cursor-not-allowed opacity-50',
        className,
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className={cn(
          'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-[7px] border transition-all duration-150 peer-focus-visible:ring-2 peer-focus-visible:ring-navy',
          checked ? 'border-brand bg-brand text-white shadow-xs' : 'border-hairline-strong bg-surface',
        )}
      >
        {checked && <Check size={14} strokeWidth={3} />}
      </span>
      <span className="min-w-0">
        <span className="block text-base font-medium text-ink">{label}</span>
        {description && <span className="mt-0.5 block text-sm text-ink-2">{description}</span>}
      </span>
    </label>
  );
}

export interface RadioProps {
  checked: boolean;
  onChange: () => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  name?: string;
  value?: string;
  className?: string;
}

export function Radio({
  checked,
  onChange,
  label,
  description,
  disabled,
  name,
  value,
  className,
}: RadioProps) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-3',
        disabled && 'cursor-not-allowed opacity-50',
        className,
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className={cn(
          'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border transition-all duration-150 peer-focus-visible:ring-2 peer-focus-visible:ring-navy',
          checked ? 'border-brand bg-brand-tint/40' : 'border-hairline-strong bg-surface',
        )}
      >
        {checked && <span className="size-2.5 rounded-full bg-brand" />}
      </span>
      <span className="min-w-0">
        <span className="block text-base font-medium text-ink">{label}</span>
        {description && <span className="mt-0.5 block text-sm text-ink-2">{description}</span>}
      </span>
    </label>
  );
}

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function Switch({ checked, onChange, label, description, disabled, className }: SwitchProps) {
  const id = useId();
  return (
    <div className={cn('flex items-center justify-between gap-4', disabled && 'opacity-50', className)}>
      <label htmlFor={id} className="min-w-0">
        <span className="block text-base font-medium text-ink">{label}</span>
        {description && <span className="mt-0.5 block text-sm text-ink-2">{description}</span>}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="relative h-11 w-12 shrink-0 rounded-control"
      >
        <span
          aria-hidden
          className={cn(
            'absolute inset-x-0 top-2 h-7 rounded-full transition-colors duration-150',
            checked ? 'bg-brand' : 'bg-hairline-strong',
          )}
        >
          <span
            className={cn(
              'absolute top-0.5 size-6 rounded-full bg-white shadow-sm transition-all duration-150',
              checked ? 'left-[22px]' : 'left-0.5',
            )}
          />
        </span>
      </button>
    </div>
  );
}

export interface FilePickerProps {
  accept?: string;
  onPick: (file: File) => void;
  label?: string;
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function FilePicker({
  accept,
  onPick,
  label = '选择文件',
  hint,
  disabled,
  className,
}: FilePickerProps) {
  return (
    <label
      className={cn(
        'flex min-w-0 cursor-pointer flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-card border border-dashed border-hairline-strong bg-surface-2/70 px-4 py-4 text-sm font-medium text-ink-2 transition-colors active:bg-surface-3',
        disabled && 'pointer-events-none opacity-50',
        className,
      )}
    >
      <Upload size={16} className="shrink-0 text-navy" />
      <span className="wrap-anywhere text-ink">{label}</span>
      {hint && <span className="basis-full text-center text-xs wrap-anywhere text-ink-2">{hint}</span>}
      <input
        type="file"
        accept={accept}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onPick(file);
          event.target.value = '';
        }}
      />
    </label>
  );
}
