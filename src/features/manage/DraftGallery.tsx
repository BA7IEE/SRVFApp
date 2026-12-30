import { useEffect, useRef, useState } from 'react';
import { readDraftMedia, type VerifyCreatedDraft } from './created-draft';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { Button, Card, CardHeader } from '@/ui';
import { uploadActivityImage } from './activity-media';

const accept = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

function Photo({ file, index, disabled, replace, remove }: {
  file: File; index: number; disabled: boolean; replace: (file: File) => void; remove: () => void;
}) {
  const preview = useRef<HTMLImageElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    if (preview.current) preview.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return (
    <div className="min-w-0">
      <img ref={preview} alt={`相册预览 ${index + 1}`} className="aspect-video w-full rounded-control object-cover" />
      <input hidden ref={input} type="file" accept={accept.join(',')} onChange={(event) => {
        const selected = event.target.files?.[0];
        event.target.value = '';
        if (selected) replace(selected);
      }} />
      <div className="flex flex-wrap">
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => input.current?.click()}>更换第 {index + 1} 张</Button>
        <Button size="sm" variant="ghost" disabled={disabled} onClick={remove}>移除</Button>
      </div>
    </div>
  );
}

export function DraftGallery({ files, change, activityId, disabled = false, onBusy, onSaved, verifyDraft }: {
  files: File[]; change: (files: File[]) => void; activityId?: string; disabled?: boolean;
  verifyDraft?: VerifyCreatedDraft;
  onBusy?: (busy: boolean) => void; onSaved?: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const confirmed = useRef(new WeakMap<File, { owner: string; id: string }>());
  const bindingUnknown = useRef(false);
  const saving = useRef(false);
  const [problem, setProblem] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  function select(next: File[]) {
    if (disabled || saving.current || saved) return;
    if (next.length > 20) return setProblem('相册最多 20 张，请减少选择。');
    if (next.some((file) => !file.size || !accept.includes(file.type))) {
      return setProblem('请选择非空的 JPEG、PNG、GIF 或 WebP 图片。');
    }
    setProblem('');
    change(next);
  }
  async function save() {
    if (!activityId || !files.length || saving.current || disabled || saved) return;
    const version = authBridge.getIdentityVersion();
    const current = () => active.current && version === authBridge.getIdentityVersion();
    saving.current = true;
    setBusy(true);
    onBusy?.(true);
    setProblem('');
    const ids: string[] = [];
    try {
      const verifyEmpty = async () => {
        const activity = await readDraftMedia(activityId, verifyDraft);
        // Missing signatures can make a nonempty album look empty.
        return activity?.id === activityId && activity.statusCode === 'draft' &&
          Array.isArray(activity.galleryImageUrls) && !activity.galleryImageUrls.length &&
          Number.isFinite(Date.parse(activity.createdAt)) && activity.updatedAt === activity.createdAt;
      };
      if (bindingUnknown.current || !(await verifyEmpty())) {
        if (current()) setProblem('相册状态无法确认，请打开原草稿核对。为避免覆盖，未重复保存。');
        return;
      }
      if (!current()) return;
      for (const file of files) {
        if (!current()) return;
        const prior = confirmed.current.get(file);
        const id = prior?.owner === activityId ? prior.id : await uploadActivityImage(activityId, file);
        if (!current()) return;
        confirmed.current.set(file, { owner: activityId, id });
        ids.push(id);
      }
      if (new Set(ids).size !== ids.length) throw Error();
      if (!(await verifyEmpty())) {
        if (current()) setProblem('上传期间草稿已变化，请打开原草稿核对。本次未覆盖相册。');
        return;
      }
      if (!current()) return;
      bindingUnknown.current = true;
      const result = await api.app.AppManagedActivitiesControllerSetGallery(activityId, { attachmentIds: ids });
      if (!current()) return;
      if (result.code !== 0 || result.data.activity.id !== activityId) throw Error();
      if (verifyDraft) await verifyDraft(result.data);
      bindingUnknown.current = false;
      setSaved(true);
      onSaved?.();
    } catch {
      if (current()) setProblem(bindingUnknown.current ? '保存结果未知，请打开原草稿核对。已停止重复保存相册。' : ids.length === 0 ? "尚未确认图片上传，请在原草稿核对后重试。" : `已有 ${ids.length} 张附件确认。相册保存未确认，请核对后重试，不用重新创建活动。`);
    } finally {
      saving.current = false;
      if (active.current) { setBusy(false); onBusy?.(false); }
    }
  }
  return (
    <Card className="space-y-2">
      <CardHeader title="活动相册" subtitle={activityId ? '确认后将整组图片保存到这份草稿。' : '可先预览，建好草稿后再保存。最多 20 张，不会插入正文。'} />
      {saved ? <p role="status">相册已保存</p> : (
        <>
          <input ref={input} type="file" multiple className="sr-only" tabIndex={-1} accept={accept.join(',')}
            aria-label="选择相册图片" disabled={disabled || busy} onChange={(event) => {
              const picked = Array.from(event.target.files ?? []);
              event.target.value = '';
              if (picked.length) select([...files, ...picked]);
            }} />
          <div className="grid grid-cols-2 gap-2">
            {files.map((file, index) => (
              <Photo key={index} file={file} index={index} disabled={busy || disabled}
                replace={(next) => select(files.map((old, i) => i === index ? next : old))}
                remove={() => select(files.filter((_, i) => i !== index))} />
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={disabled || busy || files.length >= 20} onClick={() => input.current?.click()}>选择相册图片</Button>
            {activityId && files.length > 0 && <Button size="sm" disabled={disabled} loading={busy} onClick={() => void save()}>保存相册</Button>}
          </div>
          {problem && <p role="alert" className="text-danger text-sm">{problem}</p>}
        </>
      )}
    </Card>
  );
}
