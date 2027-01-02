import { REGISTRATION_STATUS, labelOf } from '@/lib/labels';
import { cn } from '@/lib/cn';
import { Chip } from '@/ui';
import { REGISTRATION_FILTERS } from '../navigation';

/** 活动、报名共用同一顺序。窄屏分两行，所有状态直接可达且保留 44px 触控高度。 */
export function RegistrationStatusFilter({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <div
      role="group"
      aria-label="按报名状态筛选"
      className="grid grid-cols-3 gap-1.5 rounded-card border border-hairline bg-surface p-1.5 shadow-card"
    >
      {['', ...REGISTRATION_FILTERS].map((code) => {
        const selected = value === code;
        return (
          <Chip
            key={code}
            selected={selected}
            onClick={() => onChange(code)}
            className={cn(
              'min-w-0 justify-center rounded-[10px] border-transparent px-1.5 whitespace-normal shadow-none',
              // Chip 选中时自带白字，这里必须让深蓝文字优先，否则浅蓝底上白字读不清。
              selected
                ? 'bg-brand-tint font-semibold text-navy!'
                : 'bg-transparent text-ink-2 active:bg-surface-2',
            )}
          >
            {code ? labelOf(REGISTRATION_STATUS, code) : '全部'}
          </Chip>
        );
      })}
    </div>
  );
}
