import { useState } from 'react';
import { cn } from '@/lib/cn';

const SIZES = {
  xs: 'size-6 text-xs',
  sm: 'size-8 text-sm',
  md: 'size-10 text-base',
  lg: 'size-14 text-lg',
  xl: 'size-20 text-2xl',
} as const;

export type AvatarSize = keyof typeof SIZES;

export function Avatar({
  src,
  name,
  size = 'md',
  tone = 'default',
  className,
}: {
  src?: string | null;
  name: string;
  size?: AvatarSize;
  /** default 用于浅色/常规卡片；inverse 用于深蓝英雄卡等深色背景。 */
  tone?: 'default' | 'inverse';
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <img
        src={src}
        alt={name}
        onError={() => setFailed(true)}
        className={cn(
          'shrink-0 rounded-full bg-surface-3 object-cover',
          tone === 'inverse' ? 'ring-2 ring-white/40' : 'ring-2 ring-surface',
          SIZES[size],
          className,
        )}
      />
    );
  }
  const initial = name.trim().charAt(0) || '?';
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full font-bold',
        tone === 'inverse'
          ? 'bg-white/22 text-white ring-2 ring-white/40 backdrop-blur-xs'
          : 'bg-gradient-to-br from-brand/15 to-brand/28 text-navy ring-1 ring-inset ring-brand/15',
        SIZES[size],
        className,
      )}
    >
      {initial}
    </span>
  );
}
