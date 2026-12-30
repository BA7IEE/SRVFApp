import { useEffect, useRef, useState } from 'react';
import type { VerifyCreatedDraft } from './created-draft';
import { api } from '@/api/client';
import { Button, Card, CardHeader } from '@/ui';
import { useAppMutation } from '@/lib/query';
import { uploadActivityImage } from './activity-media';

export function DraftCover({
  file, onChange, activityId, disabled, onSaved, onBusy, verifyDraft,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  activityId?: string;
  disabled?: boolean;
  verifyDraft?: VerifyCreatedDraft;
  onBusy?: (busy: boolean) => void;
  onSaved?: () => void;
}) {
  const preview = useRef<HTMLImageElement>(null);
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const confirmed = useRef<{ file: File; activityId: string; id: string } | null>(null);
  useEffect(() => {
    if (!file || !preview.current) return;
    const url = URL.createObjectURL(file);
    preview.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const save = useAppMutation({
    showErrorToast: false,
    networkMode: 'always',
    gcTime: 0,
    onMutate: () => { onBusy?.(true); },
    onSuccess: () => { onSaved?.(); },
    onSettled: () => { onBusy?.(false); },
    mutationFn: async () => {
      if (!activityId || !file || !verifyDraft) throw new Error();
      await verifyDraft();
      if (confirmed.current?.file !== file || confirmed.current.activityId !== activityId) {
        const id = await uploadActivityImage(activityId, file);
        await verifyDraft();
        confirmed.current = { file, activityId, id };
      }
      const result = await api.app.AppManagedActivitiesControllerSetCover(activityId, { attachmentId: confirmed.current.id });
      if (result.code !== 0 || result.data?.activity?.id !== activityId) throw new Error();
      await verifyDraft(result.data);
    },
  });
  const choose = (value: File | null) => {
    if (save.isPending || disabled) return;
    if (value && (!value.size || !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(value.type))) {
      setProblem('请选择非空的 JPEG、PNG、WebP 或 GIF 图片。');
      return;
    }
    setProblem('');
    confirmed.current = null;
    save.reset();
    onChange(value);
  };
  return (
    <Card className="space-y-2">
      <CardHeader title="活动封面" subtitle={activityId ? '草稿已保存。确认后把图片设为这份草稿的封面。' : '可先选图预览，创建草稿后确认保存。离开页面前请完成保存。'} />
      {file && <img ref={preview} className="aspect-[16/9] w-full rounded-control object-cover" alt="封面预览" />}
      {save.isSuccess ? <p role="status">封面已保存</p> : (
        <>
          <input ref={input} className="sr-only" tabIndex={-1} type="file" aria-label="选择活动封面" accept="image/jpeg,image/png,image/webp,image/gif"
            onChange={(event) => {
              const selected = event.target.files?.[0];
              event.target.value = '';
              if (selected) choose(selected);
            }} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={disabled || save.isPending} onClick={() => input.current?.click()}>{file ? '更换封面' : '选择封面'}</Button>
            {file && <Button size="sm" variant="ghost" disabled={disabled || save.isPending} onClick={() => choose(null)}>移除选择</Button>}
            {file && activityId && <Button size="sm" disabled={disabled} loading={save.isPending} onClick={() => save.mutate()}>{save.isError ? '重试保存封面' : '保存封面'}</Button>}
          </div>
          {problem && <p role="alert">{problem}</p>}
          {save.isError && <p role="alert">封面保存未确认。请核对图片和权限后重试，不用重新创建活动。</p>}
        </>
      )}
    </Card>
  );
}
