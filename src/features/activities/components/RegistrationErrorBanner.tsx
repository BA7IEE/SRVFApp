import { RefreshCw } from 'lucide-react';
import type { RegistrationErrorInfo } from './registration-errors';
import { cn } from '@/lib/cn';
import { Button } from '@/ui';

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
      {info.reload && (
        <Button
          variant="secondary"
          size="sm"
          className="mt-2"
          icon={<RefreshCw size={15} />}
          onClick={() => window.location.reload()}
        >
          刷新页面
        </Button>
      )}
    </div>
  );
}
