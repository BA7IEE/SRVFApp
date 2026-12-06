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

export function Avatar({ src, name, size = 'md', className }: { src?: string | null; name: string; size?: AvatarSize; className?: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <img
        src={src}
        alt={name}
        onError={() => setFailed(true)}
        className={cn('shrink-0 rounded-full bg-surface-3 object-cover', SIZES[size], className)}
      />
    );
  }
  const initial = name.trim().charAt(0) || '?';
  return (
    <span aria-hidden className={cn('flex shrink-0 items-center justify-center rounded-full bg-navy-tint font-semibold text-navy', SIZES[size], className)}>
      {initial}
    </span>
  );
}
