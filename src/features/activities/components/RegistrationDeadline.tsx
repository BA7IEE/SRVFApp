import { Clock } from 'lucide-react';
import { fmtDateTime } from '@/lib/format';
import { cn } from '@/lib/cn';

export type RegistrationDeadlineTone = 'expired' | 'urgent' | 'soon' | 'future';

export function registrationDeadlineText(
  deadline: string,
  now: Date,
): { label: string; tone: RegistrationDeadlineTone } {
  const seconds = Math.floor((Date.parse(deadline) - now.getTime()) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return { label: '报名已截止', tone: 'expired' };
  if (seconds >= 24 * 60 * 60) {
    const days = Math.floor(seconds / (24 * 60 * 60));
    const hours = Math.floor((seconds % (24 * 60 * 60)) / (60 * 60));
    return { label: `距截止 ${days}天${hours}小时`, tone: 'future' };
  }
  const hours = String(Math.floor(seconds / (60 * 60))).padStart(2, '0');
  const minutes = String(Math.floor((seconds % (60 * 60)) / 60)).padStart(2, '0');
  const remainingSeconds = String(seconds % 60).padStart(2, '0');
  return {
    label: `距截止 ${hours}:${minutes}:${remainingSeconds}`,
    tone: seconds <= 60 * 60 ? 'urgent' : 'soon',
  };
}

const TONE_CLASS: Record<RegistrationDeadlineTone, string> = {
  expired: 'text-ink-3',
  urgent: 'text-danger-ink',
  soon: 'text-warn-ink',
  future: 'text-navy',
};

export function RegistrationDeadlineText({
  deadline,
  now,
  icon = false,
  className,
}: {
  deadline: string;
  now: Date;
  icon?: boolean;
  className?: string;
}) {
  const { label, tone } = registrationDeadlineText(deadline, now);
  return (
    <span
      className={cn('inline-flex items-center gap-1 font-medium tabular', TONE_CLASS[tone], className)}
      title={fmtDateTime(deadline)}
      aria-label={`报名截止：${label}`}
    >
      {icon && <Clock aria-hidden size={13} className="shrink-0" />}
      {label}
    </span>
  );
}
