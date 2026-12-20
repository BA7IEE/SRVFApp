import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { Spinner } from './Feedback';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dark';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANT: Record<ButtonVariant, string> = {
  primary: 'bg-brand text-white active:bg-brand-deep disabled:bg-brand/45',
  secondary: 'border border-hairline-strong bg-surface text-ink active:bg-surface-3 disabled:opacity-50',
  ghost: 'bg-transparent text-ink-2 active:bg-surface-3 disabled:opacity-50',
  danger: 'bg-danger-tint text-danger-ink active:opacity-80 disabled:opacity-50',
  dark: 'bg-ink text-surface active:opacity-90 disabled:opacity-50',
};

const SIZE: Record<ButtonSize, string> = {
  sm: 'min-h-11 gap-1.5 rounded-control px-3.5 text-sm',
  md: 'min-h-11 gap-2 rounded-control px-4 text-base',
  lg: 'min-h-12 gap-2 rounded-[12px] px-5 text-md',
};

export function buttonClass(variant: ButtonVariant = 'primary', size: ButtonSize = 'md', block = false, className?: string): string {
  return cn(
    'inline-flex min-w-0 items-center justify-center py-1.5 text-center leading-snug font-medium wrap-anywhere select-none transition-colors [&>svg]:shrink-0',
    VARIANT[variant],
    SIZE[size],
    block && 'w-full',
    className,
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  loading?: boolean;
  icon?: ReactNode;
  iconRight?: ReactNode;
}

/** 页面主操作只有一处用 primary；其余用 secondary / ghost。 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', block = false, loading = false, icon, iconRight, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} disabled={disabled || loading} aria-busy={loading || undefined} className={buttonClass(variant, size, block, className)} {...rest}>
      {loading ? <Spinner size={size === 'sm' ? 15 : 18} /> : icon}
      {children}
      {iconRight}
    </button>
  );
});

export interface ButtonLinkProps extends LinkProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  icon?: ReactNode;
  iconRight?: ReactNode;
}

export function ButtonLink({ variant = 'primary', size = 'md', block = false, icon, iconRight, className, children, ...rest }: ButtonLinkProps) {
  return (
    <Link className={buttonClass(variant, size, block, className)} {...rest}>
      {icon}
      {children}
      {iconRight}
    </Link>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  size?: 'sm' | 'md';
  tone?: 'default' | 'brand' | 'inverse';
}

/** 纯图标按钮：必须给 label（作为 aria-label）。 */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, size = 'md', tone = 'default', className, children, type = 'button', ...rest },
  ref,
) {
  const toneClass = tone === 'brand' ? 'text-brand active:bg-brand-tint' : tone === 'inverse' ? 'text-white active:bg-white/15' : 'text-ink active:bg-surface-3';
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40',
        size === 'sm' ? 'size-11' : 'size-12',
        toneClass,
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});
