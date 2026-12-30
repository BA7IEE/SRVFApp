import { useEffect, useRef, useState } from 'react';
import { readDraftMedia, type VerifyCreatedDraft } from './created-draft';
import { api } from '@/api/client';
import { authBridge } from '@/api/auth-bridge';
import { ACTIVITY_MARKDOWN_LIMIT, markdownBody, markdownContent } from '@/features/activities/ActivityMarkdown';
import { Button, Textarea } from '@/ui';
import { uploadActivityImage } from './activity-media';

export type Illustration = { file: File; offset: number; original: string };

type Props = {
  body: string;
  image: Illustration | null;
  change: (value: Illustration | null) => void;
  activityId?: string;
  disabled: boolean;
  verifyDraft?: VerifyCreatedDraft;
  onBusy?: (busy: boolean) => void;
  onSaved?: () => void;
};

export function DraftIllustration({ body, image, change, activityId, disabled, onBusy, onSaved, verifyDraft }: Props) {
  const [placing, setPlacing] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const preview = useRef<HTMLImageElement>(null);
  const source = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const offset = useRef(0);
  const locked = useRef(false);
  const alive = useRef(false);
  const confirmed = useRef<{ owner: string; file: File; id: string } | null>(null);
  const attempted = useRef<string | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => {
    if (!image || !preview.current) return;
    const url = URL.createObjectURL(image.file);
    preview.current.src = url;
    return () => URL.revokeObjectURL(url);
  }, [image]);

  async function save() {
    if (!image || !activityId || locked.current || disabled) return;
    const version = authBridge.getIdentityVersion();
    const current = () => alive.current && version === authBridge.getIdentityVersion();
    locked.current = true;
    setBusy(true);
    onBusy?.(true);
    setMessage('');
    try {
      const row = await readDraftMedia(activityId, verifyDraft);
      if (!current()) return;
      if (row?.id !== activityId || row.statusCode !== 'draft' ||
          !Number.isFinite(Date.parse(row.updatedAt))) throw Error();
      const original = markdownBody(row.content);
      if (attempted.current !== null && original === attempted.current) {
        onSaved?.();
        return;
      }
      if (original !== image.original || (row.content != null &&
          (row.content.format !== 'markdown' || Object.keys(row.content).some(k => !['body', 'format'].includes(k))))) {
        setMessage('原草稿正文已变化，请打开草稿核对。本次未覆盖正文。');
        return;
      }
      if (confirmed.current?.owner !== activityId || confirmed.current.file !== image.file) {
        const id = await uploadActivityImage(activityId, image.file);
        if (!current() || !id) return;
        if (verifyDraft) await verifyDraft();
        confirmed.current = { owner: activityId, file: image.file, id };
      }
      const next = original.slice(0, image.offset) + '\n![](attachment:' + confirmed.current.id + ')\n' + original.slice(image.offset);
      if (next.length > ACTIVITY_MARKDOWN_LIMIT) {
        setMessage('插图后正文过长，请打开草稿精简后再插入。');
        return;
      }
      attempted.current = next;
      const saved = await api.app.AppManagedActivitiesControllerUpdate(activityId, {
        content: markdownContent(next), expectedUpdatedAt: row.updatedAt,
      });
      if (!current()) return;
      if (saved.code !== 0 || saved.data.activity.id !== activityId || markdownBody(saved.data.activity.content) !== next) throw Error();
      if (verifyDraft) await verifyDraft(saved.data);
      onSaved?.();
    } catch {
      if (current()) setMessage('插图尚未确认。请核对原草稿，重试会先读取正文。');
    } finally {
      locked.current = false;
      if (alive.current) { setBusy(false); onBusy?.(false); }
    }
  }
  return (
    <div className="space-y-2">
      {!image && !activityId && (
        <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setPlacing(!placing)}>
          {placing ? '取消定位' : '选择正文插图'}
        </Button>
      )}
      {placing && !image && (
        <>
          <p className="text-sm text-ink-2">在下方正文中点选插入位置。创建草稿后再确认保存。</p>
          <Textarea ref={source} readOnly rows={4} value={body} aria-label="插图位置" />
          <Button size="sm" disabled={disabled} onClick={() => {
            offset.current = source.current?.selectionStart ?? 0;
            picker.current?.click();
          }}>在此处选图</Button>
        </>
      )}
      <input type="file" ref={picker} className="hidden" aria-label="选择正文图片" accept="image/jpeg,image/png,image/webp,image/gif"
        disabled={disabled || busy} onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file || disabled || locked.current) return;
          if (!file.size || !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
            setMessage('请选择非空的 JPEG、PNG、GIF 或 WebP 图片。');
            return;
          }
          change({ file, offset: image?.offset ?? offset.current, original: image?.original ?? body });
          setMessage('');
          setPlacing(false);
        }} />
      {image && (
        <>
          <p className="whitespace-pre-wrap break-words text-sm">{image.original.slice(Math.max(0,image.offset - 25),image.offset)}</p>
          <img ref={preview} alt="正文插图预览" className="max-h-44 max-w-full rounded-control object-contain" />
          <p className="whitespace-pre-wrap break-words text-sm">{image.original.slice(image.offset,image.offset + 25)}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={disabled || busy} onClick={() => picker.current?.click()}>更换插图</Button>
            <Button size="sm" variant="ghost" disabled={disabled || busy} onClick={() => { change(null); setMessage(''); }}>移除插图</Button>
            {activityId && <Button size="sm" loading={busy} disabled={disabled} onClick={() => void save()}>保存正文插图</Button>}
          </div>
        </>
      )}
      {message && <p role="alert" className="text-danger text-sm">{message}</p>}
    </div>
  );
}
