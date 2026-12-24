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
  inherited,
  className,
}: {
  qualification: AppActivityQualificationDto;
  compact?: boolean;
  inherited?: AppActivityQualificationDto;
  className?: string;
}) {
  if (qualification.resultCode === 'pass' && compact) return null;
  // 岗位继承场次和活动规则。已经显示过的同一条规则只提示一次。
  const remaining = qualification.unmetRules.filter(
    (rule) =>
      !inherited?.unmetRules.some(
        (parent) =>
          parent.ruleId === rule.ruleId &&
          parent.resultCode === rule.resultCode &&
          parent.message === rule.message,
      ),
  );
  const profileHint = qualification.profileRequirementMessage;
  const ownHint = profileHint !== inherited?.profileRequirementMessage ? profileHint : undefined;
  if (!remaining.length && !ownHint && (profileHint || qualification.unmetRules.length)) return null;
  if (qualification.resultCode === 'pass')
    return <NoticeGroup kind="pass" messages={[]} className={className} />;
  const blockers = remaining.filter((rule) => rule.resultCode === 'fail');
  const warnings = remaining.filter((rule) => rule.resultCode === 'warn');
  const messages = (rules: typeof remaining, fallback: string) => [
    ...new Set(rules.length ? rules.map((rule) => rule.message?.trim() || fallback) : [fallback]),
  ];
  const blockingMessages = [
    ...new Set([
      ...(ownHint ? [ownHint] : []),
      ...(blockers.length || (!profileHint && !qualification.unmetRules.length)
        ? messages(blockers, '你未满足一项必备条件，请核对报名要求或联系活动负责人。')
        : []),
    ]),
  ];
  return (
    <div className={cn('space-y-2', className)}>
      {qualification.resultCode === 'fail' && blockingMessages.length > 0 && (
        <NoticeGroup kind="fail" messages={blockingMessages} />
      )}
      {(warnings.length > 0 || (qualification.resultCode === 'warn' && !qualification.unmetRules.length)) && (
        <NoticeGroup kind="warn" messages={messages(warnings, '请留意报名要求，这项提醒不影响报名。')} />
      )}
    </div>
  );
}

function NoticeGroup({
  kind,
  messages,
  className,
}: {
  kind: keyof typeof TONE;
  messages: string[];
  className?: string;
}) {
  const tone = TONE[kind];
  return (
    <div
      role={kind === 'fail' ? 'alert' : undefined}
      className={cn('flex gap-2 rounded-control px-3 py-2.5 text-sm', tone.wrap, className)}
    >
      <tone.Icon aria-hidden size={16} className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="font-medium">{tone.title}</p>
        {messages.length > 0 && (
          <ul className="mt-1 space-y-0.5">
            {messages.map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
