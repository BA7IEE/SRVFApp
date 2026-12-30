export type ImageState = {
  id: string;
  updatedAt: string;
  statusCode: string;
  coverImageUrl: string | null;
  galleryImageUrls: string[] | null;
  editableGalleryAttachmentIds?: string[];
  editableCoverAttachmentId?: string | null;
};
export function complete(state: ImageState) {
  const ids = state.editableGalleryAttachmentIds;
  return (
    state.statusCode === 'published' &&
    !!state.updatedAt &&
    Array.isArray(ids) &&
    Array.isArray(state.galleryImageUrls) &&
    ids.length === state.galleryImageUrls.length &&
    ids.every((id) => typeof id === 'string' && !!id.trim()) &&
    state.galleryImageUrls.every((url) => typeof url === 'string' && !!url.trim()) &&
    (state.editableCoverAttachmentId === null
      ? state.coverImageUrl === null
      : typeof state.editableCoverAttachmentId === 'string' &&
        !!state.editableCoverAttachmentId.trim() &&
        typeof state.coverImageUrl === 'string' &&
        !!state.coverImageUrl.trim())
  );
}
export type PendingImage = {
  index: number;
  file?: File;
  preview?: string;
  uploaded?: string;
  version: string;
  previous: string[];
  cover: string | null;
};
export function stage(state: ImageState, index: number, file?: File): PendingImage {
  return {
    index,
    file,
    preview: file && URL.createObjectURL(file),
    version: state.updatedAt,
    previous: [...(state.editableGalleryAttachmentIds ?? [])],
    cover: state.editableCoverAttachmentId ?? null,
  };
}
export function label(p: PendingImage) {
  const subject = p.index === -1 ? '封面' : '相册第 ' + (p.index + 1) + ' 张图片';
  return p.file ? (p.index === p.previous.length ? '添加到相册' : '更换' + subject) : '移除' + subject;
}
export async function saveImage(
  id: string,
  p: PendingImage,
  read: () => Promise<ImageState>,
  upload: (file: File) => Promise<string>,
  bind: (cover: boolean, ids: string[], version: string) => Promise<void>,
) {
  const cover = p.index === -1;
  const desired = () => {
    const ids = [...p.previous];
    if (cover) return p.uploaded ? [p.uploaded] : [];
    ids.splice(p.index, 1, ...(p.uploaded ? [p.uploaded] : []));
    return ids;
  };
  const matches = (v: ImageState) =>
    complete(v) &&
    v.id === id &&
    (!p.file || p.uploaded) &&
    (cover
      ? v.editableCoverAttachmentId === (p.uploaded ?? null)
      : JSON.stringify(v.editableGalleryAttachmentIds) === JSON.stringify(desired()));
  const current = await read();
  if (matches(current)) return;
  if (
    !complete(current) ||
    current.id !== id ||
    p.version !== current.updatedAt ||
    p.cover !== current.editableCoverAttachmentId ||
    JSON.stringify(p.previous) !== JSON.stringify(current.editableGalleryAttachmentIds)
  )
    throw Error('活动已变化或图片不完整，请放弃本次修改，刷新后核对。');
  if (p.file && !p.uploaded) {
    const confirmed = await upload(p.file);
    if (!confirmed) throw Error('未收到附件编号。');
    p.uploaded = confirmed;
  }
  await bind(cover, desired(), p.version);
  if (!matches(await read())) throw Error('图片保存结果待核对。');
}
