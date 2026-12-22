import { useState } from 'react';
import { Button, Checkbox } from '@/ui';
import { MEMBER_GRADE, labelOf } from '@/lib/labels';

export const formalGrades = Object.keys(MEMBER_GRADE).filter((code) => code.startsWith('level-'));
const codes = ['volunteer', 'reserve', ...formalGrades];

export function gradeLabel(value: readonly string[]) {
  if (!value.length) return '不限';
  if (value.length === formalGrades.length && formalGrades.every((code) => value.includes(code)))
    return '仅正式队员';
  return value.map((code) => labelOf(MEMBER_GRADE, code)).join('、');
}

export function GradeLimit({
  value,
  onChange,
  required = false,
}: {
  value: string[];
  onChange: (codes: string[]) => void;
  required?: boolean;
}) {
  const options = [...codes, ...value.filter((code) => !codes.includes(code))];
  const formal = gradeLabel(value) === '仅正式队员';
  const [expanded, setExpanded] = useState(required || (!!value.length && !formal));
  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium text-ink">队员等级限制</legend>
      <div className="flex flex-wrap gap-2">
        {!required && (
          <Button
            type="button"
            size="sm"
            variant={!value.length ? 'primary' : 'secondary'}
            aria-pressed={!value.length}
            onClick={() => {
              onChange([]);
              setExpanded(false);
            }}
          >
            不限
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant={formal ? 'primary' : 'secondary'}
          aria-pressed={formal}
          onClick={() => {
            onChange([...formalGrades]);
            setExpanded(required);
          }}
        >
          仅正式队员
        </Button>
        {!required && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? '收起' : '自选等级'}
          </Button>
        )}
      </div>
      {expanded && (
        <div className="grid grid-cols-2 gap-x-2">
          {options.map((code) => (
            <Checkbox
              key={code}
              label={codes.includes(code) ? labelOf(MEMBER_GRADE, code) : `原有等级（${code}）`}
              className="min-h-11 py-2"
              checked={value.includes(code)}
              onChange={(checked) =>
                onChange(options.filter((item) => (item === code ? checked : value.includes(item))))
              }
            />
          ))}
        </div>
      )}
      <p aria-live="polite" className="text-sm text-ink-2">
        {required && !value.length ? '请至少选择一个等级。' : '当前选择：' + gradeLabel(value)}
      </p>
    </fieldset>
  );
}
