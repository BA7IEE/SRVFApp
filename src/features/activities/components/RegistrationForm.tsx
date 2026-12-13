import { useEffect, useRef, useState } from 'react';
import { FileText, X } from 'lucide-react';
import type {
  AppActivityRegistrationAnswerCommandDto,
  AppRegistrationFormFieldDto,
  AppRegistrationUploadAttachmentDto,
} from '@/api/generated/app/types';
import { isApiError, isResultUnknown, errorMessage } from '@/api/errors';
import { fmtBytes } from '@/lib/format';
import { Checkbox, Field, FilePicker, IconButton, Input, Radio, Textarea } from '@/ui';
import { useCreateUploadSession, useUploadRegistrationFile } from '../api';

/** 附件题目的已上传结果：只留会话 id 与展示信息，上传 token 不进状态。 */
export interface FileAnswer {
  uploadSessionId: string;
  originalName: string;
  size: number;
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

function FileField({
  field,
  value,
  error,
  onChange,
  activityId,
}: {
  field: AppRegistrationFormFieldDto;
  value: FieldValue;
  error?: string;
  onChange: (value: FieldValue) => void;
  activityId: string;
}) {
  const create = useCreateUploadSession(activityId);
  const upload = useUploadRegistrationFile(activityId);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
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
    setBusy(true);
    setFailure(null);
    try {
      let session = await create.mutateAsync();
      if (!mounted.current) return;
      let attachment: AppRegistrationUploadAttachmentDto;
      try {
        attachment = await upload.mutateAsync({
          sessionId: session.id,
          token: session.token,
          file: candidate,
        });
      } catch (uploadError) {
        // 会话失效（13001）：换一个新会话再传一次；其他错误原样抛出。
        if (!isApiError(uploadError) || uploadError.code !== 13001) throw uploadError;
        if (!mounted.current) return;
        session = await create.mutateAsync();
        if (!mounted.current) return;
        attachment = await upload.mutateAsync({
          sessionId: session.id,
          token: session.token,
          file: candidate,
        });
      }
      if (mounted.current)
        onChange({
          uploadSessionId: session.id,
          originalName: attachment.originalName,
          size: attachment.size,
        });
    } catch (uploadError) {
      if (mounted.current) {
        setFailure(isResultUnknown(uploadError)
          ? '未收到附件上传结果，请重新选择文件。'
          : errorMessage(uploadError));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <Field
      label={field.label}
      required={field.required}
      hint={field.helpText ?? undefined}
      error={busy ? undefined : (failure ?? error)}
    >
      {file ? (
        <div className="flex items-center gap-2.5 rounded-control border border-hairline-strong bg-surface px-3 py-2.5">
          <FileText aria-hidden size={18} className="shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-ink">{file.originalName}</span>
            <span className="block text-xs text-ink-2">{fmtBytes(file.size)} · 已上传</span>
          </span>
          <IconButton label={`移除「${field.label}」的附件`} size="sm" onClick={() => onChange(null)}>
            <X size={16} />
          </IconButton>
        </div>
      ) : (
        <FilePicker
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
}: {
  field: AppRegistrationFormFieldDto;
  value: FieldValue;
  error?: string;
  onChange: (value: FieldValue) => void;
  activityId: string;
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
          <div className="space-y-2.5">
            {(field.options ?? []).map((option) => (
              <Radio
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
          <div className="space-y-2.5">
            {(field.options ?? []).map((option) => {
              const checked = picked.includes(option.value);
              return (
                <Checkbox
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
        <FileField field={field} value={value} error={error} onChange={onChange} activityId={activityId} />
      );
    case 'confirmation':
      return (
        <Field hint={hint} error={error}>
          <Checkbox checked={value === true} onChange={onChange} label={field.label} />
        </Field>
      );
  }
}
