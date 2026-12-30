import type { RegistrationErrorInfo } from './registration-errors';
import { cn } from '@/lib/cn';

/** 报名失败的行内说明：服务端消息 + 下一步。 */
export function RegistrationErrorBanner({
  info,
  className,
}: {
  info: RegistrationErrorInfo;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={cn('rounded-control bg-danger-tint px-3 py-2.5 text-sm text-danger-ink', className)}
    >
      <p className="font-medium">{info.message}</p>
      <p className="mt-1">{info.next}</p>
    </div>
  );
}
