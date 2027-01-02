import { useId, useLayoutEffect, type ComponentProps, useRef, useState } from 'react';
import { FileText, X } from 'lucide-react';
import type {
  AppActivityRegistrationAnswerCommandDto,
  AppRegistrationFormFieldDto,
} from '@/api/generated/app/types';
import { isApiError, isResultUnknown, errorMessage } from '@/api/errors';
import { fmtBytes } from '@/lib/format';
import { Checkbox, Field as BaseField, FilePicker, IconButton, Input, Radio, Textarea } from '@/ui';
import { useCreateUploadSession, useUploadRegistrationFile } from '../api';

// 选项可能很长，错误放在首个选项旁，不要求先划到整组末尾。
function Field({
  error, children, invalid = !!error, ...props
}: ComponentProps<typeof BaseField> & { invalid?: boolean }) {
  const messageId = useId();
  return (
    <div role="group" aria-describedby={error ? messageId : undefined}
      data-registration-error={invalid || undefined} className="wrap-anywhere">
      <BaseField {...props} hint={error ? undefined : props.hint}>
        {error && <p id={messageId} className="text-sm text-danger-ink">{error}</p>}
        {children}
      </BaseField>
    </div>
  );
}

const optionClass = 'min-h-[44px] py-2.5 rounded-control active:bg-surface-2';

/** 附件题目的已上传结果：只留会话 id、有效期与展示信息，上传 token 不进状态。 */
export interface FileAnswer {
  uploadSessionId: string;
  originalName: string;
  size: number;
  expiresAt: string;
}

export type FieldValue = string | boolean | string[] | FileAnswer | null | undefined;
export type FormValues = Record<string, FieldValue>;

const ACCEPTED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const MAX_BYTES = 10 * 1024 * 1024;

export function isFileAnswer(value: FieldValue): value is FileAnswer {
  return !!value && typeof value === 'object' && !Array.isArray(value) && 'uploadSessionId' in value;
}

function isEmpty(value: FieldValue): boolean {
  if (value === undefined || value === null || value === '') return true;
  return Array.isArray(value) && value.length === 0;
}

function lengthOf(value: FieldValue): number {
  return typeof value === 'string' ? value.trim().length : 0;
}

/** 客户端校验：与后端同口径（必填、长度、数值范围、选项、最多选几项）。返回 fieldCode → 提示。 */
export function validateFields(
  fields: AppRegistrationFormFieldDto[],
  values: FormValues,
  form: HTMLFormElement,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const value = values[field.fieldCode];
    if (field.typeCode === 'confirmation') {
      if (field.required && value !== true) errors[field.fieldCode] = `请确认「${field.label}」`;
      continue;
    }
    if (field.typeCode === 'file') {
      if (field.required && !isFileAnswer(value)) errors[field.fieldCode] = `请上传「${field.label}」`;
      continue;
    }
    // 数字或日期尚未输入完整时，浏览器可能返回空字符串，不能按选填留空处理。
    if (field.typeCode === 'number' || field.typeCode === 'date') {
      const input = form.elements.namedItem(`registration-${field.fieldCode}`);
      if (input instanceof HTMLInputElement && input.validity.badInput) {
        errors[field.fieldCode] = `「${field.label}」需要填写${field.typeCode === 'number' ? '数字' : '日期'}`;
        continue;
      }
    }
    if (isEmpty(value)) {
      if (field.required) errors[field.fieldCode] = `请填写「${field.label}」`;
      continue;
    }
    if (field.typeCode === 'short_text' || field.typeCode === 'long_text') {
      const length = lengthOf(value);
      if (field.minLength != null && length < field.minLength) {
        errors[field.fieldCode] = `「${field.label}」不少于 ${field.minLength} 个字`;
      } else if (field.maxLength != null && length > field.maxLength) {
        errors[field.fieldCode] = `「${field.label}」不超过 ${field.maxLength} 个字，当前 ${length} 个`;
      }
      continue;
    }
    if (field.typeCode === 'number') {
      const numeric = Number(value);
      const min = field.minValue == null ? null : Number(field.minValue);
      const max = field.maxValue == null ? null : Number(field.maxValue);
      if (!Number.isFinite(numeric)) errors[field.fieldCode] = `「${field.label}」需要填写数字`;
      else if (min !== null && Number.isFinite(min) && numeric < min)
        errors[field.fieldCode] = `「${field.label}」不能小于 ${min}`;
      else if (max !== null && Number.isFinite(max) && numeric > max)
        errors[field.fieldCode] = `「${field.label}」不能大于 ${max}`;
      continue;
    }
    if (field.typeCode === 'date') {
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value)))
        errors[field.fieldCode] = `「${field.label}」需要填写日期`;
      continue;
    }
    if (field.typeCode === 'single_choice') {
      if (field.options && !field.options.some((option) => option.value === value)) {
        errors[field.fieldCode] = `「${field.label}」的选项无效`;
      }
      continue;
    }
    if (field.typeCode === 'multi_choice' && Array.isArray(value)) {
      if (field.maxSelections != null && value.length > field.maxSelections) {
        errors[field.fieldCode] = `「${field.label}」最多选择 ${field.maxSelections} 项`;
      } else if (
        field.options &&
        value.some((picked) => !field.options!.some((option) => option.value === picked))
      ) {
        errors[field.fieldCode] = `「${field.label}」的选项无效`;
      }
    }
  }
  return errors;
}

