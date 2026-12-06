import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import type { AppActivityQualificationDto } from '@/api/generated/app/types';
import { cn } from '@/lib/cn';

const TONE = {
  pass: { wrap: 'bg-ok-tint text-ok-ink', title: '符合报名资格', Icon: CheckCircle2 },
  warn: { wrap: 'bg-warn-tint text-warn-ink', title: '报名资格提示', Icon: Info },
  fail: { wrap: 'bg-danger-tint text-danger-ink', title: '不符合报名资格', Icon: AlertTriangle },
} as const;

/**
 * 资格判定结果（后端只给 resultCode 与未满足项的说明，不暴露等级、证书等事实）。
 * pass 在完整模式下给一句确认；compact 模式下 pass 不渲染，避免满屏绿条。
 */
export function QualificationNotice({
  qualification,
  compact = false,
  className,
}: {
  qualification: AppActivityQualificationDto;
  compact?: boolean;
  className?: string;
}) {
  const tone = TONE[qualification.resultCode];
  if (qualification.resultCode === 'pass' && compact) return null;
  const rules = qualification.unmetRules.filter((rule) => rule.message);
  return (
    <div
      role={qualification.resultCode === 'fail' ? 'alert' : undefined}
      className={cn('flex gap-2 rounded-control px-3 py-2.5 text-sm', tone.wrap, className)}
    >
      <tone.Icon aria-hidden size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="font-medium">{tone.title}</p>
        {rules.length > 0 && (
          <ul className="mt-1 space-y-0.5">
            {rules.map((rule) => (
              <li key={rule.ruleId}>{rule.message}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
