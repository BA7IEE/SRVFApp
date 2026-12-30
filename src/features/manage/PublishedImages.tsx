import { useEffect, useState, useRef } from 'react';
import { api, type AppManagedActivityDetailDto } from '@/api/client';
import { Button, Card, CardHeader } from '@/ui';
import { uploadActivityImage } from './activity-media';
import { complete, stage, label, saveImage, type PendingImage } from './image-change';

function state(d: AppManagedActivityDetailDto) {
  return {
    ...d.activity,
    coverImageUrl: d.activity.coverImageUrl ?? null,
    editableCoverAttachmentId: d.editableCoverAttachmentId,
    editableGalleryAttachmentIds: d.editableGalleryAttachmentIds,
  };
}
export function PublishedImages({
  detail,
  refresh,
  reload,
}: {
  detail: AppManagedActivityDetailDto;
  refresh: () => Promise<unknown>;
  reload: () => Promise<unknown>;
}) {
  const v = state(detail);
  const [pending, set] = useState<PendingImage>();
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const pick = useRef<HTMLInputElement>(null),
    index = useRef(-1),
    lock = useRef(false);
  useEffect(
    () => () => {
      if (pending?.preview) URL.revokeObjectURL(pending.preview);
    },
    [pending],
  );
  async function reread() {
    if (lock.current) return;
    lock.current = true;
    wait(true);
    try {
      await reload();
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  function choose(i: number) {
    index.current = i;
    pick.current?.click();
  }
  async function save() {
    if (!pending || lock.current) return;
    lock.current = true;
    wait(true);
    fail('');
    try {
      await saveImage(
        v.id,
        pending,
        async () => state((await api.app.AppManagedActivitiesControllerDetail(v.id)).data),
        (f) => uploadActivityImage(v.id, f),
        async (cover, ids, expectedUpdatedAt) => {
          if (cover)
            await api.app.AppManagedActivitiesControllerSetCover(v.id, {
              attachmentId: ids[0] ?? null,
              expectedUpdatedAt,
            });
          else
            await api.app.AppManagedActivitiesControllerSetGallery(v.id, {
              attachmentIds: ids,
              expectedUpdatedAt,
            });
        },
      );
      await refresh();
      set(undefined);
    } catch (e) {
      fail(
        e instanceof Error && e.message.startsWith('活动已变化')
          ? e.message
          : '未确认保存。修改已保留，重试时先核对活动图片。',
      );
    } finally {
      lock.current = false;
      wait(false);
    }
  }
  const ok = complete(v);
  const gallery = Array.isArray(v.galleryImageUrls) ? v.galleryImageUrls : [];
  function row(url: string | null, i: number) {
    const name = i < 0 ? '封面' : '相册第 ' + (i + 1) + ' 张';
    return (
      <div key={i} className="flex flex-wrap items-center gap-2">
        {url && <img alt={name} src={url} className="h-16 w-20 rounded-control object-cover" />}
        {ok && !pending && (
          <>
            <Button size="sm" variant="secondary" onClick={() => choose(i)}>
              {url ? '更换' + name : '添加封面'}
            </Button>
            {url && (
              <Button size="sm" variant="secondary" onClick={() => set(stage(v, i))}>
                移除{name}
              </Button>
            )}
          </>
        )}
      </div>
    );
  }
  return (
    <Card className="space-y-3">
      <CardHeader title="封面与相册" />
      <input
        hidden
        ref={pick}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file && ok && !pending) set(stage(v, index.current, file));
        }}
      />
      {!ok && (
        <>
          <p role="alert" className="text-sm text-ink-2">尚未核实图片信息，暂时不能修改。</p>
          <Button variant="secondary" loading={busy} onClick={() => void reread()}>
            重新读取图片
          </Button>
        </>
      )}
      {pending && (
        <div className="space-y-2">
          <p>{label(pending)}</p>
          {pending.preview && (
            <img src={pending.preview} alt="待保存图片" className="max-h-48 w-full object-contain" />
          )}
          {error && <p role="alert">{error}</p>}
          <div className="flex gap-2">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                set(undefined);
                fail('');
              }}
            >
              放弃修改
            </Button>
            <Button disabled={!ok} loading={busy} onClick={() => void save()}>
              {error ? '核对并重试' : '保存图片'}
            </Button>
          </div>
        </div>
      )}
      {row(v.coverImageUrl, -1)}
      {ok && <p className="text-sm text-ink-2">相册 · {gallery.length} / 20</p>}
      {ok && !pending && gallery.length < 20 && (
        <Button variant="secondary" size="sm" onClick={() => choose(gallery.length)}>
          添加相册图片
        </Button>
      )}
      {gallery.map(row)}
    </Card>
  );
}