/** 把表单状态冻结成请求里的 answers：空值不传，附件只传 uploadSessionId。 */
export function buildAnswers(
  fields: AppRegistrationFormFieldDto[],
  values: FormValues,
): AppActivityRegistrationAnswerCommandDto[] {
  const answers: AppActivityRegistrationAnswerCommandDto[] = [];
  for (const field of fields) {
    const value = values[field.fieldCode];
    if (field.typeCode === 'file') {
      if (isFileAnswer(value))
        answers.push({ fieldCode: field.fieldCode, uploadSessionId: value.uploadSessionId });
      continue;
    }
    if (field.typeCode === 'confirmation') {
      if (value === true) answers.push({ fieldCode: field.fieldCode, value: true });
      continue;
    }
    if (isEmpty(value)) continue;
    if (field.typeCode === 'number') {
      const numeric = Number(value);
      if (Number.isFinite(numeric)) answers.push({ fieldCode: field.fieldCode, value: numeric });
      continue;
    }
    if (Array.isArray(value)) {
      answers.push({ fieldCode: field.fieldCode, value });
      continue;
    }
    answers.push({ fieldCode: field.fieldCode, value: String(value) });
  }
  return answers;
}

export interface UploadGuard {
  version: number | null;
  recheck: () => Promise<boolean>;
  invalidate: (reason: 'changed' | 'expired') => void;
  onBusy: (busy: boolean) => void;
}

function FileField({
  field,
  value,
  error,
  onChange,
  activityId,
  guard,
}: {
  field: AppRegistrationFormFieldDto;
  value: FieldValue;
  error?: string;
  onChange: (value: FieldValue) => void;
  activityId: string;
  guard: UploadGuard;
}) {
  const create = useCreateUploadSession(activityId);
  const upload = useUploadRegistrationFile(activityId);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const file = isFileAnswer(value) ? value : null;

  const pick = async (candidate: File) => {
    if (!ACCEPTED_MIME.includes(candidate.type)) {
      setFailure('请选择 JPEG / PNG / WebP / PDF 文件');
      return;
    }
    if (candidate.size > MAX_BYTES) {
      setFailure('请选择不超过 10 MB 的文件');
      return;
    }
    if (busy) return;
    if (!navigator.onLine) {
      setFailure('当前未联网，请联网后重新选择文件。');
      return;
    }
    if (guard.version == null) {
      guard.invalidate('changed');
      return;
    }
    guard.onBusy(true);
    setBusy(true);
    setFailure(null);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt && !(await guard.recheck())) return;
        if (!mounted.current) return;
        const session = await create.mutateAsync();
        if (!mounted.current) return;
        if (session.formVersion !== guard.version) {
          guard.invalidate('changed');
          return;
        }
        if (!(Date.parse(session.expiresAt) > Date.now())) {
          if (!attempt) continue;
          guard.invalidate('expired');
          return;
        }
        try {
          const attachment = await upload.mutateAsync({
            sessionId: session.id, token: session.token, file: candidate,
          });
          if (!mounted.current) return;
          if (Date.parse(session.expiresAt) <= Date.now()) {
            guard.invalidate('expired');
            return;
          }
          onChange({
            uploadSessionId: session.id, expiresAt: session.expiresAt,
            originalName: attachment.originalName, size: attachment.size,
          });
          return;
        } catch (error) {
          if (!mounted.current) return;
          if (!attempt && isApiError(error) && error.code === 13001) continue;
          throw error;
        }
      }
    } catch (uploadError) {
      if (mounted.current) {
        if (isApiError(uploadError) && (uploadError.code === 13001 || uploadError.code === 21036)) {
          guard.invalidate(uploadError.code === 13001 ? 'expired' : 'changed');
          return;
        }
        setFailure(isResultUnknown(uploadError)
          ? '未收到附件上传结果，请重新选择文件。'
          : errorMessage(uploadError));
      }
    } finally {
      if (mounted.current) {
        guard.onBusy(false);
        setBusy(false);
      }
    }
  };

  return (
    <Field
      label={field.label}
      required={field.required}
      hint={field.helpText ?? undefined}
      invalid={!!error}
      error={busy ? undefined : (failure ?? error)}
    >
      {file ? (
        <div className="flex items-center gap-2.5 rounded-control border border-hairline-strong bg-surface px-3 py-2.5">
          <FileText aria-hidden size={18} className="shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-ink">{file.originalName}</span>
            <span className="block text-xs text-ink-2">
              {fmtBytes(file.size)} · <span className="inline-block">已上传，未交表</span>
            </span>
          </span>
          <IconButton label={`移除「${field.label}」的附件`} size="sm" onClick={() => onChange(null)}>
            <X size={16} />
          </IconButton>
        </div>
      ) : (
        <FilePicker
          className="focus-within:ring-2 focus-within:ring-brand"
          accept={ACCEPTED_MIME.join(',')}
          onPick={(candidate) => void pick(candidate)}
          label={busy ? '正在上传…' : '选择文件'}
          hint="JPEG / PNG / WebP / PDF，10 MB 以内"
          disabled={busy}
        />
      )}
    </Field>
  );
}

