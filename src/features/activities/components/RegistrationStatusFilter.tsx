import { REGISTRATION_STATUS, labelOf } from '@/lib/labels';
import { Chip } from '@/ui';
import { REGISTRATION_FILTERS } from '../navigation';

/** 活动、报名共用同一顺序。窄屏分两行，所有状态直接可达。 */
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
      className="grid grid-cols-3 gap-1 rounded-card bg-surface p-1"
    >
      {['', ...REGISTRATION_FILTERS].map((code) => (
        <Chip
          key={code}
          selected={value === code}
          onClick={() => onChange(code)}
          className={`min-w-0 justify-center rounded-control border-transparent px-1 whitespace-normal ${value === code ? 'bg-brand-tint font-medium text-navy' : ''}`}
        >
          {code ? labelOf(REGISTRATION_STATUS, code) : '全部'}
        </Chip>
      ))}
    </div>
  );
}
