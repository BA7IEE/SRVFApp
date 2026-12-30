import { errorMessage } from '@/api/errors';
import { Button, Field, Select } from '@/ui';
import type { useActivityTypeOptions } from './api';

export function ActivityTypeSelect({
  id,
  options,
  value,
  onChange,
  existing,
  error,
  required,
  className,
}: {
  id: string;
  options: ReturnType<typeof useActivityTypeOptions>;
  value: string;
  onChange: (code: string) => void;
  existing?: { code: string; label: string };
  error?: string;
  required?: boolean;
  className?: string;
}) {
  const list = options.isSuccess ? options.data : [];
  const loaded = options.isSuccess && list.length > 0;
  const existingIsMissing = existing && !list.some(({ code }) => code === existing.code);
  const description = options.isPending
    ? '正在读取活动类型'
    : options.isError
      ? '暂时读不到活动类型'
      : list.length === 0
        ? '当前没有可选的活动类型'
        : '请选择';

  return (
    <Field className={className} label="活动类型" htmlFor={id} error={error} required={required}>
      <Select
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={!loaded}
        invalid={!!error}
      >
        <option value="">{description}</option>
        {existingIsMissing && <option value={existing.code}>{existing.label}（当前类型）</option>}
        {list.map(({ code, label }) => (
          <option key={code} value={code}>
            {label}
          </option>
        ))}
      </Select>
      {options.isError && (
        <div className="mt-1 flex items-center gap-2 text-sm">
          <p className="min-w-0 text-danger-ink" role="status">
            读取活动类型失败：{errorMessage(options.error)}
          </p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void options.refetch()}
            disabled={options.isFetching}
          >
            重试
          </Button>
        </div>
      )}
    </Field>
  );
}
