import { render, fireEvent, screen, waitFor, cleanup } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { api } from '@/api/client';
import * as media from '@/features/manage/activity-media';
import { DraftIllustration } from '@/features/manage/DraftIllustration';
import { DraftGallery } from '@/features/manage/DraftGallery';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const file = new File(['image'], 'x.png', {type:'image/png'});
const original = '前文后文  ';
const next = '前文\n![](attachment:photo)\n后文  ';
const stamp = '2030-01-01T01:00:00.000Z';
const row = (body: string, updatedAt = stamp) => ({code:0, data:{activity:{
  id:'owner', statusCode:'draft', createdAt:stamp, updatedAt, galleryImageUrls:[],
  content:{format:'markdown',body},
}}}) as never;
function setup() {
  vi.stubGlobal('URL', class extends URL {
    static override createObjectURL() { return 'blob:local'; }
    static override revokeObjectURL() {}
  });
  const detail = vi.spyOn(api.app,'AppManagedActivitiesControllerDetail').mockResolvedValue(row(original));
  const update = vi.spyOn(api.app,'AppManagedActivitiesControllerUpdate').mockResolvedValue(row(next));
  const upload = vi.spyOn(media,'uploadActivityImage').mockResolvedValue('photo');
  const saved = vi.fn();
  return { detail, update, upload, saved };
}
function mount(saved: () => void) {
  render(<DraftIllustration body={original} image={{file,offset:2,original}} activityId="owner"
    onSaved={saved} change={vi.fn()} disabled={false} />);
}
const click = () => fireEvent.click(screen.getByText('保存正文插图'));
it('已确认附件留在同一草稿，绑定失败读取原文后带版本重试，保留后文和空格', async () => {
  const {update,upload,saved} = setup();
  update.mockRejectedValueOnce(Error());
  mount(saved);
  click(); click();
  await screen.findByRole('alert');
  click();
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(upload).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenLastCalledWith('owner',{expectedUpdatedAt:stamp,content:{format:'markdown',body:next}});
});
it('正文保存回执丢失后读到完整结果，不重复写', async () => {
  const {detail,update,saved} = setup();
  update.mockRejectedValueOnce(Error());
  mount(saved); click();
  await screen.findByRole('alert');
  detail.mockResolvedValue(row(next));
  click();
  await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
  expect(update).toHaveBeenCalledTimes(1);
});
it('其他端正文变更，既不上传也不覆盖', async () => {
  const {detail,update,upload,saved} = setup();
  detail.mockResolvedValue(row('其他正文'));
  mount(saved); click();
  await screen.findByText(/正文已变化/);
  expect(update).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});
it('签名列表为空但上传期间版本变化，保留预览不绑定', async () => {
  const {detail} = setup();
  detail.mockResolvedValueOnce(row(original)).mockResolvedValue(row(original,'2030-01-01T02:00:00Z'));
  const bind = vi.spyOn(api.app,'AppManagedActivitiesControllerSetGallery');
  render(<DraftGallery activityId="owner" files={[file]} change={vi.fn()} />);
  fireEvent.click(screen.getByText('保存相册'));
  await screen.findByText(/上传期间草稿已变化/);
  expect(screen.getByAltText('相册预览 1')).toBeVisible();
  expect(bind).not.toHaveBeenCalled();
});
