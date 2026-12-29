import { useRef } from 'react';
import { api } from '@/api/client';
import { authBridge, IdentityChangedError } from '@/api/auth-bridge';
import { useSession } from '@/auth/session';
import { asText } from '@/lib/nullable';
import { assertReviewWritable, reviewKey } from './initial-review-record';
import { useAppMutation } from '@/lib/query';
import { Button } from '@/ui';

export async function uploadActivityImage(activityId: string, file: File): Promise<string> {
  const me = useSession.getState().me;
  const version = authBridge.getIdentityVersion();
  const key = reviewKey(activityId, me?.userId, asText(me?.memberId)?.trim() ?? '');
  const check = () => {
    if (version !== authBridge.getIdentityVersion()) throw new IdentityChangedError();
    assertReviewWritable(key);
  };
  check();
  const { data: target } = await api.app.AppManagedActivityImagesControllerUploadUrl(activityId, {
    originalName: file.name,
    mime: file.type,
    sizeBytes: file.size,
  });
  const url = new URL(target.uploadUrl, window.location.origin);
  if (url.protocol !== 'https:' && url.origin !== window.location.origin) throw new Error('图片上传地址无效');
  const headers = new Headers();
  for (const [name, value] of Object.entries(target.uploadHeaders)) {
    if (typeof value !== 'string') throw new Error('图片上传配置无效');
    headers.set(name, value);
  }
  check();
  const response = await fetch(url, {
    method: target.uploadMethod,
    headers,
    body: file,
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error('图片未上传成功，请重新选择文件');
  check();
  const { data: attachment } = await api.app.AppManagedActivityImagesControllerConfirm(activityId, {
    uploadToken: target.uploadToken,
  });
  check();
  if (!attachment?.id) throw new Error('暂时无法确认图片是否上传成功');
  return attachment.id;
}

export type ImageFeedback =
  | { state: 'uploading' | 'saved' }
  | { state: 'error'; error: unknown };

export function ActivityImageInput({
  label,
  disabled,
  upload,
  onFeedback,
}: {
  label: string;
  disabled?: boolean;
  upload: (file: File) => Promise<void>;
  onFeedback?: (result: ImageFeedback | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const mutation = useAppMutation({
    mutationFn: upload,
    showErrorToast: !onFeedback,
    onMutate: () => onFeedback?.({ state: 'uploading' }),
    onError: (error) => onFeedback?.({ state: 'error', error }),
    onSuccess: () => onFeedback?.({ state: 'saved' }),
  });
  return (
    <>
      <input
        ref={input}
        className="sr-only"
        type="file"
        accept="image/jpeg,image/png,image/gif,image/webp"
        aria-label={label}
        tabIndex={-1}
        onChange={(event) => {
          const image = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (image && !mutation.isPending) mutation.mutate(image);
        }}
      />
      <Button
        variant="secondary"
        size="sm"
        disabled={disabled}
        loading={mutation.isPending}
        onClick={() => {
          onFeedback?.(null);
          input.current?.click();
        }}
      >
        {label}
      </Button>
    </>
  );
}
