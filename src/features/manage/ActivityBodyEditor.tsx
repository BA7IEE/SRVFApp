import { errorMessage } from '@/api/errors';
import { useEffect, useRef, useState } from 'react';
import 'vditor/dist/index.css';
import type Vditor from 'vditor';
import { ACTIVITY_MARKDOWN_LIMIT } from '@/features/activities/ActivityMarkdown';
import { Textarea } from '@/ui';
import { ActivityImageInput, uploadActivityImage } from './activity-media';

interface Props {
  id: string;
  value: string;
  onChange: (body: string) => void;
  activityId?: string;
  imageUrls?: Record<string, unknown>;
  disabled?: boolean;
  onUploadStateChange?: (uploading: boolean) => void;
}

export function ActivityBodyEditor(props: Props) {
  const { id, disabled } = props;
  const fallback = useRef<HTMLTextAreaElement>(null);
  const element = useRef<HTMLDivElement>(null);
  const editor = useRef<Vditor | null>(null);
  const latest = useRef(props);
  const urls = useRef(new Map<string, string>());
  const stored = useRef('');
  const uploadFiles = useRef<((files: File[]) => Promise<string>) | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    latest.current = props;
  }, [props]);

  function displayBody(body: string) {
    return body.replace(/attachment:([a-z0-9]+)/gi, (placeholder, attachmentId: string) => {
      const preview = urls.current.get(attachmentId) ?? latest.current.imageUrls?.[attachmentId];
      if (typeof preview !== 'string') return placeholder;
      urls.current.set(attachmentId, preview);
      return preview;
    });
  }

  function markdown(body: string) {
    for (const [attachmentId, url] of urls.current) body = body.split(url).join(`attachment:${attachmentId}`);
    return body;
  }

  useEffect(() => {
    const host = element.current;
    if (!host) return;
    const mount = document.createElement('div');
    host.append(mount);
    let active = true;
    let initialized = false;
    const timeout = window.setTimeout(() => {
      if (!active || initialized) return;
      setError('正文工具栏加载失败，可继续编辑 Markdown。');
    }, 8000);
    const previews = urls.current;
    const uploading = { pending: false };
    const upload = async (files: File[]) => {
      const activityId = latest.current.activityId;
      if (!activityId) {
        const reason = '创建草稿后可插入图片。';
        setError(reason);
        return reason;
      }
      if (latest.current.disabled || uploading.pending) return '请等待当前操作完成';
      const input = fallback.current;
      const cursor = input?.selectionEnd;
      const original = latest.current.value;
      uploading.pending = true;
      latest.current.onUploadStateChange?.(true);
      try {
        const file = files[0];
        if (!file || !['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(file.type))
          throw new Error('请选择 JPEG、PNG、GIF 或 WebP 图片。');
        const id = await uploadActivityImage(activityId, file);
        if (!active || latest.current.activityId !== activityId) return '';
        const instance = initialized ? editor.current : null;
        let body: string;
        if (input && cursor !== undefined) {
          const text = latest.current.value;
          const offset = original === text ? cursor : input.selectionEnd;
          const image = offset === text.length
            ? `${text ? '\n\n' : ''}![](attachment:${id})`
            : `\n![](attachment:${id})\n`;
          body = text.slice(0, offset) + image + text.slice(offset);
          if (body.length > ACTIVITY_MARKDOWN_LIMIT) throw new Error('插图后正文超出长度限制，请缩短正文再试。');
          if (instance) instance.setValue(displayBody(body));
          else window.requestAnimationFrame(() => {
            if (!active || input !== fallback.current || input.value !== body) return;
            input.focus({ preventScroll: true });
            input.setSelectionRange(offset + image.length, offset + image.length);
          });
        } else if (instance) {
          const localUrl = URL.createObjectURL(file);
          previews.set(id, localUrl);
          instance.insertMD(`\n![](${localUrl})\n`);
          body = markdown(instance.getValue());
        } else {
          body = [latest.current.value.trimEnd(), `![](attachment:${id})`].filter(Boolean).join('\n\n');
        }
        stored.current = body;
        latest.current.onChange(body);
        return '';
      } catch (failure) {
        const message = errorMessage(failure);
        if (active) setError(message);
        return message;
      } finally {
        uploading.pending = false;
        if (active) latest.current.onUploadStateChange?.(false);
      }
    };
    uploadFiles.current = upload;
    void import('vditor')
      .then(({ default: Vditor }) => {
        if (!active) return;
        const initialValue = latest.current.value;
        const base = new URL(import.meta.env.BASE_URL, window.location.href);
        function persist(value: string) {
          if (!active || latest.current.disabled) return;
          const body = markdown(value);
          if (body === stored.current) return;
          if (body.length > ACTIVITY_MARKDOWN_LIMIT) {
            setError('详情正文最多 50000 字。');
            editorInstance.setValue(displayBody(stored.current));
            return;
          }
          setError('');
          stored.current = body;
          latest.current.onChange(body);
        }
        const editorInstance = new Vditor(mount, {
          value: displayBody(initialValue),
          cdn: new URL('static/vditor-3.11.2', base).href,
          lang: 'zh_CN',
          icon: 'ant',
          mode: 'ir',
          cache: { enable: false },
          minHeight: 210,
          after() {
            if (!active) {
              editorInstance.destroy();
              return;
            }
            initialized = true;
            clearTimeout(timeout);
            if (latest.current.value !== initialValue)
              editorInstance.setValue(displayBody(latest.current.value));
            stored.current = markdown(editorInstance.getValue());
            const input = host.querySelector('.vditor-ir [contenteditable]');
            input?.setAttribute('id', id);
            input?.setAttribute('aria-label', '详情正文');
            mount.querySelector('input[type=file]')?.setAttribute('aria-label', '插入正文图片');
            if (latest.current.disabled) editorInstance.disabled();
            setError('');
            setReady(true);
          },
          input: persist,
          blur: persist,
          upload: {
            accept: 'image/jpeg,image/png,image/gif,image/webp',
            multiple: false,
            handler: upload,
          },
        });
        editor.current = editorInstance;
      })
      .catch(() => {
        if (active) setError('正文工具栏加载失败，可继续编辑 Markdown。');
      });
    return () => {
      active = false;
      clearTimeout(timeout);
      if (initialized) editor.current?.destroy();
      editor.current = null;
      uploadFiles.current = null;
      mount.remove();
      for (const url of previews.values()) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      }
      previews.clear();
    };
  }, [id]);

  useEffect(() => {
    if (!ready || !editor.current) return;
    if (disabled) editor.current.disabled();
    else editor.current.enable();
  }, [disabled, ready]);

  useEffect(() => {
    if (!ready || !editor.current || props.value === stored.current) return;
    editor.current.setValue(displayBody(props.value));
    stored.current = markdown(editor.current.getValue());
  }, [props.value, ready]);

  return (
    <div className="min-w-0 space-y-2">
      <div ref={element} hidden={!ready} className="activity-body-editor" />
      {!ready && (
        <Textarea
          ref={fallback}
          id={id}
          rows={5}
          value={props.value}
          disabled={disabled}
          maxLength={ACTIVITY_MARKDOWN_LIMIT}
          onChange={(event) => props.onChange(event.target.value)}
        />
      )}
      {!ready && props.activityId && (
        <ActivityImageInput
          label="插入正文图片"
          disabled={disabled}
          upload={async (file) => {
            const result = await uploadFiles.current?.([file]);
            if (result) throw new Error(result);
          }}
        />
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