/** 按题目类型渲染一个表单字段。 */
export function RegistrationField({
  field,
  value,
  error,
  onChange,
  activityId,
  guard,
}: {
  field: AppRegistrationFormFieldDto;
  value: FieldValue;
  error?: string;
  onChange: (value: FieldValue) => void;
  activityId: string;
  guard: UploadGuard;
}) {
  const id = `registration-${field.fieldCode}`;
  const hint = field.helpText ?? undefined;
  const text = typeof value === 'string' ? value : '';

  switch (field.typeCode) {
    case 'short_text':
      return (
        <Field label={field.label} required={field.required} htmlFor={id} hint={hint} error={error}>
          <Input id={id} value={text} invalid={!!error} onChange={(event) => onChange(event.target.value)} />
        </Field>
      );
    case 'long_text':
      return (
        <Field label={field.label} required={field.required} htmlFor={id} hint={hint} error={error}>
          <Textarea
            id={id}
            value={text}
            invalid={!!error}
            rows={4}
            onChange={(event) => onChange(event.target.value)}
          />
          {field.maxLength != null && (
            <p className="text-right text-xs text-ink-3 tabular">
              {text.length} / {field.maxLength}
            </p>
          )}
        </Field>
      );
    case 'number':
      return (
        <Field label={field.label} required={field.required} htmlFor={id} hint={hint} error={error}>
          <Input
            id={id}
            type="number"
            inputMode="decimal"
            step="any"
            min={field.minValue ?? undefined}
            max={field.maxValue ?? undefined}
            value={text}
            invalid={!!error}
            onChange={(event) => onChange(event.target.value)}
          />
        </Field>
      );
    case 'date':
      return (
        <Field label={field.label} required={field.required} htmlFor={id} hint={hint} error={error}>
          <Input
            id={id}
            type="date"
            value={text}
            invalid={!!error}
            onChange={(event) => onChange(event.target.value)}
          />
        </Field>
      );
    case 'single_choice':
      return (
        <Field label={field.label} required={field.required} hint={hint} error={error}>
          <div className="divide-y divide-hairline">
            {(field.options ?? []).map((option) => (
              <Radio
                className={optionClass}
                key={option.value}
                name={id}
                value={option.value}
                checked={value === option.value}
                onChange={() => onChange(option.value)}
                label={option.label}
              />
            ))}
          </div>
        </Field>
      );
    case 'multi_choice': {
      const picked = Array.isArray(value) ? value : [];
      const reachedMax = field.maxSelections != null && picked.length >= field.maxSelections;
      return (
        <Field
          label={field.label}
          required={field.required}
          hint={
            field.maxSelections != null ? `${hint ? `${hint} ` : ''}最多选择 ${field.maxSelections} 项` : hint
          }
          error={error}
        >
          <div className="divide-y divide-hairline">
            {(field.options ?? []).map((option) => {
              const checked = picked.includes(option.value);
              return (
                <Checkbox
                  className={optionClass}
                  key={option.value}
                  checked={checked}
                  disabled={!checked && reachedMax}
                  onChange={(next) =>
                    onChange(
                      next ? [...picked, option.value] : picked.filter((item) => item !== option.value),
                    )
                  }
                  label={option.label}
                />
              );
            })}
          </div>
        </Field>
      );
    }
    case 'file':
      return (
        <FileField field={field} value={value} error={error} onChange={onChange} activityId={activityId} guard={guard} />
      );
    case 'confirmation':
      return (
        <Field hint={hint} error={error}>
          <Checkbox className={optionClass} checked={value === true} onChange={onChange} label={field.label} />
        </Field>
      );
  }
}
